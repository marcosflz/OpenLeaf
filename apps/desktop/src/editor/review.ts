// Revisión de cambios propuestos dentro de la página, como en un editor de código: lo que se
// quita aparece tachado en rojo, lo que se añade en verde, y cada cambio se acepta o descarta.
import { DOMSerializer, Fragment, type Node, Slice } from "prosemirror-model";
import { type EditorState, Plugin, PluginKey, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";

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
}

export interface ReviewActions {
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

function decorate(doc: Node, review: Review, actions: ReviewActions): DecorationSet {
  const { target, hunks, current } = review;
  const out: Decoration[] = [];
  const offsetsB = [0];
  target.forEach((node) => offsetsB.push(offsetsB[offsetsB.length - 1] + node.nodeSize));
  hunks.forEach((hunk, index) => {
    const active = index === current ? " active" : "";
    const tag = { hunk: index };
    out.push(
      Decoration.widget(hunk.from, () => buttons(index, actions), {
        side: -1,
        key: `review-buttons-${index}-${hunk.from}`,
        ignoreSelection: true,
        ...tag,
      }),
    );
    const one = hunk.a2 - hunk.a === 1 && hunk.b2 - hunk.b === 1;
    const old = one ? doc.child(hunk.a) : null;
    const next = one ? target.child(hunk.b) : null;
    const inline = old && next ? diffInline(old, next) : null;
    if (inline && old && next) {
      // Mismo párrafo: se marcan solo las palabras que cambian.
      out.push(Decoration.node(hunk.from, hunk.to, { class: `review-changed${active}` }, tag));
      const start = hunk.from + 1;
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
                return span;
              },
              { side: 1, key: `review-add-${index}-${fb}-${tb}`, marks: [], ignoreSelection: true, ...tag },
            ),
          );
        }
      }
      return;
    }
    let pos = hunk.from;
    for (let k = hunk.a; k < hunk.a2; k++) {
      const node = doc.child(k);
      out.push(Decoration.node(pos, pos + node.nodeSize, { class: `review-removed-block${active}` }, tag));
      pos += node.nodeSize;
    }
    if (hunk.b2 > hunk.b) {
      const added = target.slice(offsetsB[hunk.b], offsetsB[hunk.b2]).content;
      out.push(
        Decoration.widget(
          hunk.to,
          () => {
            const box = document.createElement("div");
            box.className = `review-added-block${active}`;
            box.contentEditable = "false";
            box.append(serialize(added, target));
            return box;
          },
          { side: -1, key: `review-blocks-${index}-${hunk.b}-${hunk.b2}${active}`, ignoreSelection: true, ...tag },
        ),
      );
    }
  });
  return DecorationSet.create(doc, out);
}

type Meta = { start: Node } | { target: Node } | { current: number } | { stop: true };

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
        return { target, hunks, rejected, current: Math.max(0, Math.min(wanted, hunks.length - 1)) };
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
