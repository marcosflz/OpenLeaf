// F3: compilación en vivo en un documento largo.
// Mide cuánto tarda la página en recolocarse tras dejar de escribir y comprueba que un error de
// LaTeX no bloquea la escritura ni borra la última composición buena.
import assert from "node:assert/strict";
import { launch, sandbox } from "./app.mjs";
import { longDocument } from "./long.mjs";

const box = sandbox();
const file = longDocument(box.documents);
const app = await launch(box);
const { page } = app;
let failures = 0;

async function step(name, run) {
  try {
    await run();
    console.log("ok   ", name);
  } catch (error) {
    failures++;
    console.log("FALLO", name, "\n", error.message);
  }
}

const placed = () => page.locator("[data-placed]").getAttribute("data-placed").then(Number);
const waitPlaced = (after, timeout = 30_000) =>
  page.waitForFunction(
    (after) => Number(document.querySelector("[data-placed]")?.dataset.placed ?? -1) > after,
    after,
    { timeout, polling: 10 },
  );
const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];

await app.open(file);
await page.getByText("PDF al día").waitFor({ timeout: 120_000 });
await waitPlaced(-1);
const pages = await page.locator(".status-bar").innerText().then((text) => Number(/(\d+) páginas/.exec(text)[1]));
console.log("páginas:", pages);

await step("la página se recoloca en menos de un segundo tras dejar de escribir", async () => {
  assert.ok(pages >= 57, `el documento tiene ${pages} páginas`);
  const times = [];
  for (const index of [5, 60, 150, 250, 350, 330, 20, 200]) {
    const target = page.locator(".page-text > p").nth(index);
    await target.scrollIntoViewIfNeeded();
    await target.click();
    await page.keyboard.press("End");
    // Que la compilación anterior no cuente.
    await page.waitForTimeout(1500);
    const before = await placed();
    await page.keyboard.type(" otra palabra", { delay: 80 });
    const stopped = Date.now();
    await waitPlaced(before);
    times.push(Date.now() - stopped);
  }
  const last = await page.locator(".pdf-status").getAttribute("title");
  console.log(`      tras la última tecla: ${times.join(", ")} ms; mediana ${median(times)} ms (${last})`);
  assert.ok(median(times) < 1000, `mediana ${median(times)} ms`);
  assert.ok(Math.max(...times) < 1500, `peor ${Math.max(...times)} ms`);
});

await step("un error de LaTeX no bloquea la escritura ni quita la última página buena", async () => {
  const block = page.locator(".page-text [data-raw]").first();
  await block.scrollIntoViewIfNeeded();
  await block.dblclick();
  // La ecuación abre su editor; el error se escribe en su LaTeX.
  await page.getByRole("button", { name: "Editar el LaTeX" }).click();
  const code = page.getByLabel("Código LaTeX");
  const good = await code.inputValue();
  await code.fill("\\begin{equation}\nE = \\frac{1}\n\\end{equation}");
  await page.getByRole("button", { name: "Aplicar" }).click();
  await page.getByText("El PDF no se ha podido actualizar").waitFor({ timeout: 30_000 });
  const before = await placed();

  // Escribir sigue siendo inmediato.
  const target = page.locator(".page-text > p").nth(10);
  await target.scrollIntoViewIfNeeded();
  await target.click();
  await page.keyboard.press("End");
  await page.evaluate(() => {
    window.__keys = [];
    document.querySelector(".page-text").addEventListener(
      "keydown",
      () => {
        const start = performance.now();
        requestAnimationFrame(() => setTimeout(() => window.__keys.push(performance.now() - start)));
      },
      true,
    );
  });
  await page.keyboard.type(" sigo escribiendo con el error", { delay: 80 });
  await page.waitForTimeout(1500);
  const keys = await page.evaluate(() => window.__keys);
  console.log(`      tecla→pintado con el error: mediana ${median(keys).toFixed(1)} ms`);
  assert.ok(median(keys) < 50);
  await page.getByText("sigo escribiendo con el error").waitFor();
  assert.equal(await placed(), before, "la página no se recoloca con un PDF roto");
  assert.ok(
    await page.getByText("El PDF no se ha podido actualizar").isVisible(),
    await page.locator(".status-bar").innerText(),
  );
  assert.ok((await page.locator(".sheet-back").count()) >= 57, "siguen las hojas de la última compilación buena");

  // Al arreglarlo vuelve todo.
  await block.dblclick();
  await page.getByRole("button", { name: "Editar el LaTeX" }).click();
  await page.getByLabel("Código LaTeX").fill(good);
  await page.getByRole("button", { name: "Aplicar" }).click();
  await page.getByText("PDF al día").waitFor({ timeout: 30_000 });
  await waitPlaced(before);
});

await step("vista de impresión en la misma página", async () => {
  const target = page.locator(".page-text h1", { hasText: "Apartado número 30" });
  await target.scrollIntoViewIfNeeded();
  const edit = await page.evaluate(() => document.querySelector(".scroller:not([hidden])").scrollTop);
  await page.getByRole("group", { name: "Vista" }).getByRole("button", { name: "Impresión" }).click();
  const print = await page.evaluate(() => document.querySelector(".scroller:not([hidden])").scrollTop);
  assert.ok(Math.abs(print - edit) < 2, `edición ${edit}, impresión ${print}`);
  await page.getByRole("group", { name: "Vista" }).getByRole("button", { name: "Edición" }).click();
});

console.log("errores de la página:", app.errors.length ? app.errors : "ninguno");
await app.close();
await box.clean();
process.exitCode = failures ? 1 : 0;
