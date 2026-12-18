// Pestañas «Disposición» y «Diseño»: cada opción cambia el preámbulo, el PDF y la página.
import assert from "node:assert/strict";
import { launch, sandbox } from "./app.mjs";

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
/** Espera a que el PDF recoja el último cambio y la página se recoloque con él. */
async function compiled() {
  await page.waitForTimeout(300);
  await page.getByText("PDF al día").waitFor({ timeout: 60_000 });
  await page.waitForTimeout(800);
}
const source = async () => {
  const { id } = await app.invoke(page, "preview_state");
  return app.invoke(page, "source", { id });
};
/** Medidas de la primera hoja y del texto, en píxeles de pantalla. */
const sheet = () =>
  page.evaluate(() => {
    const back = document.querySelector(".sheet-back").getBoundingClientRect();
    const text = document.querySelector(".page-text > p").getBoundingClientRect();
    return { width: back.width, height: back.height, left: text.left - back.left, top: text.top - back.top };
  });
const pick = async (tab, button, item) => {
  await page.locator(".tab", { hasText: tab }).click();
  await page.getByRole("toolbar", { name: `Cinta de opciones: ${tab}` }).getByRole("button", { name: button }).click();
  await page.getByRole("menuitemradio", { name: item, exact: typeof item === "string" }).click();
};
/** Píxeles por centímetro con el zoom de la página. */
const perCm = async () => (96 / 2.54) * (await page.locator(".page").evaluate((p) => Number(getComputedStyle(p).zoom) || 1));

await step("las pestañas Diseño y Disposición están disponibles", async () => {
  await page.locator(".template", { hasText: "Documento en blanco" }).click();
  await page.locator(".page-text").waitFor();
  await page.keyboard.type("Un párrafo para ver dónde empieza el texto.");
  await compiled();
  for (const name of ["Diseño", "Disposición"]) {
    const tab = page.locator(".tab", { hasText: name });
    assert.equal(await tab.isDisabled(), false, name);
  }
});

await step("márgenes «Estrecho» mueven el texto en la página y en el PDF", async () => {
  const before = await sheet();
  await pick("Disposición", "Márgenes", /^Estrecho/);
  await compiled();
  assert.match(await source(), /\\geometry\{top=1\.27cm,bottom=1\.27cm,left=1\.27cm,right=1\.27cm\}/);
  const after = await sheet();
  const cm = await perCm();
  assert.ok(Math.abs(after.left - 1.27 * cm) < 3, `texto a ${after.left}px del borde, ${before.left}px antes`);
});

await step("orientación horizontal y papel A5 cambian la hoja", async () => {
  await pick("Disposición", "Orientación", "Horizontal");
  await compiled();
  let now = await sheet();
  assert.ok(now.width > now.height, `hoja de ${now.width}×${now.height}`);
  await pick("Disposición", "Tamaño", /^A5/);
  await compiled();
  now = await sheet();
  const cm = await perCm();
  assert.ok(Math.abs(now.width - 21 * cm) < 3 && Math.abs(now.height - 14.8 * cm) < 3, `hoja de ${now.width}×${now.height}`);
  assert.match(await source(), /\\geometry\{a5paper,landscape,top=1\.27cm/);
});

await step("sangría y espacio entre párrafos van al preámbulo", async () => {
  await page.getByRole("combobox", { name: "Espacio entre párrafos" }).click();
  await page.getByRole("option", { name: "12 pto" }).click();
  await page.getByRole("combobox", { name: "Sangría de primera línea" }).click();
  await page.getByRole("option", { name: "Ninguna" }).click();
  await compiled();
  const text = await source();
  assert.match(text, /\\setlength\{\\parskip\}\{12pt\}/);
  assert.match(text, /\\setlength\{\\parindent\}\{0pt\}/);
});

await step("Diseño: el color de los títulos se ve en la página y compila", async () => {
  await page.locator(".tab", { hasText: "Inicio" }).click();
  await page.locator(".page-text > p").first().click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.type("Introducción");
  await page.getByRole("button", { name: "Título 1", exact: true }).click();
  await pick("Diseño", "Colores", "Azul");
  const color = await page.locator(".page-text h2, .page-text h1").first().evaluate((h) => getComputedStyle(h).color);
  assert.equal(color, "rgb(47, 84, 150)");
  await compiled();
  const text = await source();
  assert.match(text, /\\definecolor\{colortitulos\}\{HTML\}\{2F5496\}/);
  assert.match(text, /\\titleformat\*\{\\section\}/);
  assert.equal(await page.locator(".status-bar").getByText(/error/i).count(), 0);
});

await step("deshacer quita el color sin dejar rastro", async () => {
  await page.getByRole("button", { name: /^Deshacer/ }).click();
  await compiled();
  const text = await source();
  assert.doesNotMatch(text, /titlesec|colortitulos/);
  const color = await page.locator(".page-text h2, .page-text h1").first().evaluate((h) => getComputedStyle(h).color);
  assert.notEqual(color, "rgb(47, 84, 150)");
});

console.log(`errores de la página: ${app.errors.length ? app.errors.join("\n") : "ninguno"}`);
await app.close();
await box.clean();
console.log(`${results.filter(Boolean).length}/${results.length} pasos correctos`);
process.exitCode = results.every(Boolean) ? 0 : 1;
