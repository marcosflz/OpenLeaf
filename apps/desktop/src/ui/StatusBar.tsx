import {
  Button,
  Menu,
  MenuItemRadio,
  MenuList,
  MenuPopover,
  MenuTrigger,
  Popover,
  PopoverSurface,
  PopoverTrigger,
  Slider,
  Spinner,
  Tooltip,
} from "@fluentui/react-components";
import {
  Add16Regular,
  ArrowDownload16Regular,
  BookLetter20Regular,
  CheckmarkCircle16Regular,
  Code16Regular,
  SplitVertical16Regular,
  DocumentText16Regular,
  ErrorCircle16Regular,
  Print16Regular,
  Subtract16Regular,
} from "@fluentui/react-icons";
import type { PreviewState } from "../api";
import type { SpellingStatus } from "../editor/spelling";
import { LANGUAGES, languageName, plural } from "./format";

export type Mode = "edit" | "print" | "code" | "split";
export const MODES = [
  { id: "edit", name: "Edición", icon: <DocumentText16Regular /> },
  { id: "print", name: "Impresión", icon: <Print16Regular /> },
  { id: "code", name: "Código", icon: <Code16Regular /> },
  { id: "split", name: "Página y código", icon: <SplitVertical16Regular /> },
] as const;

interface Props {
  words: number;
  pages: number | null;
  preview: PreviewState | null;
  mode: Mode;
  zoom: number;
  onMode(mode: Mode): void;
  onZoom(zoom: number): void;
  language: string | null;
  /** `false`: el idioma lo fija el documento de otra forma. */
  canChangeLanguage: boolean;
  spelling: SpellingStatus;
  mistakes: number;
  onLanguage(language: string): void;
  onSpelling(): void;
  onInstall(): void;
}

function PdfStatus({ preview, onInstall }: { preview: PreviewState | null; onInstall(): void }) {
  switch (preview?.state) {
    case "ready":
      if (preview.cut.length) {
        const pages = [...new Set(preview.cut.flatMap(([page]) => page ?? []))];
        return (
          <Popover positioning="above-start">
            <PopoverTrigger disableButtonEnhancement>
              <button type="button" className="pdf-status warn">
                <ErrorCircle16Regular />
                Hay texto cortado en el PDF
              </button>
            </PopoverTrigger>
            <PopoverSurface className="problems">
              <strong>En {pages.length ? `la hoja ${pages.join(", ")}` : "una hoja"} hay más contenido del que cabe</strong>
              <p>
                Sobran {preview.cut.map(([, size]) => `${String(size).replace(".", ",")} cm`).join(" y ")} por abajo, que no
                se ven en el PDF. Las columnas no pasan solas a la hoja siguiente: acorta el texto o lleva una parte a
                otra fila de columnas en una hoja nueva.
              </p>
            </PopoverSurface>
          </Popover>
        );
      }
      return (
        <span className="pdf-status ok" title={`Compilado en ${preview.milliseconds} ms`}>
          <CheckmarkCircle16Regular />
          PDF al día
        </span>
      );
    case "running":
      return (
        <span className="pdf-status">
          <Spinner size="extra-tiny" />
          {preview.installing ? `Descargando «${preview.installing}»` : "Actualizando PDF"}
        </span>
      );
    case "unavailable":
      return (
        <span className="pdf-status warn">
          <ErrorCircle16Regular />
          No se encuentra LaTeX en este equipo
        </span>
      );
    case "failed": {
      const missing = [...new Set(preview.problems.flatMap((problem) => problem.package ?? []))];
      return (
        <Popover positioning="above-start">
          <PopoverTrigger disableButtonEnhancement>
            <button type="button" className="pdf-status warn">
              <ErrorCircle16Regular />
              El PDF no se ha podido actualizar
            </button>
          </PopoverTrigger>
          <PopoverSurface className="problems">
            <strong>
              LaTeX ha encontrado {plural(preview.problems.length, "problema", "problemas")}
            </strong>
            <ul>
              {preview.problems.slice(0, 6).map((problem, i) => (
                <li key={i}>
                  {problem.message}
                  {problem.line !== null && (
                    <span className="muted"> (línea {problem.line})</span>
                  )}
                </li>
              ))}
            </ul>
            {missing.length > 0 && (
              <div className="install">
                <p>
                  Falta {missing.length === 1 ? "un paquete" : "algún paquete"} de LaTeX. Se puede
                  descargar de CTAN, el archivo oficial de LaTeX, y se guarda en este equipo.
                </p>
                <Button appearance="primary" icon={<ArrowDownload16Regular />} onClick={onInstall}>
                  Descargar e instalar
                </Button>
              </div>
            )}
          </PopoverSurface>
        </Popover>
      );
    }
    default:
      return null;
  }
}

const SPELLING: Record<SpellingStatus, string> = {
  off: "Ortografía desactivada",
  checking: "Revisando la ortografía",
  ready: "Sin errores de ortografía",
  unsupported: "Windows no tiene corrector para este idioma",
};

export function StatusBar(props: Props) {
  const { words, pages, preview, mode, zoom, onMode, onZoom } = props;
  const { language, spelling, mistakes } = props;
  const spellingText =
    spelling === "ready" && mistakes
      ? `${plural(mistakes, "posible error", "posibles errores")} de ortografía (F7)`
      : SPELLING[spelling];
  return (
    <footer className="status-bar">
      {pages !== null && <span>{plural(pages, "página", "páginas")}</span>}
      <span>{plural(words, "palabra", "palabras")}</span>
      <Tooltip content={spellingText} relationship="label">
        <button
          type="button"
          className={`spelling ${spelling === "ready" && mistakes ? "warn" : ""}`}
          onClick={props.onSpelling}
        >
          <BookLetter20Regular />
        </button>
      </Tooltip>
      <Menu
        checkedValues={{ language: [language ?? "en"] }}
        onCheckedValueChange={(_, data) => props.onLanguage(data.checkedItems[0])}
      >
        <MenuTrigger disableButtonEnhancement>
          <button
            type="button"
            className="language"
            title="Idioma del documento: ortografía, guiones y textos como «Capítulo»"
            disabled={!props.canChangeLanguage}
          >
            {languageName(language)}
          </button>
        </MenuTrigger>
        <MenuPopover>
          <MenuList>
            {LANGUAGES.map(([id, name]) => (
              <MenuItemRadio key={id} name="language" value={id}>
                {name}
              </MenuItemRadio>
            ))}
          </MenuList>
        </MenuPopover>
      </Menu>
      <PdfStatus preview={preview} onInstall={props.onInstall} />
      <span className="spacer" />
      <div role="group" aria-label="Vista">
        {MODES.map(({ id, name, icon }) => (
          <Tooltip key={id} content={name} relationship="label">
            <button
              type="button"
              className={mode === id ? "view on" : "view"}
              aria-pressed={mode === id}
              onClick={() => onMode(id)}
            >
              {icon}
            </button>
          </Tooltip>
        ))}
      </div>
      <Button
        size="small"
        appearance="subtle"
        aria-label="Alejar"
        icon={<Subtract16Regular />}
        onClick={() => onZoom(zoom - 10)}
      />
      <Slider
        size="small"
        className="zoom"
        aria-label="Zoom"
        min={50}
        max={200}
        value={zoom}
        onChange={(_, data) => onZoom(Math.round(data.value / 5) * 5)}
      />
      <Button
        size="small"
        appearance="subtle"
        aria-label="Acercar"
        icon={<Add16Regular />}
        onClick={() => onZoom(zoom + 10)}
      />
      <button
        type="button"
        className="percent"
        title="Volver al 100 %"
        onClick={() => onZoom(100)}
      >
        {zoom} %
      </button>
    </footer>
  );
}
