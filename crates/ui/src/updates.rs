//! Actualizador de OpenLeaf: consulta, descarga y lanzamiento (sin UI).
//!
//! ```text
//! check() ── api.github.com/…/releases/latest ──► Release (si es más nueva)
//! download() ── OpenLeaf-Setup.exe ──► tamaño + SHA-256 ──► ruta verificada
//! launch_installer() ── /SILENT /LSXUPDATE=1 ──► el Setup reemplaza y reabre la app
//! ```
//!
//! Decisiones:
//! - HTTP con el `curl.exe` de Windows 10+ (ruta absoluta en `System32`): no
//!   añade una pila TLS al binario y usa el almacén de certificados del sistema.
//! - Las URL se **construyen** a partir del tag ya validado; no se sigue ninguna
//!   URL que venga en la respuesta.
//! - Sin `digest` SHA-256 publicado por GitHub no se ofrece instalar.
//! - Todo es bloqueante: se llama desde `background_spawn`.

use std::fs::File;
use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use lsx_core::root::PortableRoot;
use serde::Deserialize;
use sha2::{Digest as _, Sha256};

/// Versión de este binario.
pub const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");
/// Nombre del instalador en cada release. Es un contrato: las versiones ya
/// instaladas buscan exactamente este asset (`docs/release.md`).
pub const INSTALLER_ASSET: &str = "OpenLeaf-Setup.exe";

const LATEST_RELEASE_API: &str = "https://api.github.com/repos/marcosflz/OpenLeaf/releases/latest";
const RELEASES_URL: &str = "https://github.com/marcosflz/OpenLeaf/releases";
/// Tope del instalador: descarta respuestas absurdas antes de escribir en disco.
const MAX_INSTALLER_BYTES: u64 = 1024 * 1024 * 1024;
/// Tope de las notas que se pintan en el diálogo.
const MAX_NOTES_CHARS: usize = 20_000;
/// Carpeta temporal de la descarga.
const DOWNLOAD_DIR: &str = "openleaf-update";

/// Error accionable del actualizador.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum UpdateError {
    /// `curl.exe` no existe o no se pudo lanzar.
    #[error("no se pudo iniciar la conexión: {0}")]
    Spawn(String),
    /// Sin red, timeout o respuesta HTTP de error.
    #[error("falló la conexión con GitHub ({0})")]
    Network(String),
    /// La respuesta no es una release reconocible.
    #[error("GitHub devolvió una respuesta inesperada")]
    Response,
    /// Error de disco.
    #[error("no se pudo guardar la descarga: {0}")]
    Io(String),
    /// Tamaño o SHA-256 distintos de los publicados.
    #[error("la descarga está dañada o incompleta; no se ha instalado nada")]
    Integrity,
    /// El usuario canceló.
    #[error("descarga cancelada")]
    Cancelled,
    /// El instalador no arrancó.
    #[error("no se pudo abrir el instalador: {0}")]
    Launch(String),
}

/// Versión `X.Y.Z` comparable numéricamente.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Version(u64, u64, u64);

impl Version {
    /// Acepta `X.Y.Z` o `vX.Y.Z`; cualquier otra forma es `None`.
    pub fn parse(text: &str) -> Option<Self> {
        let text = text.strip_prefix('v').unwrap_or(text);
        let mut parts = text.split('.').map(|part| {
            let digits = !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit());
            digits.then(|| part.parse().ok()).flatten()
        });
        let version = Self(parts.next()??, parts.next()??, parts.next()??);
        parts.next().is_none().then_some(version)
    }
}

impl std::fmt::Display for Version {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}.{}.{}", self.0, self.1, self.2)
    }
}

/// Instalador publicado, con lo necesario para verificarlo.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Installer {
    /// URL de descarga.
    pub url: String,
    /// Tamaño exacto en bytes.
    pub size: u64,
    /// SHA-256 en hexadecimal minúscula.
    pub sha256: String,
}

/// Release más nueva que la versión instalada.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Release {
    /// Versión publicada.
    pub version: Version,
    /// Página de la release.
    pub page: String,
    /// Notas en Markdown.
    pub notes: String,
    /// `None` si la release no trae un instalador verificable.
    pub installer: Option<Installer>,
}

#[derive(Deserialize)]
struct ApiRelease {
    tag_name: String,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    assets: Vec<ApiAsset>,
}

#[derive(Deserialize)]
struct ApiAsset {
    name: String,
    size: u64,
    #[serde(default)]
    digest: Option<String>,
}

/// Interpreta la respuesta de la API. `Ok(None)` = no hay nada más nuevo.
fn parse_release(json: &[u8], current: &str) -> Result<Option<Release>, UpdateError> {
    let api: ApiRelease = serde_json::from_slice(json).map_err(|_| UpdateError::Response)?;
    let version = Version::parse(&api.tag_name).ok_or(UpdateError::Response)?;
    let current = Version::parse(current).ok_or(UpdateError::Response)?;
    if api.draft || api.prerelease || version <= current {
        return Ok(None);
    }
    let tag = &api.tag_name;
    let installer = api
        .assets
        .iter()
        .find(|asset| asset.name == INSTALLER_ASSET)
        .and_then(|asset| {
            let sha256 = asset.digest.as_deref()?.strip_prefix("sha256:")?;
            let valid = sha256.len() == 64
                && sha256.bytes().all(|byte| byte.is_ascii_hexdigit())
                && (1..=MAX_INSTALLER_BYTES).contains(&asset.size);
            valid.then(|| Installer {
                url: format!("{RELEASES_URL}/download/{tag}/{INSTALLER_ASSET}"),
                size: asset.size,
                sha256: sha256.to_ascii_lowercase(),
            })
        });
    Ok(Some(Release {
        version,
        page: format!("{RELEASES_URL}/tag/{tag}"),
        notes: api
            .body
            .unwrap_or_default()
            .chars()
            .take(MAX_NOTES_CHARS)
            .collect(),
        installer,
    }))
}

/// `curl` oculto y restringido a HTTPS, sin leer la configuración del usuario.
fn curl() -> Command {
    let system = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    let mut command = if cfg!(windows) {
        Command::new(Path::new(&system).join("System32").join("curl.exe"))
    } else {
        Command::new("curl")
    };
    // `-q` solo funciona como primer argumento.
    command
        .args(["-q", "--fail", "--silent", "--show-error", "--location"])
        .args(["--proto", "=https", "--proto-redir", "=https"])
        .args(["--connect-timeout", "10", "--user-agent", "openleaf"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt as _;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

/// Primera línea útil del error de `curl`.
fn curl_error(stderr: &[u8]) -> UpdateError {
    let text = String::from_utf8_lossy(stderr);
    let line = text.lines().map(str::trim).find(|line| !line.is_empty());
    UpdateError::Network(line.unwrap_or("sin respuesta").chars().take(200).collect())
}

/// Pregunta a GitHub por la última release estable.
pub fn check() -> Result<Option<Release>, UpdateError> {
    check_from(CURRENT_VERSION)
}

fn check_from(current: &str) -> Result<Option<Release>, UpdateError> {
    let output = curl()
        .args(["--max-time", "20", "--max-filesize", "4194304"])
        .args(["--header", "Accept: application/vnd.github+json"])
        .arg(LATEST_RELEASE_API)
        .output()
        .map_err(|error| UpdateError::Spawn(error.to_string()))?;
    if !output.status.success() {
        return Err(curl_error(&output.stderr));
    }
    parse_release(&output.stdout, current)
}

/// Progreso y cancelación compartidos con la UI.
#[derive(Debug, Default)]
pub struct DownloadControl {
    received: AtomicU64,
    cancelled: AtomicBool,
}

impl DownloadControl {
    /// Bytes escritos hasta ahora.
    pub fn received(&self) -> u64 {
        self.received.load(Ordering::Relaxed)
    }

    /// Pide detener la descarga.
    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::Relaxed);
    }

    fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::Relaxed)
    }
}

/// Descarga el instalador y lo verifica. Si algo falla no deja el fichero.
pub fn download(installer: &Installer, control: &DownloadControl) -> Result<PathBuf, UpdateError> {
    let base = std::env::temp_dir().join(DOWNLOAD_DIR);
    // Restos de actualizaciones anteriores (el Setup ya terminó de usarlos).
    let _ = std::fs::remove_dir_all(&base);
    let dir = base.join(std::process::id().to_string());
    std::fs::create_dir_all(&dir).map_err(|error| UpdateError::Io(error.to_string()))?;
    let path = dir.join(INSTALLER_ASSET);
    let result = fetch(installer, &path, control).and_then(|()| verify(&path, installer));
    match result {
        Ok(()) => Ok(path),
        Err(error) => {
            let _ = std::fs::remove_dir_all(&dir);
            Err(error)
        }
    }
}

fn fetch(installer: &Installer, path: &Path, control: &DownloadControl) -> Result<(), UpdateError> {
    let mut child = curl()
        // Corta si se queda atascada, no por tardar en una conexión lenta.
        .args(["--speed-limit", "1024", "--speed-time", "30"])
        .arg("--max-filesize")
        .arg(installer.size.to_string())
        .arg("--output")
        .arg(path)
        .arg(&installer.url)
        .stdout(Stdio::null())
        .spawn()
        .map_err(|error| UpdateError::Spawn(error.to_string()))?;
    loop {
        if control.is_cancelled() {
            let _ = child.kill();
            let _ = child.wait();
            return Err(UpdateError::Cancelled);
        }
        if let Ok(meta) = std::fs::metadata(path) {
            control.received.store(meta.len(), Ordering::Relaxed);
        }
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(_)) => {
                let mut stderr = Vec::new();
                if let Some(mut pipe) = child.stderr.take() {
                    let _ = pipe.read_to_end(&mut stderr);
                }
                return Err(curl_error(&stderr));
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(100)),
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(UpdateError::Network(error.to_string()));
            }
        }
    }
}

/// Comprueba tamaño y SHA-256 contra lo publicado.
fn verify(path: &Path, installer: &Installer) -> Result<(), UpdateError> {
    let io = |error: std::io::Error| UpdateError::Io(error.to_string());
    let mut file = File::open(path).map_err(io)?;
    if file.metadata().map_err(io)?.len() != installer.size {
        return Err(UpdateError::Integrity);
    }
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 1024 * 1024];
    loop {
        let read = file.read(&mut buffer).map_err(io)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    let hash: String = hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    if hash == installer.sha256 {
        Ok(())
    } else {
        Err(UpdateError::Integrity)
    }
}

/// ¿Esta copia la puso el instalador? Las portables y las de desarrollo no
/// tienen desinstalador junto al exe, y el Setup no debe pisarlas.
pub fn can_self_update(root: &PortableRoot) -> bool {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf));
    cfg!(windows) && is_installed_copy(root.path(), exe_dir.as_deref())
}

fn is_installed_copy(root: &Path, exe_dir: Option<&Path>) -> bool {
    exe_dir == Some(root) && root.join("unins000.exe").is_file()
}

/// Argumentos del Setup. `/LSXUPDATE=1` le dice que no toque TeX y que reabra
/// la app al terminar (`installer/openleaf.iss`).
fn installer_args(root: &PortableRoot) -> Vec<String> {
    vec![
        "/SILENT".to_owned(),
        "/NORESTART".to_owned(),
        "/LSXUPDATE=1".to_owned(),
        format!("/DIR={}", root.path().display()),
        format!("/LOG={}", root.logs_dir().join("update.log").display()),
    ]
}

/// Lanza el instalador ya verificado; quien llama debe cerrar la app después.
pub fn launch_installer(setup: &Path, root: &PortableRoot) -> Result<(), UpdateError> {
    let launch = |error: std::io::Error| UpdateError::Launch(error.to_string());
    std::fs::create_dir_all(root.logs_dir()).map_err(launch)?;
    Command::new(setup)
        .args(installer_args(root))
        .current_dir(std::env::temp_dir())
        .spawn()
        .map(|_| ())
        .map_err(launch)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHA: &str = "61eae8ef29d47a7c61d20d9a47b0a773cca94f3fd4430eb29b5a176ed65fcf15";

    fn release_json(tag: &str, asset: &str, digest: &str) -> String {
        format!(
            r##"{{"tag_name":"{tag}","body":"# Novedades","draft":false,"prerelease":false,
            "assets":[{{"name":"{asset}","size":34204395,"digest":{digest},
            "browser_download_url":"https://example.com/malo.exe"}}]}}"##
        )
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("lsx-updates-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("carpeta temporal");
        dir
    }

    #[test]
    fn las_versiones_se_comparan_por_numero() {
        let v = |text| Version::parse(text).expect("versión");
        assert!(v("v0.3.10") > v("0.3.9"));
        assert!(v("1.0.0") > v("0.99.99"));
        assert_eq!(v("v0.3.2"), v("0.3.2"));
        for bad in [
            "",
            "0.3",
            "0.3.2.1",
            "0.3.2-rc1",
            "v0.3.+2",
            "../0.1.2",
            "vv1.2.3",
        ] {
            assert_eq!(Version::parse(bad), None, "{bad}");
        }
        assert!(Version::parse(CURRENT_VERSION).is_some());
    }

    #[test]
    fn una_release_nueva_trae_instalador_verificable() {
        let json = release_json("v0.4.0", INSTALLER_ASSET, &format!("\"sha256:{SHA}\""));
        let release = parse_release(json.as_bytes(), "0.3.2")
            .expect("respuesta válida")
            .expect("hay versión nueva");
        let installer = release.installer.expect("instalador");
        assert_eq!(installer.sha256, SHA);
        // La URL sale de nuestro repo, no de la respuesta.
        assert_eq!(
            installer.url,
            "https://github.com/marcosflz/OpenLeaf/releases/download/v0.4.0/OpenLeaf-Setup.exe"
        );
    }

    #[test]
    fn la_misma_version_o_una_anterior_no_se_ofrece() {
        for tag in ["v0.3.2", "v0.3.1"] {
            let json = release_json(tag, INSTALLER_ASSET, "null");
            assert_eq!(parse_release(json.as_bytes(), "0.3.2"), Ok(None));
        }
    }

    #[test]
    fn sin_digest_o_con_otro_asset_no_hay_instalador() {
        let digest = format!("\"sha256:{SHA}\"");
        for (asset, digest) in [
            (INSTALLER_ASSET, "null"),
            (INSTALLER_ASSET, "\"sha256:abc\""),
            (INSTALLER_ASSET, "\"md5:abc\""),
            ("otro.exe", digest.as_str()),
        ] {
            let json = release_json("v0.4.0", asset, digest);
            let release = parse_release(json.as_bytes(), "0.3.2")
                .expect("respuesta válida")
                .expect("hay versión nueva");
            assert_eq!(release.installer, None, "{asset} {digest}");
        }
    }

    #[test]
    fn una_respuesta_rara_es_un_error() {
        let bad_tag = release_json("ultima", INSTALLER_ASSET, "null");
        for json in ["", "{}", "<html>", bad_tag.as_str()] {
            assert_eq!(
                parse_release(json.as_bytes(), "0.3.2"),
                Err(UpdateError::Response)
            );
        }
    }

    #[test]
    fn la_verificacion_detecta_tamano_y_contenido() {
        let dir = temp_dir("verify");
        let path = dir.join("f");
        std::fs::write(&path, "abc").expect("escribe");
        let good = Installer {
            url: String::new(),
            size: 3,
            sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad".to_owned(),
        };
        assert_eq!(verify(&path, &good), Ok(()));
        let size = Installer {
            size: 4,
            ..good.clone()
        };
        assert_eq!(verify(&path, &size), Err(UpdateError::Integrity));
        std::fs::write(&path, "abd").expect("escribe");
        assert_eq!(verify(&path, &good), Err(UpdateError::Integrity));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn solo_se_actualiza_la_copia_del_instalador() {
        let dir = temp_dir("installed");
        assert!(!is_installed_copy(&dir, Some(&dir)), "sin desinstalador");
        std::fs::write(dir.join("unins000.exe"), "").expect("escribe");
        assert!(is_installed_copy(&dir, Some(&dir)));
        assert!(!is_installed_copy(&dir, Some(&dir.join("otra"))));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn el_instalador_recibe_la_carpeta_actual() {
        let args = installer_args(&PortableRoot::from_dir("C:/Mi carpeta"));
        assert!(args.contains(&"/SILENT".to_owned()));
        assert!(args.contains(&"/LSXUPDATE=1".to_owned()));
        assert!(args.contains(&"/DIR=C:/Mi carpeta".to_owned()));
    }

    /// Contra GitHub de verdad: `cargo test -p lsx-ui updates -- --ignored`.
    #[test]
    #[ignore = "usa la red"]
    fn github_real_consulta_descarga_y_verifica() {
        let release = check_from("0.0.1")
            .expect("GitHub responde")
            .expect("hay releases");
        assert!(release.version > Version(0, 0, 1));
        // Asset estable de la 0.3.1, anterior al cambio de nombre.
        let mut installer = Installer {
            url: format!("{RELEASES_URL}/download/v0.3.1/LaTeX-Studio-Setup.exe"),
            size: 34_204_395,
            sha256: SHA.to_owned(),
        };
        let control = DownloadControl::default();
        let path = download(&installer, &control).expect("descarga verificada");
        assert!(path.is_file());
        assert!(control.received() > 0);
        installer.sha256 = "0".repeat(64);
        assert_eq!(
            download(&installer, &DownloadControl::default()),
            Err(UpdateError::Integrity)
        );
        assert!(!path.exists(), "una descarga dañada no se conserva");
        let cancelled = DownloadControl::default();
        cancelled.cancel();
        assert_eq!(
            download(&installer, &cancelled),
            Err(UpdateError::Cancelled)
        );
    }
}
