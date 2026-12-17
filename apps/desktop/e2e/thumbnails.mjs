// Regenera las miniaturas de `src/assets/templates` con la primera página real de cada plantilla.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, sandbox } from "./app.mjs";

const box = sandbox();
const app = await launch(box);
const { page } = app;
const all = (await app.invoke(page, "templates")).filter(({ id }) => id !== "blank");
for (const { id, name } of all) {
  await page.locator(".template").first().waitFor();
  const more = page.getByRole("button", { name: "Más plantillas" });
  if (await more.isVisible()) await more.click();
  await page.locator(".template", { hasText: name }).click();
  await page.getByText("PDF al día").waitFor({ timeout: 90_000 });
  await page.getByRole("button", { name: "Impresión" }).click();
  // Una página reducida a 360 px de ancho: nítida a 300 % de escala.
  const sheet = page.locator(".sheet").first();
  await sheet.evaluate(async (img) => {
    await img.decode();
    img.style.cssText = `position:fixed;inset:0 auto auto 0;z-index:99;box-shadow:none;width:${360 / devicePixelRatio}px;height:auto`;
  });
  writeFileSync(join(import.meta.dirname, `../src/assets/templates/${id}.png`), await sheet.screenshot());
  await page.getByRole("button", { name: "Edición" }).click();
  await page.getByRole("button", { name: "Archivo" }).click();
  await page.getByRole("menuitem", { name: /^Cerrar documento/ }).click();
}
await app.close();
await box.clean();
