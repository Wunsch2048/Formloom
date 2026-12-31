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

use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use tauri::webview::{Color, PageLoadEvent};
use tauri::{
    webview::NewWindowResponse, AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize,
    Position, RunEvent, Size, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct PhysicalBounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct RecoveryGeometry {
    pub monitor_work_area: Option<PhysicalBounds>,
    pub scale_factor: f64,
    pub position: Option<(i32, i32)>,
    pub logical_size: Option<(f64, f64)>,
    pub maximized: bool,
}

pub(crate) fn fit_window_to_work_area(
    work_area: PhysicalBounds,
    scale_factor: f64,
    desired_logical: (f64, f64),
    min_logical: (f64, f64),
) -> PhysicalBounds {
    let scale = if scale_factor.is_finite() && scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    };
    let desired_w = (desired_logical.0 * scale).round().max(1.0) as u32;
    let desired_h = (desired_logical.1 * scale).round().max(1.0) as u32;
    if work_area.width == 0 || work_area.height == 0 {
        return PhysicalBounds {
            x: work_area.x,
            y: work_area.y,
            width: desired_w,
            height: desired_h,
        };
    }
    let min_w = ((min_logical.0 * scale).round().max(1.0) as u32).min(work_area.width);
    let min_h = ((min_logical.1 * scale).round().max(1.0) as u32).min(work_area.height);
    let margin = (24.0 * scale).round().max(0.0) as u32;
    let max_w = work_area.width.saturating_sub(margin).max(min_w).min(work_area.width);
    let max_h = work_area.height.saturating_sub(margin).max(min_h).min(work_area.height);
    let width = desired_w.clamp(min_w, max_w);
    let height = desired_h.clamp(min_h, max_h);
    let x = work_area.x + ((work_area.width - width) / 2) as i32;
    let y = work_area.y + ((work_area.height - height) / 2) as i32;
    PhysicalBounds { x, y, width, height }
}

pub(crate) fn resolve_recovery_bounds(
    geometry: RecoveryGeometry,
    desired_logical: (f64, f64),
    min_logical: (f64, f64),
) -> Option<PhysicalBounds> {
    let scale = if geometry.scale_factor.is_finite() && geometry.scale_factor > 0.0 {
        geometry.scale_factor
    } else {
        1.0
    };
    if geometry.maximized {
        return geometry.monitor_work_area.map(|area| {
            fit_window_to_work_area(area, scale, desired_logical, min_logical)
        });
    }
    match (geometry.position, geometry.logical_size) {
        (Some((px, py)), Some((lw, lh))) if lw.is_finite() && lh.is_finite() && lw > 0.0 && lh > 0.0 => {
            let desired_w = (lw * scale).round().max(1.0) as u32;
            let desired_h = (lh * scale).round().max(1.0) as u32;
            if let Some(area) = geometry.monitor_work_area.filter(|a| a.width > 0 && a.height > 0) {
                let min_w = ((min_logical.0 * scale).round().max(1.0) as u32).min(area.width);
                let min_h = ((min_logical.1 * scale).round().max(1.0) as u32).min(area.height);
                let width = desired_w.clamp(min_w, area.width);
                let height = desired_h.clamp(min_h, area.height);
                let max_x = area.x + (area.width - width) as i32;
                let max_y = area.y + (area.height - height) as i32;
                let x = px.clamp(area.x, max_x);
                let y = py.clamp(area.y, max_y);
                Some(PhysicalBounds { x, y, width, height })
            } else {
                Some(PhysicalBounds { x: px, y: py, width: desired_w, height: desired_h })
            }
        }
        _ => geometry.monitor_work_area.map(|area| {
            fit_window_to_work_area(area, scale, desired_logical, min_logical)
        }),
    }
}

fn apply_initial_bounds(
    window: &WebviewWindow,
    desired_logical: (f64, f64),
    min_logical: (f64, f64),
    recovery: Option<RecoveryGeometry>,
) {
    let fallback_monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten());

    let (bounds, work_area, scale_for_min) = if let Some(geometry) = recovery {
        if let Some(resolved) = resolve_recovery_bounds(geometry, desired_logical, min_logical) {
            let scale = if geometry.scale_factor.is_finite() && geometry.scale_factor > 0.0 {
                geometry.scale_factor
            } else {
                1.0
            };
            (resolved, geometry.monitor_work_area, scale)
        } else if let Some(monitor) = fallback_monitor {
            let area = monitor.work_area();
            let work = PhysicalBounds {
                x: area.position.x,
                y: area.position.y,
                width: area.size.width,
                height: area.size.height,
            };
            let scale = monitor.scale_factor();
            (
                fit_window_to_work_area(work, scale, desired_logical, min_logical),
                Some(work),
                scale,
            )
        } else {
            return;
        }
    } else if let Some(monitor) = fallback_monitor {
        let area = monitor.work_area();
        let work = PhysicalBounds {
            x: area.position.x,
            y: area.position.y,
            width: area.size.width,
            height: area.size.height,
        };
        let scale = monitor.scale_factor();
        (
            fit_window_to_work_area(work, scale, desired_logical, min_logical),
            Some(work),
            scale,
        )
    } else {
        return;
    };

    // Move first so Windows settles any cross-monitor WM_DPICHANGED before sizing.
    let _ = window.set_position(Position::Physical(PhysicalPosition::new(bounds.x, bounds.y)));

    let effective_scale = window
        .scale_factor()
        .ok()
        .filter(|s| s.is_finite() && *s > 0.0)
        .unwrap_or(scale_for_min);

    let effective_work = window
        .current_monitor()
        .ok()
        .flatten()
        .map(|m| {
            let area = m.work_area();
            PhysicalBounds {
                x: area.position.x,
                y: area.position.y,
                width: area.size.width,
                height: area.size.height,
            }
        })
        .filter(|a| a.width > 0 && a.height > 0)
        .or(work_area);

    let final_bounds = if let Some(geometry) = recovery {
        if (effective_scale - scale_for_min).abs() > 1e-3 || effective_work != work_area {
            let adjusted = RecoveryGeometry {
                monitor_work_area: effective_work,
                scale_factor: effective_scale,
                ..geometry
            };
            resolve_recovery_bounds(adjusted, desired_logical, min_logical).unwrap_or(bounds)
        } else {
            bounds
        }
    } else if (effective_scale - scale_for_min).abs() > 1e-3 || effective_work != work_area {
        effective_work
            .map(|work| fit_window_to_work_area(work, effective_scale, desired_logical, min_logical))
            .unwrap_or(bounds)
    } else {
        bounds
    };

    if let Some(area) = effective_work.filter(|a| a.width > 0 && a.height > 0) {
        let min_w = (min_logical.0 * effective_scale).round().max(1.0) as u32;
        let min_h = (min_logical.1 * effective_scale).round().max(1.0) as u32;
        if min_w > area.width || min_h > area.height {
            let _ = window.set_min_size(Some(Size::Physical(PhysicalSize::new(
                min_w.min(area.width),
                min_h.min(area.height),
            ))));
        }
    }

    let _ = window.set_size(Size::Physical(PhysicalSize::new(
        final_bounds.width,
        final_bounds.height,
    )));
    let _ = window.set_position(Position::Physical(PhysicalPosition::new(
        final_bounds.x,
        final_bounds.y,
    )));
}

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

fn open_main_window(
    app: &AppHandle,
    recovery: Option<RecoveryGeometry>,
) -> tauri::Result<WebviewWindow> {
    let config = &app.config().app.windows[0];
    let desired_logical = (config.width, config.height);
    let min_logical = (
        config.min_width.unwrap_or(900.0),
        config.min_height.unwrap_or(600.0),
    );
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
    let show_when_loaded = Arc::new(AtomicBool::new(config.visible));
    let show_on_load = Arc::clone(&show_when_loaded);
    let maximize_when_loaded = recovery.is_some_and(|g| g.maximized);
    let focus_when_loaded = recovery.is_some();
    let window = WebviewWindowBuilder::from_config(app, config)?
        .visible(false)
        .background_color(background)
        .initialization_script(theme_script)
        .on_page_load(move |window, page| {
            if page.event() == PageLoadEvent::Finished && page.url().scheme() != "about"
                && show_on_load.swap(false, Ordering::AcqRel) {
                let _ = window.show();
                if maximize_when_loaded {
                    let _ = window.maximize();
                }
                if focus_when_loaded {
                    let _ = window.set_focus();
                }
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
    apply_initial_bounds(&window, desired_logical, min_logical, recovery);
    if config.visible {
        let watchdog_flag = Arc::clone(&show_when_loaded);
        let watchdog_window = window.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(5));
            if watchdog_flag.swap(false, Ordering::AcqRel) {
                let _ = watchdog_window.show();
                if maximize_when_loaded {
                    let _ = watchdog_window.maximize();
                }
                if focus_when_loaded {
                    let _ = watchdog_window.set_focus();
                }
            }
        });
    }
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
            app.manage(bridge::Host::spawn_initial());
            app.manage(CloseGuard(AtomicBool::new(false)));
            #[cfg(windows)]
            app.manage(webview_recovery::Recovery::default());
            open_main_window(app.handle(), None)?;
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
                    save_theme, arm_close_guard, diagnostics::export_diagnostic_bundle, bridge::portrait_checkpoint, bridge::host_ready, bridge::http_json, bridge::http_binary, bridge::http_binary_raw,
                    bridge::choose_path, bridge::read_picked_file, bridge::save_file, bridge::select_delivery_destination, bridge::change_delivery_location,
                    bridge::import_png, screen_color::pick_screen_color, screen_color::cancel_screen_color, bridge::job_stream_open, bridge::job_stream_close,
                    bridge::read_export_bundle, bridge::open_export_folder, bridge::open_data_folder,
                    bridge::working_copy_editor, bridge::clear_working_copy_editor,
                    bridge::launch_working_copy, bridge::set_pgs_root,
                    bridge::data_location, bridge::choose_data_location, bridge::migrate_data_location, bridge::reset_data_location,
                    bridge::host_environment_paths,
                    native_upgrade::available, native_upgrade::launch_versioned_upgrade,
                    runtime_repair::check_startup_repair, runtime_repair::repair_runtime, runtime_repair::open_recovery_release,
                    runtime_repair::ai_models_status, runtime_repair::install_ai_models,
                    runtime_repair::uninstall_ai_models
                ]
            }
            #[cfg(feature = "host-acceptance")]
            {
                tauri::generate_handler![
                    save_theme, arm_close_guard, diagnostics::export_diagnostic_bundle, bridge::portrait_checkpoint, bridge::host_ready, bridge::http_json, bridge::http_binary, bridge::http_binary_raw,
                    bridge::choose_path, bridge::read_picked_file, bridge::save_file, bridge::select_delivery_destination, bridge::change_delivery_location,
                    bridge::import_png, screen_color::pick_screen_color, screen_color::cancel_screen_color, bridge::job_stream_open, bridge::job_stream_close,
                    bridge::read_export_bundle, bridge::open_export_folder, bridge::open_data_folder,
                    bridge::working_copy_editor, bridge::clear_working_copy_editor,
                    bridge::launch_working_copy, bridge::set_pgs_root,
                    bridge::data_location, bridge::choose_data_location, bridge::migrate_data_location, bridge::reset_data_location,
                    bridge::host_environment_paths,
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

#[cfg(test)]
mod tests {
    use super::{fit_window_to_work_area, resolve_recovery_bounds, PhysicalBounds, RecoveryGeometry};

    #[test]
    fn fits_default_size_on_1080p_100pct() {
        let work = PhysicalBounds { x: 0, y: 0, width: 1920, height: 1040 };
        let fitted = fit_window_to_work_area(work, 1.0, (1440.0, 900.0), (900.0, 600.0));
        assert_eq!(fitted, PhysicalBounds { x: 240, y: 70, width: 1440, height: 900 });
    }

    #[test]
    fn clamps_1080p_150pct_inside_work_area_and_respects_min() {
        let work = PhysicalBounds { x: 0, y: 0, width: 1920, height: 1020 };
        let fitted = fit_window_to_work_area(work, 1.5, (1440.0, 900.0), (900.0, 600.0));
        assert!(fitted.width <= work.width);
        assert!(fitted.height <= work.height);
        assert!(fitted.width >= 1350);
        assert!(fitted.height >= 900);
        assert!(fitted.x >= work.x && fitted.x + fitted.width as i32 <= work.x + work.width as i32);
        assert!(fitted.y >= work.y && fitted.y + fitted.height as i32 <= work.y + work.height as i32);
    }

    #[test]
    fn clamps_2k_175pct_and_1080p_125pct_inside_work_area() {
        let work_2k = PhysicalBounds { x: 0, y: 0, width: 2560, height: 1370 };
        let fitted_2k = fit_window_to_work_area(work_2k, 1.75, (1440.0, 900.0), (900.0, 600.0));
        assert!(fitted_2k.width <= work_2k.width && fitted_2k.height <= work_2k.height);
        assert!(fitted_2k.y > 0 && fitted_2k.y + (fitted_2k.height as i32) < work_2k.height as i32);

        let work_125 = PhysicalBounds { x: 0, y: 0, width: 1920, height: 1032 };
        let fitted_125 = fit_window_to_work_area(work_125, 1.25, (1440.0, 900.0), (900.0, 600.0));
        assert!(fitted_125.width <= work_125.width && fitted_125.height <= work_125.height);
        assert!(fitted_125.y > 0 && fitted_125.y + (fitted_125.height as i32) < work_125.height as i32);
    }

    #[test]
    fn never_exceeds_tiny_work_area_even_below_min_height() {
        let tiny = PhysicalBounds { x: 0, y: 0, width: 1366, height: 720 };
        let fitted = fit_window_to_work_area(tiny, 1.25, (1440.0, 900.0), (900.0, 600.0));
        assert!(fitted.width <= tiny.width);
        assert_eq!(fitted.height, tiny.height);
        assert_eq!(fitted.y, 0);
    }

    #[test]
    fn centers_and_recovers_on_secondary_mixed_dpi_monitor() {
        let secondary = PhysicalBounds { x: -1920, y: 0, width: 1920, height: 1020 };
        let maximized_recovery = RecoveryGeometry {
            monitor_work_area: Some(secondary),
            scale_factor: 1.5,
            position: None,
            logical_size: None,
            maximized: true,
        };
        let max_bounds = resolve_recovery_bounds(maximized_recovery, (1440.0, 900.0), (900.0, 600.0))
            .expect("maximized recovery should resolve bounds on secondary monitor");
        assert!(max_bounds.x >= secondary.x);
        assert!(max_bounds.x + max_bounds.width as i32 <= secondary.x + secondary.width as i32);

        let normal_recovery = RecoveryGeometry {
            monitor_work_area: Some(PhysicalBounds { x: 1920, y: 0, width: 3840, height: 2100 }),
            scale_factor: 1.5,
            position: Some((2100, 120)),
            logical_size: Some((1200.0, 760.0)),
            maximized: false,
        };
        let norm_bounds = resolve_recovery_bounds(normal_recovery, (1440.0, 900.0), (900.0, 600.0))
            .expect("normal recovery should resolve exact physical bounds");
        assert_eq!(norm_bounds, PhysicalBounds { x: 2100, y: 120, width: 1800, height: 1140 });
    }
}
