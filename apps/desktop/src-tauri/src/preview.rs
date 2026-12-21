//! Vista de impresión: compila una copia en la carpeta de trabajo y sirve sus páginas.

use std::collections::HashMap;
use std::env;
use std::fs;
use std::io;
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use camino::Utf8PathBuf;
use lsx_latex::{
    CompileController, CompileEvent, CompileOutcome, CompileStatus, DiagnosticKind,
    DiagnosticSeverity, LatexSettings, PackageInstallStage, TexLiveEngine, TexLivePaths, cut_pages,
};
use lsx_pdf::{PageBitmap, PdfRenderer};
use serde::Serialize;
use tauri::{AppHandle, Emitter, EventTarget};

use crate::flow::{self, Flow, Part};
use crate::session::Session;

/// Memoria máxima para páginas ya dibujadas.
const CACHE_BYTES: usize = 192 * 1024 * 1024;

/// Problema señalado por LaTeX.
#[derive(Debug, Clone, Serialize)]
pub struct Problem {
    message: String,
    line: Option<u32>,
    /// Archivo del documento donde está, si no es el principal.
    file: Option<String>,
    /// Paquete de LaTeX que falta y se puede instalar.
    package: Option<String>,
}

impl Problem {
    fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            line: None,
            file: None,
            package: None,
        }
    }
}

/// Estado enviado a la página con el evento `preview`.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum PreviewState {
    Running {
        id: String,
        /// Paquete que se está descargando.
        installing: Option<String>,
    },
    Ready {
        id: String,
        generation: u64,
        /// Tamaño de cada página en puntos PostScript.
        pages: Vec<(f32, f32)>,
        milliseconds: u64,
        /// Dónde quedó cada parte; falta si LaTeX no dejó los datos.
        flow: Option<Box<Flow>>,
        /// Número de cada etiqueta (`\ref`) y de cada cita (`\cite`), según el `.aux`.
        labels: HashMap<String, String>,
        citations: HashMap<String, String>,
        /// Hojas con contenido que no cabe y no se ve: número y centímetros que sobran.
        cut: Vec<(Option<u32>, f32)>,
    },
    Failed {
        id: String,
        problems: Vec<Problem>,
    },
    /// No hay una instalación de LaTeX.
    Unavailable {
        id: String,
    },
}

/// Última petición enviada al compilador.
struct Request {
    generation: u64,
    id: String,
    build: PathBuf,
    /// Nombre del archivo principal sin extensión.
    stem: String,
    parts: Arc<Vec<Part>>,
}

#[derive(Default)]
struct Current {
    request: Option<Request>,
    rendered: Option<(u64, Arc<PdfRenderer>)>,
    /// Último estado publicado, para quien empiece a escuchar tarde.
    state: Option<PreviewState>,
}

/// Compilador y último PDF correcto.
pub struct Preview {
    output: Output,
    controller: Option<CompileController>,
    current: Arc<Mutex<Current>>,
}

fn lock(current: &Mutex<Current>) -> std::sync::MutexGuard<'_, Current> {
    current.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Ventana que muestra el resultado.
#[derive(Clone)]
struct Output {
    app: AppHandle,
    window: String,
}

fn publish(output: &Output, current: &mut Current, state: PreviewState) {
    // Solo falla si la ventana ya se cerró.
    let _ = output.app.emit_to(
        EventTarget::webview_window(&output.window),
        "preview",
        &state,
    );
    current.state = Some(state);
}

/// Carpeta de los programas de TeX que usa la compilación.
pub fn tex_bin() -> Option<PathBuf> {
    find_tex().map(|paths| paths.bin.into_std_path_buf())
}

/// Carpetas donde TeX busca además de la actual y las de su instalación.
pub fn tex_inputs(styles: &Path) -> Vec<(String, String)> {
    ["TEXINPUTS", "BIBINPUTS", "BSTINPUTS"]
        .into_iter()
        .map(|name| {
            let inherited = env::var(name).unwrap_or_default();
            // El elemento vacío son las carpetas de la instalación: lo propio va detrás.
            (
                name.to_string(),
                format!(".;{inherited};;{}", styles.display()),
            )
        })
        .collect()
}

/// Ruta de `resources` que TeX sabe abrir. Con tildes o eñes encuentra el archivo, pero luego no
/// puede leerlo: se llega por un enlace de `folder`, relativo a la carpeta donde se compila.
fn plain_path(resources: &Path, folder: &Path) -> String {
    const LINK: &str = "recursos";
    let direct = resources.display().to_string();
    if direct.is_ascii() {
        return direct;
    }
    let link = folder.join(LINK);
    if fs::read_link(&link).ok().as_deref() != Some(resources) {
        // Quita el enlace, nunca lo que hay detrás: con una carpeta de verdad falla.
        let _ = fs::remove_dir(&link);
        if !junction(&link, resources) {
            return direct;
        }
    }
    format!("../{LINK}")
}

/// Crea una unión de carpetas, que no pide permisos como los enlaces simbólicos.
#[cfg(windows)]
fn junction(link: &Path, target: &Path) -> bool {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    std::process::Command::new("cmd")
        .raw_arg(format!(
            "/D /C mklink /J \"{}\" \"{}\"",
            link.display(),
            target.display()
        ))
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .is_ok_and(|done| done.status.success())
}

#[cfg(not(windows))]
fn junction(link: &Path, target: &Path) -> bool {
    std::os::unix::fs::symlink(target, link).is_ok()
}

/// TeX portable de OpenLeaf o, en su defecto, el que esté en `PATH`.
fn find_tex() -> Option<TexLivePaths> {
    if let Ok(paths) = TexLivePaths::detect() {
        return Some(paths);
    }
    let installed = env::var_os("LOCALAPPDATA")
        .map(|root| PathBuf::from(root).join("OpenLeaf").join("tex/bin/windows"));
    let path = env::var_os("PATH").unwrap_or_default();
    installed
        .into_iter()
        .chain(env::split_paths(&path))
        .find(|bin| bin.join("latexmk.exe").is_file())
        .and_then(|bin| Utf8PathBuf::from_path_buf(bin).ok())
        .map(TexLivePaths::from_bin)
}

impl Preview {
    pub fn new(app: AppHandle, window: String) -> Self {
        let output = Output { app, window };
        let current = Arc::new(Mutex::new(Current::default()));
        let controller = find_tex().map(|paths| {
            let controller = CompileController::with_settings(
                Arc::new(TexLiveEngine::new(paths)),
                &LatexSettings::default(),
            );
            let events = controller.subscribe();
            let (output, current) = (output.clone(), Arc::clone(&current));
            std::thread::spawn(move || {
                while let Ok(event) = events.recv_blocking() {
                    match event {
                        CompileEvent::Finished {
                            generation,
                            outcome,
                        } => finished(&output, &current, generation, &outcome),
                        CompileEvent::PackageInstall {
                            generation,
                            package,
                            stage,
                        } => {
                            let mut current = lock(&current);
                            let id = current
                                .request
                                .as_ref()
                                .filter(|request| request.generation == generation)
                                .map(|request| request.id.clone());
                            if let Some(id) = id {
                                let installing =
                                    (stage == PackageInstallStage::Started).then_some(package);
                                let state = PreviewState::Running { id, installing };
                                publish(&output, &mut current, state);
                            }
                        }
                        _ => {}
                    }
                }
            });
            controller
        });
        Self {
            output,
            controller,
            current,
        }
    }

    /// Compila el documento en `folder`, su carpeta de trabajo. `styles` tiene los paquetes que
    /// acompañan a la aplicación. Con `install` se descargan los que falten.
    pub fn submit(&self, session: &Session, folder: &Path, styles: &Path, install: bool) {
        let (id, document) = (session.id(), session.document());
        // El archivo principal puede estar en una subcarpeta del paquete.
        let path = session.files().join(session.main());
        let resources = path.parent().unwrap_or(session.files());
        let Some(controller) = &self.controller else {
            return self.publish(PreviewState::Unavailable { id: id.into() });
        };
        let build = folder.join("build");
        let main = build.join(path.file_name().unwrap_or_default());
        let stem = main
            .file_stem()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        let source = flow::instrument(document.source());
        let failed = |message: String| {
            self.publish(PreviewState::Failed {
                id: id.into(),
                problems: vec![Problem::new(message)],
            });
        };
        if let Err(error) = fs::create_dir_all(&build)
            .and_then(|()| mirror_folders(resources, &build))
            .and_then(|()| fs::write(&main, source))
        {
            return failed(format!("No se pudo preparar la vista previa: {error}"));
        }
        let (Ok(project), Ok(main)) = (
            Utf8PathBuf::from_path_buf(build.clone()),
            Utf8PathBuf::from_path_buf(main),
        ) else {
            return failed("La ruta del documento contiene caracteres no admitidos.".into());
        };
        let mut request = LatexSettings::default().request(project, main);
        // Instalar paquetes por red requiere que la persona lo pida.
        request.auto_install = install;
        // Una pasada de pdflatex basta casi siempre; latexmk solo si hace falta más.
        request.quick = !install;
        let resources = plain_path(resources, folder);
        for (name, value) in tex_inputs(styles) {
            let value = value.replacen(".;", &format!(".;{resources};"), 1);
            request.env.push((name, value));
        }
        // Con el cerrojo tomado, el resultado no puede llegar antes de anotar la petición.
        let mut current = lock(&self.current);
        let generation = controller.submit(request);
        current.request = Some(Request {
            generation,
            id: id.into(),
            build,
            stem,
            parts: Arc::new(flow::parts(document)),
        });
        let state = PreviewState::Running {
            id: id.into(),
            installing: None,
        };
        publish(&self.output, &mut current, state);
    }

    fn publish(&self, state: PreviewState) {
        publish(&self.output, &mut lock(&self.current), state);
    }

    pub fn state(&self) -> Option<PreviewState> {
        lock(&self.current).state.clone()
    }

    /// PDF de la última compilación correcta de `folder`.
    pub fn pdf(&self, folder: &Path) -> Option<PathBuf> {
        let current = lock(&self.current);
        let request = current.request.as_ref()?;
        let (rendered, _) = current.rendered.as_ref()?;
        if *rendered != request.generation || request.build != folder.join("build") {
            return None;
        }
        Some(request.build.join(format!("{}.pdf", request.stem)))
    }

    /// Fondo de una hoja entre dos alturas (puntos TeX), como un BMP de una fila: el color de
    /// cada columna si va de arriba abajo (una barra lateral), o blanco.
    pub fn bands(&self, generation: u64, page: u32, top: f32, bottom: f32) -> Option<Vec<u8>> {
        let renderer = match &lock(&self.current).rendered {
            Some((current, renderer)) if *current == generation => Arc::clone(renderer),
            _ => return None,
        };
        let bitmap = renderer.render_page(page, 1.0).ok()?;
        let row =
            |points: f32| ((points * 72.0 / 72.27).round().max(0.0) as u32).min(bitmap.height);
        let (top, bottom) = (row(top), row(bottom));
        if bitmap.width == 0 || bottom <= top + 2 {
            return None;
        }
        let strip = PageBitmap {
            rgba: background(&bitmap.rgba, bitmap.width, top..bottom),
            height: 1,
            ..(*bitmap).clone()
        };
        Some(bmp(&strip, 0..strip.width, 0..1))
    }

    /// Color de una zona de la hoja (puntos TeX), como un BMP de un píxel: el que más ocupa,
    /// porque el texto y las fotos que lleve encima no cuentan.
    pub fn color(&self, generation: u64, page: u32, crop: [f32; 4]) -> Option<Vec<u8>> {
        let renderer = match &lock(&self.current).rendered {
            Some((current, renderer)) if *current == generation => Arc::clone(renderer),
            _ => return None,
        };
        let bitmap = renderer.render_page(page, 1.0).ok()?;
        let pixel =
            |points: f32, limit: u32| ((points * 72.0 / 72.27).round().max(0.0) as u32).min(limit);
        let columns = pixel(crop[0], bitmap.width)..pixel(crop[2], bitmap.width);
        let rows = pixel(crop[1], bitmap.height)..pixel(crop[3], bitmap.height);
        let mut colors: HashMap<&[u8], usize> = HashMap::new();
        for y in rows {
            for x in columns.clone() {
                let at = ((y * bitmap.width + x) * 4) as usize;
                *colors.entry(&bitmap.rgba[at..at + 4]).or_default() += 1;
            }
        }
        let (color, _) = colors.into_iter().max_by_key(|(_, count)| *count)?;
        let dot = PageBitmap {
            rgba: color.to_vec(),
            width: 1,
            height: 1,
            scale: 1.0,
        };
        Some(bmp(&dot, 0..1, 0..1))
    }

    /// Página dibujada como BMP, entera o recortada (puntos TeX).
    pub fn page(
        &self,
        generation: u64,
        page: u32,
        scale: f32,
        crop: Option<[f32; 4]>,
    ) -> Option<Vec<u8>> {
        let renderer = match &lock(&self.current).rendered {
            Some((current, renderer)) if *current == generation => Arc::clone(renderer),
            _ => return None,
        };
        let scale = scale.clamp(0.1, 6.0);
        let bitmap = renderer.render_page(page, scale).ok()?;
        let Some(crop) = crop else {
            return Some(bmp(&bitmap, 0..bitmap.width, 0..bitmap.height));
        };
        let pixel = |points: f32, limit: u32| {
            ((points * scale * 72.0 / 72.27).round().max(0.0) as u32).min(limit)
        };
        let columns = pixel(crop[0], bitmap.width)..pixel(crop[2], bitmap.width);
        let rows = pixel(crop[1], bitmap.height)..pixel(crop[3], bitmap.height);
        (!columns.is_empty() && !rows.is_empty()).then(|| bmp(&bitmap, columns, rows))
    }
}

/// `\include{partes/uno}` escribe `partes/uno.aux`: la carpeta tiene que existir.
fn mirror_folders(from: &Path, to: &Path) -> io::Result<()> {
    for entry in fs::read_dir(from).into_iter().flatten().flatten() {
        let folder = entry.path();
        let has_tex = |folder: &Path| {
            fs::read_dir(folder)
                .into_iter()
                .flatten()
                .flatten()
                .any(|file| file.path().extension().is_some_and(|ext| ext == "tex"))
        };
        if entry.file_type().is_ok_and(|kind| kind.is_dir()) && has_tex(&folder) {
            fs::create_dir_all(to.join(entry.file_name()))?;
        }
    }
    Ok(())
}

fn finished(output: &Output, current: &Mutex<Current>, generation: u64, outcome: &CompileOutcome) {
    let (id, build, stem, parts) = match &lock(current).request {
        Some(request) if request.generation == generation => (
            request.id.clone(),
            request.build.clone(),
            request.stem.clone(),
            Arc::clone(&request.parts),
        ),
        _ => return,
    };
    let opened = (outcome.status == CompileStatus::Success)
        .then(|| outcome.pdf.as_ref().and_then(|path| fs::read(path).ok()))
        .flatten()
        .and_then(|bytes| PdfRenderer::open(bytes, generation, CACHE_BYTES).ok());
    let state = if let Some(renderer) = opened {
        let pages = renderer.page_sizes_pt().to_vec();
        lock(current).rendered = Some((generation, Arc::new(renderer)));
        PreviewState::Ready {
            id,
            generation,
            pages,
            milliseconds: outcome.duration.as_millis() as u64,
            flow: flow::read(&build, &stem, &parts).map(Box::new),
            labels: aux_numbers(&build, &stem, "newlabel"),
            citations: aux_numbers(&build, &stem, "bibcite"),
            cut: fs::read(build.join(format!("{stem}.log")))
                .map(|log| cut_pages(&String::from_utf8_lossy(&log)))
                .unwrap_or_default()
                .into_iter()
                .map(|(page, points)| (page, (points / 2.845).round() / 10.0))
                .collect(),
        }
    } else {
        let mut problems: Vec<Problem> = outcome
            .diagnostics
            .iter()
            .filter(|diagnostic| diagnostic.severity == DiagnosticSeverity::Error)
            .map(|diagnostic| match &diagnostic.kind {
                DiagnosticKind::MissingPackage { package } => Problem {
                    message: format!("Falta el paquete «{package}» en LaTeX."),
                    line: None,
                    file: None,
                    package: Some(package.clone()),
                },
                _ => Problem {
                    message: diagnostic.message.clone(),
                    line: diagnostic.line,
                    file: diagnostic
                        .file
                        .as_ref()
                        .map(|file| file.as_str().replace('\\', "/"))
                        .filter(|file| {
                            !file.ends_with(&format!("{stem}.tex")) && !file.ends_with(&stem)
                        }),
                    package: None,
                },
            })
            .collect();
        // Lo que falta suele causar los demás errores.
        problems.sort_by_key(|problem| problem.package.is_none());
        if let Some(failed) = outcome.package_installs.iter().find(|entry| !entry.success) {
            problems.insert(
                0,
                Problem::new(format!(
                    "No se pudo instalar «{}». Comprueba la conexión a internet.",
                    failed.package
                )),
            );
        }
        if problems.is_empty() {
            problems.push(Problem::new(format!(
                "La compilación terminó: {}.",
                outcome.status.label()
            )));
        }
        PreviewState::Failed { id, problems }
    };
    let mut current = lock(current);
    // Puede haber llegado otra edición mientras se abría el PDF.
    if current
        .request
        .as_ref()
        .is_some_and(|request| request.generation == generation)
    {
        publish(output, &mut current, state);
    }
}

/// `\newlabel{clave}{{número}{página}…}` o `\bibcite{clave}{número}` del `.aux`.
fn aux_numbers(build: &Path, stem: &str, command: &str) -> HashMap<String, String> {
    let text = fs::read(build.join(format!("{stem}.aux")))
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
        .unwrap_or_default();
    parse_aux(&text, command)
}

fn parse_aux(text: &str, command: &str) -> HashMap<String, String> {
    let prefix = format!("\\{command}{{");
    text.lines()
        .filter_map(|line| {
            let rest = line.strip_prefix(&prefix)?;
            let (key, rest) = rest.split_once('}')?;
            // `hyperref` y `cleveref` añaden claves auxiliares con `@`.
            if key.contains('@') {
                return None;
            }
            let value = rest.strip_prefix('{')?;
            let value = value.strip_prefix('{').unwrap_or(value);
            let end = value.find('}')?;
            let number = value[..end].trim();
            (!number.is_empty()).then(|| (key.to_string(), number.to_string()))
        })
        .collect()
}

/// Color de fondo de cada columna de píxeles en esas filas. El texto y los dibujos no cuentan:
/// solo un color que ocupa casi toda la altura y llega a los dos extremos.
fn background(rgba: &[u8], width: u32, rows: Range<u32>) -> Vec<u8> {
    const WHITE: [u8; 4] = [255; 4];
    let pixel = |x: u32, y: u32| -> [u8; 4] {
        let at = ((y * width + x) * 4) as usize;
        [rgba[at], rgba[at + 1], rgba[at + 2], 255]
    };
    let total = rows.len();
    let edge = (total / 10).max(1) as u32;
    let found: Vec<([u8; 4], bool)> = (0..width)
        .map(|x| {
            let mut colors: HashMap<[u8; 4], usize> = HashMap::new();
            for y in rows.clone() {
                *colors.entry(pixel(x, y)).or_default() += 1;
            }
            let Some((color, count)) = colors.into_iter().max_by_key(|(_, count)| *count) else {
                return (WHITE, false);
            };
            // Una letra puede tapar el borde justo en esta columna: basta con que asome cerca.
            let reaches = |mut near: Range<u32>| near.any(|y| pixel(x, y) == color);
            if count * 2 <= total {
                return (WHITE, false);
            }
            let full = reaches(rows.start..rows.start + edge) && reaches(rows.end - edge..rows.end);
            (color, full)
        })
        .collect();
    // Una foto arriba del todo tapa el borde: basta con que la barra siga a los lados.
    found
        .iter()
        .flat_map(|(color, full)| {
            let band = *full || found.iter().any(|(other, full)| *full && other == color);
            if band { *color } else { WHITE }
        })
        .collect()
}

/// Páginas de un PDF del documento.
pub fn pdf_pages(bytes: Vec<u8>) -> Option<u32> {
    Some(PdfRenderer::open(bytes, 0, 0).ok()?.page_count())
}

/// Una página de un PDF del documento, como BMP.
pub fn pdf_page(bytes: Vec<u8>, page: u32) -> Option<Vec<u8>> {
    let renderer = PdfRenderer::open(bytes, 0, 0).ok()?;
    let bitmap = renderer.render_page(page, 1.6).ok()?;
    Some(bmp(&bitmap, 0..bitmap.width, 0..bitmap.height))
}

/// BMP de 32 bits sin comprimir: el navegador lo abre sin coste de codificación.
fn bmp(bitmap: &PageBitmap, columns: Range<u32>, rows: Range<u32>) -> Vec<u8> {
    const HEADER: u32 = 54;
    let (width, height) = (columns.end - columns.start, rows.end - rows.start);
    let size = width * height * 4;
    let mut out = Vec::with_capacity((HEADER + size) as usize);
    out.extend_from_slice(b"BM");
    out.extend_from_slice(&(HEADER + size).to_le_bytes());
    out.extend_from_slice(&[0; 4]);
    out.extend_from_slice(&HEADER.to_le_bytes());
    out.extend_from_slice(&40u32.to_le_bytes());
    out.extend_from_slice(&(width as i32).to_le_bytes());
    // Altura negativa: filas de arriba abajo.
    out.extend_from_slice(&(-(height as i32)).to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&32u16.to_le_bytes());
    out.extend_from_slice(&[0; 4]);
    out.extend_from_slice(&size.to_le_bytes());
    out.extend_from_slice(&[0; 16]);
    let pixels = bitmap.rgba.as_chunks::<4>().0;
    for row in rows {
        let start = (row * bitmap.width) as usize;
        for pixel in &pixels[start + columns.start as usize..start + columns.end as usize] {
            out.extend_from_slice(&[pixel[2], pixel[1], pixel[0], 255]);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use std::{env, fs};

    use super::plain_path;

    #[test]
    fn fondo_de_la_barra_lateral() {
        // Tres columnas: barra con una letra, blanco con texto y un adorno que no llega abajo.
        let (gray, white, black) = ([230, 230, 230, 255], [255; 4], [0, 0, 0, 255]);
        let rows = 10u32;
        let mut rgba = Vec::new();
        for y in 0..rows {
            rgba.extend(if y == 4 { black } else { gray });
            rgba.extend(if y % 3 == 0 { black } else { white });
            rgba.extend(if y < 8 { [200, 220, 240, 255] } else { white });
        }
        let found = super::background(&rgba, 3, 0..rows);
        assert_eq!(
            found,
            [gray, black, white].concat()[..4]
                .iter()
                .copied()
                .chain(white)
                .chain(white)
                .collect::<Vec<u8>>()
        );
    }

    #[test]
    fn numeros_de_etiquetas_y_citas_del_aux() {
        let aux = "\\relax\n\\newlabel{fig:panel}{{2}{3}{Panel}{figure.2}{}}\n\\newlabel{fig:panel@cref}{{[figure][2][]2}{[1][3][]3}}\n\\newlabel{ec:e}{{1}{1}}\n\\bibcite{perez2021}{1}\n";
        let labels = super::parse_aux(aux, "newlabel");
        assert_eq!(labels.len(), 2);
        assert_eq!(labels["fig:panel"], "2");
        assert_eq!(labels["ec:e"], "1");
        assert_eq!(super::parse_aux(aux, "bibcite")["perez2021"], "1");
    }

    #[test]
    fn las_carpetas_con_tildes_se_compilan_por_un_enlace() {
        let root = env::temp_dir().join(format!("openleaf-enlace-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let (folder, first, second) = (root.join("doc"), root.join("Currículum"), root.join("ñu"));
        for dir in [&folder, &first, &second] {
            fs::create_dir_all(dir).unwrap();
        }
        fs::write(first.join("foto.txt"), "1").unwrap();
        fs::write(second.join("foto.txt"), "2").unwrap();
        let read = || fs::read_to_string(folder.join("recursos/foto.txt")).unwrap();
        assert_eq!(plain_path(&folder, &folder), folder.display().to_string());
        assert_eq!(plain_path(&first, &folder), "../recursos");
        assert_eq!(read(), "1");
        // El documento se guardó en otra carpeta.
        assert_eq!(plain_path(&second, &folder), "../recursos");
        assert_eq!(read(), "2");
        // Al borrar el borrador no se toca la carpeta de la persona.
        fs::remove_dir_all(&folder).unwrap();
        assert!(first.join("foto.txt").is_file() && second.join("foto.txt").is_file());
        fs::remove_dir_all(&root).unwrap();
    }
}
