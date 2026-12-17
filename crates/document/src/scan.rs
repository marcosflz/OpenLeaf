//! Recorrido léxico de LaTeX: comentarios, grupos, argumentos y entornos.
//!
//! Todas las posiciones son índices de byte sobre límites de carácter.

use std::ops::Range;

/// Entornos cuyo interior es literal.
const VERBATIM: &[&str] = &[
    "verbatim",
    "verbatim*",
    "Verbatim",
    "lstlisting",
    "minted",
    "comment",
];

/// Fin del comentario que empieza en `at`, con su salto de línea.
pub(crate) fn comment_end(s: &str, at: usize) -> usize {
    s[at..].find('\n').map_or(s.len(), |n| at + n + 1)
}

/// Nombre del comando que empieza en `at` (`\`), sin la barra, y su fin.
pub(crate) fn command(s: &str, at: usize) -> Option<(&str, usize)> {
    let rest = s.get(at..)?.strip_prefix('\\')?;
    let letters = rest
        .find(|c: char| !c.is_ascii_alphabetic() && c != '@')
        .unwrap_or(rest.len());
    let len = if letters > 0 {
        letters
    } else {
        rest.chars().next()?.len_utf8()
    };
    Some((&rest[..len], at + 1 + len))
}

/// Fin de `\verb|…|` si `at` lo inicia.
fn verb_end(s: &str, at: usize) -> Option<usize> {
    let (name, mut end) = command(s, at)?;
    if name != "verb" {
        return None;
    }
    if s[end..].starts_with('*') {
        end += 1;
    }
    let delimiter = s[end..].chars().next()?;
    let start = end + delimiter.len_utf8();
    let close = s[start..].find(delimiter)?;
    Some(start + close + delimiter.len_utf8())
}

/// Avanza un elemento léxico desde `at`: comentario, comando, `\verb` o carácter.
pub(crate) fn step(s: &str, at: usize) -> usize {
    match s.as_bytes()[at] {
        b'%' => comment_end(s, at),
        b'\\' => verb_end(s, at)
            .or_else(|| command(s, at).map(|(_, end)| end))
            .unwrap_or(s.len()),
        _ => at + s[at..].chars().next().map_or(1, char::len_utf8),
    }
}

/// Cierre del grupo abierto en `at` (`{` o `[`). Devuelve la posición tras el cierre.
pub(crate) fn group_end(s: &str, at: usize) -> Option<usize> {
    let close = match s.as_bytes().get(at)? {
        b'{' => b'}',
        b'[' => b']',
        _ => return None,
    };
    let mut pos = at + 1;
    while pos < s.len() {
        let byte = s.as_bytes()[pos];
        if byte == close {
            return Some(pos + 1);
        }
        if byte == b'{' {
            pos = group_end(s, pos)?;
        } else if byte == b'}' {
            return None;
        } else {
            pos = step(s, pos);
        }
    }
    None
}

/// Argumento obligatorio en `at`: rango interior y posición tras el cierre.
pub(crate) fn argument(s: &str, at: usize) -> Option<(Range<usize>, usize)> {
    if s.as_bytes().get(at) != Some(&b'{') {
        return None;
    }
    let end = group_end(s, at)?;
    Some((at + 1..end - 1, end))
}

/// Nombre del entorno si `at` inicia `\begin{…}` o `\end{…}`, y su fin.
pub(crate) fn environment<'s>(s: &'s str, at: usize, word: &str) -> Option<(&'s str, usize)> {
    let (name, end) = command(s, at)?;
    if name != word {
        return None;
    }
    let (inner, end) = argument(s, end)?;
    Some((&s[inner], end))
}

/// Interior y fin del entorno cuyo `\begin{name}` termina en `inner`.
pub(crate) fn environment_end(
    s: &str,
    name: &str,
    inner: usize,
    limit: usize,
) -> Option<(usize, usize)> {
    if VERBATIM.contains(&name) {
        let close = format!("\\end{{{name}}}");
        let at = inner + s[inner..limit].find(&close)?;
        return Some((at, at + close.len()));
    }
    let mut pos = inner;
    while pos < limit {
        if let Some((nested, end)) = environment(s, pos, "begin") {
            pos = environment_end(s, nested, end, limit)?.1;
        } else if let Some((closed, end)) = environment(s, pos, "end") {
            return (closed == name && end <= limit).then_some((pos, end));
        } else {
            pos = step(s, pos);
        }
    }
    None
}

/// Fin de la fórmula en línea o destacada que empieza en `at`.
pub(crate) fn math_end(s: &str, at: usize) -> Option<usize> {
    let rest = &s[at..];
    let (open, close) = [("$$", "$$"), ("$", "$"), (r"\[", r"\]"), (r"\(", r"\)")]
        .into_iter()
        .find(|(open, _)| rest.starts_with(open))?;
    let mut pos = at + open.len();
    while pos < s.len() {
        if s[pos..].starts_with(close) {
            return Some(pos + close.len());
        }
        pos = step(s, pos);
    }
    None
}

/// Cuerpo del documento: entre `\begin{document}` y `\end{document}`.
pub(crate) fn body_range(s: &str) -> Option<Range<usize>> {
    let mut pos = 0;
    while pos < s.len() {
        if let Some(("document", start)) = environment(s, pos, "begin") {
            // El cierre se busca desde el final: el cuerpo puede estar a medio escribir.
            let mut close = None;
            let mut pos = start;
            while pos < s.len() {
                if let Some(("document", _)) = environment(s, pos, "end") {
                    close = Some(pos);
                    break;
                }
                pos = match environment(s, pos, "begin") {
                    Some((name, inner)) if VERBATIM.contains(&name) => {
                        environment_end(s, name, inner, s.len()).map_or(inner, |(_, end)| end)
                    }
                    _ => step(s, pos),
                };
            }
            return close.map(|end| start..end);
        }
        pos = step(s, pos);
    }
    None
}

/// Preámbulo: hasta el `\begin{document}` que termina en `body_start`.
pub(crate) fn preamble(s: &str, body_start: usize) -> Range<usize> {
    0..s[..body_start].rfind(r"\begin").unwrap_or(body_start)
}

/// Rango interior del último `\name{…}` de `range` a nivel exterior.
pub(crate) fn command_argument(s: &str, range: Range<usize>, name: &str) -> Option<Range<usize>> {
    let mut found = None;
    let mut pos = range.start;
    while pos < range.end {
        if let Some((candidate, end)) = command(s, pos)
            && candidate == name
            && let Some((inner, after)) = argument(s, end)
        {
            found = Some(inner);
            pos = after;
            continue;
        }
        pos = match s.as_bytes()[pos] {
            b'{' => group_end(s, pos).unwrap_or(pos + 1),
            _ => step(s, pos),
        };
    }
    found
}

/// `true` si el preámbulo carga `package`.
pub(crate) fn loads_package(preamble: &str, package: &str) -> bool {
    let mut pos = 0;
    while pos < preamble.len() {
        if let Some(("usepackage" | "RequirePackage", mut end)) = command(preamble, pos) {
            if preamble.as_bytes().get(end) == Some(&b'[') {
                end = group_end(preamble, end).unwrap_or(end);
            }
            if let Some((inner, _)) = argument(preamble, end)
                && preamble[inner]
                    .split(',')
                    .any(|name| name.trim() == package)
            {
                return true;
            }
        }
        pos = step(preamble, pos);
    }
    false
}

/// Longitud del comentario con el que continúa la línea, sin su salto (0 si no hay).
pub(crate) fn trailing_comment(gap: &str) -> usize {
    let line = &gap[..gap.find('\n').unwrap_or(gap.len())];
    if line.trim_start().starts_with('%') {
        line.trim_end().len()
    } else {
        0
    }
}

/// `true` si la separación contiene una línea en blanco.
pub(crate) fn has_blank_line(gap: &str) -> bool {
    gap.match_indices('\n').any(|(at, _)| blank_line(gap, at))
}

/// `true` si en `at` empieza una separación de párrafo (línea en blanco).
pub(crate) fn blank_line(s: &str, at: usize) -> bool {
    let rest = &s[at..];
    let space = rest
        .find(|c: char| !c.is_ascii_whitespace())
        .unwrap_or(rest.len());
    rest[..space].matches('\n').count() > 1
}
