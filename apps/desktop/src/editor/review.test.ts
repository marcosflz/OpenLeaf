import { EditorState } from "prosemirror-state";
import type { DecorationSet } from "prosemirror-view";
import { describe, expect, it } from "vitest";
import { acceptHunk, diffBlocks, diffInline, isRewrite, rejectHunk, reviewOf, reviewPlugin, startReview } from "./review";
import { schema } from "./schema";

const doc = (...text: string[]) =>
  schema.node(
    "doc",
    null,
    text.map((t) => schema.node("paragraph", null, t ? schema.text(t) : [])),
  );

const reviewing = (from: string[], to: string[]) => {
  const state = EditorState.create({ doc: doc(...from), plugins: [reviewPlugin({ accept() {}, reject() {}, toggle() {} })] });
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

describe("propuestas que rehacen el documento", () => {
  const many = (word: string) => Array.from({ length: 8 }, (_, i) => `${word} ${i}`);
  const row = (...columns: string[][]) =>
    schema.node("doc", null, [
      schema.node(
        "columns",
        null,
        columns.map((texts) => schema.node("box", { args: "{0.5\\textwidth}" }, texts.map((t) => schema.node("paragraph", null, schema.text(t))))),
      ),
    ]);
  const open = (from: ReturnType<typeof doc>, to: ReturnType<typeof doc>) => {
    const state = EditorState.create({ doc: from, plugins: [reviewPlugin({ accept() {}, reject() {}, toggle() {} })] });
    return state.apply(startReview(state.tr, to));
  };

  it("se leen enteras en lugar de tachadas", () => {
    expect(isRewrite(reviewing(many("viejo"), many("nuevo")))).toBe(true);
    expect(isRewrite(reviewing(["a", ...many("igual")], ["b", ...many("igual")]))).toBe(false);
    expect(isRewrite(open(doc("hola"), row(["uno"], ["dos"])))).toBe(true);
  });

  it("un retoque dentro de una columna se marca allí", () => {
    const state = open(row(["uno", "dos"], ["tres"]), row(["uno", "dos y medio"], ["tres"]));
    expect(isRewrite(state)).toBe(false);
    const found = state.plugins[0].props.decorations!.call(state.plugins[0], state) as DecorationSet;
    const marked = found.find(undefined, undefined, (spec) => !String(spec.key).startsWith("review-buttons"));
    expect(marked.length).toBeGreaterThan(0);
    // Nada fuera del segundo párrafo de la primera columna.
    expect(Math.min(...marked.map((item) => item.from))).toBe(7);
    expect(Math.max(...marked.map((item) => item.to))).toBe(12);
  });
});
