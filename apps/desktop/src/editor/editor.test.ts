import { EditorState, TextSelection } from "prosemirror-state";
import { describe, expect, it, vi } from "vitest";
import { changeCase, currentStyle, setAlign, setStyle, toggleList } from "./commands";
import { formula } from "./formula";
import { schema } from "./schema";
import { Sync } from "./sync";

const doc = (...text: string[]) =>
  schema.node(
    "doc",
    null,
    text.map((t) => schema.node("paragraph", null, t ? schema.text(t) : [])),
  );

function run(state: EditorState, command: Parameters<typeof Object>[0]): EditorState {
  let next = state;
  expect(command(state, (tr: EditorState["tr"]) => (next = state.apply(tr)))).toBe(true);
  next.doc.check();
  return next;
}

const all = (state: EditorState) =>
  state.apply(
    state.tr.setSelection(TextSelection.create(state.doc, 1, state.doc.content.size - 1)),
  );

describe("comandos", () => {
  it("crea la portada con el texto del párrafo", () => {
    const state = run(EditorState.create({ doc: doc("Mi informe") }), setStyle("title", false));
    expect(state.doc.firstChild!.type.name).toBe("title_block");
    expect(state.doc.firstChild!.firstChild!.textContent).toBe("Mi informe");
    expect(state.doc.lastChild!.type.name).toBe("paragraph");
    expect(currentStyle(state, false)).toBe("title");
  });

  it("numera capítulos como Título 1 cuando la clase los tiene", () => {
    const state = run(EditorState.create({ doc: doc("a") }), setStyle("heading1", true));
    expect(state.doc.firstChild!.attrs.level).toBe(0);
    expect(currentStyle(state, true)).toBe("heading1");
  });

  it("convierte un título en cita", () => {
    const heading = run(EditorState.create({ doc: doc("a") }), setStyle("heading1", false));
    const state = run(heading, setStyle("quote", false));
    expect(state.doc.toString()).toBe('doc(quote(paragraph("a")))');
    expect(run(state, setStyle("normal", false)).doc.childCount).toBe(1);
  });

  it("alinea y lista varios párrafos a la vez", () => {
    let state = all(EditorState.create({ doc: doc("a", "b") }));
    state = run(state, setAlign("center"));
    expect(state.doc.child(1).attrs.align).toBe("center");
    state = run(state, toggleList("bullet"));
    expect(state.doc.childCount).toBe(1);
    state = run(state, toggleList("ordered"));
    expect(state.doc.firstChild!.type.name).toBe("ordered_list");
    expect(run(state, toggleList("ordered")).doc.childCount).toBe(2);
  });

  it("cambia mayúsculas con acentos", () => {
    const state = all(EditorState.create({ doc: doc("el ñandú. otra vez") }));
    expect(run(state, changeCase("upper")).doc.textContent).toBe("EL ÑANDÚ. OTRA VEZ");
    expect(run(state, changeCase("sentence")).doc.textContent).toBe("El ñandú. Otra vez");
    expect(run(state, changeCase("title")).doc.textContent).toBe("El Ñandú. Otra Vez");
  });
});

describe("fórmulas", () => {
  it("reconoce las formas de LaTeX", () => {
    expect(formula("$x^2$")).toEqual({ tex: "x^2", display: false, numbered: false });
    expect(formula("\\[ a \\]")?.display).toBe(true);
    expect(formula("\\begin{equation}\\label{e}\n a\\end{equation}")).toMatchObject({
      tex: "\n a",
      numbered: true,
    });
    expect(formula("\\begin{align*}a&=b\\end{align*}")?.numbered).toBe(false);
    expect(formula("\\begin{tabular}{l}a\\end{tabular}")).toBeNull();
  });
});

describe("envío", () => {
  it("agrupa cambios y no solapa envíos", async () => {
    vi.useFakeTimers();
    let active = 0;
    let sent = 0;
    const sync = new Sync(async () => {
      expect(++active).toBe(1);
      sent++;
      await new Promise((resolve) => setTimeout(resolve, 50));
      active--;
    });
    sync.touch();
    sync.touch();
    await vi.advanceTimersByTimeAsync(310);
    expect(sent).toBe(1);
    sync.touch();
    const done = sync.flush();
    await vi.advanceTimersByTimeAsync(200);
    await done;
    expect(sent).toBe(2);
    vi.useRealTimers();
  });
});
