// Columnas (`minipage`): la página de edición pone cada línea donde la pone LaTeX.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, sandbox } from "./app.mjs";
import { cv, nested } from "./cv.mjs";

const box = sandbox();
const file = join(box.documents, "columnas.tex");
writeFileSync(file, cv);
const app = await launch(box, { file });
const { page } = app;
const results = [];
async function step(name, run) {
  try {
    await run();
    results.push([true, name]);
    console.log(`ok    ${name}`);
  } catch (error) {
    results.push([false, name]);
    console.log(`FALLO ${name}\n      ${String(error).split("\n").slice(0, 6).join("\n      ")}`);
  }
}

const PT = 72.27 / 96;
/** El navegador redondea: se admite un píxel. */
const PIXEL = PT;
/** Línea base y borde izquierdo de cada párrafo y título, en puntos desde la esquina de la hoja. */
const drawn = () =>
  page.evaluate((PT) => {
    const sheet = document.querySelector(".page").getBoundingClientRect();
    return [...document.querySelectorAll(".page-text :is(p, h1)")].map((dom) => {
      const text = document.createTreeWalker(dom, NodeFilter.SHOW_TEXT).nextNode();
      const mark = document.createElement("span");
      mark.style.cssText = "display:inline-block;width:0;height:0";
      text.parentElement.insertBefore(mark, text);
      const y = (mark.getBoundingClientRect().bottom - sheet.top) * PT;
      mark.remove();
      return { y, x: (dom.getBoundingClientRect().left - sheet.left) * PT, item: !!dom.closest("li"), text: dom.textContent.slice(0, 24) };
    });
  }, PT);

await page.getByText("PDF al día").waitFor({ timeout: 120_000 });
await page.waitForFunction(() => document.querySelector(".columns.followed"));

await step("cada párrafo y cada título están donde los imprime LaTeX", async () => {
  const { flow } = await app.invoke(page, "preview_state");
  const places = flow.places.filter(({ kind }) => kind === "paragraph" || kind === "heading");
  const lines = await drawn();
  assert.equal(lines.length, places.length);
  lines.forEach(({ x, y, item, text }, i) => {
    const { lines: [[, base]], left } = places[i];
    assert.ok(Math.abs(y - base) < PIXEL, `«${text}» está a ${y.toFixed(2)} pt y debe estar a ${base.toFixed(2)}`);
    if (!item) assert.ok(Math.abs(x - left) < PIXEL, `«${text}» empieza a ${x.toFixed(2)} pt y debe empezar a ${left.toFixed(2)}`);
  });
});

await step("las fechas llegan al margen derecho con cualquier zoom", async () => {
  const view = (name) => page.getByRole("group", { name: "Vista" }).getByRole("button", { name, exact: true }).click();
  const dates = () =>
    page.evaluate(() => {
      const sheet = document.querySelector(".page").getBoundingClientRect();
      const ends = [...document.querySelectorAll(".page-text *")]
        .filter((dom) => !dom.children.length && /^20\d\d – 20\d\d$/.test(dom.textContent.trim()))
        .map((dom) => (dom.getBoundingClientRect().right - sheet.left) / sheet.width);
      return { ends, width: sheet.width };
    });
  const full = await dates();
  assert.equal(full.ends.length, 2);
  await view("Código");
  await page.waitForTimeout(1000);
  const small = await dates();
  assert.ok(small.width < full.width, "junto al código la página se ve más pequeña");
  small.ends.forEach((end, i) => assert.ok(Math.abs(end - full.ends[i]) < 0.004, `acaba en ${end} y debe acabar en ${full.ends[i]}`));
  await view("Edición");
  await page.waitForTimeout(500);
});

await step("escribir en una columna la recoloca al compilar", async () => {
  await page.locator(".page-text li", { hasText: "Castellano" }).click();
  await page.keyboard.press("End");
  // Dos veces: lo que se redondea en una compilación no se suma en la siguiente.
  for (const text of [" y alguna palabra más para que esta línea tenga que partirse", " en dos o tres"]) {
    const { generation } = await app.invoke(page, "preview_state");
    await page.keyboard.type(text);
    await page.waitForFunction(
      async (old) => {
        const state = await window.__TAURI_INTERNALS__.invoke("preview_state");
        return state.state === "ready" && state.generation !== old && document.body.innerText.includes("PDF al día");
      },
      generation,
      { timeout: 60_000 },
    );
    await page.waitForTimeout(500);
    const { flow } = await app.invoke(page, "preview_state");
    const places = flow.places.filter(({ kind }) => kind === "paragraph" || kind === "heading");
    (await drawn()).forEach(({ y, text }, i) => {
      const off = y - places[i].lines[0][1];
      assert.ok(Math.abs(off) < PIXEL, `«${text}» se ha movido ${off.toFixed(2)} pt`);
    });
  }
});

await step("columnas dentro de otra, sobre una banda y una foto del fondo", async () => {
  const other = join(box.documents, "anidadas.tex");
  // Un cuadrado verde de un píxel.
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  writeFileSync(join(box.documents, "cuadro.png"), Buffer.from(png, "base64"));
  writeFileSync(other, nested);
  await app.open(other);
  await page.getByText("PDF al día").waitFor({ timeout: 120_000 });
  await page.waitForFunction(() => document.querySelector(".columns .columns.followed, .columns.followed .columns"));
  await page.waitForTimeout(800);
  const { flow } = await app.invoke(page, "preview_state");
  const places = flow.places.filter(({ kind }) => kind === "paragraph" || kind === "heading");
  const lines = await drawn();
  assert.equal(lines.length, places.length);
  lines.forEach(({ x, y, text }, i) => {
    const { lines: [[, base]], left } = places[i];
    assert.ok(Math.abs(x - left) < 2 * PIXEL, `«${text}» empieza a ${x.toFixed(2)} pt y debe empezar a ${left.toFixed(2)}`);
    assert.ok(Math.abs(y - base) < PIXEL, `«${text}» está a ${y.toFixed(2)} pt y debe estar a ${base.toFixed(2)}`);
  });
  assert.deepEqual(flow.backs.map(({ solid }) => solid), [true, false]);
  const drawings = await page.evaluate(async () => {
    const out = [];
    for (const img of document.querySelectorAll(".sheet-back img[style*='width']")) {
      await img.decode();
      const sheet = img.parentElement.getBoundingClientRect();
      const { left, width } = img.getBoundingClientRect();
      out.push([Math.round(left - sheet.left), Math.round(width), img.naturalWidth > 0]);
    }
    return out;
  });
  // De lado a lado, y a 1,5 cm con 4,4 cm de ancho.
  assert.deepEqual(drawings, [[0, 794, true], [57, 167, true]]);
});

if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, "columnas.png") });
console.log(`errores de la página: ${app.errors.length ? app.errors : "ninguno"}`);
console.log(`${results.filter(([ok]) => ok).length}/${results.length} pasos correctos`);
await app.close();
await box.clean();
process.exitCode = results.every(([ok]) => ok) && !app.errors.length ? 0 : 1;
