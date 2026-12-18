//! Papel, orientación y márgenes: opciones de la clase y de `geometry`.
//!
//! Lo que cambia el editor va en una línea `\geometry{…}` del bloque marcado, con solo lo que
//! difiere de lo que ya decía el documento; `geometry` se carga ahí si nadie lo hacía.

use super::{Settings, add_managed, commands, loads, options, read, remove_managed};
use crate::scan;

/// Papeles que se pueden elegir, por su nombre en `geometry` sin `paper`.
pub const PAPERS: [&str; 6] = ["a4", "a5", "b5", "letter", "legal", "executive"];

const LOAD: &str = r"\usepackage{geometry}";
const SET: &str = r"\geometry{";

/// Opciones que fijan la caja de texto de otra forma: los márgenes no se pueden leer.
const FIXED: [&str; 17] = [
    "scale",
    "hscale",
    "vscale",
    "width",
    "height",
    "textwidth",
    "textheight",
    "total",
    "body",
    "text",
    "hdivide",
    "vdivide",
    "divide",
    "lines",
    "ratio",
    "hmarginratio",
    "vmarginratio",
];

/// Papel de una opción (`a4paper`) o de un valor de `paper=` (`a4paper` o `a4`).
fn paper_of(option: &str) -> Option<&'static str> {
    let name = option.trim();
    let name = name.strip_suffix("paper").unwrap_or(name);
    PAPERS.iter().copied().find(|paper| *paper == name)
}

/// Opciones separadas por comas fuera de llaves.
fn split(options: &str) -> Vec<&str> {
    let (mut out, mut depth, mut start) = (Vec::new(), 0usize, 0);
    for (at, byte) in options.bytes().enumerate() {
        match byte {
            b'{' => depth += 1,
            b'}' => depth = depth.saturating_sub(1),
            b',' if depth == 0 => {
                out.push(&options[start..at]);
                start = at + 1;
            }
            _ => {}
        }
    }
    out.push(&options[start..]);
    out.into_iter()
        .map(str::trim)
        .filter(|option| !option.is_empty())
        .collect()
}

/// Longitud en centímetros: `2.5cm`, `25mm`, `1in`, `72pt` o `72bp`.
pub(super) fn centimetres(value: &str) -> Option<f32> {
    let value = value.trim();
    let at = value.find(|c: char| c.is_ascii_alphabetic())?;
    let (number, unit) = value.split_at(at);
    let number: f32 = number.trim().parse().ok()?;
    let per = match unit.trim() {
        "cm" => 1.0,
        "mm" => 0.1,
        "in" => 2.54,
        "pt" => 2.54 / 72.27,
        "bp" => 2.54 / 72.0,
        _ => return None,
    };
    Some(number * per)
}

/// Centímetros con dos decimales como mucho: `3`, `2.5`, `1.27`.
fn shown(value: f32) -> String {
    let text = format!("{value:.2}");
    text.trim_end_matches('0').trim_end_matches('.').to_string()
}

/// Márgenes `arriba,abajo,izquierda,derecha` en centímetros, si son válidos.
pub(super) fn margins_of(value: &str) -> Option<[String; 4]> {
    let parts: Vec<f32> = value
        .split(',')
        .map(|part| part.trim().parse::<f32>().ok())
        .collect::<Option<_>>()?;
    let [top, bottom, left, right] = parts[..] else {
        return None;
    };
    let all = [top, bottom, left, right];
    all.iter()
        .all(|margin| (0.0..=15.0).contains(margin))
        .then(|| all.map(shown))
}

/// Uno o dos valores (`2cm` o `{2cm,3cm}`) en centímetros.
fn pair(value: &str) -> Option<(f32, f32)> {
    let value = value.trim();
    match value.strip_prefix('{').and_then(|v| v.strip_suffix('}')) {
        Some(inner) => {
            let (a, b) = inner.split_once(',')?;
            Some((centimetres(a)?, centimetres(b)?))
        }
        None => centimetres(value).map(|cm| (cm, cm)),
    }
}

/// Nombre de la clase y sus opciones.
fn class(preamble: &str) -> Option<(&str, &str)> {
    let (_, at) = commands(preamble).find(|(name, _)| *name == "documentclass")?;
    let (options, after) = options(preamble, at);
    let name = &preamble[scan::argument(preamble, after)?.0];
    Some((name.trim(), options.map_or("", |range| &preamble[range])))
}

/// Papel, orientación y márgenes; `None` lo que el documento fija de otra forma.
pub(super) fn read_page(preamble: &str) -> (Option<String>, Option<String>, Option<String>) {
    let Some((name, class_options)) = class(preamble) else {
        return (None, None, None);
    };
    if name == "beamer" {
        return (None, None, None);
    }
    // Las clases estándar usan carta si no dicen otra cosa.
    let standard = matches!(name, "article" | "report" | "book" | "letter");
    let mut paper = standard.then_some("letter");
    let mut landscape = false;
    for option in split(class_options) {
        if let Some(found) = paper_of(option) {
            paper = Some(found);
        }
        landscape |= option == "landscape";
    }
    let (mut margins, mut fixed) = ([None::<f32>; 4], false);
    for (command, at) in commands(preamble) {
        let options = match command {
            "usepackage" | "RequirePackage" => {
                let (options, after) = options(preamble, at);
                let Some((names, _)) = scan::argument(preamble, after) else {
                    continue;
                };
                if !loads(&preamble[names], "geometry") {
                    continue;
                }
                options.map_or("", |range| &preamble[range])
            }
            "geometry" => match scan::argument(preamble, at) {
                Some((inner, _)) => &preamble[inner],
                None => continue,
            },
            _ => continue,
        };
        for option in split(options) {
            let (key, value) = match option.split_once('=') {
                Some((key, value)) => (key.trim(), Some(value.trim())),
                None => (option, None),
            };
            let switch = value.is_none_or(|value| value == "true");
            let mut set = |sides: &[usize], cm: Option<f32>| {
                for side in sides {
                    margins[*side] = cm;
                }
            };
            match key {
                _ if value.is_none() && paper_of(key).is_some() => paper = paper_of(key),
                "paper" | "papername" => paper = value.and_then(paper_of),
                "papersize" | "paperwidth" | "paperheight" => paper = None,
                "landscape" => landscape = switch,
                "portrait" => landscape = !switch,
                "margin" => match value.and_then(pair) {
                    Some((cm, other)) if cm == other => set(&[0, 1, 2, 3], Some(cm)),
                    _ => fixed = true,
                },
                "hmargin" | "vmargin" => {
                    let sides = if key == "hmargin" { [2, 3] } else { [0, 1] };
                    match value.and_then(pair) {
                        Some((a, b)) => {
                            set(&sides[..1], Some(a));
                            set(&sides[1..], Some(b));
                        }
                        None => fixed = true,
                    }
                }
                "top" | "tmargin" => set(&[0], value.and_then(centimetres)),
                "bottom" | "bmargin" => set(&[1], value.and_then(centimetres)),
                "left" | "lmargin" | "inner" => set(&[2], value.and_then(centimetres)),
                "right" | "rmargin" | "outer" => set(&[3], value.and_then(centimetres)),
                _ if FIXED.contains(&key) => fixed = true,
                _ => {}
            }
        }
    }
    let margins = match margins {
        _ if fixed => None,
        [Some(top), Some(bottom), Some(left), Some(right)] => {
            Some([top, bottom, left, right].map(shown).join(","))
        }
        // Los de la clase, o los que calcula `geometry` por su cuenta.
        _ => Some(String::new()),
    };
    let orientation = if landscape { "landscape" } else { "portrait" };
    (paper.map(Into::into), Some(orientation.into()), margins)
}

/// Escribe papel, orientación y márgenes si difieren.
pub(super) fn write_page(text: &mut String, new: &Settings, eol: &str) {
    let page = |s: &Settings| (s.paper.clone(), s.orientation.clone(), s.margins.clone());
    if page(new) == page(&read(text)) {
        return;
    }
    remove_managed(text, |line| line == LOAD || line.starts_with(SET));
    let now = read(text);
    if page(new) == page(&now) {
        return;
    }
    let mut keys = Vec::new();
    if new.paper != now.paper
        && let Some(paper) = new.paper.as_deref().and_then(paper_of)
    {
        keys.push(format!("{paper}paper"));
    }
    if new.orientation != now.orientation
        && let Some(orientation) = new
            .orientation
            .as_deref()
            .filter(|value| matches!(*value, "portrait" | "landscape"))
    {
        keys.push(orientation.to_string());
    }
    if new.margins != now.margins
        && let Some([top, bottom, left, right]) = new.margins.as_deref().and_then(margins_of)
    {
        keys.push(format!(
            "top={top}cm,bottom={bottom}cm,left={left}cm,right={right}cm"
        ));
    }
    if keys.is_empty() {
        return;
    }
    if !scan::loads_package(text, "geometry") {
        add_managed(text, LOAD, eol);
    }
    add_managed(text, &format!("{SET}{}}}", keys.join(",")), eol);
}
