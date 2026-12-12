// Ajustes del usuario. Se guardan en %LOCALAPPDATA%\Laucraft\settings.json.

use serde::{Deserialize, Serialize};

use crate::paths;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Ajustes {
    /// Consulta el catálogo al abrir la aplicación.
    #[serde(default = "verdadero")]
    pub check_updates_on_start: bool,
    /// Cada cuántos minutos se revisa el catálogo mientras la app está abierta.
    /// 0 desactiva la revisión periódica.
    #[serde(default = "treinta")]
    pub auto_check_minutes: u32,
    /// Notificaciones de Windows e internas cuando aparecen novedades.
    #[serde(default = "verdadero")]
    pub show_notifications: bool,
    /// Cerrar la ventana la oculta en la bandeja en vez de salir.
    #[serde(default = "falso")]
    pub close_to_tray: bool,
    /// Revisar el catálogo con la app cerrada mediante una tarea programada.
    #[serde(default = "falso")]
    pub check_in_background: bool,
}

fn verdadero() -> bool {
    true
}

fn falso() -> bool {
    false
}

fn treinta() -> u32 {
    30
}

impl Default for Ajustes {
    fn default() -> Self {
        Self {
            check_updates_on_start: true,
            auto_check_minutes: 30,
            show_notifications: true,
            close_to_tray: false,
            check_in_background: false,
        }
    }
}

pub fn leer() -> Ajustes {
    let ruta = paths::settings_file();
    let Ok(texto) = std::fs::read_to_string(&ruta) else {
        return Ajustes::default();
    };
    let mut ajustes: Ajustes = serde_json::from_str(&texto).unwrap_or_default();
    // Un valor absurdamente alto solo retrasaría la revisión: se acota.
    ajustes.auto_check_minutes = ajustes.auto_check_minutes.min(24 * 60);
    ajustes
}

pub fn guardar(ajustes: &Ajustes) -> Result<(), String> {
    paths::ensure_dirs()?;
    let texto = serde_json::to_vec_pretty(ajustes)
        .map_err(|e| format!("No se pudieron serializar los ajustes: {e}"))?;
    paths::write_atomic(&paths::settings_file(), &texto)
}
