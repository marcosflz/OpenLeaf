// Otros agentes en el panel del asistente. Un «claude» de mentira, delante en el PATH, recibe la
// configuración de verdad, usa el servidor MCP de verdad y cambia la copia del documento.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { launch, sandbox } from "./app.mjs";

process.env.OPENLEAF_ASSISTANT_FAKE = "1";
const box = sandbox();
const bin = join(box.home, "programas con espacio");
mkdirSync(bin);
writeFileSync(join(bin, "claude.cmd"), `@"${process.execPath}" "%~dp0claude.mjs" %*\r\n`);
writeFileSync(
  join(bin, "claude.mjs"),
  `import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const config = process.argv[process.argv.indexOf("--mcp-config") + 1];
const { command, args } = JSON.parse(readFileSync(config, "utf8")).mcpServers.openleaf;
const main = () => readFileSync("main.tex", "utf8");
console.log("LISTO " + process.stdout.columns + " columnas");
const server = spawn(command, args, { stdio: ["pipe", "pipe", "inherit"] });
let next = 0;
const waiting = new Map();
createInterface({ input: server.stdout }).on("line", (line) => {
  const message = JSON.parse(line);
  waiting.get(message.id)?.(message.result);
});
const send = (body) => server.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...body }) + "\\n");
const ask = (method, params) => new Promise((done) => {
  waiting.set(++next, done);
  send({ id: next, method, params });
});
createInterface({ input: process.stdin }).on("line", async (line) => {
  if (line === "mcp") {
    await ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "prueba", version: "1" } });
    send({ method: "notifications/initialized" });
    const { tools } = await ask("tools/list", {});
    console.log("HERRAMIENTAS " + tools.map((tool) => tool.name).sort().join(" "));
    const page = await ask("tools/call", { name: "check_page", arguments: {} });
    console.log("PAGINA " + page.content[0].text.slice(0, 40));
    const view = await ask("tools/call", { name: "view_page", arguments: {} });
    console.log("IMAGEN " + view.content.map((part) => part.type).join("+"));
  } else if (line.startsWith("pon ")) {
    writeFileSync("main.tex", main().replace("\\\\end{document}", "\\n" + line.slice(4) + "\\n\\\\end{document}"));
    console.log("HECHO");
  } else if (line.startsWith("tiene ")) console.log(main().includes(line.slice(6)) ? "SI ESTA" : "NO ESTA");
  else if (line === "adios") process.exit(0);
});
`,
);
process.env.PATH = bin + delimiter + process.env.PATH;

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
    console.log(await screen.innerText().catch(() => ""));
  }
}
const pane = page.getByRole("complementary", { name: "Asistente" });
const screen = pane.locator(".xterm-rows");
const says = (text) =>
  page.waitForFunction(
    (text) => document.querySelector(".xterm-rows")?.textContent.replace(/\u00a0/g, " ").includes(text),
    text,
    { timeout: 90_000 },
  );
const type = async (text) => {
  await pane.locator(".xterm-helper-textarea").focus();
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
};
const choose = async (name) => {
  await pane.getByRole("combobox", { name: "Quién atiende" }).click();
  await page.getByRole("option", { name, exact: true }).click();
};

await step("Claude Code se elige en el panel y se abre ahí mismo", async () => {
  await page.locator(".template", { hasText: "Documento en blanco" }).click();
  await page.locator(".page-text").waitFor();
  await page.keyboard.type("Texto de la persona.");
  await page.getByText("PDF al día").waitFor({ timeout: 60_000 });
  await page.getByRole("button", { name: "Asistente", exact: true }).click();
  await choose("Claude Code");
  await says("LISTO");
});

await step("recibe las herramientas de OpenLeaf por MCP, con imágenes", async () => {
  await type("mcp");
  await says("check_page compile");
  await says("PAGINA Página de edición");
  await says("IMAGEN text+image");
});

await step("su copia sigue lo que escribe la persona", async () => {
  await page.locator(".page-text").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" Y algo nuevo.");
  await page.waitForTimeout(2500);
  await type("tiene algo nuevo");
  await says("SI ESTA");
});

await step("lo que cambia se revisa en la página y se acepta", async () => {
  await type("pon Primer cambio.");
  await pane.getByText("Cambios propuestos").waitFor({ timeout: 15_000 });
  await page.screenshot({ path: join(process.env.SHOTS ?? box.home, "harness-claro.png") });
  await pane.getByRole("button", { name: "Aceptar los cambios" }).click();
  await pane.getByText("Cambios propuestos").waitFor({ state: "detached" });
  await page.locator(".page-text", { hasText: "Primer cambio." }).waitFor();
  await page.waitForTimeout(3500);
  assert.equal(await pane.getByText("Cambios propuestos").count(), 0, "no se vuelve a proponer");
});

await step("lo descartado también se quita de su copia", async () => {
  await type("pon Segundo cambio.");
  await pane.getByText("Cambios propuestos").waitFor({ timeout: 15_000 });
  await pane.getByRole("region", { name: "Cambios propuestos" }).getByRole("button", { name: "Descartar" }).click();
  await pane.getByText("Cambios propuestos").waitFor({ state: "detached" });
  await type("tiene Segundo");
  await says("NO ESTA");
  await type("tiene Primer cambio");
  assert.equal(await page.locator(".page-text", { hasText: "Segundo cambio." }).count(), 0);
});

await step("al cerrar el panel sigue en marcha y al abrirlo está donde estaba", async () => {
  await pane.getByRole("button", { name: "Cerrar el asistente" }).click();
  await page.getByRole("button", { name: "Asistente", exact: true }).click();
  await says("NO ESTA");
  await type("tiene Texto de la persona");
  await page.waitForFunction(() => document.querySelector(".xterm-rows").textContent.match(/SI.ESTA/g)?.length >= 2);
});

await step("un archivo pegado llega a la copia y su ruta se escribe", async () => {
  await pane.locator(".xterm-helper-textarea").evaluate((target) => {
    const data = new DataTransfer();
    data.items.add(new File(["a,b"], "datos.csv", { type: "text/csv" }));
    target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await says("adjuntos/datos.csv");
  await page.keyboard.press("Enter");
});

await step("al terminar se puede abrir otra vez, y el de OpenLeaf sigue ahí", async () => {
  await type("adios");
  await pane.getByText("Claude Code ha terminado.").waitFor();
  await pane.getByRole("button", { name: "Abrir otra vez" }).click();
  await says("LISTO");
  await choose("OpenLeaf");
  await pane.getByLabel("Mensaje para el asistente").waitFor();
});

await step("una consola normal, en la carpeta de la copia", async () => {
  await choose("Terminal");
  await says("PS ");
  await type("(Get-Item main.tex).Name.ToUpper()");
  await says("MAIN.TEX");
});

await step("al volver al inicio los programas terminan", async () => {
  // Un proceso con la carpeta de la copia abierta impide renombrarla.
  const documents = join(box.home, "datos", "documents");
  const copy = readdirSync(documents).map((name) => join(documents, name, "assistant")).find(existsSync);
  const free = () => {
    try {
      renameSync(copy, copy + "-libre");
      renameSync(copy + "-libre", copy);
      return true;
    } catch {
      return false;
    }
  };
  assert.equal(free(), false, "el terminal está en la copia");
  await app.invoke(page, "close_document", { discard: false });
  for (let i = 0; i < 40 && !free(); i++) await page.waitForTimeout(250);
  assert.ok(free(), "ya no hay nadie en la copia");
});

await step("con un programa abierto la ventana se cierra igual", async () => {
  const file = join(box.documents, "guardado.tex");
  writeFileSync(file, "\\documentclass{article}\n\\begin{document}\nHola.\n\\end{document}\n");
  await app.open(file);
  await page.getByRole("button", { name: "Asistente", exact: true }).click();
  await says("PS ");
  assert.ok(await app.close(), "se cierra sin forzarla");
});

if (app.errors.length) console.log("errores de la página:", app.errors);
console.log(`${results.filter(Boolean).length}/${results.length}`);
await box.clean();
process.exit(results.every(Boolean) && !app.errors.length ? 0 : 1);
