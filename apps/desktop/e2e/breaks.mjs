// Saltos de página como en un procesador de textos: pulsar Intro muchas veces lleva el texto a
// una hoja nueva, el cursor nunca sale de una hoja y las líneas en blanco llegan al PDF.
import assert from "node:assert/strict";
import { join } from "node:path";
import { launch, sandbox } from "./app.mjs";
import { readZip } from "./zip.mjs";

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
}
const pdf = () => page.getByText("PDF al día").waitFor({ timeout: 60_000 });
/** Hoja que contiene el bloque del cursor, o -1 si cae fuera de todas. */
const caretSheet = () =>
  page.evaluate(() => {
    let node = getSelection().focusNode;
    if (node.nodeType === 3) node = node.parentElement;
    const box = (node.closest(".page-text > *") ?? node).getBoundingClientRect();
    const sheets = [...document.querySelectorAll(".sheet-back")].map((sheet) => sheet.getBoundingClientRect());
    return sheets.findIndex((sheet) => box.top >= sheet.top && box.bottom <= sheet.bottom);
  });

await step("Intro muchas veces pasa a la hoja siguiente sin salirse", async () => {
  await page.locator(".template", { hasText: "Documento en blanco" }).click();
  await page.locator(".page-text").waitFor();
  await page.keyboard.type("Primer párrafo.");
  await pdf();
  const outside = [];
  for (let i = 0; i < 60; i++) {
    await page.keyboard.press("Enter");
    await page.waitForTimeout(40);
    if ((await caretSheet()) < 0) outside.push(i + 1);
  }
  assert.deepEqual(outside, [], "el cursor salió de la hoja");
  assert.equal(await caretSheet(), 1, "el cursor está en la segunda hoja");
  await page.keyboard.type("Texto en la hoja nueva.");
});

await step("LaTeX crea la hoja y deja el texto en ella", async () => {
  await pdf();
  await page.waitForTimeout(800);
  const status = await page.locator(".status-bar").innerText();
  assert.match(status, /2 páginas/);
  assert.equal(await caretSheet(), 1);
});

await step("las líneas en blanco se guardan y vuelven al abrir", async () => {
  await page.keyboard.press("Control+s");
  await page.getByLabel("Nombre").fill("Saltos");
  await page.getByRole("dialog").getByRole("button", { name: "Guardar" }).click();
  await page.locator(".title-bar [role=status]", { hasText: "Guardado" }).waitFor();
  const source = readZip(join(box.documents, "Saltos.leaf"))["main.tex"].toString();
  assert.equal(source.match(/\\mbox\{\}/g)?.length, 59, source);
  await app.open(join(box.documents, "Saltos.leaf"));
  await page.locator(".page-text p", { hasText: "Texto en la hoja nueva." }).waitFor();
  assert.equal(await page.locator(".page-text > p").count(), 61);
  // Y LaTeX lo vuelve a poner en la segunda hoja.
  await pdf();
  await page.waitForSelector("[data-placed]");
  const sheet = await page.locator(".page-text > p").last().evaluate((p) => {
    const box = p.getBoundingClientRect();
    return [...document.querySelectorAll(".sheet-back")].findIndex((s) => {
      const r = s.getBoundingClientRect();
      return box.top >= r.top && box.bottom <= r.bottom;
    });
  });
  assert.equal(sheet, 1);
});

await step("desde una hoja en blanco, sin escribir antes, también", async () => {
  await page.getByRole("menuitem", { name: /^Cerrar documento/ }).click().catch(() => undefined);
  if (!(await page.getByRole("heading", { name: "Nuevo" }).isVisible())) {
    await page.locator(".tab", { hasText: "Archivo" }).click();
    await page.getByRole("menuitem", { name: /^Cerrar documento/ }).click();
  }
  await page.locator(".template", { hasText: "Documento en blanco" }).click();
  await page.locator(".page-text").waitFor();
  await pdf();
  const outside = [];
  for (let i = 0; i < 55; i++) {
    await page.keyboard.press("Enter");
    await page.waitForTimeout(40);
    if ((await caretSheet()) < 0) outside.push(i + 1);
  }
  await page.keyboard.type("dswd");
  assert.deepEqual(outside, [], "el cursor salió de la hoja");
  await pdf();
  await page.waitForTimeout(800);
  assert.match(await page.locator(".status-bar").innerText(), /2 páginas/);
  assert.equal(await caretSheet(), 1);
});

console.log(`errores de la página: ${app.errors.length ? app.errors : "ninguno"}`);
console.log(`${results.filter(Boolean).length}/${results.length} pasos correctos`);
await app.close();
await box.clean();
process.exitCode = results.every(Boolean) && !app.errors.length ? 0 : 1;
