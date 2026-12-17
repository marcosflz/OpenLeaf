//! Documentos conocidos: recientes, favoritos, borradores y copias de recuperación.

use std::collections::HashSet;
use std::fs;
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// Entrada de la lista de inicio.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entry {
    pub id: String,
    pub name: String,
    /// `.leaf` o `.tex` principal. `None`: borrador que aún no se ha guardado.
    pub path: Option<PathBuf>,
    /// Milisegundos desde 1970.
    pub modified: u64,
    #[serde(default)]
    pub favorite: bool,
    /// Hay cambios en la copia de recuperación que no están en `path`.
    #[serde(default)]
    pub pending: bool,
}

/// Índice persistente más una carpeta por documento.
pub struct Library {
    root: PathBuf,
    entries: Vec<Entry>,
}

/// Milisegundos desde 1970.
pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis() as u64)
}

/// Escribe en un archivo vecino y lo renombra: un corte nunca deja el original a medias.
pub fn replace_atomic(
    path: &Path,
    write: impl FnOnce(&mut fs::File) -> io::Result<()>,
) -> io::Result<()> {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let temporary = path.with_file_name(format!(".{name}.openleaf-tmp"));
    let written = fs::File::create(&temporary).and_then(|mut file| {
        write(&mut file)?;
        // Sin esto, un corte de luz puede dejar el nombre nuevo con contenido vacío.
        file.sync_all()
    });
    written
        .and_then(|()| fs::rename(&temporary, path))
        .inspect_err(|_| {
            let _ = fs::remove_file(&temporary);
        })
}

pub fn write_atomic(path: &Path, text: &str) -> io::Result<()> {
    replace_atomic(path, |file| file.write_all(text.as_bytes()))
}

/// Nombre visible de un documento: el de su carpeta si el archivo es `main.tex`.
pub fn display_name(path: &Path) -> String {
    let stem = path.file_stem().unwrap_or_default().to_string_lossy();
    let folder = path.parent().and_then(Path::file_name);
    match folder {
        Some(folder) if stem == "main" && path.extension().is_some_and(|ext| ext == "tex") => {
            folder.to_string_lossy().into_owned()
        }
        _ => stem.into_owned(),
    }
}

/// Paquetes sencillos que no siempre trae la instalación de LaTeX y que usan el subrayado, el
/// tachado y el resaltado. Se aplican solo si la instalación no tiene los suyos.
const STYLES: [(&str, &str); 1] = [("ulem.sty", include_str!("../tex/ulem.sty"))];

impl Library {
    /// Carpeta con los paquetes que acompañan a la aplicación.
    pub fn styles(&self) -> PathBuf {
        let folder = self.root.join("tex");
        for (name, text) in STYLES {
            let path = folder.join(name);
            if fs::read_to_string(&path).is_ok_and(|found| found == text) {
                continue;
            }
            // Si no se puede escribir, LaTeX dirá qué paquete falta.
            let _ = fs::create_dir_all(&folder).and_then(|()| fs::write(&path, text));
        }
        folder
    }

    /// Palabras del diccionario personal, en minúsculas.
    pub fn dictionary(&self) -> HashSet<String> {
        fs::read_to_string(self.root.join("dictionary.txt"))
            .unwrap_or_default()
            .lines()
            .map(str::to_lowercase)
            .collect()
    }

    pub fn learn(&self, word: &str) -> io::Result<()> {
        let word = word.trim();
        let mut words = self.dictionary();
        if word.is_empty() || word.contains('\n') || !words.insert(word.to_lowercase()) {
            return Ok(());
        }
        let mut words: Vec<_> = words.into_iter().collect();
        words.sort();
        fs::create_dir_all(&self.root)?;
        write_atomic(&self.root.join("dictionary.txt"), &words.join("\n"))
    }

    /// Abre (o estrena) la biblioteca de `root`.
    pub fn open(root: PathBuf) -> Self {
        let entries = fs::read_to_string(root.join("library.json"))
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default();
        Self { root, entries }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Quita las carpetas de documentos nuevos que nunca se llegaron a editar.
    pub fn clean(&self) {
        let day = std::time::Duration::from_secs(24 * 60 * 60);
        for folder in fs::read_dir(self.root.join("documents"))
            .into_iter()
            .flatten()
            .flatten()
        {
            let old = folder
                .metadata()
                .and_then(|data| data.modified())
                .is_ok_and(|time| time.elapsed().is_ok_and(|age| age > day));
            if old && self.get(&folder.file_name().to_string_lossy()).is_none() {
                let _ = fs::remove_dir_all(folder.path());
            }
        }
    }

    /// Entradas de la más reciente a la más antigua.
    pub fn entries(&self) -> Vec<Entry> {
        let mut entries = self.entries.clone();
        entries.sort_by_key(|entry| std::cmp::Reverse(entry.modified));
        entries
    }

    pub fn get(&self, id: &str) -> Option<&Entry> {
        self.entries.iter().find(|entry| entry.id == id)
    }

    pub fn find_path(&self, path: &Path) -> Option<&Entry> {
        self.entries
            .iter()
            .find(|entry| entry.path.as_deref() == Some(path))
    }

    /// Identificador nuevo, válido como nombre de carpeta.
    pub fn new_id() -> String {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        format!("{}-{}", now(), NEXT.fetch_add(1, Ordering::Relaxed))
    }

    /// Imágenes y demás archivos de un documento `.leaf` o de un borrador.
    pub fn files(&self, id: &str) -> PathBuf {
        self.folder(id).join("files")
    }

    /// Carpeta de trabajo del documento (recuperación y compilación).
    pub fn folder(&self, id: &str) -> PathBuf {
        self.root.join("documents").join(id)
    }

    /// Texto de la copia de recuperación.
    pub fn recovery(&self, id: &str) -> Option<String> {
        fs::read_to_string(self.folder(id).join("recovery.tex")).ok()
    }

    pub fn write_recovery(&self, id: &str, text: &str) -> io::Result<()> {
        let folder = self.folder(id);
        fs::create_dir_all(&folder)?;
        write_atomic(&folder.join("recovery.tex"), text)
    }

    /// Crea o modifica una entrada y guarda el índice.
    pub fn upsert(&mut self, entry: Entry) -> io::Result<()> {
        match self.entries.iter_mut().find(|known| known.id == entry.id) {
            Some(known) => *known = entry,
            None => self.entries.push(entry),
        }
        self.store()
    }

    pub fn set_favorite(&mut self, id: &str, favorite: bool) -> io::Result<()> {
        if let Some(entry) = self.entries.iter_mut().find(|entry| entry.id == id) {
            entry.favorite = favorite;
        }
        self.store()
    }

    /// Olvida los cambios que no llegaron al archivo.
    pub fn forget_pending(&mut self, id: &str) -> io::Result<()> {
        if let Some(entry) = self.entries.iter_mut().find(|entry| entry.id == id) {
            entry.pending = false;
        }
        self.store()
    }

    /// Quita la entrada y su carpeta de trabajo. No toca el documento guardado.
    pub fn remove(&mut self, id: &str) -> io::Result<()> {
        let Some(at) = self.entries.iter().position(|entry| entry.id == id) else {
            return Ok(());
        };
        // El id sale del índice propio, nunca de lo que envía la página.
        let folder = self.folder(&self.entries[at].id);
        self.entries.remove(at);
        self.store()?;
        if folder.exists() {
            fs::remove_dir_all(folder)?;
        }
        Ok(())
    }

    fn store(&self) -> io::Result<()> {
        fs::create_dir_all(&self.root)?;
        let text = serde_json::to_string_pretty(&self.entries)?;
        write_atomic(&self.root.join("library.json"), &text)
    }
}
