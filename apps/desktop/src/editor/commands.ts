import {
  chainCommands,
  lift,
  selectAll,
  setBlockType,
  toggleMark,
  wrapIn,
} from "prosemirror-commands";
import { Fragment, type Mark, type MarkType, type Node, type NodeType } from "prosemirror-model";
import { liftListItem, sinkListItem, wrapInList } from "prosemirror-schema-list";
import { AllSelection, type Command, type EditorState, TextSelection } from "prosemirror-state";
import { schema } from "./schema";
import { points, STEPS } from "./sizes";

const { nodes, marks } = schema;

export type Style =
  | "normal"
  | "heading1"
  | "heading2"
  | "heading3"
  | "title"
  | "abstract"
  | "quote";

export type Align = "left" | "center" | "right" | null;

/** Ancestro más cercano que cumple la condición: nodo y posición. */
function ancestor(state: EditorState, test: (node: Node) => boolean): [Node, number] | null {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    if (test($from.node(depth))) return [$from.node(depth), $from.before(depth)];
  }
  return null;
}

const inside = (state: EditorState, type: NodeType) => ancestor(state, (n) => n.type === type);

const isList = (node: Node) => node.type === nodes.bullet_list || node.type === nodes.ordered_list;

export function currentStyle(state: EditorState, chapters: boolean): Style {
  const { parent } = state.selection.$from;
  if (parent.type === nodes.heading) {
    const level = Math.min(3, Math.max(1, parent.attrs.level + (chapters ? 1 : 0)));
    return `heading${level as 1 | 2 | 3}`;
  }
  if (inside(state, nodes.title_block)) return "title";
  if (inside(state, nodes.abstract)) return "abstract";
  return inside(state, nodes.quote) ? "quote" : "normal";
}

/** Saca la selección de citas y resúmenes. */
const unwrap: Command = (state, dispatch, view) =>
  inside(state, nodes.quote) || inside(state, nodes.abstract) ? lift(state, dispatch, view) : false;

/** Lleva el cursor a la portada y la crea si no existe. */
const goToTitle: Command = (state, dispatch) => {
  let found = -1;
  state.doc.forEach((node, offset) => {
    if (node.type === nodes.title_block) found = offset;
  });
  if (!dispatch) return true;
  const { tr } = state;
  if (found < 0) {
    // Si el cursor está en un párrafo suelto, su texto pasa a ser el título.
    const { $from } = state.selection;
    const reuse = $from.depth === 1 && $from.parent.type === nodes.paragraph;
    const title = nodes.doc_title.create(null, reuse ? $from.parent.content : Fragment.empty);
    const date = nodes.doc_date.create(null, nodes.raw_inline.create({ latex: "\\today" }));
    const block = nodes.title_block.create(null, [title, nodes.doc_author.create(), date]);
    if (reuse) {
      const last = state.doc.childCount === 1;
      tr.replaceWith($from.before(), $from.after(), last ? [block, nodes.paragraph.create()] : block);
      found = $from.before();
    } else {
      tr.insert(0, block);
      found = 0;
    }
  }
  const end = found + 2 + tr.doc.nodeAt(found)!.firstChild!.content.size;
  dispatch(tr.setSelection(TextSelection.create(tr.doc, end)).scrollIntoView());
  return true;
};

export function setStyle(style: Style, chapters: boolean): Command {
  if (style === "title") return goToTitle;
  if (style === "abstract" || style === "quote") {
    const type = nodes[style];
    return (state, dispatch, view) => {
      if (inside(state, type)) return lift(state, dispatch, view);
      if (state.selection.$from.parent.type === nodes.heading) {
        // Un encabezado no cabe en una cita: antes pasa a ser texto normal.
        return setBlockType(nodes.paragraph)(
          state,
          dispatch &&
            ((tr) => {
              wrapIn(type)(state.apply(tr), (wrap) => {
                wrap.steps.forEach((step) => tr.step(step));
                dispatch(tr);
              });
            }),
        );
      }
      return wrapIn(type)(state, dispatch, view);
    };
  }
  if (style === "normal") return chainCommands(setBlockType(nodes.paragraph), unwrap);
  const level = Number(style.at(-1)) - (chapters ? 1 : 0);
  return setBlockType(nodes.heading, { level });
}

export function currentAlign(state: EditorState): Align | undefined {
  const { parent } = state.selection.$from;
  return parent.type === nodes.paragraph ? parent.attrs.align : undefined;
}

export function setAlign(align: Align): Command {
  return (state, dispatch) => {
    const { tr } = state;
    let applies = false;
    for (const { $from, $to } of state.selection.ranges) {
      state.doc.nodesBetween($from.pos, $to.pos, (node, pos) => {
        if (node.type !== nodes.paragraph) return;
        applies = true;
        if (node.attrs.align !== align) tr.setNodeAttribute(pos, "align", align);
      });
    }
    if (applies) dispatch?.(tr);
    return applies;
  };
}

export function currentList(state: EditorState): "bullet" | "ordered" | null {
  const list = ancestor(state, isList)?.[0];
  return list ? (list.type === nodes.bullet_list ? "bullet" : "ordered") : null;
}

/** Pone, quita o cambia de tipo la lista. */
export function toggleList(kind: "bullet" | "ordered"): Command {
  const type = kind === "bullet" ? nodes.bullet_list : nodes.ordered_list;
  return (state, dispatch, view) => {
    const list = ancestor(state, isList);
    if (!list) return wrapInList(type)(state, dispatch);
    if (list[0].type === type) return liftListItem(nodes.list_item)(state, dispatch, view);
    dispatch?.(state.tr.setNodeMarkup(list[1], type));
    return true;
  };
}

export const indent: Command = sinkListItem(nodes.list_item);
export const outdent: Command = liftListItem(nodes.list_item);

const CHARACTER: MarkType[] = Object.values(marks);

export const clearFormatting: Command = (state, dispatch) => {
  const { from, to, empty } = state.selection;
  if (empty) return false;
  const { tr } = state;
  CHARACTER.forEach((type) => tr.removeMark(from, to, type));
  dispatch?.(tr);
  return true;
};

/** Pone o quita una marca con valor en la selección, o para lo siguiente que se escriba. */
function setValue(type: MarkType, value: string | null): Command {
  return (state, dispatch) => {
    const { empty, ranges } = state.selection;
    const mark = value ? type.create({ value }) : null;
    const { tr } = state;
    if (empty) {
      if (mark) tr.addStoredMark(mark);
      else tr.removeStoredMark(type);
    }
    for (const { $from, $to } of empty ? [] : ranges) {
      if (mark) tr.addMark($from.pos, $to.pos, mark);
      else tr.removeMark($from.pos, $to.pos, type);
    }
    dispatch?.(tr);
    return true;
  };
}

export const setColor = (value: string | null) => setValue(marks.color, value);
export const setHighlight = (value: string | null) => setValue(marks.highlight, value);

/** Ajustes del documento entero: atributos del nodo raíz que Rust escribe en el preámbulo. */
export type Setting =
  | "language"
  | "font"
  | "size"
  | "spacing"
  | "paper"
  | "orientation"
  | "margins"
  | "indent"
  | "gap"
  | "headings"
  | "numbers";

export function setDocument(name: Setting, value: string | number | null): Command {
  return setDocuments({ [name]: value });
}

/** Márgenes «Normal», en centímetros: arriba, abajo, izquierda y derecha. */
export const NORMAL_MARGINS = "2.5,2.5,3,3";

/**
 * Cambia varios ajustes a la vez, en un solo paso de deshacer. Nada cambia si alguno lo fija
 * el propio documento. Papel u orientación con los márgenes de la clase fijan los «Normal»:
 * `geometry` los calcularía de otra forma.
 */
export function setDocuments(values: Partial<Record<Setting, string | number | null>>): Command {
  return (state, dispatch) => {
    const names = Object.keys(values) as Setting[];
    if (names.some((name) => state.doc.attrs[name] === null && name !== "language")) return false;
    let tr = state.tr;
    for (const name of names) tr = tr.setDocAttribute(name, values[name]);
    const page = names.includes("paper") || names.includes("orientation");
    if (page && state.doc.attrs.margins === "" && !names.includes("margins")) {
      tr = tr.setDocAttribute("margins", NORMAL_MARGINS);
    }
    dispatch?.(tr);
    return true;
  };
}

/** Tamaño en puntos. Sobre todo el documento cambia el cuerpo si la clase lo admite. */
export function setSize(value: number): Command {
  return (state, dispatch) => {
    const body: number | null = state.doc.attrs.size;
    const whole =
      state.selection instanceof AllSelection ||
      (state.selection.from <= 1 && state.selection.to >= state.doc.content.size - 1);
    const { tr } = state;
    if (whole && body !== null && [10, 11, 12].includes(value)) {
      tr.setDocAttribute("size", value).removeMark(0, tr.doc.content.size, marks.size);
      dispatch?.(tr);
      return true;
    }
    const plain = body !== null && Math.abs(value - body) < 0.01;
    return setValue(marks.size, plain ? null : String(value))(state, dispatch);
  };
}

/** Tamaño de la selección, o `null` si mezcla varios. */
export function currentSize(state: EditorState, body: number): number | null {
  const { from, to, empty, $from } = state.selection;
  const of = (list: readonly Mark[]) => {
    const mark = marks.size.isInSet(list);
    return mark ? points(mark.attrs.value, body) : body;
  };
  if (empty) return of(state.storedMarks ?? $from.marks());
  const found = new Set<number>();
  state.doc.nodesBetween(from, to, (node) => {
    if (node.isText) found.add(of(node.marks));
  });
  return found.size === 1 ? [...found][0] : null;
}

/** Siguiente tamaño de la lista hacia arriba o hacia abajo (Ctrl+Mayús+> y <). */
export function stepSize(up: boolean, body: number): Command {
  return (state, dispatch) => {
    const now = currentSize(state, body) ?? body;
    const next = up ? STEPS.find((step) => step > now + 0.01) : STEPS.findLast((step) => step < now - 0.01);
    return next === undefined ? false : setSize(next)(state, dispatch);
  };
}

/** Numera o deja sin número el título que contiene el cursor. */
export const toggleNumbered: Command = (state, dispatch) => {
  const { parent, depth } = state.selection.$from;
  if (parent.type !== nodes.heading) return false;
  const pos = state.selection.$from.before(depth);
  dispatch?.(state.tr.setNodeAttribute(pos, "numbered", !parent.attrs.numbered));
  return true;
};

export type Case = "sentence" | "lower" | "upper" | "title";

/** Cambia mayúsculas y minúsculas sin perder el formato. */
export function changeCase(kind: Case): Command {
  return (state, dispatch) => {
    const { from, to, empty } = state.selection;
    if (empty) return false;
    const { tr } = state;
    let start = true;
    state.doc.nodesBetween(from, to, (node, pos) => {
      if (node.isTextblock) start = true;
      if (!node.isText) return;
      const a = Math.max(from, pos);
      const b = Math.min(to, pos + node.nodeSize);
      const text = node.text!.slice(a - pos, b - pos);
      let next = "";
      for (const c of text) {
        const capital =
          kind === "upper" || (start && (kind === "sentence" || kind === "title"));
        const changed = capital ? c.toLocaleUpperCase("es") : c.toLocaleLowerCase("es");
        // «ß» → «SS» movería las posiciones: se deja como está.
        next += changed.length === c.length ? changed : c;
        if (/[\p{L}\p{N}]/u.test(c)) start = false;
        else if (kind === "title" && /\s/.test(c)) start = true;
        else if (kind === "sentence" && /[.!?]/.test(c)) start = true;
      }
      if (next !== text) tr.replaceWith(a, b, schema.text(next, node.marks));
    });
    tr.setSelection(TextSelection.create(tr.doc, from, to));
    dispatch?.(tr);
    return true;
  };
}

export const commands = {
  strong: toggleMark(marks.strong),
  em: toggleMark(marks.em),
  underline: toggleMark(marks.underline),
  strike: toggleMark(marks.strike),
  sub: toggleMark(marks.sub),
  sup: toggleMark(marks.sup),
  code: toggleMark(marks.code),
  selectAll,
};

export type MarkName = Exclude<keyof typeof commands, "selectAll">;
