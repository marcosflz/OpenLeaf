//! Modelo ⇄ JSON de ProseMirror (esquema en `apps/desktop/src/editor/schema.ts`).

use serde_json::{Map, Value, json};

use crate::model::{Align, Block, Inline, InlineKind, Marks, canonical_inlines};
use crate::parse::{HIGHLIGHTS, SIZES};
use crate::settings::{PAPERS, Settings, valid_color, valid_length};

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
    let mut content: Vec<Value> = blocks
        .map(|source| match source {
            blank if is_blank_line(blank) => block(&Block::paragraph(Vec::new())),
            other => block(other),
        })
        .collect();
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
    } = settings;
    json!({
        "type": "doc",
        "attrs": {
            "language": language, "font": font, "size": size, "spacing": spacing,
            "paper": paper, "orientation": orientation, "margins": margins,
            "indent": indent, "gap": gap, "headings": headings,
        },
        "content": content,
    })
}

fn blocks(inner: &[Block]) -> Vec<Value> {
    inner.iter().map(block).collect()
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
    }
}

/// Lee el documento enviado por la página.
pub(crate) fn from_json(value: &Value) -> Result<Vec<Block>, PmError> {
    if kind(value)? != "doc" {
        return Err(PmError("se esperaba doc".into()));
    }
    let mut blocks = children(value)
        .iter()
        .map(read_block)
        .collect::<Result<Vec<_>, _>>()?;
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

fn read_blocks(value: &Value) -> Result<Vec<Block>, PmError> {
    children(value).iter().map(read_block).collect()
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
