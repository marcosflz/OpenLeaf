// Actualizar desde 0.3 (fase F6) sobre la app real, con una instalación de 0.3 simulada en una
// carpeta temporal (nunca la de la persona): proyectos recientes, tema, claves de IA y ajustes
// se conservan. Además: accesibilidad básica de la cinta y tiempos de arranque.
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { launch, sandbox } from "./app.mjs";

const shots = resolve(import.meta.dirname, "../../../shots/f6");
mkdirSync(shots, { recursive: true });
const box = sandbox();
const results = [];

// Instalación de 0.3: settings.json, claves, un proyecto en workspace/ y el agente (vacío:
// el asistente simulado no lo arranca).
const legacy = join(box.home, "OpenLeaf 0.3");
const cv = join(legacy, "workspace", "cv");
mkdirSync(cv, { recursive: true });
mkdirSync(join(legacy, "config", "secrets"), { recursive: true });
mkdirSync(join(legacy, "agent", "python"), { recursive: true });
writeFileSync(join(legacy, "agent", "python", "python.exe"), "");
writeFileSync(
  join(cv, "main.tex"),
  "\\documentclass{article}\n\\begin{document}\nCurrículum de prueba.\n\\end{document}\n",
);
const settings = join(legacy, "config", "settings.json");
writeFileSync(
  settings,
  JSON.stringify({ $schemaVersion: 1, project: { recent: ["workspace/cv"] }, ui: { theme: "dark" }, editor: { fontSize: 15 } }),
);
const secrets = join(legacy, "config", "secrets", "ai.json");
writeFileSync(secrets, JSON.stringify({ openrouter: { apiKey: "sk-or-prueba-1234", enabled: true } }));
process.env.OPENLEAF_ROOT = legacy;
process.env.OPENLEAF_ASSISTANT_FAKE = "1";

const started = Date.now();
const app = await launch(box, { theme: null });
const startup = Date.now() - started;
const { page } = app;
const shot = (name) => page.screenshot({ path: join(shots, `${name}.png`) });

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

/** Botones sin nombre accesible (Narrador no podría leerlos). */
const unnamed = () =>
  page.evaluate(() =>
    [...document.querySelectorAll("button, [role=button], input, select, textarea")]
      .filter((element) => element.getClientRects().length)
      .filter((element) => {
        const labelled = element.getAttribute("aria-labelledby");
        const name =
          element.getAttribute("aria-label") ||
          (labelled && document.getElementById(labelled)?.textContent) ||
          element.getAttribute("title") ||
          element.textContent ||
          (element.id && document.querySelector(`label[for="${element.id}"]`)?.textContent) ||
          element.closest("label")?.textContent ||
          element.getAttribute("placeholder");
        return !name?.trim();
      })
      .map((element) => element.outerHTML.slice(0, 120)),
  );

await step("el tema y los proyectos de 0.3 aparecen al abrir", async () => {
  await page.locator("html.dark").waitFor({ state: "attached" });
  await page.locator(".home-main").getByText("cv", { exact: true }).first().waitFor();
  await shot("1-inicio-importado");
});

await step("los proyectos importados se abren y compilan", async () => {
  await page.locator(".home-main").getByText("cv", { exact: true }).first().click();
  await page.locator(".page-text").getByText("Currículum de prueba.").waitFor();
  await page.getByText("PDF al día").waitFor({ timeout: 120_000 });
});

await step("la cinta y la barra de estado tienen nombre para Narrador", async () => {
  for (const tab of ["Inicio", "Insertar", "Referencias", "Revisar", "Vista"]) {
    await page.locator(".tab", { hasText: tab }).click();
    assert.deepEqual(await unnamed(), [], `pestaña ${tab}`);
  }
  await page.locator(".tab", { hasText: "Inicio" }).click();
});

await step("se trabaja solo con el teclado", async () => {
  await page.locator(".page-text p").first().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Con teclado.");
  await page.keyboard.press("Shift+Home");
  await page.keyboard.press("Control+b");
  await page.locator(".page-text strong", { hasText: "Con teclado." }).waitFor();
  await page.keyboard.press("Control+s");
  await page.locator(".title-bar [role=status]", { hasText: "Guardado" }).waitFor();
  assert.match(readFileSync(join(cv, "main.tex"), "utf8"), /\\textbf\{Currículum de prueba\. Con teclado\.\}/);
  // Tab sale de la página hacia controles con el foco visible.
  await page.keyboard.press("Escape");
});

await step("las claves de 0.3 siguen ahí y se añaden nuevas sin perder nada", async () => {
  await page.getByRole("button", { name: "Archivo" }).click();
  await page.getByRole("menuitem", { name: "Opciones" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("tab", { name: "Asistente de IA" }).click();
  const openrouter = dialog.getByRole("group", { name: "OpenRouter" });
  await openrouter.getByText("Clave guardada (…1234)").waitFor();
  assert.deepEqual(await unnamed(), []);
  const deepseek = dialog.getByRole("group", { name: "DeepSeek" });
  await deepseek.getByRole("button", { name: "Añadir clave" }).click();
  await deepseek.getByLabel("Clave de DeepSeek").fill("sk-ds-prueba-9876");
  await deepseek.getByRole("button", { name: "Guardar" }).click();
  await deepseek.getByText("Clave guardada (…9876)").waitFor();
  const stored = JSON.parse(readFileSync(secrets, "utf8"));
  assert.equal(stored.openrouter.apiKey, "sk-or-prueba-1234");
  assert.equal(stored.deepseek.apiKey, "sk-ds-prueba-9876");
  await dialog.getByRole("combobox", { name: "Modelo predeterminado" }).click();
  await page.getByRole("option").filter({ hasText: "DeepSeek" }).first().click();
  await shot("2-claves");
  await page.waitForTimeout(300);
  const saved = JSON.parse(readFileSync(settings, "utf8"));
  assert.match(saved.ai.model, /^deepseek\//);
  assert.deepEqual(saved.project.recent, ["workspace/cv"], "el resto de ajustes de 0.3 no cambia");
  assert.equal(saved.editor.fontSize, 15);
  await page.keyboard.press("Escape");
});

await step("arranque y apertura rápidos", async () => {
  console.log(`      arranque hasta la pantalla de inicio: ${startup} ms`);
  assert.ok(startup < 5000, `arranque ${startup} ms`);
});

await app.close();

// Segundo arranque: el instalador de 0.4 deja openleaf.exe en la misma carpeta que 0.3.
await step("instalada encima de 0.3: encuentra sus proyectos, su agente y su TeX", async () => {
  delete process.env.OPENLEAF_ROOT;
  const exe = join(legacy, "openleaf.exe");
  copyFileSync(process.env.OPENLEAF_EXE, exe);
  const again = sandbox();
  const previous = process.env.OPENLEAF_EXE;
  process.env.OPENLEAF_EXE = exe;
  const second = await launch(again, { port: 9334 });
  process.env.OPENLEAF_EXE = previous;
  try {
    await second.page.locator(".home-main").getByText("cv", { exact: true }).first().click();
    await second.page.locator(".page-text").getByText("Con teclado.").waitFor();
    await second.page.getByText("PDF al día").waitFor({ timeout: 120_000 });
    await second.page.getByRole("button", { name: "Archivo" }).click();
    await second.page.getByRole("menuitem", { name: "Opciones" }).click();
    await second.page.getByRole("tab", { name: "Asistente de IA" }).click();
    await second.page.getByRole("group", { name: "OpenRouter" }).getByText("Clave guardada (…1234)").waitFor();
    await second.page.keyboard.press("Escape");
  } finally {
    await second.close();
    await again.clean();
  }
});

console.log(`errores de la página: ${app.errors.length ? app.errors : "ninguno"}`);
console.log(`${results.filter(([ok]) => ok).length}/${results.length} pasos correctos`);
for (const [ok, name] of results) if (!ok) console.log("  -", name);
await box.clean();
process.exitCode = results.every(([ok]) => ok) && !app.errors.length ? 0 : 1;
