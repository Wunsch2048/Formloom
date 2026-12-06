//! Enter the portable first-run window before WebView2 or the sidecar is needed.
use std::{os::windows::ffi::OsStrExt, path::Path, process::Command};

const FIXED_WEBVIEW: &str = "WEBVIEW2_BROWSER_EXECUTABLE_FOLDER";

#[link(name = "kernel32")]
extern "system" {
    fn GetBinaryTypeW(path: *const u16, kind: *mut u32) -> i32;
}

fn usable_fixed_webview(path: &Path) -> bool {
    if !path.is_absolute() || !path.join("msedge.dll").metadata().is_ok_and(|info| info.is_file() && info.len() > 0) {
        return false;
    }
    let exe = path.join("msedgewebview2.exe");
    let wide: Vec<u16> = exe.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let mut kind = 0;
    let recognized = unsafe { GetBinaryTypeW(wide.as_ptr(), &mut kind) } != 0;
    recognized && kind == 6 // SCS_64BIT_BINARY on the Windows x64 distribution.
}

/// Returns true when setup has handled this launch, including a user cancellation.
pub fn handled() -> bool {
    // This is still single-threaded. Setup and the WebView runtime must see the same usable override.
    if std::env::var_os(FIXED_WEBVIEW).is_some_and(|value| !usable_fixed_webview(Path::new(&value))) {
        std::env::remove_var(FIXED_WEBVIEW);
    }
    let Ok(exe) = std::env::current_exe() else { return false };
    let Some(folder) = exe.parent() else { return false };
    let resources = folder.join("starter");
    if !resources.is_dir() {
        let production = cfg!(feature = "custom-protocol") && !cfg!(feature = "host-acceptance")
            && exe.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.eq_ignore_ascii_case("Formloom.exe"));
        let has_override = std::env::var_os("FORMLOOM_SERVICE_ROOT").is_some_and(|p| !p.is_empty());
        if production && !has_override && !folder.join("service").is_dir() {
            rfd::MessageDialog::new().set_title("织形 · 首次启动")
                .set_description("启动文件旁边缺少便携版组件。请完整解压整个压缩包，再打开里面的 Formloom.exe。")
                .set_level(rfd::MessageLevel::Warning).show();
            return true;
        }
        return false;
    }
    let helper = resources.join("Formloom.Setup.exe");
    match Command::new(helper).current_dir(resources).status() {
        // Setup verified the payload alongside this very host. Continue in this process.
        Ok(status) => status.code() != Some(42),
        Err(error) => {
            rfd::MessageDialog::new().set_title("织形 · 首次启动")
                .set_description(format!("无法打开组件引导。请完整解压便携版后再打开。\n\n{error}"))
                .set_level(rfd::MessageLevel::Error).show();
            true
        }
    }
}
