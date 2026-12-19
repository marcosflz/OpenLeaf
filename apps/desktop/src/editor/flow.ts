// Coloca cada párrafo donde lo pone LaTeX. Las posiciones llegan con cada compilación
// (`src-tauri/src/flow.rs`); entre una y otra, la página fluye como un editor normal.
import type { Node } from "prosemirror-model";
import { type EditorState, Plugin, PluginKey, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import type { Area, Flow, Place } from "../api";
import { pageUrl } from "../api";
import { breaksOf, type Cuts, type Measure } from "./lines";
import { points, PX } from "./sizes";

/** Píxeles CSS por punto TeX. */
export { PX };
/** Separación entre hojas, igual en la vista de impresión. */
export const SHEET_GAP = 18;

/** Recorte del PDF que se enseña en lugar del LaTeX. */
export interface Picture {
  latex: string;
  /** Los documentos con fotos no invierten sus colores en la página oscura. */
  photo: boolean;
  parts: { url: string; left: number; top: number; width: number; height: number }[];
}

/** Ajuste de un nodo; `pos` es la posición anterior al nodo. */
interface Mark {
  pos: number;
  margin?: number;
  /** Con este margen empieza una hoja. */
  opens?: boolean;
  indent?: number;
  spacing?: number;
  /** Alto de línea propio: párrafos con otro tamaño de letra. */
  line?: number;
  height?: number;
  /** Alto mínimo: filas de columnas, que crecen si se escribe en ellas. */
  minHeight?: number;
  /** Altura absoluta: figuras que LaTeX lleva a otro sitio. */
  top?: number;
  silent?: boolean;
  /** Solo cuadros de texto: su hoja. El sitio exacto lo dicen sus medidas. */
  corner?: Corner;
  picture?: Picture;
  /** Alto con el que el párrafo se puede dejar sin pintar cuando queda lejos (`showNear`). */
  far?: number;
}

/** Esquina superior izquierda de una hoja, en píxeles sin zoom desde el comienzo del texto. */
export interface Corner {
  sheet: number;
  left: number;
  top: number;
}

/** Salto de hoja dentro de un párrafo. */
interface Gap {
  pos: number;
  height: number;
}

/** Líneas de un párrafo cortadas como en el PDF. */
interface Lines {
  /** Comienzo y fin del texto. */
  pos: number;
  end: number;
  breaks: { pos: number; hyphen: boolean }[];
  squeeze: number;
  /** Nadie lo ha editado desde la última compilación. */
  whole: boolean;
}

interface FlowState {
  marks: Mark[];
  lines: Lines[];
  gaps: Gap[];
  /** Altura del texto tras colocarlo, en píxeles sin zoom. */
  height: number;
  set: DecorationSet;
}

/** Clase de la página cuando no sigue las hojas del PDF. */
export const LOOSE = "loose";

const key = new PluginKey<FlowState>("flow");
const EMPTY: FlowState = { marks: [], lines: [], gaps: [], height: 0, set: DecorationSet.empty };

export interface Sheets {
  flow: Flow;
  /** Márgenes estimados del documento, para las hojas sin texto que medir. */
  layout: { left: number; top: number };
  generation: number;
  /** Alto de cada hoja en píxeles CSS. */
  heights: number[];
  /** Escala a la que se dibujan los recortes. */
  scale: number;
}

/**
 * Zona de texto de cada hoja. Una hoja sin nada impreso (un documento en blanco) no la trae en
 * SyncTeX: se usan los márgenes estimados y el alto de texto de la clase.
 */
export function textAreas(flow: Flow, layout: { left: number; top: number }): Flow["sheets"] {
  return flow.sheets.map((sheet) =>
    sheet.bottom > sheet.top ? sheet : { left: layout.left, top: layout.top, bottom: layout.top + flow.metrics.height },
  );
}

/** Posición vertical de cada hoja respecto a la primera. */
export function sheetTops(heights: number[]): number[] {
  let top = 0;
  return heights.map((height) => {
    const here = top;
    top += height + SHEET_GAP;
    return here;
  });
}

export interface Leaf {
  kind: Place["kind"] | "empty";
  pos: number;
  node: Node;
  /** Nodo más externo que empieza en esta hoja: recibe el margen superior. */
  unit: number;
}

/** Párrafo que no deja rastro en el LaTeX. Un espacio duro sí cuenta. */
export function isBlank(node: Node): boolean {
  let blank = node.type.name === "paragraph";
  node.forEach((child) => {
    if (!child.isText || /\S|\u00a0/.test(child.text!)) blank = false;
  });
  return blank;
}

/** Párrafos vacíos que se escriben como línea en blanco: los de primer nivel con texto detrás. */
export function blankLines(doc: Node): Set<number> {
  let last = -1;
  doc.forEach((node, _, index) => {
    if (!isBlank(node)) last = index;
  });
  const out = new Set<number>();
  doc.forEach((node, pos, index) => {
    if (index < last && isBlank(node)) out.add(pos);
  });
  return out;
}

/** Mismo recorrido que `Document::leaves`, más los párrafos vacíos que no se imprimen. */
export function leaves(doc: Node): Leaf[] {
  const out: Leaf[] = [];
  const printed = blankLines(doc);
  const visit = (node: Node, pos: number, unit: number) => {
    const push = (kind: Leaf["kind"]) => out.push({ kind, pos, node, unit });
    if (node.type.name === "title_block") push("title");
    else if (node.type.name === "raw_block") push("raw");
    // Las columnas se colocan enteras, como en `Document::leaves`.
    else if (node.type.name === "columns") push("box");
    else if (node.type.name === "text_box") push("text_box");
    else if (node.isTextblock) {
      push(isBlank(node) && !printed.has(pos) ? "empty" : (node.type.name as Leaf["kind"]));
    } else {
      node.forEach((child, offset, index) => {
        const at = pos + 1 + offset;
        visit(child, at, index === 0 ? unit : at);
      });
    }
  };
  doc.forEach((node, pos) => visit(node, pos, pos));
  return out;
}

function gapWidget(height: number): HTMLElement {
  const dom = document.createElement("span");
  dom.className = "sheet-gap";
  dom.style.height = `${height}px`;
  return dom;
}

function breakWidget(hyphen: boolean): HTMLElement {
  const dom = document.createElement("span");
  if (hyphen) dom.textContent = "-";
  dom.append(document.createElement("wbr"));
  return dom;
}

type Parts = Pick<FlowState, "marks" | "lines" | "gaps">;

function decorations(doc: Node, { marks, lines, gaps }: Parts): Decoration[] {
  const px = (value: number) => `${Math.round(value * 1e4) / 1e4}px`;
  const out = marks.flatMap((mark) => {
    const node = doc.nodeAt(mark.pos);
    if (!node?.isBlock) return [];
    if (mark.corner) {
      return [Decoration.node(mark.pos, mark.pos + node.nodeSize, {}, { corner: mark.corner })];
    }
    const style = [
      mark.margin !== undefined && `margin-top:${px(mark.margin)}`,
      mark.indent !== undefined && `text-indent:${px(mark.indent)}`,
      mark.spacing && `word-spacing:${mark.spacing}em`,
      mark.line !== undefined && `line-height:${px(mark.line)}`,
      mark.height !== undefined && `height:${px(mark.height)}`,
      mark.minHeight !== undefined && `min-height:${px(mark.minHeight)}`,
      mark.top !== undefined && `position:absolute;left:0;right:0;margin:0;top:${px(mark.top)}`,
      mark.far !== undefined && `contain-intrinsic-block-size:auto ${px(mark.far)}`,
    ];
    const attrs: Record<string, string> = { style: style.filter(Boolean).join(";") };
    if (mark.silent) attrs.class = "silent";
    if (mark.far !== undefined) attrs.class = "far";
    return [Decoration.node(mark.pos, mark.pos + node.nodeSize, attrs, { picture: mark.picture })];
  });
  for (const { pos, end, breaks, squeeze, whole } of lines) {
    if (!breaks.length) continue;
    const last = breaks[breaks.length - 1].pos;
    const before = breaks[breaks.length - 2]?.pos ?? pos;
    const tight = whole ? before : last;
    if (tight > pos) out.push(Decoration.inline(pos, tight, { class: "set tight" }));
    if (whole) {
      const style = `word-spacing:${squeeze.toFixed(3)}px`;
      out.push(Decoration.inline(before, last, { class: "set", style }));
      out.push(Decoration.inline(last, end, { class: "set" }));
    }
    for (const { pos: at, hyphen } of breaks) {
      const spec = { key: `line${hyphen}`, side: -1, marks: [] };
      out.push(Decoration.widget(at, () => breakWidget(hyphen), spec));
    }
  }
  for (const { pos, height } of gaps) {
    out.push(
      Decoration.widget(pos, () => gapWidget(height), { key: `gap${px(height)}`, side: -1 }),
    );
  }
  return out;
}

/** Rehace solo lo que hay entre `from` y `to`: todo el documento sería lento al escribir. */
function refresh(set: DecorationSet, doc: Node, parts: Parts, from: number, to: number) {
  const inside = ({ pos }: { pos: number }) => pos >= from && pos < to;
  const old = set.find(from, to).filter((item) => item.from >= from && item.to <= to);
  return set.remove(old).add(
    doc,
    decorations(doc, {
      marks: parts.marks.filter(inside),
      lines: parts.lines.filter(inside),
      gaps: parts.gaps.filter(inside),
    }),
  );
}

/** Bloques de primer nivel que abarcan un tramo. */
function around(doc: Node, from: number, to: number): [number, number] {
  const $from = doc.resolve(Math.max(0, from));
  const $to = doc.resolve(Math.min(doc.content.size, to));
  return [$from.depth ? $from.before(1) : $from.pos, $to.depth ? $to.after(1) : $to.pos];
}

/** Composición nueva, o un retoque en el bloque que contiene `at`. */
type Update = Omit<FlowState, "set"> & { at?: number };

function next(tr: Transaction, old: FlowState): FlowState {
  const update = tr.getMeta(key) as Update | undefined;
  if (update) {
    const { at, ...fresh } = update;
    const set =
      at === undefined
        ? DecorationSet.create(tr.doc, decorations(tr.doc, fresh))
        : refresh(old.set, tr.doc, fresh, ...around(tr.doc, at, at + 1));
    return { ...fresh, set };
  }
  if (!tr.docChanged) return old;
  const move = <T extends { pos: number }>(items: T[]) =>
    items.flatMap((item) => {
      const { pos, deletedAfter } = tr.mapping.mapResult(item.pos, 1);
      return deletedAfter && !tr.doc.resolve(pos).nodeAfter?.isBlock ? [] : [{ ...item, pos }];
    });
  const marks = move(old.marks);
  const gaps = old.gaps.map((gap) => ({ ...gap, pos: tr.mapping.map(gap.pos) }));
  // Desde la línea que se edita, el párrafo vuelve a fluir solo.
  const edited = tr.mapping.maps.map((map, i) => {
    let first = Infinity;
    let last = -Infinity;
    map.forEach((from, to) => {
      first = Math.min(first, from);
      last = Math.max(last, to);
    });
    const back = tr.mapping.slice(0, i).invert();
    return [back.map(first === Infinity ? 0 : first, -1), back.map(Math.max(last, 0), 1), first];
  });
  const lines = old.lines.flatMap((item) => {
    let { breaks } = item;
    let { whole } = item;
    for (const [from, to, first] of edited) {
      if (first === Infinity || from > item.end || to < item.pos) continue;
      whole = false;
      // La palabra editada puede subir a la línea anterior: también se suelta ese corte.
      breaks = breaks.filter(({ pos }) => pos < from - 1);
    }
    if (!breaks.length) return [];
    return [
      {
        ...item,
        whole,
        pos: tr.mapping.map(item.pos, -1),
        end: tr.mapping.map(item.end, 1),
        breaks: breaks.map(({ pos, hyphen }) => ({ pos: tr.mapping.map(pos), hyphen })),
      },
    ];
  });
  let from = Infinity;
  let to = 0;
  tr.mapping.maps.forEach((map, i) => {
    const rest = tr.mapping.slice(i + 1);
    map.forEach((_, __, start, end) => {
      from = Math.min(from, rest.map(start, -1));
      to = Math.max(to, rest.map(end, 1));
    });
  });
  let set = old.set.map(tr.mapping, tr.doc);
  if (from <= to) {
    set = refresh(set, tr.doc, { marks, lines, gaps }, ...around(tr.doc, from, to));
  }
  return { marks, lines, gaps, height: old.height, set };
}

/** `loose`: la página enseña otra cosa (una propuesta entera) y lo medido no le sirve. */
export const flowPlugin = (loose: (state: EditorState) => boolean = () => false): Plugin<FlowState> =>
  new Plugin<FlowState>({
    key,
    state: { init: () => EMPTY, apply: next },
    props: { decorations: (state) => (loose(state) ? null : key.getState(state)?.set) },
  });

/** Recorte del PDF asociado a un bloque protegido, si sigue vigente. */
export function pictureOf(node: Node, decorations: readonly Decoration[]): Picture | null {
  for (const decoration of decorations) {
    const picture = decoration.spec.picture as Picture | undefined;
    if (picture && picture.latex === node.attrs.latex) return picture;
  }
  return null;
}

/** El navegador mide en 1/64 de píxel: redondear igual evita sumar errores hoja tras hoja. */
export const layoutUnit = (value: number) => Math.floor(value * 64) / 64;

const ratios = new Map<string, number>();

/** Distancia del borde superior de una línea a su línea base. */
function baseline(style: CSSStyleDeclaration, lineHeight: number): number {
  const size = Number.parseFloat(style.fontSize);
  const font = `${style.fontWeight} 100px ${style.fontFamily}`;
  let ratio = ratios.get(font);
  if (ratio === undefined) {
    // Se mide con la propia maquetación: con algunas fuentes el lienzo da otras métricas.
    const line = document.createElement("div");
    line.style.cssText = `position:absolute;visibility:hidden;left:0;top:0;white-space:nowrap;font:${font};line-height:100px`;
    const mark = document.createElement("span");
    mark.style.cssText = "display:inline-block;width:0;height:0;vertical-align:baseline";
    line.append(mark, "x");
    document.body.append(line);
    // La línea CSS centra la altura de la fuente: la base queda a 50 px más este desvío.
    ratio = (mark.getBoundingClientRect().top - line.getBoundingClientRect().top - 50) / 100;
    line.remove();
    ratios.set(font, ratio);
  }
  return lineHeight / 2 + ratio * size;
}

/** Distancia entre líneas base seguidas de la misma hoja (la mediana), en píxeles. */
function pitch(lines: [number, number][], at: (line: [number, number]) => number): number | null {
  const steps: number[] = [];
  for (let i = 1; i < lines.length; i++) {
    if (lines[i][0] === lines[i - 1][0]) steps.push(at(lines[i]) - at(lines[i - 1]));
  }
  if (!steps.length) return null;
  steps.sort((a, b) => a - b);
  return steps[Math.floor(steps.length / 2)];
}

/** Mayor tamaño de letra del párrafo, en puntos. */
function largest(node: Node, body: number): number {
  let most = body;
  node.forEach((child) => {
    const size = child.marks.find((mark) => mark.type.name === "size");
    if (size) most = Math.max(most, points(size.attrs.value, body));
  });
  return most;
}

/** Párrafo de una línea con todo el texto en otro tamaño: su línea es la de ese tamaño. */
function single(node: Node, body: number): number | null {
  let value: string | null = null;
  let mixed = false;
  node.forEach((child) => {
    const size = child.marks.find((mark) => mark.type.name === "size");
    const here = size?.attrs.value ?? "";
    if (value === null) value = here;
    else if (value !== here) mixed = true;
  });
  if (!value || mixed) return null;
  return points(value, body) * 1.2 * PX;
}

/** Mide texto con la fuente de la página. */
function measureWith(fontFamily: string, size: number, body: number): Measure {
  const context = document.createElement("canvas").getContext("2d")!;
  const known = new Map<string, number>();
  return (text, marks) => {
    const has = (name: string) => marks.some((mark) => mark.type.name === name);
    const sized = marks.find((mark) => mark.type.name === "size");
    const small = (has("sub") || has("sup") ? 0.75 : 1) * (sized ? points(sized.attrs.value, body) / body : 1);
    const family = has("code") ? "LMMono" : fontFamily;
    const font = `${has("em") ? "italic" : "normal"} ${has("strong") ? 700 : 400} ${size * small}px ${family}`;
    const id = `${font}|${text}`;
    let width = known.get(id);
    if (width === undefined) {
      context.font = font;
      known.set(id, (width = context.measureText(text).width));
    }
    return width;
  };
}

/** Los párrafos que no cambian conservan sus cortes entre compilaciones. */
const cuts = new WeakMap<Node, { key: string; cuts: Cuts | null }>();

function cutsOf(node: Node, place: Place, width: number, measure: Measure, tolerance?: number): Cuts | null {
  const id = `${width}:${place.indent}:` + place.words.map(({ count, last }) => `${count}:${last.toFixed(2)}`).join();
  const known = cuts.get(node);
  if (known?.key === id) return known.cuts;
  const found = breaksOf(node, place, PX, width, measure, tolerance);
  cuts.set(node, { key: id, cuts: found });
  return found;
}

/** Espacios entre palabras que se prueban para igualar el número de líneas, en em. */
const TIGHTER = [-0.02, -0.04, -0.06, -0.08, -0.11, -0.14];
const LOOSER = [0.03, 0.06, 0.1, 0.15, 0.2, 0.28];

interface Fit {
  dom: HTMLElement;
  lines: number;
  spacing: number;
  /** Líneas que ocupa en la página. */
  count: number;
  line: number;
}

/** TeX reparte las palabras mejor que el navegador: ajusta los párrafos que no cuadran. */
function fit(view: EditorView, items: Fit[]): void {
  if (!items.length) return;
  const bench = view.dom.parentElement!.appendChild(document.createElement("div"));
  bench.className = "page-text bench";
  const clones = items.map(({ dom }) => {
    const clone = dom.cloneNode(true) as HTMLElement;
    clone.querySelectorAll(".sheet-gap").forEach((gap) => gap.remove());
    const { width, fontSize, lineHeight } = getComputedStyle(dom);
    Object.assign(clone.style, { width, fontSize, lineHeight });
    clone.style.margin = "0";
    bench.append(clone);
    return clone;
  });
  let pending = items.map((item, i) => ({ item, clone: clones[i], best: Infinity }));
  const fitted = new Map<Fit, number>();
  const tries = Math.max(TIGHTER.length, LOOSER.length);
  for (let i = -1; i < tries && pending.length; i++) {
    const options = pending.map(({ item }) =>
      i < 0 ? 0 : (item.count > item.lines ? TIGHTER : LOOSER)[i],
    );
    pending.forEach(({ clone }, n) => (clone.style.wordSpacing = `${options[n]}em`));
    const counts = pending.map(({ clone, item }) => Math.round(clone.offsetHeight / item.line));
    pending = pending.filter((entry, n) => {
      const off = Math.abs(counts[n] - entry.item.lines);
      if (i < 0) entry.item.count = counts[n];
      if (off < entry.best) {
        entry.best = off;
        entry.item.spacing = options[n];
        fitted.set(entry.item, counts[n]);
      }
      return off > 0;
    });
  }
  for (const [item, count] of fitted) item.count = count;
  bench.remove();
}

const photo = (latex: string) => latex.includes("\\includegraphics");

function picture(latex: string, areas: Area[], tops: number[], sheets: Sheets): Picture {
  const { flow, generation, scale } = sheets;
  const bleed = 1.5;
  const start = tops[areas[0].page] + areas[0].top * PX;
  return {
    latex,
    photo: photo(latex),
    parts: areas.map((area) => {
      const crop = [
        area.left - bleed,
        area.top - bleed,
        area.right + bleed,
        area.bottom + bleed,
      ].map((value) => Math.max(0, value).toFixed(1));
      const [left, top, right, bottom] = crop.map(Number);
      return {
        url: `${pageUrl(generation, area.page, scale)}/${crop.join("/")}`,
        left: (left - flow.sheets[area.page].left) * PX,
        top: tops[area.page] + top * PX - start,
        width: (right - left) * PX,
        height: (bottom - top) * PX,
      };
    }),
  };
}

/** Aplica la composición de LaTeX. `false` si no corresponde a este contenido. */
export function place(view: EditorView, sheets: Sheets): boolean {
  if (view.dom.classList.contains(LOOSE)) return true; // Se coloca al acabar la revisión.
  const { flow, heights } = sheets;
  const { doc } = view.state;
  const all = leaves(doc);
  const known = all.filter((leaf) => leaf.kind !== "empty");
  const same =
    known.length === flow.places.length &&
    known.every((leaf, i) => {
      const { kind } = flow.places[i];
      // Un párrafo con solo comandos es un bloque protegido al volver a leer el archivo.
      return leaf.kind === kind || (leaf.kind === "paragraph" && kind === "raw");
    });
  if (!same || !flow.sheets.length) return false;

  const zoom = view.dom.getBoundingClientRect().width / (flow.metrics.width * PX);
  if (!zoom) return false; // Oculta: se coloca al volver a esta vista.
  const old = key.getState(view.state)!;
  const oldSpacing = new Map(old.marks.map((mark) => [mark.pos, mark.spacing ?? 0]));
  const tops = sheetTops(heights);
  const areas = textAreas(flow, sheets.layout);
  const origin = areas[0].top * PX;
  /** Altura en la página de una línea base de LaTeX. */
  const at = ([page, y]: [number, number]) => tops[page] + y * PX - origin;
  const line = layoutUnit(flow.metrics.line * PX);
  geometries.set(view, {
    areas: areas.map((sheet, i) => [at([i, sheet.top]), at([i, sheet.bottom])]),
    corners: areas.map((sheet, i) => ({ sheet: i, left: -sheet.left * PX, top: tops[i] - origin })),
    step: heights[heights.length - 1] + SHEET_GAP,
  });
  view.dom.closest(".page")?.querySelectorAll(".sheet-back.provisional").forEach((sheet) => sheet.remove());
  const body = getComputedStyle(view.dom);
  const chapters = view.dom.closest(".chapters") !== null;
  const small = Number.parseFloat(body.getPropertyValue("--small-line"));
  const bases = new Map<number, number>();
  const baseOf = (dom: HTMLElement, lineHeight: number) => {
    if (!bases.has(lineHeight)) bases.set(lineHeight, baseline(getComputedStyle(dom), lineHeight));
    return bases.get(lineHeight)!;
  };
  const element = (pos: number) => view.nodeDOM(pos) as HTMLElement;
  const height = (dom: HTMLElement) => dom.getBoundingClientRect().height / zoom;
  const gapsIn = (leaf: Leaf) =>
    old.gaps.filter(({ pos }) => pos > leaf.pos && pos < leaf.pos + leaf.node.nodeSize);

  // Primero todas las lecturas: mezclar lectura y escritura recalcularía la página cada vez.
  let index = 0;
  const items = all.map((leaf) => {
    const place = leaf.kind === "empty" ? null : flow.places[index++];
    const dom = element(leaf.pos);
    const inside = leaf.kind === "paragraph" ? gapsIn(leaf) : [];
    const own = inside.reduce((sum, gap) => sum + gap.height, 0);
    const unit = leaf.unit === leaf.pos ? dom : element(leaf.unit);
    const abstract = !chapters && doc.resolve(leaf.pos).node(1)?.type.name === "abstract";
    return {
      leaf,
      place,
      dom,
      inside,
      /** Lo que hay antes del texto dentro de la misma unidad: el rótulo del resumen. */
      lead: unit === dom ? 0 : (dom.getBoundingClientRect().top - unit.getBoundingClientRect().top) / zoom,
      line: abstract ? small : line,
      width: dom.getBoundingClientRect().width / zoom,
      own: false,
      abstract,
      height: leaf.kind === "raw" || leaf.kind === "box" ? 0 : height(dom) - own,
    };
  });

  const size = Number.parseFloat(body.fontSize);
  const measure = measureWith(body.fontFamily, size, flow.metrics.font);
  const measureSmall = measureWith(
    body.fontFamily,
    Number.parseFloat(body.getPropertyValue("--small")),
    flow.metrics.font,
  );
  // Un párrafo con otro tamaño de letra tiene otra distancia entre líneas: la de LaTeX.
  for (const item of items) {
    if (item.leaf.kind !== "paragraph" || !item.place?.lines.length) continue;
    const own = pitch(item.place.lines, at) ?? single(item.leaf.node, flow.metrics.font);
    if (own !== null && Math.abs(own - item.line) > 0.3) {
      item.line = layoutUnit(own);
      item.own = true;
    }
  }
  const exact = new Map<number, Cuts & { end: number }>();
  const misfits: (Fit & { pos: number })[] = [];
  const spacing = new Map<number, number>();
  for (const item of items) {
    const { leaf, place } = item;
    if (leaf.kind !== "paragraph" || !place?.lines.length) continue;
    // TeX Gyre tiene los anchos de Times y Helvetica, pero no siempre su interletraje.
    const exactFont = /\bLM/.test(body.fontFamily);
    const biggest = largest(leaf.node, flow.metrics.font) / flow.metrics.font;
    const tolerance = (exactFont ? 0.7 : 1.6) * Math.max(1, biggest);
    const found = cutsOf(leaf.node, place, item.width, item.abstract ? measureSmall : measure, tolerance);
    if (found) {
      exact.set(leaf.pos, { ...found, end: leaf.pos + 1 + leaf.node.content.size });
      continue;
    }
    const count = Math.round(item.height / item.line);
    const current = oldSpacing.get(leaf.pos) ?? 0;
    if (count === place.lines.length) spacing.set(leaf.pos, current);
    else misfits.push({ pos: leaf.pos, dom: item.dom, lines: place.lines.length, spacing: 0, count, line: item.line });
  }
  fit(view, misfits);
  for (const misfit of misfits) spacing.set(misfit.pos, misfit.spacing);
  const refitted = new Map(misfits.map((item) => [item.pos, item.count * item.line]));

  const marks = new Map<number, Mark>();
  const mark = (pos: number, values: Omit<Mark, "pos">) =>
    marks.set(pos, { ...marks.get(pos), pos, ...values });
  const breaks: { leaf: Leaf; line: number; after: number; height: number }[] = [];
  let bottom = 0;
  /** Alto de las filas vacías del título: LaTeX no las imprime y lo siguiente puede subir. */
  let spare = 0;
  let placed = false;
  let page = 0;
  /** Sitúa el borde superior de un nodo y avanza hasta su final. */
  const put = (unit: number, top: number | null, size: number, on: number) => {
    // Nada que pisar encima del primer bloque: su línea puede empezar sobre el margen.
    const floor = placed ? -0.3 * line - spare : -Infinity;
    const margin = top === null ? 0 : layoutUnit(Math.max(top - bottom, floor));
    if (top !== null) spare = 0;
    placed = true;
    mark(unit, { margin, ...(on > page ? { opens: true } : {}) });
    page = Math.max(page, on);
    bottom += margin + size;
  };

  for (const item of items) {
    const { leaf, place, dom, line, lead } = item;
    if (leaf.kind === "text_box") {
      // Fuera del texto: no empuja ni ocupa.
      const corner = place?.areas.length
        ? cornerOf(view, place.areas[0].page)
        : old.marks.find((mark) => mark.pos === leaf.pos)?.corner;
      if (corner) mark(leaf.pos, { corner });
      continue;
    }
    if (!place) {
      put(leaf.unit, null, item.height, page);
      continue;
    }
    const { lines, areas } = place;
    if (leaf.kind === "box") {
      if (!areas.length) {
        put(leaf.unit, null, height(dom), page);
        continue;
      }
      const top = at([areas[0].page, areas[0].top]);
      const last = areas[areas.length - 1];
      const size = at([last.page, last.bottom]) - top;
      mark(leaf.pos, { minHeight: size });
      put(leaf.unit, top, Math.max(size, height(dom)), areas[0].page);
      page = last.page;
      continue;
    }
    if (leaf.kind === "raw") {
      const { latex } = leaf.node.attrs;
      if (!areas.length) {
        mark(leaf.pos, { silent: true });
        continue;
      }
      const top = at([areas[0].page, areas[0].top]);
      const last = areas[areas.length - 1];
      const size = at([last.page, last.bottom]) - top;
      const shown = { height: size, picture: picture(latex, areas, tops, sheets) };
      if (place.floating) mark(leaf.pos, { ...shown, top });
      else {
        mark(leaf.pos, shown);
        put(leaf.unit, top, size, areas[0].page);
        page = last.page;
      }
      continue;
    }
    if (!lines.length || place.kind === "raw") {
      put(leaf.unit, null, item.height, page);
      continue;
    }
    if (leaf.kind === "title") {
      placeTitle(leaf, dom, lines);
      continue;
    }
    if (leaf.kind === "heading") {
      // «Capítulo 1» ocupa su propia línea: manda la última.
      const style = getComputedStyle(dom);
      const own = Number.parseFloat(style.lineHeight);
      const last = lines[lines.length - 1];
      put(leaf.unit, at(last) + own - baseline(style, own) - item.height, item.height, last[0]);
      continue;
    }
    const fitted = spacing.get(leaf.pos) ?? 0;
    mark(leaf.pos, {
      ...(fitted ? { spacing: fitted } : {}),
      ...(item.own ? { line: item.line } : {}),
      ...(leaf.node.attrs.align ? {} : { indent: place.indent * PX }),
    });
    let size = exact.has(leaf.pos)
      ? lines.length * line
      : (refitted.get(leaf.pos) ?? item.height);
    let first = lines[0][0];
    put(leaf.unit, at(lines[0]) - baseOf(dom, line) - lead, lead, first);
    for (let i = 1; i < lines.length; i++) {
      if (lines[i][0] === first) continue;
      first = lines[i][0];
      const extra = layoutUnit(at(lines[i]) - at(lines[i - 1]) - line);
      breaks.push({ leaf, line, after: i, height: extra });
      size += extra;
      page = first;
    }
    if (leaf.unit === leaf.pos && doc.resolve(leaf.pos).depth === 0 && dom.matches(SKIPPABLE)) {
      mark(leaf.pos, { far: size });
    }
    bottom += size;
  }

  function placeTitle(leaf: Leaf, dom: HTMLElement, lines: [number, number][]) {
    const rows = [...dom.children] as HTMLElement[];
    const style = rows.map((row) => getComputedStyle(row));
    const own = style.map((s) => Number.parseFloat(s.lineHeight));
    const sizes = rows.map(height);
    const counts = sizes.map((size, i) =>
      leaf.node.child(i).content.size ? Math.round(size / own[i]) : 0,
    );
    const total = counts.reduce((a, b) => a + b, 0);
    let row = 0;
    let pos = leaf.pos + 1;
    rows.forEach((_, i) => {
      const unit = i === 0 ? leaf.unit : pos;
      const exact = i === 0 || (counts[i] > 0 && total === lines.length);
      const target = lines[Math.min(row, lines.length - 1)];
      put(unit, exact ? at(target) - baseline(style[i], own[i]) : null, sizes[i], target[0]);
      if (!counts[i]) spare += sizes[i];
      row += counts[i];
      pos += leaf.node.child(i).nodeSize;
    });
  }

  const cut = [...exact].map(([pos, { breaks, squeeze, end }]) => ({
    pos: pos + 1,
    end,
    squeeze,
    whole: true,
    breaks: breaks.map(({ offset, hyphen }) => ({ pos: pos + 1 + offset, hyphen })),
  }));
  const publish = (gaps: Gap[]) =>
    view.dispatch(
      view.state.tr
        .setMeta(key, { marks: [...marks.values()], lines: cut, gaps, height: 0 })
        .setMeta("addToHistory", false),
    );
  const gaps: Gap[] = [];
  const unknown: typeof breaks = [];
  for (const item of breaks) {
    const known = exact.get(item.leaf.pos)?.breaks;
    if (!known) unknown.push(item);
    else {
      const from = known[item.after - 2]?.offset ?? 0;
      const middle = Math.ceil((from + known[item.after - 1].offset) / 2);
      gaps.push({ pos: item.leaf.pos + 1 + middle, height: item.height });
    }
  }
  publish(gaps);
  // En los demás párrafos, el salto se busca con el texto ya ajustado.
  for (const { leaf, line, after, height: size } of unknown) {
    const pos = middleOfLine(view, leaf, after - 1, line * zoom);
    if (pos !== null) gaps.push({ pos, height: size });
  }
  if (unknown.length) publish(gaps.sort((a, b) => a.pos - b.pos));
  remember(view);
  view.dom.classList.add(LAZY);
  watch(view);
  return true;
}

const LAZY = "lazy";
/** Bloques que se pueden dejar sin pintar: sin contadores que dependan de los anteriores. */
const SKIPPABLE = "p:not(:has(.footnote, .numbered))";
/** Hojas que se mantienen maquetadas por encima y por debajo de la pantalla. */
const NEAR_SHEETS = 2;

/** Regla de estilo de cada página con los tramos ocultos. */
const near = new WeakMap<EditorView, { style: HTMLStyleElement; low: number; high: number }>();

/**
 * Lo que queda a más de `NEAR_SHEETS` hojas de la pantalla no se maqueta ni se pinta:
 * escribir cuesta lo mismo en una página que en cien. Cada párrafo oculto ocupa el último alto
 * con el que se pintó o, si nunca se pintó, el que le da la composición de LaTeX; así nada se
 * mueve al ocultarlo o enseñarlo. Los tramos ocultos se dicen con una regla de estilo y no
 * tocando los párrafos: la página tomaría ese cambio por una edición.
 */
function watch(view: EditorView): void {
  const scroller = view.dom.closest(".scroller");
  if (!scroller) return;
  if (!near.has(view)) {
    const style = document.head.appendChild(document.createElement("style"));
    near.set(view, { style, low: 0, high: Infinity });
    let frame = 0;
    const update = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (view.isDestroyed) style.remove();
        else showNear(view);
      });
    };
    scroller.addEventListener("scroll", update, { passive: true });
    new ResizeObserver(update).observe(scroller);
  }
  showNear(view);
}

/** Índice entre los hijos de la página del bloque del cursor. */
function caretChild(view: EditorView): number {
  const { $head } = view.state.selection;
  const dom = $head.depth ? view.nodeDOM($head.before(1)) : null;
  return dom ? Array.prototype.indexOf.call(view.dom.children, dom) : -1;
}

/** Enseña lo cercano a la pantalla y al cursor; oculta lo demás. */
function showNear(view: EditorView): void {
  const state = near.get(view);
  const scroller = view.dom.closest(".scroller");
  if (!state || !scroller || !view.dom.classList.contains(LAZY)) return;
  const { top, bottom } = scroller.getBoundingClientRect();
  const sheet = (view.dom.closest(".page")?.querySelector(".sheet-back") as HTMLElement | null)
    ?.getBoundingClientRect().height ?? bottom - top;
  const above = top - NEAR_SHEETS * sheet;
  const below = bottom + NEAR_SHEETS * sheet;
  const children = view.dom.children;
  let low = 0;
  while (low < children.length && children[low].getBoundingClientRect().bottom < above) low++;
  let high = children.length - 1;
  while (high > low && children[high].getBoundingClientRect().top > below) high--;
  const caret = caretChild(view);
  if (caret >= 0) {
    low = Math.min(low, caret);
    high = Math.max(high, caret);
  }
  if (low === state.low && high === state.high) return;
  state.low = low;
  state.high = high;
  const rule = `.page-text.${LAZY} > .far`;
  state.style.textContent =
    `${rule}:nth-child(-n+${low}), ${rule}:nth-child(n+${high + 2}) { content-visibility: hidden; }`;
}

/** El cursor puede saltar lejos (buscar, Ctrl+Fin): su párrafo se enseña antes de pintar. */
export function keepCaretShown(view: EditorView): void {
  const state = near.get(view);
  if (!state) return;
  const caret = caretChild(view);
  if (caret >= 0 && (caret < state.low || caret > state.high)) showNear(view);
}

/** Posición dentro de la línea `index` de un párrafo, nunca a su comienzo. */
function middleOfLine(view: EditorView, leaf: Leaf, index: number, line: number): number | null {
  const start = leaf.pos + 1;
  const end = start + leaf.node.content.size;
  const { top } = (view.nodeDOM(leaf.pos) as HTMLElement).getBoundingClientRect();
  const lineAt = (pos: number) => {
    const box = view.coordsAtPos(pos, 1);
    return Math.floor(((box.top + box.bottom) / 2 - top) / line);
  };
  /** Primera posición cuya línea es al menos `wanted`. */
  const first = (wanted: number) => {
    let low = start;
    let high = end;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (lineAt(middle) >= wanted) high = middle;
      else low = middle + 1;
    }
    return low;
  };
  const from = first(index);
  const to = first(index + 1);
  return to >= end || to - from < 2 ? null : (from + to) >> 1;
}

function remember(view: EditorView): void {
  const state = key.getState(view.state)!;
  state.height = textHeight(view);
}

function textHeight(view: EditorView): number {
  const { width, height } = view.dom.getBoundingClientRect();
  return width ? height / (width / view.dom.offsetWidth) : 0;
}

/**
 * Tras escribir, la hoja siguiente sigue en su sitio: su separación absorbe las líneas que
 * gana o pierde esta. La próxima compilación decide el salto definitivo.
 */
export function holdSheets(view: EditorView): void {
  const state = key.getState(view.state)!;
  if (!state.height) return;
  const height = textHeight(view);
  const change = height - state.height;
  if (Math.abs(change) < 0.5 || !height) return;
  const { head } = view.state.selection;
  const gap = state.gaps.find(({ pos }) => pos > head);
  const opening = state.marks
    .filter((mark) => mark.opens && mark.pos > head)
    .sort((a, b) => a.pos - b.pos)[0];
  const useGap = gap && (!opening || gap.pos < opening.pos);
  if (!gap && !opening) {
    state.height = height;
    return;
  }
  const shrink = (value: number) => Math.max(0, value - change);
  view.dispatch(
    view.state.tr
      .setMeta(key, {
        at: useGap ? gap.pos : opening.pos,
        height: state.height,
        lines: state.lines,
        marks: state.marks.map((mark) =>
          !useGap && mark === opening ? { ...mark, margin: shrink(mark.margin ?? 0) } : mark,
        ),
        gaps: state.gaps.map((item) =>
          useGap && item === gap ? { ...item, height: shrink(item.height) } : item,
        ),
      })
      .setMeta("addToHistory", false),
  );
  remember(view);
}

/** Zona de texto de cada hoja, en píxeles desde el comienzo del texto, según la última compilación. */
interface Geometry {
  areas: [top: number, bottom: number][];
  corners: Corner[];
  /** Distancia entre hojas seguidas: la de las hojas provisionales. */
  step: number;
}

const geometries = new WeakMap<EditorView, Geometry>();

function area(geometry: Geometry, index: number): [number, number] {
  const { areas, step } = geometry;
  const last = areas.length - 1;
  if (index <= last) return areas[index];
  const shift = (index - last) * step;
  return [areas[last][0] + shift, areas[last][1] + shift];
}

/** Esquina de una hoja, también de las que aún no ha creado LaTeX. */
export function cornerOf(view: EditorView, sheet: number): Corner | null {
  const geometry = geometries.get(view);
  if (!geometry) return null;
  const last = geometry.corners[geometry.corners.length - 1];
  if (sheet <= last.sheet) return geometry.corners[sheet];
  return { sheet, left: last.left, top: last.top + (sheet - last.sheet) * geometry.step };
}

/** Alturas entre las que va el texto de una hoja. */
export function textZone(view: EditorView, sheet: number): { top: number; bottom: number } {
  const geometry = geometries.get(view);
  if (geometry) {
    const [top, bottom] = area(geometry, sheet);
    return { top, bottom };
  }
  // Sin compilar aún: márgenes iguales arriba y abajo.
  const page = view.dom.closest<HTMLElement>(".page");
  const height = page?.querySelector<HTMLElement>(".sheet-back")?.offsetHeight ?? 1123;
  return { top: 0, bottom: height - 2 * (page ? Number.parseFloat(getComputedStyle(page).paddingTop) : 0) };
}

/** Enseña hojas en blanco hasta `count`, a la espera de la compilación. */
export function addSheets(view: EditorView, count: number): void {
  const geometry = geometries.get(view);
  if (geometry) provisionalSheets(view, geometry, count);
}

/** Dice en qué hoja están unos cuadros recién puestos, hasta que lo confirme LaTeX. */
export function assignSheets(view: EditorView, boxes: { pos: number; sheet: number }[]): void {
  const state = key.getState(view.state);
  if (!state) return;
  const placed = boxes.flatMap(({ pos, sheet }) => {
    const corner = cornerOf(view, sheet);
    return corner ? [{ pos, corner }] : [];
  });
  if (!placed.length) return;
  const marks = [...state.marks.filter((mark) => !placed.some(({ pos }) => pos === mark.pos)), ...placed];
  const { height, lines, gaps } = state;
  view.dispatch(view.state.tr.setMeta(key, { height, lines, marks, gaps }).setMeta("addToHistory", false));
}

/** Dibuja hojas en blanco hasta `count`, a la espera de que LaTeX las cree. */
function provisionalSheets(view: EditorView, geometry: Geometry, count: number): void {
  const page = view.dom.closest(".page");
  const sheets = page?.querySelectorAll<HTMLElement>(":scope > .sheet-back");
  if (!page || !sheets?.length) return;
  const last = sheets[sheets.length - 1];
  for (let i = sheets.length; i < count; i++) {
    const sheet = last.cloneNode(false) as HTMLElement;
    sheet.classList.add("provisional");
    sheet.style.top = `${Number.parseFloat(last.style.top) + (i - sheets.length + 1) * geometry.step}px`;
    page.insertBefore(sheet, view.dom.parentElement);
  }
}

/**
 * Como en un procesador de textos: si la línea del cursor cae fuera de la zona de texto de su
 * hoja, pasa a la siguiente, y si no la hay se añade una en blanco. Es provisional: la próxima
 * compilación pone cada cosa donde la deja LaTeX.
 */
export function paginate(view: EditorView): void {
  const geometry = geometries.get(view);
  const state = key.getState(view.state);
  const { selection, doc } = view.state;
  if (!geometry || !state || !selection.empty || selection.$head.depth < 1) return;
  const pos = selection.$head.before(1);
  const node = doc.nodeAt(pos);
  const dom = view.nodeDOM(pos) as HTMLElement | null;
  if (!node?.isTextblock || !dom) return;
  const base = view.dom.getBoundingClientRect();
  const zoom = base.width / view.dom.offsetWidth || 1;
  const box = dom.getBoundingClientRect();
  const caret = view.coordsAtPos(selection.head);
  const line = Number.parseFloat(getComputedStyle(dom).lineHeight) || (caret.bottom - caret.top) / zoom;
  const blockTop = (box.top - base.top) / zoom;
  // Línea del cursor: su borde inferior manda.
  const bottom = Math.max((caret.bottom - base.top) / zoom, blockTop + Math.min(line, box.height / zoom));
  const top = Math.max(blockTop, bottom - line);
  let sheet = 0;
  while (area(geometry, sheet + 1)[0] <= top + 0.5) sheet++;
  const [start, end] = area(geometry, sheet);
  // Sin zona de texto medida no se sabe dónde acaba la hoja: mejor no partir nada.
  if (end - start < 2 * line || bottom <= end + 0.5) return;
  const next = area(geometry, sheet + 1)[0];
  provisionalSheets(view, geometry, sheet + 2);
  const firstLine = top - blockTop < line / 2;
  let { marks, gaps } = state;
  if (firstLine) {
    // El bloque entero empieza en la hoja siguiente.
    const old = marks.find((mark) => mark.pos === pos);
    const margin = (old?.margin ?? Number.parseFloat(getComputedStyle(dom).marginTop)) + next - blockTop;
    const moved = { ...old, pos, margin, opens: true };
    marks = old ? marks.map((mark) => (mark === old ? moved : mark)) : [...marks, moved];
  } else {
    const index = Math.round((top - blockTop) / line);
    const at = middleOfLine(view, { kind: "paragraph", pos, node, unit: pos }, index, line * zoom);
    if (at === null) return;
    gaps = [...gaps, { pos: at, height: next - top }].sort((a, b) => a.pos - b.pos);
  }
  view.dispatch(
    view.state.tr
      .setMeta(key, { at: pos, height: state.height, lines: state.lines, marks, gaps })
      .setMeta("addToHistory", false)
      .scrollIntoView(),
  );
}
