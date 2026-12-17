// Vistas de solo lectura: impresión (PDF real) y código.
import { Button, Spinner } from "@fluentui/react-components";
import { type CSSProperties, useEffect, useState } from "react";
import { api, type DocumentInfo, type FileInfo, type Layout, pageUrl, type PreviewState } from "../api";
import { layoutUnit, PX, SHEET_GAP, sheetTops } from "../editor/flow";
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
  helvetica: ["TeXGyreHeros", "TeXGyreHeros", "TeXGyreHeros", 0.95],
};

/** Medidas de LaTeX como variables CSS: las reales en cuanto hay una compilación. */
export function pageStyle(layout: Layout, ready: Ready | null, zoom: number): CSSProperties {
  const metrics = ready?.flow?.metrics ?? layout.metrics;
  const { left, top } = ready?.flow?.sheets[0] ?? layout;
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
        {strips.map(([from, to]) => (
          <img
            key={from}
            alt=""
            loading="lazy"
            style={{ top: from * PX, height: (to - from) * PX }}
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

interface CodeProps {
  info: DocumentInfo;
  onError(error: unknown): void;
}

const size = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / 1024 / 1024).toLocaleString("es-ES", { maximumFractionDigits: 1 })} MB`;

/** LaTeX del documento y los archivos que lo acompañan, solo lectura en esta fase. */
export function CodeView({ info, onError }: CodeProps) {
  const [source, setSource] = useState("");
  const [files, setFiles] = useState<FileInfo[]>([]);
  const [chosen, setChosen] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    void (async () => {
      const files = await api.files(info.id);
      const text = await api.fileText(info.id, chosen ?? files[0].name);
      if (!current) return;
      setFiles(files);
      setSource(text);
    })().catch(onError);
    return () => {
      current = false;
    };
  }, [info, chosen]);
  const shown = chosen ?? files[0]?.name;
  return (
    <div className="code-pane">
      <nav className="files" aria-label="Archivos del documento">
        <strong>Archivos</strong>
        {files.map((file) => (
          <button
            type="button"
            key={file.name}
            className={file.name === shown ? "on" : ""}
            aria-current={file.name === shown}
            disabled={!file.text}
            title={file.name}
            onClick={() => setChosen(file.name)}
          >
            <span>{file.name}</span>
            <small>{size(file.size)}</small>
          </button>
        ))}
      </nav>
      <div className="scroller code-view">
      <div className="code-head">
        <strong>Código LaTeX</strong>
        <span className="muted">
          {shown} · solo lectura por ahora
        </span>
        <span className="spacer" />
        <Button
          size="small"
          onClick={() => void navigator.clipboard.writeText(source).catch(onError)}
        >
          Copiar
        </Button>
      </div>
      <ol tabIndex={0} aria-label="Código LaTeX">
        {source.split("\n").map((text, i) => (
          <li key={i}>{highlight(text)}</li>
        ))}
      </ol>
      </div>
    </div>
  );
}

function highlight(text: string) {
  return text.split(/(\\(?:[A-Za-z@]+|.)|(?<!\\)%.*$)/).map((part, i) =>
    i % 2 === 0 ? (
      part
    ) : (
      <span key={i} className={part.startsWith("%") ? "tok-comment" : "tok-command"}>
        {part}
      </span>
    ),
  );
}
