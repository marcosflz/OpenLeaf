//! Actualizaciones (F6): el mismo mecanismo de 0.3 (`lsx_setup::updates`). Consulta GitHub,
//! descarga el instalador, comprueba tamaño y SHA-256 y lo lanza sobre la misma carpeta, que
//! conserva `tex/`, `agent/`, `config/` y los documentos.

use std::env;
use std::path::Path;
use std::sync::Mutex;

use lsx_core::root::PortableRoot;
use lsx_setup::updates::{self, DownloadControl, Release};
use serde::Serialize;

use crate::session::{AppError, Result};

/// Última versión encontrada, para instalarla sin volver a preguntar.
pub static FOUND: Mutex<Option<Release>> = Mutex::new(None);

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    version: String,
    notes: String,
    page: String,
    /// Esta copia la puso el instalador y se puede actualizar sola.
    installable: bool,
}

/// Carpeta del programa instalado (la raíz de 0.3).
fn installed_root() -> Option<PortableRoot> {
    let exe = env::current_exe().ok()?;
    exe.parent().map(PortableRoot::from_dir)
}

pub fn check() -> Result<Option<Found>> {
    // Las pruebas trabajan con datos aislados: nunca salen a la red.
    if env::var_os("OPENLEAF_DATA").is_some() {
        return Ok(None);
    }
    let release = updates::check().map_err(|error| AppError::new(error.to_string()))?;
    let found = release.as_ref().map(|release| Found {
        version: release.version.to_string(),
        notes: release.notes.clone(),
        page: release.page.clone(),
        installable: release.installer.is_some()
            && installed_root().is_some_and(|root| updates::can_self_update(&root)),
    });
    *FOUND
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = release;
    Ok(found)
}

/// Descarga y lanza el instalador. Quien llama cierra la app después.
pub fn install() -> Result<()> {
    let release = FOUND
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone()
        .ok_or_else(|| AppError::new("No hay ninguna versión nueva pendiente."))?;
    let installer = release
        .installer
        .ok_or_else(|| AppError::new("Esta versión no trae un instalador verificable."))?;
    let root = installed_root()
        .filter(updates::can_self_update)
        .ok_or_else(|| {
            AppError::new("Esta copia no la puso el instalador: descarga la versión nueva a mano.")
        })?;
    let setup = updates::download(&installer, &DownloadControl::default())
        .map_err(|error| AppError::new(error.to_string()))?;
    updates::launch_installer(Path::new(&setup), &root)
        .map_err(|error| AppError::new(error.to_string()))
}

/// Abre en el navegador la página de la versión encontrada (nunca otra dirección).
pub fn page() -> Result<()> {
    let page = FOUND
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .as_ref()
        .map(|release| release.page.clone())
        .ok_or_else(|| AppError::new("No hay ninguna versión nueva pendiente."))?;
    std::process::Command::new("explorer")
        .arg(page)
        .spawn()
        .map(|_| ())
        .map_err(|error| AppError::new(error.to_string()))
}
