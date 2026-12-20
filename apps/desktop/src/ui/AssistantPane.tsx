// Panel del asistente de IA: conversación a un lado y cambios propuestos para revisar.
import { Button, Dropdown, Option, Spinner, Textarea } from "@fluentui/react-components";
import {
  Add16Regular,
  Add20Regular,
  ArrowDown16Regular,
  Attach16Regular,
  Checkmark16Regular,
  ArrowUp16Regular,
  Dismiss16Regular,
  Send16Regular,
  Stop16Regular,
} from "@fluentui/react-icons";
import { listen } from "@tauri-apps/api/event";
import { type ClipboardEvent, type DragEvent, lazy, Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { api, type Assistant, type DocumentInfo, type Layout, type Opened, type PreviewState, type Program } from "../api";
import { diffLines, hunks } from "../editor/diff";
import type { PageEditor } from "../editor/editor";
import { OPENLEAF, setPrefs, usePrefs } from "../prefs";

interface Props {
  info: DocumentInfo;
  editor: PageEditor;
  preview: PreviewState | null;
  autosave: boolean;
  /** Espera a que lo escrito en la página o en el código llegue al documento. */
  onFlush(): Promise<void>;
  onApplied(opened: Pick<Opened, "info">): void;
  onNotice(text: string): void;
  /** Aspecto con el que se enseña una propuesta que rehace el documento; `null` al acabar. */
  onProposed(layout: Layout | null): void;
  onClose(): void;
  onError(error: unknown): void;
}

/** Adjunto del mensaje que se está escribiendo. `name` llega cuando ya está guardado. */
interface Pending {
  key: number;
  label: string;
  name: string | null;
  size: number;
  /** Miniatura de las imágenes. */
  url: string | null;
}

/** «12 KB», «3,4 MB». */
function sizeName(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1).replace(".", ",")} MB`;
}

/** Nombre para un archivo pegado: las capturas llegan como «image.png». */
export function attachmentName(file: File): string {
  if (file.name && !/^image\.(png|jpe?g|gif|bmp|webp)$/i.test(file.name)) return file.name;
  const extension = file.type.split("/")[1]?.replace("jpeg", "jpg") ?? "png";
  const now = new Date();
  const two = (n: number) => String(n).padStart(2, "0");
  return `captura-${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}.${extension}`;
}

const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files");

// Solo se carga si se usa: trae el emulador de terminal entero.
const HarnessTerminal = lazy(() => import("./HarnessTerminal").then((module) => ({ default: module.HarnessTerminal })));

let pendingKeys = 0;

/** Negrita y código del Markdown que escriben los modelos. */
const formatted = (text: string) =>
  text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/).map((part, i) =>
    i % 2 === 0 ? part : part.startsWith("`") ? <code key={i}>{part.slice(1, -1)}</code> : <strong key={i}>{part.slice(2, -2)}</strong>,
  );

const SUGGESTIONS = [
  "Revisa la ortografía y el estilo del documento.",
  "Resume el documento en un párrafo al principio.",
  "Mejora la redacción de la introducción.",
];

export function AssistantPane({ info, editor, preview, autosave, onFlush, onApplied, onNotice, onProposed, onClose, onError }: Props) {
  const [state, setState] = useState<Assistant | null>(null);
  const [text, setText] = useState("");
  const [applying, setApplying] = useState(false);
  const [pending, setPending] = useState<Pending[]>([]);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = info.id;
  const { assistant: chosen, paneWidth } = usePrefs();
  const [programs, setPrograms] = useState<Program[]>([]);
  useEffect(() => {
    void api.harnessPrograms().then(setPrograms, onError);
  }, []);
  // Lo elegido puede haberse desinstalado.
  const program = programs.find((known) => known.id === chosen && known.installed) ?? null;
  const kind = program ? "terminal" : "chat";
  const width = paneWidth[kind];
  const resize = (next: number) =>
    setPrefs({ paneWidth: { ...paneWidth, [kind]: Math.round(Math.min(Math.max(next, 300), window.innerWidth * 0.7)) } });

  useEffect(() => {
    let current = true;
    const listening = listen<Assistant>("assistant", ({ payload }) => current && setState(payload));
    void api.assistantOpen(id).then((first) => current && setState(first), onError);
    return () => {
      current = false;
      void listening.then((stop) => stop());
    };
  }, [id]);

  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [state?.messages.length, state?.messages[state.messages.length - 1]?.text.length, state?.proposal.length]);

  /** Guarda los archivos como adjuntos del próximo mensaje. */
  const attach = (files: File[]) => {
    for (const file of files) {
      const key = ++pendingKeys;
      const label = attachmentName(file);
      const url = file.type.startsWith("image/") ? URL.createObjectURL(file) : null;
      setPending((old) => [...old, { key, label, name: null, size: file.size, url }]);
      api.assistantAttach(id, file, label).then(
        (name) => setPending((old) => old.map((item) => (item.key === key ? { ...item, name } : item))),
        (e) => {
          setPending((old) => old.filter((item) => item.key !== key));
          if (url) URL.revokeObjectURL(url);
          onError(e);
        },
      );
    }
  };

  const detach = (item: Pending) => {
    setPending((old) => old.filter((other) => other.key !== item.key));
    if (item.url) URL.revokeObjectURL(item.url);
    if (item.name) void api.assistantDetach(id, item.name).catch(onError);
  };

  const uploading = pending.some((item) => item.name === null);

  const send = async (prompt: string) => {
    const names = pending.flatMap((item) => (item.name ? [item.name] : []));
    const clean = prompt.trim() || (names.length ? "Te paso estos archivos." : "");
    if (!clean || uploading) return;
    setText("");
    setPending([]);
    for (const item of pending) if (item.url) URL.revokeObjectURL(item.url);
    try {
      // El asistente parte de lo que se ve, también de lo escrito o deshecho hace un instante.
      await onFlush();
      await api.assistantPrompt(id, clean, names);
    } catch (e) {
      onError(e);
    }
  };

  const onPaste = (event: ClipboardEvent) => {
    const files = [...event.clipboardData.files];
    if (!files.length) return;
    event.preventDefault();
    attach(files);
  };

  // Revisión en la página de los cambios al archivo principal.
  const review = useSyncExternalStore(
    (listener) => editor.onReview(listener),
    () => editor.reviewing(),
  );
  useEffect(() => {
    if (!review) onProposed(null);
  }, [review]);
  const reviewed = useRef<string | null>(null);
  /** Se está aceptando o descartando todo: no hace falta cerrar la revisión por separado. */
  const closing = useRef(false);
  /** Lo ya decidido que no se ve en la página: el preámbulo (`PREAMBLE`) y otros archivos. */
  const [settled, setSettled] = useState<Record<string, "accepted" | "rejected">>({});
  /** Las imágenes de la propuesta ya están en el documento. */
  const adopted = useRef(false);
  const proposal = state && state.state !== "busy" ? state.proposal : [];
  const main = proposal.find((change) => change.name === info.main);
  const others = proposal.filter((change) => change !== main && !settled[change.name]);
  const preambleChanged =
    !!main && !settled[PREAMBLE] && normal(splitPreamble(main.before)[0]) !== normal(splitPreamble(main.after)[0]);
  const marked = !!main && reviewed.current === main.after;

  useEffect(() => {
    if (!main || reviewed.current === main.after) return;
    reviewed.current = main.after;
    closing.current = false;
    adopted.current = false;
    setSettled({});
    let current = true;
    void api.pageOf(main.after).then(({ page, layout }) => {
      if (!current) return;
      const count = editor.review(page);
      if (editor.rewriting()) onProposed(layout);
      if (count === 0 && !preambleChanged && !others.length) {
        void api.assistantDo(id, "settle").catch(onError);
      }
    }, onError);
    return () => {
      current = false;
    };
  }, [main?.after]);

  // Sin propuesta no queda nada que revisar en la página.
  useEffect(() => {
    if (proposal.length) return;
    editor.endReview();
    // La siguiente propuesta se revisa aunque traiga el mismo texto.
    reviewed.current = null;
    adopted.current = false;
    setSettled({});
  }, [proposal.length]);

  // Todo decidido, trozo a trozo: la propuesta se da por cerrada.
  const pendingRest = preambleChanged || others.length > 0;
  const decidedSome = useRef(false);
  useEffect(() => {
    if (review?.touched || Object.keys(settled).length) decidedSome.current = true;
    if (!proposal.length) decidedSome.current = false;
    if (review || pendingRest || !decidedSome.current || closing.current || applying || (main && !marked)) return;
    closing.current = true;
    void (async () => {
      try {
        await adopt();
        await finish();
        onNotice("Revisión terminada.");
      } catch (e) {
        onError(e);
      }
    })();
  }, [review, pendingRest, settled, proposal.length, applying]);

  // El primer cambio que se acepta trae consigo las imágenes y el preámbulo que pueda necesitar.
  useEffect(() => {
    editor.beforeAccept = async () => {
      try {
        await adopt();
        if (preambleChanged) {
          await acceptPreamble();
          onNotice("También se ha aceptado el preámbulo: los cambios de la página lo necesitan.");
        }
      } catch (e) {
        onError(e);
      }
    };
    return () => {
      editor.beforeAccept = null;
    };
  });

  // Como en un editor de código: se decide y se pasa al siguiente sin soltar el teclado.
  useEffect(() => {
    if (!review) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (target.closest("input, textarea, .terminal, .cm-editor, [role=dialog]")) return;
      const run =
        event.ctrlKey && event.key === "Enter"
          ? () => void editor.acceptChange(review.current)
          : event.ctrlKey && event.key === "Backspace"
            ? () => editor.rejectChange(review.current)
            : event.altKey && event.key === "ArrowDown"
              ? () => editor.showChange(review.current + 1)
              : event.altKey && event.key === "ArrowUp"
                ? () => editor.showChange(review.current - 1)
                : null;
      if (!run) return;
      event.preventDefault();
      event.stopPropagation();
      run();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [review]);

  const failed = preview?.state === "failed" ? preview.problems : [];
  const busy = state?.state === "busy";
  const ready = state?.state === "ready" || busy;

  /** Escribe el texto principal y lleva la página a él. */
  const applyMain = async (text: string, whole = false) => {
    const opened = await api.setSource(id, text, autosave);
    // Hasta aquí la página sigue en revisión: sin ella, un Ctrl+Z desharía otra cosa.
    if (whole) editor.endReview();
    editor.replaceDocument(opened.page);
    onApplied(opened);
  };

  const adopt = async () => {
    if (adopted.current) return;
    adopted.current = true;
    await api.assistantAdopt(id);
  };

  const decide = (name: string, how: "accepted" | "rejected") => setSettled((old) => ({ ...old, [name]: how }));

  const acceptPreamble = async () => {
    if (!main) return;
    await onFlush();
    await applyMain(splitPreamble(main.after)[0] + splitPreamble(await api.source(id))[1]);
    decide(PREAMBLE, "accepted");
  };

  const acceptFile = async (change: { name: string; after: string }) => {
    await adopt();
    await api.writeFile(id, change.name, change.after);
    decide(change.name, "accepted");
  };

  /** Lo que no se ve en la página: el preámbulo y los demás archivos. */
  const acceptRest = async () => {
    if (preambleChanged) await acceptPreamble();
    for (const change of others) await acceptFile(change);
  };

  /** Los demás archivos también se guardan. */
  const finish = async () => {
    onApplied({ info: await api.storeFiles(id, autosave) });
    await api.assistantDo(id, "settle");
  };

  const accept = async () => {
    if (!state) return;
    setApplying(true);
    closing.current = true;
    try {
      // Las imágenes adjuntas que use la propuesta pasan al documento antes que su texto.
      await adopt();
      const untouched = !Object.keys(settled).length && !editor.reviewing()?.touched && (!marked || !!editor.reviewing() || preambleChanged);
      if (main && !untouched) {
        // Hay cosas ya decididas: se acepta lo que queda tal como está marcado.
        await acceptRest();
        editor.acceptAllChanges();
        await onFlush();
      } else {
        if (main) {
          await onFlush();
          const current = await api.source(id);
          if (normal(current) !== normal(main.before)) {
            onNotice("El documento cambió mientras el asistente trabajaba: los cambios se aplican sobre la versión nueva.");
          }
          await applyMain(main.after, true);
        }
        for (const change of others) await acceptFile(change);
      }
      // Antes de guardar: un Ctrl+Z justo después ya tiene que llegar a la página.
      editor.view.focus();
      await finish();
      onNotice("Cambios del asistente aplicados. Ctrl+Z los deshace.");
    } catch (e) {
      onError(e);
    } finally {
      setApplying(false);
    }
  };

  const discard = () => {
    closing.current = true;
    const some = decidedSome.current;
    editor.endReview();
    void (async () => {
      // Lo que ya se aceptó se queda.
      if (some) await finish();
      else await api.assistantDo(id, "settle");
    })().catch(onError);
  };

  const changes = review ? editor.changes() : [];
  const left = changes.length + (preambleChanged ? 1 : 0) + others.length;
  const rest = [
    ...(main && preambleChanged
      ? [{ name: PREAMBLE, title: "Preámbulo", note: "colores, márgenes y paquetes; no se ve en la página", before: splitPreamble(main.before)[0], after: splitPreamble(main.after)[0], accept: acceptPreamble }]
      : []),
    ...others.map((change) => ({ ...change, title: change.name, note: change.before ? "" : "archivo nuevo", accept: () => acceptFile(change) })),
  ];
  const current = useRef<HTMLLIElement>(null);
  useEffect(() => {
    current.current?.scrollIntoView({ block: "nearest" });
  }, [review?.current, changes.length]);

  return (
    <aside
      className={`assistant ${dragging ? "dropping" : ""}`}
      aria-label="Asistente"
      style={{ width }}
      onDragOver={(event) => {
        // El terminal recibe los archivos por su cuenta.
        if (program || !hasFiles(event) || !ready) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "copy";
        setDragging(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(event) => {
        if (program || !hasFiles(event)) return;
        event.preventDefault();
        event.stopPropagation();
        setDragging(false);
        if (ready) attach([...event.dataTransfer.files]);
      }}
    >
      {dragging && <div className="assistant-drop">Suelta los archivos para adjuntarlos</div>}
      <div
        className="assistant-edge"
        role="separator"
        aria-label="Ancho del asistente"
        aria-orientation="vertical"
        aria-valuenow={width}
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft") resize(width + 20);
          else if (event.key === "ArrowRight") resize(width - 20);
        }}
        onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
        onPointerMove={(event) => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
          resize(event.currentTarget.parentElement!.getBoundingClientRect().right - event.clientX);
        }}
      />
      <header>
        <strong>Asistente</strong>
        <Dropdown
          size="small"
          className="assistant-who"
          aria-label="Quién atiende"
          value={program?.name ?? "OpenLeaf"}
          selectedOptions={[program?.id ?? OPENLEAF]}
          onOptionSelect={(_, data) => data.optionValue && setPrefs({ assistant: data.optionValue })}
        >
          <Option value={OPENLEAF}>OpenLeaf</Option>
          {programs.map((known) => (
            <Option key={known.id} value={known.id} text={known.name} disabled={!known.installed}>
              {known.installed ? known.name : `${known.name} (no instalado)`}
            </Option>
          ))}
        </Dropdown>
        <span className="spacer" />
        {!program && (
          <Button
            size="small"
            appearance="subtle"
            icon={<Add16Regular />}
            title="Conversación nueva"
            aria-label="Conversación nueva"
            disabled={!ready || busy}
            onClick={() => void api.assistantDo(id, "new").catch(onError)}
          />
        )}
        <Button size="small" appearance="subtle" icon={<Dismiss16Regular />} aria-label="Cerrar el asistente" onClick={onClose} />
      </header>
      {program && (
        <Suspense fallback={<Spinner size="small" />}>
          <HarnessTerminal key={`${id}/${program.id}`} id={id} program={program} onError={onError} />
        </Suspense>
      )}
      {!program && state && state.models.length > 0 && (
        <Dropdown
          size="small"
          aria-label="Modelo"
          value={state.models.find((model) => model.id === state.model)?.name ?? state.model ?? "Modelo"}
          selectedOptions={state.model ? [state.model] : []}
          onOptionSelect={(_, data) => data.optionValue && void api.assistantDo(id, "model", data.optionValue).catch(onError)}
        >
          {state.models.map((model) => (
            <Option key={model.id} value={model.id}>
              {model.name}
            </Option>
          ))}
        </Dropdown>
      )}

      <div className={`assistant-messages ${program ? "only-changes" : ""}`} ref={list}>
        {program ? null : !state || state.state === "starting" ? (
          <Spinner size="small" label="Arrancando el asistente…" />
        ) : state.state === "missing" ? (
          <p className="muted">
            No se ha encontrado el asistente de OpenLeaf en este equipo. Se instala con OpenLeaf y usa las mismas claves de
            proveedor que la versión 0.3.
          </p>
        ) : null}
        {!program && state?.error && <p className="assistant-error">{state.error}</p>}
        {!program && state?.state === "ready" && state.messages.length === 0 && (
          <div className="assistant-suggestions">
            <p className="muted">Pide cambios al documento. El asistente trabaja sobre una copia y te los enseña antes de aplicarlos.</p>
            {failed.length > 0 && (
              <Button
                size="small"
                onClick={() =>
                  void send(
                    `Corrige estos errores de LaTeX del documento:\n${failed
                      .map((problem) => `- ${problem.line ? `línea ${problem.line}: ` : ""}${problem.message}`)
                      .join("\n")}`,
                  )
                }
              >
                Corregir los errores de LaTeX
              </Button>
            )}
            {SUGGESTIONS.map((suggestion) => (
              <Button key={suggestion} size="small" onClick={() => void send(suggestion)}>
                {suggestion}
              </Button>
            ))}
          </div>
        )}
        {!program && state?.messages.map((message, i) => (
          <div key={i} className={`assistant-message ${message.user ? "user" : ""}`}>
            {message.attachments.length > 0 && (
              <ul className="assistant-attached" aria-label="Adjuntos">
                {message.attachments.map((name) => (
                  <li key={name}>
                    <Attach16Regular />
                    {name}
                  </li>
                ))}
              </ul>
            )}
            {message.text && <div className="assistant-text">{message.user ? message.text : formatted(message.text)}</div>}
            {message.tools.length > 0 && (
              <ul className="assistant-tools">
                {message.tools.map((tool, k) => (
                  <li key={k}>{tool}</li>
                ))}
              </ul>
            )}
            {message.error && <p className="assistant-error">{message.error}</p>}
          </div>
        ))}
        {busy && <Spinner size="extra-tiny" label="Trabajando…" labelPosition="after" />}
        {state?.permissions.map((ask) =>
          ask.permission === "python" ? (
            <div key={ask.id} className="assistant-card" role="alertdialog" aria-label="Ejecutar Python">
              <p>
                El asistente quiere ejecutar este script de Python en la copia del documento (
                {ask.file.replace(/^script de Python \(|\)$/g, "")}).
              </p>
              <pre className="assistant-script">{ask.detail}</pre>
              <p className="muted">
                Se ejecuta con tus permisos y puede usar internet. Lo que genere lo revisas después, como los demás
                cambios.
              </p>
              <div className="assistant-actions">
                <Button size="small" appearance="primary" onClick={() => void api.assistantDo(id, "allow", ask.id).catch(onError)}>
                  Ejecutar
                </Button>
                <Button size="small" onClick={() => void api.assistantDo(id, "always", ask.id).catch(onError)}>
                  Permitir en esta conversación
                </Button>
                <Button size="small" onClick={() => void api.assistantDo(id, "deny", ask.id).catch(onError)}>
                  No ejecutar
                </Button>
              </div>
            </div>
          ) : (
            <div key={ask.id} className="assistant-card" role="alertdialog" aria-label="Permiso del asistente">
              <p>
                El asistente pide permiso para <strong>{ask.permission}</strong>: {ask.file}
              </p>
              <div className="assistant-actions">
                <Button size="small" appearance="primary" onClick={() => void api.assistantDo(id, "allow", ask.id).catch(onError)}>
                  Permitir
                </Button>
                <Button size="small" onClick={() => void api.assistantDo(id, "deny", ask.id).catch(onError)}>
                  Denegar
                </Button>
              </div>
            </div>
          ),
        )}
      </div>

      {proposal.length > 0 && !(main && marked && !left) && (
        <section className="changes" aria-label="Cambios propuestos">
          <div className="changes-head" role="toolbar" aria-label="Cambios del asistente">
            <strong>Cambios propuestos</strong>
            {review && changes.length > 0 && (
              <>
                <span className="changes-count" aria-live="polite">
                  {review.current + 1} de {changes.length}
                </span>
                <Button
                  size="small"
                  appearance="subtle"
                  icon={<ArrowUp16Regular />}
                  aria-label="Cambio anterior"
                  title="Cambio anterior (Alt+Flecha arriba)"
                  onClick={() => editor.showChange(review.current - 1)}
                />
                <Button
                  size="small"
                  appearance="subtle"
                  icon={<ArrowDown16Regular />}
                  aria-label="Cambio siguiente"
                  title="Cambio siguiente (Alt+Flecha abajo)"
                  onClick={() => editor.showChange(review.current + 1)}
                />
              </>
            )}
          </div>
          <ul className="changes-list">
            {changes.map((change, i) => (
              <li key={i} ref={i === review?.current ? current : undefined} className={i === review?.current ? "current" : ""}>
                <button type="button" className="changes-go" title={change.after || change.before} onClick={() => editor.showChange(i)}>
                  <i className={change.kind} aria-label={KINDS[change.kind]}>
                    {SIGNS[change.kind]}
                  </i>
                  <span>
                    {change.kind === "change" && change.before && <s>{change.before}</s>}
                    {change.kind === "remove" ? <s>{change.before}</s> : change.after || "(sin texto)"}
                  </span>
                </button>
                <Decide label="este cambio" onAccept={() => void editor.acceptChange(i)} onReject={() => editor.rejectChange(i)} />
              </li>
            ))}
            {rest.map((item) => (
              <li key={item.name} className="file">
                <details>
                  <summary>
                    <i className="change">{SIGNS.change}</i>
                    <span>
                      {item.title}
                      {item.note && <small>{item.note}</small>}
                    </span>
                  </summary>
                  <Changes name={item.title} before={item.before} after={item.after} />
                </details>
                <Decide
                  label={item.title}
                  onAccept={() => void item.accept().catch(onError)}
                  onReject={() => decide(item.name, "rejected")}
                />
              </li>
            ))}
          </ul>
          <div className="changes-foot">
            <Button appearance="primary" size="small" disabled={applying} onClick={() => void accept()}>
              Aceptar todo
            </Button>
            <Button size="small" disabled={applying} onClick={discard}>
              Descartar todo
            </Button>
            <span className="spacer" />
            {review && editor.rewriting() && changes.some((change) => change.kind === "change") && (
              <Button size="small" appearance="subtle" onClick={() => editor.toggleOldText()}>
                {review.open ? "Ocultar lo anterior" : "Ver lo anterior"}
              </Button>
            )}
          </div>
        </section>
      )}

      {!program && <form
        className="assistant-input"
        onSubmit={(event) => {
          event.preventDefault();
          void send(text);
        }}
      >
        {pending.length > 0 && (
          <ul className="assistant-pending" aria-label="Adjuntos del mensaje">
            {pending.map((item) => (
              <li key={item.key} className={item.name ? "" : "loading"} title={item.name ?? item.label}>
                {item.url ? <img src={item.url} alt="" /> : <Attach16Regular />}
                <span className="name">{item.name ?? item.label}</span>
                <small>{item.name ? sizeName(item.size) : "Adjuntando…"}</small>
                <Button
                  size="small"
                  appearance="subtle"
                  icon={<Dismiss16Regular />}
                  aria-label={`Quitar ${item.name ?? item.label}`}
                  onClick={() => detach(item)}
                />
              </li>
            ))}
          </ul>
        )}
        <Textarea
          aria-label="Mensaje para el asistente"
          placeholder="¿Qué quieres cambiar? Puedes adjuntar archivos con +, arrastrarlos o pegarlos."
          resize="vertical"
          value={text}
          disabled={!ready}
          onChange={(_, data) => setText(data.value)}
          onPaste={onPaste}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void send(text);
            }
          }}
        />
        <div className="assistant-send">
          <Button
            appearance="subtle"
            icon={<Add20Regular />}
            aria-label="Adjuntar archivos"
            title="Adjuntar archivos. También puedes arrastrarlos aquí o pegarlos con Ctrl+V"
            disabled={!ready}
            onClick={() => picker.current?.click()}
          />
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            aria-hidden="true"
            onChange={(event) => {
              attach([...(event.target.files ?? [])]);
              event.target.value = "";
            }}
          />
          <span className="spacer" />
          {busy ? (
            <Button icon={<Stop16Regular />} onClick={() => void api.assistantDo(id, "abort").catch(onError)}>
              Detener
            </Button>
          ) : (
            <Button
              type="submit"
              appearance="primary"
              icon={<Send16Regular />}
              disabled={!ready || uploading || (!text.trim() && !pending.length)}
            >
              Enviar
            </Button>
          )}
        </div>
      </form>}
    </aside>
  );
}

/** El preámbulo es lo que va antes de `\begin{document}`: no se ve en la página. */
function splitPreamble(text: string): [string, string] {
  const at = text.indexOf("\\begin{document}");
  return at < 0 ? [text, ""] : [text.slice(0, at), text.slice(at)];
}

/** Nombre del preámbulo entre lo decidido: no puede ser el de un archivo. */
const PREAMBLE = "\\preámbulo";
const KINDS = { add: "Nuevo", remove: "Se quita", change: "Cambia" };
const SIGNS = { add: "+", remove: "−", change: "~" };

function Decide({ label, onAccept, onReject }: { label: string; onAccept(): void; onReject(): void }) {
  return (
    <span className="changes-decide">
      <button type="button" className="yes" title={`Aceptar ${label}`} aria-label={`Aceptar ${label} (lista)`} onClick={onAccept}>
        <Checkmark16Regular />
      </button>
      <button type="button" className="no" title={`Descartar ${label}`} aria-label={`Descartar ${label} (lista)`} onClick={onReject}>
        <Dismiss16Regular />
      </button>
    </span>
  );
}

const normal = (text: string) => text.replace(/\r\n/g, "\n");

function Changes({ name, before, after }: { name: string; before: string; after: string }) {
  const shown = useMemo(() => hunks(diffLines(before, after)), [before, after]);
  return (
    <div className="assistant-diff" aria-label={`Cambios en ${name}`}>
      <small>{before ? name : `${name} (nuevo)`}</small>
      <pre>
        {shown.map((line, i) =>
          line === null ? (
            <span key={i} className="gap">
              ⋯
            </span>
          ) : (
            <span key={i} className={line.kind}>
              {line.kind === "add" ? "+ " : line.kind === "remove" ? "− " : "  "}
              {line.text}
            </span>
          ),
        )}
      </pre>
    </div>
  );
}
