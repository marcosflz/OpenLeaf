//! Modelo → LaTeX.

use std::collections::BTreeSet;

use crate::model::{Block, Inline, InlineKind, Marks, is_frame, separator};
use crate::parse::HEADINGS;
use crate::unicode;

/// Delimitadores de las líneas del preámbulo que gestiona el editor.
pub(crate) const MANAGED_START: &str = "% >>> OpenLeaf: añadido por el editor";
pub(crate) const MANAGED_END: &str = "% <<< OpenLeaf";

/// LaTeX de un bloque, sin separación alrededor.
pub(crate) fn block(block: &Block) -> String {
    match block {
        Block::Paragraph {
            align: None,
            content,
        } => paragraph(content),
        Block::Paragraph {
            align: Some(align),
            content,
        } => environment(align.environment(), &paragraph(content)),
        Block::Heading {
            level,
            numbered,
            label,
            content,
        } => {
            let name = HEADINGS
                .iter()
                .find(|(_, candidate)| candidate == level)
                .map_or("subsubsection", |(name, _)| name);
            let star = if *numbered { "" } else { "*" };
            let label = label
                .as_ref()
                .map(|label| format!("\\label{{{label}}}"))
                .unwrap_or_default();
            format!("\\{name}{star}{{{}}}{label}", inlines(content))
        }
        Block::List { ordered, items } => {
            let items: Vec<String> = items
                .iter()
                .map(|item| {
                    let text = format!("\\item {}", blocks(item));
                    indent(text.trim_end())
                })
                .collect();
            let name = if *ordered { "enumerate" } else { "itemize" };
            environment(name, &items.join("\n"))
        }
        Block::Quote(inner) => environment("quote", &blocks(inner)),
        Block::Abstract(inner) => environment("abstract", &blocks(inner)),
        Block::Title { .. } => r"\maketitle".to_string(),
        Block::Box {
            env,
            args,
            blocks: inner,
            ..
        } if env.is_empty() => format!("{{{args}\n{}\n}}", blocks(inner)),
        Block::Box {
            env,
            args,
            blocks: inner,
            ..
        } => {
            format!("\\begin{{{env}}}{args}\n{}\n\\end{{{env}}}", blocks(inner))
        }
        Block::Raw(latex) => latex.clone(),
    }
}

/// Un tamaño que abarca el párrafo entero también fija la distancia entre sus líneas, y para
/// eso el párrafo debe acabar dentro del grupo.
fn paragraph(content: &[Inline]) -> String {
    let mut text = inlines(content);
    if let [first, rest @ ..] = content
        && first.marks.size.is_some()
        && rest
            .iter()
            .all(|inline| inline.marks.size == first.marks.size)
        && text.pop().is_some()
    {
        text.push_str(r"\par}");
    }
    text
}

fn blocks(inner: &[Block]) -> String {
    let mut out = String::new();
    for (i, item) in inner.iter().enumerate() {
        if i > 0 {
            out.push_str(separator(&inner[i - 1], item));
        }
        out.push_str(&block(item));
    }
    out
}

fn environment(name: &str, inner: &str) -> String {
    format!("\\begin{{{name}}}\n{inner}\n\\end{{{name}}}")
}

/// Sangra dos espacios, salvo dentro de entornos literales.
fn indent(text: &str) -> String {
    if text.contains("verbatim") || text.contains("lstlisting") || text.contains("minted") {
        return text.to_string();
    }
    let lines: Vec<String> = text
        .lines()
        .map(|line| {
            if line.trim().is_empty() {
                String::new()
            } else {
                format!("  {line}")
            }
        })
        .collect();
    lines.join("\n")
}

/// LaTeX de una secuencia de contenido de línea.
pub(crate) fn inlines(content: &[Inline]) -> String {
    let mut out = String::new();
    level(content, 0, &mut out);
    out
}

/// Apertura de cada formato, de fuera adentro. `None` si no lo tiene.
fn opening(marks: &Marks, level: usize) -> Option<String> {
    let simple = |on: bool, name: &str| on.then(|| format!("\\{name}{{"));
    match level {
        0 => marks.size.as_ref().map(|size| {
            size.parse::<f32>().map_or_else(
                |_| format!("{{\\{size} "),
                // Entre líneas, un 20 % más que la letra, como en las clases estándar.
                |points| {
                    let line = (points * 12.0).round() / 10.0;
                    format!("{{\\fontsize{{{size}}}{{{line}}}\\selectfont ")
                },
            )
        }),
        1 => marks.color.as_ref().map(|color| {
            color.strip_prefix('#').map_or_else(
                || format!("\\textcolor{{{color}}}{{"),
                |hex| format!("\\textcolor[HTML]{{{}}}{{", hex.to_uppercase()),
            )
        }),
        2 => simple(marks.strong, "textbf"),
        3 => marks.em.as_ref().map(|name| format!("\\{name}{{")),
        // `\underline` no deja partir la línea.
        4 => simple(marks.underline, "uline"),
        5 => simple(marks.strike, "sout"),
        6 => marks
            .highlight
            .as_ref()
            .map(|color| format!("\\resaltado{{{color}}}{{")),
        // Dentro de los comandos de `ulem` un índice solo funciona en una caja.
        7 | 8 => {
            let (on, name) = if level == 7 {
                (marks.sub, "textsubscript")
            } else {
                (marks.sup, "textsuperscript")
            };
            let boxed = marks.underline || marks.strike || marks.highlight.is_some();
            on.then(|| {
                if boxed {
                    format!("\\mbox{{\\{name}{{")
                } else {
                    format!("\\{name}{{")
                }
            })
        }
        9 => simple(marks.code, "texttt"),
        _ => simple(marks.caps, "textsc"),
    }
}

const LEVELS: usize = 11;

/// Agrupa tramos seguidos con el mismo formato para no repetir comandos.
fn level(content: &[Inline], depth: usize, out: &mut String) {
    if depth == LEVELS {
        for (i, inline) in content.iter().enumerate() {
            atom(inline, i + 1 < content.len(), out);
        }
        return;
    }
    let mut start = 0;
    while start < content.len() {
        let open = opening(&content[start].marks, depth);
        let len = content[start..]
            .iter()
            .take_while(|inline| opening(&inline.marks, depth) == open)
            .count();
        let run = &content[start..start + len];
        if let Some(open) = open {
            separate(out, open.chars().next().unwrap_or(' '));
            out.push_str(&open);
            let at = out.len();
            level(run, depth + 1, out);
            // Tras un comando de letras, el primer espacio no se imprime.
            if open.ends_with(' ') && out[at..].starts_with(' ') {
                out.insert_str(at - 1, "{}");
            }
            // Tantas llaves como deja abiertas la apertura.
            let open_braces = open.matches('{').count() - open.matches('}').count();
            out.push_str(&"}".repeat(open_braces));
        } else {
            level(run, depth + 1, out);
        }
        start += len;
    }
}

/// Evita que lo siguiente se pegue a un comando o caiga en un comentario.
fn separate(out: &mut String, next: char) {
    let last_line = out.rsplit('\n').next().unwrap_or("");
    if last_line.starts_with('%') || has_open_comment(last_line) {
        out.push('\n');
        return;
    }
    let letters = out.len()
        - out
            .trim_end_matches(|c: char| c.is_ascii_alphabetic())
            .len();
    let before = &out[..out.len() - letters];
    let escaped = before.len() - before.trim_end_matches('\\').len();
    let absorbed = next.is_ascii_alphabetic() || matches!(next, '{' | '[' | '*' | ' ');
    if letters > 0 && escaped % 2 == 1 && absorbed {
        out.push_str("{}");
    }
}

/// `out` acaba en `\\` (con espacios detrás): un salto de línea.
fn after_break(out: &str) -> bool {
    let trimmed = out.trim_end();
    let slashes = trimmed.len() - trimmed.trim_end_matches('\\').len();
    slashes >= 2 && slashes.is_multiple_of(2)
}

fn has_open_comment(line: &str) -> bool {
    let bytes = line.as_bytes();
    (0..bytes.len()).any(|i| {
        bytes[i] == b'%' && bytes[..i].iter().rev().take_while(|b| **b == b'\\').count() % 2 == 0
    })
}

fn atom(inline: &Inline, more: bool, out: &mut String) {
    match &inline.kind {
        InlineKind::Text(text) => {
            let Some(first) = text.chars().next() else {
                return;
            };
            separate(out, first);
            // Tras `\\`, un corchete o un asterisco serían parte del salto.
            let mut text = text.as_str();
            if matches!(first, '[' | '*') && after_break(out) {
                out.push('{');
                out.push(first);
                out.push('}');
                text = &text[1..];
            }
            for c in text.chars() {
                // Dos signos seguidos formarían otro: «--» sería una raya.
                let joins = match c {
                    '-' | '—' | '–' => out.ends_with('-'),
                    '`' | '“' => out.ends_with(['`', '?', '!']),
                    '\'' | '”' => out.ends_with('\''),
                    ',' => out.ends_with(','),
                    _ => false,
                };
                if joins {
                    out.push_str("{}");
                }
                character(c, out);
            }
        }
        InlineKind::Raw(latex) => {
            separate(out, latex.chars().next().unwrap_or(' '));
            out.push_str(latex);
        }
        InlineKind::Break => {
            separate(out, '\\');
            out.push_str(r"\\");
            if more {
                out.push('\n');
            }
        }
    }
}

fn character(c: char, out: &mut String) {
    match c {
        '\\' => out.push_str(r"\textbackslash{}"),
        '~' => out.push_str(r"\textasciitilde{}"),
        '^' => out.push_str(r"\textasciicircum{}"),
        '"' => out.push_str(r"\textquotedbl{}"),
        // En la codificación antigua OT1 se imprimen como «¡», «¿» y una raya.
        '<' => out.push_str(r"\textless{}"),
        '>' => out.push_str(r"\textgreater{}"),
        '|' => out.push_str(r"\textbar{}"),
        '%' | '&' | '$' | '#' | '_' | '{' | '}' => {
            out.push('\\');
            out.push(c);
        }
        '\u{a0}' => out.push('~'),
        '—' => out.push_str("---"),
        '–' => out.push_str("--"),
        '“' => out.push_str("``"),
        '”' => out.push_str("''"),
        '…' => out.push_str(r"\dots{}"),
        // `\\ [`, `\\ *` y `\item [` leerían un argumento opcional.
        '[' | '*' if out.trim_end().ends_with(r"\\") || out.is_empty() => {
            out.extend(['{', c, '}']);
        }
        _ => out.push(c),
    }
}

/// Paquetes que ya eligen letras de cualquier tamaño.
const SCALABLE: [&str; 14] = [
    "lmodern",
    "fontspec",
    "fix-cm",
    "times",
    "mathptmx",
    "newtxtext",
    "mathpazo",
    "newpxtext",
    "libertine",
    "libertinus",
    "kpfonts",
    "charter",
    "XCharter",
    "tgtermes",
];

/// Líneas que necesita el contenido y que el preámbulo aún no tiene.
pub(crate) fn requirements(
    blocks: &[Block],
    loads: impl Fn(&str) -> bool,
    preamble: &str,
) -> Vec<String> {
    let (mut color, mut lines, mut highlight, mut size, mut quote) =
        (false, false, false, false, false);
    let mut characters = BTreeSet::new();
    // Lo protegido junto, para saber qué paquetes piden los objetos insertados.
    let mut raw = String::new();
    visit(blocks, &mut |Inline { kind, marks }| {
        highlight |= marks.highlight.is_some();
        color |= marks.color.is_some();
        lines |= marks.strike || marks.underline;
        size |= marks
            .size
            .as_ref()
            .is_some_and(|size| size.parse::<f32>().is_ok());
        match kind {
            InlineKind::Text(text) => {
                quote |= text.contains('"');
                characters.extend(text.chars().filter(|c| !c.is_ascii()));
            }
            InlineKind::Raw(latex) if !latex.starts_with('%') => {
                characters.extend(latex.chars().filter(|c| !c.is_ascii()));
                raw.push_str(latex);
            }
            _ => {}
        }
    });
    let mut out = Vec::new();
    let mut package = |needed: bool, names: &[&str], line: &str| {
        if needed && !names.iter().any(|name| loads(name)) {
            out.push(line.to_string());
        }
    };
    package(quote, &["fontenc", "fontspec"], r"\usepackage[T1]{fontenc}");
    package(size, &SCALABLE, r"\usepackage{fix-cm}");
    let frames: Vec<&str> = blocks
        .iter()
        .filter(|block| is_frame(block))
        .filter_map(|block| match block {
            Block::Box { args, .. } => Some(args.as_str()),
            _ => None,
        })
        .collect();
    color |= frames.iter().any(|args| args.contains('['));
    package(color || highlight, &["xcolor"], r"\usepackage{xcolor}");
    package(
        lines || highlight,
        &["ulem"],
        r"\usepackage[normalem]{ulem}",
    );
    let uses = |commands: &[&str]| commands.iter().any(|command| raw.contains(command));
    package(
        uses(&[r"\includegraphics"]),
        &["graphicx", "graphics"],
        r"\usepackage{graphicx}",
    );
    package(
        uses(AMSMATH),
        &["amsmath", "mathtools"],
        r"\usepackage{amsmath}",
    );
    // `hyperref` va al final: el bloque del editor cierra el preámbulo.
    package(
        uses(&[r"\href{", r"\url{"]),
        &["hyperref"],
        r"\usepackage[hidelinks]{hyperref}",
    );
    if !frames.is_empty() && !preamble.contains("{cuadrotexto}") {
        out.push(FRAMES.trim().to_string());
    }
    if highlight && !preamble.contains(r"\resaltado") {
        out.push(HIGHLIGHT.to_string());
    }
    out.extend(
        characters
            .into_iter()
            .filter(|c| !unicode::handled(preamble, *c))
            .filter_map(unicode::declaration),
    );
    out
}

/// Órdenes de fórmulas que no existen sin `amsmath`.
const AMSMATH: &[&str] = &[
    r"\begin{align",
    r"\begin{gather",
    r"\begin{multline",
    r"\begin{cases}",
    r"\begin{matrix}",
    r"\begin{smallmatrix}",
    r"\begin{Bmatrix}",
    r"\begin{Vmatrix}",
    r"\begin{pmatrix}",
    r"\begin{bmatrix}",
    r"\begin{vmatrix}",
    r"\text{",
    r"\dfrac",
    r"\tfrac",
    r"\binom",
    r"\operatorname",
    r"\boxed",
    r"\iint",
    r"\iiint",
    r"\eqref",
];

/// Fondo de color que se parte entre líneas, al contrario que `\colorbox`.
const HIGHLIGHT: &str = r"\newcommand{\resaltado}[2]{\bgroup\markoverwith{\textcolor{#1}{\rule[-0.55ex]{2pt}{2.4ex}}}\ULon{#2}}";

/// Cuadros de texto: `\begin{cuadrotexto}(x,y){ancho}{alto}[relleno][borde]`.
///
/// Se dibujan al imprimir la hoja, sin ocupar sitio en el texto ni necesitar paquetes. El alto
/// es el mínimo: crecen con lo que tienen dentro. Una hoja que solo tenga cuadros también se
/// imprime. La primera línea deja 0,7 líneas encima de su base, como en la página de edición.
const FRAMES: &str = r"
\newsavebox{\cuadro}
\newsavebox{\cuadros}
\NewDocumentEnvironment{cuadrotexto}{>{\SplitArgument{1}{,}}r() m m !O{} !O{}}{%
  \par\begin{lrbox}{\cuadro}\begin{minipage}[t]{\dimexpr#2-4mm\relax}%
  \hrule height 0pt\prevdepth=.3\baselineskip\ignorespaces}{%
  \par\ifdim\prevdepth<.3\baselineskip\vskip\dimexpr.3\baselineskip-\prevdepth\relax\fi
  \end{minipage}\end{lrbox}\ponercuadro#1{#2}{#3}{#4}{#5}}
\newcommand{\ponercuadro}[6]{%
  \ifdim\dimexpr\dp\cuadro+4mm<\dimexpr#4\relax\dp\cuadro=\dimexpr#4-4mm\relax\fi
  \global\setbox\cuadros\hbox{\unhbox\cuadros
    \hbox to 0pt{\kern\dimexpr#1\relax\vbox to 0pt{\kern\dimexpr#2\relax\hbox to 0pt{%
      \rlap{\hbox to\dimexpr#3\relax{\vrule width 0pt height 0pt depth\dimexpr\dp\cuadro+4mm\relax\hss}}%
      \if\relax\detokenize{#5}\relax\else
        \rlap{\textcolor[HTML]{#5}{\vrule width\dimexpr#3\relax height 0pt depth\dimexpr\dp\cuadro+4mm\relax}}\fi
      \if\relax\detokenize{#6}\relax\else
        \rlap{\fboxsep=-\fboxrule\color[HTML]{#6}\vtop{\hrule height 0pt\hbox{\fbox{%
          \hbox to\dimexpr#3\relax{\vrule width 0pt height 0pt depth\dimexpr\dp\cuadro+4mm\relax\hss}}}}}\fi
      \kern2mm\vtop{\kern2mm\box\cuadro}\hss}\vss}\hss}}}
\newcommand{\hojadecuadros}{\ifvoid\cuadros\else\ifdim\pagegoal=\maxdimen\hbox to\textwidth{\hfil}\fi\fi}
\AddToHook{shipout/foreground}{\ifvoid\cuadros\else\put(0,0){\vtop{\hrule height 0pt\box\cuadros}}\fi}
\AddToHook{cmd/newpage/before}{\hojadecuadros}
\AddToHook{enddocument}{\hojadecuadros}
";

fn visit(blocks: &[Block], f: &mut impl FnMut(&Inline)) {
    for block in blocks {
        match block {
            Block::Paragraph { content, .. } | Block::Heading { content, .. } => {
                content.iter().for_each(&mut *f);
            }
            Block::List { items, .. } => items.iter().for_each(|item| visit(item, f)),
            Block::Quote(inner) | Block::Abstract(inner) | Block::Box { blocks: inner, .. } => {
                visit(inner, f);
            }
            Block::Title {
                title,
                author,
                date,
            } => title.iter().chain(author).chain(date).for_each(&mut *f),
            // Una tabla pegada también puede traer símbolos.
            Block::Raw(latex) => f(&Inline {
                kind: InlineKind::Raw(latex.clone()),
                marks: Marks::default(),
            }),
        }
    }
}
