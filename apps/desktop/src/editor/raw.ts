// Aspecto de lo protegido: fórmulas con KaTeX, fecha, saltos de página y código.
import katex from "katex";
import type { Node } from "prosemirror-model";
import type { Decoration, NodeViewConstructor } from "prosemirror-view";
import { type Picture, pictureOf } from "./flow";
import { PX, breakSpace, length } from "./sizes";
import { formula } from "./formula";
import { fileUrl } from "../api";
import { parseFrame, parseImage, parseLink, parseTable } from "./objects";

const TODAY = new Intl.DateTimeFormat("es-ES", { dateStyle: "long" });

/** Números de la última compilación: `\ref` y `\cite` muestran lo mismo que el PDF. */
const numbers = { labels: {} as Record<string, string>, citations: {} as Record<string, string> };

/** Pone los números de la compilación en las referencias y citas ya dibujadas. */
export function setNumbers(labels: Record<string, string>, citations: Record<string, string>): void {
  Object.assign(numbers, { labels, citations });
  for (const element of document.querySelectorAll<HTMLElement>(".page-text [data-number]")) {
    element.textContent = replacement(element.dataset.number!) ?? element.textContent;
  }
}

/** Texto equivalente de los comandos frecuentes. */
function replacement(latex: string): string | null {
  const command = latex.trim().replace(/\{\}$/, "");
  switch (command) {
    case "\\today":
      return TODAY.format(new Date());
    case "\\LaTeX":
      return "LaTeX";
    case "\\TeX":
      return "TeX";
    case "\\,":
    case "\\ ":
      return " ";
    case "\\-":
      return "";
  }
  const reference = /^\\(eq|auto|c|page)?ref\{([^}]*)\}$/.exec(command);
  if (reference) {
    const number = numbers.labels[reference[2]] ?? "??";
    return reference[1] === "eq" ? `(${number})` : number;
  }
  const citation = /^\\cite[a-z]*\{([^}]*)\}$/.exec(command);
  if (!citation) return null;
  const keys = citation[1].split(",").map((key) => numbers.citations[key.trim()] ?? "?");
  return `[${keys.join(", ")}]`;
}

/** Cambios de tamaño, letra o alineación y espacios verticales sueltos. */
const SWITCH =
  /^(\s*(\\(noindent|indent|par|vfill|smallskip|medskip|bigskip|tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge|bfseries|mdseries|itshape|upshape|slshape|scshape|normalfont|rmfamily|sffamily|ttfamily|centering|raggedright|raggedleft|selectfont|rm|sf|tt|sc|bf|it)(?![a-zA-Z])|\\color(\[HTML\])?\{[^{}]*\}|\\fontsize\{[^{}]*\}\{[^{}]*\}|\\vspace\*?\{[^{}]*\}))+\s*$/;

/** Órdenes de espaciado y de formato sueltas: se ve su efecto, no su código. */
export function spacing(latex: string): "fill" | "space" | "break" | "switch" | null {
  const text = latex.trim();
  if (/^\\(hfill|hspace\*?\{\\fill\}|dotfill)$/.test(text)) return "fill";
  if (/^\\(quad|qquad|enspace|hspace\*?\{[^{}]*\})$/.test(text)) return "space";
  if (/^(\\\\\*?(\[[^\]]*\])?|\\(newline|linebreak))$/.test(text)) return "break";
  if (SWITCH.test(text)) return "switch";
  return null;
}

const BLOCK_NAMES: [RegExp, string][] = [
  [/^\\begin\{(table\*?|tabularx?|longtable)\}/, "Tabla"],
  [/^\\begin\{(figure\*?)\}|^\\includegraphics/, "Imagen"],
  [/^\\begin\{(itemize|enumerate|description)\}/, "Lista"],
  [/^\\begin\{(verbatim|lstlisting|minted)\}/, "Código fuente"],
  [/^\\(printbibliography|bibliography)|^\\begin\{thebibliography\}/, "Bibliografía"],
];

/** Separadores horizontales: junto a los demás cuentan como un cambio de formato. */
const HORIZONTAL = /\\(hfill|quad|qquad)(?![a-zA-Z])|\\hspace\*?\{[^{}]*\}/g;

/** Solo separa, alinea o cambia la letra: se ve su efecto, no su código. */
export const isSpacer = (latex: string) => SWITCH.test(latex.replace(HORIZONTAL, "\\par "));

const SKIPS: Record<string, number> = { smallskip: 3, medskip: 6, bigskip: 12 };

/** Espacio vertical que dejan esas órdenes, en puntos TeX. */
export function verticalSpace(latex: string): number {
  let total = 0;
  for (const [, value, skip] of latex.matchAll(/\\vspace\*?\{([^{}]*)\}|\\(smallskip|medskip|bigskip)/g)) {
    total += skip ? SKIPS[skip] : (length(value) ?? 0);
  }
  return Math.max(0, total);
}

/** Ancho que deja un separador de columnas: puntos TeX, o `fill` si reparte lo que sobra. */
export function horizontalSpace(latex: string): number | "fill" {
  if (/\\hfill(?![a-zA-Z])|\\hspace\*?\{\\fill\}/.test(latex)) return "fill";
  let total = 0;
  for (const [, value, quad] of latex.matchAll(/\\hspace\*?\{([^{}]*)\}|\\(qquad|quad)(?![a-zA-Z])/g)) {
    total += quad ? (quad === "quad" ? 10 : 20) : (length(value) ?? 0);
  }
  return total;
}

/** Marca un separador y le da el hueco que deja. */
function space(dom: HTMLElement, latex: string): void {
  dom.dataset.spacer = "";
  dom.style.setProperty("--space", `${verticalSpace(latex) * PX}px`);
  const across = horizontalSpace(latex);
  dom.style.setProperty("--across", across === "fill" ? "0" : `${across * PX}px`);
  dom.style.setProperty("--fill", across === "fill" ? "1" : "0");
}

/** Medida de LaTeX en CSS; vacía si no se conoce. */
function size(value: string | null): string {
  if (!value) return "";
  const relative = /^\s*([\d.]*)\s*\\(linewidth|textwidth|columnwidth|hsize)/.exec(value);
  if (relative) return `${Number(relative[1] || 1) * 100}%`;
  const points = length(value);
  return points === null ? "" : `${points * PX}px`;
}

/** Dibuja un recuadro con rótulo: el hueco de una foto. */
function drawFrame(dom: HTMLElement, latex: string): boolean {
  const frame = parseFrame(latex);
  if (!frame) return false;
  dom.className = `latex-frame${frame.centered ? " centered" : ""}`;
  dom.style.width = size(frame.width);
  dom.style.height = size(frame.height);
  dom.title = frame.photo ? "Pulsa para poner una foto" : "Doble clic para editar el LaTeX";
  dom.textContent = frame.text;
  return true;
}

/** Dibuja la imagen del documento en lugar de su código. `false` si no es solo una imagen. */
function drawImage(dom: HTMLElement, latex: string, block: boolean): boolean {
  const image = parseImage(latex);
  if (!image || /\.(pdf|eps)$/i.test(image.path)) return false;
  const picture = document.createElement("img");
  picture.alt = "";
  picture.draggable = false;
  picture.style.width = size(image.width);
  picture.style.height = size(image.height);
  if (image.round) {
    // Recortada en círculo: se ve el centro de la foto.
    const side = size(image.round);
    Object.assign(picture.style, { width: side, height: side, borderRadius: "50%", objectFit: "cover" });
  }
  // Sin el archivo a mano (o en un formato que no es de pantalla) se enseña el código.
  picture.onerror = () => drawCode(dom, latex.trim(), block);
  picture.src = fileUrl(image.path);
  dom.className = block ? `real-image${{ left: "", center: " centered", right: " right" }[image.align]}` : "real-image inline";
  dom.replaceChildren(picture);
  if (image.caption) {
    const caption = dom.appendChild(document.createElement("small"));
    caption.textContent = image.caption;
  }
  return true;
}

/** Dibuja una tabla sencilla donde no hay recorte del PDF: en un cuadro o recién puesta. */
function drawTable(dom: HTMLElement, latex: string): boolean {
  const table = parseTable(latex);
  if (!table) return false;
  dom.className = "real-table";
  dom.title = "Doble clic para editar la tabla";
  if (table.caption) dom.appendChild(document.createElement("small")).textContent = table.caption;
  const grid = dom.appendChild(document.createElement("table"));
  if (table.borders) grid.className = "ruled";
  table.rows.forEach((cells, i) => {
    const row = grid.insertRow();
    cells.forEach((text, j) => {
      const cell = row.insertCell();
      cell.textContent = text;
      cell.style.textAlign = { l: "left", c: "center", r: "right" }[table.align[j]];
      if (table.header && i === 0) cell.style.fontWeight = "700";
    });
  });
  return true;
}

function drawCode(dom: HTMLElement, text: string, block: boolean): void {
  if (!block) {
    dom.className = "code-chip";
    dom.textContent = text;
    return;
  }
  dom.className = "code-block";
  dom.title = "";
  const name = document.createElement("small");
  name.textContent = BLOCK_NAMES.find(([pattern]) => pattern.test(text))?.[1] ?? "LaTeX";
  const lines = text.split("\n");
  const code = document.createElement("pre");
  code.textContent = lines.slice(0, 6).join("\n") + (lines.length > 6 ? "\n…" : "");
  dom.replaceChildren(name, code);
}

/** Dibuja lo protegido en contenido ya convertido a HTML (la revisión de una propuesta). */
export function paintRaw(root: ParentNode): void {
  for (const dom of root.querySelectorAll<HTMLElement>("[data-latex]")) {
    const latex = dom.dataset.latex!;
    const block = dom.tagName === "DIV";
    if (block) dom.dataset.raw = "";
    if (block && isSpacer(latex)) space(dom, latex);
    else draw(dom.appendChild(document.createElement(block ? "div" : "span")), latex, block);
  }
}

function draw(dom: HTMLElement, latex: string, block: boolean): void {
  dom.replaceChildren();
  dom.removeAttribute("style");
  dom.title = "";
  const math = formula(latex);
  if (math) {
    dom.className = math.display ? `math${math.numbered ? " numbered" : ""}` : "math-inline";
    const target = dom.appendChild(document.createElement("span"));
    try {
      katex.render(math.tex, target, { displayMode: math.display, throwOnError: true, trust: false });
      return;
    } catch {
      target.remove(); // Macro propia del documento: se muestra como código.
    }
  }
  const text = latex.trim();
  if (!block && /^\\footnote\{/.test(text)) {
    dom.className = "footnote";
    dom.title = text.slice(10, -1);
    return;
  }
  if (!block) {
    const link = parseLink(text);
    if (link) {
      dom.className = "link";
      dom.textContent = link.text || link.url;
      dom.title = `${link.url}\nDoble clic para editar el vínculo`;
      delete dom.dataset.number;
      return;
    }
    const layout = spacing(text);
    if (layout) {
      dom.className = `latex-${layout}`;
      if (layout === "break" && breakSpace(text)) dom.style.height = `${breakSpace(text) * PX}px`;
      dom.title = text;
      delete dom.dataset.number;
      return;
    }
    if (drawImage(dom, text, false)) return;
    const shown = replacement(text);
    if (text.startsWith("%")) {
      dom.className = "comment";
      dom.title = text;
      return;
    }
    dom.className = shown === null ? "code-chip" : "replaced";
    dom.textContent = shown ?? text;
    dom.title = /^\\(href|url)\{/.test(text) ? "Doble clic para editar el vínculo" : text;
    if (/^\\[a-z]*(ref|cite[a-z]*)\{/.test(text)) dom.dataset.number = text;
    else delete dom.dataset.number;
    return;
  }
  if (/^\\(newpage|clearpage|pagebreak)$/.test(text)) {
    dom.className = "page-break";
    dom.textContent = "Salto de página";
    return;
  }
  if (text === "\\tableofcontents") {
    dom.className = "toc";
    dom.textContent = "Tabla de contenido";
    const note = dom.appendChild(document.createElement("small"));
    note.textContent = "Se completa en la vista de impresión";
    return;
  }
  if (!drawImage(dom, text, true) && !drawFrame(dom, text) && !drawTable(dom, text)) drawCode(dom, text, true);
}

/** Aspecto real: el trozo del PDF que ocupa el bloque. */
function drawPicture(dom: HTMLElement, picture: Picture): void {
  dom.className = `picture${picture.photo ? " photo" : ""}`;
  // Una imagen se cambia con su barra, al pulsarla.
  dom.title = picture.photo ? "" : "Doble clic para editar el LaTeX";
  const images = dom.querySelectorAll(":scope > img");
  // Reutilizar las imágenes evita un parpadeo en cada compilación.
  if (images.length !== picture.parts.length) {
    dom.replaceChildren(...picture.parts.map(() => document.createElement("img")));
  }
  picture.parts.forEach(({ url, left, top, width, height }, i) => {
    const image = dom.children[i] as HTMLImageElement;
    image.alt = "";
    image.draggable = false;
    // Las imágenes lejanas no se piden hasta acercarse.
    image.loading = "lazy";
    image.style.cssText = `left:${left}px;top:${top}px;width:${width}px;height:${height}px`;
    if (image.src !== url) image.src = url;
  });
}

/** Vista de nodo. El doble clic pide editar el LaTeX con el evento `edit-latex`. */
export const rawView: NodeViewConstructor = (initial, view, getPos, decorations) => {
  let node: Node = initial;
  const block = node.isBlock;
  const dom = document.createElement(block ? "div" : "span");
  dom.contentEditable = "false";
  if (block) dom.dataset.raw = "";
  // ProseMirror escribe clases y estilos en `dom`; el contenido va dentro.
  const inner = dom.appendChild(document.createElement(block ? "div" : "span"));
  let shown = "";
  const render = (decorations: readonly Decoration[]) => {
    if (block && isSpacer(node.attrs.latex)) space(dom, node.attrs.latex);
    else delete dom.dataset.spacer;
    const picture = block ? pictureOf(node, decorations) : null;
    const next = picture ? JSON.stringify(picture) : node.attrs.latex;
    if (next === shown) return;
    shown = next;
    if (picture) drawPicture(inner, picture);
    else draw(inner, node.attrs.latex, block);
  };
  render(decorations);
  dom.addEventListener("dblclick", () => {
    view.dom.dispatchEvent(
      new CustomEvent("edit-latex", { detail: { pos: getPos(), latex: node.attrs.latex } }),
    );
  });
  return {
    dom,
    update(next, decorations) {
      if (next.type !== node.type) return false;
      node = next;
      render(decorations);
      return true;
    },
  };
};
