// Número de página: se quita, se mueve, se edita y se arrastra, y el PDF dice lo mismo.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { launch, sandbox } from "./app.mjs";

const shots = resolve(import.meta.dirname, "../../../shots/numbers");
mkdirSync(shots, { recursive: true });
const python = resolve(import.meta.dirname, "../../../python/.venv/Scripts/python.exe");
const WORDS = `
import json, sys, pypdfium2
out = []
for page in pypdfium2.PdfDocument(sys.argv[1]):
    text, (width, height), words = page.get_textpage(), page.get_size(), []
    last = None
    for i in range(text.count_chars()):
        c = text.get_text_range(i, 1)
        if not c.strip():
            last = None
            continue
        left, bottom, right, top = text.get_charbox(i)
        if last is None:
            last = dict(text="", left=left, top=height - top, right=right, bottom=height - bottom)
            words.append(last)
        last["text"] += c
        last["right"] = right
    out.append(dict(width=width, words=words))
print(json.dumps(out))
`;
const box = sandbox();
const app = await launch(box);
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

const state = () => app.invoke(page, "preview_state");
const source = async () => app.invoke(page, "source", { id: (await state()).id });
/** Espera al PDF de lo último que se ha cambiado. */
async function compiled() {
  const limit = Date.now() + 90_000;
  // Dos lecturas seguidas: entre guardar y empezar a compilar aún se ve el PDF anterior.
  for (let quiet = 0; quiet < 2; ) {
    assert.ok(Date.now() < limit, "el PDF no termina");
    const shown = await page.evaluate(
      () => document.querySelector(".status-bar").textContent.includes("PDF al día") && !document.querySelector(".number-zone.live, .number-zone.stale"),
    );
    quiet = shown && (await state())?.state === "ready" ? quiet + 1 : 0;
    await new Promise((done) => setTimeout(done, 60));
  }
}
/** Palabras del PDF por hoja, con su sitio en puntos: lo que se imprime de verdad. */
async function printed() {
  await compiled();
  const pdf = join(box.home, "salida.pdf");
  await app.invoke(page, "export_pdf", { id: (await state()).id, target: pdf });
  return JSON.parse(execFileSync(python, ["-c", WORDS, pdf], { encoding: "utf8", env: { ...process.env, PYTHONIOENCODING: "utf-8" } }));
}
const words = ({ words }) => words.map(({ text }) => text).join(" ");
const zone = (sheet, place) => page.locator(`.number-zone[data-sheet="${sheet}"][data-place="${place}"]`);
const here = (sheet = 0) => page.locator(`.number-zone.here[data-sheet="${sheet}"]`);
const menu = async (item) => {
  await page.locator(".tab", { hasText: "Insertar" }).click();
  await page.getByRole("button", { name: "Número de página", exact: true }).click();
  await page.getByRole("menuitem", { name: item }).click();
};
/** La zona que se pulsa está encima del número impreso. */
async function over(sheet, text) {
  const [pdf, rect] = [await printed(), await page.evaluate((sheet) => {
    const zone = document.querySelector(`.number-zone.here[data-sheet="${sheet}"]`).getBoundingClientRect();
    const back = document.querySelectorAll(".sheet-back")[sheet].getBoundingClientRect();
    return { left: zone.left - back.left, top: zone.top - back.top, right: zone.right - back.left, bottom: zone.bottom - back.top, width: back.width };
  }, sheet)];
  const scale = rect.width / pdf[sheet].width;
  const word = pdf[sheet].words.find((word) => word.text === text);
  assert.ok(word, `«${text}» no está en: ${words(pdf[sheet])}`);
  const [x, y] = [((word.left + word.right) / 2) * scale, ((word.top + word.bottom) / 2) * scale];
  assert.ok(x > rect.left && x < rect.right && y > rect.top && y < rect.bottom, JSON.stringify({ x, y, rect }));
  return pdf;
}

await step("quitar los números de página", async () => {
  await page.locator(".template", { hasText: "Documento en blanco" }).click();
  await page.locator(".page-text").waitFor();
  await page.keyboard.type("Uno");
  for (const text of ["Dos", "Tres"]) {
    await page.locator(".tab", { hasText: "Insertar" }).click();
    await page.getByRole("button", { name: "Salto de página" }).click();
    await page.keyboard.type(text);
  }
  const before = await over(1, "2");
  assert.deepEqual(before.map(words), ["Uno 1", "Dos 2", "Tres 3"]);
  await menu("Quitar los números de página");
  assert.deepEqual((await printed()).map(words), ["Uno", "Dos", "Tres"]);
  assert.equal(await here().count(), 0);
});

await step("doble clic en un pie vacío lo pone ahí y abre el panel", async () => {
  await zone(0, "bottom-right").scrollIntoViewIfNeeded();
  await zone(0, "bottom-right").dblclick();
  await page.locator(".number-form").waitFor();
  const pdf = await over(0, "1");
  assert.deepEqual(pdf.map(words), ["Uno 1", "Dos 2", "Tres 3"]);
  await page.screenshot({ path: join(shots, "panel.png") });
});

await step("el panel cambia texto, formato, inicio y primera hoja", async () => {
  const form = page.locator(".number-form");
  await form.getByRole("button", { name: "Página 1 de 5" }).click();
  await here().getByText("Página 1 de 3").waitFor({ timeout: 2000 }); // Se ve antes de compilar.
  assert.equal(words((await over(1, "Página"))[1]), "Dos Página 2 de 3");
  // Escribir en el panel no manda el cursor a la página.
  const text = form.getByRole("textbox", { name: "Texto" });
  await text.fill("");
  await form.getByText(/Falta #/).waitFor();
  await text.pressSequentially("Hoja # (de ##)");
  assert.equal(await text.inputValue(), "Hoja # (de ##)");
  await form.getByRole("combobox", { name: "Formato" }).click();
  await page.getByRole("option", { name: "i, ii, iii…", exact: true }).click();
  await form.getByRole("spinbutton", { name: "Empezar en" }).fill("4");
  await form.getByText("Mostrar en la primera página").click();
  assert.deepEqual((await printed()).map(words), ["Uno", "Dos Hoja v (de 3)", "Tres Hoja vi (de 3)"]);
  await form.getByRole("button", { name: "Listo" }).click();
  await form.waitFor({ state: "detached" });
});

await step("se arrastra del pie al encabezado", async () => {
  await here(1).scrollIntoViewIfNeeded();
  const from = await here(1).boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x, from.y - 40, { steps: 4 });
  await page.locator(".number-ghost", { hasText: "Hoja v (de 3)" }).waitFor();
  // El encabezado de la hoja siguiente también vale: es el mismo en todas.
  const to = await zone(2, "top-left").boundingBox();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 6 });
  assert.equal(await page.locator(".number-zone.over").count(), 3);
  await page.screenshot({ path: join(shots, "arrastre.png") });
  await page.mouse.up();
  const pdf = await over(1, "Hoja");
  assert.equal(words(pdf[1]), "Hoja v (de 3) Dos");
  assert.match(await source(), /\\def\\@oddhead\{\\rlap\{\\numeropagina\}/);
});

await step("Esc cancela el arrastre y un clic abre el panel", async () => {
  const before = await source();
  const from = await here(1).boundingBox();
  await page.mouse.move(from.x + 20, from.y + 10);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width * 1.5, from.y + 12, { steps: 4 });
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.equal(await page.locator(".number-ghost").count(), 0);
  await compiled();
  assert.equal(await source(), before);
  await here(1).click();
  await page.locator(".number-form").waitFor();
  await page.locator(".number-form").getByRole("button", { name: "Quitar" }).click();
  assert.deepEqual((await printed()).map(words), ["Uno", "Dos", "Tres"]);
});

await step("deshacer vuelve hasta el principio sin dejar rastro", async () => {
  const undo = page.getByRole("button", { name: /^Deshacer/ });
  for (let i = 0; i < 40 && !(await undo.isDisabled()); i++) {
    const first = page.locator('.number-zone.here[data-place="bottom-center"][data-sheet="0"]');
    if ((await first.count()) && (await first.textContent()) === "1") break;
    await undo.click();
  }
  await compiled();
  assert.doesNotMatch(await source(), /numeropagina|ps@plain|pagestyle/);
});

const open = async (name, tex) => {
  const path = join(box.documents, name);
  writeFileSync(path, tex);
  await app.open(path);
  await compiled();
};
const add = async (place, text) => {
  await menu(place);
  if (text) {
    await menu(/Texto y formato/);
    await page.locator(".number-form").getByRole("textbox", { name: "Texto" }).fill(text);
    await page.locator(".number-form").getByRole("button", { name: "Listo" }).click();
  }
};

await step("en un CV sin números se pueden poner, aunque la hoja diga «empty»", async () => {
  const tex = "\\documentclass{article}\n\\pagestyle{empty}\n\\begin{document}\n\\thispagestyle{empty}\n\nHola\n\\end{document}\n";
  await open("cv.tex", tex);
  assert.equal(words((await printed())[0]), "Hola");
  await add("Abajo a la izquierda", "Hoja #");
  assert.equal(words((await over(0, "Hoja"))[0]), "Hola Hoja 1");
  await menu("Quitar los números de página");
  await printed();
  assert.equal(await source(), tex);
});

await step("en un libro se conserva el título del capítulo en el encabezado", async () => {
  const body = "\\chapter{Primero}\nUno\n\\newpage\nDos\n\\newpage\nTres";
  await open("libro.tex", `\\documentclass[oneside]{book}\n\\begin{document}\n${body}\n\\end{document}\n`);
  assert.match(words((await printed())[1]), /^CHAPTER 1\. PRIMERO 2 Dos$/);
  await menu("Quitar los números de página");
  assert.match(words((await printed())[1]), /^CHAPTER 1\. PRIMERO Dos$/);
  await add("Abajo en el centro");
  const pdf = await over(1, "2");
  assert.match(words(pdf[1]), /^CHAPTER 1\. PRIMERO Dos 2$/);
  assert.match(words(pdf[0]), /1$/);
});

console.log(`errores de la página: ${app.errors.length ? app.errors.join("\n") : "ninguno"}`);
await app.close();
await box.clean();
console.log(`${results.filter(Boolean).length}/${results.length} pasos correctos`);
process.exitCode = results.every(Boolean) ? 0 : 1;
