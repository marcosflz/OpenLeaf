// Ortografía con el corrector de Windows. Se revisa cada párrafo solo cuando cambia su texto.
import type { Node } from "prosemirror-model";
import {
  type EditorState,
  Plugin,
  PluginKey,
  type Transaction,
} from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import type { Mistake } from "../api";
import { schema } from "./schema";

/** Revisa textos; \`null\` si no hay corrector para el idioma. */
export type Checker = (
  language: string,
  texts: string[],
) => Promise<Mistake[][] | null>;

export type SpellingStatus = "off" | "checking" | "ready" | "unsupported";

interface State {
  decorations: DecorationSet;
  /** Se acaba de escribir: la palabra del cursor aún no se marca. */
  typing: boolean;
}

export const spellingKey = new PluginKey<State>("spelling");

/** Texto de un párrafo: una unidad por posición; lo que no es texto cuenta como espacio. */
export function textOf(block: Node): string {
  let text = "";
  block.forEach((child) => {
    if (!child.isText) text += " ".repeat(child.nodeSize);
    // El código y las palabras de otro idioma no se revisan.
    else if (schema.marks.code.isInSet(child.marks))
      text += " ".repeat(child.nodeSize);
    else text += child.text;
  });
  return text;
}

/** Palabra en la posición \`pos\` de un texto, como [inicio, fin). */
export function wordAt(text: string, pos: number): [number, number] {
  const letter = /[\p{L}\p{M}\p{N}'’-]/u;
  let start = pos;
  let end = pos;
  while (start > 0 && letter.test(text[start - 1])) start--;
  while (end < text.length && letter.test(text[end])) end++;
  return [start, end];
}

export interface SpellingOptions {
  check: Checker;
  /** Idioma que se revisa ahora mismo, o \`null\` para no revisar. */
  language(): string | null;
  /** Personas que esperan saber el estado. */
  onStatus(status: SpellingStatus): void;
}

/** Faltas ya conocidas por idioma y texto del párrafo. */
type Cache = Map<string, Mistake[]>;

export class Spelling {
  private cache: Cache = new Map();
  private timer = 0;
  private running = false;
  private again = false;
  private view: EditorView | null = null;
  private status: SpellingStatus = "off";
  /** Palabras omitidas en esta sesión, en minúsculas. */
  private ignored = new Set<string>();
  enabled = true;

  constructor(private readonly options: SpellingOptions) {}

  plugin(): Plugin<State> {
    return new Plugin<State>({
      key: spellingKey,
      state: {
        init: () => ({ decorations: DecorationSet.empty, typing: false }),
        apply: (tr, old) => {
          const meta: DecorationSet | undefined = tr.getMeta(spellingKey);
          if (meta)
            return {
              decorations: meta,
              typing: old.typing && !tr.selectionSet,
            };
          if (tr.docChanged) {
            // Lo que se acaba de cambiar deja de estar marcado hasta que se revise otra vez.
            let decorations = old.decorations.map(tr.mapping, tr.doc);
            const touched: [number, number][] = [];
            tr.mapping.maps.forEach((map, i) => {
              const rest = tr.mapping.slice(i + 1);
              map.forEach((_from, _to, start, end) =>
                touched.push([rest.map(start, -1), rest.map(end, 1)]),
              );
            });
            for (const [from, to] of touched)
              decorations = decorations.remove(decorations.find(from, to));
            return { decorations, typing: typed(tr) };
          }
          return {
            decorations: old.decorations,
            typing: old.typing && !tr.selectionSet,
          };
        },
      },
      // Sin decoraciones en la página: partirían el texto en otros elementos y cambiarían
      // dónde corta las líneas el navegador. Se pintan con la API de resaltados de CSS.
      view: (view) => {
        this.view = view;
        this.schedule(0);
        paint(view, this.visible(view.state));
        return {
          update: (next, previous) => {
            if (next.state.doc !== previous.doc) this.schedule(500);
            paint(next, this.visible(next.state));
          },
          destroy: () => {
            clearTimeout(this.timer);
            this.view = null;
            paint(null, DecorationSet.empty);
          },
        };
      },
    });
  }

  /** Las marcas, menos la de la palabra que se está escribiendo. */
  visible(state: EditorState): DecorationSet {
    const own = spellingKey.getState(state);
    if (!own) return DecorationSet.empty;
    if (!own.typing || !state.selection.empty) return own.decorations;
    const { $head } = state.selection;
    // Solo la palabra que se está escribiendo: tras «palabra.» ya se marca.
    const near = own.decorations
      .find($head.pos, $head.pos, () => true)
      .filter((item) => item.from < $head.pos && item.to >= $head.pos);
    return near.length ? own.decorations.remove(near) : own.decorations;
  }

  /** Vuelve a revisar todo, por ejemplo al cambiar de idioma o al añadir una palabra. */
  refresh(forget = false): void {
    if (forget) this.cache.clear();
    this.schedule(0);
  }

  /** Deja de marcar una palabra hasta cerrar el documento. */
  ignore(word: string): void {
    this.ignored.add(word.toLocaleLowerCase());
    this.schedule(0);
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.schedule(0);
  }

  private setStatus(status: SpellingStatus): void {
    if (status === this.status) return;
    this.status = status;
    this.options.onStatus(status);
  }

  private schedule(delay: number): void {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.run(), delay);
  }

  private async run(): Promise<void> {
    if (this.running) {
      this.again = true;
      return;
    }
    const view = this.view;
    const language = this.options.language();
    if (!view || !this.enabled || !language) {
      view?.dispatch(
        view.state.tr
          .setMeta(spellingKey, DecorationSet.empty)
          .setMeta("addToHistory", false),
      );
      this.setStatus(this.enabled && language === null ? "unsupported" : "off");
      return;
    }
    const doc = view.state.doc;
    const missing = new Set<string>();
    doc.descendants((node) => {
      if (!node.isTextblock) return true;
      const text = textOf(node);
      if (/\p{L}/u.test(text) && !this.cache.has(`${language}\n${text}`))
        missing.add(text);
      return false;
    });
    this.running = true;
    try {
      if (missing.size) {
        this.setStatus("checking");
        const texts = [...missing];
        const found = await this.options.check(language, texts);
        if (found === null) {
          view.dispatch(
            view.state.tr.setMeta(spellingKey, DecorationSet.empty),
          );
          this.setStatus("unsupported");
          return;
        }
        texts.forEach((text, i) =>
          this.cache.set(`${language}\n${text}`, found[i] ?? []),
        );
        // No crecer sin límite en sesiones largas.
        if (this.cache.size > 5000)
          this.cache = new Map([...this.cache].slice(-2500));
      }
      if (this.view !== view || this.options.language() !== language) return;
      view.dispatch(
        view.state.tr
          .setMeta(spellingKey, this.decorate(view.state.doc, language))
          .setMeta("addToHistory", false),
      );
      this.setStatus("ready");
    } catch {
      this.setStatus("unsupported");
    } finally {
      this.running = false;
      if (this.again) {
        this.again = false;
        this.schedule(0);
      }
    }
  }

  private decorate(doc: Node, language: string): DecorationSet {
    const decorations: Decoration[] = [];
    doc.descendants((node, pos) => {
      if (!node.isTextblock) return true;
      const text = textOf(node);
      for (const mistake of this.cache.get(`${language}\n${text}`) ?? []) {
        const word = text.slice(mistake.start, mistake.start + mistake.length);
        if (!mistake.repeated && this.ignored.has(word.toLocaleLowerCase()))
          continue;
        const from = pos + 1 + mistake.start;
        decorations.push(
          Decoration.inline(
            from,
            from + mistake.length,
            { class: mistake.repeated ? "misspelled repeated" : "misspelled" },
            { word, repeated: mistake.repeated },
          ),
        );
      }
      return false;
    });
    return DecorationSet.create(doc, decorations);
  }

  /** Falta en una posición del documento. */
  mistakeAt(
    state: EditorState,
    pos: number,
  ): { from: number; to: number; word: string; repeated: boolean } | null {
    const own = spellingKey.getState(state);
    const [found] =
      own?.decorations.find(
        pos,
        pos,
        (spec) => typeof spec.word === "string",
      ) ?? [];
    if (!found) return null;
    return {
      from: found.from,
      to: found.to,
      word: found.spec.word,
      repeated: found.spec.repeated,
    };
  }

  /** Siguiente falta a partir de \`pos\`, dando la vuelta al final. */
  next(
    state: EditorState,
    pos: number,
  ): { from: number; to: number; word: string; repeated: boolean } | null {
    const own = spellingKey.getState(state);
    const all = own?.decorations.find() ?? [];
    if (!all.length) return null;
    all.sort((a, b) => a.from - b.from);
    const found = all.find((item) => item.from >= pos) ?? all[0];
    return {
      from: found.from,
      to: found.to,
      word: found.spec.word,
      repeated: found.spec.repeated,
    };
  }

  count(state: EditorState): number {
    return spellingKey.getState(state)?.decorations.find().length ?? 0;
  }
}

/** La transacción es escritura del teclado: deja el cursor al final de lo insertado. */
function typed(tr: Transaction): boolean {
  return (
    tr.steps.length > 0 &&
    tr.selection.empty &&
    !tr.getMeta("paste") &&
    !tr.getMeta("uiEvent")
  );
}

/** Subraya las faltas sin tocar la página. Sin la API (pruebas en jsdom), no hace nada. */
function paint(view: EditorView | null, marks: DecorationSet): void {
  const registry = (
    globalThis as { CSS?: { highlights?: Map<string, unknown> } }
  ).CSS?.highlights;
  if (!registry || typeof Highlight === "undefined") return;
  const wrong = new Highlight();
  const repeated = new Highlight();
  if (view) {
    for (const mark of marks.find()) {
      try {
        const start = view.domAtPos(mark.from);
        const end = view.domAtPos(mark.to);
        const range = document.createRange();
        range.setStart(start.node, start.offset);
        range.setEnd(end.node, end.offset);
        (mark.spec.repeated ? repeated : wrong).add(range);
      } catch {
        // Una posición que aún no está en la página se pinta en la próxima actualización.
      }
    }
  }
  registry.set("misspelled", wrong);
  registry.set("repeated", repeated);
}
