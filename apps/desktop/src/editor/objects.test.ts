import { describe, expect, it } from "vitest";
import {
  bibEntry,
  emptyTable,
  equationLatex,
  figureLatex,
  labelsIn,
  linkLatex,
  newKey,
  newLabel,
  noteLatex,
  parseBib,
  parseCite,
  parseEquation,
  alignImage, imageWidth, parseFigure, parseFrame, photoLatex, sizeImage, swapImage,
  parseImage,
  parseLink,
  parseNote,
  parseRef,
  parseTable,
  tableLatex,
  unescape,
} from "./objects";

describe("objetos de la página", () => {
  it("una tabla va y vuelve con sus celdas, título y etiqueta", () => {
    const table = emptyTable(2, 3);
    table.rows = [
      ["Producto", "Unidades", "Precio"],
      ["Panel 100 %", "3", "120 & más"],
    ];
    table.align = ["l", "c", "r"];
    table.caption = "Costes de la instalación";
    table.label = "tab:costes";
    const latex = tableLatex(table);
    expect(latex).toContain("\\begin{tabular}{|l|c|r|}");
    expect(latex).toContain("\\textbf{Producto} & \\textbf{Unidades} & \\textbf{Precio} \\\\ \\hline");
    expect(latex).toContain("Panel 100 \\% & 3 & 120 \\& más");
    expect(parseTable(latex)).toEqual({ ...table, rows: [table.rows[0], ["Panel 100 %", "3", "120 & más"]] });
    const plain = { ...table, borders: false, header: false, caption: "", label: "" };
    expect(parseTable(tableLatex(plain))).toEqual(plain);
  });

  it("una tabla con celdas combinadas no se abre en el editor de tablas", () => {
    expect(parseTable("\\begin{tabular}{|l|l|}\n\\multicolumn{2}{c}{A} \\\\\n\\end{tabular}")).toBeNull();
    expect(parseTable("\\begin{tabular}{p{3cm}l}\na & b\n\\end{tabular}")).toBeNull();
  });

  it("la tabla pegada de Word se reconoce", () => {
    const pasted =
      "\\begin{center}\n\\begin{tabular}{|l|l|}\n\\hline\n\\textbf{A} & \\textbf{B} \\\\\n\\hline\n1 & 2 \\\\\n\\hline\n\\end{tabular}\n\\end{center}";
    expect(parseTable(pasted)?.rows).toEqual([
      ["A", "B"],
      ["1", "2"],
    ]);
  });

  it("figura con ancho, título y etiqueta", () => {
    const figure = { path: "figuras/panel.png", width: 0.6, caption: "Panel en el tejado", label: "fig:panel" };
    const latex = figureLatex(figure);
    expect(latex).toContain("\\includegraphics[width=0.6\\linewidth]{figuras/panel.png}");
    expect(parseFigure(latex)).toEqual({ ...figure, source: latex });
    expect(parseFigure("\\includegraphics{a.png}")).toEqual({
      path: "a.png",
      width: 1,
      caption: "",
      label: "",
      source: "\\includegraphics{a.png}",
    });
  });

  it("ecuaciones en la línea, aparte y numeradas", () => {
    for (const equation of [
      { tex: "E = mc^2", numbered: true, inline: false, label: "ec:energia" },
      { tex: "a^2 + b^2", numbered: false, inline: false, label: "" },
      { tex: "x_i", numbered: false, inline: true, label: "" },
    ]) {
      expect(parseEquation(equationLatex(equation))).toEqual(equation);
    }
    expect(parseEquation("\\begin{equation*}\nx\n\\end{equation*}")?.numbered).toBe(false);
    expect(parseEquation("\\begin{align}x\\end{align}")).toBeNull();
  });

  it("enlaces, notas, citas y referencias", () => {
    const link = { url: "https://example.org/a%20b#c", text: "la web" };
    expect(linkLatex(link)).toBe("\\href{https://example.org/a\\%20b\\#c}{la web}");
    expect(parseLink(linkLatex(link))).toEqual(link);
    expect(parseLink("\\url{https://x.org}")).toEqual({ url: "https://x.org", text: "" });
    expect(parseNote(noteLatex("Nota con 50 %"))).toBe("Nota con 50 %");
    expect(parseCite("\\cite{a, b}")).toEqual(["a", "b"]);
    expect(parseRef("\\ref{fig:x}")).toBe("fig:x");
    expect(unescape("\\foo")).toBeNull();
  });

  it("etiquetas del documento y etiquetas nuevas sin repetir", () => {
    const labels = labelsIn([
      figureLatex({ path: "a.png", width: 1, caption: "Mapa solar", label: "fig:mapa" }),
      equationLatex({ tex: "E = \\int G", numbered: true, inline: false, label: "ec:energia" }),
      "\\begin{itemize}\\item x\\end{itemize}",
    ]);
    expect(labels).toEqual([
      { label: "fig:mapa", kind: "figure", text: "Mapa solar" },
      { label: "ec:energia", kind: "equation", text: "E = \\int G" },
    ]);
    expect(newLabel("figure", "Mapa solar de España", ["fig:mapa-solar-de"])).toBe("fig:mapa-solar-de-2");
    expect(newLabel("table", "", [])).toBe("tab:1");
  });

  it("bibliografía: entradas nuevas y lectura de un .bib", () => {
    const source = {
      key: "",
      type: "book" as const,
      author: "Pérez, Ana and Gómez, Luis",
      title: "Energía solar",
      year: "2021",
      where: "Ediciones Sol",
    };
    source.key = newKey(source, ["perez2021"]);
    expect(source.key).toBe("perez2021a");
    const bib = bibEntry(source) + "\n@article{x, title = \"Otro\", year = 1999, journal = {Revista}}\n";
    expect(parseBib(bib)).toEqual([
      source,
      { key: "x", type: "article", author: "", title: "Otro", year: "1999", where: "Revista" },
    ]);
  });
});

describe("fotos en columnas", () => {
  const photo = "\\begin{center}\n\\includegraphics[width=0.7\\linewidth]{adjuntos/foto.jpeg}\n\\end{center}";

  it("al cambiar el ancho no se convierten en figuras flotantes", () => {
    const figure = parseFigure(photo)!;
    expect(figureLatex(figure)).toBe(photo);
    expect(figureLatex({ ...figure, width: 0.5 })).toBe(photo.replace("0.7", "0.5"));
    expect(figureLatex(parseFigure("\\includegraphics[width=3cm]{a.png}")!)).toBe("\\includegraphics[width=3cm]{a.png}");
  });

  it("con texto al lado no son una imagen", () => {
    const block = "\\begin{textblock*}{5cm}(1cm,1cm)\n\\includegraphics{a.png}\nTeléfono: 600\n\\end{textblock*}";
    expect(parseFigure(block)).toBeNull();
    expect(parseImage(block)).toBeNull();
    expect(parseFigure(`${photo}\nNombre`)).toBeNull();
  });

  it("se dibujan con sus medidas", () => {
    expect(parseImage(photo)).toMatchObject({ path: "adjuntos/foto.jpeg", width: "0.7\\linewidth", align: "center", round: null });
    const round =
      "\\begin{tikzpicture}\n\\clip (0,0) circle (1.6cm);\n\\node at (0,0) {\\includegraphics[width=3.4cm]{a.png}};\n\\end{tikzpicture}";
    expect(parseImage(round)?.round).toBe("3.2cm");
    expect(parseFigure(round)).toBeNull();
  });
});

describe("cambiar una imagen en la página", () => {
  const photo = "\\begin{center}\n\\includegraphics[width=4.2cm]{foto.jpg}\n\\end{center}";
  const round =
    "\\begin{tikzpicture}\n\\clip (0,0) circle (1.5cm);\n\\node at (0,0) {\\includegraphics[width=3cm]{a.png}};\n\\end{tikzpicture}";

  it("pone otra en el mismo sitio y con su tamaño", () => {
    expect(swapImage(photo, "figuras/b.png")).toBe(photo.replace("foto.jpg", "figuras/b.png"));
    expect(swapImage("\\includegraphics[trim=1 2 3 4,clip,width=2cm]{a}", "b.png")).toBe("\\includegraphics[width=2cm]{b.png}");
  });

  it("no la deforma ni deja huecos en un círculo", () => {
    expect(swapImage("\\includegraphics[width=2cm,height=3cm]{a}", "b")).toBe(
      "\\includegraphics[width=2cm,height=3cm,keepaspectratio]{b}",
    );
    expect(swapImage(round, "b.png", 1.5)).toContain("[width=4.5cm]{b.png}");
    expect(swapImage(round, "b.png", 0.5)).toContain("[width=3cm]{b.png}");
  });

  it("cambia el ancho en su unidad", () => {
    expect(imageWidth(photo)).toEqual({ value: 4.2, relative: false });
    expect(sizeImage(photo, 5)).toBe(photo.replace("4.2cm", "5cm"));
    const wide = "\\includegraphics[width=.5\\textwidth,height=3cm]{a}";
    expect(imageWidth(wide)).toEqual({ value: 0.5, relative: true });
    expect(sizeImage(wide, 0.75)).toBe("\\includegraphics[width=0.75\\textwidth]{a}");
    expect(sizeImage(round, 6)).toBe(round.replace("1.5cm", "3cm").replace("width=3cm", "width=6cm"));
  });

  it("la alinea y vuelve a como estaba", () => {
    const right = alignImage(photo, "right");
    expect(right).toBe(photo.replaceAll("center", "flushright"));
    expect(parseImage(right)?.align).toBe("right");
    expect(alignImage(right, "center")).toBe(photo);
    expect(alignImage("\\includegraphics{a}", "center")).toBe("\\begin{center}\n\\includegraphics{a}\n\\end{center}");
    const figure = "\\begin{figure}[htbp]\n\\centering\n\\includegraphics[width=3cm]{a}\n\\label{fig:a}\n\\end{figure}";
    expect(alignImage(figure, "right")).toBe(figure.replace("\\centering", "\\raggedleft"));
  });

  it("el título de una figura no toca su tamaño ni su alineación", () => {
    const figure = "\\begin{figure}[t]\n\\raggedleft\n\\includegraphics[width=3cm]{a}\n\\label{fig:a}\n\\end{figure}";
    const titled = figureLatex({ ...parseFigure(figure)!, caption: "Un gato" });
    expect(titled).toBe(figure.replace("\\label", "\\caption{Un gato}\n\\label"));
    expect(figureLatex({ ...parseFigure(titled)!, caption: "" })).toBe(figure);
  });
});

describe("recuadro para una foto", () => {
  it("lee su tamaño y su rótulo, y la foto ocupa su sitio", () => {
    const latex =
      "\\begin{center}\n\\fcolorbox{gris}{white}{\\parbox[c][5cm][c]{0.85\\linewidth}{\\centering\\textcolor{gris}{\\small FOTO}}}\n\\end{center}";
    const frame = parseFrame(latex)!;
    expect(frame).toEqual({ width: "0.85\\linewidth", height: "5cm", text: "FOTO", centered: true, photo: true });
    expect(photoLatex(frame, "img/yo.jpg")).toBe(
      "\\begin{center}\n\\includegraphics[width=0.85\\linewidth]{img/yo.jpg}\n\\end{center}",
    );
    expect(parseFrame("\\fbox{\\parbox{3cm}{Aviso}}")?.photo).toBe(false);
    expect(parseFrame("\\fbox{\\parbox{3cm}{$x$}}")).toBeNull();
  });
});
