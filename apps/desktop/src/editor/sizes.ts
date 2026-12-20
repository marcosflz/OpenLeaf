// Tamaños de letra de LaTeX y de la página.

/** Píxeles CSS por punto TeX. */
export const PX = 96 / 72.27;

/** Comandos de tamaño de las clases estándar. */
export const NAMES = [
  "tiny",
  "scriptsize",
  "footnotesize",
  "small",
  "normalsize",
  "large",
  "Large",
  "LARGE",
  "huge",
  "Huge",
] as const;

/** Puntos de cada comando para un cuerpo de 10, 11 o 12 (`size10.clo`…). */
const TABLE: Record<number, number[]> = {
  10: [5, 7, 8, 9, 10, 12, 14.4, 17.28, 20.74, 24.88],
  11: [6, 8, 9, 10, 10.95, 12, 14.4, 17.28, 20.74, 24.88],
  12: [6, 8, 10, 10.95, 12, 14.4, 17.28, 20.74, 24.88, 24.88],
};

/** Lo que ofrece la lista de tamaños, como en Word. */
export const STEPS = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72];

/** Cuerpo de la clase (10, 11 o 12) a partir del tamaño real. */
export const bodyOf = (font: number) => (font < 10.5 ? 10 : font < 11.5 ? 11 : 12);

/** Puntos de un tamaño de la página: un comando o un número. */
export function points(size: string, body: number): number {
  const at = NAMES.indexOf(size as (typeof NAMES)[number]);
  return at < 0 ? Number(size) : TABLE[bodyOf(body)][at];
}

/** Variables CSS con cada comando de tamaño. */
export function sizeVariables(body: number): Record<string, number> {
  return Object.fromEntries(NAMES.map((name, i) => [`--s-${name}`, TABLE[bodyOf(body)][i]]));
}

/** Número para la lista de tamaños: sin decimales que no se vean. */
export const shown = (value: number) => String(Math.round(value * 10) / 10).replace(".", ",");

const UNITS: Record<string, number> = { pt: 1, mm: 2.845, cm: 28.45, in: 72.27, ex: 4.3, em: 10 };

/** Medida de LaTeX en puntos TeX, si no depende de otra. */
export function length(text: string): number | null {
  const match = /^\s*(-?[\d.]+)\s*(pt|mm|cm|in|ex|em)\s*$/.exec(text);
  return match ? Number(match[1]) * UNITS[match[2]] : null;
}

/** Alto que añade un salto de línea (`\\\\[5pt]`), en puntos TeX. */
export const breakSpace = (latex: string): number => length(/^\\\\\*?\[([^\]]*)\]/.exec(latex.trim())?.[1] ?? "") ?? 0;
