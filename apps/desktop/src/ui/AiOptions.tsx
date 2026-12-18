// Opciones › Asistente de IA: proveedores, claves y modelo predeterminado. Usa los mismos
// archivos que 0.3, así que las claves de antes siguen aquí.
import { Badge, Button, Dropdown, Field, Input, Option, Spinner, Switch } from "@fluentui/react-components";
import { useEffect, useState } from "react";
import { type AiProvider, type AiProviders, api } from "../api";

export function AiOptions({ onError }: { onError(error: unknown): void }) {
  const [data, setData] = useState<AiProviders | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const load = () => api.aiProviders().then(setData, onError);
  useEffect(() => void load(), []);

  const change = async (provider: string, action: Parameters<typeof api.aiChange>[1], value?: string) => {
    setBusy(provider);
    try {
      await api.aiChange(provider, action, value);
      setEditing(null);
      setKey("");
      await load();
    } catch (e) {
      onError(e);
    } finally {
      setBusy(null);
    }
  };

  if (!data) return <Spinner size="small" label="Leyendo los proveedores…" />;
  if (!data.available)
    return <p className="muted">No se ha encontrado el asistente de OpenLeaf en este equipo. Se instala con OpenLeaf.</p>;

  const models = data.providers
    .filter((provider) => provider.configured)
    .flatMap((provider) => provider.models.map((model) => ({ id: `${provider.id}/${model.id}`, name: `${model.name} · ${provider.name}` })));

  const row = (provider: AiProvider) => (
    <div key={provider.id} className="provider" aria-label={provider.name} role="group">
      <div className="provider-head">
        <strong>{provider.name}</strong>
        {provider.configured ? (
          <Badge appearance="tint" color="success">
            Listo
          </Badge>
        ) : provider.credential ? (
          <Badge appearance="tint" color="warning">
            Desactivado
          </Badge>
        ) : null}
        <span className="spacer" />
        {provider.credential && (
          <Switch
            aria-label={`Usar ${provider.name}`}
            checked={provider.enabled}
            disabled={busy === provider.id}
            onChange={(_, value) => void change(provider.id, value.checked ? "enable" : "disable")}
          />
        )}
      </div>
      <small className="muted">{provider.credential ?? (provider.link === "key" ? "Sin clave" : "Sin vincular")}</small>
      {provider.link === "key" &&
        (editing === provider.id ? (
          <form
            className="provider-key"
            onSubmit={(event) => {
              event.preventDefault();
              void change(provider.id, "key", key);
            }}
          >
            <Input
              autoFocus
              type="password"
              aria-label={`Clave de ${provider.name}`}
              value={key}
              onChange={(_, value) => setKey(value.value)}
            />
            <Button type="submit" appearance="primary" size="small" disabled={(!key.trim() && provider.needsKey) || busy === provider.id}>
              Guardar
            </Button>
            <Button size="small" onClick={() => setEditing(null)}>
              Cancelar
            </Button>
          </form>
        ) : (
          <div className="provider-actions">
            <Button size="small" onClick={() => (setEditing(provider.id), setKey(""))}>
              {provider.credential?.startsWith("Clave guardada") ? "Cambiar la clave" : provider.needsKey ? "Añadir clave" : "Añadir"}
            </Button>
            {provider.credential?.startsWith("Clave guardada") && (
              <Button size="small" appearance="subtle" onClick={() => void change(provider.id, "forget")}>
                Quitar
              </Button>
            )}
          </div>
        ))}
      {provider.link === "chatgpt" && (
        <div className="provider-actions">
          {provider.credential ? (
            <Button size="small" onClick={() => void change(provider.id, "logout")}>
              Desvincular
            </Button>
          ) : (
            <Button size="small" disabled={busy === provider.id} onClick={() => void change(provider.id, "login")}>
              {busy === provider.id ? "Esperando al navegador…" : "Iniciar sesión con ChatGPT"}
            </Button>
          )}
        </div>
      )}
      {provider.link === "cli" && !provider.credential && (
        <div className="provider-actions">
          <Button size="small" onClick={() => void change(provider.id, "login")}>
            Iniciar sesión en Claude
          </Button>
        </div>
      )}
    </div>
  );

  return (
    <div className="ai-options">
      <Field label="Modelo predeterminado">
        <Dropdown
          aria-label="Modelo predeterminado"
          placeholder={models.length ? "Elige un modelo" : "Configura antes un proveedor"}
          disabled={!models.length}
          value={models.find((model) => model.id === data.defaultModel)?.name ?? data.defaultModel ?? ""}
          selectedOptions={data.defaultModel ? [data.defaultModel] : []}
          onOptionSelect={(_, value) => value.optionValue && void change(value.optionValue.split("/")[0], "default", value.optionValue)}
        >
          {models.map((model) => (
            <Option key={model.id} value={model.id}>
              {model.name}
            </Option>
          ))}
        </Dropdown>
      </Field>
      <h3>Claves de API</h3>
      {data.providers.filter((provider) => provider.kind === "api").map(row)}
      <h3>Suscripciones</h3>
      {data.providers.filter((provider) => provider.kind === "subscription").map(row)}
      <p className="muted">Las claves se guardan solo en este equipo, en la carpeta de OpenLeaf.</p>
    </div>
  );
}
