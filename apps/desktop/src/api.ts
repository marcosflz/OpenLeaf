// Única puerta a Rust: comandos y eventos de `src-tauri/src/main.rs`.
import { invoke } from "@tauri-apps/api/core";
import type { Spot } from "./editor/counterpart";

/** Medidas en puntos TeX (`flow.rs`). */
export interface Metrics {
  width: number;
  height: number;
  indent: number;
  skip: number;
  line: number;
  font: number;
  list: number;
  sublist: number;
  /** Del encabezado al texto, y del texto a la línea del pie. */
  head: number;
  foot: number;
}
export interface Layout {
  chapters: boolean;
  spanish: boolean;
  slides: boolean;
  /** Idioma del documento (`es`, `en`…), si lo dice. */
  language: string | null;
  /** Títulos con el aspecto que les da el propio documento. */
  headings: {
    level: number;
    color: string | null;
    size: string | null;
    bold: boolean;
    italic: boolean;
    uppercase: boolean;
    caps: boolean;
    /** Espacio encima y debajo en puntos, si lo fija el documento. */
    before: number | null;
    after: number | null;
    unnumbered: boolean;
    rule: boolean;
    /** El filete es una línea aparte, con este espacio añadido en puntos. */
    below: number | null;
    align: string | null;
  }[];
  /** Sangría y espacios de las listas, en puntos, si los fija el documento. */
  lists: { left: number | null; em: number | null; item: number | null; top: number | null; marker: string | null; color: string | null } | null;
  /** Letra: `modern`, `sans`, `times`, `helvetica` u `other`; `null` si no se puede cambiar. */
  font: string | null;
  size: number | null;
  spacing: string | null;
  /** Estimación hasta la primera compilación. */
  metrics: Metrics;
  left: number;
  top: number;
}
export interface Area {
  page: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
}
export interface Place {
  kind: "paragraph" | "heading" | "title" | "raw" | "box" | "text_box";
  /** [hoja, línea base] de cada línea impresa. */
  lines: [number, number][];
  /** Palabras por línea y ancho de la última (o de su trozo). */
  words: { count: number; last: number }[];
  indent: number;
  /** Borde izquierdo de la primera línea desde el de la hoja. */
  left: number;
  areas: Area[];
  floating: boolean;
  /** Títulos: de la línea base al filete que llevan en su propia línea; 0 si no hay. */
  rule: number;
}
export interface Flow {
  metrics: Metrics;
  sheets: { left: number; top: number; bottom: number }[];
  places: Place[];
  /** Lo dibujado detrás del texto: bandas de un color (`solid`) e imágenes. */
  backs: (Area & { solid: boolean })[];
}
export interface DocumentInfo {
  id: string;
  name: string;
  path: string | null;
  saved: boolean;
  /** Cerrar ahora perdería algo. */
  unsaved: boolean;
  /** Nombre del archivo principal. */
  main: string;
  recovered: boolean;
  layout: Layout;
}
export interface Opened {
  info: DocumentInfo;
  page: object;
}
export interface Entry {
  id: string;
  name: string;
  path: string | null;
  modified: number;
  favorite: boolean;
  pending: boolean;
}
export interface Template {
  id: string;
  name: string;
  /** Creada con «Guardar como plantilla». */
  own: boolean;
}
/** Las carpetas vacías acaban en `/`. */
export interface FileInfo {
  name: string;
  size: number;
  text: boolean;
}
export interface Problem {
  message: string;
  line: number | null;
  /** Archivo del documento donde está, si no es el principal. */
  file: string | null;
  /** Paquete de LaTeX que falta y se puede descargar. */
  package: string | null;
}
/** Falta de ortografía: posiciones en unidades UTF-16. */
export interface Mistake {
  start: number;
  length: number;
  repeated: boolean;
}
export type PreviewState =
  | { state: "running"; id: string; installing: string | null }
  | {
      state: "ready";
      id: string;
      generation: number;
      pages: [number, number][];
      milliseconds: number;
      flow: Flow | null;
      /** Número de cada etiqueta y de cada cita en el PDF. */
      labels: Record<string, string>;
      citations: Record<string, string>;
      /** Hojas con contenido que no cabe y se pierde: [número, centímetros]. */
      cut: [number | null, number][];
    }
  | { state: "failed"; id: string; problems: Problem[] }
  | { state: "unavailable"; id: string };

export interface AppError {
  kind: "conflict" | "other";
  message: string;
}

export function errorOf(error: unknown): AppError {
  if (error && typeof error === "object" && "message" in error) {
    const kind = "kind" in error && error.kind === "conflict" ? "conflict" : "other";
    return { kind, message: String(error.message) };
  }
  return { kind: "other", message: String(error) };
}

export const api = {
  /** Documento que corresponde a esta ventana, o `null` para la pantalla de inicio. */
  startup: () => invoke<Opened | null>("startup"),
  /** Ventana nueva con un documento o con la pantalla de inicio. */
  openWindow: (path: string | null) => invoke<void>("open_window", { path }),
  saveTemplate: (id: string, name: string) => invoke<void>("save_template", { id, name }),
  removeTemplate: (id: string) => invoke<void>("remove_template", { id }),
  templates: () => invoke<Template[]>("templates"),
  recents: () => invoke<Entry[]>("recents"),
  setFavorite: (id: string, favorite: boolean) => invoke<void>("set_favorite", { id, favorite }),
  removeRecent: (id: string) => invoke<void>("remove_recent", { id }),
  create: (template: string) => invoke<Opened>("new_document", { template }),
  /** `null` si el documento ya estaba abierto en otra ventana. */
  openPath: (path: string) => invoke<Opened | null>("open_path", { path }),
  openRecent: (id: string) => invoke<Opened | null>("open_recent", { id }),
  close: (discard: boolean) => invoke<void>("close_document", { discard }),
  apply: (id: string, page: object, autosave: boolean) =>
    invoke<DocumentInfo>("apply", { id, page, autosave }),
  save: (id: string, force: boolean) => invoke<DocumentInfo>("save", { id, force }),
  saveAs: (id: string, parent: string, name: string) =>
    invoke<DocumentInfo>("save_as", { id, parent, name }),
  reload: (id: string) => invoke<Opened>("reload", { id }),
  /** Texto entero desde la vista de código; devuelve la página que le corresponde. */
  setSource: (id: string, text: string, autosave: boolean) =>
    invoke<Opened>("set_source", { id, text, autosave }),
  source: (id: string) => invoke<string>("source", { id }),
  /** Tramo del código de lo seleccionado en la página. */
  locateCode: (id: string, from: Spot, to: Spot) =>
    invoke<{ from: number; to: number } | null>("locate_code", { id, from, to }),
  /** Sitios de la página de lo seleccionado en el código. */
  locatePage: (id: string, from: number, to: number) =>
    invoke<[Spot, Spot] | null>("locate_page", { id, from, to }),
  /** Página de un texto y su aspecto, sin aplicarlo. */
  pageOf: (text: string) => invoke<{ page: object; layout: Layout }>("page_of", { text }),
  assistantOpen: (id: string) => invoke<Assistant>("assistant_open", { id }),
  assistantPrompt: (id: string, text: string, attachments: string[] = []) =>
    invoke<void>("assistant_prompt", { id, text, attachments }),
  /** Guarda un adjunto para el próximo mensaje; devuelve su nombre en `adjuntos/`. */
  assistantAttach: async (id: string, file: File, name: string) =>
    invoke<string>("assistant_attach", new Uint8Array(await file.arrayBuffer()), {
      headers: { "x-id": encodeURIComponent(id), "x-name": encodeURIComponent(name) },
    }),
  assistantDetach: (id: string, name: string) => invoke<void>("assistant_detach", { id, name }),
  /** Copia al documento los adjuntos que usa la propuesta. */
  assistantAdopt: (id: string) => invoke<string[]>("assistant_adopt", { id }),
  assistantDo: (id: string, action: "abort" | "new" | "settle" | "model" | "allow" | "always" | "deny", value?: string) =>
    invoke<void>("assistant_do", { id, action, value }),
  harnessPrograms: () => invoke<Program[]>("harness_programs"),
  harnessOpen: (id: string, program: string, columns: number, rows: number, restart: boolean) =>
    invoke<Screen>("harness_open", { id, program, columns, rows, restart }),
  harnessWrite: (id: string, program: string, text: string) => invoke<void>("harness_write", { id, program, text }),
  harnessResize: (id: string, program: string, columns: number, rows: number) =>
    invoke<void>("harness_resize", { id, program, columns, rows }),
  harnessClose: (id: string, program: string) => invoke<void>("harness_close", { id, program }),
  openTerminal: (id: string) => invoke<void>("open_terminal", { id }),
  aiProviders: () => invoke<AiProviders>("ai_providers"),
  aiChange: (provider: string, action: "key" | "forget" | "enable" | "disable" | "login" | "logout" | "default", value?: string) =>
    invoke<void>("ai_change", { provider, action, value }),
  importedTheme: () => invoke<"light" | "dark" | "system" | null>("imported_theme"),
  updateCheck: () => invoke<Update | null>("update_check"),
  updateInstall: () => invoke<void>("update_install"),
  updatePage: () => invoke<void>("update_page"),
  previewState: () => invoke<PreviewState | null>("preview_state"),
  /** Archivos del documento. `all`: de un `.tex` suelto, su carpeta entera. */
  files: (id: string, all = false) =>
    invoke<{ files: FileInfo[]; loose: boolean; partial: boolean }>("files", { id, all }),
  createEntry: (id: string, name: string, folder: boolean) => invoke<void>("create_entry", { id, name, folder }),
  /** Mueve o cambia el nombre y corrige el LaTeX que lo cargaba. */
  moveEntry: (id: string, from: string, to: string, autosave: boolean) =>
    invoke<{ links: number; opened: Opened | null }>("move_entry", { id, from, to, autosave }),
  /** A la Papelera. */
  deleteEntry: (id: string, name: string) => invoke<void>("delete_entry", { id, name }),
  /** Guarda lo cambiado en archivos que no son el principal. */
  storeFiles: (id: string, autosave: boolean) => invoke<DocumentInfo>("store_files", { id, autosave }),
  /** Veces que el documento lo carga. */
  fileUses: (id: string, name: string) => invoke<number>("file_uses", { id, name }),
  pdfPages: (id: string, name: string) => invoke<number>("pdf_pages", { id, name }),
  fileText: (id: string, name: string) => invoke<string>("file_text", { id, name }),
  defaultFolder: () => invoke<string>("default_folder"),
  pickDocument: () => invoke<string | null>("pick_document"),
  pickFolder: () => invoke<string | null>("pick_folder"),
  pickExport: (name: string, kind: "pdf" | "zip") =>
    invoke<string | null>("pick_export", { name, kind }),
  exportPdf: (id: string, target: string) => invoke<void>("export_pdf", { id, target }),
  exportZip: (id: string, target: string) => invoke<void>("export_zip", { id, target }),
  reveal: (id: string) => invoke<void>("reveal", { id }),
  /** Vuelve a compilar descargando los paquetes que falten. */
  installPackages: () => invoke<void>("install_packages"),
  /** Faltas de cada texto, o `null` si Windows no corrige ese idioma. */
  spellCheck: (language: string, texts: string[]) =>
    invoke<Mistake[][] | null>("spell_check", { language, texts }),
  spellSuggest: (language: string, word: string) =>
    invoke<string[]>("spell_suggest", { language, word }),
  spellLearn: (word: string) => invoke<void>("spell_learn", { word }),
  /** Guarda en el documento una imagen pegada o soltada; devuelve su ruta relativa. */
  addFile: async (id: string, file: File, folder = "figuras") =>
    invoke<string>("add_file", new Uint8Array(await file.arrayBuffer()), {
      headers: { "x-id": encodeURIComponent(id), "x-folder": encodeURIComponent(folder), "x-name": encodeURIComponent(file.name || "imagen.png") },
    }),
  writeFile: (id: string, name: string, text: string) => invoke<void>("write_file", { id, name, text }),
  placeMaximize: (rect: [number, number, number, number] | null) =>
    invoke<void>("place_maximize", { rect }),
};

/** Dirección de una página del PDF (la sirve `page_response`). */
export const pageUrl = (generation: number, page: number, scale: number) =>
  `http://page.localhost/${generation}/${page}/${scale.toFixed(3)}`;

/** Fondo de una hoja entre dos alturas (puntos TeX): una fila de píxeles para estirar. */
export const bandsUrl = (generation: number, page: number, top: number, bottom: number) =>
  `http://page.localhost/${generation}/${page}/bands/${top.toFixed(1)}/${bottom.toFixed(1)}`;

/** Color de una zona de una hoja (puntos TeX): un píxel para estirar. */
export const colorUrl = (generation: number, { page, left, top, right, bottom }: Area) =>
  `http://page.localhost/${generation}/${page}/color/${[left, top, right, bottom].map((n) => Math.max(0, n).toFixed(1)).join("/")}`;

/** Archivo del documento abierto en esta ventana, como una imagen. */
export const fileUrl = (path: string) => `http://page.localhost/file/${path.split("/").map(encodeURIComponent).join("/")}`;

/** Página de un PDF que acompaña al documento. */
export const pdfUrl = (page: number, path: string) =>
  `http://page.localhost/pdf/${page}/${path.split("/").map(encodeURIComponent).join("/")}`;

export const templateUrl = (id: string) => `http://page.localhost/template/${id}`;

/** Programa que se puede abrir en el panel del asistente (Claude Code, Codex, un terminal…). */
export interface Program {
  id: string;
  name: string;
  installed: boolean;
}

/** Lo que lleva escrito un programa al abrir su terminal. */
export interface Screen {
  /** Acaba de arrancar; si no, la salida es repetida. */
  fresh: boolean;
  running: boolean;
  /** Bytes escritos en total: lo que llegue antes de esta posición ya está en `bytes`. */
  end: number;
  bytes: number[];
}

/** Salida de un programa (evento `terminal`). */
export interface TerminalChunk {
  program: string;
  at: number;
  bytes: number[];
  running: boolean;
}

/** Estado del asistente de IA (evento `assistant`). */
export interface Assistant {
  state: "missing" | "starting" | "ready" | "busy" | "error";
  error: string | null;
  model: string | null;
  models: { id: string; name: string }[];
  messages: { user: boolean; text: string; attachments: string[]; tools: string[]; error: string | null }[];
  permissions: { id: string; permission: string; file: string; detail: string | null }[];
  /** Cambios del agente pendientes de revisar. */
  proposal: { name: string; before: string; after: string }[];
}

export interface AiProvider {
  id: string;
  name: string;
  kind: "api" | "subscription";
  link: "key" | "cli" | "chatgpt";
  needsKey: boolean;
  configured: boolean;
  enabled: boolean;
  credential: string | null;
  models: { id: string; name: string }[];
}

export interface AiProviders {
  available: boolean;
  providers: AiProvider[];
  defaultModel: string | null;
}

export interface Update {
  version: string;
  notes: string;
  page: string;
  installable: boolean;
}
