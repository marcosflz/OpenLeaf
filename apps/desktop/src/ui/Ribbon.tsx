import {
  Button,
  Combobox,
  Menu,
  MenuButton,
  MenuDivider,
  MenuItem,
  MenuItemRadio,
  MenuList,
  MenuPopover,
  MenuTrigger,
  Option,
  SplitButton,
  Tooltip,
} from "@fluentui/react-components";
import {
  ArrowSwap16Regular,
  ChevronDown16Regular,
  ClipboardPaste28Regular,
  Copy16Regular,
  Cursor16Regular,
  Cut16Regular,
  FontDecrease20Regular,
  FontIncrease20Regular,
  Highlight20Regular,
  NumberSymbol20Regular,
  PaintBrush16Regular,
  Search16Regular,
  Sparkle28Regular,
  TextAlignCenter20Regular,
  TextAlignJustify20Regular,
  TextAlignLeft20Regular,
  TextAlignRight20Regular,
  TextBold20Regular,
  TextBulletListLtr20Regular,
  TextChangeCase20Regular,
  TextClearFormatting20Regular,
  TextColor20Regular,
  TextIndentDecreaseLtr20Regular,
  TextIndentIncreaseLtr20Regular,
  TextItalic20Regular,
  TextLineSpacing20Regular,
  TextNumberListLtr20Regular,
  TextParagraph20Regular,
  TextStrikethrough20Regular,
  TextSubscript20Regular,
  TextSuperscript20Regular,
  TextUnderline20Regular,
} from "@fluentui/react-icons";
import type { Command } from "prosemirror-state";
import {
  type MouseEvent,
  type ReactElement,
  type ReactNode,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  type Align,
  type Case,
  changeCase,
  clearFormatting,
  commands,
  indent,
  type MarkName,
  outdent,
  setAlign,
  setColor,
  setDocument,
  setHighlight,
  setSize,
  setStyle,
  stepSize,
  type Style,
  toggleList,
  toggleNumbered,
} from "../editor/commands";
import type { PageEditor } from "../editor/editor";
import { cssColor } from "../editor/schema";
import { shown, STEPS } from "../editor/sizes";

export const STYLES: { id: Style; name: string; sample: string }[] = [
  { id: "normal", name: "Normal", sample: "Normal" },
  { id: "heading1", name: "Título 1", sample: "1 Título 1" },
  { id: "heading2", name: "Título 2", sample: "1.1 Título 2" },
  { id: "title", name: "Título", sample: "Título" },
  { id: "abstract", name: "Resumen", sample: "Resumen" },
  { id: "quote", name: "Cita", sample: "Cita" },
  { id: "heading3", name: "Título 3", sample: "1.1.1 Título 3" },
];

const COLORS: [string, string][] = [
  ["#C00000", "Rojo oscuro"],
  ["#E03C31", "Rojo"],
  ["#D9730D", "Naranja"],
  ["#B8860B", "Dorado"],
  ["#2E7D32", "Verde"],
  ["#00796B", "Verde azulado"],
  ["#0F6CBD", "Azul"],
  ["#1F3A68", "Azul oscuro"],
  ["#6A3FA0", "Morado"],
  ["#7F7F7F", "Gris"],
];

/** Colores de resaltado: los de `xcolor` que el documento sabe escribir. */
export const HIGHLIGHTS: [string, string][] = [
  ["yellow", "Amarillo"],
  ["lime", "Verde lima"],
  ["green", "Verde brillante"],
  ["cyan", "Turquesa"],
  ["pink", "Rosa"],
  ["magenta", "Fucsia"],
  ["orange", "Naranja"],
  ["lightgray", "Gris claro"],
];

/** Letras que se pueden elegir. Todas funcionan en cualquier instalación de LaTeX. */
export const FONTS: [string, string, string][] = [
  ["modern", "Latin Modern", "font-modern"],
  ["sans", "LM Sans", "font-sans"],
  ["times", "Times", "font-times"],
  ["helvetica", "Helvetica", "font-helvetica"],
];

const SPACINGS: [string, string][] = [
  ["1", "1,0"],
  ["1.15", "1,15"],
  ["1.5", "1,5"],
  ["2", "2,0"],
];

const CASES: [Case, string][] = [
  ["sentence", "Tipo oración."],
  ["lower", "minúsculas"],
  ["upper", "MAYÚSCULAS"],
  ["title", "Poner En Mayúsculas Cada Palabra"],
];

interface ToolProps {
  label: string;
  icon: ReactElement;
  on?: boolean;
  disabled?: boolean;
  text?: string;
  className?: string;
  onClick?(): void;
}

/** Botón de la cinta. Conserva la selección de la página al pulsarlo. */
function Tool({ label, icon, on, disabled, text, className = "", onClick }: ToolProps) {
  return (
    <Tooltip content={label} relationship={text ? "description" : "label"}>
      <Button
        size="small"
        appearance="subtle"
        className={`tool ${on ? "on" : ""} ${disabled ? "" : className}`}
        aria-pressed={on}
        disabledFocusable={disabled}
        icon={icon}
        onMouseDown={(event) => event.preventDefault()}
        onClick={disabled ? undefined : onClick}
      >
        {text}
      </Button>
    </Tooltip>
  );
}

interface GroupProps {
  name: string;
  children: ReactNode;
  className?: string;
}

export const Group = ({ name, children, className = "" }: GroupProps) => (
  <div className={`group ${className}`} role="group" aria-label={name}>
    <div className="group-body">{children}</div>
    <div className="group-name" aria-hidden="true">
      {name}
    </div>
  </div>
);

export interface RibbonProps {
  editor: PageEditor;
  chapters: boolean;
  disabled: boolean;
  marksVisible: boolean;
  onMarks(): void;
  onFind(replace: boolean): void;
  onError(error: unknown): void;
  assistantOpen: boolean;
  onAssistant(): void;
}


export function HomeRibbon(props: RibbonProps) {
  const { editor, chapters, disabled } = props;
  const bar = useSyncExternalStore(editor.subscribe, editor.snapshot);
  const run = (command: Command) => () => editor.run(command);
  const clipboard = (action: "cut" | "copy") => () => {
    editor.view.focus();
    document.execCommand(action);
  };
  const paste = (plain: boolean) => () => void editor.paste(plain).catch(props.onError);

  return (
    <div className="ribbon" role="toolbar" aria-label="Cinta de opciones: Inicio">
      <Group name="Portapapeles">
        <div className="big-split">
          <button
            type="button"
            className="big"
            title="Pegar (Ctrl+V)"
            disabled={disabled}
            onMouseDown={(event) => event.preventDefault()}
            onClick={paste(false)}
          >
            <ClipboardPaste28Regular className="warm" />
            Pegar
          </button>
          <Menu positioning="below-start">
            <MenuTrigger disableButtonEnhancement>
              <button
                type="button"
                className="big-arrow"
                aria-label="Opciones de pegado"
                disabled={disabled}
              >
                <ChevronDown16Regular />
              </button>
            </MenuTrigger>
            <MenuPopover>
              <MenuList>
                <MenuItem onClick={paste(false)}>Mantener el formato</MenuItem>
                <MenuItem onClick={paste(true)}>Mantener solo el texto</MenuItem>
              </MenuList>
            </MenuPopover>
          </Menu>
        </div>
        <div className="rows3">
          <Tool
            label="Cortar (Ctrl+X)"
            text="Cortar"
            className="accent"
            icon={<Cut16Regular />}
            disabled={disabled || !bar.selection}
            onClick={clipboard("cut")}
          />
          <Tool
            label="Copiar (Ctrl+C)"
            text="Copiar"
            className="accent"
            icon={<Copy16Regular />}
            disabled={disabled || !bar.selection}
            onClick={clipboard("copy")}
          />
          <Tool
            label="Copia el formato del texto seleccionado a lo siguiente que selecciones"
            text="Copiar formato"
            className="warm"
            icon={<PaintBrush16Regular />}
            disabled={disabled}
            onClick={() => editor.startPainter()}
          />
        </div>
      </Group>

      <FontGroup editor={editor} disabled={disabled} />
      <ParagraphGroup {...props} />

      <Group name="Estilos" className="styles">
        <StyleGallery
          current={bar.style}
          disabled={disabled}
          onPick={(style) => editor.run(setStyle(style, chapters))}
        />
      </Group>

      <Group name="Edición">
        <div className="rows3">
          <Tool
            label="Buscar (Ctrl+F)"
            text="Buscar"
            className="accent"
            icon={<Search16Regular />}
            disabled={disabled}
            onClick={() => props.onFind(false)}
          />
          <Tool
            label="Reemplazar (Ctrl+H)"
            text="Reemplazar"
            className="accent"
            icon={<ArrowSwap16Regular />}
            disabled={disabled}
            onClick={() => props.onFind(true)}
          />
          <Tool
            label="Seleccionar todo (Ctrl+A)"
            text="Seleccionar todo"
            icon={<Cursor16Regular />}
            disabled={disabled}
            onClick={run(commands.selectAll)}
          />
        </div>
      </Group>

      <Group name="Asistente">
        <button
          type="button"
          className={`big ${props.assistantOpen ? "on" : ""}`}
          aria-pressed={props.assistantOpen}
          title="Asistente de escritura con IA"
          onClick={props.onAssistant}
        >
          <Sparkle28Regular className="accent" />
          Asistente
        </button>
      </Group>
    </div>
  );
}

/** Lista de letras: cambia la del documento entero, como el tema de Word. */
function FontMenu({ editor, disabled }: { editor: PageEditor; disabled: boolean }) {
  const bar = useSyncExternalStore(editor.subscribe, editor.snapshot);
  const { font } = bar.settings;
  const known = FONTS.find(([id]) => id === font);
  const fixed = !known;
  const label = known?.[1] ?? "Del documento";
  const tip = fixed
    ? "La letra la elige el propio documento en su código"
    : "Fuente de todo el documento";
  return (
    <Menu
      checkedValues={{ font: font ? [font] : [] }}
      onCheckedValueChange={(_, data) => editor.run(setDocument("font", data.checkedItems[0]))}
    >
      <MenuTrigger disableButtonEnhancement>
        <Tooltip content={tip} relationship="description">
          <MenuButton
            size="small"
            className={`combo font ${known?.[2] ?? ""}`}
            aria-label={`Fuente: ${label}`}
            disabledFocusable={disabled || fixed}
          >
            {label}
          </MenuButton>
        </Tooltip>
      </MenuTrigger>
      <MenuPopover>
        <MenuList>
          {FONTS.map(([id, name, className]) => (
            <MenuItemRadio key={id} name="font" value={id} className={className}>
              {name}
            </MenuItemRadio>
          ))}
        </MenuList>
      </MenuPopover>
    </Menu>
  );
}

/** Tamaño en puntos: se elige de la lista o se escribe. */
function SizeBox({ editor, disabled }: { editor: PageEditor; disabled: boolean }) {
  const bar = useSyncExternalStore(editor.subscribe, editor.snapshot);
  const current = bar.size === null ? "" : shown(bar.size);
  const [text, setText] = useState(current);
  const [open, setOpen] = useState(false);
  useEffect(() => setText(current), [current]);
  const apply = (value: string) => {
    setOpen(false);
    const number = Number(value.replace(",", ".").trim());
    if (Number.isFinite(number) && number >= 1 && number <= 200) {
      editor.run(setSize(Math.round(number * 2) / 2));
    } else {
      setText(current);
      editor.view.focus();
    }
  };
  return (
    <Tooltip content="Tamaño de fuente (Ctrl+Mayús+> y <)" relationship="description">
      <Combobox
        size="small"
        freeform
        className="combo size"
        aria-label="Tamaño de fuente"
        disabled={disabled}
        value={text}
        open={open}
        onOpenChange={(_, data) => setOpen(data.open)}
        selectedOptions={[current]}
        onChange={(event) => setText(event.target.value)}
        onOptionSelect={(_, data) => data.optionText && apply(data.optionText)}
        onKeyDown={(event) => {
          if (event.key === "Enter") apply(text);
          if (event.key === "Escape") editor.view.focus();
        }}
        listbox={{ className: "size-list" }}
      >
        {STEPS.map((step) => (
          <Option key={step} value={shown(step)}>
            {shown(step)}
          </Option>
        ))}
      </Combobox>
    </Tooltip>
  );
}

function FontGroup({ editor, disabled }: { editor: PageEditor; disabled: boolean }) {
  const bar = useSyncExternalStore(editor.subscribe, editor.snapshot);
  const [color, setLastColor] = useState("#C00000");
  const [marker, setMarker] = useState("yellow");
  const body = () => bar.settings.size ?? editor.body();
  const run = (command: Command) => () => editor.run(command);
  const mark = (name: MarkName, label: string, icon: ReactElement) => (
    <Tool
      label={label}
      icon={icon}
      on={bar.marks.includes(name)}
      disabled={disabled}
      onClick={run(commands[name])}
    />
  );

  return (
    <Group name="Fuente">
      <div className="rows2">
        <div>
          <FontMenu editor={editor} disabled={disabled} />
          <SizeBox editor={editor} disabled={disabled} />
          <Tool
            label="Aumentar tamaño de fuente (Ctrl+Mayús+>)"
            icon={<FontIncrease20Regular />}
            disabled={disabled}
            onClick={() => editor.run(stepSize(true, body()))}
          />
          <Tool
            label="Disminuir tamaño de fuente (Ctrl+Mayús+<)"
            icon={<FontDecrease20Regular />}
            disabled={disabled}
            onClick={() => editor.run(stepSize(false, body()))}
          />
          <Menu>
            <MenuTrigger disableButtonEnhancement>
              <Tooltip
                content="Cambiar mayúsculas y minúsculas (Mayús+F3)"
                relationship="label"
              >
                <MenuButton
                  size="small"
                  appearance="subtle"
                  className="tool"
                  icon={<TextChangeCase20Regular />}
                  disabled={disabled || !bar.selection}
                />
              </Tooltip>
            </MenuTrigger>
            <MenuPopover>
              <MenuList>
                {CASES.map(([id, name]) => (
                  <MenuItem key={id} onClick={run(changeCase(id))}>
                    {name}
                  </MenuItem>
                ))}
              </MenuList>
            </MenuPopover>
          </Menu>
          <Tool
            label="Borrar formato"
            className="warm"
            icon={<TextClearFormatting20Regular />}
            disabled={disabled || !bar.selection}
            onClick={run(clearFormatting)}
          />
        </div>
        <div>
          {mark("strong", "Negrita (Ctrl+B)", <TextBold20Regular />)}
          {mark("em", "Cursiva (Ctrl+I)", <TextItalic20Regular />)}
          {mark("underline", "Subrayado (Ctrl+U)", <TextUnderline20Regular />)}
          {mark("strike", "Tachado", <TextStrikethrough20Regular />)}
          {mark("sub", "Subíndice", <TextSubscript20Regular />)}
          {mark("sup", "Superíndice", <TextSuperscript20Regular />)}
          <span className="separator" />
          <Menu positioning="below-end">
            <MenuTrigger disableButtonEnhancement>
              {(trigger) => (
                <SplitButton
                  size="small"
                  appearance="subtle"
                  className={`tool ${bar.highlight ? "on" : ""}`}
                  disabled={disabled}
                  menuButton={{ ...trigger, "aria-label": "Más colores de resaltado" }}
                  primaryActionButton={{
                    "aria-label": "Color de resaltado del texto",
                    title: "Color de resaltado del texto",
                    onClick: run(setHighlight(bar.highlight === marker ? null : marker)),
                    onMouseDown: (event: MouseEvent) => event.preventDefault(),
                  }}
                  icon={
                    <span className="color-icon">
                      <Highlight20Regular />
                      <i style={{ background: cssColor(marker) }} />
                    </span>
                  }
                />
              )}
            </MenuTrigger>
            <MenuPopover>
              <MenuList>
                <div className="swatches">
                  {HIGHLIGHTS.map(([value, name]) => (
                    <MenuItem
                      key={value}
                      className="swatch"
                      aria-label={name}
                      title={name}
                      style={{ background: cssColor(value) }}
                      onClick={() => {
                        setMarker(value);
                        editor.run(setHighlight(value));
                      }}
                    />
                  ))}
                </div>
                <MenuDivider />
                <MenuItem onClick={run(setHighlight(null))}>Sin color</MenuItem>
              </MenuList>
            </MenuPopover>
          </Menu>
          <Menu positioning="below-end">
            <MenuTrigger disableButtonEnhancement>
              {(trigger) => (
                <SplitButton
                  size="small"
                  appearance="subtle"
                  className="tool"
                  disabled={disabled}
                  menuButton={{ ...trigger, "aria-label": "Más colores" }}
                  primaryActionButton={{
                    "aria-label": "Color de fuente",
                    title: "Color de fuente",
                    onClick: run(setColor(color)),
                    onMouseDown: (event: MouseEvent) => event.preventDefault(),
                  }}
                  icon={
                    <span className="color-icon">
                      <TextColor20Regular />
                      <i style={{ background: color }} />
                    </span>
                  }
                />
              )}
            </MenuTrigger>
            <MenuPopover>
              <MenuList>
                <MenuItem onClick={run(setColor(null))}>Automático</MenuItem>
                <div className="swatches">
                  {COLORS.map(([value, name]) => (
                    <MenuItem
                      key={value}
                      className="swatch"
                      aria-label={name}
                      title={name}
                      style={{ background: value }}
                      onClick={() => {
                        setLastColor(value);
                        editor.run(setColor(value));
                      }}
                    />
                  ))}
                </div>
              </MenuList>
            </MenuPopover>
          </Menu>
        </div>
      </div>
    </Group>
  );
}

function ParagraphGroup({ editor, disabled, marksVisible, onMarks, chapters }: RibbonProps) {
  const bar = useSyncExternalStore(editor.subscribe, editor.snapshot);
  const run = (command: Command) => () => editor.run(command);
  const align = (value: Align, label: string, icon: ReactElement) => (
    <Tool
      label={label}
      icon={icon}
      on={!disabled && bar.align === value}
      disabled={disabled || bar.align === undefined}
      onClick={run(setAlign(value))}
    />
  );
  return (
    <Group name="Párrafo">
      <div className="rows2">
        <div>
          <Tool
            label="Viñetas"
            className="accent"
            icon={<TextBulletListLtr20Regular />}
            on={bar.list === "bullet"}
            disabled={disabled}
            onClick={run(toggleList("bullet"))}
          />
          <Tool
            label="Numeración"
            className="accent"
            icon={<TextNumberListLtr20Regular />}
            on={bar.list === "ordered"}
            disabled={disabled}
            onClick={run(toggleList("ordered"))}
          />
          <Tool
            label={`${chapters ? "Capítulo" : "Sección"} con número`}
            icon={<NumberSymbol20Regular />}
            on={bar.numbered === true}
            disabled={disabled || bar.numbered === null}
            onClick={run(toggleNumbered)}
          />
          <span className="separator" />
          <Tool
            label="Disminuir nivel de lista (Mayús+Tab)"
            icon={<TextIndentDecreaseLtr20Regular />}
            disabled={disabled || !bar.list}
            onClick={run(outdent)}
          />
          <Tool
            label="Aumentar nivel de lista (Tab)"
            icon={<TextIndentIncreaseLtr20Regular />}
            disabled={disabled || !bar.list}
            onClick={run(indent)}
          />
        </div>
        <div>
          {align("left", "Alinear a la izquierda (Ctrl+Mayús+L)", <TextAlignLeft20Regular />)}
          {align("center", "Centrar (Ctrl+Mayús+E)", <TextAlignCenter20Regular />)}
          {align("right", "Alinear a la derecha (Ctrl+Mayús+R)", <TextAlignRight20Regular />)}
          {align(null, "Justificar (Ctrl+Mayús+J)", <TextAlignJustify20Regular />)}
          <span className="separator" />
          <Menu
            checkedValues={{ spacing: bar.settings.spacing ? [bar.settings.spacing] : [] }}
            onCheckedValueChange={(_, data) =>
              editor.run(setDocument("spacing", data.checkedItems[0]))
            }
          >
            <MenuTrigger disableButtonEnhancement>
              <Tooltip
                content={
                  bar.settings.spacing === null
                    ? "El interlineado lo fija el propio documento en su código"
                    : "Interlineado de todo el documento"
                }
                relationship="label"
              >
                <MenuButton
                  size="small"
                  appearance="subtle"
                  className="tool"
                  icon={<TextLineSpacing20Regular />}
                  disabledFocusable={disabled || bar.settings.spacing === null}
                />
              </Tooltip>
            </MenuTrigger>
            <MenuPopover>
              <MenuList>
                {SPACINGS.map(([value, name]) => (
                  <MenuItemRadio key={value} name="spacing" value={value}>
                    {name}
                  </MenuItemRadio>
                ))}
              </MenuList>
            </MenuPopover>
          </Menu>
          <Tool
            label="Mostrar marcas de párrafo"
            icon={<TextParagraph20Regular />}
            on={marksVisible}
            disabled={disabled}
            onClick={onMarks}
          />
        </div>
      </div>
    </Group>
  );
}

interface GalleryProps {
  current: Style;
  disabled: boolean;
  onPick(style: Style): void;
}

function StyleGallery({ current, disabled, onPick }: GalleryProps) {
  const strip = useRef<HTMLDivElement>(null);
  // El estilo activo siempre queda a la vista, como en Word.
  useEffect(() => {
    strip.current?.querySelector(".on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [current]);
  return (
    <div className="gallery">
      <div className="gallery-strip" ref={strip}>
        {STYLES.map(({ id, name, sample }) => (
          <button
            type="button"
            key={id}
            className={`style s-${id} ${current === id ? "on" : ""}`}
            aria-pressed={current === id}
            aria-label={name}
            title={name}
            disabled={disabled}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onPick(id)}
          >
            {sample}
          </button>
        ))}
      </div>
      <Menu positioning="below-end">
        <MenuTrigger disableButtonEnhancement>
          <button
            type="button"
            className="gallery-more"
            aria-label="Todos los estilos"
            disabled={disabled}
          >
            <ChevronDown16Regular />
          </button>
        </MenuTrigger>
        <MenuPopover>
          <MenuList>
            {STYLES.map((style) => (
              <MenuItem key={style.id} onClick={() => onPick(style.id)}>
                {style.name}
              </MenuItem>
            ))}
          </MenuList>
        </MenuPopover>
      </Menu>
    </div>
  );
}
