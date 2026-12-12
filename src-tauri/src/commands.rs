// Comandos expuestos a la interfaz.

use serde::Serialize;
use std::collections::HashSet;
use std::sync::Mutex;
use tauri::{AppHandle, State};

use crate::catalog::{self, RespuestaCatalogo};
use crate::install::{self, MapaInstalados};
use crate::paths;
use crate::settings::{self, Ajustes};

pub struct Launcher {
    pub cliente: reqwest::Client,
    pub instalando: Mutex<HashSet<String>>,
}

impl Launcher {
    pub fn new() -> Self {
        Self {
            cliente: catalog::cliente().unwrap_or_default(),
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

#[tauri::command]
pub fn get_installed() -> Result<MapaInstalados, String> {
    install::leer_instalados_limpio()
}

#[tauri::command]
pub async fn install_item(
    app: AppHandle,
    state: State<'_, Launcher>,
    id: String,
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

    let resultado = install::instalar(&app, &state.cliente, &id, confirm_scripts).await;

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
pub fn open_item_folder(app: AppHandle, id: String) -> Result<(), String> {
    install::abrir_carpeta(&app, &id)
}

#[tauri::command]
pub fn open_apps_folder(app: AppHandle) -> Result<(), String> {
    install::abrir_carpeta_apps(&app)
}

#[tauri::command]
pub fn get_settings() -> Ajustes {
    settings::leer()
}

#[tauri::command]
pub fn save_settings(settings: Ajustes) -> Result<(), String> {
    self::settings::guardar(&settings)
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
