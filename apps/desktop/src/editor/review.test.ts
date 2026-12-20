import { EditorState } from "prosemirror-state";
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
  const state = EditorState.create({ doc: doc(...from), plugins: [reviewPlugin({ accept() {}, reject() {}, show() {} })] });
  return state.apply(startReview(state.tr, doc(...to)));
};

describe("revisión en la página", () => {
  it("cada bloque es un cambio y lo igual queda fuera", () => {
    const hunks = diffBlocks(doc("a", "b", "c", "d"), doc("a", "B", "c", "d", "e", "f"));
    expect(hunks.map(({ kind, from, to }) => [kind, from, to])).toEqual([
      ["change", 3, 6],
      ["add", 12, 12],
      ["add", 12, 12],
    ]);
  });

  it("dos retoques lejanos del mismo párrafo se deciden por separado", () => {
    let state = reviewing(
      ["El gato come pescado fresco todas las mañanas muy temprano."],
      ["El perro come pescado fresco todas las mañanas muy tarde."],
    );
    expect(reviewOf(state)!.hunks).toHaveLength(2);
    state = state.apply(acceptHunk(state, 1)!);
    state = state.apply(rejectHunk(state, 0)!);
    expect(state.doc.textContent).toBe("El gato come pescado fresco todas las mañanas muy tarde.");
    expect(reviewOf(state)!.hunks).toHaveLength(0);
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
  const many = (word: string) => Array.from({ length: 8 }, (_, i) => `${word}${i}`);
  const row = (...columns: string[][]) =>
    schema.node("doc", null, [
      schema.node(
        "columns",
        null,
        columns.map((texts) => schema.node("box", { args: "{0.5\\textwidth}" }, texts.map((t) => schema.node("paragraph", null, schema.text(t))))),
      ),
    ]);
  const open = (from: ReturnType<typeof doc>, to: ReturnType<typeof doc>) => {
    const state = EditorState.create({ doc: from, plugins: [reviewPlugin({ accept() {}, reject() {}, show() {} })] });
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
    const [hunk, ...more] = reviewOf(state)!.hunks;
    expect(more).toHaveLength(0);
    // Dentro del segundo párrafo de la primera columna.
    expect([hunk.from, hunk.to]).toEqual([11, 11]);
    expect(state.apply(acceptHunk(state, 0)!).doc.eq(reviewOf(state)!.target)).toBe(true);
  });
});

describe("unas columnas nuevas, por partes", () => {
  const p = (text: string) => schema.node("paragraph", null, text ? schema.text(text) : []);
  const raw = (latex: string) => schema.node("raw_block", { latex });
  const item = (text: string) => schema.node("list_item", null, [p(text)]);
  const box = (args: string, ...content: ReturnType<typeof p>[]) => schema.node("box", { args }, content);
  const list = (...texts: string[]) => schema.node("bullet_list", null, texts.map(item));
  const heading = (text: string) => schema.node("heading", { level: 1, numbered: false }, schema.text(text));
  const cv = schema.node("doc", null, [
    schema.node("columns", null, [
      raw("\\noindent"),
      box("{5cm}", raw("\\small"), heading("Contacto"), p("Correo y teléfono."), list("Inglés", "Francés")),
      raw("\\hfill"),
      box("{9cm}", heading("Perfil"), p("Texto del perfil."), p("Más texto.")),
    ]),
    p("Pie de página."),
  ]);
  const open = (from: typeof cv, to: typeof cv) => {
    const state = EditorState.create({ doc: from, plugins: [reviewPlugin({ accept() {}, reject() {}, show() {} })] });
    return state.apply(startReview(state.tr, to));
  };
  const count = (state: EditorState) => reviewOf(state)!.hunks.length;

  it("se acepta solo una parte y lo demás sigue pendiente", () => {
    let state = open(doc(""), cv);
    expect(count(state)).toBe(7);
    state = state.apply(acceptHunk(state, 4)!);
    expect(state.doc.textBetween(0, state.doc.content.size, "", () => "")).toBe("Texto del perfil.");
    // El armazón ya está: las dos columnas con sus separadores.
    expect(state.doc.child(0).childCount).toBe(4);
    expect(count(state)).toBe(6);
    while (count(state)) state = state.apply(rejectHunk(state, 0)!);
    expect(state.doc.textBetween(0, state.doc.content.size, "", () => "")).toBe("Texto del perfil.");
  });

  it("un elemento nuevo de una lista es un cambio", () => {
    const state = open(
      schema.node("doc", null, [list("Uno", "Dos")]),
      schema.node("doc", null, [list("Uno", "Nuevo", "Dos")]),
    );
    expect(count(state)).toBe(1);
    expect(state.apply(acceptHunk(state, 0)!).doc.child(0).childCount).toBe(3);
  });

  it("aceptando todo en cualquier orden se llega a la propuesta; descartando, a nada", () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const pool = ["Contacto", "Uno dos tres cuatro", "Uno dos tres cinco", "El perfil largo de la persona", "Otra cosa", "Fin"];
    const text = () => pool[random(pool.length)];
    const block = (depth: number): ReturnType<typeof p> => {
      switch (random(depth ? 6 : 4)) {
        case 0:
          return heading(text());
        case 1:
          return list(...Array.from({ length: 1 + random(3) }, text));
        case 2:
          return raw("\\vspace{3pt}");
        case 4:
          return schema.node("columns", null, [box("{5cm}", ...blocks(depth - 1)), raw("\\hfill"), box("{6cm}", ...blocks(depth - 1))]);
        default:
          return p(text());
      }
    };
    const blocks = (depth: number) => Array.from({ length: 1 + random(4) }, () => block(depth));
    const clean = (node: typeof cv) => node.textBetween(0, node.content.size, "|", (leaf) => leaf.attrs.latex ?? "").replace(/\|+/g, "|").replace(/^\||\|$/g, "");
    for (let n = 0; n < 300; n++) {
      const [from, to] = [schema.node("doc", null, blocks(2)), schema.node("doc", null, blocks(2))];
      let state = open(from, to);
      for (let steps = 0; count(state); steps++) {
        expect(steps).toBeLessThan(80);
        state = state.apply(acceptHunk(state, random(count(state)))!);
      }
      expect(clean(state.doc)).toBe(clean(to));
      state.doc.check();
      state = open(from, to);
      for (let steps = 0; count(state); steps++) {
        expect(steps).toBeLessThan(80);
        state = state.apply(rejectHunk(state, random(count(state)))!);
      }
      expect(state.doc.eq(from)).toBe(true);
    }
  });
});
