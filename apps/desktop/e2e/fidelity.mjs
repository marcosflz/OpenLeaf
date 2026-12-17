// Compara la página de edición con el PDF: dónde empieza cada párrafo, en qué hoja y con
// cuántas líneas. Uso: node e2e/fidelity.mjs [texto del nombre]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { launch, sandbox } from "./app.mjs";

const root = resolve(import.meta.dirname, "../../..");
const shots = join(root, "shots/fidelidad");
mkdirSync(shots, { recursive: true });

const WORDS =
  "la energía solar fotovoltaica convierte directamente la radiación en electricidad mediante células semiconductoras cuya eficiencia depende de la temperatura del espectro incidente y de las condiciones de instalación por ello el dimensionamiento correcto exige analizar cuidadosamente el consumo previsto durante todo el año".split(" ");
/** Texto reproducible de `n` palabras. */
const prose = (n, seed = 1) => {
  let state = seed * 7919;
  const words = Array.from({ length: n }, () => {
    state = (state * 48271) % 2147483647;
    return WORDS[state % WORDS.length];
  });
  const text = words.join(" ");
  return `${text[0].toUpperCase()}${text.slice(1)}.`;
};
const spanish = "\\usepackage[T1]{fontenc}\n\\usepackage{lmodern}\n\\usepackage[spanish]{babel}\n";
const sections = (n, sub = "") =>
  Array.from(
    { length: n },
    (_, i) =>
      `\\section{Apartado número ${i + 1}}\n${prose(90, i + 1)}\n\n${prose(140, i + 40)}\n\n${sub}`,
  ).join("\n");

/** Formatos de F2 tal como los escribe la página. */
const formats = (font) =>
  `\\documentclass[12pt,a4paper]{article}\n${spanish}\\usepackage{xcolor}\n\\usepackage[normalem]{ulem}\n${font}\n\\linespread{1.5}\n\\newcommand{\\resaltado}[2]{\\bgroup\\markoverwith{\\textcolor{#1}{\\rule[-0.55ex]{2pt}{2.4ex}}}\\ULon{#2}}\n\\begin{document}\n\\section{Formato}\n${prose(70)} {\\fontsize{14}{16.8}\\selectfont más grande} y \\resaltado{yellow}{marcado} y \\sout{tachado} ${prose(50, 2)}\n\n{\\large ${prose(45, 3)}\\par}\n\n\\section{Otro apartado}\n${prose(120, 4)}\n\n{\\fontsize{9}{10.8}\\selectfont ${prose(50, 5)}\\par}\n\n${prose(60, 6)}\n\\end{document}\n`;

const documents = {
  "formato times": formats("\\renewcommand{\\rmdefault}{ptm}"),
  "formato helvetica": formats("\\usepackage[scaled]{helvet}\\renewcommand{\\familydefault}{\\sfdefault}"),
  articulo: readFileSync(join(root, "assets/templates/article/main.tex"), "utf8"),
  informe: readFileSync(join(root, "assets/templates/report/main.tex"), "utf8"),
  carta: readFileSync(join(root, "assets/templates/letter/main.tex"), "utf8"),
  ...Object.fromEntries(
    ["cv", "thesis", "notes", "invoice"].map((id) => [id, readFileSync(join(root, `assets/templates/${id}/main.tex`), "utf8")]),
  ),
  "varias paginas": `\\documentclass[11pt,a4paper]{article}\n${spanish}\\usepackage{amsmath}\\title{Un título bastante largo que ocupa más de una línea en la portada del artículo}\n\\author{Ana Pérez}\n\\begin{document}\n\\maketitle\n\\begin{abstract}\n${prose(60)}\n\\end{abstract}\n${sections(
    5,
    `\\subsection{Detalle}\n${prose(60, 9)}\n\n\\begin{itemize}\n  \\item ${prose(30, 3)}\n  \\item Corto\n  \\begin{itemize}\n    \\item ${prose(25, 5)}\n  \\end{itemize}\n\\end{itemize}\n${prose(50, 8)}\n\n\\begin{enumerate}\n  \\item Uno\n  \\item Dos\n\\end{enumerate}\n\n\\begin{equation}\n  E = mc^2\n\\end{equation}\n${prose(30, 4)}\n\n\\begin{quote}\n${prose(40, 6)}\n\\end{quote}\n\n\\begin{center}\nTexto centrado\n\\end{center}\n`,
  )}\\end{document}\n`,
  "objetos y notas": `\\documentclass[12pt,a4paper]{article}\n${spanish}\\usepackage[left=4cm,right=2cm,top=2cm,bottom=3cm]{geometry}\n\\begin{document}\n\\tableofcontents\n\n${sections(
    4,
    `Frase con nota\\footnote{Texto de la nota al pie.} y más texto.\n\n\\begin{table}\n\\centering\n\\begin{tabular}{lr}\nUno & 1\\\\\nDos & 2\n\\end{tabular}\n\\caption{Una tabla}\n\\end{table}\n\n${prose(70, 12)}\n\n\\newpage\n`,
  )}\\end{document}\n`,
  formulas: `\\documentclass[11pt,a4paper]{article}\n${spanish}\\begin{document}\n\\section{Método}\n${Array.from(
    { length: 14 },
    (_, i) =>
      `${prose(18, i + 1)} La irradiancia $G(t)$ cumple $a + b = c$ según el método \\textbf{muy conocido} de \\textit{otros autores} y \\texttt{código}. ${prose(40, i + 20)}`,
  ).join("\n\n")}\n\n\\subsection*{Sin número}\n${prose(40, 3)}\n\n\\begin{thebibliography}{9}\n\\bibitem{uno} Autor. \\textit{Obra}. 2020.\n\\end{thebibliography}\n\\end{document}\n`,
  "libro ingles": `\\documentclass[10pt,letterpaper,twoside]{report}\n\\usepackage[T1]{fontenc}\n\\usepackage{lmodern}\n\\setlength{\\parindent}{0pt}\\setlength{\\parskip}{6pt plus 2pt}\n\\begin{document}\n\\chapter{First}\n${sections(3)}\n\\chapter{Second}\n${sections(3)}\\end{document}\n`,
};

/** Líneas del PDF: hoja, texto sin espacios, x e y de la línea base en píxeles CSS. */
async function printed(file) {
  const pdf = await getDocument({ data: new Uint8Array(readFileSync(file)), verbosity: 0 }).promise;
  const lines = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const [, , , height] = page.view;
    const { items } = await page.getTextContent();
    for (const { str, transform } of items) {
      if (!str.trim()) continue;
      const [, , , , x, y] = transform;
      const base = ((height - y) * 96) / 72;
      // Un superíndice queda entre dos trozos de la misma línea.
      const same = lines.slice(-3).find((l) => l.page === n - 1 && Math.abs(l.y - base) < 1.5);
      if (same) same.text += str;
      else lines.push({ page: n - 1, text: str, x: (x * 96) / 72, y: base });
    }
  }
  return lines
    .map((line) => ({ ...line, text: line.text.replace(/[\s-]/g, "") }))
    .filter(({ text }) => !/^(\d+|[▪•·–]|\d+[.)]?)$/.test(text));
}

/** Lo mismo para cada párrafo de la página de edición. */
const shown = (page) =>
  page.evaluate(() => {
    const root = document.querySelector(".page-text");
    const paper = document.querySelector(".page").getBoundingClientRect();
    const backs = [...document.querySelectorAll(".sheet-back")].map((b) => b.getBoundingClientRect());
    const context = document.createElement("canvas").getContext("2d");
    const blocks = root.querySelectorAll("p, h1, h2, h3, .doc-title, .doc-author, .doc-date");
    return [...blocks].flatMap((block) => {
      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
      const lines = [];
      for (let node; (node = walker.nextNode()); ) {
        if (node.parentElement.closest(".katex, .footnote, .replaced, .code-chip")) continue;
        const style = getComputedStyle(node.parentElement);
        context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        const { fontBoundingBoxAscent: up } = context.measureText("x");
        const range = document.createRange();
        for (let i = 0; i < node.length; i++) {
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          const box = range.getClientRects()[0];
          if (!box || !box.width) continue;
          const y = box.top + up;
          const last = lines.at(-1);
          if (last && Math.abs(last.y - y) < 4) last.text += node.data[i];
          else lines.push({ y, x: box.left, text: node.data[i] });
        }
      }
      return lines.length
        ? [
            {
              tag: block.className || block.tagName,
              // Las fórmulas y fechas no se comparan letra a letra.
              partial: block.querySelector(".katex, .footnote, .replaced, .code-chip") !== null,
              lines: lines.map(({ x, y, text }) => {
                const sheet = backs.findLastIndex((back) => back.top <= y);
                return { page: sheet, y: y - backs[sheet].top, x: x - backs[sheet].left, text: text.replace(/[\s-]/g, "") };
              }),
            },
          ]
        : [];
    });
  });

const box = sandbox();
const app = await launch(box);
const { page } = app;
let failed = 0;
/** Espera al PDF y lo compara con la página. */
async function compare(name) {
  await page.getByText("PDF al día").waitFor({ timeout: 90_000 });
  await page.waitForTimeout(700);
  const state = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke("preview_state"));
  const target = join(shots, `${name}.pdf`);
  await page.evaluate(
    ({ id, target }) => window.__TAURI_INTERNALS__.invoke("export_pdf", { id, target }),
    { id: state.id, target },
  );
  const paper = await printed(target);
  const blocks = await shown(page);
  const stats = { bloques: 0, sinPareja: 0, hoja: 0, lineas: 0, cortes: 0, dx: 0, dy: 0 };
  const worst = [];
  let from = 0;
  for (const block of blocks) {
    const start = block.lines[0].text.slice(0, 11);
    // El índice repite los títulos: de los textos iguales cuenta el más cercano.
    const away = ({ page, y }) => Math.abs((page - block.lines[0].page) * 1200 + y - block.lines[0].y);
    const at = paper.reduce(
      (best, line, i) =>
        i >= from && line.text.includes(start) && (best < 0 || away(line) < away(paper[best])) ? i : best,
      -1,
    );
    stats.bloques++;
    if (at < 0) {
      stats.sinPareja++;
      worst.push(`sin pareja: ${start}`);
      continue;
    }
    from = Math.max(from, at - 1);
    const [a, b] = [block.lines[0], paper[at]];
    const exact = b.text.startsWith(start);
    const [dx, dy] = [exact ? a.x - b.x : 0, a.y - b.y];
    const count = block.lines.length;
    const ending = block.lines.at(-1);
    const end = paper[at + count - 1];
    const sameEnd = end && (block.partial || end.text.endsWith(ending.text.slice(-5)) || ending.text.endsWith(end.text.slice(-5)));
    const endOff = sameEnd ? Math.abs(ending.y - end.y) : 99;
    if (a.page !== b.page || (sameEnd && ending.page !== end.page)) stats.hoja++;
    if (!sameEnd || endOff > 3) stats.lineas++;
    const cuts = block.lines.filter((line, i) => i > 0 && !paper[at + i]?.text.includes(line.text.slice(0, 5))).length;
    stats.cortes += cuts > 0 ? 1 : 0;
    stats.dx = Math.max(stats.dx, Math.abs(dx));
    if (a.page === b.page) stats.dy = Math.max(stats.dy, Math.abs(dy));
    if (a.page !== b.page || cuts || !sameEnd || endOff > 3 || Math.abs(dx) > 3 || Math.abs(dy) > 1.5) {
      worst.push(`${block.tag} «${start}» hoja ${a.page}/${b.page} dx ${dx.toFixed(1)} dy ${dy.toFixed(1)} líneas ${count} cortes ${cuts} fin ${endOff.toFixed(1)}`);
    }
  }
  const bad = stats.sinPareja + stats.hoja + stats.lineas + stats.cortes > 0 || stats.dx > 3 || stats.dy > 1.5;
  failed += bad ? 1 : 0;
  console.log(bad ? "DIFIERE" : "ok     ", name, `hojas ${state.pages.length}`, JSON.stringify(stats));
  for (const line of worst.slice(0, 14)) console.log("    ", line);
}

for (const [name, source] of Object.entries(documents)) {
  if (process.argv[2] && !name.includes(process.argv[2])) continue;
  const folder = join(box.documents, name);
  mkdirSync(folder);
  const main = join(folder, "main.tex");
  writeFileSync(main, source);
  await app.open(main);
  await compare(name);
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

// Escribir: las hojas siguientes no se mueven, y al compilar todo vuelve a coincidir.
if (!process.argv[2]) {
  await app.open(join(box.documents, "varias paginas", "main.tex"));
  await page.getByText("PDF al día").waitFor();
  await page.waitForTimeout(700);
  const third = () =>
    page.evaluate(() => {
      const top = document.querySelector(".page").getBoundingClientRect().top;
      return [...document.querySelectorAll(".page-text .l1")][2].getBoundingClientRect().top - top;
    });
  const before = await third();
  const target = page.locator(".page-text > p").nth(1);
  await target.click({ position: { x: 200, y: 60 } });
  let moved = 0;
  const steps = [..."una frase nueva que alarga el párrafo y obliga a cortar otra línea más ", "Enter", "Enter", "Backspace", ..."otro párrafo"];
  for (const step of steps) {
    if (step.length > 1) await page.keyboard.press(step);
    else await page.keyboard.type(step);
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    moved = Math.max(moved, Math.abs((await third()) - before));
  }
  const steady = moved < 40;
  console.log(steady ? "ok     " : "DIFIERE", `escribir mueve la hoja 3 como mucho ${moved.toFixed(1)} px`);
  failed += steady ? 0 : 1;
  await page.screenshot({ path: join(shots, "escribiendo.png") });
  await page.waitForTimeout(1500);
  await compare("varias paginas tras escribir");
  await page.screenshot({ path: join(shots, "tras escribir.png") });
}
if (app.errors.length) console.log("errores:", app.errors.slice(0, 5));
await app.close();
await box.clean();
process.exitCode = failed || app.errors.length ? 1 : 0;
