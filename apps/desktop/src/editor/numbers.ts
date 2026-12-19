// Número de página: el mismo valor que lee y escribe `crates/document/src/settings/numbers.rs`.

export const PLACES = [
  ["top-left", "Arriba a la izquierda"],
  ["top-center", "Arriba en el centro"],
  ["top-right", "Arriba a la derecha"],
  ["bottom-left", "Abajo a la izquierda"],
  ["bottom-center", "Abajo en el centro"],
  ["bottom-right", "Abajo a la derecha"],
] as const;
export type Place = (typeof PLACES)[number][0];

/** Formatos de LaTeX con una muestra. */
export const FORMATS = [
  ["arabic", "1, 2, 3…"],
  ["roman", "i, ii, iii…"],
  ["Roman", "I, II, III…"],
  ["alph", "a, b, c…"],
  ["Alph", "A, B, C…"],
] as const;

export interface PageNumber {
  place: Place;
  format: string;
  start: number;
  /** La primera hoja no lo lleva. */
  skip: boolean;
  /** `#` es el número y `##` el total; `*`, un texto del documento que no se sabe leer. */
  text: string;
}

export const DEFAULT: PageNumber = { place: "bottom-center", format: "arabic", start: 1, skip: false, text: "#" };

/** `null` si no hay números o los pone el documento a su manera. */
export function parseNumbers(value: string | null): PageNumber | null {
  const [place, format, start, first, ...text] = (value ?? "").split("|");
  if (!text.length || !PLACES.some(([name]) => name === place)) return null;
  return { place: place as Place, format, start: Number(start), skip: first === "skip", text: text.join("|") };
}

export const numbersValue = ({ place, format, start, skip, text }: PageNumber): string =>
  [place, format, start, skip ? "skip" : "all", text].join("|");

/** Motivo por el que no se puede escribir ese texto. */
export function textProblem(text: string): string | undefined {
  if (text === "*") return undefined;
  const wrong = /[\\{}~^"<>|`]/.exec(text);
  if (wrong) return `No se puede usar ${wrong[0]}`;
  if (!text.replaceAll("##", "").includes("#")) return "Falta #, que es donde va el número";
  return text.length > 100 ? "Es demasiado largo" : undefined;
}

const ROMAN: [number, string][] = [
  [1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"],
  [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"],
];

/** Número con el formato de LaTeX. */
export function formatNumber(value: number, format: string): string {
  if (format === "alph") return value >= 1 && value <= 26 ? String.fromCharCode(96 + value) : "";
  if (format === "roman") {
    let rest = value;
    let out = "";
    for (const [size, letters] of ROMAN) {
      for (; rest >= size; rest -= size) out += letters;
    }
    return out;
  }
  if (format === "Alph" || format === "Roman") return formatNumber(value, format.toLowerCase()).toUpperCase();
  return String(value);
}

/** Lo que se imprime en la hoja `sheet` (desde 0) de `total`. */
export function pageLabel({ format, start, skip, text }: PageNumber, sheet: number, total: number): string {
  if (skip && sheet === 0) return "";
  const number = formatNumber(start + sheet, format);
  return (text === "*" ? "#" : text).replace(/##|#/g, (found) => (found === "##" ? String(total) : number));
}

/** Textos habituales en el idioma del documento. */
export function presets(language: string | null): string[] {
  const [page, of] = {
    es: ["Página", "de"],
    ca: ["Pàgina", "de"],
    gl: ["Páxina", "de"],
    pt: ["Página", "de"],
    fr: ["Page", "sur"],
    it: ["Pagina", "di"],
    de: ["Seite", "von"],
    en: ["Page", "of"],
  }[(language ?? "en").split("-")[0]] ?? ["", ""];
  return ["#", "- # -", "# / ##", ...(page ? [`${page} #`, `${page} # ${of} ##`] : [])];
}
