use super::*;

use super::terminal::{Shell, Terminal};

enum Content {
    Agent(Entity<ChatPanel>, Subscription),
    Terminal(Entity<Terminal>),
}
pub(super) struct Tab {
    id: usize,
    label: String,
    content: Content,
}

pub(super) struct ChatSlot {
    pub(super) state: PaneState,
    config: Option<ChatPanelConfig>,
    owner: WeakEntity<AppRoot>,
    pub(super) tabs: Vec<Tab>,
    next: usize,
    active: Option<usize>,
}

impl ChatSlot {
    pub(super) fn new(
        config: ChatPanelConfig,
        enabled: bool,
        owner: WeakEntity<AppRoot>,
        dock: Option<WeakEntity<DockArea>>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let mut slot = Self {
            state: PaneState::new(SlotKind::Chat, dock, cx),
            config: enabled.then_some(config),
            owner,
            tabs: vec![],
            next: 1,
            active: None,
        };
        if enabled {
            slot.add(None, window, cx);
        }
        slot
    }
    pub(super) fn set_visible(&mut self, visible: bool, cx: &mut Context<Self>) {
        self.state.set_visible(visible, cx);
    }
    pub(super) fn has_terminal(&self) -> bool {
        self.tabs
            .iter()
            .any(|t| matches!(t.content, Content::Terminal(_)))
    }

    pub(super) fn agents(&self) -> Vec<Entity<ChatPanel>> {
        self.tabs
            .iter()
            .filter_map(|tab| match &tab.content {
                Content::Agent(chat, _) => Some(chat.clone()),
                _ => None,
            })
            .collect()
    }
    pub(super) fn show_agent(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Entity<ChatPanel> {
        if self.agents().is_empty() {
            self.add(None, window, cx);
        }
        let tab = self
            .tabs
            .iter()
            .filter(|t| matches!(t.content, Content::Agent(..)))
            .max_by_key(|t| Some(t.id) == self.active)
            .expect("agent tab");
        self.active = Some(tab.id);
        cx.notify();
        let Content::Agent(chat, _) = &tab.content else {
            unreachable!()
        };
        chat.clone()
    }
    pub(super) fn sync_settings(&mut self, settings: &Settings) {
        if let Some(config) = self.config.as_mut() {
            let ai = &settings.ai;
            config.model = ai.model.clone();
            config.agent = ai.agent.clone();
            config.auto_start = ai.auto_start;
            config.permission_preset =
                crate::panels::chat::PermissionPreset::from_setting(&ai.permission_preset);
        }
    }

    fn add(&mut self, shell: Option<Shell>, window: &mut Window, cx: &mut Context<Self>) {
        let Some(config) = self.config.clone() else {
            return;
        };
        let id = self.next;
        self.next += 1;
        let (label, content) = if let Some(shell) = shell {
            let terminal = cx.new(|cx| Terminal::new(shell, config.project_root, window, cx));
            (
                format!("›_ {} {id}", shell.name()),
                Content::Terminal(terminal),
            )
        } else {
            let chat = cx.new(|cx| ChatPanel::new(window, cx, config));
            let sub = cx.subscribe_in(
                &chat,
                window,
                |slot, _, event: &ChatPanelEvent, window, cx| {
                    let _ = slot.owner.clone().update(cx, |root, cx| {
                        root.on_chat_event(event, window, cx);
                        slot.sync_settings(&root.settings);
                    });
                },
            );
            (format!("✦ IA {id}"), Content::Agent(chat, sub))
        };
        self.tabs.push(Tab { id, label, content });
        self.active = Some(id);
        cx.notify();
    }
    fn close(&mut self, id: usize, window: &mut Window, cx: &mut Context<Self>) {
        let Some(tab) = self.tabs.iter().find(|t| t.id == id) else {
            return;
        };
        let title = format!("¿Cerrar {}?", tab.label);
        let weak = cx.weak_entity();
        window.open_dialog(cx, move |dialog, _, _| {
            let weak = weak.clone();
            dialog
                .title(title.clone())
                .child(
                    DialogDescription::new()
                        .child("Se detendrá el proceso y se perderá la entrada sin enviar."),
                )
                .footer(
                    DialogFooter::new()
                        .child(
                            DialogClose::new()
                                .child(Button::new("cancel-tab").outline().label("Cancelar")),
                        )
                        .child(
                            Button::new("stop-tab")
                                .danger()
                                .label("Cerrar pestaña")
                                .on_click(move |_, window, cx| {
                                    window.close_dialog(cx);
                                    let _ = weak.update(cx, |slot, cx| {
                                        slot.tabs.retain(|t| t.id != id);
                                        if slot.active == Some(id) {
                                            slot.active = slot.tabs.last().map(|t| t.id);
                                        }
                                        cx.notify();
                                    });
                                }),
                        ),
                )
        });
    }
}
impl Render for ChatSlot {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let mut panel = pane_container(SlotKind::Chat, cx)
            .flex()
            .flex_col()
            .track_focus(self.state.focus_handle())
            .on_mouse_down(
                gpui_kit::MouseButton::Left,
                cx.listener(|this, _, window, cx| this.activate_by_user(window, cx)),
            );
        if self.config.is_none() {
            return panel
                .items_center()
                .justify_center()
                .gap_3()
                .child("Abre una carpeta para usar IA o terminales")
                .child(
                    Button::new("tools-folder")
                        .primary()
                        .label("Abrir carpeta…")
                        .on_click(
                            cx.listener(|_, _, _, cx| cx.emit(PaneEvent::OpenProjectRequested)),
                        ),
                );
        }
        let mut actions = h_flex()
            .flex_wrap()
            .gap_1()
            .p_1()
            .border_b_1()
            .border_color(cx.theme().border);
        for (label, shell) in [
            ("+ IA", None),
            ("+ PowerShell", Some(Shell::PowerShell)),
            ("+ CMD", Some(Shell::Cmd)),
        ] {
            actions =
                actions.child(
                    Button::new(label).small().ghost().label(label).on_click(
                        cx.listener(move |slot, _, window, cx| slot.add(shell, window, cx)),
                    ),
                );
        }
        panel = panel.child(actions);
        let mut tabs = h_flex().flex_wrap().gap_1().p_1();
        let mut body = div().flex().flex_col().flex_1().min_h_0().overflow_hidden();
        for tab in &self.tabs {
            let id = tab.id;
            let selected = self.active == Some(id);
            let color = if selected {
                cx.theme().primary
            } else {
                cx.theme().border
            };
            tabs = tabs.child(
                h_flex()
                    .border_b_2()
                    .border_color(color)
                    .child(
                        Button::new(("tool", id))
                            .small()
                            .ghost()
                            .selected(selected)
                            .label(tab.label.clone())
                            .on_click(cx.listener(move |slot, _, window, cx| {
                                slot.active = Some(id);
                                if let Some(Tab {
                                    content: Content::Terminal(term),
                                    ..
                                }) = slot.tabs.iter().find(|t| t.id == id)
                                {
                                    term.read(cx).focus.clone().focus(window, cx);
                                }
                                cx.notify();
                            })),
                    )
                    .child(
                        Button::new(("close-tool", id))
                            .small()
                            .ghost()
                            .label("×")
                            .tooltip("Cerrar pestaña")
                            .on_click(
                                cx.listener(move |slot, _, window, cx| slot.close(id, window, cx)),
                            ),
                    ),
            );
            if selected {
                body = match &tab.content {
                    Content::Agent(chat, subscription) => {
                        let _ = subscription;
                        body.child(chat.clone())
                    }
                    Content::Terminal(term) => body.child(term.clone()),
                };
            }
        }
        if self.tabs.is_empty() {
            body = body
                .p_3()
                .text_sm()
                .text_color(cx.theme().muted_foreground)
                .child("Elige + IA, + PowerShell o + CMD para empezar.");
        }
        panel.child(tabs).child(body)
    }
}
