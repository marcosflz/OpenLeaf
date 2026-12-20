// Editores visuales de los objetos de la página: nadie necesita escribir LaTeX para usarlos.
import {
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Dropdown,
  Field,
  Input,
  Option,
  Radio,
  RadioGroup,
  Slider,
  Tab,
  TabList,
  Textarea,
  Tooltip,
} from "@fluentui/react-components";
import {
  Add16Regular,
  ArrowDown16Regular,
  ArrowUp16Regular,
  Delete16Regular,
  TextAlignCenter16Regular,
  TextAlignLeft16Regular,
  TextAlignRight16Regular,
} from "@fluentui/react-icons";
import katex from "katex";
import { type FormEvent, type JSX, type ReactNode, useMemo, useState } from "react";
import { fileUrl } from "../api";
import {
  type Align,
  type Equation,
  type Figure,
  type Label,
  type Link,
  newKey,
  type Source,
  type Table,
} from "../editor/objects";

interface Shell {
  title: string;
  wide?: boolean;
  /** Texto del botón principal. */
  action?: string;
  valid?: boolean;
  onSubmit(): void;
  onClose(): void;
  /** Abre el LaTeX del objeto (solo al editar uno que ya existe). */
  onCode?(): void;
  children: ReactNode;
}

function ObjectDialog({ title, wide, action = "Aceptar", valid = true, onSubmit, onClose, onCode, children }: Shell) {
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (valid) onSubmit();
  };
  return (
    <Dialog open onOpenChange={(_, data) => !data.open && onClose()}>
      <DialogSurface style={{ maxWidth: wide ? 820 : 520 }}>
        <form onSubmit={submit}>
          <DialogBody>
            <DialogTitle>{title}</DialogTitle>
            <DialogContent className="dialog-fields">{children}</DialogContent>
            <DialogActions>
              <Button appearance="primary" type="submit" disabled={!valid}>
                {action}
              </Button>
              <Button onClick={onClose}>Cancelar</Button>
              {onCode && (
                <Button appearance="subtle" className="code-button" onClick={onCode}>
                  Editar el LaTeX
                </Button>
              )}
            </DialogActions>
          </DialogBody>
        </form>
      </DialogSurface>
    </Dialog>
  );
}

// ── Tabla ─────────────────────────────────────────────────────────────────────────────────

interface TableProps {
  onCode?(): void;
  initial: Table;
  onSave(table: Table): void;
  onClose(): void;
}

const ALIGNS: [Align, string, JSX.Element][] = [
  ["l", "Alinear a la izquierda", <TextAlignLeft16Regular key="l" />],
  ["c", "Centrar", <TextAlignCenter16Regular key="c" />],
  ["r", "Alinear a la derecha", <TextAlignRight16Regular key="r" />],
];

/** Celdas, filas, columnas, alineación, bordes y título. */
export function TableDialog({ initial, onSave, onClose, onCode }: TableProps) {
  const [table, setTable] = useState(initial);
  const [focus, setFocus] = useState<[number, number]>([0, 0]);
  const columns = table.align.length;
  const change = (next: Partial<Table>) => setTable((old) => ({ ...old, ...next }));
  const setCell = (row: number, column: number, value: string) =>
    change({ rows: table.rows.map((cells, r) => (r === row ? cells.map((c, k) => (k === column ? value : c)) : cells)) });
  const [row, column] = focus;
  const addRow = (at: number) =>
    change({ rows: [...table.rows.slice(0, at), Array(columns).fill(""), ...table.rows.slice(at)] });
  const addColumn = (at: number) =>
    change({
      rows: table.rows.map((cells) => [...cells.slice(0, at), "", ...cells.slice(at)]),
      align: [...table.align.slice(0, at), "l", ...table.align.slice(at)],
    });
  const removeRow = () => {
    if (table.rows.length > 1) {
      change({ rows: table.rows.filter((_, r) => r !== row) });
      setFocus([Math.max(0, row - 1), column]);
    }
  };
  const removeColumn = () => {
    if (columns > 1) {
      change({
        rows: table.rows.map((cells) => cells.filter((_, k) => k !== column)),
        align: table.align.filter((_, k) => k !== column),
      });
      setFocus([row, Math.max(0, column - 1)]);
    }
  };
  const move = (by: number) => {
    const to = row + by;
    if (to < 0 || to >= table.rows.length) return;
    const rows = [...table.rows];
    [rows[row], rows[to]] = [rows[to], rows[row]];
    change({ rows });
    setFocus([to, column]);
  };
  const tool = (label: string, icon: JSX.Element, onClick: () => void, disabled = false) => (
    <Tooltip content={label} relationship="label">
      <Button size="small" appearance="subtle" icon={icon} disabled={disabled} onClick={onClick} />
    </Tooltip>
  );
  return (
    <ObjectDialog title="Tabla" wide onSubmit={() => onSave(table)} onClose={onClose} onCode={onCode}>
      <div className="table-tools" role="toolbar" aria-label="Filas y columnas">
        <Button size="small" icon={<Add16Regular />} onClick={() => addRow(row + 1)}>
          Fila debajo
        </Button>
        <Button size="small" icon={<Add16Regular />} onClick={() => addColumn(column + 1)}>
          Columna a la derecha
        </Button>
        {tool("Eliminar fila", <Delete16Regular />, removeRow, table.rows.length < 2)}
        <span className="muted">fila</span>
        {tool("Eliminar columna", <Delete16Regular />, removeColumn, columns < 2)}
        <span className="muted">columna</span>
        {tool("Subir fila", <ArrowUp16Regular />, () => move(-1), row === 0)}
        {tool("Bajar fila", <ArrowDown16Regular />, () => move(1), row === table.rows.length - 1)}
        <span className="divider" />
        {ALIGNS.map(([align, label, icon]) => (
          <Tooltip key={align} content={`${label} la columna`} relationship="label">
            <Button
              size="small"
              appearance={table.align[column] === align ? "primary" : "subtle"}
              icon={icon}
              aria-pressed={table.align[column] === align}
              onClick={() => change({ align: table.align.map((a, k) => (k === column ? align : a)) })}
            />
          </Tooltip>
        ))}
      </div>
      <div className="table-grid" style={{ gridTemplateColumns: `repeat(${columns}, minmax(80px, 1fr))` }}>
        {table.rows.map((cells, r) =>
          cells.map((cell, k) => (
            <input
              key={`${r}-${k}`}
              className={`cell${table.header && r === 0 ? " head" : ""}${r === row && k === column ? " current" : ""}`}
              style={{ textAlign: { l: "left", c: "center", r: "right" }[table.align[k]] as "left" }}
              aria-label={`Fila ${r + 1}, columna ${k + 1}`}
              value={cell}
              onFocus={() => setFocus([r, k])}
              onChange={(event) => setCell(r, k, event.target.value)}
              onKeyDown={(event) => {
                // Tab en la última celda añade una fila, como en Word.
                if (event.key === "Tab" && !event.shiftKey && r === table.rows.length - 1 && k === columns - 1) {
                  addRow(table.rows.length);
                }
              }}
            />
          )),
        )}
      </div>
      <div className="inline-fields">
        <Checkbox label="Fila de encabezado" checked={table.header} onChange={(_, d) => change({ header: !!d.checked })} />
        <Checkbox label="Bordes" checked={table.borders} onChange={(_, d) => change({ borders: !!d.checked })} />
      </div>
      <Field label="Título" hint="Aparece numerado sobre la tabla: «Tabla 1: …». Vacío, sin título.">
        <Input value={table.caption} onChange={(_, d) => change({ caption: d.value })} />
      </Field>
    </ObjectDialog>
  );
}

/** Cuadrícula para elegir filas y columnas, como en el botón Tabla de Word. */
export function TablePicker({ onPick }: { onPick(rows: number, columns: number): void }) {
  const [over, setOver] = useState<[number, number]>([0, 0]);
  return (
    <div className="table-picker" onMouseLeave={() => setOver([0, 0])}>
      <div className="picker-label">{over[0] ? `Tabla de ${over[1]}×${over[0]}` : "Insertar tabla"}</div>
      <div className="picker-grid" role="grid" aria-label="Tamaño de la tabla">
        {Array.from({ length: 8 }, (_, r) =>
          Array.from({ length: 10 }, (_, k) => (
            <button
              type="button"
              key={`${r}-${k}`}
              aria-label={`${r + 1} filas, ${k + 1} columnas`}
              className={r < over[0] && k < over[1] ? "on" : ""}
              onMouseEnter={() => setOver([r + 1, k + 1])}
              onFocus={() => setOver([r + 1, k + 1])}
              onClick={() => onPick(r + 1, k + 1)}
            />
          )),
        )}
      </div>
    </div>
  );
}

// ── Imagen ────────────────────────────────────────────────────────────────────────────────

interface FigureProps {
  onCode?(): void;
  initial: Figure;
  onSave(figure: Figure): void;
  onClose(): void;
}

interface ImageProps extends FigureProps {
  /** Elige otro archivo; `null` si se cancela. */
  onPick(): Promise<string | null>;
}

export function ImageDialog({ initial, onPick, onSave, onClose, onCode }: ImageProps) {
  const [figure, setFigure] = useState(initial);
  const percent = Math.round(figure.width * 100);
  return (
    <ObjectDialog title="Imagen" onSubmit={() => onSave(figure)} onClose={onClose} onCode={onCode}>
      <div className="image-preview">
        <img src={fileUrl(figure.path)} alt="" style={{ width: `${percent}%` }} />
      </div>
      <Button
        className="image-change"
        onClick={() =>
          void onPick().then((path) => {
            if (path) setFigure((old) => ({ ...old, path }));
          })
        }
      >
        Cambiar imagen…
      </Button>
      <Field label={`Ancho: ${percent} % del texto`}>
        <Slider
          min={10}
          max={100}
          step={5}
          value={percent}
          onChange={(_, d) => setFigure({ ...figure, width: d.value / 100 })}
        />
      </Field>
      <Field label="Título" hint="Aparece numerado bajo la imagen: «Figura 1: …». Vacío, sin título.">
        <Input value={figure.caption} onChange={(_, d) => setFigure({ ...figure, caption: d.value })} />
      </Field>
    </ObjectDialog>
  );
}

// ── Ecuación ──────────────────────────────────────────────────────────────────────────────

/** Botones de la paleta: texto que se inserta y fórmula que se ve. */
const PALETTE: { name: string; items: [string, string][] }[] = [
  {
    name: "Estructuras",
    items: [
      ["\\frac{a}{b}", "Fracción"],
      ["x^{2}", "Exponente"],
      ["x_{i}", "Subíndice"],
      ["\\sqrt{x}", "Raíz cuadrada"],
      ["\\sqrt[n]{x}", "Raíz n-ésima"],
      ["\\sum_{i=1}^{n}", "Sumatorio"],
      ["\\int_{a}^{b}", "Integral"],
      ["\\lim_{x \\to \\infty}", "Límite"],
      ["\\left( x \\right)", "Paréntesis que crecen"],
      ["\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}", "Matriz"],
    ],
  },
  {
    name: "Letras griegas",
    items: ["alpha", "beta", "gamma", "delta", "epsilon", "theta", "lambda", "mu", "pi", "sigma", "phi", "omega", "Delta", "Sigma", "Omega"].map(
      (name) => [`\\${name}`, name],
    ),
  },
  {
    name: "Operadores",
    items: [
      ["\\cdot", "Producto"],
      ["\\times", "Por"],
      ["\\pm", "Más menos"],
      ["\\leq", "Menor o igual"],
      ["\\geq", "Mayor o igual"],
      ["\\neq", "Distinto"],
      ["\\approx", "Aproximadamente"],
      ["\\infty", "Infinito"],
      ["\\partial", "Derivada parcial"],
      ["\\rightarrow", "Flecha"],
      ["\\in", "Pertenece"],
      ["\\forall", "Para todo"],
    ],
  },
];

const render = (tex: string, display: boolean): { html: string; error: string | null } => {
  try {
    return { html: katex.renderToString(tex || "\\;", { displayMode: display, throwOnError: true }), error: null };
  } catch (error) {
    return { html: "", error: error instanceof Error ? error.message.replace(/^KaTeX parse error: /, "") : String(error) };
  }
};

interface EquationProps {
  onCode?(): void;
  initial: Equation;
  onSave(equation: Equation): void;
  onClose(): void;
}

/** Paleta, escritura en LaTeX y vista al momento. */
export function EquationDialog({ initial, onSave, onClose, onCode }: EquationProps) {
  const [equation, setEquation] = useState(initial);
  const [group, setGroup] = useState(PALETTE[0].name);
  const [field, setField] = useState<HTMLTextAreaElement | null>(null);
  const shown = useMemo(() => render(equation.tex, !equation.inline), [equation.tex, equation.inline]);
  const insert = (tex: string) => {
    const at = field?.selectionStart ?? equation.tex.length;
    const end = field?.selectionEnd ?? at;
    const text = equation.tex.slice(0, at) + tex + equation.tex.slice(end);
    setEquation({ ...equation, tex: text });
    requestAnimationFrame(() => {
      field?.focus();
      field?.setSelectionRange(at + tex.length, at + tex.length);
    });
  };
  const kind = equation.inline ? "inline" : equation.numbered ? "numbered" : "display";
  return (
    <ObjectDialog
      title="Ecuación"
      wide
      valid={!!equation.tex.trim() && !shown.error}
      onSubmit={() => onSave(equation)}
      onClose={onClose}
      onCode={onCode}
    >
      <TabList size="small" selectedValue={group} onTabSelect={(_, d) => setGroup(String(d.value))}>
        {PALETTE.map(({ name }) => (
          <Tab key={name} value={name}>
            {name}
          </Tab>
        ))}
      </TabList>
      <div className="palette" role="toolbar" aria-label={group}>
        {PALETTE.find(({ name }) => name === group)!.items.map(([tex, name]) => (
          <Tooltip key={tex} content={name} relationship="label">
            <button
              type="button"
              className="symbol"
              onClick={() => insert(tex)}
              // biome-ignore lint: KaTeX genera HTML seguro (trust desactivado).
              dangerouslySetInnerHTML={{ __html: render(tex.replace(/\{([a-z])\}/g, "{$1}"), false).html }}
            />
          </Tooltip>
        ))}
      </div>
      <Field label="Fórmula" hint="En notación LaTeX; la paleta la escribe por ti.">
        <Textarea
          className="latex-text equation-text"
          ref={setField}
          aria-label="Fórmula en LaTeX"
          resize="vertical"
          spellCheck={false}
          value={equation.tex}
          onChange={(_, d) => setEquation({ ...equation, tex: d.value })}
        />
      </Field>
      <div className="equation-preview" aria-live="polite">
        {shown.error ? (
          <span className="error">{shown.error}</span>
        ) : (
          // biome-ignore lint: KaTeX genera HTML seguro (trust desactivado).
          <div dangerouslySetInnerHTML={{ __html: shown.html }} />
        )}
      </div>
      <RadioGroup
        layout="horizontal"
        value={kind}
        onChange={(_, d) =>
          setEquation({ ...equation, inline: d.value === "inline", numbered: d.value === "numbered" })
        }
      >
        <Radio value="numbered" label="Aparte, con número" />
        <Radio value="display" label="Aparte, sin número" />
        <Radio value="inline" label="Dentro del texto" />
      </RadioGroup>
    </ObjectDialog>
  );
}

// ── Vínculo y nota ────────────────────────────────────────────────────────────────────────

export function LinkDialog({ initial, onSave, onClose }: { initial: Link; onSave(link: Link): void; onClose(): void }) {
  const [link, setLink] = useState(initial);
  return (
    <ObjectDialog title="Vínculo" valid={/^\S+$/.test(link.url.trim())} onSubmit={() => onSave(link)} onClose={onClose}>
      <Field label="Texto que se muestra">
        <Input value={link.text} onChange={(_, d) => setLink({ ...link, text: d.value })} />
      </Field>
      <Field label="Dirección">
        <Input
          autoFocus
          placeholder="https://"
          value={link.url}
          onChange={(_, d) => setLink({ ...link, url: d.value })}
        />
      </Field>
    </ObjectDialog>
  );
}

export function NoteDialog({ initial, onSave, onClose }: { initial: string; onSave(text: string): void; onClose(): void }) {
  const [text, setText] = useState(initial);
  return (
    <ObjectDialog title="Nota al pie" valid={!!text.trim()} onSubmit={() => onSave(text)} onClose={onClose}>
      <Field label="Texto de la nota">
        <Textarea autoFocus resize="vertical" value={text} onChange={(_, d) => setText(d.value)} />
      </Field>
    </ObjectDialog>
  );
}

// ── Citas y referencias cruzadas ──────────────────────────────────────────────────────────

const TYPES: [Source["type"], string, string][] = [
  ["book", "Libro", "Editorial"],
  ["article", "Artículo de revista", "Revista"],
  ["online", "Página web", "Dirección web"],
  ["misc", "Otro", "Publicado en"],
];

interface CitationProps {
  sources: Source[];
  onSave(keys: string[], added: Source | null): void;
  onClose(): void;
}

/** Elige fuentes de la bibliografía del documento o añade una nueva. */
export function CitationDialog({ sources, onSave, onClose }: CitationProps) {
  const [mode, setMode] = useState(sources.length ? "list" : "new");
  const [chosen, setChosen] = useState<string[]>([]);
  const [source, setSource] = useState<Source>({ key: "", type: "book", author: "", title: "", year: "", where: "" });
  const change = (next: Partial<Source>) => setSource((old) => ({ ...old, ...next }));
  const valid = mode === "list" ? chosen.length > 0 : !!(source.author.trim() || source.title.trim());
  const submit = () => {
    if (mode === "list") return onSave(chosen, null);
    const key = newKey(source, sources.map((s) => s.key));
    onSave([key], { ...source, key });
  };
  return (
    <ObjectDialog title="Insertar cita" action="Insertar" wide valid={valid} onSubmit={submit} onClose={onClose}>
      <TabList selectedValue={mode} onTabSelect={(_, d) => setMode(String(d.value))}>
        <Tab value="list" disabled={!sources.length}>
          Fuentes del documento
        </Tab>
        <Tab value="new">Agregar fuente nueva</Tab>
      </TabList>
      {mode === "list" ? (
        <div className="source-list" role="list">
          {sources.map((s) => (
            <Checkbox
              key={s.key}
              role="listitem"
              checked={chosen.includes(s.key)}
              onChange={(_, d) => setChosen(d.checked ? [...chosen, s.key] : chosen.filter((k) => k !== s.key))}
              label={
                <span>
                  <strong>{s.author || s.title}</strong>
                  {s.author && s.title ? ` · ${s.title}` : ""} {s.year && <span className="muted">({s.year})</span>}
                </span>
              }
            />
          ))}
        </div>
      ) : (
        <>
          <Field label="Tipo de fuente">
            <Dropdown
              value={TYPES.find(([type]) => type === source.type)![1]}
              selectedOptions={[source.type]}
              onOptionSelect={(_, d) => change({ type: d.optionValue as Source["type"] })}
            >
              {TYPES.map(([type, name]) => (
                <Option key={type} value={type}>
                  {name}
                </Option>
              ))}
            </Dropdown>
          </Field>
          <Field label="Autor" hint="Varios autores separados por «and»: Pérez, Ana and Gómez, Luis">
            <Input autoFocus value={source.author} onChange={(_, d) => change({ author: d.value })} />
          </Field>
          <Field label="Título">
            <Input value={source.title} onChange={(_, d) => change({ title: d.value })} />
          </Field>
          <div className="inline-fields">
            <Field label="Año">
              <Input value={source.year} onChange={(_, d) => change({ year: d.value })} />
            </Field>
            <Field label={TYPES.find(([type]) => type === source.type)![2]} style={{ flex: 1 }}>
              <Input value={source.where} onChange={(_, d) => change({ where: d.value })} />
            </Field>
          </div>
        </>
      )}
    </ObjectDialog>
  );
}

const KINDS: Record<Label["kind"], string> = {
  figure: "Figura",
  table: "Tabla",
  equation: "Ecuación",
  section: "Apartado",
};

interface CrossProps {
  labels: Label[];
  numbers: Record<string, string>;
  onSave(label: string): void;
  onClose(): void;
}

/** Referencia a una figura, tabla o ecuación numerada del documento. */
export function CrossReferenceDialog({ labels, numbers, onSave, onClose }: CrossProps) {
  const [chosen, setChosen] = useState(labels[0]?.label ?? "");
  return (
    <ObjectDialog
      title="Referencia cruzada"
      action="Insertar"
      valid={!!chosen}
      onSubmit={() => onSave(chosen)}
      onClose={onClose}
    >
      {labels.length ? (
        <RadioGroup value={chosen} onChange={(_, d) => setChosen(d.value)} aria-label="Elemento al que se refiere">
          {labels.map(({ label, kind, text }) => (
            <Radio
              key={label}
              value={label}
              label={`${KINDS[kind]} ${numbers[label] ?? ""} · ${text}`.replace(/\s+·/, " ·")}
            />
          ))}
        </RadioGroup>
      ) : (
        <p>
          Aún no hay figuras, tablas ni ecuaciones numeradas a las que referirse. Al insertarlas se les pone un
          nombre automáticamente.
        </p>
      )}
      <p className="muted">Se inserta el número, que se actualiza solo si cambia el orden.</p>
    </ObjectDialog>
  );
}
