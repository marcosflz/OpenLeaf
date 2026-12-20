//! `lsx-document` — LaTeX ⇄ modelo editable, sin pérdida (plan 0.4, F0/F2).
//!
//! El `.tex` es la única fuente de verdad. [`Document`] guarda el texto original y los
//! rangos de cada bloque. Al aplicar un modelo editado se comparan los bloques y solo se
//! reescriben los que cambiaron: el resto conserva sus bytes, comentarios incluidos.
//!
//! Lo que no se entiende viaja como bloque o fragmento protegido ([`Block::Raw`],
//! [`InlineKind::Raw`]) con su LaTeX literal.

mod anchors;
mod emit;
mod model;
mod parse;
mod pm;
mod scan;
mod settings;
mod unicode;

use std::collections::HashMap;
use std::mem::discriminant;
use std::ops::Range;

pub use anchors::{Anchor, Protected};
pub use model::{Align, Block, Inline, InlineKind, Marks};
pub use pm::PmError;
pub use settings::{HeadingStyle, ListStyle, Settings};

use model::canonical_blocks;

/// El archivo no puede mostrarse como página.
#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum DocumentError {
    #[error("el archivo no contiene \\begin{{document}} y \\end{{document}}")]
    NoBody,
}

/// Clase de una [`Leaf`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LeafKind {
    Paragraph,
    Heading,
    Title,
    Raw,
    /// Fila de columnas (`minipage` seguidas). Detrás va su contenido, con `inside`.
    Box,
    /// Cuadro de texto: en un sitio fijo de su hoja, fuera del texto.
    Frame,
}

/// Parte de la página que LaTeX coloca por separado, con su rango en el texto.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Leaf {
    pub kind: LeafKind,
    pub range: Range<usize>,
    /// Está dentro de la fila de columnas anterior.
    pub inside: bool,
    /// Solo separa o cambia la letra: no imprime nada.
    pub blank: bool,
}

/// Documento LaTeX abierto: texto original más bloques localizados en él.
#[derive(Debug, Clone)]
pub struct Document {
    source: String,
    body: Range<usize>,
    blocks: Vec<(Block, Range<usize>)>,
}

impl Document {
    /// Analiza un archivo completo.
    pub fn parse(source: impl Into<String>) -> Result<Self, DocumentError> {
        let source = source.into();
        let body = scan::body_range(&source).ok_or(DocumentError::NoBody)?;
        let blocks = parse::blocks(&source, body.clone());
        Ok(Self {
            source,
            body,
            blocks,
        })
    }

    /// Texto LaTeX actual.
    pub fn source(&self) -> &str {
        &self.source
    }

    /// Bloques del cuerpo, en orden.
    pub fn blocks(&self) -> impl Iterator<Item = &Block> {
        self.blocks.iter().map(|(block, _)| block)
    }

    /// Párrafos, títulos y bloques protegidos, en el orden de la página y sin los vacíos.
    pub fn leaves(&self) -> Vec<Leaf> {
        parse::leaves(&self.source, &self.blocks)
    }

    /// Dónde está en el archivo cada texto de la página.
    pub fn anchors(&self) -> Vec<Anchor> {
        let preamble = scan::preamble(&self.source, self.body.start);
        anchors::anchors(&self.source, preamble, &self.blocks)
    }

    /// Lo que la página enseña como código en lugar de como texto editable, y por qué.
    pub fn protected(&self) -> Vec<Protected> {
        anchors::protected(&self.source, &self.anchors())
    }

    /// Modelo en el JSON de ProseMirror que consume la página.
    pub fn to_pm(&self) -> serde_json::Value {
        let mut json = pm::to_json(self.blocks(), &self.settings());
        let preamble = &self.source[scan::preamble(&self.source, self.body.start)];
        pm::paint(&mut json, &pm::defined_colors(preamble));
        json
    }

    /// Ajustes del documento entero: idioma, letra, página, números…
    pub fn settings(&self) -> Settings {
        let preamble = &self.source[scan::preamble(&self.source, self.body.start)];
        Settings {
            numbers: settings::read_numbers(preamble, &self.source[self.body.clone()]),
            ..settings::read(preamble)
        }
    }

    /// Aspecto de los títulos que define el propio documento con `titlesec`.
    pub fn heading_styles(&self) -> Vec<HeadingStyle> {
        let preamble = &self.source[scan::preamble(&self.source, self.body.start)];
        settings::heading_styles(preamble, &pm::defined_colors(preamble))
    }

    /// Sangría y espacios de las listas que fija el documento con `enumitem`.
    pub fn list_style(&self) -> Option<ListStyle> {
        let preamble = &self.source[scan::preamble(&self.source, self.body.start)];
        settings::list_style(preamble, &pm::defined_colors(preamble))
    }

    /// Cambia los ajustes que difieran. Devuelve `true` si cambió el texto.
    pub fn apply_settings(&mut self, new: &Settings) -> bool {
        if *new == self.settings() {
            return false;
        }
        let preamble = scan::preamble(&self.source, self.body.start);
        let eol = if self.source.contains("\r\n") {
            "\r\n"
        } else {
            "\n"
        };
        // Si el texto usa colores, `xcolor` se queda aunque se quite el de los títulos.
        let blocks: Vec<Block> = self.blocks().cloned().collect();
        let keep_xcolor = emit::requirements(&blocks, |_| false, "")
            .iter()
            .any(|line| line == r"\usepackage{xcolor}");
        let mut text = settings::write(&self.source[preamble.clone()], new, keep_xcolor, eol);
        settings::write_numbers(&mut text, new, &self.source[self.body.clone()], eol);
        if text == self.source[preamble.clone()] {
            return false;
        }
        let mut source = self.source.clone();
        source.replace_range(preamble, &text);
        if let Ok(next) = Self::parse(source) {
            *self = next;
        }
        true
    }

    /// Aplica el JSON de ProseMirror editado. Devuelve `true` si cambió el texto.
    pub fn apply_pm(&mut self, json: &serde_json::Value) -> Result<bool, PmError> {
        self.apply_pm_from(json, None)
    }

    /// Como [`Self::apply_pm`], con el texto del que vienen los bloques nuevos (una propuesta
    /// del asistente que se acepta en la página): esos bloques se escriben como están allí,
    /// con su misma separación. Así no se parte lo que iba junto (`\end{minipage}\hfill`).
    pub fn apply_pm_from(
        &mut self,
        json: &serde_json::Value,
        reference: Option<&str>,
    ) -> Result<bool, PmError> {
        let blocks = pm::from_json(json)?;
        let settings = pm::settings(json, &self.settings());
        let settings = self.apply_settings(&settings);
        let reference = reference.and_then(|text| Self::parse(text).ok());
        Ok(self.apply_from(blocks, reference.as_ref()) || settings)
    }

    /// Reescribe solo los bloques que difieren. Devuelve `true` si cambió el texto.
    pub fn apply(&mut self, new: Vec<Block>) -> bool {
        self.apply_from(new, None)
    }

    fn apply_from(&mut self, new: Vec<Block>, reference: Option<&Document>) -> bool {
        let new = canonical_blocks(new);
        let old: Vec<Block> = self
            .blocks
            .iter()
            .map(|(block, _)| block.clone().canonical())
            .collect();
        if old == new {
            return false;
        }
        // Primero se intenta sin tocar las separaciones. Si así los bloques se leyeran de otra
        // forma (archivos a medio escribir), se separan con líneas en blanco.
        let mut body = self.rebuild(&old, &new, false, reference);
        if !self.reads_as(&body, &new) && reference.is_some() {
            body = self.rebuild(&old, &new, false, None);
        }
        if !self.reads_as(&body, &new) {
            body = self.rebuild(&old, &new, true, None);
        }
        let mut edits = vec![(self.body.clone(), body)];
        self.preamble_edits(&old, &new, &mut edits);
        edits.sort_by_key(|(range, _)| (range.start, range.end));
        let mut source = self.source.clone();
        for (range, text) in edits.into_iter().rev() {
            source.replace_range(range, &text);
        }
        let changed = source != self.source;
        // La emisión nunca toca los delimitadores del cuerpo.
        if let Ok(next) = Self::parse(source) {
            *self = next;
        }
        changed
    }

    /// El cuerpo `body` contiene justo esos bloques.
    fn reads_as(&self, body: &str, blocks: &[Block]) -> bool {
        let source = format!(
            "{}{body}{}",
            &self.source[..self.body.start],
            &self.source[self.body.end..]
        );
        // Los datos de la portada aún no están en el preámbulo: basta con que siga ahí.
        let same = |found: Block, block: &Block| match block {
            Block::Title { .. } => {
                matches!(&found, Block::Title { .. }) || found == Block::Raw(r"\maketitle".into())
            }
            _ => found.canonical() == *block,
        };
        Self::parse(source).is_ok_and(|parsed| {
            parsed.blocks.len() == blocks.len()
                && parsed
                    .blocks
                    .into_iter()
                    .zip(blocks)
                    .all(|((found, _), block)| same(found, block))
        })
    }

    /// Separación original entre el bloque `j - 1` y el `j`.
    fn gap_before(&self, j: usize) -> String {
        self.source[self.blocks[j - 1].1.end..self.blocks[j].1.start].to_string()
    }

    /// Final de línea del archivo aplicado a texto generado.
    fn eol(&self, text: &str) -> String {
        if self.source.contains("\r\n") {
            text.replace("\r\n", "\n").replace('\n', "\r\n")
        } else {
            text.to_string()
        }
    }

    /// Qué bloque antiguo ocupa el lugar de cada bloque nuevo, en orden creciente.
    fn origins(old: &[Block], new: &[Block]) -> Vec<Option<usize>> {
        let mut ids: HashMap<&Block, usize> = HashMap::new();
        let mut key = |block| {
            let next = ids.len();
            *ids.entry(block).or_insert(next)
        };
        let a: Vec<usize> = old.iter().map(&mut key).collect();
        let b: Vec<usize> = new.iter().map(&mut key).collect();
        let mut origins = vec![None; new.len()];
        for op in similar::capture_diff_slices(similar::Algorithm::Myers, &a, &b) {
            let (from, to) = (op.old_range(), op.new_range());
            // Un bloque editado sigue siendo el mismo: así se reescribe solo lo que cambia.
            let edited = from.len() == to.len();
            for (o, n) in from.zip(to) {
                if a[o] == b[n] || edited && discriminant(&old[o]) == discriminant(&new[n]) {
                    origins[n] = Some(o);
                }
            }
        }
        origins
    }

    /// LaTeX de un bloque editado. Del original se conserva todo lo que hay antes y después
    /// del cambio: cortes de línea, espacios y formas de escribir los acentos.
    fn revise(&self, at: usize, old: &Block, new: &Block) -> String {
        let source = &self.source[self.blocks[at].1.clone()];
        if let Some(text) = Self::revise_box(source, old, new) {
            return text;
        }
        let (before, after) = (emit::block(old), emit::block(new));
        let mut head = common(before.chars(), after.chars());
        let room = before.len().min(after.len()) - head;
        let mut tail = common(before.chars().rev(), after.chars().rev()).min(room);
        while !before.is_char_boundary(before.len() - tail)
            || !after.is_char_boundary(after.len() - tail)
        {
            tail -= 1;
        }
        let (kept, from) = align(source, &before[..head]);
        head = kept;
        let (kept, to) = align_back(source, &before[before.len() - tail..]);
        tail = kept;
        if from <= source.len() - to {
            let text = format!(
                "{}{}{}",
                &source[..from],
                self.eol(&after[head..after.len() - tail]),
                &source[source.len() - to..]
            );
            let wrapped = format!("\\begin{{document}}{text}\n\\end{{document}}");
            let same = Self::parse(wrapped).is_ok_and(|parsed| {
                parsed
                    .blocks
                    .into_iter()
                    .map(|(block, _)| block.canonical())
                    .eq([new.clone()])
            });
            if same {
                return text;
            }
        }
        self.eol(&after)
    }

    /// Una caja con el mismo entorno y ancho: el cambio se aplica dentro, como en un
    /// documento aparte, y lo demás de la caja conserva sus bytes.
    fn revise_box(source: &str, old: &Block, new: &Block) -> Option<String> {
        let (
            Block::Box { env, args, .. },
            Block::Box {
                env: new_env,
                args: new_args,
                blocks,
                ..
            },
        ) = (old, new)
        else {
            return None;
        };
        if env != new_env || args.trim() != new_args.trim() {
            return None;
        }
        let (open, shut) = if env.is_empty() {
            ("{".to_string(), "}".to_string())
        } else {
            (format!("\\begin{{{env}}}"), format!("\\end{{{env}}}"))
        };
        let rest = source.strip_prefix(&open)?;
        let inner = open.len() + rest.find(args.trim())? + args.trim().len();
        let close = source.rfind(&shut)?;
        let mut inside = Self::parse(format!(
            "\\begin{{document}}{}\\end{{document}}",
            &source[inner..close]
        ))
        .ok()?;
        inside.apply(blocks.clone());
        Some(format!(
            "{}{}{}",
            &source[..inner],
            &inside.source[inside.body.clone()],
            &source[close..]
        ))
    }

    /// Cuerpo nuevo. Los bloques intactos y las separaciones (con sus comentarios)
    /// conservan sus bytes.
    fn rebuild(
        &self,
        old: &[Block],
        new: &[Block],
        strict: bool,
        reference: Option<&Document>,
    ) -> String {
        let old: Vec<Block> = old.iter().map(model::itself).collect();
        let bare: Vec<Block> = new.iter().map(model::itself).collect();
        // Bloques de la referencia ya usados y el que se usó en el bloque anterior.
        let reference_blocks: Vec<Block> = reference
            .map(|r| {
                r.blocks()
                    .map(|b| model::itself(&b.clone().canonical()))
                    .collect()
            })
            .unwrap_or_default();
        let mut reference_next = 0;
        let mut reference_previous: Option<usize> = None;
        // gaps[i] precede al bloque i; el último cierra el cuerpo.
        let mut gaps: Vec<&str> = Vec::with_capacity(old.len() + 1);
        let mut from = self.body.start;
        for (_, range) in &self.blocks {
            gaps.push(&self.source[from..range.start]);
            from = range.end;
        }
        gaps.push(&self.source[from..self.body.end]);
        if old.is_empty() && gaps[0].trim().is_empty() {
            gaps[0] = "\n";
        }

        let mut out = String::new();
        let mut used = 0; // separaciones ya escritas
        let mut previous: Option<(&Block, Option<usize>)> = None;
        for ((block, same), origin) in new.iter().zip(&bare).zip(Self::origins(&old, &bare)) {
            let target = origin.map_or(usize::from(previous.is_none()), |o| o + 1);
            let mut gap = merge_gaps(gaps.get(used..target.max(used)).unwrap_or(&[]));
            used = used.max(target);
            let found = reference_blocks[reference_next.min(reference_blocks.len())..]
                .iter()
                .position(|candidate| candidate == same)
                .map(|offset| reference_next + offset);
            if let Some(j) = found {
                reference_next = j + 1;
            }
            let unchanged = origin.is_some_and(|o| old[o] == *same);
            // Escrito como en la referencia y justo detrás de su vecino de allí.
            let copied = found.filter(|_| !unchanged);
            let joined = copied.is_some_and(|j| j > 0 && reference_previous == Some(j - 1));
            reference_previous = found;
            if let (Some(j), Some(reference)) = (copied.filter(|_| joined), reference)
                && previous.is_some()
                && gap.trim().is_empty()
            {
                out.push_str(&self.eol(&reference.gap_before(j)));
                out.push_str(&self.eol(&reference.source[reference.blocks[j].1.clone()]));
                previous = Some((block, origin));
                continue;
            }
            if let Some((before, before_origin)) = previous {
                let adjacent = origin.is_some() && before_origin.map(|o| o + 1) == origin;
                if origin.is_none()
                    && let Some(next) = gaps.get_mut(used)
                {
                    // Un comentario a final de línea pertenece al bloque anterior.
                    let cut = scan::trailing_comment(next);
                    gap.push_str(&next[..cut]);
                    *next = &next[cut..];
                }
                if !adjacent && !gap.contains('\n') || origin.is_none() {
                    // Una línea en blanco pondría las columnas una debajo de otra.
                    gap.push_str(&self.eol(model::separator(before, block)));
                } else if (strict || !adjacent)
                    && (flows(before) && flows(block)
                        || matches!(block, Block::Box { breaks: true, .. }))
                    && !scan::has_blank_line(&gap)
                {
                    gap.push_str(&self.eol(if gap.ends_with('\n') { "\n" } else { "\n\n" }));
                }
            }
            out.push_str(&gap);
            match origin {
                Some(o) if old[o] == *same => out.push_str(&self.source[self.blocks[o].1.clone()]),
                _ if copied.is_some() => {
                    let reference = reference.expect("hay referencia");
                    let range = reference.blocks[copied.expect("hay bloque")].1.clone();
                    out.push_str(&self.eol(&reference.source[range]));
                }
                Some(o) => out.push_str(&self.revise(o, &old[o], block)),
                None => out.push_str(&self.eol(&emit::block(block))),
            }
            previous = Some((block, origin));
        }
        let tail = merge_gaps(gaps.get(used..).unwrap_or(&[]));
        // Con el cuerpo vacío no hay último bloque original: `None == None` no cuenta.
        let untouched = previous
            .is_some_and(|(_, origin)| origin.is_some() && origin == old.len().checked_sub(1));
        if (strict || !untouched) && !tail.contains('\n') && !out.ends_with('\n') {
            out.push_str(&self.eol("\n"));
        }
        out.push_str(&tail);
        out
    }

    /// Título, autoría, fecha y paquetes necesarios.
    fn preamble_edits(
        &self,
        old: &[Block],
        new: &[Block],
        edits: &mut Vec<(Range<usize>, String)>,
    ) {
        let preamble = scan::preamble(&self.source, self.body.start);
        let mut lines = Vec::new();
        let is_title = |block: &&Block| matches!(block, Block::Title { .. });
        if let Some(
            block @ Block::Title {
                title,
                author,
                date,
            },
        ) = new.iter().find(is_title)
            && old.iter().find(is_title) != Some(block)
        {
            for (name, value) in [("title", title), ("author", author), ("date", date)] {
                let text = self.eol(&emit::inlines(value));
                match scan::command_argument(&self.source, preamble.clone(), name) {
                    Some(range) if self.source[range.clone()] != text => {
                        let same = parse::inlines(&self.source[range.clone()])
                            == model::canonical_inlines(value.clone());
                        if !same {
                            edits.push((range, text));
                        }
                    }
                    Some(_) => {}
                    // Sin \date LaTeX ya escribe la fecha de hoy.
                    None if name == "date" && text.trim() == r"\today" => {}
                    None => lines.push(format!("\\{name}{{{text}}}")),
                }
            }
        }
        let text = &self.source[preamble.clone()];
        lines.extend(emit::requirements(
            new,
            |package| scan::loads_package(text, package),
            text,
        ));
        if lines.is_empty() {
            return;
        }
        let text = self.eol(&lines.join("\n"));
        if let Some(at) = self.source[preamble.clone()].find(emit::MANAGED_END) {
            let at = preamble.start + at;
            edits.push((at..at, self.eol(&format!("{text}\n"))));
        } else {
            let at = preamble.end;
            edits.push((
                at..at,
                self.eol(&format!(
                    "{}\n{text}\n{}\n\n",
                    emit::MANAGED_START,
                    emit::MANAGED_END
                )),
            ));
        }
    }
}

/// Bytes que comparten dos textos al empezar.
fn common(a: impl Iterator<Item = char>, b: impl Iterator<Item = char>) -> usize {
    a.zip(b)
        .take_while(|(a, b)| a == b)
        .map(|(a, _)| a.len_utf8())
        .sum()
}

/// Recorre `source` y el texto generado a la vez sin distinguir los espacios. Devuelve hasta
/// dónde coinciden: bytes del generado y bytes de `source`.
fn align(source: &str, written: &str) -> (usize, usize) {
    let space = |s: &str| s.len() - s.trim_start().len();
    let (mut w, mut s) = (0, 0);
    loop {
        let (a, b) = (space(&written[w..]), space(&source[s..]));
        // El espacio en el que acaba lo que no cambia pertenece a lo que no cambia.
        if w + a == written.len() {
            return (written.len(), if a > 0 { s + b } else { s });
        }
        let next = written[w + a..].chars().next();
        if next.is_none() || next != source[s + b..].chars().next() {
            return (w, s);
        }
        let len = next.map_or(0, char::len_utf8);
        (w, s) = (w + a + len, s + b + len);
    }
}

/// Lo mismo desde el final.
fn align_back(source: &str, written: &str) -> (usize, usize) {
    let space = |s: &str| s.len() - s.trim_end().len();
    let (mut w, mut s) = (0, 0);
    loop {
        let (left, rest) = (&written[..written.len() - w], &source[..source.len() - s]);
        let (a, b) = (space(left), space(rest));
        if a == left.len() {
            return (written.len(), if a > 0 { s + b } else { s });
        }
        let next = left[..left.len() - a].chars().next_back();
        if next.is_none() || next != rest[..rest.len() - b].chars().next_back() {
            return (w, s);
        }
        let len = next.map_or(0, char::len_utf8);
        (w, s) = (w + a + len, s + b + len);
    }
}

/// Bloque que TeX uniría al siguiente si no los separa una línea en blanco.
fn flows(block: &Block) -> bool {
    match block {
        Block::Paragraph { align, .. } => align.is_none(),
        // Un salto de página ya acaba el párrafo.
        Block::Raw(latex) => !["\\begin", "\\[", "$", "\\newpage", "\\clearpage"]
            .iter()
            .any(|start| latex.starts_with(start)),
        _ => false,
    }
}

/// Une separaciones al borrar bloques: se conservan los comentarios y la última.
fn merge_gaps(gaps: &[&str]) -> String {
    let last = gaps.len().saturating_sub(1);
    gaps.iter()
        .enumerate()
        .filter(|(i, gap)| *i == last || !gap.trim().is_empty())
        .map(|(_, gap)| *gap)
        .collect()
}

#[cfg(test)]
mod tests;
