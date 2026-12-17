//! Plantillas incluidas y las que guarda la persona con «Guardar como plantilla».

use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::library::{Library, write_atomic};
use crate::session::{AppError, Result};

macro_rules! template {
    ($id:literal) => {
        include_str!(concat!("../../../../assets/templates/", $id, "/main.tex"))
    };
}

/// (id, nombre, LaTeX).
pub const INCLUDED: [(&str, &str, &str); 8] = [
    ("blank", "Documento en blanco", template!("blank")),
    ("article", "Artículo", template!("article")),
    ("report", "Informe", template!("report")),
    ("letter", "Carta", template!("letter")),
    ("cv", "Currículum", template!("cv")),
    ("thesis", "Trabajo académico", template!("thesis")),
    ("notes", "Apuntes", template!("notes")),
    ("invoice", "Factura", template!("invoice")),
];

#[derive(Debug, Clone, Serialize)]
pub struct Template {
    pub id: String,
    pub name: String,
    /// La creó la persona: se puede eliminar.
    pub own: bool,
}

#[derive(Serialize, Deserialize)]
struct Metadata {
    name: String,
}

fn root(library: &Library) -> PathBuf {
    library.root().join("templates")
}

/// Carpeta de una plantilla propia; solo si existe, para no usar rutas inventadas.
pub fn folder(library: &Library, id: &str) -> Option<PathBuf> {
    let plain = !id.is_empty() && id.chars().all(|c| c.is_ascii_digit() || c == '-');
    let folder = root(library).join(id);
    (plain && folder.is_dir()).then_some(folder)
}

pub fn list(library: &Library) -> Vec<Template> {
    let included = INCLUDED.iter().map(|(id, name, _)| Template {
        id: (*id).into(),
        name: (*name).into(),
        own: false,
    });
    let mut own: Vec<Template> = fs::read_dir(root(library))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let text = fs::read_to_string(entry.path().join("template.json")).ok()?;
            Some(Template {
                id: entry.file_name().to_string_lossy().into_owned(),
                name: serde_json::from_str::<Metadata>(&text).ok()?.name,
                own: true,
            })
        })
        .collect();
    own.sort_by_key(|template| template.name.to_lowercase());
    included.chain(own).collect()
}

/// Guarda una plantilla propia. `write` deja el documento en la ruta que recibe.
pub fn add(
    library: &Library,
    name: &str,
    thumbnail: Option<Vec<u8>>,
    write: impl FnOnce(&std::path::Path) -> Result<()>,
) -> Result<()> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::new("Escribe un nombre para la plantilla."));
    }
    let folder = root(library).join(Library::new_id());
    let failed =
        |error: std::io::Error| AppError::new(format!("No se pudo guardar la plantilla: {error}"));
    fs::create_dir_all(&folder).map_err(failed)?;
    write(&folder.join("template.leaf"))?;
    if let Some(image) = thumbnail {
        fs::write(folder.join("thumbnail.bmp"), image).map_err(failed)?;
    }
    // Lo último: sin metadatos la plantilla a medias no aparece en la lista.
    let metadata = Metadata { name: name.into() };
    let text = serde_json::to_string(&metadata).map_err(|error| failed(error.into()))?;
    write_atomic(&folder.join("template.json"), &text).map_err(failed)
}

pub fn remove(library: &Library, id: &str) -> Result<()> {
    let folder = folder(library, id).ok_or_else(|| AppError::new("Esa plantilla ya no existe."))?;
    fs::remove_dir_all(folder)
        .map_err(|error| AppError::new(format!("No se pudo eliminar la plantilla: {error}")))
}
