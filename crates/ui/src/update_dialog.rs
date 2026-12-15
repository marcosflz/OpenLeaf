//! Diálogo de actualización: ofrece la versión nueva, descarga con progreso y
//! pasa el instalador ya verificado a [`AppRoot`], que cierra la app.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use gpui_kit::component::{
    ActiveTheme as _, WindowExt as _,
    button::{Button, ButtonVariants as _},
    h_flex,
    progress::Progress,
    scroll::ScrollableElement as _,
    text::TextView,
    v_flex,
};
use gpui_kit::{
    App, AppContext as _, Context, InteractiveElement as _, IntoElement, ParentElement as _,
    Render, Styled as _, Task, WeakEntity, Window, div, px,
};

use crate::app::AppRoot;
use crate::updates::{self, DownloadControl, Installer, Release, UpdateError};

/// Cada cuánto se repinta el progreso.
const PROGRESS_INTERVAL: Duration = Duration::from_millis(150);

enum Phase {
    Offer,
    Downloading,
    Ready(PathBuf),
    Failed(String),
}

struct UpdateView {
    root: WeakEntity<AppRoot>,
    release: Release,
    can_install: bool,
    phase: Phase,
    control: Arc<DownloadControl>,
    _download: Task<()>,
}

impl UpdateView {
    fn start_download(
        &mut self,
        installer: Installer,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let control = Arc::new(DownloadControl::default());
        self.control = control.clone();
        self.phase = Phase::Downloading;
        cx.notify();
        self._download = cx.spawn_in(window, async move |this, cx| {
            let job = cx.background_spawn(async move { updates::download(&installer, &control) });
            let ticker = {
                let this = this.clone();
                cx.spawn(async move |cx| {
                    loop {
                        cx.background_executor().timer(PROGRESS_INTERVAL).await;
                        if this.update(cx, |_, cx| cx.notify()).is_err() {
                            break;
                        }
                    }
                })
            };
            let result = job.await;
            drop(ticker);
            let _ = this.update_in(cx, |view, window, cx| {
                view.phase = match result {
                    Ok(path) => Phase::Ready(path),
                    Err(UpdateError::Cancelled) => Phase::Offer,
                    Err(error) => Phase::Failed(error.to_string()),
                };
                cx.notify();
                view.install(window, cx);
            });
        });
    }

    /// Si ya hay instalador verificado, pide al shell que cierre y lo lance.
    fn install(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Phase::Ready(setup) = &self.phase {
            let setup = setup.clone();
            let root = self.root.clone();
            window.defer(cx, move |window, cx| {
                let _ = root.update(cx, |root, cx| root.install_update(setup, window, cx));
            });
        }
    }

    fn percent(&self, installer: &Installer) -> f32 {
        (self.control.received() as f32 / installer.size as f32 * 100.0).clamp(0.0, 100.0)
    }

    fn render_phase(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let muted = cx.theme().muted_foreground;
        let note = v_flex().gap_2().text_sm();
        match (&self.phase, &self.release.installer) {
            (Phase::Downloading, Some(installer)) => {
                let percent = self.percent(installer);
                let label = if percent >= 100.0 {
                    rust_i18n::t!("ui.app.updates.verifying").to_string()
                } else {
                    rust_i18n::t!("ui.app.updates.downloading", percent = percent as u32)
                        .to_string()
                };
                note.child(
                    Progress::new("update-progress")
                        .value(percent)
                        .accessibility_label(label.clone()),
                )
                .child(div().text_color(muted).child(label))
            }
            (Phase::Ready(_), _) => note.child(rust_i18n::t!("ui.app.updates.ready").to_string()),
            (Phase::Failed(error), _) => note
                .text_color(cx.theme().danger)
                .child(rust_i18n::t!("ui.app.updates.failed", error = error).to_string()),
            _ if !self.can_install => {
                note.child(rust_i18n::t!("ui.app.updates.portable_note").to_string())
            }
            (_, None) => note.child(rust_i18n::t!("ui.app.updates.no_installer_note").to_string()),
            _ => note
                .text_color(muted)
                .child(rust_i18n::t!("ui.app.updates.restart_note").to_string()),
        }
    }

    fn render_buttons(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let row = h_flex().justify_end().gap_2();
        if matches!(self.phase, Phase::Downloading) {
            return row.child(
                Button::new("update-cancel")
                    .label(rust_i18n::t!("ui.app.updates.cancel").to_string())
                    .outline()
                    .on_click(cx.listener(|this, _, _, _| this.control.cancel())),
            );
        }
        let page = self.release.page.clone();
        let row = row
            .child(
                Button::new("update-later")
                    .label(rust_i18n::t!("ui.app.updates.later").to_string())
                    .ghost()
                    .on_click(|_, window, cx| window.close_dialog(cx)),
            )
            .child(
                Button::new("update-view")
                    .label(rust_i18n::t!("ui.app.updates.view").to_string())
                    .outline()
                    .on_click(move |_, _, cx| cx.open_url(&page)),
            );
        match (&self.phase, &self.release.installer) {
            (Phase::Ready(_), _) => row.child(
                Button::new("update-install")
                    .label(rust_i18n::t!("ui.app.updates.install_now").to_string())
                    .primary()
                    .on_click(cx.listener(|this, _, window, cx| this.install(window, cx))),
            ),
            (_, Some(installer)) if self.can_install => {
                let installer = installer.clone();
                row.child(
                    Button::new("update-download")
                        .label(rust_i18n::t!("ui.app.updates.install").to_string())
                        .primary()
                        .on_click(cx.listener(move |this, _, window, cx| {
                            this.start_download(installer.clone(), window, cx);
                        })),
                )
            }
            _ => row,
        }
    }
}

impl Render for UpdateView {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let version = self.release.version.to_string();
        let summary = match &self.release.installer {
            Some(installer) => rust_i18n::t!(
                "ui.app.updates.summary",
                current = updates::CURRENT_VERSION,
                version = version,
                size = installer.size.div_ceil(1024 * 1024)
            ),
            None => rust_i18n::t!(
                "ui.app.updates.summary_no_size",
                current = updates::CURRENT_VERSION,
                version = version
            ),
        }
        .to_string();
        let notes = self.release.notes.trim();

        v_flex()
            .gap_4()
            .child(div().text_sm().child(summary))
            .children((!notes.is_empty()).then(|| {
                div()
                    .id("update-notes")
                    .max_h(px(280.))
                    .p_3()
                    .rounded(px(6.))
                    .border_1()
                    .border_color(cx.theme().border)
                    .text_sm()
                    .overflow_y_scrollbar()
                    .child(
                        TextView::markdown("update-notes-text", notes.to_owned()).selectable(true),
                    )
            }))
            .child(self.render_phase(cx))
            .child(self.render_buttons(cx))
    }
}

/// Abre el diálogo para `release`. Cerrarlo cancela la descarga en curso.
pub fn open(
    release: Release,
    can_install: bool,
    root: WeakEntity<AppRoot>,
    window: &mut Window,
    cx: &mut App,
) {
    let view = cx.new(|_| UpdateView {
        root,
        release,
        can_install,
        phase: Phase::Offer,
        control: Arc::default(),
        _download: Task::ready(()),
    });
    window.open_dialog(cx, move |dialog, _window, _cx| {
        let closing = view.clone();
        dialog
            .title(rust_i18n::t!("ui.app.updates.title").to_string())
            .width(px(600.))
            .overlay_closable(false)
            .on_close(move |_, _, cx| closing.read(cx).control.cancel())
            .child(view.clone())
    });
}
