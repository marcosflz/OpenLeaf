# OpenLeaf

Un procesador de textos para Windows que escribe **LaTeX**. Editas sobre la página, como en
Word, y el documento sigue siendo un `.tex` normal que puedes abrir y cambiar cuando quieras.

![Un currículum de ejemplo abierto en la vista de edición, con la cinta y la página](docs/img/edicion.png)

## Qué hace

- **Edición sobre la página.** Cinta con estilos, listas, tablas, ecuaciones, imágenes, cuadros
  de texto, columnas y números de página. La página se coloca con las medidas del PDF.
- **Tres vistas.** Edición; Código, con el árbol de archivos, el LaTeX y la página
  sincronizados; e Impresión, con el PDF.
- **PDF al día mientras escribes.** Los errores de LaTeX se señalan en su sitio. Si falta un
  paquete, ofrece descargarlo.
- **Asistente de IA.** Lee tus adjuntos y propone cambios que aceptas o descartas uno a uno.
  También puedes usar Claude Code, Codex u OpenCode en la terminal integrada.
- **Documentos `.leaf`.** Un solo archivo con el LaTeX y sus imágenes: es un zip corriente.
  También abre `.tex` sueltos.
- **Plantillas, corrector ortográfico de Windows y tema claro u oscuro.**

**El código, a mano.** Archivos, LaTeX y página en la misma vista.

![Vista Código con el árbol de archivos, el LaTeX y la página](docs/img/codigo.png)

**Cambios del asistente, uno a uno.** Se revisan sobre la propia página.

![Cambios propuestos por el asistente, marcados en la página y en una lista](docs/img/asistente.png)

> Las capturas usan un currículum inventado. Se regeneran con `node e2e/readme.mjs` desde
> `apps/desktop`.

## Instalar

Windows 10 u 11 de 64 bits. Los instaladores están en
[Releases](https://github.com/marcosflz/OpenLeaf/releases). Se instala por usuario, sin permisos
de administrador, y descarga el motor LaTeX (TinyTeX) si no lo tienes.

> La versión visual empieza en la **0.4.0**. Hasta la 0.3.1 es la interfaz anterior, con el nombre
> «LaTeX Studio».

**Actualizar.** Desde la 0.4.0, la pantalla de inicio avisa cuando hay una versión nueva. Con un
clic la descarga, comprueba su SHA-256, la instala encima y vuelve a abrirse. Desde la 0.3.1 o
anterior, ejecuta el instalador nuevo sin desinstalar. En ambos casos se conservan tus documentos,
ajustes y claves. La copia portable avisa, pero se sustituye a mano.

El instalador no está firmado, así que SmartScreen puede pedir confirmación.

## Desarrollo

Hace falta Rust 1.92 o posterior con MSVC, Node 22 y, para montar el asistente, `uv`.

```powershell
cd apps/desktop
npm ci
npm run tauri dev        # la app, con recarga
npm test                 # pruebas del editor
```

Desde la raíz:

```powershell
make agent               # monta el asistente en agent\
make gates               # formato, clippy, pruebas y documentación
make release             # dist\OpenLeaf-Setup.exe y su SHA-256
```

| Carpeta | Contenido |
| --- | --- |
| `apps/desktop` | La app: React, Fluent UI y ProseMirror sobre Tauri |
| `crates/document` | Traduce entre el `.tex` y la página sin perder lo que no entiende |
| `crates/latex`, `crates/pdf` | Compilación, SyncTeX y PDF |
| `crates/chat`, `python` | El asistente |
| `crates/setup` | Actualizador y cuentas de IA |
| `installer`, `xtask` | Instalador y montaje de la distribución |
| `app`, `crates/ui`, `crates/editor` | Interfaz anterior (GPUI); ya no se distribuye |

`tex/`, `agent/` y `workspace/` son locales y no se versionan.

Más documentación: [wiki del proyecto](docs/kb/index.md),
[pruebas sobre la app real](apps/desktop/README.md), [cómo publicar](docs/kb/operations/03-release.md)
y [cambios](docs/kb/changes/CHANGELOG.md).

Licencia: MIT. Las de terceros están en `docs/plan/PLAN-MAESTRO.md` §8.
