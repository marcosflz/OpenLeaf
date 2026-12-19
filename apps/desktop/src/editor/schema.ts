// Esquema de la página. Debe coincidir con `crates/document/src/pm.rs`.
import { Schema, type DOMOutputSpec, type NodeSpec } from "prosemirror-model";
import { NAMES, PX } from "./sizes";

const line = (tag: string, className: string, name: string): NodeSpec => ({
  content: "inline*",
  defining: true,
  parseDOM: [{ tag: `${tag}.${className}` }],
  toDOM: () => [tag, { class: className, "data-placeholder": name }, 0],
});

/** Ancho de una columna: tanto por ciento del texto o una medida de LaTeX. */
const boxWidth = (width: number | string) =>
  typeof width === "number" ? `${width}%` : `calc(${width} * var(--scale, 1))`;

/** Letra y color de un grupo con formato. */
const groupStyle = (size: string | null, color: string | null): Record<string, string> => ({
  ...(size ? { "data-group": size } : {}),
  style: [
    size && `font-size: calc(var(--s-${size}) * var(--scale, 1)); line-height: 1.22`,
    color && `color: ${cssColor(color)}`,
  ]
    .filter(Boolean)
    .join("; "),
});

const ALIGNS = ["left", "center", "right"];

export const schema = new Schema({
  nodes: {
    doc: {
      content: "(block | abstract | title_block | text_box)+",
      // Ajustes del preámbulo; `null` si el documento los fija de otra forma.
      attrs: {
        language: { default: null },
        font: { default: null },
        size: { default: null },
        spacing: { default: null },
        paper: { default: null },
        orientation: { default: null },
        margins: { default: null },
        indent: { default: null },
        gap: { default: null },
        headings: { default: null },
        numbers: { default: null },
      },
    },
    paragraph: {
      attrs: { align: { default: null } },
      content: "inline*",
      group: "block",
      parseDOM: [
        {
          tag: "p",
          getAttrs: (dom) => {
            const align = dom.style.textAlign;
            return { align: ALIGNS.includes(align) ? align : null };
          },
        },
      ],
      toDOM: (node): DOMOutputSpec => [
        "p",
        node.attrs.align ? { style: `text-align: ${node.attrs.align}`, class: "aligned" } : {},
        0,
      ],
    },
    heading: {
      attrs: { level: { default: 1 }, numbered: { default: true }, label: { default: null } },
      content: "inline*",
      group: "block",
      defining: true,
      // Pegar desde Word o la web: h1 pasa a ser Título 1.
      parseDOM: [1, 2, 3, 4, 5, 6].map((level) => ({
        tag: `h${level}`,
        getAttrs: (dom: HTMLElement) => ({
          level: dom.dataset.level ? Number(dom.dataset.level) : Math.min(level, 3),
          numbered: !dom.classList.contains("plain"),
        }),
      })),
      toDOM: (node): DOMOutputSpec => [
        `h${Math.max(1, node.attrs.level)}`,
        {
          "data-level": node.attrs.level,
          class: `l${node.attrs.level}${node.attrs.numbered ? "" : " plain"}`,
        },
        0,
      ],
    },
    bullet_list: {
      content: "list_item+",
      group: "block",
      parseDOM: [{ tag: "ul" }],
      toDOM: () => ["ul", 0],
    },
    ordered_list: {
      content: "list_item+",
      group: "block",
      parseDOM: [{ tag: "ol" }],
      toDOM: () => ["ol", 0],
    },
    list_item: {
      content: "paragraph block*",
      defining: true,
      parseDOM: [{ tag: "li" }],
      toDOM: () => ["li", 0],
    },
    quote: {
      content: "block+",
      group: "block",
      defining: true,
      parseDOM: [{ tag: "blockquote" }],
      toDOM: () => ["blockquote", 0],
    },
    // Fila de cajas (`minipage` seguidas) con lo que las separa (`\hfill`): columnas.
    columns: {
      content: "(box | raw_block)+",
      group: "block",
      isolating: true,
      parseDOM: [{ tag: "div.columns" }],
      toDOM: () => ["div", { class: "columns" }, 0],
    },
    box: {
      // `env` vacío: un grupo con formato (`{\small …}`) que fluye con el texto.
      attrs: {
        env: { default: "minipage" },
        args: { default: "" },
        width: { default: null },
        size: { default: null },
        color: { default: null },
      },
      content: "block+",
      group: "block",
      isolating: true,
      defining: true,
      parseDOM: [
        {
          tag: "div.box",
          getAttrs: (dom) => ({
            env: dom.dataset.env ?? "minipage",
            args: dom.dataset.args ?? "",
            width: dom.dataset.width ? (Number(dom.dataset.width) || dom.dataset.width) : null,
            size: dom.dataset.group || null,
            color: dom.style.color || null,
          }),
        },
      ],
      toDOM: (node): DOMOutputSpec => [
        "div",
        {
          class: node.attrs.env ? "box" : "box group",
          ...(node.attrs.env ? {} : groupStyle(node.attrs.size, node.attrs.color)),
          "data-env": node.attrs.env,
          "data-args": node.attrs.args,
          ...(node.attrs.width === null
            ? {}
            : { "data-width": node.attrs.width, style: `width:${boxWidth(node.attrs.width)}` }),
        },
        0,
      ],
    },
    // Cuadro de texto (`cuadrotexto`): su sitio en la hoja lo pone `box-view.ts`.
    text_box: {
      attrs: { args: { default: "(2cm,2cm){6cm}{3cm}" } },
      content: "block+",
      isolating: true,
      defining: true,
      parseDOM: [
        { tag: "div.text-box[data-box]", getAttrs: (dom) => ({ args: dom.dataset.box }) },
      ],
      toDOM: (node): DOMOutputSpec => ["div", { class: "text-box still", "data-box": node.attrs.args }, 0],
    },
    raw_block: {
      attrs: { latex: { default: "" } },
      group: "block",
      atom: true,
      defining: true,
      parseDOM: [
        { tag: "div[data-latex]", getAttrs: (dom) => ({ latex: dom.dataset.latex ?? "" }) },
      ],
      toDOM: (node) => ["div", { "data-latex": node.attrs.latex }],
      // Al copiar fuera de la página se lleva el LaTeX.
      leafText: (node) => node.attrs.latex,
    },
    abstract: {
      content: "block+",
      defining: true,
      parseDOM: [{ tag: "section.abstract" }],
      toDOM: () => ["section", { class: "abstract" }, 0],
    },
    title_block: {
      content: "doc_title doc_author doc_date",
      isolating: true,
      parseDOM: [{ tag: "header.title-block" }],
      toDOM: () => ["header", { class: "title-block" }, 0],
    },
    doc_title: line("div", "doc-title", "Título"),
    doc_author: line("div", "doc-author", "Autoría"),
    doc_date: line("div", "doc-date", "Fecha"),
    text: { group: "inline" },
    raw_inline: {
      attrs: { latex: { default: "" } },
      inline: true,
      group: "inline",
      atom: true,
      parseDOM: [
        { tag: "span[data-latex]", getAttrs: (dom) => ({ latex: dom.dataset.latex ?? "" }) },
      ],
      toDOM: (node) => ["span", { "data-latex": node.attrs.latex }],
      leafText: (node) => node.attrs.latex,
    },
    hard_break: {
      inline: true,
      group: "inline",
      selectable: false,
      parseDOM: [{ tag: "br" }],
      toDOM: () => ["br"],
      leafText: () => "\n",
    },
  },
  marks: {
    // El orden es el del LaTeX que se escribe, de fuera adentro.
    size: {
      attrs: { value: {} },
      parseDOM: [{ tag: "span[data-size]", getAttrs: (dom) => ({ value: dom.dataset.size }) }],
      toDOM: (mark) => {
        const { value } = mark.attrs;
        // Como en TeX, la letra mayor no estira la línea: manda el interlineado del párrafo.
        const named = NAMES.includes(value);
        const size = named ? `var(--s-${value})` : `${(Number(value) * PX).toFixed(3)}px`;
        return ["span", { "data-size": value, style: `font-size: calc(${size} * var(--scale, 1)); line-height: 0` }, 0];
      },
    },
    color: {
      // `css`: valor de un color que define el propio documento (`\definecolor`).
      attrs: { value: {}, css: { default: null } },
      parseDOM: [
        {
          style: "color",
          getAttrs: (value) => {
            const hex = toHex(value);
            // El negro y el blanco pegados son el color por defecto de la otra app.
            return hex && hex !== "#000000" && hex !== "#FFFFFF" ? { value: hex } : false;
          },
        },
      ],
      toDOM: (mark) => ["span", { style: `color: ${mark.attrs.css ?? cssColor(mark.attrs.value)}` }, 0],
    },
    em: {
      attrs: { command: { default: "textit" } },
      parseDOM: [{ tag: "i" }, { tag: "em" }, { style: "font-style=italic" }],
      toDOM: () => ["em", 0],
    },
    strong: {
      parseDOM: [
        // Google Docs envuelve todo en <b style="font-weight:normal">.
        { tag: "b", getAttrs: (dom) => dom.style.fontWeight !== "normal" && null },
        { tag: "strong" },
        {
          style: "font-weight",
          getAttrs: (value) => (value === "bold" || Number(value) >= 600) && null,
        },
      ],
      toDOM: () => ["strong", 0],
    },
    underline: {
      parseDOM: [{ tag: "u" }, { style: "text-decoration=underline" }],
      toDOM: () => ["u", 0],
    },
    strike: {
      parseDOM: [{ tag: "s" }, { tag: "del" }, { style: "text-decoration=line-through" }],
      toDOM: () => ["s", 0],
    },
    highlight: {
      attrs: { value: { default: "yellow" } },
      parseDOM: [
        { tag: "mark", getAttrs: (dom) => ({ value: dom.dataset.color ?? "yellow" }) },
      ],
      toDOM: (mark) => ["mark", { "data-color": mark.attrs.value }, 0],
    },
    sub: { excludes: "sub sup", parseDOM: [{ tag: "sub" }], toDOM: () => ["sub", 0] },
    sup: { excludes: "sub sup", parseDOM: [{ tag: "sup" }], toDOM: () => ["sup", 0] },
    code: { parseDOM: [{ tag: "code" }], toDOM: () => ["code", 0] },
  },
});

/** Colores con nombre de `xcolor`, que no siempre coinciden con los de CSS. */
export const XCOLOR: Record<string, string> = {
  yellow: "#FFFF00",
  green: "#00FF00",
  cyan: "#00FFFF",
  magenta: "#FF00FF",
  pink: "#FFBFBF",
  lime: "#BFFF00",
  orange: "#FF8000",
  lightgray: "#BFBFBF",
  red: "#FF0000",
  blue: "#0000FF",
  black: "#000000",
  white: "#FFFFFF",
  gray: "#808080",
  darkgray: "#404040",
  brown: "#BF8040",
  olive: "#808000",
  purple: "#BF0040",
  teal: "#008080",
  violet: "#800080",
};

export const cssColor = (value: string) => XCOLOR[value] ?? value;

/** Color CSS a `#RRGGBB`, o `null` si no es opaco y numérico. */
export function toHex(value: string): string | null {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex) return `#${hex[1].toUpperCase()}`;
  const rgb = /^rgb\((\d+), ?(\d+), ?(\d+)\)$/.exec(value);
  if (!rgb) return null;
  const digits = rgb.slice(1).map((n) => Number(n).toString(16).padStart(2, "0"));
  return `#${digits.join("").toUpperCase()}`;
}
