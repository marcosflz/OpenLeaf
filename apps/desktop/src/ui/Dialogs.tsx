import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  Radio,
  RadioGroup,
  Switch,
  Tab,
  TabList,
  Textarea,
} from "@fluentui/react-components";
import { AiOptions } from "./AiOptions";
import { type FormEvent, useEffect, useState } from "react";
import { api, errorOf } from "../api";
import { type Prefs, setPrefs, usePrefs } from "../prefs";

interface SaveProps {
  title: string;
  name: string;
  /** Una plantilla solo necesita nombre. */
  onlyName?: boolean;
  onSave(parent: string, name: string): Promise<void>;
  onClose(): void;
}

/** Nombre y ubicación, como el cuadro «Guardar este archivo» de Word. */
export function SaveDialog({ title, name: initial, onlyName, onSave, onClose }: SaveProps) {
  const [name, setName] = useState(initial);
  const [parent, setParent] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.defaultFolder().then(setParent, (e) => setError(errorOf(e).message));
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await onSave(parent, name);
    } catch (e) {
      setError(errorOf(e).message);
      setBusy(false);
    }
  };

  const browse = () =>
    api.pickFolder().then(
      (folder) => folder && setParent(folder),
      (e) => setError(errorOf(e).message),
    );

  return (
    <Dialog open onOpenChange={(_, data) => !data.open && onClose()}>
      <DialogSurface style={{ maxWidth: 480 }}>
        <form onSubmit={submit}>
          <DialogBody>
            <DialogTitle>{title}</DialogTitle>
            <DialogContent className="dialog-fields">
              <Field label="Nombre" validationMessage={error || undefined}>
                <Input
                  autoFocus
                  value={name}
                  onFocus={(e) => e.target.select()}
                  onChange={(_, data) => setName(data.value)}
                />
              </Field>
              {!onlyName && (
                <Field label="Ubicación">
                  <div className="location">
                    <Input readOnly value={parent} title={parent} aria-label="Ubicación" />
                    <Button onClick={() => void browse()}>Examinar…</Button>
                  </div>
                </Field>
              )}
            </DialogContent>
            <DialogActions>
              <Button appearance="primary" type="submit" disabled={busy || !parent}>
                Guardar
              </Button>
              <Button onClick={onClose}>Cancelar</Button>
            </DialogActions>
          </DialogBody>
        </form>
      </DialogSurface>
    </Dialog>
  );
}

interface ConfirmProps {
  title: string;
  text: string;
  action: string;
  onConfirm(): void;
  onClose(): void;
}

export function ConfirmDialog({ title, text, action, onConfirm, onClose }: ConfirmProps) {
  return (
    <Dialog open modalType="alert" onOpenChange={(_, data) => !data.open && onClose()}>
      <DialogSurface style={{ maxWidth: 460 }}>
        <DialogBody>
          <DialogTitle>{title}</DialogTitle>
          <DialogContent>{text}</DialogContent>
          <DialogActions>
            <Button appearance="primary" onClick={onConfirm}>
              {action}
            </Button>
            <Button onClick={onClose}>Cancelar</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

interface LeaveProps {
  name: string;
  onSave(): void;
  onDiscard(): void;
  onClose(): void;
}

/** Al cerrar con cambios que no están en ningún archivo. */
export function LeaveDialog({ name, onSave, onDiscard, onClose }: LeaveProps) {
  return (
    <Dialog open modalType="alert" onOpenChange={(_, data) => !data.open && onClose()}>
      <DialogSurface style={{ maxWidth: 460 }}>
        <DialogBody>
          <DialogTitle>¿Guardar los cambios de «{name}»?</DialogTitle>
          <DialogContent>Si no los guardas, se perderán.</DialogContent>
          <DialogActions fluid>
            <Button appearance="primary" autoFocus onClick={onSave}>
              Guardar
            </Button>
            <Button onClick={onDiscard}>No guardar</Button>
            <Button onClick={onClose}>Cancelar</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

interface LatexProps {
  latex: string;
  onSave(latex: string): void;
  onClose(): void;
}

/** Edición directa de un fragmento que la página no sabe representar. */
export function LatexDialog({ latex, onSave, onClose }: LatexProps) {
  const [text, setText] = useState(latex);
  return (
    <Dialog open onOpenChange={(_, data) => !data.open && onClose()}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>Editar LaTeX</DialogTitle>
          <DialogContent>
            <Textarea
              autoFocus
              className="latex-text"
              aria-label="Código LaTeX"
              resize="vertical"
              spellCheck={false}
              value={text}
              onChange={(_, data) => setText(data.value)}
            />
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" onClick={() => onSave(text)}>
              Aplicar
            </Button>
            <Button onClick={onClose}>Cancelar</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

export function OptionsDialog({ onClose }: { onClose(): void }) {
  const prefs = usePrefs();
  const [section, setSection] = useState<"general" | "ai">("general");
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <Dialog open onOpenChange={(_, data) => !data.open && onClose()}>
      <DialogSurface style={{ maxWidth: 560 }}>
        <DialogBody>
          <DialogTitle>Opciones</DialogTitle>
          <DialogContent className="dialog-fields options">
            <TabList selectedValue={section} onTabSelect={(_, data) => setSection(data.value as "general" | "ai")}>
              <Tab value="general">General</Tab>
              <Tab value="ai">Asistente de IA</Tab>
            </TabList>
            {problem && <p className="assistant-error" role="alert">{problem}</p>}
            {section === "ai" ? (
              <AiOptions onError={(error) => setProblem(errorOf(error).message)} />
            ) : (
            <>
            <Field label="Tema">
              <RadioGroup
                value={prefs.theme}
                onChange={(_, data) => setPrefs({ theme: data.value as Prefs["theme"] })}
              >
                <Radio value="system" label="El de Windows" />
                <Radio value="light" label="Claro" />
                <Radio value="dark" label="Oscuro" />
              </RadioGroup>
            </Field>
            <Switch
              checked={prefs.darkPage}
              label="Página oscura en el tema oscuro"
              onChange={(_, data) => setPrefs({ darkPage: data.checked })}
            />
            <Switch
              checked={prefs.autosave}
              label="Guardar automáticamente"
              onChange={(_, data) => setPrefs({ autosave: data.checked })}
            />
            <Switch
              checked={prefs.checkUpdates}
              label="Buscar versiones nuevas al abrir"
              onChange={(_, data) => setPrefs({ checkUpdates: data.checked })}
            />
            </>
            )}
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" onClick={onClose}>
              Cerrar
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
