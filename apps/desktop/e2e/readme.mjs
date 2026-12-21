// Capturas del README (docs/img) con un currículum inventado y el asistente simulado.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, sandbox } from "./app.mjs";
import { cv } from "./cv.mjs";

const more = String.raw`\begin{itemize}
\item Última tarea.
\end{itemize}`;
const demo = cv
  .replace("\\usepackage{xcolor", "\\usepackage[spanish]{babel}\n\\usepackage{xcolor")
  .replace("Persona inventada para una prueba, con un texto que ocupa varias líneas en la columna estrecha.", "Persona inventada para enseñar OpenLeaf.")
  .replace(/Este perfil se ha escrito[^\n]*/, "Perfil de muestra. Las dos columnas, los márgenes y los cortes de línea que ves aquí son los mismos que tendrá el PDF, y todo se edita escribiendo encima.")
  .replace("Una tarea descrita con suficientes palabras como para que pase de una línea a la siguiente dentro de la columna ancha.", "Coordinación de un equipo de cuatro personas y del calendario de entregas, con una revisión cada semana.")
  .replace("Otra tarea.", "Atención a clientes.")
  .replace(more, String.raw`\begin{itemize}
\item Preparación de informes mensuales.
\item Archivo y organización de la documentación.
\end{itemize}
\section*{FORMACIÓN}
\noindent\textbf{Título de ejemplo}\hfill{\color{gris}2014 -- 2018}\\
\textit{Universidad de muestra}`);

process.env.OPENLEAF_ASSISTANT_FAKE = "1";
const out = join(import.meta.dirname, "../../../docs/img");
mkdirSync(out, { recursive: true });
const box = sandbox();
const file = join(box.documents, "Currículum.tex");
writeFileSync(file, demo);
const app = await launch(box, { file });
const { page } = app;
const shot = async (name) => {
  await page.mouse.move(5, 400);
  await page.waitForTimeout(1200);
  await page.screenshot({ path: join(out, name), scale: "css" });
};
const view = (name) => page.getByRole("group", { name: "Vista" }).getByRole("button", { name, exact: true }).click();
try {
  await page.getByText("PDF al día").waitFor({ timeout: 120_000 });
  await shot("edicion.png");
  await view("Código");
  await shot("codigo.png");
  await view("Edición");
  await page.getByRole("button", { name: "Asistente", exact: true }).click();
  const pane = page.getByRole("complementary", { name: "Asistente" });
  const next = demo
    .replace("Esperanto de nivel medio, con lectura fluida", "Esperanto (B1)")
    .replace("Atención a clientes.", "Atención a más de treinta clientes al mes.");
  await pane.getByLabel("Mensaje para el asistente").fill(`Propón:\n${next}`);
  await pane.getByRole("button", { name: "Enviar" }).click();
  await pane.getByRole("region", { name: "Cambios propuestos" }).getByRole("listitem").first().waitFor();
  // La simulación recibe la propuesta en el mensaje; en la captura va la petición de una persona.
  await pane.getByText("Propón:").evaluate((bubble) => {
    bubble.textContent = "Resume el nivel de esperanto y concreta la atención a clientes.";
  });
  await shot("asistente.png");
} finally {
  await app.close();
  await box.clean();
}
