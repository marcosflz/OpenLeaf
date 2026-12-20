// Preferencias de la interfaz. Viven en el perfil de WebView2 para aplicarse antes de pintar.
import { useSyncExternalStore } from "react";

export interface Prefs {
  theme: "system" | "light" | "dark";
  /** En modo oscuro, la página también es oscura (la impresión siempre es blanca). */
  darkPage: boolean;
  autosave: boolean;
  /** Buscar versiones nuevas al abrir. */
  checkUpdates: boolean;
  /** Archivos a la vista en la vista de código. */
  showFiles: boolean;
  /** Quién atiende en el panel del asistente: el de OpenLeaf o un programa (`Program.id`). */
  assistant: string;
  /** Ancho del panel, en píxeles: con un terminal hace falta más. */
  paneWidth: { chat: number; terminal: number };
}

/** Asistente propio, en `Prefs.assistant`. */
export const OPENLEAF = "openleaf";

const KEY = "openleaf.prefs";
const DEFAULTS: Prefs = { theme: "system", darkPage: true, autosave: true, checkUpdates: true, showFiles: true, assistant: OPENLEAF, paneWidth: { chat: 360, terminal: 620 } };

function load(): Prefs {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  } catch {
    return DEFAULTS;
  }
}

let prefs = load();
const listeners = new Set<() => void>();
const system = matchMedia("(prefers-color-scheme: dark)");
system.addEventListener("change", () => listeners.forEach((listener) => listener()));

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function setPrefs(change: Partial<Prefs>): void {
  prefs = { ...prefs, ...change };
  localStorage.setItem(KEY, JSON.stringify(prefs));
  listeners.forEach((listener) => listener());
}

export const getPrefs = () => prefs;
export const usePrefs = () => useSyncExternalStore(subscribe, getPrefs);
export const useDark = () =>
  useSyncExternalStore(
    subscribe,
    () => prefs.theme === "dark" || (prefs.theme === "system" && system.matches),
  );
