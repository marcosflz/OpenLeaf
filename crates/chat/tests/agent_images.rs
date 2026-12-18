//! Las imágenes adjuntas llegan al modelo: el proceso Python real contra un servidor local
//! compatible con OpenAI que guarda lo que recibe. Sin red ni claves. Necesita
//! `cd python && uv sync`; si no existe `python/.venv`, el test se salta. Con
//! `LSX_AGENT_DIR=<carpeta agent>` prueba el agente empaquetado (`make agent`).

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use lsx_chat::service::{ChatCmd, ChatConfig, ChatEvent, spawn};
use lsx_chat::sidecar::ServerState;
use tokio::time::timeout;

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(2)
        .expect("raíz del repo")
        .to_path_buf()
}

fn dev_python() -> Option<PathBuf> {
    let venv = repo_root().join("python").join(".venv");
    [
        venv.join("Scripts").join("python.exe"),
        venv.join("bin").join("python"),
    ]
    .into_iter()
    .find(|path| path.is_file())
}

/// Servidor OpenAI mínimo: lista un modelo y contesta cada chat con «Veo la imagen.».
/// Devuelve su puerto y los cuerpos de las peticiones de chat.
fn fake_provider() -> (u16, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("puerto local");
    let port = listener.local_addr().expect("dirección").port();
    let bodies = Arc::new(Mutex::new(Vec::new()));
    let seen = Arc::clone(&bodies);
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let mut reader = BufReader::new(stream);
            let mut first = String::new();
            if reader.read_line(&mut first).is_err() {
                continue;
            }
            let mut length = 0usize;
            loop {
                let mut header = String::new();
                if reader.read_line(&mut header).is_err() || header.trim().is_empty() {
                    break;
                }
                if let Some((name, value)) = header.split_once(':')
                    && name.eq_ignore_ascii_case("content-length")
                {
                    length = value.trim().parse().unwrap_or(0);
                }
            }
            let mut body = vec![0; length];
            let _ = reader.read_exact(&mut body);
            let mut stream = reader.into_inner();
            let reply = if first.contains("/models") {
                let json = r#"{"object":"list","data":[{"id":"vision","object":"model"}]}"#;
                format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{json}",
                    json.len()
                )
            } else {
                seen.lock()
                    .unwrap()
                    .push(String::from_utf8_lossy(&body).into_owned());
                let chunk = |delta: &str, finish: &str| {
                    format!(
                        "data: {{\"id\":\"c\",\"object\":\"chat.completion.chunk\",\"model\":\"vision\",\"choices\":[{{\"index\":0,\"delta\":{delta},\"finish_reason\":{finish}}}]}}\n\n"
                    )
                };
                let events = [
                    chunk(r#"{"role":"assistant","content":"Veo la imagen."}"#, "null"),
                    chunk("{}", "\"stop\""),
                    "data: [DONE]\n\n".to_string(),
                ]
                .concat();
                format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{events}",
                    events.len()
                )
            };
            let _ = stream.write_all(reply.as_bytes());
        }
    });
    (port, bodies)
}

#[tokio::test]
async fn las_imagenes_adjuntas_llegan_al_modelo() {
    let (python, python_path) = match std::env::var_os("LSX_AGENT_DIR").map(PathBuf::from) {
        Some(agent) => (
            agent.join("python").join("python.exe"),
            vec![agent.join("lib"), agent],
        ),
        None => {
            let Some(python) = dev_python() else {
                eprintln!("python/.venv no existe: `cd python && uv sync` para activar este test");
                return;
            };
            (python, vec![repo_root().join("python")])
        }
    };
    let (port, bodies) = fake_provider();
    let scratch = std::env::temp_dir().join(format!("lsx-agent-images-{}", std::process::id()));
    let project = scratch.join("proyecto");
    std::fs::create_dir_all(project.join("adjuntos")).expect("proyecto temporal");
    std::fs::write(project.join("main.tex"), "\\documentclass{article}\n").expect("main.tex");
    let png = b"\x89PNG imagen de prueba";
    std::fs::write(project.join("adjuntos").join("captura.png"), png).expect("png");
    let secrets = scratch.join("ai.json");
    std::fs::write(
        &secrets,
        format!(
            r#"{{"lmstudio": {{"enabled": true, "baseUrl": "http://127.0.0.1:{port}/v1", "models": [{{"id": "vision", "name": "Visión"}}]}}}}"#
        ),
    )
    .expect("claves de prueba");

    let service = spawn(ChatConfig {
        python,
        python_path,
        agent_cwd: scratch.clone(),
        data_dir: scratch.join("data"),
        secrets: Some(secrets),
        log_file: Some(scratch.join("agent.log")),
        project_cwd: project.clone(),
        project_name: "Prueba".to_owned(),
        model: Some("lmstudio/vision".to_owned()),
        ..ChatConfig::default()
    });
    service.cmd.send(ChatCmd::Start).await.expect("Start");
    let deadline = Duration::from_secs(60);
    loop {
        match timeout(deadline, service.events.recv()).await {
            Ok(Ok(ChatEvent::Ready { .. })) => break,
            Ok(Ok(ChatEvent::Server(ServerState::Error(error)))) => panic!("arranque: {error}"),
            Ok(Ok(_)) => {}
            other => panic!("el agente no arrancó: {other:?}"),
        }
    }
    service
        .cmd
        .send(ChatCmd::Prompt {
            text: "¿Qué ves en la captura?".to_owned(),
            agent: None,
            images: vec!["adjuntos/captura.png".to_owned()],
        })
        .await
        .expect("Prompt");

    let started = Instant::now();
    let body = loop {
        if let Some(body) = bodies.lock().unwrap().first().cloned() {
            break body;
        }
        assert!(
            started.elapsed() < Duration::from_secs(60),
            "el modelo no recibió ninguna petición; log: {}",
            std::fs::read_to_string(scratch.join("agent.log")).unwrap_or_default()
        );
        // Los eventos se siguen leyendo para que el servicio no se bloquee.
        let _ = timeout(Duration::from_millis(200), service.events.recv()).await;
    };
    let encoded = "iVBORyBpbWFnZW4gZGUgcHJ1ZWJh";
    assert!(
        body.contains(&format!("data:image/png;base64,{encoded}")),
        "la petición no lleva la imagen: {body}"
    );
    assert!(body.contains("¿Qué ves en la captura?") || body.contains("\\u00bfQu\\u00e9"));
    service.shutdown();
    let _ = std::fs::remove_dir_all(&scratch);
}
