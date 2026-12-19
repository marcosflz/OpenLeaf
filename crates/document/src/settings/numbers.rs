//! Número de página: dónde va, qué texto lleva, su formato y desde cuál se empieza.
//!
//! Valor: `sitio|formato|inicio|primera|texto`. El sitio es `top` o `bottom` con `left`,
//! `center` o `right`; la primera hoja, `all` o `skip`; en el texto, `#` es el número y `##` el
//! total, o es `*` si lleva un formato que no se sabe leer. `none`: sin números; `other`: los pone
//! el documento de otra forma, pero se pueden sustituir.
//!
//! Se escribe con las órdenes del propio LaTeX. Si el documento usa `fancyhdr`, solo se cambia
//! el número: lo demás de su encabezado y su pie se queda.

use super::{Settings, add_managed, commands, loads, managed, options, remove_managed};
use crate::scan;

const PLACES: [&str; 6] = [
    "top-left",
    "top-center",
    "top-right",
    "bottom-left",
    "bottom-center",
    "bottom-right",
];
const FORMATS: [&str; 5] = ["arabic", "roman", "Roman", "alph", "Alph"];

const NUMBER: &str = r"\numeropagina";
const DEFINE: &str = r"\newcommand{\numeropagina}{";
const SKIP: &str = r"\ifnum\ReadonlyShipoutCounter=0 \else ";
const PLAIN: &str = r"\makeatletter\def\ps@plain{";
const NO_PLAIN: &str = r"\makeatletter\let\ps@plain\ps@empty\makeatother";
const FANCY_PLAIN: &str = r"\fancypagestyle{plain}{\fancyhf{}\renewcommand{\headrulewidth}{0pt}\renewcommand{\footrulewidth}{0pt}";
const HEADINGS: &str = r"\makeatletter\let\encabezados\ps@headings";
/// Quien añade números a un documento sin ellos los quiere también donde ponía `empty`.
const EMPTY: &str = r"\makeatletter\let\ps@empty\ps@plain\makeatother";
/// El cuerpo del documento los quitaba: lo que diga ahí ya no cuenta.
const BODY: &str =
    r"\makeatletter\AtBeginDocument{\let\pagestyle\@gobble\let\pagenumbering\@gobble}\makeatother";
const START: &str = r"\setcounter{page}{";

/// Comienzo de todo lo que escribe este módulo.
const OWN: [&str; 12] = [
    DEFINE,
    PLAIN,
    NO_PLAIN,
    FANCY_PLAIN,
    HEADINGS,
    EMPTY,
    BODY,
    START,
    r"\pagestyle{",
    r"\fancyhead[",
    r"\fancyfoot[",
    r"\pagenumbering{",
];

/// Valor con todas sus partes en orden.
#[derive(Debug, Clone, PartialEq)]
struct Numbers {
    /// Posición en [`PLACES`].
    place: usize,
    format: String,
    start: u32,
    skip: bool,
    text: String,
}

impl Numbers {
    fn parse(value: &str) -> Option<Self> {
        let mut parts = value.splitn(5, '|');
        let mut next = || parts.next();
        let place = next()?;
        let numbers = Self {
            place: PLACES.iter().position(|name| *name == place)?,
            format: next()?.to_string(),
            start: next()?.parse().ok()?,
            skip: match next()? {
                "all" => false,
                "skip" => true,
                _ => return None,
            },
            text: next()?.to_string(),
        };
        let text = &numbers.text;
        let good = text == "*" || shows_number(text) && text.chars().all(plain_character);
        (FORMATS.contains(&numbers.format.as_str())
            && numbers.start <= 99_999
            && text.trim() == text
            && text.chars().count() <= 120
            && good)
            .then_some(numbers)
    }

    fn value(&self) -> String {
        format!(
            "{}|{}|{}|{}|{}",
            PLACES[self.place],
            self.format,
            self.start,
            if self.skip { "skip" } else { "all" },
            self.text
        )
    }
}

/// Hay un `#` además de los `##`.
fn shows_number(text: &str) -> bool {
    text.replace("##", "").contains('#')
}

/// Lo que se puede escribir alrededor del número sin que LaTeX lo entienda de otra forma.
fn plain_character(c: char) -> bool {
    !c.is_control()
        && !matches!(
            c,
            '\\' | '{' | '}' | '~' | '^' | '"' | '<' | '>' | '|' | '`'
        )
}

/// Valor que se sabe escribir.
pub(crate) fn valid_numbers(value: &str) -> bool {
    matches!(value, "none" | "other") || Numbers::parse(value).is_some()
}

/// `Página # de ##` en LaTeX.
fn to_latex(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(c) = rest.chars().next() {
        if let Some(after) = rest.strip_prefix("##") {
            out.push_str(r"\PreviousTotalPages{}");
            rest = after;
            continue;
        }
        match c {
            '#' => out.push_str(r"\thepage{}"),
            '%' | '&' | '$' | '_' => out.extend(['\\', c]),
            _ => out.push(c),
        }
        rest = &rest[c.len_utf8()..];
    }
    out
}

/// Al revés que [`to_latex`], con las formas habituales de escribirlo. `*` si lleva algo más.
fn to_text(latex: &str) -> String {
    let mut text = latex.trim().to_string();
    for (from, to) in [
        (r"\pageref*{LastPage}", "\u{1}"),
        (r"\pageref{LastPage}", "\u{1}"),
        (r"\PreviousTotalPages", "\u{1}"),
        (r"\thepage", "\u{2}"),
        ("\u{1}{}", "\u{1}"),
        ("\u{2}{}", "\u{2}"),
        ("\u{2}\\ ", "\u{2} "),
        ("~", " "),
        (r"\%", "%"),
        (r"\&", "&"),
        (r"\$", "$"),
        (r"\_", "_"),
    ] {
        text = text.replace(from, to);
    }
    let known = |c: char| matches!(c, '\u{1}' | '\u{2}') || plain_character(c) && c != '#';
    if text.contains('\u{2}') && text.chars().all(known) && text.chars().count() <= 100 {
        text.replace('\u{1}', "##").replace('\u{2}', "#")
    } else {
        "*".into()
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Style {
    Plain,
    Empty,
    Headings,
    Fancy,
    Other,
}

/// Lo que hace el documento por su cuenta, sin las líneas del editor.
struct Base {
    style: Style,
    twoside: bool,
    /// Encabezado y pie de `fancyhdr` por sitio, en hojas impares y pares.
    slots: [[String; 2]; 6],
    format: String,
    start: u32,
    /// El cuerpo quita los números.
    off: bool,
}

/// Sitios y hojas (0 impar, 1 par) que nombran unas opciones como `LE,RO`.
fn targets(options: &str, rows: &[usize]) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    for option in options.split(',') {
        let option = option.to_ascii_uppercase();
        // Sin ninguna letra de un grupo valen todas.
        let chosen = |letters: &str, letter: char| {
            option.contains(letter) || !option.contains(|c| letters.contains(c))
        };
        for &row in rows {
            if !chosen("HF", ['H', 'F'][row]) && rows.len() > 1 {
                continue;
            }
            for (column, letter) in ['L', 'C', 'R'].into_iter().enumerate() {
                for (side, parity) in ['O', 'E'].into_iter().enumerate() {
                    if chosen("LCR", letter) && chosen("OE", parity) {
                        out.push((row * 3 + column, side));
                    }
                }
            }
        }
    }
    out
}

/// El cuerpo quita los números: solo usa el estilo `empty`, o los borra.
fn removed_in(body: &str) -> bool {
    if !body.contains(r"\pagestyle{") && !body.contains("{gobble}") {
        return false;
    }
    let (mut empty, mut others) = (false, false);
    for (name, at) in commands(body) {
        let Some((range, _)) = scan::argument(body, at) else {
            continue;
        };
        match (name, body[range].trim()) {
            ("pagenumbering", "gobble") => return true,
            ("pagestyle", "empty") => empty = true,
            ("pagestyle", _) => others = true,
            _ => {}
        }
    }
    empty && !others
}

/// Fin de la definición cuyo nombre acaba en `at`.
fn definition_end(preamble: &str, mut at: usize) -> usize {
    while let (Some(_), after) = options(preamble, at) {
        at = after;
    }
    at += preamble[at..].len() - preamble[at..].trim_start().len();
    scan::argument(preamble, at).map_or(at, |(_, end)| end)
}

impl Base {
    fn read(preamble: &str, body: &str) -> Option<Self> {
        let (_, at) = commands(preamble).find(|(name, _)| *name == "documentclass")?;
        let (range, after) = options(preamble, at);
        let class = preamble[scan::argument(preamble, after)?.0].trim();
        if class == "beamer" {
            return None;
        }
        let given = range.map_or("", |range| &preamble[range]);
        let has = |name: &str| given.split(',').any(|option| option.trim() == name);
        let (left, right) = (r"\slshape\leftmark", r"\slshape\rightmark");
        let pair = |odd: &str, even: &str| [odd.to_string(), even.to_string()];
        let mut base = Self {
            style: match class {
                "article" | "report" | "letter" | "extarticle" | "extreport" | "scrartcl"
                | "scrreprt" => Style::Plain,
                "book" => Style::Headings,
                _ => Style::Other,
            },
            twoside: has("twoside") || matches!(class, "book" | "scrbook") && !has("oneside"),
            slots: [
                pair(left, right),
                pair("", ""),
                pair(right, left),
                pair("", ""),
                pair(r"\thepage", r"\thepage"),
                pair("", ""),
            ],
            format: "arabic".into(),
            start: 1,
            off: removed_in(body),
        };
        let mut inside = 0;
        for (name, at) in commands(preamble) {
            // Lo definido dentro de otro estilo de página no es el de todas las hojas.
            if at >= inside {
                inside = base.command(preamble, name, at).unwrap_or(inside);
            }
        }
        Some(base)
    }

    /// Anota lo que cambia una orden. Devuelve su fin si lo de dentro no se debe leer.
    fn command(&mut self, preamble: &str, name: &str, at: usize) -> Option<usize> {
        let (range, after) = options(preamble, at);
        let argument = |at: usize| {
            scan::argument(preamble, at).map(|(range, end)| (preamble[range].trim(), end))
        };
        let (value, end) = argument(after)?;
        let given = range.map(|range| preamble[range].trim());
        let rows: &[usize] = match name {
            "pagestyle" => {
                self.style = match value {
                    "plain" => Style::Plain,
                    "empty" => Style::Empty,
                    "headings" => Style::Headings,
                    "fancy" => Style::Fancy,
                    _ => Style::Other,
                };
                return None;
            }
            "usepackage" | "RequirePackage" => {
                let empty =
                    given.is_some_and(|given| given.split(',').any(|o| o.trim() == "empty"));
                if loads(value, "fullpage") && empty {
                    self.style = Style::Empty;
                } else if loads(value, "scrlayer-scrpage") {
                    self.style = Style::Other;
                }
                return None;
            }
            "pagenumbering" => {
                (self.format, self.start) = (value.into(), 1);
                return None;
            }
            "setcounter" => {
                if value == "page"
                    && let Some(start) = argument(end).and_then(|(start, _)| start.parse().ok())
                {
                    self.start = start;
                }
                return None;
            }
            "fancypagestyle" | "newcommand" | "renewcommand" => {
                return Some(definition_end(preamble, end));
            }
            "lhead" | "chead" | "rhead" | "lfoot" | "cfoot" | "rfoot" => {
                let column = "lcr".find(&name[..1])?;
                let slot = column + if name.ends_with("foot") { 3 } else { 0 };
                self.slots[slot] = [value.into(), given.unwrap_or(value).into()];
                return None;
            }
            "fancyhead" => &[0],
            "fancyfoot" => &[1],
            "fancyhf" => &[0, 1],
            _ => return None,
        };
        for (slot, side) in targets(given.unwrap_or(""), rows) {
            self.slots[slot][side] = value.into();
        }
        None
    }

    fn sides(&self) -> usize {
        if self.twoside { 2 } else { 1 }
    }

    /// El único sitio donde `fancyhdr` pone el número; `Err` si hay varios o cambia de lado.
    fn fancy_place(&self) -> Result<Option<usize>, ()> {
        let of = |side: usize| -> Vec<usize> {
            (0..6)
                .filter(|slot| self.slots[*slot][side].contains(r"\thepage"))
                .collect()
        };
        let odd = of(0);
        if self.twoside && of(1) != odd {
            return Err(());
        }
        match odd[..] {
            [] => Ok(None),
            [place] => Ok(Some(place)),
            _ => Err(()),
        }
    }

    /// LaTeX del número en el documento.
    fn latex(&self) -> &str {
        match (self.style, self.fancy_place()) {
            (Style::Fancy, Ok(Some(place))) => &self.slots[place][0],
            _ => r"\thepage",
        }
    }

    fn value(&self) -> String {
        if self.off || self.format == "gobble" {
            return "none".into();
        }
        let place = match self.style {
            Style::Plain => Ok(Some(4)),
            Style::Empty => Ok(None),
            Style::Headings if !self.twoside => Ok(Some(2)),
            Style::Fancy => self.fancy_place(),
            _ => Err(()),
        };
        match place {
            Ok(None) => "none".into(),
            Ok(Some(place)) if FORMATS.contains(&self.format.as_str()) => Numbers {
                place,
                format: self.format.clone(),
                start: self.start,
                skip: false,
                text: to_text(self.latex()),
            }
            .value(),
            _ => "other".into(),
        }
    }
}

/// Línea de LaTeX con algo a la izquierda, en el centro y a la derecha.
fn row(parts: &[&str]) -> String {
    if parts.iter().all(|part| part.is_empty()) {
        return String::new();
    }
    let boxed = |name: &str, part: &str| match part {
        "" => String::new(),
        part => format!("\\{name}{{{part}}}"),
    };
    format!(
        "{}\\hfil {}\\hfil{}",
        boxed("rlap", parts[0]),
        parts[1],
        boxed("llap", parts[2])
    )
}

/// Encabezado y pie con el número en `place`, y `mark` en el lado libre del encabezado.
fn head_and_foot(place: Option<usize>, mark: &str) -> (String, String) {
    let mut slots = [""; 6];
    slots[if place == Some(0) { 2 } else { 0 }] = mark;
    if let Some(place) = place {
        slots[place] = NUMBER;
    }
    (row(&slots[..3]), row(&slots[3..]))
}

/// Estilo de las portadas y los comienzos de capítulo, que solo llevan el número.
fn plain_line(fancy: bool, place: Option<usize>) -> String {
    if fancy {
        let number = place.map_or(String::new(), |place| slot_line(place, "", NUMBER));
        return format!("{FANCY_PLAIN}{number}}}");
    }
    if place.is_none() {
        return NO_PLAIN.into();
    }
    let (head, foot) = head_and_foot(place, "");
    format!(
        r"{PLAIN}\let\@mkboth\@gobbletwo\def\@oddhead{{{head}}}\def\@oddfoot{{{foot}}}\let\@evenhead\@oddhead\let\@evenfoot\@oddfoot}}\makeatother"
    )
}

/// `\fancyfoot[R]{…}`; `side` es `O`, `E` o nada.
fn slot_line(place: usize, side: &str, latex: &str) -> String {
    let name = if place < 3 { "head" } else { "foot" };
    let column = ["L", "C", "R"][place % 3];
    format!("\\fancy{name}[{column}{side}]{{{latex}}}")
}

/// Ajuste escrito por el editor.
fn read_own(preamble: &str) -> Option<String> {
    let own = &preamble[managed(preamble)?];
    let plain = own.lines().map(str::trim).find(|line| {
        line.starts_with(PLAIN) || *line == NO_PLAIN || line.starts_with(FANCY_PLAIN)
    })?;
    let fancy = plain.starts_with(FANCY_PLAIN);
    let Some(place) = (0..6).find(|place| plain == plain_line(fancy, Some(*place))) else {
        return Some("none".into());
    };
    let at = own.find(DEFINE)? + DEFINE.len() - 1;
    let content = own[scan::argument(own, at)?.0].trim();
    let shown = content
        .strip_prefix(SKIP)
        .and_then(|rest| rest.strip_suffix(r"\fi"));
    // El formato y el inicio pueden ser los que ya tenía el documento.
    let base = Base::read(preamble, "")?;
    let numbers = Numbers {
        place,
        format: base.format,
        start: base.start,
        skip: shown.is_some(),
        text: to_text(shown.unwrap_or(content)),
    };
    Some(numbers.value())
}

/// Lee el ajuste. `None`: diapositivas, que numeran a su manera.
pub(crate) fn read_numbers(preamble: &str, body: &str) -> Option<String> {
    let base = Base::read(preamble, body)?;
    read_own(preamble).or_else(|| Some(base.value()))
}

/// Escribe el ajuste de `new` si difiere.
pub(crate) fn write_numbers(text: &mut String, new: &Settings, body: &str, eol: &str) {
    let Some(value) = new.numbers.as_deref() else {
        return;
    };
    let numbers = Numbers::parse(value);
    if new.numbers == read_numbers(text, body)
        || numbers.is_none() && !matches!(value, "none" | "other")
    {
        return;
    }
    remove_managed(text, |line| OWN.iter().any(|own| line.starts_with(own)));
    let Some(base) = Base::read(text, body) else {
        return;
    };
    if value == "other" || value == base.value() {
        return;
    }
    for line in lines(&base, numbers.as_ref()) {
        add_managed(text, &line, eol);
    }
}

/// Líneas que llevan de lo que hace el documento a `numbers`.
fn lines(base: &Base, numbers: Option<&Numbers>) -> Vec<String> {
    let mut out = Vec::new();
    let place = numbers.map(|numbers| numbers.place);
    if let Some(numbers) = numbers {
        let latex = match numbers.text.as_str() {
            // Un comentario dentro se comería el cierre al ponerlo en una línea.
            "*" if base.latex().contains('%') => r"\thepage{}".into(),
            "*" => base.latex().replace(['\r', '\n'], " "),
            text => to_latex(text),
        };
        out.push(if numbers.skip {
            format!(r"{DEFINE}{SKIP}{latex}\fi}}")
        } else {
            format!("{DEFINE}{latex}}}")
        });
    }
    out.push(plain_line(base.style == Style::Fancy, place));
    match base.style {
        Style::Fancy => out.extend(fancy_lines(base, place)),
        Style::Headings => {
            let (odd, foot) = head_and_foot(place, r"\slshape\rightmark");
            let (even, _) = head_and_foot(place, r"\slshape\leftmark");
            out.push(format!(
                r"{HEADINGS}\def\ps@headings{{\encabezados\def\@oddhead{{{odd}}}\def\@evenhead{{{even}}}\def\@oddfoot{{{foot}}}\let\@evenfoot\@oddfoot}}\makeatother"
            ));
            out.push(r"\pagestyle{headings}".into());
        }
        _ if place.is_none() => out.push(r"\pagestyle{empty}".into()),
        _ => out.push(r"\pagestyle{plain}".into()),
    }
    if let Some(numbers) = numbers {
        if base.off || base.style == Style::Empty {
            out.push(EMPTY.into());
        }
        if base.off {
            out.push(BODY.into());
        }
        // `\pagenumbering` vuelve a empezar en 1.
        let format = numbers.format != base.format;
        if format {
            out.push(format!("\\pagenumbering{{{}}}", numbers.format));
        }
        if numbers.start != if format { 1 } else { base.start } {
            out.push(format!("{START}{}}}", numbers.start));
        }
    }
    out
}

/// Cambia el número de sitio en `fancyhdr` sin tocar lo demás.
fn fancy_lines(base: &Base, place: Option<usize>) -> Vec<String> {
    let mut slots = base.slots.clone();
    for slot in slots.iter_mut().flatten() {
        if slot.contains(r"\thepage") {
            slot.clear();
        }
    }
    if let Some(place) = place {
        for slot in &mut slots[place] {
            *slot = match slot.replace(['\r', '\n'], " ").trim() {
                // Ya hay algo en ese sitio: el número va a su lado.
                other if !other.is_empty() && !other.contains('%') => {
                    format!(r"{other}\quad {NUMBER}")
                }
                _ => NUMBER.into(),
            };
        }
    }
    let mut out = Vec::new();
    for (place, (now, old)) in slots.iter().zip(&base.slots).enumerate() {
        if now[..base.sides()] == old[..base.sides()] {
            continue;
        }
        if base.twoside && now[0] != now[1] {
            out.push(slot_line(place, "O", &now[0]));
            out.push(slot_line(place, "E", &now[1]));
        } else {
            out.push(slot_line(place, "", &now[0]));
        }
    }
    out
}
