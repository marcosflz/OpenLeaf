// Código y asistente (fase F5) sobre la app real: editar el LaTeX, errores en su línea,
// autocompletado, deshacer compartido con la página, la página al lado y cambios del asistente
// revisables (agente simulado: sin red ni proveedor). Capturas en shots/f5.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { launch, sandbox } from "./app.mjs";
import { readZip } from "./zip.mjs";

const shots = resolve(import.meta.dirname, "../../../shots/f5");
mkdirSync(shots, { recursive: true });
process.env.OPENLEAF_ASSISTANT_FAKE = "1";
const box = sandbox();
const results = [];
const app = await launch(box);
const { page } = app;

const shot = (name) => page.screenshot({ path: join(shots, `${name}.png`) });
const paper = () => page.locator(".page-text");
const code = () => page.locator(".cm-content");
const main = join(box.documents, "Código F5.leaf");
const tex = () => readZip(main)["main.tex"].toString();
const status = (text) => page.locator(".title-bar [role=status]", { hasText: text }).waitFor();
const pdf = () => page.getByText("PDF al día").waitFor({ timeout: 120_000 });
const view = (name) => page.getByRole("group", { name: "Vista" }).getByRole("button", { name, exact: true }).click();
/** Lleva el cursor del código a una línea que contiene `text`, al final. */
const codeLine = async (text) => {
  await page.locator(".cm-line", { hasText: text }).first().click();
  await page.keyboard.press("End");
};

async function step(name, run) {
  try {
    await run();
    results.push([true, name]);
    console.log("ok   ", name);
  } catch (error) {
    results.push([false, name]);
    console.log("FALLO", name, "\n", String(error.stack ?? error).slice(0, 1200));
    await shot(`fallo-${results.length}`).catch(() => undefined);
  }
}

await step("documento nuevo", async () => {
  await page.locator(".template", { hasText: "Documento en blanco" }).click();
  await paper().waitFor();
  await page.keyboard.type("Primer párrafo.");
  await page.keyboard.press("Control+s");
  await page.getByLabel("Nombre").fill("Código F5");
  await page.getByRole("dialog").getByRole("button", { name: "Guardar" }).click();
  await status("Guardado");
  await pdf();
});

await step("escribir en el código cambia la página", async () => {
  await view("Código");
  await code().waitFor();
  await codeLine("Primer párrafo.");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Desde el \\textbf{código}.");
  await status("Guardado");
  await page.waitForTimeout(600);
  assert.match(tex(), /Primer párrafo\.\n\nDesde el \\textbf\{código\}\./);
  await view("Edición");
  await paper().locator("p", { hasText: "Desde el código." }).locator("strong", { hasText: "código" }).waitFor();
});

await step("deshacer en la página quita lo escrito en el código", async () => {
  await paper().locator("p", { hasText: "Primer párrafo." }).click();
  await page.keyboard.press("Control+z");
  await paper().locator("p", { hasText: "Desde el código." }).waitFor({ state: "detached" });
  await page.keyboard.press("Control+y");
  await paper().locator("p", { hasText: "Desde el código." }).waitFor();
});

await step("autocompletado de órdenes y entornos", async () => {
  await view("Código");
  await codeLine("Desde el");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("\\subsec");
  await page.locator(".cm-tooltip-autocomplete").getByText("subsection", { exact: true }).waitFor();
  await page.keyboard.press("Enter");
  await page.keyboard.type("Resultados");
  await page.keyboard.press("End");
  const line = await page.locator(".cm-activeLine").innerText();
  assert.equal(line, "\\subsection{Resultados}");
  await page.keyboard.press("Enter");
  await page.keyboard.type("\\begin{ite");
  await page.locator(".cm-tooltip-autocomplete").getByText("itemize", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+z");
});

await step("un error de LaTeX se señala en su línea", async () => {
  await codeLine("Desde el");
  await page.keyboard.type(" \\ordenquenoexiste");
  await page.getByText("El PDF no se ha podido actualizar").waitFor({ timeout: 60_000 });
  const marked = page.locator(".cm-lint-marker-error");
  await marked.first().waitFor();
  await shot("1-error-en-codigo");
  for (let i = 0; i < " \\ordenquenoexiste".length; i++) await page.keyboard.press("Backspace");
  await pdf();
  await marked.first().waitFor({ state: "detached" });
});

await step("página y código a la vez", async () => {
  await view("Código");
  await paper().waitFor();
  await code().waitFor();
  await paper().locator("p", { hasText: "Primer párrafo." }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Escrito en la página.");
  await page.locator(".cm-line", { hasText: "Escrito en la página." }).waitFor({ timeout: 10_000 });
  await codeLine("Escrito en la página.");
  await page.keyboard.type(" Y en el código.");
  await paper().locator("p", { hasText: "Y en el código." }).waitFor({ timeout: 10_000 });
  await pdf();
  await shot("2-codigo-y-pagina");
  await view("Edición");
});

await step("el asistente propone cambios y se aceptan o se deshacen", async () => {
  await page.locator(".tab", { hasText: "Inicio" }).click();
  await page.getByRole("button", { name: "Asistente", exact: true }).click();
  const pane = page.getByRole("complementary", { name: "Asistente" });
  await pane.getByLabel("Mensaje para el asistente").fill("Añade un párrafo final.");
  await page.keyboard.press("Enter");
  const changes = pane.getByRole("region", { name: "Cambios propuestos" });
  await changes.waitFor();
  // Lo propuesto se marca en la página, como en un editor de código.
  await paper().locator(".review-added-block", { hasText: "Párrafo propuesto por el asistente." }).waitFor();
  const bar = page.getByRole("toolbar", { name: "Cambios del asistente" });
  await bar.getByText("1 de 1").waitFor();
  // Mientras se revisa, el documento no cambia.
  assert.ok(!tex().includes("Párrafo propuesto"));
  await shot("3-asistente");
  await changes.getByRole("button", { name: "Aceptar los cambios" }).click();
  await paper().locator("p", { hasText: "Párrafo propuesto por el asistente." }).waitFor();
  await changes.waitFor({ state: "detached" });
  await page.keyboard.press("Control+z");
  await paper().locator("p", { hasText: "Párrafo propuesto por el asistente." }).waitFor({ state: "detached" });
  // Una segunda propuesta que se descarta no deja rastro.
  await pane.getByLabel("Mensaje para el asistente").fill("Otra vez.");
  await page.keyboard.press("Enter");
  await changes.getByRole("button", { name: "Descartar" }).click();
  await changes.waitFor({ state: "detached" });
  await status("Guardado");
  assert.ok(!tex().includes("Párrafo propuesto"));
});

await step("cada cambio se acepta o se descarta en la propia página", async () => {
  const pane = page.getByRole("complementary", { name: "Asistente" });
  const changes = pane.getByRole("region", { name: "Cambios propuestos" });
  const proposed = () => paper().locator(".review-added-block", { hasText: "Párrafo propuesto por el asistente." });
  await pane.getByLabel("Mensaje para el asistente").fill("Añade un párrafo.");
  await page.keyboard.press("Enter");
  await proposed().waitFor();
  await shot("4-revision-en-la-pagina");
  await paper().getByRole("button", { name: "Aceptar este cambio" }).click();
  await paper().locator("p", { hasText: "Párrafo propuesto por el asistente." }).waitFor();
  await proposed().waitFor({ state: "detached" });
  // Sin nada más que decidir, la propuesta se cierra sola.
  await changes.waitFor({ state: "detached" });
  await page.getByRole("toolbar", { name: "Cambios del asistente" }).waitFor({ state: "detached" });
  await status("Guardado");
  assert.ok(tex().includes("Párrafo propuesto por el asistente."));
  await page.keyboard.press("Control+z");
  await paper().locator("p", { hasText: "Párrafo propuesto por el asistente." }).waitFor({ state: "detached" });
  await status("Guardado");
  // Descartar el único cambio también cierra la propuesta.
  await pane.getByLabel("Mensaje para el asistente").fill("Otra vez.");
  await page.keyboard.press("Enter");
  await proposed().waitFor();
  await paper().getByRole("button", { name: "Descartar este cambio" }).click();
  await proposed().waitFor({ state: "detached" });
  await changes.waitFor({ state: "detached" });
  assert.ok(!tex().includes("Párrafo propuesto"));
});

console.log(`errores de la página: ${app.errors.length ? app.errors : "ninguno"}`);
console.log(`${results.filter(([ok]) => ok).length}/${results.length} pasos correctos`);
for (const [ok, name] of results) if (!ok) console.log("  -", name);
await app.close();
await box.clean();
process.exitCode = results.every(([ok]) => ok) && !app.errors.length ? 0 : 1;
