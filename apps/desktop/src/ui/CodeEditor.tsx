// Vista de código: los archivos del documento y su LaTeX, editable, con errores, autocompletado y
// los mismos cambios que la página, que está al lado (lo escrito aquí entra en su historial).
import { Button } from "@fluentui/react-components";
import { autocompletion, type Completion, type CompletionContext } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from "@codemirror/language";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import { type Diagnostic, lintGutter, setDiagnostics } from "@codemirror/lint";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { Annotation, EditorState, StateEffect, StateField } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { PanelLeft16Regular } from "@fluentui/react-icons";
import { type RefObject, useEffect, useRef, useState } from "react";
import { api, type DocumentInfo, fileUrl, type Opened, pdfUrl, type PreviewState } from "../api";
import type { Spot } from "../editor/counterpart";
import type { PageEditor } from "../editor/editor";
import { labelsIn, parseBib } from "../editor/objects";
import { setPrefs, usePrefs } from "../prefs";
import { FileTree, type Listing } from "./FileTree";
import { kindOf } from "./files";

const COMMANDS = [
  "section{}", "subsection{}", "subsubsection{}", "chapter{}", "paragraph{}", "textbf{}", "textit{}",
  "emph{}", "underline{}", "texttt{}", "footnote{}", "cite{}", "ref{}", "eqref{}", "label{}", "caption{}",
  "includegraphics[width=\\linewidth]{}", "usepackage{}", "documentclass{}", "begin{}", "end{}", "item",
  "title{}", "author{}", "date{}", "maketitle", "tableofcontents", "newpage", "clearpage", "href{}{}",
  "url{}", "frac{}{}", "sqrt{}", "sum", "int", "alpha", "beta", "gamma", "delta", "pi", "sigma", "omega",
  "left(", "right)", "cdot", "times", "leq", "geq", "neq", "approx", "infty", "textsuperscript{}",
  "textsubscript{}", "centering", "hline", "bibliography{}", "bibliographystyle{}", "newcommand{}{}",
  "vspace{}", "hspace{}", "noindent", "small", "large", "Large", "today",
];
const ENVIRONMENTS = [
  "itemize", "enumerate", "description", "figure", "table", "tabular", "equation", "equation*", "align",
  "align*", "center", "quote", "abstract", "verbatim", "minipage", "gather",
];

const highlight = HighlightStyle.define([
  { tag: tags.keyword, color: "var(--code-command)" },
  { tag: tags.tagName, color: "var(--code-command)" },
  { tag: tags.atom, color: "var(--code-command)" },
  { tag: tags.bracket, color: "var(--muted)" },
  { tag: tags.comment, color: "var(--code-comment)", fontStyle: "italic" },
  { tag: tags.string, color: "var(--code-math)" },
  { tag: tags.number, color: "var(--code-math)" },
]);

/** Texto que cambia mínimo: conserva cursor y desplazamiento al traer lo escrito en la página. */
function difference(old: string, next: string) {
  let from = 0;
  while (from < old.length && from < next.length && old[from] === next[from]) from++;
  let end = 0;
  while (end < old.length - from && end < next.length - from && old[old.length - 1 - end] === next[next.length - 1 - end]) end++;
  return { from, to: old.length - end, insert: next.slice(from, next.length - end) };
}

/** Los mismos que `TEXT_FILES` en `session.rs`. */
const TEXT_FILE = /\.(tex|bib|sty|cls|bst|txt|csv|md|dat)$/i;

const setMark = StateEffect.define<{ from: number; to: number } | null>();

/** Lo seleccionado en la página. */
const counterpart = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(old, tr) {
    let next = old.map(tr.changes);
    // Al seleccionar en el código manda él.
    if (tr.selection && !tr.docChanged) next = Decoration.none;
    for (const effect of tr.effects) {
      if (!effect.is(setMark)) continue;
      const { value } = effect;
      next =
        value && value.to > value.from
          ? Decoration.set([Decoration.mark({ class: "cm-counterpart" }).range(value.from, value.to)])
          : Decoration.none;
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

interface Props {
  info: DocumentInfo;
  editor: PageEditor;
  preview: PreviewState | null;
  autosave: boolean;
  /** Lo seleccionado en la página, para marcarlo aquí. */
  selected: { from: Spot; to: Spot } | null;
  /** Cambia con cada «Ver en código»: hay que enseñar el archivo principal. */
  reveal: number;
  /** Espera a que lo escrito en la página llegue al documento. */
  onFlush(): Promise<void>;
  onApplied(opened: Pick<Opened, "info">): void;
  /** Aquí se deja cómo enviar ya lo escrito, para guardar o cerrar. */
  flusher: RefObject<(() => Promise<void>) | null>;
  onNotice(text: string): void;
  onError(error: unknown): void;
}

export function CodeEditor(props: Props) {
  const { info, editor, preview, autosave, selected, reveal, onFlush, onApplied, onNotice, onError, flusher } = props;
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const [files, setFiles] = useState<Listing>({ files: [], loose: false, partial: false });
  /** Enseñar la carpeta entera de un `.tex` suelto. */
  const [all, setAll] = useState(false);
  const { showFiles } = usePrefs();
  const [chosen, setChosen] = useState(info.main);
  const known = files.files.find((file) => file.name === chosen);
  // Uno recién creado o movido aún no está en la lista.
  const kind = kindOf(chosen, chosen === info.main || (known?.text ?? TEXT_FILE.test(chosen)));
  /** Archivo que tiene abierto `view`: al cambiar de archivo, `chosen` ya es el siguiente. */
  const shown = useRef(chosen);
  /** Sube cuando el archivo abierto ha cambiado en el disco. */
  const [version, setVersion] = useState(0);
  /** Lo escrito aquí que aún no ha llegado al documento. */
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const citations = useRef<string[]>([]);
  /** Sube al abrir un archivo: hasta entonces no hay dónde marcar. */
  const [loaded, setLoaded] = useState(0);
  /** La selección más reciente de cualquiera de los dos lados: las respuestas viejas no cuentan. */
  const turn = useRef(0);
  const lookup = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const now = useRef({ info, autosave, onApplied, onError, chosen });
  now.current = { info, autosave, onApplied, onError, chosen };
  const main = chosen === info.main;

  /** Envío en curso: guardar o cerrar lo esperan. */
  const sending = useRef<Promise<void>>(Promise.resolve());
  const send = () => (sending.current = deliver());
  const deliver = async () => {
    pending.current = null;
    const current = view.current;
    if (!current) return;
    const { info, autosave, onApplied, onError } = now.current;
    const file = shown.current;
    const text = current.state.doc.toString();
    try {
      if (file === info.main) {
        const opened = await api.setSource(info.id, text, autosave);
        editor.replaceDocument(opened.page);
        onApplied(opened);
      } else {
        await api.writeFile(info.id, file, text);
        onApplied({ info: await api.storeFiles(info.id, autosave) });
        if (file.endsWith(".bib")) citations.current = parseBib(text).map((source) => source.key);
      }
    } catch (e) {
      onError(e);
    }
  };

  /** Trae el texto del documento si aquí no hay nada pendiente. */
  const refresh = async (current: EditorView) => {
    const text = await api.source(now.current.info.id);
    if (pending.current || view.current !== current) return false;
    const old = current.state.doc.toString();
    const next = text.replace(/\r\n/g, "\n");
    if (old !== next) current.dispatch({ changes: difference(old, next), annotations: external.of(true) });
    return true;
  };

  /** Marca en la página lo seleccionado aquí. */
  const showInPage = async () => {
    const mine = ++turn.current;
    const current = view.current;
    if (!current) return;
    const { from, to } = current.state.selection.main;
    if (from === to) return editor.markCounterpart(null);
    if (pending.current) {
      clearTimeout(pending.current);
      await send();
    }
    const found = await api.locatePage(now.current.info.id, from, to);
    if (mine === turn.current && view.current === current) editor.markCounterpart(found);
  };

  const complete = (context: CompletionContext) => {
    const argument = context.matchBefore(/\\(ref|eqref|cite|begin|end)\{[^}]*/);
    if (argument) {
      const [, command] = /\\(\w+)\{/.exec(argument.text)!;
      const from = argument.from + command.length + 2;
      const options: Completion[] =
        command === "cite"
          ? citations.current.map((key) => ({ label: key, type: "text" }))
          : command === "begin" || command === "end"
            ? ENVIRONMENTS.map((name) => ({ label: name, type: "type" }))
            : labelsIn(editor.rawLatex()).map(({ label, text }) => ({ label, detail: text, type: "variable" }));
      return { from, options, validFor: /^[^}]*$/ };
    }
    const word = context.matchBefore(/\\[A-Za-z]*/);
    if (!word || (word.from === word.to && !context.explicit)) return null;
    return {
      from: word.from + 1,
      options: COMMANDS.map((text) => ({ label: text.replace(/[{[].*$/, ""), apply: insertCommand(text), type: "keyword" })),
      validFor: /^[A-Za-z]*$/,
    };
  };

  // Lista de archivos y bibliografía para \cite.
  useEffect(() => {
    let current = true;
    void api
      .files(info.id, all)
      .then(async (list) => {
        if (!current) return;
        setFiles(list);
        const bib = list.files.find((file) => file.name.endsWith(".bib"));
        if (bib) citations.current = parseBib(await api.fileText(info.id, bib.name)).map((source) => source.key);
      })
      .catch(onError);
    return () => {
      current = false;
    };
    // Al compilar se sabe qué archivos usa, y el asistente u otro programa pueden haber añadido.
  }, [info.id, all, preview?.state === "ready" ? preview : null]);

  /** Tras crear, mover o eliminar. */
  const onChanged = async (opened?: Opened | null) => {
    if (opened) {
      editor.replaceDocument(opened.page);
      onApplied(opened);
    }
    onApplied({ info: await api.storeFiles(info.id, autosave) });
    setFiles(await api.files(info.id, all));
    // Puede haberse corregido el archivo que está abierto.
    if (!main) setVersion((old) => old + 1);
  };

  /** Lo escrito, aquí y en la página, llega al documento. */
  const flushCode = async () => {
    if (pending.current) {
      clearTimeout(pending.current);
      void send();
    }
    await sending.current;
  };
  const flush = async () => {
    await flushCode();
    await onFlush();
  };
  useEffect(() => {
    flusher.current = flushCode;
    // Lo último se envía al cerrarse esta vista: también hay que esperarlo.
    return () => {
      flusher.current = () => sending.current;
    };
  }, []);

  useEffect(() => {
    if (reveal) setChosen(info.main);
  }, [reveal]);

  // Un editor por archivo.
  useEffect(() => {
    if (kind !== "text") return;
    let current = true;
    const target = host.current!;
    void (async () => {
      const text = main ? await api.source(info.id) : await api.fileText(info.id, chosen);
      if (!current) return;
      view.current?.destroy();
      shown.current = chosen;
      view.current = new EditorView({
        parent: target,
        state: EditorState.create({
          doc: text,
          extensions: [
            lineNumbers(),
            highlightActiveLineGutter(),
            history(),
            drawSelection(),
            highlightActiveLine(),
            highlightSelectionMatches(),
            search({ top: true }),
            lintGutter(),
            counterpart,
            StreamLanguage.define(stex),
            syntaxHighlighting(highlight),
            autocompletion({ override: [complete] }),
            keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
            EditorView.lineWrapping,
            EditorView.contentAttributes.of({ "aria-label": `Código de ${chosen}`, spellcheck: "false" }),
            EditorView.updateListener.of((update) => {
              if (update.selectionSet && update.view.hasFocus && now.current.chosen === now.current.info.main) {
                clearTimeout(lookup.current);
                lookup.current = setTimeout(() => void showInPage().catch(onError), 120);
              }
              if (!update.docChanged || update.transactions.every((tr) => tr.annotation(external))) return;
              if (pending.current) clearTimeout(pending.current);
              pending.current = setTimeout(() => void send(), 400);
            }),
          ],
        }),
      });
      setLoaded((old) => old + 1);
    })().catch(onError);
    return () => {
      current = false;
      clearTimeout(lookup.current);
      // Lo escrito justo antes de cambiar de archivo o de vista no se pierde.
      if (pending.current) {
        clearTimeout(pending.current);
        void send();
      }
      view.current?.destroy();
      view.current = null;
    };
  }, [info.id, chosen, kind, version]);

  // Lo escrito en la página llega al código si aquí no hay nada pendiente.
  useEffect(() => {
    const current = view.current;
    if (!current || !main || pending.current) return;
    void refresh(current).catch(onError);
  }, [info]);

  // Lo seleccionado en la página se marca aquí y se lleva a la vista.
  useEffect(() => {
    const current = view.current;
    if (!current || !main) return;
    const mine = ++turn.current;
    if (!selected) {
      current.dispatch({ effects: setMark.of(null) });
      return;
    }
    void (async () => {
      await onFlush();
      if (!(await refresh(current))) return;
      const found = await api.locateCode(info.id, selected.from, selected.to);
      if (mine !== turn.current || view.current !== current) return;
      const length = current.state.doc.length;
      const range = found && { from: Math.min(found.from, length), to: Math.min(found.to, length) };
      current.dispatch({
        effects: range ? [setMark.of(range), EditorView.scrollIntoView(range.from, { y: "center" })] : setMark.of(null),
      });
    })().catch(onError);
  }, [selected, loaded]);

  // Al cerrar el código no queda nada marcado en la página.
  useEffect(() => () => editor.markCounterpart(null), []);

  // Errores de la última compilación en sus líneas.
  useEffect(() => {
    const current = view.current;
    if (!current) return;
    const problems = preview?.state === "failed" ? preview.problems : [];
    const diagnostics: Diagnostic[] = [];
    for (const problem of problems) {
      if (problem.line === null || (problem.file ?? info.main) !== chosen) continue;
      const line = current.state.doc.line(Math.min(Math.max(problem.line, 1), current.state.doc.lines));
      diagnostics.push({ from: line.from, to: line.to, severity: "error", message: problem.message });
    }
    current.dispatch(setDiagnostics(current.state, diagnostics));
  }, [preview, chosen, files]);

  return (
    <div className="code-pane">
      {showFiles && (
        <FileTree
          id={info.id}
          main={info.main}
          chosen={chosen}
          files={files}
          all={all}
          autosave={autosave}
          onAll={setAll}
          onChoose={setChosen}
          onFlush={flush}
          onChanged={onChanged}
          onNotice={onNotice}
          onError={onError}
        />
      )}
      <div className="code-view">
        <div className="code-head">
          <Button
            size="small"
            appearance="subtle"
            icon={<PanelLeft16Regular />}
            title={showFiles ? "Ocultar los archivos" : "Ver los archivos"}
            aria-label="Panel de archivos"
            aria-pressed={showFiles}
            onClick={() => setPrefs({ showFiles: !showFiles })}
          />
          <strong className="code-name" title={chosen}>
            {chosen}
          </strong>
          <span className="spacer" />
          {kind === "text" && (
            <Button
              size="small"
              onClick={() => void navigator.clipboard.writeText(view.current?.state.doc.toString() ?? "").catch(onError)}
            >
              Copiar
            </Button>
          )}
        </div>
        {kind === "text" ? (
          <div className="code-host" ref={host} />
        ) : (
          <div className="file-shown">
            {kind === "image" && <img src={fileUrl(chosen)} alt={chosen} />}
            {kind === "pdf" && <PdfFile key={chosen} id={info.id} path={chosen} />}
            {kind === "other" && <p className="muted">Este tipo de archivo no se puede ver aquí.</p>}
          </div>
        )}
      </div>
    </div>
  );
}

/** Páginas de un PDF del documento, una debajo de otra; se dibujan al llegar a ellas. */
function PdfFile({ id, path }: { id: string; path: string }) {
  const [pages, setPages] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    void api.pdfPages(id, path).then(setPages, () => setFailed(true));
  }, []);
  if (failed) return <p className="muted">No se puede leer este PDF.</p>;
  return Array.from({ length: pages ?? 0 }, (_, i) => (
    <img key={i} loading="lazy" className="pdf-page" src={pdfUrl(i, path)} alt={`Página ${i + 1}`} />
  ));
}

/** Escribe la orden y deja el cursor en su primer argumento vacío. */
const insertCommand =
  (text: string) => (view: EditorView, _completion: Completion, from: number, to: number) => {
    const inside = text.indexOf("{}");
    view.dispatch({
      changes: { from, to, insert: text },
      selection: { anchor: from + (inside < 0 ? text.length : inside + 1) },
    });
  };

/** Cambio que viene de fuera (la página): no se vuelve a enviar. */
const external = Annotation.define<boolean>();
