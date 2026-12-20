// Árbol de archivos del documento a partir de la lista plana de rutas.
import type { FileInfo } from "../api";

export interface Node {
  /** Ruta dentro del documento, con `/` y sin barra final. */
  path: string;
  name: string;
  /** Solo en las carpetas. */
  children: Node[] | null;
  size: number;
  text: boolean;
}

const order = new Intl.Collator("es", { numeric: true, sensitivity: "base" });

export const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
export const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const join = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);

/** Carpetas primero y por nombre, como en el Explorador. Las vacías llegan como `carpeta/`. */
export function buildTree(files: FileInfo[]): Node[] {
  const top: Node[] = [];
  const folders = new Map<string, Node[]>([["", top]]);
  const folder = (path: string): Node[] => {
    const known = folders.get(path);
    if (known) return known;
    const children: Node[] = [];
    folders.set(path, children);
    folder(parentOf(path)).push({ path, name: nameOf(path), children, size: 0, text: false });
    return children;
  };
  for (const file of files) {
    if (file.name.endsWith("/")) folder(file.name.slice(0, -1));
    else {
      folder(parentOf(file.name)).push({
        path: file.name,
        name: nameOf(file.name),
        children: null,
        size: file.size,
        text: file.text,
      });
    }
  }
  for (const nodes of folders.values()) {
    nodes.sort((a, b) => Number(!a.children) - Number(!b.children) || order.compare(a.name, b.name));
  }
  return top;
}

/** Ruta de `path` cuando `from` (él mismo o una carpeta suya) pasa a ser `to`. */
export const movedPath = (path: string, from: string, to: string) =>
  path === from || path.startsWith(`${from}/`) ? to + path.slice(from.length) : path;

/** Filas a la vista, de arriba abajo, con su nivel. */
export function visible(nodes: Node[], open: (path: string) => boolean, level = 1): { node: Node; level: number }[] {
  return nodes.flatMap((node) => [
    { node, level },
    ...(node.children && open(node.path) ? visible(node.children, open, level + 1) : []),
  ]);
}

/** Cómo se enseña un archivo al pulsarlo. */
export function kindOf(path: string, text: boolean): "text" | "image" | "pdf" | "other" {
  if (text) return "text";
  if (/\.(png|jpe?g|gif|webp|svg|bmp)$/i.test(path)) return "image";
  return /\.pdf$/i.test(path) ? "pdf" : "other";
}
