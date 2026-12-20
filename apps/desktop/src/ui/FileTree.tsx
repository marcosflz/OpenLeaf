// Archivos del documento en la vista de código: carpetas que se pliegan, crear, cambiar el
// nombre, mover arrastrando, soltar archivos del equipo y eliminar (a la Papelera).
import {
  Button,
  Menu,
  MenuDivider,
  MenuItem,
  MenuList,
  MenuPopover,
  type PositioningVirtualElement,
} from "@fluentui/react-components";
import {
  ArrowUpload16Regular,
  ChevronDown12Regular,
  ChevronRight12Regular,
  Delete16Regular,
  Document16Regular,
  DocumentAdd16Regular,
  DocumentPdf16Regular,
  DocumentText16Regular,
  Folder16Regular,
  FolderAdd16Regular,
  FolderOpen16Regular,
  Image16Regular,
  Rename16Regular,
} from "@fluentui/react-icons";
import { type DragEvent, type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { api, type Opened } from "../api";
import { ConfirmDialog } from "./Dialogs";
import { buildTree, join, kindOf, movedPath, nameOf, type Node, parentOf, visible } from "./files";
import { plural } from "./format";

export type Listing = Awaited<ReturnType<typeof api.files>>;

interface Props {
  id: string;
  /** Archivo principal: no se mueve ni se elimina. */
  main: string;
  chosen: string;
  files: Listing;
  /** Enseñar la carpeta entera de un `.tex` suelto. */
  all: boolean;
  autosave: boolean;
  onAll(all: boolean): void;
  onChoose(path: string): void;
  /** Antes de mover o eliminar: que lo escrito llegue al documento. */
  onFlush(): Promise<void>;
  /** Ha cambiado la lista; `opened` si también el archivo principal. */
  onChanged(opened?: Opened | null): Promise<void>;
  onNotice(text: string): void;
  onError(error: unknown): void;
}

/** Nombre que se está escribiendo: de algo nuevo en `folder`, o de `path`. */
type Naming = { kind: "file" | "folder"; folder: string } | { kind: "rename"; path: string };

const DRAGGED = "application/x-openleaf-file";
const ICONS = {
  text: <DocumentText16Regular />,
  image: <Image16Regular />,
  pdf: <DocumentPdf16Regular />,
  other: <Document16Regular />,
};

export function FileTree(props: Props) {
  const { id, main, chosen, files, all, autosave, onAll, onChoose, onFlush, onChanged, onNotice, onError } = props;
  const tree = useMemo(() => buildTree(files.files), [files]);
  /** Solo lo que la persona ha plegado o desplegado. */
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const [focused, setFocused] = useState(chosen);
  const [naming, setNaming] = useState<Naming | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; node: Node | null } | null>(null);
  const [removing, setRemoving] = useState<{ node: Node; uses: number } | null>(null);
  /** Carpeta sobre la que se está arrastrando algo. */
  const [target, setTarget] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  /** Carpeta a la que van los archivos que se elijan en el cuadro de Windows. */
  const destination = useRef("");

  // La carpeta entera de alguien puede ser larga: empieza plegada, salvo hasta lo abierto.
  const open = (path: string) => toggled[path] ?? (!all || chosen.startsWith(`${path}/`));
  const rows = visible(tree, open);
  const current = rows.some(({ node }) => node.path === focused) ? focused : (rows[0]?.node.path ?? "");
  const find = (path: string) => rows.find(({ node }) => node.path === path)?.node ?? null;
  const toggle = (path: string, value: boolean) => setToggled((old) => ({ ...old, [path]: value }));
  /** Carpeta donde se crea algo: la marcada, o la de lo marcado. */
  const folderOf = (node: Node | null) => (node ? (node.children ? node.path : parentOf(node.path)) : "");

  useEffect(() => setFocused(chosen), [chosen]);

  const focus = (path: string) => {
    setFocused(path);
    requestAnimationFrame(() =>
      list.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`)?.focus(),
    );
  };

  const attempt = async (action: () => Promise<void>) => {
    try {
      await action();
    } catch (e) {
      onError(e);
    }
  };

  const start = (kind: "file" | "folder", node: Node | null) => {
    const folder = folderOf(node);
    if (folder) toggle(folder, true);
    setNaming({ kind, folder });
  };

  const move = (from: string, to: string) =>
    attempt(async () => {
      if (from === to) return;
      await onFlush();
      const { links, opened } = await api.moveEntry(id, from, to, autosave);
      if (parentOf(to)) toggle(parentOf(to), true);
      onChoose(movedPath(chosen, from, to));
      await onChanged(opened);
      focus(to);
      if (links) onNotice(`${plural(links, "referencia corregida", "referencias corregidas")} en el LaTeX.`);
    });

  const named = (text: string) => {
    const now = naming;
    setNaming(null);
    const name = text.trim();
    if (!now || !name) return;
    if (now.kind === "rename") return void move(now.path, join(parentOf(now.path), name));
    void attempt(async () => {
      // Sin extensión no se sabría qué es: se supone LaTeX.
      const path = join(now.folder, now.kind === "file" && !name.includes(".") ? `${name}.tex` : name);
      await api.createEntry(id, path, now.kind === "folder");
      // El documento aún no lo usa: en un .tex suelto solo se ve enseñando la carpeta entera.
      if (files.loose && !all) onAll(true);
      else await onChanged();
      if (now.kind === "file") onChoose(path);
      focus(path);
    });
  };

  const remove = (node: Node) => {
    if (node.path === main) return;
    void attempt(async () => {
      await onFlush();
      setRemoving({ node, uses: await api.fileUses(id, node.path) });
    });
  };

  const add = (picked: File[], folder: string) =>
    attempt(async () => {
      if (!picked.length) return;
      for (const file of picked) await api.addFile(id, file, folder);
      if (folder) toggle(folder, true);
      if (files.loose && !all) onAll(true);
      else await onChanged();
    });

  const dropping = (folder: string) => ({
    onDragOver: (event: DragEvent) => {
      const inside = event.dataTransfer.types.includes(DRAGGED);
      if (!inside && !event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = inside ? "move" : "copy";
      setTarget(folder);
    },
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      event.stopPropagation();
      setTarget(null);
      const from = event.dataTransfer.getData(DRAGGED);
      if (from) return void move(from, join(folder, nameOf(from)));
      // Hay que preguntarlo ya: al acabar el evento se pierde.
      const entries = [...event.dataTransfer.items].map((item) => item.webkitGetAsEntry());
      const dropped = [...event.dataTransfer.files].filter((_, i) => !entries[i]?.isDirectory);
      if (entries.some((entry) => entry?.isDirectory)) {
        onNotice("Las carpetas no se pueden soltar aquí: suelta los archivos.");
      }
      void add(dropped, folder);
    },
  });

  const onKeyDown = (event: KeyboardEvent) => {
    const at = rows.findIndex(({ node }) => node.path === current);
    const node = rows[at]?.node;
    if (!node || naming) return;
    const actions: Record<string, () => void> = {
      ArrowDown: () => rows[at + 1] && focus(rows[at + 1].node.path),
      ArrowUp: () => rows[at - 1] && focus(rows[at - 1].node.path),
      Home: () => focus(rows[0].node.path),
      End: () => focus(rows[rows.length - 1].node.path),
      ArrowRight: () => {
        if (!node.children) return;
        if (!open(node.path)) toggle(node.path, true);
        else if (node.children.length) focus(node.children[0].path);
      },
      ArrowLeft: () => {
        if (node.children && open(node.path)) toggle(node.path, false);
        else if (parentOf(node.path)) focus(parentOf(node.path));
      },
      Enter: () => (node.children ? toggle(node.path, !open(node.path)) : onChoose(node.path)),
      F2: () => node.path !== main && setNaming({ kind: "rename", path: node.path }),
      Delete: () => remove(node),
    };
    const action = actions[event.key];
    if (!action || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    event.stopPropagation();
    action();
  };

  const iconOf = (node: Node, expanded: boolean) => {
    if (!node.children) return ICONS[kindOf(node.path, node.text)];
    return expanded ? <FolderOpen16Regular /> : <Folder16Regular />;
  };
  const indent = (level: number) => ({ paddingLeft: 6 + (level - 1) * 14 });
  const input = (level: number, icon: ReactNode, initial: string) => (
    <div className="file-row" style={indent(level)}>
      <span className="twist" />
      {icon}
      <NameInput initial={initial} onDone={named} onCancel={() => setNaming(null)} />
    </div>
  );
  /** Fila de lo que se está creando en esa carpeta. */
  const fresh = (folder: string, level: number) =>
    naming && naming.kind !== "rename" && naming.folder === folder
      ? input(level, naming.kind === "folder" ? <Folder16Regular /> : <DocumentText16Regular />, "")
      : null;

  const anchor = useMemo<PositioningVirtualElement | undefined>(
    () => (menu ? { getBoundingClientRect: () => new DOMRect(menu.x, menu.y, 0, 0) } : undefined),
    [menu],
  );
  const picked = menu?.node ?? null;

  return (
    <nav
      className={`files ${target === "" ? "target" : ""}`}
      aria-label="Archivos del documento"
      onDragLeave={(event) => !event.currentTarget.contains(event.relatedTarget as Element | null) && setTarget(null)}
      onContextMenu={(event) => {
        event.preventDefault();
        setMenu({ x: event.clientX, y: event.clientY, node: null });
      }}
      {...dropping("")}
    >
      <header>
        <strong>Archivos</strong>
        <span className="spacer" />
        <Button
          size="small"
          appearance="subtle"
          icon={<DocumentAdd16Regular />}
          title="Archivo nuevo"
          aria-label="Archivo nuevo"
          onClick={() => start("file", find(current))}
        />
        <Button
          size="small"
          appearance="subtle"
          icon={<FolderAdd16Regular />}
          title="Carpeta nueva"
          aria-label="Carpeta nueva"
          onClick={() => start("folder", find(current))}
        />
        <Button
          size="small"
          appearance="subtle"
          icon={<ArrowUpload16Regular />}
          title="Añadir archivos del equipo. También puedes arrastrarlos aquí"
          aria-label="Añadir archivos"
          onClick={() => {
            destination.current = folderOf(find(current));
            picker.current?.click();
          }}
        />
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          aria-hidden="true"
          onChange={(event) => {
            void add([...(event.target.files ?? [])], destination.current);
            event.target.value = "";
          }}
        />
      </header>
      <div className="file-list" role="tree" aria-label="Archivos" ref={list} onKeyDown={onKeyDown}>
        {fresh("", 1)}
        {rows.map(({ node, level }) => {
          const expanded = !!node.children && open(node.path);
          if (naming?.kind === "rename" && naming.path === node.path) {
            return <div key={node.path}>{input(level, iconOf(node, expanded), node.name)}</div>;
          }
          const marks = [
            "file-row",
            node.path === chosen ? "on" : "",
            node.children && target === node.path ? "target" : "",
            node.path === main ? "main" : "",
          ];
          return (
            <div key={node.path} role="none">
              <div
                role="treeitem"
                aria-level={level}
                aria-selected={node.path === chosen}
                aria-expanded={node.children ? expanded : undefined}
                tabIndex={node.path === current ? 0 : -1}
                data-path={node.path}
                className={marks.filter(Boolean).join(" ")}
                style={indent(level)}
                title={node.path === main ? `${node.path} (archivo principal)` : node.path}
                draggable={node.path !== main}
                onDragStart={(event) => {
                  event.dataTransfer.setData(DRAGGED, node.path);
                  event.dataTransfer.effectAllowed = "move";
                }}
                onClick={() => {
                  setFocused(node.path);
                  if (node.children) toggle(node.path, !expanded);
                  else onChoose(node.path);
                }}
                onContextMenu={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  setFocused(node.path);
                  setMenu({ x: event.clientX, y: event.clientY, node });
                }}
                {...dropping(folderOf(node))}
              >
                <span className="twist">
                  {node.children && (expanded ? <ChevronDown12Regular /> : <ChevronRight12Regular />)}
                </span>
                {iconOf(node, expanded)}
                <span className="name">{node.name}</span>
              </div>
              {expanded && fresh(node.path, level + 1)}
            </div>
          );
        })}
      </div>
      {files.loose && (
        <Button size="small" appearance="subtle" className="files-all" onClick={() => onAll(!all)}>
          {all ? "Ver solo lo que usa el documento" : "Ver toda la carpeta"}
        </Button>
      )}
      {files.partial && <p className="muted files-note">La carpeta es muy grande: no se enseña entera.</p>}

      {menu && (
        <Menu
          open
          hasIcons
          positioning={{ target: anchor, position: "below", align: "start" }}
          onOpenChange={(_, data) => !data.open && setMenu(null)}
        >
          <MenuPopover>
            <MenuList aria-label="Archivo">
              <MenuItem icon={<DocumentAdd16Regular />} onClick={() => start("file", picked)}>
                Archivo nuevo
              </MenuItem>
              <MenuItem icon={<FolderAdd16Regular />} onClick={() => start("folder", picked)}>
                Carpeta nueva
              </MenuItem>
              {picked && <MenuDivider />}
              {picked && (
                <MenuItem
                  icon={<Rename16Regular />}
                  secondaryContent="F2"
                  disabled={picked.path === main}
                  onClick={() => setNaming({ kind: "rename", path: picked.path })}
                >
                  Cambiar nombre
                </MenuItem>
              )}
              {picked && (
                <MenuItem
                  icon={<Delete16Regular />}
                  secondaryContent="Supr"
                  disabled={picked.path === main}
                  onClick={() => remove(picked)}
                >
                  Eliminar
                </MenuItem>
              )}
            </MenuList>
          </MenuPopover>
        </Menu>
      )}
      {removing && (
        <ConfirmDialog
          title={`¿Eliminar «${removing.node.name}»?`}
          text={`${
            removing.uses
              ? `El documento ${removing.node.children ? "usa archivos de esta carpeta" : "lo usa"} (${plural(removing.uses, "vez", "veces")}) y puede dejar de compilar. `
              : ""
          }Irá a la Papelera de reciclaje.`}
          action="Eliminar"
          onClose={() => setRemoving(null)}
          onConfirm={() => {
            const { path } = removing.node;
            setRemoving(null);
            void attempt(async () => {
              await api.deleteEntry(id, path);
              if (chosen === path || chosen.startsWith(`${path}/`)) onChoose(main);
              await onChanged();
            });
          }}
        />
      )}
    </nav>
  );
}

/** Nombre en la propia fila: Intro o salir lo acepta, Escape lo deja como estaba. */
function NameInput({ initial, onDone, onCancel }: { initial: string; onDone(text: string): void; onCancel(): void }) {
  const field = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    // El menú que lo abrió devuelve el foco al cerrarse: se toma después.
    const timer = setTimeout(() => {
      field.current?.focus();
      const dot = initial.lastIndexOf(".");
      field.current?.setSelectionRange(0, dot > 0 ? dot : initial.length);
    }, 60);
    return () => clearTimeout(timer);
  }, []);
  const finish = (accept: boolean) => {
    if (done.current) return;
    done.current = true;
    if (accept) onDone(field.current?.value ?? "");
    else onCancel();
  };
  return (
    <input
      ref={field}
      aria-label="Nombre del archivo"
      defaultValue={initial}
      spellCheck={false}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") finish(true);
        else if (event.key === "Escape") finish(false);
      }}
      onBlur={() => document.hasFocus() && finish(true)}
    />
  );
}
