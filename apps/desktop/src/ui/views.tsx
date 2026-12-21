// Vistas de solo lectura: impresión (PDF real) y código.
import { Spinner } from "@fluentui/react-components";
import type { CSSProperties } from "react";
import { bandsUrl, colorUrl, type Layout, pageUrl, type PreviewState } from "../api";
import { layoutUnit, PX, SHEET_GAP, sheetTops, textAreas } from "../editor/flow";
import { cssColor } from "../editor/schema";
import { sizeVariables } from "../editor/sizes";

export type Ready = Extract<PreviewState, { state: "ready" }>;

/** Tamaños de letra de las clases estándar para cada cuerpo, en puntos. */
const SIZES: Record<number, [small: number, large: number, x: number, xx: number, huge: number]> = {
  10: [9, 12, 14.4, 17.28, 24.88],
  11: [10, 12, 14.4, 17.28, 24.88],
  12: [10.95, 14.4, 17.28, 20.74, 24.88],
};
const SMALL_LINE: Record<number, number> = { 10: 11, 11: 12, 12: 13.6 };
const A4: [number, number] = [595.276, 841.89];
/** Píxeles CSS por punto PostScript. */
const PDF_PX = 96 / 72;

export const sheetHeights = (ready: Ready): number[] =>
  ready.pages.map(([, height]) => height * PDF_PX);

/** Rótulos que escribe babel en cada idioma. */
const LABELS: Record<string, [chapter: string, abstract: string]> = {
  es: ["Capítulo", "Resumen"],
  en: ["Chapter", "Abstract"],
  "en-GB": ["Chapter", "Abstract"],
  ca: ["Capítol", "Resum"],
  gl: ["Capítulo", "Resumo"],
  eu: ["Kapitulua", "Laburpena"],
  fr: ["Chapitre", "Résumé"],
  pt: ["Capítulo", "Resumo"],
  "pt-BR": ["Capítulo", "Resumo"],
  it: ["Capitolo", "Sommario"],
  de: ["Kapitel", "Zusammenfassung"],
};

/** Familias de la página: texto, títulos y portada. Helvetica va al 95 %, como `[scaled]{helvet}`. */
const FAMILIES: Record<string, [body: string, heading: string, display: string, scale: number]> = {
  times: ["TeXGyreTermes", "TeXGyreTermes", "TeXGyreTermes", 1],
  sans: ["LMSans", "LMSans", "LMSans", 1],
  helvetica: ["TeXGyreHeros", "TeXGyreHeros", "TeXGyreHeros", 0.95],
};

/** Títulos y listas con el aspecto que les da el documento (`titlesec`, `enumitem`). */
function ownStyle(layout: Layout): Record<string, string> {
  const out: Record<string, string> = {};
  for (const { level, color, size, bold, italic, uppercase, caps, unnumbered, rule, below, align, before, after } of layout.headings) {
    const set = (name: string, value: string) => (out[`--h${level}-${name}`] = value);
    if (color) set("color", cssColor(color));
    set("size", `var(--s-${size ?? "normalsize"})`);
    set("weight", bold ? "700" : "400");
    if (unnumbered) set("number", "none");
    if (italic) set("style", "italic");
    if (uppercase) set("case", "uppercase");
    if (rule) set("rule", "linear-gradient(currentColor, currentColor)");
    // El filete va en su propia línea: baja casi un renglón desde la línea base.
    if (rule && below != null) set("below", `calc(.9em + ${layoutUnit(below * PX)}px)`);
    if (align) set("align", align);
    if (caps) set("caps", "small-caps");
    if (before !== null) set("before", `${layoutUnit(before * PX)}px`);
    if (after !== null) set("after", `${layoutUnit(after * PX)}px`);
  }
  const { marker, color: bullet, em, ...spaces } = layout.lists ?? {};
  if (marker) out["--marker"] = JSON.stringify(marker);
  if (bullet) out["--marker-color"] = cssColor(bullet);
  for (const [name, value] of Object.entries(spaces)) {
    if (value != null) out[`--list-${name}`] = `${layoutUnit(value * PX)}px`;
  }
  // `em` depende de la letra de cada lista.
  if (em != null) out["--list-left"] = `${em}em`;
  return out;
}

/** Medidas de LaTeX como variables CSS: las reales en cuanto hay una compilación. */
export function pageStyle(layout: Layout, ready: Ready | null, zoom: number): CSSProperties {
  const metrics = ready?.flow?.metrics ?? layout.metrics;
  const { left, top } = ready?.flow ? textAreas(ready.flow, layout)[0] ?? layout : layout;
  const size = metrics.font < 10.5 ? 10 : metrics.font < 11.5 ? 11 : 12;
  const [small, large, x, xx, huge] = SIZES[size];
  const heights = ready ? sheetHeights(ready) : [A4[1] * PDF_PX];
  const tops = sheetTops(heights);
  const last = heights.length - 1;
  const points = {
    "--font": metrics.font,
    "--line": metrics.line,
    "--width": metrics.width,
    "--indent": metrics.indent,
    "--skip": metrics.skip,
    "--list": metrics.list,
    "--sublist": metrics.sublist,
    "--left": left,
    "--top": top,
    "--small": small,
    "--small-line": SMALL_LINE[size],
    "--large": large,
    "--x-large": x,
    "--xx-large": xx,
    "--huge": huge,
  };
  const [chapter, abstract] = LABELS[layout.language ?? "en"] ?? LABELS.en;
  const family = FAMILIES[layout.font ?? ""];
  const named = Object.entries(sizeVariables(metrics.font));
  return {
    ...Object.fromEntries(
      [...Object.entries(points), ...named].map(([name, n]) => [name, `${layoutUnit(n * PX)}px`]),
    ),
    ...ownStyle(layout),
    "--zoom": zoom,
    "--body": family?.[0] ?? (size === 12 ? "LM12, LM" : "LM"),
    "--heading": family?.[1] ?? "LM12, LM",
    "--display": family?.[2] ?? "LM17, LM",
    "--scale": family?.[3] ?? 1,
    "--stretch": Number(layout.spacing ?? 1) || 1,
    "--chapter": JSON.stringify(chapter),
    "--abstract": JSON.stringify(abstract),
    "--dot": layout.language === "es" ? '"."' : '""',
    "--sheet-width": `${(ready?.pages[0][0] ?? A4[0]) * PDF_PX}px`,
    "--pages-height": `${tops[last] + heights[last]}px`,
  } as CSSProperties;
}

/**
 * Recorte que quita de un trozo de hoja los cuadros de texto del PDF: la página los dibuja
 * ella, y al moverlos se verían dos veces.
 */
function withoutBoxes(ready: Ready, page: number, left: number, from: number, to: number): string | undefined {
  const boxes = ready.flow?.places.filter(({ kind }) => kind === "text_box").flatMap(({ areas }) => areas);
  const here = boxes?.filter((area) => area.page === page && area.bottom > from && area.top < to);
  if (!here?.length) return undefined;
  const rect = (x: number, y: number, right: number, bottom: number) =>
    `M${x * PX} ${y * PX}H${right * PX}V${bottom * PX}H${x * PX}Z`;
  const holes = here.map((a) => rect(a.left - left - 1, a.top - from - 1, a.right - left + 1, a.bottom - from + 1));
  return `path(evenodd, "${rect(0, 0, 5000, to - from)}${holes.join("")}")`;
}

/** Hojas bajo el texto, con la cabecera, el número de página y las notas al pie del PDF. */
export function SheetBacks({ ready, zoom }: { ready: Ready | null; zoom: number }) {
  if (!ready) {
    return (
      <div className="sheet-back" style={{ inset: 0, height: A4[1] * PDF_PX, bottom: "auto" }} />
    );
  }
  const tops = sheetTops(sheetHeights(ready));
  const { sheets } = ready.flow ?? {};
  const scale = PDF_PX * Math.max(1, zoom) * devicePixelRatio;
  return ready.pages.map(([width, height], i) => {
    const sheet = sheets?.[i];
    // En puntos TeX, como el resto de la composición.
    const [right, bottom] = [(width * 72.27) / 72, (height * 72.27) / 72];
    const strips = sheet
      ? [
          [0, sheet.top - 1],
          [sheet.bottom + 1, bottom],
        ].filter(([from, to]) => to - from > 4)
      : [];
    return (
      <div
        key={i}
        className="sheet-back"
        style={{
          top: tops[i],
          // A doble cara el margen cambia: se mueve la hoja y no el texto.
          left: sheet ? (sheets![0].left - sheet.left) * PX : 0,
          width: width * PDF_PX,
          height: height * PDF_PX,
        }}
      >
        {/* Entre medias escribe la persona: del PDF solo se toma el fondo de una barra lateral. */}
        {sheet && sheet.bottom > sheet.top + 4 && (
          <img
            alt=""
            loading="lazy"
            style={{
              top: (sheet.top - 1) * PX,
              height: (sheet.bottom - sheet.top + 2) * PX,
              clipPath: withoutBoxes(ready, i, 0, sheet.top - 1, sheet.bottom + 1),
            }}
            src={bandsUrl(ready.generation, i, sheet.top, sheet.bottom)}
          />
        )}
        {ready.flow?.backs
          .filter((back) => back.page === i)
          .map((back, n) => {
            const [left, top] = [Math.max(0, back.left), Math.max(0, back.top)];
            const box = { left: left * PX, top: top * PX, width: (Math.min(right, back.right) - left) * PX, height: (Math.min(bottom, back.bottom) - top) * PX };
            const crop = [left, top, Math.min(right, back.right), Math.min(bottom, back.bottom)].map((n) => n.toFixed(1)).join("/");
            return (
              <img
                key={`fondo-${n}`}
                alt=""
                loading="lazy"
                className={back.solid ? undefined : "photo"}
                style={box}
                src={back.solid ? colorUrl(ready.generation, back) : `${pageUrl(ready.generation, i, scale)}/${crop}`}
              />
            );
          })}
        {strips.map(([from, to]) => (
          <img
            key={from}
            alt=""
            loading="lazy"
            style={{ top: from * PX, height: (to - from) * PX, clipPath: withoutBoxes(ready, i, 0, from, to) }}
            src={`${pageUrl(ready.generation, i, scale)}/0/${from.toFixed(1)}/${right.toFixed(1)}/${to.toFixed(1)}`}
          />
        ))}
      </div>
    );
  });
}

interface PrintProps {
  preview: PreviewState | null;
  ready: Ready | null;
  zoom: number;
}

/** Páginas reales del PDF. Mientras se compila se mantienen las anteriores. */
export function PrintView({ preview, ready, zoom }: PrintProps) {
  if (!ready) {
    return (
      <div className="scroller waiting">
        {preview?.state === "failed" || preview?.state === "unavailable" ? (
          <p>Aún no hay ningún PDF que mostrar. El motivo está en la barra inferior.</p>
        ) : (
          <Spinner label="Creando el PDF" />
        )}
      </div>
    );
  }
  const scale = PDF_PX * zoom;
  return (
    <div className="scroller print" style={{ gap: SHEET_GAP * zoom }}>
      {ready.pages.map(([width, height], i) => (
        <img
          key={i}
          className="sheet"
          loading="lazy"
          alt={`Página ${i + 1} de ${ready.pages.length}`}
          style={{ width: width * scale, height: height * scale }}
          src={pageUrl(ready.generation, i, scale * devicePixelRatio)}
        />
      ))}
    </div>
  );
}
