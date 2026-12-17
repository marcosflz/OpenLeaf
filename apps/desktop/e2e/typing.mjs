// Mide la escritura en un documento largo: tiempo de cada tecla hasta el siguiente fotograma.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, sandbox } from "./app.mjs";

const box = sandbox();
const folder = join(box.documents, "Largo");
mkdirSync(folder);
const sentence =
  "La energía solar cubre una parte creciente de la demanda doméstica, y el método de cálculo empleado depende de la irradiancia $G(t)$ y del rendimiento \\textbf{medio} de cada módulo. ";
let body = "";
for (let s = 1; s <= 60; s++) {
  body += `\\section{Apartado número ${s}}\n`;
  for (let p = 0; p < 6; p++) body += `${sentence.repeat(4)}\n\n`;
  body += "\\begin{equation}\nE = \\int_0^T G(t)\\,dt\n\\end{equation}\n\n\\begin{itemize}\n\\item Uno\n\\item Dos\n\\end{itemize}\n\n";
}
writeFileSync(
  join(folder, "main.tex"),
  `\\documentclass[11pt,a4paper]{article}\n\\usepackage[T1]{fontenc}\n\\usepackage{lmodern}\n\\usepackage[spanish,es-noshorthands]{babel}\n\\usepackage[margin=3cm]{geometry}\n\\begin{document}\n${body}\\end{document}\n`,
);

const app = await launch(box);
const { page } = app;
const opening = Date.now();
await app.open(join(folder, "main.tex"));
await page.locator(".page-text h1").first().waitFor();
console.log("abrir:", Date.now() - opening, "ms");
await page.getByText("PDF al día").waitFor({ timeout: 90_000 });
console.log(await page.locator(".status-bar").innerText().then((text) => text.replaceAll("\n", " · ")));
console.log("bloques:", await page.evaluate(() => document.querySelector(".page-text").childElementCount));

await page.evaluate(() => {
  const stats = (window.__stats = { keys: [], gaps: [], long: [] });
  // Tecla → fotograma pintado.
  document.querySelector(".page-text").addEventListener(
    "keydown",
    () => {
      const start = performance.now();
      requestAnimationFrame(() => setTimeout(() => stats.keys.push(performance.now() - start)));
    },
    true,
  );
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) stats.long.push(Math.round(entry.duration));
  }).observe({ type: "longtask" });
  let last = performance.now();
  const tick = (now) => {
    stats.gaps.push(now - last);
    last = now;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});

const report = async (name, text, delay) => {
  await page.evaluate(() => Object.assign(window.__stats, { keys: [], gaps: [], long: [] }));
  await page.keyboard.type(text, { delay });
  await page.waitForTimeout(700);
  const { keys, gaps, long } = await page.evaluate(() => window.__stats);
  const at = (list, q) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * q))]?.toFixed(1);
  const frame = Number(at(gaps, 0.5));
  console.log(
    `${name}: tecla→pintado mediana ${at(keys, 0.5)} ms, p95 ${at(keys, 0.95)} ms, máx ${at(keys, 1)} ms | ` +
      `fotograma ${frame} ms, perdidos ${gaps.filter((gap) => gap > frame * 1.75).length}/${gaps.length}, peor ${at(gaps, 1)} ms | ` +
      `tareas >50 ms: ${long.length ? long.join(", ") : "ninguna"}`,
  );
};
const text = "Escribo una frase larga con acentos y eñes para medir cuánto tarda cada tecla. ".repeat(2);
for (const [name, index] of [["principio", 3], ["mitad", 250], ["final", 500]]) {
  const target = page.locator(".page-text > p").nth(Math.min(index, 350));
  await target.scrollIntoViewIfNeeded();
  await target.click();
  await page.keyboard.press("End");
  // 80 ms entre teclas: unas 150 palabras por minuto, con pausas que disparan el guardado.
  await report(name, text, 80);
}
await page.keyboard.press("Control+End");
for (let i = 0; i < 4; i++) {
  await report(`ráfaga con pausa ${i + 1}`, "pausa y sigo ", 80);
}
await page.getByText("PDF al día").waitFor({ timeout: 90_000 });
console.log(await page.locator(".pdf-status").getAttribute("title"));
console.log("errores:", app.errors.length ? app.errors : "ninguno");
await app.close();
await box.clean();
