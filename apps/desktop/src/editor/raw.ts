// Aspecto de lo protegido: fórmulas con KaTeX, fecha, saltos de página y código.
import katex from "katex";
import type { Node } from "prosemirror-model";
import type { Decoration, NodeViewConstructor } from "prosemirror-view";
import { type Picture, pictureOf } from "./flow";
import { formula } from "./formula";
import { parseLink } from "./objects";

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
  /^(\s*(\\(tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge|bfseries|mdseries|itshape|upshape|slshape|scshape|normalfont|rmfamily|sffamily|ttfamily|centering|raggedright|raggedleft)(?![a-zA-Z])|\\vspace\*?\{[^{}]*\}))+\s*$/;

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

function draw(dom: HTMLElement, latex: string, block: boolean): void {
  dom.replaceChildren();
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
      dom.title = text;
      delete dom.dataset.number;
      return;
    }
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
  dom.className = "code-block";
  const name = dom.appendChild(document.createElement("small"));
  name.textContent = BLOCK_NAMES.find(([pattern]) => pattern.test(text))?.[1] ?? "LaTeX";
  const lines = text.split("\n");
  const code = dom.appendChild(document.createElement("pre"));
  code.textContent = lines.slice(0, 6).join("\n") + (lines.length > 6 ? "\n…" : "");
}

/** Aspecto real: el trozo del PDF que ocupa el bloque. */
function drawPicture(dom: HTMLElement, picture: Picture): void {
  dom.className = `picture${picture.photo ? " photo" : ""}`;
  dom.title = "Doble clic para editar el LaTeX";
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

/** Solo separa o alinea cajas: en una fila de columnas no se dibuja. */
const SPACER = /^(\s*(\\(noindent|hfill|quad|qquad|par)(?![a-zA-Z])|\\hspace\*?\{[^{}]*\}))+\s*$/;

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
    if (block && SPACER.test(node.attrs.latex)) dom.dataset.spacer = "";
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
