// Diferencias por líneas para revisar los cambios del asistente.

export type DiffLine = { kind: "same" | "add" | "remove"; text: string };

/** Diferencia mínima por líneas (LCS sobre el tramo que cambia). */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.replace(/\r\n/g, "\n").split("\n");
  const b = after.replace(/\r\n/g, "\n").split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const x = a.slice(start, a.length - end);
  const y = b.slice(start, b.length - end);
  const lines: DiffLine[] = a.slice(0, start).map((text) => ({ kind: "same", text }));
  if (x.length * y.length > 4_000_000) {
    // Demasiado grande para alinear: se muestra como sustitución.
    lines.push(...x.map((text) => ({ kind: "remove" as const, text })), ...y.map((text) => ({ kind: "add" as const, text })));
  } else {
    const table = Array.from({ length: x.length + 1 }, () => new Uint32Array(y.length + 1));
    for (let i = x.length - 1; i >= 0; i--)
      for (let j = y.length - 1; j >= 0; j--)
        table[i][j] = x[i] === y[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    let i = 0;
    let j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) {
        lines.push({ kind: "same", text: x[i] });
        i++;
        j++;
      } else if (i < x.length && (j === y.length || table[i + 1][j] >= table[i][j + 1])) {
        lines.push({ kind: "remove", text: x[i++] });
      } else {
        lines.push({ kind: "add", text: y[j++] });
      }
    }
  }
  lines.push(...a.slice(a.length - end).map((text) => ({ kind: "same" as const, text })));
  return lines;
}

/** Solo los tramos cambiados con `context` líneas alrededor; `null` separa tramos. */
export function hunks(lines: DiffLine[], context = 2): (DiffLine | null)[] {
  const keep = lines.map(() => false);
  lines.forEach((line, i) => {
    if (line.kind === "same") return;
    for (let k = Math.max(0, i - context); k <= Math.min(lines.length - 1, i + context); k++) keep[k] = true;
  });
  const out: (DiffLine | null)[] = [];
  lines.forEach((line, i) => {
    if (keep[i]) out.push(line);
    else if (out.length && out[out.length - 1] !== null) out.push(null);
  });
  if (out[out.length - 1] === null) out.pop();
  return out;
}
