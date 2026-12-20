import { describe, expect, it } from "vitest";
import { buildTree, kindOf, movedPath, visible } from "./files";

const file = (name: string) => ({ name, size: 1, text: name.endsWith(".tex") });

describe("árbol de archivos", () => {
  const tree = buildTree(
    ["main.tex", "figuras/foto10.png", "figuras/foto2.png", "Anexos/a/uno.tex", "vacia/"].map(file),
  );

  it("pone las carpetas primero y ordena como el Explorador", () => {
    expect(visible(tree, () => true).map(({ node, level }) => `${level} ${node.path}`)).toEqual([
      "1 Anexos",
      "2 Anexos/a",
      "3 Anexos/a/uno.tex",
      "1 figuras",
      "2 figuras/foto2.png",
      "2 figuras/foto10.png",
      "1 vacia",
      "1 main.tex",
    ]);
  });

  it("una carpeta plegada esconde lo de dentro", () => {
    const rows = visible(tree, (path) => path === "Anexos");
    expect(rows.map(({ node }) => node.path)).toEqual(["Anexos", "Anexos/a", "figuras", "vacia", "main.tex"]);
  });

  it("sigue al archivo abierto cuando se mueve su carpeta", () => {
    expect(movedPath("a/b/c.tex", "a/b", "d")).toBe("d/c.tex");
    expect(movedPath("a/bc.tex", "a/b", "d")).toBe("a/bc.tex");
  });

  it("sabe qué se puede enseñar", () => {
    const kinds = [kindOf("a.tex", true), kindOf("a.JPG", false), kindOf("a.pdf", false), kindOf("a.eps", false)];
    expect(kinds).toEqual(["text", "image", "pdf", "other"]);
  });
});
