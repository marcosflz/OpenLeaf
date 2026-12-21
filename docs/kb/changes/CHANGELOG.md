---
id: kb/changes/changelog
title: Changelog incremental de OpenLeaf
status: stable
updated: 2026-12-21
source:
  - docs/kb/changes/PLAN-0.2.md
  - git log
tags: [cambios, historia]
related: [kb/changes/plan-0.2]
verified: true
---

# Changelog — OpenLeaf / LaTeX Studio

> Registro incremental de cambios con **porqué**, **territorio** y **evidencia**.
> Formato: `CHG-NNNN`. Estado: `planned` · `doing` · `done` · `reverted`.
> El estado vivo de las tareas está en `PLAN-0.2.md`; aquí queda la historia.

## CHG-0055 — Columnas anidadas y fondo de la hoja en la vista de edición

2026-12-21 · apps/desktop (`flow.rs`, `preview.rs`, `main.rs`, `editor/flow.ts`, `ui/views.tsx`, `api.ts`, `styles.css`, `e2e/columns.mjs`, `e2e/cv.mjs`) · En un CV con una segunda página de otro diseño, la vista de edición montaba unos apartados sobre otros y no enseñaba ni la foto ni el nombre. El PDF estaba bien.

- En una fila de columnas dentro de otra columna, la segunda contaba desde donde acababa la primera. Ahora todas empiezan donde empieza su fila.
- Las bandas y las imágenes que el documento dibuja en `shipout/background` se ven detrás del texto. Se localizan con SyncTeX: de una banda se toma su color, y una imagen se recorta del PDF. Antes solo salían las barras laterales, y un texto blanco sobre una banda no se veía.
- Un grupo con otro tamaño de letra salía 8 px metido: heredaba el estilo de los grupos de la cinta.

Publicado en la 0.4.1.

Evidencia: `columns.mjs` 4/4, con un paso nuevo que reproduce el caso con datos inventados, y una prueba de `flow.rs`; el documento que lo motivó, comparado con su PDF. Pasan las demás suites salvo `live.mjs`, que falla por tiempo igual que la 0.4.0 publicada, medidas a la vez (medianas de 1454 y 1429 ms). `files.mjs` falló una vez de ocho, al guardar justo después de cambiar un nombre; sin aclarar. Workspace fmt, clippy y tests; Vitest 89/89. Límites: una imagen del fondo con texto encima no se dibuja en edición, y los títulos cuyo color depende de la página (`\ifnum\value{page}`) salen en negro.

## CHG-0054 — README de la versión visual, CI y versión 0.4.0

2026-12-21 · repositorio (`README.md`, `docs/img`, `.github/workflows/ci.yml`, `deny.toml`, `Cargo.toml`, `Cargo.lock`, `Makefile`, `installer/openleaf.iss`), apps/desktop (`e2e/readme.mjs`) · El README describía la interfaz anterior y la CI llevaba en rojo desde antes de la versión visual.

- README nuevo, con capturas que genera `e2e/readme.mjs`.
- `cargo-deny` corre en un trabajo de Linux: su acción es un contenedor y en Windows nunca llegó a ejecutarse.
- Al ejecutarse aparecieron cinco avisos de seguridad en dependencias. Se cierran con `serde_json` 1.0.157, `url` 2.5.9 y `rustls-webpki` 0.103.17.
- El workspace pasa a 0.4.0. Decía 0.3.2: una vez publicada la 0.4.0, la app se habría ofrecido a sí misma sin parar.
- Corregido, de antes: con un zoom distinto del 100 %, también junto al código, lo que va tras un `\hfill` no llegaba al margen derecho (`editor/fills.ts`).
- `make build` y `make run` usan la app de Tauri; compilaban la anterior.

- Dos pruebas fallaban solo en GitHub: una carpeta temporal repetida entre procesos y una ruta corta de Windows.
- Publicada la 0.4.0 con `OpenLeaf-Setup.exe`, el nombre que busca el actualizador.

Evidencia: fmt, clippy y tests del workspace, `cargo-deny` 0.22.3 y Vitest 89/89. El actualizador consulta, descarga y verifica contra el GitHub real (`updates -- --ignored`). `columns.mjs` 3/3, con el paso nuevo del zoom, y otras nueve suites de la app. Sin probar: el Setup real encima de una 0.3.1 instalada y el salto desde la app a una versión posterior a la 0.4.0.

## CHG-0053 — La versión visual pasa a `main`

2026-12-21 · repositorio (`.gitignore`) · El usuario pidió publicar la versión visual como rama principal, sin claves.

- `main` avanza sin reescribir historia; la interfaz anterior sigue en el tag `v0.3.1`.
- `config/folders/`, estado de usuario, queda ignorado.

Evidencia: el historial que se publica, revisado entero antes de subir: sin claves, correos reales ni rutas personales nuevas.

## CHG-0052 — Imágenes que se cambian sobre la página

2026-12-20 · apps/desktop (`editor/image-bar.ts`, `editor/objects.ts`, `editor/editor.ts`, `editor/raw.ts`, `pick.ts`, `ui/Objects.tsx`, `ui/ObjectDialogs.tsx`, `ui/PageMenu.tsx`, `ui/DocumentScreen.tsx`, `api.ts`, `styles.css`, `main.rs`), lsx-document (`anchors.rs`) · Para cambiar una foto había que ir a los archivos: en la página ningún sitio dejaba elegir otra.

- Un clic en una imagen saca una barra: cambiarla, alinearla, hacerla más grande o más pequeña, ponerle título y quitarla. También se estira desde las esquinas.
- La nueva ocupa el sitio y el tamaño de la anterior, sin deformarse. También se cambia con el botón derecho, desde su diálogo y pegando otra encima. En una foto recortada en círculo, la nueva lo llena.
- La imagen insertada con el botón queda seleccionada, con su barra.
- Corregido, de antes: escribir con una imagen seleccionada la borraba, y poner título a una figura le cambiaba el tamaño si estaba en centímetros.

Evidencia: `apps/desktop/e2e/images.mjs` 7/7, en claro y en oscuro, y las otras 21 suites, `live.mjs` incluida (mediana 790 ms). Workspace fmt, clippy y tests; Vitest 89/89. Límite: en la página oscura, el hueco a los lados de una foto con fondo de color se ve claro.

## CHG-0051 — Columnas como en el PDF y cambios aprobados por trozos

2026-12-20 · lsx-document (`parse.rs`, `model.rs`, `anchors.rs`, `lib.rs`, `settings/design.rs`), apps/desktop (`flow.rs`, `assistant.rs`, `editor/flow.ts`, `editor/lines.ts`, `editor/review.ts`, `editor/editor.ts`, `editor/raw.ts`, `editor/schema.ts`, `editor/sizes.ts`, `ui/AssistantPane.tsx`, `ui/DocumentScreen.tsx`, `ui/views.tsx`, `styles.css`) · Un CV de dos columnas salía bien en impresión y con los márgenes mal en edición. Además, una propuesta entera era un único cambio, y el aviso repetía botones y tapaba la página.

- Cada párrafo, título y elemento de lista de una columna está donde lo imprime LaTeX, con sus mismos cortes de línea. Antes solo se colocaba la fila entera.
- Corregido: los `\hspace` entre columnas no dejaban hueco, el ancho de las columnas se encogía con Helvetica, `\\[5pt]` perdía su espacio, los márgenes de lista en `em` no seguían el tamaño de letra y el filete de los títulos salía pegado.
- Corregido, también fuera de las columnas: la primera línea de un párrafo pegado a una lista se atribuía al elemento anterior.
- Una propuesta se divide en trozos pequeños que se aceptan o descartan uno a uno, también dentro de columnas nuevas.
- Corregido: tras «Aceptar todo», un Ctrl+Z rápido podía deshacer otra cosa, porque la revisión se cerraba antes de aplicar el texto. Y un mensaje enviado justo después de escribir hacía trabajar al asistente sobre el texto anterior.
- Los cambios salen en una lista en el panel, con el preámbulo y los demás archivos. Desaparecen la barra flotante y los botones repetidos.

Evidencia: `apps/desktop/e2e/columns.mjs` 2/2 (menos de un píxel respecto a SyncTeX, también después de escribir) y `review.mjs` 5/5; en el CV que lo motivó, 42 de 42 párrafos y títulos a 0,30 pt o menos. Otras 18 suites pasan; `code.mjs` fallaba de forma intermitente por el Ctrl+Z y acierta 4 de 4 tras corregirlo. `live.mjs` falla por tiempo, igual que la versión anterior medida a la vez (medianas de 1491 y 1601 ms; antes, 1499 y 1606). Workspace fmt, clippy y tests; Vitest 84/84. Límite: mientras se revisa una propuesta que rehace la página no se ven sus franjas de color.

## CHG-0050 — Tres vistas y árbol de archivos

2026-12-20 · apps/desktop (`tree.rs`, `package.rs`, `session.rs`, `preview.rs`, `assistant.rs`, `main.rs`, `ui/FileTree.tsx`, `ui/files.ts`, `ui/CodeEditor.tsx`, `ui/DocumentScreen.tsx`, `ui/StatusBar.tsx`, `ui/AssistantPane.tsx`, `prefs.ts`, `api.ts`, `styles.css`) · El usuario pidió dejar tres vistas y un visor de archivos con carpetas como el de VS Code.

- Edición, Código e Impresión. Código reúne los archivos, el LaTeX y la página sincronizada; desaparece «Página y código».
- Árbol de archivos: carpetas, crear, cambiar el nombre, mover arrastrando, soltar desde el Explorador, ver imágenes y PDF, y eliminar a la Papelera. Al mover algo se corrige el LaTeX que lo carga. En un `.tex` suelto se puede enseñar toda la carpeta.
- Corregido, de antes: lo escrito justo antes de cambiar de archivo se guardaba en el archivo siguiente.
- Corregido, de antes: editar un capítulo o la bibliografía no contaba como cambio sin guardar ni activaba el autoguardado, y podía perderse al cerrar. Ahora se guarda y se recupera tras un cierre inesperado. Ctrl+S incluye lo último escrito en el código.
- Las imágenes escritas sin extensión se ven en la página.

Evidencia: `apps/desktop/e2e/files.mjs` 11/11 y las otras 18 suites, `live.mjs` incluida (mediana de 759 ms). `boxes.mjs` falló una vez al arrastrar un cuadro en la pasada completa y acertó 13/13 en las tres repeticiones; no se ha encontrado la causa. Workspace fmt, clippy y tests; Vitest 79/79. Queda fuera: pestañas para varios archivos y soltar carpetas enteras.

## CHG-0049 — Claude Code, Codex y OpenCode en el panel del asistente

2026-12-20 · apps/desktop (`harness.rs`, `assistant.rs`, `main.rs`, `ui/HarnessTerminal.tsx`, `ui/AssistantPane.tsx`, `prefs.ts`, `api.ts`, `styles.css`), python (`mcp_server.py`, `__main__.py`) · El usuario quería poder usar otros agentes y no depender solo del propio.

- El panel del asistente deja elegir quién atiende: OpenLeaf, Claude Code, Codex, OpenCode o un terminal. Cada uno se abre ahí mismo y sigue en marcha al cerrar el panel.
- Trabajan sobre la copia del documento. Lo que cambian se propone cuando dejan de escribir y se revisa en la página como lo del asistente propio. La copia sigue lo que escribe la persona.
- `openleaf-desktop --mcp <carpeta>` sirve por MCP las herramientas que esos programas no tienen: ver la página, comprobar qué se edita, compilar, guías, paquetes y Python. Se les pasa solo en esa sesión, sin tocar su configuración.
- Los archivos arrastrados o pegados van a `adjuntos/` y su ruta se escribe en el terminal. El ancho del panel se arrastra.
- La aplicación ya no busca DLL en la carpeta actual, que al abrir un documento es la suya.

Evidencia: `apps/desktop/e2e/harness.mjs` 11/11 con un programa simulado que usa el servidor MCP real; Claude Code, Codex y OpenCode reales llaman a `check_page` con la misma configuración. Las demás suites pasan salvo `live.mjs`, que falla por tiempo como antes del cambio (mediana de 1505 ms; antes, 1441 y 1509). Queda fuera: cada programa pide confiar en la carpeta la primera vez con cada documento.

## CHG-0048 — Página y código enlazados, y el asistente sabe qué se puede editar

2026-12-19 · lsx-document (`anchors.rs`, `parse.rs`, `emit.rs`, `model.rs`, `pm.rs`, `settings/design.rs`, `lib.rs`), apps/desktop (`inspect.rs`, `locate.rs`, `preview.rs`, `assistant.rs`, `main.rs`, `editor/looks.ts`, `editor/counterpart.ts`, `editor/colors.ts`, `editor/raw.ts`, `editor/schema.ts`, `editor/editor.ts`, `ui/PageMenu.tsx`, `ui/CodeEditor.tsx`, `ui/DocumentScreen.tsx`, `ui/views.tsx`, `styles.css`), python (`page.py`, `tools.py`, `prompts.py`) · El asistente rehízo un CV que en el PDF salía bien y en la página salía a trozos de código, con el texto negro sobre la barra azul. Solo veía el PDF. Además, el usuario pidió ver en un lado lo que selecciona en el otro.

- La página entiende versalitas, grupos con `\fontsize`, `\centering` o `\sffamily`, y los cambios sueltos (`\color{white}`, `\small`…), que valen para lo que sigue en su caja. `\newpage` pegado al texto va aparte.
- Los títulos toman de `titlesec` también las versalitas y los espacios de `\titlespacing`.
- `openleaf-desktop --inspect` dice qué se edita y qué se ve como código, y por qué. El agente lo recibe tras cada escritura y con la herramienta `check_page`.
- Lo seleccionado en la página se marca en el código y al revés, en la vista dividida. Clic derecho en la página: cortar, copiar, pegar y «Ver en código».
- Un documento suelto en una carpeta con tildes o eñes no encontraba sus imágenes al compilar: ahora TeX llega a ella por un enlace con nombre simple.

Evidencia: 16 de las 17 suites e2e, con `apps/desktop/e2e/link.mjs` 8/8. `live.mjs` falla por tiempo (mediana de unos 1370 ms, con el límite en 1000) igual que la versión anterior medida el mismo día en el mismo equipo (1441 y 1509 ms): queda por investigar. `lsx-document` 52/52; Vitest 75/75; pytest 65/65; la misma petición repetida en la app con el asistente real acaba sin código a la vista y compilando.

## CHG-0047 — Número de página

2026-12-19 · lsx-document (`settings/numbers.rs`, `settings.rs`, `lib.rs`, `pm.rs`), apps/desktop (`flow.rs`, `ui/PageNumbers.tsx`, `editor/numbers.ts`, `editor/editor.ts`, `editor/commands.ts`, `editor/schema.ts`, `ui/Objects.tsx`, `ui/DocumentScreen.tsx`, `styles.css`), python (`prompts.py`) · El usuario no podía quitar ni cambiar el número de página: lo ponía la clase y en la página solo se veía como parte del PDF.

- Insertar › Número de página: seis sitios, texto y formato, y quitar.
- En la hoja, el número se pulsa para editarlo y se arrastra a otro sitio. Doble clic en un encabezado o pie vacío lo pone ahí.
- Panel: texto libre (`#` el número, `##` el total), cinco formatos, desde cuál empezar y si sale en la primera hoja.
- Con `fancyhdr`, o en un libro, se conserva lo demás del encabezado y el pie.

Evidencia: `apps/desktop/e2e/numbers.mjs` 8/8, que lee el texto del PDF; `lsx-document` 46/46; Vitest 69/69; workspace fmt, clippy y tests. `fancyhdr` se probó compilando a mano, porque no está en el TeX del equipo de pruebas.

## CHG-0046 — Cuadros de texto

2026-12-19 · lsx-document (`model.rs`, `parse.rs`, `emit.rs`, `pm.rs`, `lib.rs`), apps/desktop (`flow.rs`, `editor/boxes.ts`, `editor/box-view.ts`, `editor/flow.ts`, `editor/editor.ts`, `editor/objects.ts`, `editor/raw.ts`, `editor/schema.ts`, `ui/Objects.tsx`, `ui/views.tsx`, `styles.css`), python (`prompts.py`) · Petición del usuario: algo como los cuadros de texto de Word, para dividir la hoja de forma sencilla e interactiva.

- Insertar › Cuadro de texto: uno simple, uno dibujado con el ratón, o la hoja dividida en seis repartos. Si la hoja tiene contenido, el reparto va en una nueva.
- Se mueven por el borde, también a otra hoja, y se estiran por ocho tiradores, con guías hacia los márgenes, el centro y los demás cuadros. Relleno, borde, duplicar y eliminar en una barra junto al cuadro.
- Dentro se escribe como en la página: títulos, listas, imágenes, tablas y ecuaciones. Figuras y tablas dejan de flotar, porque ahí LaTeX no lo admite.
- En el `.tex` son el entorno `cuadrotexto`, que el editor define en el preámbulo sin paquetes nuevos (solo `xcolor` si llevan color).
- Una tabla sencilla sin recorte del PDF se dibuja como tabla y no como código.

Evidencia: `apps/desktop/e2e/boxes.mjs` compara cada cuadro de la página con su sitio en el PDF (menos de 1 mm); `lsx-document` 43/43; Vitest 66/66; workspace fmt, clippy y tests.

## CHG-0045 — Filas de columnas como en el PDF

2026-12-19 · lsx-document (`model.rs`, `parse.rs`, `emit.rs`, `pm.rs`, `lib.rs`, `settings/design.rs`), apps/desktop (`editor/raw.ts`, `editor/objects.ts`, `ui/Objects.tsx`, `ui/views.tsx`, `styles.css`) · El usuario abrió un CV creado con una versión anterior y la página lo dibujaba desplazado y fuera de la hoja.

- Una línea en blanco entre dos `minipage` empieza otra fila (`Block::Box::breaks`). Antes todas iban en la misma y sus anchos sumaban más que el texto.
- Si los anchos de una fila suman más que el texto, la caja baja de línea en vez de salirse.
- `\MakeUppercase` solo pone los títulos en mayúsculas cuando en el PDF también lo hace.
- `\textcolor{rojo}{\bfseries …}` conserva la negrita, y las viñetas toman el símbolo y el color de `\setlist`.
- El hueco de una foto (`\fcolorbox` con «FOTO») se dibuja como recuadro; el doble clic pide la imagen y la pone en su sitio.

Evidencia: `lsx-document` 41/41; Vitest 58/58; workspace fmt, clippy y tests; las 15 suites de `apps/desktop/e2e`; el documento del usuario, en una copia, comparado con su PDF. El doble clic en el hueco de la foto solo está probado por partes, sin el selector de archivos de Windows.

## CHG-0044 — La prueba del CV, arreglada y repetida

2026-12-18 · lsx-document (`parse.rs`, `model.rs`, `emit.rs`, `pm.rs`, `lib.rs`, `settings/design.rs`), lsx-latex (`logparse.rs`), lsx-chat (`sidecar.rs`, `service.rs`, `conversation.rs`), apps/desktop (`assistant.rs`, `preview.rs`, `session.rs`, `editor/*`, `ui/*`), python (`latex.py`, `tools.py`, `vision.py`, `server.py`, `prompts.py`) · Petición del usuario: arreglar todo lo que falló al pasar un CV real al diseño de otro PDF, y repetir la prueba.

- El asistente compila con el mismo LaTeX y las mismas carpetas de estilos que la aplicación.
- El texto que se sale de la hoja se avisa en la barra de estado («Hay texto cortado en el PDF») y al agente.
- `compile` y `view_page` dicen primero lo que falta por arreglar; el agente sabe cuándo se le acaba el turno y los límites se explican una sola vez y en español.
- La página enseña fotos en su sitio, letra de palo seco, estilo de los títulos (`titlesec`) y de las listas (`enumitem`), fondo de la hoja tomado del PDF, columnas vacías o con ancho en mm, y `\hfill` hasta el margen.
- Un grupo con formato que abarca varios bloques (`{\small …}`) se edita; antes salía como código. `{\Huge … \par}` acaba párrafo.
- Una propuesta que rehace el documento se revisa con el aspecto que tendrá y el texto anterior plegado.
- **Pérdida de diseño al aceptar:** si un cambio iba de una columna a otra, la página las fundía y lo escribía así en el archivo. `editor/replace.ts` aplica ahora un cambio exacto y lo comprueba.
- Las columnas escritas desde la página no llevan líneas en blanco entre ellas.
- El doble clic en el texto de una columna ya no abre «Imagen».

Resultado de repetir la prueba: un turno de entre uno y dos minutos (antes tres turnos, unos 33 minutos y dos límites agotados), todo el texto de origen presente, ningún dato de la persona del modelo, y un retoque por chat que cambia solo las líneas pedidas. Reabrir el documento da el mismo `.tex` byte a byte.

Límites: en modo oscuro los colores del fondo se invierten (el rojo se ve rosa). El espacio alrededor de los títulos con `\titlespacing` no se lee: la página puede quedar algo más larga que el PDF.

Evidencia: workspace fmt, clippy y tests; `lsx-document` 39/39; Vitest 57/57; `uv run pytest` 63/63; las 15 suites de `apps/desktop/e2e` con el ejecutable de publicación; prueba real con la suscripción de Claude (Haiku): adjuntar, pedir el diseño, aceptar, editar a mano, retocar por chat, guardar, exportar y reabrir.

## CHG-0043 — Plantillas del asistente editables sobre la página

2026-12-18 · lsx-document (`model.rs`, `parse.rs`, `emit.rs`, `pm.rs`, `lib.rs`), apps/desktop (`flow.rs`, `session.rs`, `main.rs`, `editor/schema.ts`, `editor/flow.ts`, `editor/raw.ts`), python (`prompts.py`, `vision.py`), xtask (`dist.rs`) · Petición del usuario: tras pedir al asistente una plantilla de CV a partir de un PDF, no se podía editar sobre la página; todo abría el LaTeX. Prueba real con la suscripción de Claude (Haiku) y el PDF de la persona. Arreglos:

- Aceptar la propuesta en la página separaba `\end{minipage}\hfill` con líneas en blanco y rompía las dos columnas; ahora escribe el texto de la propuesta tal cual.
- Las `minipage` seguidas son columnas editables, y una edición dentro de una caja solo toca su texto.
- El lector acepta `{\color{nombre} …}`, llaves sin orden (`{[Teléfono]}`) y `\hfill{…}`.
- `\hfill`, `\\[4pt]` y los cambios de tamaño sueltos se ven por su efecto.
- Los colores de `\definecolor` se pintan en la página.
- Al reescribir, un `[` tras `\\` va como `{[}`; antes LaTeX lo leía como espacio del salto.
- El agente tiene instrucciones para escribir LaTeX editable y comprobarlo con `view_page`.
- Con Claude por suscripción, un argumento numérico escrito como texto (`"1"`) cortaba el turno; ahora toma el tipo del esquema.
- `xtask dist --clean` borraba a medias una carpeta en uso; ahora la mueve aparte primero y, si no puede, no borra nada.

Evidencia: pruebas nuevas de `lsx-document` (31/31), entre ellas un CV del asistente que se lee con solo los dos separadores protegidos y se edita sin tocar lo demás; workspace fmt, clippy y tests; src-tauri 17; Vitest 48/48; `uv run pytest` 61/61; prueba real (adjuntar el PDF, pedir la plantilla, aceptar, editar en la columna): compila, `view_page` funciona y el doble clic no abre el LaTeX.

## CHG-0042 — El asistente lee PDF, mira sus páginas y ejecuta Python con uv

2026-12-18 · python (`lsx_agent/vision.py`, `pyrun.py`, `tools.py`, `server.py`, `providers.py`, `prompts.py`), apps/desktop (`assistant.rs`, `AssistantPane.tsx`), lsx-chat (pruebas), `scripts/get-agent.ps1`, `xtask dist` · Petición del usuario: más herramientas y Python con uv portable. Un PDF adjunto no llegaba al modelo y `read` no lo leía. Ahora sus primeras páginas van como imágenes y `read` devuelve su texto. `view_page` compila y enseña las páginas del documento al modelo, y `view_pdf` las de otro PDF. `python` ejecuta scripts con uv tras aprobarlo la persona viendo el script. Claude por suscripción no recibía imágenes (la CLI iba solo con texto): `ClaudeCodeVision` las manda por `stream-json`. Evidencia: `uv run pytest` 60/60, con una ejecución real con uv; `agent_tools.rs` y `agent_images.rs` pasan con `.venv` y con el agente empaquetado (permiso con el script, `tabla.tex` creada, PDF de 6 páginas → 4 imágenes); una llamada real a Haiku por la suscripción con un cuadrado rojo contestó «Rojo»; `view_page` con TeX real devuelve 2 páginas; workspace fmt, clippy y tests; src-tauri 17 tests; Vitest 46/46.

## CHG-0041 — El asistente ve las imágenes adjuntas

2026-12-18 · python (`lsx_agent/server.py`, nas-adk 0.5.0 → 0.6.0), lsx-chat (`service.rs`, `sidecar.rs`), apps/desktop (`assistant.rs`), `scripts/get-agent.ps1` · Petición del usuario: volver a apoyarse en nas-adk para que el agente vea las imágenes. nas-adk 0.6.0 trae `UserImages`, que las añade al mensaje del turno y avisa al modelo si no tiene visión. `session.prompt` acepta `images` (rutas en la carpeta de la sesión); un agente anterior que no lo conoce recibe solo el texto. Hay que volver a montar `agent/` (`get-agent.ps1 -Force`) para que la instalación use 0.6.0. Evidencia: `uv run pytest` 49/49 con dos pruebas nuevas; `crates/chat/tests/agent_images.rs` con el proceso Python real y un proveedor local falso: la petición HTTP lleva `data:image/png;base64,…`, y sin la imagen la prueba falla; la misma prueba pasa con el agente empaquetado (`LSX_AGENT_DIR`, Python embebido + nas-adk 0.6.0); `dist\openleaf` montado con `xtask dist` pasa attach 6/6, documents 17/17 y layout 6/6; instalador `OpenLeaf-0.4.0-Setup.exe` generado; workspace fmt, clippy y tests correctos.

## CHG-0040 — Adjuntos para el asistente

2026-12-18 · apps/desktop (`assistant.rs`, `main.rs`, `ui/AssistantPane.tsx`) · Petición del usuario: pasar archivos al asistente con un botón «+», arrastrándolos o pegándolos con Ctrl+V. Se copian en `adjuntos/` de la copia del agente y el mensaje los nombra; si la propuesta aceptada los usa, pasan al documento. Límite conocido: el agente no ve las imágenes (su parte en Python solo recibe texto); las coloca en el documento. Evidencia: `e2e/attach.mjs` 6/6 (selector, pegado, arrastre, nota oculta, imagen adoptada que compila, conversación nueva); pruebas de `assistant.rs`; code, documents y objects correctos.

## CHG-0039 — Pestañas Diseño y Disposición

2026-12-18 · lsx-document (`settings/page.rs`, `settings/design.rs`), apps/desktop (`ui/PageRibbons.tsx`, `session.rs`) · Estaban desactivadas desde F0 y ninguna fase del plan las incluía. Disposición: márgenes (Normal, Estrecho, Moderado, Ancho y personalizados), orientación, tamaño del papel, sangría de primera línea y espacio entre párrafos. Diseño: color de los títulos, letra y conjuntos de espaciado entre párrafos. Todo va al bloque del editor del preámbulo y volver atrás deja el archivo como estaba; la estimación de la página antes de compilar usa ya el papel y los márgenes. Fuera por ahora: columnas, tipo de documento, color de página y marca de agua. Evidencia: `e2e/layout.mjs` 6/6; pruebas de `lsx-document` de ida y vuelta; page, documents, breaks, objects, code, fidelity y live correctos.

## CHG-0038 — Sin parpadeo al pasar de hoja

2026-12-18 · apps/desktop (`ui/DocumentScreen.tsx`) · Al enviar lo escrito, la página volvía a aplicar la composición de la compilación anterior. Esa composición es de antes de las últimas teclas: deshacía el salto provisional, quitaba la hoja nueva y el desplazamiento saltaba hasta que llegaba la compilación siguiente. Ahora cada compilación se aplica una sola vez por vista y zoom. Evidencia: registro fotograma a fotograma, donde el cursor ya no se mueve al enviar ni al llegar el PDF nuevo; breaks, page, code, fidelity, live, objects y documents correctos.

## CHG-0037 — Intro en un documento en blanco

2026-12-18 · apps/desktop (`editor/flow.ts`, `ui/views.tsx`) · En un documento en blanco LaTeX no imprime nada y SyncTeX no da la zona de texto: la hoja quedaba con alto cero, cada Intro añadía una hoja y el cursor salía de ella. El texto, además, empezaba en el borde de la hoja. Ahora esas hojas usan los márgenes estimados del documento y, sin zona de texto válida, no se pagina. Evidencia: `e2e/breaks.mjs` 4/4, con el paso «desde una hoja en blanco, sin escribir antes»; fidelity y documents correctos.

## CHG-0036 — Revisión en la página, saltos de página y pintar solo lo visible

2026-12-18 · apps/desktop, lsx-document (`pm.rs`, `parse.rs`) · Tres peticiones del usuario tras F6:

- Los cambios del asistente se revisan en la página, como en un editor de código: tachado en rojo, añadido en verde, botones por cambio y barra «N de M».
- Pulsar Intro muchas veces pasa a una hoja nueva como en Word. El cursor no sale nunca de la hoja y las líneas en blanco llegan al PDF como `\mbox{}`.
- En documentos largos solo se maqueta y pinta lo que está a menos de dos hojas de la pantalla.

Antes un párrafo vacío no se guardaba: se veía en la página, pero no en el PDF ni al volver a abrir.

Evidencia:

- `e2e/breaks.mjs` 3/3: 60 pulsaciones de Intro sin salir de una hoja, LaTeX crea la segunda hoja y las líneas en blanco vuelven al abrir.
- `e2e/code.mjs` 8/8, con aceptar y descartar cambio a cambio en la página.
- Pruebas `las_lineas_en_blanco_de_la_pagina_llegan_al_pdf_y_vuelven` y `review.test.ts`.
- En 70 páginas (`typing.mjs`), escribir pasa de una mediana de 17–18 ms a 11 ms; tras una pausa, el p95 de 59–207 ms a 21–65 ms; la página se recoloca en una mediana de 695 ms (`live.mjs`).
- Recorridos page, objects, documents, run, upgrade y fidelity correctos.

## CHG-0035 — Fase F6: la app nueva sustituye a 0.3 en el instalador

2026-12-18 · apps/desktop, crates/setup (nuevo), crates/ui, xtask (`dist.rs`), installer, CI · `ai_setup.rs` y `updates.rs` pasan de `crates/ui` al crate `lsx-setup`, sin GPUI. `crates/ui` los reexporta y 0.3 sigue igual. La app de escritorio gana:

- Opciones › Asistente de IA, con los mismos `ai.json` y `ai.model` que usa 0.3.
- Aviso de versión nueva y actualización con el instalador verificado.
- Importación única de los proyectos y el tema de 0.3.
- Terminal y carpeta en Vista.

`xtask dist` y el flujo del instalador empaquetan ahora la app de Tauri como `openleaf.exe`. El Setup asocia `.leaf` y ofrece `.tex` en «Abrir con».

Evidencia:

- `e2e/upgrade.mjs` 7/7: proyectos, tema, claves y ajustes de 0.3 intactos, controles con nombre accesible, trabajo solo con teclado, arranque en 712 ms e instalación encima de 0.3.
- Pruebas `los_proyectos_de_0_3_pasan_a_recientes_una_sola_vez` y `lsx-setup` 19/19.
- Recorridos code, objects, page, run, documents, fidelity, live y typing.

## CHG-0034 — Fase F5: código y asistente

2026-12-18 · lsx-document (`lib.rs`), apps/desktop · Vista de código editable (CodeMirror 6, MIT) con errores en su línea, autocompletado de órdenes, entornos, etiquetas y citas, y deshacer compartido con la página. Nueva vista «Página y código». Asistente de IA en panel lateral: usa el agente de 0.3 sobre una copia del documento y ofrece los cambios como diferencias para aceptar o descartar. Abrir carpeta y terminal externo como herramientas avanzadas. Corrige un fallo del modelo: lo escrito en un cuerpo vacío quedaba en la misma línea que `\end{document}`. Evidencia: `e2e/code.mjs` 7/7 (asistente simulado), pruebas `escribir_en_un_documento_vacio_deja_cada_cosa_en_su_linea` y `la_propuesta_son_los_archivos_que_el_agente_cambio_en_la_copia`, `diff.test.ts`, y los recorridos objects, live, page, run y documents.

## CHG-0033 — Fase F4: objetos sin abrir el código

2026-12-18 · lsx-document (`emit.rs`), apps/desktop · Pestañas Insertar y Referencias con tabla (cuadrícula y editor de celdas, filas, columnas, alineación, bordes y título), imagen (botón, pegar o arrastrar; ancho y título), ecuación (paleta, LaTeX y vista al momento), vínculo (Ctrl+K), símbolo, salto de página, nota al pie, cita con fuente nueva en `referencias.bib`, bibliografía, tabla de contenido y referencia cruzada. Los números de referencias y citas en la página salen del `.aux`. Un `.leaf` guardado no perdía las imágenes añadidas porque se copiaba del zip anterior: ahora se reescribe con la carpeta. Evidencia: `e2e/objects.mjs` 11/11 (informe con tabla, figura, ecuación, índice, cita y bibliografía sin abrir el LaTeX), `objects.test.ts` 8/8, prueba `los_objetos_insertados_cargan_sus_paquetes`, `numeros_de_etiquetas_y_citas_del_aux` y los recorridos anteriores. Incluye el formato pendiente de una prueba de F3 en `engine.rs`.

## CHG-0032 — Fase F3: compilación en vivo en menos de un segundo

2026-12-18 · lsx-latex (`engine.rs`), apps/desktop · En el documento largo de prueba (70 páginas) la página tardaba 1,1 s en recolocarse tras la última tecla: 300 ms de espera, 600 ms de `latexmk` y el resto en leer SyncTeX y colocar. La vista en vivo hace ahora una sola pasada de `pdflatex` cuando ya hay auxiliares y solo recurre a `latexmk` si hace falta otra; la espera baja a 200 ms. Un error de LaTeX conserva la última página buena sin frenar la escritura. Evidencia: `e2e/live.mjs` (mediana 780 ms, peor 952 ms; 23 ms por tecla con el PDF roto; impresión en la misma posición), prueba `la_pasada_rapida_sabe_cuando_hace_falta_otra` y los recorridos run, documents, fidelity, page y typing.

## CHG-0031 — Fase F2: página editable con formato, pegado y ortografía

2026-12-18 · lsx-document (`settings.rs`, `unicode.rs`, `parse.rs`, `emit.rs`, `pm.rs`), lsx-latex (`logparse.rs`), apps/desktop · Completa la fase F2 del plan: letra, tamaño, resaltado, interlineado, idioma y cuerpo del documento, título con o sin número, pegado limpio desde Word y la web, búsqueda con mayúsculas y palabra completa, y ortografía con el corrector de Windows. Los ajustes del documento entero viven en el preámbulo dentro de un bloque marcado; volver atrás deja el archivo igual. `ulem.sty` viaja con la aplicación porque las instalaciones de TeX de este equipo no lo traen. Un paquete o idioma de babel que falta se ofrece descargar; nunca sin pedirlo. Los subrayados de ortografía se pintan con la API de resaltados de CSS: como decoraciones partían el texto y cambiaban los cortes de línea. Evidencia: `cargo test -p lsx-document` (ida y vuelta y ediciones aleatorias sin tocar bytes ajenos, también en archivos rotos), Vitest con un HTML real de Word, `e2e/page.mjs`, `e2e/fidelity.mjs` con 13 documentos (2 nuevos en Times y Helvetica a 1,5) y los recorridos de F0 y F1.

## CHG-0030 — Fase F1: inicio, plantillas y documentos en ventanas

2026-12-17 · apps/desktop, assets/templates · Elimina el nombre, la carpeta y la confirmación previos a escribir. Ocho plantillas, «Guardar como plantilla» con sus recursos, pregunta al cerrar sin guardar, una ventana por documento, instancia única, abrir desde el Explorador, exportar zip y lista de archivos. Un documento vacío ya produce una hoja en blanco en vez de un error. Evidencia: `e2e/documents.mjs`, 17 de 17 pasos en release.

## CHG-0029 — `.leaf`: un zip con el LaTeX y sus recursos

2026-12-17 · apps/desktop (`package.rs`, `session.rs`) · Un documento es un solo archivo que cualquiera puede descomprimir. Al guardar solo se reescribe el `.tex` principal; el resto se copia sin recomprimir. También abre zips de otros editores y carpetas con `.tex`. «Guardar como» desde una carpeta incluye solo los archivos que usa el documento; antes perdía las imágenes. La extracción ignora rutas fuera de su carpeta y limita tamaño y número de archivos. Evidencia: pruebas de `session.rs` y, en la aplicación real, un `.leaf` extraído con `Expand-Archive` y compilado con latexmk.

## CHG-0028 — La página de edición coincide con el PDF

2026-12-17 · apps/desktop (`flow.rs`, `flow.ts`, `lines.ts`), lsx-document (`leaves`) · La edición calculaba márgenes y saltos por su cuenta y difería del PDF hasta 256 px, a menudo en otra hoja. Ahora toma de SyncTeX y de una sonda en la copia compilada las medidas, hojas, líneas y cortes reales. Tablas, figuras y cabeceras se muestran recortadas del PDF. Adelanta la paginación prevista en F3. Evidencia: `e2e/fidelity.mjs` compara 11 documentos: mismas hojas y cortes, menos de 1 px en vertical y 2,4 px en horizontal en títulos centrados.

## CHG-0027 — Prueba F0: aplicación Tauri con página editable

2026-12-17 · apps/desktop, lsx-document (nuevos), lsx-latex (`CompileRequest::env`) · Comprueba si Tauri, Fluent UI y ProseMirror permiten la experiencia de Word antes de retirar GPUI. `lsx-document` convierte el `.tex` en bloques y reescribe solo los que cambian. La aplicación cubre inicio, cinta, guardado, recuperación, PDF y código. `env` permite compilar una copia en la carpeta de trabajo con las imágenes del documento. Evidencia: pruebas de ida y vuelta y de edición aleatoria, Vitest, 14 pasos sobre la aplicación real (`npm run e2e`) y medidas de escritura (`e2e/typing.mjs`) recogidas en [PLAN-0.4](PLAN-0.4.md).

## CHG-0026 — Los documentos creados desde plantilla se abren

2026-12-17 · lsx-ui (`app.rs`) · El asistente abría la confirmación de cambio de carpeta antes de cerrarse y el kit cerraba esa confirmación en su lugar. El documento quedaba creado sin abrirse. Ahora la apertura se aplaza. La prueba crear_desde_plantilla_abre_el_documento fallaba antes del arreglo y ahora pasa. Formato, Clippy, pruebas del workspace y OKF correctos. El rediseño posterior se propone en [PLAN-0.4](PLAN-0.4.md).

## CHG-0025 — Foco de escritura y visor opcional

2026-12-16 · lsx-ui · El editor visual gana espacio al ocultar el PDF de inicio. El cursor verde facilita localizar el punto de inserción sobre papel claro y oscuro. La prueba visual_roundtrip comprueba el foco y escribe sin hacer clic.

## CHG-0024 — Galería de inicio visual

2026-12-16 · lsx-ui · El arranque experimental parecía idéntico al habitual. La galería permite iniciar un documento o recuperar proyectos desde la primera pantalla. La prueba gallery_blank_opens_creation_dialog cubre selección, cancelación y regreso al editor.

## CHG-0023 — Página visual experimental

2026-12-15 · En curso · lsx-ui

Para evaluar la escritura sobre el documento sin perder macros se proyectan rangos del editor sobre campos GPUI. La cinta ofrece estilos y plantillas. Las pruebas visual_roundtrip y visual_inline_selection verifican edición, selección, historial entre vistas y conservación al guardar. El archivo guardado en la primera prueba produjo un PDF de una página con pdfLaTeX.

## CHG-0022 — Carpetas locales, agente y terminales

2026-12-15 · Validado localmente · lsx-ui

El cambio de proyecto solo sustituía el árbol. Se reconstruye el shell para mantener una
única raíz y se aíslan sesiones y copias. Se actualizan el tema oscuro, el explorador y el
panel derecho con pestañas de agente y ConPTY. Evidencia en las pruebas de project, app
y app::terminal. Cargo test superó 360 pruebas (5 omitidas), incluidos CMD y PowerShell en carpetas con espacios. Formato, Clippy y OKF correctos. Captura local de escritorio en `shots/shell-terminal.png` (sin versionar). [Funcionamiento](../architecture/06-ui-shell.md).

## CHG-0021 — Actualización desde la app y cambio de nombre a OpenLeaf (0.3.2)

- **Fecha:** 2026-12-13
- **Tarea:** P3-UPD-1 / P3-BRAND-1
- **Estado:** done
- **Territorio:** `crates/ui` (`updates.rs`, `update_dialog.rs`, shell, ajustes, paleta),
  `crates/core/src/{config,root}.rs`, `crates/latex/src/root.rs`, `app/`, `xtask/`, `python/`,
  `installer/`, `scripts/`, CI, `Makefile` y docs vigentes.
- **Porqué:** había que enterarse de cada versión y bajarla a mano (auditoría, punto 40), y el
  producto y el repositorio tenían nombres distintos.
- **Qué cambia:**
  - Aviso de versión nueva, descarga verificada por SHA-256, instalación y reapertura.
  - `openleaf.exe`, `OpenLeaf-Setup.exe`, `dist/openleaf` y variable `OPENLEAF_ROOT`.
  - Se conservan `AppId`, las variables antiguas y la clave interna del historial del chat.
- **Evidencia:**
  - Tests del workspace y del agente en verde. Test de red (`updates -- --ignored`): consulta real,
    descarga del asset de la 0.3.1, SHA-256 correcto y rechazo de un hash falso.
  - Instalador de prueba con otro `AppId`: actualización con la app abierta en 12 s, sin diálogos;
    reemplaza, borra los restos de `latex-studio.*`, conserva `workspace/` y `config/`, no descarga
    TeX y reabre la app. Desinstalado después sin dejar registro ni accesos.
  - **No verificado**: el recorrido completo desde el botón de la app (necesita una release
    posterior a la 0.3.2) ni la actualización sobre una 0.3.1 real.

## CHG-0020 — Instalador: actualizar sobre la versión instalada y release 0.3.1

- **Fecha:** 2026-11-21
- **Tarea:** release 0.3.1 (instalador)
- **Estado:** done
- **Territorio:** `installer/latex-studio.iss`, `docs/release-notes.md`, `docs/kb/changes/CHANGELOG.md`.
- **Qué cambia:**
  - **Actualizar sin desinstalar**: el `AppId` es fijo desde el primer instalador, así que Inno
    reconoce la instalación previa y reutiliza su carpeta. Pero con `CloseApplications=no`, si la
    app estaba abierta, no podía reemplazar `latex-studio.exe`. Ahora es `CloseApplications=yes`
    (Administrador de reinicio de Windows) con `RestartApplications=no`.
  - Se mantiene el `AppId` (`{8C1D9D2E-…}`): cambiarlo rompería la actualización de 0.1.0/0.2.0/0.3.0.
- **Evidencia:**
  - `ISCC` compila `installer\latex-studio.iss` (0.3.1) sin errores; `xtask dist` y `kb check` en verde.
  - **No verificado**: la actualización de extremo a extremo en Windows (cierre de la app abierta y
    reemplazo del exe). Un intento de prueba aislada con otro `AppId` no llegó a ejecutarse por un
    fallo del arnés de prueba, no del instalador.

## CHG-0019 — Botones de la barra superior y del chat, modelos de Claude y suscripción de ChatGPT

- **Fecha:** 2026-11-15
- **Tarea:** P3-AI-3 / P3-UI-4
- **Estado:** done
- **Territorio:**
  - `crates/ui/src/{app,ai_setup,settings_providers}.rs`, `crates/ui/src/panels/chat.rs`,
    `crates/ui/locales/es.yml`;
  - `python/lsx_agent/{__init__,__main__,providers,chatgpt}.py`, `python/tests/*`,
    `python/pyproject.toml`, `python/uv.lock`;
  - `scripts/get-agent.ps1`, `docs/release.md`, `docs/release-notes.md`.
- **Qué cambia:**
  - **Bug (0.3.0)**: el engranaje, los toggles de paneles y la barra de menús no respondían en
    Windows. La barra del `TitleBar` es zona `Drag` y GPUI respondía `HTCAPTION` con un botón
    encima, así que el clic se convertía en «mover ventana». Cada grupo interactivo lleva
    ahora `.occlude()`.
  - **Bug (0.3.0)**: los menús de la cabecera del chat (modo, permisos, modelo, sesiones) se
    anclaban con `BottomRight` (abren hacia arriba, sobre la toolbar). Pasan a `TopRight`.
  - **nas-adk 0.3.0 → 0.5.0**. Shim de Windows para su `import fcntl/termios` (ver
    `kb/architecture/chat-agente`).
  - **Claude**: «Elegir modelos» lista lo que anuncia el CLI con la sesión de la persona
    (alias y versiones; 14 modelos en el equipo de prueba). Si falla, se usan los alias. Se
    añade `fable` a los sugeridos.
  - **ChatGPT**: nueva suscripción con «Sign in with ChatGPT» (OAuth con PKCE de nas-adk,
    redirección capturada en `127.0.0.1:1455`), renovación del token con rotación,
    desvincular y modelos del plan.
- **Corrección de CHG-0018**: allí se dijo que ChatGPT quedaba fuera porque nas-adk no lo
  soportaba. Era incorrecto: nexus lo implementa, y nas-adk lo trae desde 0.4.0.
- **Evidencia:**
  - Gates: `fmt`, `clippy -D warnings`, `cargo test --workspace` (345), `kb check`; agente:
    `pytest` (47) y `ruff`.
  - Tests nuevos: shell real con `TestAppContext` (engranaje abre Ajustes, toggle oculta el
    PDF, los cuatro menús del chat reciben el foco), ChatGPT (vinculación con redirección,
    refresco con rotación, refresco rechazado, desvincular, catálogo del plan), fallback de
    Claude y estado de ChatGPT en Rust.
  - Listado real de Claude contra el CLI instalado (`--list-models claude-code`).
  - Límite: la prueba de impacto de Windows (`HTCAPTION`) no se puede simular en tests ni
    con clics inyectados (bloqueados en esta sesión). El arreglo se apoya en el código de
    GPUI (`handle_hit_test_msg` + `HitboxBehavior::BlockMouse`). Revisión manual pendiente.
  - Inicio de sesión real de ChatGPT pendiente de una cuenta: probado con OpenAI simulado.

## CHG-0018 — Gestión de proveedores y modelos como en nexus: Claves de API y Suscripciones

- **Fecha:** 2026-11-15
- **Tarea:** P3-AI-2
- **Estado:** done
- **Territorio:**
  - `python/lsx_agent/{providers,__main__}.py` y `python/tests/test_providers.py`;
  - `crates/ui/src/{ai_setup,settings_providers,settings_ui,app,lib}.rs` y
    `crates/ui/src/panels/chat.rs`;
  - `crates/chat/src/{service,protocol}.rs`;
  - `crates/ui/locales/es.yml`.
- **Qué cambia:**
  - Proveedores en dos familias, cada una con su sección de Ajustes: **Claves de API**
    (OpenRouter, OpenAI, Anthropic, Gemini, DeepSeek, LM Studio) y **Suscripciones**
    (OpenCode Go, Claude vía CLI). La sección IA queda para el modelo predeterminado y el
    comportamiento del asistente.
  - Varios proveedores activos a la vez. Por proveedor: interruptor, clave (o CLI), URL base
    (solo LM Studio) y **modelos activos**. Solo los activos llegan al selector del chat.
  - «Elegir modelos» consulta el catálogo real del proveedor (`lsx_agent --list-models`),
    con búsqueda, activar todos/ninguno y alta manual por nombre.
  - La ★ de un chip fija `ai.model` (predeterminado). Al guardar Ajustes, el chat cambia a
    ese modelo; al cambiar proveedores o modelos, relee su catálogo sin reiniciar el agente
    y, si su modelo dejó de estar activo, elige otro.
  - OpenAI, Gemini, DeepSeek y LM Studio usan el backend `openai-compatible` de nas-adk con
    URL fija (solo LM Studio la deja cambiar).
  - Claude: botón que abre una consola con `claude auth login`.
  - Hook de QA `LSX_QA_OPEN_SETTINGS` admite `api` y `subscriptions`.
- **Compatibilidad:** `config/secrets/ai.json` sigue siendo la fuente. Sin `models`, se usan
  los sugeridos; una lista de cadenas (formato anterior) se suma a los sugeridos. Ids de
  proveedor sin cambios (`opencode/…` sigue valiendo).
- **Fuera de alcance:** ChatGPT («Sign in with ChatGPT») de nexus, porque nas-adk 0.3.0 no
  tiene ese backend.
- **Por qué:** petición del usuario: replicar la gestión de modelos de nexus y separar API y
  suscripciones.
- **Evidencia:**
  - Gates: `fmt`, `clippy -D warnings`, `cargo test --workspace`, `kb check`; agente:
    `pytest` (38) y `ruff`.
  - Tests nuevos: paridad de tabla Rust↔Python (familia, clave, URL), varios activos e
    interruptor, modelos activos y formato antiguo, servidor local, `offers` del catálogo,
    filtro/orden del selector, listado de modelos con clave (red simulada).
  - Capturas locales `shots/providers-{api,subscriptions,ai}.png` con una raíz de QA aislada
    (claves falsas).
  - Pendiente de revisión manual: el selector de modelos contra un proveedor real y el
    inicio de sesión de Claude (la inyección de clics no está disponible en esta sesión).

## CHG-0017 — Pendientes de la interfaz 0.3: editor, visor, árbol y menús contextuales

- **Fecha:** 2026-11-13
- **Tarea:** P3-UI-3
- **Estado:** done
- **Territorio:**
  - `crates/ui/src/{app,palette,quick_open,project,lib}.rs` y
    `crates/ui/src/panels/{editor,pdf,tree,problems,bottom,chat}.rs`;
  - `crates/ui/locales/es.yml`;
  - `crates/core/src/config.rs` (`pdf.darkPages`, copia del `settings.json` corrupto);
  - `app/build.rs` y `app/Cargo.toml` (icono);
  - `docs/img/`.
- **Qué cambia:**
  - Editor:
    - pestaña activa con barra de acento e icono por tipo;
    - breadcrumb con la sección actual;
    - `Ctrl+/` para comentar;
    - menú contextual nativo y «Preguntar a la IA sobre la selección».
  - Bienvenida con acciones, recientes y atajos.
  - `Ctrl+P` abre archivos del proyecto (la paleta pasa a `Ctrl+Shift+P`); Guardar todo y
    Cerrar pestaña en menú y paleta (22 comandos).
  - Árbol:
    - abre `.bib`, `.sty`, `.cls`, `.txt`, `.md`…;
    - menú contextual con abrir, archivo principal, copiar ruta y Explorador;
    - acciones de cabecera solo al pasar el ratón;
    - dock inferior redimensionable.
  - PDF: toolbar flotante, página oscura persistida y menú contextual.
  - Problemas: menú contextual (ir, copiar, arreglar con IA).
  - Unos 140 textos movidos a `ui.app.text.*`.
  - Icono y metadatos embebidos en `latex-studio.exe` (`winresource`). Si falta `rc.exe`, el
    build avisa y sigue.
  - `docs/img/hero-dark.png` regenerada con la UI 0.3 y el fixture del agente (sin tokens).
- **Bugs corregidos:**
  - `Ctrl+S` estaba registrado con dos acciones distintas;
  - ids repetidos en SALIDA cuando dos líneas eran iguales;
  - `stamp()` decía «hora local» y es UTC;
  - un `settings.json` con JSON inválido se sobrescribía con los valores por defecto en el
    siguiente guardado. Ahora se copia antes a `settings.json.bak`.
- **Por qué:** cerrar lo pendiente del rediseño (fases 2 y 3 del plan).
- **Evidencia:**
  - Gates verdes: `fmt`, `clippy -D warnings`, `cargo test --workspace` y `kb check`.
  - Tests nuevos: comentar líneas, rango de líneas, sección del breadcrumb, lenguaje por
    extensión, apertura rápida, extensiones del árbol, página oscura y copia del
    `settings.json` corrupto.
  - Capturas locales `shots/p4-*.png`: pestaña con acento, breadcrumb, nombre completo en
    el árbol y toolbar flotante del PDF.
  - Los clics de botones y menús contextuales no se pudieron probar automatizados en esta
    sesión: la inyección de entrada está bloqueada. Revisión manual pendiente.

## CHG-0016 — Interfaz minimalista estilo VS Code y repaso de menús

- **Fecha:** 2026-11-13
- **Tarea:** P3-UI-1 / P3-UI-2
- **Estado:** done
- **Territorio:** `crates/ui/src/{theme,app,palette,settings_ui,lib,panels}.rs`,
  `crates/ui/src/panels/{pane,tree,editor,pdf,bottom,chat}.rs`, `crates/core/src/config.rs`
  (acento por defecto), `crates/ui/locales/es.yml`.
- **Qué cambia:**
  - Paleta neutra «Modern» (oscuro y claro) y acento `#0078D4`.
  - Una sola barra superior (menús + buscador del proyecto + acciones), en lugar de tres filas.
  - Títulos de panel pequeños en mayúsculas; cabecera del árbol con el nombre del proyecto.
  - Editor sin línea de estado duplicada; el PDF ya no muestra métricas de depuración.
  - Cabecera del chat compacta con modos legibles; pestañas inferiores de texto con subrayado.
  - Ajustes › Editor con fuente, tamaño, tabulación y ajuste de línea, ahora conectados.
  - Menús Archivo · Editar · Ver · LaTeX · IA · Ayuda.
  - Paleta de 19 comandos con atajos.
  - Ctrl+Q pide confirmar si hay cambios sin guardar.
  - Se retiran el módulo `spike`, `PlaceholderPanel` y `spike-shell`.
- **Por qué:** petición de interfaz minimalista y moderna sin cambiar la estructura, y
  repaso de menús y funcionalidades (bugs de la auditoría: Ctrl+Q, métricas en el PDF,
  ajustes de editor muertos).
- **Evidencia:**
  - Gates verdes (`fmt`, `clippy -D warnings`, `cargo test --workspace`, `kb check`).
  - Capturas locales `shots/p3-dark-3.png` y `shots/p3-light-3.png` (fuera de git).

## CHG-0015 — Agente LaTeX propio sobre nas-adk (adiós opencode)

- **Fecha:** 2026-11-13
- **Tarea:** P3-AI-1
- **Estado:** done
- **Territorio:** `python/lsx_agent/**`, `crates/chat/**`, `crates/core/src/{config,root,project}.rs`,
  `crates/ui/src/{ai_setup,settings_ui,app}.rs`, `crates/ui/src/panels/chat.rs`, `scripts/get-agent.ps1`,
  `xtask/src/{dist,main}.rs`, `installer/`, `.github/workflows/installer.yml`, docs.
- **Qué cambia:**
  - El chat lanza `python -m lsx_agent` (nas-adk 0.3.0) por stdio NDJSON, en lugar de
    `opencode serve`.
  - Herramientas solo de LaTeX (compile con errores parseados, edit/write con diff y permiso,
    tlmgr, kpsewhich, skills), sin shell genérico.
  - Revert por checkpoints.
  - Proveedores OpenCode Go, OpenRouter, Anthropic API y suscripción de Claude, sin default.
  - Ajustes › IA con claves y prueba de modelo.
  - Se elimina `ai.port`.
- **Por qué:** agente más ligero y especializado; menos superficie; sin puertos ni SSE
  ([ADR-001](../../decisions/ADR-001-agente-nas-adk.md)).
- **Evidencia:**
  - Rust: `cargo test --workspace` verde, incluidos `agent_fixture` y `agent_process`
    (proceso Python real).
  - Python: 26 tests de `pytest`.
  - Fixture `fixtures/agent/events/agent-fix-edit.jsonl`.
  - `agent/` pasa de unos 180 MB a unos 74 MB.
  - Python embebido verificado con `hello`/`agent.list`.

## CHG-0014 — Capturas de producto en el README

- **Fecha:** 2026-10-27
- **Tarea:** documentación (README)
- **Estado:** done
- **Territorio:** `README.md`, `docs/img/`
- **Qué cambia:** el README abre con la app real (explorador, editor, PDF y chat con
  opencode) y añade una segunda captura del panel de problemas tras un error de
  compilación. `docs/img/README.md` documenta la reproducción con
  `scripts/capture-window.ps1`.
- **Por qué:** el README solo tenía texto; una captura comunica el producto en segundos.
- **Evidencia:** `docs/img/hero-dark.png`, `docs/img/problems.png`; ambas generadas desde
  fixtures (`cv-sidebar` y `broken-undefined`), sin datos personales.

## CHG-0013 — Toggles de panel junto a Compilar e iconos descriptivos

- **Fecha:** 2026-10-24
- **Tarea:** pulido UI (post-0.2)
- **Estado:** done
- **Territorio:** `crates/ui/src/{toolbar,app}.rs`, `crates/ui/src/panels/{pane,tree,placeholder,problems}.rs`
- **Qué cambia:** se retiran los botones de ojo de las cabeceras de Explorador, Editor, PDF,
  Chat y Problemas. Los cuatro toggles viven ahora en la toolbar, junto a **Compilar**, con
  iconos descriptivos: árbol de carpetas, código, libro/PDF y bot IA. El PDF conserva su
  botón de abrir en visor externo.
- **Por qué:** las cabeceras quedaban cargadas con controles duplicados y los ojos no
  identificaban el panel.
- **Evidencia:** `shots/p2-panel-icons.png`; `cargo test -p lsx-ui` (106) y clippy UI verdes.

## CHG-0012 — Makefile y release local 0.2.0

- **Fecha:** 2026-10-24
- **Tarea:** release 0.2.0
- **Estado:** done
- **Territorio:** `Makefile`, `scripts/get-opencode.ps1`, `Cargo.toml`, `installer/latex-studio.iss`,
  `docs/release.md`, `docs/release-notes.md`
- **Qué cambia:** atajos `make agent/build/dist/installer/release/gates/publish`; descarga
  reproducible de opencode v1.18.30; versión 0.2.0 y notas de release.
- **Por qué:** el usuario quiere generar y publicar el instalador en local sin recordar
  la secuencia de comandos.
- **Evidencia:** `make release` generó `dist\LaTeX-Studio-Setup.exe` (54,1 MB) y su SHA-256;
  release `v0.2.0` publicada en
  `https://github.com/marcosflz/OpenLeaf/releases/tag/v0.2.0`; hash del asset descargado
  idéntico al local. Instalación limpia real verificada con TinyTeX, agente 1.18.30 y app
  release arrancando (`shots/release-0.2.0.png`).

## CHG-0011 — Informe del gate G2.5

- **Fecha:** 2026-10-24
- **Tarea:** `P2-QA-1`
- **Estado:** doing
- **Territorio:** `docs/qa/reports/G2.5-2026-10-24.md`, `docs/board.md`
- **Qué cambia:** PASS técnico con 357 tests, instalación limpia con TinyTeX y capturas;
  quedan pendientes el payload de release con `agent/opencode.exe` y las pruebas manuales.
- **Por qué:** separar “código verificado” de “release aceptada”.

## CHG-0010 — Status bar accionable

- **Fecha:** 2026-10-24
- **Tarea:** `P2-UI-4` (parcial)
- **Estado:** done
- **Territorio:** `crates/ui/src/{status_bar,app}.rs`
- **Qué cambia:** el bloque de motor abre el diálogo de diagnóstico y el dot de IA abre
  Ajustes → IA; el resto de la barra sigue siendo informativo.
- **Por qué:** el estado no debe ser un callejón sin salida.
- **Evidencia:** `cargo test -p lsx-ui` (106), clippy UI y capturas de la ola.

## CHG-0009 — Probe real del motor, overrides y diálogo de diagnóstico

- **Fecha:** 2026-10-24
- **Tarea:** `P2-INST-2` (parcial)
- **Estado:** doing
- **Territorio:** `crates/ui/src/{app,toolbar,settings_ui}.rs`,
  `docs/kb/architecture/{03-configuracion,06-ui-shell}.md`
- **Qué cambia:** al arrancar se ejecuta `TexLiveEngine::probe` en background y la toolbar
  muestra `TeX Live 4.88` (no solo la presencia del `.exe`); el indicador abre un diálogo con
  versión, SyncTeX, biber, ruta y acciones. `advanced.texBinOverride` y
  `advanced.opencodeExeOverride` se aplican de verdad. Tests de resolución de rutas.
- **Por qué:** el usuario necesitaba saber si el motor funciona, no solo si existe el archivo.
- **Evidencia:** `shots/p2-engine-probe.png`, `shots/p2-engine-dialog.png`; 106 tests UI;
  `cargo fmt/clippy/test` verdes.
- **Pendiente:** lanzar el bootstrap desde la app (hoy remite al instalador/Ajustes) y banner
  persistente cuando no hay motor.

## CHG-0008 — Tema `system` reactivo

- **Fecha:** 2026-10-24
- **Tarea:** `P2-UI-2`
- **Estado:** done
- **Territorio:** `crates/ui/src/app.rs`, `docs/kb/architecture/06-ui-shell.md`
- **Qué cambia:** `AppRoot` observa `observe_window_appearance` y reaplica el tema cuando el
  SO cambia de claro/oscuro y `ui.theme = system`.
- **Por qué:** el agente de UI detectó que solo se sincronizaba al aplicar Ajustes.
- **Evidencia:** `cargo test -p lsx-ui` (106), clippy workspace y `kb check` verdes.

## CHG-0007 — Validación automática del OKF

- **Fecha:** 2026-10-24
- **Tarea:** `P2-KB-1`
- **Estado:** done
- **Territorio:** `xtask/src/{main,kb}.rs`, `AGENTS.md`, `docs/kb/schema.md`
- **Qué cambia:** `cargo run -p xtask -- kb check` valida frontmatter, `id` ↔ ruta, estados,
  fechas, enlaces relativos y que el changelog tenga entradas `## CHG-`.
- **Por qué:** evitar que el OKF se degrade a documentación muerta.
- **Evidencia:** 18 notas válidas; 3 tests en `xtask`.

## CHG-0006 — Tema claro coherente en el chat y retirada de la demo de permisos

- **Fecha:** 2026-10-24
- **Tarea:** `P2-UI-2`, `P2-UI-4`
- **Estado:** done
- **Territorio:** `crates/ui/src/panels/chat.rs`, `palette.rs`, `app.rs`
- **Qué cambia:** el chat resuelve fondo/código/superficies desde `cx.theme()` (antes tenía
  una paleta oscura fija que rompía el tema claro); se retira el botón “Probar permiso” y
  su comando de la paleta.
- **Por qué:** el tema claro dejaba el chat oscuro; la demo era un resto de MVP visible.
- **Evidencia:** capturas `shots/p2-settings-light-05.png`; 106 tests UI; clippy UI verde.

## CHG-0005 — Ventana, menús, cierre seguro y persistencia del picker

- **Fecha:** 2026-10-24
- **Tarea:** `P2-UI-3`, `P2-AI-2`
- **Estado:** done
- **Territorio:** `app/src/main.rs`, `crates/ui/src/app.rs`, `panels/{chat,editor}.rs`,
  `crates/core/src/config.rs`, `docs/plan/INTERFACES.md` §7
- **Qué cambia:** `ui.window` persiste geometría/maximizado con clamp a monitores; barra de
  menús Archivo/Ver/Herramientas/Ayuda; título con proyecto y `•` dirty; cierre con
  Guardar/Descartar/Cancelar; `Ctrl+B/S/Q/F1`; picker de modelo/agente persiste en
  `ai.model`/`ai.agent`. Fix: `validate()` acepta `project`/`all` para permisos.
- **Por qué:** la ventana no se comportaba como una app de escritorio y el chat olvidaba
  el modelo al reiniciar.
- **Evidencia:** `docs/qa/reports/P2-UI-3-2026-10-24.md`, `shots/p2-window-*.png`,
  test `dirty_count_y_save_all_cierran_el_flujo_de_ventana` y test de bounds/menús.

## CHG-0004 — Instalador con motor LaTeX automático

- **Fecha:** 2026-10-24
- **Tarea:** `P2-INST-1`
- **Estado:** done
- **Territorio:** `installer/latex-studio.iss`, `installer/build.ps1`, `docs/release.md`,
  `docs/kb/architecture/05-instalador.md`, informe `P2-INST-1-2026-10-24.md`
- **Qué cambia:** página “Motor LaTeX”; descarga TinyTeX-1 fijada y verificada; extracción,
  `tlmgr update --self`, `synctex`/`biber` + paquetes base (incluido `grfext`); log,
  marcador y fallback sin abortar la instalación.
- **Por qué:** el perfil ligero no compilaba al abrir por primera vez.
- **Evidencia:** instalación silenciosa limpia con ruta con espacios; `article`, `report` y
  `beamer` compilan a PDF con SyncTeX; `ISCC` exit 0.

## CHG-0003 - Ajustes 2.0: temas, IA y configuración real

- **Fecha:** 2026-10-24
- **Tarea:** `P2-UI-1`, `P2-UI-2`, `P2-AI-1`
- **Estado:** done
- **Territorio:** `crates/ui/src/settings_ui.rs`, `theme.rs`, `ai_setup.rs`, `lib.rs`,
  `locales/es.yml`, `docs/kb/architecture/{03,04,06}-*.md`
- **Qué cambia:**
  - Ajustes pasa de 5 campos a un diálogo de 880 px con navegación lateral (Apariencia ·
    Editor · Compilación · PDF · IA · Avanzado), borrador validado, errores inline,
    estado sucio y reset con confirmación.
  - Tema `system` real vía `Theme::sync_system_appearance`; cinco presets de acento +
    hex validado; preview en vivo con restauración al cancelar; tema claro con alphas
    más suaves y `reducedMotion` proyectado en `App::set_reduce_motion`.
  - `ai_setup.rs` ejecuta `auth list`, `models` y `auth login` en background con
    timeout; la sección IA muestra estado del ejecutable, proveedores, catálogo,
    selector de modelo, agente, permisos, “Probar” y apertura de `agent/`.
- **Por qué:** Ajustes/IA/temas eran las señales de MVP más visibles de la auditoría
  (hallazgos 8–15 y 22–26); además, `system` y el acento existían en el esquema sin UI.
- **Evidencia:**
  - `cargo check --workspace` ✅
  - `cargo clippy --workspace --all-targets -- -D warnings` ✅
  - `cargo test --workspace` ✅ (incluye 106 tests de `lsx-ui`) y
    `cargo test -p lsx-ui` ✅ (parsers de opencode, validación de rangos, persistencia
    de `settings.json` y test GPUI de `system`).
  - `cargo fmt --check` ✅ y `rustfmt --check` de los archivos del stream ✅.
  - `cargo run -p xtask -- kb check` ✅ 18 notas válidas.
  - Capturas dark/light de la superficie de Ajustes en
    `%TEMP%\lsx-ui-final-captures\settings-{dark,light}.png` (temporales, no versionadas)
    y capturas de QA en `shots/p2-settings-*.png`.
- **Limitaciones:** `agent/opencode.exe` no está en el repo, así que el flujo live de
  auth/modelos no se pudo ejercitar. El shell ya reaplica autosave y zoom/modo del PDF en
  caliente; quedan `pdf.openExternalOnDoubleClick` y el filtro de `advanced.logLevel`
  (documentado en `03-configuracion.md`).

## CHG-0002 — Plan incremental 0.2 y auditoría de producto

- **Fecha:** 2026-10-24
- **Tarea:** `P2-KB-1`
- **Estado:** done
- **Territorio:** `docs/kb/**`
- **Qué cambia:** se documentan 41 hallazgos con severidad, evidencia y tarea; se define la
  ola O-1/O-2 y el gate G2.5.
- **Por qué:** ejecutar el pulido sin perder el hilo ni re-investigar.
- **Evidencia:** `docs/kb/quality/01-auditoria-2026-10-24.md`, `PLAN-0.2.md`.

## CHG-0001 — OKF (wiki del proyecto) enlazado a AGENTS.md

- **Fecha:** 2026-10-24
- **Tarea:** `P2-KB-1`
- **Estado:** done
- **Territorio:** `docs/kb/**`, `AGENTS.md`, `.opencode/skills/lsx-knowledge-base/**`
- **Qué cambia:** se crea un wiki de notas atómicas con índice, esquema, plantillas y
  protocolo de mantenimiento; `AGENTS.md` obliga a leerlo y actualizarlo.
- **Por qué:** el conocimiento estaba disperso entre plan, board, informes y skills; los
  agentes re-investigaban o tomaban decisiones con contexto parcial.
- **Evidencia:** `docs/kb/index.md`, `docs/kb/README.md`, `docs/kb/schema.md`.
- **Riesgo:** notas que se queden viejas; mitigado con `source`, `updated`, `verified` y el
  checklist de cierre.
