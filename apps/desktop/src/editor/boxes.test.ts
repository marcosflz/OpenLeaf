import { EditorState, TextSelection } from "prosemirror-state";
import { describe, expect, it } from "vitest";
import { boxArgs, divide, overBoxes, parseBox, snap } from "./boxes";
import { unfloat } from "./objects";
import { schema } from "./schema";

const { nodes } = schema;
const paragraph = (text: string) => nodes.paragraph.create(null, text ? schema.text(text) : null);
const box = (text: string) => nodes.text_box.create(null, paragraph(text));

describe("medidas de un cuadro", () => {
  it("se leen y se escriben igual", () => {
    const args = "(2cm,3.5cm){6cm}{4cm}[F2F2F2][]";
    expect(parseBox(args)).toEqual({ x: 2, y: 3.5, width: 6, height: 4, fill: "F2F2F2", border: "" });
    expect(boxArgs(parseBox(args))).toBe(args);
    expect(boxArgs(parseBox("(20mm,1in){6cm}{4cm}"))).toBe("(2cm,2.54cm){6cm}{4cm}");
  });

  it("nunca empiezan antes de la hoja", () => {
    expect(boxArgs({ x: -1, y: 0.001, width: 3, height: 1, fill: "", border: "" })).toBe("(0cm,0cm){3cm}{1cm}");
  });
});

describe("repartir la hoja", () => {
  it("deja la separación solo entre cuadros", () => {
    const [left, right] = divide([[0, 0, 0.5, 1], [0.5, 0, 0.5, 1]], { x: 2, y: 3, width: 16, height: 20 });
    expect(left).toMatchObject({ x: 2, y: 3, width: 7.75, height: 20 });
    expect(right).toMatchObject({ x: 10.25, width: 7.75 });
  });
});

describe("guías", () => {
  it("atrae el borde más cercano", () => {
    expect(snap([1.9, 5], [2, 5.02], 0.2)).toEqual({ shift: expect.closeTo(0.02), guide: 5.02 });
    expect(snap([1], [2], 0.2)).toBeNull();
  });
});

describe("borrar y moverse por encima de los cuadros", () => {
  const doc = nodes.doc.create(null, [paragraph("Uno"), box("A"), box("B"), paragraph("Dos")]);
  const at = (pos: number) => EditorState.create({ doc, selection: TextSelection.create(doc, pos) });
  const start = doc.content.size - 4; // «|Dos»

  it("Retroceso junta los párrafos y deja los cuadros", () => {
    const tr = overBoxes(at(start), "Backspace");
    if (!tr || tr === "nothing") throw new Error("sin cambio");
    expect(tr.doc.childCount).toBe(3);
    expect(tr.doc.child(0).textContent).toBe("UnoDos");
    expect(tr.doc.child(1).textContent).toBe("A");
    expect(tr.selection.from).toBe(4);
    tr.doc.check();
  });

  it("Suprimir hace lo mismo desde el otro lado", () => {
    const tr = overBoxes(at(4), "Delete");
    if (!tr || tr === "nothing") throw new Error("sin cambio");
    expect(tr.doc.child(0).textContent).toBe("UnoDos");
  });

  it("las flechas saltan al texto y sin nada detrás no se borra el cuadro", () => {
    const tr = overBoxes(at(start), "ArrowLeft");
    expect(tr && tr !== "nothing" && tr.selection.from).toBe(4);
    const only = nodes.doc.create(null, [box("A"), paragraph("")]);
    const state = EditorState.create({ doc: only, selection: TextSelection.create(only, only.content.size - 1) });
    expect(overBoxes(state, "Backspace")).toBe("nothing");
    expect(overBoxes(at(2), "Backspace")).toBeNull();
  });
});

describe("figuras y tablas dentro de un cuadro", () => {
  const figure = "\\begin{figure}[htbp]\n\\centering\n\\includegraphics[width=0.8\\linewidth]{a.png}\n\\caption{Un gato}\n\\label{fig:a}\n\\end{figure}";
  it("dejan de flotar", () => {
    expect(unfloat(figure)).toEqual({
      latex: "\\begin{center}\n\\includegraphics[width=0.8\\linewidth]{a.png}\n\\end{center}",
      caption: "Un gato",
    });
    expect(unfloat(figure, true).latex).toContain("\\par Un gato\n\\end{center}");
    expect(unfloat("\\[x\\]").latex).toBe("\\[x\\]");
  });
});
