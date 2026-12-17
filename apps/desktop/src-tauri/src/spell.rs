//! Corrector ortográfico de Windows. El texto no sale del equipo.

use std::collections::HashSet;

use serde::Serialize;

/// Falta en un texto. Las posiciones cuentan unidades UTF-16, como en JavaScript.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Mistake {
    pub start: u32,
    pub length: u32,
    /// La palabra repite la anterior.
    pub repeated: bool,
}

/// Regiones que se prueban para cada idioma, en orden.
fn regions(language: &str) -> &'static [&'static str] {
    match language {
        "es" => &["es-ES", "es-MX", "es-AR"],
        "en" => &["en-US", "en-GB"],
        "en-GB" => &["en-GB", "en-US"],
        "ca" => &["ca-ES"],
        "gl" => &["gl-ES"],
        "eu" => &["eu-ES"],
        "fr" => &["fr-FR", "fr-CA"],
        "pt" => &["pt-PT", "pt-BR"],
        "pt-BR" => &["pt-BR", "pt-PT"],
        "it" => &["it-IT"],
        "de" => &["de-DE", "de-AT"],
        _ => &[],
    }
}

/// Siglas, medidas, direcciones y palabras propias no son faltas.
fn ignored(word: &str, words: &HashSet<String>) -> bool {
    word.contains(|c: char| c.is_numeric() || matches!(c, '@' | '/' | '\\' | '_'))
        || (word.chars().count() > 1 && !word.contains(char::is_lowercase))
        || words.contains(&word.to_lowercase())
}

/// Faltas de cada texto, o `None` si no hay corrector para ese idioma.
pub fn check(
    language: &str,
    texts: &[String],
    words: &HashSet<String>,
) -> Option<Vec<Vec<Mistake>>> {
    let checker = system::Checker::new(regions(language))?;
    Some(
        texts
            .iter()
            .map(|text| {
                let units: Vec<u16> = text.encode_utf16().collect();
                let mut found = checker.check(&units);
                found.retain(|mistake| {
                    let start = mistake.start as usize;
                    units
                        .get(start..start + mistake.length as usize)
                        .is_some_and(|word| {
                            mistake.repeated || !ignored(&String::from_utf16_lossy(word), words)
                        })
                });
                found
            })
            .collect(),
    )
}

pub fn suggest(language: &str, word: &str) -> Vec<String> {
    system::Checker::new(regions(language)).map_or_else(Vec::new, |checker| checker.suggest(word))
}

#[cfg(windows)]
mod system {
    use windows::Win32::Globalization::{
        CORRECTIVE_ACTION_DELETE, ISpellChecker, ISpellCheckerFactory, SpellCheckerFactory,
    };
    use windows::Win32::System::Com::{
        CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemFree,
    };
    use windows::core::{HSTRING, PCWSTR, PWSTR};

    use super::Mistake;

    pub struct Checker(ISpellChecker);

    impl Checker {
        pub fn new(regions: &[&str]) -> Option<Self> {
            // SAFETY: COM se inicia en este hilo antes de usarlo; si ya lo estaba no hace nada.
            unsafe {
                let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
                let factory: ISpellCheckerFactory =
                    CoCreateInstance(&SpellCheckerFactory, None, CLSCTX_INPROC_SERVER).ok()?;
                let region = regions.iter().find(|region| {
                    factory
                        .IsSupported(&HSTRING::from(**region))
                        .is_ok_and(|supported| supported.as_bool())
                })?;
                factory
                    .CreateSpellChecker(&HSTRING::from(*region))
                    .ok()
                    .map(Self)
            }
        }

        pub fn check(&self, text: &[u16]) -> Vec<Mistake> {
            let text: Vec<u16> = text
                .iter()
                // Un nulo cortaría el texto y descolocaría lo siguiente.
                .map(|unit| if *unit == 0 { 32 } else { *unit })
                .chain([0])
                .collect();
            let mut out = Vec::new();
            // SAFETY: `text` termina en nulo y vive hasta el final de la función.
            unsafe {
                let Ok(errors) = self.0.ComprehensiveCheck(PCWSTR(text.as_ptr())) else {
                    return out;
                };
                let mut error = None;
                while errors.Next(&mut error).is_ok() {
                    let Some(found) = error.take() else { break };
                    if let (Ok(start), Ok(length)) = (found.StartIndex(), found.Length()) {
                        let repeated = found
                            .CorrectiveAction()
                            .is_ok_and(|action| action == CORRECTIVE_ACTION_DELETE);
                        out.push(Mistake {
                            start,
                            length,
                            repeated,
                        });
                    }
                }
            }
            out
        }

        pub fn suggest(&self, word: &str) -> Vec<String> {
            let mut out = Vec::new();
            // SAFETY: cada cadena que entrega COM se copia y se libera una sola vez.
            unsafe {
                let Ok(list) = self.0.Suggest(&HSTRING::from(word)) else {
                    return out;
                };
                while out.len() < 6 {
                    let mut item = [PWSTR::null()];
                    if list.Next(&mut item, None).is_err() || item[0].is_null() {
                        break;
                    }
                    if let Ok(text) = item[0].to_string() {
                        out.push(text);
                    }
                    CoTaskMemFree(Some(item[0].0.cast()));
                }
            }
            out
        }
    }
}

#[cfg(not(windows))]
mod system {
    use super::Mistake;

    pub struct Checker;

    impl Checker {
        pub fn new(_: &[&str]) -> Option<Self> {
            None
        }

        pub fn check(&self, _: &[u16]) -> Vec<Mistake> {
            Vec::new()
        }

        pub fn suggest(&self, _: &str) -> Vec<String> {
            Vec::new()
        }
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn encuentra_faltas_y_respeta_el_diccionario() {
        let text = "😀 La enerjía solar de la la ONU llega a 5kW con Zorblat.".to_string();
        let words = HashSet::from(["zorblat".to_string()]);
        // Depende de los idiomas instalados en Windows.
        let Some(found) = check("es", std::slice::from_ref(&text), &words) else {
            eprintln!("Windows no tiene corrector de español: prueba omitida");
            return;
        };
        let units: Vec<u16> = text.encode_utf16().collect();
        let found: Vec<(String, bool)> = found[0]
            .iter()
            .map(|mistake| {
                let start = mistake.start as usize;
                let word = &units[start..start + mistake.length as usize];
                (String::from_utf16_lossy(word), mistake.repeated)
            })
            .collect();
        assert!(found.contains(&("enerjía".into(), false)), "{found:?}");
        assert!(found.iter().any(|(_, repeated)| *repeated), "{found:?}");
        assert_eq!(found.len(), 2, "{found:?}");
        assert!(suggest("es", "enerjía").contains(&"energía".to_string()));
        assert!(check("xx", &[], &words).is_none());
    }
}
