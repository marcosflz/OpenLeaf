// Cuadros de texto: insertar, dibujar, mover, estirar, dar color y repartir la hoja con el
// ratón, y que el PDF los ponga en el mismo sitio.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { launch, sandbox } from "./app.mjs";

const shots = resolve(import.meta.dirname, "../../../shots/boxes");
mkdirSync(shots, { recursive: true });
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
    console.log("FALLO", name, "\n", String(error.stack ?? error).slice(0, 1500));
  }
  await page.screenshot({ path: join(shots, `${results.length}.png`) });
}
const state = () => app.invoke(page, "preview_state");
const source = async () => app.invoke(page, "source", { id: (await state()).id });
/** Espera a que la página esté colocada con el PDF del último cambio. */
async function compiled() {
  await page.waitForTimeout(300);
  await page.getByText("PDF al día").waitFor({ timeout: 60_000 });
  await page.waitForFunction(async () => {
    const ready = await window.__TAURI_INTERNALS__.invoke("preview_state");
    return document.querySelector(`[data-placed="${ready.generation}"]`) !== null;
  });
  await page.waitForTimeout(200);
}
const args = async () =>
  [...(await source()).matchAll(/\\begin\{cuadrotexto\}\(([\d.]+)cm,([\d.]+)cm\)\{([\d.]+)cm\}\{([\d.]+)cm\}(\S*)/g)].map(
    ([, x, y, w, h, colors]) => ({ x: +x, y: +y, w: +w, h: +h, colors }),
  );
const perCm = () => page.locator(".page").evaluate((p) => (96 / 2.54) * (Number(getComputedStyle(p).zoom) || 1));
/** Cuadros en la pantalla, en centímetros desde la esquina de su hoja. */
const shown = () =>
  page.evaluate(() => {
    const cm = (96 / 2.54) * Number(getComputedStyle(document.querySelector(".page")).zoom);
    const sheets = [...document.querySelectorAll(".sheet-back")].map((s) => s.getBoundingClientRect());
    return [...document.querySelectorAll(".page-text > .text-box")].map((dom) => {
      const b = dom.getBoundingClientRect();
      const sheet = Number(dom.dataset.sheet);
      const s = sheets[sheet];
      return { sheet, x: (b.x - s.x) / cm, y: (b.y - s.y) / cm, w: b.width / cm, h: b.height / cm };
    });
  });
/** Sitio de cada cuadro en el PDF, en centímetros. */
const printed = async () =>
  (await state()).flow.places
    .filter((place) => place.kind === "text_box")
    .map(({ areas: [a] }) => a && { sheet: a.page, x: a.left / 28.4528, y: a.top / 28.4528, w: (a.right - a.left) / 28.4528, h: (a.bottom - a.top) / 28.4528 });
const near = (a, b, slack, what) => {
  for (const name of Object.keys(b)) {
    assert.ok(Math.abs(a[name] - b[name]) <= slack, `${what}: ${name} ${a[name]} ≠ ${b[name]}`);
  }
};
/** La página y el PDF coinciden en todos los cuadros. */
async function same() {
  await compiled();
  const [screen, pdf] = [await shown(), await printed()];
  assert.equal(screen.length, pdf.length);
  // El párrafo vacío del final ocupa una línea en la página y ninguna en el PDF.
  const open = await page.evaluate(() =>
    [...document.querySelectorAll(".page-text > .text-box .text-box-body")].map(
      (body) => body.childElementCount > 1 && !body.lastElementChild.textContent,
    ),
  );
  screen.forEach(({ h, ...one }, i) => {
    const { h: height, ...place } = pdf[i];
    near(one, place, 0.08, `cuadro ${i + 1}`);
    near({ h }, { h: height }, open[i] ? 0.55 : 0.08, `cuadro ${i + 1}`);
  });
}
async function drag(from, to, options = {}) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await options.before?.();
  await page.mouse.up();
}
const menu = async (item) => {
  await page.locator(".tab", { hasText: "Insertar" }).click();
  await page.getByRole("button", { name: "Cuadro de texto" }).first().click();
  await page.getByRole("menuitem", { name: item }).click();
};
const boxes = page.locator(".page-text > .text-box");
const rect = (n) => boxes.nth(n).evaluate((dom) => dom.getBoundingClientRect().toJSON());

await step("un cuadro simple se inserta y se escribe en él", async () => {
  await page.locator(".template", { hasText: "Documento en blanco" }).click();
  await page.locator(".page-text").waitFor();
  await page.keyboard.type("Texto de la hoja.");
  await compiled();
  await menu("Cuadro de texto simple");
  await page.keyboard.type("Dentro del cuadro");
  assert.equal(await boxes.count(), 1);
  assert.equal(await boxes.locator("p").innerText(), "Dentro del cuadro");
  await same();
  const text = await source();
  assert.match(text, /Dentro del cuadro\n\\end\{cuadrotexto\}/);
  assert.match(text, /\\NewDocumentEnvironment\{cuadrotexto\}/);
  assert.equal((await shown())[0].sheet, 0);
});

await step("se mueve arrastrando el borde, con guías, y el texto no se entera", async () => {
  const before = await page.locator(".page-text > p").first().boundingBox();
  const cm = await perCm();
  const old = (await args())[0];
  const r = await rect(0);
  await drag({ x: r.x + 60, y: r.y }, { x: r.x + 60 + 2 * cm, y: r.y - 3 * cm });
  await same();
  const now = (await args())[0];
  near(now, { x: old.x + 2, y: old.y - 3, w: old.w, h: old.h }, 0.25, "movido");
  const after = await page.locator(".page-text > p").first().boundingBox();
  near(after, before, 0.6, "párrafo");
  // Cerca del margen izquierdo se pega a él.
  const text = await page.locator(".page-text").boundingBox();
  const at = await rect(0);
  let guides = 0;
  await drag({ x: at.x + 60, y: at.y }, { x: text.x + 60 + 4, y: at.y }, { before: async () => (guides = await page.locator(".box-guides .x").count()) });
  assert.equal(guides, 1);
  assert.ok(Math.abs((await rect(0)).x - text.x) < 1, "pegado al margen");
});

await step("se estira por las esquinas y por los lados", async () => {
  const cm = await perCm();
  const old = (await shown())[0];
  let handle = await boxes.nth(0).locator(".handle.se").boundingBox();
  const centre = (b) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
  let from = centre(handle);
  await drag(from, { x: from.x + 1.5 * cm, y: from.y + 1 * cm });
  await same();
  near((await shown())[0], { x: old.x, y: old.y, w: old.w + 1.5, h: old.h + 1 }, 0.25, "esquina");
  handle = await boxes.nth(0).locator(".handle.w").boundingBox();
  from = centre(handle);
  await drag(from, { x: from.x + 3 * cm, y: from.y });
  await same();
  const now = (await shown())[0];
  near(now, { x: old.x + 3, w: old.w - 1.5 }, 0.3, "lado");
});

await step("relleno, borde, duplicar y deshacer", async () => {
  await boxes.nth(0).locator("p").click();
  const bar = boxes.nth(0).getByRole("toolbar", { name: "Cuadro de texto" });
  await bar.getByRole("button", { name: "Relleno" }).click();
  await bar.getByRole("button", { name: "Color del relleno: #D9E2F3" }).click();
  await bar.getByRole("button", { name: "Borde" }).click();
  await bar.getByRole("button", { name: "Sin borde" }).click();
  await same();
  assert.equal((await args())[0].colors, "[D9E2F3][]");
  assert.match(await source(), /\\usepackage\{xcolor\}/);
  await bar.getByRole("button", { name: "Duplicar" }).click();
  await same();
  assert.equal(await boxes.count(), 2);
  await page.keyboard.press("Control+z");
  assert.equal(await boxes.count(), 1);
});

await step("con el teclado: Esc lo selecciona, las flechas lo mueven y Supr lo borra", async () => {
  await boxes.nth(0).locator("p").click();
  await page.keyboard.press("Escape");
  await compiled();
  const old = (await args())[0];
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowDown");
  await same();
  near((await args())[0], { x: old.x + 0.1, y: old.y + 1 }, 0.011, "flechas");
  await page.keyboard.type("!");
  assert.match(await boxes.locator("p").innerText(), /Dentro del cuadro!/);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Delete");
  assert.equal(await boxes.count(), 0);
  await page.keyboard.press("Control+z");
  assert.equal(await boxes.count(), 1);
});

await step("se dibuja con el ratón donde se quiera", async () => {
  const cm = await perCm();
  const sheet = await page.locator(".sheet-back").first().boundingBox();
  const scroller = await page.locator(".scroller:not([hidden])").boundingBox();
  const top = Math.max(sheet.y, scroller.y) + 12;
  await menu("Dibujar cuadro de texto");
  await drag({ x: sheet.x + 1 * cm, y: top }, { x: sheet.x + 5 * cm, y: top + 2 * cm });
  await page.keyboard.type("Dibujado");
  await same();
  assert.equal(await boxes.count(), 2);
  const drawn = (await shown()).find((one) => Math.abs(one.x - 1) < 0.1);
  near(drawn, { w: 4, h: 2 }, 0.1, "dibujado");
});

await step("listas, títulos y tablas dentro de un cuadro", async () => {
  await page.keyboard.press("Enter");
  await page.keyboard.type("- uno");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.locator(".tab", { hasText: "Insertar" }).click();
  await page.getByRole("button", { name: "Tabla", exact: true }).click();
  await page.getByRole("menuitem", { name: "Insertar tabla…" }).click();
  await page.getByRole("dialog").getByRole("textbox").first().fill("Dato");
  await page.getByRole("dialog").getByRole("button", { name: /^(Insertar|Aceptar|Guardar)/ }).click();
  await same();
  assert.equal(await boxes.locator(".real-table").count(), 1);
  const text = await source();
  assert.doesNotMatch(text, /\\begin\{table\}/);
  assert.match(text, /\\item uno/);
});

await step("repartir una hoja con texto pone otra; los cuadros caen en ella", async () => {
  await menu("Cuatro partes");
  await page.keyboard.type("Arriba a la izquierda");
  await same();
  const all = await shown();
  assert.equal(all.filter(({ sheet }) => sheet === 1).length, 4);
  assert.equal((await state()).pages.length, 2);
  assert.match(await source(), /\\newpage/);
});

await step("un cuadro se lleva a otra hoja arrastrándolo", async () => {
  await page.locator(".scroller:not([hidden])").evaluate((s) => {
    const second = document.querySelectorAll(".sheet-back")[1].getBoundingClientRect();
    s.scrollTop += second.top - s.getBoundingClientRect().top - s.clientHeight / 2;
  });
  const cm = await perCm();
  const n = (await shown()).findIndex(({ sheet }) => sheet === 1);
  const r = await rect(n);
  await drag({ x: r.x + 40, y: r.y }, { x: r.x + 40, y: r.y - 14 * cm });
  await same();
  assert.equal((await shown()).filter(({ sheet }) => sheet === 0).length, 3);
  assert.equal((await state()).pages.length, 2);
});

await step("escribir en la hoja solo cambia ese párrafo", async () => {
  const text = await source();
  const now = await shown();
  await page.locator(".page-text > p").first().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Más.");
  await same();
  const strip = (s) => s.slice(s.indexOf("\\begin{document}"));
  assert.equal(strip(await source()), strip(text).replace("Texto de la hoja.", "Texto de la hoja. Más."));
  (await shown()).forEach((one, i) => near(one, now[i], 0.05, "tras escribir"));
});

await step("una hoja en blanco se reparte ella misma", async () => {
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Delete");
  await page.locator(".scroller:not([hidden])").evaluate((s) => (s.scrollTop = 0));
  await compiled();
  await menu("Barra lateral");
  await page.keyboard.type("Barra");
  await same();
  const all = await shown();
  assert.deepEqual(all.map(({ sheet }) => sheet), [0, 0]);
  assert.equal((await state()).pages.length, 1);
});

await step("menú, colores y vista de impresión", async () => {
  await boxes.nth(0).locator("p").click();
  const bar = boxes.nth(0).getByRole("toolbar", { name: "Cuadro de texto" });
  await bar.getByRole("button", { name: "Relleno" }).click();
  await bar.getByRole("button", { name: "Color del relleno: #D9E2F3" }).click();
  await bar.getByRole("button", { name: "Relleno" }).click();
  await compiled();
  await page.screenshot({ path: join(shots, "colores.png") });
  await page.locator(".tab", { hasText: "Insertar" }).click();
  await page.getByRole("button", { name: "Cuadro de texto" }).first().click();
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, "menu.png") });
  await page.keyboard.press("Escape");
  await page.locator(".tab", { hasText: "Vista" }).click();
  await page.getByRole("button", { name: /impresión/i }).first().click();
  await page.waitForTimeout(1000);
});

await step("al volver a abrir, en oscuro, todo sigue en su sitio", async () => {
  await page.getByRole("button", { name: "Edición", exact: true }).first().click();
  const [text, now] = [await source(), await shown()];
  const path = join(box.documents, "cuadros.tex");
  writeFileSync(path, text);
  await page.evaluate(() => {
    const prefs = JSON.parse(localStorage.getItem("openleaf.prefs") ?? "{}");
    localStorage.setItem("openleaf.prefs", JSON.stringify({ ...prefs, theme: "dark" }));
  });
  await app.open(path);
  await boxes.first().waitFor();
  await same();
  (await shown()).forEach((one, i) => near(one, now[i], 0.05, "reabierto"));
  assert.equal(await source(), text);
});

console.log(`errores de la página: ${app.errors.length ? app.errors.join("\n") : "ninguno"}`);
await app.close();
await box.clean();
console.log(`${results.filter(Boolean).length}/${results.length} pasos correctos`);
process.exitCode = results.every(Boolean) ? 0 : 1;
