//! Modelo del documento y su forma canónica.

/// Alineación explícita de un párrafo (sin valor: justificado, como LaTeX).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Align {
    Left,
    Center,
    Right,
}

impl Align {
    pub(crate) const ALL: [Self; 3] = [Self::Left, Self::Center, Self::Right];

    /// Nombre usado en el JSON de la página.
    pub fn name(self) -> &'static str {
        match self {
            Self::Left => "left",
            Self::Center => "center",
            Self::Right => "right",
        }
    }

    /// Entorno LaTeX equivalente.
    pub fn environment(self) -> &'static str {
        match self {
            Self::Left => "flushleft",
            Self::Center => "center",
            Self::Right => "flushright",
        }
    }
}

/// Formato de carácter.
#[derive(Debug, Clone, Default, PartialEq, Eq, Hash)]
pub struct Marks {
    pub strong: bool,
    /// Comando de cursiva (`textit` o `emph`), para no cambiar el elegido en el original.
    pub em: Option<String>,
    pub underline: bool,
    pub strike: bool,
    pub sub: bool,
    pub sup: bool,
    pub code: bool,
    /// `#RRGGBB` o un nombre de `xcolor`.
    pub color: Option<String>,
    /// Color de resaltado, con nombre de `xcolor`.
    pub highlight: Option<String>,
    /// Tamaño: un comando de LaTeX (`large`) o puntos (`14`).
    pub size: Option<String>,
}

impl Marks {
    /// Lo que dibuja `ulem` no admite notas ni saltos de línea en su interior.
    fn without_lines(&mut self) {
        (self.underline, self.strike, self.highlight) = (false, false, None);
    }
}

/// Contenido de línea.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Inline {
    pub kind: InlineKind,
    pub marks: Marks,
}

/// Clase de contenido de línea.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum InlineKind {
    Text(String),
    /// Fragmento protegido: fórmula, referencia, cita, comentario o comando desconocido.
    Raw(String),
    Break,
}

impl Inline {
    /// Texto sin formato.
    pub fn text(text: impl Into<String>) -> Self {
        Self {
            kind: InlineKind::Text(text.into()),
            marks: Marks::default(),
        }
    }
}

/// Bloque del documento.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Block {
    Paragraph {
        align: Option<Align>,
        content: Vec<Inline>,
    },
    Heading {
        level: u8,
        numbered: bool,
        label: Option<String>,
        content: Vec<Inline>,
    },
    List {
        ordered: bool,
        items: Vec<Vec<Block>>,
    },
    Quote(Vec<Block>),
    Abstract(Vec<Block>),
    /// `\maketitle` con los datos del preámbulo.
    Title {
        title: Vec<Inline>,
        author: Vec<Inline>,
        date: Vec<Inline>,
    },
    /// Bloque protegido con su LaTeX literal.
    Raw(String),
}

impl Block {
    /// Párrafo sin alineación explícita.
    pub fn paragraph(content: Vec<Inline>) -> Self {
        Self::Paragraph {
            align: None,
            content,
        }
    }

    fn is_empty(&self) -> bool {
        matches!(self, Self::Paragraph { content, .. } if content.is_empty())
    }

    /// Forma comparable: sin espacios que LaTeX ignora y con textos contiguos unidos.
    pub(crate) fn canonical(self) -> Self {
        match self {
            Self::Paragraph { align, content } => Self::Paragraph {
                align,
                content: canonical_inlines(content),
            },
            Self::Heading {
                level,
                numbered,
                label,
                content,
            } => Self::Heading {
                level,
                numbered,
                label,
                content: canonical_inlines(content),
            },
            Self::List { ordered, items } => Self::List {
                ordered,
                items: items.into_iter().map(canonical_item).collect(),
            },
            Self::Quote(blocks) => Self::Quote(canonical_blocks(blocks)),
            Self::Abstract(blocks) => Self::Abstract(canonical_blocks(blocks)),
            Self::Title {
                title,
                author,
                date,
            } => Self::Title {
                title: canonical_inlines(title),
                author: canonical_inlines(author),
                date: canonical_inlines(date),
            },
            Self::Raw(latex) => Self::Raw(latex.trim().to_string()),
        }
    }
}

/// Un elemento de lista siempre empieza por un párrafo, aunque esté vacío.
fn canonical_item(blocks: Vec<Block>) -> Vec<Block> {
    let mut blocks = canonical_blocks(blocks);
    if !matches!(blocks.first(), Some(Block::Paragraph { .. })) {
        blocks.insert(0, Block::paragraph(Vec::new()));
    }
    blocks
}

/// Canonicaliza y descarta los bloques sin equivalente en LaTeX (párrafos vacíos).
pub(crate) fn canonical_blocks(blocks: Vec<Block>) -> Vec<Block> {
    blocks
        .into_iter()
        .map(Block::canonical)
        .filter(|block| match block {
            Block::Raw(latex) => !latex.is_empty(),
            Block::Quote(inner) | Block::Abstract(inner) => !inner.is_empty(),
            other => !other.is_empty(),
        })
        .collect()
}

/// Une textos contiguos, colapsa espacios y recorta los extremos.
pub(crate) fn canonical_inlines(content: Vec<Inline>) -> Vec<Inline> {
    let mut out: Vec<Inline> = Vec::new();
    // Al principio, tras un salto o tras otro espacio, un espacio no cuenta.
    let mut after_space = true;
    for mut inline in content {
        match &mut inline.kind {
            InlineKind::Text(text) => {
                let mut clean = String::with_capacity(text.len());
                for c in text.chars() {
                    if c.is_whitespace() && c != '\u{a0}' {
                        if !after_space {
                            clean.push(' ');
                        }
                        after_space = true;
                    } else {
                        clean.push(c);
                        after_space = false;
                    }
                }
                if clean.is_empty() {
                    continue;
                }
                if let Some(Inline {
                    kind: InlineKind::Text(previous),
                    marks,
                }) = out.last_mut()
                    && *marks == inline.marks
                {
                    previous.push_str(&clean);
                    continue;
                }
                *text = clean;
            }
            InlineKind::Raw(latex) => {
                if latex.is_empty() {
                    continue;
                }
                if latex.starts_with(r"\footnote") || latex.starts_with('%') {
                    inline.marks.without_lines();
                }
                after_space = latex.ends_with(char::is_whitespace);
            }
            InlineKind::Break => {
                inline.marks.without_lines();
                trim_end(&mut out);
                after_space = true;
            }
        }
        out.push(inline);
    }
    trim_end(&mut out);
    // Un comentario final no necesita su salto de línea: lo pone el separador.
    if let Some(Inline {
        kind: InlineKind::Raw(latex),
        ..
    }) = out.last_mut()
        && latex.starts_with('%')
    {
        latex.truncate(latex.trim_end().len());
    }
    out
}

fn trim_end(out: &mut Vec<Inline>) {
    while let Some(Inline {
        kind: InlineKind::Text(text),
        ..
    }) = out.last_mut()
    {
        text.truncate(text.trim_end_matches(' ').len());
        if !text.is_empty() {
            break;
        }
        out.pop();
    }
}
