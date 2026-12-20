// Panel del asistente de IA: conversación a un lado y cambios propuestos para revisar.
import { Button, Dropdown, Option, Spinner, Textarea } from "@fluentui/react-components";
import {
  Add16Regular,
  Add20Regular,
  ArrowDown16Regular,
  Attach16Regular,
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

export function AssistantPane({ info, editor, preview, autosave, onApplied, onNotice, onProposed, onClose, onError }: Props) {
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
  const proposal = state && state.state !== "busy" ? state.proposal : [];
  const main = proposal.find((change) => change.name === info.main);
  const others = proposal.filter((change) => change !== main);
  const preambleChanged =
    !!main && normal(splitPreamble(main.before)[0]) !== normal(splitPreamble(main.after)[0]);
  const marked = !!main && reviewed.current === main.after;

  useEffect(() => {
    if (!main || reviewed.current === main.after) return;
    reviewed.current = main.after;
    closing.current = false;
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
  }, [proposal.length]);

  // Todo decidido en la página: si no queda nada más, la propuesta se da por cerrada.
  const wasReviewing = useRef(false);
  useEffect(() => {
    if (review) wasReviewing.current = true;
    else if (wasReviewing.current) {
      wasReviewing.current = false;
      if (marked && !closing.current && !preambleChanged && !others.length) {
        void api
          .assistantAdopt(id)
          .then(() => api.assistantDo(id, "settle"))
          .then(() => onNotice("Revisión terminada."), onError);
      }
    }
  }, [review]);

  const failed = preview?.state === "failed" ? preview.problems : [];
  const busy = state?.state === "busy";
  const ready = state?.state === "ready" || busy;

  /** Escribe el texto principal y lleva la página a él. */
  const applyMain = async (text: string) => {
    const opened = await api.setSource(id, text, autosave);
    editor.replaceDocument(opened.page);
    onApplied(opened);
  };

  /** Lo que no se ve en la página: el preámbulo y los demás archivos. */
  const acceptRest = async () => {
    if (main && preambleChanged) {
      const current = await api.source(id);
      await applyMain(splitPreamble(main.after)[0] + splitPreamble(current)[1]);
    }
    for (const change of others) await api.writeFile(id, change.name, change.after);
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
      await api.assistantAdopt(id);
      if (editor.reviewing()?.rejected) {
        // Hay cambios descartados: se acepta lo que queda tal como está marcado.
        editor.acceptAllChanges();
        await acceptRest();
        await finish();
        onNotice("Cambios del asistente aplicados. Ctrl+Z los deshace.");
        return;
      }
      if (!editor.reviewing() && marked) {
        // La página ya está decidida: solo falta lo demás.
        await acceptRest();
        await finish();
        onNotice("Cambios del asistente aplicados. Ctrl+Z los deshace.");
        return;
      }
      editor.endReview();
      for (const change of state.proposal) {
        if (change.name === info.main) {
          const current = await api.source(id);
          if (current.replace(/\r\n/g, "\n") !== change.before.replace(/\r\n/g, "\n")) {
            onNotice("El documento cambió mientras el asistente trabajaba: los cambios se aplican sobre la versión nueva.");
          }
          await applyMain(change.after);
        } else {
          await api.writeFile(id, change.name, change.after);
        }
      }
      await finish();
      onNotice("Cambios del asistente aplicados. Ctrl+Z los deshace.");
      editor.view.focus();
    } catch (e) {
      onError(e);
    } finally {
      setApplying(false);
    }
  };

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
        {state && state.proposal.length > 0 && !busy && (
          <section className="assistant-card" aria-label="Cambios propuestos">
            <strong>Cambios propuestos</strong>
            {main && marked && (
              <p className="muted">
                {review
                  ? `${review.hunks.length === 1 ? "Queda 1 cambio marcado" : `Quedan ${review.hunks.length} cambios marcados`} en la página: acéptalos o descártalos uno a uno, o todos a la vez.`
                  : "Los cambios de la página ya están decididos."}
                {preambleChanged && " También cambia el preámbulo, que no se ve en la página."}
              </p>
            )}
            {state.proposal.map((change) =>
              change === main && marked ? (
                <details key={change.name}>
                  <summary>Ver el LaTeX de {change.name}</summary>
                  <Changes name={change.name} before={change.before} after={change.after} />
                </details>
              ) : (
                <Changes key={change.name} name={change.name} before={change.before} after={change.after} />
              ),
            )}
            <div className="assistant-actions">
              <Button appearance="primary" size="small" disabled={applying} onClick={() => void accept()}>
                Aceptar los cambios
              </Button>
              <Button
                size="small"
                disabled={applying}
                onClick={() => {
                  closing.current = true;
                  editor.endReview();
                  void api.assistantDo(id, "settle").catch(onError);
                }}
              >
                Descartar
              </Button>
            </div>
          </section>
        )}
      </div>

      {review && review.hunks.length > 0 && (
        <div className="review-bar" role="toolbar" aria-label="Cambios del asistente">
          <Button appearance="primary" size="small" disabled={applying} onClick={() => void accept()}>
            Aceptar
          </Button>
          <Button
            size="small"
            disabled={applying}
            onClick={() => {
              closing.current = true;
              editor.endReview();
              void api.assistantDo(id, "settle").catch(onError);
            }}
          >
            Descartar
          </Button>
          <span className="review-count" aria-live="polite">
            {review.current + 1} de {review.hunks.length}
          </span>
          <Button
            size="small"
            appearance="subtle"
            icon={<ArrowUp16Regular />}
            aria-label="Cambio anterior"
            onClick={() => editor.showChange(review.current - 1)}
          />
          <Button
            size="small"
            appearance="subtle"
            icon={<ArrowDown16Regular />}
            aria-label="Cambio siguiente"
            onClick={() => editor.showChange(review.current + 1)}
          />
        </div>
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
