//! Documento abierto: edición, guardado, recuperación y conflictos con el disco.

use std::fs;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io;
use std::path::{Path, PathBuf};

use lsx_document::{Document, HeadingStyle, ListStyle, Settings};
use serde::Serialize;
use serde_json::Value;

use crate::flow::Metrics;
use crate::library::{Entry, Library, display_name, now, write_atomic};
use crate::package::{self, Contents, Package};
use crate::templates;

/// Error con un mensaje listo para mostrar.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AppError {
    /// `conflict` cuando el archivo cambió fuera de la app; `other` en el resto.
    pub kind: &'static str,
    pub message: String,
}

impl AppError {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            kind: "other",
            message: message.into(),
        }
    }

    pub fn io(action: &str, path: &Path, error: &io::Error) -> Self {
        Self::new(format!("No se pudo {action} «{}»: {error}", path.display()))
    }
}

pub type Result<T> = std::result::Result<T, AppError>;

/// Estado que muestra la página.
#[derive(Debug, Clone, Serialize)]
pub struct DocumentInfo {
    pub id: String,
    pub name: String,
    pub path: Option<PathBuf>,
    /// Todo lo escrito está en `path`.
    pub saved: bool,
    /// Cerrar ahora perdería algo: hay que preguntar.
    pub unsaved: bool,
    /// Nombre del archivo principal.
    pub main: String,
    /// Se abrió con cambios rescatados de una sesión anterior.
    pub recovered: bool,
    pub layout: Layout,
}

/// Archivo `name` de `folder`, si la ruta no se sale de ella.
pub fn inside(folder: &Path, name: &str) -> Option<PathBuf> {
    let safe = !name.is_empty()
        && Path::new(name)
            .components()
            .all(|part| matches!(part, std::path::Component::Normal(_)));
    safe.then(|| folder.join(name))
}

/// Aspecto que se deduce del preámbulo.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Layout {
    /// La clase tiene capítulos (cambia la numeración de los títulos).
    pub chapters: bool,
    /// Diapositivas: se ven mejor en la vista de impresión.
    pub slides: bool,
    /// babel en español: «1.» en los títulos y viñetas cuadradas.
    pub spanish: bool,
    /// Idioma del documento, si elige alguno.
    pub language: Option<String>,
    /// Letra: `modern`, `times`, `helvetica` u `other`.
    pub font: Option<String>,
    /// Títulos con el aspecto que les da el propio documento (`titlesec`).
    pub headings: Vec<HeadingStyle>,
    /// Listas con los espacios que fija el propio documento (`enumitem`).
    pub lists: Option<ListStyle>,
    /// Cuerpo de la clase, si se puede cambiar.
    pub size: Option<u8>,
    pub spacing: Option<String>,
    /// Estimación hasta que la primera compilación da las medidas reales.
    pub metrics: Metrics,
    pub left: f32,
    pub top: f32,
}

impl Layout {
    fn read(document: &Document) -> Self {
        let Settings {
            language,
            font: family,
            size,
            spacing,
            paper,
            orientation,
            margins,
            ..
        } = document.settings();
        // Ancho y alto del papel en puntos TeX.
        let (short, long) = match paper.as_deref() {
            Some("a5") => (421.1, 597.5),
            Some("b5") => (500.8, 711.3),
            Some("letter") => (614.3, 794.97),
            Some("legal") => (614.3, 1011.78),
            Some("executive") => (523.96, 722.7),
            _ => (597.5, 845.0),
        };
        let paper_width = if orientation.as_deref() == Some("landscape") {
            long
        } else {
            short
        };
        let stretch: f32 = spacing
            .as_ref()
            .and_then(|value| value.parse().ok())
            .unwrap_or(1.0);
        let source = document.source();
        let preamble = source.split("\\begin{document}").next().unwrap_or_default();
        let class = preamble
            .lines()
            .find(|line| line.trim_start().starts_with("\\documentclass"))
            .unwrap_or_default();
        // Anchos de texto por defecto de las clases estándar en A4.
        let (font, line, indent, list, default_width) = if class.contains("12pt") {
            (12.0, 14.5, 17.62, 29.37, 390.0)
        } else if class.contains("11pt") {
            (10.95, 13.6, 17.0, 27.37, 360.0)
        } else {
            (10.0, 12.0, 15.0, 25.0, 345.0)
        };
        // Márgenes en puntos: arriba, abajo, izquierda y derecha.
        let margin: Option<Vec<f32>> = margins
            .as_deref()
            .filter(|margins| !margins.is_empty())
            .and_then(|margins| {
                margins
                    .split(',')
                    .map(|cm| cm.parse::<f32>().ok().map(|cm| cm * 28.4528))
                    .collect()
            });
        let width = margin
            .as_ref()
            .map(|margin| paper_width - margin[2] - margin[3])
            .filter(|width| *width > 150.0)
            .unwrap_or(default_width);
        let spaced = preamble.contains("\\setlength{\\parindent}{0pt}");
        Self {
            chapters: ["{report}", "{book}", "{scrreprt}", "{scrbook}", "{memoir}"]
                .iter()
                .any(|name| class.contains(name)),
            slides: class.contains("{beamer}"),
            metrics: Metrics {
                width,
                indent: if spaced { 0.0 } else { indent },
                skip: if spaced { 0.8 * font } else { 0.0 },
                line: line * stretch,
                font,
                list,
                sublist: list * 0.88,
                ..Metrics::default()
            },
            left: margin
                .as_ref()
                .map_or((paper_width - width) / 2.0, |margin| margin[2]),
            // Las clases estándar dejan sitio para una cabecera.
            top: margin.as_ref().map_or(127.3, |margin| margin[0]),
            spanish: language.as_deref() == Some("es"),
            language,
            font: family,
            headings: document.heading_styles(),
            lists: document.list_style(),
            size,
            spacing,
        }
    }
}

/// Último contenido conocido del archivo en disco.
struct Disk {
    text: String,
    /// Cambia si cambia el archivo, incluidos los recursos de un paquete.
    stamp: u64,
}

/// Documento abierto.
pub struct Session {
    id: String,
    name: String,
    path: Option<PathBuf>,
    document: Document,
    disk: Option<Disk>,
    /// Texto de la plantilla: un documento nuevo sin tocar se cierra sin preguntar.
    pristine: Option<String>,
    recovered: bool,
    /// Archivo principal dentro de `files`, con `/`.
    main: String,
    /// Carpeta con las imágenes y demás archivos.
    files: PathBuf,
    /// Se han añadido archivos que el `.leaf` guardado aún no tiene.
    added: bool,
}

/// Archivo del documento, para «Vista → Archivos del documento».
#[derive(Debug, Serialize)]
pub struct FileInfo {
    pub name: String,
    pub size: u64,
    pub text: bool,
}

impl FileInfo {
    pub fn of(name: &str, path: &Path) -> Self {
        Self {
            size: path.metadata().map_or(0, |data| data.len()),
            text: Path::new(name).extension().is_some_and(|ext| {
                TEXT_FILES
                    .iter()
                    .any(|known| ext.eq_ignore_ascii_case(known))
            }),
            name: name.to_string(),
        }
    }
}

const TEXT_FILES: [&str; 9] = ["tex", "bib", "sty", "cls", "bst", "txt", "csv", "md", "dat"];

fn read_disk(path: &Path) -> Result<(Disk, String)> {
    if package::is_package(path) {
        let Package { main, text, stamp } = package::read(path)?;
        return Ok((Disk { text, stamp }, main));
    }
    let text = read(path)?;
    let mut hasher = DefaultHasher::new();
    text.hash(&mut hasher);
    let stamp = hasher.finish();
    let main = path.file_name().unwrap_or_default().to_string_lossy();
    Ok((Disk { text, stamp }, main.into_owned()))
}

impl Session {
    /// Documento nuevo. No aparece en la biblioteca hasta que se edita.
    pub fn from_template(template: &str, name: String, library: &Library) -> Result<Self> {
        let id = Library::new_id();
        let files = library.files(&id);
        let included = templates::INCLUDED.iter().find(|(id, ..)| *id == template);
        let (main, text) = if let Some((_, _, text)) = included {
            ("main.tex".to_string(), text.replace("\r\n", "\n"))
        } else {
            let file = templates::folder(library, template)
                .ok_or_else(|| AppError::new("Esa plantilla no existe."))?
                .join("template.leaf");
            package::extract(&file, &files, false)?;
            let Package { main, text, .. } = package::read(&file)?;
            (main, text)
        };
        Ok(Self {
            id,
            name,
            path: None,
            document: parse(text.clone())?,
            disk: None,
            pristine: Some(text),
            recovered: false,
            main,
            files,
            added: false,
        })
    }

    /// Abre un `.leaf`, un zip con LaTeX o un `.tex`, y recupera lo que quedara sin guardar.
    /// Un capítulo suelto abre el documento que lo incluye.
    pub fn open(path: &Path, library: &mut Library) -> Result<Self> {
        let mut path = path.to_path_buf();
        let (mut disk, mut main) = read_disk(&path)?;
        if !disk.text.contains("\\begin{document}")
            && let Some(whole) = package::main_of(&path, &disk.text)
        {
            (disk, main) = read_disk(&whole)?;
            path = whole;
        }
        let known = library.find_path(&path).cloned();
        let recovery = known
            .as_ref()
            .filter(|entry| entry.pending)
            .and_then(|entry| library.recovery(&entry.id))
            // En un paquete lo pendiente puede ser solo un capítulo o una imagen.
            .filter(|text| package::is_package(&path) || *text != disk.text);
        let recovered = recovery.is_some();
        let id = known
            .as_ref()
            .map_or_else(Library::new_id, |entry| entry.id.clone());
        let document = parse(recovery.unwrap_or_else(|| disk.text.clone()))?;
        let files = if package::is_package(&path) {
            let files = library.files(&id);
            package::extract(&path, &files, recovered)?;
            files
        } else {
            path.parent().unwrap_or(&path).to_path_buf()
        };
        let added = recovered && package::is_package(&path);
        let session = Self {
            id,
            name: display_name(&path),
            path: Some(path),
            document,
            disk: Some(disk),
            pristine: None,
            recovered,
            main,
            files,
            added,
        };
        session.record(library)?;
        Ok(session)
    }

    /// Reabre un borrador sin guardar.
    pub fn open_draft(entry: &Entry, library: &Library) -> Result<Self> {
        let text = library
            .recovery(&entry.id)
            .ok_or_else(|| AppError::new("No se encuentra el borrador."))?;
        Ok(Self {
            id: entry.id.clone(),
            name: entry.name.clone(),
            path: None,
            document: parse(text)?,
            disk: None,
            pristine: None,
            recovered: false,
            main: "main.tex".into(),
            files: library.files(&entry.id),
            added: false,
        })
    }

    pub fn id(&self) -> &str {
        &self.id
    }

    pub fn path(&self) -> Option<&Path> {
        self.path.as_deref()
    }

    /// Archivo principal dentro de [`Self::files`].
    pub fn main(&self) -> &str {
        &self.main
    }

    pub fn files(&self) -> &Path {
        &self.files
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    pub fn source(&self) -> &str {
        self.document.source()
    }

    pub fn document(&self) -> &Document {
        &self.document
    }

    pub fn page(&self) -> Value {
        self.document.to_pm()
    }

    fn is_saved(&self) -> bool {
        self.disk
            .as_ref()
            .is_some_and(|disk| disk.text == self.source())
            && !self.added
    }

    /// Añade un archivo a la carpeta `folder` del documento sin pisar otro. Devuelve su ruta
    /// relativa, con `/`, para usarla en el LaTeX.
    pub fn add_file(&mut self, folder: &str, name: &str, bytes: &[u8]) -> Result<String> {
        let path = Path::new(name);
        let stem = safe_name(&path.file_stem().unwrap_or_default().to_string_lossy());
        let stem = if stem.is_empty() {
            "archivo".to_string()
        } else {
            stem
        };
        let extension = path
            .extension()
            .map(|ext| ext.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();
        let dir = if folder.is_empty() {
            self.files.clone()
        } else {
            self.resource(folder)
                .ok_or_else(|| AppError::new("Esa carpeta no es válida."))?
        };
        fs::create_dir_all(&dir).map_err(|error| AppError::io("crear", &dir, &error))?;
        let file = (1..)
            .map(|n| {
                let stem = if n == 1 {
                    stem.clone()
                } else {
                    format!("{stem}-{n}")
                };
                if extension.is_empty() {
                    stem
                } else {
                    format!("{stem}.{extension}")
                }
            })
            .find(|file| !dir.join(file).exists())
            .unwrap_or_default();
        let target = dir.join(&file);
        fs::write(&target, bytes).map_err(|error| AppError::io("guardar", &target, &error))?;
        self.added |= self.packaged();
        Ok(if folder.is_empty() {
            file
        } else {
            format!("{folder}/{file}")
        })
    }

    /// Escribe un archivo del documento con ese nombre exacto (un adjunto del asistente).
    pub fn put_file(&mut self, name: &str, bytes: &[u8]) -> Result<()> {
        let target = self
            .resource(name)
            .ok_or_else(|| AppError::new("Ese nombre de archivo no es válido."))?;
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|error| AppError::io("crear", parent, &error))?;
        }
        fs::write(&target, bytes).map_err(|error| AppError::io("guardar", &target, &error))?;
        self.added |= self.packaged();
        Ok(())
    }

    /// Escribe un archivo de texto del documento, como la bibliografía.
    pub fn write_file(&mut self, name: &str, text: &str) -> Result<()> {
        let target = self
            .resource(name)
            .ok_or_else(|| AppError::new("Ese nombre de archivo no es válido."))?;
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|error| AppError::io("crear", parent, &error))?;
        }
        write_atomic(&target, text).map_err(|error| AppError::io("guardar", &target, &error))?;
        self.added |= self.packaged();
        Ok(())
    }

    /// Ruta de un archivo del documento, sin salir de su carpeta.
    pub fn resource(&self, name: &str) -> Option<PathBuf> {
        inside(&self.files, name)
    }

    /// Los recursos viajan dentro de un `.leaf` (o del borrador), no en una carpeta ajena.
    pub fn packaged(&self) -> bool {
        self.path.as_deref().is_none_or(package::is_package)
    }

    /// Han cambiado los archivos que acompañan al texto: hay que guardarlos otra vez.
    pub fn touched(&mut self) {
        self.added |= self.packaged();
    }

    /// Ruta del archivo principal dentro del documento.
    pub fn main_file(&self) -> &str {
        &self.main
    }

    pub fn info(&self) -> DocumentInfo {
        let source = self.source();
        DocumentInfo {
            id: self.id.clone(),
            name: self.name.clone(),
            path: self.path.clone(),
            saved: self.is_saved(),
            unsaved: !self.is_saved() && self.pristine.as_deref() != Some(source),
            main: self.main.rsplit('/').next().unwrap_or_default().into(),
            recovered: self.recovered,
            layout: Layout::read(&self.document),
        }
    }

    /// Aplica la página editada y la deja a salvo: en el archivo si `autosave`, y si no en
    /// la copia de recuperación. Devuelve `true` si cambió el LaTeX.
    /// `reference`: propuesta del asistente que se está aceptando en la página; lo que venga
    /// de ella se escribe como está allí.
    pub fn apply(
        &mut self,
        page: &Value,
        reference: Option<&str>,
        autosave: bool,
        library: &mut Library,
    ) -> Result<bool> {
        let changed = self
            .document
            .apply_pm_from(page, reference)
            .map_err(|error| AppError::new(error.to_string()))?;
        if changed {
            // Primero la copia: aunque falle el guardado, nada se pierde.
            library
                .write_recovery(&self.id, self.source())
                .map_err(|error| AppError::new(format!("No se pudo proteger el texto: {error}")))?;
            self.record(library)?;
        }
        if autosave && self.path.is_some() && !self.is_saved() {
            self.save(false, library)?;
        }
        Ok(changed)
    }

    /// Pone a salvo los cambios en los demás archivos, como se hace con los del texto.
    pub fn store(&mut self, autosave: bool, library: &mut Library) -> Result<()> {
        if self.is_saved() {
            return Ok(());
        }
        library
            .write_recovery(&self.id, self.source())
            .map_err(|error| AppError::new(format!("No se pudo proteger el texto: {error}")))?;
        self.record(library)?;
        if autosave && self.path.is_some() {
            self.save(false, library)?;
        }
        Ok(())
    }

    /// Sustituye el texto entero (vista de código o asistente). Devuelve si cambió.
    pub fn set_source(
        &mut self,
        text: &str,
        autosave: bool,
        library: &mut Library,
    ) -> Result<bool> {
        if text == self.source() {
            return Ok(false);
        }
        self.document = parse(text.to_string())?;
        library
            .write_recovery(&self.id, self.source())
            .map_err(|error| AppError::new(format!("No se pudo proteger el texto: {error}")))?;
        self.record(library)?;
        if autosave && self.path.is_some() && !self.is_saved() {
            self.save(false, library)?;
        }
        Ok(true)
    }

    /// Escribe en `path`. Sin `force` se niega si otro programa cambió el archivo.
    pub fn save(&mut self, force: bool, library: &mut Library) -> Result<()> {
        let path = self
            .path
            .clone()
            .ok_or_else(|| AppError::new("El documento aún no tiene ubicación."))?;
        let package = package::is_package(&path);
        let exists = path.exists();
        if !force && exists {
            let now = if package {
                package::stamp(&path)?
            } else {
                read_disk(&path)?.0.stamp
            };
            if self.disk.as_ref().is_some_and(|disk| disk.stamp != now) {
                return Err(AppError {
                    kind: "conflict",
                    message: "Otro programa ha modificado este archivo.".into(),
                });
            }
        }
        if package {
            let all;
            let contents = if exists && !self.added {
                Contents::Package(&path)
            } else {
                all = package::all_files(&self.files);
                Contents::Files(&all)
            };
            package::write(&path, &self.main, self.source(), &contents)?;
        } else {
            write_atomic(&path, self.source())
                .map_err(|error| AppError::io("guardar", &path, &error))?;
        }
        self.written(&path)?;
        self.record(library)
    }

    /// Lo que hay en `path` es lo que muestra la página.
    fn written(&mut self, path: &Path) -> Result<()> {
        self.disk = Some(read_disk(path)?.0);
        self.added = false;
        self.pristine = None;
        self.recovered = false;
        Ok(())
    }

    /// Archivos que acompañan al texto. De una carpeta ajena, solo los que usa el documento.
    /// `folder` es la de trabajo, donde quedó la última compilación.
    fn contents(&self, folder: &Path) -> Vec<(String, PathBuf)> {
        if self.path.as_deref().is_none_or(package::is_package) {
            return package::all_files(&self.files);
        }
        let recorded = folder
            .join("build")
            .join(Path::new(&self.main).with_extension("fls"));
        package::used_files(&self.files, &self.main, self.source(), &recorded)
    }

    /// Escribe una copia completa en `target`, sin cambiar de documento.
    pub fn export(&self, target: &Path, library: &Library) -> Result<()> {
        let files = self.contents(&library.folder(&self.id));
        package::write(target, &self.main, self.source(), &Contents::Files(&files))
    }

    /// Primer guardado o «Guardar como»: crea `parent/name.leaf` con todos sus recursos.
    pub fn save_as(&mut self, parent: &Path, name: &str, library: &mut Library) -> Result<()> {
        let name = name.trim();
        let name = valid_name(name.strip_suffix(".leaf").unwrap_or(name))?;
        let path = parent.join(format!("{name}.leaf"));
        if path.exists() {
            return Err(AppError::new(format!(
                "Ya existe un documento llamado «{name}» en esa ubicación."
            )));
        }
        fs::create_dir_all(parent).map_err(|error| AppError::io("crear", parent, &error))?;
        self.export(&path, library)?;
        // «Guardar como» deja el original como entrada propia.
        let id = if self.path.is_some() {
            Library::new_id()
        } else {
            self.id.clone()
        };
        let files = library.files(&id);
        package::extract(&path, &files, false)?;
        self.id = id;
        self.files = files;
        self.written(&path)?;
        self.path = Some(path);
        self.name = name.to_string();
        self.record(library)
    }

    pub fn list_files(&self, library: &Library) -> Vec<FileInfo> {
        let main = FileInfo {
            name: self.main.clone(),
            size: self.source().len() as u64,
            text: true,
        };
        let others = self
            .contents(&library.folder(&self.id))
            .into_iter()
            .filter(|(name, _)| *name != self.main)
            .map(|(name, path)| FileInfo::of(&name, &path));
        std::iter::once(main).chain(others).collect()
    }

    /// Todos los archivos del documento con su contenido de ahora (copia para el asistente).
    pub fn all_files(&self, library: &Library) -> Vec<(String, Vec<u8>)> {
        let mut files = vec![(self.main.clone(), self.source().as_bytes().to_vec())];
        for (name, path) in self.contents(&library.folder(&self.id)) {
            if name != self.main
                && let Ok(bytes) = fs::read(&path)
            {
                files.push((name, bytes));
            }
        }
        files
    }

    /// Texto de uno de los archivos que lista [`Self::list_files`].
    pub fn file_text(&self, name: &str, library: &Library) -> Result<String> {
        if name == self.main {
            return Ok(self.source().to_string());
        }
        let files = self.contents(&library.folder(&self.id));
        // La bibliografía no aparece en el registro de LaTeX: se busca también en la carpeta.
        let path = files
            .into_iter()
            .find(|(known, _)| known == name)
            .map(|(_, path)| path)
            .or_else(|| self.resource(name).filter(|path| path.is_file()))
            .ok_or_else(|| AppError::new("Ese archivo ya no está en el documento."))?;
        read(&path)
    }

    /// Descarta lo no guardado: borra el borrador o vuelve a lo que hay en el archivo.
    pub fn discard(&self, library: &mut Library) -> Result<()> {
        if self.path.is_some() {
            library.forget_pending(&self.id)
        } else {
            library.remove(&self.id)
        }
        .map_err(|error| AppError::new(format!("No se pudo actualizar la lista: {error}")))
    }

    /// Descarta lo no guardado y vuelve a leer el archivo.
    pub fn reload(&mut self, library: &mut Library) -> Result<()> {
        let path = self
            .path
            .clone()
            .ok_or_else(|| AppError::new("El documento aún no tiene ubicación."))?;
        let (disk, main) = read_disk(&path)?;
        self.document = parse(disk.text.clone())?;
        if package::is_package(&path) {
            package::extract(&path, &self.files, false)?;
        }
        (self.disk, self.main) = (Some(disk), main);
        self.recovered = false;
        self.added = false;
        self.record(library)
    }

    fn record(&self, library: &mut Library) -> Result<()> {
        let favorite = library.get(&self.id).is_some_and(|entry| entry.favorite);
        library
            .upsert(Entry {
                id: self.id.clone(),
                name: self.name.clone(),
                path: self.path.clone(),
                modified: now(),
                favorite,
                pending: !self.is_saved(),
            })
            .map_err(|error| AppError::new(format!("No se pudo actualizar la lista: {error}")))
    }
}

fn read(path: &Path) -> Result<String> {
    fs::read_to_string(path).map_err(|error| {
        if error.kind() == io::ErrorKind::InvalidData {
            AppError::new(format!("«{}» no está en UTF-8.", path.display()))
        } else {
            AppError::io("abrir", path, &error)
        }
    })
}

/// Página de un texto que no se aplica.
/// Con el aspecto que tendría.
pub fn page_of(text: &str) -> Result<Value> {
    let document = parse(text.to_string())?;
    Ok(serde_json::json!({
        "page": document.to_pm(),
        "layout": Layout::read(&document),
    }))
}

fn parse(text: String) -> Result<Document> {
    Document::parse(text).map_err(|_| {
        AppError::new(
            "Este archivo no es un documento completo: le falta \\begin{document}. \
             Abre el archivo principal.",
        )
    })
}

/// Comprueba que `name` sirva como archivo en Windows.
/// Nombre de archivo que LaTeX lee sin problemas: ASCII, sin espacios.
pub(crate) fn safe_name(name: &str) -> String {
    let mut out = String::new();
    for c in name.chars() {
        let c = match c {
            'á' | 'à' | 'ä' | 'â' | 'Á' | 'À' | 'Ä' | 'Â' => 'a',
            'é' | 'è' | 'ë' | 'ê' | 'É' | 'È' | 'Ë' | 'Ê' => 'e',
            'í' | 'ì' | 'ï' | 'î' | 'Í' | 'Ì' | 'Ï' | 'Î' => 'i',
            'ó' | 'ò' | 'ö' | 'ô' | 'Ó' | 'Ò' | 'Ö' | 'Ô' => 'o',
            'ú' | 'ù' | 'ü' | 'û' | 'Ú' | 'Ù' | 'Ü' | 'Û' => 'u',
            'ñ' | 'Ñ' => 'n',
            'ç' | 'Ç' => 'c',
            c if c.is_ascii_alphanumeric() => c.to_ascii_lowercase(),
            _ => '-',
        };
        if !(c == '-' && (out.is_empty() || out.ends_with('-'))) {
            out.push(c);
        }
    }
    out.trim_end_matches('-').chars().take(60).collect()
}

pub fn valid_name(name: &str) -> Result<&str> {
    let name = name.trim();
    let device = name
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    let reserved = matches!(device.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (device.len() == 4
            && (device.starts_with("COM") || device.starts_with("LPT"))
            && device.ends_with(|c: char| c.is_ascii_digit()));
    if name.is_empty() {
        Err(AppError::new("Escribe un nombre."))
    } else if reserved || name.ends_with('.') || name.len() > 120 {
        Err(AppError::new("Windows no admite ese nombre."))
    } else if name.contains(['\\', '/', ':', '*', '?', '"', '<', '>', '|'])
        || name.contains(char::is_control)
    {
        Err(AppError::new(
            "El nombre no puede contener \\ / : * ? \" < > |",
        ))
    } else {
        Ok(name)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Temporary(PathBuf);

    impl Temporary {
        fn new() -> Self {
            // Con nextest cada prueba es un proceso: el id solo puede repetirse entre ellos.
            let name = format!("openleaf-test-{}-{}", std::process::id(), Library::new_id());
            let path = std::env::temp_dir().join(name);
            fs::create_dir_all(&path).expect("crear carpeta");
            Self(path)
        }
    }

    impl Drop for Temporary {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn page(text: &str) -> Value {
        serde_json::json!({ "type": "doc", "content": [
            { "type": "paragraph", "attrs": { "align": null },
              "content": [{ "type": "text", "text": text }] }] })
    }

    fn blank(library: &Library) -> Session {
        Session::from_template("blank", "Documento1".into(), library).expect("plantilla")
    }

    #[test]
    fn las_plantillas_se_abren_como_pagina() {
        let temporary = Temporary::new();
        let library = Library::open(temporary.0.join("app"));
        for (id, ..) in templates::INCLUDED {
            let session = Session::from_template(id, "Documento1".into(), &library).expect(id);
            let info = session.info();
            assert!(!info.saved && !info.unsaved, "{id}");
            assert_eq!(
                info.layout.chapters,
                matches!(id, "report" | "thesis"),
                "{id}"
            );
        }
        assert!(Session::from_template("../x", String::new(), &library).is_err());
    }

    #[test]
    fn un_borrador_sobrevive_al_cierre_y_se_guarda_con_nombre() {
        let temporary = Temporary::new();
        let mut library = Library::open(temporary.0.join("app"));
        let mut session = blank(&library);
        assert!(library.entries().is_empty(), "sin editar no deja rastro");
        assert_eq!(
            session.apply(&page("Canción"), None, true, &mut library),
            Ok(true)
        );

        let mut library = Library::open(temporary.0.join("app"));
        let entry = library.entries()[0].clone();
        assert_eq!((entry.path.as_ref(), entry.pending), (None, true));
        let mut session = Session::open_draft(&entry, &library).expect("borrador");
        assert!(session.source().contains("Canción"));

        session
            .save_as(&temporary.0, "Mi informe", &mut library)
            .expect("guardar");
        assert!(session.info().saved);
        assert_eq!(library.entries().len(), 1);
        assert_eq!(library.entries()[0].name, "Mi informe");
        let package = package::read(&temporary.0.join("Mi informe.leaf")).expect("leer");
        assert_eq!(
            (package.main.as_str(), package.text.as_str()),
            ("main.tex", session.source())
        );
        let again = session.save_as(&temporary.0, "Mi informe", &mut library);
        assert!(again.is_err(), "no pisa un documento existente");
    }

    #[test]
    fn lo_cambiado_en_otros_archivos_tambien_se_guarda_y_se_recupera() {
        let temporary = Temporary::new();
        let mut library = Library::open(temporary.0.join("app"));
        let mut session = blank(&library);
        session.write_file("uno.tex", "original").expect("escribir");
        session
            .save_as(&temporary.0, "Libro", &mut library)
            .expect("guardar");
        let leaf = temporary.0.join("Libro.leaf");

        // Sin autoguardado cuenta como pendiente, y tras un cierre inesperado sigue ahí.
        session.write_file("uno.tex", "cambiado").expect("escribir");
        crate::tree::create(&mut session, "carpeta", true).expect("crear");
        crate::tree::rename(
            &mut session,
            &mut library,
            "uno.tex",
            "carpeta/dos.tex",
            false,
        )
        .expect("mover");
        session.store(false, &mut library).expect("proteger");
        assert!(session.info().unsaved);
        drop(session);
        let mut session = Session::open(&leaf, &mut library).expect("abrir");
        assert!(session.info().recovered);
        assert_eq!(
            session
                .file_text("carpeta/dos.tex", &library)
                .expect("leer"),
            "cambiado"
        );
        assert!(session.file_text("uno.tex", &library).is_err());

        // Con autoguardado llega al `.leaf` sin tocar el texto principal.
        session.store(true, &mut library).expect("guardar");
        assert!(session.info().saved);
        let session = Session::open(&leaf, &mut library).expect("abrir");
        assert!(!session.info().recovered);
        assert!(session.file_text("carpeta/dos.tex", &library).is_ok());

        // Nada sale de la carpeta ni pisa el principal.
        let mut session = session;
        for name in [
            "../x.tex",
            "a/../../x.tex",
            "main.tex",
            "c:x",
            "a%b.tex",
            "",
        ] {
            assert!(
                crate::tree::create(&mut session, name, false).is_err(),
                "{name}"
            );
        }
        assert!(crate::tree::removable(&session, "main.tex").is_err());
        assert!(crate::tree::removable(&session, "../Libro.leaf").is_err());
    }

    #[test]
    fn no_pisa_cambios_hechos_fuera() {
        let temporary = Temporary::new();
        let mut library = Library::open(temporary.0.join("app"));
        let mut session = blank(&library);
        let main = temporary.0.join("a.tex");
        fs::write(&main, session.source()).expect("crear");
        session = Session::open(&main, &mut library).expect("abrir");
        let outside = session.source().replace("11pt", "12pt");
        fs::write(&main, &outside).expect("cambio externo");

        let error = session
            .apply(&page("mío"), None, true, &mut library)
            .expect_err("conflicto");
        assert_eq!(error.kind, "conflict");
        assert_eq!(fs::read_to_string(&main).expect("leer"), outside);

        // Al reabrir se ofrece lo propio y se puede descartar.
        let mut session = Session::open(&main, &mut library).expect("abrir");
        assert!(session.info().recovered && session.source().contains("mío"));
        session.reload(&mut library).expect("descartar");
        assert_eq!(session.source(), outside);
        assert!(!library.entries()[0].pending);
    }

    #[test]
    fn el_paquete_conserva_los_recursos_y_detecta_cambios() {
        let temporary = Temporary::new();
        let mut library = Library::open(temporary.0.join("app"));
        let folder = temporary.0.join("proyecto");
        fs::create_dir_all(folder.join("partes")).expect("crear");
        let source = "\\documentclass{article}\n\\usepackage{propio}\n\\begin{document}\nHola\n\n\\input{partes/uno}\n\\end{document}\n";
        for (name, text) in [
            ("main.tex", source),
            ("propio.sty", "% estilo"),
            ("partes/uno.tex", "\\includegraphics[width=3cm]{foto}"),
            ("foto.png", "imagen"),
            ("ajeno.txt", "no es del documento"),
        ] {
            fs::write(folder.join(name), text).expect(name);
        }
        // Abrir un capítulo lleva al documento que lo incluye.
        let mut session =
            Session::open(&folder.join("partes/uno.tex"), &mut library).expect("abrir");
        assert_eq!(session.path(), Some(folder.join("main.tex").as_path()));
        session
            .save_as(&temporary.0, "Copia.leaf", &mut library)
            .expect("guardar");
        let names = |session: &Session, library: &Library| {
            let files = session.list_files(library);
            files.into_iter().map(|file| file.name).collect::<Vec<_>>()
        };
        let expected = ["main.tex", "foto.png", "partes/uno.tex", "propio.sty"];
        assert_eq!(names(&session, &library), expected);

        // Editar solo cambia el texto; el resto se copia tal cual.
        session
            .apply(&page("Adiós"), None, true, &mut library)
            .expect("editar");
        let copy = temporary.0.join("Copia.leaf");
        let mut again = Session::open(&copy, &mut library).expect("reabrir");
        assert!(again.source().contains("Adiós") && again.info().saved);
        assert_eq!(names(&again, &library), expected);
        assert_eq!(
            again.file_text("propio.sty", &library).as_deref(),
            Ok("% estilo")
        );
        assert!(again.file_text("../app/library.json", &library).is_err());

        // Otro programa cambia un recurso, no el texto: también es un conflicto.
        let changed = [("foto.png".to_string(), folder.join("ajeno.txt"))];
        package::write(
            &copy,
            "main.tex",
            again.source(),
            &Contents::Files(&changed),
        )
        .expect("cambio externo");
        let error = again
            .apply(&page("mío"), None, true, &mut library)
            .expect_err("conflicto");
        assert_eq!(error.kind, "conflict");
        again.save(true, &mut library).expect("forzar");
    }

    #[test]
    fn un_zip_no_escribe_fuera_de_su_carpeta() {
        let temporary = Temporary::new();
        let file = temporary.0.join("malo.leaf");
        let note = temporary.0.join("nota.txt");
        fs::write(&note, "x").expect("crear");
        let names = [
            "../fuera.txt",
            "a/../../fuera.txt",
            "C:/fuera.txt",
            "bien/nota.txt",
        ];
        let files = names.map(|name| (name.to_string(), note.clone()));
        package::write(&file, "main.tex", "x", &Contents::Files(&files)).expect("crear");
        let target = temporary.0.join("uno/dos");
        package::extract(&file, &target, false).expect("extraer");
        let found: Vec<_> = package::all_files(&temporary.0.join("uno"))
            .into_iter()
            .map(|(name, _)| name)
            .collect();
        assert!(found.contains(&"dos/bien/nota.txt".to_string()));
        assert!(
            found.iter().all(|name| name.starts_with("dos/")),
            "{found:?}"
        );
        assert!(!temporary.0.join("fuera.txt").exists());
    }

    #[test]
    fn descartar_borra_el_borrador_pero_no_el_archivo() {
        let temporary = Temporary::new();
        let mut library = Library::open(temporary.0.join("app"));
        let mut session = blank(&library);
        session
            .apply(&page("algo"), None, true, &mut library)
            .expect("editar");
        assert!(session.info().unsaved);
        session.discard(&mut library).expect("descartar");
        assert!(library.entries().is_empty());

        session = blank(&library);
        session
            .save_as(&temporary.0, "b", &mut library)
            .expect("guardar");
        session
            .apply(&page("otro"), None, false, &mut library)
            .expect("editar");
        assert!(library.entries()[0].pending);
        session.discard(&mut library).expect("descartar");
        let path = session.path().expect("ruta").to_path_buf();
        let session = Session::open(&path, &mut library).expect("abrir");
        assert!(!session.source().contains("otro") && !session.info().recovered);
    }

    #[test]
    fn nombres_no_validos() {
        for name in ["", "  ", "a/b", "..", "CON", "com1.txt", "a:b"] {
            assert!(valid_name(name).is_err(), "{name}");
        }
        assert_eq!(valid_name(" Año 2026 "), Ok("Año 2026"));
    }
}
