# ADR-002 — Interfaz con Tauri 2, React, Fluent UI y ProseMirror

- Fecha: 2026-12-17
- Estado: aceptado; confirmado por el usuario el 2026-12-17 tras revisar F0
- Decisores: usuario + orchestrator

## Contexto

El producto pasa de IDE a procesador de textos con la experiencia de Word. Hace falta un editor
enriquecido con un documento continuo, una cinta completa y una página visual. El experimento con
GPUI usa un campo independiente por línea, sin selección entre párrafos ni objetos editables. El
kit no ofrece editor enriquecido ni cinta. Ver
[plan 0.4](../kb/changes/PLAN-0.4.md).

## Decisión

Sustituir `crates/ui` y `app` por una aplicación Tauri 2 con React y Fluent UI 9. ProseMirror edita
la página y CodeMirror 6 el código. El backend Rust se conserva y el `.tex` sigue siendo la única
fuente de verdad. La decisión quedó confirmada al cerrar F0.

## Alternativas consideradas

- **GPUI**: rápido y ya integrado, pero obliga a construir un editor enriquecido completo.
- **Electron**: mismo frontend, distribución mayor y Rust en un proceso aparte. Es el plan B.
- **`windows-reactor` (WinUI 3)**: nativo y en Rust. Su documentación lo declara *preview* con API
  cambiante y no lista una cinta. `RichEditBox` no permite un modelo de documento propio.
- **WPF + Fluent.Ribbon**: ofrece la cinta hecha (MIT), pero exige C# y un puente con el backend.
- **Tiptap Pages**: pagina sobre ProseMirror, pero es de pago, está en beta y no conoce los saltos
  de LaTeX. Se usa ProseMirror directamente.
- **TeXpresso**: compilación incremental atractiva (MIT), pero solo declara pruebas en Linux y
  macOS. Las medidas con pdfLaTeX permiten empezar sin él.

## Consecuencias

- Positivas: selección, IME, portapapeles, corrector y accesibilidad del navegador; componentes e
  iconos de Microsoft; pruebas visuales automatizables.
- Negativas / coste: se reescriben unas 25 800 líneas de interfaz y se añade Node al desarrollo.
- Riesgos residuales: consumo y rendimiento de WebView2 y acoplamiento de ventanas con barra de
  título propia. F0 los midió (ver plan 0.4, F0). La cinta no viene en Fluent UI 9 y hay que componerla.

## Referencias

- WebView2 en Tauri: <https://v2.tauri.app/reference/webview-versions/>
- `windows-reactor`: <https://docs.rs/windows-reactor>
- Fluent.Ribbon: <https://github.com/fluentribbon/Fluent.Ribbon>
- Fluent UI System Icons: <https://github.com/microsoft/fluentui-system-icons>
- Tiptap Pages: <https://tiptap.dev/docs/pages/core-concepts/limitations>
- TeXpresso: <https://github.com/let-def/texpresso>
- Overleaf (AGPL-3.0): <https://github.com/overleaf/overleaf>
- Licencia de la cinta de Office: <https://www.infoq.com/news/2018/02/Ribbon-UI>
