//! Árbol de archivos de la vista «Código»: listar, crear, mover y eliminar.
//!
//! En un `.leaf` la carpeta es la de trabajo de OpenLeaf; en un `.tex` suelto es la de la
//! persona, así que de ahí solo se enseña lo que usa el documento hasta que pida ver más, y lo
//! eliminado va siempre a la Papelera. Al mover algo se corrigen las órdenes de LaTeX que lo
//! cargan (`package::relink`).

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::library::Library;
use crate::package;
use crate::session::{AppError, FileInfo, Result, Session, valid_name};

#[derive(Debug, Serialize)]
pub struct Listing {
    /// Las carpetas sin nada que enseñar acaban en `/`.
    pub files: Vec<FileInfo>,
    /// Un `.tex` suelto: su carpeta puede tener archivos ajenos.
    pub loose: bool,
    /// Había demasiado para enseñarlo todo.
    pub partial: bool,
}

/// `all`: de un `.tex` suelto, la carpeta entera y no solo lo que usa.
pub fn list(session: &Session, library: &Library, all: bool) -> Listing {
    let loose = !session.packaged();
    if !(all && loose) {
        return Listing {
            files: session.list_files(library),
            loose,
            partial: false,
        };
    }
    let (files, partial) = package::folder_files(session.files());
    Listing {
        files: files
            .iter()
            .map(|(name, path)| FileInfo::of(name, path))
            .collect(),
        loose,
        partial,
    }
}

/// Ruta nueva dentro del documento: con nombres que Windows y LaTeX admiten, y libre.
fn vacant(session: &Session, name: &str) -> Result<PathBuf> {
    for part in name.split('/') {
        if valid_name(part)? != part || part == ".." {
            return Err(AppError::new("Ese nombre no es válido."));
        }
        if part.contains(['%', '#', '{', '}', '~', ',']) {
            return Err(AppError::new(
                "LaTeX no puede abrir archivos con % # { } ~ o comas en el nombre.",
            ));
        }
    }
    let path = session
        .resource(name)
        .ok_or_else(|| AppError::new("Ese nombre no es válido."))?;
    if path.exists() || name == session.main_file() {
        let name = name.rsplit('/').next().unwrap_or(name);
        return Err(AppError::new(format!("Ya existe «{name}» en esa carpeta.")));
    }
    Ok(path)
}

fn existing(session: &Session, name: &str) -> Result<PathBuf> {
    let main = session.main_file();
    if name == main || main.starts_with(&format!("{name}/")) {
        return Err(AppError::new(
            "El archivo principal no se puede mover ni eliminar: es el propio documento.",
        ));
    }
    session
        .resource(name)
        .filter(|path| path.exists())
        .ok_or_else(|| AppError::new("Ese archivo ya no está en el documento."))
}

pub fn create(session: &mut Session, name: &str, folder: bool) -> Result<()> {
    let path = vacant(session, name)?;
    let parent = if folder {
        Some(path.as_path())
    } else {
        path.parent()
    };
    if let Some(parent) = parent {
        fs::create_dir_all(parent).map_err(|error| AppError::io("crear", parent, &error))?;
    }
    if !folder {
        fs::File::create_new(&path).map_err(|error| AppError::io("crear", &path, &error))?;
    }
    session.touched();
    Ok(())
}

/// Archivos de LaTeX del documento con su texto de ahora.
fn sources(session: &Session, library: &Library) -> Vec<(String, String)> {
    let code = |name: &str| {
        Path::new(name)
            .extension()
            .is_some_and(|ext| ["tex", "sty", "cls"].iter().any(|known| ext == *known))
    };
    session
        .list_files(library)
        .into_iter()
        .filter(|file| code(&file.name))
        .filter_map(|file| {
            let text = session.file_text(&file.name, library).ok()?;
            Some((file.name, text))
        })
        .collect()
}

/// Veces que el documento carga `name` (un archivo, o algo de esa carpeta).
pub fn uses(session: &Session, library: &Library, name: &str) -> usize {
    sources(session, library)
        .iter()
        .map(|(_, text)| package::relink(session.files(), text, name, name).1)
        .sum()
}

/// Mueve o cambia el nombre de un archivo o una carpeta, y corrige dónde se cargaba. Devuelve
/// cuántas referencias ha corregido y si ha cambiado el archivo principal.
pub fn rename(
    session: &mut Session,
    library: &mut Library,
    from: &str,
    to: &str,
    autosave: bool,
) -> Result<(usize, bool)> {
    let source = existing(session, from)?;
    if to.starts_with(&format!("{from}/")) {
        return Err(AppError::new(
            "Una carpeta no se puede mover dentro de sí misma.",
        ));
    }
    // Cambiar solo mayúsculas no es pisar otro archivo.
    let target = if from.to_lowercase() == to.to_lowercase() && from != to {
        session
            .resource(to)
            .ok_or_else(|| AppError::new("Ese nombre no es válido."))?
    } else {
        vacant(session, to)?
    };
    // Antes de mover: después ya no se sabe a qué archivo se refería cada orden.
    let mut total = 0;
    let mut changed = Vec::new();
    for (name, text) in sources(session, library) {
        let (next, count) = package::relink(session.files(), &text, from, to);
        if count > 0 {
            total += count;
            changed.push((package::moved(&name, from, to).unwrap_or(name), next));
        }
    }
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|error| AppError::io("crear", parent, &error))?;
    }
    fs::rename(&source, &target).map_err(|error| AppError::io("mover", &source, &error))?;
    session.touched();
    let mut main = None;
    for (name, text) in changed {
        if name == session.main_file() {
            main = Some(text);
        } else {
            session.write_file(&name, &text)?;
        }
    }
    let Some(text) = main else {
        return Ok((total, false));
    };
    session.set_source(&text, autosave, library)?;
    Ok((total, true))
}

/// Ruta que hay que llevar a la Papelera.
pub fn removable(session: &Session, name: &str) -> Result<PathBuf> {
    existing(session, name)
}

pub fn recycle(path: &Path) -> Result<()> {
    let target = path.to_path_buf();
    // La Papelera pide un modo de COM que no es el de los hilos de Tauri: va en uno propio.
    let done = std::thread::spawn(move || trash::delete(target).map_err(|error| error.to_string()))
        .join()
        .unwrap_or_else(|_| Err("error inesperado".into()));
    done.map_err(|error| {
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        AppError::new(format!("No se pudo llevar «{name}» a la Papelera: {error}"))
    })
}
