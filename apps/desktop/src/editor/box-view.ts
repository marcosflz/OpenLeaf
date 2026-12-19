// Vista de un cuadro de texto: el contenido, los tiradores para moverlo y estirarlo, y su barra.
import type { Node } from "prosemirror-model";
import { NodeSelection, Selection } from "prosemirror-state";
import type { Decoration, EditorView, NodeView } from "prosemirror-view";
import {
  type Box,
  boxArgs,
  boxesOn,
  clamp,
  CM,
  copyTo,
  guess,
  inside,
  MIN_HEIGHT,
  MIN_WIDTH,
  parseBox,
  settle,
  type SheetBox,
  sheetAt,
  sheetsOf,
  snap,
  zoomOf,
} from "./boxes";
import { type Corner, textZone } from "./flow";
import { PX } from "./sizes";

/** Píxeles de pantalla a los que una guía atrae el borde. */
const SNAP = 6;
const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
const COLORS = ["FFFFFF", "F2F2F2", "D9E2F3", "E2EFD9", "FFF2CC", "FBE4D5", "7F7F7F", "2F5496", "C00000", "000000"];

class BoxView implements NodeView {
  readonly dom = document.createElement("div");
  readonly contentDOM = document.createElement("div");
  private readonly paint = document.createElement("div");
  private readonly chrome = document.createElement("div");
  private readonly palette = document.createElement("div");
  private corner: Corner | null = null;
  private frame = 0;

  constructor(
    private node: Node,
    private readonly view: EditorView,
    private readonly getPos: () => number | undefined,
    decorations: readonly Decoration[],
  ) {
    this.dom.className = "text-box";
    this.paint.className = "text-box-paint";
    this.paint.contentEditable = "false";
    this.contentDOM.className = "box text-box-body";
    this.chrome.className = "text-box-chrome";
    this.chrome.contentEditable = "false";
    for (const side of ["n", "e", "s", "w"]) this.grip(`edge ${side}`, "move", "Arrastrar para mover");
    for (const side of HANDLES) this.grip(`handle ${side}`, side, "Arrastrar para cambiar el tamaño");
    this.chrome.append(this.bar());
    this.dom.append(this.paint, this.contentDOM, this.chrome);
    this.show(decorations);
  }

  private grip(className: string, side: string, title: string): void {
    const dom = this.chrome.appendChild(document.createElement("span"));
    dom.className = className;
    dom.title = title;
    dom.addEventListener("pointerdown", (event) => this.drag(event, side));
  }

  private bar(): HTMLElement {
    const bar = document.createElement("div");
    bar.className = "text-box-bar";
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("aria-label", "Cuadro de texto");
    const move = bar.appendChild(document.createElement("span"));
    move.className = "text-box-move";
    move.title = "Arrastrar para mover";
    move.textContent = "⠿";
    move.addEventListener("pointerdown", (event) => this.drag(event, "move"));
    const button = (label: string, run: () => void) => {
      const dom = bar.appendChild(document.createElement("button"));
      dom.type = "button";
      dom.textContent = label;
      dom.addEventListener("click", run);
    };
    button("Relleno", () => this.colors("fill"));
    button("Borde", () => this.colors("border"));
    button("Duplicar", () => {
      const sheet = sheetsOf(this.view)[this.corner?.sheet ?? 0];
      if (sheet) copyTo(this.view, this.node, sheet);
    });
    button("Eliminar", () => this.remove());
    this.palette.className = "text-box-colors";
    this.palette.hidden = true;
    bar.append(this.palette);
    // Pulsar la barra no quita el cursor del cuadro.
    bar.addEventListener("mousedown", (event) => {
      if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
    });
    return bar;
  }

  private colors(part: "fill" | "border"): void {
    const { palette } = this;
    if (!palette.hidden && palette.dataset.part === part) {
      palette.hidden = true;
      return;
    }
    const set = (color: string) => {
      palette.hidden = true;
      const pos = this.getPos();
      if (pos === undefined) return;
      const args = boxArgs({ ...parseBox(this.node.attrs.args), [part]: color });
      this.view.dispatch(this.view.state.tr.setNodeAttribute(pos, "args", args));
      this.view.focus();
    };
    const current = parseBox(this.node.attrs.args)[part];
    const what = part === "fill" ? "relleno" : "borde";
    const choices = ["", ...COLORS].map((color) => {
      const dom = document.createElement("button");
      const label = color ? `Color del ${what}: #${color}` : `Sin ${what}`;
      dom.type = "button";
      dom.title = label;
      dom.setAttribute("aria-label", label);
      dom.className = `color${color ? "" : " none"}${color === current ? " on" : ""}`;
      if (color) dom.style.background = `#${color}`;
      dom.addEventListener("click", () => set(color));
      return dom;
    });
    const other = document.createElement("input");
    other.type = "color";
    other.title = `Otro color del ${what}`;
    other.setAttribute("aria-label", other.title);
    other.value = `#${current || "4472C4"}`;
    other.addEventListener("change", () => set(other.value.slice(1).toUpperCase()));
    palette.replaceChildren(...choices, other);
    palette.dataset.part = part;
    palette.hidden = false;
  }

  private remove(): void {
    const pos = this.getPos();
    if (pos === undefined) return;
    const { tr, schema } = this.view.state;
    const end = pos + this.node.nodeSize;
    if (tr.doc.childCount > 1) tr.delete(pos, end);
    else tr.replaceWith(pos, end, schema.nodes.paragraph.create());
    tr.setSelection(Selection.near(tr.doc.resolve(Math.min(pos, tr.doc.content.size)), -1));
    this.view.dispatch(tr);
    this.view.focus();
  }

  /** Sitio y aspecto según las medidas y la hoja que le dio la última compilación. */
  private show(decorations: readonly Decoration[]): void {
    const given = decorations.find(({ spec }) => spec.corner)?.spec.corner as Corner | undefined;
    if (given) this.corner = given;
    else {
      // Aún sin compilar; al abrir, además, la página se está montando.
      cancelAnimationFrame(this.frame);
      this.frame = requestAnimationFrame(() => {
        const pos = this.view.isDestroyed ? undefined : this.getPos();
        if (pos === undefined) return;
        this.corner = guess(this.view, pos);
        this.lay(parseBox(this.node.attrs.args), this.corner);
      });
    }
    const box = parseBox(this.node.attrs.args);
    this.paint.style.background = box.fill ? `#${box.fill}` : "";
    this.paint.style.border = box.border ? `${0.4 * PX}px solid #${box.border}` : "";
    this.lay(box, this.corner);
  }

  private lay(box: Box, corner: Corner | null): void {
    const { style } = this.dom;
    style.width = `${box.width * CM}px`;
    style.minHeight = `${box.height * CM}px`;
    style.visibility = corner ? "" : "hidden";
    if (!corner) return;
    this.dom.dataset.sheet = String(corner.sheet);
    style.left = `${corner.left + box.x * CM}px`;
    style.top = `${corner.top + box.y * CM}px`;
    // Arriba del todo la barra no cabe encima.
    this.dom.classList.toggle("low-bar", box.y < 1);
  }

  private drag(event: PointerEvent, side: string): void {
    const pos = this.getPos();
    const { view, corner } = this;
    if (event.button !== 0 || pos === undefined || !corner || !view.editable) return;
    event.preventDefault();
    event.stopPropagation();
    const target = event.currentTarget as HTMLElement;
    target.setPointerCapture(event.pointerId);
    if (side === "move") view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
    view.focus();
    const origin = { x: event.clientX, y: event.clientY };
    const zoom = zoomOf(view);
    const sheets = sheetsOf(view);
    const natural = this.dom.offsetHeight / CM;
    const start = parseBox(this.node.attrs.args);
    const asked = start.height;
    if (side !== "move") start.height = natural;
    let box: Box | null = null;
    let sheet = sheets[corner.sheet] ?? sheets[0];
    const guides = view.dom.parentElement!.appendChild(document.createElement("div"));
    guides.className = "box-guides";
    guides.style.left = `${view.dom.offsetLeft}px`;
    guides.style.top = `${view.dom.offsetTop}px`;

    // Márgenes y centro de la hoja, y los bordes de los demás cuadros.
    const known = new Map<number, { x: number[]; y: number[] }>();
    const linesOf = (sheet: SheetBox) => {
      let found = known.get(sheet.sheet);
      if (!found) {
        const zone = textZone(view, sheet.sheet);
        const others = boxesOn(view, sheet.sheet).filter((other) => other.pos !== pos);
        const cm = (value: number, from: number) => (value - from) / CM;
        found = {
          x: [
            cm(0, sheet.left),
            cm(view.dom.offsetWidth, sheet.left),
            sheet.width / CM / 2,
            ...others.flatMap(({ box }) => [box.x, box.x + box.width]),
          ],
          y: [
            cm(zone.top, sheet.top),
            cm(zone.bottom, sheet.top),
            sheet.height / CM / 2,
            ...others.flatMap(({ box }) => [box.y, box.y + box.height]),
          ],
        };
        known.set(sheet.sheet, found);
      }
      return found;
    };

    const onMove = (event: PointerEvent) => {
      const dx = (event.clientX - origin.x) / zoom / CM;
      const dy = (event.clientY - origin.y) / zoom / CM;
      // Con Alt se coloca sin guías, como en Word.
      const reach = event.altKey ? 0 : SNAP / zoom / CM;
      let shownX: number | null = null;
      let shownY: number | null = null;
      if (side === "move") {
        const top = corner.top + (start.y + dy) * CM;
        sheet = sheetAt(sheets, top + (natural * CM) / 2);
        const next = { ...start, x: start.x + dx + (corner.left - sheet.left) / CM, y: (top - sheet.top) / CM };
        const { x, y } = linesOf(sheet);
        const nearX = snap([next.x, next.x + next.width / 2, next.x + next.width], x, reach);
        const nearY = snap([next.y, next.y + natural / 2, next.y + natural], y, reach);
        if (nearX) [next.x, shownX] = [next.x + nearX.shift, nearX.guide];
        if (nearY) [next.y, shownY] = [next.y + nearY.shift, nearY.guide];
        box = { ...inside({ ...next, height: natural }, sheet), height: start.height };
      } else {
        const { x, y } = linesOf(sheet);
        let [left, right, top, bottom] = [start.x, start.x + start.width, start.y, start.y + start.height];
        const pull = (value: number, lines: number[]): [number, number | null] => {
          const near = snap([value], lines, reach);
          return near ? [near.guide, near.guide] : [value, null];
        };
        if (side.includes("w")) [left, shownX] = pull(left + dx, x);
        if (side.includes("e")) [right, shownX] = pull(right + dx, x);
        if (side.includes("n")) [top, shownY] = pull(top + dy, y);
        if (side.includes("s")) [bottom, shownY] = pull(bottom + dy, y);
        if (side.includes("w")) left = clamp(left, 0, right - MIN_WIDTH);
        if (side.includes("e")) right = clamp(right, left + MIN_WIDTH, sheet.width / CM);
        if (side.includes("n")) top = clamp(top, 0, bottom - MIN_HEIGHT);
        if (side.includes("s")) bottom = clamp(bottom, top + MIN_HEIGHT, sheet.height / CM);
        // Cambiar solo el ancho no fija el alto que pide ahora el texto.
        const height = side === "e" || side === "w" ? asked : bottom - top;
        box = { ...start, x: left, y: top, width: right - left, height };
      }
      this.lay(box, sheet);
      guides.replaceChildren();
      const line = (className: string, css: string) => {
        const dom = guides.appendChild(document.createElement("i"));
        dom.className = className;
        dom.style.cssText = css;
      };
      if (shownX !== null) {
        line("x", `left:${sheet.left + shownX * CM}px;top:${sheet.top}px;height:${sheet.height}px`);
      }
      if (shownY !== null) {
        line("y", `left:${sheet.left}px;top:${sheet.top + shownY * CM}px;width:${sheet.width}px`);
      }
    };
    const finish = (keep: boolean) => {
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", onUp);
      target.removeEventListener("pointercancel", onCancel);
      document.removeEventListener("keydown", onKey, true);
      guides.remove();
      this.dom.classList.remove("dragging");
      const now = this.getPos();
      if (keep && box && now !== undefined) settle(view, now, box, corner.sheet, sheet);
      else this.lay(parseBox(this.node.attrs.args), corner);
    };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      finish(false);
    };
    this.dom.classList.add("dragging");
    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", onUp);
    target.addEventListener("pointercancel", onCancel);
    document.addEventListener("keydown", onKey, true);
  }

  update(node: Node, decorations: readonly Decoration[]): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.show(decorations);
    return true;
  }

  selectNode(): void {
    this.dom.classList.add("ProseMirror-selectednode");
  }

  deselectNode(): void {
    this.dom.classList.remove("ProseMirror-selectednode");
    this.palette.hidden = true;
  }

  stopEvent(event: Event): boolean {
    return this.chrome.contains(event.target as globalThis.Node);
  }

  ignoreMutation(mutation: { type: string; target: globalThis.Node }): boolean {
    return mutation.type !== "selection" && !this.contentDOM.contains(mutation.target);
  }

  destroy(): void {
    cancelAnimationFrame(this.frame);
  }
}

export const boxView = (
  node: Node,
  view: EditorView,
  getPos: () => number | undefined,
  decorations: readonly Decoration[],
): NodeView => new BoxView(node, view, getPos, decorations);
