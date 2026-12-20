import {
  Button,
  Menu,
  MenuDivider,
  MenuItem,
  MenuItemRadio,
  MenuList,
  MenuPopover,
  MenuTrigger,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  Switch,
  Tooltip,
} from "@fluentui/react-components";
import {
  ArrowExportLtr16Regular,
  ArrowRedo20Regular,
  ArrowUndo20Regular,
  Folder16Regular,
  FolderOpen16Regular,
  WindowConsole20Regular,
  LocalLanguage24Regular,
  Save20Regular,
  TextGrammarCheckmark24Regular,
  TextProofingTools24Regular,
  TextWordCount24Regular,
} from "@fluentui/react-icons";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { redo, undo } from "prosemirror-history";
import type { Command } from "prosemirror-state";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { api, type AppError, type DocumentInfo, errorOf, type Layout, type Opened, type PreviewState } from "../api";
import { parseNumbers } from "../editor/numbers";
import { commands, setDocument, setStyle, toggleList } from "../editor/commands";
import type { Spot } from "../editor/counterpart";
import { type MistakeMenu, PageEditor } from "../editor/editor";
import type { SpellingStatus } from "../editor/spelling";
import { Sync } from "../editor/sync";
import { getPrefs, setPrefs, usePrefs } from "../prefs";
import { type Action, CommandSearch } from "./CommandSearch";
import { LatexDialog, LeaveDialog, SaveDialog } from "./Dialogs";
import { FindBar } from "./FindBar";
import { LANGUAGES, plural } from "./format";
import { Logo } from "./icons";
import { MistakeMenuView } from "./MistakeMenu";
import { PageMenu } from "./PageMenu";
import { InsertRibbon, ReferencesRibbon, useObjects } from "./Objects";
import { PageNumberButton, PageNumberLayer, type NumberPanel } from "./PageNumbers";
import { DesignRibbon, LayoutRibbon } from "./PageRibbons";
import { Group, HomeRibbon, STYLES } from "./Ribbon";
import { type Mode, MODES, StatusBar } from "./StatusBar";
import { AssistantPane } from "./AssistantPane";
import { CodeEditor } from "./CodeEditor";
import { pageStyle, PrintView, type Ready, SheetBacks, sheetHeights } from "./views";
import { WindowButtons } from "./WindowButtons";

interface Props {
  opened: Opened;
  /** El documento ya está cerrado: vuelve la pantalla de inicio. */
  onClosed(): void;
  onOptions(): void;
}

/** Pestañas de Word que llegan en fases posteriores del plan 0.4. */
const clampZoom = (value: number) => Math.min(200, Math.max(50, value));

export function DocumentScreen({ opened, onClosed, onOptions }: Props) {
  const prefs = usePrefs();
  const [info, setInfo] = useState(opened.info);
  const [editor, setEditor] = useState<PageEditor | null>(null);
  const [editing, setEditing] = useState(false);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [ready, setReady] = useState<Ready | null>(null);
  const [mode, setMode] = useState<Mode>(opened.info.layout.slides ? "print" : "edit");
  /** La página se ve y se edita: sola o junto al código. */
  const paged = mode !== "print";
  const [tab, setTab] = useState<
    "home" | "insert" | "design" | "layout" | "references" | "review" | "view"
  >("home");
  const [spelling, setSpelling] = useState<SpellingStatus>("off");
  const [mistake, setMistake] = useState<MistakeMenu | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  /** Lo seleccionado en la página, que el código marca si está a la vista. */
  const [selected, setSelected] = useState<{ from: Spot; to: Spot } | null>(null);
  const selecting = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const shownMode = useRef(mode);
  shownMode.current = mode;
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 8000);
    return () => clearTimeout(timer);
  }, [notice]);
  /** Aspecto de la propuesta que se revisa, si rehace el documento. */
  const [proposed, setProposed] = useState<Layout | null>(null);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [marking, setMarking] = useState(true);
  const [pageZoom, setPageZoom] = useState(100);
  /** Junto al código hay menos sitio: la página tiene ahí su propio zoom, que empieza ajustado. */
  const [codeZoom, setCodeZoom] = useState<number | null>(null);
  const zoom = mode === "code" ? (codeZoom ?? pageZoom) : pageZoom;
  const setZoom = (next: (old: number) => number) => {
    if (mode === "code") setCodeZoom((old) => next(old ?? pageZoom));
    else setPageZoom(next);
  };
  const [reveal, setReveal] = useState(0);
  const [words, setWords] = useState(0);
  const [marksVisible, setMarksVisible] = useState(false);
  const [find, setFind] = useState<{ replace: boolean; text: string; key: number } | null>(null);
  const [saving, setSaving] = useState<{ title: string; then?: () => void } | null>(null);
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  const [naming, setNaming] = useState(false);
  const [numberPanel, setNumberPanel] = useState<NumberPanel | null>(null);
  const [latex, setLatex] = useState<{ pos: number; latex: string } | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const [sent, setSent] = useState(0);
  const [recovered, setRecovered] = useState(opened.info.recovered);
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const scroll = useRef(0);
  const id = useRef(opened.info.id);
  const live = useRef<PageEditor | null>(null);
  const objects = useObjects({
    editor,
    id: () => id.current,
    ready,
    onError: (e) => fail(e),
    onNotice: setNotice,
    onLatex: (pos, latex) => setLatex({ pos, latex }),
  });
  // El editor se crea una vez: lee siempre la versión actual.
  const objectsNow = useRef(objects);
  objectsNow.current = objects;
  const leave = useRef<(then: () => void) => Promise<void>>(async () => undefined);
  const latest = useRef<PreviewState | null>(null);
  /** `info` sin esperar a que React vuelva a dibujar. */
  const known = useRef(opened.info);

  const update = useCallback((next: DocumentInfo) => {
    known.current = next;
    setInfo(next);
  }, []);
  const fail = useCallback((e: unknown) => setError(errorOf(e)), []);

  const sync = useMemo(
    () =>
      new Sync(async () => {
        const current = live.current;
        if (!current) return;
        setWords(current.words());
        try {
          update(await api.apply(id.current, current.json(), getPrefs().autosave));
          setError((old) => (old?.kind === "conflict" ? null : old));
        } catch (e) {
          fail(e);
          update({ ...known.current, saved: false, unsaved: true });
        } finally {
          setEditing(false);
          setSent((old) => old + 1);
        }
      }),
    [],
  );

  useEffect(() => {
    const listening = listen<PreviewState>("preview", ({ payload }) => {
      if (payload.id !== id.current) return;
      latest.current = payload;
      setPreview(payload);
      if (payload.state === "ready") setReady(payload);
    });
    // La primera compilación pudo terminar antes de empezar a escuchar.
    void listening.then(() => api.previewState()).then((state) => {
      if (state?.id !== id.current || latest.current) return;
      latest.current = state;
      setPreview(state);
      if (state.state === "ready") setReady(state);
    });
    let created: PageEditor | null = null;
    try {
      created = new PageEditor(host.current!, opened.page, opened.info.layout.chapters, {
        onChange: () => {
          setEditing(true);
          sync.touch();
        },
        onEditLatex: (pos, source) => {
          if (!objectsNow.current.edit(pos, source)) setLatex({ pos, latex: source });
        },
        onImages: (files, pos) => objectsNow.current.onImages(files, pos),
        onChangeImage: (pos, latex, file) => objectsNow.current.changeImage(pos, latex, file),
        body: () => {
          const { layout } = known.current;
          return layout.size ?? Math.round(layout.metrics.font * 2) / 2;
        },
        language: () => known.current.layout.language ?? "en",
        check: api.spellCheck,
        onSpellingStatus: setSpelling,
        onMistake: setMistake,
        onMenu: setMenu,
        onSelect: () => {
          if (shownMode.current !== "code") return;
          clearTimeout(selecting.current);
          selecting.current = setTimeout(() => setSelected(live.current?.selectedSpots() ?? null), 120);
        },
        onPasteLost: ({ images, equations }) => {
          const parts = [
            images ? plural(images, "imagen", "imágenes") : "",
            equations ? plural(equations, "ecuación", "ecuaciones") : "",
          ].filter(Boolean);
          setNotice(
            `Se ha pegado el texto, pero no ${parts.join(" ni ")}: la página aún no sabe guardarlas.`,
          );
        },
      });
      live.current = created;
      setEditor(created);
      setWords(created.words());
      created.view.focus();
    } catch (e) {
      fail(e);
    }
    // Cerrar la ventana espera a que lo último escrito esté a salvo.
    const closing = getCurrentWindow().onCloseRequested(async (event) => {
      event.preventDefault();
      await leave.current(() => void getCurrentWindow().destroy());
    });
    return () => {
      sync.cancel();
      clearTimeout(selecting.current);
      created?.destroy();
      live.current = null;
      void listening.then((stop) => stop());
      void closing.then((stop) => stop());
    };
  }, []);

  /** Compilación, vista y zoom con los que se colocó la página por última vez. */
  const placedFor = useRef<{ editor: PageEditor; key: string } | null>(null);

  // Cada compilación recoloca la página, salvo que ya se haya escrito algo más.
  useLayoutEffect(() => {
    if (!editor || !ready?.flow || !paged || preview !== ready || sync.busy) return;
    const { flow, generation } = ready;
    // La misma compilación no se vuelve a aplicar tras enviar lo escrito: es anterior a ello y
    // desharía los saltos de página provisionales hasta que llegue la siguiente.
    const key = `${generation}|${mode}|${zoom}`;
    if (placedFor.current?.editor === editor && placedFor.current.key === key) return;
    const heights = sheetHeights(ready);
    const scale = (96 / 72) * Math.max(1, zoom / 100) * devicePixelRatio;
    let current = true;
    void document.fonts.ready.then(() => {
      if (!current || sync.busy) return;
      // Qué compilación dibuja la página: lo usan las pruebas.
      const placed = editor.place({ flow, generation, heights, scale, layout: info.layout });
      if (placed) placedFor.current = { editor, key };
      if (placed && host.current) host.current.dataset.placed = String(generation);
    });
    return () => {
      current = false;
    };
  }, [editor, ready, preview, mode, sent, zoom]);

  // Edición e impresión enseñan la misma altura del documento.
  useLayoutEffect(() => {
    const scroller = canvas.current?.querySelector(".scroller:not([hidden])");
    if (scroller) scroller.scrollTop = scroll.current;
  }, [mode]);

  const codeFlush = useRef<(() => Promise<void>) | null>(null);
  /** Lo escrito en el código y en la página llega al documento. */
  const flushAll = async () => {
    await codeFlush.current?.();
    await sync.flush();
  };

  /** Guarda, o pide nombre la primera vez. `then` solo se ejecuta si se guardó. */
  const save = async (force = false, then?: () => void) => {
    await flushAll();
    if (!known.current.path) {
      setSaving({ title: "Guardar este documento", then });
      return;
    }
    try {
      update(await api.save(id.current, force));
      setError(null);
      setRecovered(false);
      then?.();
    } catch (e) {
      fail(e);
    }
  };

  const saveAs = async (parent: string, name: string) => {
    await flushAll();
    const next = await api.saveAs(id.current, parent, name);
    id.current = next.id;
    update(next);
    setSaving(null);
    setError(null);
    setRecovered(false);
    saving?.then?.();
  };

  const close = async (discard: boolean, then: () => void) => {
    if (discard) sync.cancel();
    try {
      await api.close(discard);
      then();
    } catch (e) {
      fail(e);
    }
  };
  /** Cierra el documento; si algo se perdería, antes pregunta. */
  leave.current = async (then) => {
    await flushAll();
    if (known.current.unsaved) setLeaving(() => then);
    else await close(!known.current.path, then);
  };

  const openAnother = () =>
    api
      .pickDocument()
      .then((path) => (path ? api.openWindow(path) : undefined))
      .catch(fail);

  const discard = async () => {
    sync.cancel();
    try {
      const next = await api.reload(id.current);
      live.current?.load(next.page);
      update(next.info);
      setError(null);
      setRecovered(false);
    } catch (e) {
      fail(e);
    }
  };

  /** Espera hasta un minuto a que termine la compilación en curso. */
  const settled = async () => {
    for (let i = 0; i < 1200; i++) {
      if (latest.current && latest.current.state !== "running") break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return latest.current?.state;
  };

  const exportPdf = async () => {
    try {
      await flushAll();
      const target = await api.pickExport(info.name, "pdf");
      if (!target) return;
      if ((await settled()) === "ready") {
        await api.exportPdf(id.current, target);
        return;
      }
      setError({
        kind: "other",
        message: "No se puede exportar el PDF. El motivo está en la barra inferior.",
      });
    } catch (e) {
      fail(e);
    }
  };

  const exportZip = async () => {
    try {
      await flushAll();
      const target = await api.pickExport(info.name, "zip");
      if (target) await api.exportZip(id.current, target);
    } catch (e) {
      fail(e);
    }
  };

  const changeMode = async (next: Mode) => {
    if (next === "print") {
      setFind(null);
      await flushAll();
    }
    const scroller = canvas.current?.querySelector(".scroller:not([hidden])");
    if (scroller) scroll.current = scroller.scrollTop;
    if (next === "code") setSelected(live.current?.selectedSpots() ?? null);
    setMode(next);
    if (next !== "print") setTimeout(() => live.current?.view.focus());
  };

  /** Abre el código junto a la página, en lo seleccionado o en el párrafo del cursor. */
  const showCode = async () => {
    await changeMode("code");
    setReveal((old) => old + 1);
    setSelected(live.current?.selectedSpots(true) ?? null);
  };

  const showFiles = () => {
    setPrefs({ showFiles: true });
    void changeMode("code");
  };

  // La primera vez que se abre el código, la página se ajusta al ancho que le queda.
  useLayoutEffect(() => {
    const scroller = canvas.current?.querySelector<HTMLElement>(".scroller");
    const sheet = scroller?.querySelector<HTMLElement>(".page");
    if (mode !== "code" || codeZoom !== null || !scroller || !sheet?.offsetWidth) return;
    // Los márgenes de `.scroller`.
    const fits = ((scroller.clientWidth - 48) / sheet.offsetWidth) * zoom;
    setCodeZoom(clampZoom(Math.min(zoom, Math.floor(fits / 5) * 5)));
  }, [mode]);

  const openFind = (replace: boolean, text?: string) => {
    const state = live.current?.view.state;
    const selected = state?.doc.textBetween(state.selection.from, state.selection.to, " ") ?? "";
    setFind({ replace, text: text ?? (selected.length < 80 ? selected : ""), key: Date.now() });
  };

  const run = (command: Command) => () => live.current?.run(command);
  const { chapters } = info.layout;
  const bar = useSyncExternalStore(
    editor?.subscribe ?? noSubscribe,
    editor?.snapshot ?? noSnapshot,
  );
  const language = bar?.settings.language ?? info.layout.language;
  /** Color de los títulos, que la página enseña sin esperar a compilar. */
  const headings = bar?.settings.headings;
  const spanish = language === "es";
  const mistakes = bar?.mistakes ?? 0;

  /** Siguiente falta de ortografía (F7). */
  const nextMistake = () => {
    if (!paged) void changeMode("edit");
    const current = live.current;
    if (!current) return;
    if (spelling === "unsupported") {
      setNotice("Windows no tiene corrector de ortografía para el idioma de este documento.");
    } else if (!current.nextMistake()) {
      setNotice(spelling === "checking" ? "Aún se está revisando la ortografía." : "No se han encontrado errores de ortografía.");
    }
  };
  const changeLanguage = (tag: string) => live.current?.run(setDocument("language", tag));
  /** Panel del número de página, junto al de la hoja que más se ve. */
  const openNumbers = () => {
    const view = canvas.current?.querySelector(".scroller:not([hidden])")?.getBoundingClientRect();
    const sheets = [...(canvas.current?.querySelectorAll(".sheet-back:not(.provisional)") ?? [])];
    if (!view) return;
    const shown = sheets.map((sheet) => {
      const { top, bottom } = sheet.getBoundingClientRect();
      return Math.min(bottom, view.bottom) - Math.max(top, view.top);
    });
    const sheet = Math.max(0, shown.indexOf(Math.max(...shown)));
    const place = parseNumbers(bar?.settings.numbers ?? null)?.place ?? "bottom-center";
    const zone = canvas.current?.querySelector(`[data-sheet="${sheet}"][data-place="${place}"]`);
    zone?.scrollIntoView({ block: "nearest" });
    setNumberPanel({ sheet, place });
  };
  const installPackages = () => void api.installPackages().catch(fail);
  const countWords = () => {
    const state = live.current?.view.state;
    if (!state) return;
    const text = state.doc.textBetween(0, state.doc.content.size, "\n", " ");
    const characters = text.replace(/\n/g, "").length;
    const spaces = text.replace(/\s/g, "").length;
    setNotice(
      `${plural(words, "palabra", "palabras")}, ${plural(characters, "carácter", "caracteres")} (${plural(spaces, "carácter", "caracteres")} sin espacios), ${plural(state.doc.childCount, "bloque", "bloques")}${ready ? ` y ${plural(ready.pages.length, "página", "páginas")}` : ""}.`,
    );
  };
  const actions: Action[] = [
    { name: "Guardar", keys: "Ctrl+S", run: () => void save() },
    { name: "Guardar como", run: () => setSaving({ title: "Guardar como" }) },
    { name: "Guardar como plantilla", run: () => setNaming(true) },
    { name: "Documento nuevo", keys: "Ctrl+N", run: () => void api.openWindow(null).catch(fail) },
    { name: "Abrir", keys: "Ctrl+O", run: () => void openAnother() },
    { name: "Archivos del documento", run: () => showFiles() },
    { name: "Exportar proyecto LaTeX", run: () => void exportZip() },
    { name: "Exportar PDF", run: () => void exportPdf() },
    { name: "Negrita", keys: "Ctrl+B", run: run(commands.strong) },
    { name: "Cursiva", keys: "Ctrl+I", run: run(commands.em) },
    { name: "Subrayado", keys: "Ctrl+U", run: run(commands.underline) },
    { name: "Viñetas", run: run(toggleList("bullet")) },
    { name: "Numeración", run: run(toggleList("ordered")) },
    ...STYLES.map((style) => ({
      name: `Estilo ${style.name}`,
      run: run(setStyle(style.id, chapters)),
    })),
    { name: "Número de página", run: () => paged && openNumbers() },
    { name: "Quitar los números de página", run: run(setDocument("numbers", "none")) },
    { name: "Reemplazar", keys: "Ctrl+H", run: () => openFind(true) },
    { name: "Ortografía", keys: "F7", run: nextMistake },
    { name: "Contar palabras", run: countWords },
    ...LANGUAGES.map(([tag, name]) => ({ name: `Idioma ${name}`, run: () => changeLanguage(tag) })),
    ...MODES.map((next) => ({
      name: `Vista ${next.name}`,
      run: () => void changeMode(next.id),
    })),
    { name: "Opciones", run: onOptions },
  ];

  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (event.key === "F7" && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        nextMistake();
        return;
      }
      if (!event.ctrlKey || event.altKey || event.shiftKey) return;
      // En el código, Ctrl+F y compañía son los de CodeMirror.
      if ((event.target as Element | null)?.closest?.(".cm-editor") && "fhk".includes(event.key.toLowerCase())) return;
      const action = {
        s: () => void save(),
        n: () => void api.openWindow(null).catch(fail),
        o: () => void openAnother(),
        w: () => void leave.current(onClosed),
        f: () => paged && openFind(false),
        h: () => paged && openFind(true),
        p: () => void changeMode("print"),
        k: () => paged && objectsNow.current.actions.link(),
      }[event.key.toLowerCase()];
      if (!action) return;
      event.preventDefault();
      action();
    };
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      setZoom((old) => clampZoom(old - Math.sign(event.deltaY) * 10));
    };
    window.addEventListener("keydown", keys);
    window.addEventListener("wheel", wheel, { passive: false });
    return () => {
      window.removeEventListener("keydown", keys);
      window.removeEventListener("wheel", wheel);
    };
  });

  const status = editing
    ? "Guardando…"
    : info.saved
      ? "Guardado"
      : info.path
        ? "Sin guardar"
        : "Borrador";

  return (
    <div className="document">
      <header className="title-bar" data-tauri-drag-region>
        <Logo />
        <Switch
          className="autosave"
          labelPosition="before"
          label="Autoguardado"
          checked={prefs.autosave}
          onChange={(_, data) => {
            setPrefs({ autosave: data.checked });
            if (data.checked && info.path && !info.saved) void save();
          }}
        />
        <Tooltip content="Guardar (Ctrl+S)" relationship="label">
          <Button appearance="subtle" icon={<Save20Regular />} onClick={() => void save()} />
        </Tooltip>
        {editor && <HistoryButtons editor={editor} disabled={!paged} />}
        <span className="document-name" data-tauri-drag-region>
          {info.name}
        </span>
        <span className="muted" data-tauri-drag-region role="status">
          {status}
        </span>
        <span className="spacer" data-tauri-drag-region />
        <CommandSearch
          actions={actions}
          onText={(text) => void changeMode("edit").then(() => openFind(false, text))}
        />
        <span className="spacer" data-tauri-drag-region />
        <WindowButtons />
      </header>

      <div className="tab-bar" data-tauri-drag-region>
        <Menu positioning="below-start">
          <MenuTrigger disableButtonEnhancement>
            <button type="button" className="tab">
              Archivo
            </button>
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              <MenuItem
                secondaryContent="Ctrl+N"
                onClick={() => void api.openWindow(null).catch(fail)}
              >
                Nuevo
              </MenuItem>
              <MenuItem secondaryContent="Ctrl+O" onClick={() => void openAnother()}>
                Abrir…
              </MenuItem>
              <MenuDivider />
              <MenuItem secondaryContent="Ctrl+S" onClick={() => void save()}>
                Guardar
              </MenuItem>
              <MenuItem onClick={() => setSaving({ title: "Guardar como" })}>
                Guardar como…
              </MenuItem>
              <MenuItem onClick={() => setNaming(true)}>Guardar como plantilla…</MenuItem>
              <MenuDivider />
              <MenuItem onClick={() => void exportPdf()}>Exportar PDF…</MenuItem>
              <MenuItem onClick={() => void exportZip()}>Exportar proyecto LaTeX (.zip)…</MenuItem>
              <MenuDivider />
              <MenuItem
                disabled={!info.path}
                onClick={() => void api.reveal(id.current).catch(fail)}
              >
                Mostrar en la carpeta
              </MenuItem>
              <MenuItem onClick={onOptions}>Opciones</MenuItem>
              <MenuDivider />
              <MenuItem
                secondaryContent="Ctrl+W"
                onClick={() => void leave.current(onClosed)}
              >
                Cerrar documento
              </MenuItem>
            </MenuList>
          </MenuPopover>
        </Menu>
        <button
          type="button"
          className={tab === "home" ? "tab on" : "tab"}
          onClick={() => setTab("home")}
        >
          Inicio
        </button>
        <button
          type="button"
          className={tab === "insert" ? "tab on" : "tab"}
          onClick={() => setTab("insert")}
        >
          Insertar
        </button>
        <button
          type="button"
          className={tab === "design" ? "tab on" : "tab"}
          onClick={() => setTab("design")}
        >
          Diseño
        </button>
        <button
          type="button"
          className={tab === "layout" ? "tab on" : "tab"}
          onClick={() => setTab("layout")}
        >
          Disposición
        </button>
        <button
          type="button"
          className={tab === "references" ? "tab on" : "tab"}
          onClick={() => setTab("references")}
        >
          Referencias
        </button>
        <button
          type="button"
          className={tab === "review" ? "tab on" : "tab"}
          onClick={() => setTab("review")}
        >
          Revisar
        </button>
        <button
          type="button"
          className={tab === "view" ? "tab on" : "tab"}
          onClick={() => setTab("view")}
        >
          Vista
        </button>
        <span className="spacer" data-tauri-drag-region />
        <Button
          appearance="primary"
          className="export"
          icon={<ArrowExportLtr16Regular />}
          onClick={() => void exportPdf()}
        >
          Exportar PDF
        </Button>
      </div>

      {editor && tab === "home" && (
        <HomeRibbon
          editor={editor}
          chapters={chapters}
          disabled={!paged}
          marksVisible={marksVisible}
          onMarks={() => setMarksVisible(!marksVisible)}
          onFind={openFind}
          onError={fail}
          assistantOpen={assistantOpen}
          onAssistant={() => setAssistantOpen(!assistantOpen)}
        />
      )}
      {editor && tab === "insert" && (
        <InsertRibbon
          actions={objects.actions}
          disabled={!paged}
          pageNumber={<PageNumberButton editor={editor} disabled={!paged} onOpen={openNumbers} />}
        />
      )}
      {editor && tab === "design" && <DesignRibbon editor={editor} disabled={!paged} />}
      {editor && tab === "layout" && <LayoutRibbon editor={editor} disabled={!paged} />}
      {tab === "references" && (
        <ReferencesRibbon actions={objects.actions} disabled={!paged} />
      )}
      {tab === "review" && (
        <div className="ribbon" role="toolbar" aria-label="Cinta de opciones: Revisar">
          <Group name="Revisión">
            <button
              type="button"
              className="big"
              title="Ir a la siguiente falta de ortografía (F7)"
              disabled={!paged}
              onMouseDown={(event) => event.preventDefault()}
              onClick={nextMistake}
            >
              <span className="accent enlarged">
                <TextProofingTools24Regular />
              </span>
              Ortografía
            </button>
            <button
              type="button"
              className={`big ${marking ? "on" : ""}`}
              aria-pressed={marking}
              title="Subrayar en rojo las palabras que no están en el diccionario"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                live.current?.spelling.setEnabled(!marking);
                setMarking(!marking);
              }}
            >
              <span className="accent enlarged">
                <TextGrammarCheckmark24Regular />
              </span>
              Marcar errores
            </button>
            <button
              type="button"
              className="big"
              title="Palabras, caracteres y páginas"
              onMouseDown={(event) => event.preventDefault()}
              onClick={countWords}
            >
              <span className="accent enlarged">
                <TextWordCount24Regular />
              </span>
              Contar palabras
            </button>
          </Group>
          <Group name="Idioma">
            <Menu
              checkedValues={{ language: [language ?? "en"] }}
              onCheckedValueChange={(_, data) => changeLanguage(data.checkedItems[0])}
            >
              <MenuTrigger disableButtonEnhancement>
                <button
                  type="button"
                  className="big"
                  title="Idioma del documento: ortografía, división de palabras y textos como «Capítulo»"
                  disabled={!paged}
                >
                  <span className="accent enlarged">
                    <LocalLanguage24Regular />
                  </span>
                  Idioma
                </button>
              </MenuTrigger>
              <MenuPopover>
                <MenuList>
                  {LANGUAGES.map(([tag, name]) => (
                    <MenuItemRadio key={tag} name="language" value={tag}>
                      {name}
                    </MenuItemRadio>
                  ))}
                </MenuList>
              </MenuPopover>
            </Menu>
          </Group>
        </div>
      )}
      {tab === "view" && (
        <div className="ribbon" role="toolbar" aria-label="Cinta de opciones: Vista">
          <Group name="Vistas">
            {MODES.map((next) => (
              <button
                type="button"
                key={next.id}
                className={`big ${mode === next.id ? "on" : ""}`}
                aria-pressed={mode === next.id}
                onClick={() => void changeMode(next.id)}
              >
                <span className="accent enlarged">{next.icon}</span>
                {next.name}
              </button>
            ))}
          </Group>
          <Group name="Mostrar">
            <button type="button" className="big" onClick={showFiles}>
              <span className="accent enlarged">
                <FolderOpen16Regular />
              </span>
              Archivos del documento
            </button>
          </Group>
          <Group name="Herramientas avanzadas">
            <button type="button" className="big" onClick={() => void api.reveal(id.current).catch(fail)}>
              <span className="accent enlarged">
                <Folder16Regular />
              </span>
              Abrir la carpeta
            </button>
            <button type="button" className="big" title="Terminal en la carpeta del documento, con LaTeX disponible" onClick={() => void api.openTerminal(id.current).catch(fail)}>
              <span className="accent enlarged">
                <WindowConsole20Regular />
              </span>
              Terminal
            </button>
          </Group>
        </div>
      )}

      {error && (
        <MessageBar
          intent={error.kind === "conflict" ? "warning" : "error"}
          className="message"
          layout="singleline"
        >
          <MessageBarBody>
            {error.message}
            {error.kind === "conflict" &&
              " Tu versión está a salvo, pero no se ha escrito en el archivo."}
          </MessageBarBody>
          <MessageBarActions>
            {error.kind === "conflict" ? (
              <>
                <Button onClick={() => void save(true)}>Conservar la mía</Button>
                <Button onClick={() => void discard()}>Usar la del archivo</Button>
              </>
            ) : (
              <Button onClick={() => setError(null)}>Cerrar</Button>
            )}
          </MessageBarActions>
        </MessageBar>
      )}
      {notice && !error && (
        <MessageBar intent="info" className="message" layout="singleline">
          <MessageBarBody>{notice}</MessageBarBody>
          <MessageBarActions>
            <Button onClick={() => setNotice(null)}>Cerrar</Button>
          </MessageBarActions>
        </MessageBar>
      )}
      {recovered && !error && (
        <MessageBar intent="info" className="message" layout="singleline">
          <MessageBarBody>Se han recuperado cambios que no estaban guardados.</MessageBarBody>
          <MessageBarActions>
            <Button onClick={() => void save()}>Guardar</Button>
            <Button onClick={() => void discard()}>Descartar</Button>
          </MessageBarActions>
        </MessageBar>
      )}

      <div className="canvas" ref={canvas}>
        {find && editor && paged && (
          <FindBar
            key={find.key}
            editor={editor}
            replace={find.replace}
            initial={find.text}
            onClose={() => setFind(null)}
          />
        )}
        <div className={`scroller ${mode === "code" ? "half" : ""}`} hidden={!paged}>
          <div
            style={{
              ...(proposed
                ? pageStyle(proposed, null, zoom / 100)
                : pageStyle({ ...info.layout, language, font: bar?.settings.font ?? info.layout.font }, ready, zoom / 100)),
              ...(headings && !proposed ? { "--headings-color": `#${headings}` } : {}),
            }}
            className={`page ${chapters ? "chapters" : ""} ${marksVisible ? "show-marks" : ""} ${
              spanish ? "spanish" : ""
            } ${
              headings || (proposed ?? info.layout).headings.some(({ color }) => color) ? "colored-headings" : ""
            }`}
            onMouseDown={(event) => {
              // Pulsar en los márgenes no quita el cursor de la página.
              if ((event.target as Element).closest(".page-text")) return;
              event.preventDefault();
              live.current?.focusNear(event.clientX, event.clientY);
            }}
          >
            <SheetBacks ready={ready} zoom={zoom / 100} />
            <div ref={host} />
            {editor && ready && paged && !proposed && (
              <PageNumberLayer
                editor={editor}
                ready={ready}
                layout={info.layout}
                busy={editing || preview !== ready}
                panel={numberPanel}
                onPanel={setNumberPanel}
              />
            )}
          </div>
        </div>
        {mode === "print" && <PrintView preview={preview} ready={ready} zoom={zoom / 100} />}
        {editor && mode === "code" && (
          <CodeEditor
            info={info}
            editor={editor}
            preview={preview}
            autosave={getPrefs().autosave}
            selected={selected}
            reveal={reveal}
            onNotice={setNotice}
            flusher={codeFlush}
            onFlush={() => sync.flush()}
            onApplied={(opened) => update(opened.info)}
            onError={fail}
          />
        )}
        {assistantOpen && editor && (
          <AssistantPane
            info={info}
            editor={editor}
            preview={preview}
            autosave={getPrefs().autosave}
            onFlush={flushAll}
            onApplied={(opened) => update(opened.info)}
            onNotice={setNotice}
            onProposed={setProposed}
            onClose={() => setAssistantOpen(false)}
            onError={fail}
          />
        )}
      </div>

      <StatusBar
        words={words}
        pages={ready?.pages.length ?? null}
        preview={
          editing && preview?.state === "ready"
            ? { state: "running", id: info.id, installing: null }
            : preview
        }
        language={language}
        canChangeLanguage={paged}
        spelling={spelling}
        mistakes={mistakes}
        onLanguage={changeLanguage}
        onSpelling={nextMistake}
        onInstall={installPackages}
        mode={mode}
        zoom={zoom}
        onMode={(next) => void changeMode(next)}
        onZoom={(value) => setZoom(() => clampZoom(value))}
      />

      {saving && (
        <SaveDialog
          title={saving.title}
          name={info.name}
          onSave={saveAs}
          onClose={() => setSaving(null)}
        />
      )}
      {naming && (
        <SaveDialog
          title="Guardar como plantilla"
          name={info.name}
          onlyName
          onSave={async (_, name) => {
            await flushAll();
            await settled();
            await api.saveTemplate(id.current, name);
            setNaming(false);
          }}
          onClose={() => setNaming(false)}
        />
      )}
      {leaving && (
        <LeaveDialog
          name={info.name}
          onSave={() => {
            setLeaving(null);
            void save(false, () => void close(false, leaving));
          }}
          onDiscard={() => void close(true, leaving)}
          onClose={() => setLeaving(null)}
        />
      )}
      {mistake && editor && (
        <MistakeMenuView
          menu={mistake}
          language={language ?? "en"}
          onPick={(text) => editor.correct(mistake.from, mistake.to, text)}
          onIgnore={() => editor.spelling.ignore(mistake.word)}
          onLearn={() =>
            void api
              .spellLearn(mistake.word)
              .then(() => editor.spelling.ignore(mistake.word))
              .catch(fail)
          }
          onClose={() => {
            setMistake(null);
            editor.view.focus();
          }}
        />
      )}
      {menu && editor && (
        <PageMenu
          {...menu}
          editor={editor}
          onImage={objects.changeImage}
          onCode={() => void showCode()}
          onError={fail}
          onClose={() => setMenu(null)}
        />
      )}
      {objects.dialog}
      {latex && (
        <LatexDialog
          latex={latex.latex}
          onSave={(text) => {
            live.current?.setLatex(latex.pos, text);
            setLatex(null);
          }}
          onClose={() => setLatex(null)}
        />
      )}
    </div>
  );
}

const noSubscribe = () => () => undefined;
const noSnapshot = () => null;

function HistoryButtons({ editor, disabled }: { editor: PageEditor; disabled: boolean }) {
  const bar = useSyncExternalStore(editor.subscribe, editor.snapshot);
  return (
    <>
      <Tooltip content="Deshacer (Ctrl+Z)" relationship="label">
        <Button
          appearance="subtle"
          icon={<ArrowUndo20Regular />}
          disabled={disabled || !bar.undo}
          onClick={() => editor.run(undo)}
        />
      </Tooltip>
      <Tooltip content="Rehacer (Ctrl+Y)" relationship="label">
        <Button
          appearance="subtle"
          icon={<ArrowRedo20Regular />}
          disabled={disabled || !bar.redo}
          onClick={() => editor.run(redo)}
        />
      </Tooltip>
    </>
  );
}
