// Ajustes del usuario. Se guardan en %LOCALAPPDATA%\Laucraft\settings.json.

use serde::{Deserialize, Serialize};

use crate::paths;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Ajustes {
    #[serde(default = "verdadero")]
    pub check_updates_on_start: bool,
}

fn verdadero() -> bool {
    true
}

impl Default for Ajustes {
    fn default() -> Self {
        Self {
            check_updates_on_start: true,
        }
    }
}

pub fn leer() -> Ajustes {
    let ruta = paths::settings_file();
    let Ok(texto) = std::fs::read_to_string(&ruta) else {
        return Ajustes::default();
    };
    serde_json::from_str(&texto).unwrap_or_default()
}

pub fn guardar(ajustes: &Ajustes) -> Result<(), String> {
    paths::ensure_dirs()?;
    let texto = serde_json::to_vec_pretty(ajustes)
        .map_err(|e| format!("No se pudieron serializar los ajustes: {e}"))?;
    paths::write_atomic(&paths::settings_file(), &texto)
}
