# OpenLeaf 0.4.1

Corrige la vista de edición en documentos con columnas y fondos de color. El PDF no cambia.

## Correcciones

- Las columnas dentro de otra columna ya no montan unos textos sobre otros.
- Las bandas de color y las imágenes del fondo de la hoja se ven también al editar. Antes, un texto
  blanco sobre una banda no se veía.
- Los bloques con otro tamaño de letra dentro de una columna ya no salen metidos hacia la derecha.

## Actualizar

- **Desde la 0.4.0:** la pantalla de inicio avisa; pulsa «Actualizar».
- **Desde LaTeX Studio 0.3.1 o anterior:** ejecuta `OpenLeaf-Setup.exe` encima, sin desinstalar.

Se conservan tus documentos, ajustes, claves y motor LaTeX.

## Limitaciones conocidas

- Una imagen de fondo con texto encima no se dibuja en la vista de edición.
- El instalador no está firmado: SmartScreen puede pedir confirmación.
- El SHA-256 está en `OpenLeaf-Setup.exe.sha256`.

Lo nuevo de la 0.4 está en las [notas de la 0.4.0](https://github.com/marcosflz/OpenLeaf/releases/tag/v0.4.0).
