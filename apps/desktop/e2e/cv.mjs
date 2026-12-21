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

// Banda y foto en el fondo de la hoja, nombre en blanco encima y columnas dentro de otra.
export const nested = String.raw`\documentclass[10pt,a4paper]{article}
\usepackage[T1]{fontenc}
\usepackage[scaled]{helvet}
\renewcommand{\familydefault}{\sfdefault}
\usepackage[top=1.2cm,bottom=1cm,left=0cm,right=0cm]{geometry}
\usepackage{xcolor,titlesec,graphicx}
\definecolor{oscuro}{HTML}{4A4A4A}
\pagestyle{empty}
\setlength{\parindent}{0pt}
\setlength{\parskip}{3pt}
\titleformat{\section}{\bfseries\small}{}{0pt}{}[{\rule{\linewidth}{0.5pt}}]
\titlespacing*{\section}{0pt}{13pt}{6pt}
\AddToHook{shipout/background}{\begin{picture}(0,0)
\put(0,-5.2cm){\color{oscuro}\rule{21cm}{5.2cm}}
\put(1.5cm,-6.4cm){\includegraphics[width=4.4cm,height=5.4cm,keepaspectratio]{cuadro.png}}
\end{picture}}
\begin{document}
\noindent\hspace*{1.5cm}\begin{minipage}[t]{18cm}
\noindent\hspace*{6.1cm}\begin{minipage}[t][6.2cm][t]{11.9cm}
\vspace{0.9cm}
\color{white}
{\fontsize{22}{26}\selectfont\bfseries NOMBRE APELLIDO\par}
\vspace{4pt}
{\fontsize{11}{13}\selectfont OFICIO DE EJEMPLO\par}
\end{minipage}

\noindent\begin{minipage}[t]{10.6cm}
\vspace{0pt}
\section*{PERFIL}
{\small Un perfil inventado que ocupa varias líneas de la columna ancha, para que la columna de al lado empiece bastante más arriba de donde acaba esta. Otra frase más, igual de larga que la anterior, para llenar unas cuantas líneas.\par}
\end{minipage}\hfill\begin{minipage}[t]{6.8cm}
\vspace{0pt}
\section*{CONTACTO}
{\small
\textbf{Correo:} nombre@ejemplo.org\\
\textbf{Ciudad:} Ninguna\par
}
\section*{IDIOMAS}
{\small
Castellano\\
Esperanto\par
}
\end{minipage}

\section*{EXPERIENCIA}
{\small Un puesto cualquiera.\par}
\end{minipage}
\end{document}
`;
