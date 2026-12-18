// Cintas «Diseño» y «Disposición»: ajustes del documento entero que van al preámbulo.
import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Dropdown,
  Field,
  Input,
  Menu,
  MenuDivider,
  MenuItem,
  MenuItemRadio,
  MenuList,
  MenuPopover,
  MenuTrigger,
  Option,
} from "@fluentui/react-components";
import {
  Color24Regular,
  DocumentLandscape24Regular,
  DocumentMargins24Regular,
  DocumentOnePage24Regular,
  SlideSize24Regular,
  TextFont24Regular,
  TextIndentIncreaseLtr20Regular,
  TextLineSpacing20Regular,
  TextLineSpacing24Regular,
} from "@fluentui/react-icons";
import { type FormEvent, type ReactElement, type ReactNode, useState, useSyncExternalStore } from "react";
import { NORMAL_MARGINS, type Setting, setDocument, setDocuments } from "../editor/commands";
import type { DocumentSettings, PageEditor } from "../editor/editor";
import { FONTS, Group } from "./Ribbon";

/** Márgenes de Word, en centímetros: arriba, abajo, izquierda y derecha. */
export const MARGINS: [string, string][] = [
  [NORMAL_MARGINS, "Normal"],
  ["1.27,1.27,1.27,1.27", "Estrecho"],
  ["2.54,2.54,1.91,1.91", "Moderado"],
  ["2.54,2.54,5.08,5.08", "Ancho"],
];

/** Papeles: valor, nombre y medidas en centímetros. */
export const PAPERS: [string, string, string][] = [
  ["a4", "A4", "21 × 29,7 cm"],
  ["letter", "Carta", "21,59 × 27,94 cm"],
  ["legal", "Legal", "21,59 × 35,56 cm"],
  ["a5", "A5", "14,8 × 21 cm"],
  ["b5", "B5", "17,6 × 25 cm"],
  ["executive", "Ejecutivo", "18,41 × 26,67 cm"],
];

const INDENTS = ["0pt", "0.5cm", "1cm", "1.25cm", "1.5cm", "2cm"];
const GAPS = ["0pt", "3pt", "6pt", "8pt", "10pt", "12pt", "18pt"];

/** Espaciado entre párrafos de «Diseño»: interlineado y espacio tras cada párrafo. */
export const PARAGRAPH_SETS: [name: string, spacing: string, gap: string][] = [
  ["Sin espacio entre párrafos", "1", "0pt"],
  ["Compacto", "1", "4pt"],
  ["Ajustado", "1", "6pt"],
  ["Abierto", "1.15", "10pt"],
  ["Relajado", "1.15", "6pt"],
  ["Doble", "2", "8pt"],
];

/** Colores de los títulos, como los temas de Word. */
export const HEADING_COLORS: [string, string][] = [
  ["2F5496", "Azul"],
  ["1F3A68", "Azul oscuro"],
  ["0F6CBD", "Azul claro"],
  ["00796B", "Verde azulado"],
  ["2E7D32", "Verde"],
  ["C00000", "Rojo oscuro"],
  ["D9730D", "Naranja"],
  ["6A3FA0", "Morado"],
  ["595959", "Gris"],
];

const decimal = (value: number) => String(Math.round(value * 100) / 100).replace(".", ",");

/** Longitud de LaTeX tal como la lee una persona: «1,25 cm», «6 pto». */
export function lengthName(value: string): string {
  const match = /^(\d+(?:\.\d+)?)(pt|cm|mm|em|ex|in)$/.exec(value);
  if (!match) return value;
  const unit = { pt: "pto", cm: "cm", mm: "mm", em: "em", ex: "ex", in: "pulg." }[match[2]];
  return Number(match[1]) === 0 ? (match[2] === "pt" ? "0 pto" : "0 cm") : `${decimal(Number(match[1]))} ${unit}`;
}

/** «Sup. 2,5 cm · Inf. 2,5 cm · Izq. 3 cm · Der. 3 cm». */
export function marginsName(value: string): string {
  const [top, bottom, left, right] = value.split(",").map(Number);
  return `Sup. ${decimal(top)} cm · Inf. ${decimal(bottom)} cm · Izq. ${decimal(left)} cm · Der. ${decimal(right)} cm`;
}

const useSettings = (editor: PageEditor) =>
  useSyncExternalStore(editor.subscribe, editor.snapshot).settings;

/** Motivo para no dejar cambiar un ajuste que el documento fija en su código. */
const fixedBy = (what: string) => `${what} lo fija el propio documento en su código`;

interface BigMenuProps {
  label: string;
  title: string;
  icon: ReactElement;
  disabled: boolean;
  name: string;
  checked: string | null;
  onPick(value: string): void;
  children: ReactNode;
}

/** Rótulo de un botón grande: los largos, en dos líneas como en Word. */
function BigLabel({ text }: { text: string }) {
  const at = text.indexOf(" ");
  if (text.length <= 12 || at < 0) return text;
  return (
    <span className="big-label">
      {text.slice(0, at)}
      <br />
      {text.slice(at + 1)}
    </span>
  );
}

/** Botón grande con menú de opciones excluyentes. */
function BigMenu({ label, title, icon, disabled, name, checked, onPick, children }: BigMenuProps) {
  return (
    <Menu
      checkedValues={{ [name]: checked ? [checked] : [] }}
      onCheckedValueChange={(_, data) => data.checkedItems[0] !== undefined && onPick(data.checkedItems[0])}
    >
      <MenuTrigger disableButtonEnhancement>
        <button
          type="button"
          className="big"
          title={title}
          aria-label={label}
          disabled={disabled}
          onMouseDown={(event) => event.preventDefault()}
        >
          <span className="accent enlarged">{icon}</span>
          <BigLabel text={label} />
        </button>
      </MenuTrigger>
      <MenuPopover>
        <MenuList>{children}</MenuList>
      </MenuPopover>
    </Menu>
  );
}

/** Opción de menú con nombre y detalle debajo, como las de Word. */
const TwoLines = ({ name, detail }: { name: string; detail: string }) => (
  <span className="two-lines">
    <span>{name}</span>
    <small>{detail}</small>
  </span>
);

interface LengthProps {
  label: string;
  icon: ReactElement;
  setting: Setting;
  value: string | null;
  options: string[];
  defaultName: string;
  /** Nombre del cero: «Ninguna» para la sangría. */
  zeroName?: string;
  disabled: boolean;
  editor: PageEditor;
}

/** Desplegable de una longitud del documento (sangría o espacio entre párrafos). */
function LengthField({ label, icon, setting, value, options, defaultName, zeroName, disabled, editor }: LengthProps) {
  // La predeterminada solo se ofrece si es la actual: no se puede «desescribir» el código.
  const values = [...(value === "" ? [""] : []), ...options];
  if (value && !values.includes(value)) values.unshift(value);
  const name = (option: string) =>
    option === "" ? defaultName : zeroName && /^0+(\.0+)?[a-z]+$/.test(option) ? zeroName : lengthName(option);
  return (
    <label className="length-field" title={value === null ? fixedBy(label) : `${label} de todo el documento`}>
      <span className="length-icon accent">{icon}</span>
      <span className="length-label">{label}</span>
      <Dropdown
        size="small"
        aria-label={label}
        disabled={disabled || value === null}
        value={value === null ? "—" : name(value)}
        selectedOptions={value === null ? [] : [value]}
        onOptionSelect={(_, data) => data.optionValue !== undefined && editor.run(setDocument(setting, data.optionValue))}
      >
        {values.map((option) => (
          <Option key={option} value={option} text={name(option)}>
            {name(option)}
          </Option>
        ))}
      </Dropdown>
    </label>
  );
}

interface MarginsDialogProps {
  current: string;
  onApply(margins: string): void;
  onClose(): void;
}

const SIDES = ["Superior", "Inferior", "Izquierdo", "Derecho"];

/** «Márgenes personalizados»: los cuatro en centímetros. */
export function MarginsDialog({ current, onApply, onClose }: MarginsDialogProps) {
  const start = (current || NORMAL_MARGINS).split(",").map((value) => decimal(Number(value)));
  const [values, setValues] = useState(start);
  const numbers = values.map((value) => Number(value.replace(",", ".")));
  const wrong = numbers.map((value) => !Number.isFinite(value) || value < 0 || value > 15);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (wrong.some(Boolean)) return;
    onApply(numbers.map((value) => String(Math.round(value * 100) / 100)).join(","));
  };
  return (
    <Dialog open onOpenChange={(_, data) => !data.open && onClose()}>
      <DialogSurface style={{ maxWidth: 420 }}>
        <form onSubmit={submit}>
          <DialogBody>
            <DialogTitle>Márgenes personalizados</DialogTitle>
            <DialogContent className="margins-fields">
              {SIDES.map((side, i) => (
                <Field
                  key={side}
                  label={side}
                  validationMessage={wrong[i] ? "Entre 0 y 15 cm" : undefined}
                >
                  <Input
                    autoFocus={i === 0}
                    inputMode="decimal"
                    contentAfter="cm"
                    value={values[i]}
                    onFocus={(event) => event.target.select()}
                    onChange={(_, data) => setValues(values.map((old, j) => (j === i ? data.value : old)))}
                  />
                </Field>
              ))}
            </DialogContent>
            <DialogActions>
              <Button appearance="primary" type="submit" disabled={wrong.some(Boolean)}>
                Aceptar
              </Button>
              <Button onClick={onClose}>Cancelar</Button>
            </DialogActions>
          </DialogBody>
        </form>
      </DialogSurface>
    </Dialog>
  );
}

interface PageRibbonProps {
  editor: PageEditor;
  disabled: boolean;
}

/** «Disposición»: márgenes, orientación, tamaño, sangría y espacio entre párrafos. */
export function LayoutRibbon({ editor, disabled }: PageRibbonProps) {
  const settings = useSettings(editor);
  const [custom, setCustom] = useState(false);
  const run = (values: Partial<Record<Setting, string>>) => editor.run(setDocuments(values));
  const known = (value: string | null, what: string, title: string) =>
    value === null ? fixedBy(what) : title;
  return (
    <div className="ribbon" role="toolbar" aria-label="Cinta de opciones: Disposición">
      <Group name="Configurar página">
        <BigMenu
          label="Márgenes"
          title={known(settings.margins, "Los márgenes", "Márgenes de todas las hojas")}
          icon={<DocumentMargins24Regular />}
          disabled={disabled || settings.margins === null}
          name="margins"
          checked={settings.margins}
          onPick={(value) => (value === "custom" ? setCustom(true) : run({ margins: value }))}
        >
          {MARGINS.map(([value, name]) => (
            <MenuItemRadio key={value} name="margins" value={value}>
              <TwoLines name={name} detail={marginsName(value)} />
            </MenuItemRadio>
          ))}
          {settings.margins && !MARGINS.some(([value]) => value === settings.margins) && (
            <MenuItemRadio name="margins" value={settings.margins}>
              <TwoLines name="Personalizados" detail={marginsName(settings.margins)} />
            </MenuItemRadio>
          )}
          <MenuDivider />
          <MenuItem onClick={() => setCustom(true)}>Márgenes personalizados…</MenuItem>
        </BigMenu>
        <BigMenu
          label="Orientación"
          title={known(settings.orientation, "La orientación", "Hojas en vertical o en horizontal")}
          icon={settings.orientation === "landscape" ? <DocumentLandscape24Regular /> : <DocumentOnePage24Regular />}
          disabled={disabled || settings.orientation === null}
          name="orientation"
          checked={settings.orientation}
          onPick={(value) => run({ orientation: value })}
        >
          <MenuItemRadio name="orientation" value="portrait" icon={<DocumentOnePage24Regular />}>
            Vertical
          </MenuItemRadio>
          <MenuItemRadio name="orientation" value="landscape" icon={<DocumentLandscape24Regular />}>
            Horizontal
          </MenuItemRadio>
        </BigMenu>
        <BigMenu
          label="Tamaño"
          title={known(settings.paper, "El tamaño del papel", "Tamaño del papel")}
          icon={<SlideSize24Regular />}
          disabled={disabled || settings.paper === null}
          name="paper"
          checked={settings.paper}
          onPick={(value) => run({ paper: value })}
        >
          {PAPERS.map(([value, name, size]) => (
            <MenuItemRadio key={value} name="paper" value={value}>
              <TwoLines name={name} detail={size} />
            </MenuItemRadio>
          ))}
        </BigMenu>
      </Group>
      <Group name="Párrafo" className="lengths">
        <LengthField
          label="Sangría de primera línea"
          icon={<TextIndentIncreaseLtr20Regular />}
          setting="indent"
          value={settings.indent}
          options={INDENTS}
          defaultName="La de la clase"
          zeroName="Ninguna"
          disabled={disabled}
          editor={editor}
        />
        <LengthField
          label="Espacio entre párrafos"
          icon={<TextLineSpacing20Regular />}
          setting="gap"
          value={settings.gap}
          options={GAPS}
          defaultName="0 pto"
          disabled={disabled}
          editor={editor}
        />
      </Group>
      {custom && (
        <MarginsDialog
          current={settings.margins ?? ""}
          onClose={() => setCustom(false)}
          onApply={(margins) => {
            setCustom(false);
            run({ margins });
          }}
        />
      )}
    </div>
  );
}

const paragraphSet = (settings: DocumentSettings) =>
  PARAGRAPH_SETS.find(([, spacing, gap]) => settings.spacing === spacing && settings.gap === gap)?.[0] ?? null;

/** «Diseño»: colores de los títulos, letra y espaciado entre párrafos del documento. */
export function DesignRibbon({ editor, disabled }: PageRibbonProps) {
  const settings = useSettings(editor);
  const spacingFixed = settings.spacing === null || settings.gap === null;
  return (
    <div className="ribbon" role="toolbar" aria-label="Cinta de opciones: Diseño">
      <Group name="Formato del documento">
        <BigMenu
          label="Colores"
          title={
            settings.headings === null
              ? fixedBy("El formato de los títulos")
              : "Color de los títulos del documento"
          }
          icon={<Color24Regular />}
          disabled={disabled || settings.headings === null}
          name="headings"
          checked={settings.headings}
          onPick={(value) => editor.run(setDocument("headings", value))}
        >
          <MenuItemRadio name="headings" value="" icon={<span className="swatch" style={{ background: "#000" }} />}>
            Automático (negro)
          </MenuItemRadio>
          {HEADING_COLORS.map(([value, name]) => (
            <MenuItemRadio
              key={value}
              name="headings"
              value={value}
              icon={<span className="swatch" style={{ background: `#${value}` }} />}
            >
              {name}
            </MenuItemRadio>
          ))}
        </BigMenu>
        <BigMenu
          label="Fuentes"
          title={settings.font === null ? fixedBy("La letra") : "Letra de todo el documento"}
          icon={<TextFont24Regular />}
          disabled={disabled || settings.font === null}
          name="font"
          checked={settings.font}
          onPick={(value) => editor.run(setDocument("font", value))}
        >
          {FONTS.map(([value, name, className]) => (
            <MenuItemRadio key={value} name="font" value={value}>
              <span className={className}>{name}</span>
            </MenuItemRadio>
          ))}
        </BigMenu>
        <BigMenu
          label="Espaciado entre párrafos"
          title={
            spacingFixed
              ? fixedBy("El espaciado")
              : "Interlineado y espacio entre párrafos de todo el documento"
          }
          icon={<TextLineSpacing24Regular />}
          disabled={disabled || spacingFixed}
          name="paragraphs"
          checked={paragraphSet(settings)}
          onPick={(value) => {
            const found = PARAGRAPH_SETS.find(([name]) => name === value);
            if (found) editor.run(setDocuments({ spacing: found[1], gap: found[2] }));
          }}
        >
          {PARAGRAPH_SETS.map(([name, spacing, gap]) => (
            <MenuItemRadio key={name} name="paragraphs" value={name}>
              <TwoLines
                name={name}
                detail={`Interlineado ${spacing.replace(".", ",")} · ${lengthName(gap)} entre párrafos`}
              />
            </MenuItemRadio>
          ))}
        </BigMenu>
      </Group>
    </div>
  );
}
