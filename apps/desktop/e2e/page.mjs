// Página editable (fase F2) sobre la app real: formato, pegado, ortografía, búsqueda e idioma.
// Deja capturas en shots/f2 y termina con error si algo falla.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { launch, sandbox } from "./app.mjs";
import { readZip, writeZip } from "./zip.mjs";

const shots = resolve(import.meta.dirname, "../../../shots/f2");
mkdirSync(shots, { recursive: true });
const box = sandbox();
const results = [];
const app = await launch(box);
const { page } = app;

const shot = (name) => page.screenshot({ path: join(shots, `${name}.png`) });
const paper = () => page.locator(".page-text");
const button = (name) => page.getByRole("button", { name, exact: true });
const status = (text) =>
  page.locator(".title-bar [role=status]", { hasText: text }).waitFor();
const pdf = () => page.getByText("PDF al día").waitFor({ timeout: 120_000 });
/** Espera a que lo escrito llegue al archivo y a que LaTeX lo compile sin errores. */
const compiled = async () => {
  await status("Guardado");
  await page.waitForTimeout(300);
  await pdf();
};

async function step(name, run) {
  try {
    await run();
    results.push([true, name]);
    console.log("ok   ", name);
  } catch (error) {
    results.push([false, name]);
    console.log(
      "FALLO",
      name,
      "\n",
      String(error.stack ?? error).slice(0, 1200),
    );
    await shot(`fallo-${results.length}`).catch(() => undefined);
    try {
      const { writeFileSync } = await import("node:fs");
      writeFileSync(join(shots, `fallo-${results.length}.tex`), tex());
      const state = await page.evaluate(() =>
        window.__TAURI_INTERNALS__.invoke("preview_state"),
      );
      writeFileSync(
        join(shots, `fallo-${results.length}.json`),
        JSON.stringify(state, null, 1),
      );
    } catch {}
  }
}

const main = join(box.documents, "Pruebas F2.leaf");
const tex = () => readZip(main)["main.tex"].toString();
const word = readFileSync(
  resolve(import.meta.dirname, "../src/editor/fixtures/word.html"),
  "utf8",
);

/** Pega HTML como lo haría el portapapeles del sistema. */
const pasteHtml = (html, text = "") =>
  paper().evaluate(
    (dom, { html, text }) => {
      const data = new DataTransfer();
      data.setData("text/html", html);
      data.setData("text/plain", text);
      dom.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        }),
      );
    },
    { html, text },
  );

/** Espera a que una palabra aparezca subrayada (`misspelled` o `repeated`). */
const marked = (word, kind = "misspelled") =>
  page.waitForFunction(
    ({ word, kind }) =>
      [...(CSS.highlights.get(kind) ?? [])].some(
        (range) => range.toString() === word,
      ),
    { word, kind },
    { timeout: 15_000 },
  );
const unmarked = () =>
  page.waitForFunction(() => !CSS.highlights.get("misspelled")?.size, null, {
    timeout: 5000,
  });
/** Clic derecho sobre una palabra subrayada. */
async function rightClick(word, kind = "misspelled") {
  const box = await page.evaluate(
    ({ word, kind }) => {
      const range = [...CSS.highlights.get(kind)].find(
        (item) => item.toString() === word,
      );
      const rect = range.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    },
    { word, kind },
  );
  await page.mouse.click(box.x, box.y, { button: "right" });
}

/** Selecciona un texto de la página, aunque cruce varios fragmentos con formato. */
const selectText = (text) =>
  paper().evaluate((dom, text) => {
    const walker = document.createTreeWalker(dom, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let all = "";
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      nodes.push([node, all.length]);
      all += node.data;
    }
    const at = all.indexOf(text);
    if (at < 0) throw new Error(`no está «${text}»`);
    const find = (offset, end) => {
      const [node, from] = nodes.findLast(
        ([node, from]) =>
          (end ? from < offset : from <= offset) &&
          from + node.data.length >= offset,
      );
      return [node, offset - from];
    };
    const range = document.createRange();
    range.setStart(...find(at, false));
    range.setEnd(...find(at + text.length, true));
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  }, text);

/** Espera a que la lista de tamaños muestre un valor. */
const sizeIs = async (value) => {
  const box = page.getByRole("combobox", { name: "Tamaño de fuente" });
  for (let i = 0; i < 40 && (await box.inputValue()) !== value; i++)
    await page.waitForTimeout(50);
  assert.equal(await box.inputValue(), value);
};

await step("documento nuevo guardado en español", async () => {
  await page.locator(".template", { hasText: "Documento en blanco" }).click();
  await paper().waitFor();
  await page.keyboard.type("Primer párrafo de prueba.");
  await page.keyboard.press("Control+s");
  await page.getByLabel("Nombre").fill("Pruebas F2");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Guardar" })
    .click();
  await compiled();
  await page.locator(".status-bar .language", { hasText: "Español" }).waitFor();
});

await step("tamaño, resaltado, tachado y guiones compilan", async () => {
  await paper().locator("> p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type(
    "Texto grande, texto marcado y texto tachado -- con raya --- fin.",
  );
  await selectText("grande");
  const size = page.getByRole("combobox", { name: "Tamaño de fuente" });
  await size.fill("16");
  await size.press("Enter");
  await selectText("marcado");
  await button("Color de resaltado del texto").click();
  await selectText("tachado");
  await button("Tachado").click();
  await selectText("Texto grande");
  await sizeIs("");
  await page.keyboard.press("End");
  await compiled();
  const text = tex();
  assert.match(text, /\{\\fontsize\{16\}\{19\.2\}\\selectfont grande\}/);
  assert.match(text, /\\resaltado\{yellow\}\{marcado\}/);
  assert.match(text, /\\sout\{tachado\}/);
  assert.match(text, /-- con raya --- fin\./);
  assert.match(text, /\\usepackage\[normalem\]\{ulem\}/);
  assert.ok(await paper().locator("mark", { hasText: "marcado" }).isVisible());
  await shot("1-formato");
});

await step("Ctrl+Mayús+> y la lista de tamaños", async () => {
  await selectText("Primer párrafo");
  const size = page.getByRole("combobox", { name: "Tamaño de fuente" });
  const body = "11"; // cuerpo de la plantilla en blanco
  await sizeIs(body);
  await page.keyboard.press("Control+Shift+>");
  await page.keyboard.press("Control+Shift+>");
  await sizeIs("14");
  await page.keyboard.press("Control+Shift+<");
  await sizeIs("12");
  await page.keyboard.press("Control+Shift+<");
  await sizeIs(body);
  await compiled();
  assert.doesNotMatch(
    tex(),
    /fontsize\{1[12]\}[^\n]*Primer/,
    "volver al cuerpo quita la marca",
  );
});

await step("pegar desde Word: tabla, nota al pie, listas y aviso", async () => {
  await paper().locator("> p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await pasteHtml(word, "Informe de prueba");
  await page.getByText(/no 1 ecuación/).waitFor();
  await compiled();
  const text = tex();
  for (const part of [
    "\\title{Informe de prueba}",
    "\\section{Introducción}",
    "\\textbf{negrita}",
    "\\textcolor[HTML]{C00000}{rojo}",
    "\\footnote{Texto de la nota al pie.}",
    "\\begin{tabular}{|l|l|l|}",
    "Panel 100\\% & 3 & 120,50 \\\\",
    "\\subsection{Listas}",
    "\\item Dentro",
    "\\begin{enumerate}",
  ]) {
    assert.ok(text.includes(part), `falta ${part}`);
  }
  assert.doesNotMatch(text, /MsoNormal|mso-|Cambria|\[1\]/);
  await page
    .locator(".message")
    .getByRole("button", { name: "Cerrar" })
    .click();
  // La tabla protegida se dibuja como imagen: se busca por la lista de antes.
  await paper()
    .locator("li", { hasText: "Segundo" })
    .evaluate((item) => item.scrollIntoView({ block: "start" }));
  await shot("2-pegado-word");
});

await step("pegar una página web limpia sus estilos", async () => {
  await paper().locator("> p").last().click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await pasteHtml(
    `<style>p{color:#222}</style><p style="font-family:Arial;color:#222;font-size:16px">Desde la <b>web</b> con <a href="https://example.com">enlace</a>.</p>`,
  );
  await compiled();
  assert.match(tex(), /Desde la \\textbf\{web\} con enlace\./);
  assert.doesNotMatch(tex(), /Arial|example\.com/);
});

await step("ortografía: marca, sugiere y corrige", async () => {
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("La enerjía solar es limpia y y barata. ");
  await marked("enerjía");
  await marked("y", "repeated");
  await shot("3-ortografia");
  await rightClick("enerjía");
  await page.getByRole("menuitem", { name: "energía", exact: true }).click();
  await paper().getByText("La energía solar").waitFor();
  await page.keyboard.press("F7");
  await page
    .getByRole("menuitem", { name: "Eliminar la palabra repetida" })
    .click();
  await paper().getByText("limpia y barata.").waitFor();
  await compiled();
  assert.match(tex(), /La energía solar es limpia y barata\./);
});

await step("agregar al diccionario y omitir", async () => {
  await paper().locator("> p").last().click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Zorblat dijo flarpo.");
  await marked("Zorblat");
  await marked("flarpo");
  await rightClick("Zorblat");
  await page.getByRole("menuitem", { name: "Agregar al diccionario" }).click();
  await rightClick("flarpo");
  await page.getByRole("menuitem", { name: "Omitir todo" }).click();
  await unmarked();
  const words = readFileSync(join(box.home, "datos", "dictionary.txt"), "utf8");
  assert.equal(words.trim(), "zorblat");
});

await step("buscar: mayúsculas, palabra completa y posición", async () => {
  await page.keyboard.press("Control+f");
  const input = page.getByLabel("Buscar en el documento");
  await input.fill("texto");
  const count = page.locator(".find-bar .count");
  await page.waitForFunction(() =>
    // «Sin resultados» es lo que hay un instante antes de buscar.
    /\d+ resultados/.test(document.querySelector(".find-bar .count").textContent),
  );
  const all = Number((await count.textContent()).match(/\d+/)[0]);
  await page
    .getByRole("button", { name: "Coincidir mayúsculas y minúsculas" })
    .click();
  await page.waitForFunction((all) => {
    const found = document
      .querySelector(".find-bar .count")
      .textContent.match(/(\d+) resultado/);
    return found && Number(found[1]) < all;
  }, all);
  await input.press("Enter");
  await count.filter({ hasText: /^1 de \d+$/ }).waitFor();
  await page
    .getByRole("button", { name: "Coincidir mayúsculas y minúsculas" })
    .click();
  await input.fill("tach");
  await page.getByText("1 resultado").waitFor();
  await page.getByRole("button", { name: "Solo palabras completas" }).click();
  await page.getByText("Sin resultados").waitFor();
  await page.keyboard.press("Escape");
});

await step(
  "letra Times, interlineado 1,5 y cuerpo 12 del documento",
  async () => {
    await page.getByRole("button", { name: /^Fuente:/ }).click();
    await page.getByRole("menuitemradio", { name: "Times" }).click();
    await page
      .getByRole("button", { name: "Interlineado de todo el documento" })
      .click();
    await page.getByRole("menuitemradio", { name: "1,5" }).click();
    await paper().locator("> p").first().click();
    await page.keyboard.press("Control+a");
    const size = page.getByRole("combobox", { name: "Tamaño de fuente" });
    await size.fill("12");
    await size.press("Enter");
    await compiled();
    const text = tex();
    assert.match(text, /\\renewcommand\{\\rmdefault\}\{ptm\}/);
    assert.match(text, /\\linespread\{1\.5\}/);
    assert.match(text, /\\documentclass\[12pt,a4paper\]\{article\}/);
    const family = await paper().evaluate(
      (dom) => getComputedStyle(dom).fontFamily,
    );
    assert.match(family, /TeXGyreTermes/);
    await shot("4-times");
  },
);

await step("idioma: inglés cambia rótulos y vuelve sin rastro", async () => {
  const before = tex();
  await page.locator(".status-bar .language").click();
  await page
    .getByRole("menuitemradio", { name: "Inglés (Estados Unidos)" })
    .click();
  await compiled();
  assert.match(tex(), /\\usepackage\[english\]\{babel\}|english/);
  await button("Revisar").click();
  await shot("5-revisar");
  await page.locator(".status-bar .language").click();
  await page.getByRole("menuitemradio", { name: "Español" }).click();
  await compiled();
  assert.equal(tex(), before);
});

await step("estilos: título sin número y resumen", async () => {
  await button("Inicio").click();
  await paper().locator(":is(h1, h2, h3)", { hasText: "Introducción" }).click();
  await page.getByRole("button", { name: "Sección con número" }).click();
  await compiled();
  assert.match(tex(), /\\section\*\{Introducción\}/);
});

await step("un paquete que falta se ofrece instalar", async () => {
  const other = join(box.documents, "Falta paquete.leaf");
  writeZip(other, {
    "main.tex":
      "\\documentclass{article}\n\\usepackage{estepaquete-quenoexiste}\n\\begin{document}\nHola\n\\end{document}\n",
  });
  await app.open(other);
  await page
    .getByText("El PDF no se ha podido actualizar")
    .click({ timeout: 120_000 });
  await page
    .getByText("Falta el paquete «estepaquete-quenoexiste» en LaTeX.")
    .waitFor();
  await page.getByRole("button", { name: "Descargar e instalar" }).waitFor();
  await shot("6-falta-paquete");
  await page.keyboard.press("Escape");
});

if (app.errors.length)
  results.push([false, `errores de consola: ${app.errors.join(" | ")}`]);
await app.close();
await box.clean();
const failed = results.filter(([ok]) => !ok);
console.log(
  `${results.length - failed.length}/${results.length} pasos correctos`,
);
for (const [, name] of failed) console.log("  -", name);
process.exitCode = failed.length ? 1 : 0;
