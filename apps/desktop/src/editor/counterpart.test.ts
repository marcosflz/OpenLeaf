import { Node } from "prosemirror-model";
import { EditorState, NodeSelection, TextSelection } from "prosemirror-state";
import { describe, expect, it } from "vitest";
import { counterpartPlugin, mark, places, selected } from "./counterpart";
import { schema } from "./schema";

const text = (value: string) => ({ type: "paragraph", content: value ? [{ type: "text", text: value }] : [] });
const doc = Node.fromJSON(schema, {
  type: "doc",
  content: [
    text(""),
    text("  Uno dos"),
    { type: "raw_block", attrs: { latex: "\\[ x \\]" } },
    { type: "bullet_list", content: [{ type: "list_item", content: [text("tres")] }] },
    text(" "),
    text("cuatro"),
  ],
});
const at = (value: string) => {
  let found = -1;
  doc.descendants((node, pos) => {
    if (node.isText && node.text!.includes(value)) found = pos + node.text!.indexOf(value);
  });
  return found;
};

describe("selección en las dos vistas", () => {
  it("cuenta los textos sin los vacíos", () => {
    expect(places(doc).map(({ node }) => node.textContent.trim())).toEqual([
      "Uno dos", "\\[ x \\]", "tres", "cuatro",
    ]);
  });

  it("dice qué hay seleccionado", () => {
    const state = EditorState.create({ doc });
    const select = (from: number, to: number) => state.apply(state.tr.setSelection(TextSelection.create(doc, from, to)));
    const dos = at("dos");
    // Los espacios del principio no están en el código.
    expect(selected(select(dos, dos + 3))).toEqual({ from: { text: 0, at: 4 }, to: { text: 0, at: 7 } });
    expect(selected(select(dos, at("tres") + 2))).toEqual({ from: { text: 0, at: 4 }, to: { text: 2, at: 2 } });
    expect(selected(select(dos, dos))).toBeNull();
    expect(selected(select(dos, dos), true)).toEqual({ from: { text: 0, at: null }, to: { text: 0, at: null } });
    const node = state.apply(state.tr.setSelection(NodeSelection.create(doc, places(doc)[1].pos)));
    expect(selected(node)).toEqual({ from: { text: 1, at: null }, to: { text: 1, at: null } });
  });

  it("marca lo que le dicen y lo quita al seleccionar aquí", () => {
    const plugin = counterpartPlugin(() => undefined);
    const state = EditorState.create({ doc, plugins: [plugin] });
    const marked = state.apply(mark(state.tr, [{ text: 0, at: 4 }, { text: 2, at: 2 }]));
    expect(plugin.getState(marked)!.find().map(({ from, to }) => doc.textBetween(from, to, "", "·")).sort()).toEqual(["dos", "tr", "·"]);
    const after = marked.apply(marked.tr.setSelection(TextSelection.create(doc, at("cuatro"))));
    expect(plugin.getState(after)!.find()).toEqual([]);
  });
});
