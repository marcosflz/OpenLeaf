// Imágenes: se cambian, estiran, alinean y quitan sobre la página, sin pasar por los archivos.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { launch, sandbox } from "./app.mjs";
import { cv } from "./cv.mjs";

/** PNG liso de un color. */
function png(width, height, color) {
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
  const row = Buffer.concat([Buffer.from([0]), ...Array(width).fill(Buffer.from(color))]);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(Array(height).fill(row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const box = sandbox();
const file = join(box.documents, "fotos.tex");
const photo = "\\begin{center}\n\\includegraphics[width=3cm]{foto.png}\n\\end{center}\n";
const round =
  "\\begin{center}\n\\begin{tikzpicture}\n\\clip (0,0) circle (1cm);\n\\node at (0,0) {\\includegraphics[width=2cm]{foto.png}};\n\\end{tikzpicture}\n\\end{center}\n";
writeFileSync(join(box.documents, "foto.png"), png(60, 80, [40, 90, 200]));
writeFileSync(
  file,
  cv
    .replace("\\usepackage{xcolor", "\\usepackage{graphicx,tikz}\n\\usepackage{xcolor")
    .replace("\\section*{DATOS}", `${photo}\n\\section*{DATOS}`)
    .replace("\\section*{PERFIL}", `${round}\n\\section*{PERFIL}`),
);
const others = join(box.home, "otras");
mkdirSync(others, { recursive: true });
const green = join(others, "Nueva foto.png");
const wide = join(others, "apaisada.png");
writeFileSync(green, png(60, 60, [30, 150, 80]));
writeFileSync(wide, png(90, 60, [200, 120, 30]));

const app = await launch(box, { file, theme: process.env.THEME ?? "light" });
const { page } = app;
const results = [];
const shot = (name) =>
  process.env.SHOTS ? page.screenshot({ path: join(process.env.SHOTS, `imagen-${name}.png`) }) : undefined;
async function step(name, run) {
  try {
    await run();
    results.push(true);
    console.log(`ok    ${name}`);
  } catch (error) {
    results.push(false);
    console.log(`FALLO ${name}\n      ${String(error.stack ?? error).split("\n").slice(0, 9).join("\n      ")}`);
    await shot(`fallo-${results.length}`)?.catch(() => undefined);
  }
}

const paper = page.locator(".page-text");
const bar = page.getByRole("toolbar", { name: "Imagen" });
const button = (name) => bar.getByRole("button", { name, exact: true });
const tex = () => readFileSync(file, "utf8");
/** Espera a que el archivo guardado cumpla `test`. */
async function saved(test) {
  for (const end = Date.now() + 15_000; ; ) {
    if (test(tex())) return;
    assert.ok(Date.now() < end, `el archivo no llega a tener lo esperado:\n${tex().slice(700, 1900)}`);
    await page.waitForTimeout(100);
  }
}
const compiled = async (run) => {
  const { generation } = await app.invoke(page, "preview_state");
  await run();
  await page.waitForFunction(
    async (old) => {
      const state = await window.__TAURI_INTERNALS__.invoke("preview_state");
      const placed = Number(document.querySelector("[data-placed]")?.dataset.placed);
      return state.state === "ready" && state.generation !== old && placed === state.generation;
    },
    generation,
    { timeout: 60_000 },
  );
};
const pick = async (path, open) => {
  const chooser = page.waitForEvent("filechooser");
  await open();
  await (await chooser).setFiles(path);
};
const raws = paper.locator("[data-raw]:not([data-spacer])");

await page.getByText("PDF al día").waitFor({ timeout: 120_000 });
await page.waitForFunction(() => document.querySelector(".columns.followed"));

await step("un clic en la foto saca su barra y el marco la rodea", async () => {
  await raws.first().click();
  await button("Cambiar imagen…").waitFor();
  await page.waitForFunction(() => !document.querySelector(".image-frame").classList.contains("fixed"));
  const { width, height } = await page.locator(".image-frame").boundingBox();
  // 3 cm de ancho y la proporción del archivo, 60 × 80.
  assert.ok(Math.abs(height / width - 80 / 60) < 0.02, `marco de ${width} × ${height}`);
  assert.equal(await bar.locator(".image-size").textContent(), "3 cm");
  assert.equal(await button("Centrar").getAttribute("aria-pressed"), "true");
  await shot("barra");
});

await step("se cambia por otro archivo sin perder sitio ni tamaño", async () => {
  await compiled(async () => {
    await pick(green, () => button("Cambiar imagen…").click());
    await saved((text) => text.includes("\\begin{center}\n\\includegraphics[width=3cm]{figuras/nueva-foto.png}\n\\end{center}"));
  });
  assert.ok(readFileSync(join(box.documents, "figuras/nueva-foto.png")).length > 0);
  // Sigue seleccionada para lo siguiente.
  await button("Cambiar imagen…").waitFor();
  await page.keyboard.press("Control+z");
  await saved((text) => text.includes("[width=3cm]{foto.png}"));
  await page.keyboard.press("Control+y");
  await saved((text) => text.includes("{figuras/nueva-foto.png}"));
});

await step("se estira con el tirador y con los botones", async () => {
  await raws.first().click();
  await page.waitForFunction(() => !document.querySelector(".image-frame").classList.contains("fixed"));
  const before = await page.locator(".image-frame").boundingBox();
  const grip = await page.locator(".image-frame .handle.se").boundingBox();
  const [x, y] = [grip.x + grip.width / 2, grip.y + grip.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + before.width / 6, y + 10, { steps: 4 });
  await page.mouse.up();
  // Centrada crece por los dos lados: un sexto a cada lado es un tercio más.
  await saved((text) => {
    const width = Number(/\[width=([\d.]+)cm\]\{figuras\/nueva-foto/.exec(text)?.[1]);
    return Math.abs(width - 4) < 0.1;
  });
  await button("Más pequeña").click();
  await saved((text) => /\[width=3\.8cm\]\{figuras\/nueva-foto/.test(text));
});

await step("se alinea, se sustituye al pegar y escribir no la borra", async () => {
  await compiled(() => button("Alinear a la derecha").click());
  await saved((text) => text.includes("\\begin{flushright}\n\\includegraphics"));
  await shot("derecha");
  await paper.evaluate((dom, bytes) => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(bytes)], "pegada.png", { type: "image/png" }));
    dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, [...readFileSync(wide)]);
  await saved((text) => text.includes("[width=3.8cm]{figuras/pegada.png}") && !text.includes("nueva-foto"));
  await raws.first().click();
  await page.keyboard.type("Pie");
  await saved((text) => /pegada\.png\}\n\\end\{flushright\}\s+Pie/.test(text));
});

await step("una foto en círculo se cambia y la nueva lo llena", async () => {
  await raws.last().click();
  await button("Cambiar imagen…").waitFor();
  await compiled(async () => {
    await pick(wide, () => button("Cambiar imagen…").click());
    await saved((text) => /circle \(1cm\);\n\\node at \(0,0\) \{\\includegraphics\[width=3cm\]\{figuras\/apaisada\.png\}/.test(text));
  });
  await shot("circulo");
});

await step("el botón derecho y el doble clic también la cambian", async () => {
  await raws.last().click({ button: "right" });
  const item = page.getByRole("menuitem", { name: "Cambiar imagen…" });
  await pick(green, () => item.click());
  await saved((text) => /circle \(1cm\);\n\\node at \(0,0\) \{\\includegraphics\[width=2cm\]\{figuras\/nueva-foto/.test(text));
  await raws.first().dblclick();
  const dialog = page.getByRole("dialog");
  await pick(green, () => dialog.getByRole("button", { name: "Cambiar imagen…" }).click());
  await dialog.locator('.image-preview img[src*="nueva-foto"]').waitFor();
  await dialog.getByRole("button", { name: "Aceptar" }).click();
  await saved((text) => /\\begin\{flushright\}\n\\includegraphics\[width=3\.8cm\]\{figuras\/nueva-foto/.test(text));
});

await step("una imagen insertada queda seleccionada, y se quita", async () => {
  await page.locator(".tab", { hasText: "Insertar" }).click();
  await paper.locator("li", { hasText: "Última tarea" }).click();
  await pick(wide, () => page.locator(".ribbon").getByRole("button", { name: "Imagen", exact: true }).click());
  await button("Cambiar imagen…").waitFor();
  assert.equal(await bar.locator(".image-size").textContent(), "80 %");
  await saved((text) => text.includes("[width=0.8\\linewidth]{figuras/apaisada"));
  await button("Quitar").click();
  await saved((text) => !text.includes("apaisada"));
  await bar.waitFor({ state: "hidden" });
});

console.log(`errores de la página: ${app.errors.length ? app.errors.join("\n") : "ninguno"}`);
console.log(`${results.filter(Boolean).length}/${results.length} pasos correctos`);
await app.close();
await box.clean();
process.exitCode = results.every(Boolean) && !app.errors.length ? 0 : 1;
