// Imagen seleccionada: su marco, los tiradores para cambiar el tamaño y la barra de acciones.
// Va en una capa encima de la página: dentro la taparían o recortarían las columnas.
import type { Node } from "prosemirror-model";
import { type EditorState, NodeSelection, Plugin, TextSelection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { fileUrl } from "../api";
import { CM, clamp, zoomOf } from "./boxes";
import { alignImage, type ImageAlign, imageWidth, parseFigure, parseFrame, parseImage, sizeImage, swappable } from "./objects";
import { length, PX, shown } from "./sizes";

export interface SelectedImage {
  pos: number;
  node: Node;
  latex: string;
  /** Es el hueco de una foto, aún sin ella. */
  empty: boolean;
}

/** Imagen (o hueco de una foto) seleccionada, si se puede cambiar. */
export function imageAt(state: EditorState): SelectedImage | null {
  const { selection } = state;
  if (!(selection instanceof NodeSelection)) return null;
  const latex = selection.node.attrs.latex;
  if (typeof latex !== "string") return null;
  const empty = !!parseFrame(latex)?.photo;
  return empty || swappable(latex) ? { pos: selection.from, node: selection.node, latex, empty } : null;
}

export interface ImageActions {
  /** Elegir otro archivo para la imagen. */
  change(pos: number, latex: string): void;
  /** Abrir su diálogo (título y ancho). */
  edit(pos: number, latex: string): void;
}

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

const ALIGNS: [ImageAlign, string, string][] = [
  ["left", "Alinear a la izquierda", "M2 3h12M2 6.5h7M2 10h12M2 13.5h7"],
  ["center", "Centrar", "M2 3h12M4.5 6.5h7M2 10h12M4.5 13.5h7"],
  ["right", "Alinear a la derecha", "M2 3h12M7 6.5h7M2 10h12M7 13.5h7"],
];
/** Lado mínimo de una imagen, en centímetros. */
const SMALLEST = 0.5;

class ImageBar {
  private readonly layer = document.createElement("div");
  private readonly frame = document.createElement("div");
  private readonly ghost = document.createElement("img");
  private readonly bar = document.createElement("div");
  private readonly size = document.createElement("span");
  private readonly buttons: Record<string, HTMLButtonElement> = {};
  private readonly watcher = new ResizeObserver(() => this.lay());
  private host: HTMLElement | null = null;
  private current: SelectedImage | null = null;
  private watched: Element | null = null;
  /** Alto entre ancho de cada archivo. */
  private readonly ratios = new Map<string, number>();
  private dragging = false;

  constructor(
    private readonly view: EditorView,
    private readonly actions: ImageActions,
  ) {
    this.layer.className = "image-layer text-box-chrome";
    this.layer.hidden = true;
    this.frame.className = "image-frame";
    this.ghost.alt = "";
    this.ghost.draggable = false;
    this.frame.append(this.ghost);
    for (const side of ["nw", "ne", "se", "sw"]) {
      const handle = this.frame.appendChild(document.createElement("span"));
      handle.className = `handle ${side}`;
      handle.title = "Arrastrar para cambiar el tamaño";
      handle.addEventListener("pointerdown", (event) => this.drag(event, side));
    }
    this.fill();
    this.layer.append(this.frame, this.bar);
    // Pulsar aquí no quita la selección ni llega a los márgenes de la página.
    this.layer.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    this.view.dom.addEventListener("load", this.lay, true);
    this.watcher.observe(view.dom);
    this.update();
  }

  private fill(): void {
    this.bar.className = "text-box-bar image-bar";
    this.bar.setAttribute("role", "toolbar");
    this.bar.setAttribute("aria-label", "Imagen");
    const button = (name: string, label: string, run: (image: SelectedImage) => void, icon?: string) => {
      const dom = this.bar.appendChild(document.createElement("button"));
      dom.type = "button";
      dom.title = label;
      dom.setAttribute("aria-label", label);
      if (icon) {
        dom.innerHTML = `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="${icon}" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>`;
      } else dom.textContent = label;
      dom.addEventListener("click", () => this.current && run(this.current));
      this.buttons[name] = dom;
    };
    button("change", "Cambiar imagen…", ({ pos, latex }) => this.actions.change(pos, latex));
    for (const [align, label, icon] of ALIGNS) button(align, label, () => this.align(align), icon);
    button("smaller", "Más pequeña", () => this.step(-1), "M3 8h10");
    this.size.className = "image-size";
    this.size.title = "Ancho";
    this.bar.append(this.size);
    button("bigger", "Más grande", () => this.step(1), "M3 8h10M8 3v10");
    button("caption", "Título…", ({ pos, latex }) => this.actions.edit(pos, latex));
    button("remove", "Quitar", () => {
      this.view.dispatch(this.view.state.tr.deleteSelection().scrollIntoView());
      this.view.focus();
    });
  }

  update(): void {
    const { view } = this;
    // Al crearse, la página todavía puede no estar en su sitio.
    if (!this.host && view.dom.parentElement) {
      this.host = view.dom.parentElement;
      this.host.append(this.layer);
    }
    this.current = view.editable ? imageAt(view.state) : null;
    const { current } = this;
    this.layer.hidden = !current;
    this.host?.classList.toggle("image-selected", !!current);
    if (!current) {
      if (this.watched) this.watcher.unobserve(this.watched);
      this.watched = null;
      return;
    }
    const dom = view.nodeDOM(current.pos);
    if (dom instanceof Element && dom !== this.watched) {
      if (this.watched) this.watcher.unobserve(this.watched);
      this.watcher.observe(dom);
      this.watched = dom;
    }
    const width = imageWidth(current.latex);
    const aligned = this.aligned();
    const change = current.empty ? "Elegir foto…" : "Cambiar imagen…";
    this.buttons.change.textContent = change;
    this.buttons.change.title = change;
    this.buttons.change.setAttribute("aria-label", change);
    for (const [align] of ALIGNS) {
      this.buttons[align].hidden = aligned === null;
      this.buttons[align].setAttribute("aria-pressed", String(align === aligned));
    }
    for (const name of ["smaller", "bigger"]) this.buttons[name].hidden = !width;
    this.size.hidden = !width;
    if (width) this.size.textContent = width.relative ? `${Math.round(width.value * 100)} %` : `${shown(width.value)} cm`;
    this.buttons.caption.hidden = current.empty || !parseFigure(current.latex);
    this.lay();
  }

  /** Alineación; `null` si no depende de la imagen (va entre texto). */
  private aligned(): ImageAlign | null {
    const { current } = this;
    const image = current && parseImage(current.latex);
    if (!image) return null;
    if (current.node.isBlock) return image.align;
    const { parent } = this.view.state.doc.resolve(current.pos);
    return parent.type.name === "paragraph" && parent.childCount === 1 ? (parent.attrs.align ?? "left") : null;
  }

  private align(align: ImageAlign): void {
    const { current, view } = this;
    if (!current) return;
    if (current.node.isBlock) return this.write(alignImage(current.latex, align));
    const paragraph = view.state.doc.resolve(current.pos).before();
    view.dispatch(view.state.tr.setNodeAttribute(paragraph, "align", align));
    view.focus();
  }

  private write(latex: string): void {
    const { current, view } = this;
    if (current && latex !== current.latex) view.dispatch(view.state.tr.setNodeAttribute(current.pos, "latex", latex));
    view.focus();
  }

  /** Ancho de la columna o del texto donde está, en píxeles. */
  private column(): number {
    const dom = this.view.nodeDOM(this.current!.pos) as HTMLElement;
    const block = this.current!.node.isBlock ? dom : (dom.closest<HTMLElement>("p, h1, h2, h3, .box") ?? this.view.dom);
    return block.offsetWidth;
  }

  private step(way: 1 | -1): void {
    const width = this.current && imageWidth(this.current.latex);
    if (!width) return;
    const step = width.relative ? 0.05 : 0.2;
    // Hasta el siguiente valor redondo.
    this.resize((Math.round(width.value / step) + way) * step);
  }

  private resize(value: number): void {
    const width = this.current && imageWidth(this.current.latex);
    if (!width) return;
    const column = this.column() / CM;
    const [least, most] = width.relative ? [Math.min(1, SMALLEST / column), 1] : [SMALLEST, Math.max(SMALLEST, column)];
    this.write(sizeImage(this.current!.latex, clamp(value, least, most)));
  }

  /** Sitio de la imagen en la página; `null` si no se sabe y se marca todo su bloque. */
  private measure(dom: HTMLElement): Rect | null {
    const base = this.view.dom.getBoundingClientRect();
    const zoom = zoomOf(this.view);
    const local = (box: DOMRect): Rect => ({
      left: (box.left - base.left) / zoom,
      top: (box.top - base.top) / zoom,
      width: box.width / zoom,
      height: box.height / zoom,
    });
    const drawn = dom.querySelector(".real-image img") ?? dom.querySelector(".latex-frame");
    if (drawn) return local(drawn.getBoundingClientRect());
    // Con su aspecto del PDF, el recorte es todo el ancho: la imagen se sitúa por sus medidas.
    const { latex } = this.current!;
    const image = parseImage(latex);
    const width = imageWidth(latex);
    if (!image || !width) return null;
    const ratio = image.round ? 1 : this.ratio(image.path);
    if (!ratio) return null;
    const block = local(dom.getBoundingClientRect());
    const across = image.round ? (length(image.round) ?? 0) * PX : width.relative ? width.value * block.width : width.value * CM;
    const high = across * ratio;
    const left = { left: 0, center: (block.width - across) / 2, right: block.width - across }[image.align];
    const caption = latex.indexOf("\\caption");
    const below = caption >= 0 && caption < latex.indexOf("\\includegraphics");
    return { left: block.left + left, top: block.top + (below ? block.height - high : 0), width: across, height: high };
  }

  private ratio(path: string): number | null {
    const known = this.ratios.get(path);
    if (known !== undefined) return known || null;
    this.ratios.set(path, 0);
    const probe = new Image();
    probe.onload = () => {
      this.ratios.set(path, probe.naturalHeight / probe.naturalWidth);
      this.lay();
    };
    probe.src = fileUrl(path);
    return null;
  }

  private readonly lay = (): void => {
    const { current, view } = this;
    if (!current || this.dragging || view.isDestroyed) return;
    const dom = view.nodeDOM(current.pos);
    if (!(dom instanceof HTMLElement)) return;
    this.layer.style.left = `${view.dom.offsetLeft}px`;
    this.layer.style.top = `${view.dom.offsetTop}px`;
    const found = this.measure(dom);
    const base = view.dom.getBoundingClientRect();
    const zoom = zoomOf(view);
    const whole = dom.getBoundingClientRect();
    const rect = found ?? {
      left: (whole.left - base.left) / zoom,
      top: (whole.top - base.top) / zoom,
      width: whole.width / zoom,
      height: whole.height / zoom,
    };
    this.frame.classList.toggle("fixed", !found || !imageWidth(current.latex));
    this.place(rect);
    // La barra no se sale de la hoja por los lados ni por arriba.
    const sheet = (view.dom.closest(".page") ?? view.dom).getBoundingClientRect();
    const edge = (sheet.left - base.left) / zoom + 4;
    const last = edge + sheet.width / zoom - this.bar.offsetWidth - 8;
    this.bar.style.left = `${clamp(rect.left, edge, Math.max(edge, last))}px`;
    const above = rect.top - this.bar.offsetHeight - 9;
    this.bar.style.top = `${above > (sheet.top - base.top) / zoom + 2 ? above : rect.top + rect.height + 9}px`;
  };

  private place({ left, top, width, height }: Rect): void {
    Object.assign(this.frame.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
  }

  private drag(event: PointerEvent, side: string): void {
    const { current, view } = this;
    const image = current && parseImage(current.latex);
    const size = current && imageWidth(current.latex);
    const rect = current && this.measure(view.nodeDOM(current.pos) as HTMLElement);
    if (event.button !== 0 || !image || !size || !rect || !rect.width) return;
    event.preventDefault();
    event.stopPropagation();
    const target = event.currentTarget as HTMLElement;
    target.setPointerCapture(event.pointerId);
    const origin = event.clientX;
    const zoom = zoomOf(view);
    const align = this.aligned() ?? "left";
    const most = Math.max(rect.width, this.column());
    let width = rect.width;
    this.dragging = true;
    this.layer.classList.add("dragging");
    this.ghost.src = fileUrl(image.path);
    this.ghost.style.borderRadius = image.round ? "50%" : "";
    const onMove = (event: PointerEvent) => {
      const way = side.endsWith("e") ? 1 : -1;
      const moved = ((event.clientX - origin) / zoom) * way * (align === "center" ? 2 : 1);
      width = clamp(rect.width + moved, SMALLEST * CM, most);
      const extra = width - rect.width;
      this.place({
        left: rect.left - { left: 0, center: extra / 2, right: extra }[align],
        top: rect.top,
        width,
        height: rect.height * (width / rect.width),
      });
    };
    const finish = (keep: boolean) => {
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", onUp);
      target.removeEventListener("pointercancel", onCancel);
      document.removeEventListener("keydown", onKey, true);
      this.dragging = false;
      this.layer.classList.remove("dragging");
      if (keep && Math.abs(width - rect.width) > 1) this.resize(size.value * (width / rect.width));
      this.lay();
    };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      finish(false);
    };
    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", onUp);
    target.addEventListener("pointercancel", onCancel);
    document.addEventListener("keydown", onKey, true);
  }

  destroy(): void {
    this.watcher.disconnect();
    this.view.dom.removeEventListener("load", this.lay, true);
    this.host?.classList.remove("image-selected");
    this.layer.remove();
  }
}

export const imagePlugin = (actions: ImageActions): Plugin =>
  new Plugin({
    view: (view) => new ImageBar(view, actions),
    props: {
      // Escribir con una imagen seleccionada la borraría: se escribe detrás.
      handleTextInput(view, _from, _to, text) {
        const image = imageAt(view.state);
        if (!image) return false;
        const { tr, schema } = view.state;
        const after = image.pos + image.node.nodeSize;
        const at = image.node.isBlock ? after + 1 : after;
        if (image.node.isBlock && tr.doc.resolve(after).nodeAfter?.type !== schema.nodes.paragraph) {
          tr.insert(after, schema.nodes.paragraph.create());
        }
        tr.insertText(text, at);
        tr.setSelection(TextSelection.create(tr.doc, at + text.length));
        view.dispatch(tr.scrollIntoView());
        return true;
      },
    },
  });
