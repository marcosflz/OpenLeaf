//! Sangría de primera línea, espacio entre párrafos y color de los títulos.

use serde::Serialize;
use serde_json::{Map, Value};

use super::{Settings, add_managed, commands, managed, read, remove_managed};
use crate::parse::SIZES;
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

const UPPERCASE: [&str; 3] = ["MakeUppercase", "uppercase", "MakeTextUppercase"];

/// Aspecto de un nivel de título, para que la página lo muestre como el PDF.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct HeadingStyle {
    /// 1 a 3: `\\section`, `\\subsection` y `\\subsubsection`.
    pub level: u8,
    /// Color en CSS, o el nombre de xcolor.
    pub color: Option<String>,
    /// Comando de tamaño (`Large`); `None` es el del texto.
    pub size: Option<String>,
    pub bold: bool,
    pub italic: bool,
    pub uppercase: bool,
    /// Versalitas.
    pub caps: bool,
    /// El formato no imprime el número.
    pub unnumbered: bool,
    /// Filete debajo.
    pub rule: bool,
    /// El filete es un `\\rule` en su propia línea, con este espacio añadido, en puntos.
    pub below: Option<f32>,
    /// `center` o `right`.
    pub align: Option<String>,
    /// Espacio encima y debajo, en puntos, si lo fija `\\titlespacing`.
    pub before: Option<f32>,
    pub after: Option<f32>,
}

/// Estilos de `\\titleformat` fuera de lo que escribe el editor (eso es `Settings::headings`).
pub(crate) fn heading_styles(preamble: &str, colors: &Map<String, Value>) -> Vec<HeadingStyle> {
    let text = outside(preamble);
    // Espacios y comentarios entre argumentos.
    let skip = |mut at: usize| loop {
        at += text[at..].len() - text[at..].trim_start().len();
        if !text[at..].starts_with('%') {
            return at;
        }
        at = scan::comment_end(&text, at);
    };
    let mut out: Vec<HeadingStyle> = Vec::new();
    for (name, at) in commands(&text) {
        if name != "titleformat" {
            continue;
        }
        let star = text[at..].starts_with('*');
        let Some((target, mut at)) = scan::argument(&text, skip(at + usize::from(star))) else {
            continue;
        };
        let target = text[target].trim().trim_start_matches('\\');
        let Some(level) = SECTIONS.iter().position(|(name, _)| *name == target) else {
            continue;
        };
        // Con asterisco solo hay formato; sin él: [forma]{formato}{rótulo}{separación}{antes}[después].
        let mut code = String::new();
        let mut unnumbered = false;
        let mut uppercase = false;
        for index in 0..if star { 1 } else { 4 } {
            let (shape, after) = super::options(&text, skip(at));
            if index == 0 && shape.is_some() {
                at = after;
            }
            let Some((argument, after)) = scan::argument(&text, skip(at)) else {
                break;
            };
            // `\\MakeUppercase` toma lo que tiene detrás: solo alcanza al título si va en lo último.
            uppercase |= (star || index == 3)
                && commands(&text[argument.clone()]).any(|(name, _)| UPPERCASE.contains(&name));
            if index == 0 || index == 3 {
                code.push_str(&text[argument.clone()]);
                code.push(' ');
            }
            unnumbered |= index == 1 && text[argument].trim().is_empty();
            at = after;
        }
        let after = super::options(&text, skip(at)).0.filter(|_| !star);
        let below = after.clone().and_then(|range| {
            let code = &text[range];
            let mut extra = 0.0;
            for (name, at) in commands(code) {
                match name {
                    "rule" => return Some(extra),
                    "vspace" => {
                        let at = at + usize::from(code[at..].starts_with('*'));
                        let value = scan::argument(code, at).map(|(range, _)| &code[range]);
                        extra += value.and_then(points).unwrap_or(0.0);
                    }
                    _ => {}
                }
            }
            None
        });
        let mut style = HeadingStyle {
            below,
            level: level as u8 + 1,
            unnumbered,
            uppercase,
            rule: after.is_some_and(|range| {
                commands(&text[range])
                    .any(|(name, _)| matches!(name, "titlerule" | "hrule" | "rule"))
            }),
            ..HeadingStyle::default()
        };
        for (name, at) in commands(&code) {
            match name {
                "bfseries" | "bf" | "textbf" => style.bold = true,
                "itshape" | "it" | "textit" => style.italic = true,
                "scshape" | "sc" | "textsc" => style.caps = true,
                "centering" | "filcenter" => style.align = Some("center".into()),
                "raggedleft" | "filleft" => style.align = Some("right".into()),
                "color" => {
                    let (model, at) = super::options(&code, at);
                    let value = scan::argument(&code, at).map(|(range, _)| code[range].trim());
                    style.color = value.and_then(|value| match model {
                        Some(model) if &code[model.clone()] == "HTML" && valid_color(value) => {
                            Some(format!("#{value}"))
                        }
                        Some(_) => None,
                        None => colors
                            .get(value)
                            .and_then(Value::as_str)
                            .or_else(|| {
                                value
                                    .bytes()
                                    .all(|b| b.is_ascii_alphabetic())
                                    .then_some(value)
                            })
                            .map(Into::into),
                    });
                }
                size if SIZES.contains(&size) => style.size = Some(size.into()),
                _ => {}
            }
        }
        out.retain(|old| old.level != style.level);
        out.push(style);
    }
    // \titlespacing*{orden}{izquierda}{antes}{después}
    for (name, at) in commands(&text) {
        if name != "titlespacing" {
            continue;
        }
        let mut at = at + usize::from(text[at..].starts_with('*'));
        let mut arguments = Vec::new();
        while arguments.len() < 4
            && let Some((range, after)) = scan::argument(&text, skip(at))
        {
            arguments.push(text[range].trim());
            at = after;
        }
        let [target, _, before, after] = arguments[..] else {
            continue;
        };
        let level = SECTIONS
            .iter()
            .position(|(name, _)| *name == target.trim_start_matches('\\'));
        if let Some(style) = out
            .iter_mut()
            .find(|style| level == Some(usize::from(style.level) - 1))
        {
            // De `1ex plus .2ex` cuenta lo fijo.
            let fixed = |value: &str| points(value.split_whitespace().next()?);
            (style.before, style.after) = (fixed(before), fixed(after));
        }
    }
    out
}

/// Medida de LaTeX en puntos, si no depende de otra.
fn points(value: &str) -> Option<f32> {
    let value = value.trim();
    let at = value.find(|c: char| c.is_ascii_alphabetic())?;
    let unit = match &value[at..] {
        "pt" => 1.0,
        "cm" => 28.45,
        "mm" => 2.845,
        "in" => 72.27,
        "em" => 10.0,
        "ex" => 4.3,
        _ => return None,
    };
    Some(value[..at].trim().parse::<f32>().ok()? * unit)
}

/// Sangría y espacios de las listas que fija `\setlist`, en puntos.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct ListStyle {
    pub left: Option<f32>,
    /// La sangría en `em` de la letra de la lista, si se fijó así.
    pub em: Option<f32>,
    /// Entre elementos.
    pub item: Option<f32>,
    /// Antes y después de la lista.
    pub top: Option<f32>,
    /// Viñeta de primer nivel y su color en CSS, si `label` los fija.
    pub marker: Option<String>,
    pub color: Option<String>,
}

/// Aspecto de las listas según `enumitem`. `None` si el documento no lo cambia.
pub(crate) fn list_style(preamble: &str, colors: &Map<String, Value>) -> Option<ListStyle> {
    let mut style = None;
    for (name, at) in commands(preamble) {
        if name != "setlist" {
            continue;
        }
        let (target, at) = super::options(preamble, at);
        let bullets = target.is_none_or(|range| preamble[range].contains("itemize"));
        let Some((options, _)) = scan::argument(preamble, at) else {
            continue;
        };
        let style = style.get_or_insert_with(ListStyle::default);
        for option in preamble[options].split(',') {
            let (name, value) = option.split_once('=').unwrap_or((option, ""));
            match name.trim() {
                "nosep" => (style.item, style.top) = (Some(0.0), Some(0.0)),
                "noitemsep" => style.item = Some(0.0),
                "itemsep" => style.item = points(value).or(style.item),
                "topsep" => style.top = points(value).or(style.top),
                // `*`: lo que ocupa la viñeta con su separación.
                "label" if bullets => {
                    style.marker = [
                        ("\\textbullet", "•"),
                        ("\\bullet", "•"),
                        ("\\textendash", "–"),
                        ("--", "–"),
                    ]
                    .into_iter()
                    .find(|(latex, _)| value.contains(latex))
                    .map(|(_, marker)| marker.to_string());
                    style.color = value
                        .split_once("color{")
                        .and_then(|(_, rest)| rest.split('}').next())
                        .and_then(|name| colors.get(name)?.as_str())
                        .map(Into::into);
                }
                "leftmargin" if value.trim() == "*" => style.left = Some(13.0),
                "leftmargin" => {
                    style.left = points(value).or(style.left);
                    let em = value.trim().strip_suffix("em");
                    style.em = em.and_then(|value| value.trim().parse().ok());
                }
                _ => {}
            }
        }
    }
    style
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
