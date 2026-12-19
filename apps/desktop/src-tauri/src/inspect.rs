//! Cómo se verá un documento en la página de edición.
//!
//! El agente del asistente escribe LaTeX y solo veía el PDF, donde todo sale bien aunque la
//! página no sepa editarlo. `openleaf-desktop --inspect main.tex` le da el mismo análisis que
//! usa la página, sin abrir ninguna ventana.

use std::fs;
use std::path::Path;

use lsx_document::Document;
use serde_json::{Value, json};

/// Variable con la que el agente encuentra este ejecutable.
pub const VARIABLE: &str = "OPENLEAF_INSPECT";

/// Informe de `path` en JSON: cuántos textos se editan y qué se ve como código.
pub fn report(path: &Path) -> Value {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) => return json!({ "error": error.to_string() }),
    };
    let document = match Document::parse(text) {
        Ok(document) => document,
        Err(error) => return json!({ "error": error.to_string() }),
    };
    let source = document.source();
    let line = |at: usize| source[..at].matches('\n').count() + 1;
    let protected: Vec<Value> = document
        .protected()
        .into_iter()
        .map(|item| {
            let latex = &source[item.range.clone()];
            json!({
                "line": line(item.range.start),
                "end": line(item.range.end),
                "inline": item.inline,
                "latex": latex.chars().take(160).collect::<String>(),
                "why": item.why,
            })
        })
        .collect();
    let editable = document
        .anchors()
        .into_iter()
        .filter(|a| !a.atoms.is_empty());
    json!({ "editable": editable.count(), "protected": protected })
}
