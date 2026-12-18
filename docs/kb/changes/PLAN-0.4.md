---
id: kb/changes/plan-0.4
title: Plan 0.4 — OpenLeaf como procesador de textos sobre LaTeX
status: draft
updated: 2026-12-18
source:
  - docs/decisions/ADR-002-interfaz-tauri-fluent.md
  - apps/desktop/
  - apps/desktop/src-tauri/src/package.rs
  - crates/document/
  - crates/ui/src/app.rs
  - crates/ui/src/panels/editor/projection.rs
  - crates/ui/src/panels/editor/visual.rs
  - crates/core/src/project.rs
tags: [plan, ui, documentos, editor-visual]
related: [kb/changes/plan-0.2, kb/architecture/ui-shell, kb/architecture/crates]
verified: false
---

# Plan 0.4 — OpenLeaf como procesador de textos sobre LaTeX

**Objetivo.** Abrir OpenLeaf, pulsar «Documento en blanco» y escribir en una página, con la
disposición y los gestos de Word. Debajo hay LaTeX real, accesible con un botón, pero nadie
necesita saberlo para escribir, guardar y obtener un PDF.

**Estado.** F0 aprobada por el usuario, F1 construida el 2026-12-17, F2 a F6 el 2026-12-18; falta acordar con el usuario las retiradas de F5 y F6. Tras F6, a petición del usuario: revisión de las propuestas del asistente en la página, saltos de página al pulsar Intro y pintar solo lo visible (CHG-0036), y las pestañas Diseño y Disposición (CHG-0039).
[ADR-002](../../decisions/ADR-002-interfaz-tauri-fluent.md) cambia GPUI por Tauri.

## 1. Qué falla hoy

### Proyectos que se crean y no se abren (corregido, CHG-0026)

- **Reproducción:** galería → plantilla → nombre → «Crear». La carpeta aparece en el disco y
  el asistente sigue en pantalla. Un segundo intento responde que ya existe.
- **Causa:** al terminar, el asistente abría la confirmación «Cambiar de carpeta» y el kit
  cerraba después el diálogo superior, que ya era esa confirmación.
- **Arreglo:** la apertura se aplaza hasta que el asistente se cierra. Lo cubre
  `crear_desde_plantilla_abre_el_documento`, que fallaba antes del cambio.
- **Pendiente de diseño:** crear un documento sigue pidiendo nombre, carpeta y confirmación.
  La sección 4 elimina los tres pasos.

### El editor visual no puede crecer hasta parecerse a Word

| Síntoma | Causa en el código |
|---|---|
| Un párrafo repartido en tres líneas del `.tex` se ve como tres cajas | `project()` analiza línea a línea y crea un bloque por línea |
| No se puede seleccionar texto de dos párrafos | Cada bloque es un `Textarea` independiente |
| La plantilla «Artículo» muestra `\maketitle` y el resumen como código | Solo se reconocen 11 comandos; los entornos salvo listas son opacos |
| Insertar una tabla o una ecuación salta al código | Las plantillas de inserción activan `page.code = true` |
| Escribir puede cambiar de vista sin avisar | Si el bloque deja de reconocerse, también se activa la vista de código |
| La página no tiene saltos ni altura real | Es una columna continua con altura mínima de 1000 px |
| La cinta parece un prototipo | Son etiquetas de texto sin iconos, grupos, galerías ni desplegables |
| El modo visual hay que activarlo a mano | Depende de la variable `OPENLEAF_VISUAL=1` |

Los primeros cinco puntos exigen un editor de texto enriquecido con un único documento. GPUI no
incluye ninguno, así que seguir con él obliga a escribir selección, IME, portapapeles con
formato, tablas, corrector y accesibilidad desde cero.

## 2. Framework

| Opción | Parecido a Word | Editor enriquecido | Reutiliza el Rust actual | Veredicto |
|---|---|---|---|---|
| Seguir con GPUI | Todo a mano | No existe | Sí | Descartado |
| **Tauri 2 + React + Fluent UI 9** | Alto: componentes e iconos de Microsoft; la cinta se compone | ProseMirror y CodeMirror, maduros | Sí, directo | **Recomendado** |
| Electron + lo mismo | Igual | Igual | Con proceso aparte | Plan B si WebView2 falla en F0 |
| WinUI 3 desde Rust (`windows-reactor`) | Alto y nativo | `RichEditBox`, sin modelo propio para LaTeX | Sí | API en *preview* y sin cinta |
| WPF + Fluent.Ribbon | Cinta ya hecha | `RichTextBox` / `FlowDocument` | Requiere puente con C# | Reescribe el backend o añade FFI |

Se conservan `core`, `latex`, `pdf` y `chat` (unas 13 300 líneas): ninguno depende de GPUI. De
`editor` se aprovecha la sesión, el autoguardado, las copias y los diagnósticos. Se sustituye
`ui` (unas 25 800 líneas). Es el coste principal de la decisión.

## 3. Arquitectura

```text
Ventana Tauri (una por documento)
  React + Fluent UI 9 ......... inicio, cinta, paneles, estado
  ProseMirror ................. página editable
  CodeMirror 6 ................ vista de código
        │  operaciones de edición / eventos
Rust
  crates/document (nuevo) ..... LaTeX ⇄ modelo, sin pérdida
  crates/app-service (nuevo) .. documentos, recientes, plantillas, guardado
  crates/core · latex · pdf · chat   (existentes)
```

### El `.tex` es la única fuente de verdad

1. `crates/document` analiza el archivo en un árbol **sin pérdida**: cada nodo conserva sus
   bytes originales, incluidos comentarios y espacios.
2. Lo que se entiende llega a la página como contenido editable. Lo que no, como **bloque
   protegido**: se muestra con su aspecto real, recortado del PDF, y se abre con doble clic.
3. Al editar solo se reescribe el nodo tocado. Abrir y guardar sin cambios deja el archivo
   idéntico byte a byte.
4. La página y el código son dos vistas del mismo documento, con un solo historial de deshacer.
5. Escribir nunca cambia de vista.

### Tiempo real

Mediciones en el equipo de desarrollo con TinyTeX y los archivos auxiliares ya generados:

| Documento | Motor | Tiempo por pasada |
|---|---|---|
| Artículo, 1 página | pdfLaTeX | unos 190 ms |
| Texto, 57 páginas | pdfLaTeX | unos 290 ms |
| Texto, 57 páginas, fuente del sistema | XeLaTeX | unos 850 ms |
| Texto, 57 páginas, fuente del sistema | LuaLaTeX | unos 1950 ms |

Son textos sin figuras ni bibliografía; los documentos reales tardarán más. La primera pasada
fue de 1,8 s a 6 s. Bastan para este diseño:

- La letra aparece al instante, dibujada por la página editable.
- Tras una pausa breve se compila una instantánea en segundo plano, fuera de la carpeta del
  usuario, sin obligar a guardar. `CompileController` ya agrupa y cancela peticiones.
- El resultado corrige saltos de página, numeración, referencias, índice y bloques protegidos.
- Si la compilación falla se mantiene el último resultado válido y se avisa en la barra de
  estado, sin ventanas.

### Límite de fidelidad

La página editable usará los márgenes, la fuente y los tamaños del documento, y tomará los
saltos de página de LaTeX. Los cortes de línea exactos los decide TeX y pueden variar mientras
se escribe. **Vista de impresión** muestra el PDF real en la misma posición. Igualar también los
cortes de línea durante la edición se valorará al cerrar F3; no se promete.

## 4. Documentos, no proyectos

| Acción | Comportamiento |
|---|---|
| Documento en blanco | Abre «Documento1» al momento. Sin nombre, carpeta ni diálogos |
| Plantilla | Igual, con su contenido |
| Guardar por primera vez | Pide nombre; propone `Documentos\OpenLeaf` |
| Después | Autoguardado activo, con el interruptor de la barra de título |
| Cerrar sin guardar | Guardar, No guardar o Cancelar. Los borradores se recuperan tras un fallo |
| Abrir | Elige un `.leaf`, un `.tex`, un zip o un reciente. No pide carpetas |
| Segundo documento | Ventana nueva. Desaparece «Cambiar de carpeta» |
| Guardar como / Exportar | Copia del documento, PDF o `.zip` con las fuentes LaTeX |

En disco, cada documento es un `.leaf`: un zip con `main.tex` y sus recursos. Al renombrarlo a
`.zip` sirve en Overleaf y en cualquier editor. Las carpetas con `.tex` se siguen abriendo y
guardando tal cual, lo que conviene si se usa Git. La interfaz solo muestra el nombre del documento. Los auxiliares de
compilación, las copias y las notas del asistente salen a los datos de la aplicación.

Quien quiera ver el proyecto tiene **Vista → Código** y **Vista → Archivos del documento**. Los
proyectos con varios `.tex` (`\input`, `\include`) se detectan al abrir cualquiera de ellos.

**Plantillas.** Cada una es una carpeta con metadatos, miniatura generada al compilarla y prueba
automática: crear, abrir, escribir, compilar y reabrir. Primer lote: en blanco, artículo, informe,
carta, currículum, trabajo académico, apuntes y factura. «Guardar como plantilla» copia el
documento con sus recursos, no un único `.tex` como ahora. Beamer se abre en vista de impresión y
código: sus diapositivas no encajan en una página de texto.

## 5. Interfaz

### Inicio

Barra lateral (Inicio, Nuevo, Abrir; abajo, Cuenta de IA y Opciones), fila de plantillas con
miniaturas reales y «Más plantillas», filtros Recientes y Favoritos, buscador y lista con nombre,
ubicación y fecha. No hay «Compartido conmigo» porque no existe un servicio detrás.

### Ventana de documento

- **Título:** autoguardado, guardar, deshacer, rehacer, nombre del documento, búsqueda de
  comandos y controles de ventana con acoplamiento de Windows 11.
- **Cinta:** pestañas, grupos con etiqueta, botones grandes y pequeños, botones divididos,
  galería de estilos con vista previa, plegado y reducción progresiva al estrechar la ventana.
  `Alt` muestra las teclas de acceso.
- **Lienzo:** páginas separadas, regla opcional, zoom con `Ctrl`+rueda y barra flotante al
  seleccionar.
- **Estado:** página, palabras, idioma, compilación, vistas y control de zoom.
- **Temas:** claro, oscuro y sistema; página clara u oscura independiente; color de acento y
  fondo Mica.

| Pestaña | Contenido | LaTeX que genera |
|---|---|---|
| Archivo | Inicio, Nuevo, Abrir, Guardar como, Exportar, Opciones | — |
| Inicio | Portapapeles, copiar formato, fuente, párrafo, estilos, buscar | `\textbf`, `\section`, listas, alineación, `xcolor` |
| Insertar | Tabla, imagen, ecuación, símbolo, enlace, nota, salto, encabezado y pie | `tabular`, `figure`, `equation`, `\footnote`, `fancyhdr` |
| Diseño | Tipo de documento, conjunto tipográfico, colores | Preámbulo |
| Disposición | Márgenes, tamaño, orientación, columnas, sangría, espaciado | `geometry`, `setspace` |
| Referencias | Índice, citas, bibliografía, títulos, referencias cruzadas | `\tableofcontents`, BibTeX/biber, `\ref` |
| Revisar | Ortografía, recuento, comentarios, asistente de IA | Comentarios en el `.tex` |
| Vista | Edición, impresión, código, dividida, concentración, archivos, zoom | — |

Cada botón visible funciona o no se muestra. Quedan fuera Correspondencia, Dibujar, Dictar y
Confidencialidad. Los paquetes necesarios se añaden solos en un bloque marcado del preámbulo, sin
tocar lo escrito por el usuario.

**Identidad.** Se reproduce la organización y el comportamiento, no la marca: sin logotipo,
iconos de producto ni nombre de Word. Los iconos serán Fluent UI System Icons (MIT). Segoe UI y
Aptos se usan si el sistema las tiene y no se distribuyen. La antigua licencia de la cinta de
Office excluía a competidores de Word y está retirada: conviene consejo legal antes de
comercializar la aplicación.

## 6. Fases

Cada fase termina en algo que se puede abrir y probar. Se trabaja en una aplicación nueva,
`apps/desktop`; la actual sigue compilando hasta F6.

### F0 — Prueba de viabilidad

- Ventana Tauri con inicio y documento, cinta «Inicio» completa, claro y oscuro.
- Tres párrafos editables con selección continua, negrita y título, guardados en un `.tex`.
- Compilación desde `crates/latex` y página del PDF visible.
- **Para seguir:** el usuario aprueba las capturas comparadas con Word; escribir no pierde
  fotogramas en un documento de 50 páginas; tildes, ñ e IME correctos; Mica y acoplamiento de
  ventanas resueltos o descartados por escrito.

**Resultado (2026-12-17).** Código en `apps/desktop` y `crates/document`.

| Criterio | Resultado |
|---|---|
| Escritura en documento largo | 70 páginas, 40 620 palabras, versión release: mediana 15–20 ms de tecla a pintado, p95 de 22–50 ms, 2 fotogramas perdidos de unos 3 400 |
| Tildes, ñ e IME | Correctos en el `.tex`, con composición simulada por protocolo. Falta un IME real (japonés, chino) |
| Mica | Funciona en claro y oscuro |
| Acoplamiento de ventanas | Resuelto con una ventana hija que responde `HTMAXBUTTON` (`snap.rs`). El menú aparece al pasar el ratón |
| Ida y vuelta del `.tex` | Idéntica byte a byte en plantillas y fixtures; 200 rondas de edición aleatoria por archivo |
| Capturas comparadas con Word | Aprobadas por el usuario el 2026-12-17 |

Límites conocidos, para fases siguientes:

- Fuente, tamaño, resaltado, interlineado y asistente aparecen desactivados, igual que las
  pestañas Insertar, Diseño, Disposición, Referencias y Revisar.
- Tablas, figuras y macros propias son bloques protegidos: se editan como LaTeX con doble clic.
- La vista de código es de solo lectura.
- El CI no compila la interfaz ni ejecuta Vitest; las pruebas E2E se lanzan a mano.

### F1 — Inicio y documentos

- Sección 4 completa, pantalla de inicio, primer lote de plantillas, recientes y favoritos.
- **Para cerrar:** de abrir la aplicación a escribir en dos clics; las ocho plantillas pasan su
  prueba; matar el proceso no pierde el borrador.

**Resultado (2026-12-17).** Cumple los tres criterios: un clic hasta escribir, ocho plantillas
probadas y borrador recuperado tras matar el proceso (`e2e/documents.mjs`, 17 de 17). Además, la
página de edición ya coincide con el PDF (`e2e/fidelity.mjs`), trabajo previsto en F3.

Límites conocidos:

- Los documentos a varias columnas no se colocan como el PDF.
- Los párrafos con citas, referencias o macros propias ocupan las mismas líneas que en el PDF,
  pero pueden cortarlas por otra palabra.
- Mientras se escribe, el párrafo se recoloca al terminar cada compilación.
- La tabla de la factura se edita como LaTeX hasta que lleguen las tablas.
- Asociar `.leaf` con doble clic requiere el instalador (F6). La aplicación ya acepta el archivo.
- No se pueden añadir ni quitar archivos desde la lista; los capítulos son de solo lectura.

### F2 — Página editable

- `crates/document`: árbol sin pérdida, conversión a ProseMirror y reescritura mínima.
- Párrafos, títulos, estilos, formato de carácter, listas, alineación, portada y resumen.
- Pegado desde Word y web con limpieza; buscar y reemplazar; corrector ortográfico.
- **Para cerrar:** ida y vuelta idéntica en todos los `.tex` de prueba, incluidos los rotos;
  pruebas con ediciones aleatorias que nunca alteran bytes ajenos.

**Resultado (2026-12-18).** Cumple los dos criterios: la ida y vuelta es idéntica en todos los
`.tex` de prueba, también los rotos, y 20 000 ediciones aleatorias (2 000 000 en una ejecución
aparte) nunca cambian bytes ajenos (`cargo test -p lsx-document`). Además de lo previsto:

- Letra (Latin Modern, Times, Helvetica), tamaño (lista, Ctrl+Mayús+> y <), resaltado,
  interlineado, cuerpo 10/11/12 e idioma, que se deshacen como cualquier cambio.
- Pegado de Word con listas anidadas, notas al pie, tablas, título y resaltado; de la web sin
  estilos ajenos. Las imágenes y ecuaciones pegadas se avisan y no se pegan (llegan en F4).
- Ortografía con el corrector de Windows, sugerencias, «Omitir todo», diccionario propio, F7 y
  pestaña Revisar. Buscar con mayúsculas, palabra completa y «n de m».
- Un paquete o idioma de babel que falta se ofrece descargar desde la barra inferior.
- La página de edición sigue coincidiendo con el PDF en 13 documentos, dos de ellos en Times y
  Helvetica a 1,5 con varios tamaños (`e2e/fidelity.mjs`).

Límites conocidos:

- Ninguna de las dos instalaciones de TeX de este equipo trae los patrones de guiones del
  español ni `ulem`; `ulem` va con la aplicación y los patrones quedan para el instalador (F6).
- Sin corrector de Windows para un idioma, la ortografía lo dice y no marca nada.
- Un documento sin idioma se revisa en inglés, que es como lo parte LaTeX.
- Dentro de un resaltado o subrayado no caben notas al pie ni saltos de línea: esas partes se
  escriben sin él. Los índices van en una caja.
- La descarga de paquetes no se ha probado de verdad para no tocar la instalación de TeX de
  este equipo; sí que se detectan y que aparece el botón.
- Con Times y Helvetica el interletraje de TeX Gyre difiere un poco del de LaTeX; los cortes de
  línea se deducen con más holgura y pueden caer en otra palabra en casos raros.

### F3 — Compilación en vivo y paginación

- Instantáneas en segundo plano, saltos de página mediante SyncTeX, numeración real, vista de
  impresión sincronizada y bloques protegidos con su aspecto real.
- **Para cerrar:** en el documento de 57 páginas, página actualizada en menos de un segundo tras
  dejar de escribir con pdfLaTeX; un error de LaTeX nunca bloquea la escritura.

**Resultado (2026-12-18).** Cumple: en 70 páginas la página se recoloca con una mediana de 780 ms
tras la última tecla (peor caso 952 ms), con pdfLaTeX en una sola pasada cuando basta. Con un
error de LaTeX se sigue escribiendo a 23 ms por tecla y la página conserva la última composición
buena (`e2e/live.mjs`). Numeración, saltos de página y bloques protegidos con su aspecto real
venían de F1. Límites: los documentos con bibliografía o índice nuevos necesitan una segunda
pasada con `latexmk` y tardan más; XeLaTeX y LuaLaTeX no tienen pasada rápida. Recolocar 70 páginas es una tarea de unos
110 ms: si se retoma la escritura justo entonces, esa tecla tarda hasta 160 ms (la mediana sigue
en 17–18 ms, `e2e/typing.mjs`). Colocar solo lo que cambia queda pendiente.

### F4 — Objetos

- Tablas con edición de celdas, filas y columnas; imágenes por arrastre y pegado, con tamaño;
  ecuaciones con editor visual; notas, enlaces, índice, citas y referencias cruzadas.
- **Para cerrar:** un informe con tabla, figura, ecuación, índice y bibliografía hecho sin abrir
  el código.

**Resultado (2026-12-18).** Cumple: `e2e/objects.mjs` hace ese informe solo con la cinta y los
editores visuales, y comprueba que el editor de LaTeX no se abre nunca. Límites:

- Las tablas se editan en un cuadro de diálogo, no celda a celda sobre la página; las celdas
  combinadas o con formato abren el LaTeX.
- El editor de ecuaciones es paleta + LaTeX con vista al momento, no edición sobre la fórmula.
- Imágenes PNG, JPG y PDF. Las de un HTML pegado de Word siguen sin pegarse (apuntan a archivos
  temporales de Word).
- Las citas usan BibTeX con `plain`; un documento con `biblatex` necesita su propio
  `\addbibresource{referencias.bib}`.
- Encabezado y pie de página (`fancyhdr`) quedan para más adelante.

### F5 — Código y asistente

- Vista de código y dividida con errores, autocompletado y deshacer compartido.
- Asistente de IA en panel lateral, con cambios revisables sobre la página. Terminal y árbol de
  archivos pasan a herramientas avanzadas.
- **Para cerrar:** todo lo que hoy hace la aplicación para LaTeX está disponible o su retirada
  está acordada con el usuario.

**Resultado (2026-12-18).** Construida; `e2e/code.mjs` 7/7. Inventario frente a 0.3 (`crates/ui`):

| 0.3 | 0.4 |
|---|---|
| Editor de código con resaltado, errores y deshacer | Vista «Código» y «Página y código» |
| Panel PDF y SyncTeX | La página editable es el PDF; «Vista de impresión» |
| Problemas | Marcas en las líneas del código y aviso en la barra de estado |
| Árbol de archivos (crear, renombrar, borrar) | Lista de archivos en «Código» y «Abrir la carpeta». **Sin crear, renombrar ni borrar dentro de la app** |
| Terminal integrado (ConPTY) | Terminal externo en la carpeta del documento. **Retirada por acordar** |
| Chat IA: sesiones, modos, permisos, revertir | Panel «Asistente» con conversación nueva, modelo, permisos y revisión. **Sin lista de sesiones antiguas ni selector de modo** |
| Ajustes › Claves de API y Suscripciones | Se usan las claves guardadas por 0.3. **Gestionarlas desde 0.4 queda para F6** |
| Paleta de comandos y apertura rápida (Ctrl+P) | Barra «Buscar texto y comandos» de la ventana |
| Paleta de símbolos | Insertar › Símbolos y la paleta del editor de ecuaciones |
| Asistente «Nuevo proyecto» | Inicio con plantillas (F1) |
| Actualizador | Pendiente en F6 |

Límites:

- La revisión de los cambios del asistente es una diferencia en el panel, no marcas sobre la
  página.
- El asistente solo se ha probado con el agente simulado: con un proveedor real falta la prueba
  del usuario.

### F6 — Sustitución

- Migración de ajustes, recientes y carpetas; instalador y actualización en sitio; asociación de
  `.tex`; accesibilidad con teclado y Narrador; rendimiento.
- Retirada de `crates/ui`, `app` y la dependencia de GPUI.
- **Para cerrar:** actualización desde 0.3.2 sin perder documentos ni claves; gates y E2E verdes.

**Resultado (2026-12-18).** Construida salvo la retirada. Gates y todos los recorridos en verde.
`e2e/upgrade.mjs` (7/7) actualiza una instalación de 0.3 simulada y conserva proyectos, tema,
claves y ajustes. El instalador empaqueta la app nueva como `openleaf.exe`
([instalador](../architecture/05-instalador.md)). Pendiente:

- **Retirar `crates/ui`, `app` y GPUI:** espera el acuerdo del usuario. Hasta entonces 0.3
  sigue compilando y `lsx-setup` es el código común.
- **Sin probar de verdad:** actualizar con el Setup real desde 0.3.2. Hace falta compilar el
  instalador con el agente montado, y en este equipo el agente no está en el repo.
- Narrador se ha comprobado solo de forma automática (nombre accesible en todos los controles
  visibles), no escuchándolo.
- La pausa de escritura del documento de 70 páginas sigue en el p95 de F3 (unos 130 ms).

## 7. Calidad

- Los gates de Rust se mantienen y se añaden tipos, lint y pruebas de la interfaz.
- E2E con la aplicación real: crear, escribir, guardar, cerrar, reabrir y exportar.
- Capturas de referencia de inicio y cinta en claro y oscuro, a 100 %, 150 % y 200 % de escala y
  en tres anchuras.
- Corpus LaTeX: plantillas propias, `fixtures/projects` y documentos públicos con licencia
  compatible.

## 8. Riesgos

| Riesgo | Respuesta |
|---|---|
| LaTeX es un lenguaje de programación y no todo es editable | Bloques protegidos; nunca se reescribe lo no entendido |
| La página y el PDF difieren | Saltos tomados de TeX, vista de impresión inmediata y límite explicado |
| WebView2 se comporta peor de lo esperado | Se comprueba en F0; Electron conserva el mismo frontend |
| Elegir fuentes de Windows obliga a XeLaTeX | Motor automático; las fuentes propias de TeX mantienen pdfLaTeX |
| Paquetes no instalados | Se reutiliza la instalación automática existente, con aviso en la barra de estado |
| Código de Overleaf bajo AGPL | Solo referencia; no se copia en este repositorio MIT |
| Dos interfaces a la vez | La antigua solo recibe correcciones críticas hasta F6 |

## 9. Decisiones del usuario

1. **Aprobar el cambio a Tauri + Fluent UI.** Aprobado el 2026-12-17 para F0.
2. **Formato en disco.** `.leaf` como zip renombrado y legible. Decidido el 2026-12-17.
