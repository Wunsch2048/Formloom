use sha2::{Digest, Sha256};
use std::{io::Read, path::PathBuf};

const HELPER_PIN: Option<&str> = option_env!("FORMLOOM_UPGRADE_HELPER_PIN");

fn helper_sha() -> Option<&'static str> {
    HELPER_PIN?.strip_prefix("formloom-upgrade-helper-sha256:")
}

fn installed_helper() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let path = exe.parent()?.join("service").join("native").join("Formloom.Upgrade.exe");
    helper_sha().filter(|_| path.is_file()).map(|_| path)
}

#[tauri::command]
pub fn available() -> bool {
    let Some(path) = installed_helper() else { return false };
    let Ok(metadata) = std::fs::symlink_metadata(&path) else { return false };
    if !metadata.is_file() || metadata.len() > 2 * 1024 * 1024 {
        return false;
    }
    std::fs::File::open(path).and_then(|file| {
        let mut data = Vec::new();
        file.take(2 * 1024 * 1024 + 1).read_to_end(&mut data)?;
        Ok(Some(format!("{:x}", Sha256::digest(data)).as_str()) == helper_sha())
    }).unwrap_or(false)
}

#[tauri::command]
pub async fn launch_versioned_upgrade(version: String) -> Result<(), String> {
    let safe = |value: &str| {
        let parts = value.split('.').collect::<Vec<_>>();
        parts.len() == 3 && parts.iter().all(|part| {
            !part.is_empty() && part.len() <= 5 && part.bytes().all(|byte| byte.is_ascii_digit())
        })
    };
    if !safe(&version) {
        return Err("升级版本无效".into());
    }
    let number = |value: &str| value.split('.').filter_map(|part| part.parse::<u32>().ok()).collect::<Vec<_>>();
    if number(&version) <= number(env!("CARGO_PKG_VERSION")) {
        return Err("目标版本未高于当前版本".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let path = installed_helper().ok_or("缺少受信的本地升级向导")?;
        let mut options = std::fs::OpenOptions::new();
        options.read(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            options.share_mode(1);
        }
        let mut helper = options.open(&path).map_err(|e| e.to_string())?;
        let files = std::fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
        if !files.is_file() || files.file_type().is_symlink() || files.len() > 2 * 1024 * 1024 {
            return Err("本地升级向导格式无效".into());
        }
        let mut data = Vec::new();
        (&mut helper).take(2 * 1024 * 1024 + 1).read_to_end(&mut data).map_err(|e| e.to_string())?;
        let digest = format!("{:x}", Sha256::digest(data));
        if Some(digest.as_str()) != helper_sha() {
            return Err("本地升级向导校验失败，请使用官方完整包".into());
        }
        let directory = std::env::current_exe().map_err(|e| e.to_string())?;
        let app = directory.parent().ok_or("本机程序目录不可用")?;
        std::process::Command::new(&path).arg(version).arg(app)
            .spawn().map(|_| ()).map_err(|e| e.to_string())
    }).await.map_err(|e| e.to_string())?
}
