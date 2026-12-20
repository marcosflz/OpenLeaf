// Currículum inventado de dos columnas, con lo que suelen traer los que escribe un asistente.
export const cv = String.raw`\documentclass[10pt,a4paper]{article}
\usepackage[T1]{fontenc}
\usepackage[scaled=0.95]{helvet}
\renewcommand{\familydefault}{\sfdefault}
\usepackage[left=0cm,right=0cm,top=1.5cm,bottom=1cm]{geometry}
\usepackage{xcolor,titlesec,enumitem}
\definecolor{rojo}{HTML}{B71C1C}
\definecolor{gris}{HTML}{666666}
\pagestyle{empty}
\setlength{\parindent}{0pt}
\setlength{\parskip}{3pt}
\setlist[itemize]{leftmargin=1em,topsep=1pt,itemsep=1.5pt,parsep=0pt}
\titleformat{\section}{\bfseries\small\color{rojo}}{}{0pt}{}[{\color{rojo}\rule{\linewidth}{0.5pt}}]
\titlespacing*{\section}{0pt}{9pt}{5pt}
\begin{document}
\noindent\begin{minipage}[t]{7.3cm}\vspace{0pt}
\hspace*{0.8cm}\begin{minipage}[t]{5.7cm}
\small
\section*{DATOS}
\textbf{Nacimiento}\\[1pt]
1 de enero\\[5pt]
\textbf{Correo}\\[1pt]
nombre@ejemplo.org

Persona inventada para una prueba, con un texto que ocupa varias líneas en la columna estrecha.

\section*{IDIOMAS}
\begin{itemize}
\item Castellano
\item Esperanto de nivel medio, con lectura fluida
\end{itemize}
\end{minipage}
\end{minipage}
\begin{minipage}[t]{13.7cm}\vspace{0pt}
\hspace*{0.9cm}\begin{minipage}[t]{12.3cm}
\small
{\fontsize{24}{28}\selectfont\bfseries Nombre Apellido\par}
{\color{rojo}\textbf{OFICIO DE EJEMPLO}\par}
\section*{PERFIL}
Este perfil se ha escrito para comprobar que los márgenes, las columnas y los cortes de línea de la página de edición son los mismos que los del documento impreso, palabra por palabra.
\section*{EXPERIENCIA}
\noindent\textbf{Primer puesto}\hfill{\color{gris}2020 -- 2024}\\
\textit{Empresa de muestra}
\begin{itemize}
\item Una tarea descrita con suficientes palabras como para que pase de una línea a la siguiente dentro de la columna ancha.
\item Otra tarea.
\end{itemize}

\noindent\textbf{Segundo puesto}\hfill{\color{gris}2018 -- 2020}\\
\textit{Otra empresa}
\begin{itemize}
\item Última tarea.
\end{itemize}
\end{minipage}
\end{minipage}
\end{document}
`;
