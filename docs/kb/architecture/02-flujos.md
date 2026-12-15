---
id: kb/architecture/flujos
title: Flujos de extremo a extremo (abrir, editar, compilar, ver, chatear)
status: stable
updated: 2026-12-15
source:
  - crates/ui/src/app.rs
  - crates/latex/src/queue.rs
  - crates/chat/src/service.rs
  - docs/plan/INTERFACES.md §8
tags: [arquitectura, flujos]
related: [kb/architecture/crates, kb/architecture/chat-agente]
verified: true
---

# Flujos de extremo a extremo (abrir, editar, compilar, ver, chatear)

## Arranque

1. `app/src/main.rs` detecta `PortableRoot`, carga `Settings` y aplica el tema.
2. Abre la ventana (`AppRoot`) con el dock de cuatro hojas.
3. `AppRoot::new` crea árbol, editor, PDF, chat, problemas y símbolos; conecta eventos.
4. `ProjectService::startup_project` de la UI restaura la última carpeta válida o deja la ventana sin carpeta.
5. `ensure_layout()` crea `workspace/` y `config/` si faltan.

## Abrir y editar

- El árbol emite `TreePanelEvent::OpenFile`; el shell llama `editor.open_path`.
- `EditorPanel` usa `FsService::read_text` y guarda con `write_text_atomic` (temp + rename).
- `EditorPanelEvent` informa al shell de `Opened`, `Saved`, `DirtyChanged` y `CursorMoved`.
- El watcher del proyecto recarga el árbol y avisa al editor de cambios externos.

## Compilar

1. `Compilar` (toolbar/atajo) o el guardado con `latex.autoCompile` llama a
   `CompileController`.
2. `detect_main` elige el `.tex` principal (setting, heurística o documento activo).
3. `LatexEngine` lanza `latexmk` con `-synctex=1 -interaction=nonstopmode -file-line-error
   -pdf` y timeout; job object mata el árbol si se cancela.
4. `LogParser` produce diagnósticos; el shell los pinta en Problemas, status bar y squiggles.
5. Al terminar, el PDF se recarga con una nueva `generation`; el visor conserva página/zoom.

## Ver y sincronizar

- `PdfPanel` renderiza con hayro en background y sube `RenderImage` a GPUI.
- `Ctrl+Alt+J` hace SyncTeX forward (cursor → página) y resalta el punto.
- `latex.syncScroll` hace forward al mover el cursor (debounce 250 ms) y reverse al
  desplazar el PDF (guarda anti-bucle de 400 ms).
- `Ctrl+clic` en el PDF hace inverse SyncTeX (página → línea).

## Chatear

El panel abre sesiones en la raíz activa y añade al prompt la raíz y el archivo relativo.
El supervisor arranca el agente Python en su directorio aislado y usa NDJSON. El agente
resuelve las herramientas según el directorio de sesión y conserva las confirmaciones de
escritura. Ver [agente](04-chat-agente.md) y [cambio de carpeta](06-ui-shell.md).
