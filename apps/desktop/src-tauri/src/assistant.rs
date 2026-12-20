//! Asistente de IA del documento (F5).
//!
//! El agente LaTeX de OpenLeaf (`lsx_chat::service`) trabaja sobre una **copia** del documento:
//! nunca escribe en él. Al acabar cada turno, lo que haya cambiado en la copia se ofrece en la
//! página como propuesta; la persona la acepta (entra en el historial de deshacer) o la descarta.
//!
//! Los adjuntos de la persona se copian en `adjuntos/` dentro de esa copia y el mensaje los
//! nombra: el agente lee los de texto, ve las imágenes y las primeras páginas de los PDF, y
//! puede usarlos en el documento. Lo que la propuesta aceptada usa (adjuntos o figuras que
//! generó el agente, p. ej. con Python) pasa a ser archivo del documento (`adopt`).
//!
//! Otros agentes (Claude Code, Codex…) pueden trabajar en la misma copia desde un terminal del
//! panel (`harness.rs`). Como no avisan al acabar, se vigila la copia: lo que cambien se propone
//! cuando dejan de escribir, y mientras no haya nada pendiente la copia sigue al documento.
//!
//! Editar la copia no pide permiso (se revisa después en la página); ejecutar Python, sí: la
//! tarjeta enseña el script.

use std::collections::BTreeMap;
use std::env;
use std::fs;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError, Weak};
use std::time::Duration;

use lsx_chat::conversation::{Conversation, Part, Role};
use lsx_chat::events::{SpikeEvent, SpikeToolState};
use lsx_chat::protocol::{PermissionReply, ProviderCatalog};
use lsx_chat::service::{ChatCmd, ChatConfig, ChatEvent, ChatService, spawn};
use lsx_chat::sidecar::ServerState;
use lsx_core::config::Settings;
use lsx_core::root::PortableRoot;
use serde::Serialize;
use tauri::{AppHandle, Emitter, EventTarget, Manager};

use crate::harness::{Screen, Terminal};
use crate::session::{AppError, Result, safe_name};
use crate::{App, inspect, preview};

/// Lo que la página pinta del asistente.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    /// `missing` (no hay agente), `starting`, `ready`, `busy` o `error`.
    pub state: String,
    pub error: Option<String>,
    /// `proveedor/modelo` vigente.
    pub model: Option<String>,
    pub models: Vec<Choice>,
    pub messages: Vec<Line>,
    pub permissions: Vec<Ask>,
    /// Cambios del agente pendientes de revisar.
    pub proposal: Vec<Change>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Choice {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Line {
    pub user: bool,
    pub text: String,
    /// Adjuntos del mensaje de la persona.
    pub attachments: Vec<String>,
    /// Herramientas que usó, en palabras.
    pub tools: Vec<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Ask {
    pub id: String,
    pub permission: String,
    pub file: String,
    /// Lo que se aprueba: el script de Python o el diff.
    pub detail: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Change {
    pub name: String,
    pub before: String,
    pub after: String,
}

/// Carpeta de la copia con los adjuntos.
const ATTACHMENTS: &str = "adjuntos";
/// Nota que se añade al mensaje: la persona no la ve, el agente sí.
const NOTE: &str = "[Adjuntos en la carpeta del documento (las imágenes y las primeras páginas \
    de los PDF van también con este mensaje; en el documento se incluyen con \\includegraphics): ";
/// Adjuntos que el modelo ve: imágenes y PDF.
const VISIBLE: [&str; 6] = ["png", "jpg", "jpeg", "gif", "webp", "pdf"];
/// Límites por adjunto y por conversación.
const MAX_SIZE: usize = 25 * 1024 * 1024;
const MAX_COUNT: usize = 20;

/// Archivos de texto que el agente puede proponer cambiar.
const TEXT: [&str; 6] = ["tex", "bib", "sty", "cls", "bst", "txt"];

struct State {
    snapshot: Snapshot,
    conversation: Conversation,
    /// Texto de cada archivo cuando se le pasó la copia al agente.
    base: BTreeMap<String, String>,
    work: PathBuf,
    /// Adjuntos de la conversación, por nombre dentro de `adjuntos/`.
    attachments: BTreeMap<String, Vec<u8>>,
    /// Huella de cada archivo de la copia al prepararla: lo distinto lo creó el agente.
    originals: BTreeMap<String, u64>,
    /// Cambios vistos en la última vuelta de la vigilancia y cuántas llevan iguales.
    seen: (Vec<Change>, u32),
}

/// Cada cuánto se mira la copia con un terminal abierto, y vueltas sin cambios para proponerlos.
const WATCH: Duration = Duration::from_millis(700);
const QUIET: u32 = 3;

/// Asistente de una ventana.
pub struct Assistant {
    service: Option<ChatService>,
    state: Arc<Mutex<State>>,
    output: Output,
    /// Terminales abiertos, por programa.
    terminals: BTreeMap<String, Terminal>,
}

#[derive(Clone)]
struct Output {
    app: AppHandle,
    window: String,
}

impl Output {
    fn emit(&self, snapshot: &Snapshot) {
        // Solo falla si la ventana ya se cerró.
        let _ = self.app.emit_to(
            EventTarget::webview_window(&self.window),
            "assistant",
            snapshot,
        );
    }
}

fn lock(state: &Mutex<State>) -> std::sync::MutexGuard<'_, State> {
    state.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Raíz con el agente: la portable (o el repo con `python/.venv`) o la instalación del usuario.
pub fn agent_root() -> Option<(PortableRoot, PathBuf, Vec<PathBuf>)> {
    let installed = env::var_os("LOCALAPPDATA")
        .map(|dir| PortableRoot::from_dir(PathBuf::from(dir).join("OpenLeaf")));
    PortableRoot::detect()
        .ok()
        .into_iter()
        .chain(installed)
        .find_map(|root| {
            let (python, path) = if root.agent_python().is_file() {
                (root.agent_python(), root.agent_python_path())
            } else {
                root.dev_agent()?
            };
            Some((root, python, path))
        })
}

/// Modo de prueba: un agente que siempre añade un párrafo (sin red ni proveedor).
fn fake() -> bool {
    env::var_os("OPENLEAF_ASSISTANT_FAKE").is_some()
}

impl Assistant {
    /// `work`: carpeta de la copia del documento.
    /// `styles`: paquetes de LaTeX que acompañan a la aplicación.
    pub fn start(app: AppHandle, window: String, work: PathBuf, name: &str, styles: &Path) -> Self {
        let output = Output { app, window };
        let state = Arc::new(Mutex::new(State {
            snapshot: Snapshot {
                state: "starting".into(),
                ..Snapshot::default()
            },
            conversation: Conversation::default(),
            base: BTreeMap::new(),
            work: work.clone(),
            attachments: BTreeMap::new(),
            originals: BTreeMap::new(),
            seen: Default::default(),
        }));
        if fake() {
            lock(&state).snapshot.state = "ready".into();
            return Self {
                service: None,
                state,
                output,
                terminals: BTreeMap::new(),
            };
        }
        let Some((root, python, python_path)) = agent_root() else {
            lock(&state).snapshot.state = "missing".into();
            return Self {
                service: None,
                state,
                output,
                terminals: BTreeMap::new(),
            };
        };
        let (settings, _) = Settings::load(&root);
        let service = spawn(ChatConfig {
            python,
            python_path,
            agent_cwd: root.agent_dir(),
            data_dir: root.agent_data_dir(),
            secrets: Some(root.ai_secrets()),
            skills_dir: Some(root.path().join("assets").join("skills")),
            log_file: Some(root.logs_dir().join("agent.log")),
            // El mismo LaTeX que la vista previa: si no, algo compila para el agente y
            // falla al aceptarlo.
            path_prepend: vec![
                preview::tex_bin().unwrap_or_else(|| root.tex_dir().join("bin").join("windows")),
            ],
            env: preview::tex_inputs(styles)
                .into_iter()
                .chain(env::current_exe().ok().map(|exe| {
                    // Con esto el agente sabe cómo queda lo que escribe en la página de edición.
                    (inspect::VARIABLE.to_string(), exe.display().to_string())
                }))
                .collect(),
            project_cwd: work,
            project_name: name.to_string(),
            model: settings.ai.model.clone(),
            agent: settings.ai.agent.clone(),
            ..ChatConfig::default()
        });
        let _ = service.cmd.try_send(ChatCmd::Start);
        let (events, commands) = (service.events.clone(), service.cmd.clone());
        let (thread_state, thread_output) = (Arc::clone(&state), output.clone());
        std::thread::spawn(move || {
            while let Ok(event) = events.recv_blocking() {
                let stop = matches!(event, ChatEvent::Stopped);
                let reply = {
                    let mut state = lock(&thread_state);
                    let reply = handle(&mut state, event);
                    thread_output.emit(&state.snapshot);
                    reply
                };
                if let Some((request_id, reply)) = reply {
                    let _ = commands.try_send(ChatCmd::Permission { request_id, reply });
                }
                if stop {
                    break;
                }
            }
        });
        Self {
            service: Some(service),
            state,
            output,
            terminals: BTreeMap::new(),
        }
    }

    pub fn snapshot(&self) -> Snapshot {
        lock(&self.state).snapshot.clone()
    }

    /// Guarda un adjunto para el próximo mensaje. Devuelve su nombre dentro de `adjuntos/`.
    pub fn attach(&self, name: &str, bytes: &[u8]) -> Result<String> {
        if bytes.len() > MAX_SIZE {
            return Err(AppError::new(format!(
                "«{name}» ocupa más de {} MB: no se puede adjuntar.",
                MAX_SIZE / 1024 / 1024
            )));
        }
        let mut state = lock(&self.state);
        let name = unique_name(&state.attachments, name, bytes);
        if !state.attachments.contains_key(&name) && state.attachments.len() >= MAX_COUNT {
            return Err(AppError::new(format!(
                "Como mucho {MAX_COUNT} adjuntos por conversación."
            )));
        }
        let target = state.work.join(ATTACHMENTS).join(&name);
        let failed = |error: std::io::Error| {
            AppError::new(format!("No se pudo guardar el adjunto: {error}"))
        };
        fs::create_dir_all(state.work.join(ATTACHMENTS)).map_err(failed)?;
        fs::write(&target, bytes).map_err(failed)?;
        state.attachments.insert(name.clone(), bytes.to_vec());
        Ok(name)
    }

    /// Quita un adjunto que aún no se ha enviado.
    pub fn detach(&self, name: &str) {
        let mut state = lock(&self.state);
        if state.attachments.remove(name).is_some() {
            let _ = fs::remove_file(state.work.join(ATTACHMENTS).join(name));
        }
    }

    /// Archivos que usa la propuesta y no son del documento (adjuntos, figuras que generó el
    /// agente): ruta dentro del documento y contenido.
    pub fn adopt(&self) -> Vec<(String, Vec<u8>)> {
        let state = lock(&self.state);
        adoptable(&state)
    }

    /// Envía una petición. `files`: texto actual de cada archivo del documento; `attached`:
    /// adjuntos de este mensaje (de `attach`).
    pub fn prompt(
        &self,
        text: &str,
        attached: &[String],
        files: Vec<(String, Vec<u8>)>,
    ) -> Result<()> {
        let mut state = lock(&self.state);
        if state.snapshot.state == "missing" {
            return Err(AppError::new(
                "El asistente no está instalado en este equipo.",
            ));
        }
        // Con cambios sin revisar el agente sigue sobre su copia.
        if state.snapshot.proposal.is_empty() {
            if self.terminals.is_empty() {
                refresh(&mut state, files)?;
            } else {
                // Hay programas trabajando en la carpeta: no se puede rehacer entera.
                resettle(&mut state, &[], files);
            }
        }
        state.snapshot.proposal.clear();
        let attached: Vec<&String> = attached
            .iter()
            .filter(|name| state.attachments.contains_key(*name))
            .collect();
        let text = if attached.is_empty() {
            text.to_string()
        } else {
            let names: Vec<String> = attached
                .iter()
                .map(|name| format!("{ATTACHMENTS}/{name}"))
                .collect();
            format!("{text}\n\n{NOTE}{}]", names.join(", "))
        };
        let text = text.as_str();
        let images = attached
            .iter()
            .filter(|name| {
                Path::new(name.as_str())
                    .extension()
                    .is_some_and(|ext| VISIBLE.iter().any(|known| ext.eq_ignore_ascii_case(known)))
            })
            .map(|name| format!("{ATTACHMENTS}/{name}"))
            .collect();
        if let Some(service) = &self.service {
            service
                .cmd
                .try_send(ChatCmd::Prompt {
                    text: text.to_string(),
                    agent: None,
                    images,
                })
                .map_err(|_| AppError::new("El asistente se ha detenido."))?;
        } else {
            fake_turn(&mut state, text);
            let (state, output) = (Arc::clone(&self.state), self.output.clone());
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(400));
                let mut state = lock(&state);
                fake_finish(&mut state);
                output.emit(&state.snapshot);
            });
        }
        self.output.emit(&state.snapshot);
        Ok(())
    }

    /// Claves o modelos cambiados en Opciones.
    pub fn refresh(&self) {
        if let Some(service) = &self.service {
            let _ = service.cmd.try_send(ChatCmd::RefreshProviders);
        }
    }

    pub fn abort(&self) {
        if let Some(service) = &self.service {
            let _ = service.cmd.try_send(ChatCmd::Abort);
        }
    }

    /// `reply`: `once`, `always` (el resto de la conversación) o `reject`.
    pub fn permission(&self, request_id: &str, reply: &str) {
        if let Some(service) = &self.service {
            let _ = service.cmd.try_send(ChatCmd::Permission {
                request_id: request_id.to_string(),
                reply: match reply {
                    "once" => PermissionReply::Once,
                    "always" => PermissionReply::Always,
                    _ => PermissionReply::Reject,
                },
            });
        }
        let mut state = lock(&self.state);
        state
            .snapshot
            .permissions
            .retain(|ask| ask.id != request_id);
        self.output.emit(&state.snapshot);
    }

    pub fn set_model(&self, model: &str) {
        if let (Some(service), Some((provider, model))) = (&self.service, model.split_once('/')) {
            let _ = service.cmd.try_send(ChatCmd::SetModel {
                provider: provider.into(),
                model: model.into(),
            });
        }
        let mut state = lock(&self.state);
        state.snapshot.model = Some(model.to_string());
        self.output.emit(&state.snapshot);
    }

    /// Conversación nueva: olvida la propuesta.
    pub fn new_conversation(&self) {
        if let Some(service) = &self.service {
            let _ = service.cmd.try_send(ChatCmd::NewSession);
        }
        let mut state = lock(&self.state);
        state.snapshot.messages.clear();
        state.snapshot.proposal.clear();
        state.conversation.clear_transcript();
        state.attachments.clear();
        let _ = fs::remove_dir_all(state.work.join(ATTACHMENTS));
        self.output.emit(&state.snapshot);
    }

    /// La propuesta ya se aplicó o se descartó. `files`: el documento tal como ha quedado.
    pub fn settle(&self, files: Vec<(String, Vec<u8>)>) {
        let mut state = lock(&self.state);
        let settled = std::mem::take(&mut state.snapshot.proposal);
        if self.terminals.is_empty() {
            state.base.clear();
        } else {
            resettle(&mut state, &settled, files);
        }
        self.output.emit(&state.snapshot);
    }

    /// Abre `program` sobre la copia, o devuelve lo que lleva escrito si ya estaba abierto.
    /// `restart` lo arranca otra vez si había terminado.
    pub fn terminal(
        &mut self,
        program: &str,
        size: (u16, u16),
        restart: bool,
        styles: &Path,
        files: impl FnOnce() -> Vec<(String, Vec<u8>)>,
    ) -> Result<Screen> {
        if let Some(open) = self.terminals.get(program)
            && (open.running() || !restart)
        {
            open.resize(size.0, size.1);
            return Ok(open.opened(false));
        }
        let first = self.terminals.is_empty();
        let work = {
            let mut state = lock(&self.state);
            if first && state.base.is_empty() {
                refresh(&mut state, files())?;
            }
            state.work.clone()
        };
        let terminal = Terminal::start(
            self.output.app.clone(),
            self.output.window.clone(),
            program.to_string(),
            &work,
            &work.with_file_name("assistant-mcp"),
            styles,
            size,
        )?;
        let opened = terminal.opened(true);
        self.terminals.insert(program.to_string(), terminal);
        if first {
            watch(Arc::downgrade(&self.state), self.output.clone());
        }
        Ok(opened)
    }

    pub fn running(&self, program: &str) -> Option<&Terminal> {
        self.terminals.get(program)
    }

    pub fn close_terminal(&mut self, program: &str) {
        self.terminals.remove(program);
    }

    /// Hay programas trabajando sobre la copia.
    pub fn watching(&self) -> bool {
        !self.terminals.is_empty()
    }

    /// Han cambiado los archivos del documento (nuevos, movidos o eliminados).
    pub fn update(&self, files: Vec<(String, Vec<u8>)>) {
        let mut state = lock(&self.state);
        // Con algo por revisar se pondrá al día al decidirlo.
        if state.snapshot.proposal.is_empty() {
            resettle(&mut state, &[], files);
        }
    }

    /// Al cerrar el documento: los programas trabajan en una carpeta que puede desaparecer.
    pub fn close_terminals(&mut self) {
        self.terminals.clear();
    }

    /// La persona ha cambiado un archivo del documento: la copia lo sigue.
    pub fn follow(&self, name: &str, text: &str) {
        if !self.terminals.is_empty() {
            follow(&mut lock(&self.state), name, text);
        }
    }
}

/// Mira la copia hasta que se cierre el asistente.
fn watch(state: Weak<Mutex<State>>, output: Output) {
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(WATCH);
            let Some(state) = state.upgrade() else {
                break;
            };
            let app = output.app.state::<App>();
            // Siempre en este orden: primero la aplicación y luego el asistente.
            let mut work = app.lock();
            let mut state = lock(&state);
            if let Some(session) = work.session(&output.window) {
                let (main, text) = (session.main_file(), session.source());
                if state.base.get(main).is_some_and(|base| base != text) {
                    follow(&mut state, main, text);
                }
            }
            drop(work);
            if look(&mut state) {
                output.emit(&state.snapshot);
            }
        }
    });
}

/// Propone lo que ha cambiado en la copia cuando lleva un momento quieto.
fn look(state: &mut State) -> bool {
    // El turno del agente propio ya avisa cuando acaba.
    if state.snapshot.state == "busy" {
        return false;
    }
    let changes = proposal(state);
    if changes == state.snapshot.proposal {
        state.seen = Default::default();
        return false;
    }
    if changes != state.seen.0 || state.seen.1 == 0 {
        state.seen = (changes, 1);
        return false;
    }
    state.seen.1 += 1;
    if state.seen.1 < QUIET {
        return false;
    }
    state.snapshot.proposal = changes;
    state.seen = Default::default();
    true
}

/// Pasa a la copia un archivo del documento, salvo que el agente lo haya cambiado.
fn follow(state: &mut State, name: &str, text: &str) {
    let path = state.work.join(name);
    let untouched = state
        .base
        .get(name)
        .is_some_and(|base| fs::read_to_string(&path).is_ok_and(|now| unix(&now) == unix(base)));
    if untouched && fs::write(&path, text).is_ok() {
        state.base.insert(name.to_string(), text.to_string());
    }
}

/// Pone la copia al día sin rehacerla. Lo que el agente haya escrito después de `settled` (la
/// propuesta que se acaba de decidir) se queda: será la siguiente.
fn resettle(state: &mut State, settled: &[Change], files: Vec<(String, Vec<u8>)>) {
    let as_expected = |state: &State, name: &str| {
        let Ok(now) = fs::read_to_string(state.work.join(name)) else {
            return true;
        };
        let expected = settled
            .iter()
            .find(|change| change.name == name)
            .map(|change| &change.after)
            .or_else(|| state.base.get(name));
        expected.is_none_or(|expected| unix(expected) == unix(&now))
    };
    for change in settled {
        let kept = files.iter().any(|(name, _)| *name == change.name);
        if !kept && as_expected(state, &change.name) {
            let _ = fs::remove_file(state.work.join(&change.name));
        }
    }
    // Lo que ya no es del documento y nadie ha tocado sobra también en la copia.
    for (name, print) in std::mem::take(&mut state.originals) {
        let path = state.work.join(&name);
        if files.iter().all(|(kept, _)| *kept != name)
            && fs::read(&path).is_ok_and(|bytes| fingerprint(&bytes) == print)
        {
            let _ = fs::remove_file(path);
        }
    }
    let mut base = BTreeMap::new();
    for (name, bytes) in files {
        let path = state.work.join(&name);
        if (!is_text(&name) || as_expected(state, &name))
            && fs::read(&path).ok().as_deref() != Some(&bytes)
        {
            if let Some(parent) = path.parent() {
                let _ = fs::create_dir_all(parent);
            }
            // Si falla, la diferencia se verá como una propuesta: no se pierde nada.
            let _ = fs::write(&path, &bytes);
        }
        state.originals.insert(name.clone(), fingerprint(&bytes));
        if is_text(&name)
            && let Ok(text) = String::from_utf8(bytes)
        {
            base.insert(name, text);
        }
    }
    state.base = base;
}

fn unix(text: &str) -> String {
    text.replace("\r\n", "\n")
}

impl Drop for Assistant {
    fn drop(&mut self) {
        if let Some(service) = &self.service {
            service.shutdown();
        }
    }
}

/// Copia de trabajo con el texto de ahora.
fn refresh(state: &mut State, files: Vec<(String, Vec<u8>)>) -> Result<()> {
    let failed = |error: std::io::Error| {
        AppError::new(format!(
            "No se pudo preparar la copia para el asistente: {error}"
        ))
    };
    let _ = fs::remove_dir_all(&state.work);
    fs::create_dir_all(&state.work).map_err(failed)?;
    state.base.clear();
    state.originals.clear();
    for (name, bytes) in files {
        state.originals.insert(name.clone(), fingerprint(&bytes));
        let target = state.work.join(&name);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(failed)?;
        }
        fs::write(&target, &bytes).map_err(failed)?;
        if is_text(&name)
            && let Ok(text) = String::from_utf8(bytes)
        {
            state.base.insert(name, text);
        }
    }
    // Los adjuntos de la conversación siguen a mano del agente.
    if !state.attachments.is_empty() {
        fs::create_dir_all(state.work.join(ATTACHMENTS)).map_err(failed)?;
    }
    for (name, bytes) in &state.attachments {
        fs::write(state.work.join(ATTACHMENTS).join(name), bytes).map_err(failed)?;
    }
    Ok(())
}

/// Nombre seguro y libre para un adjunto; el mismo si ya está con el mismo contenido.
fn unique_name(known: &BTreeMap<String, Vec<u8>>, name: &str, bytes: &[u8]) -> String {
    let path = Path::new(name);
    // Sin tildes ni espacios: pdfLaTeX no siempre acepta otros nombres de imagen.
    let stem = safe_name(&path.file_stem().unwrap_or_default().to_string_lossy());
    let extension = safe_name(&path.extension().unwrap_or_default().to_string_lossy());
    let stem = if stem.is_empty() {
        "adjunto".into()
    } else {
        stem
    };
    (1..)
        .map(|n| {
            let stem = if n == 1 {
                stem.clone()
            } else {
                format!("{stem}-{n}")
            };
            if extension.is_empty() {
                stem
            } else {
                format!("{stem}.{extension}")
            }
        })
        .find(|candidate| known.get(candidate).is_none_or(|old| old == bytes))
        .unwrap_or_default()
}

/// Separa del texto de un mensaje la nota de adjuntos: texto y nombres.
fn split_note(text: &str) -> (String, Vec<String>) {
    match text.rsplit_once(&format!("\n\n{NOTE}")) {
        Some((text, names)) => (
            text.to_string(),
            names
                .trim_end_matches(']')
                .split(", ")
                .map(|name| {
                    name.trim_start_matches(&format!("{ATTACHMENTS}/"))
                        .to_string()
                })
                .filter(|name| !name.is_empty())
                .collect(),
        ),
        None => (text.to_string(), Vec::new()),
    }
}

fn is_text(name: &str) -> bool {
    Path::new(name)
        .extension()
        .is_some_and(|ext| TEXT.iter().any(|known| ext.eq_ignore_ascii_case(known)))
}

fn fingerprint(bytes: &[u8]) -> u64 {
    let mut hasher = DefaultHasher::new();
    bytes.hash(&mut hasher);
    hasher.finish()
}

/// Archivos de `dir` (recursivo), con ruta relativa a `root` y `/`.
fn files_in(root: &Path, dir: &Path, out: &mut Vec<String>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            // Lo que guardan ahí otros agentes (`.claude`, `.git`) no es del documento.
            if entry.file_name().to_string_lossy().starts_with('.') {
                continue;
            }
            files_in(root, &path, out);
        } else if let Ok(relative) = path.strip_prefix(root) {
            out.push(relative.to_string_lossy().replace('\\', "/"));
        }
    }
}

/// Archivos que no son de texto, nuevos o distintos en la copia, a los que se refiere la
/// propuesta (con extensión, o sin ella como hace `\\includegraphics{figuras/a}`).
fn adoptable(state: &State) -> Vec<(String, Vec<u8>)> {
    let mut names = Vec::new();
    files_in(&state.work, &state.work, &mut names);
    names
        .into_iter()
        .filter(|name| !is_text(name))
        .filter_map(|name| {
            let bytes = fs::read(state.work.join(&name)).ok()?;
            if state.originals.get(&name) == Some(&fingerprint(&bytes)) {
                return None;
            }
            let stem = name
                .rsplit_once('.')
                .map_or(name.as_str(), |(stem, _)| stem)
                .to_string();
            let used = state.snapshot.proposal.iter().any(|change| {
                change.after.contains(&name)
                    || [format!("{stem}}}"), format!("{stem},"), format!("{stem}]")]
                        .iter()
                        .any(|form| change.after.contains(form))
            });
            used.then_some((name, bytes))
        })
        .collect()
}

/// Archivos de texto de la copia que el agente cambió o creó.
fn proposal(state: &State) -> Vec<Change> {
    let mut changes = Vec::new();
    for (name, before) in &state.base {
        let after = fs::read_to_string(state.work.join(name))
            .unwrap_or_default()
            .replace("\r\n", "\n");
        if after != before.replace("\r\n", "\n") {
            changes.push(Change {
                name: name.clone(),
                before: before.clone(),
                after,
            });
        }
    }
    // Archivos nuevos de texto (p. ej. una bibliografía o una tabla generada); los adjuntos no.
    let mut names = Vec::new();
    files_in(&state.work, &state.work, &mut names);
    names.sort();
    for name in names {
        if is_text(&name)
            && !state.base.contains_key(&name)
            && !name.starts_with(&format!("{ATTACHMENTS}/"))
            && let Ok(after) = fs::read_to_string(state.work.join(&name))
        {
            changes.push(Change {
                name,
                before: String::new(),
                after,
            });
        }
    }
    changes
}

/// Aplica un evento del servicio. Devuelve un permiso que se puede conceder solo.
fn handle(state: &mut State, event: ChatEvent) -> Option<(String, PermissionReply)> {
    match event {
        ChatEvent::Server(server) => {
            state.snapshot.state = match server {
                ServerState::Ready { .. } => "ready",
                ServerState::Error(message) => {
                    state.snapshot.error = Some(message);
                    "error"
                }
                _ => "starting",
            }
            .into();
        }
        ChatEvent::Ready { model, .. } => {
            state.snapshot.state = "ready".into();
            state.snapshot.error = None;
            if let Some(model) = model {
                state.snapshot.model = Some(format!("{}/{}", model.provider_id, model.model_id));
            }
        }
        ChatEvent::Providers(catalog) => state.snapshot.models = choices(&catalog),
        ChatEvent::SelectionChanged {
            model: Some(model), ..
        } => {
            state.snapshot.model = Some(format!("{}/{}", model.provider_id, model.model_id));
        }
        ChatEvent::SessionActivated { session } => {
            state.conversation.set_active_session(Some(&session));
        }
        ChatEvent::SessionCleared => state.conversation.set_active_session(None),
        ChatEvent::History { session_id, events } => {
            state.conversation.apply_history(&session_id, &events);
        }
        ChatEvent::Stream(event) => {
            let finished = matches!(*event, SpikeEvent::SessionIdle { .. });
            let asked = match &*event {
                SpikeEvent::PermissionAsked {
                    request_id,
                    permission,
                    filepath,
                    ..
                } => Some((request_id.clone(), permission.clone(), filepath.clone())),
                _ => None,
            };
            state.conversation.apply_stream(&event);
            if finished {
                state.snapshot.proposal = proposal(state);
            }
            // Editar la copia es seguro: los cambios se revisan después.
            if let Some((request_id, permission, filepath)) = asked
                && permission.eq_ignore_ascii_case("edit")
                && filepath.is_some_and(|path| inside(Path::new(&path), &state.work))
            {
                state.snapshot.state = busy(state);
                state.snapshot.messages = lines(&state.conversation);
                return Some((request_id, PermissionReply::Always));
            }
        }
        ChatEvent::Error { message, .. } => state.snapshot.error = Some(message),
        ChatEvent::Stopped => state.snapshot.state = "error".into(),
        _ => {}
    }
    if state.snapshot.state == "ready" || state.snapshot.state == "busy" {
        state.snapshot.state = busy(state);
    }
    state.snapshot.messages = lines(&state.conversation);
    state.snapshot.permissions = state
        .conversation
        .pending_permissions()
        .map(|entry| Ask {
            id: entry.request_id.clone(),
            permission: entry.permission.clone(),
            file: entry.file(),
            detail: entry.diff.clone(),
        })
        .collect();
    None
}

fn busy(state: &State) -> String {
    if state.conversation.streaming() {
        "busy"
    } else {
        "ready"
    }
    .into()
}

fn inside(path: &Path, root: &Path) -> bool {
    let canonical = |path: &Path| fs::canonicalize(path).ok();
    path.starts_with(root)
        || matches!((canonical(path), canonical(root)), (Some(path), Some(root)) if path.starts_with(&root))
}

fn choices(catalog: &ProviderCatalog) -> Vec<Choice> {
    let mut list = Vec::new();
    for provider in &catalog.providers {
        let label = provider.name.clone().unwrap_or_else(|| provider.id.clone());
        for (id, info) in &provider.models {
            let name = info
                .get("name")
                .and_then(|name| name.as_str())
                .unwrap_or(id);
            list.push(Choice {
                id: format!("{}/{id}", provider.id),
                name: format!("{name} · {label}"),
            });
        }
    }
    list
}

fn lines(conversation: &Conversation) -> Vec<Line> {
    conversation
        .messages
        .iter()
        .map(|message| {
            let mut text = String::new();
            let mut tools = Vec::new();
            for part in &message.parts {
                match part {
                    Part::Text { text: part, .. } => text.push_str(part),
                    Part::Tool(call) => tools.push(match call.state {
                        SpikeToolState::Pending | SpikeToolState::Running => {
                            format!("{}…", tool_doing(&call.name))
                        }
                        SpikeToolState::Error => {
                            format!("No ha podido {}", tool_doing(&call.name).to_lowercase())
                        }
                        SpikeToolState::Completed => tool_label(&call.name, &call.summary),
                    }),
                    _ => {}
                }
            }
            let user = message.role == Role::User;
            let (text, attachments) = if user {
                split_note(&text)
            } else {
                (text, Vec::new())
            };
            Line {
                user,
                text,
                attachments,
                tools,
                error: message.error.clone(),
            }
        })
        .collect()
}

/// Lo que hizo una herramienta, en palabras.
fn tool_label(name: &str, summary: &str) -> String {
    let summary = summary.trim();
    let what = match name {
        "list" => return "Ha mirado los archivos".into(),
        "read" => "Ha leído",
        "search" => "Ha buscado",
        "edit" | "write" => "Ha cambiado",
        "compile" => return "Ha compilado el documento".into(),
        "view_page" => return "Ha mirado cómo queda la página".into(),
        "check_page" => return "Ha comprobado qué se puede editar".into(),
        "view_pdf" => "Ha mirado",
        "python" => return "Ha ejecutado un script de Python".into(),
        "log" => return "Ha leído el registro de la compilación".into(),
        "kpsewhich" => "Ha buscado el paquete",
        "tlmgr_install" => "Ha instalado el paquete",
        "skill" => return "Ha consultado una guía de LaTeX".into(),
        _ => {
            return if summary.is_empty() {
                name.into()
            } else {
                summary.into()
            };
        }
    };
    if summary.is_empty() || summary == "." {
        what.into()
    } else {
        format!("{what} {summary}")
    }
}

/// Lo que está haciendo (o intentó) una herramienta.
fn tool_doing(name: &str) -> String {
    match name {
        "list" => "Mirar los archivos",
        "read" => "Leer",
        "search" => "Buscar",
        "edit" | "write" => "Cambiar el documento",
        "compile" => "Compilar el documento",
        "view_page" => "Mirar cómo queda la página",
        "check_page" => "Comprobar qué se puede editar",
        "view_pdf" => "Mirar el PDF",
        "python" => "Ejecutar un script de Python",
        "log" => "Leer el registro de la compilación",
        "kpsewhich" => "Buscar el paquete",
        "tlmgr_install" => "Instalar el paquete",
        "skill" => "Consultar una guía de LaTeX",
        other => other,
    }
    .into()
}

fn fake_turn(state: &mut State, text: &str) {
    state.snapshot.state = "busy".into();
    let (text, attachments) = split_note(text);
    state.snapshot.messages.push(Line {
        user: true,
        text,
        attachments,
        tools: Vec::new(),
        error: None,
    });
}

fn fake_finish(state: &mut State) {
    let main = state
        .base
        .keys()
        .find(|name| name.ends_with(".tex"))
        .cloned();
    // Con una imagen adjunta, la coloca al final (y carga `graphicx` si hace falta).
    let image = state
        .attachments
        .keys()
        .find(|name| name.ends_with(".png") || name.ends_with(".jpg"))
        .cloned();
    let received: Vec<String> = state.attachments.keys().cloned().collect();
    if let Some(main) = main
        && let Ok(text) = fs::read_to_string(state.work.join(&main))
    {
        // «Propón:» y un documento entero: eso es lo que propone.
        let given = state
            .snapshot
            .messages
            .iter()
            .rfind(|line| line.user)
            .and_then(|line| line.text.strip_prefix("Propón:\n"))
            .map(str::to_string);
        let next = match &image {
            _ if given.is_some() => given.unwrap_or_default(),
            Some(image) => {
                let text = if text.contains("{graphicx}") {
                    text
                } else {
                    text.replacen(
                        "\\begin{document}",
                        "\\usepackage{graphicx}\n\\begin{document}",
                        1,
                    )
                };
                text.replacen(
                    "\\end{document}",
                    &format!(
                        "\\includegraphics[width=0.5\\linewidth]{{{ATTACHMENTS}/{image}}}\n\n\\end{{document}}"
                    ),
                    1,
                )
            }
            None => text.replacen(
                "\\end{document}",
                "Párrafo propuesto por el asistente.\n\\end{document}",
                1,
            ),
        };
        let _ = fs::write(state.work.join(&main), next);
    }
    let reply = if received.is_empty() {
        "He añadido un párrafo al final.".to_string()
    } else {
        format!("He recibido: {}.", received.join(", "))
    };
    state.snapshot.messages.push(Line {
        user: false,
        text: reply,
        attachments: Vec::new(),
        tools: vec!["Editar main.tex".into()],
        error: None,
    });
    state.snapshot.state = "ready".into();
    state.snapshot.proposal = proposal(state);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn la_propuesta_son_los_archivos_que_el_agente_cambio_en_la_copia() {
        let work = env::temp_dir().join(format!("openleaf-asistente-{}", std::process::id()));
        let mut state = State {
            snapshot: Snapshot::default(),
            conversation: Conversation::default(),
            base: BTreeMap::new(),
            work: work.clone(),
            attachments: BTreeMap::new(),
            originals: BTreeMap::new(),
            seen: Default::default(),
        };
        refresh(
            &mut state,
            vec![
                ("main.tex".into(), b"Hola\r\n".to_vec()),
                ("figuras/a.png".into(), vec![0, 1, 2]),
            ],
        )
        .unwrap();
        assert!(proposal(&state).is_empty(), "sin cambios no hay propuesta");
        fs::write(work.join("main.tex"), "Hola mundo\n").unwrap();
        fs::write(work.join("referencias.bib"), "@book{a}\n").unwrap();
        let changes = proposal(&state);
        assert_eq!(changes.len(), 2);
        assert_eq!(changes[0].name, "main.tex");
        assert_eq!(changes[0].after, "Hola mundo\n");
        assert_eq!(changes[1].name, "referencias.bib");
        assert!(changes[1].before.is_empty());

        // Una figura que generó el agente y usa la propuesta pasa al documento; la que ya
        // estaba igual, o una que nadie usa, no.
        fs::create_dir_all(work.join("figuras")).unwrap();
        fs::write(work.join("figuras/grafica.pdf"), b"%PDF").unwrap();
        fs::write(work.join("figuras/sobra.png"), b"x").unwrap();
        fs::write(
            work.join("main.tex"),
            "\\includegraphics{figuras/grafica}\n\\includegraphics{figuras/a.png}\n",
        )
        .unwrap();
        state.snapshot.proposal = proposal(&state);
        let adopted: Vec<String> = adoptable(&state)
            .into_iter()
            .map(|(name, _)| name)
            .collect();
        assert_eq!(adopted, ["figuras/grafica.pdf"]);
        let _ = fs::remove_dir_all(work);
    }

    #[test]
    fn la_copia_sigue_al_documento_mientras_trabaja_otro_agente() {
        let work = env::temp_dir().join(format!("openleaf-terminal-{}", std::process::id()));
        let mut state = State {
            snapshot: Snapshot::default(),
            conversation: Conversation::default(),
            base: BTreeMap::new(),
            work: work.clone(),
            attachments: BTreeMap::new(),
            originals: BTreeMap::new(),
            seen: Default::default(),
        };
        let file = |text: &str| vec![("main.tex".to_string(), text.as_bytes().to_vec())];
        let main = || fs::read_to_string(work.join("main.tex")).unwrap();
        refresh(&mut state, file("uno\r\n")).unwrap();

        // La persona escribe y no hay nada pendiente: la copia se pone al día.
        follow(&mut state, "main.tex", "dos\r\n");
        assert_eq!(main(), "dos\r\n");
        assert!(!look(&mut state));

        // El agente escribe: se propone cuando lleva un rato quieto, y entonces no se pisa.
        fs::write(work.join("main.tex"), "dos\ntres\n").unwrap();
        fs::write(work.join("nuevo.bib"), "@book{a}").unwrap();
        assert!(!look(&mut state) && !look(&mut state) && look(&mut state));
        assert_eq!(state.snapshot.proposal.len(), 2);
        follow(&mut state, "main.tex", "de la persona");
        assert_eq!(main(), "dos\ntres\n");

        // Se descarta: la copia vuelve al documento y lo nuevo desaparece.
        let settled = std::mem::take(&mut state.snapshot.proposal);
        resettle(&mut state, &settled, file("dos\r\n"));
        assert_eq!(main(), "dos\r\n");
        assert!(!work.join("nuevo.bib").exists());
        assert!(proposal(&state).is_empty());

        // Se acepta, pero el agente ya había seguido: lo último queda para la siguiente.
        fs::write(work.join("main.tex"), "cuatro").unwrap();
        let settled = proposal(&state);
        fs::write(work.join("main.tex"), "cuatro y cinco").unwrap();
        resettle(&mut state, &settled, file("cuatro"));
        let next = proposal(&state);
        assert_eq!(
            (next[0].before.as_str(), next[0].after.as_str()),
            ("cuatro", "cuatro y cinco")
        );
        let _ = fs::remove_dir_all(work);
    }

    #[test]
    fn las_herramientas_se_cuentan_en_palabras() {
        assert_eq!(tool_label("list", "."), "Ha mirado los archivos");
        assert_eq!(tool_label("read", "main.tex"), "Ha leído main.tex");
        assert_eq!(tool_label("python", ""), "Ha ejecutado un script de Python");
        assert_eq!(tool_doing("python"), "Ejecutar un script de Python");
    }

    #[test]
    fn los_adjuntos_tienen_nombres_seguros_y_no_se_pisan() {
        let mut known = BTreeMap::new();
        assert_eq!(
            unique_name(&known, "Foto del gráfico.PNG", b"a"),
            "foto-del-grafico.png"
        );
        assert_eq!(unique_name(&known, "../../secreto", b"a"), "secreto");
        known.insert("datos.csv".to_string(), b"1".to_vec());
        assert_eq!(
            unique_name(&known, "datos.csv", b"1"),
            "datos.csv",
            "mismo contenido"
        );
        assert_eq!(unique_name(&known, "datos.csv", b"2"), "datos-2.csv");
    }

    #[test]
    fn la_nota_de_adjuntos_no_se_ve_en_la_conversacion() {
        let text = format!("Pon la foto.\n\n{NOTE}adjuntos/a.png, adjuntos/b.csv]");
        let (shown, names) = split_note(&text);
        assert_eq!(shown, "Pon la foto.");
        assert_eq!(names, ["a.png", "b.csv"]);
        assert_eq!(split_note("Hola").1, Vec::<String>::new());
    }
}
