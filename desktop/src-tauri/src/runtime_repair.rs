use std::{
    fs,
    io::{BufRead, BufReader, ErrorKind},
    os::windows::process::CommandExt,
    path::Path,
    process::{Command, Stdio},
    sync::Mutex,
};
use tauri::{AppHandle, Emitter};
use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;
use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::engine_profile::{self, Engine};
static INSTALLING: Mutex<()> = Mutex::new(());
static MODEL_INSTALLING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Serialize)]
pub struct StartupCheck {
    kind: &'static str,
    detail: String,
    missing: Vec<&'static str>,
    component_bytes: u64,
    cached: bool,
}

impl StartupCheck {
    fn advice(kind: &'static str, detail: impl Into<String>) -> Self {
        Self { kind, detail: detail.into(), missing: Vec::new(), component_bytes: 0, cached: false }
    }
}

pub fn occupied(root: &Path) -> bool {
    let path = root.join("service.lock");
    let Ok(file) = fs::OpenOptions::new().read(true).write(true).open(path) else { return false };
    matches!(file.try_lock(), Err(std::fs::TryLockError::WouldBlock))
}

pub fn interrupted(service: &Path) -> bool {
    let Some(app) = service.parent() else { return false };
    if let Some(matches) = executable_matches_catalog(app) {
        return !matches;
    }
    app.join("formloom-core.json").is_file() && fs::read_dir(app).ok().is_some_and(|files| {
        files.filter_map(Result::ok).any(|file| {
            let name = file.file_name();
            let name = name.to_string_lossy().to_ascii_lowercase();
            name.strip_prefix("formloom.exe.update-")
                .and_then(|part| part.strip_suffix(".previous"))
                .is_some_and(|id| id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()))
                && file.file_type().is_ok_and(|kind| kind.is_file())
        })
    })
}

fn executable_matches_catalog(app: &Path) -> Option<bool> {
    let catalog = app.join("FILES.json");
    let info = fs::metadata(&catalog).ok()?;
    if !info.is_file() || info.len() > 12 * 1024 * 1024 { return None; }
    let value: serde_json::Value = serde_json::from_slice(&fs::read(catalog).ok()?).ok()?;
    let expected = value["files"].as_array()?.iter().find(|item| item["path"] == "Formloom.exe")?["sha256"].as_str()?;
    let exe = fs::read(app.join("Formloom.exe")).ok()?;
    Some(format!("{:x}", Sha256::digest(exe)).eq_ignore_ascii_case(expected))
}

#[tauri::command]
pub async fn check_startup_repair(host: tauri::State<'_, crate::bridge::Host>) -> Result<StartupCheck, String> {
    let owns_session = host.owns_service_session();
    tauri::async_runtime::spawn_blocking(move || check(owns_session)).await.map_err(|error| error.to_string())
}

fn check(owns_session: bool) -> StartupCheck {
    let data = match crate::data_location::location() {
        Ok(value) => value,
        Err(error) => return StartupCheck::advice("data", error),
    };
    if !owns_session && occupied(&data.path) {
        return StartupCheck::advice("occupied", "同一数据目录正由另一个织形窗口使用。请保存并正常关闭该窗口，再重新连接。");
    }
    let Ok(service) = crate::process::service_directory() else {
        return StartupCheck::advice("diagnostic", "无法定位服务。请导出诊断以核对启动环境。");
    };
    if interrupted(&service) {
        return StartupCheck::advice("interrupted", "安装目录的程序和清单不一致。请保留原目录，使用官方升级向导在独立目录安装；情况不明时请先导出诊断。");
    }
    let engine = match engine_profile::installed(&service) {
        Ok(engine) => engine,
        Err(error) => return StartupCheck::advice("interrupted", error),
    };
    let missing = missing(&service);
    if missing.is_empty() {
        return StartupCheck::advice("diagnostic", "没有发现可安全补齐的基础组件。请试重新连接，或导出诊断。");
    }
    let module = engine.archive();
    let component_bytes = module["size_bytes"].as_u64().unwrap_or_default();
    let cache = data.path.join("runtime-repair/cache").join(module["asset_name"].as_str().unwrap_or(""));
    let cached = fs::symlink_metadata(&cache).is_ok_and(|metadata| metadata.is_file()
        && !crate::process::is_link_metadata(&cache, &metadata)
        && metadata.len() == component_bytes);
    let label = match engine {
        Engine::Vulkan => "通用引擎（Vulkan）",
        Engine::Cuda => "标准引擎（CUDA）",
    };
    StartupCheck { kind: "missing", detail: format!("将校验织形官方{label}基础运行包，只补缺少的文件。"),
        missing, component_bytes, cached }
}

#[tauri::command]
pub fn open_recovery_release() -> Result<(), String> {
    use std::ptr::null;
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
    let result = unsafe { ShellExecuteW(std::ptr::null_mut(), windows_sys::w!("open"),
        windows_sys::w!("https://github.com/Wunsch2048/Formloom/releases/latest"),
        null(), null(), SW_SHOWNORMAL) };
    if result as isize > 32 { Ok(()) } else { Err("无法打开官方发布页。".into()) }
}

/// Only recognize absent files in a real portable core, never general service errors.
pub fn missing(service: &Path) -> Vec<&'static str> {
    if std::env::var_os("FORMLOOM_SERVICE_ROOT").is_some_and(|value| !value.is_empty()) {
        return Vec::new();
    }
    let Some(app) = service.parent() else { return Vec::new() };
    if !service.join("start_service.py").is_file()
        || !service.join("unified/service/start_service.py").is_file()
        || !service.join("unified/service/portrait-runtime.json").is_file()
        || !app.join("Formloom.exe").is_file()
    {
        return Vec::new();
    }
    let Ok(engine) = engine_profile::installed(service) else { return Vec::new() };
    let mut groups = Vec::new();
    for name in engine.required().lines() {
        let name = name.trim();
        if name.is_empty() {
            continue;
        }
        let needs_repair = match fs::symlink_metadata(app.join(name)) {
            Err(error) if error.kind() == ErrorKind::NotFound => true,
            Ok(meta) => !meta.is_file() || meta.len() == 0,
            Err(_) => false,
        };
        if !needs_repair {
            continue;
        }
        let label = if name.contains("/python/") { "Python" }
            else if name.contains("/cuda/") { "CUDA 运行文件" }
            else if name.ends_with("/guard.dll") || name.contains("/_skeletonize_") { "车标字标运行文件" }
            else if name.contains("/onnxruntime/") { "图像处理运行文件" }
            else if name.ends_with("/engine.json") { "引擎配置" }
            else { "服务依赖" };
        if !groups.contains(&label) {
            groups.push(label);
        }
    }
    groups
}

#[tauri::command]
pub async fn repair_runtime(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || install(&app))
        .await.map_err(|_| "补装基础运行环境的任务中断。".to_string())?
}

#[tauri::command]
pub async fn ai_models_status(host: tauri::State<'_, crate::bridge::Host>) -> Result<serde_json::Value, String> {
    let _activity = host.data_access()?;
    host.model_install_status().await
}

static MODEL_MAINT_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

fn next_maintenance_owner() -> String {
    let seq = MODEL_MAINT_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    format!("tauri-{}-{}", std::process::id(), seq)
}

async fn release_maintenance_with_retry(host: &crate::bridge::Host, owner: &str) -> Result<(), String> {
    let mut last_err = None;
    for attempt in 0..3u8 {
        match host.set_model_maintenance(false, owner, 0).await {
            Ok(()) => return Ok(()),
            Err(err) => {
                last_err = Some(err);
                if attempt < 2 {
                    tokio::time::sleep(std::time::Duration::from_millis(150)).await;
                }
            }
        }
    }
    Err(last_err.unwrap_or_else(|| "无法退出模型维护状态，请重试。".into()))
}

async fn run_with_maintenance_renewal<F>(
    host: &crate::bridge::Host,
    owner: &str,
    ttl_secs: u32,
    renew_every_secs: u64,
    work: F,
) -> Result<Result<(), String>, String>
where
    F: FnOnce() -> Result<(), String> + Send + 'static,
{
    let mut handle = tauri::async_runtime::spawn_blocking(work);
    let mut ticker = tokio::time::interval(std::time::Duration::from_secs(renew_every_secs));
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    // Skip the immediate first tick so we only renew when approaching TTL expiry.
    ticker.tick().await;
    loop {
        tokio::select! {
            res = &mut handle => {
                return res.map_err(|_| "本地 AI 模型维护任务中断。".to_string());
            }
            _ = ticker.tick() => {
                let _ = host.set_model_maintenance(true, owner, ttl_secs).await;
            }
        }
    }
}

#[tauri::command]
pub async fn install_ai_models(app: AppHandle, host: tauri::State<'_, crate::bridge::Host>) -> Result<serde_json::Value, String> {
    let _activity = host.data_access()?;
    let _model_install = MODEL_INSTALLING.try_lock().map_err(|_| "正在补装本地 AI 模型。".to_string())?;
    let data = host.model_data_path().await?;
    let owner = next_maintenance_owner();
    if let Err(err) = host.set_model_maintenance(true, &owner, 600).await {
        // Best-effort release with the same owner in case server processed active=true but response dropped (P1-10).
        let _ = release_maintenance_with_retry(&host, &owner).await;
        return Err(err);
    }
    let installed = run_with_maintenance_renewal(&host, &owner, 600, 420, move || {
        let _lock = INSTALLING.try_lock().map_err(|_| "正在补装织形组件。".to_string())?;
        let service = crate::process::service_directory().map_err(|error| error.to_string())?;
        if interrupted(&service) { return Err("程序安装尚不完整，请先修复程序。".into()); }
        let root = service.parent().ok_or("找不到软件安装目录")?;
        run_helper(&app, root, &data, &["ai-models"], true)
    }).await;
    let resumed = release_maintenance_with_retry(&host, &owner).await;
    installed??;
    resumed?;
    let status = host.model_install_status().await?;
    if status["status"] != "installed" || status["mode"] != "full" || status["verified"] != true {
        return Err("模型未通过服务复检，请重试。".into());
    }
    Ok(status)
}

#[tauri::command]
pub async fn uninstall_ai_models(
    app: AppHandle,
    host: tauri::State<'_, crate::bridge::Host>,
    target_mode: Option<String>,
    remove_cache: Option<bool>,
) -> Result<serde_json::Value, String> {
    let mode = match target_mode.as_deref() {
        Some("handdraw") => "handdraw".to_string(),
        Some("minimal") | None => "minimal".to_string(),
        _ => return Err("不支持的目标工作区模式。".into()),
    };
    let clear_cache = remove_cache.unwrap_or(false);
    let _activity = host.data_access()?;
    let _model_install = MODEL_INSTALLING.try_lock().map_err(|_| "正在维护本地 AI 模型，请稍候。".to_string())?;
    let data = host.model_data_path().await?;
    let owner = next_maintenance_owner();
    if let Err(err) = host.set_model_maintenance(true, &owner, 300).await {
        let _ = release_maintenance_with_retry(&host, &owner).await;
        return Err(err);
    }
    let mode_for_worker = mode.clone();
    let removed = run_with_maintenance_renewal(&host, &owner, 300, 200, move || {
        let _lock = INSTALLING.try_lock().map_err(|_| "正在维护织形组件，请稍候。".to_string())?;
        let service = crate::process::service_directory().map_err(|error| error.to_string())?;
        if interrupted(&service) { return Err("程序安装尚不完整，请先修复程序。".into()); }
        let root = service.parent().ok_or("找不到软件安装目录")?;
        let mut helper_args: Vec<&str> = vec!["ai-models-remove", &mode_for_worker];
        if clear_cache {
            helper_args.push("clear-cache");
        }
        run_helper(&app, root, &data, &helper_args, true)
    }).await;
    let resumed = release_maintenance_with_retry(&host, &owner).await;
    removed??;
    resumed?;
    let status = host.model_install_status().await?;
    if status["status"] != "not_installed" {
        return Err("部分模型文件未能移除，请确认无其他程序占用后重试。".into());
    }
    Ok(status)
}

fn install(app: &AppHandle) -> Result<(), String> {
    let _lock = INSTALLING.try_lock().map_err(|_| "正在补装基础运行环境。".to_string())?;
    let service = crate::process::service_directory().map_err(|error| error.to_string())?;
    if check(false).kind != "missing" {
        return Err("当前启动问题不能通过补装基础运行环境解决，请重新检查。".into());
    }
    if missing(&service).is_empty() {
        return Err("未发现缺失的基础运行环境文件，请重新连接。".into());
    }
    let root = service.parent().ok_or("找不到软件安装目录")?;
    let data = crate::data_location::location()?.path;
    run_helper(app, root, &data, &[], false)?;
    if !missing(&service).is_empty() {
        return Err("仍有启动组件缺失，请重试。".into());
    }
    Ok(())
}

fn run_helper(app: &AppHandle, root: &Path, data: &Path, extra_args: &[&str], models: bool) -> Result<(), String> {
    let work = tempfile::tempdir().map_err(|_| "无法创建补装临时目录，请检查临时文件夹写入权限。".to_string())?;
    let helper = work.path().join("Formloom.RuntimeRepair.exe");
    fs::write(&helper, include_bytes!(concat!(env!("OUT_DIR"), "/Formloom.RuntimeRepair.exe")))
        .map_err(|_| "无法写入组件安装程序，请检查安全软件是否拦截或磁盘空间是否充足。".to_string())?;
    let root = crate::process::strip_windows_verbatim(root);
    let data = crate::process::strip_windows_verbatim(data);
    let delays = [100u64, 160, 240, 350];
    let mut child = None;
    for attempt in 0..=delays.len() {
        let mut command = Command::new(&helper);
        command.args([&root, &data]);
        for arg in extra_args { command.arg(arg); }
        match command
            .current_dir(&root)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
        {
            Ok(spawned) => { child = Some(spawned); break; }
            Err(error) if attempt < delays.len() && matches!(error.raw_os_error(), Some(32) | Some(5)) => {
                std::thread::sleep(std::time::Duration::from_millis(delays[attempt]));
            }
            Err(error) => {
                let hint = if matches!(error.raw_os_error(), Some(5) | Some(32)) {
                    "文件被安全软件拦截或正在扫描占用，请检查杀毒软件拦截记录后重试。"
                } else {
                    "请重试或导出诊断包查看详情。"
                };
                return Err(format!("无法启动组件安装程序：{hint}"));
            }
        }
    }
    let mut child = child.ok_or_else(|| "无法启动组件安装程序，请稍后重试。".to_string())?;
    let reader = BufReader::new(child.stdout.take().expect("runtime installer stdout"));
    let mut error = None;
    for line in reader.lines().map_while(Result::ok) {
        if let Some(message) = line.strip_prefix("model-progress\t") {
            if models {
                if let Ok(value) = serde_json::from_str::<serde_json::Value>(message) {
                    let _ = app.emit("formloom://ai-models-install", value);
                }
            }
        } else if let Some(message) = line.strip_prefix("progress\t") {
            if !models { let _ = app.emit("formloom://runtime-repair", message); }
        } else if let Some(message) = line.strip_prefix("error\t") {
            error = Some(message.to_owned());
        }
    }
    let status = child.wait().map_err(|_| "无法读取组件安装结果。".to_string())?;
    if !status.success() {
        return Err(error.unwrap_or_else(|| "组件补装未完成，请重试。".into()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_detects_zero_byte_corrupted_runtime_files() {
        let temp = tempfile::tempdir().unwrap();
        let app = temp.path();
        let service = app.join("service");
        fs::create_dir_all(service.join("unified/service")).unwrap();
        fs::write(app.join("Formloom.exe"), b"exe").unwrap();
        fs::write(service.join("start_service.py"), b"# ok").unwrap();
        fs::write(service.join("unified/service/start_service.py"), b"# ok").unwrap();
        fs::write(service.join("unified/service/portrait-runtime.json"), br#"{"schema":"formloom.portrait-active-slots/1"}"#).unwrap();

        for rel in Engine::Cuda.required().lines() {
            let full = app.join(rel.trim());
            if let Some(parent) = full.parent() {
                fs::create_dir_all(parent).unwrap();
            }
            fs::write(&full, b"valid-bytes").unwrap();
        }
        assert!(missing(&service).is_empty());

        // Truncate a critical CUDA DLL to 0 bytes -> must be detected as missing/damaged
        fs::write(app.join("service/deps/cuda/bin/cudart64_12.dll"), b"").unwrap();
        let detected = missing(&service);
        assert!(detected.contains(&"CUDA 运行文件"), "expected CUDA group for 0-byte file, got {detected:?}");
    }
}
