//! Lo que 0.3 sabía de la persona (F6): sus proyectos recientes, los de `workspace/` y el tema.
//! Se importa una sola vez; 0.3 no se toca, así que volver atrás sigue siendo posible.

use std::env;
use std::fs;
use std::path::{Path, PathBuf};

use lsx_core::config::Settings;
use lsx_core::root::PortableRoot;

use crate::library::{Entry, Library, now};

/// Marca de que ya se importó.
const DONE: &str = "importado-0.3";

/// Raíces de 0.3 candidatas: la indicada, junto al programa (actualización en el mismo sitio) o
/// la instalación de siempre. En pruebas (`OPENLEAF_DATA`) nunca la de la persona.
fn roots() -> Vec<PathBuf> {
    if let Some(root) = env::var_os("OPENLEAF_ROOT") {
        return vec![PathBuf::from(root)];
    }
    let beside = env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf));
    let installed = env::var_os("LOCALAPPDATA")
        .map(|dir| PathBuf::from(dir).join("OpenLeaf"))
        .filter(|_| env::var_os("OPENLEAF_DATA").is_none());
    beside.into_iter().chain(installed).collect()
}

/// Archivo principal de un proyecto de 0.3: `main.tex` o el `.tex` con `\documentclass`.
fn main_file(folder: &Path) -> Option<PathBuf> {
    let main = folder.join("main.tex");
    if main.is_file() {
        return Some(main);
    }
    let mut found: Vec<PathBuf> = fs::read_dir(folder)
        .ok()?
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            path.extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("tex"))
        })
        .filter(|path| fs::read_to_string(path).is_ok_and(|text| text.contains("\\documentclass")))
        .collect();
    found.sort();
    found.into_iter().next()
}

/// Proyectos de una raíz de 0.3, el más reciente primero.
fn projects(root: &Path) -> Vec<PathBuf> {
    let portable = PortableRoot::from_dir(root);
    let mut folders = Vec::new();
    if Settings::path(&portable).is_file() {
        let (settings, _) = Settings::load(&portable);
        for known in settings.project.last.iter().chain(&settings.project.recent) {
            let path = PathBuf::from(known);
            folders.push(if path.is_absolute() {
                path
            } else {
                root.join(path)
            });
        }
    }
    if let Ok(entries) = fs::read_dir(root.join("workspace")) {
        let mut rest: Vec<PathBuf> = entries
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| path.is_dir())
            .collect();
        rest.sort();
        folders.extend(rest);
    }
    let mut seen = Vec::new();
    folders
        .into_iter()
        .filter_map(|folder| {
            if folder
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("tex"))
            {
                return folder.is_file().then_some(folder);
            }
            main_file(&folder)
        })
        .filter(|main| {
            let new = !seen.contains(main);
            seen.push(main.clone());
            new
        })
        .collect()
}

/// Importa una vez. Devuelve el tema de 0.3 (`light`, `dark` o `system`) si lo había.
pub fn import(library: &mut Library) -> Option<String> {
    let marker = library.root().join(DONE);
    if marker.exists() {
        return None;
    }
    let mut theme = None;
    for root in roots() {
        if !root.join("config").is_dir() && !root.join("workspace").is_dir() {
            continue;
        }
        let portable = PortableRoot::from_dir(&root);
        if Settings::path(&portable).is_file() {
            let (settings, _) = Settings::load(&portable);
            theme = Some(settings.ui.theme.to_lowercase())
                .filter(|theme| ["light", "dark", "system"].contains(&theme.as_str()));
        }
        // El primero de la lista es el más reciente.
        let found = projects(&root);
        for (order, main) in found.into_iter().enumerate() {
            if library.find_path(&main).is_some() {
                continue;
            }
            let name = main
                .parent()
                .and_then(|folder| folder.file_name())
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_else(|| "Documento".into());
            let _ = library.upsert(Entry {
                id: Library::new_id(),
                name,
                path: Some(main),
                modified: now().saturating_sub(order as u64 + 1),
                favorite: false,
                pending: false,
            });
        }
        break;
    }
    let _ = fs::write(&marker, "");
    theme
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn los_proyectos_de_0_3_pasan_a_recientes_una_sola_vez() {
        let base = env::temp_dir().join(format!("openleaf-migracion-{}", std::process::id()));
        let root = base.join("raiz");
        let cv = root.join("workspace").join("cv");
        let tesis = root.join("workspace").join("tesis");
        fs::create_dir_all(&cv).unwrap();
        fs::create_dir_all(&tesis).unwrap();
        fs::create_dir_all(root.join("workspace").join("vacia")).unwrap();
        fs::write(cv.join("main.tex"), "\\documentclass{article}").unwrap();
        fs::write(tesis.join("notas.tex"), "% sin clase").unwrap();
        fs::write(tesis.join("tesis.tex"), "\\documentclass{book}").unwrap();
        fs::create_dir_all(root.join("config")).unwrap();
        fs::write(
            root.join("config").join("settings.json"),
            r#"{"project":{"recent":["workspace/tesis"]},"ui":{"theme":"dark"}}"#,
        )
        .unwrap();

        let found = projects(&root);
        assert_eq!(found, vec![tesis.join("tesis.tex"), cv.join("main.tex")]);

        // SAFETY: la prueba no lee variables desde otros hilos.
        unsafe { env::set_var("OPENLEAF_ROOT", &root) };
        let mut library = Library::open(base.join("datos"));
        assert_eq!(import(&mut library).as_deref(), Some("dark"));
        assert_eq!(library.entries().len(), 2);
        assert_eq!(import(&mut library), None, "solo la primera vez");
        assert_eq!(library.entries().len(), 2);
        unsafe { env::remove_var("OPENLEAF_ROOT") };
        let _ = fs::remove_dir_all(base);
    }
}
