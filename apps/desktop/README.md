# OpenLeaf de escritorio (plan 0.4)

Interfaz React + Fluent UI en `src/` y ventana Tauri en `src-tauri/`. Decisión:
[ADR-002](../../docs/decisions/ADR-002-interfaz-tauri-fluent.md).

```sh
npm ci
npm run tauri dev        # desarrollo, con recarga
npm run tauri build      # ejecutable en target/release
npm test                 # pruebas del editor
```

## Formato `.leaf`

Un zip corriente con `main.tex` (o el único `.tex` completo) y sus recursos en rutas relativas.
Para usarlo fuera basta con cambiar la extensión a `.zip` y descomprimir.

## Ortografía y paquetes

La ortografía usa el corrector de Windows con el idioma del documento (Revisar › Idioma).
Las palabras añadidas se guardan en `dictionary.txt`, en la carpeta de datos de la aplicación.
Si a LaTeX le falta un paquete, la barra inferior ofrece descargarlo; nunca se descarga sin pedirlo.

## Pruebas sobre la aplicación real

```sh
npm run build
cargo build -p openleaf-desktop --features custom-protocol
npm run e2e              # recorrido completo y capturas en shots/f0
node e2e/documents.mjs   # inicio, plantillas, ventanas y .leaf; capturas en shots/f1
node e2e/page.mjs        # formato, pegado de Word, ortografía, búsqueda e idioma; shots/f2
node e2e/live.mjs        # compilación en vivo en 70 páginas: menos de 1 s y errores sin bloqueo
node e2e/objects.mjs     # informe con tabla, figura, ecuación, índice y bibliografía; shots/f4
node e2e/code.mjs        # código, vista dividida y asistente simulado; shots/f5
node e2e/breaks.mjs    # Intro muchas veces: hoja nueva, cursor dentro y líneas en blanco en el PDF
node e2e/layout.mjs    # Diseño y Disposición: márgenes, papel, orientación, párrafos y color de títulos
node e2e/attach.mjs    # Adjuntos del asistente: +, Ctrl+V y arrastrar; la imagen usada pasa al documento
node e2e/upgrade.mjs     # actualizar desde una 0.3 simulada, accesibilidad y arranque; shots/f6
node e2e/fidelity.mjs    # la página de edición coincide con el PDF
node e2e/typing.mjs      # fluidez en un documento de 70 páginas
node e2e/thumbnails.mjs  # regenera las miniaturas de las plantillas
node e2e/readme.mjs      # regenera las capturas del README
```

Usan carpetas temporales, nunca tus documentos. El recorrido sí sobrescribe el portapapeles.
`OPENLEAF_EXE` elige otro ejecutable.
