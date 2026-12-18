import { EditorState } from "prosemirror-state";
import { describe, expect, it } from "vitest";
import { acceptHunk, diffBlocks, diffInline, rejectHunk, reviewOf, reviewPlugin, startReview } from "./review";
import { schema } from "./schema";

const doc = (...text: string[]) =>
  schema.node(
    "doc",
    null,
    text.map((t) => schema.node("paragraph", null, t ? schema.text(t) : [])),
  );

const reviewing = (from: string[], to: string[]) => {
  const state = EditorState.create({ doc: doc(...from), plugins: [reviewPlugin({ accept() {}, reject() {} })] });
  return state.apply(startReview(state.tr, doc(...to)));
};

describe("revisión en la página", () => {
  it("agrupa los cambios por bloques y deja fuera lo igual", () => {
    const hunks = diffBlocks(doc("a", "b", "c", "d"), doc("a", "B", "c", "d", "e"));
    expect(hunks.map(({ a, a2, b, b2 }) => [a, a2, b, b2])).toEqual([
      [1, 2, 1, 2],
      [4, 4, 4, 5],
    ]);
  });

  it("dentro de un párrafo marca solo las palabras que cambian", () => {
    const [a, b] = [doc("El gato come pescado.").child(0), doc("El perro come pescado fresco.").child(0)];
    const spans = diffInline(a, b)!;
    const text = (node: typeof a, from: number, to: number) => node.textBetween(from, to);
    expect(spans.map(([fa, ta, fb, tb]) => [text(a, fa, ta), text(b, fb, tb)])).toEqual([
      ["gato", "perro"],
      ["pescado.", "pescado fresco."],
    ]);
  });

  it("aceptar un cambio lo aplica y descartarlo lo quita de la propuesta", () => {
    let state = reviewing(["uno", "dos", "tres"], ["uno", "DOS", "tres", "cuatro"]);
    expect(reviewOf(state)!.hunks).toHaveLength(2);
    state = state.apply(acceptHunk(state, 0)!);
    expect(state.doc.textContent).toBe("unoDOStres");
    expect(reviewOf(state)!.hunks).toHaveLength(1);
    state = state.apply(rejectHunk(state, 0)!);
    expect(state.doc.textContent).toBe("unoDOStres");
    expect(reviewOf(state)!.hunks).toHaveLength(0);
  });
});
