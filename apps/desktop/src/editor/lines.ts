// Corta los párrafos por donde los corta LaTeX, a partir del número de palabras de cada línea
// y del ancho de la última, que revela si está partida.
import type { Mark, Node } from "prosemirror-model";
import type { Place } from "../api";
import { formula } from "./formula";

/** Corte de línea; `offset` cuenta desde el comienzo del texto del párrafo. */
export interface Break {
  offset: number;
  hyphen: boolean;
}

/** Ancho en píxeles de un texto con unas marcas. */
export type Measure = (text: string, marks: readonly Mark[]) => number;

/** Ocupa el sitio de una fórmula: un carácter, como su posición en el documento. */
const OBJECT = "\ufffc";

/** Fórmulas y llamadas a nota miden casi lo mismo en la página y en el PDF. */
function isOpaque(node: Node): boolean {
  const latex: string = node.attrs.latex ?? "";
  return latex.startsWith("\\footnote{") || formula(latex)?.display === false;
}

const WORD = /[^ \u00a0\t\n]+/g;
/** Diferencia admitida entre el ancho de LaTeX y el del navegador, en píxeles. */
const TOLERANCE = 0.7;

export interface Cuts {
  breaks: Break[];
  /** Ajuste entre palabras con el que la penúltima línea cabe sin huecos, en píxeles. */
  squeeze: number;
}

/** Cortes de `node`, o `null` si no se pueden deducir con seguridad. */
export function breaksOf(
  node: Node,
  place: Place,
  px: number,
  lineWidth: number,
  measure: Measure,
  /** Holgura: más con letras cuyo interletraje no es idéntico al de LaTeX. */
  tolerance = TOLERANCE,
): Cuts | null {
  const segments: { from: number; text: string; marks: readonly Mark[] }[] = [];
  let text = "";
  let plain = true;
  node.forEach((child) => {
    if (child.isText) segments.push({ from: text.length, text: child.text!, marks: child.marks });
    else if (!isOpaque(child)) plain = false;
    text += child.text ?? OBJECT;
  });
  if (!plain || place.words.length !== place.lines.length) return null;

  const width = (from: number, to: number) =>
    segments.reduce((sum, segment) => {
      const start = Math.max(from - segment.from, 0);
      const end = Math.min(to - segment.from, segment.text.length);
      return end > start ? sum + measure(segment.text.slice(start, end), segment.marks) : sum;
    }, 0);
  const tokens = [...text.matchAll(WORD)].map((match) => [match.index, match.index + match[0].length]);
  /** Guion con la letra de la palabra que corta. */
  const hyphenAt = (at: number) =>
    measure("-", segments.findLast((segment) => segment.from < at)?.marks ?? []);

  const out: Break[] = [];
  // Si sobrara hueco, la última palabra del párrafo subiría de línea.
  const squeeze = () => {
    const n = out.length;
    if (!n) return 0;
    const from = out[n - 2]?.offset ?? 0;
    const line = text.slice(from, out[n - 1].offset).trimEnd();
    if (line.includes(OBJECT)) return -1;
    const free =
      lineWidth -
      (n === 1 ? place.indent * px : 0) -
      width(from, from + line.length) -
      (out[n - 1].hyphen ? hyphenAt(out[n - 1].offset) : 0);
    const spaces = line.split(/[ \u00a0]+/).length - 1;
    return spaces && free < 0 ? free / spaces - 0.02 : 0;
  };
  let token = 0;
  let cut = 0; // comienzo del resto de una palabra partida, o 0
  for (let i = 0; i < place.words.length; i++) {
    const { count, last } = place.words[i];
    const end = token + count - 1;
    if (!count || end >= tokens.length) return null;
    if (i === place.words.length - 1) {
      return end === tokens.length - 1 ? { breaks: out, squeeze: squeeze() } : null;
    }
    const [start, stop] = tokens[end];
    const from = count === 1 && cut ? cut : start;
    const target = last * px;
    if (text.slice(from, stop).includes(OBJECT)) {
      // Sin ancho conocido se supone entera; si no lo está, fallará la línea siguiente.
      token = end + 1;
      cut = 0;
      if (token >= tokens.length) return null;
      out.push({ offset: tokens[token][0], hyphen: false });
      continue;
    }
    let best = { off: Math.abs(width(from, stop) - target), offset: -1, hyphen: false };
    for (let at = from + 1; at < stop; at++) {
      // Tras un guion o una raya escritos no se añade otro.
      const own = /[-–—/]/.test(text[at - 1]);
      const off = Math.abs(width(from, at) + (own ? 0 : hyphenAt(at)) - target);
      if (off < best.off - 0.01) best = { off, offset: at, hyphen: !own };
    }
    if (best.off > tolerance) return null;
    if (best.offset < 0) {
      token = end + 1;
      cut = 0;
      if (token >= tokens.length) return null;
      out.push({ offset: tokens[token][0], hyphen: false });
    } else {
      token = end;
      cut = best.offset;
      out.push({ offset: cut, hyphen: best.hyphen });
    }
  }
  return null;
}
