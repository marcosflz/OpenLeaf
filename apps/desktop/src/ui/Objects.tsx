// Pestañas Insertar y Referencias, y los editores de cada objeto de la página.
import {
  Menu,
  MenuDivider,
  MenuGroup,
  MenuGroupHeader,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
} from "@fluentui/react-components";
import {
  BookAdd24Regular,
  DocumentBulletList24Regular,
  DocumentPageBreak24Regular,
  Image24Regular,
  Library24Regular,
  Link24Regular,
  LinkMultiple24Regular,
  MathFormula24Regular,
  Symbols24Regular,
  Table24Regular,
  TextboxAlignTopLeft24Regular,
  TextFootnote24Regular,
} from "@fluentui/react-icons";
import { type JSX, type ReactNode, useEffect, useRef, useState } from "react";
import { api, fileUrl, type PreviewState } from "../api";
import { drawBox, insertBox, insertLayout, LAYOUTS, type Part } from "../editor/boxes";
import type { PageEditor } from "../editor/editor";
import {
  BIB_FILE,
  bibEntry,
  bibliographyLatex,
  citeLatex,
  emptyTable,
  type Equation,
  equationLatex,
  type Figure,
  figureLatex,
  type Label,
  labelsIn,
  type Link,
  linkLatex,
  newLabel,
  noteLatex,
  parseBib,
  parseCite,
  parseEquation,
  parseFigure,
  parseFrame,
  parseImage,
  photoLatex,
  parseLink,
  parseNote,
  parseRef,
  parseTable,
  refLatex,
  type Source,
  swapImage,
  swappable,
  type Table,
  tableLatex,
} from "../editor/objects";
import { setNumbers } from "../editor/raw";
import { pickImage } from "../pick";
import {
  CitationDialog,
  CrossReferenceDialog,
  EquationDialog,
  ImageDialog,
  LinkDialog,
  NoteDialog,
  TableDialog,
  TablePicker,
} from "./ObjectDialogs";
import { Group } from "./Ribbon";

/** Qué se está editando. `pos` es el fragmento que se sustituye; `null`, uno nuevo. */
type Editing =
  | { kind: "table"; pos: number | null; value: Table }
  | { kind: "image"; pos: number | null; value: Figure }
  | { kind: "equation"; pos: number | null; value: Equation }
  | { kind: "link"; pos: number | null; value: Link }
  | { kind: "note"; pos: number | null; value: string }
  | { kind: "cite"; pos: number | null; sources: Source[] }
  | { kind: "ref"; pos: number | null; labels: Label[] };

const SYMBOLS = ["€", "£", "©", "®", "™", "°", "±", "×", "÷", "≈", "≠", "≤", "≥", "→", "←", "↔", "∞", "µ", "§", "¶", "†", "•", "…", "«", "»"];

interface Options {
  editor: PageEditor | null;
  /** Documento de la ventana (cambia al guardar como). */
  id(): string;
  ready: Extract<PreviewState, { state: "ready" }> | null;
  onError(error: unknown): void;
  onNotice(text: string): void;
  /** Abre el LaTeX de un fragmento en el editor de código. */
  onLatex(pos: number, latex: string): void;
}

/** Ancho entre alto de una imagen del documento, si el navegador sabe abrirla. */
const ratioOf = (path: string) =>
  new Promise<number | undefined>((done) => {
    const probe = new Image();
    probe.onload = () => done(probe.naturalWidth / probe.naturalHeight || undefined);
    probe.onerror = () => done(undefined);
    probe.src = fileUrl(path);
  });

export function useObjects({ editor, id, ready, onError, onNotice, onLatex }: Options) {
  const [editing, setEditing] = useState<Editing | null>(null);
  const labels = ready?.labels ?? {};
  /** Cancela el cuadro que se está dibujando. */
  const drawing = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (ready) setNumbers(ready.labels ?? {}, ready.citations ?? {});
  }, [ready]);

  const taken = () => labelsIn(editor?.rawLatex() ?? []).map(({ label }) => label);
  const close = () => {
    setEditing(null);
    editor?.view.focus();
  };
  /** Pone el LaTeX en su sitio: sustituye el fragmento editado o inserta uno nuevo. */
  const put = (pos: number | null, latex: string, inline: boolean) => {
    if (!editor) return;
    if (pos !== null) editor.replaceRaw(pos, latex, inline);
    else if (inline) editor.insertInline(latex);
    else editor.insertBlock(latex);
  };

  const sources = async (): Promise<Source[]> => {
    try {
      return parseBib(await api.fileText(id(), BIB_FILE));
    } catch {
      return []; // Aún no hay bibliografía.
    }
  };

  const hasBibliography = () => editor?.rawLatex().some((latex) => /\\(bibliography|printbibliography)\b/.test(latex));

  /** Pone otra imagen en el sitio de la de `pos`: la de `file` o la que se elija. */
  const changeImage = (pos: number, latex: string, file?: File) => {
    void (async () => {
      try {
        const picked = file ?? (await pickImage());
        if (!picked) return;
        const path = await api.addFile(id(), picked);
        const frame = parseFrame(latex);
        const ratio = parseImage(latex)?.round ? await ratioOf(path) : undefined;
        // Mientras se elegía, el documento pudo cambiar.
        if (editor?.view.state.doc.nodeAt(pos)?.attrs.latex !== latex) {
          return onNotice("La imagen ha cambiado de sitio: selecciónala otra vez para cambiarla.");
        }
        if (frame?.photo) editor?.setLatex(pos, photoLatex(frame, path));
        else if (swappable(latex)) editor?.setLatex(pos, swapImage(latex, path, ratio));
      } catch (e) {
        onError(e);
      }
    })();
  };

  /** Abre el editor que corresponde a un fragmento protegido. `false` si es LaTeX sin más. */
  const edit = (pos: number, latex: string): boolean => {
    const table = parseTable(latex);
    if (table) return setEditing({ kind: "table", pos, value: table }), true;
    const figure = parseFigure(latex);
    if (figure) return setEditing({ kind: "image", pos, value: figure }), true;
    // El hueco de una foto, o una recortada en círculo: se elige directamente el archivo.
    if (parseFrame(latex)?.photo || parseImage(latex)) return changeImage(pos, latex), true;
    const equation = parseEquation(latex);
    if (equation) return setEditing({ kind: "equation", pos, value: equation }), true;
    const link = parseLink(latex);
    if (link) return setEditing({ kind: "link", pos, value: link }), true;
    const note = parseNote(latex);
    if (note !== null) return setEditing({ kind: "note", pos, value: note }), true;
    if (parseCite(latex)) {
      void sources().then((list) => setEditing({ kind: "cite", pos, sources: list }));
      return true;
    }
    if (parseRef(latex) !== null) {
      setEditing({ kind: "ref", pos, labels: labelsIn(editor?.rawLatex() ?? []) });
      return true;
    }
    return false;
  };

  /** Elige una imagen y la copia al documento; `null` si se cancela. */
  const addPicked = async () => {
    try {
      const file = await pickImage();
      return file && (await api.addFile(id(), file));
    } catch (e) {
      onError(e);
      return null;
    }
  };

  const insertFigure = (path: string, pos?: number) => {
    const figure = { path, width: 0.8, caption: "", label: newLabel("figure", path.replace(/^.*\/|\.\w+$/g, ""), taken()) };
    editor?.insertBlock(figureLatex(figure), pos);
  };

  /** Imágenes pegadas o soltadas: se copian al documento y se insertan donde caen. */
  const onImages = (files: File[], pos: number) => {
    void (async () => {
      for (const file of files) {
        try {
          insertFigure(await api.addFile(id(), file), pos);
        } catch (e) {
          onError(e);
        }
      }
    })();
  };

  const actions = {
    table: (rows = 3, columns = 3) => setEditing({ kind: "table", pos: null, value: emptyTable(rows, columns) }),
    image: async () => {
      try {
        const path = await addPicked();
        if (!path) return;
        insertFigure(path);
        // Queda seleccionada, con su barra a la vista.
        editor?.selectImage(path);
      } catch (e) {
        onError(e);
      }
    },
    equation: () =>
      setEditing({ kind: "equation", pos: null, value: { tex: "", numbered: true, inline: false, label: "" } }),
    link: () => setEditing({ kind: "link", pos: null, value: { url: "", text: editor?.selectedText() ?? "" } }),
    note: () => setEditing({ kind: "note", pos: null, value: "" }),
    cite: async () => setEditing({ kind: "cite", pos: null, sources: await sources() }),
    reference: () => setEditing({ kind: "ref", pos: null, labels: labelsIn(editor?.rawLatex() ?? []) }),
    pageBreak: () => editor?.insertBlock("\\newpage"),
    textBox: () => editor && insertBox(editor.view),
    drawTextBox: () => {
      if (!editor) return;
      drawing.current?.();
      drawing.current = drawBox(editor.view, () => (drawing.current = null));
    },
    divide: (parts: Part[]) => {
      if (editor && insertLayout(editor.view, parts) === "new") {
        onNotice("Esta hoja ya tiene contenido: los cuadros están en una hoja nueva, al final.");
      }
    },
    symbol: (symbol: string) => editor?.view.dispatch(editor.view.state.tr.insertText(symbol).scrollIntoView()),
    contents: () => {
      if (editor?.rawLatex().includes("\\tableofcontents")) return onNotice("El documento ya tiene tabla de contenido.");
      editor?.insertAtStart("\\tableofcontents");
    },
    bibliography: () => {
      if (hasBibliography()) return onNotice("El documento ya tiene bibliografía.");
      editor?.insertBlock(bibliographyLatex());
    },
  };

  const save = {
    table: (pos: number | null, table: Table) => {
      const label = table.label || (table.caption.trim() ? newLabel("table", table.caption, taken()) : "");
      put(pos, tableLatex({ ...table, label }), false);
      close();
    },
    image: (pos: number | null, figure: Figure) => {
      const latex = figureLatex(figure);
      // Una foto entre texto sigue en su línea, salvo que pase a ser una figura con título.
      const inline = pos !== null && !!editor?.view.state.doc.nodeAt(pos)?.isInline && !latex.includes("\\begin{");
      put(pos, latex, inline);
      close();
    },
    equation: (pos: number | null, equation: Equation) => {
      const label = equation.numbered ? equation.label || newLabel("equation", "", taken()) : "";
      put(pos, equationLatex({ ...equation, label }), equation.inline);
      close();
    },
    link: (pos: number | null, link: Link) => {
      put(pos, linkLatex(link), true);
      close();
    },
    note: (pos: number | null, text: string) => {
      put(pos, noteLatex(text), true);
      close();
    },
    cite: async (pos: number | null, keys: string[], added: Source | null) => {
      try {
        if (added) {
          let old = "";
          try {
            old = await api.fileText(id(), BIB_FILE);
          } catch {
            // Primera fuente.
          }
          await api.writeFile(id(), BIB_FILE, `${old}${old && !old.endsWith("\n") ? "\n" : ""}${old ? "\n" : ""}${bibEntry(added)}`);
        }
        put(pos, citeLatex(keys), true);
        if (!hasBibliography()) {
          editor?.appendBlock(bibliographyLatex());
          onNotice("Se ha añadido la bibliografía al final del documento.");
        }
      } catch (e) {
        onError(e);
      }
      close();
    },
    ref: (pos: number | null, label: string) => {
      put(pos, refLatex(label), true);
      close();
    },
  };

  let dialog: ReactNode = null;
  if (editing) {
    const { pos } = editing;
    const latex = pos === null ? null : editor?.view.state.doc.nodeAt(pos)?.attrs.latex;
    const onCode =
      pos === null || typeof latex !== "string"
        ? undefined
        : () => {
            setEditing(null);
            onLatex(pos, latex);
          };
    switch (editing.kind) {
      case "table":
        dialog = <TableDialog initial={editing.value} onSave={(v) => save.table(pos, v)} onClose={close} onCode={onCode} />;
        break;
      case "image":
        dialog = <ImageDialog initial={editing.value} onPick={addPicked} onSave={(v) => save.image(pos, v)} onClose={close} onCode={onCode} />;
        break;
      case "equation":
        dialog = <EquationDialog initial={editing.value} onSave={(v) => save.equation(pos, v)} onClose={close} onCode={onCode} />;
        break;
      case "link":
        dialog = <LinkDialog initial={editing.value} onSave={(v) => save.link(pos, v)} onClose={close} />;
        break;
      case "note":
        dialog = <NoteDialog initial={editing.value} onSave={(v) => save.note(pos, v)} onClose={close} />;
        break;
      case "cite":
        dialog = (
          <CitationDialog sources={editing.sources} onSave={(keys, added) => void save.cite(pos, keys, added)} onClose={close} />
        );
        break;
      case "ref":
        dialog = (
          <CrossReferenceDialog labels={editing.labels} numbers={labels} onSave={(v) => save.ref(pos, v)} onClose={close} />
        );
        break;
    }
  }
  return { edit, onImages, changeImage, actions, dialog };
}

type Actions = ReturnType<typeof useObjects>["actions"];

function Big({ icon, label, title, disabled, onClick }: { icon: JSX.Element; label: string; title: string; disabled: boolean; onClick(): void }) {
  return (
    <button
      type="button"
      className="big"
      title={title}
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      <span className="accent enlarged">{icon}</span>
      {label}
    </button>
  );
}

/** Dibujo de un reparto de la hoja. */
function LayoutIcon({ parts }: { parts: Part[] }) {
  return (
    <svg viewBox="0 0 21 29.7" width="30" height="42" aria-hidden="true">
      <rect x=".5" y=".5" width="20" height="28.7" fill="none" stroke="currentColor" strokeWidth=".7" opacity=".45" />
      {parts.map(([x, y, width, height]) => (
        <rect
          key={`${x}-${y}`}
          x={3 + x * 15}
          y={3 + y * 23.7}
          width={width * 15 - 0.8}
          height={height * 23.7 - 0.8}
          fill="var(--acc)"
          fillOpacity=".22"
          stroke="var(--acc)"
          strokeWidth=".6"
        />
      ))}
    </svg>
  );
}

export function InsertRibbon({ actions, disabled, pageNumber }: { actions: Actions; disabled: boolean; pageNumber: ReactNode }) {
  return (
    <div className="ribbon" role="toolbar" aria-label="Cinta de opciones: Insertar">
      <Group name="Páginas">
        <Big
          icon={<DocumentPageBreak24Regular />}
          label="Salto de página"
          title="Empezar una página nueva"
          disabled={disabled}
          onClick={actions.pageBreak}
        />
      </Group>
      <Group name="Tablas">
        <Menu>
          <MenuTrigger disableButtonEnhancement>
            <button type="button" className="big" title="Insertar una tabla" disabled={disabled}>
              <span className="accent enlarged">
                <Table24Regular />
              </span>
              Tabla
            </button>
          </MenuTrigger>
          <MenuPopover>
            <TablePicker onPick={(rows, columns) => actions.table(rows, columns)} />
            <MenuList>
              <MenuItem onClick={() => actions.table()}>Insertar tabla…</MenuItem>
            </MenuList>
          </MenuPopover>
        </Menu>
      </Group>
      <Group name="Ilustraciones">
        <Big
          icon={<Image24Regular />}
          label="Imagen"
          title="Insertar una imagen de este equipo. También se puede pegar o arrastrar a la página."
          disabled={disabled}
          onClick={() => void actions.image()}
        />
      </Group>
      <Group name="Encabezado y pie">{pageNumber}</Group>
      <Group name="Texto">
        <Menu>
          <MenuTrigger disableButtonEnhancement>
            <button
              type="button"
              className="big"
              title="Cuadros que se colocan en cualquier sitio de la hoja"
              disabled={disabled}
            >
              <span className="accent enlarged">
                <TextboxAlignTopLeft24Regular />
              </span>
              <span className="big-label">Cuadro de texto</span>
            </button>
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              <MenuItem onClick={actions.textBox}>Cuadro de texto simple</MenuItem>
              <MenuItem onClick={actions.drawTextBox}>Dibujar cuadro de texto</MenuItem>
              <MenuDivider />
              <MenuGroup>
                <MenuGroupHeader>Dividir la hoja</MenuGroupHeader>
                <div className="layout-grid">
                  {LAYOUTS.map(({ name, parts }) => (
                    <MenuItem key={name} className="layout-item" onClick={() => actions.divide(parts)}>
                      <LayoutIcon parts={parts} />
                      {name}
                    </MenuItem>
                  ))}
                </div>
              </MenuGroup>
            </MenuList>
          </MenuPopover>
        </Menu>
      </Group>
      <Group name="Vínculos">
        <Big icon={<Link24Regular />} label="Vínculo" title="Vínculo a una página web (Ctrl+K)" disabled={disabled} onClick={actions.link} />
        <Big
          icon={<LinkMultiple24Regular />}
          label="Referencia cruzada"
          title="Número de una figura, tabla o ecuación del documento"
          disabled={disabled}
          onClick={actions.reference}
        />
      </Group>
      <Group name="Símbolos">
        <Big icon={<MathFormula24Regular />} label="Ecuación" title="Insertar una ecuación" disabled={disabled} onClick={actions.equation} />
        <Menu>
          <MenuTrigger disableButtonEnhancement>
            <button type="button" className="big" title="Insertar un símbolo" disabled={disabled}>
              <span className="accent enlarged">
                <Symbols24Regular />
              </span>
              Símbolo
            </button>
          </MenuTrigger>
          <MenuPopover>
            <div className="symbol-grid" role="grid" aria-label="Símbolos">
              {SYMBOLS.map((symbol) => (
                <MenuItem key={symbol} className="symbol-item" onClick={() => actions.symbol(symbol)}>
                  {symbol}
                </MenuItem>
              ))}
            </div>
          </MenuPopover>
        </Menu>
      </Group>
    </div>
  );
}

export function ReferencesRibbon({ actions, disabled }: { actions: Actions; disabled: boolean }) {
  return (
    <div className="ribbon" role="toolbar" aria-label="Cinta de opciones: Referencias">
      <Group name="Tabla de contenido">
        <Big
          icon={<DocumentBulletList24Regular />}
          label="Tabla de contenido"
          title="Índice con los títulos y sus páginas, al principio del documento"
          disabled={disabled}
          onClick={actions.contents}
        />
      </Group>
      <Group name="Notas al pie">
        <Big
          icon={<TextFootnote24Regular />}
          label="Insertar nota al pie"
          title="Nota numerada al pie de la página"
          disabled={disabled}
          onClick={actions.note}
        />
      </Group>
      <Group name="Citas y bibliografía">
        <Big
          icon={<BookAdd24Regular />}
          label="Insertar cita"
          title="Citar una fuente del documento o una nueva"
          disabled={disabled}
          onClick={() => void actions.cite()}
        />
        <Big
          icon={<Library24Regular />}
          label="Bibliografía"
          title="Lista de las fuentes citadas, en el lugar del cursor"
          disabled={disabled}
          onClick={actions.bibliography}
        />
      </Group>
      <Group name="Títulos">
        <Big
          icon={<LinkMultiple24Regular />}
          label="Referencia cruzada"
          title="Número de una figura, tabla o ecuación del documento"
          disabled={disabled}
          onClick={actions.reference}
        />
      </Group>
    </div>
  );
}
