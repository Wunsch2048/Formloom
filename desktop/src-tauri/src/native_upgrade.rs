use sha2::{Digest, Sha256};
use std::{io::Read, path::{Path, PathBuf}};

const HELPER_PIN: Option<&str> = option_env!("FORMLOOM_UPGRADE_HELPER_PIN");

fn helper_sha() -> Option<&'static str> {
    HELPER_PIN?.strip_prefix("formloom-upgrade-helper-sha256:")
}

pub(crate) fn diagnostic_identity(exe: Option<&Path>, version: &str) -> serde_json::Value {
    let marker = exe.and_then(Path::parent).map(|parent| parent.join("release-identity.json"));
    let mut identity = serde_json::json!({"version":version,"channel":"stable","build":0});
    if let Some(path) = marker {
        match std::fs::File::open(path) {
            Ok(file) => {
                let mut bytes = Vec::new();
                let known = file.take(4097).read_to_end(&mut bytes).ok()
                    .filter(|&count| count <= 4096)
                    .and_then(|_| serde_json::from_slice::<serde_json::Value>(&bytes).ok());
                identity = match known {
                    Some(value) if value["version"] == version && (
                        value["channel"] == "stable" && value["build"].as_u64() == Some(0) ||
                        value["channel"] == "preview" && value["build"].as_u64().is_some_and(|n| n > 0 && n <= i32::MAX as u64)
                    ) => serde_json::json!({"version":version,"channel":value["channel"],"build":value["build"]}),
                    _ => serde_json::json!({"version":version,"channel":null,"build":null,"error":"release_identity_invalid"}),
                };
            }
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                identity = serde_json::json!({"version":version,"channel":null,"build":null,"error":"release_identity_unreadable"});
            }
            Err(_) => {}
        }
    }
    identity["exe_sha256"] = serde_json::json!(exe.and_then(|path| {
        let mut file = std::fs::File::open(path).ok()?;
        let mut hash = Sha256::new();
        let mut buffer = [0u8; 65536];
        loop {
            let n = file.read(&mut buffer).ok()?;
            if n == 0 { break }
            hash.update(&buffer[..n]);
        }
        Some(format!("{:x}", hash.finalize()))
    }));
    identity
}

fn installed_helper() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let service = exe.parent()?.join("service");
    // Legacy upgrade payloads contain only the CUDA catalog and core.
    if crate::engine_profile::installed(&service).ok()? != crate::engine_profile::Engine::Cuda {
        return None;
    }
    let path = service.join("native").join("Formloom.Upgrade.exe");
    helper_sha().filter(|_| path.is_file()).map(|_| path)
}

#[tauri::command]
pub fn available() -> bool {
    let Some(path) = installed_helper() else { return false };
    let Ok(metadata) = std::fs::symlink_metadata(&path) else { return false };
    if !metadata.is_file() || crate::process::is_link_metadata(&path, &metadata) || metadata.len() > 2 * 1024 * 1024 {
        return false;
    }
    std::fs::File::open(path).and_then(|file| {
        let mut data = Vec::new();
        file.take(2 * 1024 * 1024 + 1).read_to_end(&mut data)?;
        Ok(Some(format!("{:x}", Sha256::digest(data)).as_str()) == helper_sha())
    }).unwrap_or(false)
}

#[tauri::command]
pub async fn launch_versioned_upgrade(version: String, host: tauri::State<'_, crate::bridge::Host>) -> Result<(), String> {
    let reply = crate::bridge::http_json(host, "GET".into(), "/update/status".into(), None).await?;
    let target = &reply.body["upgrade_target"];
    let digest = |key: &str| target[key].as_str()
        .filter(|v| v.len() == 64 && v.bytes().all(|b| b.is_ascii_hexdigit())).map(str::to_owned);
    if reply.status != 200 || target["version"].as_str() != Some(&version) {
        return Err("目标版本已变化，请重新检查更新".into());
    }
    let payload = digest("payload_sha256").ok_or("升级数据缺少可信指纹")?;
    let catalog = digest("catalog_sha256").unwrap_or("-".into());
    let core = digest("core_sha256").unwrap_or("-".into());
    let channel = target["channel"].as_str().filter(|s| matches!(*s, "stable" | "preview"))
        .ok_or("升级渠道无效")?.to_owned();
    let build = target["build"].as_u64().ok_or("升级构建号无效")?;
    if channel == "preview" && reply.body["current_identity"]["channel"] != "preview" {
        return Err("正式版不接收预览构建".into());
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
        let mut helper = options.open(&path)
            .map_err(|_| "无法读取本地升级向导，可能被安全软件拦截或被其他进程占用".to_string())?;
        let files = std::fs::symlink_metadata(&path)
            .map_err(|_| "无法核验本地升级向导文件状态".to_string())?;
        if !files.is_file() || crate::process::is_link_metadata(&path, &files) || files.len() > 2 * 1024 * 1024 {
            return Err("本地升级向导格式无效".into());
        }
        let mut data = Vec::new();
        (&mut helper).take(2 * 1024 * 1024 + 1).read_to_end(&mut data)
            .map_err(|_| "读取本地升级向导失败，请重试".to_string())?;
        let digest = format!("{:x}", Sha256::digest(data));
        if Some(digest.as_str()) != helper_sha() {
            return Err("本地升级向导校验失败，请使用官方完整包".into());
        }
        let directory = std::env::current_exe().map_err(|_| "无法定位当前程序路径".to_string())?;
        let app = crate::process::strip_windows_verbatim(directory.parent().ok_or("本机程序目录不可用")?);
        std::process::Command::new(&path).arg(version).arg(&app)
            .args([channel, build.to_string(), payload, catalog, core])
            .spawn().map(|_| ()).map_err(|e| {
                if matches!(e.raw_os_error(), Some(5) | Some(32)) {
                    "无法启动本地升级向导：文件可能被安全软件拦截或占用，请检查杀毒软件后重试".to_string()
                } else {
                    "无法启动本地升级向导，请稍后重试或下载独立升级器".to_string()
                }
            })
    }).await.map_err(|_| "启动本地升级向导中断，请重试".to_string())?
}
