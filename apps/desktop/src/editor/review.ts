// Revisión de cambios propuestos dentro de la página, como en un editor de código: lo que se
// quita aparece tachado en rojo, lo que se añade en verde, y cada trozo se acepta o descarta
// por separado: un párrafo, un elemento de una lista o unas palabras, también en las columnas.
import { DOMSerializer, Fragment, type Node, Slice } from "prosemirror-model";
import { type EditorState, Plugin, PluginKey, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { isSpacer, paintRaw, spacing } from "./raw";
import { replaceContent } from "./replace";

/** Un cambio: `[from, to)` del documento pasa a ser `[bFrom, bTo)` de la propuesta. */
export interface Hunk {
  kind: "add" | "remove" | "change";
  from: number;
  to: number;
  bFrom: number;
  bTo: number;
  /** Solo palabras de un párrafo: cada tramo distinto, con sus cuatro posiciones. */
  spans: [number, number, number, number][] | null;
  /** Va dentro de unas columnas nuevas: lo que ocupan enteras en la propuesta. */
  inside: { from: number; to: number } | null;
}

export interface Review {
  target: Node;
  hunks: Hunk[];
  /** Cambio señalado. */
  current: number;
  /** Ya se aceptó o descartó alguno: la propuesta no es la original. */
  touched: boolean;
  /** Se enseña también el texto anterior de lo que se sustituye. */
  open: boolean;
}

export interface ReviewActions {
  accept(index: number): void;
  reject(index: number): void;
  show(index: number): void;
}

const key = new PluginKey<Review | null>("review");

/** Celdas de la tabla de subsecuencia común más larga que se aceptan; si no, un solo cambio. */
const LIMIT = 4_000_000;

/** Pares de bloques iguales, en orden, entre `a` y `b`. */
function common(a: Node[], b: Node[]): [number, number][] {
  const n = a.length;
  const m = b.length;
  if (!n || !m || n * m > LIMIT) return [];
  const table = new Uint32Array((n + 1) * (m + 1));
  const at = (i: number, j: number) => i * (m + 1) + j;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[at(i, j)] = a[i].eq(b[j])
        ? table[at(i + 1, j + 1)] + 1
        : Math.max(table[at(i + 1, j)], table[at(i, j + 1)]);
    }
  }
  const out: [number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i].eq(b[j])) out.push([i++, j++]);
    else if (table[at(i + 1, j)] >= table[at(i, j + 1)]) i++;
    else j++;
  }
  return out;
}

function children(node: Node): Node[] {
  const out: Node[] = [];
  node.forEach((child) => out.push(child));
  return out;
}

function nodesIn(node: Node, from: number, to: number): Node[] {
  const out: Node[] = [];
  node.slice(from, to).content.forEach((child) => out.push(child));
  return out;
}

/** Trozos de una línea: texto por caracteres y cada objeto como uno solo. */
function tokens(block: Node): { text: string; offset: number; size: number }[] {
  const out: { text: string; offset: number; size: number }[] = [];
  block.forEach((child, offset) => {
    if (child.isText) {
      // Palabras y espacios por separado: el cambio se lee mejor que letra a letra.
      for (const match of child.text!.matchAll(/\s+|[^\s]+/g)) {
        out.push({ text: match[0], offset: offset + match.index!, size: match[0].length });
      }
    } else out.push({ text: `\u{fffc}${JSON.stringify(child.toJSON())}`, offset, size: child.nodeSize });
  });
  return out;
}

/** Tramos cambiados dentro de un mismo párrafo: `[desde, hasta)` del actual y de la propuesta. */
export function diffInline(a: Node, b: Node): [number, number, number, number][] | null {
  if (a.type !== b.type || !a.isTextblock || !a.sameMarkup(b)) return null;
  // Con otro formato en el mismo texto, se enseña el párrafo entero.
  const marks = (node: Node) => {
    const out: string[] = [];
    node.forEach((child) => out.push(child.marks.map((mark) => JSON.stringify(mark.toJSON())).join()));
    return out;
  };
  if (a.textContent === b.textContent && marks(a).join("|") !== marks(b).join("|")) return null;
  const ta = tokens(a);
  const tb = tokens(b);
  const n = ta.length;
  const m = tb.length;
  if (n * m > LIMIT) return null;
  const table = new Uint32Array((n + 1) * (m + 1));
  const at = (i: number, j: number) => i * (m + 1) + j;
  const same = (i: number, j: number) => ta[i].text === tb[j].text;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[at(i, j)] = same(i, j)
        ? table[at(i + 1, j + 1)] + 1
        : Math.max(table[at(i + 1, j)], table[at(i, j + 1)]);
    }
  }
  const out: [number, number, number, number][] = [];
  const posA = (i: number) => (i < n ? ta[i].offset : a.content.size);
  const posB = (j: number) => (j < m ? tb[j].offset : b.content.size);
  let i = 0;
  let j = 0;
  let open: [number, number] | null = null;
  const close = () => {
    if (open) out.push([posA(open[0]), posA(i), posB(open[1]), posB(j)]);
    open = null;
  };
  while (i < n || j < m) {
    if (i < n && j < m && same(i, j)) {
      close();
      i++;
      j++;
    } else {
      open ??= [i, j];
      if (j >= m || (i < n && table[at(i + 1, j)] >= table[at(i, j + 1)])) i++;
      else j++;
    }
  }
  close();
  return out;
}

/** Textos de los párrafos y código de lo protegido, sin los vacíos. */
function textsOf(nodes: Node[]): string[] {
  const out: string[] = [];
  const visit = (node: Node) => {
    if (node.isTextblock) out.push(node.textContent.trim());
    else if (node.isAtom) out.push(`\u{fffc}${node.attrs.latex ?? ""}`);
    else node.forEach(visit);
  };
  nodes.forEach(visit);
  return out.filter(Boolean);
}

/** Con más párrafos nuevos que estos, tachar y añadir seguido no se lee: se enseña lo nuevo. */
const READABLE = 6;
/** Palabras iguales entre dos retoques de un párrafo para decidirlos por separado. */
const APART = 4;

/** Parecido entre dos textos, de 0 a 1, por las palabras que comparten. */
function alike(a: string[], b: string[]): number {
  if (!a.length || !b.length) return a.length === b.length ? 1 : 0;
  const left = new Map<string, number>();
  for (const word of a) left.set(word, (left.get(word) ?? 0) + 1);
  let shared = 0;
  for (const word of b) {
    const count = left.get(word) ?? 0;
    if (count) {
      shared++;
      left.set(word, count - 1);
    }
  }
  return (2 * shared) / (a.length + b.length);
}

const words = new WeakMap<Node, string[]>();
function wordsOf(node: Node): string[] {
  let found = words.get(node);
  if (!found) words.set(node, (found = textsOf([node]).join(" ").match(/[\p{L}\p{N}]+/gu) ?? []));
  return found;
}

const isBox = (node: Node) => node.type.name === "columns" || node.type.name === "box";
const isBlank = (node: Node) => node.type.name === "paragraph" && !node.content.size;
const isSpace = (node: Node) => node.type.name === "raw_block" && isSpacer(node.attrs.latex);

/** Hijos que se corresponden uno a uno: entre ellos no cabe nada. */
function fixed(a: Node, b: Node): boolean {
  if (a.childCount !== b.childCount) return false;
  for (let i = 0; i < a.childCount; i++) {
    const [x, y] = [a.child(i), b.child(i)];
    if (!x.eq(y) && (x.isAtom || !x.sameMarkup(y))) return false;
  }
  return true;
}

/** Cuánto se parecen dos bloques; 0 si no son el mismo con retoques. */
function likeness(a: Node, b: Node): number {
  if (a.type !== b.type) return 0;
  const shared = alike(wordsOf(a), wordsOf(b));
  if (a.type.name === "columns") return fixed(a, b) ? 0.3 + 0.7 * shared : 0;
  if (a.type.name === "box") return a.sameMarkup(b) ? 0.3 + 0.7 * shared : 0;
  if (a.type.name === "title_block") return fixed(a, b) ? 1 : 0;
  return shared >= (a.isTextblock || a.isAtom ? 0.4 : 0.3) ? shared : 0;
}

/** Parejas en orden: los bloques iguales y, entre ellos, los que se parecen. */
function align(a: Node[], b: Node[]): [number, number][] {
  const out: [number, number][] = [];
  const similar = (i: number, i2: number, j: number, j2: number) => {
    const n = i2 - i;
    const m = j2 - j;
    if (!n || !m || n * m > 40_000) return;
    const scores = Array.from({ length: n }, (_, x) => Array.from({ length: m }, (_, y) => likeness(a[i + x], b[j + y])));
    const best = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
    for (let x = n - 1; x >= 0; x--) {
      for (let y = m - 1; y >= 0; y--) {
        const paired = scores[x][y] ? scores[x][y] + best[x + 1][y + 1] : 0;
        best[x][y] = Math.max(paired, best[x + 1][y], best[x][y + 1]);
      }
    }
    let x = 0;
    let y = 0;
    while (x < n && y < m) {
      if (scores[x][y] && best[x][y] === scores[x][y] + best[x + 1][y + 1]) out.push([i + x++, j + y++]);
      else if (best[x][y] === best[x + 1][y]) x++;
      else y++;
    }
  };
  let start = 0;
  while (start < a.length && start < b.length && a[start].eq(b[start])) out.push([start, start++]);
  let end = 0;
  while (a.length - end > start && b.length - end > start && a[a.length - 1 - end].eq(b[b.length - 1 - end])) end++;
  let i = start;
  let j = start;
  for (const [x, y] of common(a.slice(start, a.length - end), b.slice(start, b.length - end))) {
    similar(i, start + x, j, start + y);
    out.push([start + x, start + y]);
    i = start + x + 1;
    j = start + y + 1;
  }
  similar(i, a.length - end, j, b.length - end);
  for (; end > 0; end--) out.push([a.length - end, b.length - end]);
  return out;
}

/** Bloques que se deciden juntos: cada uno con los separadores que lleva delante. */
function chunks(nodes: Node[]): Node[][] {
  const out: Node[][] = [];
  let spaces: Node[] = [];
  for (const node of nodes) {
    if (isSpace(node)) spaces.push(node);
    else {
      out.push([...spaces, node]);
      spaces = [];
    }
  }
  if (spaces.length) {
    if (out.length && !isBox(out[out.length - 1][out[out.length - 1].length - 1])) out[out.length - 1].push(...spaces);
    else out.push(spaces);
  }
  return out;
}

const sizeOf = (nodes: Node[]) => nodes.reduce((sum, node) => sum + node.nodeSize, 0);

/** Lo que se decide por separado dentro de unas columnas nuevas: sus posiciones. */
function leavesOf(node: Node, pos: number, out: { from: number; to: number }[] = []): { from: number; to: number }[] {
  node.forEach((child, offset) => {
    const at = pos + 1 + offset;
    if (isBox(child)) leavesOf(child, at, out);
    else if (!isSpace(child) && !isBlank(child)) out.push({ from: at, to: at + child.nodeSize });
  });
  return out;
}

/** Cambios entre el documento y la propuesta, en trozos tan pequeños como se pueda. */
export function diffBlocks(doc: Node, target: Node): Hunk[] {
  const out: Hunk[] = [];

  const add = (nodes: Node[], from: number, to: number, at: number) => {
    const whole = { from: at, to: at + sizeOf(nodes) };
    const last = nodes[nodes.length - 1];
    const leaves = isBox(last) ? leavesOf(last, whole.to - last.nodeSize) : [];
    const common = { kind: "add" as const, from, to, spans: null };
    if (leaves.length < 2) out.push({ ...common, bFrom: whole.from, bTo: whole.to, inside: null });
    else for (const leaf of leaves) out.push({ ...common, bFrom: leaf.from, bTo: leaf.to, inside: whole });
  };

  /** Tramo sin parejas: lo que se va, lo que llega y, si son de la misma clase, uno por otro. */
  const gap = (a: Node[], atA: number, b: Node[], atB: number, nested: boolean) => {
    if (a.length && a.every(isBlank)) {
      // Un párrafo vacío guardaba el sitio: lo primero que llegue lo ocupa.
      const end = atA + sizeOf(a);
      let pos = atB;
      if (b.length) {
        chunks(b).forEach((chunk, i) => {
          add(chunk, i ? end : atA, end, pos);
          pos += sizeOf(chunk);
        });
        return;
      }
      if (nested) return;
    }
    const old = chunks(a);
    const next = chunks(b);
    for (let k = 0; k < Math.max(old.length, next.length); k++) {
      const [x, y] = [old[k] ?? [], next[k] ?? []];
      const [endA, endB] = [atA + sizeOf(x), atB + sizeOf(y)];
      const [lastX, lastY] = [x[x.length - 1], y[y.length - 1]];
      if (lastX && lastY && lastX.type === lastY.type && !isBox(lastX)) {
        out.push({ kind: "change", from: atA, to: endA, bFrom: atB, bTo: endB, spans: null, inside: null });
      } else {
        if (lastX) out.push({ kind: "remove", from: atA, to: endA, bFrom: atB, bTo: atB, spans: null, inside: null });
        if (lastY) add(y, endA, endA, atB);
      }
      atA = endA;
      atB = endB;
    }
  };

  const pair = (a: Node, b: Node, atA: number, atB: number) => {
    const change = (spans: Hunk["spans"], from = atA, to = atA + a.nodeSize, bFrom = atB, bTo = atB + b.nodeSize) =>
      out.push({ kind: "change", from, to, bFrom, bTo, spans, inside: null });
    if (a.isTextblock) {
      const spans = diffInline(a, b);
      if (!spans) return void change(null);
      let group: [number, number, number, number][] = [];
      const close = () => {
        if (!group.length) return;
        const last = group[group.length - 1];
        change(group, group[0][0], last[1], group[0][2], last[3]);
        group = [];
      };
      let before = 0;
      for (const [fa, ta, fb, tb] of spans) {
        const same = a.textBetween(before, fa, " ", "x").match(/\S+/g)?.length ?? 0;
        if (same >= APART) close();
        group.push([atA + 1 + fa, atA + 1 + ta, atB + 1 + fb, atB + 1 + tb]);
        before = ta;
      }
      return close();
    }
    if (a.isAtom || !a.sameMarkup(b)) return void change(null);
    if (a.type.name === "columns" || a.type.name === "title_block") {
      a.forEach((child, offset, i) => {
        if (!child.eq(b.child(i))) pair(child, b.child(i), atA + 1 + offset, atB + 1 + offsetOf(b, i));
      });
    } else level(a, b, atA + 1, atB + 1, true);
  };

  const level = (parentA: Node, parentB: Node, atA: number, atB: number, nested: boolean) => {
    const [a, b] = [children(parentA), children(parentB)];
    let [i, j] = [0, 0];
    for (const [pi, pj] of [...align(a, b), [a.length, b.length]]) {
      const [skipA, skipB] = [a.slice(i, pi), b.slice(j, pj)];
      if (skipA.length || skipB.length) gap(skipA, atA, skipB, atB, nested);
      atA += sizeOf(skipA);
      atB += sizeOf(skipB);
      if (pi === a.length) break;
      if (!a[pi].eq(b[pj])) pair(a[pi], b[pj], atA, atB);
      atA += a[pi].nodeSize;
      atB += b[pj].nodeSize;
      i = pi + 1;
      j = pj + 1;
    }
  };

  level(doc, target, 0, 0, false);
  return out;
}

function offsetOf(node: Node, index: number): number {
  let out = 0;
  for (let i = 0; i < index; i++) out += node.child(i).nodeSize;
  return out;
}

function serialize(content: Fragment, schemaOf: Node): DocumentFragment | HTMLElement {
  return DOMSerializer.fromSchema(schemaOf.type.schema).serializeFragment(content);
}

/** Lo que se lee de un cambio en la lista del panel. */
export function describe(doc: Node, target: Node, hunk: Hunk): { before: string; after: string } {
  const read = (node: Node, from: number, to: number) => {
    const text = node.textBetween(from, to, " ", (leaf) => {
      const latex: string = leaf.attrs.latex ?? " ";
      return isSpacer(latex) || spacing(latex) ? " " : latex;
    });
    return text.replace(/\s+/g, " ").trim().slice(0, 160);
  };
  return { before: read(doc, hunk.from, hunk.to), after: read(target, hunk.bFrom, hunk.bTo) };
}

const rewrites = new WeakMap<Review, boolean>();

/** La propuesta rehace partes enteras: la página deja de seguir las hojas del PDF. */
export function isRewrite(state: EditorState): boolean {
  const review = key.getState(state);
  if (!review) return false;
  let found = rewrites.get(review);
  if (found === undefined) {
    const added = review.hunks.filter((hunk) => !hunk.spans && hunk.bTo > hunk.bFrom);
    const count = added.reduce((sum, { bFrom, bTo }) => sum + textsOf(nodesIn(review.target, bFrom, bTo)).length, 0);
    found = added.some((hunk) => hunk.inside) || count > READABLE;
    rewrites.set(review, found);
  }
  return found;
}

const svg = (path: string) =>
  `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;

function buttons(index: number, current: boolean, actions: ReviewActions): HTMLElement {
  const bar = document.createElement("span");
  bar.className = `review-buttons${current ? " active" : ""}`;
  bar.dataset.pill = String(index);
  bar.contentEditable = "false";
  const button = (label: string, icon: string, run: () => void) => {
    const dom = document.createElement("button");
    dom.type = "button";
    dom.title = label;
    dom.setAttribute("aria-label", label);
    dom.innerHTML = svg(icon);
    dom.addEventListener("mousedown", (event) => event.preventDefault());
    dom.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      run();
    });
    bar.append(dom);
  };
  button("Aceptar este cambio", "M3 8.5l3.2 3.2L13 5", () => actions.accept(index));
  button("Descartar este cambio", "M4 4l8 8M12 4l-8 8", () => actions.reject(index));
  return bar;
}

function decorate(state: EditorState, review: Review, actions: ReviewActions): DecorationSet {
  const { target, hunks, current, open } = review;
  const rewriting = isRewrite(state);
  const out: Decoration[] = [];
  /** Los que caen en el mismo sitio conservan su orden. */
  const side = (index: number) => index - hunks.length - 1;
  const widget = (pos: number, name: string, index: number, make: () => HTMLElement, at = side(index)) =>
    out.push(
      Decoration.widget(pos, make, {
        side: at,
        key: `review-${name}-${index}-${hunks.length}-${hunks[index].bFrom}-${hunks[index].bTo}-${index === current}`,
        marks: [],
        ignoreSelection: true,
        hunk: index,
      }),
    );
  const tag = (dom: HTMLElement, index: number, name: string) => {
    dom.classList.add(name);
    if (index === current) dom.classList.add("active");
    dom.dataset.hunk = String(index);
    dom.append(buttons(index, index === current, actions));
  };
  const done = new Set<number>();

  hunks.forEach((hunk, index) => {
    const active = index === current ? " active" : "";
    const attrs = (name: string) => ({ class: `${name}${active}`, "data-hunk": String(index) });
    if (hunk.spans) {
      for (const [fa, ta, fb, tb] of hunk.spans) {
        if (ta > fa) out.push(Decoration.inline(fa, ta, attrs("review-removed"), { hunk: index }));
        if (tb > fb) {
          widget(
            ta,
            `words-${fb}`,
            index,
            () => {
              const span = document.createElement("span");
              span.className = `review-added${active}`;
              span.dataset.hunk = String(index);
              span.append(serialize(target.slice(fb, tb).content, target));
              paintRaw(span);
              return span;
            },
            1,
          );
        }
      }
      widget(
        hunk.to,
        "buttons",
        index,
        () => {
          const anchor = document.createElement("span");
          anchor.className = "review-anchor";
          anchor.append(buttons(index, index === current, actions));
          return anchor;
        },
        2,
      );
      return;
    }
    if (hunk.inside) {
      // Las columnas nuevas se dibujan una vez, con cada parte marcada por separado.
      const { inside } = hunk;
      if (done.has(inside.from)) return;
      done.add(inside.from);
      const parts = new Map(hunks.flatMap((other, i) => (other.inside?.from === inside.from ? [[other.bFrom, i] as const] : [])));
      const shown = parts.has(hunks[current]?.bFrom) ? current : -1;
      out.push(
        Decoration.widget(
          hunk.to,
          () => {
            const box = document.createElement("div");
            box.className = "review-inserted";
            box.contentEditable = "false";
            const { content } = target.slice(inside.from, inside.to);
            box.append(serialize(content, target));
            const walk = (nodes: Fragment, dom: Element, start: number) =>
              nodes.forEach((node, offset, i) => {
                const child = dom.children[i] as HTMLElement;
                const part = parts.get(start + offset);
                if (part !== undefined) tag(child, part, "review-new");
                else if (isBox(node)) walk(node.content, child, start + offset + 1);
              });
            walk(content, box, inside.from);
            paintRaw(box);
            return box;
          },
          { side: side(index), key: `review-inside-${inside.from}-${inside.to}-${index}-${hunks.length}-${shown}`, ignoreSelection: true, hunk: index },
        ),
      );
      return;
    }
    const added = hunk.bTo > hunk.bFrom;
    if (hunk.to > hunk.from) {
      const name = hunk.kind === "add" || (rewriting && added && !open) ? "review-folded" : "review-removed-block";
      state.doc.slice(hunk.from, hunk.to).content.forEach((node, offset) => {
        out.push(Decoration.node(hunk.from + offset, hunk.from + offset + node.nodeSize, attrs(name), { hunk: index }));
      });
    }
    if (added) {
      widget(hunk.to, "block", index, () => {
        const box = document.createElement("div");
        box.contentEditable = "false";
        box.append(serialize(target.slice(hunk.bFrom, hunk.bTo).content, target));
        paintRaw(box);
        tag(box, index, "review-added-block");
        return box;
      });
    } else widget(hunk.from, "buttons", index, () => buttons(index, index === current, actions));
  });
  return DecorationSet.create(state.doc, out);
}

type Meta = { start: Node } | { target: Node } | { current: number } | { stop: true } | { open: boolean };

export function reviewPlugin(actions: ReviewActions): Plugin<Review | null> {
  return new Plugin<Review | null>({
    key,
    state: {
      init: () => null,
      apply(tr: Transaction, old: Review | null): Review | null {
        const meta = tr.getMeta(key) as Meta | undefined;
        if (meta && "stop" in meta) return null;
        const target = meta && "start" in meta ? meta.start : meta && "target" in meta ? meta.target : old?.target;
        if (!target) return null;
        if (!meta && !tr.docChanged) return old;
        const same = old && target === old.target && !tr.docChanged;
        const hunks = same ? old.hunks : diffBlocks(tr.doc, target);
        const wanted = meta && "current" in meta ? meta.current : (old?.current ?? 0);
        const touched = !(meta && "start" in meta) && (tr.docChanged || target !== old?.target || !!old?.touched);
        const open = meta && "open" in meta ? meta.open : !!old?.open;
        return { target, hunks, touched, open, current: Math.max(0, Math.min(wanted, hunks.length - 1)) };
      },
    },
    props: {
      decorations(state) {
        const review = key.getState(state);
        return review?.hunks.length ? decorate(state, review, actions) : null;
      },
      // Mientras se revisa, la página no se edita: cada cambio se decide con sus botones.
      editable: (state) => !key.getState(state),
      handleDOMEvents: {
        // Pulsar un cambio lo señala.
        click(view, event) {
          const index = (event.target as Element).closest?.<HTMLElement>("[data-hunk]")?.dataset.hunk;
          if (!key.getState(view.state) || index === undefined) return false;
          actions.show(Number(index));
          return true;
        },
      },
    },
  });
}

export const reviewOf = (state: EditorState): Review | null => key.getState(state) ?? null;

export const startReview = (tr: Transaction, target: Node) => tr.setMeta(key, { start: target });
export const stopReview = (tr: Transaction) => tr.setMeta(key, { stop: true });
/** Enseña o pliega el texto anterior de lo que se sustituye. */
export const toggleOld = (state: EditorState) =>
  state.tr.setMeta(key, { open: !reviewOf(state)?.open }).setMeta("addToHistory", false);
export const showHunk = (tr: Transaction, current: number) => tr.setMeta(key, { current });

const blank = (node: Node) => node.type.schema.nodes.paragraph.create();

/** De unas columnas nuevas, solo la parte `keep`: las demás quedan vacías, con su sitio. */
function prune(node: Node, pos: number, keep: { from: number; to: number }, must: boolean): Node | null {
  if (pos >= keep.from && pos + node.nodeSize <= keep.to) return node;
  if (isSpace(node)) return node;
  const holds = pos < keep.from && pos + node.nodeSize > keep.to;
  if (!isBox(node) || (!holds && !must)) return null;
  const kept: Node[] = [];
  node.forEach((child, offset) => {
    const next = prune(child, pos + 1 + offset, keep, node.type.name === "columns");
    if (next) kept.push(next);
  });
  if (node.type.name === "box" && kept.every(isSpace)) kept.push(blank(node));
  return node.copy(Fragment.from(kept));
}

/** Pone `content` en `[from, to)`; si el sitio no puede quedar vacío, deja un párrafo. */
function put(node: Node, from: number, to: number, content: Fragment): Node | null {
  for (const option of [content, Fragment.from(blank(node)).append(content)]) {
    try {
      const next = node.replace(from, to, new Slice(option, 0, 0));
      next.check();
      return next;
    } catch {
      // No cabe así: se prueba con el párrafo.
    }
  }
  return null;
}

/** Acepta un cambio: el documento toma ese trozo de la propuesta. */
export function acceptHunk(state: EditorState, index: number): Transaction | null {
  const review = reviewOf(state);
  const hunk = review?.hunks[index];
  if (!review || !hunk) return null;
  const { inside } = hunk;
  let { content } = review.target.slice(hunk.bFrom, hunk.bTo);
  if (inside) {
    const nodes: Node[] = [];
    review.target.slice(inside.from, inside.to).content.forEach((node, offset) => {
      const next = prune(node, inside.from + offset, { from: hunk.bFrom, to: hunk.bTo }, true);
      if (next) nodes.push(next);
    });
    content = Fragment.from(nodes);
  }
  const next = put(state.doc, hunk.from, hunk.to, content);
  return next && replaceContent(state.tr, next);
}

/** Descarta un cambio: la propuesta se queda con lo que ya había en el documento. */
export function rejectHunk(state: EditorState, index: number): Transaction | null {
  const review = reviewOf(state);
  const hunk = review?.hunks[index];
  if (!review || !hunk) return null;
  const { target } = review;
  const { inside } = hunk;
  const old = state.doc.slice(hunk.from, hunk.to).content;
  // De unas columnas nuevas se quita esa parte; con la última se van ellas.
  const others = inside && review.hunks.some((other) => other !== hunk && other.inside?.from === inside.from);
  const next = !inside
    ? put(target, hunk.bFrom, hunk.bTo, old)
    : others
      ? put(target, hunk.bFrom, hunk.bTo, Fragment.empty)
      : put(target, inside.from, inside.to, old);
  return next && state.tr.setMeta(key, { target: next }).setMeta("addToHistory", false);
}
