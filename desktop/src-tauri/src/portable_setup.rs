//! Enter the portable first-run window before WebView2 or the sidecar is needed.
use std::{os::windows::ffi::OsStrExt, path::{Component, Path, PathBuf}, process::Command};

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

fn normalize_for_prefix(path: &Path) -> String {
    let text = crate::process::display_windows_path(path);
    text.replace('/', "\\").trim_end_matches('\\').to_ascii_lowercase()
}

fn default_system_temp_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(local) = std::env::var_os("LOCALAPPDATA").filter(|v| !v.is_empty()) {
        roots.push(PathBuf::from(local).join("Temp"));
    }
    roots
}

fn custom_temp_roots() -> Vec<PathBuf> {
    let defaults = default_system_temp_roots();
    let mut roots = Vec::new();
    for key in ["TEMP", "TMP"] {
        if let Some(val) = std::env::var_os(key).filter(|v| !v.is_empty()) {
            let candidate = PathBuf::from(val);
            if !is_under_any_root(&candidate, &defaults) {
                roots.push(candidate);
            }
        }
    }
    roots
}

pub(crate) fn system_temp_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    for key in ["TEMP", "TMP"] {
        if let Some(val) = std::env::var_os(key).filter(|v| !v.is_empty()) {
            roots.push(PathBuf::from(val));
        }
    }
    roots.extend(default_system_temp_roots());
    roots
}

fn is_under_any_root(folder: &Path, roots: &[PathBuf]) -> bool {
    let norm = normalize_for_prefix(folder);
    for root in roots {
        let r = normalize_for_prefix(root);
        if !r.is_empty() && (norm == r || norm.starts_with(&(r.clone() + "\\"))) {
            return true;
        }
        if let Ok(canon) = std::fs::canonicalize(root) {
            let cr = normalize_for_prefix(&canon);
            if !cr.is_empty() && (norm == cr || norm.starts_with(&(cr.clone() + "\\"))) {
                return true;
            }
        }
    }
    false
}

fn has_archive_preview_segment(folder: &Path) -> bool {
    for comp in folder.components() {
        if let Component::Normal(seg) = comp {
            let lower = seg.to_string_lossy().to_ascii_lowercase();
            if lower.starts_with("rar$")
                || lower.starts_with("bnz.")
                || lower.starts_with("wzse")
                || (lower.starts_with("7z") && lower.contains("tmp"))
                || lower.starts_with("temp1_")
                || lower.starts_with("temp2_")
            {
                return true;
            }
        }
    }
    false
}

fn has_zip_extension_segment(folder: &Path) -> bool {
    folder.components().any(|comp| {
        matches!(comp, Component::Normal(seg) if seg.to_string_lossy().to_ascii_lowercase().ends_with(".zip"))
    })
}

fn has_complete_bundle_layout(folder: &Path) -> bool {
    folder.join("service").join("start_service.py").is_file()
        || folder.join("starter").join("Formloom.Setup.exe").is_file()
}

/// Detect launches directly from a ZIP preview window or Windows system Temp directory.
pub(crate) fn is_temporary_archive_dir(folder: &Path, temp_roots: &[PathBuf]) -> bool {
    is_under_any_root(folder, temp_roots) || has_archive_preview_segment(folder)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TempLaunchDecision {
    Allow,
    ConfirmCustomTemp,
    Block,
}

fn classify_temp_launch(
    folder: &Path,
    default_temps: &[PathBuf],
    custom_temps: &[PathBuf],
    complete_layout: bool,
) -> TempLaunchDecision {
    if is_under_any_root(folder, default_temps) || has_archive_preview_segment(folder) {
        return TempLaunchDecision::Block;
    }
    let in_custom_temp = is_under_any_root(folder, custom_temps);
    if !complete_layout && (in_custom_temp || has_zip_extension_segment(folder)) {
        return TempLaunchDecision::Block;
    }
    if in_custom_temp {
        return TempLaunchDecision::ConfirmCustomTemp;
    }
    TempLaunchDecision::Allow
}

/// Returns true when setup has handled this launch, including a user cancellation.
pub fn handled() -> bool {
    // This is still single-threaded. Setup and the WebView runtime must see the same usable override.
    if std::env::var_os(FIXED_WEBVIEW).is_some_and(|value| !usable_fixed_webview(Path::new(&value))) {
        std::env::remove_var(FIXED_WEBVIEW);
    }
    let Ok(exe) = std::env::current_exe() else { return false };
    let Some(folder) = exe.parent() else { return false };
    let production = cfg!(feature = "custom-protocol") && !cfg!(feature = "host-acceptance")
        && exe.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.eq_ignore_ascii_case("Formloom.exe"));
    let has_override = std::env::var_os("FORMLOOM_SERVICE_ROOT").is_some_and(|p| !p.is_empty())
        || std::env::var_os("FORMLOOM_ALLOW_TEMP_BUNDLE").is_some_and(|v| v == "1");
    if production && !has_override {
        match classify_temp_launch(
            folder,
            &default_system_temp_roots(),
            &custom_temp_roots(),
            has_complete_bundle_layout(folder),
        ) {
            TempLaunchDecision::Block => {
                rfd::MessageDialog::new()
                    .set_title("织形 · 请先解压后再运行")
                    .set_description(
                        "检测到织形正从系统临时目录或压缩包预览窗口运行。\n\n请先关闭此窗口，将整个安装包完整解压到普通文件夹（例如 D:\\Formloom），再双击里面的 Formloom.exe 打开。"
                    )
                    .set_level(rfd::MessageLevel::Warning)
                    .show();
                return true;
            }
            TempLaunchDecision::ConfirmCustomTemp => {
                let decision = rfd::MessageDialog::new()
                    .set_title("织形 · 临时目录运行提示")
                    .set_description(
                        "检测到织形位于自定义临时目录（TEMP/TMP）内，系统或清理工具可能会误删程序文件。建议先移动到独立文件夹（例如 D:\\Formloom）。\n\n是否仍要继续启动？"
                    )
                    .set_level(rfd::MessageLevel::Warning)
                    .set_buttons(rfd::MessageButtons::YesNo)
                    .show();
                if decision != rfd::MessageDialogResult::Yes {
                    return true;
                }
            }
            TempLaunchDecision::Allow => {}
        }
    }
    let resources = folder.join("starter");
    if !resources.is_dir() {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_temp_and_archive_preview_folders() {
        let roots = vec![PathBuf::from(r"C:\Users\Demo\AppData\Local\Temp")];
        assert!(is_temporary_archive_dir(Path::new(r"C:\Users\Demo\AppData\Local\Temp\Formloom"), &roots));
        assert!(is_temporary_archive_dir(Path::new(r"C:\Users\Demo\AppData\Local\Temp\Rar$EXa123\Formloom"), &roots));
        assert!(is_temporary_archive_dir(Path::new(r"D:\Extract\Temp1_Formloom-Windows-x64.zip\Formloom"), &roots));
        assert!(is_temporary_archive_dir(Path::new(r"D:\Work\Rar$DRb0.123\Formloom"), &roots));
        assert!(is_temporary_archive_dir(Path::new(r"D:\Work\BNZ.65f8a2\Formloom"), &roots));
        assert!(!is_temporary_archive_dir(Path::new(r"D:\Formloom"), &roots));
        assert!(!is_temporary_archive_dir(Path::new(r"D:\Games\Forza\Formloom-Portable"), &roots));
        assert!(!is_temporary_archive_dir(Path::new(r"D:\Downloads\Formloom-2.2.0.zip\Formloom"), &roots));

        let custom = vec![PathBuf::from(r"D:\Temp")];
        assert_eq!(
            classify_temp_launch(Path::new(r"D:\Downloads\Formloom-2.2.0.zip\Formloom"), &roots, &custom, true),
            TempLaunchDecision::Allow
        );
        assert_eq!(
            classify_temp_launch(Path::new(r"D:\Downloads\Formloom-2.2.0.zip\Formloom"), &roots, &custom, false),
            TempLaunchDecision::Block
        );
        assert_eq!(
            classify_temp_launch(Path::new(r"D:\Temp\Formloom"), &roots, &custom, true),
            TempLaunchDecision::ConfirmCustomTemp
        );
        assert_eq!(
            classify_temp_launch(Path::new(r"D:\Temp\Formloom"), &roots, &custom, false),
            TempLaunchDecision::Block
        );
    }
}
