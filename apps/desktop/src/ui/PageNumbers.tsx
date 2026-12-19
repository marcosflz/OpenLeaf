// Número de página: el menú de Insertar, y el propio número, que se pulsa y se arrastra en la hoja.
import {
  Button,
  Checkbox,
  Dropdown,
  Field,
  Input,
  Menu,
  MenuDivider,
  MenuGroup,
  MenuGroupHeader,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  Option,
  Popover,
  PopoverSurface,
} from "@fluentui/react-components";
import { DocumentPageNumberRegular } from "@fluentui/react-icons";
import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { Layout } from "../api";
import { setDocument } from "../editor/commands";
import type { PageEditor } from "../editor/editor";
import { PX, sheetTops, textAreas } from "../editor/flow";
import {
  DEFAULT,
  FORMATS,
  numbersValue,
  type PageNumber,
  pageLabel,
  parseNumbers,
  type Place,
  PLACES,
  presets,
  textProblem,
} from "../editor/numbers";
import { type Ready, sheetHeights } from "./views";

/** Hoja y sitio junto al que se abre el panel. */
export interface NumberPanel {
  sheet: number;
  place: Place;
}

const useNumbers = (editor: PageEditor) => useSyncExternalStore(editor.subscribe, editor.snapshot).settings.numbers;
const write = (editor: PageEditor, value: string) => editor.change(setDocument("numbers", value));

/** Hoja con el número en su sitio. */
function PlaceIcon({ place }: { place: Place }) {
  const [side, align] = place.split("-");
  return (
    <svg viewBox="0 0 21 29.7" width="30" height="42" aria-hidden="true">
      <rect x=".5" y=".5" width="20" height="28.7" fill="none" stroke="currentColor" strokeWidth=".7" opacity=".45" />
      {[8, 11, 14, 17, 20].map((y) => (
        <path key={y} d={`M4 ${y}h13`} stroke="currentColor" strokeWidth=".7" opacity=".3" />
      ))}
      <rect
        x={{ left: 3, center: 8.5, right: 14 }[align]}
        y={side === "top" ? 2.5 : 24}
        width="4"
        height="3"
        rx=".6"
        fill="var(--acc)"
      />
    </svg>
  );
}

interface ButtonProps {
  editor: PageEditor;
  disabled: boolean;
  /** Abre el panel junto al número de la hoja que se está viendo. */
  onOpen(): void;
}

/** Botón «Número de página» de Insertar. */
export function PageNumberButton({ editor, disabled, onOpen }: ButtonProps) {
  const value = useNumbers(editor);
  const number = parseNumbers(value);
  return (
    <Menu>
      <MenuTrigger disableButtonEnhancement>
        <button
          type="button"
          className="big"
          aria-label="Número de página"
          title={value === null ? "Las diapositivas se numeran en su código" : "Poner, mover, cambiar o quitar los números de página"}
          disabled={disabled || value === null}
        >
          <span className="accent enlarged">
            <DocumentPageNumberRegular fontSize={24} />
          </span>
          <span className="big-label">
            Número
            <br />
            de página
          </span>
        </button>
      </MenuTrigger>
      <MenuPopover>
        <MenuList>
          <MenuGroup>
            <MenuGroupHeader>Dónde va el número</MenuGroupHeader>
            <div className="layout-grid">
              {PLACES.map(([place, name]) => (
                <MenuItem
                  key={place}
                  className={`layout-item ${number?.place === place ? "current" : ""}`}
                  onClick={() => write(editor, numbersValue({ ...(number ?? DEFAULT), place }))}
                >
                  <PlaceIcon place={place} />
                  {name}
                </MenuItem>
              ))}
            </div>
          </MenuGroup>
          <MenuDivider />
          <MenuItem onClick={onOpen}>Texto y formato…</MenuItem>
          <MenuItem disabled={value === "none"} onClick={() => write(editor, "none")}>
            Quitar los números de página
          </MenuItem>
        </MenuList>
      </MenuPopover>
    </Menu>
  );
}

interface FormProps {
  editor: PageEditor;
  language: string | null;
  onClose(): void;
}

/** Contenido del panel. Cada cambio se aplica al momento y se puede deshacer. */
function NumberForm({ editor, language, onClose }: FormProps) {
  const value = useNumbers(editor);
  const known = parseNumbers(value);
  const number = known ?? DEFAULT;
  // Lo escrito aunque aún no valga; al cambiar por otro camino (deshacer) manda el documento.
  const [text, setText] = useState(number.text);
  const [start, setStart] = useState(String(number.start));
  useEffect(() => setText(number.text), [number.text]);
  useEffect(() => setStart(String(number.start)), [number.start]);
  const change = (next: Partial<PageNumber>) => write(editor, numbersValue({ ...number, ...next }));
  const problem = textProblem(text);
  const startProblem = /^\d{1,5}$/.test(start) ? undefined : "Un número entre 0 y 99999";
  return (
    <div className="number-form">
      <strong>Número de página</strong>
      <div className="number-places" role="radiogroup" aria-label="Dónde va">
        {PLACES.map(([place, name]) => (
          <button
            key={place}
            type="button"
            role="radio"
            aria-checked={known?.place === place}
            aria-label={name}
            title={name}
            onClick={() => change({ place })}
          >
            <PlaceIcon place={place} />
          </button>
        ))}
      </div>
      <Field
        label="Texto"
        hint={problem ? undefined : text === "*" ? "Es el del documento; escribe otro para cambiarlo" : "# es el número y ## el total de páginas"}
        validationMessage={problem}
      >
        <Input
          value={text === "*" ? "" : text}
          placeholder={text === "*" ? "El del documento" : undefined}
          onChange={(_, { value }) => {
            setText(value);
            if (!textProblem(value) && value !== "*") change({ text: value.trim() });
          }}
        />
      </Field>
      <div className="number-presets">
        {presets(language).map((preset) => (
          <Button key={preset} size="small" onClick={() => change({ text: preset })}>
            {pageLabel({ ...number, skip: false, text: preset, start: 1 }, 0, 5)}
          </Button>
        ))}
      </div>
      <div className="number-row">
        <Field label="Formato">
          <Dropdown
            style={{ minWidth: 0 }}
            value={FORMATS.find(([format]) => format === number.format)?.[1] ?? ""}
            selectedOptions={[number.format]}
            onOptionSelect={(_, data) => data.optionValue && change({ format: data.optionValue })}
          >
            {FORMATS.map(([format, sample]) => (
              <Option key={format} value={format}>
                {sample}
              </Option>
            ))}
          </Dropdown>
        </Field>
        <Field label="Empezar en" validationMessage={startProblem}>
          <Input
            type="number"
            min={0}
            value={start}
            onChange={(_, { value }) => {
              setStart(value);
              if (/^\d{1,5}$/.test(value)) change({ start: Number(value) });
            }}
          />
        </Field>
      </div>
      <Checkbox
        label="Mostrar en la primera página"
        checked={!number.skip}
        onChange={(_, { checked }) => change({ skip: !checked })}
      />
      <div className="number-actions">
        <Button
          disabled={value === "none"}
          onClick={() => {
            write(editor, "none");
            onClose();
          }}
        >
          Quitar
        </Button>
        <Button appearance="primary" onClick={onClose}>
          Listo
        </Button>
      </div>
    </div>
  );
}

interface LayerProps {
  editor: PageEditor;
  ready: Ready;
  layout: Layout;
  /** Hay cambios que el PDF aún no recoge. */
  busy: boolean;
  panel: NumberPanel | null;
  onPanel(panel: NumberPanel | null): void;
}

/** Alto de la zona del número, con su línea base a tres cuartos. */
const BAND = 30;

/**
 * Sitios del número en cada hoja. El número lo imprime LaTeX; aquí se pulsa para editarlo y se
 * arrastra a otro sitio, y se dibuja mientras llega el PDF con el cambio.
 */
export function PageNumberLayer({ editor, ready, layout, busy, panel, onPanel }: LayerProps) {
  const value = useNumbers(editor);
  const number = parseNumbers(value);
  const root = useRef<HTMLDivElement>(null);
  const cancel = useRef<(() => void) | null>(null);
  /** El último gesto fue un arrastre: el clic con el que acaba no abre el panel. */
  const dragged = useRef(false);
  const [drag, setDrag] = useState<{ x: number; y: number; label: string; over: string | null } | null>(null);
  /** Con qué número se hizo el PDF que se ve. */
  const [printed, setPrinted] = useState<{ generation: number; value: string | null } | null>(null);
  useEffect(() => {
    if (!busy && printed?.generation !== ready.generation) setPrinted({ generation: ready.generation, value });
  }, [busy, ready.generation, value]);
  useEffect(() => () => cancel.current?.(), []);
  if (value === null || !ready.flow?.sheets.length) return null;

  const { metrics } = ready.flow;
  const heights = sheetHeights(ready);
  const tops = sheetTops(heights);
  const areas = textAreas(ready.flow, layout);
  const width = (metrics.width * PX) / 3;
  const pending = printed !== null && printed.value !== value;
  const old = pending ? parseNumbers(printed.value) : null;

  const box = (sheet: number, place: Place): CSSProperties => {
    const [side, align] = place.split("-");
    const { top } = areas[sheet];
    const base = side === "top" ? top - metrics.head : top + metrics.height + metrics.foot;
    const y = Math.min(Math.max(base * PX - BAND * 0.72, 0), heights[sheet] - BAND);
    return {
      left: areas[0].left * PX + width * { left: 0, center: 1, right: 2 }[align]!,
      top: tops[sheet] + y,
      width,
      height: BAND,
      justifyContent: { left: "flex-start", center: "center", right: "flex-end" }[align],
    };
  };

  /** Arrastrar lleva el número a otro sitio. */
  const grab = (event: ReactPointerEvent, sheet: number, place: Place) => {
    if (event.button !== 0 || !number) return;
    event.preventDefault();
    const from = [event.clientX, event.clientY];
    const label = pageLabel(number, sheet, heights.length) || pageLabel({ ...number, skip: false }, sheet, heights.length);
    let over: string | null = null;
    dragged.current = false;
    const move = ({ clientX: x, clientY: y }: PointerEvent) => {
      dragged.current ||= Math.hypot(x - from[0], y - from[1]) > 4;
      if (!dragged.current) return;
      const zone = document.elementsFromPoint(x, y).find((e) => e instanceof HTMLElement && e.dataset.place) as
        | HTMLElement
        | undefined;
      over = zone && root.current?.contains(zone) ? zone.dataset.place! : null;
      setDrag({ x, y, label, over });
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", stop);
      window.removeEventListener("keydown", key, true);
      cancel.current = null;
      setDrag(null);
    };
    const up = () => {
      stop();
      if (over && over !== place) write(editor, numbersValue({ ...number, place: over as Place }));
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      stop();
    };
    cancel.current = stop;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", stop);
    window.addEventListener("keydown", key, true);
  };

  /** Doble clic en un sitio vacío: pone ahí el número, o abre el que ya hay. */
  const put = (sheet: number, place: Place) => {
    if (value === "none") write(editor, numbersValue({ ...DEFAULT, place }));
    onPanel({ sheet, place: number?.place ?? place });
  };

  const anchor = () =>
    root.current?.querySelector(`[data-sheet="${panel?.sheet}"][data-place="${number?.place ?? panel?.place}"]`) ??
    root.current!;
  return (
    <div ref={root} className={`page-numbers ${drag ? "dragging" : ""}`}>
      {heights.map((_, sheet) =>
        PLACES.map(([place, name]) => {
          const here = number?.place === place;
          return (
            <div
              key={`${sheet}-${place}`}
              data-sheet={sheet}
              data-place={place}
              className={`number-zone ${here ? "here" : ""} ${drag?.over === place ? "over" : ""} ${pending && old?.place === place ? "stale" : ""} ${pending && here ? "live" : ""}`}
              style={box(sheet, place)}
              {...(here
                ? {
                    role: "button",
                    tabIndex: sheet === 0 ? 0 : -1,
                    "aria-label": `Número de la página ${sheet + 1}`,
                    title: "Número de página: pulsa para editarlo o arrástralo a otro sitio",
                    onPointerDown: (event: ReactPointerEvent) => grab(event, sheet, place),
                    // Con el clic y no al soltar: si no, ese clic contaría como «fuera» y lo cerraría.
                    onClick: () => {
                      if (!dragged.current) onPanel({ sheet, place });
                    },
                    onMouseDown: (event: React.MouseEvent) => {
                      event.preventDefault();
                      event.stopPropagation();
                    },
                    onKeyDown: (event: React.KeyboardEvent) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        onPanel({ sheet, place });
                      } else if (event.key === "Delete" || event.key === "Backspace") {
                        event.preventDefault();
                        write(editor, "none");
                      }
                    },
                  }
                : {
                    title: value === "none" ? `Doble clic para poner aquí el número de página (${name.toLowerCase()})` : undefined,
                    onDoubleClick: () => put(sheet, place),
                  })}
            >
              {pending && here && pageLabel(number, sheet, heights.length)}
            </div>
          );
        }),
      )}
      {drag && (
        <div className="number-ghost" ref={(ghost) => place(ghost, drag.x, drag.y)}>
          {drag.label}
        </div>
      )}
      <Popover
        open={panel !== null}
        onOpenChange={(_, data) => !data.open && onPanel(null)}
        positioning={{
          target: { getBoundingClientRect: () => anchor().getBoundingClientRect() },
          position: (number?.place ?? panel?.place)?.startsWith("top") ? "below" : "above",
          align: "center",
        }}
      >
        <PopoverSurface aria-label="Número de página">
          {panel && <NumberForm editor={editor} language={layout.language} onClose={() => onPanel(null)} />}
        </PopoverSurface>
      </Popover>
    </div>
  );
}

/** Lleva el rótulo que se arrastra junto al ratón, en las medidas de la página (con su zoom). */
function place(ghost: HTMLElement | null, x: number, y: number): void {
  const page = ghost?.closest(".page");
  if (!ghost || !page) return;
  const rect = page.getBoundingClientRect();
  const zoom = Number(getComputedStyle(page).zoom) || 1;
  ghost.style.left = `${(x - rect.left) / zoom + 12}px`;
  ghost.style.top = `${(y - rect.top) / zoom + 12}px`;
}
