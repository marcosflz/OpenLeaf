// Adjuntos del asistente: botón +, pegar con Ctrl+V y arrastrar. Con el agente simulado, que
// pone en el documento la imagen adjunta; al aceptar, la imagen pasa a ser del documento.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, sandbox } from "./app.mjs";

process.env.OPENLEAF_ASSISTANT_FAKE = "1";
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
const pane = page.getByRole("complementary", { name: "Asistente" });
const pending = pane.getByRole("list", { name: "Adjuntos del mensaje" });
const message = pane.getByLabel("Mensaje para el asistente");
const id = async () => (await app.invoke(page, "preview_state")).id;

await step("el botón + abre el selector y el adjunto se puede quitar", async () => {
  await page.locator(".template", { hasText: "Documento en blanco" }).click();
  await page.locator(".page-text").waitFor();
  await page.keyboard.type("Texto.");
  await page.getByText("PDF al día").waitFor({ timeout: 60_000 });
  await page.getByRole("button", { name: "Asistente", exact: true }).click();
  await message.waitFor();
  // El diálogo nativo no se puede manejar desde aquí: se le da al selector lo que elegiría.
  await pane.getByRole("button", { name: "Adjuntar archivos" }).waitFor();
  const csv = join(box.home, "datos.csv");
  writeFileSync(csv, "a,b\n1,2\n");
  await pane.locator("input[type=file]").setInputFiles(csv);
  await pending.getByText("datos.csv").waitFor();
  await pending.getByText("1 KB").or(pending.getByText("8 B")).first().waitFor();
  await pending.getByRole("button", { name: "Quitar datos.csv" }).click();
  await pending.waitFor({ state: "detached" });
});

await step("Ctrl+V con una captura la adjunta", async () => {
  await message.click();
  await message.evaluate(async (box) => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 40, height: 30 });
    const context = canvas.getContext("2d");
    context.fillStyle = "#0F6CBD";
    context.fillRect(0, 0, 40, 30);
    const blob = await new Promise((done) => canvas.toBlob(done, "image/png"));
    const data = new DataTransfer();
    data.items.add(new File([blob], "image.png", { type: "image/png" }));
    box.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await pending.getByText(/^captura-\d{8}-\d{6}\.png$/).waitFor();
  assert.equal(await pending.locator("img").count(), 1, "la imagen se ve en miniatura");
});

await step("arrastrar un archivo al panel lo adjunta", async () => {
  await pane.evaluate((target) => {
    const data = new DataTransfer();
    data.items.add(new File(["Notas de la reunión"], "notas.txt", { type: "text/plain" }));
    for (const type of ["dragenter", "dragover", "drop"]) {
      target.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }));
    }
  });
  await pending.getByText("notas.txt").waitFor();
  assert.equal(await pending.locator("li").count(), 2);
});

await step("el mensaje lleva los adjuntos y el agente los tiene en su copia", async () => {
  await message.fill("Pon la imagen al final.");
  await page.keyboard.press("Enter");
  await pending.waitFor({ state: "detached" });
  const sent = pane.locator(".assistant-message.user").last();
  await sent.getByRole("list", { name: "Adjuntos" }).getByText("notas.txt").waitFor();
  assert.match(await sent.innerText(), /Pon la imagen al final\./);
  assert.doesNotMatch(await sent.innerText(), /carpeta del documento/, "la nota para el agente no se ve");
  await pane.getByText(/He recibido: captura-.*\.png, notas\.txt\./).waitFor();
});

await step("al aceptar, la imagen pasa al documento y compila", async () => {
  const changes = pane.getByRole("region", { name: "Cambios propuestos" });
  await changes.getByRole("button", { name: "Aceptar los cambios" }).click();
  await changes.waitFor({ state: "detached" });
  const files = (await app.invoke(page, "files", { id: await id(), all: false })).files.map((file) => file.name);
  assert.ok(files.some((name) => /^adjuntos\/captura-.*\.png$/.test(name)), files.join(", "));
  assert.ok(!files.some((name) => name.includes("notas.txt")), "lo que no se usa no entra en el documento");
  const source = await app.invoke(page, "source", { id: await id() });
  assert.match(source, /\\includegraphics\[width=0\.5\\linewidth\]\{adjuntos\/captura-/);
  await page.waitForTimeout(500);
  await page.getByText("PDF al día").waitFor({ timeout: 60_000 });
  assert.equal(await page.locator(".status-bar").getByText(/error/i).count(), 0);
});

await step("una conversación nueva olvida los adjuntos", async () => {
  await pane.getByRole("button", { name: "Conversación nueva" }).click();
  await message.fill("Hola.");
  await page.keyboard.press("Enter");
  await pane.getByText("He añadido un párrafo al final.").waitFor();
});

console.log(`errores de la página: ${app.errors.length ? app.errors.join("\n") : "ninguno"}`);
if (app.errors.length) results.push(false);
await app.close();
await box.clean();
console.log(`${results.filter(Boolean).length}/${results.length} pasos correctos`);
process.exitCode = results.every(Boolean) ? 0 : 1;
