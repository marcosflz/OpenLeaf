// Cambio mínimo que lleva un documento a otro.
import type { Node } from "prosemirror-model";
import type { Transaction } from "prosemirror-state";
import { ReplaceStep } from "prosemirror-transform";

/**
 * Deja el contenido de `tr` igual que el de `next`, tocando solo lo que cambia.
 *
 * `tr.replace` ajusta el trozo a lo que le parece que encaja: si el cambio va de una columna
 * a otra, las funde. Aquí el trozo es exacto, y si no encaja se sustituye todo.
 */
export function replaceContent(tr: Transaction, next: Node): Transaction {
  const { doc } = tr;
  const start = doc.content.findDiffStart(next.content);
  if (start === null) return tr;
  let { a, b } = doc.content.findDiffEnd(next.content)!;
  const overlap = start - Math.min(a, b);
  if (overlap > 0) {
    a += overlap;
    b += overlap;
  }
  const step = new ReplaceStep(start, a, next.slice(start, b));
  const result = step.apply(doc).doc;
  if (result?.content.eq(next.content)) return tr.step(step);
  return tr.replaceWith(0, doc.content.size, next.content);
}
