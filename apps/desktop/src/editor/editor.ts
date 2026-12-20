// Editor de la página: ProseMirror más el envío periódico de cambios a Rust.
import {
  baseKeymap,
  chainCommands,
  exitCode,
} from "prosemirror-commands";
import { dropCursor } from "prosemirror-dropcursor";
import { gapCursor } from "prosemirror-gapcursor";
import { history, redo, redoDepth, undo, undoDepth } from "prosemirror-history";
import { InputRule, inputRules, textblockTypeInputRule, wrappingInputRule } from "prosemirror-inputrules";
import { keymap } from "prosemirror-keymap";
import { Fragment, type Mark, Node, Slice } from "prosemirror-model";
import { splitListItem } from "prosemirror-schema-list";
import { search } from "prosemirror-search";
import { type Command, EditorState, NodeSelection, Plugin, Selection, TextSelection } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import {
  type Align,
  changeCase,
  commands,
  currentAlign,
  currentList,
  currentSize,
  currentStyle,
  indent,
  type MarkName,
  outdent,
  setAlign,
  setStyle,
  stepSize,
  type Style,
} from "./commands";
import { boxesPlugin } from "./boxes";
import { counterpartPlugin, mark, selected, showMark, type Spot } from "./counterpart";
import { fillsPlugin } from "./fills";
import { looksPlugin } from "./looks";
import { flowPlugin, holdSheets, keepCaretShown, LOOSE, paginate, place, type Sheets } from "./flow";
import {
  describe,
  type Hunk,
  acceptHunk,
  rejectHunk,
  isRewrite,
  type Review,
  reviewOf,
  reviewPlugin,
  showHunk,
  startReview,
  stopReview,
  toggleOld,
} from "./review";
import { cleanHtml, type Lost } from "./paste";
import { rawView } from "./raw";
import { imageAt, imagePlugin } from "./image-bar";
import { swappable, unfloat } from "./objects";
import { replaceContent } from "./replace";
import { schema } from "./schema";
import { type Checker, Spelling, type SpellingStatus } from "./spelling";

const { nodes, marks } = schema;

/** Lo que la cinta necesita saber. Solo se publica cuando cambia. */
export interface Toolbar {
  marks: MarkName[];
  color: string | null;
  highlight: string | null;
  /** Tamaño en puntos, o `null` si la selección mezcla varios. */
  size: number | null;
  style: Style;
  align: Align | undefined;
  list: "bullet" | "ordered" | null;
  undo: boolean;
  redo: boolean;
  selection: boolean;
  /** Ajustes del documento entero (atributos del nodo raíz). */
  settings: DocumentSettings;
  numbered: boolean | null;
  /** Faltas de ortografía marcadas. */
  mistakes: number;
}

/** Ajustes del documento entero; `null` los que fija el propio documento en su código. */
export interface DocumentSettings {
  language: string | null;
  font: string | null;
  size: number | null;
  spacing: string | null;
  /** `a4`, `a5`, `b5`, `letter`, `legal` o `executive`. */
  paper: string | null;
  orientation: "portrait" | "landscape" | null;
  /** Centímetros `arriba,abajo,izquierda,derecha`; vacío si son los de la clase. */
  margins: string | null;
  /** Sangría de primera línea en LaTeX (`0pt`, `1cm`); vacía si es la de la clase. */
  indent: string | null;
  /** Espacio entre párrafos en LaTeX; vacío si es el de la clase. */
  gap: string | null;
  /** Color de los títulos (`2F5496`); vacío si son negros. */
  headings: string | null;
  /** Número de página (`numbers.ts`); `null` en las diapositivas. */
  numbers: string | null;
}

/** Falta de ortografía bajo el ratón o el cursor. */
export interface MistakeMenu {
  x: number;
  y: number;
  from: number;
  to: number;
  word: string;
  repeated: boolean;
}

export interface EditorEvents {
  /** Cambió el contenido (aún sin enviar). */
  onChange(): void;
  onEditLatex(pos: number, latex: string): void;
  /** Cuerpo de letra del documento en puntos. */
  body(): number;
  /** Idioma por defecto si el documento no lo dice. */
  language(): string | null;
  check: Checker;
  onSpellingStatus(status: SpellingStatus): void;
  onMistake(menu: MistakeMenu): void;
  /** Clic derecho sobre la página, fuera de una falta de ortografía. */
  onMenu?(menu: { x: number; y: number }): void;
  /** Cambió lo seleccionado en la página. */
  onSelect?(): void;
  /** Se pegó contenido que la página no puede guardar. */
  onPasteLost(lost: Lost): void;
  /** Imágenes pegadas o soltadas sobre la página, con la posición donde van. */
  onImages?(files: File[], pos: number): void;
  /** Cambiar la imagen de `pos`: por `file` o, sin él, por la que se elija. */
  onChangeImage?(pos: number, latex: string, file?: File): void;
}

/** Lo que va donde está el cursor, también dentro de un cuadro; un salto de página, no. */
const isObject = (latex: string) => /^(\\begin|\\\[|\\includegraphics)/.test(latex.trim());

const isImage = (file: File) => /^image\/(png|jpe?g)$/.test(file.type) || /\.(png|jpe?g|pdf)$/i.test(file.name);

const MARK_NAMES: MarkName[] = ["strong", "em", "underline", "strike", "sub", "sup", "code"];

const lineBreak: Command = chainCommands(exitCode, (state, dispatch) => {
  dispatch?.(state.tr.replaceSelectionWith(nodes.hard_break.create()).scrollIntoView());
  return true;
});

/** Tras un título se sigue escribiendo texto normal; en la portada se pasa a la línea siguiente. */
const enterInTitle: Command = (state, dispatch) => {
  const { $from } = state.selection;
  if ($from.depth < 2 || $from.node(-1).type !== nodes.title_block) return false;
  const last = $from.index(-1) === 2;
  const after = $from.after();
  if (dispatch) {
    const { tr } = state;
    if (last) {
      const end = $from.after(-1);
      if (end === state.doc.content.size) tr.insert(end, nodes.paragraph.create());
      tr.setSelection(NodeSelection.near(tr.doc.resolve(end), 1));
    } else tr.setSelection(NodeSelection.near(tr.doc.resolve(after), 1));
    dispatch(tr.scrollIntoView());
  }
  return true;
};

function plugins(chapters: boolean, body: () => number, extra: Plugin[]): Plugin[] {
  const heading = (n: 1 | 2 | 3) => setStyle(`heading${n}`, chapters);
  return [
    boxesPlugin(),
    inputRules({
      rules: [
        wrappingInputRule(/^\s*[-*•]\s$/, nodes.bullet_list),
        wrappingInputRule(/^\s*1[.)]\s$/, nodes.ordered_list),
        textblockTypeInputRule(/^(#{1,3})\s$/, nodes.heading, (match) => ({
          level: match[1].length - (chapters ? 1 : 0),
        })),
        // Comillas tipográficas, como la autocorrección de Word.
        new InputRule(/(?:^|[\s([{¿¡—–])(")$/, "“"),
        new InputRule(/"$/, "”"),
        new InputRule(/\.\.\.$/, "…"),
        // Guiones de Word: «--» es la raya corta y un tercero, la larga.
        new InputRule(/–-$/, "—"),
        new InputRule(/(?<![-–—])--$/, "–"),
      ],
    }),
    keymap({
      "Mod-z": undo,
      "Mod-y": redo,
      "Shift-Mod-z": redo,
      "Mod-b": commands.strong,
      "Mod-i": commands.em,
      "Mod-u": commands.underline,
      "Mod-a": commands.selectAll,
      "Mod-Shift->": (state, dispatch) => stepSize(true, body())(state, dispatch),
      "Mod-Shift-<": (state, dispatch) => stepSize(false, body())(state, dispatch),
      "Mod-]": (state, dispatch) => stepSize(true, body())(state, dispatch),
      "Mod-[": (state, dispatch) => stepSize(false, body())(state, dispatch),
      "Shift-F3": (state, dispatch) => {
        const { from, to } = state.selection;
        const text = state.doc.textBetween(from, to);
        const upper = text.toLocaleUpperCase("es");
        return changeCase(
          text === upper ? "lower" : text === text.toLocaleLowerCase("es") ? "title" : "upper",
        )(state, dispatch);
      },
      "Mod-Alt-0": setStyle("normal", chapters),
      "Mod-Alt-1": heading(1),
      "Mod-Alt-2": heading(2),
      "Mod-Alt-3": heading(3),
      "Mod-Shift-l": setAlign("left"),
      "Mod-Shift-e": setAlign("center"),
      "Mod-Shift-r": setAlign("right"),
      "Mod-Shift-j": setAlign(null),
      "Shift-Enter": lineBreak,
      Enter: chainCommands(enterInTitle, splitListItem(nodes.list_item)),
      // Tabulador nunca saca el foco de la página.
      Tab: chainCommands(indent, () => true),
      "Shift-Tab": chainCommands(outdent, () => true),
    }),
    keymap(baseKeymap),
    history(),
    dropCursor({ color: "var(--acc)", width: 2 }),
    gapCursor(),
    search(),
    flowPlugin(isRewrite),
    ...extra,
  ];
}

export class PageEditor {
  readonly view: EditorView;
  private toolbar: Toolbar;
  private key = "";
  private listeners = new Set<() => void>();
  private painter: readonly Mark[] | null = null;
  readonly spelling: Spelling;

  constructor(
    host: HTMLElement,
    page: object,
    private readonly chapters: boolean,
    private readonly events: EditorEvents,
  ) {
    const doc = read(page);
    // Empezar en texto y no seleccionando un índice o una figura.
    const selection = Selection.findFrom(doc.resolve(0), 1, true) ?? undefined;
    this.spelling = new Spelling({
      check: events.check,
      language: () => this.view?.state.doc.attrs.language ?? events.language(),
      onStatus: (status) => events.onSpellingStatus(status),
    });
    const body = () => this.view?.state.doc.attrs.size ?? events.body();
    const state = EditorState.create({
      doc,
      selection,
      plugins: plugins(chapters, body, [
        this.spelling.plugin(),
        fillsPlugin(),
        imagePlugin({
          change: (pos, latex) => events.onChangeImage?.(pos, latex),
          edit: (pos, latex) => events.onEditLatex(pos, latex),
        }),
        looksPlugin(),
        counterpartPlugin(() => events.onSelect?.()),
        reviewPlugin({
          accept: (i) => void this.acceptChange(i),
          reject: (i) => this.rejectChange(i),
          show: (i) => this.showChange(i, false),
        }),
      ]),
    });
    this.view = new EditorView(host, {
      state,
      // El idioma también decide cómo parte palabras el navegador, igual que babel.
      attributes: (current) => ({
        class: isRewrite(current) ? `page-text ${LOOSE}` : "page-text",
        lang: current.doc.attrs.language ?? events.language() ?? "en",
        // La ortografía la revisa Windows con el idioma del documento.
        spellcheck: "false",
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": "Página del documento",
      }),
      nodeViews: { raw_block: rawView, raw_inline: rawView },
      transformPastedHTML: (html) => {
        // Lo copiado de la propia página ya está limpio.
        if (/data-pm-slice/.test(html)) return html;
        const title = this.hasTitle();
        const cleaned = cleanHtml(html, { title });
        if (cleaned.lost.images || cleaned.lost.equations) events.onPasteLost(cleaned.lost);
        return cleaned.html;
      },
      transformPasted: (slice) => this.oneTitle(slice),
      dispatchTransaction: (transaction) => {
        const reviewBefore = reviewOf(this.view.state);
        this.view.updateState(this.view.state.apply(transaction));
        if (reviewOf(this.view.state) !== reviewBefore) this.reviewListeners.forEach((listener) => listener());
        if (transaction.selectionSet || transaction.docChanged) keepCaretShown(this.view);
        if (transaction.docChanged) {
          this.events.onChange();
          this.hold();
        }
        this.publish();
      },
      handlePaste: (view, event) => {
        const images = [...(event.clipboardData?.files ?? [])].filter(isImage);
        if (!images.length || !events.onImages) return false;
        // Con una imagen seleccionada, la pegada ocupa su sitio.
        const image = images.length === 1 ? imageAt(view.state) : null;
        if (image && events.onChangeImage) events.onChangeImage(image.pos, image.latex, images[0]);
        else events.onImages(images, view.state.selection.from);
        return true;
      },
      handleDrop: (view, event) => {
        const images = [...(event.dataTransfer?.files ?? [])].filter(isImage);
        if (!images.length || !events.onImages) return false;
        const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
        events.onImages(images, at?.pos ?? view.state.selection.from);
        return true;
      },
      handleDOMEvents: {
        contextmenu: (view, event) => {
          const found = view.posAtCoords({ left: event.clientX, top: event.clientY });
          const mistake = found && this.spelling.mistakeAt(view.state, found.pos);
          if (!mistake) {
            if (!events.onMenu || reviewOf(view.state)) return false;
            event.preventDefault();
            // Como en Word: fuera de lo seleccionado, el clic derecho mueve el cursor.
            const { from, to } = view.state.selection;
            if (found && (found.pos < from || found.pos > to)) {
              const { doc, tr } = view.state;
              const node = found.inside >= 0 ? doc.nodeAt(found.inside) : null;
              const raw =
                node?.type === nodes.raw_block || (node?.type === nodes.raw_inline && swappable(node.attrs.latex));
              view.dispatch(
                tr.setSelection(raw ? NodeSelection.create(doc, found.inside) : Selection.near(doc.resolve(found.pos))),
              );
            }
            events.onMenu({ x: event.clientX, y: event.clientY });
            return true;
          }
          event.preventDefault();
          events.onMistake({ x: event.clientX, y: event.clientY, ...mistake });
          return true;
        },
        mouseup: () => {
          // La selección se asienta después del evento.
          if (this.painter) setTimeout(() => this.applyPainter());
          return false;
        },
      },
    });
    this.view.dom.addEventListener("edit-latex", (event) => {
      const { pos, latex } = (event as CustomEvent).detail;
      this.events.onEditLatex(pos, latex);
    });
    this.toolbar = this.read();
  }

  private hasTitle(): boolean {
    let found = false;
    this.view.state.doc.forEach((node) => {
      found ||= node.type === nodes.title_block;
    });
    return found;
  }

  /** Solo puede haber una portada: la pegada pasa a ser un título sin número. */
  private oneTitle(slice: Slice): Slice {
    if (!this.hasTitle()) return slice;
    const swap = (fragment: Fragment): Fragment => {
      const out: Node[] = [];
      fragment.forEach((node) => {
        if (node.type === nodes.title_block) {
          const title = node.firstChild!;
          if (title.content.size) out.push(nodes.heading.create({ level: 1, numbered: false }, title.content));
        } else out.push(node.copy(swap(node.content)));
      });
      return Fragment.from(out);
    };
    return new Slice(swap(slice.content), slice.openStart, slice.openEnd);
  }

  /** Lleva a la siguiente falta y la muestra con sus sugerencias (F7). */
  nextMistake(): boolean {
    const { state } = this.view;
    const found = this.spelling.next(state, state.selection.to);
    if (!found) return false;
    const selection = TextSelection.create(state.doc, found.from, found.to);
    this.view.dispatch(state.tr.setSelection(selection).scrollIntoView());
    const box = this.view.coordsAtPos(found.from);
    this.events.onMistake({ x: box.left, y: box.bottom + 4, ...found });
    return true;
  }

  /** Sustituye una falta por una sugerencia, o la borra si es una palabra repetida. */
  correct(from: number, to: number, text: string): void {
    const { state } = this.view;
    const tr = text
      ? state.tr.insertText(text, from, to)
      : state.tr.delete(state.doc.textBetween(from - 1, from) === " " ? from - 1 : from, to);
    this.view.dispatch(tr);
    this.view.focus();
  }
  private holding = 0;

  /** Antes de pintar, mantiene las hojas siguientes en su sitio. */
  private hold(): void {
    if (this.holding) return;
    this.holding = requestAnimationFrame(() => {
      this.holding = 0;
      if (this.view.isDestroyed) return;
      paginate(this.view);
      holdSheets(this.view);
    });
  }

  /** Pulsar en un margen lleva el cursor a la línea de esa altura. */
  focusNear(x: number, y: number): void {
    const { view } = this;
    const box = view.dom.getBoundingClientRect();
    const inside = (value: number, low: number, high: number) =>
      Math.min(Math.max(value, low + 1), high - 1);
    const found = view.posAtCoords({
      left: inside(x, box.left, box.right),
      top: inside(y, box.top, box.bottom),
    });
    if (found) {
      const near = Selection.near(view.state.doc.resolve(found.pos));
      view.dispatch(view.state.tr.setSelection(near));
    }
    view.focus();
  }

  /** Coloca el texto donde lo puso LaTeX. */
  place(sheets: Sheets): boolean {
    return place(this.view, sheets);
  }

  private read(): Toolbar {
    const { state } = this.view;
    const { from, to, empty, $from } = state.selection;
    const active = state.storedMarks ?? $from.marks();
    const on = (name: MarkName) =>
      empty ? !!marks[name].isInSet(active) : state.doc.rangeHasMark(from, to, marks[name]);
    const here = empty ? active : ($from.nodeAfter?.marks ?? active);
    const color = marks.color.isInSet(here);
    const highlight = marks.highlight.isInSet(here);
    const { attrs } = state.doc;
    const body = attrs.size ?? this.events.body();
    const heading = $from.parent.type === nodes.heading ? $from.parent : null;
    return {
      marks: MARK_NAMES.filter(on),
      color: color?.attrs.value ?? null,
      highlight: highlight?.attrs.value ?? null,
      size: currentSize(state, body),
      style: currentStyle(state, this.chapters),
      align: currentAlign(state),
      list: currentList(state),
      undo: undoDepth(state) > 0,
      redo: redoDepth(state) > 0,
      selection: !empty,
      settings: {
        language: attrs.language,
        font: attrs.font,
        size: attrs.size,
        spacing: attrs.spacing,
        paper: attrs.paper,
        orientation: attrs.orientation,
        margins: attrs.margins,
        indent: attrs.indent,
        gap: attrs.gap,
        headings: attrs.headings,
        numbers: attrs.numbers,
      },
      numbered: heading ? heading.attrs.numbered : null,
      mistakes: this.spelling.count(state),
    };
  }

  private publish(): void {
    const next = this.read();
    const key = JSON.stringify(next);
    if (key === this.key) return;
    this.key = key;
    this.toolbar = next;
    this.listeners.forEach((listener) => listener());
  }

  // Par de `useSyncExternalStore`.
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  snapshot = (): Toolbar => this.toolbar;

  run(command: Command): void {
    command(this.view.state, this.view.dispatch, this.view);
    this.view.focus();
  }

  /** Como `run`, sin llevarse el cursor a la página: para paneles en los que se sigue escribiendo. */
  change(command: Command): void {
    command(this.view.state, this.view.dispatch, this.view);
  }

  /** Cuerpo de letra del documento en puntos. */
  body(): number {
    return this.view.state.doc.attrs.size ?? this.events.body();
  }

  json(): object {
    return this.view.state.doc.toJSON();
  }

  words(): number {
    const text = this.view.state.doc.textBetween(0, this.view.state.doc.content.size, " ", " ");
    return text.match(/[\p{L}\p{N}][\p{L}\p{N}'’.,-]*/gu)?.length ?? 0;
  }

  /** Sustituye el contenido entero (al recargar del disco). */
  load(page: object): void {
    this.view.updateState(
      EditorState.create({ doc: read(page), plugins: this.view.state.plugins }),
    );
    this.publish();
  }

  /** Bloque nuevo tras el párrafo de `pos` (o en su lugar si está vacío), con el cursor detrás. */
  insertBlock(latex: string, pos = this.view.state.selection.from): void {
    const { state } = this.view;
    const $pos = state.doc.resolve(Math.min(pos, state.doc.content.size));
    if ($pos.depth > 1 && $pos.node(1).type === nodes.text_box && isObject(latex)) {
      return this.insertInBox(latex, $pos.pos);
    }
    const block = nodes.raw_block.create({ latex });
    const { tr } = state;
    let at: number;
    const top = $pos.depth > 0 ? $pos.node(1) : null;
    if (top && top.type === nodes.paragraph && top.content.size === 0) {
      at = $pos.before(1);
      tr.replaceWith(at, at + top.nodeSize, block);
    } else {
      at = $pos.depth > 0 ? $pos.after(1) : $pos.pos;
      tr.insert(at, block);
    }
    // Siempre queda un párrafo detrás para seguir escribiendo.
    const after = at + block.nodeSize;
    if (tr.doc.nodeAt(after)?.type !== nodes.paragraph) tr.insert(after, nodes.paragraph.create());
    tr.setSelection(TextSelection.create(tr.doc, after + 1));
    this.view.dispatch(tr.scrollIntoView());
    this.view.focus();
  }

  /** Tabla, imagen o ecuación dentro de un cuadro de texto: ahí nada puede flotar. */
  private insertInBox(latex: string, pos: number): void {
    const { tr, doc } = this.view.state;
    const $pos = doc.resolve(pos);
    const still = unfloat(latex);
    const blocks = [nodes.raw_block.create({ latex: still.latex })];
    if (still.caption) blocks.push(nodes.paragraph.create({ align: "center" }, schema.text(still.caption)));
    const empty = $pos.node(2).type === nodes.paragraph && !$pos.node(2).content.size;
    const at = empty ? $pos.before(2) : $pos.after(2);
    tr.replaceWith(at, empty ? $pos.after(2) : at, blocks);
    const after = at + blocks.reduce((sum, block) => sum + block.nodeSize, 0);
    if (!tr.doc.resolve(after).nodeAfter) tr.insert(after, nodes.paragraph.create());
    tr.setSelection(Selection.near(tr.doc.resolve(after)));
    this.view.dispatch(tr);
    this.view.focus();
  }

  /** Bloque al principio, tras la portada y el resumen (índice). */
  insertAtStart(latex: string): void {
    let pos = 0;
    this.view.state.doc.forEach((node, offset) => {
      if (pos === offset && (node.type === nodes.title_block || node.type === nodes.abstract)) pos = offset + node.nodeSize;
    });
    const { tr } = this.view.state;
    tr.insert(pos, nodes.raw_block.create({ latex }));
    this.view.dispatch(tr.scrollIntoView());
  }

  /** Bloque al final del documento (bibliografía). */
  appendBlock(latex: string): void {
    const { tr, doc } = this.view.state;
    tr.insert(doc.content.size, nodes.raw_block.create({ latex }));
    this.view.dispatch(tr.scrollIntoView());
  }

  /** Fragmento protegido en la línea, en el lugar de la selección. */
  insertInline(latex: string): void {
    const { tr } = this.view.state;
    this.view.dispatch(tr.replaceSelectionWith(nodes.raw_inline.create({ latex }), true).scrollIntoView());
    this.view.focus();
  }

  /** LaTeX de todo lo protegido, en orden. */
  rawLatex(): string[] {
    const out: string[] = [];
    this.view.state.doc.descendants((node) => {
      if (node.type === nodes.raw_block || node.type === nodes.raw_inline) out.push(node.attrs.latex);
    });
    return out;
  }

  /** Texto seleccionado, para proponerlo en un enlace. */
  selectedText(): string {
    const { from, to } = this.view.state.selection;
    return this.view.state.doc.textBetween(from, to, " ");
  }

  private reviewListeners = new Set<() => void>();

  /** Avisa cuando empieza, cambia o termina la revisión de una propuesta. */
  onReview(listener: () => void): () => void {
    this.reviewListeners.add(listener);
    return () => this.reviewListeners.delete(listener);
  }

  /** La propuesta rehace partes enteras: se enseña como quedará. */
  rewriting(): boolean {
    return isRewrite(this.view.state);
  }

  reviewing(): Review | null {
    return reviewOf(this.view.state);
  }

  /** Marca en la página los cambios que llevarían a `page`. Devuelve cuántos hay. */
  review(page: object): number {
    const target = read(page);
    this.view.dispatch(startReview(this.view.state.tr, target).setMeta("addToHistory", false));
    const count = this.reviewing()?.hunks.length ?? 0;
    if (count) this.showChange(0);
    else this.endReview();
    return count;
  }

  /** Lleva la página al cambio `index`. */
  showChange(index: number, scroll = true): void {
    const review = this.reviewing();
    if (!review?.hunks.length) return;
    const current = (index + review.hunks.length) % review.hunks.length;
    this.view.dispatch(showHunk(this.view.state.tr, current).setMeta("addToHistory", false));
    // Sus botones siempre tienen sitio, aunque el texto anterior esté plegado.
    if (scroll) this.view.dom.querySelector(`[data-pill="${current}"]`)?.scrollIntoView({ block: "center" });
  }

  /** Lo que hay que hacer antes de aceptar el primero: imágenes y preámbulo que necesite. */
  beforeAccept: (() => Promise<void>) | null = null;

  async acceptChange(index: number): Promise<void> {
    await this.beforeAccept?.();
    const tr = acceptHunk(this.view.state, index);
    if (tr) this.view.dispatch(tr);
    this.afterChange(index);
  }

  rejectChange(index: number): void {
    const tr = rejectHunk(this.view.state, index);
    if (tr) this.view.dispatch(tr);
    this.afterChange(index);
  }

  /** Enseña o pliega el texto anterior de lo que se sustituye. */
  toggleOldText(): void {
    this.view.dispatch(toggleOld(this.view.state));
  }

  /** Cada cambio pendiente, para la lista del panel. */
  changes(): { kind: Hunk["kind"]; before: string; after: string }[] {
    const review = this.reviewing();
    if (!review) return [];
    return review.hunks.map((hunk) => ({ kind: hunk.kind, ...describe(this.view.state.doc, review.target, hunk) }));
  }

  /** Acepta todo lo que queda por decidir. */
  acceptAllChanges(): void {
    const review = this.reviewing();
    if (!review) return;
    const tr = replaceContent(this.view.state.tr, review.target);
    if (tr.docChanged) this.view.dispatch(tr);
    this.endReview();
  }

  endReview(): void {
    if (this.reviewing()) this.view.dispatch(stopReview(this.view.state.tr).setMeta("addToHistory", false));
  }

  private afterChange(index: number): void {
    const review = this.reviewing();
    if (!review) return;
    if (review.hunks.length) return this.showChange(Math.min(index, review.hunks.length - 1));
    // Todo decidido: se vuelve a escribir en la página.
    this.endReview();
    this.view.focus();
  }

  /** Sitios de la página entre los que está lo seleccionado; con `block`, o el párrafo del cursor. */
  selectedSpots(block = false) {
    return selected(this.view.state, block);
  }

  /** Marca lo que está seleccionado en el código y lo lleva a la vista. */
  markCounterpart(found: [Spot, Spot] | null): void {
    if (this.view.isDestroyed) return;
    this.view.dispatch(mark(this.view.state.tr, found));
    if (found) showMark(this.view);
  }

  /** Cambios hechos en el código: solo se sustituye lo distinto y queda en el mismo historial. */
  replaceDocument(page: object): void {
    const next = read(page);
    const { state } = this.view;
    const { tr } = state;
    replaceContent(tr, next);
    for (const [name, value] of Object.entries(next.attrs)) {
      if (state.doc.attrs[name] !== value) tr.setDocAttribute(name, value);
    }
    if (tr.docChanged) this.view.dispatch(tr.setMeta("code", true));
  }

  /** Imagen seleccionada que se puede cambiar por otra. */
  selectedImage() {
    return imageAt(this.view.state);
  }

  /** Selecciona la última imagen puesta con ese archivo: sale su barra. */
  selectImage(path: string): void {
    const { state } = this.view;
    let found = -1;
    state.doc.descendants((node, pos) => {
      if (node.attrs.latex?.includes(`{${path}}`)) found = pos;
    });
    if (found < 0) return;
    this.view.dispatch(state.tr.setSelection(NodeSelection.create(state.doc, found)).scrollIntoView());
  }

  /** Sustituye un fragmento protegido, aunque pase de estar en la línea a ir aparte o al revés. */
  replaceRaw(pos: number, latex: string, inline: boolean): void {
    const node = this.view.state.doc.nodeAt(pos);
    if (!node) return;
    if ((node.type === nodes.raw_inline) === inline) return this.setLatex(pos, latex);
    this.view.dispatch(this.view.state.tr.delete(pos, pos + node.nodeSize));
    if (inline) this.insertInline(latex);
    else this.insertBlock(latex, pos);
  }

  /** Cambia el LaTeX de un fragmento protegido; vacío lo elimina. */
  setLatex(pos: number, latex: string): void {
    const node = this.view.state.doc.nodeAt(pos);
    if (!node?.type.spec.attrs?.latex) return;
    const { tr } = this.view.state;
    const $pos = tr.doc.resolve(pos);
    if ($pos.depth && $pos.node(1).type === nodes.text_box) latex = unfloat(latex, true).latex;
    this.view.dispatch(
      latex.trim() ? tr.setNodeAttribute(pos, "latex", latex) : tr.delete(pos, pos + node.nodeSize),
    );
    this.view.focus();
  }

  /** Copia el formato de la selección; el siguiente arrastre lo aplica. */
  startPainter(): void {
    const { $from, empty } = this.view.state.selection;
    this.painter = empty ? $from.marks() : ($from.nodeAfter?.marks ?? $from.marks());
    this.view.dom.classList.add("painting");
    this.view.focus();
  }

  private applyPainter(): void {
    const painted = this.painter;
    this.painter = null;
    this.view.dom.classList.remove("painting");
    const { from, to, empty } = this.view.state.selection;
    if (!painted || empty) return;
    const { tr } = this.view.state;
    for (const type of Object.values(marks)) tr.removeMark(from, to, type);
    for (const mark of painted) tr.addMark(from, to, mark);
    this.view.dispatch(tr);
  }

  async paste(plain: boolean): Promise<void> {
    const [item] = await navigator.clipboard.read();
    const read = async (type: string) =>
      item?.types.includes(type) ? (await item.getType(type)).text() : "";
    const html = plain ? "" : await read("text/html");
    if (html) this.view.pasteHTML(html);
    else this.view.pasteText(await read("text/plain"));
    this.view.focus();
  }

  destroy(): void {
    cancelAnimationFrame(this.holding);
    this.view.destroy();
  }
}

function read(page: object): Node {
  const doc = Node.fromJSON(schema, page);
  doc.check();
  return doc;
}

