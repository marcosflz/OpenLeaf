//! Dónde está en el archivo cada texto de la página, y qué verá la persona como código.

use std::ops::Range;

use crate::model::{Block, FRAME, Inline, InlineKind, is_spacer};
use crate::parse::{Parser, Placed, loose, traced};
use crate::pm::is_blank_line;
use crate::scan;

/// Texto de la página (párrafo, título…) o bloque protegido, con su sitio en el archivo.
///
/// Van en el orden de la página y sin los vacíos: el número de orden identifica al mismo en
/// los dos lados aunque los espacios o los párrafos vacíos no coincidan.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Anchor {
    pub range: Range<usize>,
    /// De dónde sale cada posición del texto (una por unidad UTF-16, fragmento protegido o
    /// salto de línea). Vacío en un bloque protegido.
    pub atoms: Vec<Range<usize>>,
    /// Fragmentos protegidos dentro del texto.
    raws: Vec<Range<usize>>,
}

/// Algo que la página enseña como código en lugar de como texto editable.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Protected {
    pub range: Range<usize>,
    /// Dentro de un párrafo, y no un bloque entero.
    pub inline: bool,
    /// Por qué, y cómo escribirlo para que se pueda editar.
    pub why: &'static str,
}

/// Textos y bloques protegidos de `blocks`, entrando en columnas, grupos, listas y cuadros.
pub(crate) fn anchors(s: &str, preamble: Range<usize>, blocks: &Placed) -> Vec<Anchor> {
    let mut walk = Walk {
        s,
        preamble,
        parser: Parser { s, title: None },
        out: Vec::new(),
    };
    walk.blocks(blocks, true);
    walk.out
}

struct Walk<'s> {
    s: &'s str,
    preamble: Range<usize>,
    parser: Parser<'s>,
    out: Vec<Anchor>,
}

impl Walk<'_> {
    fn blocks(&mut self, blocks: &Placed, top: bool) {
        for (block, range) in blocks {
            self.block(block, range.clone(), top);
        }
    }

    fn inside(&mut self, range: Range<usize>) {
        let blocks = self.parser.range(range).0;
        self.blocks(&blocks, false);
    }

    /// Interior del entorno que empieza en `range.start`.
    fn environment(&self, range: &Range<usize>) -> Option<Range<usize>> {
        let (name, start) = scan::environment(self.s, range.start, "begin")?;
        let (end, _) = scan::environment_end(self.s, name, start, range.end)?;
        Some(start..end)
    }

    fn block(&mut self, block: &Block, range: Range<usize>, top: bool) {
        match block {
            Block::Paragraph { align: None, .. } => self.text(range.clone(), range),
            Block::Paragraph { .. } | Block::Quote(_) | Block::Abstract(_) => {
                if let Some(inner) = self.environment(&range) {
                    self.inside(inner);
                }
            }
            Block::Heading { .. } => {
                let argument = scan::command(self.s, range.start).and_then(|(_, at)| {
                    scan::argument(self.s, at + usize::from(self.s[at..].starts_with('*')))
                });
                if let Some((inner, _)) = argument {
                    self.text(inner, range);
                }
            }
            Block::Title {
                title,
                author,
                date,
            } => {
                for (name, content) in [("title", title), ("author", author), ("date", date)] {
                    match scan::command_argument(self.s, self.preamble.clone(), name) {
                        Some(inner) => self.text(inner.clone(), inner),
                        // La fecha de hoy la pone `\maketitle`.
                        None if !content.is_empty() => self.out.push(Anchor {
                            range: range.clone(),
                            atoms: vec![range.clone(); units(content)],
                            raws: Vec::new(),
                        }),
                        None => {}
                    }
                }
            }
            Block::List { .. } => {
                let items = self
                    .environment(&range)
                    .and_then(|inner| self.parser.items(inner));
                for item in items.unwrap_or_default() {
                    self.blocks(&item, false);
                }
            }
            Block::Box { env, args, .. } => {
                let inner = if env.is_empty() {
                    self.parser
                        .group(range.start, range.end)
                        .map(|(inner, _)| inner)
                } else {
                    self.environment(&range)
                        .map(|inner| inner.start + args.len()..inner.end)
                };
                if let Some(inner) = inner {
                    self.inside(inner);
                }
            }
            // Una línea en blanco es un párrafo vacío de la página.
            Block::Raw(_) if top && is_blank_line(block) => {}
            Block::Raw(_) => self.out.push(Anchor {
                range,
                atoms: Vec::new(),
                raws: Vec::new(),
            }),
        }
    }

    /// Texto escrito en `inner`; `range` es todo lo que ocupa su bloque.
    fn text(&mut self, inner: Range<usize>, range: Range<usize>) {
        let at = inner.start;
        let (content, atoms) = traced(&self.s[inner]);
        if content.is_empty() {
            return;
        }
        let atoms: Vec<_> = atoms.iter().map(|a| a.start + at..a.end + at).collect();
        let mut raws = Vec::new();
        let mut unit = 0;
        for inline in &content {
            if matches!(inline.kind, InlineKind::Raw(_))
                && let Some(atom) = atoms.get(unit)
            {
                raws.push(atom.clone());
            }
            unit += units(std::slice::from_ref(inline));
        }
        self.out.push(Anchor { range, atoms, raws });
    }
}

/// Posiciones que ocupa en la página.
fn units(content: &[Inline]) -> usize {
    content
        .iter()
        .map(|inline| match &inline.kind {
            InlineKind::Text(text) => text.encode_utf16().count(),
            InlineKind::Raw(_) | InlineKind::Break => 1,
        })
        .sum()
}

/// Lo que la página enseña como código. Lo protegido que sí sabe dibujar (fórmulas, imágenes,
/// tablas, referencias, espacios…) no cuenta. Debe ir a la par de `editor/raw.ts`.
pub(crate) fn protected(s: &str, anchors: &[Anchor]) -> Vec<Protected> {
    let mut out = Vec::new();
    for anchor in anchors {
        if anchor.atoms.is_empty()
            && let Some(why) = block_reason(&s[anchor.range.clone()])
        {
            out.push(Protected {
                range: anchor.range.clone(),
                inline: false,
                why,
            });
        }
        out.extend(anchor.raws.iter().filter_map(|range| {
            inline_reason(&s[range.clone()]).map(|why| Protected {
                range: range.clone(),
                inline: true,
                why,
            })
        }));
    }
    out
}

/// Órdenes de bloque que la página dibuja.
const BLOCKS: [&str; 7] = [
    "newpage",
    "clearpage",
    "pagebreak",
    "tableofcontents",
    "includegraphics",
    "printbibliography",
    "bibliography",
];

/// Entornos que la página dibuja y edita en su propio cuadro de diálogo.
const ENVIRONMENTS: [&str; 19] = [
    "equation",
    "align",
    "gather",
    "multline",
    "displaymath",
    "eqnarray",
    "figure",
    "table",
    "tabular",
    "tabularx",
    "longtable",
    "verbatim",
    "lstlisting",
    "minted",
    "thebibliography",
    "math",
    "flalign",
    "alignat",
    "wrapfigure",
];

/// Solo cambia la letra o deja espacio: no imprime nada.
pub(crate) fn unprinted(latex: &str) -> bool {
    let latex = latex.trim();
    let rest = latex[loose(latex).unwrap_or(0)..].trim_start();
    rest.is_empty() || is_spacer(&Block::Raw(rest.to_string()))
}

fn block_reason(latex: &str) -> Option<&'static str> {
    let latex = latex.trim();
    if latex.starts_with("$$")
        || latex.starts_with(r"\[")
        || loose(latex) == Some(latex.len())
        || is_spacer(&Block::Raw(latex.to_string()))
    {
        return None;
    }
    if let Some((name, inner)) = scan::environment(latex, 0, "begin") {
        if ENVIRONMENTS.contains(&name.trim_end_matches('*')) {
            return None;
        }
        return match name {
            // Una foto centrada o a un lado se ve como foto.
            "center" | "flushleft" | "flushright"
                if latex[inner..].trim_start().starts_with(r"\includegraphics") =>
            {
                None
            }
            // Foto recortada en círculo, sola o centrada.
            "center" | "flushleft" | "flushright" | "tikzpicture"
                if latex.contains(r"\clip")
                    && latex.contains("circle")
                    && latex.matches(r"\includegraphics").count() == 1 =>
            {
                None
            }
            "center" | "flushleft" | "flushright" => Some(
                "dentro de center, flushleft o flushright solo cabe un párrafo o una imagen: \
                 pon uno por cada cosa",
            ),
            "itemize" | "enumerate" => Some(
                "la lista lleva comentarios, \\item[…], algo antes del primer \\item o un \
                 elemento que no empieza por texto",
            ),
            "minipage" | FRAME | "quote" | "abstract" => {
                Some("hay un comentario (%) dentro, o un bloque que no admite: quítalo")
            }
            _ => Some("la página no conoce este entorno"),
        };
    }
    if latex.starts_with('{') {
        return Some(
            "grupo que no es {cambios de letra texto\\par}: deja los cambios de letra juntos al \
             principio y el texto detrás, sin comentarios",
        );
    }
    let mut names = Vec::new();
    let mut pos = 0;
    while pos < latex.len() {
        if let Some((name, _)) = scan::command(latex, pos) {
            names.push(name);
        }
        pos = scan::step(latex, pos);
    }
    if names.iter().any(|name| BLOCKS.contains(name)) {
        return None;
    }
    Some("orden que la página no conoce: usa texto normal, o llévala al preámbulo")
}

/// Órdenes de línea que la página dibuja.
const INLINES: [&str; 24] = [
    "today",
    "LaTeX",
    "TeX",
    ",",
    " ",
    "-",
    "ref",
    "eqref",
    "autoref",
    "cref",
    "pageref",
    "footnote",
    "href",
    "url",
    "includegraphics",
    "hfill",
    "dotfill",
    "quad",
    "qquad",
    "enspace",
    "hspace",
    "newline",
    "linebreak",
    "label",
];

fn inline_reason(latex: &str) -> Option<&'static str> {
    let latex = latex.trim();
    if latex.is_empty()
        || latex.starts_with(['$', '%'])
        || latex.starts_with(r"\(")
        || loose(latex) == Some(latex.len())
        || is_spacer(&Block::Raw(latex.to_string()))
    {
        return None;
    }
    let Some((name, _)) = scan::command(latex, 0) else {
        return Some("fragmento que la página no entiende: simplifica su formato");
    };
    if INLINES.contains(&name) || name.starts_with("cite") || name == "\\" {
        return None;
    }
    Some("orden que la página no conoce: se ve como código en medio del texto")
}
