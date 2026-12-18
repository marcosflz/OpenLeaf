// Panel del asistente de IA: conversación a un lado y cambios propuestos para revisar.
import { Button, Dropdown, Option, Spinner, Textarea } from "@fluentui/react-components";
import { Add16Regular, Dismiss16Regular, Send16Regular, Stop16Regular } from "@fluentui/react-icons";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useMemo, useRef, useState } from "react";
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

  const failed = preview?.state === "failed" ? preview.problems : [];
  const busy = state?.state === "busy";
  const ready = state?.state === "ready" || busy;

  const accept = async () => {
    if (!state) return;
    setApplying(true);
    try {
      for (const change of state.proposal) {
        if (change.name === info.main) {
          const current = await api.source(id);
          if (current.replace(/\r\n/g, "\n") !== change.before.replace(/\r\n/g, "\n")) {
            onNotice("El documento cambió mientras el asistente trabajaba: los cambios se aplican sobre la versión nueva.");
          }
          const opened = await api.setSource(id, change.after, autosave);
          editor.replaceDocument(opened.page);
          onApplied(opened);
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
            {state.proposal.map((change) => (
              <Changes key={change.name} name={change.name} before={change.before} after={change.after} />
            ))}
            <div className="assistant-actions">
              <Button appearance="primary" size="small" disabled={applying} onClick={() => void accept()}>
                Aceptar los cambios
              </Button>
              <Button size="small" disabled={applying} onClick={() => void api.assistantDo(id, "settle").catch(onError)}>
                Descartar
              </Button>
            </div>
          </section>
        )}
      </div>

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
