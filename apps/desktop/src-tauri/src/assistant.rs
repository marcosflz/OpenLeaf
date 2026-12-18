//! Asistente de IA del documento (F5).
//!
//! El agente LaTeX de OpenLeaf (`lsx_chat::service`) trabaja sobre una **copia** del documento:
//! nunca escribe en él. Al acabar cada turno, lo que haya cambiado en la copia se ofrece en la
//! página como propuesta; la persona la acepta (entra en el historial de deshacer) o la descarta.
//!
//! Los adjuntos de la persona se copian en `adjuntos/` dentro de esa copia y el mensaje los
//! nombra: el agente lee los de texto y puede usar las imágenes en el documento. Si la propuesta
//! aceptada los usa, pasan a ser archivos del documento (`adopt`).

use std::collections::BTreeMap;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use lsx_chat::conversation::{Conversation, Part, Role};
use lsx_chat::events::SpikeEvent;
use lsx_chat::protocol::{PermissionReply, ProviderCatalog};
use lsx_chat::service::{ChatCmd, ChatConfig, ChatEvent, ChatService, spawn};
use lsx_chat::sidecar::ServerState;
use lsx_core::config::Settings;
use lsx_core::root::PortableRoot;
use serde::Serialize;
use tauri::{AppHandle, Emitter, EventTarget};

use crate::session::{AppError, Result, safe_name};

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
const NOTE: &str = "[Adjuntos en la carpeta del documento (las imágenes van también con este \
    mensaje; en el documento se incluyen con \\includegraphics): ";
/// Imágenes que el modelo puede ver.
const IMAGES: [&str; 5] = ["png", "jpg", "jpeg", "gif", "webp"];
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
}

/// Asistente de una ventana.
pub struct Assistant {
    service: Option<ChatService>,
    state: Arc<Mutex<State>>,
    output: Output,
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
    pub fn start(app: AppHandle, window: String, work: PathBuf, name: &str) -> Self {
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
        }));
        if fake() {
            lock(&state).snapshot.state = "ready".into();
            return Self {
                service: None,
                state,
                output,
            };
        }
        let Some((root, python, python_path)) = agent_root() else {
            lock(&state).snapshot.state = "missing".into();
            return Self {
                service: None,
                state,
                output,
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
            path_prepend: vec![root.tex_dir().join("bin").join("windows")],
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

    /// Adjuntos que usa la propuesta: ruta dentro del documento y contenido.
    pub fn adopt(&self) -> Vec<(String, Vec<u8>)> {
        let state = lock(&self.state);
        state
            .attachments
            .iter()
            .filter(|(name, _)| {
                let stem = Path::new(name.as_str())
                    .file_stem()
                    .map_or(String::new(), |stem| stem.to_string_lossy().into_owned());
                state.snapshot.proposal.iter().any(|change| {
                    change.after.contains(&format!("{ATTACHMENTS}/{name}"))
                        || change.after.contains(&format!("{ATTACHMENTS}/{stem}}}"))
                })
            })
            .map(|(name, bytes)| (format!("{ATTACHMENTS}/{name}"), bytes.clone()))
            .collect()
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
            refresh(&mut state, files)?;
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
                    .is_some_and(|ext| IMAGES.iter().any(|known| ext.eq_ignore_ascii_case(known)))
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

    pub fn permission(&self, request_id: &str, allow: bool) {
        if let Some(service) = &self.service {
            let _ = service.cmd.try_send(ChatCmd::Permission {
                request_id: request_id.to_string(),
                reply: if allow {
                    PermissionReply::Once
                } else {
                    PermissionReply::Reject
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

    /// La propuesta ya se aplicó o se descartó.
    pub fn settle(&self) {
        let mut state = lock(&self.state);
        state.snapshot.proposal.clear();
        state.base.clear();
        self.output.emit(&state.snapshot);
    }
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
    for (name, bytes) in files {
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
    // Archivos nuevos de texto en la raíz de la copia (p. ej. una bibliografía).
    if let Ok(entries) = fs::read_dir(&state.work) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if is_text(&name)
                && !state.base.contains_key(&name)
                && let Ok(after) = fs::read_to_string(entry.path())
            {
                changes.push(Change {
                    name,
                    before: String::new(),
                    after,
                });
            }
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
                    Part::Tool(call) => tools.push(if call.summary.is_empty() {
                        call.name.clone()
                    } else {
                        call.summary.clone()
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
        let next = match &image {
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
        let _ = fs::remove_dir_all(work);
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
