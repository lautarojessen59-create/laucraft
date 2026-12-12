// Punto de entrada de la aplicación Tauri.
// En la etapa 1 solo abre la ventana; las etapas 2 y 3 agregan los comandos.

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .run(tauri::generate_context!())
        .expect("error al iniciar Laucraft");
}
