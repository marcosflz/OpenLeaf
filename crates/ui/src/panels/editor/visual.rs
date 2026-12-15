use super::projection::{Block, RAW, decode, encode, format_block, project};
use super::*;
use kit_input::{Textarea, TextareaState};
use std::ops::Range;

const TABS: &[&str] = &[
    "Archivo",
    "Inicio",
    "Insertar",
    "Diseño",
    "Referencias",
    "Matemáticas",
    "Revisar",
    "Vista",
];
fn commands(tab: &str) -> &'static [(&'static str, &'static str)] {
    match tab {
        "Archivo" => &[
            ("Nuevo", "Nuevo proyecto"),
            ("Abrir", "Abrir carpeta"),
            ("Buscar archivo", "Buscar archivo"),
            ("Guardar todo", "Guardar todo"),
        ],
        "Insertar" => &[
            ("footnote", "Nota al pie"),
            ("tabular", "Tabla"),
            ("newpage", "Salto de página"),
            ("symbol", "Símbolos y comandos"),
        ],
        "Diseño" => &[
            ("Papel", "Papel claro / oscuro"),
            ("Preámbulo", "Editar preámbulo"),
            ("onecolumn", "Una columna"),
            ("twocolumn", "Dos columnas"),
        ],
        "Referencias" => &[
            ("cite", "Cita"),
            ("ref", "Referencia"),
            ("label", "Etiqueta"),
            ("tableofcontents", "Índice"),
        ],
        "Matemáticas" => &[
            ("equation", "Ecuación"),
            ("frac", "Fracción"),
            ("sqrt", "Raíz"),
            ("sum", "Sumatorio"),
        ],
        "Revisar" => &[
            ("Buscar", "Buscar"),
            ("Reemplazar", "Reemplazar"),
            ("Asistente", "Asistente"),
            ("Diagnóstico", "Revisar errores con IA"),
        ],
        "Vista" => &[
            ("Explorador", "Explorador"),
            ("Concentración", "Concentración"),
            ("−", "−"),
            ("+", "+"),
        ],
        _ => &[
            ("", "Normal"),
            ("section", "Título 1"),
            ("subsection", "Título 2"),
            ("textbf", "Negrita"),
            ("textit", "Cursiva"),
            ("underline", "Subrayado"),
            ("itemize", "• Lista"),
            ("enumerate", "1. Lista"),
        ],
    }
}

fn snippet(cmd: &str) -> Option<&'static str> {
    Some(match cmd {
        "footnote" => r"\footnote{Nota}",
        "tabular" => "\n\\begin{tabular}{ll}\nA & B \\\\\nC & D\n\\end{tabular}\n",
        "newpage" => "\n\\newpage\n",
        "onecolumn" => "\n\\onecolumn\n",
        "twocolumn" => "\n\\twocolumn\n",
        "cite" => r"\cite{clave}",
        "ref" => r"\ref{etiqueta}",
        "label" => r"\label{etiqueta}",
        "tableofcontents" => "\n\\tableofcontents\n",
        "equation" => "\n\\begin{equation}\nE=mc^2\n\\end{equation}\n",
        "frac" => r"$\frac{a}{b}$",
        "sqrt" => r"$\sqrt{x}$",
        "sum" => r"$\sum_{i=1}^{n} i$",
        _ => return None,
    })
}

pub(super) struct Field {
    pub state: Entity<TextareaState>,
    synced: String,
    _subscription: Subscription,
}

#[derive(Default)]
pub(super) struct Page {
    pub code: bool,
    dark: bool,
    collapsed: bool,
    tab: Option<&'static str>,
    zoom: i32,
    pub fields: Vec<Option<Field>>,
    blocks: Vec<Block>,
    snapshot: String,
    selected: usize,
    focus: Option<usize>,
}

fn replace(
    editor: &Entity<EditorState>,
    range: Range<usize>,
    value: String,
    window: &mut Window,
    cx: &mut App,
) {
    editor.update(cx, |state, cx| {
        state.set_selected_range(range, cx);
        state.replace(value, window, cx);
    });
}

impl EditorPanel {
    fn page_change(
        &mut self,
        id: DocId,
        i: usize,
        input: &Entity<TextareaState>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(doc) = self
            .active
            .and_then(|ix| self.docs.get_mut(ix))
            .filter(|d| d.meta.id == id)
        else {
            return;
        };
        let page = &mut doc.page;
        let Some(b) = page.blocks.get(i) else { return };
        if page.code
            || page.fields[i].as_ref().is_none_or(|f| f.state != *input)
            || doc.editor.read(cx).value().as_str() != page.snapshot
        {
            return;
        }
        let visible = input.read(cx).value().to_string();
        let mut value = encode(&visible);
        page.fields[i].as_mut().unwrap().synced.clone_from(&visible);
        let cursor = encode(&visible[..input.read(cx).selected_range().end]).len();
        let start = b.content.start;
        if page.snapshot[start..].starts_with(r"\end{document}") {
            value.push('\n')
        }
        if value.contains('\n') {
            page.focus = Some(start + cursor)
        }
        if page.snapshot[b.content.clone()] != value {
            let old = &page.snapshot[b.content.clone()];
            let prefix = old
                .chars()
                .zip(value.chars())
                .take_while(|(a, b)| a == b)
                .map(|(c, _)| c.len_utf8())
                .sum::<usize>();
            let suffix = old[prefix..]
                .chars()
                .rev()
                .zip(value[prefix..].chars().rev())
                .take_while(|(a, b)| a == b)
                .map(|(c, _)| c.len_utf8())
                .sum::<usize>();
            replace(
                &doc.editor,
                start + prefix..b.content.end - suffix,
                value[prefix..value.len() - suffix].to_owned(),
                window,
                cx,
            );
            let updated = doc.editor.read(cx).value().to_string();
            // Literal typing preserves the grammar. Shift later UTF-8 ranges without
            // parsing the preamble, environments or other paragraphs again.
            let end = start + value.len();
            if !value.contains(['\n', '\r'])
                && !value.is_empty()
                && updated.get(start..end) == Some(&value)
                && updated.len() + b.content.len() == page.snapshot.len() + value.len()
            {
                let delta = updated.len() as isize - page.snapshot.len() as isize;
                let block = &mut page.blocks[i];
                block.content.end = end;
                block.source.end = block.source.end.checked_add_signed(delta).unwrap();
                for later in &mut page.blocks[i + 1..] {
                    for range in [&mut later.source, &mut later.content] {
                        range.start = range.start.checked_add_signed(delta).unwrap();
                        range.end = range.end.checked_add_signed(delta).unwrap();
                    }
                }
            } else {
                page.blocks = project(&updated).unwrap_or_default();
            }
            page.snapshot = updated;
            if page.blocks.get(i).is_none_or(|b| b.command == RAW) {
                page.code = true;
                doc.editor.focus_handle(cx).focus(window, cx);
            }
            cx.notify();
        }
    }

    pub(super) fn visual_command(
        &mut self,
        cmd: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(ix) = self.active else { return };
        let doc = &mut self.docs[ix];
        let page = &mut doc.page;
        let current = page
            .fields
            .get(page.selected)
            .and_then(Option::as_ref)
            .zip(page.blocks.get(page.selected))
            .and_then(|(f, b)| {
                let selection = f.state.read(cx).selected_range();
                let a = encode(f.synced.get(..selection.start)?).len();
                let z = encode(f.synced.get(..selection.end)?).len();
                Some((b, a..z))
            });
        match cmd {
            tab if TABS.contains(&tab) => {
                page.tab = TABS.iter().copied().find(|t| *t == tab);
                page.collapsed = false;
            }
            "Nuevo" => window.dispatch_action(Box::new(crate::app::NewProject), cx),
            "Abrir" => window.dispatch_action(Box::new(crate::app::OpenProject), cx),
            "Buscar archivo" => window.dispatch_action(Box::new(crate::app::QuickOpen), cx),
            "Guardar todo" => {
                self.save_all(cx);
            }
            "Explorador" => window.dispatch_action(Box::new(crate::app::ToggleTreePane), cx),
            "symbol" => window.dispatch_action(Box::new(crate::app::OpenPalette), cx),
            "Asistente" => window.dispatch_action(Box::new(crate::app::ToggleChatPane), cx),
            "Diagnóstico" => window.dispatch_action(Box::new(crate::app::FixWithAi), cx),
            "Buscar" | "Reemplazar" => self.toggle_find(cmd == "Reemplazar", window, cx),
            "Preámbulo" => {
                page.code = true;
                doc.editor
                    .update(cx, |s, cx| s.set_selected_range(0..0, cx));
                doc.editor.focus_handle(cx).focus(window, cx);
            }
            cmd if snippet(cmd).is_some() => {
                if let Some((b, r)) = current
                    && doc.editor.read(cx).value().as_str() == page.snapshot
                {
                    let value = snippet(cmd).unwrap();
                    let at = if b.command.is_empty() {
                        b.content.start + r.end
                    } else {
                        b.source.end
                    };
                    replace(&doc.editor, at..at, value.to_owned(), window, cx);
                    doc.editor
                        .update(cx, |s, cx| s.set_selected_range(at..at + value.len(), cx));
                    page.code = true;
                    doc.editor.focus_handle(cx).focus(window, cx);
                }
            }
            "Guardar" => {
                self.save_active(window, cx);
            }
            "Guardar y compilar" => {
                if self.save_all(cx) {
                    window.dispatch_action(Box::new(crate::app::CompileProject), cx)
                }
            }
            "PDF" => window.dispatch_action(Box::new(crate::app::TogglePdfPane), cx),
            "Concentración" => window.dispatch_action(Box::new(crate::app::ToggleFocusMode), cx),
            "Papel" => page.dark = !page.dark,
            "−" => page.zoom = (page.zoom - 10).max(-30),
            "+" => page.zoom = (page.zoom + 10).min(80),
            "▴" | "▾" => page.collapsed = !page.collapsed,
            "Visual" => {
                page.code = false;
                page.focus = Some(doc.editor.read(cx).selected_range().start);
            }
            "Código" | "↶" | "↷" => {
                if !page.code
                    && let Some((b, r)) = current
                    && doc.editor.read(cx).value().as_str() == page.snapshot
                {
                    doc.editor.update(cx, |st, cx| {
                        st.set_selected_range(
                            b.content.start + r.start..b.content.start + r.end,
                            cx,
                        )
                    });
                }
                page.code = cmd == "Código" || page.code;
                let handle = doc.editor.focus_handle(cx);
                if cmd == "Código" {
                    handle.focus(window, cx);
                } else {
                    if cmd == "↶" {
                        handle.dispatch_action(&kit_input::Undo, window, cx)
                    } else {
                        handle.dispatch_action(&kit_input::Redo, window, cx)
                    }
                    if !page.code {
                        page.focus = Some(doc.editor.read(cx).selected_range().start)
                    }
                }
            }
            _ => {
                if let Some((b, r)) = current
                    && doc.editor.read(cx).value().as_str() == page.snapshot
                    && let Some((range, value)) = format_block(&page.snapshot, b, r, cmd)
                {
                    page.focus = Some(range.start);
                    replace(&doc.editor, range, value, window, cx);
                }
            }
        }
        cx.notify();
    }

    pub(super) fn visual_body(
        &mut self,
        code: AnyElement,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let Some(doc) = self.active.and_then(|ix| self.docs.get_mut(ix)) else {
            return code;
        };
        if !self.visual_enabled
            || doc
                .meta
                .rel
                .extension()
                .is_none_or(|e| !e.eq_ignore_ascii_case("tex"))
        {
            return code;
        }
        let page = &mut doc.page;
        let id = doc.meta.id;
        let text = doc.editor.read(cx).value().to_string();
        if page.snapshot != text || page.blocks.is_empty() {
            let Some(blocks) = project(&text) else {
                return code;
            };
            page.snapshot = text;
            page.blocks = blocks;
        }
        if !page.code && doc.editor.focus_handle(cx).is_focused(window) {
            page.focus
                .get_or_insert(doc.editor.read(cx).selected_range().start);
            if page.blocks.iter().all(|b| b.command == RAW) {
                page.code = true
            }
        }
        let zoom = 100 + page.zoom;
        let mut ribbon = h_flex().flex_wrap().gap_1().px_2().py_1().bg(rgb(0x202827));
        let button =
            |cmd: &'static str, label: &'static str, selected: bool, cx: &mut Context<Self>| {
                div()
                    .id(SharedString::from(format!("visual-{cmd}")))
                    .px_2()
                    .py_1()
                    .rounded_sm()
                    .text_sm()
                    .text_color(rgb(0xf1f6f5))
                    .when(selected, |d| d.bg(rgb(0x107656)))
                    .hover(|d| d.bg(rgb(0x39504a)))
                    .cursor_pointer()
                    .child(label)
                    .on_click(cx.listener(move |this, _, w, cx| this.visual_command(cmd, w, cx)))
            };
        for cmd in [
            if page.collapsed { "▾" } else { "▴" },
            "Visual",
            "Código",
            "PDF",
            "Guardar",
            "Guardar y compilar",
            "↶",
            "↷",
        ] {
            ribbon = ribbon.child(button(
                cmd,
                cmd,
                if page.code {
                    cmd == "Código"
                } else {
                    cmd == "Visual"
                },
                cx,
            ))
        }
        let mut root = v_flex().flex_1().min_h_0().w_full().child(ribbon);
        if page.code {
            return root.child(code).into_any_element();
        }
        let tab = page.tab.unwrap_or("Inicio");
        let mut tabs = h_flex().flex_wrap().px_2().bg(rgb(0x202827));
        for &name in TABS {
            tabs = tabs.child(button(name, name, tab == name, cx))
        }
        root = root.child(tabs);
        if !page.collapsed {
            let mut tools = h_flex().flex_wrap().gap_1().px_2().py_1().bg(rgb(0x2a3432));
            for &(cmd, label) in commands(tab) {
                tools = tools.child(button(
                    cmd,
                    label,
                    page.blocks
                        .get(page.selected)
                        .is_some_and(|b| b.command == cmd),
                    cx,
                ))
            }
            root = root.child(tools.child(div().text_sm().text_color(rgb(0xffffff)).child(
                format!(
                        "{} palabras  ·  {zoom}%",
                        page.blocks
                            .iter()
                            .filter(|b| b.command != RAW)
                            .map(|b| page.snapshot[b.content.clone()].split_whitespace().count())
                            .sum::<usize>()
                    ),
            )));
        }
        let mut paper = v_flex()
            .w_full()
            .max_w(px(794. * zoom as f32 / 100.))
            .min_h(px(1000.))
            .flex_shrink_0()
            .p_8()
            .bg(rgb(if page.dark { 0x222928 } else { 0xffffff }))
            .text_color(rgb(if page.dark { 0xeef4f2 } else { 0x202827 }))
            .font_family("Cambria");
        page.fields.resize_with(page.blocks.len(), || None);
        let target = page.focus.take().and_then(|pos| {
            page.blocks
                .iter()
                .enumerate()
                .filter(|(_, b)| b.command != RAW)
                .min_by_key(|(_, b)| pos.abs_diff(pos.clamp(b.source.start, b.source.end)))
                .map(|(i, _)| (i, pos))
        });
        let mut row = h_flex().flex_wrap().w_full();
        for (i, b) in page.blocks.iter().enumerate() {
            let value = &page.snapshot[b.content.clone()];
            if b.command == RAW {
                page.fields[i] = None;
                let range = b.source.clone();
                paper = paper.child(
                    div()
                        .id(("raw", i))
                        .px_2()
                        .py_1()
                        .text_sm()
                        .text_color(rgb(0x168567))
                        .cursor_pointer()
                        .hover(|d| d.underline())
                        .child(format!(
                            "‹/›  {}",
                            value.chars().take(85).collect::<String>()
                        ))
                        .on_click(cx.listener(move |this, _, w, cx| {
                            this.visual_command("Código", w, cx);
                            if let Some(ix) = this.active {
                                this.docs[ix]
                                    .editor
                                    .update(cx, |s, cx| s.set_selected_range(range.clone(), cx))
                            }
                        })),
                );
                continue;
            }
            let value = decode(value).expect("projected literal");
            if page.fields[i].as_ref().is_none_or(|f| f.synced != value) {
                let state = cx.new(|cx| {
                    TextareaState::new(window, cx)
                        .auto_grow(1, 100)
                        .default_value(value.to_owned())
                });
                let sub = cx.subscribe_in(
                    &state,
                    window,
                    move |this, input, event: &InputEvent, w, cx| {
                        if matches!(event, InputEvent::Change) {
                            this.page_change(id, i, input, w, cx)
                        }
                        if matches!(event, InputEvent::Focus)
                            && let Some(ix) = this.active
                            && this.docs[ix].meta.id == id
                        {
                            this.docs[ix].page.selected = i;
                            cx.notify()
                        }
                    },
                );
                page.fields[i] = Some(Field {
                    state,
                    synced: value.to_owned(),
                    _subscription: sub,
                });
            }
            let state = &page.fields[i].as_ref().unwrap().state;
            if let Some((j, pos)) = target
                && i == j
            {
                let offset = page
                    .snapshot
                    .get(b.content.start..pos.clamp(b.content.start, b.content.end))
                    .and_then(decode)
                    .map_or(0, |s| s.len());
                state.update(cx, |s, cx| s.set_selected_range(offset..offset, cx));
                state.focus_handle(cx).focus(window, cx);
                page.selected = i;
            }
            let size = match b.command {
                "title" | "chapter" => 32.,
                "section" => 26.,
                "subsection" => 22.,
                _ => 18.,
            } * zoom as f32
                / 100.;
            let previous = i > 0 && page.blocks[i - 1].source.end == b.source.start;
            let next = page
                .blocks
                .get(i + 1)
                .is_some_and(|n| n.source.start == b.source.end);
            row = row.child(
                h_flex()
                    .when(previous || next, |d| {
                        d.w(px(size * (value.chars().count() as f32 * 0.52 + 1.)))
                            .max_w_full()
                    })
                    .when(!previous && !next, |d| d.w_full())
                    .gap_2()
                    .text_size(px(size))
                    .when(!b.number.is_empty(), |d| d.mt_2().child(b.number.clone()))
                    .when(
                        matches!(b.command, "section" | "subsection" | "title" | "textbf"),
                        |d| d.font_weight(FontWeight::BOLD),
                    )
                    .when(matches!(b.command, "textit" | "emph"), |d| d.italic())
                    .when(b.command == "underline", |d| d.underline())
                    .child(
                        Textarea::new(state)
                            .appearance(false)
                            .bordered(false)
                            .text_color(rgb(if page.dark { 0xeef4f2 } else { 0x202827 }))
                            .font_family("Cambria")
                            .w_full()
                            .text_size(px(size)),
                    ),
            );
            if !next {
                paper = paper.child(row);
                row = h_flex().flex_wrap().w_full();
            }
        }
        root.child(div().absolute().size_0().overflow_hidden().child(code))
            .child(
                v_flex()
                    .id("paper-scroll")
                    .flex_1()
                    .min_h_0()
                    .items_center()
                    .overflow_y_scroll()
                    .bg(rgb(0x39413f))
                    .p_4()
                    .capture_action(cx.listener(|this, _: &kit_input::Undo, w, cx| {
                        cx.stop_propagation();
                        this.visual_command("↶", w, cx)
                    }))
                    .capture_action(cx.listener(|this, _: &kit_input::Redo, w, cx| {
                        cx.stop_propagation();
                        this.visual_command("↷", w, cx)
                    }))
                    .child(paper),
            )
            .into_any_element()
    }
}
