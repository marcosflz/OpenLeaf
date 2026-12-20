import { describe, expect, it } from "vitest";
import type { Place } from "../api";
import { breaksOf } from "./lines";
import { schema } from "./schema";

// Cada letra mide 10: los anchos se calculan a mano.
const measure = (text: string) => text.length * 10;
const place = (words: [number, number][]): Place => ({
  kind: "paragraph",
  lines: words.map((_, i) => [0, i * 12]),
  words: words.map(([count, last]) => ({ count, last })),
  indent: 0,
  left: 0,
  areas: [],
  floating: false,
  rule: 0,
});
const paragraph = (...content: (string | { latex: string })[]) =>
  schema.node(
    "paragraph",
    null,
    content.map((item) =>
      typeof item === "string" ? schema.text(item) : schema.node("raw_inline", item),
    ),
  );
const cuts = (node: ReturnType<typeof paragraph>, words: [number, number][]) =>
  breaksOf(node, place(words), 1, 200, measure)?.breaks;

describe("cortes de línea", () => {
  it("corta entre palabras y con guion", () => {
    expect(cuts(paragraph("uno dos tres"), [[2, 30], [1, 40]])).toEqual([{ offset: 8, hyphen: false }]);
    // «tres» partida en «tr-» y «es».
    expect(cuts(paragraph("uno dos tres"), [[3, 30], [1, 20]])).toEqual([{ offset: 10, hyphen: true }]);
  });

  it("cuenta una fórmula como una palabra", () => {
    const node = paragraph("uno ", { latex: "$a + b$" }, " dos tres");
    expect(cuts(node, [[2, 99], [2, 40]])).toEqual([{ offset: 6, hyphen: false }]);
  });

  it("los saltos escritos separan tramos", () => {
    const node = paragraph("uno dos", { latex: "\\\\[5pt]" }, "tres cuatro cinco");
    expect(cuts(node, [[2, 30], [2, 60], [1, 50]])).toEqual([
      { offset: 8, hyphen: false, forced: true, squeeze: 0 },
      { offset: 20, hyphen: false },
    ]);
    // Una línea no puede pasar por encima de uno.
    expect(cuts(node, [[3, 40], [2, 50]])).toBeUndefined();
  });

  it("no adivina si las palabras no cuadran", () => {
    expect(cuts(paragraph("uno dos tres"), [[1, 30], [1, 40]])).toBeUndefined();
    expect(cuts(paragraph("uno dos tres"), [[2, 77], [1, 40]])).toBeUndefined();
  });
});
