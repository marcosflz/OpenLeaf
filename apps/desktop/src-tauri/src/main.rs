//! `openleaf-desktop` — ventana Tauri del plan 0.4 (ADR-002). La interfaz está en
//! `apps/desktop/src`; aquí solo hay archivos, LaTeX y PDF.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ai;
mod assistant;
mod flow;
mod harness;
mod inspect;
mod library;
mod locate;
mod migrate;
mod package;
mod preview;
mod session;
#[cfg(windows)]
mod snap;
mod spell;
mod templates;
mod tree;
mod update;

use std::collections::HashMap;
use std::env;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use assistant::{Assistant, Snapshot};
use harness::{Program, Screen};
use library::{Entry, Library};
use preview::{Preview, PreviewState};
use serde::Serialize;
use serde_json::Value;
use session::{AppError, DocumentInfo, Result, Session, inside};
use tauri::http::{Response, StatusCode, header};
use tauri::{AppHandle, Manager, State, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::DialogExt;
use templates::Template;

#[derive(Default)]
struct Window {
    session: Option<Session>,
    preview: Option<Arc<Preview>>,
    /// Archivo que debe abrir al arrancar.
    start: Option<PathBuf>,
    /// Asistente del documento abierto (se arranca al abrir su panel).
    assistant: Option<(String, Assistant)>,
}

struct Work {
    library: Library,
    /// Tema de 0.3, para la primera ventana.
    imported: Option<String>,
    windows: HashMap<String, Window>,
}

struct App(Mutex<Work>);

impl App {
    fn lock(&self) -> MutexGuard<'_, Work> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Work {
    fn session(&mut self, label: &str) -> Option<&Session> {
        self.windows.get(label)?.session.as_ref()
    }

    fn window(&mut self, window: &WebviewWindow) -> &mut Window {
        self.windows.entry(window.label().into()).or_default()
    }

    /// Sesión `id` y biblioteca. Falla si la página habla de un documento ya cerrado.
    fn current(
        &mut self,
        window: &WebviewWindow,
        id: &str,
    ) -> Result<(&mut Session, &mut Library)> {
        self.windows
            .get_mut(window.label())
            .and_then(|window| window.session.as_mut())
            .filter(|session| session.id() == id)
            .map(|session| (session, &mut self.library))
            .ok_or_else(|| AppError::new("Ese documento ya no está abierto."))
    }

    fn compile(&mut self, window: &WebviewWindow) {
        self.build(window, false);
    }

    fn build(&mut self, window: &WebviewWindow, install: bool) {
        let Some(open) = self.windows.get_mut(window.label()) else {
            return;
        };
        if let Some(session) = &open.session {
            let preview = open.preview.get_or_insert_with(|| {
                Arc::new(Preview::new(
                    window.app_handle().clone(),
                    window.label().into(),
                ))
            });
            let folder = self.library.folder(session.id());
            preview.submit(session, &folder, &self.library.styles(), install);
        }
    }

    fn show(&mut self, window: &WebviewWindow, session: Session) -> Opened {
        let opened = Opened::new(&session);
        self.window(window).session = Some(session);
        self.compile(window);
        opened
    }

    fn preview(&self, label: &str) -> Option<Arc<Preview>> {
        self.windows.get(label)?.preview.clone()
    }

    /// «Documento1», «Documento2»… sin repetir los abiertos ni los borradores.
    fn new_name(&self) -> String {
        let entries = self.library.entries();
        let open = self
            .windows
            .values()
            .filter_map(|window| window.session.as_ref());
        let used: Vec<&str> = open
            .map(Session::name)
            .chain(entries.iter().map(|entry| entry.name.as_str()))
            .collect();
        (1..)
            .map(|n| format!("Documento{n}"))
            .find(|name| !used.contains(&name.as_str()))
            .unwrap_or_default()
    }

    /// Ventana que ya tiene abierto un documento, si no es `except`.
    fn showing(&self, except: &str, found: impl Fn(&Session) -> bool) -> Option<String> {
        self.windows
            .iter()
            .find(|(label, window)| {
                label.as_str() != except && window.session.as_ref().is_some_and(&found)
            })
            .map(|(label, _)| label.clone())
    }
}

#[derive(Serialize)]
struct Opened {
    info: DocumentInfo,
    page: Value,
}

impl Opened {
    fn new(session: &Session) -> Self {
        Self {
            info: session.info(),
            page: session.page(),
        }
    }
}

fn focus(app: &AppHandle, label: &str) {
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn same_file(a: Option<&Path>, b: &Path) -> bool {
    a.is_some_and(|a| {
        a == b || matches!((a.canonicalize(), b.canonicalize()), (Ok(a), Ok(b)) if a == b)
    })
}

/// Primer argumento que sea un archivo: «Abrir con» desde el Explorador.
fn file_argument(arguments: impl IntoIterator<Item = String>, folder: &Path) -> Option<PathBuf> {
    arguments
        .into_iter()
        .skip(1)
        .map(|argument| folder.join(argument))
        .find(|path| path.is_file())
}

fn create_window(app: &AppHandle, label: &str) -> tauri::Result<()> {
    let mut config = app.config().app.windows[0].clone();
    config.label = label.into();
    // Cada ventana nueva asoma por detrás de la que se estaba usando.
    let windows = app.webview_windows();
    let last = windows
        .values()
        .find(|window| window.is_focused().unwrap_or(false))
        .or_else(|| windows.values().next());
    if let Some(window) = last
        && !window.is_maximized().unwrap_or(false)
    {
        let scale = window.scale_factor()?;
        let position = window.outer_position()?.to_logical::<f64>(scale);
        config.center = false;
        (config.x, config.y) = (Some(position.x + 32.0), Some(position.y + 32.0));
    }
    // Se crea aquí porque el permiso del portapapeles (botón Pegar) no es configurable.
    WebviewWindowBuilder::from_config(app, &config)?
        .enable_clipboard_access()
        .build()?;
    Ok(())
}

/// Ventana nueva, con un documento o con la pantalla de inicio.
fn add_window(app: &AppHandle, start: Option<PathBuf>) -> Result<()> {
    static NEXT: AtomicU32 = AtomicU32::new(1);
    let state = app.state::<App>();
    let open = start.as_deref().and_then(|path| {
        state
            .lock()
            .showing("", |session| same_file(session.path(), path))
    });
    if let Some(label) = open {
        focus(app, &label);
        return Ok(());
    }
    let label = format!("doc-{}", NEXT.fetch_add(1, Ordering::Relaxed));
    let window = Window {
        start,
        ..Window::default()
    };
    state.lock().windows.insert(label.clone(), window);
    create_window(app, &label)
        .map_err(|error| AppError::new(format!("No se pudo abrir otra ventana: {error}")))
}

#[tauri::command(async)]
fn open_window(app: AppHandle, path: Option<PathBuf>) -> Result<()> {
    add_window(&app, path)
}

/// Lo que debe mostrar la ventana al cargar: su documento, el archivo con el que se abrió o,
/// si no hay ninguno, la pantalla de inicio.
#[tauri::command(async)]
fn startup(app: State<'_, App>, window: WebviewWindow) -> Result<Option<Opened>> {
    let mut work = app.lock();
    let open = work.window(&window);
    if let Some(session) = &open.session {
        return Ok(Some(Opened::new(session)));
    }
    let Some(path) = open.start.take() else {
        return Ok(None);
    };
    let session = Session::open(&path, &mut work.library)?;
    Ok(Some(work.show(&window, session)))
}

#[tauri::command]
fn templates(app: State<'_, App>) -> Vec<Template> {
    templates::list(&app.lock().library)
}

#[tauri::command(async)]
fn save_template(app: State<'_, App>, window: WebviewWindow, id: &str, name: &str) -> Result<()> {
    let mut work = app.lock();
    let preview = work.preview(window.label());
    let (session, library) = work.current(&window, id)?;
    let thumbnail = preview.and_then(|preview| match preview.state() {
        Some(PreviewState::Ready {
            generation, pages, ..
        }) => preview.page(generation, 0, 240.0 / pages.first()?.0, None),
        _ => None,
    });
    templates::add(library, name, thumbnail, |path| {
        session.export(path, library)
    })
}

#[tauri::command]
fn remove_template(app: State<'_, App>, id: &str) -> Result<()> {
    templates::remove(&app.lock().library, id)
}

#[tauri::command]
fn recents(app: State<'_, App>) -> Vec<Entry> {
    app.lock().library.entries()
}

#[tauri::command]
fn set_favorite(app: State<'_, App>, id: &str, favorite: bool) -> Result<()> {
    app.lock()
        .library
        .set_favorite(id, favorite)
        .map_err(|error| AppError::new(error.to_string()))
}

#[tauri::command]
fn remove_recent(app: State<'_, App>, id: &str) -> Result<()> {
    let mut work = app.lock();
    if work.showing("", |session| session.id() == id).is_some() {
        return Err(AppError::new("Cierra antes ese documento."));
    }
    work.library
        .remove(id)
        .map_err(|error| AppError::new(error.to_string()))
}

#[tauri::command(async)]
fn new_document(app: State<'_, App>, window: WebviewWindow, template: &str) -> Result<Opened> {
    let mut work = app.lock();
    let session = Session::from_template(template, work.new_name(), &work.library)?;
    Ok(work.show(&window, session))
}

/// Abre en esta ventana. Devuelve `None` si otra ya lo tenía abierto y pasa a primer plano.
#[tauri::command(async)]
fn open_path(app: State<'_, App>, window: WebviewWindow, path: PathBuf) -> Result<Option<Opened>> {
    let mut work = app.lock();
    let session = Session::open(&path, &mut work.library)?;
    let other = work.showing(window.label(), |open| {
        session
            .path()
            .is_some_and(|path| same_file(open.path(), path))
    });
    if let Some(label) = other {
        drop(work);
        focus(window.app_handle(), &label);
        return Ok(None);
    }
    Ok(Some(work.show(&window, session)))
}

#[tauri::command(async)]
fn open_recent(app: State<'_, App>, window: WebviewWindow, id: &str) -> Result<Option<Opened>> {
    let mut work = app.lock();
    if let Some(label) = work.showing(window.label(), |session| session.id() == id) {
        drop(work);
        focus(window.app_handle(), &label);
        return Ok(None);
    }
    let entry = work
        .library
        .get(id)
        .cloned()
        .ok_or_else(|| AppError::new("Ese documento ya no está en la lista."))?;
    let session = match &entry.path {
        Some(path) => Session::open(path, &mut work.library)?,
        None => Session::open_draft(&entry, &work.library)?,
    };
    Ok(Some(work.show(&window, session)))
}

/// Cierra el documento. Con `discard`, olvida lo que no esté guardado.
#[tauri::command]
fn close_document(app: State<'_, App>, window: WebviewWindow, discard: bool) -> Result<()> {
    let mut work = app.lock();
    let open = work.window(&window);
    if let Some((_, assistant)) = &mut open.assistant {
        assistant.close_terminals();
    }
    match open.session.take() {
        Some(session) if discard => session.discard(&mut work.library),
        _ => Ok(()),
    }
}

#[tauri::command(async)]
fn apply(
    app: State<'_, App>,
    window: WebviewWindow,
    id: &str,
    page: Value,
    autosave: bool,
) -> Result<DocumentInfo> {
    let mut work = app.lock();
    let main = work.current(&window, id)?.0.main_file().to_string();
    // Mientras se revisa una propuesta del asistente, lo aceptado se escribe como en ella.
    let reference = work
        .window(&window)
        .assistant
        .as_ref()
        .filter(|(known, _)| known == id)
        .and_then(|(_, assistant)| {
            assistant
                .snapshot()
                .proposal
                .into_iter()
                .find(|change| change.name == main)
                .map(|change| change.after)
        });
    let (session, library) = work.current(&window, id)?;
    let before = session.source().to_string();
    let applied = session.apply(&page, reference.as_deref(), autosave, library);
    let info = session.info();
    // Aunque el guardado choque con el disco, la página debe verse compilada.
    if session.source() != before {
        work.compile(&window);
    }
    applied.map(|_| info)
}

/// Texto entero desde la vista de código. Devuelve la página que le corresponde.
#[tauri::command]
fn set_source(
    app: State<'_, App>,
    window: WebviewWindow,
    id: &str,
    text: &str,
    autosave: bool,
) -> Result<Opened> {
    let mut work = app.lock();
    let (session, library) = work.current(&window, id)?;
    let changed = session.set_source(text, autosave, library);
    let opened = Opened::new(session);
    if matches!(changed, Ok(true)) {
        work.compile(&window);
    }
    changed.map(|_| opened)
}

/// Versión nueva publicada, si la hay.
#[tauri::command(async)]
fn update_check() -> Result<Option<update::Found>> {
    update::check()
}

/// Descarga y lanza el instalador; la app se cierra para que pueda sustituirla.
#[tauri::command(async)]
fn update_install(app: AppHandle) -> Result<()> {
    update::install()?;
    app.exit(0);
    Ok(())
}

/// Novedades de la versión nueva en el navegador.
#[tauri::command]
fn update_page() -> Result<()> {
    update::page()
}

/// Tema que usaba 0.3 (solo la primera vez).
#[tauri::command]
fn imported_theme(app: State<'_, App>) -> Option<String> {
    app.lock().imported.take()
}

/// Proveedores de IA para Opciones.
#[tauri::command(async)]
fn ai_providers() -> ai::Providers {
    ai::providers()
}

/// Cambia un proveedor (clave, interruptor, sesión o modelo predeterminado).
#[tauri::command(async)]
fn ai_change(
    app: State<'_, App>,
    provider: String,
    action: String,
    value: Option<String>,
) -> Result<()> {
    ai::change(&provider, &action, value.as_deref().unwrap_or_default())?;
    for open in app.lock().windows.values() {
        if let Some((_, assistant)) = &open.assistant {
            assistant.refresh();
        }
    }
    Ok(())
}

/// Asistente del documento: lo arranca la primera vez.
fn assistant<'a>(
    work: &'a mut Work,
    window: &WebviewWindow,
    id: &str,
) -> Result<&'a mut Assistant> {
    let (session, library) = work.current(window, id)?;
    let folder = library.folder(id).join("assistant");
    let styles = library.styles();
    let name = session.name().to_string();
    let open = work.window(window);
    if open.assistant.as_ref().is_none_or(|(known, _)| known != id) {
        let started = Assistant::start(
            window.app_handle().clone(),
            window.label().into(),
            folder,
            &name,
            &styles,
        );
        open.assistant = Some((id.to_string(), started));
    }
    Ok(&mut open.assistant.as_mut().expect("recién creado").1)
}

#[tauri::command]
fn assistant_open(app: State<'_, App>, window: WebviewWindow, id: &str) -> Result<Snapshot> {
    let mut work = app.lock();
    Ok(assistant(&mut work, &window, id)?.snapshot())
}

#[tauri::command]
fn assistant_prompt(
    app: State<'_, App>,
    window: WebviewWindow,
    id: &str,
    text: &str,
    attachments: Option<Vec<String>>,
) -> Result<()> {
    let mut work = app.lock();
    let (session, library) = work.current(&window, id)?;
    let files = session.all_files(library);
    assistant(&mut work, &window, id)?.prompt(text, &attachments.unwrap_or_default(), files)
}

/// Adjunto para el asistente: el cuerpo son los bytes; `x-id` y `x-name` van en cabeceras.
/// Devuelve el nombre con el que queda en `adjuntos/`.
#[tauri::command]
fn assistant_attach(
    app: State<'_, App>,
    window: WebviewWindow,
    request: tauri::ipc::Request<'_>,
) -> Result<String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(AppError::new("No ha llegado el archivo."));
    };
    let header = |name: &str| {
        request
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .map(percent_decode)
            .unwrap_or_default()
    };
    let (id, name) = (header("x-id"), header("x-name"));
    let mut work = app.lock();
    assistant(&mut work, &window, &id)?.attach(&name, bytes)
}

/// Quita un adjunto que aún no se ha enviado.
#[tauri::command]
fn assistant_detach(
    app: State<'_, App>,
    window: WebviewWindow,
    id: &str,
    name: &str,
) -> Result<()> {
    let mut work = app.lock();
    assistant(&mut work, &window, id)?.detach(name);
    Ok(())
}

/// Copia al documento los adjuntos que usa la propuesta aceptada.
#[tauri::command]
fn assistant_adopt(app: State<'_, App>, window: WebviewWindow, id: &str) -> Result<Vec<String>> {
    let mut work = app.lock();
    let adopted = assistant(&mut work, &window, id)?.adopt();
    let (session, _) = work.current(&window, id)?;
    for (name, bytes) in &adopted {
        session.put_file(name, bytes)?;
    }
    Ok(adopted.into_iter().map(|(name, _)| name).collect())
}

/// `action`: `abort`, `new`, `settle`, `model` (con `value`), `allow` o `deny` (con la petición).
#[tauri::command]
fn assistant_do(
    app: State<'_, App>,
    window: WebviewWindow,
    id: &str,
    action: &str,
    value: Option<String>,
) -> Result<()> {
    let mut work = app.lock();
    if action == "settle" {
        let proposed = assistant(&mut work, &window, id)?.snapshot().proposal;
        let (session, library) = work.current(&window, id)?;
        let mut files = session.all_files(library);
        // Lo recién aceptado puede no salir aún en la lista (la da el registro de LaTeX).
        for change in proposed {
            if files.iter().all(|(name, _)| *name != change.name)
                && let Ok(text) = session.file_text(&change.name, library)
            {
                files.push((change.name, text.into_bytes()));
            }
        }
        assistant(&mut work, &window, id)?.settle(files);
        return Ok(());
    }
    let assistant = assistant(&mut work, &window, id)?;
    let value = value.unwrap_or_default();
    match action {
        "abort" => assistant.abort(),
        "new" => assistant.new_conversation(),
        "model" => assistant.set_model(&value),
        "allow" => assistant.permission(&value, "once"),
        "always" => assistant.permission(&value, "always"),
        "deny" => assistant.permission(&value, "reject"),
        _ => return Err(AppError::new("Orden del asistente desconocida.")),
    }
    Ok(())
}

/// Programas que se pueden abrir en el panel del asistente.
#[tauri::command(async)]
fn harness_programs() -> Vec<Program> {
    harness::programs()
}

/// Abre un programa en el panel, o devuelve lo que lleva escrito si ya estaba abierto.
#[tauri::command(async)]
fn harness_open(
    app: State<'_, App>,
    window: WebviewWindow,
    id: &str,
    program: &str,
    columns: u16,
    rows: u16,
    restart: bool,
) -> Result<Screen> {
    let mut work = app.lock();
    let (session, library) = work.current(&window, id)?;
    let (files, styles) = (session.all_files(library), library.styles());
    assistant(&mut work, &window, id)?
        .terminal(program, (columns, rows), restart, &styles, || files)
}

/// Lo que se teclea o se pega en el terminal.
#[tauri::command(async)]
fn harness_write(
    app: State<'_, App>,
    window: WebviewWindow,
    id: &str,
    program: &str,
    text: &str,
) -> Result<()> {
    let writer = assistant(&mut app.lock(), &window, id)?
        .running(program)
        .map(harness::Terminal::writer);
    if let Some(writer) = writer {
        // Si el programa ya ha terminado no hay a quién escribir.
        let _ = writer
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .write_all(text.as_bytes());
    }
    Ok(())
}

#[tauri::command(async)]
fn harness_resize(
    app: State<'_, App>,
    window: WebviewWindow,
    id: &str,
    program: &str,
    columns: u16,
    rows: u16,
) -> Result<()> {
    if let Some(open) = assistant(&mut app.lock(), &window, id)?.running(program) {
        open.resize(columns, rows);
    }
    Ok(())
}

#[tauri::command(async)]
fn harness_close(
    app: State<'_, App>,
    window: WebviewWindow,
    id: &str,
    program: &str,
) -> Result<()> {
    assistant(&mut app.lock(), &window, id)?.close_terminal(program);
    Ok(())
}

/// Página que corresponde a un texto, sin aplicarlo: para revisar una propuesta.
#[tauri::command(async)]
fn page_of(text: &str) -> Result<Value> {
    session::page_of(text)
}

/// Texto LaTeX actual del documento.
#[tauri::command]
fn source(app: State<'_, App>, window: WebviewWindow, id: &str) -> Result<String> {
    let mut work = app.lock();
    let (session, _) = work.current(&window, id)?;
    Ok(session.source().to_string())
}

/// Tramo del código de lo seleccionado en la página.
#[tauri::command(async)]
fn locate_code(
    app: State<'_, App>,
    window: WebviewWindow,
    id: &str,
    from: locate::Spot,
    to: locate::Spot,
) -> Result<Option<locate::CodeRange>> {
    let mut work = app.lock();
    let (session, _) = work.current(&window, id)?;
    Ok(locate::in_code(session.document(), from, to))
}

/// Sitios de la página de lo seleccionado en el código.
#[tauri::command(async)]
fn locate_page(
    app: State<'_, App>,
    window: WebviewWindow,
    id: &str,
    from: usize,
    to: usize,
) -> Result<Option<(locate::Spot, locate::Spot)>> {
    let mut work = app.lock();
    let (session, _) = work.current(&window, id)?;
    Ok(locate::in_page(session.document(), from, to))
}

#[tauri::command(async)]
fn save(app: State<'_, App>, window: WebviewWindow, id: &str, force: bool) -> Result<DocumentInfo> {
    let mut work = app.lock();
    let (session, library) = work.current(&window, id)?;
    session.save(force, library)?;
    Ok(session.info())
}

#[tauri::command(async)]
fn save_as(
    app: State<'_, App>,
    window: WebviewWindow,
    id: &str,
    parent: PathBuf,
    name: &str,
) -> Result<DocumentInfo> {
    let mut work = app.lock();
    let (session, library) = work.current(&window, id)?;
    session.save_as(&parent, name, library)?;
    let info = session.info();
    work.compile(&window);
    Ok(info)
}

#[tauri::command(async)]
fn reload(app: State<'_, App>, window: WebviewWindow, id: &str) -> Result<Opened> {
    let mut work = app.lock();
    let (session, library) = work.current(&window, id)?;
    session.reload(library)?;
    let opened = Opened::new(session);
    work.compile(&window);
    Ok(opened)
}

#[tauri::command]
fn preview_state(app: State<'_, App>, window: WebviewWindow) -> Option<PreviewState> {
    app.lock().preview(window.label())?.state()
}

/// Vuelve a compilar y descarga los paquetes de LaTeX que falten.
#[tauri::command]
fn install_packages(app: State<'_, App>, window: WebviewWindow) {
    app.lock().build(&window, true);
}

/// Faltas de cada texto, o `None` si Windows no tiene corrector para ese idioma.
#[tauri::command(async)]
fn spell_check(
    app: State<'_, App>,
    language: &str,
    texts: Vec<String>,
) -> Option<Vec<Vec<spell::Mistake>>> {
    let words = app.lock().library.dictionary();
    spell::check(language, &texts, &words)
}

#[tauri::command(async)]
fn spell_suggest(language: &str, word: &str) -> Vec<String> {
    spell::suggest(language, word)
}

/// Añade una palabra al diccionario personal.
#[tauri::command(async)]
fn spell_learn(app: State<'_, App>, word: &str) -> Result<()> {
    app.lock()
        .library
        .learn(word)
        .map_err(|error| AppError::new(format!("No se pudo guardar la palabra: {error}")))
}

#[tauri::command]
fn files(app: State<'_, App>, window: WebviewWindow, id: &str, all: bool) -> Result<tree::Listing> {
    let mut work = app.lock();
    let (session, library) = work.current(&window, id)?;
    Ok(tree::list(session, library, all))
}

/// Tras cambiar los archivos del documento: se vuelve a compilar y la copia de los agentes que
/// estén trabajando se pone al día.
fn files_changed(work: &mut Work, window: &WebviewWindow, id: &str) -> Result<()> {
    let watching = work
        .window(window)
        .assistant
        .as_ref()
        .is_some_and(|(_, assistant)| assistant.watching());
    if watching {
        let (session, library) = work.current(window, id)?;
        let files = session.all_files(library);
        assistant(work, window, id)?.update(files);
    }
    work.compile(window);
    Ok(())
}

#[tauri::command(async)]
fn create_entry(
    app: State<'_, App>,
    window: WebviewWindow,
    id: &str,
    name: &str,
    folder: bool,
) -> Result<()> {
    let mut work = app.lock();
    tree::create(work.current(&window, id)?.0, name, folder)?;
    files_changed(&mut work, &window, id)
}

#[derive(Serialize)]
struct Moved {
    /// Órdenes de LaTeX corregidas.
    links: usize,
    /// El documento, si ha cambiado su archivo principal.
    opened: Option<Opened>,
}

#[tauri::command(async)]
fn move_entry(
    app: State<'_, App>,
    window: WebviewWindow,
    id: &str,
    from: &str,
    to: &str,
    autosave: bool,
) -> Result<Moved> {
    let mut work = app.lock();
    let (session, library) = work.current(&window, id)?;
    let (links, main) = tree::rename(session, library, from, to, autosave)?;
    let opened = main.then(|| Opened::new(session));
    files_changed(&mut work, &window, id)?;
    Ok(Moved { links, opened })
}

/// Lleva un archivo o una carpeta del documento a la Papelera.
#[tauri::command(async)]
fn delete_entry(app: State<'_, App>, window: WebviewWindow, id: &str, name: &str) -> Result<()> {
    let path = tree::removable(app.lock().current(&window, id)?.0, name)?;
    // Sin retener la aplicación: Windows puede tardar.
    tree::recycle(&path)?;
    let mut work = app.lock();
    work.current(&window, id)?.0.touched();
    files_changed(&mut work, &window, id)
}

/// Guarda (o protege, sin autoguardado) lo cambiado en archivos que no son el principal.
#[tauri::command(async)]
fn store_files(
    app: State<'_, App>,
    window: WebviewWindow,
    id: &str,
    autosave: bool,
) -> Result<DocumentInfo> {
    let mut work = app.lock();
    let (session, library) = work.current(&window, id)?;
    session.store(autosave, library)?;
    Ok(session.info())
}

/// Veces que el documento carga ese archivo.
#[tauri::command(async)]
fn file_uses(app: State<'_, App>, window: WebviewWindow, id: &str, name: &str) -> Result<usize> {
    let mut work = app.lock();
    let (session, library) = work.current(&window, id)?;
    Ok(tree::uses(session, library, name))
}

/// Páginas de un PDF que acompaña al documento.
#[tauri::command(async)]
fn pdf_pages(app: State<'_, App>, window: WebviewWindow, id: &str, name: &str) -> Result<u32> {
    let path = app.lock().current(&window, id)?.0.resource(name);
    path.and_then(|path| std::fs::read(path).ok())
        .and_then(preview::pdf_pages)
        .ok_or_else(|| AppError::new("No se puede leer ese PDF."))
}

#[tauri::command]
fn file_text(app: State<'_, App>, window: WebviewWindow, id: &str, name: &str) -> Result<String> {
    let mut work = app.lock();
    let (session, library) = work.current(&window, id)?;
    session.file_text(name, library)
}

/// Guarda en el documento un archivo que llega de la página (imagen pegada o arrastrada).
/// El cuerpo son los bytes; `x-id`, `x-folder` y `x-name` van en cabeceras.
#[tauri::command]
fn add_file(
    app: State<'_, App>,
    window: WebviewWindow,
    request: tauri::ipc::Request<'_>,
) -> Result<String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(AppError::new("No ha llegado el archivo."));
    };
    let header = |name: &str| {
        request
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .map(percent_decode)
            .unwrap_or_default()
    };
    let (id, folder, name) = (header("x-id"), header("x-folder"), header("x-name"));
    let mut work = app.lock();
    let (session, _) = work.current(&window, &id)?;
    session.add_file(&folder, &name, bytes)
}

/// Elige una imagen del equipo y la copia al documento.
#[tauri::command(async)]
fn insert_image(app: State<'_, App>, window: WebviewWindow, id: &str) -> Result<Option<String>> {
    let picked = window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("Insertar imagen")
        .add_filter("Imágenes", &["png", "jpg", "jpeg", "pdf"])
        .blocking_pick_file()
        .and_then(|path| path.into_path().ok());
    let Some(path) = picked else {
        return Ok(None);
    };
    let bytes = std::fs::read(&path)
        .map_err(|error| AppError::new(format!("No se pudo leer la imagen: {error}")))?;
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let mut work = app.lock();
    let (session, _) = work.current(&window, id)?;
    session.add_file("figuras", &name, &bytes).map(Some)
}

/// Escribe un archivo de texto del documento (la bibliografía).
#[tauri::command]
fn write_file(
    app: State<'_, App>,
    window: WebviewWindow,
    id: &str,
    name: &str,
    text: &str,
) -> Result<()> {
    let mut work = app.lock();
    let (session, _) = work.current(&window, id)?;
    session.write_file(name, text)?;
    if let Some((_, assistant)) = &work.window(&window).assistant {
        assistant.follow(name, text);
    }
    work.compile(&window);
    Ok(())
}

/// `%C3%B1` → `ñ`. Las cabeceras HTTP solo admiten ASCII.
fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = |at: usize| (bytes.get(at).copied().map(char::from)?).to_digit(16);
        if bytes[i] == b'%'
            && let (Some(high), Some(low)) = (hex(i + 1), hex(i + 2))
        {
            out.push((high * 16 + low) as u8);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Carpeta propuesta al guardar: `Documentos/OpenLeaf`.
#[tauri::command]
fn default_folder(app: AppHandle) -> Result<PathBuf> {
    if let Some(folder) = env::var_os("OPENLEAF_DOCUMENTS") {
        return Ok(PathBuf::from(folder));
    }
    app.path()
        .document_dir()
        .map(|documents| documents.join("OpenLeaf"))
        .map_err(|error| AppError::new(error.to_string()))
}

#[tauri::command(async)]
fn pick_document(window: WebviewWindow) -> Option<PathBuf> {
    window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("Abrir")
        .add_filter("Documentos", &["leaf", "tex", "zip"])
        .blocking_pick_file()
        .and_then(|path| path.into_path().ok())
}

#[tauri::command(async)]
fn pick_folder(window: WebviewWindow) -> Option<PathBuf> {
    window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("Elegir ubicación")
        .blocking_pick_folder()
        .and_then(|path| path.into_path().ok())
}

/// Dónde exportar: `kind` es `pdf` o `zip`.
#[tauri::command(async)]
fn pick_export(window: WebviewWindow, name: &str, kind: &str) -> Option<PathBuf> {
    let filter = if kind == "pdf" {
        "PDF"
    } else {
        "Proyecto LaTeX"
    };
    window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("Exportar")
        .set_file_name(format!("{name}.{kind}"))
        .add_filter(filter, &[kind])
        .blocking_save_file()
        .and_then(|path| path.into_path().ok())
}

#[tauri::command(async)]
fn export_pdf(app: State<'_, App>, window: WebviewWindow, id: &str, target: PathBuf) -> Result<()> {
    let work = app.lock();
    let folder = work.library.folder(id);
    let pdf = work
        .preview(window.label())
        .and_then(|preview| preview.pdf(&folder))
        .ok_or_else(|| AppError::new("El PDF aún no está listo."))?;
    drop(work);
    std::fs::copy(pdf, &target)
        .map(|_| ())
        .map_err(|error| AppError::new(format!("No se pudo exportar el PDF: {error}")))
}

/// Zip con el LaTeX y sus recursos, para Overleaf u otro editor.
#[tauri::command(async)]
fn export_zip(app: State<'_, App>, window: WebviewWindow, id: &str, target: PathBuf) -> Result<()> {
    let mut work = app.lock();
    let (session, library) = work.current(&window, id)?;
    if same_file(session.path(), &target) {
        return Err(AppError::new(
            "Elige otro nombre: ese archivo es el propio documento.",
        ));
    }
    session.export(&target, library)
}

/// Muestra el documento en el Explorador.
#[tauri::command]
fn reveal(app: State<'_, App>, window: WebviewWindow, id: &str) -> Result<()> {
    let mut work = app.lock();
    let path = work
        .current(&window, id)?
        .0
        .path()
        .ok_or_else(|| AppError::new("Guarda el documento para ver su carpeta."))?;
    let mut explorer = std::process::Command::new("explorer");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // El Explorador no entiende las comillas que pondría Rust alrededor de todo.
        explorer.raw_arg(format!("/select,\"{}\"", path.display()));
    }
    #[cfg(not(windows))]
    explorer.arg(path.parent().unwrap_or(path));
    explorer
        .spawn()
        .map(|_| ())
        .map_err(|error| AppError::new(error.to_string()))
}

/// Terminal en la carpeta del documento, con TeX en el `PATH` (herramienta avanzada).
#[tauri::command]
fn open_terminal(app: State<'_, App>, window: WebviewWindow, id: &str) -> Result<()> {
    let mut work = app.lock();
    let session = work.current(&window, id)?.0;
    // Un .leaf se trabaja en su carpeta desempaquetada; un .tex, junto a él.
    let folder = match session.path() {
        Some(path) if !package::is_package(path) => path.parent().unwrap_or(path).to_path_buf(),
        _ => session.files().to_path_buf(),
    };
    let mut path = env::var_os("PATH").unwrap_or_default();
    if let Some(bin) = preview::tex_bin() {
        let mut list = vec![bin];
        list.extend(env::split_paths(&path));
        path = env::join_paths(list).unwrap_or(path);
    }
    let terminal = env::var_os("LOCALAPPDATA")
        .map(|dir| PathBuf::from(dir).join("Microsoft/WindowsApps/wt.exe"))
        .filter(|wt| wt.is_file());
    let mut command = match terminal {
        Some(wt) => {
            let mut command = std::process::Command::new(wt);
            command.arg("-d").arg(&folder);
            command
        }
        None => {
            let mut command = std::process::Command::new("cmd.exe");
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                const CREATE_NEW_CONSOLE: u32 = 0x10;
                command.creation_flags(CREATE_NEW_CONSOLE);
            }
            command.arg("/K");
            command
        }
    };
    command
        .current_dir(&folder)
        .env("PATH", path)
        .spawn()
        .map(|_| ())
        .map_err(|error| AppError::new(format!("No se pudo abrir el terminal: {error}")))
}

/// Posición del botón de maximizar, en píxeles CSS. `None` cuando no se dibuja.
#[tauri::command]
fn place_maximize(window: WebviewWindow, rect: Option<(f64, f64, f64, f64)>) {
    #[cfg(windows)]
    {
        let scale = window.scale_factor().unwrap_or(1.0);
        let Ok(parent) = window.hwnd().map(|handle| handle.0 as isize) else {
            return;
        };
        let (app, label) = (window.app_handle().clone(), window.label().to_string());
        let _ = window.run_on_main_thread(move || {
            let pixels = |value: f64| (value * scale).round() as i32;
            snap::place(
                &app,
                &label,
                parent,
                rect.map(|(x, y, width, height)| snap::Rect {
                    x: pixels(x),
                    y: pixels(y),
                    width: pixels(width),
                    height: pixels(height),
                }),
            );
        });
    }
    #[cfg(not(windows))]
    let _ = (window, rect);
}

/// Responde `/<generación>/<página>/<escala>` con la página dibujada. Con
/// `/<izquierda>/<arriba>/<derecha>/<abajo>` detrás (puntos TeX), solo ese recorte.
/// `/template/<id>` es la miniatura de una plantilla propia.
fn page_response(app: &AppHandle, label: &str, path: &str) -> Response<Vec<u8>> {
    let mut parts = path.trim_matches('/').split('/');
    let page = (|| {
        let app = app.try_state::<App>()?;
        // Archivos del documento abierto en esta ventana, como las imágenes.
        if let Some(name) = path.strip_prefix("/file/") {
            let work = app.lock();
            let session = work.windows.get(label)?.session.as_ref()?;
            let name = percent_decode(name);
            // `\includegraphics` admite el nombre sin extensión.
            for ext in ["", ".png", ".jpg", ".jpeg"] {
                if let Some(path) = session.resource(&format!("{name}{ext}"))
                    && let Ok(bytes) = std::fs::read(path)
                {
                    return Some(bytes);
                }
            }
            // Lo que usa una propuesta del asistente aún está solo en su copia.
            let copy = work.library.folder(session.id()).join("assistant");
            return std::fs::read(inside(&copy, &name)?).ok();
        }
        // Una página de un PDF que acompaña al documento.
        if let Some((page, name)) = path
            .strip_prefix("/pdf/")
            .and_then(|rest| rest.split_once('/'))
        {
            let file = {
                let work = app.lock();
                let session = work.windows.get(label)?.session.as_ref()?;
                session.resource(&percent_decode(name))?
            };
            return preview::pdf_page(std::fs::read(file).ok()?, page.parse().ok()?);
        }
        if let Some(id) = path.strip_prefix("/template/") {
            let folder = templates::folder(&app.lock().library, id)?;
            return std::fs::read(folder.join("thumbnail.bmp")).ok();
        }
        let generation = parts.next()?.parse().ok()?;
        let page = parts.next()?.parse().ok()?;
        if let Some(rest) = path.split("/bands/").nth(1) {
            let (top, bottom) = rest.split_once('/')?;
            let preview = app.lock().preview(label)?;
            return preview.bands(generation, page, top.parse().ok()?, bottom.parse().ok()?);
        }
        let scale = parts.next()?.parse().ok()?;
        let crop: Vec<f32> = parts.map_while(|part| part.parse().ok()).collect();
        let preview = app.lock().preview(label)?;
        preview.page(generation, page, scale, crop.try_into().ok())
    })();
    let mut response = Response::new(Vec::new());
    let kind = match path
        .rsplit('.')
        .next()
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        _ if !path.starts_with("/file/") => "image/bmp",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("pdf") => "application/pdf",
        Some("svg") => "image/svg+xml",
        _ => "application/octet-stream",
    };
    match page {
        Some(bytes) => {
            let headers = response.headers_mut();
            headers.insert(header::CONTENT_TYPE, header::HeaderValue::from_static(kind));
            *response.body_mut() = bytes;
        }
        None => *response.status_mut() = StatusCode::NOT_FOUND,
    }
    response
}

fn main() {
    #[cfg(windows)]
    // Sin la carpeta actual: al abrir un documento es la suya, y podría traer una DLL.
    // SAFETY: la cadena es estática y acaba en cero.
    unsafe {
        windows_sys::Win32::System::LibraryLoader::SetDllDirectoryW(windows_sys::core::w!(""));
    }
    let mut arguments = env::args_os().skip(1);
    let first = arguments.next();
    if first.as_ref().is_some_and(|first| first == "--inspect") {
        let path = arguments.next().unwrap_or_default();
        println!("{}", inspect::report(Path::new(&path)));
        return;
    }
    if first.is_some_and(|first| first == "--mcp") {
        let folder = PathBuf::from(arguments.next().unwrap_or_default());
        let styles = env::var_os("LOCALAPPDATA")
            .map(|data| PathBuf::from(data).join("app.openleaf.desktop").join("tex"))
            .unwrap_or_default();
        std::process::exit(harness::serve(&folder, &styles));
    }
    let isolated = env::var_os("OPENLEAF_DATA");
    let mut builder = tauri::Builder::default();
    if isolated.is_none() {
        // Dos procesos a la vez se pisarían la lista de documentos.
        builder = builder.plugin(tauri_plugin_single_instance::init(
            |app, arguments, folder| {
                let start = file_argument(arguments, Path::new(&folder));
                let app = app.clone();
                std::thread::spawn(move || add_window(&app, start));
            },
        ));
    }
    builder
        .plugin(tauri_plugin_dialog::init())
        .register_asynchronous_uri_scheme_protocol("page", |context, request, responder| {
            let app = context.app_handle().clone();
            let label = context.webview_label().to_string();
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(page_response(&app, &label, request.uri().path()));
            });
        })
        .setup(|app| {
            // La variable permite probar sin tocar los documentos de la persona.
            let root = match isolated {
                Some(root) => PathBuf::from(root),
                None => app.path().app_local_data_dir()?,
            };
            let mut library = Library::open(root);
            let imported = migrate::import(&mut library);
            library.clean();
            let main = Window {
                start: file_argument(env::args(), &env::current_dir().unwrap_or_default()),
                ..Window::default()
            };
            app.manage(App(Mutex::new(Work {
                library,
                imported,
                windows: HashMap::from([("main".into(), main)]),
            })));
            create_window(app.handle(), "main")?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, WindowEvent::Destroyed) {
                #[cfg(windows)]
                snap::forget(window.label());
                if let Some(app) = window.try_state::<App>() {
                    app.lock().windows.remove(window.label());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            add_file,
            apply,
            close_document,
            create_entry,
            delete_entry,
            file_uses,
            store_files,
            move_entry,
            pdf_pages,
            default_folder,
            export_pdf,
            export_zip,
            file_text,
            files,
            insert_image,
            locate_code,
            locate_page,
            install_packages,
            new_document,
            open_path,
            page_of,
            open_recent,
            open_window,
            pick_document,
            pick_export,
            pick_folder,
            place_maximize,
            preview_state,
            recents,
            reload,
            remove_recent,
            remove_template,
            reveal,
            open_terminal,
            save,
            save_as,
            save_template,
            ai_change,
            imported_theme,
            update_check,
            update_install,
            update_page,
            ai_providers,
            assistant_do,
            assistant_open,
            assistant_prompt,
            assistant_attach,
            assistant_detach,
            assistant_adopt,
            harness_close,
            harness_open,
            harness_programs,
            harness_resize,
            harness_write,
            set_favorite,
            set_source,
            source,
            spell_check,
            spell_learn,
            spell_suggest,
            startup,
            templates,
            write_file,
        ])
        .run(tauri::generate_context!())
        .expect("no se pudo abrir la ventana de OpenLeaf");
}
