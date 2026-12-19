// Cuadros de texto: medidas, repartos de la hoja, inserción y teclado. La vista que se
// arrastra y se estira está en `box-view.ts`.
// En el LaTeX son `\begin{cuadrotexto}(x,y){ancho}{alto}[relleno][borde]` (crates/document).
import type { Fragment, Node } from "prosemirror-model";
import { type EditorState, NodeSelection, Plugin, Selection, TextSelection, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import { boxView } from "./box-view";
import { addSheets, assignSheets, type Corner, cornerOf, isBlank, textZone } from "./flow";
import { schema } from "./schema";
import { PX } from "./sizes";

/** Medidas en centímetros desde la esquina de la hoja. */
export interface Box {
  x: number;
  y: number;
  width: number;
  /** Alto mínimo: el cuadro crece con lo que tiene dentro. */
  height: number;
  /** `RRGGBB`, o vacío. */
  fill: string;
  border: string;
}

/** Píxeles de la página por centímetro. */
export const CM = (72.27 / 2.54) * PX;
export const MIN_WIDTH = 1;
export const MIN_HEIGHT = 0.8;
const UNITS: Record<string, number> = { cm: 1, mm: 0.1, in: 2.54, pt: 2.54 / 72.27 };
const { nodes } = schema;

export function parseBox(args: string): Box {
  const lengths = [...args.matchAll(/([\d.]+)(cm|mm|in|pt)/g)].map(([, value, unit]) => Number(value) * UNITS[unit]);
  const [x = 0, y = 0, width = 5, height = 2] = lengths;
  const [fill = "", border = ""] = [...args.matchAll(/\[([^\]]*)\]/g)].map((match) => match[1]);
  return { x, y, width, height, fill, border };
}

export function boxArgs({ x, y, width, height, fill, border }: Box): string {
  const cm = (value: number) => `${Number(Math.max(0, value).toFixed(2))}cm`;
  const colors = fill || border ? `[${fill}][${border}]` : "";
  return `(${cm(x)},${cm(y)}){${cm(width)}}{${cm(height)}}${colors}`;
}

/** Parte de una zona, en fracciones: `[x, y, ancho, alto]`. */
export type Part = [number, number, number, number];

/** Repartos de la hoja que ofrece la cinta. */
export const LAYOUTS: { name: string; parts: Part[] }[] = [
  { name: "Dos columnas", parts: [[0, 0, 1 / 2, 1], [1 / 2, 0, 1 / 2, 1]] },
  { name: "Tres columnas", parts: [[0, 0, 1 / 3, 1], [1 / 3, 0, 1 / 3, 1], [2 / 3, 0, 1 / 3, 1]] },
  { name: "Barra lateral", parts: [[0, 0, 1 / 3, 1], [1 / 3, 0, 2 / 3, 1]] },
  { name: "Dos filas", parts: [[0, 0, 1, 1 / 2], [0, 1 / 2, 1, 1 / 2]] },
  {
    name: "Cuatro partes",
    parts: [[0, 0, 1 / 2, 1 / 2], [1 / 2, 0, 1 / 2, 1 / 2], [0, 1 / 2, 1 / 2, 1 / 2], [1 / 2, 1 / 2, 1 / 2, 1 / 2]],
  },
  { name: "Cabecera y dos columnas", parts: [[0, 0, 1, 1 / 5], [0, 1 / 5, 1 / 2, 4 / 5], [1 / 2, 1 / 5, 1 / 2, 4 / 5]] },
];
/** Separación entre los cuadros de un reparto, en centímetros. */
const GUTTER = 0.5;

/** Cuadros de un reparto en una zona (centímetros). */
export function divide(parts: Part[], zone: Pick<Box, "x" | "y" | "width" | "height">): Box[] {
  const cut = (from: number, size: number, start: number, length: number) => {
    const low = start + from * length + (from > 0.001 ? GUTTER / 2 : 0);
    const high = start + (from + size) * length - (from + size < 0.999 ? GUTTER / 2 : 0);
    return [low, high - low];
  };
  return parts.map(([x, y, w, h]) => {
    const [left, width] = cut(x, w, zone.x, zone.width);
    const [top, height] = cut(y, h, zone.y, zone.height);
    return { x: left, y: top, width, height, fill: "", border: "" };
  });
}

export const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), Math.max(low, high));

/** El cuadro, sin salirse de su hoja. */
export function inside(box: Box, sheet: SheetBox): Box {
  return {
    ...box,
    x: clamp(box.x, 0, sheet.width / CM - box.width),
    y: clamp(box.y, 0, sheet.height / CM - box.height),
  };
}

/** Acerca `edges` a la guía más próxima: cuánto hay que moverse y qué guía es. */
export function snap(edges: number[], guides: number[], reach: number): { shift: number; guide: number } | null {
  let best: { shift: number; guide: number } | null = null;
  for (const edge of edges) {
    for (const guide of guides) {
      const shift = guide - edge;
      if (Math.abs(shift) <= reach && (!best || Math.abs(shift) < Math.abs(best.shift))) best = { shift, guide };
    }
  }
  return best;
}

// ── Hojas ─────────────────────────────────────────────────────────────────────────────────

/** Hoja en píxeles sin zoom, desde el comienzo del texto. */
export interface SheetBox extends Corner {
  width: number;
  height: number;
}

export const zoomOf = (view: EditorView) => view.dom.getBoundingClientRect().width / view.dom.offsetWidth || 1;

export function sheetsOf(view: EditorView): SheetBox[] {
  const base = view.dom.getBoundingClientRect();
  const zoom = zoomOf(view);
  const sheets = view.dom.closest(".page")?.querySelectorAll(":scope > .sheet-back") ?? [];
  return [...sheets].map((sheet, i) => {
    const box = sheet.getBoundingClientRect();
    return {
      sheet: i,
      left: (box.left - base.left) / zoom,
      top: (box.top - base.top) / zoom,
      width: box.width / zoom,
      height: box.height / zoom,
    };
  });
}

/** Hoja de una altura (píxeles sin zoom desde el comienzo del texto). */
export const sheetAt = (sheets: SheetBox[], y: number) =>
  sheets.reduce((found, sheet) => (sheet.top <= y ? sheet : found), sheets[0]);

const isBox = (node: Node | null | undefined) => node?.type === nodes.text_box;
const isBreak = (node: Node) => /^\\(newpage|clearpage|pagebreak)\b/.test(node.attrs.latex ?? "");

/** Bordes de arriba y abajo de un bloque, en las unidades de `SheetBox`. */
function edges(view: EditorView, dom: Element): [number, number] {
  const base = view.dom.getBoundingClientRect().top;
  const zoom = zoomOf(view);
  const { top, bottom } = dom.getBoundingClientRect();
  return [(top - base) / zoom, (bottom - base) / zoom];
}

/**
 * Dónde va en el documento un cuadro de la hoja `sheet`: tras el último bloque que cabe en
 * ella. Así LaTeX ya ha cerrado la hoja anterior cuando llega al cuadro.
 */
function anchor(view: EditorView, sheet: SheetBox): number {
  const end = sheet.top + sheet.height;
  let whole = -1;
  let partial = -1;
  let before = 0;
  view.state.doc.forEach((node, pos) => {
    const after = pos + node.nodeSize;
    if (isBox(node)) {
      // Detrás de los cuadros que ya hay ahí: el nuevo queda encima.
      if (whole === pos) whole = after;
      if (partial === pos) partial = after;
      if (before === pos) before = after;
      return;
    }
    const [top, bottom] = edges(view, view.nodeDOM(pos) as HTMLElement);
    if (top < sheet.top) before = after;
    if (isBreak(node)) {
      // Corta la hoja en la que está: lo suyo va delante, y lo de la siguiente detrás.
      if (top >= sheet.top && top < end && whole < 0 && partial < 0) whole = pos;
    } else if (top >= sheet.top && bottom <= end + 1) whole = after;
    else if (top < sheet.top && bottom > sheet.top) partial = after;
  });
  return whole >= 0 ? whole : partial >= 0 ? partial : before;
}

/** Hoja probable de un cuadro que aún no ha colocado ninguna compilación. */
export function guess(view: EditorView, pos: number): Corner | null {
  const sheets = sheetsOf(view);
  if (!sheets.length) return null;
  const { doc } = view.state;
  for (let i = doc.resolve(pos).index() - 1; i >= 0; i--) {
    const node = doc.child(i);
    if (isBox(node)) continue;
    const dom = view.dom.children[i];
    if (!dom) break;
    const found = sheetAt(sheets, edges(view, dom)[1] - 1);
    return isBreak(node) ? (cornerOf(view, found.sheet + 1) ?? found) : found;
  }
  return sheets[0];
}

/** Cuadros de una hoja, con el alto que ocupan. */
export function boxesOn(view: EditorView, sheet: number): { pos: number; box: Box }[] {
  const out: { pos: number; box: Box }[] = [];
  view.state.doc.forEach((node, pos) => {
    if (!isBox(node)) return;
    const dom = view.nodeDOM(pos) as HTMLElement | null;
    if (Number(dom?.dataset.sheet) !== sheet) return;
    const box = parseBox(node.attrs.args);
    out.push({ pos, box: { ...box, height: Math.max(box.height, dom!.offsetHeight / CM) } });
  });
  return out;
}

// ── Insertar ──────────────────────────────────────────────────────────────────────────────

/** Hoja que se está mirando: la del centro de la pantalla. */
function watched(view: EditorView): { sheet: SheetBox; y: number } | null {
  const sheets = sheetsOf(view);
  const scroller = view.dom.closest(".scroller")?.getBoundingClientRect();
  if (!sheets.length || !scroller) return null;
  const y = ((scroller.top + scroller.bottom) / 2 - view.dom.getBoundingClientRect().top) / zoomOf(view);
  return { sheet: sheetAt(sheets, y), y };
}

function put(view: EditorView, tr: Transaction, at: number, sheet: number, boxes: Box[], content?: Fragment): void {
  const made = boxes.map((box) =>
    nodes.text_box.create({ args: boxArgs(box) }, content ?? nodes.paragraph.create()),
  );
  tr.insert(at, made);
  tr.setSelection(TextSelection.near(tr.doc.resolve(at + 1)));
  view.dispatch(tr);
  let pos = at;
  assignSheets(
    view,
    made.map((node) => {
      const here = pos;
      pos += node.nodeSize;
      return { pos: here, sheet };
    }),
  );
  view.focus();
}

/** Cuadro nuevo en la hoja que se mira. */
export function insertBox(view: EditorView): void {
  const here = watched(view);
  if (!here) return;
  const { sheet, y } = here;
  const [width, height] = [8, 4];
  const box: Box = {
    x: (sheet.width / CM - width) / 2,
    y: clamp((y - sheet.top) / CM - height / 2, 2, sheet.height / CM - height - 2),
    width,
    height,
    fill: "",
    border: "000000",
  };
  // Sin tapar del todo otro cuadro recién puesto.
  const taken = boxesOn(view, sheet.sheet).map(({ box }) => box);
  while (taken.some((other) => Math.abs(other.x - box.x) < 0.3 && Math.abs(other.y - box.y) < 0.3)) {
    box.x += 0.6;
    box.y += 0.6;
  }
  put(view, view.state.tr, anchor(view, sheet), sheet.sheet, [inside(box, sheet)]);
}

/** Reparte una hoja en cuadros: la que se mira si está en blanco, o una nueva al final. */
export function insertLayout(view: EditorView, parts: Part[]): "here" | "new" {
  const here = watched(view);
  const { doc, tr } = view.state;
  const sheets = sheetsOf(view);
  const used = (sheet: SheetBox) => {
    let found = boxesOn(view, sheet.sheet).length > 0;
    doc.forEach((node, pos) => {
      if (isBox(node) || isBlank(node) || isBreak(node)) return;
      const [top, bottom] = edges(view, view.nodeDOM(pos) as HTMLElement);
      found ||= top < sheet.top + sheet.height && bottom > sheet.top;
    });
    return found;
  };
  const free = here && !used(here.sheet) ? here.sheet : null;
  const index = free ? free.sheet : sheets.length;
  // La hoja nueva es como la última.
  const model = free ?? sheets[sheets.length - 1];
  const zone = textZone(view, model.sheet);
  const area = {
    x: -model.left / CM,
    y: (zone.top - model.top) / CM,
    width: view.dom.offsetWidth / CM,
    height: (zone.bottom - zone.top) / CM,
  };
  let at: number;
  if (free) at = anchor(view, free);
  else {
    addSheets(view, index + 1);
    const last = doc.lastChild!;
    const end = doc.content.size;
    tr.replaceWith(
      doc.childCount > 1 && isBlank(last) ? end - last.nodeSize : end,
      end,
      nodes.raw_block.create({ latex: "\\newpage" }),
    );
    at = tr.doc.content.size;
  }
  put(view, tr, at, index, divide(parts, area));
  if (!free) view.dom.closest(".page")?.querySelectorAll(".sheet-back")[index]?.scrollIntoView({ block: "start" });
  return free ? "here" : "new";
}

/** El ratón dibuja el cuadro sobre la hoja. Devuelve cómo cancelarlo. */
export function drawBox(view: EditorView, done: () => void): () => void {
  const page = view.dom.closest<HTMLElement>(".page")!;
  const layer = page.appendChild(document.createElement("div"));
  layer.className = "box-drawing";
  const shape = layer.appendChild(document.createElement("div"));
  let start: { x: number; y: number } | null = null;
  const point = (event: PointerEvent) => {
    const base = view.dom.getBoundingClientRect();
    const zoom = zoomOf(view);
    return { x: (event.clientX - base.left) / zoom, y: (event.clientY - base.top) / zoom };
  };
  const rect = (event: PointerEvent) => {
    const now = point(event);
    const from = start!;
    return {
      left: Math.min(from.x, now.x),
      top: Math.min(from.y, now.y),
      width: Math.abs(now.x - from.x),
      height: Math.abs(now.y - from.y),
    };
  };
  const stop = () => {
    layer.remove();
    document.removeEventListener("keydown", onKey, true);
    done();
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    stop();
  };
  document.addEventListener("keydown", onKey, true);
  layer.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    layer.setPointerCapture(event.pointerId);
    start = point(event);
  });
  layer.addEventListener("mousedown", (event) => event.stopPropagation());
  layer.addEventListener("pointermove", (event) => {
    if (!start) return;
    const { left, top, width, height } = rect(event);
    // La capa cubre la página entera; el texto empieza tras los márgenes.
    const [pageBox, base] = [page.getBoundingClientRect(), view.dom.getBoundingClientRect()];
    const zoom = zoomOf(view);
    const [x, y] = [(base.left - pageBox.left) / zoom, (base.top - pageBox.top) / zoom];
    shape.style.cssText = `display:block;left:${left + x}px;top:${top + y}px;width:${width}px;height:${height}px`;
  });
  layer.addEventListener("pointerup", (event) => {
    if (!start) return;
    const { left, top, width, height } = rect(event);
    stop();
    const sheets = sheetsOf(view);
    if (!sheets.length) return;
    const sheet = sheetAt(sheets, top + height / 2);
    // Un clic sin arrastrar pone uno de tamaño normal.
    const click = width < 0.5 * CM && height < 0.5 * CM;
    const box: Box = {
      x: (left - sheet.left) / CM,
      y: (top - sheet.top) / CM,
      width: click ? 6 : Math.max(width / CM, MIN_WIDTH),
      height: click ? 3 : Math.max(height / CM, MIN_HEIGHT),
      fill: "",
      border: "000000",
    };
    put(view, view.state.tr, anchor(view, sheet), sheet.sheet, [inside(box, sheet)]);
  });
  return stop;
}

/** Copia de un cuadro en `sheet`, un poco desplazada para que se vea. */
export function copyTo(view: EditorView, node: Node, sheet: SheetBox): void {
  const box = parseBox(node.attrs.args);
  const moved = inside({ ...box, x: box.x + 0.6, y: box.y + 0.6 }, sheet);
  put(view, view.state.tr, anchor(view, sheet), sheet.sheet, [moved], node.content);
}

/** Cambia las medidas de un cuadro y, si pasa a otra hoja, su sitio en el documento. */
export function settle(view: EditorView, pos: number, box: Box, from: number, sheet: SheetBox): void {
  const node = view.state.doc.nodeAt(pos);
  if (!node || !isBox(node)) return;
  const args = boxArgs(box);
  const { tr } = view.state;
  if (from === sheet.sheet) {
    if (args !== node.attrs.args) view.dispatch(tr.setNodeAttribute(pos, "args", args));
    return;
  }
  const target = anchor(view, sheet);
  tr.delete(pos, pos + node.nodeSize);
  const at = tr.mapping.map(target);
  tr.insert(at, nodes.text_box.create({ args }, node.content));
  tr.setSelection(NodeSelection.create(tr.doc, at));
  view.dispatch(tr);
  assignSheets(view, [{ pos: at, sheet: sheet.sheet }]);
}

// ── Teclado ───────────────────────────────────────────────────────────────────────────────

/** Cuadro que contiene la selección (`whole` si es él lo seleccionado). */
export function boxAt(state: EditorState): { pos: number; node: Node; whole: boolean } | null {
  const { selection } = state;
  if (selection instanceof NodeSelection && isBox(selection.node)) {
    return { pos: selection.from, node: selection.node, whole: true };
  }
  const { $from, $to } = selection;
  if (!$from.depth || !$to.depth || !isBox($from.node(1)) || $from.before(1) !== $to.before(1)) return null;
  return { pos: $from.before(1), node: $from.node(1), whole: false };
}

const NUDGES: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/**
 * Los cuadros están en el documento entre dos párrafos, pero a la vista no: borrar o moverse
 * con las flechas desde el texto pasa por encima de ellos.
 */
export function overBoxes(state: EditorState, name: string): Transaction | "nothing" | null {
  const back = name === "Backspace" || name === "ArrowLeft";
  if (!back && name !== "Delete" && name !== "ArrowRight") return null;
  const { $head, empty } = state.selection;
  if (!empty || $head.depth !== 1) return null;
  if ($head.parentOffset !== (back ? 0 : $head.parent.content.size)) return null;
  const { doc, tr } = state;
  const index = $head.index(0);
  const step = back ? -1 : 1;
  const child = (i: number) => (i < 0 ? null : doc.maybeChild(i));
  let other = index + step;
  if (!isBox(child(other))) return null;
  while (isBox(child(other))) other += step;
  const node = child(other);
  if (!node) return "nothing";
  let at = 0;
  for (let i = 0; i < other; i++) at += doc.child(i).nodeSize;
  if (name.startsWith("Arrow")) {
    const near = Selection.near(doc.resolve(back ? at + node.nodeSize : at), back ? -1 : 1);
    return tr.setSelection(near).scrollIntoView();
  }
  const here = $head.parent;
  const from = $head.before(1);
  // Junta los dos párrafos en el primero; los cuadros quedan detrás, en su sitio.
  const [first, firstAt, second, secondAt] = back ? [node, at, here, from] : [here, from, node, at];
  if (!second.isTextblock) return "nothing";
  if (!first.isTextblock) {
    if (second.content.size) return "nothing";
    tr.delete(secondAt, secondAt + second.nodeSize);
    return tr.setSelection(Selection.near(tr.doc.resolve(firstAt + first.nodeSize), -1));
  }
  tr.delete(secondAt, secondAt + second.nodeSize);
  const joint = firstAt + 1 + first.content.size;
  tr.insert(joint, second.content);
  return tr.setSelection(TextSelection.create(tr.doc, joint)).scrollIntoView();
}

export function boxesPlugin(): Plugin {
  return new Plugin({
    props: {
      nodeViews: { text_box: boxView },
      decorations(state) {
        const here = boxAt(state);
        if (!here) return null;
        return DecorationSet.create(state.doc, [
          Decoration.node(here.pos, here.pos + here.node.nodeSize, { class: "active" }),
        ]);
      },
      handleKeyDown(view, event) {
        if (event.ctrlKey || event.metaKey) return false;
        const here = boxAt(view.state);
        if (here?.whole) {
          const nudge = NUDGES[event.key];
          const sheet = sheetsOf(view)[Number((view.nodeDOM(here.pos) as HTMLElement).dataset.sheet)];
          if (nudge && sheet) {
            const step = event.shiftKey ? 1 : 0.1;
            const box = parseBox(here.node.attrs.args);
            const moved = inside({ ...box, x: box.x + nudge[0] * step, y: box.y + nudge[1] * step }, sheet);
            settle(view, here.pos, moved, sheet.sheet, sheet);
            return true;
          }
          if (event.key !== "Enter" && event.key !== "F2") return false;
          const end = view.state.doc.resolve(here.pos + here.node.nodeSize - 1);
          view.dispatch(view.state.tr.setSelection(Selection.near(end, -1)));
          return true;
        }
        if (here && event.key === "Escape") {
          view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, here.pos)));
          return true;
        }
        if (event.shiftKey || event.altKey) return false;
        const tr = overBoxes(view.state, event.key);
        if (tr && tr !== "nothing") view.dispatch(tr);
        return tr !== null;
      },
      handleTextInput(view, _from, _to, text) {
        // Escribir con el cuadro seleccionado sigue su texto; no lo sustituye.
        const here = boxAt(view.state);
        if (!here?.whole) return false;
        const { tr, doc } = view.state;
        tr.setSelection(Selection.near(doc.resolve(here.pos + here.node.nodeSize - 1), -1));
        view.dispatch(tr.insertText(text));
        return true;
      },
      handlePaste(view, _event, slice) {
        const node = slice.content.childCount === 1 ? slice.content.firstChild : null;
        const sheet = isBox(node) && watched(view)?.sheet;
        if (!node || !sheet) return false;
        copyTo(view, node, sheet);
        return true;
      },
    },
  });
}
