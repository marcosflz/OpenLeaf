# OpenLeaf 0.4.0

OpenLeaf cambia por completo: ahora se escribe **sobre la página**, como en Word, y el documento
sigue siendo LaTeX normal.

## Lo nuevo

- **Edición sobre la página**, con cinta, estilos, tablas, ecuaciones, imágenes, cuadros de texto,
  columnas y números de página.
- **Tres vistas:** Edición, Código (archivos, LaTeX y página sincronizados) e Impresión.
- **PDF al día mientras escribes.** Si falta un paquete de LaTeX, ofrece descargarlo.
- **Imágenes fáciles de cambiar:** un clic saca una barra para cambiarlas, alinearlas o
  estirarlas.
- **Asistente con cambios uno a uno:** aceptas o descartas cada trozo. Admite adjuntos, y también
  Claude Code, Codex u OpenCode en la terminal integrada.
- **Documentos `.leaf`:** el LaTeX y sus imágenes en un solo archivo. También abre `.tex`.
- **Plantillas, ortografía y tema claro u oscuro.**
- **Actualizaciones desde la app:** la pantalla de inicio avisa de las versiones nuevas y las
  instala con un clic.

## Actualizar desde LaTeX Studio 0.3.1 o anterior

Ejecuta `OpenLeaf-Setup.exe` encima, sin desinstalar. Reconoce la versión anterior y conserva tus
proyectos, ajustes, claves y motor LaTeX. Las siguientes ya se instalan desde la app.

## Requisitos

- Windows 10 u 11 de 64 bits.
- Conexión a internet al instalar, si no tienes ya un motor LaTeX.
- Para el asistente, una clave de API o una suscripción compatible.

## Limitaciones conocidas

- El instalador no está firmado: SmartScreen puede pedir confirmación.
- El SHA-256 está en `OpenLeaf-Setup.exe.sha256`.
