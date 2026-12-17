// Recorrido completo sobre la app real: `npm run build`, compilar con `custom-protocol` y
// `npm run e2e`. Deja capturas en shots/f0 y termina con error si algo falla.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { launch, sandbox } from "./app.mjs";
import { readZip, writeZip } from "./zip.mjs";

const shots = resolve(import.meta.dirname, "../../../shots/f0");
mkdirSync(shots, { recursive: true });
const box = sandbox();
const results = [];
let app = await launch(box);
let page = app.page;

const shot = (name) => page.screenshot({ path: join(shots, `${name}.png`) });
const paper = () => page.locator(".page-text");
const status = (text) => page.locator(".title-bar [role=status]", { hasText: text }).waitFor();
const pdf = () => page.getByText("PDF al día").waitFor({ timeout: 90_000 });
const button = (name) => page.getByRole("button", { name, exact: true });
const menu = async (name) => {
  await button("Archivo").click();
  await page.getByRole("menuitem", { name }).click();
};

async function step(name, run) {
  try {
    await run();
    results.push([true, name]);
    console.log("ok   ", name);
  } catch (error) {
    results.push([false, name]);
    console.log("FALLO", name, "\n", String(error.stack ?? error).slice(0, 900));
    await shot(`fallo-${results.length}`).catch(() => undefined);
  }
}

const main = join(box.documents, "Informe de energía.leaf");
const tex = () => readZip(main)["main.tex"].toString();

await step("escribir en un documento en blanco con acentos y estilos", async () => {
  await shot("1-inicio-claro");
  await page.locator(".template", { hasText: "Documento en blanco" }).click();
  await paper().waitFor();
  await page.locator(".style.s-title").click();
  await page.keyboard.type("Informe de energía solar");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Nombre Apellido");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.locator(".style.s-heading1").click();
  await page.keyboard.type("Introducción");
  await page.keyboard.press("Enter");
  await page.keyboard.type('El señor Núñez pagó el 50 % & dijo "¿qué?" ');
  await page.keyboard.press("Control+b");
  await page.keyboard.type("en negrita");
  await page.keyboard.press("Control+b");
  await page.keyboard.type(" y sigue.");
  await page.keyboard.press("Enter");
  await page.keyboard.type("- uno");
  await page.keyboard.press("Enter");
  await page.keyboard.type("dos");
  await status("Borrador");
});

await step("composición IME y emoji sin perder texto", async () => {
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  const client = await page.context().newCDPSession(page);
  // Igual que una tecla muerta o un IME: texto provisional y confirmación.
  await client.send("Input.imeSetComposition", { text: "´", selectionStart: 1, selectionEnd: 1 });
  await client.send("Input.imeSetComposition", { text: "é", selectionStart: 1, selectionEnd: 1 });
  await client.send("Input.insertText", { text: "é" });
  await page.keyboard.type("poca");
  assert.equal(await paper().locator("> p").last().innerText(), "época");
});

await step("guardar con nombre desde Ctrl+S", async () => {
  await page.keyboard.press("Control+s");
  await page.getByLabel("Nombre").fill("Informe de energía");
  await page.waitForTimeout(500);
  await shot("5-guardar");
  await page.getByRole("dialog").getByRole("button", { name: "Guardar" }).click();
  await status("Guardado");
  const text = tex();
  for (const part of [
    "\\title{Informe de energía solar}",
    "\\author{Nombre Apellido}",
    "\\maketitle",
    "\\section{Introducción}",
    "El señor Núñez pagó el 50 \\% \\& dijo ``¿qué?'' \\textbf{en negrita} y sigue.",
    "\\begin{itemize}\n  \\item uno\n  \\item dos\n\\end{itemize}",
    "época",
  ]) {
    assert.ok(text.includes(part), `falta ${part} en\n${text}`);
  }
});

await step("el PDF contiene el documento y se exporta", async () => {
  await pdf();
  await button("Impresión").click();
  const sheet = page.locator(".sheet").first();
  await sheet.waitFor();
  assert.ok(await sheet.evaluate(async (img) => (await img.decode(), img.naturalWidth > 700)));
  await shot("6-impresion");
  const target = join(box.home, "salida.pdf");
  await page.evaluate(
    async ({ target }) => {
      const { invoke } = window.__TAURI_INTERNALS__;
      const { id } = await invoke("preview_state");
      await invoke("export_pdf", { id, target });
    },
    { target },
  );
  assert.equal(readFileSync(target).subarray(0, 5).toString(), "%PDF-");
  await button("Edición").click();
});

await step("formato de párrafo, color y deshacer", async () => {
  await paper().locator("> p").last().click();
  await button("Centrar (Ctrl+Mayús+E)").click();
  await page.keyboard.press("Control+a");
  await button("Color de fuente").click();
  await status("Guardado");
  assert.match(tex(), /\\begin\{center\}/);
  assert.match(tex(), /\\textcolor\[HTML\]\{C00000\}/);
  assert.match(tex(), /\\usepackage\{xcolor\}/);
  await button("Deshacer (Ctrl+Z)").click();
  await button("Deshacer (Ctrl+Z)").click();
  await page.waitForTimeout(900);
  assert.doesNotMatch(tex(), /\\textcolor|\\begin\{center\}/);
});

await step("selección continua entre párrafos y portapapeles", async () => {
  const before = await paper().innerText();
  await page.keyboard.press("Control+a");
  await button("Copiar").click();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Control+v");
  assert.ok((await paper().innerText()).length > before.length * 1.5);
  await page.keyboard.press("Control+z");
  assert.equal(await paper().innerText(), before);
});

await step("el botón Pegar lee el portapapeles", async () => {
  await paper().locator("> p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.press("Shift+Home");
  await button("Copiar").click();
  await page.keyboard.press("End");
  await button("Pegar").click();
  await page.waitForFunction(() => document.querySelector(".page-text").innerText.includes("épocaépoca"), null, { timeout: 4000 });
  await page.keyboard.press("Control+z");
});

await step("buscar y reemplazar", async () => {
  await page.keyboard.press("Control+h");
  await page.getByLabel("Buscar en el documento").fill("sigue");
  await page.getByText("1 resultado", { exact: true }).waitFor();
  await page.getByLabel("Reemplazar con").fill("continúa");
  await button("Todo").click();
  await page.keyboard.press("Escape");
  await status("Guardado");
  await page.waitForTimeout(700);
  assert.match(tex(), / y continúa\./);
});

await step("buscador de comandos", async () => {
  await page.keyboard.press("Alt+q");
  await page.keyboard.type("codigo");
  await page.keyboard.press("Enter");
  await page.locator(".code-view", { hasText: "\\section{Introducción}" }).waitFor();
  await shot("7-codigo");
  await button("Edición").click();
});

await step("otro programa cambia el archivo: no se pisa", async () => {
  const outside = tex().replace("época", "externo");
  writeZip(main, { "main.tex": outside });
  await paper().locator("> p").last().click();
  await page.keyboard.type("mío ");
  await page.getByText("Otro programa ha modificado").waitFor();
  assert.equal(tex(), outside);
  await status("Sin guardar");
  await shot("8-conflicto");
  await button("Usar la del archivo").click();
  await paper().getByText("externo").waitFor();
  await status("Guardado");
});

await step("cerrar nada más escribir no pierde texto", async () => {
  await paper().getByText("externo").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" última frase");
  assert.ok(await app.close(), "la ventana no se cerró");
  assert.match(tex(), /externo última frase/);
  app = await launch(box);
  page = app.page;
});

await step("recientes, favoritos y reabrir", async () => {
  await page.getByRole("row", { name: /Informe de energía/ }).waitFor();
  await button("Añadir a favoritos").click();
  await button("Favoritos").click();
  await page.locator(".recent-name", { hasText: "Informe de energía" }).click();
  await paper().getByText("última frase").waitFor();
  await pdf();
});

await step("abrir un proyecto ajeno sin alterarlo", async () => {
  const fixture = resolve(import.meta.dirname, "../../../fixtures/projects/cv/main.tex");
  const original = readFileSync(fixture);
  const same = await page.evaluate(async (path) => {
    const { invoke } = window.__TAURI_INTERNALS__;
    const opened = await invoke("open_path", { path });
    const info = await invoke("apply", { id: opened.info.id, page: opened.page, autosave: true });
    return info.saved;
  }, fixture);
  assert.ok(same);
  assert.deepEqual(readFileSync(fixture), original);
});

await step("temas claro y oscuro", async () => {
  await menu("Cerrar documento");
  await page.locator(".template", { hasText: "Artículo" }).click();
  await paper().waitFor();
  await pdf();
  await page.locator(".page-text > p").first().dblclick();
  await shot("2-documento-claro");
  await menu("Opciones");
  await page.getByLabel("Oscuro", { exact: true }).click();
  await button("Cerrar").last().click();
  await page.waitForTimeout(400);
  await shot("4-documento-oscuro");
  await menu("Cerrar documento");
  await page.waitForTimeout(300);
  await shot("3-inicio-oscuro");
});

assert.ok(existsSync(main));
if (app.errors.length) results.push([false, `errores de consola: ${app.errors.join(" | ")}`]);
await app.close();
await box.clean();
const failed = results.filter(([ok]) => !ok);
console.log(`${results.length - failed.length}/${results.length} pasos correctos`);
for (const [, name] of failed) console.log("  -", name);
process.exitCode = failed.length ? 1 : 0;
