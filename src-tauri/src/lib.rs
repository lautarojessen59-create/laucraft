// Punto de entrada de la aplicación Tauri.

mod catalog;
mod commands;
mod install;
mod paths;
mod settings;

use commands::Launcher;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(Launcher::new())
        .invoke_handler(tauri::generate_handler![
            commands::get_catalog,
            commands::get_installed,
            commands::install_item,
            commands::uninstall_item,
            commands::launch_item,
            commands::open_item_folder,
            commands::open_apps_folder,
            commands::get_settings,
            commands::save_settings,
            commands::get_app_info,
        ])
        .run(tauri::generate_context!())
        .expect("error al iniciar Laucraft");
}
