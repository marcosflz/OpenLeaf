// Vista de código como la de un editor: árbol de archivos, código y página a la vez. Crear, cambiar
// el nombre, mover, soltar, ver y eliminar archivos, con el LaTeX corregido. Capturas en shots/files.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { launch, sandbox } from "./app.mjs";
import { readZip, writeZip } from "./zip.mjs";

const shots = resolve(import.meta.dirname, "../../../shots/files");
mkdirSync(shots, { recursive: true });
const box = sandbox();
const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const main = String.raw`\documentclass{article}
\usepackage{graphicx}
\begin{document}
Texto del principal.

\includegraphics[width=2cm]{figuras/foto}

\input{partes/uno}
\end{document}
`;
const chapter = "Texto del capítulo.\n\n\\includegraphics[width=1cm]{figuras/foto.png}\n";
const leaf = join(box.documents, "Proyecto.leaf");
writeZip(leaf, {
  "main.tex": Buffer.from(main),
  "figuras/foto.png": image,
  "partes/uno.tex": Buffer.from(chapter),
  "anexo.pdf": readFileSync(resolve(import.meta.dirname, "../../../fixtures/pdf/multipage.pdf")),
});
const app = await launch(box, { file: leaf });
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
const view = (name) => page.getByRole("group", { name: "Vista" }).getByRole("button", { name, exact: true }).click();
const row = (path) => page.locator(`.file-row[data-path="${path}"]`);
const code = page.locator(".cm-content");
const pdf = () => page.getByText("PDF al día").waitFor({ timeout: 120_000 });
const codeHas = (text) => page.locator(".cm-line", { hasText: text }).first().waitFor({ timeout: 10_000 });
const files = () => readZip(leaf);
/** Espera a que el `.leaf` guardado cumpla algo. */
const saved = async (check) => {
  await page.keyboard.press("Control+s");
  // Con una sola pulsación: lo último escrito ya tiene que ir dentro.
  for (let i = 0; ; i++) {
    try {
      if (check(files())) return;
    } catch {
      // Se está escribiendo.
    }
    if (i > 40) assert.fail(`guardado: ${Object.keys(files())}`);
    await page.waitForTimeout(250);
  }
};
const write = async (name) => {
  const field = page.getByLabel("Nombre del archivo");
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Nombre del archivo");
  await field.fill(name);
  await page.keyboard.press("Enter");
};
const menu = async (path, item) => {
  await row(path).click({ button: "right" });
  await page.getByRole("menuitem", { name: item }).click();
};

await step("hay tres vistas, y la de código lo enseña todo", async () => {
  await pdf();
  const names = await page.getByRole("group", { name: "Vista" }).getByRole("button").evaluateAll((all) => all.map((e) => e.getAttribute("aria-label") ?? e.textContent));
  assert.deepEqual(names, ["Edición", "Código", "Impresión"]);
  await view("Código");
  await row("main.tex").waitFor();
  await codeHas("Texto del principal.");
  const boxes = await Promise.all([".files", ".code-view", ".page-text"].map((where) => page.locator(where).boundingBox()));
  assert.ok(boxes[0].x < boxes[1].x && boxes[1].x < boxes[2].x, "archivos, código y página, en ese orden");
  const { wide, shown } = await page.locator(".scroller.half").evaluate((e) => ({ wide: e.scrollWidth, shown: e.clientWidth }));
  assert.ok(wide <= shown + 1, `la página cabe: ${wide} en ${shown}`);
});

await step("las carpetas se pliegan", async () => {
  await row("figuras/foto.png").waitFor();
  await row("figuras").click();
  await row("figuras/foto.png").waitFor({ state: "detached" });
  await page.keyboard.press("ArrowRight");
  await row("figuras/foto.png").waitFor();
});

await step("imágenes y PDF se ven al pulsarlos", async () => {
  const drawn = (where) => page.waitForFunction((where) => document.querySelector(where)?.naturalWidth > 0, where, { timeout: 10_000 });
  await row("figuras/foto.png").click();
  await drawn(".file-shown img");
  await row("anexo.pdf").click();
  await drawn(".file-shown .pdf-page");
});

await step("lo último escrito va a su archivo aunque se cambie enseguida", async () => {
  await row("partes/uno.tex").click();
  await codeHas("Texto del capítulo.");
  await code.click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("Nuevo. ");
  await row("main.tex").click();
  await codeHas("Texto del principal.");
  await saved((now) => now["partes/uno.tex"].toString().startsWith("Nuevo. Texto del capítulo."));
  assert.match(files()["main.tex"].toString(), /Texto del principal/);
});

await step("cambiar el nombre corrige todas las referencias", async () => {
  await row("partes/uno.tex").click();
  await codeHas("Texto del capítulo.");
  await menu("figuras/foto.png", "Cambiar nombre");
  await write("retrato.png");
  await row("figuras/retrato.png").waitFor();
  await page.getByText("2 referencias corregidas en el LaTeX.").waitFor();
  // El capítulo abierto enseña lo corregido, y seguir escribiendo no lo deshace.
  await codeHas("figuras/retrato.png");
  await code.click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("Más. ");
  await saved((now) => now["partes/uno.tex"].toString().startsWith("Más. "));
  const now = files();
  assert.match(now["partes/uno.tex"].toString(), /\{figuras\/retrato\.png\}/);
  assert.match(now["main.tex"].toString(), /\{figuras\/retrato\}/);
  assert.ok(!("figuras/foto.png" in now));
  await pdf();
});

await step("un capítulo se autoguarda solo", async () => {
  await code.click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("Solo. ");
  for (let i = 0; ; i++) {
    await page.waitForTimeout(250);
    if (files()["partes/uno.tex"].toString().startsWith("Solo. ")) break;
    assert.ok(i < 40, "no ha llegado al .leaf");
  }
});

await step("carpeta nueva, y arrastrar un archivo a ella", async () => {
  await row("main.tex").click();
  await page.getByRole("button", { name: "Carpeta nueva" }).click();
  await write("capítulos");
  await row("capítulos").waitFor();
  await saved((now) => "capítulos/" in now);
  await row("partes/uno.tex").dragTo(row("capítulos"));
  await row("capítulos/uno.tex").waitFor();
  await codeHas("\\input{capítulos/uno}");
  await page.waitForTimeout(400);
  await pdf();
  await page.locator(".page-text").waitFor();
});

await step("archivo nuevo, y uno que ya existe no se pisa", async () => {
  await menu("capítulos", "Archivo nuevo");
  await write("openleaf-prueba");
  await row("capítulos/openleaf-prueba.tex").waitFor();
  await page.locator(".code-name", { hasText: "openleaf-prueba.tex" }).waitFor();
  await menu("capítulos/openleaf-prueba.tex", "Cambiar nombre");
  await write("uno.tex");
  await page.getByText("Ya existe «uno.tex»").waitFor();
  await row("capítulos/openleaf-prueba.tex").waitFor();
});

await step("soltar un archivo del equipo en una carpeta", async () => {
  await row("figuras").evaluate((target) => {
    const data = new DataTransfer();
    data.items.add(new File(["a,b\n1,2\n"], "Datos.csv", { type: "text/csv" }));
    for (const type of ["dragover", "drop"]) target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
  });
  await row("figuras/datos.csv").waitFor();
});

await step("eliminar avisa, y el principal no se puede", async () => {
  await row("main.tex").click({ button: "right" });
  assert.equal(await page.getByRole("menuitem", { name: "Eliminar" }).getAttribute("aria-disabled"), "true");
  await page.keyboard.press("Escape");
  await menu("figuras/retrato.png", "Eliminar");
  const dialog = page.getByRole("alertdialog");
  await dialog.getByText("El documento lo usa (2 veces)").waitFor();
  await dialog.getByRole("button", { name: "Cancelar" }).click();
  await row("figuras/retrato.png").waitFor();
  await menu("capítulos/openleaf-prueba.tex", "Eliminar");
  await dialog.getByRole("button", { name: "Eliminar" }).click();
  await row("capítulos/openleaf-prueba.tex").waitFor({ state: "detached" });
  await saved((now) => !("capítulos/openleaf-prueba.tex" in now) && "figuras/datos.csv" in now);
});

await step("de un .tex suelto solo se ve lo que usa, o la carpeta entera si se pide", async () => {
  const folder = join(box.documents, "suelto");
  mkdirSync(join(folder, "cosas"), { recursive: true });
  writeFileSync(join(folder, "carta.tex"), main.replace(/\\include.*\n\n\\input.*\n/, "\\input{parte}\n"));
  writeFileSync(join(folder, "parte.tex"), "Otra parte.\n");
  writeFileSync(join(folder, "cosas", "ajeno.txt"), "ajeno\n");
  await app.open(join(folder, "carta.tex"));
  await view("Código");
  await row("parte.tex").waitFor();
  assert.equal(await row("cosas").count(), 0);
  await page.getByRole("button", { name: "Ver toda la carpeta" }).click();
  await row("cosas").click();
  await row("cosas/ajeno.txt").click();
  await codeHas("ajeno");
  await page.getByRole("button", { name: "Ver solo lo que usa el documento" }).click();
  await row("cosas").waitFor({ state: "detached" });
  assert.ok(existsSync(join(folder, "cosas", "ajeno.txt")));
  assert.ok(readdirSync(folder).includes("parte.tex"));
});

assert.deepEqual(app.errors, []);
await app.close();
await box.clean();
if (results.includes(false)) process.exit(1);
console.log(`${results.length} pasos correctos`);
