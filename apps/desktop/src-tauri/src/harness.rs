//! Otros agentes en el panel del asistente: Claude Code, Codex, OpenCode o un terminal.
//!
//! Corren en un seudoterminal sobre la **misma copia** del documento que usa el agente propio:
//! lo que cambien se revisa igual en la página (ver `assistant.rs`). Las herramientas de
//! OpenLeaf les llegan por MCP, solo en esa sesión: no se toca su configuración.
//!
//! `openleaf-desktop --mcp <carpeta>` es ese servidor. Prepara el entorno (LaTeX, guías,
//! análisis de la página) y deja la entrada y la salida al agente de Python, así que sirve
//! para cualquier programa que hable MCP.

use std::collections::VecDeque;
use std::env;
use std::ffi::OsString;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex, PoisonError};

use portable_pty::{CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Emitter, EventTarget};

use crate::session::{AppError, Result};
use crate::{assistant, inspect, preview};

/// Salida que se guarda para volver a pintar el terminal al reabrir el panel.
const KEPT: usize = 256 * 1024;
/// Herramientas que no cambian nada fuera de la copia: no hace falta aprobarlas.
const SAFE: [&str; 7] = [
    "check_page",
    "compile",
    "kpsewhich",
    "log",
    "skill",
    "view_page",
    "view_pdf",
];

#[derive(Debug, Clone, Serialize)]
pub struct Program {
    pub id: &'static str,
    pub name: &'static str,
    pub installed: bool,
}

const AGENTS: [(&str, &str); 3] = [
    ("claude", "Claude Code"),
    ("codex", "Codex"),
    ("opencode", "OpenCode"),
];
const SHELL: &str = "shell";

pub fn programs() -> Vec<Program> {
    AGENTS
        .into_iter()
        .map(|(id, name)| Program {
            id,
            name,
            installed: find(id).is_some(),
        })
        .chain([Program {
            id: SHELL,
            name: "Terminal",
            installed: true,
        }])
        .collect()
}

/// Ejecutable en el `PATH`. npm deja también un guion sin extensión, que Windows no ejecuta.
fn find(name: &str) -> Option<PathBuf> {
    let extensions: &[&str] = if cfg!(windows) {
        &[".exe", ".cmd", ".bat"]
    } else {
        &[""]
    };
    env::split_paths(&env::var_os("PATH")?).find_map(|dir| {
        extensions
            .iter()
            .map(|extension| dir.join(format!("{name}{extension}")))
            .find(|path| path.is_file())
    })
}

/// Cómo se abre un programa.
struct Launch {
    path: PathBuf,
    arguments: Vec<OsString>,
    variables: Vec<(String, String)>,
}

/// Orden que abre `program` en `folder` con las herramientas de OpenLeaf. `exe` es esta
/// aplicación; `settings`, una carpeta para el archivo que necesita Claude Code.
fn launch(program: &str, folder: &Path, exe: &Path, settings: &Path) -> Result<Launch> {
    let failed = |error: std::io::Error| AppError::new(format!("No se pudo abrir: {error}"));
    if program == SHELL {
        let shell = find("pwsh")
            .or_else(|| find("powershell"))
            .or_else(|| {
                env::var_os("COMSPEC")
                    .or(env::var_os("SHELL"))
                    .map(Into::into)
            })
            .ok_or_else(|| AppError::new("No se ha encontrado ningún terminal."))?;
        let quiet = shell
            .file_stem()
            .is_some_and(|stem| stem == "pwsh" || stem == "powershell");
        let arguments = if quiet {
            vec!["-NoLogo".into()]
        } else {
            vec![]
        };
        return Ok(Launch {
            path: shell,
            arguments,
            variables: Vec::new(),
        });
    }
    let Some((id, name)) = AGENTS.into_iter().find(|(id, _)| *id == program) else {
        return Err(AppError::new("Programa desconocido."));
    };
    let path = find(id)
        .ok_or_else(|| AppError::new(format!("{name} no está instalado en este equipo.")))?;
    let (exe, folder) = (exe.display().to_string(), folder.display().to_string());
    let mut variables = Vec::new();
    let arguments: Vec<OsString> =
        match id {
            "claude" => {
                let file = settings.join("claude-mcp.json");
                let servers = json!({ "mcpServers": { "openleaf": {
                    "type": "stdio", "command": exe, "args": ["--mcp", folder],
                }}});
                std::fs::create_dir_all(settings).map_err(failed)?;
                std::fs::write(&file, servers.to_string()).map_err(failed)?;
                let allowed = SAFE.map(|tool| format!("mcp__openleaf__{tool}")).join(",");
                vec![
                    "--mcp-config".into(),
                    file.into(),
                    "--allowedTools".into(),
                    allowed.into(),
                ]
            }
            "codex" => {
                // Comillas simples de TOML: ni las barras de Windows ni `cmd` las estropean.
                let mut options = vec![
                    format!("mcp_servers.openleaf.command='''{exe}'''"),
                    format!("mcp_servers.openleaf.args=['''--mcp''','''{folder}''']"),
                    "mcp_servers.openleaf.startup_timeout_sec=60".into(),
                    // Instalar un paquete de LaTeX puede tardar minutos.
                    "mcp_servers.openleaf.tool_timeout_sec=600".into(),
                ];
                options.extend(SAFE.map(|tool| {
                    format!("mcp_servers.openleaf.tools.{tool}.approval_mode='approve'")
                }));
                options
                    .into_iter()
                    .flat_map(|option| ["-c".into(), option.into()])
                    .collect()
            }
            _ => {
                let config = json!({ "mcp": { "openleaf": {
                    "type": "local", "command": [exe, "--mcp", folder], "enabled": true,
                }}});
                variables.push(("OPENCODE_CONFIG_CONTENT".into(), config.to_string()));
                // Sin esto se conecta a un servicio de fondo que no recibe esta configuración.
                vec!["--standalone".into()]
            }
        };
    Ok(Launch {
        path,
        arguments,
        variables,
    })
}

struct Output {
    kept: VecDeque<u8>,
    /// Bytes que ha escrito el programa desde que empezó.
    total: u64,
    running: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Chunk<'a> {
    program: &'a str,
    /// Posición del primer byte: la página descarta lo que ya pintó al abrirse.
    at: u64,
    bytes: &'a [u8],
    running: bool,
}

/// Lo que la página pinta al abrir (o reabrir) un terminal.
#[derive(Serialize)]
pub struct Screen {
    /// Acaba de arrancar. Si no, la salida es repetida y no hay que contestar a sus preguntas.
    pub fresh: bool,
    pub running: bool,
    pub end: u64,
    pub bytes: Vec<u8>,
}

pub struct Terminal {
    /// Solo falta mientras se cierra.
    master: Option<Box<dyn MasterPty + Send>>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    output: Arc<Mutex<Output>>,
}

impl Terminal {
    pub fn start(
        app: AppHandle,
        window: String,
        program: String,
        folder: &Path,
        settings: &Path,
        styles: &Path,
        (columns, rows): (u16, u16),
    ) -> Result<Self> {
        let failed = |error: &dyn std::fmt::Display| {
            AppError::new(format!("No se pudo abrir el terminal: {error}"))
        };
        let exe = env::current_exe().map_err(|error| failed(&error))?;
        let Launch {
            path,
            arguments,
            variables,
        } = launch(&program, folder, &exe, settings)?;
        let script = path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat"));
        let mut command = if script {
            // `call` evita que `cmd` se coma las comillas de la ruta.
            let mut command = CommandBuilder::new("cmd.exe");
            command.args(["/D", "/C", "call"]);
            command.arg(&path);
            command
        } else {
            CommandBuilder::new(&path)
        };
        command.args(arguments);
        command.cwd(folder);
        command.env("TERM", "xterm-256color");
        command.env("COLORTERM", "truecolor");
        command.env("PATH", tex_path());
        for (name, value) in preview::tex_inputs(styles).into_iter().chain(variables) {
            command.env(name, value);
        }

        let pair = native_pty_system()
            .openpty(size(columns, rows))
            .map_err(|error| failed(&error))?;
        let mut child = pair
            .slave
            .spawn_command(command)
            .map_err(|error| failed(&error))?;
        drop(pair.slave);
        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|error| failed(&error))?;
        let writer = pair.master.take_writer().map_err(|error| failed(&error))?;
        let output = Arc::new(Mutex::new(Output {
            kept: VecDeque::new(),
            total: 0,
            running: true,
        }));

        let send = {
            let output = Arc::clone(&output);
            move |bytes: &[u8], running: bool| {
                let mut output = output.lock().unwrap_or_else(PoisonError::into_inner);
                let at = output.total;
                output.total += bytes.len() as u64;
                output.running &= running;
                output.kept.extend(bytes);
                let extra = output.kept.len().saturating_sub(KEPT);
                output.kept.drain(..extra);
                let chunk = Chunk {
                    program: &program,
                    at,
                    bytes,
                    running: output.running,
                };
                // Solo falla si la ventana ya se cerró.
                let _ = app.emit_to(EventTarget::webview_window(&window), "terminal", chunk);
            }
        };
        let ended = send.clone();
        std::thread::spawn(move || {
            let mut buffer = [0; 16 * 1024];
            while let Ok(count @ 1..) = reader.read(&mut buffer) {
                send(&buffer[..count], true);
            }
        });
        // En Windows la lectura no acaba al salir el programa: hay que esperarlo aparte.
        std::thread::spawn(move || {
            let _ = child.wait();
            ended(&[], false);
        });
        Ok(Self {
            master: Some(pair.master),
            writer: Arc::new(Mutex::new(writer)),
            output,
        })
    }

    pub fn running(&self) -> bool {
        self.lock().running
    }

    pub fn opened(&self, fresh: bool) -> Screen {
        let output = self.lock();
        Screen {
            fresh,
            running: output.running,
            end: output.total,
            bytes: output.kept.iter().copied().collect(),
        }
    }

    /// Para escribir sin retener nada más: con el programa ocupado puede esperar.
    pub fn writer(&self) -> Arc<Mutex<Box<dyn Write + Send>>> {
        Arc::clone(&self.writer)
    }

    pub fn resize(&self, columns: u16, rows: u16) {
        if let Some(master) = &self.master {
            let _ = master.resize(size(columns, rows));
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Output> {
        self.output.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Drop for Terminal {
    /// Cerrar la consola termina el programa y los que haya abierto. Puede tardar, y esto corre
    /// en el hilo de la ventana.
    fn drop(&mut self) {
        let master = self.master.take();
        std::thread::spawn(move || drop(master));
    }
}

fn size(columns: u16, rows: u16) -> PtySize {
    PtySize {
        cols: columns.max(20),
        rows: rows.max(4),
        ..PtySize::default()
    }
}

/// `PATH` con el LaTeX de la vista previa delante.
fn tex_path() -> OsString {
    let path = env::var_os("PATH").unwrap_or_default();
    let list = preview::tex_bin()
        .into_iter()
        .chain(env::split_paths(&path));
    env::join_paths(list).unwrap_or(path)
}

/// `--mcp <carpeta>`: sirve las herramientas por la entrada y la salida. Devuelve el código.
pub fn serve(folder: &Path, styles: &Path) -> i32 {
    let Some((root, python, python_path)) = assistant::agent_root() else {
        eprintln!("No se ha encontrado el agente de OpenLeaf.");
        return 1;
    };
    let mut command = Command::new(python);
    command
        .args(["-P", "-s", "-m", "lsx_agent", "--mcp"])
        .arg(folder)
        .arg("--data-dir")
        .arg(root.agent_data_dir())
        .arg("--skills")
        .arg(root.path().join("assets").join("skills"))
        .env("PYTHONUTF8", "1")
        .env("PYTHONNOUSERSITE", "1")
        .env("PYTHONDONTWRITEBYTECODE", "1")
        .env("PATH", tex_path())
        .envs(preview::tex_inputs(styles));
    if let Ok(path) = env::join_paths(python_path) {
        command.env("PYTHONPATH", path);
    }
    if let Ok(exe) = env::current_exe() {
        command.env(inspect::VARIABLE, exe);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    match command.status() {
        Ok(status) => status.code().unwrap_or(1),
        Err(error) => {
            eprintln!("No se pudo arrancar el agente: {error}");
            1
        }
    }
}
