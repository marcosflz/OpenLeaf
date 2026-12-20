// Revisar una propuesta trozo a trozo: en la página, en la lista del panel y con el teclado.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, sandbox } from "./app.mjs";
import { cv } from "./cv.mjs";

process.env.OPENLEAF_ASSISTANT_FAKE = "1";
const box = sandbox();
const file = join(box.documents, "propuesta.tex");
const before = String.raw`\documentclass{article}
\begin{document}
El primer párrafo habla de una cosa concreta y termina aquí.

El segundo no cambia.

\begin{itemize}
\item Uno
\item Dos
\end{itemize}
\end{document}
`;
writeFileSync(file, before);
const app = await launch(box, { file });
const { page } = app;
const results = [];
const shot = (name) => process.env.SHOTS && page.screenshot({ path: join(process.env.SHOTS, `revision-${name}.png`) });
async function step(name, run) {
  try {
    await run();
    results.push([true, name]);
    console.log(`ok    ${name}`);
  } catch (error) {
    results.push([false, name]);
    await shot(`fallo-${results.length}`);
    console.log(`FALLO ${name}\n      ${String(error).split("\n").slice(0, 60).join("\n      ")}`);
  }
}
const paper = page.locator(".page-text");
const pane = page.getByRole("complementary", { name: "Asistente" });
const changes = pane.getByRole("region", { name: "Cambios propuestos" });
const rows = changes.getByRole("listitem");
const tex = () => readFileSync(file, "utf8").replace(/\r\n/g, "\n");
const saved = async (check) => {
  for (let i = 0; i < 60; i++) {
    if (check(tex())) return;
    await page.waitForTimeout(250);
  }
  assert.fail(`el archivo no llega a tener lo esperado:\n${tex().slice(-1800)}`);
};
const propose = async (text) => {
  await pane.getByLabel("Mensaje para el asistente").fill(`Propón:\n${text}`);
  await pane.getByRole("button", { name: "Enviar" }).click();
  await changes.waitFor();
  await rows.first().waitFor();
};

await page.getByText("PDF al día").waitFor({ timeout: 120_000 });
await page.getByRole("button", { name: "Asistente", exact: true }).click();

await step("cada retoque es un cambio aparte", async () => {
  await propose(
    before
      .replace("una cosa concreta", "otra cosa")
      .replace("\\item Dos", "\\item Nuevo\n\\item Dos")
      .replace("\\end{document}", "\nUn final.\n\\end{document}"),
  );
  assert.equal(await rows.count(), 3);
  await changes.getByText("1 de 3").waitFor();
  await shot("trozos");
});

await step("se acepta uno, se descarta otro y el resto sigue pendiente", async () => {
  await rows.filter({ hasText: "Nuevo" }).getByRole("button", { name: "Aceptar este cambio (lista)" }).click();
  await changes.getByText(/de 2/).waitFor();
  await saved((text) => text.includes("\\item Nuevo"));
  assert.ok(!tex().includes("otra cosa") && !tex().includes("Un final."));
  await rows.filter({ hasText: "Un final." }).getByRole("button", { name: "Descartar este cambio (lista)" }).click();
  await changes.getByText("1 de 1").waitFor();
  await paper.getByRole("button", { name: "Aceptar este cambio" }).click();
  await changes.waitFor({ state: "detached" });
  await saved((text) => text.includes("habla de otra cosa y termina"));
  assert.ok(!tex().includes("Un final."));
});

await step("con el teclado se decide y se pasa al siguiente", async () => {
  await propose(tex().replace("El segundo no cambia.", "Antes.\n\nEl segundo no cambia.\n\nDespués."));
  await changes.getByText("1 de 2").waitFor();
  await changes.getByRole("button", { name: "Cambio siguiente" }).click();
  await changes.getByText("2 de 2").waitFor();
  await page.keyboard.press("Alt+ArrowUp");
  await changes.getByText("1 de 2").waitFor();
  await page.keyboard.press("Control+Enter");
  await changes.getByText("1 de 1").waitFor();
  await page.keyboard.press("Control+Backspace");
  await changes.waitFor({ state: "detached" });
  await saved((text) => text.includes("Antes.") && !text.includes("Después."));
});

await step("un documento rehecho a dos columnas también va por partes", async () => {
  await propose(cv);
  assert.ok((await rows.count()) > 8, `solo hay ${await rows.count()} cambios`);
  await rows.filter({ hasText: "Preámbulo" }).waitFor();
  await page.waitForTimeout(400);
  await shot("columnas");
  await rows.filter({ hasText: "Este perfil se ha escrito" }).getByRole("button", { name: "Aceptar este cambio (lista)" }).click();
  // Trae el preámbulo consigo y deja el armazón de las columnas.
  await saved((text) => text.includes("Este perfil") && text.includes("\\titleformat") && text.includes("{12.3cm}"));
  assert.ok(!tex().includes("Última tarea."));
  assert.equal(await rows.filter({ hasText: "Preámbulo" }).count(), 0);
  await rows.filter({ hasText: "Esperanto" }).getByRole("button", { name: "Descartar este cambio (lista)" }).click();
  await shot("columnas-a-medias");
  await changes.getByRole("button", { name: "Aceptar todo" }).click();
  await changes.waitFor({ state: "detached" });
  await saved((text) => text.includes("Última tarea.") && !text.includes("Esperanto") && !text.includes("El segundo no cambia."));
  await page.getByText("PDF al día").waitFor({ timeout: 60_000 });
  await page.waitForTimeout(600);
  await shot("columnas-aceptado");
});

await step("descartar lo que queda conserva lo aceptado", async () => {
  await propose(tex().replace("OFICIO DE EJEMPLO", "OTRO OFICIO").replace("Otra tarea.", "Tarea distinta.").replace("Castellano", "Gallego"));
  const count = await rows.count();
  assert.ok(count >= 2, `hay ${count}`);
  await rows.first().getByRole("button", { name: "Aceptar este cambio (lista)" }).click();
  await changes.getByText(new RegExp(`de ${count - 1}`)).waitFor();
  const kept = tex;
  await changes.getByRole("button", { name: "Descartar todo" }).click();
  await changes.waitFor({ state: "detached" });
  await page.waitForTimeout(1500);
  assert.equal(["OTRO OFICIO", "Tarea distinta.", "Gallego"].filter((text) => kept().includes(text)).length, 1);
});

console.log(`errores de la página: ${app.errors.length ? app.errors : "ninguno"}`);
console.log(`${results.filter(([ok]) => ok).length}/${results.length} pasos correctos`);
await app.close();
await box.clean();
process.exitCode = results.every(([ok]) => ok) && !app.errors.length ? 0 : 1;
