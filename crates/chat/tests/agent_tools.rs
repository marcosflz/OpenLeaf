//! Herramientas del agente contra el proceso Python real: un proveedor local compatible con
//! OpenAI pide ejecutar Python; la persona lo aprueba viendo el script y uv lo ejecuta en el
//! proyecto. También: un PDF adjunto llega al modelo como imágenes de sus páginas.
//!
//! Sin claves. Necesita `cd python && uv sync` (y uv en el PATH) o
//! `LSX_AGENT_DIR=<carpeta agent>` con el agente empaquetado; si no, el test se salta. La
//! primera ejecución descarga el Python de uv.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use lsx_chat::events::SpikeEvent;
use lsx_chat::protocol::PermissionReply;
use lsx_chat::service::{ChatCmd, ChatConfig, ChatEvent, ChatService, spawn};
use lsx_chat::sidecar::ServerState;
use tokio::time::timeout;

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(2)
        .expect("raíz del repo")
        .to_path_buf()
}

fn agent() -> Option<(PathBuf, Vec<PathBuf>)> {
    if let Some(agent) = std::env::var_os("LSX_AGENT_DIR").map(PathBuf::from) {
        return Some((
            agent.join("python").join("python.exe"),
            vec![agent.join("lib"), agent],
        ));
    }
    let venv = repo_root().join("python").join(".venv");
    [
        venv.join("Scripts").join("python.exe"),
        venv.join("bin").join("python"),
    ]
    .into_iter()
    .find(|path| path.is_file())
    .map(|python| (python, vec![repo_root().join("python")]))
}

fn sse(chunks: &[String]) -> String {
    let mut out: String = chunks
        .iter()
        .map(|delta| {
            format!(
                "data: {{\"id\":\"c\",\"object\":\"chat.completion.chunk\",\"model\":\"m\",\"choices\":[{{\"index\":0,{delta}}}]}}\n\n"
            )
        })
        .collect();
    out.push_str("data: [DONE]\n\n");
    out
}

fn text_reply(text: &str) -> String {
    sse(&[
        format!(
            r#""delta":{{"role":"assistant","content":{}}},"finish_reason":null"#,
            serde_json::to_string(text).unwrap()
        ),
        r#""delta":{},"finish_reason":"stop""#.to_string(),
    ])
}

fn tool_reply(name: &str, arguments: &serde_json::Value) -> String {
    let call = serde_json::json!([{
        "index": 0, "id": "call_1", "type": "function",
        "function": {"name": name, "arguments": arguments.to_string()}
    }]);
    sse(&[
        format!(r#""delta":{{"role":"assistant","tool_calls":{call}}},"finish_reason":null"#),
        r#""delta":{},"finish_reason":"tool_calls""#.to_string(),
    ])
}

/// Proveedor que contesta las peticiones de chat con `replies` en orden (la última se repite).
fn fake_provider(replies: Vec<String>) -> (u16, Arc<Mutex<Vec<String>>>) {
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
            let (kind, payload) = if first.contains("/models") {
                (
                    "application/json",
                    r#"{"object":"list","data":[{"id":"m","object":"model"}]}"#.to_string(),
                )
            } else {
                let mut seen = seen.lock().unwrap();
                seen.push(String::from_utf8_lossy(&body).into_owned());
                let index = (seen.len() - 1).min(replies.len() - 1);
                ("text/event-stream", replies[index].clone())
            };
            let reply = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
                payload.len()
            );
            let _ = stream.write_all(reply.as_bytes());
        }
    });
    (port, bodies)
}

/// PDF mínimo de `pages` páginas con una línea de texto cada una.
fn pdf(pages: usize) -> Vec<u8> {
    let mut objects = vec!["<< /Type /Catalog /Pages 2 0 R >>".to_string()];
    let kids: Vec<String> = (0..pages).map(|i| format!("{} 0 R", 4 + 2 * i)).collect();
    objects.push(format!(
        "<< /Type /Pages /Kids [{}] /Count {pages} >>",
        kids.join(" ")
    ));
    objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into());
    for i in 0..pages {
        let stream = format!("BT /F1 24 Tf 72 700 Td (Pagina {}) Tj ET", i + 1);
        objects.push(format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents {} 0 R >>",
            5 + 2 * i
        ));
        objects.push(format!(
            "<< /Length {} >>\nstream\n{stream}\nendstream",
            stream.len()
        ));
    }
    let mut out = String::from("%PDF-1.4\n");
    let mut offsets = Vec::new();
    for (number, body) in objects.iter().enumerate() {
        offsets.push(out.len());
        out.push_str(&format!("{} 0 obj\n{body}\nendobj\n", number + 1));
    }
    let xref = out.len();
    out.push_str(&format!(
        "xref\n0 {}\n0000000000 65535 f \n",
        objects.len() + 1
    ));
    for offset in offsets {
        out.push_str(&format!("{offset:010} 00000 n \n"));
    }
    out.push_str(&format!(
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
        objects.len() + 1
    ));
    out.into_bytes()
}

async fn start(scratch: &Path, port: u16) -> Option<ChatService> {
    let (python, python_path) = agent()?;
    let secrets = scratch.join("ai.json");
    std::fs::write(
        &secrets,
        format!(
            r#"{{"lmstudio": {{"enabled": true, "baseUrl": "http://127.0.0.1:{port}/v1", "models": [{{"id": "m", "name": "M"}}]}}}}"#
        ),
    )
    .expect("claves de prueba");
    let service = spawn(ChatConfig {
        python,
        python_path,
        agent_cwd: scratch.to_path_buf(),
        data_dir: scratch.join("data"),
        secrets: Some(secrets),
        log_file: Some(scratch.join("agent.log")),
        project_cwd: scratch.join("proyecto"),
        project_name: "Prueba".to_owned(),
        model: Some("lmstudio/m".to_owned()),
        ..ChatConfig::default()
    });
    service.cmd.send(ChatCmd::Start).await.expect("Start");
    loop {
        match timeout(Duration::from_secs(60), service.events.recv()).await {
            Ok(Ok(ChatEvent::Ready { .. })) => return Some(service),
            Ok(Ok(ChatEvent::Server(ServerState::Error(error)))) => panic!("arranque: {error}"),
            Ok(Ok(_)) => {}
            other => panic!("el agente no arrancó: {other:?}"),
        }
    }
}

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("lsx-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("proyecto").join("adjuntos")).expect("proyecto temporal");
    std::fs::write(
        dir.join("proyecto").join("main.tex"),
        "\\documentclass{article}\n",
    )
    .expect("main.tex");
    dir
}

#[tokio::test]
async fn python_pide_permiso_con_el_script_y_se_ejecuta_con_uv() {
    if agent().is_none() {
        eprintln!("sin agente de desarrollo ni LSX_AGENT_DIR: se salta");
        return;
    }
    let script = "open('tabla.tex', 'w').write('a & b')\nprint('hecho')";
    let (port, bodies) = fake_provider(vec![
        tool_reply("python", &serde_json::json!({"script": script})),
        text_reply("He creado la tabla."),
    ]);
    let dir = scratch("python");
    let service = start(&dir, port).await.expect("agente");
    service
        .cmd
        .send(ChatCmd::Prompt {
            text: "Hazme una tabla".into(),
            agent: None,
            images: Vec::new(),
        })
        .await
        .expect("Prompt");

    let request_id = loop {
        match timeout(Duration::from_secs(60), service.events.recv()).await {
            Ok(Ok(ChatEvent::Stream(event))) => {
                if let SpikeEvent::PermissionAsked {
                    request_id,
                    permission,
                    diff,
                    ..
                } = *event
                {
                    assert_eq!(permission, "python");
                    assert_eq!(diff.as_deref(), Some(script), "la tarjeta enseña el script");
                    break request_id;
                }
            }
            Ok(Ok(_)) => {}
            other => panic!("no pidió permiso: {other:?}"),
        }
    };
    assert!(
        !dir.join("proyecto").join("tabla.tex").exists(),
        "nada se ejecuta antes del permiso"
    );
    service
        .cmd
        .send(ChatCmd::Permission {
            request_id,
            reply: PermissionReply::Once,
        })
        .await
        .expect("Permission");

    let started = Instant::now();
    while bodies.lock().unwrap().len() < 2 {
        assert!(
            started.elapsed() < Duration::from_secs(300),
            "el resultado no volvió al modelo; log: {}",
            std::fs::read_to_string(dir.join("agent.log")).unwrap_or_default()
        );
        let _ = timeout(Duration::from_millis(200), service.events.recv()).await;
    }
    let second = bodies.lock().unwrap()[1].clone();
    assert!(second.contains("exit 0"), "resultado: {second}");
    assert!(
        second.contains("Archivos nuevos: tabla.tex"),
        "resultado: {second}"
    );
    assert_eq!(
        std::fs::read_to_string(dir.join("proyecto").join("tabla.tex")).unwrap(),
        "a & b"
    );
    service.shutdown();
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn un_pdf_adjunto_llega_como_imagenes_de_sus_paginas() {
    if agent().is_none() {
        eprintln!("sin agente de desarrollo ni LSX_AGENT_DIR: se salta");
        return;
    }
    let (port, bodies) = fake_provider(vec![text_reply("Veo el CV.")]);
    let dir = scratch("pdf");
    std::fs::write(dir.join("proyecto").join("adjuntos").join("cv.pdf"), pdf(6)).expect("pdf");
    let service = start(&dir, port).await.expect("agente");
    service
        .cmd
        .send(ChatCmd::Prompt {
            text: "Hazme una plantilla así".into(),
            agent: None,
            images: vec!["adjuntos/cv.pdf".into()],
        })
        .await
        .expect("Prompt");
    let started = Instant::now();
    let body = loop {
        if let Some(body) = bodies.lock().unwrap().first().cloned() {
            break body;
        }
        assert!(started.elapsed() < Duration::from_secs(60), "sin petición");
        let _ = timeout(Duration::from_millis(200), service.events.recv()).await;
    };
    // Las cuatro primeras páginas, dibujadas.
    assert_eq!(
        body.matches("data:image/").count(),
        4,
        "{}",
        &body[..body.len().min(400)]
    );
    service.shutdown();
    let _ = std::fs::remove_dir_all(&dir);
}
