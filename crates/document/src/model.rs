//! Modelo del documento y su forma canónica.

use crate::scan;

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
    /// Versalitas (`\textsc`).
    pub caps: bool,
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
    /// Caja con contenido propio (`minipage`): `\begin{env}args … \end{env}`. Varias seguidas
    /// forman columnas.
    ///
    /// Con `env` vacío es un grupo con formato (`{\small … }`) que abarca varios bloques.
    Box {
        env: String,
        /// Lo que sigue a `\begin{env}`: posición y ancho (`[t]{0.3\textwidth}`).
        args: String,
        blocks: Vec<Block>,
        /// Una línea en blanco la separa de la columna anterior: empieza otra fila.
        breaks: bool,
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
            Self::Box {
                env,
                args,
                blocks,
                breaks,
            } => Self::Box {
                env,
                args: args.trim().to_string(),
                blocks: canonical_blocks(blocks),
                breaks,
            },
            Self::Raw(latex) => Self::Raw(latex.trim().to_string()),
        }
    }
}

/// Bloque protegido que solo separa o alinea cajas (`\noindent`, `\hfill`, `\hspace{…}`).
pub(crate) fn is_spacer(block: &Block) -> bool {
    let Block::Raw(latex) = block else {
        return false;
    };
    let mut rest = latex.trim();
    if rest.is_empty() {
        return false;
    }
    while !rest.is_empty() {
        let word = ["\\noindent", "\\hfill", "\\qquad", "\\quad", "\\par"]
            .into_iter()
            .find(|word| {
                rest.starts_with(word)
                    && !rest[word.len()..].starts_with(|c: char| c.is_ascii_alphabetic())
            });
        if let Some(word) = word {
            rest = rest[word.len()..].trim_start();
        } else if let Some(after) = rest
            .strip_prefix("\\hspace*{")
            .or_else(|| rest.strip_prefix("\\hspace{"))
            && let Some(end) = after.find('}')
            && !after[..end].contains('{')
        {
            rest = after[end + 1..].trim_start();
        } else {
            return false;
        }
    }
    true
}

/// Entorno de los cuadros de texto: `(x,y){ancho}{alto}[relleno][borde]`, con la posición
/// desde la esquina de la hoja. Lo define el editor en el preámbulo (`emit::FRAMES`).
pub(crate) const FRAME: &str = "cuadrotexto";

/// Cuadro de texto: está fuera del texto, en un sitio fijo de su hoja.
pub(crate) fn is_frame(block: &Block) -> bool {
    matches!(block, Block::Box { env, .. } if env == FRAME)
}

/// Fin de los argumentos de un cuadro de texto, o `None` si no son los que escribe el editor.
pub(crate) fn frame_args(s: &str) -> Option<usize> {
    fn length(value: &str) -> bool {
        let at = value.find(|c: char| c.is_ascii_alphabetic());
        at.is_some_and(|at| {
            let (number, unit) = value.split_at(at);
            number.len() <= 8
                && number.bytes().all(|b| b.is_ascii_digit() || b == b'.')
                && number.parse::<f32>().is_ok()
                && matches!(unit, "cm" | "mm" | "pt" | "in")
        })
    }
    let (position, mut rest) = s.strip_prefix('(')?.split_once(')')?;
    let (x, y) = position.split_once(',')?;
    let mut valid = length(x) && length(y);
    for _ in 0..2 {
        let (size, after) = rest.strip_prefix('{')?.split_once('}')?;
        valid &= length(size);
        rest = after;
    }
    for _ in 0..2 {
        let Some((color, after)) = rest.strip_prefix('[').and_then(|r| r.split_once(']')) else {
            break;
        };
        valid &= color.is_empty() || crate::settings::valid_color(color);
        rest = after;
    }
    valid.then(|| s.len() - rest.len())
}

/// Caja que va en una fila de columnas; los grupos con formato fluyen con el texto.
fn is_column(block: &Block) -> bool {
    matches!(block, Block::Box { env, .. } if !env.is_empty() && env != FRAME)
}

/// Lo que forma una fila de columnas: entre medias no puede haber una línea en blanco.
pub(crate) fn in_row(block: &Block) -> bool {
    is_column(block) || is_spacer(block)
}

/// El bloque sin la separación con el anterior: si dos columnas son la misma.
pub(crate) fn itself(block: &Block) -> Block {
    let mut block = block.clone();
    if let Block::Box { breaks, .. } = &mut block {
        *breaks = false;
    }
    block
}

/// Separación que se escribe entre dos bloques.
pub(crate) fn separator(before: &Block, block: &Block) -> &'static str {
    let breaks = matches!(block, Block::Box { breaks: true, .. });
    if in_row(before) && in_row(block) && !breaks {
        "\n"
    } else {
        "\n\n"
    }
}

/// Deja `breaks` solo donde separa dos filas: con otra columna antes en el mismo tramo.
fn settle_breaks(blocks: &mut [Block]) {
    let mut column = false;
    for block in blocks {
        if is_column(block) {
            if let Block::Box { breaks, .. } = block {
                *breaks &= column;
            }
            column = true;
        } else if !is_spacer(block) {
            column = false;
        }
    }
}

/// Marca las columnas que una línea en blanco o `\par` separa de la anterior. `gaps[i]` es lo
/// escrito antes del bloque `i`.
pub(crate) fn mark_breaks<'a>(blocks: impl Iterator<Item = (&'a mut Block, &'a str)>) {
    let mut column = false;
    let mut blank = false;
    for (block, gap) in blocks {
        blank |= scan::has_blank_line(gap) || gap.contains("\\par");
        if is_column(block) {
            if let Block::Box { breaks, .. } = block {
                *breaks = column && blank;
            }
            (column, blank) = (true, false);
        } else if !is_spacer(block) {
            (column, blank) = (false, false);
        }
    }
}

/// Filas de columnas: tramos de cajas y separadores con al menos una caja. Los separadores
/// del final no son de la fila.
pub(crate) fn rows(blocks: &[Block]) -> Vec<std::ops::Range<usize>> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < blocks.len() {
        let start = i;
        let mut last_box = None;
        while i < blocks.len() && in_row(&blocks[i]) {
            if is_column(&blocks[i]) {
                if last_box.is_some() && matches!(blocks[i], Block::Box { breaks: true, .. }) {
                    break;
                }
                last_box = Some(i);
            }
            i += 1;
        }
        match last_box {
            Some(last) => {
                out.push(start..last + 1);
                i = last + 1;
            }
            None => i = start + 1,
        }
    }
    out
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
    let mut blocks: Vec<Block> = blocks
        .into_iter()
        .map(Block::canonical)
        .filter(|block| match block {
            Block::Raw(latex) => !latex.is_empty(),
            Block::Quote(inner) | Block::Abstract(inner) => !inner.is_empty(),
            other => !other.is_empty(),
        })
        .collect();
    settle_breaks(&mut blocks);
    blocks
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
                // `\\[5pt]` salta de línea: lo que lo rodea tampoco deja espacio.
                let breaks = latex.starts_with(r"\\[") || latex.starts_with(r"\\*");
                if breaks {
                    trim_end(&mut out);
                }
                after_space = breaks || latex.ends_with(char::is_whitespace);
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
