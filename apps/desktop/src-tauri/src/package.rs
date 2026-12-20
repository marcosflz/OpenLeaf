//! `.leaf`: un zip normal con `main.tex` y sus recursos. Se puede renombrar a `.zip`,
//! descomprimir y compilar con cualquier LaTeX; y un zip de otro editor se abre igual.

use std::borrow::Cow;
use std::collections::{BTreeSet, VecDeque};
use std::fs::{self, File};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::{self, Read, Write};
use std::ops::Range;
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

/// Extrae los recursos en `folder`. Con `keep`, si la carpeta ya está se queda como esté: tiene
/// cambios sin guardar, y volver a extraer traería de vuelta lo movido o eliminado.
pub fn extract(path: &Path, folder: &Path, keep: bool) -> Result<()> {
    if keep && folder.is_dir() {
        return Ok(());
    }
    let mut archive = open(path)?;
    if folder.exists() {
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
        if entry.is_dir() {
            fs::create_dir_all(&target).map_err(|error| failure(path, error))?;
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
                    if name.ends_with('/') {
                        zip.add_directory(name.as_str(), packed)?;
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

/// Todos los archivos de una carpeta de recursos. Las carpetas vacías acaban en `/`.
pub fn all_files(root: &Path) -> Vec<(String, PathBuf)> {
    let mut found = Vec::new();
    let mut pending = vec![root.to_path_buf()];
    while let Some(folder) = pending.pop() {
        let entries: Vec<_> = fs::read_dir(&folder)
            .into_iter()
            .flatten()
            .flatten()
            .collect();
        if entries.is_empty() {
            found.extend(relative(root, &folder).map(|name| (format!("{name}/"), folder)));
            continue;
        }
        for entry in entries {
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

/// Lo que hay en la carpeta de un `.tex` suelto, que puede ser enorme: primero lo de arriba, y
/// `true` si no se ha llegado a mirar todo. Sin carpetas ocultas.
pub fn folder_files(root: &Path) -> (Vec<(String, PathBuf)>, bool) {
    const MAX: usize = 5_000;
    let mut found = Vec::new();
    let mut seen = 0;
    let mut pending = VecDeque::from([root.to_path_buf()]);
    while let Some(folder) = pending.pop_front() {
        let before = seen;
        for entry in fs::read_dir(&folder).into_iter().flatten().flatten() {
            let name = entry.file_name();
            if name.to_string_lossy().starts_with('.') || name == "node_modules" {
                continue;
            }
            seen += 1;
            if seen > MAX {
                found.sort();
                return (found, true);
            }
            let path = entry.path();
            match entry.file_type() {
                Ok(kind) if kind.is_dir() => pending.push_back(path),
                Ok(kind) if kind.is_file() => {
                    found.extend(relative(root, &path).map(|name| (name, path)));
                }
                _ => {}
            }
        }
        if seen == before {
            found.extend(relative(root, &folder).map(|name| (format!("{name}/"), folder)));
        }
    }
    found.sort();
    (found, false)
}

/// Órdenes cuyo argumento es un archivo. En otras, un texto igual que un nombre no se toca.
const LOADERS: [&str; 19] = [
    "includegraphics",
    "input",
    "include",
    "includeonly",
    "includepdf",
    "includesvg",
    "subfile",
    "bibliography",
    "addbibresource",
    "bibliographystyle",
    "usepackage",
    "RequirePackage",
    "documentclass",
    "LoadClass",
    "lstinputlisting",
    "verbatiminput",
    "csvautotabular",
    "csvautobooktabs",
    "pgfplotstableread",
];

/// Nombre de `name` después de mover `from` a `to`; `None` si no le afecta.
pub fn moved(name: &str, from: &str, to: &str) -> Option<String> {
    // Windows no distingue mayúsculas: el LaTeX puede no escribirlo igual que el disco.
    let start = name.get(..from.len())?;
    if start.to_lowercase() != from.to_lowercase() {
        return None;
    }
    let rest = &name[from.len()..];
    (rest.is_empty() || rest.starts_with('/')).then(|| format!("{to}{rest}"))
}

/// Texto con las órdenes que cargan `from` (archivo o carpeta) apuntando a `to`, y cuántas eran.
/// Hay que llamarla antes de mover nada: mira en `root` a qué archivo se refiere cada una.
pub fn relink(root: &Path, text: &str, from: &str, to: &str) -> (String, usize) {
    let folders: Vec<String> = loaded(text, &["graphicspath"])
        .flat_map(|(_, at)| {
            text[at]
                .split(['{', '}'])
                .map(|folder| folder.trim().trim_start_matches("./").to_string())
                .filter(|folder| !folder.is_empty())
                .collect::<Vec<_>>()
        })
        .collect();
    let mut edits: Vec<(Range<usize>, String)> = Vec::new();
    let pieces = |at: Range<usize>, separators: &'static [char]| {
        let mut start = at.start;
        text[at]
            .split(separators)
            .map(|piece| {
                let from = start + piece.len() - piece.trim_start().len();
                start += piece.len() + 1;
                from..from + piece.trim().len()
            })
            .filter(|piece| !piece.is_empty())
            .collect::<Vec<_>>()
    };
    for (_, at) in loaded(text, &["graphicspath"]) {
        for piece in pieces(at, &['{', '}']) {
            let folder = text[piece.clone()].trim_start_matches("./");
            if let Some(next) = moved(folder.trim_end_matches('/'), from, to) {
                edits.push((piece, format!("{next}/")));
            }
        }
    }
    for (command, at) in loaded(text, &LOADERS) {
        for piece in pieces(at, &[',']) {
            let name = &text[piece.clone()];
            let target = |base: &Path| {
                let short = relative(root, &resolve(base, name)?)?;
                let next = moved(&short, from, to)?;
                // Escrito sin extensión se queda sin ella, salvo que haya cambiado.
                let written = name.trim_start_matches("./");
                let omitted =
                    short.get(short.len() - written.len().min(short.len())..) != Some(written);
                let extension = short.rsplit_once('.').map_or("", |(_, ext)| ext);
                Some(match next.strip_suffix(&format!(".{extension}")) {
                    Some(bare) if omitted && !extension.is_empty() => bare.to_string(),
                    _ => next,
                })
            };
            let direct = resolve(root, name).is_some();
            let next = if direct {
                target(root)
            } else if command == "includegraphics" {
                folders
                    .iter()
                    .find(|folder| resolve(&root.join(folder), name).is_some())
                    // Si lo que se mueve es la carpeta de `\graphicspath`, ya se corrige allí.
                    .filter(|folder| moved(folder.trim_end_matches('/'), from, to).is_none())
                    .and_then(|folder| target(&root.join(folder)))
            } else {
                None
            };
            edits.extend(next.map(|next| (piece, next)));
        }
    }
    edits.sort_by_key(|(at, _)| at.start);
    let count = edits.len();
    let mut out = text.to_string();
    for (at, next) in edits.into_iter().rev() {
        out.replace_range(at, &next);
    }
    (out, count)
}

/// Órdenes de `names` en el texto, con el tramo de su argumento (sin las llaves).
fn loaded<'a>(
    text: &'a str,
    names: &'a [&'a str],
) -> impl Iterator<Item = (&'a str, Range<usize>)> {
    text.match_indices('\\').filter_map(move |(at, _)| {
        let rest = &text[at + 1..];
        let end = rest
            .find(|c: char| !c.is_ascii_alphabetic())
            .unwrap_or(rest.len());
        let name = *names.iter().find(|name| **name == &rest[..end])?;
        let mut position = at + 1 + end;
        position += usize::from(text[position..].starts_with('*'));
        loop {
            let rest = &text[position..];
            position += rest.len() - rest.trim_start().len();
            let open = text[position..].chars().next()?;
            let length = balanced(&text[position..])?;
            if open == '{' {
                return Some((name, position + 1..position + length - 1));
            }
            position += length;
        }
    })
}

/// Largo de lo que encierran los corchetes o llaves con que empieza `text`, incluidos.
fn balanced(text: &str) -> Option<usize> {
    let close = match text.chars().next()? {
        '{' => '}',
        '[' => ']',
        _ => return None,
    };
    let mut depth = 0;
    for (at, c) in text.char_indices() {
        match c {
            '{' | '[' => depth += 1,
            '}' | ']' => {
                depth -= 1;
                if depth == 0 {
                    return (c == close).then_some(at + 1);
                }
            }
            _ => {}
        }
    }
    None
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn al_mover_un_archivo_se_corrige_donde_se_carga() {
        let root = std::env::temp_dir().join(format!("openleaf-mover-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        for folder in ["figuras", "partes", "vacia/dentro"] {
            fs::create_dir_all(root.join(folder)).unwrap();
        }
        for file in [
            "figuras/foto.png",
            "figuras/foto-2.png",
            "partes/uno.tex",
            "refs.bib",
            "estilo.sty",
        ] {
            fs::write(root.join(file), "x").unwrap();
        }
        let relink = |text: &str, from: &str, to: &str| super::relink(&root, text, from, to);

        // Con y sin extensión, con opciones y espacios; el texto que coincide no se toca.
        let text = "\\section{foto}\n\\includegraphics*[width={2cm}]\n {figuras/foto}\\includegraphics{./figuras/foto.png}\\includegraphics{figuras/foto-2}";
        let (next, count) = relink(text, "figuras/foto.png", "img/yo.png");
        assert_eq!(count, 2);
        assert_eq!(
            next,
            "\\section{foto}\n\\includegraphics*[width={2cm}]\n {img/yo}\\includegraphics{img/yo.png}\\includegraphics{figuras/foto-2}"
        );
        // Si cambia la extensión, se escribe.
        assert_eq!(
            relink(
                "\\includegraphics{figuras/foto}",
                "figuras/foto.png",
                "a.jpg"
            )
            .0,
            "\\includegraphics{a.jpg}"
        );

        // Una carpeta, y listas separadas por comas.
        assert_eq!(
            relink("\\input{partes/uno}", "partes", "capitulos/a").0,
            "\\input{capitulos/a/uno}"
        );
        assert_eq!(
            relink("\\bibliography{otra, refs}", "refs.bib", "bib/refs.bib").0,
            "\\bibliography{otra, bib/refs}"
        );
        assert_eq!(
            relink("\\usepackage{xcolor,estilo}", "estilo.sty", "mio.sty").0,
            "\\usepackage{xcolor,mio}"
        );

        // `\\graphicspath`: se corrige la carpeta o, si el archivo sale de ella, la orden.
        let text = "\\graphicspath{{figuras/}{otras/}}\\includegraphics{foto}";
        assert_eq!(
            relink(text, "figuras", "img").0,
            "\\graphicspath{{img/}{otras/}}\\includegraphics{foto}"
        );
        assert_eq!(
            relink(text, "figuras/foto.png", "foto3.png").0,
            "\\graphicspath{{figuras/}{otras/}}\\includegraphics{foto3}"
        );
        // Sin cerrar no se rompe.
        assert_eq!(
            relink("\\includegraphics{figuras/foto", "figuras", "x").1,
            0
        );

        // Las carpetas vacías viajan en el `.leaf`.
        fs::write(
            root.join("main.tex"),
            "\\documentclass{article}\\begin{document}\\end{document}",
        )
        .unwrap();
        let leaf = root.join("a.leaf");
        write(
            &leaf,
            "main.tex",
            "\\documentclass{article}\\begin{document}\\end{document}",
            &Contents::Files(&all_files(&root)),
        )
        .unwrap();
        extract(&leaf, &root.join("otra"), false).unwrap();
        assert!(root.join("otra/vacia/dentro").is_dir());
        let (listed, partial) = folder_files(&root.join("otra"));
        assert!(!partial && listed.iter().any(|(name, _)| name == "vacia/dentro/"));
        let _ = fs::remove_dir_all(root);
    }
}
