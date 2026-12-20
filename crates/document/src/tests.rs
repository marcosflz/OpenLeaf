use super::*;
use std::path::{Path, PathBuf};

const SAMPLE: &str = r"\documentclass[11pt]{article}
\usepackage[T1]{fontenc}
\title{Un \emph{título}}
\author{Ana}

\begin{document}
\maketitle

% Comentario que nadie debe tocar
\begin{abstract}
Resumen breve.
\end{abstract}

\section{Introducción}\label{sec:intro}
Primera línea
de un párrafo en   tres
líneas, con \textbf{negrita} y $x^2$ --- 50\% ``así''.

Ver la sección~\ref{sec:intro}:
\begin{equation}
  E = mc^2
\end{equation}
donde $m$ es la masa.   % nota final

\begin{itemize}
  \item Uno
  \item Dos
    \begin{enumerate}
      \item Dentro
    \end{enumerate}
\end{itemize}

\begin{tabular}{ll} a & b \end{tabular}

\newpage
Último.
\end{document}
Texto tras el final
";

fn open(source: &str) -> Document {
    Document::parse(source).expect("documento")
}

/// Reescribe un texto dentro del JSON de la página, como haría una edición.
fn edited(doc: &Document, from: &str, to: &str) -> serde_json::Value {
    let json = doc.to_pm().to_string();
    assert!(json.contains(from), "no está {from:?} en {json}");
    serde_json::from_str(&json.replacen(from, to, 1)).expect("json")
}

#[test]
fn estructura_reconocida() {
    let doc = open(SAMPLE);
    let kinds: Vec<&str> = doc
        .blocks()
        .map(|block| match block {
            Block::Paragraph { .. } => "p",
            Block::Heading { .. } => "h",
            Block::List { .. } => "l",
            Block::Quote(_) => "q",
            Block::Abstract(_) => "a",
            Block::Title { .. } => "t",
            Block::Box { .. } => "box",
            Block::Raw(_) => "raw",
        })
        .collect();
    assert_eq!(
        kinds,
        ["t", "a", "h", "p", "p", "raw", "p", "l", "raw", "raw", "p"]
    );
}

#[test]
fn abrir_y_guardar_sin_cambios_es_identico() {
    let mut doc = open(SAMPLE);
    let json = doc.to_pm();
    assert_eq!(doc.apply_pm(&json), Ok(false));
    assert_eq!(doc.source(), SAMPLE);
}

#[test]
fn editar_un_parrafo_no_toca_el_resto() {
    let mut doc = open(SAMPLE);
    let json = edited(&doc, "es la masa.", "es la masa en reposo.");
    assert_eq!(doc.apply_pm(&json), Ok(true));
    assert_eq!(
        doc.source(),
        SAMPLE.replace("es la masa.", "es la masa en reposo.")
    );
}

#[test]
fn el_titulo_se_escribe_en_el_preambulo() {
    let mut doc = open(SAMPLE);
    let json = edited(&doc, "\"Ana\"", "\"Ana y Luis\"");
    assert_eq!(doc.apply_pm(&json), Ok(true));
    assert_eq!(doc.source(), SAMPLE.replace("{Ana}", "{Ana y Luis}"));
}

#[test]
fn documento_en_blanco_recibe_parrafos_y_paquetes() {
    let mut doc = open("\\documentclass{article}\n\\begin{document}\n\n\\end{document}\n");
    let json = serde_json::json!({ "type": "doc", "content": [
        { "type": "heading", "attrs": { "level": 1, "numbered": true, "label": null },
          "content": [{ "type": "text", "text": "Uno" }] },
        { "type": "paragraph", "attrs": { "align": null } },
        { "type": "paragraph", "attrs": { "align": "center" }, "content": [
            { "type": "text", "text": "Coste: 5 % de {x}_1 " },
            { "type": "text", "text": "rojo", "marks": [
                { "type": "strong" },
                { "type": "color", "attrs": { "value": "#c00000" } }] }] },
    ]});
    // El párrafo vacío entre el título y el texto es una línea en blanco, como en la página.
    assert_eq!(doc.apply_pm(&json), Ok(true));
    assert_eq!(
        doc.source(),
        "\\documentclass{article}\n% >>> OpenLeaf: añadido por el editor\n\
         \\usepackage{xcolor}\n% <<< OpenLeaf\n\n\\begin{document}\n\\section{Uno}\n\n\\mbox{}\n\n\
         \\begin{center}\nCoste: 5 \\% de \\{x\\}\\_1 \
         \\textcolor[HTML]{C00000}{\\textbf{rojo}}\n\\end{center}\n\\end{document}\n"
    );
    // Volver a aplicar lo mismo no mueve nada ni duplica paquetes.
    let before = doc.source().to_string();
    doc.apply_pm(&json).expect("aplicar");
    assert_eq!(doc.source(), before);
}

#[test]
fn caracteres_especiales_sobreviven() {
    let text = r#"a\b ~ ^ "cita" [x] 100% & $ # _ {} — – “ok” … ¿qué? áñü"#;
    let mut doc = open("\\begin{document}\n\\end{document}");
    doc.apply(vec![Block::paragraph(vec![Inline::text(text)])]);
    let back: Vec<_> = doc.blocks().cloned().collect();
    assert_eq!(back, [Block::paragraph(vec![Inline::text(text)])]);
}

#[test]
fn texto_tras_un_comando_no_se_pega() {
    let mut doc = open("\\begin{document}\nUsa \\LaTeX, siempre.\n\\end{document}");
    let json = edited(&doc, ", siempre.", "bien");
    doc.apply_pm(&json).expect("aplicar");
    assert!(doc.source().contains("\\LaTeX{}bien"), "{}", doc.source());
}

#[test]
fn acentos_antiguos_y_finales_de_linea_windows() {
    let source = "\\begin{document}\r\nCanci\\'on espa\\~nola.\r\n\r\nOtra.\r\n\\end{document}\r\n";
    let mut doc = open(source);
    assert!(doc.to_pm().to_string().contains("Canción española."));
    let json = edited(&doc, "Otra.", "Otra más.");
    doc.apply_pm(&json).expect("aplicar");
    assert_eq!(doc.source(), source.replace("Otra.", "Otra más."));
}

#[test]
fn listas_con_comentarios_quedan_protegidas() {
    let source =
        "\\begin{document}\n\\begin{itemize}\n % ojo\n \\item A\n\\end{itemize}\n\\end{document}";
    assert!(matches!(open(source).blocks().next(), Some(Block::Raw(_))));
}

#[test]
fn sin_cuerpo_es_error() {
    assert_eq!(
        Document::parse("solo texto").err(),
        Some(DocumentError::NoBody)
    );
}

fn tex_files(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(dir).expect("directorio").flatten() {
        let path = entry.path();
        if path.is_dir() {
            tex_files(&path, out);
        } else if path.extension().is_some_and(|ext| ext == "tex") {
            out.push(path);
        }
    }
}

/// Plantillas y proyectos de prueba, incluidos los rotos.
fn corpus() -> Vec<(PathBuf, String)> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let mut files = Vec::new();
    tex_files(&root.join("fixtures/projects"), &mut files);
    tex_files(&root.join("assets/templates"), &mut files);
    assert!(files.len() >= 7, "{files:?}");
    let mut out: Vec<_> = files
        .into_iter()
        .map(|path| {
            let text = std::fs::read_to_string(&path).expect("tex");
            (path, text)
        })
        .collect();
    out.push(("SAMPLE".into(), SAMPLE.into()));
    out
}

#[test]
fn corpus_ida_y_vuelta_identica() {
    for (path, text) in corpus() {
        let mut doc = open(&text);
        let json = doc.to_pm();
        assert_eq!(doc.apply_pm(&json), Ok(false), "{}", path.display());
        assert_eq!(doc.source(), text, "{}", path.display());
    }
}

/// Generador determinista (xorshift).
struct Random(u64);

impl Random {
    fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % n.max(1) as u64) as usize
    }
}

/// Inserta, borra, cambia y mueve bloques al azar. Los demás conservan sus bytes y el
/// modelo resultante es el pedido.
#[test]
fn ediciones_aleatorias_conservan_lo_ajeno() {
    let mut random = Random(0x9E37_79B9_7F4A_7C15);
    for (path, text) in corpus() {
        for round in 0..200 {
            let mut doc = open(&text);
            let original: Vec<(Block, String)> = doc
                .blocks
                .iter()
                .map(|(block, range)| (block.clone().canonical(), text[range.clone()].into()))
                .collect();
            let mut blocks: Vec<Block> = original.iter().map(|(block, _)| block.clone()).collect();
            for _ in 0..1 + random.below(3) {
                let at = random.below(blocks.len()).min(blocks.len());
                let new = Block::paragraph(vec![Inline::text(format!("Nuevo {round} & más"))]);
                match random.below(4) {
                    0 => blocks.insert(at, new),
                    1 if !blocks.is_empty() => drop(blocks.remove(at)),
                    2 if !blocks.is_empty() => blocks[at] = new,
                    3 if !blocks.is_empty() => {
                        let block = blocks.remove(at);
                        blocks.insert(random.below(blocks.len() + 1), block);
                    }
                    _ => {}
                }
            }
            let expected = canonical_blocks(blocks);
            doc.apply(expected.clone());
            let got: Vec<Block> = doc.blocks().cloned().map(Block::canonical).collect();
            assert_eq!(
                got,
                expected,
                "{} #{round}\n{}",
                path.display(),
                doc.source()
            );
            let preamble = scan::preamble(&text, doc.body.start.min(text.len()));
            assert!(
                doc.source()
                    .starts_with(&text[preamble.start..preamble.end.min(20)])
            );
            // Todo comentario del cuerpo sigue en el archivo salvo si iba dentro de un bloque
            // borrado o sustituido.
            for (block, bytes) in &original {
                let before = original.iter().filter(|(b, _)| b == block).count();
                let after = expected.iter().filter(|b| *b == block).count();
                // Los movidos se vuelven a escribir; los que no se movieron, no.
                if before == 1 && after == 1 && matches!(block, Block::Raw(_)) {
                    assert!(
                        doc.source().contains(bytes.trim()),
                        "{} #{round}: {bytes}",
                        path.display()
                    );
                }
            }
        }
    }
}

#[test]
fn las_hojas_entran_en_listas_y_citas() {
    let document = Document::parse(
        "\\title{T}\n\\begin{document}\n\\maketitle\n\\section{Uno}\nTexto.\n\n\
         \\begin{itemize}\n\\item a\n\\item b\n\n c\n\\begin{enumerate}\n\\item d\n\\end{enumerate}\n\
         \\item\n\\end{itemize}\n\\begin{quote}\nq\n\\end{quote}\n\\newpage\n\\end{document}\n",
    )
    .expect("documento");
    let leaves: Vec<&str> = document
        .leaves()
        .into_iter()
        .map(|leaf| &document.source()[leaf.range])
        .collect();
    assert_eq!(
        leaves,
        [
            "\\maketitle",
            "\\section{Uno}",
            "Texto.",
            "a",
            "b",
            "c",
            "d",
            "q",
            "\\newpage"
        ]
    );
}

/// Texto y formatos al azar, con los signos que LaTeX interpreta.
fn random_inlines(random: &mut Random) -> Vec<Inline> {
    const PIECES: [&str; 34] = [
        "a", "B ", "ñ", " ", "-", "--", "—", "–", "`", "'", "“", "”", "\"", "<", ">", "|", "{",
        "}", "\\", "~", "^", "%", "&", "$", "#", "_", "[", "]", "*", "?", "!", ",", "…", "\u{a0}",
    ];
    const RAW: [&str; 5] = [
        r"$x^2$",
        r"\LaTeX{}",
        r"\ref{uno}",
        r"\footnote{Nota.}",
        r"\(a\)",
    ];
    (0..1 + random.below(6))
        .map(|_| {
            let kind = match random.below(8) {
                0 => InlineKind::Break,
                1 => InlineKind::Raw(RAW[random.below(RAW.len())].into()),
                _ => InlineKind::Text(
                    (0..1 + random.below(6))
                        .map(|_| PIECES[random.below(PIECES.len())])
                        .collect(),
                ),
            };
            let mut on = || random.below(5) == 0;
            let marks = Marks {
                strong: on(),
                underline: on(),
                strike: on(),
                code: on(),
                sub: on(),
                em: on().then(|| "emph".into()),
                color: on().then(|| "#C00000".into()),
                highlight: on().then(|| "yellow".into()),
                size: on().then(|| if on() { "large" } else { "14" }.into()),
                ..Marks::default()
            };
            Inline { kind, marks }
        })
        .collect()
}

/// Escribir cualquier cosa y volver a leerla da lo mismo.
#[test]
fn todo_texto_sobrevive_a_latex() {
    let mut random = Random(0xD1B5_4A32_D192_ED77);
    for round in 0..20_000 {
        let block = Block::paragraph(random_inlines(&mut random)).canonical();
        let Block::Paragraph { content, .. } = &block else {
            unreachable!()
        };
        // Solo comandos o solo saltos: al leerlo es un bloque protegido.
        let text =
            |inline: &Inline| matches!(&inline.kind, InlineKind::Text(t) if !t.trim().is_empty());
        // Nada se imprime si un formato solo contiene espacios.
        let hollow = content.iter().any(|inline| {
            inline.marks != Marks::default()
                && (matches!(&inline.kind, InlineKind::Text(t) if t.trim().is_empty())
                    || inline.kind == InlineKind::Break)
        });
        if hollow || !content.iter().any(text) {
            continue;
        }
        let mut doc = open("\\begin{document}\n\\end{document}");
        doc.apply(vec![block.clone()]);
        let back: Vec<Block> = doc.blocks().cloned().map(Block::canonical).collect();
        assert_eq!(back, [block], "#{round}\n{}", doc.source());
    }
}

/// Estropea un archivo como lo haría alguien a medio escribir.
fn broken(text: &str, random: &mut Random) -> String {
    let body = text.find("\\begin{document}").map_or(0, |at| at + 16);
    let end = text.rfind("\\end{document}").unwrap_or(text.len());
    let mut out = text.to_string();
    for _ in 0..1 + random.below(3) {
        let mut at = body + random.below(end - body);
        while !out.is_char_boundary(at) {
            at -= 1;
        }
        if random.below(2) == 0 {
            let extra = [
                "{",
                "}",
                "$",
                "\\",
                "\\begin{x}",
                "\\end{itemize}",
                "%",
                "\\item",
                "[",
            ];
            out.insert_str(at, extra[random.below(extra.len())]);
        } else {
            let stop = at
                + out[at..]
                    .chars()
                    .take(1 + random.below(12))
                    .map(char::len_utf8)
                    .sum::<usize>();
            out.replace_range(at..stop, "");
        }
    }
    out
}

/// Escribir en un párrafo no cambia ni un byte de los demás, tampoco en archivos rotos.
#[test]
fn editar_un_bloque_conserva_todos_los_bytes_ajenos() {
    let mut random = Random(0x2545_F491_4F6C_DD1D);
    for (path, original) in corpus() {
        for round in 0..300 {
            let text = if round % 2 == 0 {
                original.clone()
            } else {
                broken(&original, &mut random)
            };
            let Ok(mut doc) = Document::parse(text.as_str()) else {
                continue;
            };
            let json = doc.to_pm();
            assert_eq!(doc.apply_pm(&json), Ok(false), "{}", path.display());
            assert_eq!(doc.source(), text);
            let mut blocks: Vec<Block> = doc.blocks().cloned().collect();
            let paragraphs: Vec<usize> = (0..blocks.len())
                .filter(|at| matches!(&blocks[*at], Block::Paragraph { content, .. } if !content.is_empty()))
                .collect();
            if paragraphs.is_empty() {
                continue;
            }
            let at = paragraphs[random.below(paragraphs.len())];
            let Block::Paragraph { content, .. } = &mut blocks[at] else {
                unreachable!()
            };
            let place = random.below(content.len() + 1);
            content.insert(place, Inline::text(" nuevo "));
            let range = doc.blocks[at].1.clone();
            let body = doc.body.start;
            doc.apply(blocks);
            let (before, after) = (&text[body..range.start], &text[range.end..]);
            let source = doc.source();
            let context = || {
                let common = source.len() - after.len().min(source.len());
                format!(
                    "{} #{round}\n--- antes\n{}\n--- después\n{}",
                    path.display(),
                    &text[range.clone()],
                    &source[source.floor_char_boundary(common.saturating_sub(300))..]
                )
            };
            // En un archivo roto puede hacer falta separar los bloques con líneas en blanco.
            let view = |text: &str| -> String {
                if round % 2 == 0 {
                    text.into()
                } else {
                    text.split_whitespace().collect()
                }
            };
            let (source_view, before, after) = (view(source), view(before), view(after));
            assert!(source_view.ends_with(&after), "{}", context());
            assert!(source_view.contains(&before), "{}", context());
            assert!(source_view.contains("nuevo"), "{}", context());
        }
    }
}

#[test]
fn editar_una_palabra_respeta_las_lineas_y_los_elementos_vecinos() {
    let mut doc = open(SAMPLE);
    let json = edited(&doc, "un párrafo en tres", "un buen párrafo en tres");
    doc.apply_pm(&json).expect("aplicar");
    let json = edited(&doc, "Dentro", "Muy dentro");
    doc.apply_pm(&json).expect("aplicar");
    assert_eq!(
        doc.source(),
        SAMPLE
            .replace("de un párrafo", "de un buen párrafo")
            .replace("Dentro", "Muy dentro")
    );
}

#[test]
fn tamano_resaltado_y_simbolos() {
    let mut doc = open(
        "\\documentclass{article}\n\\begin{document}\n{\\large\\bfseries Hola\\par}\n\n\
         Un {\\small dos} \\hl{tres}.\n\\end{document}\n",
    );
    let sizes: Vec<_> = doc
        .blocks()
        .flat_map(|block| match block {
            Block::Paragraph { content, .. } => content.clone(),
            _ => Vec::new(),
        })
        .map(|inline| {
            (
                inline.marks.size,
                inline.marks.highlight,
                inline.marks.strong,
            )
        })
        .collect();
    assert_eq!(sizes[0], (Some("large".into()), None, true));
    assert_eq!(sizes[2], (Some("small".into()), None, false));
    assert_eq!(sizes[4], (None, Some("yellow".into()), false));

    let marks = |size: Option<&str>, highlight: Option<&str>| Marks {
        size: size.map(Into::into),
        highlight: highlight.map(Into::into),
        ..Marks::default()
    };
    let inline = |text: &str, marks| Inline {
        kind: InlineKind::Text(text.into()),
        marks,
    };
    doc.apply(vec![
        Block::paragraph(vec![inline("Todo → 😀", marks(Some("14"), None))]),
        Block::paragraph(vec![inline("x ≤ y", marks(None, Some("green")))]),
    ]);
    let source = doc.source();
    for part in [
        "{\\fontsize{14}{16.8}\\selectfont Todo → 😀\\par}",
        "\\resaltado{green}{x ≤ y}",
        "\\usepackage{fix-cm}",
        "\\usepackage{xcolor}",
        "\\usepackage[normalem]{ulem}",
        "\\newcommand{\\resaltado}",
        "\\DeclareUnicodeCharacter{2264}{\\ensuremath{\\leq}}",
        "\\DeclareUnicodeCharacter{1F600}",
    ] {
        assert!(source.contains(part), "falta {part} en\n{source}");
    }
    assert!(!source.contains("{2192}"), "T1 ya conoce la flecha");
}

#[test]
fn los_ajustes_se_escriben_en_el_preambulo_y_se_deshacen() {
    let source = "\\documentclass[11pt,a4paper]{article}\r\n\\usepackage{lmodern}\r\n\
        \\usepackage[spanish,es-noshorthands]{babel}\r\n\r\n\\begin{document}\r\nHola\r\n\\end{document}\r\n";
    let mut doc = open(source);
    let first = doc.settings();
    assert_eq!(
        first,
        Settings {
            language: Some("es".into()),
            font: Some("modern".into()),
            size: Some(11),
            spacing: Some("1".into()),
            paper: Some("a4".into()),
            orientation: Some("portrait".into()),
            margins: Some(String::new()),
            indent: Some(String::new()),
            gap: Some(String::new()),
            headings: Some(String::new()),
            numbers: Some("bottom-center|arabic|1|all|#".into()),
        }
    );
    for (font, language, size, spacing) in [
        ("times", "en", 12, "1.5"),
        ("helvetica", "fr", 10, "2"),
        ("modern", "es", 11, "1"),
        ("helvetica", "es", 11, "1.15"),
        ("times", "pt-BR", 12, "1"),
    ] {
        let wanted = Settings {
            language: Some(language.into()),
            font: Some(font.into()),
            size: Some(size),
            spacing: Some(spacing.into()),
            ..first.clone()
        };
        doc.apply_settings(&wanted);
        assert_eq!(doc.settings(), wanted, "{}", doc.source());
        assert!(!doc.source().replace("\r\n", "").contains('\n'));
    }
    assert!(doc.apply_settings(&first));
    assert_eq!(doc.source(), source, "volver atrás no deja rastro");

    // Un documento sin idioma ni opciones.
    let mut doc = open("\\documentclass{article}\n\\begin{document}\n\\end{document}");
    let before = doc.source().to_string();
    let first = doc.settings();
    assert_eq!((first.language.clone(), first.size), (None, Some(10)));
    doc.apply_settings(&Settings {
        language: Some("es".into()),
        spacing: Some("1.5".into()),
        ..first.clone()
    });
    assert!(doc.source().contains("[spanish,es-noshorthands]{babel}"));
    assert!(doc.source().contains("\\linespread{1.5}"));
    doc.apply_settings(&first);
    assert_eq!(doc.source(), before);
}

#[test]
fn pagina_parrafos_y_titulos_se_escriben_y_se_deshacen() {
    let with = |first: &Settings, change: &dyn Fn(&mut Settings)| {
        let mut next = first.clone();
        change(&mut next);
        next
    };
    // Con `geometry` cargado por el documento.
    let source = "\\documentclass[11pt,a4paper]{article}\r\n\\usepackage[margin=3cm]{geometry}\r\n\r\n\\begin{document}\r\nHola\r\n\\end{document}\r\n";
    let mut doc = open(source);
    let first = doc.settings();
    assert_eq!(
        (
            first.paper.as_deref(),
            first.orientation.as_deref(),
            first.margins.as_deref()
        ),
        (Some("a4"), Some("portrait"), Some("3,3,3,3"))
    );
    let wanted = with(&first, &|s| {
        s.paper = Some("a5".into());
        s.orientation = Some("landscape".into());
        s.margins = Some("1.27,1.27,1.27,1.27".into());
        s.indent = Some("0pt".into());
        s.gap = Some("6pt".into());
        s.headings = Some("2F5496".into());
    });
    assert!(doc.apply_settings(&wanted));
    assert_eq!(doc.settings(), wanted, "{}", doc.source());
    for part in [
        "\\geometry{a5paper,landscape,top=1.27cm,bottom=1.27cm,left=1.27cm,right=1.27cm}",
        "\\setlength{\\parindent}{0pt}",
        "\\setlength{\\parskip}{6pt}",
        "\\usepackage{titlesec}",
        "\\usepackage{xcolor}\\definecolor{colortitulos}{HTML}{2F5496}",
        "\\titleformat*{\\section}{\\normalfont\\Large\\bfseries\\color{colortitulos}}",
    ] {
        assert!(
            doc.source().contains(part),
            "falta {part} en\n{}",
            doc.source()
        );
    }
    assert!(
        !doc.source().contains("\\usepackage{geometry}"),
        "ya estaba cargado"
    );
    assert!(
        !doc.source().contains("chapter"),
        "un artículo no tiene capítulos"
    );
    assert!(!doc.source().replace("\r\n", "").contains('\n'));
    // Cambiar solo una cosa deja las demás.
    let narrow = with(&wanted, &|s| s.orientation = Some("portrait".into()));
    doc.apply_settings(&narrow);
    assert_eq!(doc.settings(), narrow, "{}", doc.source());
    assert!(doc.apply_settings(&first));
    assert_eq!(doc.source(), source, "volver atrás no deja rastro");

    // Sin `geometry`: se carga en el bloque del editor y se va al volver.
    let source =
        "\\documentclass[11pt,a4paper]{report}\n\\begin{document}\nHola\n\\end{document}\n";
    let mut doc = open(source);
    let first = doc.settings();
    assert_eq!(first.margins.as_deref(), Some(""));
    let wanted = with(&first, &|s| {
        s.paper = Some("letter".into());
        s.margins = Some("2.5,2.5,3,3".into());
        s.headings = Some("1f3a68".into());
    });
    doc.apply_settings(&wanted);
    let read = doc.settings();
    assert_eq!(
        read.margins.as_deref(),
        Some("2.5,2.5,3,3"),
        "{}",
        doc.source()
    );
    assert_eq!(read.paper.as_deref(), Some("letter"));
    assert_eq!(read.headings.as_deref(), Some("1F3A68"));
    assert!(
        doc.source()
            .contains("\\usepackage{geometry}\n\\geometry{letterpaper,top=2.5cm")
    );
    assert!(doc.source().contains("\\titleformat{\\chapter}[display]"));
    doc.apply_settings(&first);
    assert_eq!(doc.source(), source, "volver atrás no deja rastro");
}

#[test]
fn el_color_de_los_titulos_no_se_lleva_el_xcolor_del_texto() {
    let mut doc = open("\\documentclass{article}\n\\begin{document}\nHola\n\\end{document}\n");
    let first = doc.settings();
    doc.apply_settings(&Settings {
        headings: Some("C00000".into()),
        ..first.clone()
    });
    // El texto pasa a usar color: `xcolor` ya está cargado por la línea de los títulos.
    let colored = Marks {
        color: Some("red".into()),
        ..Marks::default()
    };
    let mut blocks: Vec<Block> = doc.blocks().cloned().collect();
    blocks.push(Block::paragraph(vec![Inline {
        kind: InlineKind::Text("rojo".into()),
        marks: colored,
    }]));
    doc.apply(blocks);
    doc.apply_settings(&first);
    assert!(
        doc.source().contains("\\usepackage{xcolor}"),
        "{}",
        doc.source()
    );
    assert!(!doc.source().contains("titlesec"), "{}", doc.source());
}

#[test]
fn ajustes_que_fija_el_propio_documento() {
    let read = |preamble: &str| {
        open(&format!(
            "{preamble}\n\\begin{{document}}\n\\end{{document}}"
        ))
        .settings()
    };
    let fontspec = read("\\documentclass{scrartcl}\n\\usepackage{fontspec}");
    assert_eq!((fontspec.font, fontspec.size), (None, None));
    let own = read(
        "\\documentclass{book}\n\\usepackage{mathpazo}\n%\\linespread{3}\n\\onehalfspacing\n\\usepackage[spanish,english]{babel}",
    );
    assert_eq!(own.font.as_deref(), Some("other"));
    assert_eq!(own.spacing.as_deref(), Some("1.25"));
    assert_eq!(own.language.as_deref(), Some("en"));
    let scaled = read(
        "\\documentclass{article}\n\\usepackage[scale=0.8]{geometry}\n\\usepackage{parskip}\n\\usepackage{titlesec}",
    );
    assert_eq!(scaled.margins, None);
    assert_eq!((scaled.indent, scaled.gap), (None, None));
    assert_eq!(scaled.headings, None);
    assert_eq!(scaled.paper.as_deref(), Some("letter"));
    let slides = read("\\documentclass{beamer}");
    assert_eq!(
        (slides.paper, slides.margins, slides.headings),
        (None, None, None)
    );
    let parts = read(
        "\\documentclass{article}\n\\usepackage[paper=a5paper,hmargin={2cm,3cm},vmargin=1in]{geometry}\n\\setlength{\\parindent}{1.5em}",
    );
    assert_eq!(parts.paper.as_deref(), Some("a5"));
    assert_eq!(parts.margins.as_deref(), Some("2.54,2.54,2,3"));
    assert_eq!(parts.indent.as_deref(), Some("1.5em"));
}

#[test]
fn indices_dentro_de_subrayado_o_resaltado_van_en_una_caja() {
    // `ulem` no admite `\textsubscript` suelto: LaTeX da «Extra }».
    let text = |text: &str, marks: Marks| Inline {
        kind: InlineKind::Text(text.into()),
        marks,
    };
    let highlight = Marks {
        highlight: Some("yellow".into()),
        ..Marks::default()
    };
    let sub = Marks {
        sub: true,
        ..highlight.clone()
    };
    let sup = Marks {
        sup: true,
        underline: true,
        ..Marks::default()
    };
    let content = vec![
        text("H", highlight.clone()),
        text("2", sub),
        text("O y m", highlight),
        text("2", sup),
        text(" y x", Marks::default()),
        text(
            "i",
            Marks {
                sub: true,
                ..Marks::default()
            },
        ),
    ];
    let latex = crate::emit::inlines(&content);
    assert_eq!(
        latex,
        "\\resaltado{yellow}{H\\mbox{\\textsubscript{2}}O y m}\\uline{\\mbox{\\textsuperscript{2}}} y x\\textsubscript{i}"
    );
    assert_eq!(crate::parse::inlines(&latex), content);
}

#[test]
fn los_objetos_insertados_cargan_sus_paquetes() {
    let mut doc = open(
        "\\documentclass{article}\n\\usepackage{graphicx}\n\\begin{document}\nHola\n\\end{document}\n",
    );
    let link = Inline {
        kind: InlineKind::Raw("\\href{https://example.org}{web}".into()),
        marks: Marks::default(),
    };
    doc.apply(vec![
        Block::paragraph(vec![link]),
        Block::Raw("\\begin{figure}[htbp]\n\\centering\n\\includegraphics[width=0.8\\linewidth]{figuras/a.png}\n\\end{figure}".into()),
        Block::Raw("\\begin{equation}\nA = \\begin{pmatrix} 1 & 0 \\\\ 0 & 1 \\end{pmatrix}\n\\end{equation}".into()),
    ]);
    let source = doc.source();
    assert!(source.contains("\\usepackage{amsmath}"), "{source}");
    assert!(
        source.contains("\\usepackage[hidelinks]{hyperref}"),
        "{source}"
    );
    // Ya lo carga el documento: no se repite.
    assert_eq!(source.matches("graphicx").count(), 1, "{source}");
}

#[test]
fn escribir_en_un_documento_vacio_deja_cada_cosa_en_su_linea() {
    let mut doc = open("\\documentclass{article}\n\\begin{document}\n\n\\end{document}\n");
    let text = |text: &str| Inline {
        kind: InlineKind::Text(text.into()),
        marks: Marks::default(),
    };
    doc.apply(vec![Block::paragraph(vec![text("Primer párrafo.")])]);
    assert!(
        doc.source()
            .contains("\\begin{document}\nPrimer párrafo.\n\\end{document}"),
        "{}",
        doc.source()
    );
    doc.apply(vec![
        Block::paragraph(vec![text("Primer párrafo.")]),
        Block::paragraph(vec![text("Segundo.")]),
    ]);
    assert!(
        doc.source()
            .contains("Primer párrafo.\n\nSegundo.\n\\end{document}"),
        "{}",
        doc.source()
    );
}

#[test]
fn las_lineas_en_blanco_de_la_pagina_llegan_al_pdf_y_vuelven() {
    let mut doc = open("\\documentclass{article}\n\\begin{document}\nUno.\n\\end{document}\n");
    let paragraph = |text: &str| {
        if text.is_empty() {
            serde_json::json!({ "type": "paragraph" })
        } else {
            serde_json::json!({ "type": "paragraph", "content": [{ "type": "text", "text": text }] })
        }
    };
    // Intro tres veces y después más texto; al final, dos párrafos vacíos más.
    let json = serde_json::json!({
        "type": "doc",
        "content": [
            paragraph("Uno."), paragraph(""), paragraph(""), paragraph(""), paragraph("Dos."),
            paragraph(""), paragraph(""),
        ],
    });
    assert_eq!(doc.apply_pm(&json), Ok(true));
    assert!(
        doc.source()
            .contains("Uno.\n\n\\mbox{}\n\n\\mbox{}\n\n\\mbox{}\n\nDos.\n\\end{document}"),
        "{}",
        doc.source()
    );
    // Al volver a abrir son otra vez párrafos vacíos, y los del final no dejan rastro.
    let again = open(doc.source());
    let page = again.to_pm();
    let content = page["content"].as_array().expect("contenido");
    assert_eq!(content.len(), 5, "{page}");
    assert!(
        content[1..4]
            .iter()
            .all(|p| p["type"] == "paragraph" && p["content"].as_array().is_none_or(Vec::is_empty)),
        "{page}"
    );
    // LaTeX coloca cada línea en blanco como un párrafo.
    assert_eq!(
        again
            .leaves()
            .iter()
            .filter(|leaf| leaf.kind == LeafKind::Paragraph)
            .count(),
        5
    );
    // Lo mismo, desde la página: nada cambia.
    let mut same = again.clone();
    assert_eq!(same.apply_pm(&page), Ok(false));
    // Sin texto detrás, nada que escribir.
    let mut empty = open("\\documentclass{article}\n\\begin{document}\n\n\\end{document}\n");
    let json = serde_json::json!({ "type": "doc", "content": [paragraph(""), paragraph("")] });
    assert_eq!(empty.apply_pm(&json), Ok(false));
}

#[test]
fn aceptar_una_propuesta_la_escribe_tal_cual() {
    let proposal = "\\documentclass{article}\n\\begin{document}\n{\\color{red}\\rule{\\linewidth}{2mm}}\\par\n\\noindent\n\\begin{minipage}[t]{0.3\\textwidth}\nLateral.\n\\end{minipage}\\hfill\n\\begin{minipage}[t]{0.6\\textwidth}\nPrincipal.\n\\end{minipage}\n\\end{document}\n";
    let mut doc = open("\\documentclass{article}\n\\begin{document}\n\n\\end{document}\n");
    let page = open(proposal).to_pm();
    // Sin la propuesta, las columnas van seguidas, cada parte en su línea…
    let mut plain = doc.clone();
    plain.apply_pm(&page).unwrap();
    assert!(plain.source().contains("\\end{minipage}\n\\hfill\n"));
    // …y con ella, se escriben como estaban.
    assert!(doc.apply_pm_from(&page, Some(proposal)).unwrap());
    assert_eq!(doc.source(), proposal);
    // Un cambio después del aceptado solo toca su bloque.
    let edited = edited(&doc, "Principal.", "Principal y más.");
    doc.apply_pm(&edited).unwrap();
    assert_eq!(
        doc.source(),
        proposal.replace("Principal.", "Principal y más.")
    );
}

#[test]
fn las_minipage_seguidas_son_columnas_editables() {
    let source = "\\documentclass{article}\n\\begin{document}\n\\noindent\n\\begin{minipage}[t]{0.3\\textwidth}\n\\section*{Contacto}\nCorreo y teléfono.\n\\begin{itemize}\n\\item Inglés\n\\end{itemize}\n\\end{minipage}\\hfill\n\\begin{minipage}[t]{0.65\\textwidth}\n\\section*{Perfil}\nTexto del perfil.\n\\end{minipage}\n\nDespués.\n\\end{document}\n";
    let doc = open(source);
    let page = doc.to_pm();
    let columns = &page["content"][0];
    assert_eq!(columns["type"], "columns");
    let kinds: Vec<&str> = columns["content"]
        .as_array()
        .unwrap()
        .iter()
        .map(|node| node["type"].as_str().unwrap())
        .collect();
    assert_eq!(kinds, ["raw_block", "box", "raw_block", "box"]);
    assert_eq!(columns["content"][1]["attrs"]["width"], 30.0);
    assert_eq!(columns["content"][1]["content"][0]["type"], "heading");
    // La fila, lo que hay en sus columnas y lo de después.
    let leaves: Vec<_> = doc.leaves().iter().map(|l| (l.kind, l.inside)).collect();
    use LeafKind::{Box, Heading, Paragraph};
    assert_eq!(
        leaves,
        [
            (Box, false),
            (Heading, true),
            (Paragraph, true),
            (Paragraph, true),
            (Heading, true),
            (Paragraph, true),
            (Paragraph, false),
        ]
    );
    // Sin cambios, idéntico; un cambio dentro de una columna solo toca su texto.
    let mut same = doc.clone();
    assert!(!same.apply_pm(&page).unwrap());
    let mut edited_doc = doc.clone();
    let page = edited(&doc, "Texto del perfil.", "Otro perfil.");
    assert!(edited_doc.apply_pm(&page).unwrap());
    assert_eq!(
        edited_doc.source(),
        source.replace("Texto del perfil.", "Otro perfil.")
    );
}

#[test]
fn una_minipage_con_comentarios_sigue_protegida() {
    let doc = open(
        "\\documentclass{article}\n\\begin{document}\n\\begin{minipage}{5cm}\n% nota\nTexto.\n\\end{minipage}\n\\end{document}\n",
    );
    assert!(matches!(doc.blocks().next(), Some(Block::Raw(_))));
}

/// Lo que escribe el asistente para un CV: grupos con color propio, llaves solo para proteger
/// un corchete y `\hfill` delante de un grupo.
const CV: &str = "\\documentclass{article}\n\\usepackage{xcolor}\n\\definecolor{cvgray}{HTML}{6B6B6B}\n\\begin{document}\n\\noindent\\begin{minipage}[t]{0.29\\textwidth}\n\\section*{CONTACTO}\n{\\small\\bfseries\\color{cvgray} TELÉFONO}\\\\\n{[Teléfono]}\\\\[4pt]\n{\\small\\bfseries\\color{cvgray} CORREO}\\\\\n{[correo@ejemplo.com]}\n\n\\section*{IDIOMAS}\n{[Idioma 1]}\\hfill{\\color{cvgray} [Nivel]}\n\\end{minipage}\\hfill\\begin{minipage}[t]{0.66\\textwidth}\n\\section*{PERFIL}\n{[Breve descripción.]}\n\n\\subsection*{[Puesto]\\hfill{\\small\\color{cvgray} [Fechas]}}\n{\\small\\itshape\\color{cvgray} [Empresa, ciudad]}\n\\begin{itemize}\n\\item {[Logro]}\n\\end{itemize}\n\\end{minipage}\n\\end{document}\n";

#[test]
fn un_cv_del_asistente_se_edita_entero() {
    let doc = open(CV);
    let raw: Vec<String> = doc
        .to_pm()
        .to_string()
        .match_indices("\"raw_block\"")
        .map(|(at, _)| at.to_string())
        .collect();
    assert_eq!(raw.len(), 2, "solo \\noindent y \\hfill entre las columnas");
    let mut same = doc.clone();
    assert!(!same.apply_pm(&doc.to_pm()).unwrap());
    let mut edited_doc = doc.clone();
    let page = edited(&doc, "[Breve descripción.]", "Ingeniera de datos.");
    assert!(edited_doc.apply_pm(&page).unwrap());
    assert_eq!(
        edited_doc.source(),
        CV.replace("{[Breve descripción.]}", "Ingeniera de datos.")
    );
}

#[test]
fn un_corchete_tras_un_salto_no_es_parte_del_salto() {
    let source = "\\documentclass{article}\n\\begin{document}\nUno\\\\\n{[dos]}\n\\end{document}\n";
    let doc = open(source);
    let mut edited_doc = doc.clone();
    let page = edited(&doc, "Uno", "Una");
    assert!(edited_doc.apply_pm(&page).unwrap());
    assert!(
        edited_doc.source().contains("Una\\\\\n{[}dos]"),
        "{}",
        edited_doc.source()
    );
    let again = open(edited_doc.source());
    assert_eq!(again.to_pm(), edited_doc.to_pm());
}

#[test]
fn los_colores_del_documento_llegan_a_la_pagina() {
    let doc = open(CV);
    // El orden de las claves depende de las características de serde_json en el workspace.
    let json = doc.to_pm().to_string();
    let mark = json.find(r#""value":"cvgray""#).expect("color");
    let around = &json[mark.saturating_sub(40)..(mark + 40).min(json.len())];
    assert!(around.contains(r##""css":"#6B6B6B""##), "{around}");
    let colors = crate::pm::defined_colors(
        "\\definecolor{a}{rgb}{1,0,0.5}\\definecolor{b}{RGB}{1,2,3}\\definecolor{c}{cmyk}{0,0,0,1}",
    );
    assert_eq!(colors["a"], "rgb(255, 0, 128)");
    assert_eq!(colors["b"], "rgb(1, 2, 3)");
    assert!(!colors.contains_key("c"));
}

#[test]
fn lee_el_aspecto_de_los_titulos_de_titlesec() {
    let source = r"\documentclass{article}
\usepackage{xcolor,titlesec}
\definecolor{rojo}{HTML}{aa1122}
\titleformat{\section}[block]% forma
  {\color{rojo}\large\bfseries}
  {}{0pt}{\MakeUppercase}[\titlerule]
\titleformat*{\subsection}{\centering\itshape\color[HTML]{00FF00}}
\titleformat{\subsubsection}{\scshape}{}{0pt}{}
\titlespacing*{\section}{0pt}{10pt plus 2pt}{1em}
\begin{document}
Hola.
\end{document}
";
    let styles = Document::parse(source).expect("documento").heading_styles();
    assert_eq!(styles.len(), 3);
    let first = &styles[0];
    assert_eq!((first.before, first.after), (Some(10.0), Some(10.0)));
    assert!(styles[2].caps && styles[2].before.is_none());
    assert_eq!(first.color.as_deref(), Some("#AA1122"));
    assert_eq!(first.size.as_deref(), Some("large"));
    assert!(first.unnumbered && first.bold && first.uppercase && first.rule && !first.italic);
    let second = &styles[1];
    assert_eq!((second.level, second.align.as_deref()), (2, Some("center")));
    assert_eq!(second.color.as_deref(), Some("#00FF00"));
    assert!(second.italic && !second.bold && !second.rule);
}

#[test]
fn lee_los_espacios_de_enumitem() {
    let style = |line: &str| {
        Document::parse(format!(
            "\\documentclass{{article}}\n{line}\n\\begin{{document}}\n\\end{{document}}\n"
        ))
        .expect("documento")
        .list_style()
    };
    assert_eq!(style(""), None);
    let found = style(r"\setlist[itemize]{leftmargin=*, nosep, topsep=3pt, label=\textbullet}")
        .expect("estilo");
    assert_eq!(
        (found.left, found.item, found.top),
        (Some(13.0), Some(0.0), Some(3.0))
    );
}

#[test]
fn letra_de_palo_seco() {
    let font = |line: &str| {
        Document::parse(format!(
            "\\documentclass{{article}}\n{line}\n\\begin{{document}}\nHola.\n\\end{{document}}\n"
        ))
        .expect("documento")
        .settings()
        .font
    };
    let sans = r"\renewcommand{\familydefault}{\sfdefault}";
    assert_eq!(
        font(&format!(r"\usepackage{{lmodern}}{sans}")).as_deref(),
        Some("sans")
    );
    assert_eq!(
        font(&format!(r"\usepackage{{helvet}}{sans}")).as_deref(),
        Some("helvetica")
    );
    assert_eq!(
        font(&format!(r"\usepackage{{opensans}}{sans}")).as_deref(),
        Some("other")
    );
}

#[test]
fn par_y_minipage_vacia_no_son_codigo() {
    let source = "\\begin{document}\nUno.\\par\n\nDos.\n\n\\noindent\\begin{minipage}[t]{0.3\\textwidth}\n\\end{minipage}\\hfill\\begin{minipage}[t]{0.6\\textwidth}\nTexto.\\par\n\\end{minipage}\n\\end{document}\n";
    let mut document = Document::parse(source).expect("documento");
    let blocks: Vec<Block> = document.blocks().cloned().collect();
    assert!(
        !blocks
            .iter()
            .any(|block| matches!(block, Block::Raw(latex) if latex.contains("par"))),
        "{blocks:?}"
    );
    assert_eq!(
        blocks
            .iter()
            .filter(|block| matches!(block, Block::Box { .. }))
            .count(),
        2
    );
    // Sin cambios, el archivo no se toca; con uno, solo cambia esa palabra.
    let mut page = document.to_pm();
    assert!(!document.apply_pm(&page).expect("página"));
    page["content"][1]["content"][0]["text"] = "Tres.".into();
    assert!(document.apply_pm(&page).expect("página"));
    assert_eq!(document.source(), source.replace("Dos.", "Tres."));
    // Escribir en la columna vacía.
    page["content"][2]["content"][1]["content"][0]["content"] =
        serde_json::json!([{ "type": "text", "text": "Nuevo" }]);
    assert!(document.apply_pm(&page).expect("página"));
    assert!(
        document
            .source()
            .contains("{0.3\\textwidth}\nNuevo\n\\end{minipage}\\hfill"),
        "{}",
        document.source()
    );
}

#[test]
fn un_grupo_con_varios_bloques_se_edita() {
    let source = "\\documentclass{article}\n\\usepackage{graphicx}\n\\definecolor{gris}{HTML}{555555}\n\\begin{document}\n\\begin{minipage}[t]{0.3\\textwidth}\n{\\small\\color{gris}\n\\begin{center}\\includegraphics{a.png}\\end{center}\n\n\\subsection*{Datos}\nUno.\\\\\nDos.\n\\par}\n\\end{minipage}\n\n{\\large Solo un párrafo.}\n\n{\\small Primero.\n\nSegundo.}\n\\end{document}\n";
    let mut document = Document::parse(source).expect("documento");
    let mut page = document.to_pm();
    let group = &page["content"][0]["content"][0]["content"][0];
    assert_eq!(
        (&group["type"], &group["attrs"]["size"]),
        (&"box".into(), &"small".into())
    );
    assert_eq!(group["attrs"]["color"], "#555555");
    assert_eq!(group["content"][1]["type"], "heading");
    assert_eq!(page["content"][1]["type"], "paragraph");
    assert_eq!(page["content"][2]["type"], "box");
    // La fila, el párrafo y los dos del grupo suelto.
    assert_eq!(document.leaves().iter().filter(|l| !l.inside).count(), 4);
    assert!(!document.apply_pm(&page).expect("página"));
    page["content"][0]["content"][0]["content"][0]["content"][2]["content"][0]["text"] =
        "Tres.".into();
    page["content"][2]["content"][1]["content"][0]["text"] = "Último.".into();
    assert!(document.apply_pm(&page).expect("página"));
    assert_eq!(
        document.source(),
        source
            .replace("Uno.", "Tres.")
            .replace("Segundo.", "Último.")
    );
}

#[test]
fn una_fila_de_columnas_nueva_no_lleva_lineas_en_blanco() {
    let source = "\\documentclass{article}\n\\begin{document}\nAntes.\n\\end{document}\n";
    let mut document = Document::parse(source).expect("documento");
    let mut blocks: Vec<Block> = document.blocks().cloned().collect();
    let column = |text: &str| Block::Box {
        env: "minipage".into(),
        args: "[t]{0.48\\textwidth}".into(),
        blocks: vec![Block::paragraph(vec![crate::model::Inline::text(text)])],
        breaks: false,
    };
    blocks.extend([column("Uno."), Block::Raw("\\hfill".into()), column("Dos.")]);
    assert!(document.apply(blocks));
    assert!(document.source().contains(
        "Antes.\n\n\\begin{minipage}[t]{0.48\\textwidth}\nUno.\n\\end{minipage}\n\\hfill\n\\begin{minipage}"
    ));
}

#[test]
fn el_ancho_de_una_columna_puede_ser_una_medida() {
    let page = open("\\documentclass{article}\n\\begin{document}\n\\begin{minipage}[t]{50mm}\nA\n\\end{minipage}\\hfill\n\\begin{minipage}[t]{0.6\\textwidth}\nB\n\\end{minipage}\n\\begin{minipage}{\\ancho}\nC\n\\end{minipage}\n\\end{document}\n").to_pm();
    let widths: Vec<_> = page["content"][0]["content"]
        .as_array()
        .expect("fila")
        .iter()
        .filter(|column| column["type"] == "box")
        .map(|column| column["attrs"]["width"].clone())
        .collect();
    assert_eq!(
        widths,
        [
            serde_json::json!("50mm"),
            60.0.into(),
            serde_json::Value::Null
        ]
    );
}

#[test]
fn un_grupo_que_acaba_en_par_cierra_el_parrafo() {
    let source = "\\documentclass{article}\n\\usepackage{xcolor}\n\\begin{document}\n\\vspace{0pt}\n{\\Huge\\bfseries Nombre\\par}\n{\\large Cargo\\par}\n\\section*{Uno}\nTexto.\n\n\\vspace{0.4ex}\n\\textbf{Dos} \\hfill 2025\n\\end{document}\n";
    let mut document = open(source);
    let kinds = |page: &serde_json::Value| -> Vec<String> {
        let blocks = page["content"].as_array().expect("bloques");
        blocks
            .iter()
            .map(|b| b["type"].as_str().unwrap_or("").to_string())
            .collect()
    };
    let mut page = document.to_pm();
    assert_eq!(
        kinds(&page),
        [
            "raw_block",
            "paragraph",
            "paragraph",
            "heading",
            "paragraph",
            "raw_block",
            "paragraph"
        ]
    );
    assert!(!document.apply_pm(&page).expect("página"));
    page["content"][2]["content"][0]["text"] = "Puesto".into();
    page["content"][6]["content"][0]["text"] = "Tres".into();
    assert!(document.apply_pm(&page).expect("página"));
    assert_eq!(
        document.source(),
        source.replace("Cargo", "Puesto").replace("Dos", "Tres")
    );
    // Sin el tamaño desaparece el `\par`: hace falta otra separación para no juntarse.
    let name = &mut page["content"][1]["content"][0];
    name["marks"] = serde_json::json!([]);
    assert!(document.apply_pm(&page).expect("página"));
    assert_eq!(open(document.source()).to_pm(), document.to_pm());
    assert_eq!(kinds(&document.to_pm()).len(), 7, "{}", document.source());
}

#[test]
fn una_linea_en_blanco_separa_filas_de_columnas() {
    let source = "\\documentclass{article}\n\\begin{document}\n\\noindent\n\n\\begin{minipage}[t]{0.28\\textwidth}\n\n\\end{minipage}\n\n\\begin{minipage}[t]{0.28\\textwidth}\nUno.\n\\end{minipage}\\hfill\\begin{minipage}[t]{0.66\\textwidth}\nDos.\n\\end{minipage}\n\\end{document}\n";
    let mut document = open(source);
    let mut page = document.to_pm();
    let rows = page["content"].as_array().expect("bloques");
    let sizes: Vec<_> = rows
        .iter()
        .map(|row| row["content"].as_array().map_or(0, Vec::len))
        .collect();
    assert_eq!((rows.len(), sizes), (2, vec![2, 3]));
    assert_eq!(document.leaves().iter().filter(|l| !l.inside).count(), 2);
    assert!(!document.apply_pm(&page).expect("página"));
    // Editar una columna no toca lo demás.
    page["content"][1]["content"][2]["content"][0]["content"][0]["text"] = "Tres.".into();
    assert!(document.apply_pm(&page).expect("página"));
    assert_eq!(document.source(), source.replace("Dos.", "Tres."));
    // Quitar la fila vacía deja las dos columnas como estaban.
    page["content"].as_array_mut().expect("bloques").remove(0);
    assert!(document.apply_pm(&page).expect("página"));
    assert!(
        document
            .source()
            .contains("\\end{minipage}\\hfill\\begin{minipage}")
    );
    assert_eq!(
        document.to_pm()["content"].as_array().map(Vec::len),
        Some(1)
    );
    // Una fila nueva detrás de otra lleva su línea en blanco.
    let row = page["content"][0].clone();
    page["content"].as_array_mut().expect("bloques").push(row);
    assert!(document.apply_pm(&page).expect("página"));
    assert_eq!(
        document.to_pm()["content"].as_array().map(Vec::len),
        Some(2),
        "{}",
        document.source()
    );
}

#[test]
fn el_estilo_solo_cuenta_si_llega_al_pdf() {
    let document = open(
        "\\documentclass{article}\n\\usepackage{xcolor}\n\\definecolor{rojo}{HTML}{B5121B}\n\\titleformat{\\section}[block]{\\color{rojo}\\bfseries\\MakeUppercase}{}{0pt}{}\n\\setlist[itemize]{label=\\textcolor{rojo}{\\textbullet},leftmargin=*}\n\\begin{document}\n\\textcolor{rojo}{\\bfseries Cargo}\n\\end{document}\n",
    );
    let style = &document.heading_styles()[0];
    assert!(style.bold && !style.uppercase);
    let list = document.list_style().expect("listas");
    assert_eq!(
        (list.marker.as_deref(), list.color.as_deref()),
        (Some("•"), Some("#B5121B"))
    );
    let marks = document.to_pm()["content"][0]["content"][0]["marks"].to_string();
    assert!(
        marks.contains("bold") || marks.contains("strong"),
        "{marks}"
    );
}

#[test]
fn los_cuadros_de_texto_se_editan_y_se_mueven_sin_tocar_lo_demas() {
    let mut page = open(
        "\\documentclass{article}\n\\begin{document}\nUno.\n\n\\begin{cuadrotexto}(2cm,3.5cm){6cm}{4cm}[F2F2F2][]\nTexto   del\ncuadro.\n\n\\begin{itemize}\n\\item a\n\\end{itemize}\n\\end{cuadrotexto}\n\nDos.\n\\end{document}\n",
    );
    let source = page.source().to_string();
    let mut json = page.to_pm();
    assert_eq!(json["content"][1]["type"], "text_box");
    assert_eq!(
        json["content"][1]["attrs"]["args"],
        "(2cm,3.5cm){6cm}{4cm}[F2F2F2][]"
    );
    let kinds: Vec<LeafKind> = page.leaves().iter().map(|leaf| leaf.kind).collect();
    assert_eq!(
        kinds,
        [LeafKind::Paragraph, LeafKind::Frame, LeafKind::Paragraph]
    );
    assert!(!page.apply_pm(&json).expect("página"));
    assert_eq!(page.source(), source);
    // Moverlo solo cambia sus medidas.
    json["content"][1]["attrs"]["args"] = "(9cm,3.5cm){6cm}{4cm}[F2F2F2][]".into();
    assert!(page.apply_pm(&json).expect("página"));
    let body = |text: &str| text[text.find("\\begin{document}").expect("cuerpo")..].to_string();
    assert_eq!(body(page.source()), body(&source).replace("(2cm,", "(9cm,"));
    // Lo que define el entorno se añade una sola vez.
    json["content"][0]["content"][0]["text"] = "Otro.".into();
    page.apply_pm(&json).expect("página");
    assert_eq!(page.source().matches("{cuadrotexto}{>").count(), 1);
    assert_eq!(page.source().matches(r"\usepackage{xcolor}").count(), 1);
    // Unos argumentos que no escribe el editor no llegan al archivo.
    json["content"][1]["attrs"]["args"] = "(9cm,3cm){6cm}{4cm}\\input{x}".into();
    assert!(page.apply_pm(&json).is_err());
}

#[test]
fn un_cuadro_que_no_se_entiende_o_va_dentro_de_otro_bloque_queda_protegido() {
    for body in [
        "\\begin{cuadrotexto}(\\x,3cm){6cm}{4cm}\nA\n\\end{cuadrotexto}",
        "\\begin{quote}\nA\n\n\\begin{cuadrotexto}(1cm,3cm){6cm}{4cm}\nA\n\\end{cuadrotexto}\n\\end{quote}",
    ] {
        let page = open(&format!("\\begin{{document}}\n{body}\n\\end{{document}}\n"));
        assert_eq!(
            page.blocks().collect::<Vec<_>>(),
            [&Block::Raw(body.into())]
        );
    }
}

/// Cambia el número de página, comprueba que se lee igual y que volver deja el archivo como estaba.
fn numbered(source: &str, value: &str) -> String {
    let mut doc = open(source);
    let first = doc.settings();
    let wanted = Settings {
        numbers: Some(value.into()),
        ..first.clone()
    };
    doc.apply_settings(&wanted);
    assert_eq!(doc.settings(), wanted, "{}", doc.source());
    let out = doc.source().to_string();
    doc.apply_settings(&first);
    assert_eq!(doc.source(), source);
    out
}

fn numbers_of(source: &str) -> Option<String> {
    open(source).settings().numbers
}

#[test]
fn el_numero_de_pagina_se_quita_se_mueve_y_se_edita() {
    let article = "\\documentclass{article}\r\n\\begin{document}\r\nHola\r\n\\end{document}\r\n";
    assert_eq!(
        numbers_of(article).as_deref(),
        Some("bottom-center|arabic|1|all|#")
    );
    let none = numbered(article, "none");
    assert!(none.contains("\\let\\ps@plain\\ps@empty"), "{none}");
    assert!(none.contains("\\pagestyle{empty}\r\n"), "{none}");
    let moved = numbered(article, "top-right|roman|3|skip|Página # de ## (50 %)");
    for part in [
        "\\newcommand{\\numeropagina}{\\ifnum\\ReadonlyShipoutCounter=0 \\else Página \\thepage{} de \\PreviousTotalPages{} (50 \\%)\\fi}",
        "\\hfil \\hfil\\llap{\\numeropagina}",
        "\\pagestyle{plain}",
        "\\pagenumbering{roman}\r\n\\setcounter{page}{3}",
    ] {
        assert!(moved.contains(part), "falta {part} en\n{moved}");
    }
    for place in ["top-left", "top-center", "bottom-left", "bottom-right"] {
        numbered(article, &format!("{place}|Alph|1|all|- # -"));
    }
    // Lo que no se sabe escribir no cambia nada.
    let mut doc = open(article);
    let mut json = doc.to_pm();
    for wrong in [
        "bottom|arabic|1|all|#",
        "top-left|arabic|1|all|\\input{x} #",
        "top-left|arabic|1|all|solo ##",
    ] {
        json["attrs"]["numbers"] = wrong.into();
        assert!(!doc.apply_pm(&json).expect("válido"), "{wrong}");
    }
}

#[test]
fn el_numero_de_pagina_respeta_los_encabezados_del_documento() {
    let last = "\\rfoot{Página \\thepage\\ de \\pageref{LastPage}}";
    let fancy = format!(
        "\\documentclass{{article}}\n\\usepackage{{fancyhdr}}\n\\pagestyle{{fancy}}\n\\fancyhf{{}}\n\\fancyhead[L]{{Nombre}}\n{last}\n\\fancypagestyle{{otro}}{{\\fancyfoot[C]{{\\thepage}}}}\n\\begin{{document}}\nHola\n\\end{{document}}\n"
    );
    assert_eq!(
        numbers_of(&fancy).as_deref(),
        Some("bottom-right|arabic|1|all|Página # de ##")
    );
    let none = numbered(&fancy, "none");
    assert!(none.contains("\n\\fancyfoot[R]{}\n"), "{none}");
    assert!(!none.contains("\\fancyhead[L]{}"), "{none}");
    let beside = numbered(&fancy, "top-left|arabic|1|all|#");
    assert!(
        beside.contains("\\fancyhead[L]{Nombre\\quad \\numeropagina}"),
        "{beside}"
    );
    // Un formato propio viaja con el número.
    let styled = fancy.replace(last, "\\rfoot{\\textbf{\\thepage}}");
    assert_eq!(
        numbers_of(&styled).as_deref(),
        Some("bottom-right|arabic|1|all|*")
    );
    let moved = numbered(&styled, "bottom-center|arabic|1|all|*");
    assert!(
        moved.contains("\\newcommand{\\numeropagina}{\\textbf{\\thepage}}"),
        "{moved}"
    );

    let book = "\\documentclass{book}\n\\begin{document}\nHola\n\\end{document}\n";
    assert_eq!(numbers_of(book).as_deref(), Some("other"));
    let none = numbered(book, "none");
    assert!(none.contains("\\rlap{\\slshape\\rightmark}"), "{none}");
    numbered(book, "bottom-center|arabic|1|all|#");

    // A doble cara el número cambia de lado y en cada hoja queda lo demás.
    let sides = fancy
        .replace("{article}", "[twoside]{article}")
        .replace(last, "\\fancyhead[LE,RO]{\\thepage}");
    assert_eq!(numbers_of(&sides).as_deref(), Some("other"));
    let none = numbered(&sides, "none");
    for part in [
        "\\fancyhead[LO]{Nombre}\n",
        "\\fancyhead[LE]{}\n",
        "\\fancyhead[R]{}\n",
    ] {
        assert!(none.contains(part), "falta {part} en\n{none}");
    }
}

#[test]
fn se_numera_un_documento_que_no_lo_estaba() {
    let add = "bottom-center|arabic|1|all|#";
    let cv = "\\documentclass{article}\n\\pagestyle{empty}\n\\begin{document}\n\\thispagestyle{empty}\nHola\n\\end{document}\n";
    assert_eq!(numbers_of(cv).as_deref(), Some("none"));
    let on = numbered(cv, add);
    assert!(on.contains("\\let\\ps@empty\\ps@plain"), "{on}");
    for body in ["\\pagestyle{empty}", "\\pagenumbering{gobble}"] {
        let source = format!(
            "\\documentclass{{article}}\n\\begin{{document}}\n{body}\nHola\n\\end{{document}}\n"
        );
        assert_eq!(numbers_of(&source).as_deref(), Some("none"), "{body}");
        let on = numbered(&source, add);
        assert!(on.contains("\\let\\pagestyle\\@gobble"), "{on}");
    }
    let gobble = cv.replace("\\pagestyle{empty}", "\\pagenumbering{gobble}");
    let on = numbered(&gobble, add);
    assert!(on.contains("\\pagenumbering{arabic}"), "{on}");
    let slides = "\\documentclass{beamer}\n\\begin{document}\nHola\n\\end{document}\n";
    assert_eq!(numbers_of(slides), None);
}

/// Un CV como los que escribe el asistente: columnas con cambios de letra sueltos.
const SWITCHES: &str = r"\documentclass{article}
\usepackage{lmodern}
\usepackage{xcolor}
\definecolor{azul}{HTML}{005A7E}
\begin{document}
\noindent\begin{minipage}[t]{0.4\textwidth}
\vspace{0pt}
\color{white}
{\fontsize{24}{28}\selectfont\bfseries\scshape Ada\\Lovelace\par}

{\centering\sffamily Analista\par}

\color{azul} Texto suelto.
\end{minipage}\hfill\begin{minipage}[t]{0.5\textwidth}
{\small\scshape\color{azul} Universidad \quad 1840 -- 1843\par}
Detrás del grupo.
\end{minipage}
\end{document}
";

#[test]
fn los_cambios_de_letra_se_editan() {
    let mut doc = Document::parse(SWITCHES).unwrap();
    assert_eq!(doc.protected(), []);
    let json = doc.to_pm();
    let left = &json["content"][0]["content"][1]["content"];
    assert_eq!(left[0]["attrs"]["latex"], "\\vspace{0pt}\n\\color{white}");
    let name = &left[1]["content"][0];
    assert_eq!(name["text"], "Ada");
    for mark in ["caps", "strong", "size"] {
        let marks = name["marks"].as_array().unwrap();
        assert!(marks.iter().any(|m| m["type"] == mark), "{mark}");
    }
    // Lo que las marcas no guardan va en una caja sin entorno.
    assert_eq!(left[2]["type"], "box");
    assert_eq!(left[2]["attrs"]["args"], r"\centering\sffamily");
    assert_eq!(left[3]["attrs"]["css"], "#005A7E");
    assert_eq!(left[4]["content"][0]["text"], "Texto suelto.");
    // Sin cambios no se toca nada; al editar, solo lo editado.
    assert!(!doc.apply_pm(&json).unwrap());
    let mut edited = json.clone();
    edited["content"][0]["content"][1]["content"][2]["content"][0]["content"][0]["text"] =
        "Programadora".into();
    assert!(doc.apply_pm(&edited).unwrap());
    assert_eq!(doc.source(), SWITCHES.replace("Analista", "Programadora"));
}

#[test]
fn un_cambio_suelto_no_parte_listas_ni_centrados() {
    for text in [
        "\\begin{itemize}\n\\item \\small Uno\n\\end{itemize}",
        "\\begin{center}\n\\large Uno\n\\end{center}",
        "{\\sffamily Uno} y dos",
    ] {
        let doc = Document::parse(format!("\\begin{{document}}\n{text}\n\\end{{document}}"));
        let blocks: Vec<Block> = doc.unwrap().blocks().cloned().collect();
        assert_eq!(blocks.len(), 1, "{text}");
        assert!(
            !matches!(blocks[0], Block::Raw(_) | Block::Box { .. }),
            "{text}"
        );
    }
}

#[test]
fn versalitas_de_ida_y_vuelta() {
    let source = "\\begin{document}\nUn \\textsc{nombre} propio.\n\\end{document}\n";
    let mut doc = Document::parse(source).unwrap();
    let mut json = doc.to_pm();
    json["content"][0]["content"][1]["text"] = "apellido".into();
    assert!(doc.apply_pm(&json).unwrap());
    assert_eq!(doc.source(), source.replace("nombre", "apellido"));
}

#[test]
fn un_salto_de_pagina_pegado_al_texto_va_aparte() {
    let source = "\\begin{document}\nUno.\n\n\\newpage\nDos.\n\\end{document}\n";
    let mut doc = Document::parse(source).unwrap();
    let mut json = doc.to_pm();
    assert_eq!(json["content"][1]["attrs"]["latex"], r"\newpage");
    assert_eq!(json["content"][2]["content"][0]["text"], "Dos.");
    json["content"][2]["content"][0]["text"] = "Tres.".into();
    assert!(doc.apply_pm(&json).unwrap());
    assert_eq!(doc.source(), source.replace("Dos", "Tres"));
}

/// Texto del original que corresponde a las posiciones `from..to` del texto `k`.
fn spot(source: &str, k: usize, from: usize, to: usize) -> String {
    let anchors = Document::parse(source).unwrap().anchors();
    let atoms = &anchors[k].atoms;
    source[atoms[from].start..atoms[to - 1].end].to_string()
}

#[test]
fn cada_texto_sabe_de_donde_sale() {
    let source = r"\documentclass{article}
\title{Un título}
\begin{document}
\maketitle
\section*{Dos  \textbf{palabras}}

Un  p\'arrafo con \emph{énfasis}, $x^2$ y --- raya\\otra 😀 línea.

\begin{itemize}
\item Uno
\item Dos
\begin{center}
Centro
\end{center}
\end{itemize}
{\small
Grupo uno.

Grupo dos.\par}
\end{document}
";
    let texts: Vec<usize> = Document::parse(source)
        .unwrap()
        .anchors()
        .iter()
        .map(|a| a.atoms.len())
        .collect();
    // Título, fecha (\today), apartado, párrafo, tres de la lista y dos del grupo.
    assert_eq!(texts.len(), 9, "{texts:?}");
    assert_eq!(spot(source, 0, 3, 9), "título");
    assert_eq!(spot(source, 2, 4, 12), "palabras");
    assert_eq!(spot(source, 3, 3, 10), r"p\'arrafo");
    assert_eq!(spot(source, 3, 15, 22), "énfasis");
    assert_eq!(spot(source, 3, 24, 25), "$x^2$");
    assert_eq!(spot(source, 3, 28, 29), "---");
    // El emoji ocupa dos unidades, como en el navegador.
    let last = texts[3];
    assert_eq!(spot(source, 3, last - 9, last - 7), "😀");
    assert_eq!(spot(source, 6, 0, 6), "Centro");
    assert_eq!(spot(source, 8, 0, 9), "Grupo dos");
}

#[test]
fn lo_protegido_se_explica() {
    let source = r"\begin{document}
\begin{tikzpicture}\draw (0,0);\end{tikzpicture}

Un \faPhone{} icono, $x$, \cite{a} y \hfill nada.

\begin{itemize}
\item[a] Uno
\end{itemize}

\begin{center}
\includegraphics{foto}
\end{center}

\newpage
\[ x \]
\end{document}
";
    let doc = Document::parse(source).unwrap();
    let found: Vec<(bool, &str)> = doc
        .protected()
        .into_iter()
        .map(|p| (p.inline, &source[p.range][..8]))
        .collect();
    assert_eq!(
        found,
        [
            (false, r"\begin{t"),
            (true, r"\faPhone"),
            (false, r"\begin{i")
        ]
    );
}
