import type { Node } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { describe, expect, it } from "vitest";
import { replaceContent } from "./replace";
import { schema } from "./schema";

const p = (text: string) => schema.node("paragraph", null, text ? schema.text(text) : []);
const box = (args: string, ...texts: string[]) => schema.node("box", { args }, texts.map(p));
const row = (...boxes: Node[]) => schema.node("columns", null, boxes);
const doc = (...blocks: Node[]) => schema.node("doc", null, blocks);

const check = (from: Node, to: Node) => {
  const { tr } = EditorState.create({ doc: from });
  const out = replaceContent(tr, to).doc;
  out.check();
  expect(out.toJSON()).toEqual(to.toJSON());
};

describe("cambio mínimo entre documentos", () => {
  const before = doc(row(box("a", "Uno", "Dos", "Portafolio"), box("b", "Nombre", "Vida larga", "Estudios")), p("Fin"));

  it("no funde dos columnas cuando el cambio va de una a otra", () => {
    const after = doc(row(box("a", "Uno", "Dos"), box("b", "Nombre", "Vida", "Estudios")), p("Fin"));
    check(before, after);
    check(after, before);
  });

  it("acierta con filas, columnas y párrafos que aparecen, desaparecen o se unen", () => {
    const all = [
      before,
      doc(p("Uno"), p("Fin")),
      doc(p("Fin")),
      doc(row(box("a", "Uno", "Dos", "Portafolio", "Nombre", "Vida larga", "Estudios")), p("Fin")),
      doc(row(box("a", "Uno"), box("c", "Dos")), row(box("b", "Estudios")), p("Final")),
      doc(p("aa"), p("a"), p("aa")),
      doc(p("aa"), p("aa")),
    ];
    for (const from of all) for (const to of all) check(from, to);
  });

  it("conserva lo que no cambia", () => {
    const { tr } = EditorState.create({ doc: before });
    replaceContent(tr, doc(before.child(0), p("Final")));
    expect(tr.mapping.map(5)).toBe(5);
    expect(tr.doc.child(0)).toBe(before.child(0));
  });
});
