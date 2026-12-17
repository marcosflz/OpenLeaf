// Texto a LaTeX para lo que la página guarda como bloque protegido (tablas y notas pegadas).
// Sigue las mismas reglas que `crates/document/src/emit.rs`.

const SPECIAL: Record<string, string> = {
  "\\": "\\textbackslash{}",
  "~": "\\textasciitilde{}",
  "^": "\\textasciicircum{}",
  '"': "\\textquotedbl{}",
  "<": "\\textless{}",
  ">": "\\textgreater{}",
  "|": "\\textbar{}",
  "%": "\\%",
  "&": "\\&",
  $: "\\$",
  "#": "\\#",
  _: "\\_",
  "{": "\\{",
  "}": "\\}",
  " ": "~",
  "—": "---",
  "–": "--",
  "“": "``",
  "”": "''",
  "…": "\\dots{}",
};

/** Escapa un texto. */
export function escape(text: string): string {
  let out = "";
  for (const c of text) {
    const joins =
      ("-—–".includes(c) && out.endsWith("-")) ||
      ("`“".includes(c) && /[`?!]$/.test(out)) ||
      ("'”".includes(c) && out.endsWith("'")) ||
      (c === "," && out.endsWith(","));
    if (joins) out += "{}";
    out += SPECIAL[c] ?? c;
  }
  return out;
}

const WRAP: [string, (style: CSSStyleDeclaration, tag: string) => boolean][] = [
  ["textbf", (s, tag) => ["B", "STRONG"].includes(tag) || Number(s.fontWeight) >= 600 || s.fontWeight === "bold"],
  ["textit", (s, tag) => ["I", "EM"].includes(tag) || s.fontStyle === "italic"],
  ["underline", (s, tag) => tag === "U" || s.textDecoration.includes("underline")],
  ["textsuperscript", (_, tag) => tag === "SUP"],
  ["textsubscript", (_, tag) => tag === "SUB"],
];

/** LaTeX del contenido de un elemento, con negrita, cursiva, subrayado e índices. */
export function inlineLatex(node: Node): string {
  if (node.nodeType === 3) return escape((node.textContent ?? "").replace(/\s+/g, " "));
  if (!(node instanceof Element)) return "";
  const latex = node.getAttribute("data-latex");
  if (latex !== null) return latex;
  if (node.tagName === "BR") return "\\newline ";
  let inner = [...node.childNodes].map(inlineLatex).join("");
  if (["P", "DIV", "LI"].includes(node.tagName) && node.nextElementSibling) inner += " ";
  const style = (node as HTMLElement).style;
  for (const [command, test] of WRAP) {
    if (style && test(style, node.tagName) && inner.trim()) inner = `\\${command}{${inner}}`;
  }
  return inner;
}
