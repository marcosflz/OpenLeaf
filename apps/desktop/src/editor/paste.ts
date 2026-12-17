// Limpia lo que llega de Word, Google Docs o una página web antes de que lo lea ProseMirror:
// conserva el contenido y el formato que el documento puede expresar en LaTeX.
import { escape, inlineLatex } from "./latex";
import { toHex } from "./schema";

export interface Lost {
  images: number;
  equations: number;
}

export interface Cleaned {
  html: string;
  lost: Lost;
}

/** Colores de resaltado disponibles y su aspecto. */
const MARKERS: [string, [number, number, number]][] = [
  ["yellow", [255, 255, 0]],
  ["green", [0, 255, 0]],
  ["cyan", [0, 255, 255]],
  ["magenta", [255, 0, 255]],
  ["pink", [255, 191, 191]],
  ["lime", [191, 255, 0]],
  ["orange", [255, 128, 0]],
  ["lightgray", [191, 191, 191]],
];

const NAMED: Record<string, string> = {
  yellow: "#FFFF00",
  lime: "#00FF00",
  aqua: "#00FFFF",
  cyan: "#00FFFF",
  fuchsia: "#FF00FF",
  magenta: "#FF00FF",
  blue: "#0000FF",
  red: "#FF0000",
  green: "#008000",
  teal: "#008080",
  darkblue: "#00008B",
  darkcyan: "#008B8B",
  darkgreen: "#006400",
  darkmagenta: "#8B008B",
  darkred: "#8B0000",
  darkyellow: "#808000",
  olive: "#808000",
  purple: "#800080",
  maroon: "#800000",
  navy: "#000080",
  gray: "#808080",
  darkgray: "#A9A9A9",
  silver: "#C0C0C0",
  lightgray: "#D3D3D3",
  orange: "#FFA500",
  pink: "#FFC0CB",
};

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** `#RRGGBB` de un color CSS o de Word. */
function hexOf(value: string): string | null {
  const text = value.trim().toLowerCase();
  if (NAMED[text]) return NAMED[text];
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(text);
  if (short) return `#${short.slice(1).map((d) => d + d).join("")}`.toUpperCase();
  return toHex(text.replace(/rgba?\((\d+), ?(\d+), ?(\d+)(?:, ?1)?\)/, "rgb($1, $2, $3)"));
}

/** Los grises y negros pegados son el color por defecto del otro programa. */
function isColor(hex: string): boolean {
  const [r, g, b] = rgb(hex);
  return Math.max(r, g, b) - Math.min(r, g, b) > 40;
}

function marker(hex: string): string {
  const [r, g, b] = rgb(hex);
  const distance = ([x, y, z]: number[]) => (x - r) ** 2 + (y - g) ** 2 + (z - b) ** 2;
  return MARKERS.reduce((best, item) => (distance(item[1]) < distance(best[1]) ? item : best))[0];
}

/** Tamaño CSS en puntos. */
function pointsOf(value: string): number | null {
  const match = /^([\d.]+)(pt|px)$/.exec(value.trim());
  if (!match) return null;
  return match[2] === "pt" ? Number(match[1]) : Number(match[1]) * 0.75;
}

const BLOCKS = "P, H1, H2, H3, H4, H5, H6, LI, BLOCKQUOTE, DIV, TD, TH, PRE";
const DROP =
  "head, style, script, meta, link, title, noscript, template, iframe, object, embed, svg, canvas, video, audio, button, input, select, textarea, form, nav";

/** Quita los comentarios condicionales de Word sin perder lo que llevan dentro. */
function unwrapConditionals(html: string, lost: Lost): string {
  return (
    html
      // El portapapeles los escribe como comentarios y el archivo como etiquetas.
      .replace(/<!--\[if ([^\]]*)\]-->/g, "<![if $1]>")
      .replace(/<!--\[endif\]-->/g, "<![endif]>")
      .replace(/<!--\[if gte msEquation[\s\S]*?<!\[endif\]-->/g, () => {
        lost.equations++;
        return "";
      })
      .replace(/<!--\[if gte vml 1\]>[\s\S]*?<!\[endif\]-->/g, "")
      .replace(/<!\[if !vml\]>([\s\S]*?)<!\[endif\]>/g, "$1")
      .replace(/<!\[if !msEquation\]>[\s\S]*?<!\[endif\]>/g, "")
      .replace(/<!\[if [^\]]*\]>|<!\[endif\]>/g, "")
  );
}

const isWordList = (element: Element) => /mso-list:\s*l\d+ level\d/.test(element.getAttribute("style") ?? "");

/** Párrafos de lista de Word (`mso-list`) a listas de verdad. */
function wordLists(root: HTMLElement): void {
  const items = [...root.querySelectorAll("p, h1, h2, h3, h4, h5, h6")].filter(isWordList);
  // Tramos de párrafos de lista seguidos.
  const runs: Element[][] = [];
  for (const item of items) {
    const run = runs.at(-1);
    // Otra lista de Word (`l1`, `l2`…) empieza en el primer nivel.
    const id = (element: Element) => /mso-list:\s*(l\d+) level(\d+)/.exec(element.getAttribute("style") ?? "");
    const [, list, level] = id(item)!;
    const same = run && (level !== "1" || id(run[0])![1] === list);
    if (run && same && run.at(-1)!.nextElementSibling === item) run.push(item);
    else runs.push([item]);
  }
  const document = root.ownerDocument;
  for (const run of runs) {
    const stack: { level: number; list: HTMLElement }[] = [];
    let base: number | undefined;
    run[0].before(document.createComment("lista"));
    const anchor = run[0].previousSibling!;
    for (const item of run) {
      const style = item.getAttribute("style") ?? "";
      // Una lista de un solo nivel de Word se anida con sangría en vez de niveles.
      const margin = pointsOf(/margin-left:\s*([\d.]+pt)/.exec(style)?.[1] ?? "36pt") ?? 36;
      const word = Number(/level(\d+)/.exec(style)?.[1] ?? 1);
      base ??= margin;
      const level = word + (margin > base + 9 ? 1 : 0);
      const mark = item.querySelector("[style*='mso-list:Ignore'], [style*='mso-list: Ignore']");
      const label = (mark?.textContent ?? "").replace(/\s/g, "");
      mark?.remove();
      const ordered = /^[\da-zA-Z]{1,4}[.)]$/.test(label) || /^\(\w{1,4}\)$/.test(label);
      while (stack.length && stack.at(-1)!.level > level) stack.pop();
      let top = stack.at(-1);
      if (!top || top.level < level) {
        const list = document.createElement(ordered ? "ol" : "ul");
        if (top) {
          const holder = top.list.lastElementChild ?? top.list.appendChild(document.createElement("li"));
          holder.append(list);
        } else anchor.before(list);
        top = { level, list };
        stack.push(top);
      }
      const li = document.createElement("li");
      const p = document.createElement("p");
      p.append(...item.childNodes);
      li.append(p);
      top.list.append(li);
      item.remove();
    }
    anchor.remove();
  }
}

/** Notas al pie de Word y Google Docs como `\footnote{…}`. */
function footnotes(root: HTMLElement): void {
  const references = [
    ...root.querySelectorAll<HTMLAnchorElement>("a[href^='#_ftn'], a[href^='#_edn'], a[href^='#ftnt'], a[href^='#cmnt']"),
  ];
  for (const anchor of references) {
    const target = anchor.getAttribute("href")!.slice(1);
    // La referencia de vuelta, dentro de la propia nota, no es una llamada.
    if (/_ftnref|_ednref|ftnt_ref|cmnt_ref/.test(target)) continue;
    const note =
      root.querySelector(`[id='${target}']`)?.closest("div, li") ??
      root.querySelector(`a[name='${target}']`)?.closest("div, li, p");
    const call = anchor.closest("sup") ?? anchor;
    if (!note || target.startsWith("cmnt")) {
      call.remove();
      continue;
    }
    note.querySelectorAll("a[href^='#']").forEach((back) => back.remove());
    const text = inlineLatex(note).replace(/\s+/g, " ").trim();
    const span = root.ownerDocument.createElement("span");
    span.setAttribute("data-latex", `\\footnote{${text}}`);
    call.replaceWith(span);
    note.remove();
  }
  root
    .querySelectorAll("[style*='mso-element:footnote-list'], [style*='mso-element:endnote-list']")
    .forEach((list) => list.remove());
}

/** Tabla como `tabular`. Las de una sola columna o celda son maquetación: queda su texto. */
function table(element: HTMLTableElement): void {
  const rows = [...element.rows].filter((row) => row.closest("table") === element);
  const width = Math.max(
    0,
    ...rows.map((row) => [...row.cells].reduce((sum, cell) => sum + (cell.colSpan || 1), 0)),
  );
  if (rows.length === 0 || width < 2 || element.querySelector("table")) {
    const holder = element.ownerDocument.createElement("div");
    for (const cell of element.querySelectorAll("td, th")) {
      const p = element.ownerDocument.createElement("p");
      p.append(...cell.childNodes);
      holder.append(p);
    }
    element.replaceWith(...holder.childNodes);
    return;
  }
  // Celdas ocupadas por las que bajan de filas anteriores.
  const taken = rows.map(() => new Array<boolean>(width).fill(false));
  const grid: string[][] = rows.map(() => []);
  const lengths = new Array<number>(width).fill(0);
  const alignments: string[][] = Array.from({ length: width }, () => []);
  rows.forEach((row, r) => {
    let column = 0;
    for (const cell of row.cells) {
      while (taken[r][column]) {
        grid[r].push("");
        column++;
      }
      const span = Math.min(cell.colSpan || 1, width - column);
      for (let down = 1; down < (cell.rowSpan || 1) && r + down < rows.length; down++) {
        for (let i = 0; i < span; i++) taken[r + down][column + i] = true;
      }
      let text = inlineLatex(cell).replace(/\s+/g, " ").trim().replace(/(\\newline\s*)+$/, "");
      if (cell.tagName === "TH" && text && !text.startsWith("\\textbf")) text = `\\textbf{${text}}`;
      const align = (cell.style.textAlign || cell.getAttribute("align") || "").toLowerCase();
      if (span > 1) {
        text = `\\multicolumn{${span}}{${align === "right" ? "r" : align === "center" ? "c" : "l"}}{${text}}`;
      } else {
        lengths[column] = Math.max(lengths[column], text.length);
        alignments[column].push(align);
      }
      grid[r].push(text);
      column += span;
    }
    while (column < width) {
      grid[r].push("");
      column++;
    }
  });
  const ruled =
    (element.getAttribute("border") ?? "0") !== "0" ||
    /border[^:;]*:\s*(solid|[\d.]+pt solid)/i.test(element.innerHTML);
  const total = lengths.reduce((a, b) => a + b, 0);
  const wrap = total > 70;
  const columns = lengths.map((length, i) => {
    if (wrap) return `p{${Math.max(0.08, (0.9 * Math.max(length, 4)) / Math.max(total, 1)).toFixed(2)}\\linewidth}`;
    const most = alignments[i].filter((a) => a === "right").length > alignments[i].length / 2;
    const center = alignments[i].filter((a) => a === "center").length > alignments[i].length / 2;
    return most ? "r" : center ? "c" : "l";
  });
  const rule = ruled ? "\n\\hline" : "";
  const spec = ruled ? `|${columns.join("|")}|` : columns.join(" ");
  const body = grid.map((cells) => `${cells.join(" & ")} \\\\${rule}`).join("\n");
  const latex = `\\begin{center}\n\\begin{tabular}{${spec}}${rule}\n${body}\n\\end{tabular}\n\\end{center}`;
  const div = element.ownerDocument.createElement("div");
  div.setAttribute("data-latex", latex);
  element.replaceWith(div);
}

/** Tamaño de letra más habitual del texto: será el normal del documento. `0` si el texto
 * más habitual no lo dice: usa el del otro programa y se marcan todos los demás. */
function usualSize(root: HTMLElement): number {
  const weight = new Map<number, number>();
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    let size: number | null = null;
    let at = node.parentElement;
    for (; at && at !== root && size === null; at = at.parentElement) {
      if (/^H\d$/.test(at.tagName)) break;
      size = pointsOf(at.style.fontSize);
    }
    if (at && /^H\d$/.test(at.tagName)) continue;
    const key = size ?? 0;
    weight.set(key, (weight.get(key) ?? 0) + node.textContent!.trim().length);
  }
  let best = 0;
  for (const [size, count] of weight) if (count > (weight.get(best) ?? 0)) best = size;
  return best;
}

/** Cambia los estilos en línea por etiquetas que el esquema conoce, y quita los demás. */
function styles(root: HTMLElement, keepSizes: boolean): void {
  const usual = keepSizes ? usualSize(root) : null;
  const elements = [...root.querySelectorAll<HTMLElement>("*")].reverse();
  for (const element of elements) {
    const { style } = element;
    const inline = !element.matches(BLOCKS) && !/^(TABLE|TR|TBODY|UL|OL|H\d)$/.test(element.tagName);
    const wraps: [string, Record<string, string>][] = [];
    if (inline) {
      const weight = style.fontWeight;
      if (weight === "bold" || Number(weight) >= 600) wraps.push(["b", {}]);
      if (style.fontStyle === "italic") wraps.push(["i", {}]);
      const decoration = `${style.textDecoration} ${style.textDecorationLine}`;
      if (decoration.includes("underline") && element.tagName !== "A") wraps.push(["u", {}]);
      if (decoration.includes("line-through")) wraps.push(["s", {}]);
      if (style.verticalAlign === "super") wraps.push(["sup", {}]);
      if (style.verticalAlign === "sub") wraps.push(["sub", {}]);
      if (/mono|courier|consolas|menlo/i.test(style.fontFamily)) wraps.push(["code", {}]);
      const color = hexOf(style.color);
      if (color && isColor(color)) wraps.push(["span", { style: `color: ${color}` }]);
      const raw = element.getAttribute("style") ?? "";
      const word = /mso-highlight:\s*([a-z]+)/i.exec(raw)?.[1];
      const background = hexOf(word ?? style.backgroundColor ?? "");
      if (background && (word || isColor(background)) && element.tagName !== "MARK") {
        wraps.push(["mark", { "data-color": marker(background) }]);
      }
      const size = pointsOf(style.fontSize);
      if (usual !== null && size !== null && Math.abs(size - usual) > 0.4 && !element.closest("h1, h2, h3, h4, h5, h6")) {
        wraps.push(["span", { "data-size": String(Math.round(size * 2) / 2) }]);
      }
    }
    if (element.tagName === "MARK" && !element.dataset.color) element.dataset.color = "yellow";
    const align = (style.textAlign || element.getAttribute("align") || "").toLowerCase();
    for (const name of [...element.getAttributeNames()]) {
      if (!["href", "data-latex", "data-color", "data-size", "data-title", "colspan", "rowspan"].includes(name)) {
        element.removeAttribute(name);
      }
    }
    if (!inline && (align === "center" || align === "right")) element.style.textAlign = align;
    for (const [tag, attributes] of wraps) {
      const wrapper = element.ownerDocument.createElement(tag);
      for (const [name, value] of Object.entries(attributes)) wrapper.setAttribute(name, value);
      wrapper.append(...element.childNodes);
      element.append(wrapper);
    }
  }
}

/** Espacios: los de Word para alinear sobran; un espacio duro entre palabras se queda. */
function spaces(root: HTMLElement, word: boolean): void {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
  for (const node of nodes) {
    let text = node.data.normalize("NFC").replace(/[​﻿­]/g, "");
    text = text.replace(/[  ]{2,}/g, " ");
    if (!word) text = text.replace(/ /g, " ");
    if (text !== node.data) node.data = text;
  }
}

/** Párrafos que solo tienen espacios: Word los usa para separar. */
function emptyBlocks(root: HTMLElement): void {
  for (const element of root.querySelectorAll("p, h1, h2, h3, h4, h5, h6, li, div")) {
    const empty = !element.textContent!.replace(/[\s ]/g, "") && !element.matches("[data-latex]") && !element.querySelector("[data-latex], br");
    if (empty && element.isConnected) element.remove();
  }
}

/** HTML limpio y lo que no se ha podido pegar. `title`: el documento ya tiene portada. */
export function cleanHtml(html: string, { title }: { title: boolean }): Cleaned {
  const lost: Lost = { images: 0, equations: 0 };
  const word = /urn:schemas-microsoft-com:office|class="?Mso|mso-/i.test(html);
  const google = /docs-internal-guid/.test(html);
  const document = new DOMParser().parseFromString(unwrapConditionals(html, lost), "text/html");
  const root = document.body;
  root.querySelectorAll(DROP).forEach((element) => element.remove());
  root
    .querySelectorAll<HTMLElement>("[style*='display:none'], [style*='display: none'], [style*='mso-hide:all'], [hidden], [aria-hidden='true']")
    .forEach((element) => element.remove());
  root.querySelectorAll("img, picture, v\\:shape, v\\:imagedata").forEach((image) => {
    if (image.tagName === "IMG" || image.tagName === "PICTURE") lost.images++;
    image.remove();
  });
  // Google Docs envuelve todo en <b style="font-weight:normal">.
  root.querySelectorAll<HTMLElement>("b").forEach((b) => {
    if (b.id.startsWith("docs-internal-guid") || /(^|;)\s*font-weight:\s*(normal|400)/.test(b.getAttribute("style") ?? "")) {
      b.replaceWith(...b.childNodes);
    }
  });
  root.querySelector("p.MsoTitle")?.setAttribute("data-title", "");
  footnotes(root);
  wordLists(root);
  // Listas mal anidadas (Google Docs): una lista dentro de otra va en su último elemento.
  root.querySelectorAll("ul > ul, ul > ol, ol > ul, ol > ol").forEach((list) => {
    const holder = list.previousElementSibling;
    if (holder?.tagName === "LI") holder.append(list);
  });
  root.querySelectorAll("pre").forEach((pre) => {
    const text = pre.textContent ?? "";
    const div = document.createElement("div");
    if (text.includes("\\end{verbatim}")) div.textContent = text;
    else div.setAttribute("data-latex", `\\begin{verbatim}\n${text.replace(/\n$/, "")}\n\\end{verbatim}`);
    pre.replaceWith(div);
  });
  root.querySelectorAll("table").forEach((element) => {
    if (element.isConnected) table(element);
  });
  styles(root, word || google);
  spaces(root, word);
  // Enlaces (llegarán en F4): queda su texto.
  root.querySelectorAll("a").forEach((anchor) => anchor.replaceWith(...anchor.childNodes));
  root.querySelectorAll("o\\:p, font, span:not([style]):not([data-size]):not([data-latex])").forEach((element) => {
    element.replaceWith(...element.childNodes);
  });
  // Título de Word: portada si el documento no tiene una; si no, un título sin número.
  const heading = root.querySelector("[data-title]");
  if (heading) {
    const inner = heading.innerHTML;
    const element = document.createElement(title ? "h1" : "header");
    if (title) {
      element.className = "plain";
      element.innerHTML = inner;
    } else {
      element.className = "title-block";
      element.innerHTML = `<div class="doc-title">${inner}</div><div class="doc-author"></div><div class="doc-date"></div>`;
    }
    heading.replaceWith(element);
  }
  emptyBlocks(root);
  return { html: root.innerHTML, lost };
}


export { escape };
