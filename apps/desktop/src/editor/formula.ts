// Reconoce las fórmulas que KaTeX puede dibujar.
const MATH_ENVIRONMENTS = /^\\begin\{(equation|align|gather|multline|displaymath)(\*?)\}/;

export interface Formula {
  tex: string;
  display: boolean;
  numbered: boolean;
}

/** Fórmula que KaTeX puede dibujar, o `null`. */
export function formula(latex: string): Formula | null {
  const text = latex.trim();
  const environment = MATH_ENVIRONMENTS.exec(text);
  if (environment) {
    const [open, name, star] = environment;
    const close = `\\end{${name}${star}}`;
    if (!text.endsWith(close)) return null;
    const inner = text.slice(open.length, -close.length).replace(/\\label\{[^}]*\}/g, "");
    const tex =
      name === "align"
        ? `\\begin{aligned}${inner}\\end{aligned}`
        : name === "gather" || name === "multline"
          ? `\\begin{gathered}${inner}\\end{gathered}`
          : inner;
    return { tex, display: true, numbered: !star && name !== "displaymath" };
  }
  for (const [open, close, display] of [
    ["$$", "$$", true],
    ["\\[", "\\]", true],
    ["\\(", "\\)", false],
    ["$", "$", false],
  ] as const) {
    if (text.startsWith(open) && text.endsWith(close) && text.length > open.length + close.length) {
      return { tex: text.slice(open.length, -close.length), display, numbered: false };
    }
  }
  return null;
}
