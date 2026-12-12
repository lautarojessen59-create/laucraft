// Punto de entrada de la aplicación Tauri.

mod catalog;
mod commands;
mod install;
mod paths;
mod settings;
mod sync;

use commands::Launcher;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager,
};

fn mostrar_ventana(app: &tauri::AppHandle) {
    if let Some(ventana) = app.get_webview_window("main") {
        let _ = ventana.show();
        let _ = ventana.unminimize();
        let _ = ventana.set_focus();
    }
}

fn bandeja(app: &tauri::AppHandle) -> tauri::Result<()> {
    let abrir = MenuItem::with_id(app, "abrir", "Abrir Laucraft", true, None::<&str>)?;
    let buscar = MenuItem::with_id(app, "buscar", "Buscar novedades", true, None::<&str>)?;
    let salir = MenuItem::with_id(app, "salir", "Salir", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&abrir, &buscar, &salir])?;
    let icono = match app.default_window_icon().cloned() {
        Some(icono) => icono,
        None => return Ok(()),
    };

    TrayIconBuilder::with_id("principal")
        .icon(icono)
        .tooltip("Laucraft")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, evento| match evento.id.as_ref() {
            "abrir" => mostrar_ventana(app),
            "buscar" => {
                mostrar_ventana(app);
                let _ = app.emit("tray://check", ());
            }
            "salir" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, evento| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = evento
            {
                mostrar_ventana(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // La tarea programada de Windows llama al ejecutable con este argumento.
    // No se abre ninguna ventana: solo se actualiza la copia firmada y se
    // anotan las novedades para el próximo arranque.
    if std::env::args().any(|arg| arg == "--background-check") {
        let _ = tauri::async_runtime::block_on(sync::revisar_en_segundo_plano());
        return;
    }

    install::recuperar_instalaciones();

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .setup(|app| {
            // Si la revisión con la app cerrada está activa, se refresca la
            // tarea con la ruta actual del ejecutable (por si el launcher se
            // actualizó o se movió de carpeta).
            if settings::leer().check_in_background {
                let _ = sync::configurar_tarea(true);
            }
            bandeja(app.handle())?;
            Ok(())
        })
        .on_window_event(|ventana, evento| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = evento {
                if settings::leer().close_to_tray {
                    api.prevent_close();
                    let _ = ventana.hide();
                }
            }
        })
        .manage(Launcher::new())
        .invoke_handler(tauri::generate_handler![
            commands::get_catalog,
            commands::get_cached_catalog,
            commands::get_installed,
            commands::install_item,
            commands::uninstall_item,
            commands::launch_item,
            commands::close_item,
            commands::rollback_item,
            commands::open_item_folder,
            commands::open_item_data,
            commands::open_apps_folder,
            commands::open_configs_folder,
            commands::open_data_folder,
            commands::get_settings,
            commands::save_settings,
            commands::get_pending_notices,
            commands::notify,
            commands::get_app_info,
        ])
        .run(tauri::generate_context!())
        .expect("error al iniciar Laucraft");
}
