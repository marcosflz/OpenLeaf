// Cambios de letra sueltos (`\color{white}`, `\centering`, `\small`…): valen para todo lo que
// sigue en su caja, y la página lo enseña igual que el PDF.
import type { Node } from "prosemirror-model";
import { Plugin } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { NAMES, PX } from "./sizes";
import { cssColor } from "./colors";

export interface Look {
  /** Un comando de LaTeX (`large`) o puntos. */
  size?: string;
  /** Color CSS o nombre de `xcolor`. */
  color?: string;
  bold?: boolean;
  italic?: boolean;
  caps?: boolean;
  align?: "left" | "center" | "right";
}

const ORDER = /\\(fontsize\{([\d.]+)(?:pt)?\}\{[^{}]*\}|color(\[HTML\])?\{([^{}]*)\}|[a-zA-Z]+)/g;
const ALIGNS = { centering: "center", raggedright: "left", raggedleft: "right" } as const;

/** Aspecto tras las órdenes de `latex`, partiendo de `look`. */
export function lookOf(latex: string, look: Look = {}): Look {
  const next = { ...look };
  for (const [, name, points, html, color] of latex.matchAll(ORDER)) {
    if (points) next.size = points;
    else if (color !== undefined) next.color = html ? `#${color}` : color;
    else if ((NAMES as readonly string[]).includes(name)) next.size = name;
    else if (name in ALIGNS) next.align = ALIGNS[name as keyof typeof ALIGNS];
    else if (name === "bfseries" || name === "bf") next.bold = true;
    else if (name === "mdseries") next.bold = false;
    else if (name === "itshape" || name === "it" || name === "slshape") [next.italic, next.caps] = [true, false];
    else if (name === "scshape" || name === "sc") [next.caps, next.italic] = [true, false];
    else if (name === "upshape") [next.caps, next.italic] = [false, false];
    else if (name === "normalfont") [next.bold, next.caps, next.italic] = [false, false, false];
  }
  return next;
}

export const sizeCss = (size: string) =>
  `calc(${(NAMES as readonly string[]).includes(size) ? `var(--s-${size})` : `${(Number(size) * PX).toFixed(3)}px`} * var(--scale, 1))`;

/** Estilo de ese aspecto. Un título conserva su letra (`titlesec`) y solo toma el color. */
export function lookCss(look: Look, heading = false): string {
  const color = look.color && cssColor(look.color);
  if (heading) return color ? `--loose: ${color}` : "";
  const rules: [string, string | false | undefined][] = [
    ["font-size", look.size && sizeCss(look.size)],
    ["line-height", look.size && "1.22"],
    ["color", color],
    ["--loose", color],
    ["font-weight", look.bold === undefined ? "" : look.bold ? "700" : "400"],
    ["font-style", look.italic === undefined ? "" : look.italic ? "italic" : "normal"],
    ["font-variant-caps", look.caps === undefined ? "" : look.caps ? "small-caps" : "normal"],
    ["--align", look.align && (look.align === "left" ? "left" : look.align)],
    // Con \centering y compañía no hay sangría.
    ["--indent", look.align && "0px"],
  ];
  return rules
    .filter(([, value]) => value)
    .map(([name, value]) => `${name}: ${value}`)
    .join("; ");
}

function decorate(doc: Node): DecorationSet {
  const found: Decoration[] = [];
  const walk = (parent: Node, start: number) => {
    let look: Look | null = null;
    parent.forEach((node, offset) => {
      const pos = start + offset;
      if (node.type.name === "raw_block") {
        const { latex, css } = node.attrs;
        // Solo órdenes sueltas: el interior de una tabla o de un grupo no sale de ellos.
        if (!/^(\\|\s)/.test(latex) || /\\(begin|end)\b/.test(latex)) return;
        const next: Look = lookOf(latex, look ?? {});
        if (css && /\\color\{/.test(latex)) next.color = css;
        if (Object.keys(next).length) look = next;
        return;
      }
      if (look) {
        const style = lookCss(look, node.type.name === "heading");
        if (style) found.push(Decoration.node(pos, pos + node.nodeSize, { style }));
      }
      if (!node.isTextblock && !node.isLeaf) walk(node, pos + 1);
    });
  };
  walk(doc, 0);
  return DecorationSet.create(doc, found);
}

export const looksPlugin = () => {
  const plugin: Plugin<DecorationSet> = new Plugin<DecorationSet>({
    state: {
      init: (_, state) => decorate(state.doc),
      apply: (tr, old) => (tr.docChanged ? decorate(tr.doc) : old),
    },
    props: { decorations: (state) => plugin.getState(state) },
  });
  return plugin;
};
