---
id: kb/architecture/escritorio
title: Aplicación de escritorio (Tauri)
status: draft
updated: 2026-12-20
source:
  - apps/desktop/src-tauri/src/main.rs
  - apps/desktop/src-tauri/src/session.rs
  - apps/desktop/src-tauri/src/package.rs
  - apps/desktop/src-tauri/src/tree.rs
  - apps/desktop/src/ui/FileTree.tsx
  - apps/desktop/src-tauri/src/flow.rs
  - apps/desktop/src/editor/flow.ts
  - apps/desktop/src/editor/boxes.ts
  - apps/desktop/src/editor/image-bar.ts
  - apps/desktop/src/ui/PageNumbers.tsx
  - crates/document/src/settings/numbers.rs
  - apps/desktop/src-tauri/src/spell.rs
  - apps/desktop/src/editor/paste.ts
  - apps/desktop/src/ui/CodeEditor.tsx
  - apps/desktop/src-tauri/src/assistant.rs
  - crates/document/src/lib.rs
  - crates/document/src/settings.rs
tags: [arquitectura, tauri, documentos, leaf]
related: [kb/architecture/ui-shell, kb/architecture/flujos, kb/changes/plan-0.4]
verified: true
---

# Aplicación de escritorio (Tauri)

Sustituirá a la interfaz GPUI de [Shell, paneles y temas](06-ui-shell.md). El plan está en
[PLAN-0.4](../changes/PLAN-0.4.md).

## Reparto

| Pieza | Responsabilidad |
|---|---|
| `crates/document` | `.tex` ↔ bloques. Conserva byte a byte lo que no se edita; lo desconocido es un bloque protegido |
| `session.rs` | Documento abierto: guardar, recuperar, conflictos con el disco |
| `package.rs` | Leer, extraer y escribir `.leaf` (zip) |
| `library.rs` | Recientes, favoritos y carpeta de trabajo de cada documento |
| `preview.rs` | Compila una copia en la carpeta de trabajo y sirve las páginas |
| `flow.rs` + `editor/flow.ts` | Colocan la página de edición donde LaTeX puso cada línea |

Cada ventana tiene su sesión y su compilador (`Work::windows`, por etiqueta de ventana). La
biblioteca es única; por eso solo puede haber un proceso, salvo con `OPENLEAF_DATA` (pruebas).

## Carpeta de trabajo

`<datos>/documents/<id>/`: `recovery.tex` (copia de seguridad del texto), `files/` (recursos de un
`.leaf` o borrador) y `build/` (compilación). Las plantillas propias están en `<datos>/templates`.

## Edición igual que el PDF

1. `flow::instrument` antepone al texto compilado una sonda que anota las medidas reales.
2. `flow::read` lee de SyncTeX hoja, línea base, palabras y ancho de la última de cada línea.
3. `place` (`editor/flow.ts`) lo aplica con decoraciones; `lines.ts` deduce los cortes exactos.
4. Al escribir, `holdSheets` mantiene quietas las hojas siguientes hasta la próxima compilación.
5. Si la línea del cursor cae fuera de la zona de texto de su hoja, `paginate` la pasa a la
   siguiente (con un salto dentro del párrafo o moviendo el bloque) y dibuja hojas en blanco
   provisionales si hacen falta. La compilación siguiente pone cada cosa donde la deja LaTeX.
   Una hoja sin nada impreso no trae su zona de texto en SyncTeX: `textAreas` usa los márgenes
   estimados (`Layout`) y el alto de texto de la clase.

Un párrafo vacío de primer nivel con texto detrás se escribe como `\mbox{}`, una línea en
blanco que LaTeX imprime y que puede pasar de hoja, como pulsar Intro en Word. Al leer el archivo,
ese bloque vuelve a ser un párrafo vacío (`pm.rs`) y `Document::leaves` lo cuenta como párrafo.
Los párrafos vacíos del final no se escriben.

Solo se maqueta y pinta lo cercano a la pantalla: los párrafos de primer nivel a más de dos
hojas (`NEAR_SHEETS`) llevan `content-visibility: hidden` y el alto que les da la composición.
Los tramos ocultos se escriben en una regla de estilo propia y no en los párrafos, porque
ProseMirror tomaría ese cambio por una edición. El párrafo del cursor nunca se oculta. Los
párrafos con notas al pie o ecuaciones numeradas no se ocultan, por sus contadores. Las
imágenes de las hojas y de los objetos se piden al acercarse (`loading="lazy"`); quitarlas
al alejarse obligaba a pedirlas otra vez al PDF y frenaba la compilación.

La sonda nunca llega al archivo del usuario. Si los bloques no casan con el PDF, la página usa la
estimación de `Layout::read`.

## Compilación en vivo

- Tras 200 ms sin escribir, `Sync` envía el documento y `preview.rs` compila una copia en
  `build/`; `CompileController` cancela lo que quede viejo.
- `CompileRequest.quick`: si ya hay `.aux` y el motor es pdfLaTeX, una sola pasada de `pdflatex`.
  Si falla o el log pide otra pasada (referencias, índice, citas, `No file`), sigue `latexmk`.
  Ahorra unos 200 ms del arranque de `latexmk`.
- Con un error de LaTeX la página conserva la última composición buena y la barra de estado lo
  dice; escribir no espera a nada.
- `data-placed` en el contenedor de la página dice qué compilación la colocó (`e2e/live.mjs`).
- Cada compilación se aplica una vez por vista y zoom: volver a aplicarla tras enviar lo escrito
  desharía los saltos provisionales, porque es anterior a las últimas teclas.

## Objetos

- Tablas, figuras, ecuaciones, vínculos, notas, citas y referencias son LaTeX protegido. La
  página los dibuja con su aspecto del PDF; el doble clic abre su editor visual
  (`ui/ObjectDialogs.tsx`) si `editor/objects.ts` lo reconoce, y si no el LaTeX.
- Una imagen seleccionada con un clic tiene su barra (`editor/image-bar.ts`): cambiarla por otro
  archivo, alinearla, su ancho, el título y quitarla; los tiradores de las esquinas la estiran. Va
  en una capa sobre la página, porque dentro la recortarían las columnas. `swapImage`,
  `sizeImage` y `alignImage` (`objects.ts`) solo tocan esa parte del LaTeX y conservan la unidad
  del ancho; en una foto recortada en círculo (`\clip … circle`) crecen a la vez el círculo y la
  foto. Pegar con una imagen seleccionada la sustituye; escribir sigue detrás de ella.
- El archivo se elige con `pick.ts` (un `<input type="file">`), que las pruebas pueden responder.
  La imagen anterior se queda en la carpeta del documento: deshacer la necesita.
- Las imágenes (botón, pegar o arrastrar) se copian a `figuras/` del documento con
  `Session::add_file`; un `.leaf` ya guardado se reescribe con todos sus archivos al guardar.
  `page.localhost/file/…` sirve los archivos del documento a la página.
- Las fuentes citadas van a `referencias.bib` (BibTeX, estilo `plain`). La primera cita añade la
  bibliografía al final.
- `preview.rs` lee del `.aux` el número de cada etiqueta y cita: la página muestra lo mismo que
  el PDF. Las etiquetas nuevas son `tab:`, `fig:` y `ec:` más el título.
- El modelo añade `graphicx`, `amsmath` y `hyperref` al bloque del editor cuando un objeto
  los necesita.

## Columnas

- `minipage` seguidas, con `\noindent`, `\hfill`, `\quad` o `\hspace{…}` entre ellas, forman
  una fila de columnas (`Block::Box`, `model::rows`): en la página son el nodo `columns` con
  una `box` editable por caja, del ancho escrito (`{0.3\textwidth}` → 30 %, `{50mm}` → su medida). Los separadores
  no se ven, pero dejan su ancho. Una caja con comentarios sigue siendo LaTeX protegido.
- La fila ocupa el área que da SyncTeX y lo de dentro se sigue línea a línea: `Document::leaves`
  da la fila (`LeafKind::Box`) y detrás su contenido, con `inside`. `flow.rs` lee esas líneas de
  las cajas anidadas y `place` lleva la cuenta de hasta dónde llega cada columna (`Track`).
- Todas las líneas de un párrafo llevan en SyncTeX la misma línea de cabecera, la de su cierre
  (`Line::closes`). Es lo que dice si una línea sigue el párrafo anterior; la mayoría de los
  números de dentro engaña cuando el párrafo va pegado a una lista o a un título.
- Un `\rule` en el código final de `\titleformat` es una línea más del título: `Place::rule` da
  su distancia y no cuenta como texto.
- En el texto, `\hfill`, `\quad`, `\hspace{…}`, `\\[4pt]` y los cambios de tamaño o letra
  sueltos (`\small\bfseries`) se ven por su efecto, no como código (`raw.ts`, `spacing`); su
  LaTeX queda en la descripción emergente.
- `{\small …}` con varios bloques dentro es una caja sin entorno (`env` vacío): fluye con el
  texto y lleva su tamaño y color. Si solo tiene un párrafo, es formato de ese párrafo.
- `\hfill` llena la línea (`fills.ts`): se mide tras cada cambio, porque CSS no lo hace.
- El estilo de los títulos, de las listas y el fondo de la hoja salen de `heading_styles`,
  `list_style` y de una franja del PDF (`preview.rs`, `bands`).
- Una línea en blanco entre dos cajas empieza otra fila (`Block::Box::breaks`), como en TeX. En
  la página cada fila es un nodo `columns`, y de ahí se recupera la marca al volver.
- Entre las partes de una fila no se escribe nunca una línea en blanco (`model::in_row`):
  pondría las columnas una debajo de otra.
- Las instrucciones del agente (`prompts.EDITABLE`) le piden plantillas que se puedan editar
  así: diseño en el preámbulo (`titlesec`, `xcolor`, `enumitem`), un cuerpo solo con lo que la
  página reconoce, columnas con `minipage` y nada de macros propias en el cuerpo.

## Cuadros de texto

- `\begin{cuadrotexto}(x,y){ancho}{alto}[relleno][borde]` (`model::FRAME`), solo en el primer
  nivel del cuerpo; en otro sitio o con otros argumentos queda protegido. En la página es el
  nodo `text_box`, que guarda los argumentos tal cual.
- El entorno lo define `emit::FRAMES` en el bloque del editor. Se dibuja con el gancho
  `shipout/foreground`: no ocupa sitio en el texto. El alto es un mínimo. Otro gancho imprime
  las hojas que solo tienen cuadros. Necesita un LaTeX de 2021 o posterior.
- Un cuadro sale en la hoja que LaTeX está componiendo al llegar a él. Por eso la página lo
  escribe detrás del último bloque que cabe en su hoja (`boxes.ts`, `anchor`).
- La hoja la confirma SyncTeX (`LeafKind::Frame`, por la línea de `\end`); el sitio exacto sale
  de los argumentos. Los recortes del PDF bajo el texto tapan los cuadros (`views.tsx`,
  `withoutBoxes`) para que no se vean dos veces al moverlos.
- Retroceso, Supr y las flechas desde el texto pasan por encima de ellos (`overBoxes`).
- No apartan el texto de la hoja: van encima, como «Delante del texto» en Word.

## Número de página

- Es un ajuste del documento (`Settings::numbers`): `none`, `other` (lo pone el documento de una
  forma que no se sabe leer, pero se puede sustituir) o `sitio|formato|inicio|primera|texto`.
  `numbers.rs` lo lee de la clase, `\pagestyle`, `\pagenumbering`, `fancyhdr` y `fullpage`.
- Se escribe en el bloque del editor con órdenes del propio LaTeX: `\numeropagina` es el texto y
  `plain` se redefine, porque portadas y capítulos lo usan. El total es `\PreviousTotalPages`.
- Con `fancyhdr` solo cambia la casilla del número; en `book` sigue el título del capítulo. Con
  otros paquetes de encabezados (`scrlayer-scrpage`, `titleps`) se sustituye el estilo entero.
- Si el documento no llevaba números y se añaden, se anulan sus `\thispagestyle{empty}` y lo que
  los quitaba en el cuerpo. Los demás `\pagestyle` del cuerpo se respetan.
- En la página el número sigue siendo el del PDF. `PageNumberLayer` pone encima las zonas que se
  pulsan, con `\headsep` y `\footskip` (`Metrics`), y dibuja el nuevo hasta que llega el PDF.

## Código y asistente

- La vista «Código» (CodeMirror 6, `ui/CodeEditor.tsx`) edita el LaTeX. 400 ms después de la
  última tecla, `set_source` vuelve a leer el texto entero y la página recibe solo lo distinto
  en una transacción (`PageEditor.replaceDocument`). El cambio es un `ReplaceStep` exacto
  (`replace.ts`): `tr.replace` ajusta el trozo y funde columnas. Así un Ctrl+Z en la página deshace lo
  escrito en el código. La página está al lado, con su propio zoom; lo escrito en ella llega al
  código si este no tiene cambios pendientes.
- Hay tres vistas: «Edición», «Código» (archivos, código y página) e «Impresión».
- El árbol de archivos (`ui/FileTree.tsx`, `tree.rs`) crea, cambia el nombre, mueve arrastrando,
  recibe archivos del Explorador y elimina, siempre a la Papelera. Imágenes y PDF se ven al
  pulsarlos. El archivo principal no se mueve ni se elimina.
- Al mover algo, `package::relink` corrige las órdenes que lo cargan (`LOADERS`) y
  `\graphicspath`. Resuelve cada argumento antes de mover: un texto que solo coincide no se toca.
- De un `.tex` suelto se enseña lo que usa el documento; «Ver toda la carpeta» enseña el resto
  (`folder_files`, hasta 5000 entradas y sin carpetas ocultas).
- Lo cambiado en archivos que no son el principal se guarda con `store_files`: sin él, ni cuenta
  como pendiente ni llega al `.leaf`. Guardar, exportar y cerrar esperan antes a lo último
  escrito en el código (`flushAll`).
- Los errores de compilación se marcan en su línea: `Problem.file` dice en qué archivo están,
  vacío si es el principal. Los números de línea coinciden porque la sonda de `flow.rs` va en
  la misma línea que el comienzo del texto.
- El autocompletado ofrece órdenes, entornos, las etiquetas del documento en `\ref` y las
  claves de `referencias.bib` en `\cite`.
- El asistente (`assistant.rs`) arranca el agente de 0.3 (`lsx_chat::service`) con la misma
  raíz, las mismas claves y el mismo modelo. Busca primero la raíz portable o `python/.venv` y
  después `%LOCALAPPDATA%\OpenLeaf`. Trabaja sobre una copia en
  `<datos>/documents/<id>/assistant`, nunca sobre el documento.
- Las ediciones dentro de esa copia se aprueban solas; cualquier otro permiso se pregunta en el
  panel. Al acabar el turno, los archivos de texto cambiados se ofrecen como diferencias para
  aceptar, que entra en el historial de deshacer, o descartar.
- Los cambios al archivo principal se revisan en la propia página (`editor/review.ts`):
  `page_of` convierte la propuesta en página sin aplicarla y `diffBlocks` la compara en
  profundidad: párrafos, títulos, elementos de lista y grupos de palabras, también dentro de
  columnas. Lo quitado sale tachado en rojo y lo añadido en verde. Mientras dura la revisión la
  página no se edita.
- Cada trozo (`Hunk`) se acepta o descarta por separado, en la página, en la lista del panel o con
  Ctrl+Intro y Ctrl+Retroceso; Alt+Flecha pasa de uno a otro. De unas columnas nuevas se puede
  aceptar una parte: el documento recibe su armazón solo con ella (`prune`). Aceptar cambia el
  documento; descartar cambia la propuesta.
- El preámbulo y los demás archivos son filas de la misma lista. Aceptar algo de la página trae
  antes las imágenes y el preámbulo (`beforeAccept`): sin él puede no compilar.
- Si la propuesta rehace partes enteras (`isRewrite`), la página toma su aspecto mientras se
  revisa, sin las hojas del PDF actual, y el texto anterior queda plegado.
- El agente compila con el mismo TeX que la aplicación: `assistant.rs` le pasa `PATH` y las
  rutas de estilos. Lo que se sale de la hoja (`Overfull \vbox`, `cut_pages`) cuenta como
  problema para el agente y para la barra de estado.
- Aceptar en la página escribe el texto de la propuesta tal cual (`Document::apply_pm_from` con
  la propuesta como referencia): lo que va junto en ella sigue junto, como
  `\end{minipage}\hfill`, en vez de separarse con líneas en blanco.
- Adjuntos: botón «+» (selector de archivos), arrastrar al panel o Ctrl+V en el mensaje. Cada
  uno viaja en bruto (`assistant_attach`, cabeceras `x-id` y `x-name`) y se guarda en
  `adjuntos/` de la copia, con nombre sin tildes ni espacios; las capturas pegadas se llaman
  `captura-AAAAMMDD-HHMMSS.png`. El mensaje lleva al final una nota con sus rutas, que el panel
  no enseña. Las imágenes (PNG, JPEG, GIF, WebP) y las primeras páginas de los PDF van además
  al modelo con el mensaje (`ChatCmd::Prompt { images }`, ver [04-chat-agente](04-chat-agente.md)):
  si tiene visión, las ve; los adjuntos de texto los lee con sus herramientas. Al aceptar, los
  archivos que no son de texto, nuevos o cambiados en la copia (adjuntos, figuras que generó
  con Python) y que la propuesta nombra, con extensión o sin ella, pasan al documento con la
  misma ruta (`assistant_adopt`). Los archivos de texto nuevos en subcarpetas también se
  proponen (salvo los de `adjuntos/`).
- Ejecutar Python pide permiso en una tarjeta que enseña el script y los paquetes: «Ejecutar»,
  «Permitir en esta conversación» o «No ejecutar». Editar la copia no pregunta. Las
  herramientas que usó cada respuesta se enseñan en una línea discreta y en palabras («Ha leído
  main.tex»). Como mucho 25 MB por
  archivo y 20 por conversación; una conversación nueva los olvida. La ventana admite `blob:`
  en `img-src` para las miniaturas.
- `OPENLEAF_ASSISTANT_FAKE` sustituye el agente por uno que añade un párrafo (o la imagen
  adjunta): así las pruebas no usan red ni claves.
- Herramientas avanzadas (Vista): árbol de archivos en «Código», abrir la carpeta y un terminal
  externo (Windows Terminal o `cmd`) en la carpeta del documento, con TeX en el `PATH`. Con
  un `.leaf`, ese terminal abre la carpeta de trabajo desempaquetada.

## Formato del documento entero

Idioma, letra, cuerpo, interlineado, papel, orientación, márgenes, sangría, espacio entre
párrafos y color de los títulos son atributos del nodo raíz de ProseMirror (`language`,
`font`, `size`, `spacing`, `paper`, `orientation`, `margins`, `indent`, `gap`, `headings`), así que se deshacen y se guardan como cualquier cambio. Rust los
escribe en el preámbulo (`lsx-document`, `settings.rs`) dentro del bloque marcado
`% >>> OpenLeaf`; volver al valor anterior deja el archivo como estaba. `null` significa que el
documento los fija de otra forma y la cinta no deja cambiarlos.

| Atributo | LaTeX |
|---|---|
| `language` | `\usepackage[spanish,es-noshorthands]{babel}` y equivalentes |
| `font` | `modern` (`lmr`), `times` (`ptm`), `helvetica` (`[scaled]{helvet}`) |
| `size` | opción `10pt`/`11pt`/`12pt` de la clase |
| `spacing` | `\linespread{…}` |
| `paper`, `orientation`, `margins` | una línea `\geometry{…}` con solo lo que cambia (`settings/page.rs`); carga `geometry` si nadie lo hacía |
| `indent`, `gap` | `\setlength{\parindent}{…}` y `\setlength{\parskip}{…}`; `null` con el paquete `parskip` |
| `headings` | `titlesec` + `\definecolor{colortitulos}` y `\titleformat` por nivel (`settings/design.rs`); `null` fuera de article, report y book o si el documento ya usa `titlesec`/`sectsty` |

Las cintas «Diseño» y «Disposición» (`ui/PageRibbons.tsx`) cambian estos atributos con
`setDocuments`, en un solo paso de deshacer. Cambiar papel u orientación con los márgenes de la
clase fija los «Normal» (2,5 y 3 cm): `geometry` los calcularía a su manera. Quitar el color de
los títulos no se lleva `xcolor` si el texto lo usa. Las columnas de página (`twocolumn`,
`multicols`) quedan fuera; las de `minipage` sí se editan (ver «Columnas»).

Tamaño y resaltado de un fragmento son marcas: `{\fontsize{14}{16.8}\selectfont …}` y
`\resaltado{color}{…}`, una orden propia sobre `ulem`. `ulem.sty` viaja con la aplicación
(`src-tauri/tex/`) y se copia en `<datos>/tex`, detrás de las carpetas de la instalación en
`TEXINPUTS`: manda la versión instalada si la hay.
Dentro de `\uline`, `\sout` o `\resaltado` un `\textsubscript` suelto rompe la compilación
(«Extra }»): se escribe `\mbox{\textsubscript{…}}` y se lee igual.

## Pegado, ortografía y paquetes

- `editor/paste.ts` limpia el HTML ajeno antes de ProseMirror: listas `mso-list`, notas al pie,
  tablas a `tabular`, `<pre>` a `verbatim`, el título de Word a portada. Lo copiado de la propia
  página (`data-pm-slice`) no se toca. Las imágenes y ecuaciones se avisan y no se pegan.
- `spell.rs` usa el corrector de Windows (`ISpellChecker`); el texto no sale del equipo.
  `editor/spelling.ts` solo envía los párrafos cuyo texto cambió. El diccionario personal es
  `<datos>/dictionary.txt`, nunca el de Windows.
- Las marcas se pintan con la API de resaltados de CSS, no con decoraciones: estas parten el
  texto en elementos y cambian los cortes de línea. Un cambio quita al momento la marca de lo
  tocado, y la palabra que se escribe no se marca hasta salir de ella.
- Un paquete que falta (también un idioma de babel) se ofrece descargar desde la barra de
  estado; solo entonces se compila con `auto_install`.

## Página y código enlazados

- `Document::anchors()` da, para cada texto de la página, de qué bytes del `.tex` sale cada
  posición. Los textos se nombran por su número de orden sin contar los vacíos, que la página
  puede tener de más. `locate.rs` lo traduce a posiciones de CodeMirror (UTF-16, con `\r\n` como
  un carácter) y `editor/counterpart.ts` a las de ProseMirror.
- Un cambio de letra suelto es un bloque protegido que no se ve. `editor/looks.ts` aplica su
  efecto, con decoraciones, a lo que sigue en su caja; un título solo toma el color.
- `Document::protected()` dice qué enseña la página como código. Sus listas van a la par de
  `editor/raw.ts`: lo que aprenda a dibujar uno lo tiene que saber el otro.
- El agente llama a ese análisis con `openleaf-desktop --inspect archivo.tex` (la variable
  `OPENLEAF_INSPECT` le da el ejecutable). Sus herramientas son funciones de su propio proceso
  (`python/lsx_agent/tools.py`); a otros agentes les llegan por MCP (ver «Otros agentes»).
- Si la carpeta de un documento suelto no es ASCII, `preview.rs` compila a través de la unión
  `<borrador>/recursos`: TeX encuentra los archivos por esa ruta, pero no los puede abrir.

## Otros agentes

- `harness.rs` abre Claude Code, Codex, OpenCode o una consola en un seudoterminal (ConPTY), en la
  misma copia del documento que usa el asistente propio. `ui/HarnessTerminal.tsx` lo pinta con
  xterm.js; Rust guarda los últimos 256 KB para repintar al reabrir el panel.
- No avisan al acabar: `assistant.rs` mira la copia cada 0,7 s y propone lo cambiado tras tres
  vueltas iguales. Sin nada pendiente, la copia sigue al documento (`follow`). Al decidir una
  propuesta, `resettle` la pone al día sin pisar lo que el agente haya escrito después.
- `openleaf-desktop --mcp <carpeta>` prepara LaTeX, guías y `--inspect`, y deja la entrada y la
  salida a `lsx_agent.mcp_server`. No ofrece leer, buscar ni editar: esos programas ya lo hacen.
  Sirve para cualquier cliente MCP.
- La configuración va solo en esa sesión: `--mcp-config` (Claude Code), `-c mcp_servers…` (Codex) y
  `OPENCODE_CONFIG_CONTENT` con `--standalone` (OpenCode: su servicio de fondo no la vería).
  Solo se aprueban de antemano las herramientas que no salen de la copia (`SAFE`).
- Cada agente tiene, aparte, los permisos que la persona le dé: no está limitado a la copia.
- `mcp` necesita pywin32, que se activa con un `.pth`; con las librerías en `PYTHONPATH` hay que
  cargarlo a mano (`_load_pywin32`).
