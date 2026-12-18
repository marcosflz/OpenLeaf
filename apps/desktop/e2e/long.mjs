// Documento largo de prueba (unas 70 páginas con pdfLaTeX).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function longDocument(parent, name = "Largo") {
  const folder = join(parent, name);
  mkdirSync(folder);
  const sentence =
    "La energía solar cubre una parte creciente de la demanda doméstica, y el método de cálculo empleado depende de la irradiancia $G(t)$ y del rendimiento \\textbf{medio} de cada módulo. ";
  let body = "";
  for (let s = 1; s <= 60; s++) {
    body += `\\section{Apartado número ${s}}\n`;
    for (let p = 0; p < 6; p++) body += `${sentence.repeat(4)}\n\n`;
    body +=
      "\\begin{equation}\nE = \\int_0^T G(t)\\,dt\n\\end{equation}\n\n\\begin{itemize}\n\\item Uno\n\\item Dos\n\\end{itemize}\n\n";
  }
  const file = join(folder, "main.tex");
  writeFileSync(
    file,
    `\\documentclass[11pt,a4paper]{article}\n\\usepackage[T1]{fontenc}\n\\usepackage{lmodern}\n\\usepackage[spanish,es-noshorthands]{babel}\n\\usepackage[margin=3cm]{geometry}\n\\begin{document}\n${body}\\end{document}\n`,
  );
  return file;
}
