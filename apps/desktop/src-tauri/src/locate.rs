//! De la página al código y al revés: qué texto de un lado es el seleccionado en el otro.
//!
//! La página nombra un sitio por el número de orden de su texto (sin contar los vacíos) y la
//! posición dentro. El código, por la posición en unidades UTF-16 con finales de línea de un
//! carácter, como las cuenta su editor.

use std::ops::Range;

use lsx_document::{Anchor, Document};
use serde::{Deserialize, Serialize};

/// Sitio de la página. Sin `at`, el bloque entero.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Spot {
    /// Número de orden del texto o bloque protegido.
    pub text: usize,
    pub at: Option<usize>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct CodeRange {
    pub from: usize,
    pub to: usize,
}

/// Tramo del código que corresponde a lo seleccionado entre `from` y `to` en la página.
pub fn in_code(document: &Document, from: Spot, to: Spot) -> Option<CodeRange> {
    let anchors = document.anchors();
    let first = anchors.get(from.text)?;
    let last = anchors.get(to.text)?;
    let start = from
        .at
        .and_then(|at| first.atoms.get(at))
        .map_or_else(|| edge(first, from.at).end, |atom| atom.start);
    let start = if from.at.is_none() {
        first.range.start
    } else {
        start
    };
    let end = match to.at {
        None => last.range.end,
        Some(0) => edge(last, Some(0)).start,
        Some(at) => last
            .atoms
            .get(at - 1)
            .map_or(edge(last, to.at).end, |atom| atom.end),
    };
    let source = document.source();
    Some(CodeRange {
        from: units(source, start),
        to: units(source, end.max(start)),
    })
}

/// Lo que ocupa el texto de `anchor`, sin las órdenes de alrededor.
fn edge(anchor: &Anchor, at: Option<usize>) -> Range<usize> {
    match (at, anchor.atoms.first(), anchor.atoms.last()) {
        (Some(_), Some(first), Some(last)) => first.start..last.end,
        _ => anchor.range.clone(),
    }
}

/// Sitios de la página entre los que está lo seleccionado en el código.
pub fn in_page(document: &Document, from: usize, to: usize) -> Option<(Spot, Spot)> {
    let source = document.source();
    let range = byte(source, from)..byte(source, to);
    let anchors = document.anchors();
    let touched = |part: &Range<usize>| part.start < range.end && part.end > range.start;
    let mut found = anchors
        .iter()
        .enumerate()
        .filter(|(_, anchor)| touched(&anchor.range));
    let first = found.next()?;
    let last = found.next_back().unwrap_or(first);
    let spot = |(text, anchor): (usize, &Anchor), end: bool| {
        let at = if end {
            anchor.atoms.iter().rposition(touched).map(|at| at + 1)
        } else {
            anchor.atoms.iter().position(touched)
        };
        Spot { text, at }
    };
    let (start, end) = (spot(first, false), spot(last, true));
    if first.0 == last.0 && start.at.is_none() != end.at.is_none() {
        return None;
    }
    Some((start, end))
}

/// Posición del editor de código de la posición `at` del archivo.
fn units(source: &str, at: usize) -> usize {
    let before = &source[..at];
    before.encode_utf16().count() - before.matches("\r\n").count()
}

/// Lo contrario de [`units`].
fn byte(source: &str, at: usize) -> usize {
    let mut count = 0;
    for (index, c) in source.char_indices() {
        if count >= at {
            return index;
        }
        if c != '\r' || !source[index..].starts_with("\r\n") {
            count += c.len_utf16();
        }
    }
    source.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    const SOURCE: &str = "\\begin{document}\r\nHola \\textbf{mundo 😀} fin.\r\n\r\n\\[ x \\]\r\n\r\n\\section{Título}\r\n\\end{document}\r\n";

    fn code(from: Spot, to: Spot) -> String {
        let found = in_code(&Document::parse(SOURCE).unwrap(), from, to).unwrap();
        let text: Vec<u16> = SOURCE.replace("\r\n", "\n").encode_utf16().collect();
        String::from_utf16(&text[found.from..found.to]).unwrap()
    }

    fn spot(text: usize, at: usize) -> Spot {
        Spot { text, at: Some(at) }
    }

    #[test]
    fn de_la_pagina_al_codigo_y_vuelta() {
        assert_eq!(code(spot(0, 5), spot(0, 10)), "mundo");
        assert_eq!(
            code(spot(0, 0), spot(0, 18)),
            "Hola \\textbf{mundo 😀} fin."
        );
        let formula = Spot { text: 1, at: None };
        assert_eq!(code(formula, formula), "\\[ x \\]");
        assert_eq!(code(spot(2, 0), spot(2, 6)), "Título");
        // Una selección que acaba al empezar el bloque siguiente.
        assert!(code(spot(0, 13), spot(2, 0)).ends_with("\\section{"));

        let document = Document::parse(SOURCE).unwrap();
        for (from, to) in [
            (spot(0, 5), spot(0, 13)),
            (spot(0, 2), spot(2, 3)),
            (formula, formula),
        ] {
            let found = in_code(&document, from, to).unwrap();
            assert_eq!(in_page(&document, found.from, found.to), Some((from, to)));
        }
        // Solo la orden, sin texto: el párrafo entero.
        let whole = Spot { text: 0, at: None };
        assert_eq!(in_page(&document, 24, 28), Some((whole, whole)));
        // El preámbulo no está en la página.
        assert_eq!(in_page(&document, 0, 5), None);
    }
}
