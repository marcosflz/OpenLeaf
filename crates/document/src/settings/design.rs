//! Sangría de primera línea, espacio entre párrafos y color de los títulos.

use super::{Settings, add_managed, commands, managed, read, remove_managed};
use crate::scan;

const INDENT: &str = r"\setlength{\parindent}{";
const GAP: &str = r"\setlength{\parskip}{";
const TITLESEC: &str = r"\usepackage{titlesec}";
const XCOLOR: &str = r"\usepackage{xcolor}";
const COLOR: &str = r"\definecolor{colortitulos}{HTML}{";
const FORMAT: &str = r"\titleformat";

/// Formato de cada nivel de las clases estándar, con el color de los títulos.
const SECTIONS: [(&str, &str); 3] = [
    ("section", r"\Large"),
    ("subsection", r"\large"),
    ("subsubsection", r"\normalsize"),
];

/// Longitud que se puede escribir: número y unidad (`0pt`, `1.25cm`, `0.5em`).
pub(crate) fn valid_length(value: &str) -> bool {
    let Some(at) = value.find(|c: char| c.is_ascii_alphabetic()) else {
        return false;
    };
    let (number, unit) = value.split_at(at);
    number.len() <= 6
        && number
            .parse::<f32>()
            .is_ok_and(|n| (0.0..=100.0).contains(&n))
        && matches!(unit, "pt" | "cm" | "mm" | "em" | "ex" | "in")
}

/// Color en hexadecimal, sin almohadilla.
pub(crate) fn valid_color(value: &str) -> bool {
    value.len() == 6 && value.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Valor de `\setlength{\<register>}{…}`; vacío si el documento no lo cambia.
fn read_length(preamble: &str, register: &str) -> Option<String> {
    // `parskip` fija los dos a su manera.
    if scan::loads_package(preamble, "parskip") {
        return None;
    }
    let mut found = String::new();
    for (name, at) in commands(preamble) {
        if name != "setlength" {
            continue;
        }
        let Some((target, after)) = scan::argument(preamble, at) else {
            continue;
        };
        if preamble[target].trim() != format!("\\{register}") {
            continue;
        }
        let Some((value, _)) = scan::argument(preamble, after) else {
            continue;
        };
        found = preamble[value].trim().to_string();
    }
    Some(found)
}

pub(super) fn read_indent(preamble: &str) -> Option<String> {
    read_length(preamble, "parindent")
}

pub(super) fn read_gap(preamble: &str) -> Option<String> {
    read_length(preamble, "parskip")
}

/// Preámbulo sin el bloque del editor.
fn outside(preamble: &str) -> String {
    let mut text = preamble.to_string();
    if let Some(inner) = managed(preamble) {
        text.replace_range(inner, "");
    }
    text
}

/// Color de los títulos; vacío si son negros, `None` si el documento los cambia por su cuenta.
pub(super) fn read_headings(preamble: &str) -> Option<String> {
    let (_, at) = commands(preamble).find(|(name, _)| *name == "documentclass")?;
    let (_, after) = super::options(preamble, at);
    let class = &preamble[scan::argument(preamble, after)?.0];
    if !matches!(class.trim(), "article" | "report" | "book") {
        return None;
    }
    let own = outside(preamble);
    if ["titlesec", "sectsty"]
        .iter()
        .any(|package| scan::loads_package(&own, package))
    {
        return None;
    }
    let inner = managed(preamble).map_or("", |range| &preamble[range]);
    let color = inner.lines().find_map(|line| {
        let rest = &line[line.find(COLOR)? + COLOR.len()..];
        Some(rest.split('}').next()?.to_string())
    });
    Some(color.unwrap_or_default())
}

fn write_length(text: &mut String, prefix: &str, new: &Option<String>, eol: &str) {
    let get = |text: &str| -> Option<String> {
        let settings = read(text);
        if prefix == INDENT {
            settings.indent
        } else {
            settings.gap
        }
    };
    if *new == get(text) {
        return;
    }
    remove_managed(text, |line| line.starts_with(prefix));
    if *new == get(text) {
        return;
    }
    if let Some(value) = new.as_deref().filter(|value| valid_length(value)) {
        add_managed(text, &format!("{prefix}{value}}}"), eol);
    }
}

/// Escribe sangría y espacio entre párrafos si difieren.
pub(super) fn write_paragraphs(text: &mut String, new: &Settings, eol: &str) {
    write_length(text, INDENT, &new.indent, eol);
    write_length(text, GAP, &new.gap, eol);
}

/// Escribe el color de los títulos. `xcolor`, si lo cargó esta línea, se queda cuando el
/// texto lo necesita (`keep_xcolor`).
pub(super) fn write_headings(text: &mut String, new: &Settings, keep_xcolor: bool, eol: &str) {
    if new.headings == read(text).headings {
        return;
    }
    let had_xcolor = managed(text).is_some_and(|inner| {
        text[inner]
            .lines()
            .any(|line| line.trim().starts_with(XCOLOR) && line.contains(COLOR))
    });
    remove_managed(text, |line| {
        line == TITLESEC || line.contains(COLOR) || line.starts_with(FORMAT)
    });
    if had_xcolor && keep_xcolor {
        add_managed(text, XCOLOR, eol);
    }
    let Some(color) = new.headings.as_deref().filter(|color| valid_color(color)) else {
        return;
    };
    if read(text).headings.is_none() {
        return;
    }
    let load = if scan::loads_package(text, "xcolor") {
        ""
    } else {
        XCOLOR
    };
    add_managed(text, TITLESEC, eol);
    add_managed(
        text,
        &format!("{load}{COLOR}{}}}", color.to_ascii_uppercase()),
        eol,
    );
    if chapters(text) {
        add_managed(
            text,
            r"\titleformat{\chapter}[display]{\normalfont\huge\bfseries\color{colortitulos}}{\chaptertitlename\ \thechapter}{20pt}{\Huge}",
            eol,
        );
    }
    for (name, size) in SECTIONS {
        add_managed(
            text,
            &format!(
                r"\titleformat*{{\{name}}}{{\normalfont{size}\bfseries\color{{colortitulos}}}}"
            ),
            eol,
        );
    }
}

/// La clase tiene capítulos.
fn chapters(preamble: &str) -> bool {
    commands(preamble)
        .find(|(name, _)| *name == "documentclass")
        .and_then(|(_, at)| {
            let (_, after) = super::options(preamble, at);
            scan::argument(preamble, after)
        })
        .is_some_and(|(name, _)| matches!(preamble[name].trim(), "report" | "book"))
}
