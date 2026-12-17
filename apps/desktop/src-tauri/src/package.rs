//! `.leaf`: un zip normal con `main.tex` y sus recursos. Se puede renombrar a `.zip`,
//! descomprimir y compilar con cualquier LaTeX; y un zip de otro editor se abre igual.

use std::borrow::Cow;
use std::collections::BTreeSet;
use std::fs::{self, File};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};

use zip::result::ZipError;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::library::replace_atomic;
use crate::session::{AppError, Result};

/// Límites frente a archivos maliciosos que se expanden sin fin.
const MAX_BYTES: u64 = 1 << 30;
const MAX_FILES: usize = 10_000;

pub fn is_package(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("leaf") || ext.eq_ignore_ascii_case("zip"))
}

/// Lo que hace falta para abrir un paquete.
pub struct Package {
    /// Ruta del archivo principal dentro del paquete, con `/`.
    pub main: String,
    pub text: String,
    /// Cambia si cambia cualquier archivo del paquete.
    pub stamp: u64,
}

/// Contenido de un paquete nuevo, además del archivo principal.
pub enum Contents<'a> {
    /// Lo mismo que ya hay en otro paquete, sin volver a comprimirlo.
    Package(&'a Path),
    /// (ruta en el paquete, archivo).
    Files(&'a [(String, PathBuf)]),
}

fn failure(path: &Path, error: impl Into<ZipError>) -> AppError {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    AppError::new(match error.into() {
        ZipError::Io(error) if error.kind() == io::ErrorKind::NotFound => {
            format!("No se encuentra «{name}». Puede que se haya movido o borrado.")
        }
        ZipError::Io(error) => format!("No se pudo leer «{name}»: {error}"),
        _ => format!("«{name}» está dañado o no es un documento de OpenLeaf."),
    })
}

fn open(path: &Path) -> Result<ZipArchive<File>> {
    let archive = File::open(path)
        .map_err(ZipError::Io)
        .and_then(ZipArchive::new)
        .map_err(|error| failure(path, error))?;
    if archive.len() > MAX_FILES {
        return Err(AppError::new("El documento contiene demasiados archivos."));
    }
    Ok(archive)
}

/// Lee el archivo principal sin extraer nada.
pub fn read(path: &Path) -> Result<Package> {
    let mut archive = open(path)?;
    let mut names: Vec<String> = archive
        .file_names()
        .filter_map(|name| name.ok().map(Cow::into_owned))
        .filter(|name| name.to_ascii_lowercase().ends_with(".tex") && !name.starts_with("__MACOSX"))
        .collect();
    let depth = |name: &str| name.matches('/').count();
    // `main.tex` manda; si no está, el primero que sea un documento completo.
    names.sort_by_key(|name| {
        let file = name.rsplit('/').next().unwrap_or_default();
        (depth(name), file != "main.tex", name.clone())
    });
    for main in names {
        let text = {
            let entry = archive.by_name(&main).map_err(|e| failure(path, e))?;
            let mut text = String::new();
            match entry.take(MAX_BYTES).read_to_string(&mut text) {
                Ok(_) => text,
                Err(error) if error.kind() == io::ErrorKind::InvalidData => continue,
                Err(error) => return Err(failure(path, error)),
            }
        };
        if text.contains("\\documentclass") && text.contains("\\begin{document}") {
            let stamp = stamp_of(&mut archive).map_err(|e| failure(path, e))?;
            return Ok(Package { main, text, stamp });
        }
    }
    Err(AppError::new(
        "Este archivo no contiene ningún documento de LaTeX completo.",
    ))
}

/// Huella del índice: nombres, tamaños y sumas de control, sin leer los archivos.
pub fn stamp(path: &Path) -> Result<u64> {
    stamp_of(&mut open(path)?).map_err(|error| failure(path, error))
}

fn stamp_of(archive: &mut ZipArchive<File>) -> std::result::Result<u64, ZipError> {
    let mut hasher = DefaultHasher::new();
    for index in 0..archive.len() {
        let entry = archive.by_index_raw(index)?;
        (entry.name()?, entry.crc32(), entry.size()).hash(&mut hasher);
    }
    Ok(hasher.finish())
}

/// Extrae los recursos en `folder`. Con `keep`, respeta los archivos que ya estén.
pub fn extract(path: &Path, folder: &Path, keep: bool) -> Result<()> {
    let mut archive = open(path)?;
    if !keep && folder.exists() {
        fs::remove_dir_all(folder).map_err(|error| failure(path, error))?;
    }
    fs::create_dir_all(folder).map_err(|error| failure(path, error))?;
    let mut left = MAX_BYTES;
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|error| failure(path, error))?;
        // Nada puede escribirse fuera de `folder` ni en un flujo alternativo de NTFS.
        let Some(name) = entry.enclosed_name().filter(|name| is_plain(name)) else {
            continue;
        };
        let target = folder.join(name);
        if entry.is_dir() || (keep && target.exists()) {
            continue;
        }
        let written = target
            .parent()
            .map_or(Ok(()), fs::create_dir_all)
            .and_then(|()| File::create(&target))
            .and_then(|mut file| io::copy(&mut (&mut entry).take(left + 1), &mut file))
            .map_err(|error| failure(path, error))?;
        left = left
            .checked_sub(written)
            .ok_or_else(|| AppError::new("El documento es demasiado grande."))?;
    }
    Ok(())
}

fn is_plain(name: &Path) -> bool {
    name.components().all(|part| match part {
        Component::Normal(part) => !part.to_string_lossy().contains(':'),
        _ => false,
    })
}

/// Escribe el paquete completo y lo cambia por el anterior de una vez.
pub fn write(target: &Path, main: &str, text: &str, contents: &Contents) -> Result<()> {
    replace_atomic(target, |file| {
        let mut zip = ZipWriter::new(io::BufWriter::new(file));
        let packed = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        zip.start_file(main, packed)?;
        zip.write_all(text.as_bytes())?;
        match contents {
            Contents::Package(path) => {
                let mut old = ZipArchive::new(File::open(path)?)?;
                for index in 0..old.len() {
                    let entry = old.by_index_raw(index)?;
                    if entry.name()? != main {
                        zip.raw_copy_file(entry)?;
                    }
                }
            }
            Contents::Files(files) => {
                for (name, path) in *files {
                    if name == main {
                        continue;
                    }
                    let ready = path.extension().is_some_and(|ext| {
                        ["png", "jpg", "jpeg", "pdf", "zip"]
                            .iter()
                            .any(|known| ext.eq_ignore_ascii_case(known))
                    });
                    let options = if ready {
                        packed.compression_method(CompressionMethod::Stored)
                    } else {
                        packed
                    };
                    zip.start_file(name.as_str(), options)?;
                    io::copy(&mut File::open(path)?, &mut zip)?;
                }
            }
        }
        zip.finish()?
            .into_inner()
            .map_err(|error| error.into_error())?;
        Ok(())
    })
    .map_err(|error| {
        AppError::new(format!(
            "No se pudo guardar «{}»: {error}",
            target.display()
        ))
    })
}

fn relative(root: &Path, path: &Path) -> Option<String> {
    let parts: Vec<_> = path
        .strip_prefix(root)
        .ok()?
        .components()
        .map(|part| part.as_os_str().to_string_lossy().into_owned())
        .collect();
    (!parts.is_empty() && !parts.contains(&"..".to_string())).then(|| parts.join("/"))
}

/// Todos los archivos de una carpeta de recursos.
pub fn all_files(root: &Path) -> Vec<(String, PathBuf)> {
    let mut found = Vec::new();
    let mut pending = vec![root.to_path_buf()];
    while let Some(folder) = pending.pop() {
        for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
            let path = entry.path();
            match entry.file_type() {
                Ok(kind) if kind.is_dir() => pending.push(path),
                Ok(kind) if kind.is_file() && found.len() < MAX_FILES => {
                    found.extend(relative(root, &path).map(|name| (name, path)));
                }
                _ => {}
            }
        }
    }
    found.sort();
    found
}

/// Archivos de `root` que usa un documento: los que nombra su código y los que abrió la
/// última compilación (`recorded`, el `.fls` de LaTeX). Así no se copian los ajenos.
pub fn used_files(root: &Path, main: &str, text: &str, recorded: &Path) -> Vec<(String, PathBuf)> {
    let mut found = BTreeSet::new();
    let mut pending = vec![(root.join(main), text.to_string())];
    while let Some((file, text)) = pending.pop() {
        let folder = file.parent().unwrap_or(root).to_path_buf();
        for name in arguments(&text) {
            let bases = [root, folder.as_path()];
            let Some(path) = bases.iter().find_map(|base| resolve(base, name)) else {
                continue;
            };
            let Some(short) = relative(root, &path).filter(|short| short != main) else {
                continue;
            };
            let code = path
                .extension()
                .is_some_and(|ext| ["tex", "sty", "cls"].iter().any(|known| ext == *known));
            if found.insert((short, path.clone()))
                && code
                && let Ok(text) = fs::read_to_string(&path)
            {
                pending.push((path, text));
            }
        }
    }
    let recorded = fs::read_to_string(recorded).unwrap_or_default();
    for line in recorded.lines() {
        let Some(path) = line.strip_prefix("INPUT ").map(Path::new) else {
            continue;
        };
        if path.is_absolute()
            && path.is_file()
            && let Some(short) = relative(root, &path.components().collect::<PathBuf>())
            && short != main
        {
            found.insert((short, root.join(path.strip_prefix(root).unwrap_or(path))));
        }
    }
    found.into_iter().collect()
}

/// Textos entre llaves, separados por comas: de ahí salen los nombres de archivo.
fn arguments(text: &str) -> impl Iterator<Item = &str> {
    text.split('{')
        .skip(1)
        .filter_map(|rest| rest.split_once('}').map(|(argument, _)| argument))
        .flat_map(|argument| argument.split(','))
        .map(str::trim)
        .filter(|name| !name.is_empty() && name.len() < 200 && !name.contains(['\n', '\\']))
}

fn resolve(base: &Path, name: &str) -> Option<PathBuf> {
    const KNOWN: [&str; 12] = [
        "", ".tex", ".pdf", ".png", ".jpg", ".jpeg", ".eps", ".bib", ".sty", ".cls", ".bst", ".csv",
    ];
    if !is_plain(Path::new(name)) && !name.starts_with("./") {
        return None;
    }
    let name = name.trim_start_matches("./");
    KNOWN
        .iter()
        .map(|ext| base.join(format!("{name}{ext}")))
        .find(|path| path.is_file())
        .map(|path| path.components().collect())
}

/// Archivo principal que incluye a `part`, cuando se abre un capítulo suelto.
pub fn main_of(part: &Path, text: &str) -> Option<PathBuf> {
    let folder = part.parent()?;
    let declared = text.lines().take(10).find_map(|line| {
        let rest = line.trim_start().strip_prefix('%')?.trim_start();
        let (_, name) = rest.strip_prefix("!TEX root")?.split_once('=')?;
        Some(folder.join(name.trim()))
    });
    if let Some(path) = declared.and_then(|path| path.canonicalize().ok()) {
        return Some(strip_verbatim(path));
    }
    folder.ancestors().take(3).find_map(|root| {
        let mut files: Vec<PathBuf> = fs::read_dir(root)
            .ok()?
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| path != part && path.extension().is_some_and(|ext| ext == "tex"))
            .collect();
        files.sort();
        files.into_iter().find(|path| {
            let Ok(text) = fs::read_to_string(path) else {
                return false;
            };
            let Some(main) = path.file_name().map(|name| name.to_string_lossy()) else {
                return false;
            };
            text.contains("\\begin{document}")
                && used_files(root, &main, &text, Path::new(""))
                    .iter()
                    .any(|(_, used)| used == part)
        })
    })
}

/// `\\?\C:\…` → `C:\…`, que es lo que entienden LaTeX y el Explorador.
fn strip_verbatim(path: PathBuf) -> PathBuf {
    match path.to_str().and_then(|text| text.strip_prefix(r"\\?\")) {
        Some(short) if !short.starts_with("UNC") => PathBuf::from(short),
        _ => path,
    }
}
