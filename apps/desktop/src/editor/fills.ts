// `\hfill` en una línea: el hueco empuja lo que sigue hasta el margen derecho, como en el PDF.
import { Plugin } from "prosemirror-state";

/** Ensancha los huecos de `root` hasta llenar su línea. */
function stretch(root: HTMLElement): void {
  const fills = [...root.querySelectorAll<HTMLElement>(".latex-fill")];
  if (!fills.length) return;
  for (const fill of fills) fill.style.width = "";
  // Lo medido va en píxeles de pantalla y lo escrito en píxeles de la hoja.
  const zoom = root.getBoundingClientRect().width / root.offsetWidth || 1;
  // Primero se mide todo y luego se escribe: una sola recolocación de la página.
  const found = fills.map((fill) => {
    const block = fill.closest<HTMLElement>("p, h1, h2, h3, h4, li");
    if (!block) return null;
    const after = [...block.querySelectorAll("br")].find(
      (br) => fill.compareDocumentPosition(br) & Node.DOCUMENT_POSITION_FOLLOWING,
    );
    const range = document.createRange();
    range.setStartAfter(fill);
    if (after) range.setEndBefore(after);
    else range.setEnd(block, block.childNodes.length);
    const own = fill.getBoundingClientRect();
    const rects = [...range.getClientRects()].filter((rect) => rect.width > 0);
    // Si lo que sigue ya salta de línea, no hay nada que empujar.
    if (rects.some((rect) => rect.top >= own.bottom && rect.left < own.left)) return null;
    const right = block.getBoundingClientRect().right - parseFloat(getComputedStyle(block).paddingRight) * zoom;
    const line = `${fills.filter((other) => block.contains(other)).findIndex((other) => Math.abs(other.getBoundingClientRect().bottom - own.bottom) < 2)}`;
    return { block, line, width: own.width, free: right - Math.max(own.right, ...rects.map((rect) => rect.right)) };
  });
  fills.forEach((fill, i) => {
    const item = found[i];
    if (!item || item.free <= 1) return;
    const shared = found.filter((other) => other?.block === item.block && other.line === item.line).length;
    fill.style.width = `${(item.width + (item.free - 1) / shared) / zoom}px`;
  });
}

export const fillsPlugin = () =>
  new Plugin({
    view(view) {
      let frame = 0;
      const schedule = () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => stretch(view.dom));
      };
      // El zoom, el papel y los márgenes cambian el ancho sin tocar el documento.
      const observer = new ResizeObserver(schedule);
      observer.observe(view.dom);
      void document.fonts?.ready.then(schedule);
      schedule();
      return {
        update: schedule,
        destroy() {
          cancelAnimationFrame(frame);
          observer.disconnect();
        },
      };
    },
  });
