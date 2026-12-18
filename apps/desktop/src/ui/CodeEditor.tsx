// Vista de código: el LaTeX del documento, editable, con errores, autocompletado y los mismos
// cambios que la página (lo escrito aquí entra en su historial de deshacer).
import { Button } from "@fluentui/react-components";
import { autocompletion, type Completion, type CompletionContext } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from "@codemirror/language";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import { type Diagnostic, lintGutter, setDiagnostics } from "@codemirror/lint";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { Annotation, EditorState } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { useEffect, useRef, useState } from "react";
import { api, type DocumentInfo, type FileInfo, type Opened, type PreviewState } from "../api";
import type { PageEditor } from "../editor/editor";
import { labelsIn, parseBib } from "../editor/objects";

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

interface Props {
  info: DocumentInfo;
  editor: PageEditor;
  preview: PreviewState | null;
  /** Solo el principal, junto a la página. */
  compact?: boolean;
  autosave: boolean;
  onApplied(opened: Opened): void;
  onError(error: unknown): void;
}

export function CodeEditor({ info, editor, preview, compact, autosave, onApplied, onError }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const [files, setFiles] = useState<FileInfo[]>([]);
  const [chosen, setChosen] = useState(info.main);
  /** Lo escrito aquí que aún no ha llegado al documento. */
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const citations = useRef<string[]>([]);
  const now = useRef({ info, autosave, onApplied, onError, chosen });
  now.current = { info, autosave, onApplied, onError, chosen };
  const main = chosen === info.main;

  const send = async () => {
    pending.current = null;
    const current = view.current;
    if (!current) return;
    const { info, autosave, onApplied, onError, chosen } = now.current;
    const text = current.state.doc.toString();
    try {
      if (chosen === info.main) {
        const opened = await api.setSource(info.id, text, autosave);
        editor.replaceDocument(opened.page);
        onApplied(opened);
      } else {
        await api.writeFile(info.id, chosen, text);
        if (chosen.endsWith(".bib")) citations.current = parseBib(text).map((source) => source.key);
      }
    } catch (e) {
      onError(e);
    }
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
      .files(info.id)
      .then(async (list) => {
        if (!current) return;
        setFiles(list);
        const bib = list.find((file) => file.name.endsWith(".bib"));
        if (bib) citations.current = parseBib(await api.fileText(info.id, bib.name)).map((source) => source.key);
      })
      .catch(onError);
    return () => {
      current = false;
    };
  }, [info.id]);

  // Un editor por archivo.
  useEffect(() => {
    let current = true;
    const target = host.current!;
    void (async () => {
      const text = main ? await api.source(info.id) : await api.fileText(info.id, chosen);
      if (!current) return;
      view.current?.destroy();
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
            StreamLanguage.define(stex),
            syntaxHighlighting(highlight),
            autocompletion({ override: [complete] }),
            keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
            EditorView.lineWrapping,
            EditorView.contentAttributes.of({ "aria-label": `Código de ${chosen}`, spellcheck: "false" }),
            EditorView.updateListener.of((update) => {
              if (!update.docChanged || update.transactions.every((tr) => tr.annotation(external))) return;
              if (pending.current) clearTimeout(pending.current);
              pending.current = setTimeout(() => void send(), 400);
            }),
          ],
        }),
      });
    })().catch(onError);
    return () => {
      current = false;
      // Lo escrito justo antes de cambiar de archivo o de vista no se pierde.
      if (pending.current) {
        clearTimeout(pending.current);
        void send();
      }
      view.current?.destroy();
      view.current = null;
    };
  }, [info.id, chosen]);

  // Lo escrito en la página llega al código si aquí no hay nada pendiente.
  useEffect(() => {
    const current = view.current;
    if (!current || !main || pending.current) return;
    let alive = true;
    void api.source(info.id).then((text) => {
      if (!alive || pending.current || view.current !== current) return;
      const old = current.state.doc.toString();
      if (old !== text) current.dispatch({ changes: difference(old, text), annotations: external.of(true) });
    }, onError);
    return () => {
      alive = false;
    };
  }, [info]);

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
    <div className={`code-pane ${compact ? "compact" : ""}`}>
      {!compact && (
        <nav className="files" aria-label="Archivos del documento">
          <strong>Archivos</strong>
          {files.map((file) => (
            <button
              type="button"
              key={file.name}
              className={file.name === chosen ? "on" : ""}
              aria-current={file.name === chosen}
              disabled={!file.text}
              title={file.name}
              onClick={() => setChosen(file.name)}
            >
              <span>{file.name}</span>
              <small>{size(file.size)}</small>
            </button>
          ))}
        </nav>
      )}
      <div className="code-view">
        <div className="code-head">
          <strong>Código LaTeX</strong>
          <span className="muted">{chosen}</span>
          <span className="spacer" />
          <Button
            size="small"
            onClick={() => void navigator.clipboard.writeText(view.current?.state.doc.toString() ?? "").catch(onError)}
          >
            Copiar
          </Button>
        </div>
        <div className="code-host" ref={host} />
      </div>
    </div>
  );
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

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
