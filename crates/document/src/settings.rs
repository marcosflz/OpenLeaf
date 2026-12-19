//! Ajustes de todo el documento que viven en el preámbulo: idioma, letra, cuerpo, interlineado,
//! página (papel, orientación, márgenes y número), párrafos y color de los títulos.
//!
//! Lo que añade el editor va en el bloque marcado ([`emit::MANAGED_START`]). Volver al valor
//! anterior quita la línea y deja el archivo como estaba.

use crate::emit;
use crate::scan;

mod design;
mod numbers;
mod page;

pub use design::{HeadingStyle, ListStyle};
pub(crate) use design::{heading_styles, list_style, valid_color, valid_length};
pub(crate) use numbers::{read_numbers, valid_numbers, write_numbers};
pub(crate) use page::PAPERS;

/// Ajustes leídos. `None`: el documento los fija de una forma que no se sabe cambiar.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Settings {
    /// Etiqueta de idioma (`es`, `en-GB`…), o `None` si el documento no elige ninguno.
    pub language: Option<String>,
    /// `modern`, `sans`, `times`, `helvetica` u `other` (la elige el propio documento).
    pub font: Option<String>,
    /// Cuerpo de la clase: 10, 11 o 12.
    pub size: Option<u8>,
    /// Factor de interlineado, `1` si es sencillo.
    pub spacing: Option<String>,
    /// Papel: `a4`, `a5`, `b5`, `letter`, `legal` o `executive`.
    pub paper: Option<String>,
    /// `portrait` o `landscape`.
    pub orientation: Option<String>,
    /// Márgenes en centímetros, `arriba,abajo,izquierda,derecha`; vacío si son los de la clase.
    pub margins: Option<String>,
    /// Sangría de primera línea (`\parindent`); vacía si es la de la clase.
    pub indent: Option<String>,
    /// Espacio entre párrafos (`\parskip`); vacío si es el de la clase.
    pub gap: Option<String>,
    /// Color de los títulos en hexadecimal; vacío si son negros.
    pub headings: Option<String>,
    /// Número de página: `none`, `other` o `sitio|formato|inicio|primera|texto`.
    pub numbers: Option<String>,
}

/// Idioma y sus nombres en babel; el primero es el que se escribe.
const LANGUAGES: [(&str, &[&str]); 11] = [
    ("es", &["spanish"]),
    ("en", &["english", "american", "USenglish"]),
    ("en-GB", &["british", "UKenglish"]),
    ("ca", &["catalan"]),
    ("gl", &["galician"]),
    ("eu", &["basque"]),
    ("fr", &["french", "francais"]),
    ("pt", &["portuguese", "portuges"]),
    ("pt-BR", &["brazilian", "brazil"]),
    ("it", &["italian"]),
    ("de", &["ngerman", "german"]),
];

const MODERN: &str = r"\renewcommand{\rmdefault}{lmr}\renewcommand{\familydefault}{\rmdefault}";
const TIMES: &str = r"\renewcommand{\rmdefault}{ptm}";
const TIMES_AGAIN: &str =
    r"\renewcommand{\rmdefault}{ptm}\renewcommand{\familydefault}{\rmdefault}";
const HELVETICA: &str = r"\usepackage[scaled]{helvet}\renewcommand{\familydefault}{\sfdefault}";
const SANS: &str = r"\renewcommand{\sfdefault}{lmss}\renewcommand{\familydefault}{\sfdefault}";
const SPACING: &str = r"\linespread{";
const BABEL: &str = r"\usepackage[";

fn language_of(name: &str) -> Option<&'static str> {
    LANGUAGES
        .iter()
        .find(|(_, names)| names.contains(&name))
        .map(|(tag, _)| *tag)
}

/// Comando del preámbulo, fuera de comentarios: nombre y posición tras él.
fn commands(preamble: &str) -> impl Iterator<Item = (&str, usize)> {
    let mut pos = 0;
    std::iter::from_fn(move || {
        while pos < preamble.len() {
            let at = pos;
            pos = scan::step(preamble, at);
            if let Some(found) = scan::command(preamble, at) {
                return Some(found);
            }
        }
        None
    })
}

/// Opciones entre corchetes en `at` y posición tras ellas.
fn options(s: &str, at: usize) -> (Option<std::ops::Range<usize>>, usize) {
    if s[at..].starts_with('[')
        && let Some(end) = scan::group_end(s, at)
    {
        (Some(at + 1..end - 1), end)
    } else {
        (None, at)
    }
}

/// Paquete cargado: opciones y nombres.
fn packages(preamble: &str) -> impl Iterator<Item = (Option<std::ops::Range<usize>>, &str)> {
    commands(preamble)
        .filter(|(name, _)| matches!(*name, "usepackage" | "RequirePackage"))
        .filter_map(|(_, at)| {
            let (options, at) = options(preamble, at);
            Some((options, &preamble[scan::argument(preamble, at)?.0]))
        })
}

fn loads(names: &str, package: &str) -> bool {
    names.split(',').any(|name| name.trim() == package)
}

/// Idioma principal de unas opciones de babel: el último, o el de `main=`.
fn main_language(options: &str) -> Option<&'static str> {
    let names = || options.split(',').map(str::trim);
    names()
        .find_map(|name| language_of(name.strip_prefix("main=")?.trim()))
        .or_else(|| names().filter_map(language_of).next_back())
}

fn read_font(preamble: &str) -> Option<&'static str> {
    let (mut serif, mut sans, mut helvet) = ("modern", false, "sans");
    for (name, at) in commands(preamble) {
        if matches!(name, "usepackage" | "RequirePackage") {
            let (_, at) = options(preamble, at);
            let Some((names, _)) = scan::argument(preamble, at) else {
                continue;
            };
            for package in preamble[names].split(',').map(str::trim) {
                match package {
                    "fontspec" | "unicode-math" | "mathspec" | "polyglossia" => return None,
                    "lmodern" => serif = "modern",
                    "times" | "mathptmx" | "newtxtext" | "tgtermes" => serif = "times",
                    "helvet" | "tgheros" => helvet = "helvetica",
                    "mathpazo" | "palatino" | "newpxtext" | "tgpagella" | "libertine"
                    | "libertinus" | "kpfonts" | "charter" | "XCharter" | "bookman" | "newcent"
                    | "garamondx" | "ebgaramond" | "cochineal" | "fourier" | "utopia" | "stix2"
                    | "cmbright" | "roboto" | "opensans" | "lato" | "sourcesanspro" | "noto"
                    | "arev" | "concrete" | "eulervm" => (serif, helvet) = ("other", "other"),
                    _ => {}
                }
            }
        } else if name == "renewcommand" {
            let rest = preamble[at..].trim_start_matches('{');
            let value = |name: &str| {
                let rest = rest.strip_prefix(name)?.trim_start_matches('}');
                let (value, _) = scan::argument(rest, 0)?;
                Some(&rest[value])
            };
            match value(r"\rmdefault") {
                Some("ptm" | "qtm") => serif = "times",
                Some("lmr" | "cmr") => serif = "modern",
                Some(_) => serif = "other",
                None => {}
            }
            match value(r"\sfdefault") {
                Some("phv" | "qhv") => helvet = "helvetica",
                Some("lmss" | "cmss") => helvet = "sans",
                Some(_) => helvet = "other",
                None => {}
            }
            match value(r"\familydefault") {
                Some(r"\sfdefault") => sans = true,
                Some(_) => sans = false,
                None => {}
            }
        }
    }
    Some(if sans { helvet } else { serif })
}

fn read_spacing(preamble: &str) -> Option<String> {
    let mut found = "1".to_string();
    for (name, at) in commands(preamble) {
        let value = match name {
            "linespread" | "setstretch" => scan::argument(preamble, at).map(|(r, _)| &preamble[r]),
            "singlespacing" => Some("1"),
            "onehalfspacing" => Some("1.25"),
            "doublespacing" => Some("1.667"),
            "renewcommand" => preamble[at..]
                .trim_start_matches('{')
                .strip_prefix(r"\baselinestretch")
                .map(|rest| rest.trim_start_matches('}'))
                .and_then(|rest| Some(&rest[scan::argument(rest, 0)?.0])),
            _ => None,
        };
        if let Some(value) = value {
            let value: f32 = value.trim().parse().ok()?;
            found = value.to_string();
        }
    }
    Some(found)
}

/// Opciones de una clase estándar (puede no tenerlas) y dónde irían.
fn class(preamble: &str) -> Option<(Option<std::ops::Range<usize>>, usize)> {
    let (_, at) = commands(preamble).find(|(name, _)| *name == "documentclass")?;
    let (options, after) = options(preamble, at);
    let name = &preamble[scan::argument(preamble, after)?.0];
    matches!(name, "article" | "report" | "book" | "letter").then_some((options, at))
}

fn size_option(name: &str) -> Option<u8> {
    match name.trim() {
        "10pt" => Some(10),
        "11pt" => Some(11),
        "12pt" => Some(12),
        _ => None,
    }
}

/// Lee los ajustes del preámbulo. El número de página lo completa [`read_numbers`], que
/// también mira el cuerpo.
pub(crate) fn read(preamble: &str) -> Settings {
    let (paper, orientation, margins) = page::read_page(preamble);
    Settings {
        language: packages(preamble)
            .filter(|(_, names)| loads(names, "babel"))
            .find_map(|(options, _)| main_language(&preamble[options?]))
            .map(Into::into),
        font: read_font(preamble).map(Into::into),
        size: class(preamble).map(|(options, _)| {
            options
                .and_then(|range| preamble[range].split(',').find_map(size_option))
                .unwrap_or(10)
        }),
        spacing: read_spacing(preamble),
        paper,
        orientation,
        margins,
        indent: design::read_indent(preamble),
        gap: design::read_gap(preamble),
        headings: design::read_headings(preamble),
        numbers: None,
    }
}

/// Preámbulo con los ajustes de `new`. `eol` es el final de línea del archivo. `keep_xcolor`:
/// el texto usa colores, así que `xcolor` no se quita con el color de los títulos.
pub(crate) fn write(preamble: &str, new: &Settings, keep_xcolor: bool, eol: &str) -> String {
    let mut text = preamble.to_string();
    if new.size != read(&text).size
        && let (Some(size), Some((options, at))) = (new.size, class(&text))
    {
        let name = format!("{size}pt");
        match options {
            None => text.insert_str(at, &format!("[{name}]")),
            Some(range) => {
                let mut names: Vec<&str> = text[range.clone()]
                    .split(',')
                    .filter(|option| size_option(option).is_none())
                    .collect();
                // Al quitar un cuerpo que no estaba escrito no se deja rastro.
                let place = text[range.clone()]
                    .split(',')
                    .position(|option| size_option(option).is_some())
                    .unwrap_or(0);
                names.insert(place.min(names.len()), &name);
                let joined = names
                    .into_iter()
                    .filter(|option| !option.trim().is_empty())
                    .collect::<Vec<_>>()
                    .join(",");
                text.replace_range(range, &joined);
            }
        }
    }
    if new.language != read(&text).language {
        write_language(&mut text, new.language.as_deref(), eol);
    }
    if new.font != read(&text).font {
        for line in [MODERN, TIMES, TIMES_AGAIN, HELVETICA, SANS] {
            remove_managed(&mut text, |found| found == line);
        }
        let lines: &[&str] = match new.font.as_deref() {
            Some("modern") => &[MODERN],
            Some("times") => &[TIMES, TIMES_AGAIN],
            Some("helvetica") => &[HELVETICA],
            Some("sans") => &[SANS],
            _ => &[],
        };
        for line in lines {
            if read(&text).font != new.font {
                remove_managed(&mut text, |found| lines.contains(&found));
                add_managed(&mut text, line, eol);
            }
        }
    }
    if new.spacing != read(&text).spacing {
        remove_managed(&mut text, |line| line.starts_with(SPACING));
        if let Some(spacing) = &new.spacing
            && new.spacing != read(&text).spacing
        {
            add_managed(&mut text, &format!("{SPACING}{spacing}}}"), eol);
        }
    }
    page::write_page(&mut text, new, eol);
    design::write_paragraphs(&mut text, new, eol);
    design::write_headings(&mut text, new, keep_xcolor, eol);
    text
}

fn write_language(text: &mut String, language: Option<&str>, eol: &str) {
    remove_managed(text, |line| {
        line.starts_with(BABEL) && line.ends_with("]{babel}")
    });
    let Some((tag, names)) = LANGUAGES.iter().find(|(tag, _)| Some(*tag) == language) else {
        return;
    };
    // Los atajos de babel en español convertirían las comillas rectas en otra cosa.
    let name = match *tag {
        "es" => "spanish,es-noshorthands",
        _ => names[0],
    };
    let found = packages(text)
        .filter(|(_, packages)| loads(packages, "babel"))
        .find_map(|(options, _)| options);
    let Some(range) = found else {
        // polyglossia elige el idioma de otra forma: no se mezclan.
        if !scan::loads_package(text, "polyglossia") {
            add_managed(text, &format!("{BABEL}{name}]{{babel}}"), eol);
        }
        return;
    };
    let language = |option: &str| language_of(option.trim_start_matches("main="));
    let mut options: Vec<&str> = text[range.clone()].split(',').map(str::trim).collect();
    let main = match options
        .iter()
        .position(|option| option.starts_with("main="))
    {
        Some(at) => at,
        None => match options
            .iter()
            .rposition(|option| language(option).is_some())
        {
            Some(at) => at,
            None => return,
        },
    };
    let alone = options
        .iter()
        .filter(|option| language(option).is_some())
        .count()
        == 1;
    let explicit = options[main].starts_with("main=");
    let (one, rest) = name.split_once(',').unwrap_or((name, ""));
    let one = if explicit {
        format!("main={one}")
    } else {
        one.into()
    };
    if alone || explicit {
        options[main] = &one;
        options.retain(|option| !option.starts_with("es-"));
    } else {
        // Con varios idiomas, el principal es el último; los demás siguen disponibles.
        options.retain(|option| !names.contains(option));
        options.push(&one);
    }
    if !rest.is_empty() && !options.contains(&rest) {
        options.push(rest);
    }
    let joined = options.join(",");
    text.replace_range(range, &joined);
}

/// Interior del bloque del editor.
fn managed(text: &str) -> Option<std::ops::Range<usize>> {
    let start = text.find(emit::MANAGED_START)?;
    let inner = start + text[start..].find('\n')? + 1;
    let end = inner + text[inner..].find(emit::MANAGED_END)?;
    Some(inner..end)
}

/// Quita del bloque del editor las líneas que cumplan `test`, y el bloque si queda vacío.
fn remove_managed(text: &mut String, test: impl Fn(&str) -> bool) {
    let Some(inner) = managed(text) else {
        return;
    };
    let kept: String = text[inner.clone()]
        .split_inclusive('\n')
        .filter(|line| !test(line.trim()))
        .collect();
    if kept.len() == inner.len() {
        return;
    }
    if kept.trim().is_empty() {
        let start = text[..inner.start]
            .rfind(emit::MANAGED_START)
            .unwrap_or(inner.start);
        let mut end = inner.end + emit::MANAGED_END.len();
        for _ in 0..2 {
            let rest = &text[end..];
            let newline = rest.len() - rest.trim_start_matches('\r').len();
            if rest[newline..].starts_with('\n') {
                end += newline + 1;
            }
        }
        text.replace_range(start..end, "");
    } else {
        text.replace_range(inner, &kept);
    }
}

/// Añade una línea al bloque del editor, que va al final del preámbulo.
pub(crate) fn add_managed(text: &mut String, line: &str, eol: &str) {
    if let Some(inner) = managed(text) {
        text.insert_str(inner.end, &format!("{line}{eol}"));
    } else {
        text.push_str(&format!(
            "{}{eol}{line}{eol}{}{eol}{eol}",
            emit::MANAGED_START,
            emit::MANAGED_END
        ));
    }
}
