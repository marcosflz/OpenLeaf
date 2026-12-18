//! Proveedores y claves de IA en Opciones (F6). Son los mismos archivos que usa 0.3
//! (`config/secrets/ai.json` y `ai.model` de `config/settings.json`): actualizar no pierde nada.

use lsx_core::config::Settings;
use lsx_setup::ai_setup::{AiSetup, CredentialSource, LinkFlow, ProviderKind};
use serde::Serialize;

use crate::assistant::agent_root;
use crate::session::{AppError, Result};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Provider {
    id: &'static str,
    name: &'static str,
    /// `api` o `subscription`.
    kind: &'static str,
    /// `key`, `cli` o `chatgpt`.
    link: &'static str,
    needs_key: bool,
    configured: bool,
    enabled: bool,
    /// De dónde sale la credencial, en palabras.
    credential: Option<String>,
    models: Vec<Model>,
}

#[derive(Debug, Serialize)]
pub struct Model {
    id: String,
    name: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Providers {
    /// No hay agente instalado: no hay nada que configurar.
    available: bool,
    providers: Vec<Provider>,
    /// `proveedor/modelo` predeterminado.
    default_model: Option<String>,
}

fn setup() -> Result<AiSetup> {
    agent_root()
        .map(|(root, ..)| AiSetup::from_root(root))
        .ok_or_else(|| {
            AppError::new("No se ha encontrado el asistente de OpenLeaf en este equipo.")
        })
}

fn failed(error: impl std::fmt::Display) -> AppError {
    AppError::new(error.to_string())
}

pub fn providers() -> Providers {
    let Some((root, ..)) = agent_root() else {
        return Providers {
            available: false,
            providers: Vec::new(),
            default_model: None,
        };
    };
    let (settings, _) = Settings::load(&root);
    let setup = AiSetup::from_root(root);
    let providers = setup
        .status()
        .into_iter()
        .map(|status| Provider {
            id: status.spec.id,
            name: status.spec.name,
            kind: match status.spec.kind {
                ProviderKind::Api => "api",
                ProviderKind::Subscription => "subscription",
            },
            link: match status.spec.link {
                LinkFlow::Key => "key",
                LinkFlow::Cli => "cli",
                LinkFlow::ChatGpt => "chatgpt",
            },
            needs_key: status.spec.needs_key,
            configured: status.configured,
            enabled: status.enabled,
            credential: match status.source {
                CredentialSource::None => None,
                CredentialSource::Saved { last4 } => Some(format!("Clave guardada (…{last4})")),
                CredentialSource::Env(name) => Some(format!("Clave en la variable {name}")),
                CredentialSource::Cli(_) => Some("Sesión del programa claude".into()),
                CredentialSource::Account(Some(mail)) => Some(format!("Cuenta {mail}")),
                CredentialSource::Account(None) => Some("Cuenta vinculada".into()),
            },
            models: status
                .models
                .into_iter()
                .map(|model| Model {
                    id: model.id,
                    name: model.name,
                })
                .collect(),
        })
        .collect();
    Providers {
        available: true,
        providers,
        default_model: settings.ai.model,
    }
}

/// `action`: `key` (con la clave), `forget`, `enable`, `disable`, `login`, `logout` o `default`
/// (con `proveedor/modelo`).
pub fn change(provider: &str, action: &str, value: &str) -> Result<()> {
    let setup = setup()?;
    match action {
        "key" => setup.save_key(provider, value.trim()).map_err(failed),
        "forget" => setup.remove_key(provider).map_err(failed),
        "enable" => setup.set_enabled(provider, true).map_err(failed),
        "disable" => setup.set_enabled(provider, false).map_err(failed),
        "login" if provider == "chatgpt" => setup.login_chatgpt().map(|_| ()).map_err(failed),
        "login" => setup.login_claude().map_err(failed),
        "logout" => setup.logout_chatgpt().map_err(failed),
        "default" => {
            let (root, ..) = agent_root().ok_or_else(|| AppError::new("Sin asistente."))?;
            let (mut settings, _) = Settings::load(&root);
            settings.ai.model = Some(value.to_string());
            settings.save(&root).map_err(failed)
        }
        _ => Err(AppError::new("Acción desconocida.")),
    }
}
