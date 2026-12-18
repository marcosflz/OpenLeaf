import {
  Button,
  Input,
  Menu,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  Tooltip,
} from "@fluentui/react-components";
import {
  Delete16Regular,
  FolderOpen24Regular,
  Home24Filled,
  MoreHorizontal20Regular,
  Search16Regular,
  Settings24Regular,
  Star20Filled,
  Star20Regular,
} from "@fluentui/react-icons";
import { useEffect, useState } from "react";
import { api, type Entry, type Template, templateUrl, type Update } from "../api";
import { getPrefs } from "../prefs";
import { ConfirmDialog } from "./Dialogs";
import { location, when } from "./format";
import { Logo } from "./icons";
import { WindowButtons } from "./WindowButtons";

/** La consulta de versiones se hace una vez por sesión de la app. */
let checked = false;

const THUMBNAILS = import.meta.glob<string>("../assets/templates/*.png", {
  eager: true,
  import: "default",
});
/** Las que caben en una fila; el resto, en «Más plantillas». */
const FIRST = 5;

export interface HomeProps {
  onCreate(template: string): void;
  onOpen(): void;
  onRecent(id: string): void;
  onOptions(): void;
  onError(error: unknown): void;
}

export function Home({ onCreate, onOpen, onRecent, onOptions, onError }: HomeProps) {
  const [templates, setTemplates] = useState<Template[]>([]);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [favorites, setFavorites] = useState(false);
  const [query, setQuery] = useState("");
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null);
  const [draft, setDraft] = useState<Entry | null>(null);
  const [more, setMore] = useState(false);

  const [update, setUpdate] = useState<Update | null>(null);
  const [updating, setUpdating] = useState(false);
  const refresh = () => api.recents().then(setEntries, onError);
  // Una vez por sesión de la app; sin red, en silencio.
  useEffect(() => {
    if (!getPrefs().checkUpdates || checked) return;
    checked = true;
    void api.updateCheck().then(setUpdate, () => undefined);
  }, []);
  const refreshTemplates = () => api.templates().then(setTemplates, onError);
  useEffect(() => {
    void refreshTemplates();
    void refresh();
    // Otra ventana puede haber guardado algo mientras esta estaba detrás.
    window.addEventListener("focus", refresh);
    window.addEventListener("focus", refreshTemplates);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("focus", refreshTemplates);
    };
  }, []);
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (!event.ctrlKey || event.altKey || event.shiftKey) return;
      const action = { n: () => onCreate("blank"), o: onOpen }[event.key.toLowerCase()];
      if (!action) return;
      event.preventDefault();
      action();
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  });

  const needle = query.trim().toLocaleLowerCase("es");
  const shown = (entries ?? []).filter(
    (entry) =>
      (!favorites || entry.favorite) && entry.name.toLocaleLowerCase("es").includes(needle),
  );

  const pill = (value: boolean, name: string) => (
    <button
      type="button"
      className={favorites === value ? "pill on" : "pill"}
      aria-pressed={favorites === value}
      onClick={() => setFavorites(value)}
    >
      {name}
    </button>
  );

  return (
    <div className="home">
      <div className="title-bar" data-tauri-drag-region>
        <Logo />
        <span className="app-name" data-tauri-drag-region>
          OpenLeaf
        </span>
        <span className="spacer" data-tauri-drag-region />
        <WindowButtons />
      </div>
      <div className="home-body">
        <nav className="rail" aria-label="Principal">
          <button type="button" className="on" aria-current="page">
            <Home24Filled />
            Inicio
          </button>
          <button type="button" onClick={onOpen}>
            <FolderOpen24Regular />
            Abrir
          </button>
          <span className="spacer" />
          <button type="button" onClick={onOptions}>
            <Settings24Regular />
            Opciones
          </button>
        </nav>
        <main className="home-main">
          {update && (
            <MessageBar intent="info" className="update-bar">
              <MessageBarBody>
                Hay una versión nueva de OpenLeaf: {update.version}. Tus documentos y claves se conservan.
              </MessageBarBody>
              <MessageBarActions>
                {update.installable && (
                  <Button
                    appearance="primary"
                    disabled={updating}
                    onClick={() => {
                      setUpdating(true);
                      void api.updateInstall().catch((e) => {
                        setUpdating(false);
                        onError(e);
                      });
                    }}
                  >
                    {updating ? "Descargando…" : "Actualizar"}
                  </Button>
                )}
                <Button onClick={() => void api.updatePage().catch(onError)}>Novedades</Button>
                <Button appearance="subtle" onClick={() => setUpdate(null)}>
                  Ahora no
                </Button>
              </MessageBarActions>
            </MessageBar>
          )}
          <div className="home-head">
            <h1>Nuevo</h1>
            {templates.length > FIRST && (
              <button
                type="button"
                className="link"
                aria-expanded={more}
                onClick={() => setMore(!more)}
              >
                {more ? "Menos plantillas" : "Más plantillas"}
              </button>
            )}
          </div>
          <div className="templates">
            {(more ? templates : templates.slice(0, FIRST)).map(({ id, name, own }) => {
              const image = own ? templateUrl(id) : THUMBNAILS[`../assets/templates/${id}.png`];
              return (
                <div key={id} className="template-slot">
                  <button type="button" className="template" onClick={() => onCreate(id)}>
                    <span className="thumbnail">
                      {image && (
                        <img
                          src={image}
                          alt=""
                          onError={(event) => event.currentTarget.remove()}
                        />
                      )}
                    </span>
                    <span className="template-name">{name}</span>
                  </button>
                  {own && (
                    <Tooltip content={`Eliminar la plantilla ${name}`} relationship="label">
                      <Button
                        appearance="subtle"
                        size="small"
                        className="template-remove"
                        icon={<Delete16Regular />}
                        onClick={() => setRemoving({ id, name })}
                      />
                    </Tooltip>
                  )}
                </div>
              );
            })}
          </div>
          {removing && (
            <ConfirmDialog
              title={`¿Eliminar la plantilla «${removing.name}»?`}
              text="Los documentos creados con ella no cambian."
              action="Eliminar"
              onConfirm={() => {
                api.removeTemplate(removing.id).then(refreshTemplates, onError);
                setRemoving(null);
              }}
              onClose={() => setRemoving(null)}
            />
          )}
          <div className="recent-bar">
            {pill(false, "Recientes")}
            {pill(true, "Favoritos")}
            <span className="spacer" />
            <Input
              className="recent-search"
              contentBefore={<Search16Regular />}
              placeholder="Buscar un documento"
              aria-label="Buscar un documento"
              value={query}
              onChange={(_, data) => setQuery(data.value)}
            />
          </div>
          {shown.length > 0 ? (
            <div role="table" aria-label="Documentos">
              <div role="row" className="recent head">
                <span />
                <span role="columnheader">Nombre</span>
                <span role="columnheader">Ubicación</span>
                <span role="columnheader">Última modificación</span>
              </div>
              {shown.map((entry) => (
                <div role="row" className="recent" key={entry.id}>
                  <span className="mini" aria-hidden="true" />
                  <button type="button" className="recent-name" onClick={() => onRecent(entry.id)}>
                    {entry.name}
                  </button>
                  <span role="cell" className="muted">
                    {location(entry.path)}
                  </span>
                  <span role="cell" className="muted">
                    {when(entry.modified)}
                  </span>
                  <Tooltip
                    content={entry.favorite ? "Quitar de favoritos" : "Añadir a favoritos"}
                    relationship="label"
                  >
                    <Button
                      appearance="subtle"
                      className={entry.favorite ? "favorite" : ""}
                      icon={entry.favorite ? <Star20Filled /> : <Star20Regular />}
                      onClick={() =>
                        api.setFavorite(entry.id, !entry.favorite).then(refresh, onError)
                      }
                    />
                  </Tooltip>
                  <Menu>
                    <MenuTrigger disableButtonEnhancement>
                      <Button
                        appearance="subtle"
                        aria-label={`Más opciones de ${entry.name}`}
                        icon={<MoreHorizontal20Regular />}
                      />
                    </MenuTrigger>
                    <MenuPopover>
                      <MenuList>
                        <MenuItem onClick={() => onRecent(entry.id)}>Abrir</MenuItem>
                        <MenuItem
                          onClick={() =>
                            entry.path
                              ? api.removeRecent(entry.id).then(refresh, onError)
                              : setDraft(entry)
                          }
                        >
                          {entry.path ? "Quitar de la lista" : "Eliminar el borrador…"}
                        </MenuItem>
                      </MenuList>
                    </MenuPopover>
                  </Menu>
                </div>
              ))}
            </div>
          ) : (
            entries && (
              <p className="empty">
                {needle
                  ? "Ningún documento coincide con la búsqueda."
                  : favorites
                    ? "Marca la estrella de un documento para tenerlo aquí."
                    : "Los documentos que abras aparecerán aquí."}
              </p>
            )
          )}
          {draft && (
            <ConfirmDialog
              title={`¿Eliminar el borrador «${draft.name}»?`}
              text="No está guardado en ningún archivo: se perderá."
              action="Eliminar"
              onConfirm={() => {
                api.removeRecent(draft.id).then(refresh, onError);
                setDraft(null);
              }}
              onClose={() => setDraft(null)}
            />
          )}
        </main>
      </div>
    </div>
  );
}
