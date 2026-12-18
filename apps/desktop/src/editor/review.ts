// Revisión de cambios propuestos dentro de la página, como en un editor de código: lo que se
// quita aparece tachado en rojo, lo que se añade en verde, y cada cambio se acepta o descarta.
import { DOMSerializer, Fragment, type Node, Slice } from "prosemirror-model";
import { type EditorState, Plugin, PluginKey, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { paintRaw } from "./raw";

/** Un cambio: bloques de primer nivel `[a, a2)` del documento pasan a ser `[b, b2)` de la propuesta. */
export interface Hunk {
  a: number;
  a2: number;
  b: number;
  b2: number;
  /** Posiciones en el documento actual. */
  from: number;
  to: number;
}

export interface Review {
  target: Node;
  hunks: Hunk[];
  /** Cambio señalado por la barra. */
  current: number;
  /** Se descartó algún cambio: la propuesta ya no es la original. */
  rejected: boolean;
  /** Se enseña también el texto anterior de las partes que se rehacen enteras. */
  open: boolean;
}

export interface ReviewActions {
  /** Enseña o pliega el texto anterior. */
  toggle(): void;
  accept(index: number): void;
  reject(index: number): void;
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

/** Cambios entre el documento y la propuesta, por bloques de primer nivel. */
export function diffBlocks(doc: Node, target: Node): Hunk[] {
  const a = children(doc);
  const b = children(target);
  let start = 0;
  while (start < a.length && start < b.length && a[start].eq(b[start])) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1].eq(b[endB - 1])) {
    endA--;
    endB--;
  }
  const pairs = common(a.slice(start, endA), b.slice(start, endB)).map(
    ([i, j]) => [i + start, j + start] as [number, number],
  );
  pairs.push([endA, endB]);
  const offsets = [0];
  for (const node of a) offsets.push(offsets[offsets.length - 1] + node.nodeSize);
  const hunks: Hunk[] = [];
  let i = start;
  let j = start;
  for (const [pi, pj] of pairs) {
    if (pi > i || pj > j) hunks.push({ a: i, a2: pi, b: j, b2: pj, from: offsets[i], to: offsets[pi] });
    i = pi + 1;
    j = pj + 1;
  }
  return hunks;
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

function serialize(content: Fragment, schemaOf: Node): DocumentFragment | HTMLElement {
  return DOMSerializer.fromSchema(schemaOf.type.schema).serializeFragment(content);
}

function buttons(index: number, actions: ReviewActions): HTMLElement {
  const bar = document.createElement("span");
  bar.className = "review-buttons";
  bar.contentEditable = "false";
  const button = (label: string, text: string, run: () => void) => {
    const dom = document.createElement("button");
    dom.type = "button";
    dom.title = label;
    dom.setAttribute("aria-label", label);
    dom.textContent = text;
    dom.addEventListener("mousedown", (event) => event.preventDefault());
    dom.addEventListener("click", (event) => {
      event.preventDefault();
      run();
    });
    bar.append(dom);
  };
  button("Aceptar este cambio", "✓", () => actions.accept(index));
  button("Descartar este cambio", "↶", () => actions.reject(index));
  return bar;
}

/** Con más párrafos que estos, tachar y añadir seguido no se lee: se enseña lo nuevo. */
const READABLE = 6;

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

/** Contenedores iguales por fuera y parecidos por dentro: el cambio se marca dentro. */
function within(a: Node, b: Node): boolean {
  if (a.isTextblock || a.isAtom || !a.sameMarkup(b)) return false;
  if (a.type.name === "columns") {
    // Entre las columnas de una fila no cabe nada: solo pueden cambiar por dentro.
    if (a.childCount !== b.childCount) return false;
    for (let i = 0; i < a.childCount; i++) {
      if (!a.child(i).eq(b.child(i)) && !within(a.child(i), b.child(i))) return false;
    }
    return true;
  }
  const old = textsOf([a]);
  const next = new Set(textsOf([b]));
  return old.length > 0 && old.filter((text) => next.has(text)).length * 2 >= Math.max(old.length, next.size);
}

/** El cambio sustituye tanto que se enseña la propuesta y se pliega lo anterior. */
function replaces(old: Node[], next: Node[]): boolean {
  if (old.length === 1 && next.length === 1 && (within(old[0], next[0]) || diffInline(old[0], next[0]))) return false;
  const columns = [...old, ...next].some((node) => node.type.name === "columns");
  return columns || textsOf(old).length + textsOf(next).length > READABLE;
}

const rewrites = new WeakMap<Review, boolean>();

/** La revisión rehace partes enteras: la página deja de seguir las hojas del PDF. */
export function isRewrite(state: EditorState): boolean {
  const review = key.getState(state);
  if (!review) return false;
  let found = rewrites.get(review);
  if (found === undefined) {
    const [a, b] = [children(state.doc), children(review.target)];
    found = review.hunks.some((hunk) => replaces(a.slice(hunk.a, hunk.a2), b.slice(hunk.b, hunk.b2)));
    rewrites.set(review, found);
  }
  return found;
}

function oldToggle(count: number, open: boolean, toggle: () => void): HTMLElement {
  const dom = document.createElement("button");
  dom.type = "button";
  dom.className = "review-old-toggle";
  dom.contentEditable = "false";
  dom.textContent = `${open ? "Ocultar" : "Ver"} el texto anterior (${count} ${count === 1 ? "párrafo" : "párrafos"})`;
  dom.addEventListener("mousedown", (event) => event.preventDefault());
  dom.addEventListener("click", toggle);
  return dom;
}

function decorate(doc: Node, review: Review, actions: ReviewActions): DecorationSet {
  const { target, hunks, current, open } = review;
  const out: Decoration[] = [];

  /** Marca `hunk`, un cambio entre los hijos de `a` y los de `b`. El contenido de `a` empieza en `base`. */
  const mark = (a: Node, b: Node, hunk: Hunk, base: number, index: number) => {
    const active = index === current ? " active" : "";
    const tag = { hunk: index };
    const id = `${index}-${base + hunk.from}`;
    const before = children(a).slice(hunk.a, hunk.a2);
    const after = children(b).slice(hunk.b, hunk.b2);
    const [from, to] = [base + hunk.from, base + hunk.to];
    const [old, next] = before.length === 1 && after.length === 1 ? [before[0], after[0]] : [null, null];
    const inline = old && next ? diffInline(old, next) : null;
    if (inline && next) {
      // Mismo párrafo: se marcan solo las palabras que cambian.
      out.push(Decoration.node(from, to, { class: `review-changed${active}` }, tag));
      const start = from + 1;
      for (const [fa, ta, fb, tb] of inline) {
        if (ta > fa) {
          out.push(Decoration.inline(start + fa, start + ta, { class: "review-removed" }, tag));
        }
        if (tb > fb) {
          const added = next.slice(fb, tb).content;
          out.push(
            Decoration.widget(
              start + ta,
              () => {
                const span = document.createElement("span");
                span.className = "review-added";
                span.append(serialize(added, target));
                paintRaw(span);
                return span;
              },
              { side: 1, key: `review-add-${id}-${fb}-${tb}`, marks: [], ignoreSelection: true, ...tag },
            ),
          );
        }
      }
      return;
    }
    if (old && next && within(old, next)) {
      for (const inner of diffBlocks(old, next)) mark(old, next, inner, from + 1, index);
      return;
    }
    const folded = after.length > 0 && replaces(before, after);
    const count = textsOf(before).length;
    if (folded && count) {
      out.push(
        Decoration.widget(from, () => oldToggle(count, open, actions.toggle), {
          side: -1,
          key: `review-toggle-${id}-${open}`,
          ignoreSelection: true,
          ...tag,
        }),
      );
    }
    let pos = from;
    for (const node of before) {
      const name = folded && !(open && count) ? "review-folded" : `review-removed-block${active}`;
      out.push(Decoration.node(pos, pos + node.nodeSize, { class: name }, tag));
      pos += node.nodeSize;
    }
    if (after.length) {
      out.push(
        Decoration.widget(
          to,
          () => {
            const box = document.createElement("div");
            box.className = `review-added-block${folded ? " rewrite" : ""}${active}`;
            box.contentEditable = "false";
            box.append(serialize(Fragment.from(after), target));
            paintRaw(box);
            return box;
          },
          { side: -1, key: `review-blocks-${id}-${hunk.b}-${hunk.b2}${active}`, ignoreSelection: true, ...tag },
        ),
      );
    }
  };

  hunks.forEach((hunk, index) => {
    out.push(
      Decoration.widget(hunk.from, () => buttons(index, actions), {
        side: -2,
        key: `review-buttons-${index}-${hunk.from}`,
        ignoreSelection: true,
        hunk: index,
      }),
    );
    mark(doc, target, hunk, 0, index);
  });
  return DecorationSet.create(doc, out);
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
        const hunks = diffBlocks(tr.doc, target);
        const wanted = meta && "current" in meta ? meta.current : (old?.current ?? 0);
        const rejected = !!meta && "target" in meta ? true : meta && "start" in meta ? false : !!old?.rejected;
        const open = meta && "open" in meta ? meta.open : !!old?.open;
        return { target, hunks, rejected, open, current: Math.max(0, Math.min(wanted, hunks.length - 1)) };
      },
    },
    props: {
      decorations(state) {
        const review = key.getState(state);
        return review?.hunks.length ? decorate(state.doc, review, actions) : null;
      },
      // Mientras se revisa, la página no se edita: cada cambio se decide con sus botones.
      editable: (state) => !key.getState(state),
    },
  });
}

export const reviewOf = (state: EditorState): Review | null => key.getState(state) ?? null;

export const startReview = (tr: Transaction, target: Node) => tr.setMeta(key, { start: target });
export const stopReview = (tr: Transaction) => tr.setMeta(key, { stop: true });
/** Enseña o pliega el texto anterior de las partes rehechas. */
export const toggleOld = (state: EditorState) =>
  state.tr.setMeta(key, { open: !reviewOf(state)?.open }).setMeta("addToHistory", false);
export const showHunk = (tr: Transaction, current: number) => tr.setMeta(key, { current });

/** Acepta un cambio: el documento toma esos bloques de la propuesta. */
export function acceptHunk(state: EditorState, index: number): Transaction | null {
  const review = reviewOf(state);
  const hunk = review?.hunks[index];
  if (!review || !hunk) return null;
  const nodes = children(review.target).slice(hunk.b, hunk.b2);
  return state.tr.replaceWith(hunk.from, hunk.to, Fragment.from(nodes));
}

/** Descarta un cambio: la propuesta se queda con lo que ya había en el documento. */
export function rejectHunk(state: EditorState, index: number): Transaction | null {
  const review = reviewOf(state);
  const hunk = review?.hunks[index];
  if (!review || !hunk) return null;
  const { target } = review;
  let from = 0;
  for (let k = 0; k < hunk.b; k++) from += target.child(k).nodeSize;
  let to = from;
  for (let k = hunk.b; k < hunk.b2; k++) to += target.child(k).nodeSize;
  const kept = state.doc.slice(hunk.from, hunk.to);
  const next = target.replace(from, to, new Slice(kept.content, 0, 0));
  return state.tr.setMeta(key, { target: next, current: index }).setMeta("addToHistory", false);
}
