//! Modelo ⇄ JSON de ProseMirror (esquema en `apps/desktop/src/editor/schema.ts`).

use serde_json::{Map, Value, json};

use crate::model::{
    Align, Block, FRAME, Inline, InlineKind, Marks, canonical_inlines, frame_args, rows,
};
use crate::parse::{HIGHLIGHTS, SIZES};
use crate::settings::{PAPERS, Settings, valid_color, valid_length, valid_numbers};

/// El JSON recibido no sigue el esquema de la página.
#[derive(Debug, thiserror::Error, PartialEq, Eq)]
#[error("contenido de página no reconocido: {0}")]
pub struct PmError(String);

/// Línea en blanco: así se escribe un párrafo vacío seguido de más texto, como el que deja
/// pulsar Intro varias veces. LaTeX lo imprime como una línea más y puede pasar a otra hoja.
/// Al leer el archivo es un bloque protegido con solo eso.
pub(crate) const BLANK_LINE: &str = r"\mbox{}";

pub(crate) fn is_blank_line(block: &Block) -> bool {
    matches!(block, Block::Raw(latex) if latex.trim() == BLANK_LINE)
}

/// Párrafo sin nada que imprimir.
fn is_empty_paragraph(block: &Block) -> bool {
    matches!(block, Block::Paragraph { content, .. } if canonical_inlines(content.clone()).is_empty())
}

/// Documento completo.
pub(crate) fn to_json<'a>(blocks: impl Iterator<Item = &'a Block>, settings: &Settings) -> Value {
    let all: Vec<Block> = blocks.cloned().collect();
    let mut content = grouped(&all, |source| match source {
        blank if is_blank_line(blank) => block(&Block::paragraph(Vec::new())),
        other => block(other),
    });
    if content.is_empty() {
        content.push(block(&Block::paragraph(Vec::new())));
    }
    let Settings {
        language,
        font,
        size,
        spacing,
        paper,
        orientation,
        margins,
        indent,
        gap,
        headings,
        numbers,
    } = settings;
    json!({
        "type": "doc",
        "attrs": {
            "language": language, "font": font, "size": size, "spacing": spacing,
            "paper": paper, "orientation": orientation, "margins": margins,
            "indent": indent, "gap": gap, "headings": headings,
            "numbers": numbers,
        },
        "content": content,
    })
}

fn blocks(inner: &[Block]) -> Vec<Value> {
    grouped(inner, block)
}

/// Bloques en JSON, con las cajas seguidas (y sus separadores) dentro de un nodo `columns`.
fn grouped(inner: &[Block], each: impl Fn(&Block) -> Value) -> Vec<Value> {
    let rows = rows(inner);
    let mut out = Vec::new();
    let mut i = 0;
    while i < inner.len() {
        if let Some(row) = rows.iter().find(|row| row.start == i) {
            let content: Vec<Value> = inner[row.clone()].iter().map(&each).collect();
            out.push(json!({ "type": "columns", "content": content }));
            i = row.end;
        } else {
            out.push(each(&inner[i]));
            i += 1;
        }
    }
    out
}

/// Ancho de una caja: tanto por ciento del texto (`{0.3\textwidth}`) o su medida (`{50mm}`).
fn box_width(args: &str) -> Option<Value> {
    let open = args.rfind('{')?;
    let inner = args[open + 1..].strip_suffix('}')?.trim();
    if valid_length(inner) {
        return Some(inner.into());
    }
    let number = ["\\textwidth", "\\linewidth", "\\columnwidth", "\\hsize"]
        .iter()
        .find_map(|unit| inner.strip_suffix(unit))?
        .trim();
    let value = if number.is_empty() {
        1.0
    } else {
        number.parse::<f64>().ok()?
    };
    (0.0..=1.0)
        .contains(&value)
        .then(|| ((value * 1000.0).round() / 10.0).into())
}

fn block(source: &Block) -> Value {
    match source {
        Block::Paragraph { align, content } => json!({
            "type": "paragraph",
            "attrs": { "align": align.map(Align::name) },
            "content": inlines(content),
        }),
        Block::Heading {
            level,
            numbered,
            label,
            content,
        } => json!({
            "type": "heading",
            "attrs": { "level": level, "numbered": numbered, "label": label },
            "content": inlines(content),
        }),
        Block::List { ordered, items } => json!({
            "type": if *ordered { "ordered_list" } else { "bullet_list" },
            "content": items
                .iter()
                .map(|item| json!({ "type": "list_item", "content": blocks(item) }))
                .collect::<Vec<_>>(),
        }),
        Block::Quote(inner) => json!({ "type": "quote", "content": blocks(inner) }),
        Block::Abstract(inner) => json!({ "type": "abstract", "content": blocks(inner) }),
        Block::Title {
            title,
            author,
            date,
        } => json!({
            "type": "title_block",
            "content": [
                { "type": "doc_title", "content": inlines(title) },
                { "type": "doc_author", "content": inlines(author) },
                { "type": "doc_date", "content": inlines(date) },
            ],
        }),
        Block::Box {
            env,
            args,
            blocks: inner,
            ..
        } => {
            let mut content = blocks(inner);
            if content.is_empty() {
                content.push(block(&Block::paragraph(Vec::new())));
            }
            if env == FRAME {
                return json!({
                    "type": "text_box", "attrs": { "args": args }, "content": content,
                });
            }
            // Formato de un grupo, para que la página lo muestre.
            let commands = || args.split('\\').map(str::trim).filter(|_| env.is_empty());
            let size = commands()
                .filter_map(|name| {
                    let points = name
                        .strip_prefix("fontsize{")
                        .and_then(|n| n.split_once('}'));
                    let size = points.map_or(name, |(points, _)| points.trim_end_matches("pt"));
                    is_size(size).then_some(size)
                })
                .next_back();
            let color = commands()
                .filter_map(|name| {
                    let hex = name
                        .strip_prefix("color[HTML]{")
                        .map(|hex| format!("#{hex}"));
                    let name = hex.or_else(|| Some(name.strip_prefix("color{")?.to_string()))?;
                    Some(name.strip_suffix('}')?.to_string())
                })
                .next_back();
            json!({
                "type": "box",
                "attrs": {
                    "env": env, "args": args, "width": box_width(args),
                    "size": size, "color": color,
                },
                "content": content,
            })
        }
        Block::Raw(latex) => json!({ "type": "raw_block", "attrs": { "latex": latex } }),
    }
}

fn inlines(content: &[Inline]) -> Vec<Value> {
    content
        .iter()
        .map(|inline| {
            let mut node = match &inline.kind {
                InlineKind::Text(text) => json!({ "type": "text", "text": text }),
                InlineKind::Raw(latex) => {
                    json!({ "type": "raw_inline", "attrs": { "latex": latex } })
                }
                InlineKind::Break => json!({ "type": "hard_break" }),
            };
            let marks = marks(&inline.marks);
            if !marks.is_empty() {
                node["marks"] = Value::Array(marks);
            }
            node
        })
        .collect()
}

fn marks(source: &Marks) -> Vec<Value> {
    let mut out = Vec::new();
    if let Some(color) = &source.color {
        out.push(json!({ "type": "color", "attrs": { "value": color } }));
    }
    if let Some(color) = &source.highlight {
        out.push(json!({ "type": "highlight", "attrs": { "value": color } }));
    }
    if let Some(size) = &source.size {
        out.push(json!({ "type": "size", "attrs": { "value": size } }));
    }
    if let Some(command) = &source.em {
        out.push(json!({ "type": "em", "attrs": { "command": command } }));
    }
    for (on, name) in [
        (source.strong, "strong"),
        (source.underline, "underline"),
        (source.strike, "strike"),
        (source.sub, "sub"),
        (source.sup, "sup"),
        (source.code, "code"),
        (source.caps, "caps"),
    ] {
        if on {
            out.push(json!({ "type": name }));
        }
    }
    out
}

/// `large` o un número de puntos razonable: el valor acaba en el .tex.
pub(crate) fn is_size(value: &str) -> bool {
    SIZES.contains(&value)
        || value.len() <= 5
            && value.bytes().all(|b| b.is_ascii_digit() || b == b'.')
            && value
                .parse::<f32>()
                .is_ok_and(|points| (4.0..=144.0).contains(&points))
}

/// Ajustes que envía la página. Los que falten se quedan como en `old`.
pub(crate) fn settings(value: &Value, old: &Settings) -> Settings {
    let attrs = &value["attrs"];
    if !attrs.is_object() {
        return old.clone();
    }
    let text = |name: &str, old: &Option<String>| match &attrs[name] {
        Value::String(value) => Some(value.clone()),
        Value::Null if attrs.get(name).is_some() => None,
        _ => old.clone(),
    };
    // Un valor que no se sabe escribir deja el que había.
    let checked = |name: &str, old: &Option<String>, valid: fn(&str) -> bool| match &attrs[name] {
        Value::String(value) if valid(value) => Some(value.clone()),
        _ => old.clone(),
    };
    Settings {
        language: text("language", &old.language),
        font: text("font", &old.font),
        size: attrs["size"]
            .as_u64()
            .map_or(old.size, |size| Some(size as u8)),
        spacing: text("spacing", &old.spacing)
            .filter(|value| value.parse().is_ok_and(|n: f32| (0.5..=4.0).contains(&n)))
            .or_else(|| old.spacing.clone()),
        paper: checked("paper", &old.paper, |value| PAPERS.contains(&value)),
        orientation: checked("orientation", &old.orientation, |value| {
            matches!(value, "portrait" | "landscape")
        }),
        margins: checked("margins", &old.margins, |value| {
            value.is_empty() || value.split(',').count() == 4
        }),
        indent: checked("indent", &old.indent, |value| {
            value.is_empty() || valid_length(value)
        }),
        gap: checked("gap", &old.gap, |value| {
            value.is_empty() || valid_length(value)
        }),
        headings: checked("headings", &old.headings, |value| {
            value.is_empty() || valid_color(value)
        }),
        numbers: checked("numbers", &old.numbers, valid_numbers),
    }
}

/// Lee el documento enviado por la página.
pub(crate) fn from_json(value: &Value) -> Result<Vec<Block>, PmError> {
    if kind(value)? != "doc" {
        return Err(PmError("se esperaba doc".into()));
    }
    let mut blocks = read_blocks(value)?;
    // Los párrafos vacíos del final no imprimen nada: solo cuentan los que tienen texto detrás.
    let last = blocks.iter().rposition(|block| !is_empty_paragraph(block));
    for block in blocks.iter_mut().take(last.unwrap_or(0)) {
        if is_empty_paragraph(block) {
            *block = Block::Raw(BLANK_LINE.into());
        }
    }
    Ok(blocks)
}

fn kind(value: &Value) -> Result<&str, PmError> {
    value["type"]
        .as_str()
        .ok_or_else(|| PmError("nodo sin tipo".into()))
}

fn children(value: &Value) -> &[Value] {
    value["content"].as_array().map_or(&[], Vec::as_slice)
}

/// Bloques de un nodo; los de una fila de columnas van seguidos, como en el LaTeX.
fn read_blocks(value: &Value) -> Result<Vec<Block>, PmError> {
    let mut out = Vec::new();
    for child in children(value) {
        if kind(child)? == "columns" {
            // Cada nodo `columns` es una fila: su primera caja no sigue a las de la anterior.
            let mut row = read_blocks(child)?;
            if let Some(Block::Box { breaks, .. }) =
                row.iter_mut().find(|b| matches!(b, Block::Box { .. }))
            {
                *breaks = true;
            }
            out.extend(row);
        } else {
            out.push(read_block(child)?);
        }
    }
    Ok(out)
}

fn attribute(attrs: &Value, name: &str) -> Option<String> {
    attrs[name].as_str().map(str::to_string)
}

fn read_block(value: &Value) -> Result<Block, PmError> {
    let attrs = &value["attrs"];
    Ok(match kind(value)? {
        "paragraph" => Block::Paragraph {
            align: attrs["align"]
                .as_str()
                .and_then(|name| Align::ALL.into_iter().find(|align| align.name() == name)),
            content: read_inlines(value)?,
        },
        "heading" => Block::Heading {
            level: attrs["level"].as_u64().unwrap_or(1).min(3) as u8,
            numbered: attrs["numbered"].as_bool().unwrap_or(true),
            label: attribute(attrs, "label"),
            content: read_inlines(value)?,
        },
        name @ ("bullet_list" | "ordered_list") => Block::List {
            ordered: name == "ordered_list",
            items: children(value)
                .iter()
                .map(read_blocks)
                .collect::<Result<_, _>>()?,
        },
        "quote" => Block::Quote(read_blocks(value)?),
        "abstract" => Block::Abstract(read_blocks(value)?),
        "title_block" => {
            let field = |name: &str| {
                children(value)
                    .iter()
                    .find(|child| child["type"] == name)
                    .map_or(Ok(Vec::new()), read_inlines)
            };
            Block::Title {
                title: field("doc_title")?,
                author: field("doc_author")?,
                date: field("doc_date")?,
            }
        }
        "box" => Block::Box {
            env: attribute(attrs, "env").unwrap_or_else(|| "minipage".into()),
            args: attribute(attrs, "args").unwrap_or_default(),
            blocks: read_blocks(value)?,
            breaks: false,
        },
        "text_box" => {
            // Los argumentos acaban en el .tex: solo los que escribe el editor.
            let args = attribute(attrs, "args")
                .filter(|args| frame_args(args) == Some(args.len()))
                .ok_or_else(|| PmError("cuadro de texto sin medidas".into()))?;
            Block::Box {
                env: FRAME.into(),
                args,
                blocks: read_blocks(value)?,
                breaks: false,
            }
        }
        "raw_block" => Block::Raw(attribute(attrs, "latex").unwrap_or_default()),
        other => return Err(PmError(other.to_string())),
    })
}

fn read_inlines(value: &Value) -> Result<Vec<Inline>, PmError> {
    children(value)
        .iter()
        .map(|node| {
            let kind = match kind(node)? {
                "text" => InlineKind::Text(node["text"].as_str().unwrap_or_default().into()),
                "raw_inline" => {
                    InlineKind::Raw(attribute(&node["attrs"], "latex").unwrap_or_default())
                }
                "hard_break" => InlineKind::Break,
                other => return Err(PmError(other.to_string())),
            };
            Ok(Inline {
                kind,
                marks: read_marks(node)?,
            })
        })
        .collect()
}

fn read_marks(node: &Value) -> Result<Marks, PmError> {
    let mut marks = Marks::default();
    for mark in node["marks"].as_array().map_or(&[][..], Vec::as_slice) {
        let empty = Value::Object(Map::new());
        let attrs = mark.get("attrs").unwrap_or(&empty);
        match kind(mark)? {
            "strong" => marks.strong = true,
            "em" => {
                // Solo los dos comandos conocidos: el valor acaba en el .tex.
                let command = if attrs["command"] == "emph" {
                    "emph"
                } else {
                    "textit"
                };
                marks.em = Some(command.into());
            }
            "underline" => marks.underline = true,
            "strike" => marks.strike = true,
            "sub" => marks.sub = true,
            "sup" => marks.sup = true,
            "code" => marks.code = true,
            "caps" => marks.caps = true,
            "color" => {
                marks.color = attribute(attrs, "value").filter(|value| {
                    let name = value.strip_prefix('#').unwrap_or(value);
                    let hex = value.starts_with('#')
                        && name.len() == 6
                        && name.bytes().all(|b| b.is_ascii_hexdigit());
                    hex || (!value.starts_with('#')
                        && !name.is_empty()
                        && name.bytes().all(|b| b.is_ascii_alphabetic()))
                });
            }
            "highlight" => {
                marks.highlight =
                    attribute(attrs, "value").filter(|value| HIGHLIGHTS.contains(&value.as_str()));
            }
            "size" => marks.size = attribute(attrs, "value").filter(|value| is_size(value)),
            other => return Err(PmError(other.to_string())),
        }
    }
    Ok(marks)
}

/// Colores de `\definecolor` en `preamble`, en CSS (`HTML`, `rgb` y `RGB`).
pub(crate) fn defined_colors(preamble: &str) -> Map<String, Value> {
    let mut out = Map::new();
    let mut rest = preamble;
    while let Some(at) = rest.find(r"\definecolor") {
        rest = &rest[at + r"\definecolor".len()..];
        let mut parts = Vec::new();
        let mut tail = rest;
        for _ in 0..3 {
            let Some(inner) = tail.trim_start().strip_prefix('{') else {
                break;
            };
            let Some(end) = inner.find('}') else {
                break;
            };
            parts.push(inner[..end].trim());
            tail = &inner[end + 1..];
        }
        let [name, model, value] = parts[..] else {
            continue;
        };
        let numbers: Vec<f64> = value
            .split(',')
            .filter_map(|n| n.trim().parse().ok())
            .collect();
        let css = match (model, numbers.as_slice()) {
            ("HTML", _) if value.len() == 6 && value.bytes().all(|b| b.is_ascii_hexdigit()) => {
                Some(format!("#{}", value.to_uppercase()))
            }
            ("rgb", &[r, g, b]) => Some(format!(
                "rgb({}, {}, {})",
                (r * 255.0).round(),
                (g * 255.0).round(),
                (b * 255.0).round()
            )),
            ("RGB", &[r, g, b]) => Some(format!("rgb({r}, {g}, {b})")),
            _ => None,
        };
        if let Some(css) = css
            && name.bytes().all(|b| b.is_ascii_alphanumeric())
        {
            out.insert(name.to_string(), Value::String(css));
        }
    }
    out
}

/// Pone en cada marca de color con nombre propio su valor CSS (`attrs.css`): la página no
/// conoce los colores que define el documento.
pub(crate) fn paint(node: &mut Value, colors: &Map<String, Value>) {
    if colors.is_empty() {
        return;
    }
    if let Some(marks) = node.get_mut("marks").and_then(Value::as_array_mut) {
        for mark in marks {
            if mark["type"] == "color"
                && let Some(css) = mark["attrs"]["value"].as_str().and_then(|v| colors.get(v))
            {
                mark["attrs"]["css"] = css.clone();
            }
        }
    }
    // `\color{…}` suelto: pinta lo que sigue en su caja.
    if node["type"] == "raw_block"
        && let Some(name) = node["attrs"]["latex"]
            .as_str()
            .and_then(|latex| latex.rsplit_once(r"\color{")?.1.split_once('}'))
            .map(|(name, _)| name)
        && let Some(css) = colors.get(name)
    {
        node["attrs"]["css"] = css.clone();
    }
    if node["type"] == "box"
        && let Some(css) = node["attrs"]["color"].as_str().and_then(|v| colors.get(v))
    {
        node["attrs"]["color"] = css.clone();
    }
    if let Some(children) = node.get_mut("content").and_then(Value::as_array_mut) {
        for child in children {
            paint(child, colors);
        }
    }
}
