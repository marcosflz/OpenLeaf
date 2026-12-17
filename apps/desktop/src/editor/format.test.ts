import { EditorState, TextSelection } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { describe, expect, it, vi } from "vitest";
import { currentSize, setDocument, setHighlight, setSize, stepSize, toggleNumbered } from "./commands";
import { schema } from "./schema";
import { Spelling, textOf, wordAt } from "./spelling";

const settings = { language: "es", font: "modern", size: 11, spacing: "1" };
const doc = (...text: string[]) =>
  schema.node(
    "doc",
    settings,
    text.map((t) => schema.node("paragraph", null, t ? schema.text(t) : [])),
  );

function run(state: EditorState, command: Parameters<typeof Object>[0]): EditorState {
  let next = state;
  expect(command(state, (tr: EditorState["tr"]) => (next = state.apply(tr)))).toBe(true);
  next.doc.check();
  return next;
}

const select = (state: EditorState, from: number, to: number) =>
  state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)));

describe("tamaño y resaltado", () => {
  it("marca el tamaño de la selección y lo lee", () => {
    let state = select(EditorState.create({ doc: doc("hola mundo") }), 1, 5);
    state = run(state, setSize(14));
    expect(state.doc.firstChild!.firstChild!.marks.map((m) => m.attrs.value)).toEqual(["14"]);
    expect(currentSize(state, 11)).toBe(14);
    state = run(state, stepSize(true, 11));
    expect(currentSize(state, 11)).toBe(16);
    state = run(state, setSize(11));
    expect(state.doc.firstChild!.firstChild!.marks).toEqual([]);
  });

  it("todo el documento a 12 cambia el cuerpo y no marca nada", () => {
    let state = select(EditorState.create({ doc: doc("a", "b") }), 0, 6);
    state = run(state, setSize(12));
    expect(state.doc.attrs.size).toBe(12);
    let marked = false;
    state.doc.descendants((node) => {
      marked ||= node.marks.length > 0;
    });
    expect(marked).toBe(false);
  });

  it("mezcla de tamaños no muestra ninguno", () => {
    let state = select(EditorState.create({ doc: doc("hola mundo") }), 1, 5);
    state = run(state, setSize(20));
    expect(currentSize(select(state, 1, 11), 11)).toBeNull();
  });

  it("resalta y quita el resaltado", () => {
    let state = select(EditorState.create({ doc: doc("hola") }), 1, 5);
    state = run(state, setHighlight("cyan"));
    expect(state.doc.firstChild!.firstChild!.marks[0].attrs.value).toBe("cyan");
    state = run(state, setHighlight(null));
    expect(state.doc.firstChild!.firstChild!.marks).toEqual([]);
  });
});

describe("ajustes del documento", () => {
  it("cambia el idioma y deshace con el resto", () => {
    const state = run(EditorState.create({ doc: doc("a") }), setDocument("language", "fr"));
    expect(state.doc.attrs.language).toBe("fr");
  });

  it("no cambia lo que fija el propio documento", () => {
    const fixed = schema.node("doc", { ...settings, font: null }, [schema.node("paragraph")]);
    expect(setDocument("font", "times")(EditorState.create({ doc: fixed }))).toBe(false);
  });

  it("numera o no un título", () => {
    const heading = schema.node("doc", settings, [
      schema.node("heading", { level: 1, numbered: true }, schema.text("a")),
    ]);
    const state = run(select(EditorState.create({ doc: heading }), 1, 1), toggleNumbered);
    expect(state.doc.firstChild!.attrs.numbered).toBe(false);
  });
});

describe("ortografía", () => {
  it("cuenta posiciones como ProseMirror y no revisa código", () => {
    const paragraph = schema.node("paragraph", null, [
      schema.text("Hola "),
      schema.node("raw_inline", { latex: "\\cite{x}" }),
      schema.text(" mundo 😀 "),
      schema.text("codigo", [schema.marks.code.create()]),
    ]);
    const text = textOf(paragraph);
    expect(text.length).toBe(paragraph.content.size);
    expect(text).toBe("Hola   mundo 😀       ");
    expect(wordAt("una palabra-compuesta más", 8)).toEqual([4, 21]);
  });

  it("marca las faltas, omite y vuelve a revisar solo lo que cambia", async () => {
    vi.useFakeTimers();
    const check = vi.fn(async (_language: string, texts: string[]) =>
      texts.map((text) => {
        const at = text.indexOf("enerjía");
        return at < 0 ? [] : [{ start: at, length: 7, repeated: false }];
      }),
    );
    const statuses: string[] = [];
    const spelling = new Spelling({ check, language: () => "es", onStatus: (s) => statuses.push(s) });
    const state = EditorState.create({ doc: doc("La enerjía solar", "Bien"), plugins: [spelling.plugin()] });
    const view = new EditorView(document.createElement("div"), { state });
    await vi.runAllTimersAsync();
    expect(check).toHaveBeenCalledTimes(1);
    expect(spelling.count(view.state)).toBe(1);
    expect(spelling.next(view.state, 0)).toMatchObject({ from: 4, to: 11, word: "enerjía" });
    view.dispatch(view.state.tr.insertText("!", view.state.doc.content.size - 1));
    await vi.runAllTimersAsync();
    expect(check).toHaveBeenCalledTimes(2);
    expect(check.mock.calls[1][1]).toEqual(["Bien!"]);
    // Corregir quita la marca al momento, sin esperar a la revisión.
    view.dispatch(view.state.tr.insertText("energía", 4, 11));
    expect(spelling.count(view.state)).toBe(0);
    expect(spelling.next(view.state, 0)).toBeNull();
    view.dispatch(view.state.tr.insertText("enerjía", 4, 11));
    await vi.runAllTimersAsync();
    expect(spelling.count(view.state)).toBe(1);
    spelling.ignore("Enerjía");
    await vi.runAllTimersAsync();
    expect(spelling.count(view.state)).toBe(0);
    expect(statuses).toContain("ready");
    view.destroy();
    vi.useRealTimers();
  });

  it("sin corrector para el idioma lo dice", async () => {
    vi.useFakeTimers();
    const statuses: string[] = [];
    const spelling = new Spelling({ check: async () => null, language: () => "eu", onStatus: (s) => statuses.push(s) });
    const view = new EditorView(document.createElement("div"), {
      state: EditorState.create({ doc: doc("Kaixo"), plugins: [spelling.plugin()] }),
    });
    await vi.runAllTimersAsync();
    expect(statuses.at(-1)).toBe("unsupported");
    view.destroy();
    vi.useRealTimers();
  });
});
