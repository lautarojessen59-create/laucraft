// Rutas de datos de Laucraft.
// Todo lo instalado por el launcher vive bajo %LOCALAPPDATA%\Laucraft.

use std::path::{Path, PathBuf};

pub fn data_dir() -> PathBuf {
    if let Some(base) = std::env::var_os("LOCALAPPDATA") {
        PathBuf::from(base).join("Laucraft")
    } else {
        // Entorno sin LOCALAPPDATA (raro en Windows): se usa una carpeta temporal.
        std::env::temp_dir().join("Laucraft")
    }
}

pub fn apps_dir() -> PathBuf {
    data_dir().join("apps")
}

pub fn configs_dir() -> PathBuf {
    data_dir().join("configs")
}

pub fn downloads_dir() -> PathBuf {
    data_dir().join("downloads")
}

/// Versiones anteriores conservadas para poder volver atrás.
pub fn previous_dir() -> PathBuf {
    data_dir().join("previous")
}

/// Datos propios de cada proyecto, separados de los binarios.
/// Una actualización reemplaza `apps/<id>` pero nunca toca esta carpeta.
pub fn items_data_dir() -> PathBuf {
    data_dir().join("data")
}

pub fn item_data_dir(id: &str) -> PathBuf {
    items_data_dir().join(safe_name(id))
}

pub fn catalog_file() -> PathBuf {
    data_dir().join("catalog.json")
}

pub fn catalog_sig_file() -> PathBuf {
    data_dir().join("catalog.json.sig")
}

/// ETag / Last-Modified de la última consulta al catálogo.
pub fn catalog_meta_file() -> PathBuf {
    data_dir().join("catalog-meta.json")
}

/// Novedades detectadas por la revisión con la app cerrada. Se muestran la
/// próxima vez que se abre Laucraft y después se borran.
pub fn pending_notices_file() -> PathBuf {
    data_dir().join("pending-notices.json")
}

pub fn installed_file() -> PathBuf {
    data_dir().join("installed.json")
}

pub fn settings_file() -> PathBuf {
    data_dir().join("settings.json")
}

/// Crea las carpetas base. Es idempotente.
pub fn ensure_dirs() -> Result<(), String> {
    for dir in [
        data_dir(),
        apps_dir(),
        configs_dir(),
        downloads_dir(),
        previous_dir(),
        items_data_dir(),
    ] {
        std::fs::create_dir_all(&dir)
            .map_err(|e| format!("No se pudo crear {}: {e}", dir.display()))?;
    }
    Ok(())
}

/// Escribe un archivo de forma atómica dentro de la misma carpeta.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let padre = path
        .parent()
        .ok_or_else(|| format!("Ruta sin carpeta: {}", path.display()))?;
    std::fs::create_dir_all(padre)
        .map_err(|e| format!("No se pudo crear {}: {e}", padre.display()))?;
    let nombre = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("archivo");
    let temporal = padre.join(format!(".{nombre}.tmp"));
    std::fs::write(&temporal, bytes)
        .map_err(|e| format!("No se pudo escribir {}: {e}", temporal.display()))?;
    if path.exists() {
        std::fs::remove_file(path)
            .map_err(|e| format!("No se pudo reemplazar {}: {e}", path.display()))?;
    }
    std::fs::rename(&temporal, path)
        .map_err(|e| format!("No se pudo mover {}: {e}", path.display()))?;
    Ok(())
}

/// Fecha actual en UTC, formato RFC 3339 con segundos.
pub fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

/// Comprueba que una ruta relativa sea segura: sin .., sin raíz y sin unidad.
pub fn safe_relative(valor: &str) -> Option<PathBuf> {
    let texto = valor.trim().replace('\\', "/");
    if texto.is_empty() || texto.contains(':') {
        return None;
    }
    let ruta = PathBuf::from(texto.replace('/', std::path::MAIN_SEPARATOR_STR));
    if ruta.is_absolute() {
        return None;
    }
    for componente in ruta.components() {
        match componente {
            std::path::Component::Normal(_) => {}
            _ => return None,
        }
    }
    Some(ruta)
}

/// Deja solo caracteres seguros para usar en nombres de archivo.
pub fn safe_name(valor: &str) -> String {
    let limpio: String = valor
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '-'
            }
        })
        .collect();
    if limpio.is_empty() {
        "_".to_string()
    } else {
        limpio
    }
}
