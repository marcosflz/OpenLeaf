use super::*;
use crate::project::TemplateId;
use gpui_kit::{FontWeight, StatefulInteractiveElement as _, rgb};

pub(super) struct Gallery {
    search: Entity<input::InputState>,
    _change: Subscription,
}
impl Gallery {
    pub(super) fn startup(window: &mut Window, cx: &mut Context<AppRoot>) -> Option<Self> {
        if std::env::var("OPENLEAF_VISUAL").as_deref() != Ok("1") {
            return None;
        }
        Some(Self::new(window, cx))
    }
    pub(super) fn new(window: &mut Window, cx: &mut Context<AppRoot>) -> Self {
        let search =
            cx.new(|cx| input::InputState::new(window, cx).placeholder("Buscar plantillas"));
        let change = cx.subscribe(&search, |_, _, _: &input::InputEvent, cx| cx.notify());
        Self {
            search,
            _change: change,
        }
    }
}
const BLANK: &str =
    "\\documentclass[11pt,a4paper]{article}\n\\begin{document}\n\n\\end{document}\n";
const LETTER: &str = "\\documentclass[11pt,a4paper]{article}\n\\pagestyle{empty}\n\\begin{document}\nNombre y apellidos\n\nCiudad, fecha\n\nEstimado equipo:\n\nEscribe aquí tu mensaje.\n\nAtentamente,\n\nFirma\n\\end{document}\n";

impl AppRoot {
    fn pick_template(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        cx.spawn_in(window, async move |this, cx| {
            let Some(file) = rfd::AsyncFileDialog::new()
                .set_title("Usar una plantilla personal")
                .add_filter("LaTeX", &["tex"])
                .pick_file()
                .await
            else {
                return;
            };
            let name = file.file_name();
            let data = file.read().await;
            let _ = this.update_in(cx, |root, w, cx| match String::from_utf8(data) {
                Ok(source) if !source.trim().is_empty() => {
                    root.create_from_template(Some((name, source)), w, cx)
                }
                _ => notifications::info(
                    "Elige un archivo .tex con contenido en UTF-8".to_string(),
                    w,
                    cx,
                ),
            });
        })
        .detach();
    }
    pub(super) fn render_gallery(
        &self,
        g: &Gallery,
        cx: &mut Context<Self>,
    ) -> impl IntoElement + use<> {
        let filter = g.search.read(cx).value().trim().to_lowercase();
        let mut cards = h_flex().flex_wrap().gap_4();
        let mut count = 0;
        for (i, (name, caption, source)) in [
            ("Documento en blanco", "", BLANK),
            (
                "Artículo",
                "Título del artículo",
                TemplateId::Article.main_tex(),
            ),
            (
                "Informe",
                "Informe de proyecto",
                TemplateId::Report.main_tex(),
            ),
            (
                "Presentación",
                "Presentación",
                TemplateId::Beamer.main_tex(),
            ),
            ("Carta", "Nombre y apellidos", LETTER),
        ]
        .into_iter()
        .enumerate()
        {
            if !name.to_lowercase().contains(&filter) {
                continue;
            }
            count += 1;
            let mut sheet = v_flex()
                .w(px(144.))
                .h(px(182.))
                .bg(rgb(0xfafbf9))
                .rounded_sm()
                .overflow_hidden()
                .text_color(rgb(0x223633));
            if i == 0 {
                sheet = sheet
                    .items_center()
                    .justify_center()
                    .text_size(px(36.))
                    .text_color(rgb(0x138764))
                    .child("+");
            } else {
                let accent = [0, 0x12624f, 0x355680, 0x684687, 0x885727][i];
                let mut content = v_flex().p_3().gap_2().child(
                    div()
                        .font_family("Cambria")
                        .font_weight(FontWeight::BOLD)
                        .text_size(px(13.))
                        .child(caption),
                );
                for n in 0..if i == 3 { 3 } else { 9 } {
                    content = content.child(
                        div()
                            .h(px(2.))
                            .w(px(if n % 4 == 3 { 68. } else { 114. }))
                            .bg(rgb(0xc4cdcf)),
                    );
                }
                sheet = sheet
                    .child(div().h(px([0., 5., 38., 62., 12.][i])).bg(rgb(accent)))
                    .child(content);
            }
            cards =
                cards.child(
                    v_flex()
                        .id(("template-card", i))
                        .p_2()
                        .gap_2()
                        .rounded_md()
                        .hover(|d| d.bg(rgb(0x28483f)))
                        .cursor_pointer()
                        .child(sheet.id(("preview", i)).on_click(cx.listener(
                            move |root, _, w, cx| {
                                root.create_from_template(Some((name.into(), source.into())), w, cx)
                            },
                        )))
                        .child(Button::new(("template", i)).ghost().label(name).on_click(
                            cx.listener(move |root, _, w, cx| {
                                root.create_from_template(Some((name.into(), source.into())), w, cx)
                            }),
                        )),
                );
        }
        if count == 0 {
            cards = cards.child("No hay plantillas que coincidan.")
        }
        let mut recent = v_flex().gap_1();
        let projects = self.project.recent(&self.settings);
        if projects.is_empty() {
            recent = recent.child("Los proyectos que abras aparecerán aquí.")
        }
        for (i, p) in projects.into_iter().enumerate() {
            let path = p.root;
            recent = recent.child(
                v_flex()
                    .id(("recent-project", i))
                    .p_3()
                    .rounded_md()
                    .cursor_pointer()
                    .hover(|d| d.bg(rgb(0x263933)))
                    .child(p.name)
                    .child(
                        div()
                            .text_sm()
                            .text_color(rgb(0xa6bab5))
                            .child(path.display().to_string()),
                    )
                    .on_click(
                        cx.listener(move |root, _, w, cx| root.open_project(path.clone(), w, cx)),
                    ),
            );
        }
        v_flex()
            .id("visual-start")
            .flex_1()
            .min_h_0()
            .overflow_y_scroll()
            .bg(rgb(0x171e20))
            .text_color(rgb(0xf1f5f4))
            .font_family("Segoe UI Variable")
            .child(
                h_flex()
                    .flex_wrap()
                    .gap_3()
                    .px_6()
                    .py_3()
                    .bg(rgb(0x103e33))
                    .child(
                        div()
                            .flex_1()
                            .text_lg()
                            .font_weight(FontWeight::SEMIBOLD)
                            .child("OpenLeaf Visual"),
                    )
                    .child(
                        Button::new("open-folder").label("Abrir carpeta").on_click(
                            cx.listener(|root, _, w, cx| root.open_project_dialog(w, cx)),
                        ),
                    )
                    .child(
                        Button::new("resume-editor")
                            .label("Volver al editor")
                            .on_click(cx.listener(|root, _, _, cx| {
                                root.gallery = None;
                                cx.notify()
                            })),
                    ),
            )
            .child(
                v_flex()
                    .p_6()
                    .gap_4()
                    .w_full()
                    .max_w(px(1120.))
                    .mx_auto()
                    .child(
                        div()
                            .text_size(px(28.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .child("Nuevo documento"),
                    )
                    .child(
                        h_flex()
                            .flex_wrap()
                            .gap_3()
                            .child(
                                div()
                                    .w(px(260.))
                                    .child(input::Input::new(&g.search).cleanable(true)),
                            )
                            .child(
                                Button::new("personal-template")
                                    .label("Usar plantilla personal (.tex)")
                                    .primary()
                                    .on_click(
                                        cx.listener(|root, _, w, cx| root.pick_template(w, cx)),
                                    ),
                            ),
                    )
                    .child(cards)
                    .child(
                        div()
                            .mt_4()
                            .text_xl()
                            .font_weight(FontWeight::SEMIBOLD)
                            .child("Recientes"),
                    )
                    .child(recent),
            )
    }
}
