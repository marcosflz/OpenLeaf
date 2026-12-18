// Objetos (fase F4) sobre la app real: un informe con tabla, figura, ecuación, índice,
// referencias, cita y bibliografía hecho sin abrir el código. Capturas en shots/f4.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { launch, sandbox } from "./app.mjs";
import { readZip } from "./zip.mjs";

const shots = resolve(import.meta.dirname, "../../../shots/f4");
mkdirSync(shots, { recursive: true });
const box = sandbox();
const results = [];
const app = await launch(box);
const { page } = app;

const shot = (name) => page.screenshot({ path: join(shots, `${name}.png`) });
const paper = () => page.locator(".page-text");
const dialog = () => page.getByRole("dialog");
const main = join(box.documents, "Informe F4.leaf");
const files = () => readZip(main);
const tex = () => files()["main.tex"].toString();
const status = (text) => page.locator(".title-bar [role=status]", { hasText: text }).waitFor();
const compiled = async () => {
  await status("Guardado");
  await page.waitForTimeout(300);
  await page.getByText("PDF al día").waitFor({ timeout: 120_000 });
};
const tab = (name) => page.locator(".tab", { hasText: name }).click();
const ribbon = (name) => page.locator(".ribbon").getByRole("button", { name, exact: true });
let codeOpened = 0;

async function step(name, run) {
  try {
    await run();
    results.push([true, name]);
    console.log("ok   ", name);
  } catch (error) {
    results.push([false, name]);
    console.log("FALLO", name, "\n", String(error.stack ?? error).slice(0, 1200));
    await shot(`fallo-${results.length}`).catch(() => undefined);
    try {
      writeFileSync(join(shots, `fallo-${results.length}.tex`), tex());
      const state = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke("preview_state"));
      writeFileSync(join(shots, `fallo-${results.length}.json`), JSON.stringify(state, null, 1));
    } catch {}
  }
}

/** PNG de prueba: un degradado, sin dependencias. */
function png(width, height) {
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x++) row.set([40 + (x * 200) / width, 90 + (y * 120) / height, 200], 1 + x * 3);
    rows.push(row);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Pega un archivo como lo haría el portapapeles del sistema. */
const pasteFile = (bytes, name, type) =>
  paper().evaluate(
    (dom, { bytes, name, type }) => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array(bytes)], name, { type }));
      dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    },
    { bytes: [...bytes], name, type },
  );

/** Coloca el cursor al final de un párrafo que contiene `text`. */
const endOf = async (text) => {
  await paper().locator("p", { hasText: text }).last().click();
  await page.keyboard.press("End");
};

// Si se abre el editor de LaTeX, la prueba no cumple su objetivo.
page.on("framenavigated", () => undefined);
const watchCode = setInterval(async () => {
  if (await page.getByText("Editar LaTeX").isVisible().catch(() => false)) codeOpened++;
}, 250);

await step("documento nuevo con un apartado", async () => {
  await page.locator(".template", { hasText: "Documento en blanco" }).click();
  await paper().waitFor();
  await page.keyboard.type("Introducción");
  await page.locator(".ribbon").getByRole("button", { name: "Título 1", exact: true }).click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("La instalación produce energía limpia.");
  await page.keyboard.press("Control+s");
  await page.getByLabel("Nombre").fill("Informe F4");
  await dialog().getByRole("button", { name: "Guardar" }).click();
  await compiled();
});

await step("tabla con la cuadrícula de Insertar", async () => {
  await endOf("energía limpia");
  await tab("Insertar");
  await ribbon("Tabla").click();
  await page.getByRole("button", { name: "3 filas, 2 columnas" }).click();
  const cells = [
    ["Mes", "Energía (kWh)"],
    ["Enero", "310"],
    ["Julio", "720"],
  ];
  for (const [r, row] of cells.entries()) {
    for (const [k, text] of row.entries()) await page.getByLabel(`Fila ${r + 1}, columna ${k + 1}`).fill(text);
  }
  await dialog().getByLabel("Título").fill("Producción mensual");
  await dialog().getByRole("button", { name: "Aceptar" }).click();
  await compiled();
  const text = tex();
  for (const part of ["\\begin{tabular}{|l|l|}", "\\textbf{Mes} & \\textbf{Energía (kWh)}", "Julio & 720", "\\caption{Producción mensual}", "\\label{tab:produccion-mensual}"]) {
    assert.ok(text.includes(part), `falta ${part}`);
  }
});

await step("editar la tabla: fila nueva sin ver el código", async () => {
  const table = paper().locator("[data-raw]").first();
  await table.dblclick();
  assert.equal(await page.getByLabel("Fila 2, columna 1").inputValue(), "Enero");
  await page.getByLabel("Fila 3, columna 2").click();
  await dialog().getByRole("button", { name: "Fila debajo" }).click();
  await page.getByLabel("Fila 4, columna 1").fill("Total");
  await page.getByLabel("Fila 4, columna 2").fill("1030");
  await dialog().getByRole("button", { name: "Aceptar" }).click();
  await compiled();
  assert.match(tex(), /Total & 1030/);
});

await step("imagen pegada con título", async () => {
  await endOf("energía limpia");
  await pasteFile(png(240, 160), "Panel solar.png", "image/png");
  await page.waitForFunction(() => document.querySelectorAll(".page-text [data-raw]").length >= 2);
  await compiled();
  assert.match(tex(), /\\includegraphics\[width=0\.8\\linewidth\]\{figuras\/panel-solar\.png\}/);
  assert.ok(files()["figuras/panel-solar.png"], "la imagen viaja dentro del .leaf");
  const figure = paper().locator("[data-raw]").nth(0);
  await figure.dblclick();
  await dialog().locator(".image-preview img").waitFor();
  assert.ok(await dialog().locator(".image-preview img").evaluate((img) => img.naturalWidth === 240), "se ve la imagen");
  await dialog().getByLabel("Título").fill("Panel en el tejado");
  await dialog().getByRole("button", { name: "Aceptar" }).click();
  await compiled();
  assert.match(tex(), /\\caption\{Panel en el tejado\}\n\\label\{fig:panel-solar\}/);
});

await step("ecuación con la paleta y vista previa", async () => {
  await paper().locator("p").last().click();
  await page.keyboard.press("Control+End");
  await tab("Insertar");
  await ribbon("Ecuación").click();
  await dialog().getByRole("button", { name: "Integral" }).click();
  const formula = dialog().getByLabel("Fórmula en LaTeX");
  assert.equal(await formula.inputValue(), "\\int_{a}^{b}");
  await formula.fill("E = \\int_{0}^{T} P(t)\\,dt");
  await dialog().locator(".equation-preview .katex").waitFor();
  await formula.fill("E = \\frac{");
  await dialog().locator(".equation-preview .error").waitFor();
  assert.ok(await dialog().getByRole("button", { name: "Aceptar" }).isDisabled(), "una fórmula rota no se acepta");
  await formula.fill("E = \\int_{0}^{T} P(t)\\,dt");
  await dialog().getByRole("button", { name: "Aceptar" }).click();
  await compiled();
  assert.match(tex(), /\\begin\{equation\}\nE = \\int_\{0\}\^\{T\} P\(t\)\\,dt\n\\label\{ec:1\}\n\\end\{equation\}/);
});

await step("referencia cruzada con el número real", async () => {
  await endOf("energía limpia");
  await page.keyboard.type(" Véase la tabla ");
  await tab("Referencias");
  await ribbon("Referencia cruzada").click();
  await dialog().getByRole("radio", { name: /Tabla .*Producción mensual/ }).check();
  await dialog().getByRole("button", { name: "Insertar" }).click();
  await page.keyboard.type(".");
  await compiled();
  assert.match(tex(), /Véase la tabla \\ref\{tab:produccion-mensual\}\./);
  await paper().locator("[data-number='\\\\ref{tab:produccion-mensual}']", { hasText: /^1$/ }).waitFor({ timeout: 30_000 });
});

await step("cita de una fuente nueva y bibliografía", async () => {
  await endOf("energía limpia");
  await page.keyboard.type(" Según ");
  await ribbon("Insertar cita").click();
  await dialog().getByLabel("Autor").fill("Pérez, Ana");
  await dialog().getByLabel("Título").fill("Energía solar en casa");
  await dialog().getByLabel("Año").fill("2021");
  await dialog().getByLabel("Editorial").fill("Ediciones Sol");
  await dialog().getByRole("button", { name: "Insertar" }).click();
  await page.getByText("Se ha añadido la bibliografía").waitFor();
  await compiled();
  const text = tex();
  assert.match(text, /Según \\cite\{perez2021\}/);
  assert.match(text, /\\bibliographystyle\{plain\}\n\\bibliography\{referencias\}/);
  const bib = files()["referencias.bib"]?.toString() ?? "";
  assert.match(bib, /@book\{perez2021,\n {2}author = \{Pérez, Ana\}/);
  await paper().locator("[data-number='\\\\cite{perez2021}']", { hasText: "[1]" }).waitFor({ timeout: 30_000 });
});

await step("vínculo sobre el texto seleccionado (Ctrl+K)", async () => {
  await paper().evaluate((dom) => {
    const walker = document.createTreeWalker(dom, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.data.indexOf("energía limpia");
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + "energía limpia".length);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      return;
    }
  });
  await page.keyboard.press("Control+k");
  assert.equal(await dialog().getByLabel("Texto que se muestra").inputValue(), "energía limpia");
  await dialog().getByLabel("Dirección").fill("https://example.org/solar");
  await dialog().getByRole("button", { name: "Aceptar" }).click();
  await compiled();
  assert.match(tex(), /\\href\{https:\/\/example\.org\/solar\}\{energía limpia\}/);
  assert.match(tex(), /\\usepackage\[hidelinks\]\{hyperref\}/);
});

await step("nota al pie y tabla de contenido", async () => {
  await endOf("Véase la tabla");
  await tab("Referencias");
  await ribbon("Insertar nota al pie").click();
  await dialog().getByLabel("Texto de la nota").fill("Datos de 2024.");
  await dialog().getByRole("button", { name: "Aceptar" }).click();
  await ribbon("Tabla de contenido").click();
  await compiled();
  const text = tex();
  assert.match(text, /\\footnote\{Datos de 2024\.\}/);
  assert.match(text, /\\begin\{document\}\n\\tableofcontents/);
  // Índice, tabla, figura, ecuación y bibliografía se ven con su aspecto del PDF.
  await page.waitForFunction(() => document.querySelectorAll(".page-text [data-raw] .picture").length >= 4, null, {
    timeout: 30_000,
  });
  await shot("1-informe");
});

await step("la vista de impresión tiene el informe completo", async () => {
  await page.getByRole("group", { name: "Vista" }).getByRole("button", { name: "Impresión" }).click();
  await page.waitForTimeout(800);
  await shot("2-impresion");
  const pages = await page.locator(".status-bar").innerText();
  assert.match(pages, /\d+ página/);
  await page.getByRole("group", { name: "Vista" }).getByRole("button", { name: "Edición" }).click();
});

clearInterval(watchCode);
await step("sin abrir el código en ningún momento", async () => {
  assert.equal(codeOpened, 0);
  assert.deepEqual(app.errors, []);
});

console.log(`${results.filter(([ok]) => ok).length}/${results.length} pasos correctos`);
for (const [ok, name] of results) if (!ok) console.log("  -", name);
await app.close();
await box.clean();
process.exitCode = results.every(([ok]) => ok) ? 0 : 1;
