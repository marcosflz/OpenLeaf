// Inicio y documentos (fase F1) sobre la app real: plantillas, ventanas, cierre y `.leaf`.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { launch, sandbox } from "./app.mjs";
import { readZip, writeZip } from "./zip.mjs";

const shots = resolve(import.meta.dirname, "../../../shots/f1");
mkdirSync(shots, { recursive: true });
const box = sandbox();
const results = [];
let app = await launch(box);
let page = app.page;

const shot = (name) => page.screenshot({ path: join(shots, `${name}.png`) });
const paper = () => page.locator(".page-text");
const button = (name) => page.getByRole("button", { name, exact: true });
const dialog = (name) => page.getByRole("dialog").or(page.getByRole("alertdialog")).getByRole("button", { name, exact: true });
const status = (text) => page.locator(".title-bar [role=status]", { hasText: text }).waitFor();
const pdf = () => page.getByText("PDF al día").waitFor({ timeout: 90_000 });
const menu = async (name) => {
  await button("Archivo").click();
  await page.getByRole("menuitem", { name }).click();
};
const home = () => page.getByRole("heading", { name: "Nuevo" }).waitFor();
const create = async (name) => {
  const more = button("Más plantillas");
  if (await more.isVisible()) await more.click();
  await page.locator(".template", { has: page.getByText(name, { exact: true }) }).click();
  await paper().waitFor();
};
const save = async (name) => {
  await page.keyboard.press("Control+s");
  await page.getByLabel("Nombre").fill(name);
  await dialog("Guardar").click();
  await status("Guardado");
};
const relaunch = async (options) => {
  app = await launch(box, options);
  page = app.page;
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

await step("de abrir la app a escribir: un clic", async () => {
  await button("Más plantillas").click();
  await shot("1-inicio");
  await button("Menos plantillas").click();
  await page.locator(".template").first().click();
  await paper().waitFor();
  await page.keyboard.type("Primera frase");
  await page.locator(".document-name", { hasText: "Documento1" }).waitFor();
  assert.equal(await paper().innerText(), "Primera frase");
});

await step("matar el proceso no pierde el borrador", async () => {
  await status("Borrador");
  await app.kill();
  await relaunch();
  await page.locator(".recent-name", { hasText: "Documento1" }).click();
  await paper().getByText("Primera frase").waitFor();
});

await step("cerrar sin guardar pregunta: cancelar, guardar y no guardar", async () => {
  await menu(/^Cerrar documento/);
  await page.getByText("¿Guardar los cambios de «Documento1»?").waitFor();
  await page.waitForTimeout(300);
  await shot("2-cerrar");
  await dialog("Cancelar").click();
  await menu(/^Cerrar documento/);
  await dialog("Guardar").click();
  await page.getByLabel("Nombre").fill("Con nombre");
  await dialog("Guardar").click();
  await home();
  assert.match(readZip(join(box.documents, "Con nombre.leaf"))["main.tex"].toString(), /Primera frase/);

  await create("Documento en blanco");
  await page.keyboard.type("esto sobra");
  await menu(/^Cerrar documento/);
  await dialog("No guardar").click();
  await home();
  assert.equal(await page.locator(".recent-name", { hasText: "Documento" }).count(), 0);

  await create("Carta");
  await menu(/^Cerrar documento/);
  await home(); // Sin tocar nada no hay nada que preguntar.
});

const names = await app.invoke(page, "templates");
assert.equal(names.length, 8);
for (const { id, name } of names) {
  await step(`plantilla ${name}: crear, escribir, compilar, guardar y reabrir`, async () => {
    if (!(await page.getByRole("heading", { name: "Nuevo" }).isVisible())) {
      await menu(/^Cerrar documento/);
      await home();
    }
    await create(name);
    await pdf();
    // Un párrafo normal: no un título ni un bloque protegido.
    const target = paper().locator("p").last();
    await target.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" añadido a mano");
    await page.waitForTimeout(600);
    await pdf();
    await page.waitForTimeout(400);
    await shot(`plantilla-${id}`);
    await save(`Prueba ${name}`);
    await menu(/^Cerrar documento/);
    await home();
    await page.locator(".recent-name", { hasText: `Prueba ${name}` }).click();
    // Puede quedar lejos de la pantalla, sin pintar: basta con que esté en la página.
    await paper().getByText("añadido a mano").waitFor({ state: "attached" });
    await pdf();
    const state = await app.invoke(page, "preview_state");
    assert.ok(state.flow, "sin datos de posición");
    await menu(/^Cerrar documento/);
    await home();
  });
}

await step("un proyecto con capítulos e imagen pasa a .leaf completo", async () => {
  const folder = join(box.documents, "proyecto");
  mkdirSync(join(folder, "partes"), { recursive: true });
  const image = readFileSync(resolve(import.meta.dirname, "../src/assets/templates/letter.png"));
  writeFileSync(join(folder, "foto.png"), image);
  writeFileSync(join(folder, "ajeno.txt"), "no es del documento");
  writeFileSync(join(folder, "partes", "uno.tex"), "\\section{Capítulo suelto}\nTexto del capítulo.\n\n\\includegraphics[width=3cm]{foto}\n");
  writeFileSync(
    join(folder, "principal.tex"),
    "\\documentclass{article}\n\\usepackage{graphicx}\n\\begin{document}\nTexto inicial.\n\n\\include{partes/uno}\n\\end{document}\n",
  );
  // Abrir el capítulo abre el documento entero.
  await app.open(join(folder, "partes", "uno.tex"));
  await page.locator(".document-name", { hasText: "principal" }).waitFor();
  await pdf();
  await menu(/^Guardar como…/);
  await page.getByLabel("Nombre").fill("Completo");
  await dialog("Guardar").click();
  await page.locator(".document-name", { hasText: "Completo" }).waitFor();
  await pdf();
  const files = readZip(join(box.documents, "Completo.leaf"));
  assert.deepEqual(Object.keys(files).sort(), ["foto.png", "partes/uno.tex", "principal.tex"]);
  assert.deepEqual(files["foto.png"], image);
  await button("Código").click();
  await page.locator(".files button", { hasText: "partes/uno.tex" }).click();
  await page.locator(".code-view", { hasText: "Texto del capítulo" }).waitFor();
  await shot("3-archivos");
  await button("Edición").click();
});

await step("el .leaf se descomprime con Windows y compila fuera de OpenLeaf", async () => {
  const target = join(box.home, "fuera");
  mkdirSync(target);
  const copy = join(target, "Completo.zip");
  writeFileSync(copy, readFileSync(join(box.documents, "Completo.leaf")));
  const expand = spawnSync("powershell", ["-NoProfile", "-Command", `Expand-Archive -LiteralPath '${copy}' -DestinationPath '${target}'`]);
  assert.equal(expand.status, 0, String(expand.stderr));
  const tex = process.env.OPENLEAF_TEX ?? join(process.env.LOCALAPPDATA, "OpenLeaf/tex/bin/windows");
  const path = existsSync(tex) ? `${tex};${process.env.PATH}` : process.env.PATH;
  const run = spawnSync("latexmk", ["-pdf", "-interaction=nonstopmode", "principal.tex"], { cwd: target, env: { ...process.env, PATH: path, Path: path } });
  assert.equal(run.status, 0, String(run.stdout).slice(-600));
  assert.ok(existsSync(join(target, "principal.pdf")));
});

await step("un zip de otro editor se abre, se edita y se guarda", async () => {
  const zip = join(box.documents, "Desde otro editor.zip");
  const note = Buffer.from("% estilo propio\n");
  writeZip(zip, {
    "propio.sty": note,
    "main.tex": "\\documentclass{article}\n\\usepackage{propio}\n\\begin{document}\nVengo de fuera\n\\end{document}\n",
  });
  await app.open(zip);
  await paper().getByText("Vengo de fuera").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" y sigo aquí");
  await status("Guardado");
  const files = readZip(zip);
  assert.match(files["main.tex"].toString(), /Vengo de fuera y sigo aquí/);
  assert.deepEqual(files["propio.sty"], note);
  await pdf();
});

await step("guardar como plantilla y crear con ella", async () => {
  await menu(/^Guardar como plantilla/);
  await page.getByLabel("Nombre").fill("Mi plantilla");
  await dialog("Guardar").click();
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await menu(/^Cerrar documento/);
  await home();
  await button("Más plantillas").click();
  const own = page.locator(".template", { hasText: "Mi plantilla" });
  await own.locator("img").evaluate((img) => img.decode());
  await shot("4-plantilla-propia");
  await own.click();
  await paper().getByText("Vengo de fuera y sigo aquí").waitFor();
  await pdf(); // Necesita propio.sty, que viaja con la plantilla.
  await menu(/^Cerrar documento/);
  await home();
  await button("Más plantillas").click();
  await page.locator(".template-slot", { hasText: "Mi plantilla" }).hover();
  await button("Eliminar la plantilla Mi plantilla").click();
  await dialog("Eliminar").click();
  await own.waitFor({ state: "detached" });
});

await step("segundo documento en otra ventana, sin mezclarse", async () => {
  await page.locator(".recent-name", { hasText: "Con nombre" }).click();
  await paper().getByText("Primera frase").waitFor();
  await pdf();
  const opening = app.context.waitForEvent("page");
  await menu(/^Nuevo/);
  const second = await opening;
  await second.getByRole("heading", { name: "Nuevo" }).waitFor();
  // Uno ya abierto no se abre dos veces.
  await second.locator(".recent-name", { hasText: "Con nombre" }).click();
  await second.waitForTimeout(500);
  assert.ok(await second.getByRole("heading", { name: "Nuevo" }).isVisible());
  await second.locator(".template", { hasText: "Carta" }).click();
  await second.locator(".page-text").waitFor();
  await second.getByText("PDF al día").waitFor({ timeout: 90_000 });
  const ids = await Promise.all([page, second].map((each) => app.invoke(each, "preview_state")));
  assert.notEqual(ids[0].id, ids[1].id);
  await paper().getByText("Primera frase").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" y la segunda");
  await status("Guardado");
  await second.locator(".page-text", { hasText: "Estimado equipo" }).waitFor();
  assert.equal(await second.locator(".page-text", { hasText: "Primera frase" }).count(), 0);
  // La segunda se cierra sola; la primera sigue viva.
  const closed = second.waitForEvent("close");
  await second.getByRole("button", { name: "Cerrar", exact: true }).first().click();
  await closed;
  assert.match(readZip(join(box.documents, "Con nombre.leaf"))["main.tex"].toString(), /Primera frase y la segunda/);
  await pdf();
});

await step("doble clic en un .leaf: se abre directamente", async () => {
  assert.ok(await app.close(), "la ventana no se cerró");
  await relaunch({ file: join(box.documents, "Con nombre.leaf") });
  await paper().getByText("Primera frase y la segunda").waitFor();
  await menu(/^Cerrar documento/);
  await home();
  await shot("5-inicio-final");
});

if (app.errors.length) results.push([false, `errores de consola: ${app.errors.join(" | ")}`]);
await app.close();
await box.clean();
const failed = results.filter(([ok]) => !ok);
console.log(`${results.length - failed.length}/${results.length} pasos correctos`);
for (const [, name] of failed) console.log("  -", name);
process.exitCode = failed.length ? 1 : 0;
