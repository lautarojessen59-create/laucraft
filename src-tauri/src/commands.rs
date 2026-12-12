// Comandos expuestos a la interfaz.

use serde::Serialize;
use std::collections::HashSet;
use std::sync::Mutex;
use tauri::{AppHandle, State};
use tauri_plugin_notification::NotificationExt;

use crate::catalog::{self, RespuestaCatalogo};
use crate::install::{self, MapaInstalados};
use crate::paths;
use crate::settings::{self, Ajustes};
use crate::sync::{self, Novedades};

pub struct Launcher {
    /// Cliente para consultas chicas (catálogo, firma).
    pub cliente: reqwest::Client,
    /// Cliente para paquetes: sin tiempo total, un ZIP puede tardar minutos.
    pub descargas: reqwest::Client,
    pub instalando: Mutex<HashSet<String>>,
}

impl Launcher {
    pub fn new() -> Self {
        Self {
            cliente: catalog::cliente_catalogo().unwrap_or_default(),
            descargas: catalog::cliente_descarga().unwrap_or_default(),
            instalando: Mutex::new(HashSet::new()),
        }
    }
}

#[derive(Serialize)]
pub struct InfoApp {
    pub version: String,
    pub catalog_url: String,
    pub install_root: String,
    pub data_dir: String,
}

#[tauri::command]
pub async fn get_catalog(
    state: State<'_, Launcher>,
    force: bool,
) -> Result<RespuestaCatalogo, String> {
    catalog::load(&state.cliente, force).await
}

/// Catálogo guardado, sin tocar la red. Se usa al abrir con la revisión
/// automática desactivada. Si no hay copia, el frontend pide la remota.
#[tauri::command]
pub fn get_cached_catalog() -> Result<RespuestaCatalogo, String> {
    let (catalog, fecha) = catalog::leer_copia()?;
    Ok(RespuestaCatalogo {
        catalog,
        source: "cache".to_string(),
        offline: false,
        fetched_at: Some(fecha),
        not_modified: false,
        checked_at: catalog::leer_meta().checked_at,
    })
}

#[tauri::command]
pub fn get_installed() -> Result<MapaInstalados, String> {
    install::leer_instalados_limpio()
}

#[tauri::command]
pub async fn install_item(
    app: AppHandle,
    state: State<'_, Launcher>,
    id: String,
    version: Option<String>,
    confirm_scripts: bool,
) -> Result<(), String> {
    {
        let mut en_curso = state
            .instalando
            .lock()
            .map_err(|_| "El estado de instalación está bloqueado.".to_string())?;
        if !en_curso.insert(id.clone()) {
            return Err("Ya hay una instalación en curso para este proyecto.".to_string());
        }
    }

    let resultado = install::instalar(
        &app,
        &state.descargas,
        &id,
        version.as_deref(),
        confirm_scripts,
    )
    .await;

    if let Ok(mut en_curso) = state.instalando.lock() {
        en_curso.remove(&id);
    }
    resultado
}

#[tauri::command]
pub fn uninstall_item(app: AppHandle, id: String) -> Result<(), String> {
    install::desinstalar(&app, &id)
}

#[tauri::command]
pub fn launch_item(app: AppHandle, id: String) -> Result<(), String> {
    install::lanzar(&app, &id)
}

#[tauri::command]
pub fn close_item(id: String) -> Result<usize, String> {
    install::cerrar_procesos(&id)
}

#[tauri::command]
pub fn rollback_item(id: String) -> Result<String, String> {
    install::volver_atras(&id)
}

#[tauri::command]
pub fn open_item_folder(app: AppHandle, id: String) -> Result<(), String> {
    install::abrir_carpeta(&app, &id)
}

#[tauri::command]
pub fn open_item_data(app: AppHandle, id: String) -> Result<(), String> {
    install::abrir_datos_item(&app, &id)
}

#[tauri::command]
pub fn open_apps_folder(app: AppHandle) -> Result<(), String> {
    install::abrir_carpeta_apps(&app)
}

#[tauri::command]
pub fn open_configs_folder(app: AppHandle) -> Result<(), String> {
    install::abrir_carpeta_configs(&app)
}

#[tauri::command]
pub fn open_data_folder(app: AppHandle) -> Result<(), String> {
    install::abrir_carpeta_datos(&app)
}

#[tauri::command]
pub fn get_settings() -> Ajustes {
    settings::leer()
}

#[tauri::command]
pub fn save_settings(settings: Ajustes) -> Result<(), String> {
    let anterior = self::settings::leer();
    self::settings::guardar(&settings)?;
    if anterior.check_in_background != settings.check_in_background {
        if let Err(e) = sync::configurar_tarea(settings.check_in_background) {
            // Si Windows rechaza la tarea, el ajuste vuelve a como estaba para
            // que la interfaz no muestre algo que no se aplicó.
            let _ = self::settings::guardar(&anterior);
            return Err(format!("No se pudo aplicar el cambio: {e}"));
        }
    }
    Ok(())
}

#[tauri::command]
pub fn get_pending_notices() -> Option<Novedades> {
    sync::tomar_pendientes()
}

/// Muestra una notificación de Windows. El frontend la usa cuando detecta
/// novedades mientras la ventana está minimizada o en la bandeja.
#[tauri::command]
pub fn notify(app: AppHandle, title: String, body: String) -> Result<(), String> {
    if !settings::leer().show_notifications {
        return Ok(());
    }
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .show()
        .map_err(|e| format!("No se pudo mostrar la notificación: {e}"))
}

#[tauri::command]
pub fn get_app_info(app: AppHandle) -> InfoApp {
    InfoApp {
        version: app.package_info().version.to_string(),
        catalog_url: catalog::catalog_url(),
        install_root: paths::apps_dir().to_string_lossy().to_string(),
        data_dir: paths::data_dir().to_string_lossy().to_string(),
    }
}
