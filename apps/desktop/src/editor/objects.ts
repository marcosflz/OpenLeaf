// Objetos de la página (tablas, figuras, ecuaciones, enlaces, notas, citas y referencias):
// del LaTeX a datos que editan los diálogos y de vuelta. Lo que no se reconoce sigue siendo
// LaTeX protegido y se edita como código.
import { escape } from "./latex";

const INVERSE: [string, string][] = [
  ["\\textbackslash{}", "\\"],
  ["\\textasciitilde{}", "~"],
  ["\\textasciicircum{}", "^"],
  ["\\textquotedbl{}", '"'],
  ["\\textless{}", "<"],
  ["\\textgreater{}", ">"],
  ["\\textbar{}", "|"],
  ["\\dots{}", "…"],
  ["\\%", "%"],
  ["\\&", "&"],
  ["\\$", "$"],
  ["\\#", "#"],
  ["\\_", "_"],
  ["\\{", "{"],
  ["\\}", "}"],
  ["---", "—"],
  ["--", "–"],
  ["``", "“"],
  ["''", "”"],
  ["~", " "],
  ["{}", ""],
];

/** Texto de un LaTeX sencillo, o `null` si tiene órdenes que no son letras escapadas. */
export function unescape(latex: string): string | null {
  let out = "";
  let i = 0;
  outer: while (i < latex.length) {
    for (const [from, to] of INVERSE) {
      if (latex.startsWith(from, i)) {
        out += to;
        i += from.length;
        continue outer;
      }
    }
    if ("\\{}$".includes(latex[i])) return null;
    out += latex[i++];
  }
  return out;
}

/** Fin del grupo `{…}` que empieza en `at`, o -1. */
function groupEnd(text: string, at: number): number {
  if (text[at] !== "{") return -1;
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    if (text[i] === "\\") {
      i++;
      continue;
    }
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return i;
  }
  return -1;
}

/** Argumento de `\name{…}` (el primero), con su posición. */
function argument(text: string, name: string): { value: string; start: number; end: number } | null {
  const at = text.indexOf(`\\${name}{`);
  if (at < 0) return null;
  const open = at + name.length + 1;
  const close = groupEnd(text, open);
  return close < 0 ? null : { value: text.slice(open + 1, close), start: at, end: close + 1 };
}

const labelOf = (text: string) => argument(text, "label")?.value ?? "";
const captionOf = (text: string) => {
  const caption = argument(text, "caption")?.value;
  return caption === undefined ? "" : (unescape(caption) ?? caption);
};

// ── Tablas ────────────────────────────────────────────────────────────────────────────────

export type Align = "l" | "c" | "r";

export interface Table {
  rows: string[][];
  align: Align[];
  /** Primera fila en negrita. */
  header: boolean;
  borders: boolean;
  caption: string;
  label: string;
}

export function emptyTable(rows: number, columns: number): Table {
  return {
    rows: Array.from({ length: rows }, () => Array(columns).fill("")),
    align: Array(columns).fill("l"),
    header: true,
    borders: true,
    caption: "",
    label: "",
  };
}

export function tableLatex(table: Table): string {
  const { rows, align, header, borders, caption, label } = table;
  const rule = borders ? "\\hline" : "";
  const spec = borders ? `|${align.join("|")}|` : align.join("");
  const lines = rows.map((row, i) => {
    const cells = row.map((cell) => {
      const text = escape(cell.trim());
      return header && i === 0 && text ? `\\textbf{${text}}` : text;
    });
    return `${cells.join(" & ")} \\\\${borders || (header && i === 0) ? " \\hline" : ""}`;
  });
  const top = borders ? `${rule}\n` : "";
  const parts = ["\\begin{table}[htbp]", "\\centering"];
  if (caption.trim()) parts.push(`\\caption{${escape(caption.trim())}}`);
  if (label) parts.push(`\\label{${label}}`);
  parts.push(`\\begin{tabular}{${spec}}`, `${top}${lines.join("\n")}`, "\\end{tabular}", "\\end{table}");
  return parts.join("\n");
}

/** Celdas de un `tabular` sencillo. `null` si tiene celdas combinadas u otras órdenes. */
export function parseTable(latex: string): Table | null {
  const text = latex.trim();
  const begin = /\\begin\{tabular\}\{([^}]*)\}/.exec(text);
  const end = text.indexOf("\\end{tabular}");
  if (!begin || end < 0) return null;
  const spec = begin[1].replace(/\s/g, "");
  const align = [...spec.replace(/\|/g, "")] as Align[];
  if (!align.length || align.some((a) => !"lcr".includes(a))) return null;
  let outside = text.slice(0, begin.index) + text.slice(end + "\\end{tabular}".length);
  for (const name of ["caption", "label"]) {
    for (let found = argument(outside, name); found; found = argument(outside, name)) {
      outside = outside.slice(0, found.start) + outside.slice(found.end);
    }
  }
  const known = outside
    .replace(/\\begin\{table\*?\}(\[[^\]]*\])?|\\end\{table\*?\}|\\centering|\\begin\{center\}|\\end\{center\}/g, "")
    .trim();
  if (known) return null;
  const body = text
    .slice(begin.index + begin[0].length, end)
    .replace(/\\hline/g, "")
    .trim();
  let header = false;
  const rows: string[][] = [];
  for (const line of body.split(/\\\\/)) {
    if (!line.trim()) continue;
    const cells: string[] = [];
    for (let raw of line.split(/(?<!\\)&/)) {
      raw = raw.trim();
      const bold = /^\\textbf\{([^]*)\}$/.exec(raw);
      if (bold && groupEnd(raw, 7) === raw.length - 1) {
        if (rows.length === 0) header = true;
        raw = bold[1];
      }
      const cell = unescape(raw);
      if (cell === null) return null;
      cells.push(cell);
    }
    if (cells.length !== align.length) return null;
    rows.push(cells);
  }
  if (!rows.length) return null;
  return { rows, align, header, borders: spec.includes("|"), caption: captionOf(text), label: labelOf(text) };
}

// ── Figuras ───────────────────────────────────────────────────────────────────────────────

export interface Figure {
  path: string;
  /** Fracción del ancho de línea. */
  width: number;
  caption: string;
  label: string;
  /** LaTeX de una imagen que no es una figura flotante (la foto de una columna). */
  source?: string;
}

export function figureLatex({ path, width, caption, label, source }: Figure): string {
  if (source && !caption.trim()) {
    // Dentro de una columna no puede haber figuras flotantes: solo cambia la imagen.
    const same = parseFigure(source)?.width === width;
    return source.replace(IMAGE, (_, options: string | undefined) => {
      const old = (options ?? "").split(",").filter((option) => option.trim());
      const rest = old.filter((option) => !/^\s*(width|height|scale)\s*=/.test(option));
      const next = same ? old : [`width=${Number(width.toFixed(2))}\\linewidth`, ...rest];
      return `\\includegraphics${next.length ? `[${next.join(",")}]` : ""}{${path}}`;
    });
  }
  const parts = [
    "\\begin{figure}[htbp]",
    "\\centering",
    `\\includegraphics[width=${Number(width.toFixed(2))}\\linewidth]{${path}}`,
  ];
  if (caption.trim()) parts.push(`\\caption{${escape(caption.trim())}}`);
  if (label) parts.push(`\\label{${label}}`);
  parts.push("\\end{figure}");
  return parts.join("\n");
}

const IMAGE = /\\includegraphics\*?\s*(?:\[([^\]]*)\])?\s*\{([^}]+)\}/;

/** El LaTeX no tiene más contenido que una imagen y, si acaso, su título. */
function onlyImage(text: string): boolean {
  if ((text.match(/\\includegraphics/g) ?? []).length !== 1) return false;
  let rest = text;
  for (const name of ["caption", "label"]) {
    const found = argument(rest, name);
    if (found) rest = rest.slice(0, found.start) + rest.slice(found.end);
  }
  rest = rest
    .replace(IMAGE, "")
    .replace(/(^|[^\\])%.*$/gm, "$1")
    .replace(/\\(begin|end)\{(center|figure\*?|flushleft|flushright)\}(\[[^\]]*\])?/g, "")
    .replace(/\\(centering|raggedright|raggedleft|noindent|par|hfill|smallskip|medskip|bigskip)(?![a-zA-Z])/g, "")
    .replace(/\\[vh]space\*?\{[^{}]*\}/g, "")
    .replace(/\\\\(\[[^\]]*\])?/g, "");
  return !/[^\s~{}]/.test(rest);
}

export interface Image {
  path: string;
  /** Medidas tal como las escribe LaTeX (`0.5\linewidth`, `3cm`). */
  width: string | null;
  height: string | null;
  /** Diámetro, si está recortada en círculo. */
  round: string | null;
  centered: boolean;
  caption: string;
}

/** Imagen que la página puede dibujar en lugar de su LaTeX. */
export function parseImage(latex: string): Image | null {
  const text = latex.trim();
  const image = IMAGE.exec(text);
  if (!image) return null;
  const count = (pattern: RegExp) => (text.match(pattern) ?? []).length;
  const circle = /\\clip\b[^;]*circle\s*(?:\(|\[\s*radius\s*=)\s*([\d.]+)\s*(cm|mm|pt|in)?/.exec(text);
  // Una foto recortada en círculo con tikz, sin rótulos alrededor.
  const round = circle && count(/\\includegraphics/g) === 1 && count(/\\node/g) <= 1 ? circle : null;
  if (!round && !onlyImage(text)) return null;
  const option = (name: string) =>
    new RegExp(`(?:^|,)\\s*${name}\\s*=\\s*([^,]+)`).exec(image[1] ?? "")?.[1].trim() ?? null;
  return {
    path: image[2].trim(),
    width: option("width"),
    height: option("height"),
    round: round && `${Number(round[1]) * 2}${round[2] ?? "cm"}`,
    centered: /\\centering|\\begin\{(center|figure)/.test(text),
    caption: captionOf(text),
  };
}

/** Recuadro con un rótulo (`\\fcolorbox…{\\parbox[c][5cm][c]{…}{FOTO}}`), como el hueco de una foto. */
export interface Frame {
  width: string;
  height: string | null;
  text: string;
  centered: boolean;
  /** El rótulo dice que ahí va una imagen. */
  photo: boolean;
}

export function parseFrame(latex: string): Frame | null {
  const box =
    /^(\\begin\{center\})?\s*\\(?:fcolorbox\{[^{}]*\}\{[^{}]*\}|fbox)\s*\{\\parbox((?:\[[^\]]*\])*)\{([^{}]*)\}\{([^]*)\}\}\s*(?:\\end\{center\})?$/.exec(
      latex.trim(),
    );
  if (!box) return null;
  const text = box[4]
    .replace(/\\textcolor\{[^{}]*\}|\\color\{[^{}]*\}|\\vspace\*?\{[^{}]*\}/g, "")
    .replace(/\\(centering|bfseries|itshape|tiny|scriptsize|footnotesize|small|large|Large|vfill|par)(?![a-zA-Z])/g, "")
    .replace(/[{}]/g, "")
    .trim();
  if (/[\\$&]/.test(text)) return null;
  return {
    width: box[3].trim(),
    height: /^\[[^\]]*\]\[([^\]]*)\]/.exec(box[2])?.[1] ?? null,
    text,
    centered: !!box[1],
    photo: /^(tu |your |la )?(foto|fotograf[ií]a|imagen|photo|picture|image)\b/i.test(text),
  };
}

/** Foto en el hueco de un recuadro, con su mismo ancho. */
export function photoLatex(frame: Frame, path: string): string {
  const image = `\\includegraphics[width=${frame.width}]{${path}}`;
  return frame.centered ? `\\begin{center}\n${image}\n\\end{center}` : image;
}

export function parseFigure(latex: string): Figure | null {
  const text = latex.trim();
  const image = IMAGE.exec(text);
  // Una foto junto a texto no es una imagen: su diálogo se llevaría lo demás.
  if (!image || !onlyImage(text)) return null;
  const width = /width\s*=\s*([\d.]*)\s*\\(?:linewidth|textwidth|columnwidth)/.exec(image[1] ?? "");
  return {
    path: image[2],
    width: width ? Number(width[1] || 1) : 1,
    caption: captionOf(text),
    label: labelOf(text),
    ...(/\\begin\{figure/.test(text) ? {} : { source: text }),
  };
}

/**
 * Figura o tabla sin flotar, para un cuadro de texto: ahí LaTeX no admite flotantes ni su
 * título numerado. El título se devuelve aparte o, con `keep`, queda como texto debajo.
 */
export function unfloat(latex: string, keep = false): { latex: string; caption: string } {
  const text = latex.trim();
  if (!/^\\begin\{(figure|table)\*?\}/.test(text)) return { latex, caption: "" };
  const found = argument(text, "caption");
  let out = text;
  for (const name of ["caption", "label"]) {
    const part = argument(out, name);
    if (part) out = out.slice(0, part.start) + out.slice(part.end);
  }
  out = out
    .replace(/\\(begin|end)\{(figure|table)\*?\}(\[[^\]]*\])?/g, "\\$1{center}")
    .replace(/\\centering(?![a-zA-Z])\s*/g, "")
    .replace(/\n\s*\n/g, "\n");
  if (keep && found) out = out.replace(/\\end\{center\}$/, () => `\\par ${found.value}\n\\end{center}`);
  return { latex: out, caption: found ? captionOf(text) : "" };
}

// ── Ecuaciones ────────────────────────────────────────────────────────────────────────────

export interface Equation {
  tex: string;
  /** Aparte con número; si no, en la línea o aparte sin número. */
  numbered: boolean;
  inline: boolean;
  label: string;
}

export function equationLatex({ tex, numbered, inline, label }: Equation): string {
  const body = tex.trim();
  if (inline) return `$${body}$`;
  if (!numbered) return `\\[\n${body}\n\\]`;
  return `\\begin{equation}\n${body}${label ? `\n\\label{${label}}` : ""}\n\\end{equation}`;
}

export function parseEquation(latex: string): Equation | null {
  const text = latex.trim();
  const inline = /^\$([^$]+)\$$/.exec(text) ?? /^\\\(([^]*)\\\)$/.exec(text);
  if (inline) return { tex: inline[1].trim(), numbered: false, inline: true, label: "" };
  const display = /^\\\[([^]*)\\\]$/.exec(text) ?? /^\$\$([^$]*)\$\$$/.exec(text);
  if (display) return { tex: display[1].trim(), numbered: false, inline: false, label: "" };
  const numbered = /^\\begin\{equation\}([^]*)\\end\{equation\}$/.exec(text);
  const unnumbered = /^\\begin\{equation\*\}([^]*)\\end\{equation\*\}$/.exec(text);
  const body = numbered?.[1] ?? unnumbered?.[1];
  if (body === undefined) return null;
  const label = labelOf(body);
  return {
    tex: body.replace(/\\label\{[^}]*\}/, "").trim(),
    numbered: !!numbered,
    inline: false,
    label,
  };
}

// ── En la línea: enlaces, notas, citas y referencias ──────────────────────────────────────

export interface Link {
  url: string;
  text: string;
}

export const linkLatex = ({ url, text }: Link) =>
  text.trim() && text.trim() !== url.trim()
    ? `\\href{${url.trim().replace(/[%#]/g, "\\$&")}}{${escape(text.trim())}}`
    : `\\url{${url.trim()}}`;

export function parseLink(latex: string): Link | null {
  const text = latex.trim();
  const url = /^\\url\{([^}]*)\}$/.exec(text);
  if (url) return { url: url[1], text: "" };
  const href = argument(text, "href");
  if (!href || href.start !== 0) return null;
  const rest = text.slice(href.end);
  const label = groupEnd(rest, 0) === rest.length - 1 ? unescape(rest.slice(1, -1)) : null;
  return label === null ? null : { url: href.value.replace(/\\([%#])/g, "$1"), text: label };
}

export const noteLatex = (text: string) => `\\footnote{${escape(text.trim())}}`;

export function parseNote(latex: string): string | null {
  const text = latex.trim();
  const note = argument(text, "footnote");
  return note && note.start === 0 && note.end === text.length ? unescape(note.value) : null;
}

export const citeLatex = (keys: string[]) => `\\cite{${keys.join(",")}}`;

export function parseCite(latex: string): string[] | null {
  const cite = /^\\cite\{([^}]*)\}$/.exec(latex.trim());
  return cite ? cite[1].split(",").map((key) => key.trim()) : null;
}

export const refLatex = (label: string) => `\\ref{${label}}`;

export function parseRef(latex: string): string | null {
  return /^\\ref\{([^}]*)\}$/.exec(latex.trim())?.[1] ?? null;
}

// ── Etiquetas ─────────────────────────────────────────────────────────────────────────────

export type LabelKind = "figure" | "table" | "equation" | "section";

export interface Label {
  label: string;
  kind: LabelKind;
  /** Texto para reconocerla: el título o el principio de la fórmula. */
  text: string;
}

/** Etiquetas de los objetos protegidos de un documento, en orden. */
export function labelsIn(latexes: string[]): Label[] {
  const out: Label[] = [];
  for (const latex of latexes) {
    const label = labelOf(latex);
    if (!label) continue;
    const kind: LabelKind = /\\begin\{figure|\\includegraphics/.test(latex)
      ? "figure"
      : /\\begin\{(table|tabular)/.test(latex)
        ? "table"
        : /\\begin\{(equation|align|gather)/.test(latex)
          ? "equation"
          : "section";
    const text =
      kind === "equation" ? (parseEquation(latex)?.tex ?? "").slice(0, 40) : captionOf(latex) || label;
    out.push({ label, kind, text });
  }
  return out;
}

/** Etiqueta nueva con el prefijo del tipo, sin repetir ninguna existente. */
export function newLabel(kind: LabelKind, hint: string, taken: string[]): string {
  const prefix = { figure: "fig", table: "tab", equation: "ec", section: "sec" }[kind];
  const base =
    hint
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .split("-")
      .slice(0, 3)
      .join("-") || "1";
  let label = `${prefix}:${base}`;
  for (let n = 2; taken.includes(label); n++) label = `${prefix}:${base}-${n}`;
  return label;
}

// ── Bibliografía (BibTeX) ─────────────────────────────────────────────────────────────────

export interface Source {
  key: string;
  type: "book" | "article" | "online" | "misc";
  author: string;
  title: string;
  year: string;
  /** Editorial, revista o dirección web. */
  where: string;
}

/** Entradas de un `.bib`. Solo lee los campos que muestra el diálogo. */
export function parseBib(text: string): Source[] {
  const out: Source[] = [];
  const entry = /@(\w+)\s*\{\s*([^,\s]+)\s*,/g;
  for (let match = entry.exec(text); match; match = entry.exec(text)) {
    const start = match.index + match[0].length;
    let depth = 1;
    let end = start;
    for (; end < text.length && depth; end++) {
      if (text[end] === "{") depth++;
      else if (text[end] === "}") depth--;
    }
    const body = text.slice(start, end - 1);
    const field = (name: string) => {
      const found = new RegExp(`\\b${name}\\s*=\\s*`, "i").exec(body);
      if (!found) return "";
      const at = found.index + found[0].length;
      if (body[at] === "{") return body.slice(at + 1, groupEnd(body, at)).replace(/[{}]/g, "");
      if (body[at] === '"') return body.slice(at + 1, body.indexOf('"', at + 1));
      return /^[\w.-]+/.exec(body.slice(at))?.[0] ?? "";
    };
    const kind = match[1].toLowerCase();
    out.push({
      key: match[2],
      type: kind === "book" || kind === "article" || kind === "online" ? kind : "misc",
      author: field("author"),
      title: field("title"),
      year: field("year"),
      where: field("publisher") || field("journal") || field("url") || field("howpublished"),
    });
    entry.lastIndex = end;
  }
  return out;
}

export function bibEntry(source: Source): string {
  const where = source.where.trim();
  const place = {
    book: ["publisher", where],
    article: ["journal", where],
    online: ["url", where],
    misc: ["howpublished", /^https?:/.test(where) ? `\\url{${where}}` : where],
  }[source.type];
  const fields: [string, string][] = [
    ["author", source.author],
    ["title", source.title],
    ["year", source.year],
    [place[0], place[1]],
  ];
  const type = source.type === "online" ? "misc" : source.type;
  const lines = fields.filter(([, value]) => value.trim()).map(([name, value]) => `  ${name} = {${value.trim()}}`);
  if (source.type === "online") lines.push(`  howpublished = {\\url{${where}}}`);
  return `@${type}{${source.key},\n${lines.join(",\n")}\n}\n`;
}

/** Clave de cita: apellido del primer autor y año. */
export function newKey(source: Pick<Source, "author" | "year" | "title">, taken: string[]): string {
  const first = source.author.split(/\s+and\s+/i)[0] ?? "";
  const surname = first.includes(",") ? first.split(",")[0] : (first.trim().split(/\s+/).pop() ?? "");
  const base =
    (surname || source.title.split(/\s+/)[0] || "fuente")
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "") + (source.year.trim() || "");
  let key = base || "fuente";
  for (let n = 0; taken.includes(key); n++) key = `${base}${String.fromCharCode(97 + n)}`;
  return key;
}

export const BIB_FILE = "referencias.bib";

export const bibliographyLatex = () => `\\bibliographystyle{plain}\n\\bibliography{${BIB_FILE.replace(/\.bib$/, "")}}`;
