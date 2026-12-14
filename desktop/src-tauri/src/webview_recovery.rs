use std::io::Write;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, WebviewWindow};
use webview2_com::{
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Environment5, ICoreWebView2ProcessFailedEventArgs2,
        COREWEBVIEW2_BROWSER_PROCESS_EXIT_KIND, COREWEBVIEW2_BROWSER_PROCESS_EXIT_KIND_FAILED,
        COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_REASON,
    },
    BrowserProcessExitedEventHandler, ProcessFailedEventHandler,
};
use windows_core::Interface;

#[derive(Default)]
pub struct Recovery {
    state: Mutex<RecoveryState>,
}

#[derive(Default)]
struct RecoveryState {
    last_renderer: Option<Instant>,
    last_browser: Option<Instant>,
    rebuilding: bool,
}

impl Recovery {
    pub fn rebuilding(&self) -> bool {
        self.state.lock().is_ok_and(|state| state.rebuilding)
    }

    fn browser_begin(&self) -> bool {
        let Ok(mut state) = self.state.lock() else { return false };
        if state.rebuilding || state.last_browser.is_some_and(|time| time.elapsed() < Duration::from_secs(60)) {
            return false;
        }
        state.last_browser = Some(Instant::now());
        state.rebuilding = true;
        true
    }

    fn browser_done(&self) {
        if let Ok(mut state) = self.state.lock() {
            state.rebuilding = false;
        }
    }

    fn renderer_begin(&self) -> bool {
        let Ok(mut state) = self.state.lock() else { return false };
        if state.rebuilding || state.last_renderer.is_some_and(|time| time.elapsed() < Duration::from_secs(30)) {
            return false;
        }
        state.last_renderer = Some(Instant::now());
        true
    }
}

fn report(details: &str) {
    if let Ok(directory) = crate::process::data_directory() {
        let path = directory.join("desktop-webview-recovery.log");
        let reset = path.metadata().is_ok_and(|meta| meta.len() >= 128 * 1024);
        if let Ok(mut file) = std::fs::OpenOptions::new().create(true).write(true).append(!reset).truncate(reset).open(path) {
            let _ = writeln!(file, "{} {details}", chrono::Utc::now().to_rfc3339());
        }
    }
}

fn rebuild(app: AppHandle, label: String, browser_pid: u32) {
    crate::disarm_close_guard(&app);
    let Some(window) = app.get_webview_window(&label) else { return };
    if !app.state::<Recovery>().browser_begin() {
        report(&format!("BrowserProcessExited PID {browser_pid}; automatic recovery limited"));
        let _ = window.set_title("织形 Formloom · 页面恢复已暂停，请重新打开");
        let app_exit = app.clone();
        std::thread::spawn(move || {
            rfd::MessageDialog::new()
                .set_title("织形 Formloom")
                .set_description("界面组件连续异常，自动恢复已暂停。你可以直接关闭窗口并重新打开织形。")
                .set_level(rfd::MessageLevel::Error)
                .show();
            let _ = app_exit;
        });
        return;
    }
    let minimized = window.is_minimized().unwrap_or(false);
    let maximized = window.is_maximized().unwrap_or(false);
    let monitor = window.current_monitor().ok().flatten();
    let monitor_work_area = monitor.as_ref().and_then(|m| {
        let area = m.work_area();
        if area.size.width > 0 && area.size.height > 0 {
            Some(crate::PhysicalBounds {
                x: area.position.x,
                y: area.position.y,
                width: area.size.width,
                height: area.size.height,
            })
        } else {
            None
        }
    });
    let scale_factor = window
        .scale_factor()
        .ok()
        .or_else(|| monitor.as_ref().map(|m| m.scale_factor()))
        .filter(|s| s.is_finite() && *s > 0.0)
        .unwrap_or(1.0);
    let position = if minimized || maximized {
        None
    } else {
        window.outer_position().ok().map(|p| (p.x, p.y))
    };
    let logical_size = if minimized || maximized {
        None
    } else {
        window.inner_size().ok().map(|s| {
            let logical = s.to_logical::<f64>(scale_factor);
            (logical.width, logical.height)
        })
    };
    let geometry = crate::RecoveryGeometry {
        monitor_work_area,
        scale_factor,
        position,
        logical_size,
        maximized,
    };
    app.state::<crate::bridge::Host>().disconnect_streams();
    report(&format!("BrowserProcessExited PID {browser_pid}; recreating window and keeping sidecar"));
    if let Err(error) = window.destroy() {
        report(&format!("Could not remove the stopped WebView2 window: {error}"));
        app.state::<Recovery>().browser_done();
        return;
    }
    std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(3);
        while app.get_webview_window(&label).is_some() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(35));
        }
        if app.get_webview_window(&label).is_some() {
            report("Stopped WebView2 window was not released in time");
            app.state::<Recovery>().browser_done();
            return;
        }
        // Tauri must dispatch creation from outside the WebView2 callback on Windows.
        for attempt in 1..=2 {
            match crate::open_main_window(&app, Some(geometry)) {
                Ok(window) => {
                    let _ = window.set_focus();
                    report("BrowserProcessExited; window recreated");
                    app.state::<Recovery>().browser_done();
                    return;
                }
                Err(error) => {
                    report(&format!("WebView2 creation attempt {attempt} failed: {error}"));
                    if app.get_webview_window(&label).is_some() { break; }
                    if attempt == 1 { std::thread::sleep(Duration::from_millis(450)); }
                }
            }
        }
        app.state::<Recovery>().browser_done();
        if app.get_webview_window(&label).is_none() {
            rfd::MessageDialog::new()
                .set_title("织形 Formloom")
                .set_description("页面恢复失败。请重新打开织形，可以在任务队列查看已保留的状态。")
                .set_level(rfd::MessageLevel::Error)
                .show();
            app.exit(1);
        }
    });
}

pub fn watch(window: &WebviewWindow) -> tauri::Result<()> {
    let app = window.app_handle().clone();
    let label = window.label().to_owned();
    window.with_webview(move |webview| unsafe {
        let result = (|| {
            let core = webview.controller().CoreWebView2()?;
            let render_app = app.clone();
            let render_label = label.clone();
            let renderer = ProcessFailedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                args.ProcessFailedKind(&mut kind)?;
                let mut details = format!("ProcessFailed kind={}", kind.0);
                if let Ok(info) = args.cast::<ICoreWebView2ProcessFailedEventArgs2>() {
                    let mut code = 0;
                    let mut reason = COREWEBVIEW2_PROCESS_FAILED_REASON::default();
                    if info.ExitCode(&mut code).is_ok() { details.push_str(&format!(" exit=0x{:08X}", code as u32)); }
                    if info.Reason(&mut reason).is_ok() { details.push_str(&format!(" reason={}", reason.0)); }
                }
                report(&details);
                if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                    let handle = render_app.clone();
                    let label = render_label.clone();
                    let _ = render_app.run_on_main_thread(move || {
                        crate::disarm_close_guard(&handle);
                        if let Some(window) = handle.get_webview_window(&label) {
                            if handle.state::<Recovery>().renderer_begin() {
                                handle.state::<crate::bridge::Host>().disconnect_streams();
                                report("RenderProcessExited; reloading page and keeping sidecar");
                                if let Err(error) = window.reload() {
                                    report(&format!("RenderProcessExited; reload failed: {error}"));
                                }
                            } else {
                                report("RenderProcessExited; automatic recovery limited");
                                std::thread::spawn(move || {
                                    rfd::MessageDialog::new()
                                        .set_title("织形 Formloom")
                                        .set_description("界面渲染进程连续异常，自动恢复已暂停。请关闭窗口并重新打开织形。")
                                        .set_level(rfd::MessageLevel::Error)
                                        .show();
                                });
                            }
                        }
                    });
                }
                Ok(())
            }));
            core.add_ProcessFailed(&renderer, &mut 0)?;

            let env = webview.environment().cast::<ICoreWebView2Environment5>()?;
            let browser = BrowserProcessExitedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut kind = COREWEBVIEW2_BROWSER_PROCESS_EXIT_KIND::default();
                args.BrowserProcessExitKind(&mut kind)?;
                if kind == COREWEBVIEW2_BROWSER_PROCESS_EXIT_KIND_FAILED {
                    let mut pid = 0;
                    args.BrowserProcessId(&mut pid)?;
                    let handle = app.clone();
                    let label = label.clone();
                    let _ = app.run_on_main_thread(move || rebuild(handle, label, pid));
                }
                Ok(())
            }));
            env.add_BrowserProcessExited(&browser, &mut 0)
        })();
        if let Err(error) = result {
            report(&format!("Could not observe WebView2 process failures: {error}"));
        }
    })
}
