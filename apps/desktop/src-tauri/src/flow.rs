//! Dónde coloca LaTeX cada parte del documento: medidas del registro y posiciones de SyncTeX.
//!
//! La página de edición usa estos datos para coincidir con el PDF. Todo está en puntos TeX
//! (72,27 por pulgada) desde la esquina superior izquierda de la hoja.

use std::fs::{self, File};
use std::io::Read;
use std::path::Path;

use flate2::read::GzDecoder;
use lsx_document::{Document, LeafKind};
use serde::Serialize;

/// Puntos TeX por unidad de SyncTeX (sp).
const SP: f32 = 1.0 / 65536.0;
/// Límite del `.synctex` descomprimido.
const MAX_SYNCTEX: u64 = 256 * 1024 * 1024;

/// Va delante del documento, en su primera línea para no mover la numeración. Escribe en el
/// registro las medidas que resultan de la clase y los paquetes.
const PROBE: &str = r"\ifdefined\AddToHook\AddToHook{begindocument/end}{\typeout{OL:width \the\textwidth}\typeout{OL:height \the\textheight}\typeout{OL:column \the\columnwidth}\typeout{OL:indent \the\parindent}\typeout{OL:skip \the\parskip}\typeout{OL:line \the\baselineskip}\typeout{OL:font \csname f@size\endcsname pt}\typeout{OL:list \the\leftmargini}\typeout{OL:sublist \the\leftmarginii}\typeout{OL:head \the\headsep}\typeout{OL:foot \the\footskip}}\fi ";

/// Texto que se compila: el del documento más la sonda.
pub fn instrument(source: &str) -> String {
    // `%&formato` solo vale como primera línea literal.
    if source.starts_with("%&") {
        return source.to_string();
    }
    // Sin nada que imprimir LaTeX no crea el PDF: un documento en blanco es una hoja en blanco.
    let empty = source
        .split_once("\\begin{document}")
        .and_then(|(_, rest)| rest.split_once("\\end{document}"))
        .is_some_and(|(body, _)| body.trim().is_empty());
    let sheet = if empty {
        r"\ifdefined\AddToHook\AddToHook{enddocument}{\null}\fi "
    } else {
        ""
    };
    format!("{PROBE}{sheet}{source}")
}

/// Medidas generales del texto.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Metrics {
    pub width: f32,
    pub height: f32,
    #[serde(skip)]
    pub column: f32,
    pub indent: f32,
    pub skip: f32,
    /// Distancia entre líneas.
    pub line: f32,
    pub font: f32,
    /// Sangrías de las listas de primer y segundo nivel.
    pub list: f32,
    pub sublist: f32,
    /// Del encabezado al texto, y del texto a la línea del pie.
    pub head: f32,
    pub foot: f32,
}

impl Metrics {
    fn read(log: &str) -> Option<Self> {
        let value = |name: &str| {
            log.lines().find_map(|line| {
                let (found, value) = line.strip_prefix("OL:")?.split_once(' ')?;
                // `0.0pt plus 1.0pt`: interesa la parte fija.
                (found == name)
                    .then(|| value.split("pt").next()?.trim().parse().ok())
                    .flatten()
            })
        };
        Some(Self {
            width: value("width")?,
            height: value("height")?,
            column: value("column")?,
            indent: value("indent")?,
            skip: value("skip")?,
            line: value("line").filter(|line| *line > 1.0)?,
            font: value("font")?,
            list: value("list").unwrap_or(25.0),
            sublist: value("sublist").unwrap_or(22.0),
            head: value("head").unwrap_or(25.0),
            foot: value("foot").unwrap_or(30.0),
        })
    }
}

/// Zona de una hoja.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Area {
    pub page: u32,
    pub left: f32,
    pub top: f32,
    pub right: f32,
    pub bottom: f32,
}

/// Caja de texto de una hoja.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Sheet {
    pub left: f32,
    pub top: f32,
    /// Fin del texto: el borde de la caja o el comienzo de las notas al pie.
    pub bottom: f32,
}

/// Palabras de una línea impresa. Los anchos revelan las palabras partidas.
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize)]
pub struct Words {
    pub count: u32,
    /// Ancho del último trozo, guion incluido.
    pub last: f32,
}

/// Posición de un párrafo, un título o un bloque protegido.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Place {
    pub kind: &'static str,
    /// Línea base de cada línea impresa: (hoja, altura).
    pub lines: Vec<(u32, f32)>,
    /// Palabras de cada línea, para cortar por los mismos sitios.
    pub words: Vec<Words>,
    /// Sangría de la primera línea.
    pub indent: f32,
    /// Borde izquierdo de la primera línea, desde el de la hoja.
    pub left: f32,
    /// Bloques protegidos, columnas y cuadros: qué parte del PDF ocupan.
    pub areas: Vec<Area>,
    /// Figura o tabla que LaTeX puede llevar a otro sitio.
    pub floating: bool,
    /// Títulos: de la línea base al filete que llevan debajo en su propia línea; 0 si no hay.
    pub rule: f32,
}

/// Algo dibujado detrás del texto de una hoja: una banda de color o una imagen.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Back {
    #[serde(flatten)]
    pub area: Area,
    /// Un rectángulo de un color; si no, una imagen o un texto del fondo.
    pub solid: bool,
}

/// Composición completa.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Flow {
    pub metrics: Metrics,
    pub sheets: Vec<Sheet>,
    /// En el orden de [`Document::leaves`]. Vacío si no se puede seguir (varias columnas).
    pub places: Vec<Place>,
    /// Fondo de las hojas, en el orden en que se dibuja.
    pub backs: Vec<Back>,
}

/// Parte del documento tal como se envió a compilar.
#[derive(Debug, Clone)]
pub struct Part {
    kind: LeafKind,
    /// Primera y última línea del `.tex`, desde 1.
    first: u32,
    last: u32,
    floating: bool,
    /// En una columna: sus líneas están dentro de otras.
    inside: bool,
    blank: bool,
    /// Saltos de línea escritos: al menos tantas líneas, y una más.
    breaks: usize,
}

/// Partes de `document` con sus líneas.
pub fn parts(document: &Document) -> Vec<Part> {
    let source = document.source();
    let (mut at, mut line) = (0, 1);
    // Los rangos son casi siempre crecientes: basta un recorrido. El contenido de una fila de
    // columnas empieza antes de que ella acabe.
    let mut line_of = |to: usize| {
        let count = |text: &str| text.bytes().filter(|byte| *byte == b'\n').count() as u32;
        if to < at {
            line -= count(&source[to..at]);
        } else {
            line += count(&source[at..to]);
        }
        at = to;
        line
    };
    document
        .leaves()
        .into_iter()
        .map(|leaf| {
            let latex = &source[leaf.range.clone()];
            Part {
                kind: leaf.kind,
                first: line_of(leaf.range.start),
                last: line_of(leaf.range.end),
                floating: ["\\begin{figure", "\\begin{table", "\\begin{wrapfigure"]
                    .iter()
                    .any(|start| latex.starts_with(start)),
                inside: leaf.inside,
                blank: leaf.blank,
                breaks: latex.matches(r"\\").count(),
            }
        })
        .collect()
}

/// Lee la composición de la carpeta `build`, cuyo archivo principal es `stem`.
pub fn read(build: &Path, stem: &str, parts: &[Part]) -> Option<Flow> {
    let log = fs::read(build.join(format!("{stem}.log"))).ok()?;
    let metrics = Metrics::read(&String::from_utf8_lossy(&log))?;
    let mut synctex = Vec::new();
    GzDecoder::new(File::open(build.join(format!("{stem}.synctex.gz"))).ok()?)
        .take(MAX_SYNCTEX)
        .read_to_end(&mut synctex)
        .ok()?;
    Some(compose(metrics, &String::from_utf8_lossy(&synctex), parts))
}

/// Línea impresa.
#[derive(Debug, Clone, Copy)]
struct Line {
    page: u32,
    left: f32,
    top: f32,
    base: f32,
    right: f32,
    bottom: f32,
    /// Línea del `.tex`; `None` si viene de otro archivo (índice, `\input`…).
    source: Option<u32>,
    /// Donde acaba su párrafo: la misma en todas sus líneas.
    closes: Option<u32>,
    /// Acaba en un espacio elástico: puede ser la última del párrafo.
    ended: bool,
    /// La menor de las que aparecen en ella.
    earliest: Option<u32>,
    /// Empieza con la caja de sangría o la etiqueta de un párrafo nuevo.
    starts: bool,
    indent: f32,
    words: Words,
    /// Lo mismo si la línea empezara dentro de una fórmula.
    inside: Words,
    /// La línea abre una fórmula que no cierra, o al revés.
    odd: bool,
    /// Solo lleva un filete de lado a lado.
    ruled: bool,
}

/// Cuenta las palabras de la línea abierta.
#[derive(Debug, Default)]
struct Counter {
    /// Dónde acaba lo último impreso y dónde empieza la palabra en curso.
    end: f32,
    word: f32,
    count: u32,
    letters: u32,
    /// Dentro de una fórmula los espacios no separan palabras.
    math: bool,
    /// Hubo un espacio y aún no ha llegado la palabra siguiente.
    space: Option<f32>,
}

impl Counter {
    fn new(start: f32) -> Self {
        Self {
            end: start,
            word: start,
            ..Self::default()
        }
    }

    fn ink(&mut self, end: f32) {
        if let Some(start) = self.space.take() {
            self.word = start;
            self.count += 1;
        }
        self.count = self.count.max(1);
        self.end = end;
    }

    fn inside(start: f32) -> Self {
        Self {
            math: true,
            ..Self::new(start)
        }
    }

    fn words(&self) -> Words {
        Words {
            count: self.count,
            last: self.end - self.word,
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct Record {
    main: bool,
    line: u32,
    x: f32,
    y: f32,
    width: f32,
    height: f32,
    depth: f32,
}

/// `1,17:x,y:W,H,D`; las medidas finales faltan en algunos registros.
fn record(text: &str) -> Option<Record> {
    let mut fields = text.split([',', ':']);
    let tag = fields.next()?;
    let line = fields.next()?.parse().ok()?;
    let mut number = || fields.next().and_then(|n| n.parse::<f32>().ok());
    Some(Record {
        main: tag == "1",
        line,
        x: number()? * SP,
        y: number()? * SP,
        width: number().unwrap_or(0.0) * SP,
        height: number().unwrap_or(0.0) * SP,
        depth: number().unwrap_or(0.0) * SP,
    })
}

fn compose(metrics: Metrics, synctex: &str, parts: &[Part]) -> Flow {
    let Scan {
        sheets,
        lines,
        inner,
        outside: frames,
        mut backs,
    } = scan(&metrics, synctex);
    let covered = |area: &Area| {
        // Una fila de columnas es una sola línea enorme: ahí cuentan las de dentro.
        lines
            .iter()
            .filter(|line| line.bottom - line.top < 3.0 * metrics.line)
            .chain(&inner)
            .any(|line| {
                line.page == area.page
                    && line.words.count > 0
                    && line.left < area.right
                    && line.right > area.left
                    && line.top < area.bottom
                    && line.bottom > area.top
            })
    };
    // Una imagen se recorta de la hoja impresa: con texto encima, saldría dos veces.
    backs.retain(|back| back.solid || !covered(&back.area));
    let mut flow = Flow {
        backs,
        places: Vec::new(),
        sheets,
        metrics,
    };
    if flow.metrics.column + 1.0 < flow.metrics.width || flow.sheets.is_empty() {
        return flow;
    }
    flow.places = parts
        .iter()
        .map(|part| Place {
            kind: match part.kind {
                LeafKind::Paragraph => "paragraph",
                LeafKind::Heading => "heading",
                LeafKind::Title => "title",
                LeafKind::Raw => "raw",
                LeafKind::Box => "box",
                LeafKind::Frame => "text_box",
            },
            lines: Vec::new(),
            words: Vec::new(),
            indent: 0.0,
            left: 0.0,
            areas: Vec::new(),
            floating: part.floating,
            rule: 0.0,
        })
        .collect();
    for (inside, lines) in [(false, &lines), (true, &inner)] {
        let chosen: Vec<usize> = (0..parts.len())
            .filter(|at| parts[*at].inside == inside && !(inside && parts[*at].blank))
            .collect();
        let some: Vec<Part> = chosen.iter().map(|at| parts[*at].clone()).collect();
        let mut sub = Flow {
            places: chosen.iter().map(|at| flow.places[*at].clone()).collect(),
            sheets: flow.sheets.clone(),
            backs: Vec::new(),
            metrics: flow.metrics.clone(),
        };
        assign(&mut sub, lines, &some, inside);
        if !inside {
            flow.sheets = sub.sheets;
        }
        for (at, place) in chosen.into_iter().zip(sub.places) {
            flow.places[at] = place;
        }
    }
    for place in &mut flow.places {
        // `\titleformat{…}[\rule…]`: el filete es una línea sin palabras.
        if place.kind == "heading"
            && let [.., (page, base), (below, rule)] = place.lines[..]
            && place.words.last().is_some_and(|words| words.count == 0)
        {
            place.rule = if page == below { rule - base } else { 0.0 };
            place.lines.pop();
            place.words.pop();
        }
    }
    for (place, part) in flow.places.iter_mut().zip(parts) {
        if part.kind == LeafKind::Frame {
            // `\end{cuadrotexto}` es la línea que lo coloca; la primera puede cerrar otra hoja.
            let found = frames.iter().find(|(line, _)| *line == part.last);
            place.areas = found.map(|(_, area)| *area).into_iter().collect();
        }
    }
    // Los cuadros de texto los dibuja la página, con su fondo.
    let boxes: Vec<Area> = (flow.places.iter())
        .filter(|place| place.kind == "text_box")
        .flat_map(|place| place.areas.clone())
        .collect();
    flow.backs
        .retain(|back| !boxes.iter().any(|area| holds(area, &back.area)));
    flow
}

/// Lo que hay fuera de la caja de texto, por línea del `.tex`.
type Outside = Vec<(u32, Area)>;

/// Lo leído de SyncTeX.
struct Scan {
    /// Cajas de texto de cada hoja.
    sheets: Vec<Sheet>,
    /// Líneas directamente en ellas.
    lines: Vec<Line>,
    /// Líneas de los párrafos que van dentro de otras: las de las columnas.
    inner: Vec<Line>,
    /// Lo que ocupa cada línea del `.tex` fuera de la caja de texto.
    outside: Outside,
    backs: Vec<Back>,
}

/// Caja abierta antes del texto de la hoja, donde LaTeX dibuja el fondo.
struct Ground {
    area: Area,
    ruled: bool,
    found: Vec<Back>,
}

fn sized(area: &Area) -> bool {
    area.right - area.left > 0.5 && area.bottom - area.top > 0.5
}

/// `inner` está dentro de `outer`, con dos puntos de margen.
fn holds(outer: &Area, inner: &Area) -> bool {
    outer.page == inner.page
        && outer.left - 2.0 < inner.left
        && outer.top - 2.0 < inner.top
        && outer.right + 2.0 > inner.right
        && outer.bottom + 2.0 > inner.bottom
}

/// Línea que se está leyendo.
struct Open {
    /// Profundidad de su caja.
    at: usize,
    line: Line,
    counters: [Counter; 2],
    votes: Vec<(Option<u32>, u32)>,
    /// Lleva columnas: no es texto.
    columns: bool,
}

impl Open {
    fn new(at: usize, page: u32, found: &Record) -> Self {
        Self {
            at,
            line: Line {
                page,
                left: found.x,
                top: found.y - found.height,
                base: found.y,
                right: found.x + found.width,
                bottom: found.y + found.depth,
                source: found.main.then_some(found.line),
                closes: found.main.then_some(found.line),
                ended: false,
                earliest: None,
                starts: false,
                words: Words::default(),
                inside: Words::default(),
                odd: false,
                indent: 0.0,
                ruled: false,
            },
            counters: [Counter::new(found.x), Counter::inside(found.x)],
            votes: Vec::new(),
            columns: false,
        }
    }

    /// Tiene en cuenta un registro de dentro de la línea, a profundidad `depth`.
    fn feed(&mut self, kind: u8, found: &Record, depth: usize, font: f32) {
        let line = &mut self.line;
        // Solo cuenta lo que está directamente en la línea, no dentro de otras cajas.
        let level = depth - usize::from(matches!(kind, b'[' | b'('));
        if level == self.at {
            self.columns |= kind == b'[';
            // Sin sitio que rellenar se escribe como un ajuste, con la línea del cierre.
            line.ended = kind == b'g' || (kind == b'k' && line.closes == Some(found.line));
            // `\rule` llega suelto o en una caja a su medida.
            line.ruled |= matches!(kind, b'r' | b'(')
                && found.width > 0.8 * (line.right - line.left)
                && (0.01..2.0).contains(&(found.height + found.depth));
            if !matches!(kind, b'x' | b'r') && self.counters[0].letters == 0 {
                // El texto empieza donde acaban la sangría y la etiqueta.
                line.indent = found.x
                    + if kind == b'(' || kind == b'h' {
                        found.width
                    } else {
                        0.0
                    }
                    - line.left;
            }
            for counter in &mut self.counters {
                counter.letters += u32::from(kind == b'x');
                let far = found.x - counter.end > 0.15 * font;
                match kind {
                    b'$' => counter.math = !counter.math,
                    b'x' => counter.ink(found.x),
                    b'(' | b'[' if found.width > 0.0 => counter.ink(found.x + found.width),
                    b'h' if counter.letters == 0 => {
                        let start = found.x + found.width;
                        (counter.end, counter.word) = (start, start);
                        (counter.count, counter.space) = (0, None);
                    }
                    // Los ajustes entre letras son mucho menores que un espacio.
                    b'k' | b'g' if !counter.math && far => counter.space = Some(found.x),
                    _ => {}
                }
            }
        }
        if kind == b'r' {
            return; // Las reglas llevan la línea en que se cerró la hoja.
        }
        if self.votes.is_empty() {
            line.starts = matches!(kind, b'h' | b'(');
        }
        // Los bordes de un párrafo llevan líneas vecinas: decide la mayoría.
        let source = found.main.then_some(found.line);
        match self.votes.iter_mut().find(|(voted, _)| *voted == source) {
            Some((_, count)) => *count += 1,
            None => self.votes.push((source, 1)),
        }
    }

    /// La línea acabada; `None` si es una caja vacía, un ajuste de espacio.
    fn finish(self) -> Option<Line> {
        let mut line = self.line;
        // Con empate gana la primera, que es la más cercana al principio.
        if let Some((source, _)) = self.votes.iter().rev().max_by_key(|(_, count)| *count) {
            line.source = *source;
        }
        line.earliest = self.votes.iter().filter_map(|(line, _)| *line).min();
        line.words = self.counters[0].words();
        line.inside = self.counters[1].words();
        line.odd = self.counters[0].math;
        (line.bottom - line.top > 0.01).then_some(line)
    }
}

fn scan(metrics: &Metrics, synctex: &str) -> Scan {
    let mut outside: Outside = Vec::new();
    // Ya se encontró la caja de texto de la hoja: un cuadro puede medir lo mismo.
    let mut seen = false;
    let mut sheets: Vec<Sheet> = Vec::new();
    let mut lines = Vec::new();
    let mut inner = Vec::new();
    let mut backs: Vec<Back> = Vec::new();
    let mut ground: Vec<Ground> = Vec::new();
    let mut depth = 0usize;
    // Profundidad de la caja de texto de la hoja, y línea abierta en ella.
    let mut body: Option<usize> = None;
    let mut open: Option<Open> = None;
    // Cajas abiertas dentro de esa línea, y las que son líneas de un párrafo.
    let mut boxes: Vec<u8> = Vec::new();
    let mut nested: Vec<Open> = Vec::new();
    let content = synctex
        .split_once("\nContent:")
        .map_or("", |(_, rest)| rest);
    for text in content.lines() {
        let Some(kind) = text.bytes().next().filter(u8::is_ascii) else {
            continue;
        };
        let rest = &text[1..];
        match kind {
            b'{' => {
                let previous = sheets.last().copied();
                sheets.push(previous.unwrap_or(Sheet {
                    left: 0.0,
                    top: 0.0,
                    bottom: 0.0,
                }));
                (depth, body, open, seen) = (0, None, None, false);
                boxes.clear();
                nested.clear();
                ground.clear();
                continue;
            }
            b']' | b')' => {
                boxes.pop();
                if let Some(mut done) = ground.pop() {
                    // Una caja con medidas y sin filetes es una imagen: se toma entera.
                    if !done.ruled && sized(&done.area) {
                        done.found = vec![Back {
                            area: done.area,
                            solid: false,
                        }];
                    }
                    if let Some(parent) = ground.last_mut() {
                        parent.ruled |= done.ruled;
                        parent.found.extend(done.found);
                    }
                }
                if let Some(line) = nested.pop_if(|line| line.at == depth)
                    && !line.columns
                {
                    inner.extend(line.finish());
                }
                if let Some(line) = open.take_if(|line| line.at == depth) {
                    lines.extend(line.finish());
                }
                if body == Some(depth) {
                    body = None;
                }
                depth = depth.saturating_sub(1);
                continue;
            }
            b'[' | b'(' => depth += 1,
            b'h' | b'v' | b'x' | b'k' | b'g' | b'$' | b'r' => {}
            _ => continue,
        }
        let Some(found) = record(rest) else { continue };
        let page = sheets.len().saturating_sub(1) as u32;
        if let Some(line) = &mut open {
            line.feed(kind, &found, depth, metrics.font);
            if let Some(line) = nested.last_mut() {
                line.feed(kind, &found, depth, metrics.font);
            }
            if matches!(kind, b'[' | b'(') {
                // Las líneas de un párrafo son las cajas que van directamente en una vertical.
                if kind == b'(' && boxes.last() == Some(&b'[') {
                    nested.push(Open::new(depth, page, &found));
                }
                boxes.push(kind);
            }
            continue;
        }
        let (top, bottom) = (found.y - found.height, found.y + found.depth);
        let area = Area {
            page,
            left: found.x,
            top,
            right: found.x + found.width,
            bottom,
        };
        if body.is_none() && !seen {
            if matches!(kind, b'[' | b'(') {
                ground.push(Ground {
                    area,
                    ruled: false,
                    found: Vec::new(),
                });
            } else if let (b'r', Some(open), true) = (kind, ground.last_mut(), sized(&area)) {
                open.ruled = true;
                // En horizontal, la regla se anota donde acaba.
                let area = if area.left - found.width > open.area.left - 1.0 {
                    Area {
                        left: area.left - found.width,
                        right: area.left,
                        ..area
                    }
                } else {
                    area
                };
                open.found.push(Back { area, solid: true });
            }
        }
        if body.is_none() {
            if kind == b'['
                && !seen
                && (bottom - top - metrics.height).abs() < 1.5
                && found.width > metrics.width - 1.0
            {
                body = Some(depth);
                seen = true;
                if let Some(sheet) = sheets.last_mut() {
                    *sheet = Sheet {
                        left: found.x,
                        top,
                        bottom,
                    };
                }
                // Lo que solo toca los márgenes (la cabecera) ya se ve con ellos.
                backs.extend(ground.drain(..).flat_map(|open| open.found).filter(
                    |Back { area, .. }| area.bottom > top + 1.0 && area.top < bottom - 1.0,
                ));
            } else if found.main && matches!(kind, b'[' | b'(') && sized(&area) {
                match outside.iter_mut().find(|(line, _)| *line == found.line) {
                    Some((_, old)) if old.page == area.page => *old = join(*old, area),
                    Some(_) => {}
                    None => outside.push((found.line, area)),
                }
            }
        } else if kind == b'(' {
            open = Some(Open::new(depth, page, &found));
        }
    }
    settle_formulas(&mut lines);
    settle_formulas(&mut inner);
    Scan {
        sheets,
        lines,
        inner,
        outside,
        backs,
    }
}

fn join(a: Area, b: Area) -> Area {
    Area {
        page: a.page,
        left: a.left.min(b.left),
        top: a.top.min(b.top),
        right: a.right.max(b.right),
        bottom: a.bottom.max(b.bottom),
    }
}

/// TeX descarta la apertura de una fórmula que cae al empezar la línea: solo queda su cierre.
/// Si en cambio la fórmula se parte, la línea siguiente también queda descuadrada.
fn settle_formulas(lines: &mut [Line]) {
    let mut split = false;
    for i in 0..lines.len() {
        let next = lines.get(i + 1).is_some_and(|line| line.odd);
        let line = &mut lines[i];
        let starts_inside = split || (line.odd && !next);
        if starts_inside {
            line.words = line.inside;
        }
        split = line.odd != starts_inside;
    }
}

/// Reparte las líneas impresas entre las partes del documento.
/// `inside`: las de las columnas, donde no hay notas al pie y se vuelve a empezar arriba.
fn assign(flow: &mut Flow, lines: &[Line], parts: &[Part], inside: bool) {
    // Lo protegido y las filas de columnas ocupan un área; no se siguen línea a línea.
    let text = |part: &Part| !matches!(part.kind, LeafKind::Raw | LeafKind::Box | LeafKind::Frame);
    // Un cuadro no está en el texto: lo que se imprime en sus líneas es del párrafo anterior.
    let contains = |part: &Part, line: u32| {
        part.kind != LeafKind::Frame && (part.first..=part.last).contains(&line)
    };
    let mut current: Option<usize> = None;
    let mut closes: Option<u32> = None;
    let mut ended = false;
    let mut notes: Option<u32> = None; // hoja en la que ya empezaron las notas al pie
    for line in lines {
        if notes != Some(line.page) {
            notes = None;
        }
        let next = current.map_or(0, |at| at + 1);
        // La primera línea de un párrafo lleva también el número de donde acaba, que puede ser
        // ya de otra parte: si la menor es de una que viene después, empieza ahí.
        let same = line.closes.is_some()
            && line.closes == closes
            && current.is_none_or(|at| {
                // Un título justo debajo cierra en la misma línea que el párrafo.
                let later = |source| parts[next..].iter().any(|part| contains(part, source));
                !ended
                    || flow.places[at].lines.len() <= parts[at].breaks
                    || !line.source.is_some_and(later)
            });
        (closes, ended) = (line.closes, line.ended);
        let begins = line.earliest.filter(|early| {
            !same
                && current.is_some_and(|at| *early > parts[at].last)
                && parts.iter().any(|part| contains(part, *early))
        });
        let from = begins.or(line.source);
        // Última línea de una sola palabra: solo conserva la línea donde acaba el párrafo.
        let owned = |floating: bool| {
            from.is_some_and(|source| {
                parts
                    .iter()
                    .any(|part| (part.floating || !floating) && contains(part, source))
            })
        };
        let continues = current.filter(|at| {
            !line.starts
                && begins.is_none()
                && parts[*at].kind == LeafKind::Paragraph
                && from.is_some_and(|source| source > parts[*at].last)
                && !owned(true)
                && flow.places[*at].lines.last().is_some_and(|(page, base)| {
                    if same {
                        true
                    } else if line.page == *page {
                        line.base - base < 1.3 * flow.metrics.line
                    } else {
                        // Al cambiar de hoja no hay distancia que comparar.
                        line.page == page + 1 && !owned(false)
                    }
                })
        });
        let target = match from {
            Some(_) if continues.is_some() => continues,
            Some(source) => {
                let float = parts
                    .iter()
                    .position(|part| part.floating && contains(part, source));
                float
                    .or_else(|| current.filter(|at| contains(&parts[*at], source)))
                    .or_else(|| {
                        (next..parts.len())
                            .take_while(|at| parts[*at].first <= source)
                            .find(|at| contains(&parts[*at], source))
                    })
            }
            // Índice, bibliografía o capítulo aparte: del bloque protegido en curso.
            None => current.filter(|at| !text(&parts[*at])).or_else(|| {
                (next..parts.len())
                    .take_while(|at| !text(&parts[*at]))
                    .find(|at| !parts[*at].floating)
            }),
        };
        if let Some(at) = target.filter(|at| parts[*at].floating) {
            add_area(flow, at, line, inside);
            continue;
        }
        if notes.is_some() {
            continue;
        }
        let previous = target.and_then(|at| flow.places[at].lines.last());
        let separated = target.is_some_and(|at| parts[at].kind == LeafKind::Paragraph)
            && previous.is_some_and(|(page, base)| {
                *page == line.page && line.base - base > 1.8 * flow.metrics.line
            });
        let behind =
            from.is_some_and(|source| parts[..next].iter().any(|part| contains(part, source)));
        let Some(at) = target.filter(|_| !separated) else {
            if !inside && (separated || behind) {
                notes = Some(line.page);
                let sheet = &mut flow.sheets[line.page as usize];
                sheet.bottom = sheet.bottom.min(line.top - 3.0);
            }
            continue;
        };
        current = Some(at);
        let place = &mut flow.places[at];
        if place.lines.is_empty() {
            place.indent = line.indent.max(0.0);
            place.left = line.left;
        }
        place.lines.push((line.page, line.base));
        place.words.push(if line.ruled {
            Words::default()
        } else {
            line.words
        });
        if !text(&parts[at]) {
            add_area(flow, at, line, inside);
        }
    }
    // Dos partes en la misma línea del .tex son indistinguibles para SyncTeX.
    for at in 1..parts.len() {
        if parts[at].first <= parts[at - 1].last {
            for at in [at - 1, at] {
                flow.places[at].lines.clear();
                flow.places[at].areas.clear();
            }
        }
    }
}

fn add_area(flow: &mut Flow, at: usize, line: &Line, inside: bool) {
    let sheet = flow.sheets[line.page as usize];
    // En una columna, la línea ya dice qué ancho tiene.
    let (left, right) = if inside {
        (line.left, line.right)
    } else {
        (
            line.left.min(sheet.left),
            line.right.max(sheet.left + flow.metrics.width),
        )
    };
    let full = Area {
        page: line.page,
        left,
        top: line.top,
        right,
        bottom: line.bottom,
    };
    let areas = &mut flow.places[at].areas;
    match areas.last_mut() {
        Some(area) if area.page == line.page => {
            area.left = area.left.min(full.left);
            area.top = area.top.min(full.top);
            area.right = area.right.max(full.right);
            area.bottom = area.bottom.max(full.bottom);
        }
        _ => areas.push(full),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOG: &str = "OL:width 360.0pt\nOL:height 100.0pt\nOL:column 360.0pt\n\
        OL:indent 17.0pt\nOL:skip 0.0pt plus 1.0pt\nOL:line 13.6pt\nOL:font 10.95pt\n";

    fn sp(points: f32) -> i64 {
        f64::from(points * 65536.0) as i64
    }

    /// Línea impresa con base en `y`, nacida en la línea `source` del archivo `tag`.
    fn printed(tag: u32, source: u32, y: f32) -> String {
        format!(
            "({tag},99:{},{}:{},{},0\nh{tag},{source}:{},0:{},0,0\nx{tag},{source}:{},0\n)\n",
            sp(118.0),
            sp(y),
            sp(360.0),
            sp(8.0),
            sp(118.0),
            sp(17.0),
            sp(200.0),
        )
    }

    fn page(lines: &[String]) -> String {
        let body = format!(
            "[1,99:{},{}:{},{},0\n",
            sp(118.0),
            sp(200.0),
            sp(360.0),
            sp(100.0)
        );
        // Cabecera y pie quedan fuera de la caja de texto.
        format!(
            "{{1\n[1,99:0,0:0,0,0\n{}{body}{}]\n]\n}}1\n",
            printed(1, 4, 50.0),
            lines.concat()
        )
    }

    #[test]
    fn el_fondo_de_la_hoja_son_bandas_e_imagenes() {
        let boxed = |x: f32, base: f32, width: f32, height: f32, inside: &str| {
            let place = format!("{},{}:{},{},0", sp(x), sp(base), sp(width), sp(height));
            format!("(1,9:{place}\n{inside})\n")
        };
        let band = |base: f32| {
            let place = format!("{},{}:{},{},0", sp(600.0), sp(base), sp(600.0), sp(40.0));
            boxed(0.0, base, 600.0, 40.0, &format!("r1,9:{place}\n"))
        };
        let photo = |x: f32| {
            boxed(
                x,
                180.0,
                0.0,
                60.0,
                &boxed(x, 180.0, 60.0, 60.0, "k1,9:0,0:0\n"),
            )
        };
        // La primera banda queda en el margen; la segunda foto tiene texto encima.
        let ground = boxed(
            0.0,
            0.0,
            0.0,
            0.0,
            &[band(60.0), band(140.0), photo(500.0), photo(130.0)].concat(),
        );
        let sheet =
            page(&[printed(1, 3, 150.0)]).replacen("0:0,0,0\n", &format!("0:0,0,0\n{ground}"), 1);
        let document =
            Document::parse("\\documentclass{article}\n\\begin{document}\nUno.\n\\end{document}\n")
                .expect("documento");
        let synctex = format!("Input:1:main.tex\nContent:\n{sheet}");
        let flow = compose(
            Metrics::read(LOG).expect("medidas"),
            &synctex,
            &parts(&document),
        );
        let found: Vec<_> = (flow.backs.iter())
            .map(|Back { area, solid }| (area.left.round(), area.top.round(), *solid))
            .collect();
        assert_eq!(found, [(0.0, 100.0, true), (500.0, 120.0, false)]);
    }

    #[test]
    fn coloca_parrafos_notas_e_indice() {
        let source = "\\documentclass{article}\n\\begin{document}\n\\tableofcontents\n\n\
            Uno.\n\nDos.\n\n\\begin{figure}\nx\n\\end{figure}\n\nTres.\n\\end{document}\n";
        let document = Document::parse(source).expect("documento");
        let synctex = format!(
            "Input:1:main.tex\nContent:\n{}{}",
            page(&[
                printed(1, 10, 110.0), // figura llevada arriba
                printed(13, 1, 120.0), // línea del índice
                printed(1, 5, 133.0),
                printed(1, 7, 146.6),
                printed(1, 5, 190.0), // nota al pie de «Uno.»
            ]),
            page(&[printed(1, 7, 110.0), printed(1, 13, 123.6)]),
        );
        let metrics = Metrics::read(LOG).expect("medidas");
        assert_eq!((metrics.indent, metrics.skip), (17.0, 0.0));
        let flow = compose(metrics, &synctex, &parts(&document));
        let round = |(page, y): &(u32, f32)| (*page, y.round() as i32);
        let lines: Vec<Vec<(u32, i32)>> = flow
            .places
            .iter()
            .map(|place| place.lines.iter().map(round).collect())
            .collect();
        assert_eq!(
            lines,
            [
                vec![(0, 120)],
                vec![(0, 133)],
                vec![(0, 147), (1, 110)],
                vec![],
                vec![(1, 124)],
            ]
        );
        assert_eq!(flow.places[1].indent.round(), 17.0);
        assert_eq!(flow.places[3].areas[0].page, 0);
        assert_eq!(flow.sheets[0].bottom.round(), 179.0);
        assert_eq!(flow.sheets[1].bottom.round(), 200.0);
    }

    #[test]
    fn los_cuadros_de_texto_se_situan_en_su_hoja() {
        let source = "\\begin{document}\nUno.\n\n\\begin{cuadrotexto}(2cm,3cm){6cm}{4cm}\n\
            Dentro.\n\\end{cuadrotexto}\n\nDos.\n\\end{document}";
        let document = Document::parse(source).expect("documento");
        // Fuera de la caja de texto, tras ella, y tan alto como ella.
        let frame = format!(
            "(1,6:{},{}:{},{},0\n(1,5:{},{}:{},{},0\n)\n)\n]\n}}2\n",
            sp(57.0),
            sp(150.0),
            sp(370.0),
            sp(100.0),
            sp(60.0),
            sp(140.0),
            sp(100.0),
            sp(8.0),
        );
        let second = page(&[printed(1, 8, 110.0)]);
        let second = second.strip_suffix("]\n}1\n").expect("fin de hoja");
        let synctex = format!(
            "\nContent:\n{}{second}{frame}",
            page(&[printed(1, 2, 110.0)])
        );
        let metrics = Metrics::read(LOG).expect("medidas");
        let flow = compose(metrics, &synctex, &parts(&document));
        let lines: Vec<usize> = flow.places.iter().map(|place| place.lines.len()).collect();
        assert_eq!(lines, [1, 0, 1]);
        let area = flow.places[1].areas[0];
        assert_eq!(
            (area.page, area.left.round(), area.top.round()),
            (1, 57.0, 50.0)
        );
        assert_eq!(flow.sheets[1].left.round(), 118.0);
    }

    #[test]
    fn las_lineas_de_una_columna_son_de_su_parrafo() {
        let source = "\\begin{document}\n\\noindent\\begin{minipage}[t]{5cm}\n\\vspace{0pt}\n\
            \\hspace*{1cm}\\begin{minipage}[t]{4cm}\n\\section*{A}\nUno.\n\nDos.\n\
            \\end{minipage}\\end{minipage}\n\nFuera.\n\\end{document}";
        let document = Document::parse(source).expect("documento");
        let kinds: Vec<_> = document
            .leaves()
            .iter()
            .filter(|leaf| !leaf.blank)
            .map(|leaf| (leaf.kind, leaf.inside))
            .collect();
        assert_eq!(
            kinds,
            [
                (LeafKind::Box, false),
                (LeafKind::Heading, true),
                (LeafKind::Paragraph, true),
                (LeafKind::Paragraph, true),
                (LeafKind::Paragraph, false),
            ]
        );
        // La fila es una línea con una caja vertical; dentro, otra línea con otra caja.
        let rule = format!(
            "(1,5:{},{}:{},{},0\nr1,9:{},{}:{},{},0\n)\n",
            sp(146.0),
            sp(140.0),
            sp(100.0),
            sp(1.0),
            sp(146.0),
            sp(140.0),
            sp(100.0),
            sp(1.0),
        );
        let row = format!(
            "(1,2:{x},{y}:{w},{h},0\n[1,2:{x},{y}:{w},{h},0\n(1,4:{x},{y}:{w},{h},0\n\
            [1,4:{x},{y}:{w},{h},0\n{}{rule}{}{}]\n)\n]\n)\n",
            printed(1, 5, 130.0),
            printed(1, 6, 150.0),
            printed(1, 8, 162.0),
            x = sp(118.0),
            y = sp(170.0),
            w = sp(140.0),
            h = sp(50.0),
        );
        let synctex = format!("\nContent:\n{}", page(&[row, printed(1, 11, 190.0)]));
        let metrics = Metrics::read(LOG).expect("medidas");
        let flow = compose(metrics, &synctex, &parts(&document));
        let lines: Vec<(&str, Vec<i32>)> = flow
            .places
            .iter()
            .filter(|place| place.kind != "raw")
            .map(|place| {
                (
                    place.kind,
                    place.lines.iter().map(|(_, y)| y.round() as i32).collect(),
                )
            })
            .collect();
        assert_eq!(
            lines,
            [
                ("box", vec![]),
                ("heading", vec![130]),
                ("paragraph", vec![150]),
                ("paragraph", vec![162]),
                ("paragraph", vec![190]),
            ]
        );
        let heading = flow.places.iter().find(|place| place.kind == "heading");
        assert_eq!(heading.map(|place| place.rule.round()), Some(10.0));
    }

    #[test]
    fn dos_partes_en_una_linea_no_se_adivinan() {
        let document = Document::parse("\\begin{document}\n\\section{A} Texto.\n\\end{document}")
            .expect("documento");
        let metrics = Metrics::read(LOG).expect("medidas");
        let synctex = format!("\nContent:\n{}", page(&[printed(1, 2, 120.0)]));
        let flow = compose(metrics, &synctex, &parts(&document));
        assert!(flow.places.iter().all(|place| place.lines.is_empty()));
    }

    #[test]
    fn un_parrafo_pegado_a_una_lista_no_es_su_final() {
        let source = "\\begin{document}\nUno.\n\n\\noindent Dos\nsigue.\n\nTres.\n\\end{document}";
        let document = Document::parse(source).expect("documento");
        // La línea de «Dos» lleva más veces el número de donde acaba el párrafo.
        let (x, y, w) = (sp(118.0), sp(142.0), sp(361.0));
        let second = format!(
            "(1,7:{x},{y}:{w},{},0\nx1,7:{x},{y}\nx1,4:{x},{y}\nx1,7:{x},{y}\n)\n",
            sp(7.0)
        );
        let synctex = format!(
            "\nContent:\n{}",
            page(&[printed(1, 2, 130.0), second, printed(1, 7, 166.0)])
        );
        let metrics = Metrics::read(LOG).expect("medidas");
        let flow = compose(metrics, &synctex, &parts(&document));
        let counts: Vec<usize> = flow.places.iter().map(|place| place.lines.len()).collect();
        assert_eq!(counts, [1, 1, 1]);
    }

    #[test]
    fn cuenta_palabras_con_formulas_a_comienzo_de_linea() {
        let line = |odd| Line {
            page: 0,
            left: 0.0,
            top: 0.0,
            base: 0.0,
            right: 0.0,
            bottom: 0.0,
            source: None,
            closes: None,
            ended: false,
            earliest: None,
            starts: false,
            words: Words {
                count: 1,
                last: 0.0,
            },
            inside: Words {
                count: 2,
                last: 0.0,
            },
            odd,
            ruled: false,
            indent: 0.0,
        };
        let counts = |odd: &[bool]| {
            let mut lines: Vec<Line> = odd.iter().map(|odd| line(*odd)).collect();
            settle_formulas(&mut lines);
            lines
                .iter()
                .map(|line| line.words.count)
                .collect::<Vec<_>>()
        };
        assert_eq!(counts(&[false, true, false]), [1, 2, 1]);
        // Partida entre la segunda y la tercera.
        assert_eq!(counts(&[false, true, true, false]), [1, 1, 2, 1]);
        // La tercera cierra una fórmula y abre otra que sigue en la cuarta.
        assert_eq!(counts(&[true, true, false]), [1, 2, 1]);
    }
}
