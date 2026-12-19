// Página y código enlazados: un CV como los del asistente se ve editable y con sus colores, lo
// seleccionado en un lado se marca en el otro y «Ver en código» lleva a su sitio.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { launch, sandbox } from "./app.mjs";

const shots = resolve(import.meta.dirname, "../../../shots/link");
mkdirSync(shots, { recursive: true });
const box = sandbox();
const file = join(box.documents, "cv.tex");
const filler = Array.from({ length: 60 }, (_, i) => `Párrafo número ${i + 1} con algo de texto para llenar la hoja.`).join("\n\n");
// La carpeta lleva una «ñ»: TeX no sabe abrir imágenes por esa ruta.
writeFileSync(join(box.documents, "foto.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
// Finales de línea de Windows: el código cuenta uno donde el archivo tiene dos caracteres.
writeFileSync(file, String.raw`\documentclass[10pt,a4paper]{article}
\usepackage[T1]{fontenc}
\usepackage{lmodern}
\usepackage[margin=1cm]{geometry}
\usepackage{xcolor,graphicx}
\usepackage{titlesec}
\definecolor{azul}{HTML}{005A7E}
\definecolor{gris}{HTML}{555555}
\titleformat{\section}{\Large\scshape}{}{0pt}{}
\setlength{\parindent}{0pt}
\AddToHook{shipout/background}{\begin{picture}(0,0)
\put(0,-\paperheight){\color{azul}\rule{0.4\paperwidth}{\paperheight}}
\end{picture}}
\begin{document}
\noindent\begin{minipage}[t]{0.35\textwidth}
\vspace{0pt}
\color{white}
{\fontsize{24}{28}\selectfont\bfseries\scshape Ada\\Lovelace\par}

{\centering\itshape Analista\par}

\begin{center}
\includegraphics[width=2cm]{foto.png}
\end{center}

\section*{Contacto}
Calle de la \textbf{Máquina}, 1
\end{minipage}\hfill\begin{minipage}[t]{0.58\textwidth}
\vspace{0pt}
\color{azul}
{\bfseries\large Notas sobre la máquina analítica\par}
{\small\scshape\color{gris} Universidad \quad 1842 -- 1843\par}
\begin{itemize}
\item Primer programa de la historia.
\end{itemize}
\end{minipage}

\newpage
${filler}

La última frase del documento.
\end{document}
`.replaceAll("\n", "\r\n"));

const app = await launch(box, { file });
const { page } = app;
const results = [];
async function step(name, run) {
  try {
    await run();
    results.push(true);
    console.log("ok   ", name);
  } catch (error) {
    results.push(false);
    console.log("FALLO", name, "\n", String(error.stack ?? error).slice(0, 1200));
  }
  await page.screenshot({ path: join(shots, `${results.length}.png`) });
}
const paper = page.locator(".page-text");
const view = (name) => page.getByRole("group", { name: "Vista" }).getByRole("button", { name, exact: true }).click();
/** Selecciona `text` en la página o en el código, como al arrastrar. */
const select = (root, text) =>
  page.evaluate(([root, text]) => {
    const walker = document.createTreeWalker(document.querySelector(root), NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const at = walker.currentNode.data.indexOf(text);
      if (at < 0) continue;
      const editable = walker.currentNode.parentElement.closest("[contenteditable=true]");
      walker.currentNode.parentElement.scrollIntoView({ block: "center" });
      editable.focus({ preventScroll: true });
      getSelection().setBaseAndExtent(walker.currentNode, at, walker.currentNode, at + text.length);
      return;
    }
    throw new Error(`no está «${text}»`);
  }, [root, text]);
const marked = async (where, text) => {
  const found = page.locator(where);
  await page.waitForFunction(
    ([where, text]) => [...document.querySelectorAll(where)].map((e) => e.textContent).join("") === text,
    [where, text],
    { timeout: 5000 },
  ).catch(async () => assert.fail(`marcado «${(await found.allTextContents()).join("")}», no «${text}»`));
  const visible = await found.first().evaluate((element) => {
    const a = element.getBoundingClientRect();
    const b = element.closest(".scroller, .cm-scroller").getBoundingClientRect();
    return a.top >= b.top - 1 && a.bottom <= b.bottom + 1;
  });
  assert.ok(visible, `«${text}» no está a la vista`);
};
const CODE = ".cm-content .cm-counterpart";
const PAGE = ".page-text .counterpart";

await step("nada del CV se ve como código", async () => {
  await paper.locator("p", { hasText: "Lovelace" }).waitFor();
  await page.getByText("PDF al día").waitFor({ timeout: 120_000 });
  assert.deepEqual(await page.locator(".page-text :is(.code-block, .code-chip):visible").allTextContents(), []);
});

await step("los colores y la letra sueltos valen para su columna", async () => {
  const css = (text, name) =>
    paper.locator("p, h1, h2, h3", { hasText: text }).first().evaluate((e, name) => getComputedStyle(e)[name], name);
  assert.equal(await css("Calle de la", "color"), "rgb(255, 255, 255)");
  assert.equal(await css("Contacto", "color"), "rgb(255, 255, 255)");
  assert.equal(await css("Analista", "textAlign"), "center");
  assert.equal(await css("Analista", "fontStyle"), "italic");
  assert.equal(await css("Primer programa", "color"), "rgb(0, 90, 126)");
  assert.equal(await css("Párrafo número 1 ", "color"), "rgb(17, 17, 17)");
  const name = paper.locator(".caps", { hasText: "Ada" });
  assert.equal(await name.evaluate((e) => getComputedStyle(e).fontVariantCaps), "small-caps");
});

await step("«Ver en código» desde la edición", async () => {
  await select(".page-text", "Máquina");
  const at = await page.evaluate(() => {
    const { left, top, width, height } = getSelection().getRangeAt(0).getBoundingClientRect();
    return { x: left + width / 2, y: top + height / 2 };
  });
  await page.mouse.click(at.x, at.y, { button: "right" });
  await page.getByRole("menuitem", { name: "Cortar" }).waitFor();
  await page.screenshot({ path: join(shots, "menu.png") });
  await page.getByRole("menuitem", { name: "Ver en código" }).click();
  await marked(CODE, "Máquina");
});

await step("lo seleccionado en la página se marca en el código", async () => {
  await select(".page-text", "1842");
  await marked(CODE, "1842");
  await select(".page-text", "última frase");
  await marked(CODE, "última frase");
});

await step("y lo seleccionado en el código, en la página", async () => {
  await select(".cm-content", "del documento");
  await marked(PAGE, "del documento");
  // Lejos: hay que traer la página hasta allí.
  await page.locator(".cm-scroller").evaluate((e) => (e.scrollTop = 0));
  await page.locator(".cm-line", { hasText: "Primer programa" }).waitFor();
  await select(".cm-content", "programa de la historia");
  await marked(PAGE, "programa de la historia");
});

await step("al quitar la selección se quita la marca", async () => {
  await page.keyboard.press("ArrowRight");
  await page.waitForFunction((where) => !document.querySelector(where), PAGE);
  await select(".page-text", "Analista");
  await marked(CODE, "Analista");
  await page.keyboard.press("ArrowRight");
  await page.waitForFunction((where) => !document.querySelector(where), CODE);
});

await step("lo recién escrito también se encuentra", async () => {
  await select(".page-text", "Analista");
  await page.keyboard.type("Programadora jefa");
  await select(".page-text", "jefa");
  await marked(CODE, "jefa");
  await select(".cm-content", "Programadora");
  await marked(PAGE, "Programadora");
});

await step("sin selección, el menú lleva al párrafo del cursor", async () => {
  await view("Edición");
  await page.locator(".cm-editor").waitFor({ state: "detached" });
  const line = paper.locator("p", { hasText: "Calle de la" });
  await line.scrollIntoViewIfNeeded();
  await line.click({ button: "right", position: { x: 30, y: 6 } });
  await page.getByRole("menuitem", { name: "Ver en código" }).click();
  await marked(CODE, "Calle de la \\textbf{Máquina}, 1");
});

assert.deepEqual(app.errors, []);
await app.close();
await box.clean();
console.log(`${results.filter(Boolean).length}/${results.length}`);
process.exit(results.every(Boolean) ? 0 : 1);
