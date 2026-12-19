// Lo seleccionado en la página y en el código, marcado en el otro lado.
import type { Node } from "prosemirror-model";
import { type EditorState, Plugin, PluginKey, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";

/** Sitio de la página: número de orden de su texto (sin los vacíos) y posición dentro. */
export interface Spot {
  text: number;
  /** `null`: el bloque entero. */
  at: number | null;
}

interface Place {
  node: Node;
  pos: number;
}

/** Espacios del principio: LaTeX no los cuenta y el código no los tiene. */
const lead = (node: Node) => (node.firstChild?.isText ? /^[^\S\u00a0]*/.exec(node.firstChild.text!)![0].length : 0);

/** Textos con algo escrito y bloques protegidos, en orden: los mismos que ve Rust (`anchors`). */
export function places(doc: Node): Place[] {
  const out: Place[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "raw_block") out.push({ node, pos });
    if (!node.isTextblock) return true;
    let written = false;
    node.forEach((child) => {
      written ||= !child.isText || /[^\s]|\u00a0/.test(child.text!);
    });
    if (written) out.push({ node, pos });
    return false;
  });
  return out;
}

/**
 * Sitios entre los que está la selección, o `null` si no hay nada seleccionado. Con `block`, sin
 * selección vale el párrafo donde está el cursor.
 */
export function selected(state: EditorState, block = false): { from: Spot; to: Spot } | null {
  const { selection } = state;
  if (selection.empty) {
    const pos = selection.$from.depth ? selection.$from.before() : -1;
    const text = block ? places(state.doc).findIndex((place) => place.pos === pos) : -1;
    return text < 0 ? null : { from: { text, at: null }, to: { text, at: null } };
  }
  const { from, to } = selection;
  const all = places(state.doc)
    .map((place, text) => ({ ...place, text }))
    .filter(({ node, pos }) => pos < to && pos + node.nodeSize > from);
  const [first, last] = [all[0], all.at(-1)];
  if (!first || !last) return null;
  const spot = ({ node, pos, text }: typeof first, at: number): Spot =>
    node.isTextblock
      ? { text, at: Math.max(0, Math.min(at - pos - 1, node.content.size) - lead(node)) }
      : { text, at: null };
  return { from: spot(first, from), to: spot(last, to) };
}

/** Tramos de la página entre dos sitios. */
function ranges(doc: Node, from: Spot, to: Spot): { from: number; to: number; node: boolean }[] {
  const all = places(doc);
  const out = [];
  for (let text = from.text; text <= to.text && text < all.length; text++) {
    const { node, pos } = all[text];
    if (!node.isTextblock) {
      out.push({ from: pos, to: pos + node.nodeSize, node: true });
      continue;
    }
    const at = (offset: number) => pos + 1 + Math.min(node.content.size, lead(node) + offset);
    const start = text === from.text && from.at !== null ? at(from.at) : pos + 1;
    const end = text === to.text && to.at !== null ? at(to.at) : pos + 1 + node.content.size;
    if (end > start) out.push({ from: start, to: end, node: false });
  }
  return out;
}

const key = new PluginKey<DecorationSet>("counterpart");

/** Marca en la página lo seleccionado en el código; `null` quita la marca. */
export function mark(tr: Transaction, found: [Spot, Spot] | null): Transaction {
  return tr.setMeta(key, { found }).setMeta("addToHistory", false);
}

/** Lleva a la vista lo marcado, sin mover el cursor ni quitar el foco al código. */
export function showMark(view: EditorView): void {
  const [first] = (key.getState(view.state)?.find() ?? []).sort((a, b) => a.from - b.from);
  if (!first) return;
  const scroller = view.dom.closest(".scroller");
  const dom = view.nodeDOM(first.from) ?? view.domAtPos(first.from).node;
  const element = dom instanceof Element ? dom : dom.parentElement;
  if (!scroller || !element) return;
  // Lejos de la pantalla los bloques no se maquetan: primero se acerca y luego se mide.
  if (element.getBoundingClientRect().height === 0) element.scrollIntoView({ block: "center" });
  const target = view.dom.querySelector(".counterpart")?.getBoundingClientRect() ?? element.getBoundingClientRect();
  const area = scroller.getBoundingClientRect();
  if (target.top < area.top + 40 || Math.min(target.bottom, target.top + 80) > area.bottom - 20) {
    scroller.scrollTop += target.top - area.top - area.height / 3;
  }
}

/** `onSelect`: lo seleccionado en la página cambió y la página tiene el foco. */
export function counterpartPlugin(onSelect: () => void): Plugin<DecorationSet> {
  return new Plugin<DecorationSet>({
    key,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, old) {
        const meta = tr.getMeta(key) as { found: [Spot, Spot] | null } | undefined;
        if (!meta) {
          // Al seleccionar en la página manda ella.
          if (tr.selectionSet && !tr.docChanged && old !== DecorationSet.empty) return DecorationSet.empty;
          return old.map(tr.mapping, tr.doc);
        }
        if (!meta.found) return DecorationSet.empty;
        const attrs = { class: "counterpart" };
        return DecorationSet.create(
          tr.doc,
          ranges(tr.doc, ...meta.found).map(({ from, to, node }) =>
            node ? Decoration.node(from, to, attrs) : Decoration.inline(from, to, attrs),
          ),
        );
      },
    },
    props: { decorations: (state) => key.getState(state) },
    view: () => ({
      update(view, before) {
        if (view.state.selection.eq(before.selection)) return;
        // También el cursor junto a una imagen, que no es ni texto ni bloque.
        if (view.hasFocus()) onSelect();
      },
    }),
  });
}
