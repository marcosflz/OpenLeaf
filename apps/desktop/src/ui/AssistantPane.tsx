// Panel del asistente de IA: conversación a un lado y cambios propuestos para revisar.
import { Button, Dropdown, Option, Spinner, Textarea } from "@fluentui/react-components";
import {
  Add16Regular,
  ArrowDown16Regular,
  ArrowUp16Regular,
  Dismiss16Regular,
  Send16Regular,
  Stop16Regular,
} from "@fluentui/react-icons";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { api, type Assistant, type DocumentInfo, type Opened, type PreviewState } from "../api";
import { diffLines, hunks } from "../editor/diff";
import type { PageEditor } from "../editor/editor";

interface Props {
  info: DocumentInfo;
  editor: PageEditor;
  preview: PreviewState | null;
  autosave: boolean;
  onApplied(opened: Opened): void;
  onNotice(text: string): void;
  onClose(): void;
  onError(error: unknown): void;
}

const SUGGESTIONS = [
  "Revisa la ortografía y el estilo del documento.",
  "Resume el documento en un párrafo al principio.",
  "Mejora la redacción de la introducción.",
];

export function AssistantPane({ info, editor, preview, autosave, onApplied, onNotice, onClose, onError }: Props) {
  const [state, setState] = useState<Assistant | null>(null);
  const [text, setText] = useState("");
  const [applying, setApplying] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const id = info.id;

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

  const send = async (prompt: string) => {
    const clean = prompt.trim();
    if (!clean) return;
    setText("");
    try {
      await api.assistantPrompt(id, clean);
    } catch (e) {
      onError(e);
    }
  };

  // Revisión en la página de los cambios al archivo principal.
  const review = useSyncExternalStore(
    (listener) => editor.onReview(listener),
    () => editor.reviewing(),
  );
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
    void api.pageOf(main.after).then((page) => {
      if (current && editor.review(page) === 0 && !preambleChanged && !others.length) {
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
        void api.assistantDo(id, "settle").then(() => onNotice("Revisión terminada."), onError);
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

  const accept = async () => {
    if (!state) return;
    setApplying(true);
    closing.current = true;
    try {
      if (editor.reviewing()?.rejected) {
        // Hay cambios descartados: se acepta lo que queda tal como está marcado.
        editor.acceptAllChanges();
        await acceptRest();
        await api.assistantDo(id, "settle");
        onNotice("Cambios del asistente aplicados. Ctrl+Z los deshace.");
        return;
      }
      if (!editor.reviewing() && marked) {
        // La página ya está decidida: solo falta lo demás.
        await acceptRest();
        await api.assistantDo(id, "settle");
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
      await api.assistantDo(id, "settle");
      onNotice("Cambios del asistente aplicados. Ctrl+Z los deshace.");
      editor.view.focus();
    } catch (e) {
      onError(e);
    } finally {
      setApplying(false);
    }
  };

  return (
    <aside className="assistant" aria-label="Asistente">
      <header>
        <strong>Asistente</strong>
        <span className="spacer" />
        <Button
          size="small"
          appearance="subtle"
          icon={<Add16Regular />}
          title="Conversación nueva"
          aria-label="Conversación nueva"
          disabled={!ready || busy}
          onClick={() => void api.assistantDo(id, "new").catch(onError)}
        />
        <Button size="small" appearance="subtle" icon={<Dismiss16Regular />} aria-label="Cerrar el asistente" onClick={onClose} />
      </header>
      {state && state.models.length > 0 && (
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

      <div className="assistant-messages" ref={list}>
        {!state || state.state === "starting" ? (
          <Spinner size="small" label="Arrancando el asistente…" />
        ) : state.state === "missing" ? (
          <p className="muted">
            No se ha encontrado el asistente de OpenLeaf en este equipo. Se instala con OpenLeaf y usa las mismas claves de
            proveedor que la versión 0.3.
          </p>
        ) : null}
        {state?.error && <p className="assistant-error">{state.error}</p>}
        {state?.state === "ready" && state.messages.length === 0 && (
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
        {state?.messages.map((message, i) => (
          <div key={i} className={`assistant-message ${message.user ? "user" : ""}`}>
            {message.text && <div className="assistant-text">{message.text}</div>}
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
        {state?.permissions.map((ask) => (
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
        ))}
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

      <form
        className="assistant-input"
        onSubmit={(event) => {
          event.preventDefault();
          void send(text);
        }}
      >
        <Textarea
          aria-label="Mensaje para el asistente"
          placeholder="¿Qué quieres cambiar?"
          resize="vertical"
          value={text}
          disabled={!ready}
          onChange={(_, data) => setText(data.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void send(text);
            }
          }}
        />
        {busy ? (
          <Button icon={<Stop16Regular />} onClick={() => void api.assistantDo(id, "abort").catch(onError)}>
            Detener
          </Button>
        ) : (
          <Button type="submit" appearance="primary" icon={<Send16Regular />} disabled={!ready || !text.trim()}>
            Enviar
          </Button>
        )}
      </form>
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
