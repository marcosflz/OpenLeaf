const time = new Intl.DateTimeFormat("es-ES", { hour: "numeric", minute: "2-digit" });
const weekday = new Intl.DateTimeFormat("es-ES", { weekday: "long" });
const day = new Intl.DateTimeFormat("es-ES", { day: "numeric", month: "long" });
const full = new Intl.DateTimeFormat("es-ES", { dateStyle: "long" });

/** «Hace 5 minutos», «Ayer a las 18:20», «9 de diciembre». */
export function when(milliseconds: number, now = new Date()): string {
  const date = new Date(milliseconds);
  const minutes = Math.floor((now.getTime() - milliseconds) / 60_000);
  if (minutes < 1) return "Ahora mismo";
  if (minutes < 60) return `Hace ${minutes} ${minutes === 1 ? "minuto" : "minutos"}`;
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((midnight(now) - midnight(date)) / 86_400_000);
  if (days === 0) return `Hoy a las ${time.format(date)}`;
  if (days === 1) return `Ayer a las ${time.format(date)}`;
  if (days < 7) {
    const name = weekday.format(date);
    return `${name[0].toUpperCase()}${name.slice(1)} a las ${time.format(date)}`;
  }
  return date.getFullYear() === now.getFullYear() ? day.format(date) : full.format(date);
}

/** Dos últimas carpetas que contienen el documento. */
export function location(path: string | null): string {
  if (!path) return "Borrador sin guardar";
  const parts = path.split(/[\\/]/);
  const file = parts.pop();
  if (file === "main.tex") parts.pop(); // La carpeta es el propio documento.
  return parts.slice(-2).join(" › ");
}

export const plural = (n: number, one: string, many: string) =>
  `${n.toLocaleString("es-ES", { useGrouping: "always" })} ${n === 1 ? one : many}`;

/** Idiomas que el documento sabe escribir (`crates/document/src/settings.rs`). */
export const LANGUAGES: [string, string][] = [
  ["es", "Español"],
  ["en", "Inglés (Estados Unidos)"],
  ["en-GB", "Inglés (Reino Unido)"],
  ["ca", "Catalán"],
  ["gl", "Gallego"],
  ["eu", "Euskera"],
  ["fr", "Francés"],
  ["pt", "Portugués"],
  ["pt-BR", "Portugués (Brasil)"],
  ["it", "Italiano"],
  ["de", "Alemán"],
];

export const languageName = (tag: string | null) =>
  LANGUAGES.find(([id]) => id === tag)?.[1] ?? "Inglés (Estados Unidos)";
