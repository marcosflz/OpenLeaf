import { DOMParser as Parser } from "prosemirror-model";
import { describe, expect, it } from "vitest";
import { escape } from "./latex";
import { cleanHtml } from "./paste";
import word from "./fixtures/word.html?raw";
import { schema } from "./schema";



/** Documento que leería ProseMirror del HTML limpio. */
function read(html: string, title = false) {
  const cleaned = cleanHtml(html, { title });
  const holder = document.createElement("div");
  holder.innerHTML = cleaned.html;
  return { doc: Parser.fromSchema(schema).parse(holder), ...cleaned };
}

const marksOf = (doc: ReturnType<typeof read>["doc"], text: string) => {
  let found: string[] | null = null;
  doc.descendants((node) => {
    if (node.isText && node.text!.includes(text) && !found) {
      found = node.marks.map((mark) => (mark.attrs.value ? `${mark.type.name}:${mark.attrs.value}` : mark.type.name));
    }
  });
  return found;
};

describe("pegar desde Word", () => {
  const { doc, lost } = read(word);
  const types = doc.content.content.map((node) => node.type.name);

  it("el título de Word es la portada y los estilos, títulos", () => {
    expect(types[0]).toBe("title_block");
    expect(doc.child(0).textContent).toBe("Informe de prueba");
    expect(doc.child(1).type.name).toBe("heading");
    expect(doc.child(1).attrs.level).toBe(1);
    expect(doc.child(1).textContent).toBe("Introducción");
  });

  it("con portada ya puesta, el título es un título sin número", () => {
    const again = read(word, true).doc;
    expect(again.child(0).type.name).toBe("heading");
    expect(again.child(0).attrs.numbered).toBe(false);
  });

  it("conserva formato de letra que LaTeX puede escribir", () => {
    expect(marksOf(doc, "negrita")).toEqual(["strong"]);
    expect(marksOf(doc, "cursiva")).toEqual(["em"]);
    expect(marksOf(doc, "subrayado")).toEqual(["underline"]);
    expect(marksOf(doc, "rojo")).toEqual(["color:#C00000"]);
    expect(marksOf(doc, "resaltado")).toEqual(["highlight:yellow"]);
    expect(marksOf(doc, "grande")).toEqual(["size:18", "highlight:yellow"]);
    expect(marksOf(doc, "Texto normal")).toEqual([]);
  });

  it("la nota al pie va dentro del párrafo y desaparece del final", () => {
    let note = "";
    doc.descendants((node) => {
      if (node.type.name === "raw_inline") note = node.attrs.latex;
    });
    expect(note).toBe("\\footnote{Texto de la nota al pie.}");
    expect(doc.textContent).not.toContain("[1]");
  });

  it("alineación, espacios y párrafos vacíos", () => {
    const centered = doc.content.content.find((node) => node.textContent === "Centrado");
    expect(centered?.attrs.align).toBe("center");
    // Justificado es lo normal en LaTeX.
    const justified = doc.content.content.find((node) => node.textContent.startsWith("Justificado"));
    expect(justified?.attrs.align).toBeNull();
    expect(justified?.textContent).toBe("Justificado con doble espacio");
    expect(doc.content.content.filter((node) => node.type.name === "paragraph" && !node.textContent)).toEqual([]);
  });

  it("listas con viñetas, anidadas y numeradas", () => {
    const lists = doc.content.content.filter((node) => node.type.name.endsWith("_list"));
    expect(lists.map((list) => list.type.name)).toEqual(["bullet_list", "ordered_list"]);
    const [bullets, numbers] = lists;
    expect(bullets.childCount).toBe(3);
    expect(bullets.child(1).textContent).toBe("DosDentro");
    expect(bullets.child(1).lastChild!.type.name).toBe("bullet_list");
    expect(numbers.textContent).toBe("PrimeroSegundo");
    expect(doc.textContent).not.toContain("·");
  });

  it("la tabla es un tabular con bordes, negrita y escapes", () => {
    let table = "";
    doc.descendants((node) => {
      if (node.type.name === "raw_block" && node.attrs.latex.includes("tabular")) table = node.attrs.latex;
    });
    expect(table).toContain("\\begin{tabular}{|l|l|l|}");
    expect(table).toContain("\\textbf{Producto} & \\textbf{Unidades} & \\textbf{Precio} \\\\");
    expect(table).toContain("Panel 100\\% & 3 & 120,50 \\\\");
    expect(table).toContain("Batería & 1 & 900 \\\\");
  });

  it("el enlace queda como texto y la ecuación se avisa", () => {
    expect(doc.textContent).toContain("un enlace");
    expect(lost.equations).toBe(1);
    expect(lost.images).toBe(0);
    expect(doc.textContent).toContain("Final.");
    expect(doc.textContent).not.toMatch(/x\^2|Cambria/);
  });
});

describe("pegar desde la web", () => {
  it("quita estilos de la página pero no el formato", () => {
    const { doc } = read(
      `<style>p{color:red}</style><nav>Menú</nav><h2 style="color:#333">Sección</h2>
       <p style="font-family:Arial;color:rgb(34,34,34);font-size:16px">Hola <strong>mundo</strong>
       <span style="background-color:#ff0">ojo</span> <span style="display:none">oculto</span>
       <img src="x.png"> <a href="https://x.org">aquí</a>.</p>
       <p>&nbsp;</p><pre>a  b\n c</pre>`,
    );
    expect(doc.child(0).type.name).toBe("heading");
    expect(doc.child(0).attrs.level).toBe(2);
    expect(doc.child(1).textContent.replace(/\s+/g, " ")).toBe("Hola mundo ojo aquí.");
    expect(marksOf(doc, "Hola")).toEqual([]);
    expect(marksOf(doc, "mundo")).toEqual(["strong"]);
    expect(marksOf(doc, "ojo")).toEqual(["highlight:yellow"]);
    expect(doc.child(2).attrs.latex).toBe("\\begin{verbatim}\na  b\n c\n\\end{verbatim}");
    expect(doc.childCount).toBe(3);
  });

  it("tablas de una columna son texto y las celdas combinadas, multicolumn", () => {
    const one = read("<table><tr><td>solo</td></tr></table>").doc;
    expect(one.child(0).type.name).toBe("paragraph");
    const merged = read(
      "<table><tr><th colspan=2>A & B</th></tr><tr><td>1</td><td style='text-align:right'>2</td></tr></table>",
    ).doc;
    expect(merged.child(0).attrs.latex).toContain("\\multicolumn{2}{l}{\\textbf{A \\& B}} \\\\");
    expect(merged.child(0).attrs.latex).toContain("{l r}");
  });

  it("Google Docs: el envoltorio en negrita no es negrita y el tamaño normal no se marca", () => {
    const { doc } = read(
      `<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><p dir="ltr"><span style="font-size:11pt;font-weight:400">Texto </span><span style="font-size:11pt;font-weight:700">fuerte</span><span style="font-size:20pt">grande</span></p></b>`,
    );
    expect(marksOf(doc, "Texto")).toEqual([]);
    expect(marksOf(doc, "fuerte")).toEqual(["strong"]);
    expect(marksOf(doc, "grande")).toEqual(["size:20"]);
  });

  it("normaliza acentos descompuestos", () => {
    const { doc } = read("<p>Cafe\u0301</p>");
    expect(doc.textContent).toBe("Café");
  });
});

describe("escapar texto para LaTeX", () => {
  it("caracteres especiales y ligaduras", () => {
    expect(escape("50% & $5 #1 a_b {x} ~ ^ \\")).toBe(
      "50\\% \\& \\$5 \\#1 a\\_b \\{x\\} \\textasciitilde{} \\textasciicircum{} \\textbackslash{}",
    );
    expect(escape("a--b “c” —")).toBe("a-{}-b ``c'' ---");
  });
});
