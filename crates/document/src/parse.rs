//! LaTeX → modelo. Nunca falla: lo que no se reconoce queda protegido.

use std::ops::Range;

use crate::model::{
    Align, Block, FRAME, Inline, InlineKind, Marks, canonical_inlines, frame_args, is_frame,
};
use crate::pm::is_size;
use crate::scan;
use crate::{Leaf, LeafKind};

/// Nivel de cada comando de sección.
pub(crate) const HEADINGS: [(&str, u8); 4] = [
    ("chapter", 0),
    ("section", 1),
    ("subsection", 2),
    ("subsubsection", 3),
];

/// Comandos de tamaño, de menor a mayor.
pub(crate) const SIZES: [&str; 10] = [
    "tiny",
    "scriptsize",
    "footnotesize",
    "small",
    "normalsize",
    "large",
    "Large",
    "LARGE",
    "huge",
    "Huge",
];

/// Colores de resaltado.
pub(crate) const HIGHLIGHTS: [&str; 8] = [
    "yellow",
    "green",
    "cyan",
    "magenta",
    "pink",
    "lime",
    "orange",
    "lightgray",
];

/// Signos que LaTeX forma con varios caracteres.
const LIGATURES: [(&str, &str); 9] = [
    ("---", "—"),
    ("--", "–"),
    ("``", "“"),
    ("''", "”"),
    (",,", "„"),
    ("<<", "«"),
    (">>", "»"),
    ("?`", "¿"),
    ("!`", "¡"),
];

/// Letras con acento: (comando, base, resultado).
const ACCENTS: &[(&str, &str, &str)] = &[
    ("'", "aeiouyAEIOUY", "áéíóúýÁÉÍÓÚÝ"),
    ("`", "aeiouAEIOU", "àèìòùÀÈÌÒÙ"),
    ("^", "aeiouAEIOU", "âêîôûÂÊÎÔÛ"),
    ("\"", "aeiouAEIOU", "äëïöüÄËÏÖÜ"),
    ("~", "nNaoAO", "ñÑãõÃÕ"),
    ("c", "cC", "çÇ"),
];

/// Bloques con el tramo del archivo que ocupa cada uno.
pub(crate) type Placed = Vec<(Block, Range<usize>)>;

pub(crate) struct Parser<'s> {
    pub(crate) s: &'s str,
    /// Datos de portada del preámbulo, si hay `\title`.
    pub(crate) title: Option<Block>,
}

/// Bloques del cuerpo con su rango en `s`.
pub(crate) fn blocks(s: &str, body: Range<usize>) -> Placed {
    let preamble = scan::preamble(s, body.start);
    let field =
        |name| scan::command_argument(s, preamble.clone(), name).map(|range| inlines(&s[range]));
    let title = field("title").map(|title| Block::Title {
        title,
        author: field("author").unwrap_or_default(),
        date: field("date").unwrap_or_else(|| {
            vec![Inline {
                kind: InlineKind::Raw(r"\today".into()),
                marks: Marks::default(),
            }]
        }),
    });
    Parser { s, title }.range(body).0
}

/// Hojas de `blocks` en el orden de la página, entrando en listas, citas y resumen.
pub(crate) fn leaves(s: &str, blocks: &[(Block, Range<usize>)]) -> Vec<Leaf> {
    let mut out = Vec::new();
    Parser { s, title: None }.leaves(blocks, &mut out);
    out
}

/// Contenido de línea de un fragmento suelto, en forma canónica.
pub(crate) fn inlines(s: &str) -> Vec<Inline> {
    let mut line = Line::new(s, false);
    inline(s, &Marks::default(), &mut line);
    canonical_inlines(line.items)
}

/// Como [`inlines`], con el tramo de `s` del que sale cada posición de la página: una por
/// unidad UTF-16 del texto y una por fragmento protegido o salto.
pub(crate) fn traced(s: &str) -> (Vec<Inline>, Vec<Range<usize>>) {
    let mut line = Line::new(s, true);
    inline(s, &Marks::default(), &mut line);
    let content = canonical_inlines(line.items);
    // La forma canónica solo quita espacios: lo demás sigue en el mismo orden.
    let mut atoms = line.atoms.into_iter();
    let mut out = Vec::new();
    for inline in &content {
        if let InlineKind::Text(text) = &inline.kind {
            for c in text.chars() {
                let found = atoms.find(|(atom, _)| {
                    *atom == Some(c) || c == ' ' && atom.is_some_and(char::is_whitespace)
                });
                if let Some((_, range)) = found {
                    out.extend(std::iter::repeat_n(range, c.len_utf16()));
                }
            }
        } else if let Some((_, range)) = atoms.find(|(atom, _)| atom.is_none()) {
            out.push(range);
        }
    }
    (content, out)
}

/// Contenido de línea a medio leer, con el sitio del original de cada carácter.
struct Line {
    /// Dirección del texto que se lee: cada trozo se sitúa por la suya.
    base: usize,
    /// Solo se anota el origen cuando alguien lo pide: leer el documento no lo necesita.
    tracing: bool,
    items: Vec<Inline>,
    /// El carácter, o `None` si es un fragmento protegido o un salto.
    atoms: Vec<(Option<char>, Range<usize>)>,
}

impl Line {
    fn new(s: &str, tracing: bool) -> Self {
        Self {
            base: s.as_ptr() as usize,
            tracing,
            items: Vec::new(),
            atoms: Vec::new(),
        }
    }

    fn trace(&mut self, atom: Option<char>, from: &str) {
        if !self.tracing {
            return;
        }
        let at = from.as_ptr() as usize - self.base;
        self.atoms.push((atom, at..at + from.len()));
    }

    /// Añade un fragmento protegido.
    fn raw(&mut self, latex: &str, marks: &Marks) {
        self.push(InlineKind::Raw(latex.to_string()), latex, marks);
    }

    fn push(&mut self, kind: InlineKind, from: &str, marks: &Marks) {
        self.trace(None, from);
        self.items.push(Inline {
            kind,
            marks: marks.clone(),
        });
    }

    /// Añade un carácter escrito como `from`.
    fn text(&mut self, c: char, from: &str, marks: &Marks) {
        self.trace(Some(c), from);
        if let Some(Inline {
            kind: InlineKind::Text(previous),
            marks: same,
        }) = self.items.last_mut()
            && same == marks
        {
            previous.push(c);
        } else {
            self.items.push(Inline {
                kind: InlineKind::Text(c.to_string()),
                marks: marks.clone(),
            });
        }
    }
}

impl Parser<'_> {
    /// Bloques de un rango y si entre ellos hay comentarios.
    pub(crate) fn range(&self, range: Range<usize>) -> (Placed, bool) {
        let s = self.s;
        let mut out = Vec::new();
        let mut comments = false;
        let mut pos = range.start;
        while pos < range.end {
            let byte = s.as_bytes()[pos];
            if byte.is_ascii_whitespace() {
                pos += 1;
            } else if byte == b'%' {
                comments = true;
                pos = scan::comment_end(s, pos).min(range.end);
            } else if let Some(("par", end)) = scan::command(s, pos) {
                // Entre párrafos separa igual que la línea en blanco: se queda en el archivo
                // y la página no lo enseña.
                pos = end.min(range.end);
            } else {
                let (block, end) = self.block(pos, range.end);
                out.push((block, pos..end));
                pos = end;
            }
        }
        let mut from = range.start;
        let gaps: Vec<&str> = out
            .iter()
            .map(|(_, range): &(Block, Range<usize>)| {
                let gap = &s[from..range.start];
                from = range.end;
                gap
            })
            .collect();
        crate::model::mark_breaks(out.iter_mut().map(|(block, _)| block).zip(gaps));
        (out, comments)
    }

    fn leaves(&self, blocks: &[(Block, Range<usize>)], out: &mut Vec<Leaf>) {
        let plain: Vec<Block> = blocks.iter().map(|(block, _)| block.clone()).collect();
        let rows = crate::model::rows(&plain);
        for (i, (block, range)) in blocks.iter().enumerate() {
            if let Some(row) = rows.iter().find(|row| row.contains(&i)) {
                if row.start == i {
                    out.push(Leaf {
                        kind: LeafKind::Box,
                        range: range.start..blocks[row.end - 1].1.end,
                        inside: false,
                        blank: false,
                    });
                }
                if let Block::Box { blocks: inner, .. } = block
                    && !inner.is_empty()
                    && let Some((name, start)) = scan::environment(self.s, range.start, "begin")
                    && let Some((end, _)) = scan::environment_end(self.s, name, start, range.end)
                    && let Some(start) = self.minipage_body(start..end)
                {
                    let from = out.len();
                    self.leaves(&self.range(start..end).0, out);
                    // Una fila dentro de otra no se coloca aparte: solo su contenido.
                    let mut at = 0;
                    out.retain(|leaf| {
                        at += 1;
                        at <= from || leaf.kind != LeafKind::Box
                    });
                    for leaf in &mut out[from..] {
                        leaf.inside = true;
                    }
                }
                continue;
            }
            let kind = match block {
                Block::Paragraph { content, .. } if content.is_empty() => continue,
                Block::Paragraph { .. } => LeafKind::Paragraph,
                Block::Heading { .. } => LeafKind::Heading,
                Block::Title { .. } => LeafKind::Title,
                // Línea en blanco: LaTeX la imprime como un párrafo más.
                Block::Raw(_) if crate::pm::is_blank_line(block) => LeafKind::Paragraph,
                Block::Box { env, .. } if env.is_empty() => {
                    if let Some((inner, _)) = self.group(range.start, range.end) {
                        self.leaves(&self.range(inner).0, out);
                    }
                    continue;
                }
                _ if crate::model::is_frame(block) => LeafKind::Frame,
                Block::Raw(_) | Block::Box { .. } => LeafKind::Raw,
                Block::List { .. } | Block::Quote(_) | Block::Abstract(_) => {
                    let Some((name, start)) = scan::environment(self.s, range.start, "begin")
                    else {
                        continue;
                    };
                    let Some((end, _)) = scan::environment_end(self.s, name, start, range.end)
                    else {
                        continue;
                    };
                    if matches!(block, Block::List { .. }) {
                        for item in self.items(start..end).unwrap_or_default() {
                            self.leaves(&item, out);
                        }
                    } else {
                        self.leaves(&self.range(start..end).0, out);
                    }
                    continue;
                }
            };
            out.push(Leaf {
                kind,
                range: range.clone(),
                inside: false,
                blank: matches!(block, Block::Raw(latex) if crate::anchors::unprinted(latex)),
            });
        }
    }

    fn raw(&self, range: Range<usize>) -> Block {
        Block::Raw(self.s[range].to_string())
    }

    /// Bloque que empieza en `at`, y su fin.
    fn block(&self, at: usize, limit: usize) -> (Block, usize) {
        let s = self.s;
        if let Some((name, inner)) = scan::environment(s, at, "begin") {
            let Some((inner_end, end)) = scan::environment_end(s, name, inner, limit) else {
                return (self.raw(at..limit), limit);
            };
            let block = self
                .environment(name, inner..inner_end)
                .unwrap_or_else(|| self.raw(at..end));
            return (block, end);
        }
        if (s[at..].starts_with("$$") || s[at..].starts_with(r"\["))
            && let Some(end) = scan::math_end(s, at).filter(|end| *end <= limit)
        {
            return (self.raw(at..end), end);
        }
        if let Some((name, end)) = scan::command(s, at) {
            if name == "maketitle" {
                let block = self.title.clone().unwrap_or_else(|| self.raw(at..end));
                return (block, end);
            }
            // Aunque el texto siga en la línea de abajo, sin otra en blanco.
            if matches!(name, "newpage" | "clearpage") && !self.lone(at) {
                return (self.raw(at..end), end);
            }
            if let Some((_, level)) = HEADINGS.into_iter().find(|(heading, _)| *heading == name)
                && let Some(found) = self.heading(level, end, limit)
            {
                return found;
            }
        }
        if let Some((inner, end)) = self.group(at, limit)
            && let Some(blocks) = self.contents(inner.clone())
            && blocks
                .iter()
                .any(|(block, _)| !matches!(block, Block::Raw(_)))
            // Un párrafo solo se edita como texto, salvo que el grupo cambie la letra de una
            // forma que el texto no sabe guardar (`{\centering\sffamily …\par}`).
            && (!matches!(blocks.as_slice(), [(Block::Paragraph { .. }, _)])
                || switches(&s[at..end], &Marks::default()).is_none()
                    && at + s[at..self.paragraph_end(at, limit)].trim_end().len() == end)
        {
            let block = Block::Box {
                env: String::new(),
                args: s[at + 1..inner.start].trim().to_string(),
                blocks: without_ranges(blocks),
                breaks: false,
            };
            return (block, end);
        }
        let end = self.paragraph_end(at, limit);
        let text = s[at..end].trim_end();
        let end = at + text.len();
        let content = inlines(text);
        // Solo comandos (\newpage, \tableofcontents…): no es texto, se protege entero.
        let text_or_math = content.iter().any(|inline| match &inline.kind {
            InlineKind::Text(text) => !text.trim().is_empty(),
            InlineKind::Raw(latex) => latex.starts_with(['$']) || latex.starts_with(r"\("),
            InlineKind::Break => false,
        });
        if text_or_math {
            // El espacio vertical y los cambios de letra que preceden al texto van aparte: no
            // son parte del párrafo (los segundos valen también para lo que sigue).
            if !self.lone(at)
                && let Some(skip) = loose(text)
            {
                return (self.raw(at..at + skip), at + skip);
            }
            (Block::paragraph(content), end)
        } else if !self.lone(at)
            && let Some(skip) = loose(text)
            && crate::model::is_spacer(&self.raw(at + skip..end))
        {
            // `\vspace{0pt}\hspace*{1cm}` ante una caja: lo segundo es de su fila.
            (self.raw(at..at + skip), at + skip)
        } else {
            (self.raw(at..end), end)
        }
    }

    /// En `at` empieza el único párrafo que admite un elemento de lista o un entorno de
    /// alineación: no se puede separar en dos bloques.
    fn lone(&self, at: usize) -> bool {
        let before = self.s[..at].trim_end();
        before.ends_with(r"\item")
            || Align::ALL
                .iter()
                .any(|align| before.ends_with(&format!(r"\begin{{{}}}", align.environment())))
    }

    /// Grupo que empieza cambiando la letra (`{\small …}`): lo que hay tras esas órdenes, y su fin.
    pub(crate) fn group(&self, at: usize, limit: usize) -> Option<(Range<usize>, usize)> {
        let s = self.s;
        let end = scan::group_end(s, at).filter(|end| *end <= limit && s[at..].starts_with('{'))?;
        let mut from = skip_spaces(s, at + 1);
        let start = from;
        while let Some(after) = switch_end(s, from) {
            from = skip_spaces(s, after);
        }
        (from > start && from < end).then_some((from..end - 1, end))
    }

    fn heading(&self, level: u8, mut at: usize, limit: usize) -> Option<(Block, usize)> {
        let s = self.s;
        let numbered = !s[at..].starts_with('*');
        if !numbered {
            at += 1;
        }
        let (inner, mut end) = scan::argument(s, at)?;
        if end > limit || has_comment(&s[inner.clone()]) {
            return None;
        }
        let mut label = None;
        if let Some(("label", after)) = scan::command(s, end)
            && let Some((name, after)) = scan::argument(s, after)
        {
            label = Some(s[name].to_string());
            end = after;
        }
        let block = Block::Heading {
            level,
            numbered,
            label,
            content: inlines(&s[inner]),
        };
        Some((block, end))
    }

    /// Dónde empieza el contenido de una `minipage`, tras su posición y su ancho.
    fn minipage_body(&self, inner: Range<usize>) -> Option<usize> {
        let s = self.s;
        let mut at = inner.start;
        while s[at..inner.end].starts_with('[') {
            at += s[at..inner.end].find(']')? + 1;
        }
        let (_, after) = scan::argument(s, at)?;
        (after <= inner.end).then_some(after)
    }

    /// Entornos editables. `None` si algo de su interior obliga a protegerlo.
    fn environment(&self, name: &str, inner: Range<usize>) -> Option<Block> {
        if let Some(align) = Align::ALL.into_iter().find(|a| a.environment() == name) {
            return match without_ranges(self.contents(inner)?).as_slice() {
                [
                    Block::Paragraph {
                        align: None,
                        content,
                    },
                ] => Some(Block::Paragraph {
                    align: Some(align),
                    content: content.clone(),
                }),
                _ => None,
            };
        }
        match name {
            "quote" => self
                .contents(inner)
                .map(|blocks| Block::Quote(without_ranges(blocks))),
            "abstract" => self
                .contents(inner)
                .map(|blocks| Block::Abstract(without_ranges(blocks))),
            "minipage" => {
                let s = self.s;
                let after = self.minipage_body(inner.clone())?;
                // Vacía reserva el hueco de su columna (la barra lateral de la segunda hoja).
                let blocks = if s[after..inner.end].trim().is_empty() {
                    Vec::new()
                } else {
                    without_ranges(self.contents(after..inner.end)?)
                };
                Some(Block::Box {
                    env: name.to_string(),
                    args: s[inner.start..after].to_string(),
                    blocks,
                    breaks: false,
                })
            }
            FRAME => {
                let s = self.s;
                let after = inner.start + frame_args(&s[inner.clone()])?;
                let blocks = if s[after..inner.end].trim().is_empty() {
                    Vec::new()
                } else {
                    without_ranges(self.contents(after..inner.end)?)
                };
                Some(Block::Box {
                    env: name.to_string(),
                    args: s[inner.start..after].to_string(),
                    blocks,
                    breaks: false,
                })
            }
            "itemize" | "enumerate" => {
                let items = self.items(inner)?;
                Some(Block::List {
                    ordered: name == "enumerate",
                    items: items.into_iter().map(without_ranges).collect(),
                })
            }
            _ => None,
        }
    }

    /// Bloques interiores; `None` si hay comentarios que se perderían al reescribir.
    fn contents(&self, range: Range<usize>) -> Option<Placed> {
        let (blocks, comments) = self.range(range);
        // La portada, el resumen y los cuadros solo son editables fuera de otros bloques.
        let nested = blocks.iter().any(|(block, _)| {
            matches!(block, Block::Title { .. } | Block::Abstract(_)) || is_frame(block)
        });
        (!comments && !nested && !blocks.is_empty()).then_some(blocks)
    }

    pub(crate) fn items(&self, inner: Range<usize>) -> Option<Vec<Placed>> {
        let s = self.s;
        let mut starts = Vec::new();
        let mut pos = inner.start;
        while pos < inner.end {
            if let Some((name, after)) = scan::environment(s, pos, "begin") {
                pos = scan::environment_end(s, name, after, inner.end)?.1;
            } else if let Some(("item", after)) = scan::command(s, pos) {
                if s[after..inner.end].trim_start().starts_with('[') {
                    return None;
                }
                starts.push((pos, after));
                pos = after;
            } else if s.as_bytes()[pos] == b'{' {
                pos = scan::group_end(s, pos)?;
            } else {
                pos = scan::step(s, pos);
            }
        }
        let first = starts.first()?.0;
        if !s[inner.start..first].trim().is_empty() {
            return None;
        }
        let mut items = Vec::new();
        for (i, (_, from)) in starts.iter().enumerate() {
            let to = starts.get(i + 1).map_or(inner.end, |(next, _)| *next);
            let mut blocks = if s[*from..to].trim().is_empty() {
                Vec::new()
            } else {
                self.contents(*from..to)?
            };
            if blocks.is_empty() {
                blocks.push((Block::paragraph(Vec::new()), *from..*from));
            }
            if !matches!(blocks[0].0, Block::Paragraph { .. }) {
                return None;
            }
            items.push(blocks);
        }
        Some(items)
    }

    /// Fin del párrafo: línea en blanco o inicio de otro bloque.
    fn paragraph_end(&self, at: usize, limit: usize) -> usize {
        let s = self.s;
        let mut pos = at;
        while pos < limit {
            let byte = s.as_bytes()[pos];
            if byte == b'\n' && scan::blank_line(s, pos) {
                return pos;
            }
            if byte == b'%' {
                let end = scan::comment_end(s, pos);
                // El salto del comentario ya cuenta: basta una línea vacía detrás.
                if scan::blank_line(s, end - 1) {
                    return end - 1;
                }
                pos = end;
                continue;
            }
            if byte == b'$' || s[pos..].starts_with(r"\[") || s[pos..].starts_with(r"\(") {
                let display = s[pos..].starts_with("$$") || s[pos..].starts_with(r"\[");
                if display && pos > at {
                    return pos;
                }
                pos = scan::math_end(s, pos).unwrap_or_else(|| scan::step(s, pos));
                continue;
            }
            if byte == b'\\' && pos > at {
                let name = scan::command(s, pos).map_or("", |(name, _)| name);
                if matches!(name, "begin" | "end" | "maketitle" | "par")
                    || HEADINGS.iter().any(|(heading, _)| *heading == name)
                {
                    return pos;
                }
            }
            pos = match byte {
                b'{' => {
                    let end = scan::group_end(s, pos).unwrap_or(pos + 1);
                    // `{\Huge … \par}` acaba el párrafo aunque no haya línea en blanco.
                    if end <= limit && closes_paragraph(&s[pos..end]) {
                        return end;
                    }
                    end
                }
                _ => scan::step(s, pos),
            };
        }
        pos.min(limit)
    }
}

/// Grupo cuya última orden es `\par`.
fn closes_paragraph(group: &str) -> bool {
    group
        .strip_suffix('}')
        .and_then(|inner| inner.trim_end().strip_suffix("\\par"))
        .is_some_and(|before| !before.ends_with('\\'))
}

/// Fin de una orden que cambia la letra o la alineación de lo que sigue, si empieza en `at`.
fn switch_end(s: &str, at: usize) -> Option<usize> {
    let (name, after) = scan::command(s, at)?;
    match name {
        "color" => Some(color(s, after)?.1),
        "fontsize" => {
            let after = scan::argument(s, after)?.1;
            Some(scan::argument(s, after)?.1)
        }
        "selectfont" | "bfseries" | "bf" | "itshape" | "it" => Some(after),
        _ => (SIZES.contains(&name) || OTHERS.contains(&name)).then_some(after),
    }
}

/// Fin de los `\vspace{…}`, `\medskip`, `\color{…}`, `\centering`… con los que empieza un texto.
pub(crate) fn loose(s: &str) -> Option<usize> {
    let mut end = None;
    let mut pos = 0;
    while let Some((name, after)) = scan::command(s, pos) {
        let after = match name {
            "smallskip" | "medskip" | "bigskip" => after,
            "vspace" => {
                let after = after + usize::from(s[after..].starts_with('*'));
                scan::argument(s, after)?.1
            }
            _ => match switch_end(s, pos) {
                Some(after) => after,
                None => break,
            },
        };
        end = Some(after);
        pos = skip_spaces(s, after);
    }
    end
}

fn without_ranges(blocks: Placed) -> Vec<Block> {
    blocks.into_iter().map(|(block, _)| block).collect()
}

fn has_comment(s: &str) -> bool {
    let mut pos = 0;
    while pos < s.len() {
        if s.as_bytes()[pos] == b'%' {
            return true;
        }
        pos = scan::step(s, pos);
    }
    false
}

/// Formato que añade un comando con un argumento de texto.
fn mark(name: &str, marks: &Marks) -> Option<Marks> {
    let mut marks = marks.clone();
    match name {
        "textbf" => marks.strong = true,
        "textit" | "emph" => marks.em = Some(name.to_string()),
        "underline" | "uline" => marks.underline = true,
        "hl" => marks.highlight = Some("yellow".into()),
        "sout" => marks.strike = true,
        "textsubscript" => marks.sub = true,
        "textsuperscript" => marks.sup = true,
        "texttt" => marks.code = true,
        "textsc" => marks.caps = true,
        _ => return None,
    }
    Some(marks)
}

/// Color de `\textcolor…` cuyo nombre termina en `at`, y posición de su segundo argumento.
fn color(s: &str, at: usize) -> Option<(String, usize)> {
    if let Some(rest) = s[at..].strip_prefix("[HTML]") {
        let start = s.len() - rest.len();
        let (value, end) = scan::argument(s, start)?;
        let value = &s[value];
        return (value.len() == 6 && value.bytes().all(|b| b.is_ascii_hexdigit()))
            .then(|| (format!("#{}", value.to_uppercase()), end));
    }
    let (value, end) = scan::argument(s, at)?;
    let value = &s[value];
    value
        .bytes()
        .all(|b| b.is_ascii_alphabetic())
        .then(|| (value.to_string(), end))
}

/// Fin de los espacios que TeX ignora tras un comando de letras.
fn skip_spaces(s: &str, at: usize) -> usize {
    at + s[at..]
        .find(|c: char| !c.is_ascii_whitespace())
        .unwrap_or(s.len() - at)
}

fn inline(s: &str, marks: &Marks, out: &mut Line) {
    let mut pos = 0;
    while pos < s.len() {
        let rest = &s[pos..];
        match s.as_bytes()[pos] {
            b'%' => {
                let end = scan::comment_end(s, pos);
                out.raw(&s[pos..end], marks);
                pos = end;
            }
            b'$' => {
                let end = scan::math_end(s, pos).unwrap_or(s.len());
                out.raw(&s[pos..end], marks);
                pos = end;
            }
            b'{' => {
                if rest.starts_with("{[}") || rest.starts_with("{*}") {
                    out.text(
                        if rest.starts_with("{[}") { '[' } else { '*' },
                        &rest[..3],
                        marks,
                    );
                    pos += 3;
                    continue;
                }
                // Separa dos signos que juntos formarían otro.
                if rest.starts_with("{}")
                    && rest[2..].starts_with(['-', '`', '\'', ','])
                    && s[..pos].ends_with(['-', '`', '\'', ',', '?', '!'])
                {
                    pos += 2;
                    continue;
                }
                let end = scan::group_end(s, pos).unwrap_or(s.len());
                if let Some((nested, inner)) = switches(&s[pos..end], marks) {
                    inline(inner, &nested, out);
                    pos = end;
                    continue;
                }
                // `{[Teléfono]}`: llaves sin orden, solo texto.
                if let Some(inner) = s[pos..end]
                    .strip_prefix('{')
                    .and_then(|group| group.strip_suffix('}'))
                    .filter(|inner| !inner.starts_with('\\') && plain(inner))
                {
                    inline(inner, marks, out);
                    pos = end;
                    continue;
                }
                out.raw(&s[pos..end], marks);
                pos = end;
            }
            b'}' | b'&' | b'#' | b'^' | b'_' => {
                out.raw(&rest[..1], marks);
                pos += 1;
            }
            // Atajos de babel ("-, "/…): significan algo, no son comillas.
            b'"' if rest[1..].starts_with(['-', '=', '~', '/', '<', '>', '`', '\'', '|']) => {
                out.raw(&rest[..2], marks);
                pos += 2;
            }
            b'~' => {
                out.text('\u{a0}', &rest[..1], marks);
                pos += 1;
            }
            b'\\' => pos = inline_command(s, pos, marks, out),
            _ => {
                let ligature = LIGATURES
                    .into_iter()
                    .find(|(from, _)| rest.starts_with(from));
                if let Some((from, to)) = ligature {
                    for c in to.chars() {
                        out.text(c, &rest[..from.len()], marks);
                    }
                    pos += from.len();
                } else {
                    let c = rest.chars().next().unwrap_or(' ');
                    out.text(c, &rest[..c.len_utf8()], marks);
                    pos += c.len_utf8();
                }
            }
        }
    }
}

/// Interpreta el comando en `pos` y devuelve por dónde seguir.
fn inline_command(s: &str, pos: usize, marks: &Marks, out: &mut Line) -> usize {
    let Some((name, end)) = scan::command(s, pos) else {
        out.raw(&s[pos..], marks);
        return s.len();
    };
    if matches!(name, "%" | "&" | "$" | "#" | "_" | "{" | "}") {
        for c in name.chars() {
            out.text(c, &s[pos..end], marks);
        }
        return end;
    }
    if name == "\\" && !s[end..].starts_with(['[', '*']) {
        out.push(InlineKind::Break, &s[pos..end], marks);
        return end;
    }
    let symbol = match name {
        "textbackslash" => Some("\\"),
        "textasciitilde" => Some("~"),
        "textasciicircum" => Some("^"),
        "textquotedbl" => Some("\""),
        "textless" => Some("<"),
        "textgreater" => Some(">"),
        "textbar" => Some("|"),
        "dots" | "ldots" | "textellipsis" => Some("…"),
        _ => None,
    };
    if let Some(symbol) = symbol {
        for c in symbol.chars() {
            out.text(c, &s[pos..end], marks);
        }
        return if s[end..].starts_with("{}") {
            end + 2
        } else {
            skip_spaces(s, end)
        };
    }
    if let Some((c, end)) = accent(s, name, end) {
        out.text(c, &s[pos..end], marks);
        return end;
    }
    let nested = if name == "textcolor" {
        color(s, end).map(|(color, end)| {
            let mut marks = marks.clone();
            marks.color = Some(color);
            (marks, end)
        })
    } else if name == "resaltado" {
        scan::argument(s, end)
            .filter(|(color, _)| HIGHLIGHTS.contains(&&s[color.clone()]))
            .map(|(color, end)| {
                let mut marks = marks.clone();
                marks.highlight = Some(s[color].into());
                (marks, end)
            })
    } else if name == "mbox" {
        // \mbox{\textsubscript{…}}: así se escriben los índices subrayados o resaltados.
        scan::argument(s, end)
            .filter(|(inner, _)| {
                let text = &s[inner.clone()];
                ["\\textsubscript{", "\\textsuperscript{"]
                    .iter()
                    .any(|start| {
                        text.starts_with(start)
                            && scan::group_end(text, start.len() - 1) == Some(text.len())
                    })
            })
            .map(|_| (marks.clone(), end))
    } else {
        mark(name, marks).map(|marks| (marks, end))
    };
    if let Some((nested, at)) = nested
        && let Some((inner, after)) = scan::argument(s, at)
        && !has_comment(&s[inner.clone()])
        && !s[inner.clone()].trim().is_empty()
    {
        // `\textcolor{rojo}{\bfseries …}`: el cambio de letra vale hasta el final del argumento.
        match switches(&s[inner.start - 1..inner.end + 1], &nested) {
            Some((nested, inner)) => inline(inner, &nested, out),
            None => inline(&s[inner], &nested, out),
        }
        return after;
    }
    // Desconocido: se protege con los argumentos pegados a él.
    let mut after = raw_command_end(s, pos, end);
    if after == end && name.starts_with(|c: char| c.is_ascii_alphabetic()) {
        after = skip_spaces(s, end);
    }
    out.raw(&s[pos..after], marks);
    after
}

/// Órdenes sin argumentos que suelen ir delante de un grupo de texto.
const NO_ARGUMENTS: [&str; 10] = [
    "hfill",
    "hfil",
    "dotfill",
    "quad",
    "qquad",
    "enspace",
    "newline",
    "linebreak",
    "noindent",
    "par",
];

fn raw_command_end(s: &str, pos: usize, end: usize) -> usize {
    if s[pos..].starts_with(r"\(") {
        return scan::math_end(s, pos).unwrap_or(s.len());
    }
    let verbatim = scan::step(s, pos);
    if verbatim > end {
        return verbatim;
    }
    // Sin argumentos: lo que sigue es texto (`\hfill{\small fecha}`).
    if NO_ARGUMENTS.contains(&&s[pos + 1..end]) {
        return end;
    }
    let mut after = end;
    if s[after..].starts_with('*') {
        after += 1;
    }
    while let Some(next) = scan::group_end(s, after) {
        // `\foo{a}{\large b}`: lo segundo es texto con tamaño, no un argumento.
        let text = switches(&s[after..next], &Marks::default()).is_some();
        // Tras un argumento obligatorio, un corchete solo cuenta si detrás viene otro.
        let bracket = after > end
            && s[after..].starts_with('[')
            && (!s[next..].starts_with('{') || s[after + 1..next].contains(['{', '[']));
        if text || bracket {
            break;
        }
        after = next;
    }
    after
}

/// Cambian la letra o el párrafo de una forma que las marcas del texto no guardan, o que solo
/// se entiende al principio de un grupo.
const OTHERS: [&str; 16] = [
    "rm",
    "sf",
    "tt",
    "sc",
    "sffamily",
    "rmfamily",
    "ttfamily",
    "scshape",
    "slshape",
    "upshape",
    "mdseries",
    "normalfont",
    "centering",
    "raggedright",
    "raggedleft",
    "color",
];

/// `{\large\bfseries texto\par}`: formato que abre el grupo y el texto al que se aplica.
fn switches<'s>(group: &'s str, marks: &Marks) -> Option<(Marks, &'s str)> {
    let mut rest = group.strip_prefix('{')?.strip_suffix('}')?.trim_start();
    let mut marks = marks.clone();
    let mut found = false;
    while let Some((name, end)) = scan::command(rest, 0) {
        let mut end = end;
        match name {
            "bfseries" | "bf" => marks.strong = true,
            "scshape" | "sc" => marks.caps = true,
            "itshape" | "it" | "em" => marks.em = Some("textit".into()),
            "fontsize" => {
                let (size, at) = scan::argument(rest, end)?;
                let (_, at) = scan::argument(rest, at)?;
                let size = rest[size].trim().trim_end_matches("pt");
                if !is_size(size) {
                    return None;
                }
                marks.size = Some(size.into());
                let ("selectfont", at) = scan::command(rest, at)? else {
                    return None;
                };
                end = at;
            }
            size if SIZES.contains(&size) => marks.size = Some(size.into()),
            "color" => {
                let (color, at) = color(rest, end)?;
                marks.color = Some(color);
                end = at;
            }
            _ => break,
        }
        found = true;
        rest = &rest[end..];
        // Con «{}» detrás, los espacios siguientes cuentan.
        if let Some(text) = rest.strip_prefix("{}") {
            rest = text;
            break;
        }
        rest = rest.trim_start();
    }
    let text = rest.trim_end();
    let text = text
        .strip_suffix(r"\par")
        .filter(|text| !text.ends_with('\\'))
        .unwrap_or(rest);
    (found && plain(text)).then_some((marks, text))
}

/// Texto de párrafo: sin órdenes de bloque, comentarios ni líneas en blanco.
fn plain(text: &str) -> bool {
    let mut pos = 0;
    while pos < text.len() {
        let other = scan::command(text, pos).is_some_and(|(name, _)| {
            OTHERS.contains(&name) || name == "par" || name == "item" || name == "begin"
        });
        if other {
            return false;
        }
        pos = scan::step(text, pos);
    }
    !text.trim().is_empty() && !has_comment(text) && !scan::has_blank_line(text)
}

/// `\'a`, `\'{a}` y `\'\i` → carácter acentuado.
fn accent(s: &str, name: &str, end: usize) -> Option<(char, usize)> {
    let (_, bases, results) = ACCENTS.iter().find(|(command, ..)| *command == name)?;
    let (base, after) = if let Some((inner, after)) = scan::argument(s, end) {
        (&s[inner], after)
    } else if let Some(("i", after)) = scan::command(s, end) {
        ("i", after)
    } else if name == "c" {
        return None;
    } else {
        let c = s[end..].chars().next()?;
        (&s[end..end + c.len_utf8()], end + c.len_utf8())
    };
    let base = if base == r"\i" { "i" } else { base };
    let index = bases.chars().position(|c| base.chars().eq([c]))?;
    Some((results.chars().nth(index)?, after))
}
