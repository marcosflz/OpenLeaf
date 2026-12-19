import { EditorState } from "prosemirror-state";
import { Node } from "prosemirror-model";
import { describe, expect, it } from "vitest";
import { lookCss, lookOf, looksPlugin } from "./looks";
import { isSpacer } from "./raw";
import { schema } from "./schema";

const text = (value: string) => ({ type: "paragraph", content: [{ type: "text", text: value }] });
const raw = (latex: string, css: string | null = null) => ({ type: "raw_block", attrs: { latex, css } });

describe("cambios de letra sueltos", () => {
  it("se leen y se acumulan", () => {
    expect(lookOf("\\vspace{0pt}\n\\color{white}\\small")).toEqual({ color: "white", size: "small" });
    expect(lookOf("\\fontsize{24}{28}\\selectfont\\bfseries\\scshape")).toEqual({
      size: "24", bold: true, caps: true, italic: false,
    });
    expect(lookOf("\\color[HTML]{0B4D6E}\\centering")).toEqual({ color: "#0B4D6E", align: "center" });
    expect(lookOf("\\normalfont", { bold: true, color: "red" })).toMatchObject({ bold: false, color: "red" });
    expect(lookCss({ color: "white" }, true)).toBe("--loose: #FFFFFF");
  });

  it("no se ven como código", () => {
    for (const latex of ["\\vspace{0pt}\n\\color{white}", "\\color[HTML]{FFFFFF}", "\\fontsize{9}{11}\\selectfont"]) {
      expect(isSpacer(latex)).toBe(true);
    }
    expect(isSpacer("\\color{white} texto")).toBe(false);
  });

  it("valen para lo que sigue en su caja y solo ahí", () => {
    const box = (content: object[]) => ({ type: "box", attrs: { args: "{0.4\\textwidth}", width: 40 }, content });
    const doc = Node.fromJSON(schema, {
      type: "doc",
      content: [
        { type: "columns", content: [
          box([text("antes"), raw("\\color{azul}", "#005A7E"), text("uno"), { type: "heading", content: [{ type: "text", text: "dos" }] }]),
          box([raw("\\begin{tabular}{l}\\color{red}a\\end{tabular}"), text("tres")]),
        ] },
        text("cuatro"),
      ],
    });
    const plugin = looksPlugin();
    const state = EditorState.create({ doc, plugins: [plugin] });
    const found = plugin.getState(state)!.find().map(({ from, to }) => doc.textBetween(from, to));
    expect(found).toEqual(["uno", "dos"]);
  });
});
