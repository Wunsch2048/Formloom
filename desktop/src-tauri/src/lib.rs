mod bridge;
mod data_location;
mod diagnostics;
mod exports;
mod process;
mod screen_color;
mod native_upgrade;
mod engine_profile;
#[cfg(windows)]
mod runtime_repair;
#[cfg(windows)]
mod portable_setup;
#[cfg(windows)]
mod webview_recovery;

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::webview::{Color, PageLoadEvent};
use tauri::{webview::NewWindowResponse, AppHandle, Emitter, Manager, RunEvent, WebviewWindow, WebviewWindowBuilder, WindowEvent};

struct CloseGuard(AtomicBool);

pub(crate) fn disarm_close_guard(app: &AppHandle) {
    if let Some(guard) = app.try_state::<CloseGuard>() {
        guard.0.store(false, Ordering::Relaxed);
    }
}

#[tauri::command]
fn arm_close_guard(guard: tauri::State<'_, CloseGuard>, armed: bool) {
    guard.0.store(armed, Ordering::Relaxed);
}

#[tauri::command]
fn save_theme(host: tauri::State<'_, bridge::Host>, theme: String) -> Result<(), String> {
    let _activity = host.data_access()?;
    process::save_theme(theme)
}

fn open_main_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let window = &app.config().app.windows[0];
    let system_tone = if process::system_dark() { "dark" } else { "light" };
    let mode = process::saved_theme();
    let dark = match mode.as_deref() {
        Some("light") => false,
        Some("dark") => true,
        _ => system_tone == "dark",
    };
    let background = if dark { Color(11, 12, 14, 255) } else { Color(241, 242, 244, 255) };
    let host_theme = serde_json::json!({ "mode": mode, "system": system_tone });
    let install_mode = crate::data_location::startup_install_mode();
    let theme_script = format!("window.__FORMLOOM_BOOT_THEME__ = {host_theme};window.__FORMLOOM_INSTALL_MODE__ = {install_mode:?};");
    let show_when_loaded = AtomicBool::new(window.visible);
    let window = WebviewWindowBuilder::from_config(app, window)?
        .visible(false)
        .background_color(background)
        .initialization_script(theme_script)
        .on_page_load(move |window, page| {
            if page.event() == PageLoadEvent::Finished && page.url().scheme() != "about"
                && show_when_loaded.swap(false, Ordering::Relaxed) {
                let _ = window.show();
            }
        })
        .on_navigation(|url| {
            if cfg!(feature = "custom-protocol") {
                (url.scheme() == "http" && url.host_str() == Some("tauri.localhost") && url.port().is_none())
                    || (url.scheme() == "tauri" && url.host_str() == Some("localhost"))
            } else {
                url.scheme() == "http" && url.host_str() == Some("localhost") && url.port() == Some(1420)
            }
        })
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build()?;
    #[cfg(windows)]
    webview_recovery::watch(&window)?;
    Ok(window)
}

pub fn run() {
    #[cfg(windows)]
    if portable_setup::handled() {
        return;
    }
    let app = tauri::Builder::default()
        .setup(|app| {
            let (sender, receiver) = tokio::sync::watch::channel(None);
            app.manage(bridge::Host::new(receiver, sender.clone()));
            app.manage(CloseGuard(AtomicBool::new(false)));
            #[cfg(windows)]
            app.manage(webview_recovery::Recovery::default());
            std::thread::spawn(move || {
                let _ = sender.send(Some(process::start().map(Arc::new)));
            });
            open_main_window(app.handle())?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main"
                    && window.app_handle().state::<CloseGuard>().0.load(Ordering::Relaxed)
                {
                    api.prevent_close();
                    let _ = window.emit("formloom://close-requested", ());
                }
            }
        })
        .invoke_handler({
            #[cfg(not(feature = "host-acceptance"))]
            {
                tauri::generate_handler![
                    save_theme, arm_close_guard, diagnostics::export_diagnostic_bundle, bridge::portrait_checkpoint, bridge::host_ready, bridge::http_json, bridge::http_binary,
                    bridge::choose_path, bridge::read_picked_file, bridge::save_file, bridge::select_delivery_destination, bridge::change_delivery_location,
                    bridge::import_png, screen_color::pick_screen_color, screen_color::cancel_screen_color, bridge::job_stream_open, bridge::job_stream_close,
                    bridge::read_export_bundle, bridge::open_export_folder, bridge::open_data_folder,
                    bridge::working_copy_editor, bridge::clear_working_copy_editor,
                    bridge::launch_working_copy, bridge::set_pgs_root,
                    bridge::data_location, bridge::choose_data_location, bridge::migrate_data_location,
                    native_upgrade::available, native_upgrade::launch_versioned_upgrade,
                    runtime_repair::check_startup_repair, runtime_repair::repair_runtime, runtime_repair::open_recovery_release,
                    runtime_repair::ai_models_status, runtime_repair::install_ai_models
                ]
            }
            #[cfg(feature = "host-acceptance")]
            {
                tauri::generate_handler![
                    save_theme, arm_close_guard, diagnostics::export_diagnostic_bundle, bridge::portrait_checkpoint, bridge::host_ready, bridge::http_json, bridge::http_binary,
                    bridge::choose_path, bridge::read_picked_file, bridge::save_file, bridge::select_delivery_destination, bridge::change_delivery_location,
                    bridge::import_png, screen_color::pick_screen_color, screen_color::cancel_screen_color, bridge::job_stream_open, bridge::job_stream_close,
                    bridge::read_export_bundle, bridge::open_export_folder, bridge::open_data_folder,
                    bridge::working_copy_editor, bridge::clear_working_copy_editor,
                    bridge::launch_working_copy, bridge::set_pgs_root,
                    bridge::data_location, bridge::choose_data_location, bridge::migrate_data_location,
                    bridge::smoke_context, bridge::smoke_artifact, bridge::smoke_complete
                ]
            }
        })
        .build(tauri::generate_context!())
        .expect("Could not initialize the Formloom window");
    app.run(|handle, event| {
        match event {
            #[cfg(windows)]
            RunEvent::ExitRequested { code: None, api, .. } if handle.state::<webview_recovery::Recovery>().rebuilding() => api.prevent_exit(),
            RunEvent::Exit => handle.state::<bridge::Host>().stop(),
            _ => {}
        }
    });
}
