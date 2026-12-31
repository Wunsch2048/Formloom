use crate::{exports::ExportGrant, process::Session};
use base64::{engine::general_purpose::STANDARD, Engine};
use futures_util::{SinkExt, StreamExt};
use reqwest::{header, Method, Response};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    io::{Cursor, Write},
    path::{Path, PathBuf},
    sync::{atomic::{AtomicU64, Ordering}, Arc, Mutex, Weak},
    time::{Duration, SystemTime},
};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::{oneshot, watch};
use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message};
use url::Url;

pub const MAX_PAYLOAD: usize = 160 * 1024 * 1024;
const MAX_FILE: usize = 64 * 1024 * 1024;
type Startup = Option<Result<Arc<Session>, String>>;
type Streams = Arc<Mutex<HashMap<String, oneshot::Sender<()>>>>;
type FileStamp = (u64, SystemTime, Option<SystemTime>);
struct DeliveryTarget {
    ticket: u64,
    session: Weak<Session>,
    path: PathBuf,
    stamp: Option<FileStamp>,
}

pub struct Host {
    started: watch::Receiver<Startup>,
    starter: watch::Sender<Startup>,
    granted: Mutex<HashSet<PathBuf>>,
    directories: Mutex<HashSet<PathBuf>>,
    work_copies: Mutex<HashMap<String, PathBuf>>,
    exports: Mutex<HashMap<String, ExportGrant>>,
    streams: Streams,
    counter: AtomicU64,
    portrait_checkpoint: Mutex<Option<Value>>,
    data_targets: Mutex<HashSet<PathBuf>>,
    data_activity: tokio::sync::RwLock<()>,
    delivery_activity: tokio::sync::Mutex<()>,
    delivery_target: Mutex<Option<DeliveryTarget>>,
}

fn reset_allowed<T>(state: &Option<Result<T, String>>) -> Result<(), String> {
    match state {
        None => Err("本机引擎正在启动中，请稍候再试。".into()),
        Some(Ok(_)) => Err("本机引擎正在运行，无需重置数据目录。".into()),
        Some(Err(_)) => Ok(()),
    }
}

#[test]
fn reset_requires_failed_startup() {
    assert!(reset_allowed::<()>(&None).unwrap_err().contains("启动中"));
    assert!(reset_allowed(&Some(Ok(()))).unwrap_err().contains("正在运行"));
    assert!(reset_allowed::<()>(&Some(Err("启动失败".into()))).is_ok());
}

impl Host {
    pub fn spawn_initial() -> Self {
        let (sender, receiver) = watch::channel(None);
        let host = Self::new(receiver, sender);
        host.launch(None);
        host
    }

    fn launch(&self, old: Option<Arc<Session>>) {
        let starter = self.starter.clone();
        std::thread::spawn(move || {
            if let Some(session) = old {
                let _ = session.stop_and_wait();
            }
            let _ = starter.send(Some(crate::process::start().map(Arc::new)));
        });
    }

    pub fn owns_service_session(&self) -> bool {
        self.started.borrow().as_ref().is_some_and(Result::is_ok)
    }

    pub fn new(started: watch::Receiver<Startup>, starter: watch::Sender<Startup>) -> Self {
        Self {
            started,
            starter,
            granted: Mutex::new(HashSet::new()),
            directories: Mutex::new(HashSet::new()),
            work_copies: Mutex::new(HashMap::new()),
            exports: Mutex::new(HashMap::new()),
            streams: Arc::default(),
            counter: AtomicU64::new(1),
            portrait_checkpoint: Mutex::new(None),
            data_targets: Mutex::new(HashSet::new()),
            data_activity: tokio::sync::RwLock::new(()),
            delivery_activity: tokio::sync::Mutex::new(()),
            delivery_target: Mutex::new(None),
        }
    }

    async fn session(&self) -> Result<Arc<Session>, String> {
        let mut current = self.started.clone();
        loop {
            if let Some(started) = current.borrow_and_update().clone() {
                return started;
            }
            current.changed().await.map_err(|_| "本机服务启动异常".to_string())?;
        }
    }

    fn restart(&self, disconnected: Option<&Arc<Session>>) {
        let mut old = None;
        let updated = self.starter.send_if_modified(|state| {
            let eligible = match state {
                Some(Err(_)) => disconnected.is_none(),
                Some(Ok(session)) => disconnected.is_some_and(|expected| Arc::ptr_eq(session, expected)),
                None => false,
            };
            if eligible {
                if let Some(Ok(session)) = state.take() {
                    old = Some(session);
                }
                *state = None;
                true
            } else { false }
        });
        if updated {
            self.launch(old);
        }
    }

    pub fn data_access(&self) -> Result<tokio::sync::RwLockReadGuard<'_, ()>, String> {
        self.data_activity.try_read().map_err(|_| "数据目录正在迁移，请稍后重试。".into())
    }

    pub async fn model_install_status(&self) -> Result<Value, String> {
        let session = self.session().await?;
        let reply = send(&session, Method::GET, "/models/install-status", None).await?;
        if !reply.status().is_success() { return Err("无法读取本地 AI 模型状态。".into()); }
        serde_json::from_slice(&read_body(reply).await?).map_err(|_| "模型状态响应格式无效。".into())
    }

    pub async fn set_model_maintenance(&self, active: bool, owner: &str, ttl_secs: u32) -> Result<(), String> {
        let session = self.session().await?;
        let route = if active {
            format!("/artwork-models/maintenance?active=true&owner={owner}&ttl={ttl_secs}")
        } else {
            format!("/artwork-models/maintenance?active=false&owner={owner}")
        };
        let reply = send(&session, Method::POST, &route, None).await?;
        if !reply.status().is_success() { return Err("无法切换模型维护状态，请重试。".into()); }
        Ok(())
    }

    pub async fn model_data_path(&self) -> Result<PathBuf, String> {
        Ok(self.session().await?.data_dir.clone())
    }

    pub fn diagnostic_token(&self) -> Option<String> {
        let current = self.started.borrow();
        let session = current.as_ref()?.as_ref().ok()?;
        session.auth.to_str().ok()?.strip_prefix("Bearer ").map(str::to_owned)
    }

    pub fn stop(&self) {
        self.disconnect_streams();
        if let Some(Ok(session)) = self.started.borrow().as_ref() {
            session.stop();
        }
    }

    pub fn disconnect_streams(&self) {
        if let Ok(mut streams) = self.streams.lock() {
            for (_, stop) in streams.drain() { let _ = stop.send(()); }
        }
    }
}

#[tauri::command]
pub fn portrait_checkpoint(host: State<'_, Host>, payload: Option<Value>) -> Result<Option<Value>, String> {
    let mut snapshot = host.portrait_checkpoint.lock().map_err(|_| "工程恢复记录不可用")?;
    if let Some(payload) = payload {
        let serial = payload.get("serial").and_then(Value::as_u64).ok_or("工程恢复记录缺少顺序编号")?;
        if !payload.get("portraits").is_some_and(Value::is_object) || payload.to_string().len() > 512 * 1024 {
            return Err("工程恢复记录超过可用范围".into());
        }
        let prior = snapshot.as_ref().and_then(|row| row.get("serial")).and_then(Value::as_u64).unwrap_or(0);
        if serial > prior { *snapshot = Some(payload); }
    }
    Ok(snapshot.clone())
}

fn endpoint(origin: &Url, path: &str) -> Result<Url, String> {
    let route = path.split('?').next().unwrap_or("");
    if !route.starts_with('/') || route.contains("//") || path.contains('\\') || path.contains('#')
        || route.split('/').any(|part| part == "." || part == "..")
        || !route.bytes().all(|b| b.is_ascii_alphanumeric() || b"/_-.".contains(&b))
        || path.chars().any(|c| c.is_control())
    {
        return Err("只接受本机接口相对路径".into());
    }
    let target = origin.join(path).map_err(|_| "接口路径无效")?;
    if origin.origin() != target.origin() {
        return Err("接口路径超出本机会话".into());
    }
    Ok(target)
}

async fn send(session: &Session, method: Method, path: &str, body: Option<Value>) -> Result<Response, String> {
    let url = endpoint(&session.origin, path)?;
    // A large SQLite vault or ZIP collection can legitimately take longer than
    // the standard RPC timeout. Keep this trusted loopback operation attached until commit.
    let client = if method == Method::POST && matches!(path, "/vinyl-library/location" | "/vinyl-library/native-deliveries/location") {
        reqwest::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(8)).build().map_err(|e| e.to_string())?
    } else { session.client.clone() };
    let mut request = client.request(method, url)
        .header(header::AUTHORIZATION, session.auth.clone());
    if let Some(body) = body {
        request = request.json(&body);
    }
    request.send().await.map_err(|_| "无法读取本机服务响应".into())
}

async fn read_body(mut response: Response) -> Result<Vec<u8>, String> {
    if response.content_length().is_some_and(|size| size > MAX_PAYLOAD as u64) {
        return Err("服务响应超过桌面传输上限".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "服务响应传输中断")? {
        if bytes.len() + chunk.len() > MAX_PAYLOAD {
            return Err("服务响应超过桌面传输上限".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

fn html_method(method: &str, binary: bool) -> Result<Method, String> {
    match method {
        "GET" => Ok(Method::GET),
        "POST" => Ok(Method::POST),
        "DELETE" if !binary => Ok(Method::DELETE),
        "PATCH" if !binary => Ok(Method::PATCH),
        "PUT" if !binary => Ok(Method::PUT),
        _ => Err("不支持的接口方法".into()),
    }
}

#[tauri::command]
pub async fn host_ready(host: State<'_, Host>, restart: Option<bool>) -> Result<Value, String> {
    let _activity = host.data_activity.read().await;
    async fn probe(session: &Session) -> Option<Value> {
        tokio::time::timeout(Duration::from_secs(2), async {
            let response = send(session, Method::GET, "/startup", None).await.ok()?;
            if response.status() == reqwest::StatusCode::NOT_FOUND {
                let legacy = send(session, Method::GET, "/projects", None).await.ok()?;
                return legacy.status().is_success().then(|| json!({"ready": true}));
            }
            if !response.status().is_success() {
                return None;
            }
            let body = read_body(response).await.ok()?;
            let value: Value = serde_json::from_slice(&body).ok()?;
            (value["ready"] == true && value["project_library"] == true
                && value["capabilities"].is_object()).then_some(value)
        }).await.ok().flatten()
    }
    let restart = restart.unwrap_or_default();
    if restart {
        host.restart(None);
        let existing = host.started.borrow().as_ref().and_then(|state| state.as_ref().ok()).cloned();
        if let Some(session) = existing {
            if let Some(mut info) = probe(&session).await {
                acknowledge_upgrade(&mut info, &host);
                return Ok(info);
            }
            host.restart(Some(&session));
        }
    }
    let session = host.session().await?;
    for _ in 0..20 {
        if let Some(mut info) = probe(&session).await {
            acknowledge_upgrade(&mut info, &host);
            return Ok(info);
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
    Err("本机服务握手后未响应".into())
}

fn acknowledge_upgrade(info: &mut Value, host: &Host) {
    if info["ready"] != true || info["project_library"] != true {
        return;
    }
    static SENT: std::sync::OnceLock<Option<PathBuf>> = std::sync::OnceLock::new();
    if SENT.get().is_none() {
        let Ok(nonce) = std::env::var("FORMLOOM_UPGRADE_NONCE") else { return };
        if nonce.len() != 32 || !nonce.bytes().all(|b| b.is_ascii_hexdigit()) {
            return;
        }
        let pipe = format!(r"\\.\pipe\Formloom.Upgrade.{nonce}");
        if let Ok(mut handle) = std::fs::OpenOptions::new().write(true).open(pipe) {
            if handle.write_all(&std::process::id().to_le_bytes()).is_ok() {
                // Only accept a suggestion from the live native upgrade handshake.
                // The destination stays inactive until confirmed in StorageSettings.
                let target = std::env::var_os("FORMLOOM_UPGRADE_DATA_TARGET").map(PathBuf::from)
                    .filter(|path| path.is_absolute() && crate::data_location::location()
                        .is_ok_and(|current| current.migration_available && current.path != *path));
                let _ = SENT.set(target);
            }
        }
    }
    if let Some(Some(target)) = SENT.get() {
        if let Ok(mut grants) = host.data_targets.lock() {
            grants.insert(target.clone());
            info["upgrade_data_target"] = json!(target);
        }
    }
}

#[derive(Serialize)]
pub struct JsonReply {
    pub(crate) status: u16,
    pub(crate) body: Value,
}

#[tauri::command]
pub async fn http_json(host: State<'_, Host>, method: String, path: String, body: Option<Value>) -> Result<JsonReply, String> {
    if method != "GET" || path != "/vinyl-library/native-deliveries/location" {
        reject_native_route(&path)?;
    }
    let _activity = host.data_activity.read().await;
    let session = host.session().await?;
    let response = send(&session, html_method(&method, false)?, &path, body).await?;
    let status = response.status().as_u16();
    let bytes = read_body(response).await?;
    let body = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&bytes).into()))
    };
    if status == 200 {
        if let Some((folder, grant)) = ExportGrant::from_response(&session.data_dir, &method, &path, &body)? {
            host.exports.lock().map_err(|_| "无法登记工程导出")?.insert(folder, grant);
        }
    }
    if status == 200 && method == "POST" {
        let route = path.split('?').next().unwrap_or("");
        if let ["", "artwork", source, "working-copy"] = route.split('/').collect::<Vec<_>>().as_slice() {
            let id = body.get("id").and_then(Value::as_str).ok_or("工作副本缺少编号")?;
            if id.len() != 32 || !id.bytes().all(|b| b.is_ascii_hexdigit())
                || body.get("parent").and_then(Value::as_str) != Some(*source)
            {
                return Err("工作副本身份无效".into());
            }
            let expected = working_copy_path(&session.data_dir, id);
            let reported = body.get("path").and_then(Value::as_str).map(Path::new);
            let matched = reported.is_some_and(|rep| {
                rep == expected.as_path()
                    || std::fs::canonicalize(rep).ok() == std::fs::canonicalize(&expected).ok()
            });
            if !matched { return Err("工作副本路径无效".into()); }
            check_work_copy(&session.data_dir, &expected)?;
            host.work_copies.lock().map_err(|_| "无法登记工作副本")?.insert(id.into(), expected);
        }
    }
    Ok(JsonReply { status, body })
}

#[tauri::command]
pub async fn open_export_folder(host: State<'_, Host>, folder: String) -> Result<(), String> {
    let grant = export_grant(&host, &folder)?;
    tauri::async_runtime::spawn_blocking(move || grant.open_folder(&folder))
        .await.map_err(|_| "打开导出目录中断")?
}

#[tauri::command]
pub async fn open_data_folder() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(|| {
        let path = crate::process::data_directory()?;
        crate::exports::open_directory(&path)
    }).await.map_err(|_| "打开数据目录中断")?
}

#[derive(Serialize)]
pub struct HostEnvironmentPaths {
    pub program_dir: String,
    pub program_in_temp: bool,
    pub program_disk_free_bytes: Option<u64>,
    pub data_dir: Option<String>,
    pub data_source: Option<String>,
    pub data_error: Option<String>,
    pub data_disk_free_bytes: Option<u64>,
    pub whitelist_text: String,
}

#[tauri::command]
pub fn host_environment_paths() -> HostEnvironmentPaths {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()));
    let program_path = crate::process::service_directory()
        .ok()
        .and_then(|s| s.parent().map(|d| d.to_path_buf()))
        .or(exe_dir)
        .unwrap_or_default();
    let program_dir = if program_path.as_os_str().is_empty() {
        String::new()
    } else {
        crate::process::display_windows_path(&program_path)
    };
    #[cfg(windows)]
    let program_in_temp = !program_path.as_os_str().is_empty()
        && crate::portable_setup::is_temporary_archive_dir(&program_path, &crate::portable_setup::system_temp_roots());
    #[cfg(not(windows))]
    let program_in_temp = false;
    let program_disk_free_bytes = (!program_path.as_os_str().is_empty())
        .then(|| crate::data_location::disk_free_bytes(&program_path))
        .flatten();
    let (data_dir, data_source, data_error, data_disk_free_bytes) = match crate::data_location::location() {
        Ok(loc) => {
            let free = crate::data_location::disk_free_bytes(&loc.path);
            let display = crate::process::display_windows_path(&loc.path);
            (Some(display), Some(loc.source.to_string()), None, free)
        }
        Err(err) => (None, None, Some(err), None),
    };
    let mut lines = Vec::new();
    if !program_dir.is_empty() {
        lines.push(format!("织形程序目录：{program_dir}"));
    }
    if let Some(ref d) = data_dir {
        lines.push(format!("织形数据目录：{d}"));
    }
    let whitelist_text = lines.join("\r\n");
    HostEnvironmentPaths {
        program_dir,
        program_in_temp,
        program_disk_free_bytes,
        data_dir,
        data_source,
        data_error,
        data_disk_free_bytes,
        whitelist_text,
    }
}

#[tauri::command]
pub fn data_location() -> Result<crate::data_location::Location, String> {
    crate::data_location::location()
}

#[tauri::command]
pub async fn reset_data_location(host: State<'_, Host>) -> Result<String, String> {
    reset_allowed(&host.started.borrow())?;
    let _activity = host.data_activity.try_write().map_err(|_| "数据目录正在处理中，请稍后重试。")?;
    let started = host.started.clone();
    let path = tauri::async_runtime::spawn_blocking(move || {
        // Keep the watch read guard through reset. Both startup paths publish via this channel.
        let state = started.borrow();
        reset_allowed(&state)?;
        crate::data_location::reset_to_default()
    })
        .await.map_err(|_| "恢复默认数据目录中断")??;
    Ok(crate::process::display_windows_path(&path))
}

#[tauri::command]
pub async fn choose_data_location(host: State<'_, Host>) -> Result<Option<String>, String> {
    let location = crate::data_location::location()?;
    if !location.migration_available {
        return Err("此会话由 FORMLOOM_DATA_ROOT 指定数据目录。".into());
    }
    let path = tauri::async_runtime::spawn_blocking(move || {
        rfd::FileDialog::new().set_title("选择织形数据目录").set_directory(location.path).pick_folder()
    }).await.map_err(|_| "选择窗口无法打开")?;
    let Some(path) = path else { return Ok(None) };
    let _ = path.to_str().ok_or("目录名含无效字符")?;
    let text = crate::process::display_windows_path(&path);
    host.data_targets.lock().map_err(|_| "无法登记数据目录")?.insert(PathBuf::from(&text));
    Ok(Some(text))
}

#[tauri::command]
pub async fn migrate_data_location(app: AppHandle, host: State<'_, Host>, path: String) -> Result<Value, String> {
    let _activity = tokio::time::timeout(Duration::from_secs(4), host.data_activity.write()).await
        .map_err(|_| "织形正在处理本地文件，请稍后重试。")?;
    let current = crate::data_location::location()?;
    if !current.migration_available {
        return Err("此会话由 FORMLOOM_DATA_ROOT 指定数据目录。".into());
    }
    let target = PathBuf::from(path);
    if !host.data_targets.lock().map_err(|_| "无法核对数据目录")?.contains(&target) {
        return Err("请使用本次会话的文件夹对话框选择数据目录。".into());
    }
    let session = host.session().await?;
    let source = session.data_dir.clone();
    let (preflight_source, preflight_target) = (source.clone(), target.clone());
    tauri::async_runtime::spawn_blocking(move || {
        crate::data_location::run("preflight", &preflight_source, &preflight_target)
    }).await.map_err(|_| "目录预检中断")??;
    host.disconnect_streams();
    let _ = host.starter.send(Some(Err("织形正在迁移数据目录。".into())));
    let result = tauri::async_runtime::spawn_blocking(move || {
        session.stop_and_wait()?;
        crate::data_location::run("migrate", &source, &target)
    }).await.map_err(|_| "数据目录迁移中断".to_string()).and_then(|value| value);
    match result {
        Ok(receipt) => {
            // Leave time to return the successful native command receipt
            // before Tauri closes the WebView and launches the same EXE.
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(200)).await;
                app.request_restart();
            });
            Ok(receipt)
        }
        Err(error) => {
            host.restart(None);
            Err(error)
        }
    }
}

fn export_grant(host: &Host, folder: &str) -> Result<ExportGrant, String> {
    host.exports.lock().map_err(|_| "无法读取工程导出登记")?
        .get(folder).cloned().ok_or_else(|| "请先读取该工程的已核验导出记录".into())
}

#[tauri::command]
pub async fn read_export_bundle(host: State<'_, Host>, folder: String) -> Result<String, String> {
    let grant = export_grant(&host, &folder)?;
    tauri::async_runtime::spawn_blocking(move || grant.zip().map(|bytes| STANDARD.encode(bytes)))
        .await.map_err(|_| "工程打包中断")?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BinaryReply {
    status: u16,
    content_type: String,
    data_base64: String,
}

#[tauri::command]
pub async fn http_binary(host: State<'_, Host>, method: String, path: String, body: Option<Value>) -> Result<BinaryReply, String> {
    reject_native_route(&path)?;
    let _activity = host.data_activity.read().await;
    let response = send(&*host.session().await?, html_method(&method, true)?, &path, body).await?;
    let status = response.status().as_u16();
    let content_type = response.headers().get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok()).unwrap_or("application/octet-stream").to_owned();
    Ok(BinaryReply { status, content_type, data_base64: STANDARD.encode(read_body(response).await?) })
}

fn pack_binary_raw_frame(status: u16, content_type: &str, payload: &[u8]) -> Vec<u8> {
    let ct_bytes = content_type.as_bytes();
    let ct_len = u16::try_from(ct_bytes.len()).unwrap_or(u16::MAX);
    let ct_slice = &ct_bytes[..ct_len as usize];
    let mut buf = Vec::with_capacity(4 + ct_slice.len() + payload.len());
    buf.extend_from_slice(&status.to_le_bytes());
    buf.extend_from_slice(&ct_len.to_le_bytes());
    buf.extend_from_slice(ct_slice);
    buf.extend_from_slice(payload);
    buf
}

#[tauri::command]
pub async fn http_binary_raw(
    host: State<'_, Host>,
    method: String,
    path: String,
    body: Option<Value>,
) -> Result<tauri::ipc::Response, String> {
    reject_native_route(&path)?;
    let _activity = host.data_activity.read().await;
    let response = send(&*host.session().await?, html_method(&method, true)?, &path, body).await?;
    let status = response.status().as_u16();
    let content_type = response.headers().get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok()).unwrap_or("application/octet-stream").to_owned();
    let payload = read_body(response).await?;
    Ok(tauri::ipc::Response::new(pack_binary_raw_frame(status, &content_type, &payload)))
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PickKind { Image, Directory, Font, CGroup, VinylImport, Executable }

fn extension(path: &Path) -> String {
    path.extension().and_then(|ext| ext.to_str()).unwrap_or_default().to_ascii_lowercase()
}

fn working_copy_path(data_dir: &Path, id: &str) -> PathBuf {
    data_dir.join("artwork").join("working").join(id).join("artwork.png")
}

fn validate_picked_path(kind: &PickKind, path: &Path) -> Result<bool, String> {
    let ext = extension(path);
    match kind {
        PickKind::Image => {
            if !matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp" | "bmp" | "svg") { return Err("请选择支持的图片".into()); }
            Ok(true)
        }
        PickKind::Font => {
            if !matches!(ext.as_str(), "ttf" | "otf" | "woff" | "woff2" | "ttc") { return Err("请选择支持的字体".into()); }
            Ok(true)
        }
        PickKind::Directory => Ok(false),
        PickKind::Executable => {
            if ext != "exe" { return Err("请选择 Windows exe 程序".into()); }
            Ok(false)
        }
        PickKind::CGroup => {
            let is_cgroup = path.file_name().and_then(|s| s.to_str()) == Some("C_group");
            if !is_cgroup && !matches!(ext.as_str(), "json" | "zip" | "vinyl") {
                return Err("请选择 .zip 图组包、.json（Forza Painter）或 C_group/.vinyl 文件".into());
            }
            Ok(true)
        }
        PickKind::VinylImport => {
            let is_cgroup = path.file_name().and_then(|s| s.to_str()) == Some("C_group");
            if !is_cgroup && !matches!(ext.as_str(), "json" | "zip" | "vinyl") {
                return Err("请选择 .json（Forza Painter）、.zip 贴图包或 C_group/.vinyl 文件".into());
            }
            Ok(true)
        }
    }
}

fn local_pick(kind: PickKind) -> Result<Option<(PathBuf, bool)>, String> {
    let dialog = rfd::FileDialog::new();
    let path = match kind {
        PickKind::Image => dialog.add_filter("图片", &["png", "jpg", "jpeg", "webp", "bmp", "svg"]).pick_file(),
        PickKind::Directory => dialog.pick_folder(),
        PickKind::Font => dialog.add_filter("字体", &["ttf", "otf", "woff", "woff2", "ttc"]).pick_file(),
        PickKind::CGroup => dialog
            .add_filter("图组文件 (ZIP / JSON / C_group)", &["zip", "json", "vinyl", "*"])
            .pick_file(),
        PickKind::VinylImport => dialog
            .add_filter("FH 贴图文件 (JSON / ZIP / C_group)", &["json", "zip", "vinyl", "*"])
            .pick_file(),
        PickKind::Executable => dialog.add_filter("Windows 程序", &["exe"]).pick_file(),
    };
    let Some(path) = path else { return Ok(None) };
    let path = std::fs::canonicalize(path).map_err(|_| "所选路径不可用")?;
    let readable = validate_picked_path(&kind, &path)?;
    Ok(Some((path, readable)))
}

#[tauri::command]
pub async fn choose_path(host: State<'_, Host>, kind: PickKind) -> Result<Option<String>, String> {
    let program = matches!(kind, PickKind::Executable);
    let _activity = if program { Some(host.data_access()?) } else { None };
    let directory = matches!(kind, PickKind::Directory);
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let picked = local_pick(kind)?;
        if let (true, Some((path, _))) = (program, &picked) {
            crate::process::save_editor(&crate::process::data_directory()?, path.clone())?;
        }
        Ok::<_, String>(picked)
    }).await
        .map_err(|_| "选择窗口无法打开")??;
    if let Some((path, readable)) = picked {
        if readable {
            host.granted.lock().map_err(|_| "无法登记所选文件")?.insert(path.clone());
        }
        if directory {
            host.directories.lock().map_err(|_| "无法登记所选目录")?.insert(path.clone());
        }
        // Normal Windows paths (including UNC shares) are understood by both the GUI and Python.
        Ok(Some(crate::process::display_windows_path(&path)))
    } else {
        Ok(None)
    }
}

fn path_starts_with_ci(child: &Path, ancestor: &Path) -> bool {
    let mut c_iter = child.components();
    for a_comp in ancestor.components() {
        let Some(c_comp) = c_iter.next() else {
            return false;
        };
        if !c_comp.as_os_str().to_string_lossy().eq_ignore_ascii_case(&a_comp.as_os_str().to_string_lossy()) {
            return false;
        }
    }
    true
}

fn paths_overlap_ci(left: &Path, right: &Path) -> bool {
    path_starts_with_ci(left, right) || path_starts_with_ci(right, left)
}

#[test]
fn pgs_overlap_blocks_both_directions_case_insensitively() {
    let data = Path::new(r"C:\Users\Demo\AppData\Local\Formloom");
    let inside_data = Path::new(r"c:\users\demo\appdata\local\formloom\pgs");
    let parent_of_data = Path::new(r"C:\Users\Demo\AppData\Local");
    let install = Path::new(r"D:\Formloom");
    let inside_install = Path::new(r"d:\formloom\service\pgs");
    let independent = Path::new(r"C:\XboxGames\GameSave\pgs");
    assert!(paths_overlap_ci(inside_data, data));
    assert!(paths_overlap_ci(parent_of_data, data));
    assert!(paths_overlap_ci(inside_install, install));
    assert!(paths_overlap_ci(Path::new(r"D:\"), install));
    assert!(!paths_overlap_ci(independent, data));
    assert!(!paths_overlap_ci(independent, install));
}

#[tauri::command]
pub fn set_pgs_root(host: State<'_, Host>, path: Option<String>) -> Result<Value, String> {
    let _activity = host.data_activity.try_read().map_err(|_| "数据目录正在迁移，请稍后重试。")?;
    let path = path.filter(|s| !s.trim().is_empty());
    let path = if let Some(path) = path {
        let path = std::fs::canonicalize(path).map_err(|_| "所选 PGS 目录不可用")?;
        if !path.is_dir() || !host.directories.lock().map_err(|_| "无法核对所选目录")?.contains(&path) {
            return Err("请通过本次会话的文件夹对话框选择 PGS 目录".into());
        }
        let clean = crate::process::strip_windows_verbatim(&path);
        if clean.parent().is_none() {
            return Err("PGS 存档目录不能设为磁盘根目录，请选择具体存档文件夹".into());
        }
        let data_dir = crate::process::data_directory()?;
        let data_clean = std::fs::canonicalize(&data_dir)
            .map(|p| crate::process::strip_windows_verbatim(&p))
            .unwrap_or_else(|_| crate::process::strip_windows_verbatim(&data_dir));
        if paths_overlap_ci(&clean, &data_clean) {
            return Err("PGS 存档目录不能与织形数据目录重合或互相包含，请选择单独的游戏存档文件夹".into());
        }
        let install_candidates = [
            crate::process::service_directory().ok().and_then(|s| s.parent().map(Path::to_path_buf)),
            std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf)),
        ];
        for candidate in install_candidates.into_iter().flatten() {
            let install_clean = std::fs::canonicalize(&candidate)
                .map(|p| crate::process::strip_windows_verbatim(&p))
                .unwrap_or_else(|_| crate::process::strip_windows_verbatim(&candidate));
            if paths_overlap_ci(&clean, &install_clean) {
                return Err("PGS 存档目录不能与织形程序安装目录重合或互相包含，请选择单独的游戏存档文件夹".into());
            }
        }
        Some(clean)
    } else {
        None
    };
    crate::process::set_pgs_root(path)?;
    Ok(json!({"requiresRestart": true}))
}

fn check_work_copy(data: &Path, path: &Path) -> Result<(), String> {
    let relative = path.strip_prefix(data).map_err(|_| "工作副本超出数据目录")?;
    let mut current = data.to_owned();
    for part in relative.components() {
        current.push(part);
        let info = std::fs::symlink_metadata(&current).map_err(|_| "工作副本不可用")?;
        if crate::process::is_link_metadata(&current, &info)
            || (current != path && !info.is_dir()) || (current == path && !info.is_file())
        {
            return Err("工作副本路径包含链接或非普通文件".into());
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn working_copy_editor(host: State<'_, Host>) -> Result<Option<String>, String> {
    let _activity = host.data_access()?;
    let data = host.model_data_path().await?;
    tauri::async_runtime::spawn_blocking(move || crate::process::working_copy_editor(&data))
        .await.map_err(|_| "读取外部程序路径中断")?
}

#[tauri::command]
pub async fn clear_working_copy_editor(host: State<'_, Host>) -> Result<(), String> {
    let _activity = host.data_access()?;
    let data = host.model_data_path().await?;
    tauri::async_runtime::spawn_blocking(move || crate::process::clear_working_copy_editor(&data))
        .await.map_err(|_| "清除外部程序路径中断")?
}

#[tauri::command]
pub async fn launch_working_copy(host: State<'_, Host>, program: String, handle: String) -> Result<Value, String> {
    let _activity = host.data_activity.read().await;
    let session = host.session().await?;
    let copy = host.work_copies.lock().map_err(|_| "无法核对工作副本")?.get(&handle)
        .cloned().ok_or("请在本次会话新建工作副本")?;
    let pid = tauri::async_runtime::spawn_blocking(move || {
        let program_path = std::fs::canonicalize(program).map_err(|_| "所选程序不可用")?;
        if !crate::process::editor_is_authorized(&session.data_dir, &program_path)? {
            return Err("请通过设置里的原生文件对话框重新选择程序".into());
        }
        check_work_copy(&session.data_dir, &copy)?;
        let launch_program = {
            let stripped = crate::process::strip_windows_verbatim(&program_path);
            if stripped.as_os_str().len() < 260 { stripped } else { program_path }
        };
        let mut child = std::process::Command::new(launch_program).arg(copy)
            .spawn().map_err(|_| "无法打开所选程序")?;
        let pid = child.id();
        std::thread::spawn(move || { let _ = child.wait(); });
        Ok::<_, String>(pid)
    }).await.map_err(|_| "打开工作副本失败")??;
    Ok(json!({"pid": pid}))
}

#[tauri::command]
pub async fn read_picked_file(host: State<'_, Host>, path: String) -> Result<String, String> {
    let granted = std::fs::canonicalize(path).map_err(|_| "所选文件不可用")?;
    if !host.granted.lock().map_err(|_| "无法核对所选文件")?.contains(&granted) {
        return Err("请先通过本次会话的文件对话框选择该文件".into());
    }
    let file = std::fs::File::open(granted).map_err(|_| "无法读取所选文件")?;
    use std::io::Read;
    let mut bytes = Vec::new();
    file.take((MAX_FILE + 1) as u64).read_to_end(&mut bytes).map_err(|_| "无法读取所选文件")?;
    if bytes.len() > MAX_FILE { return Err("所选文件过大".into()); }
    Ok(STANDARD.encode(bytes))
}

fn decode(data: &str, limit: usize) -> Result<Vec<u8>, String> {
    if data.len() > limit.div_ceil(3) * 4 { return Err("文件超过桌面大小上限".into()); }
    let bytes = STANDARD.decode(data).map_err(|_| "文件编码无效")?;
    if bytes.len() > limit { return Err("文件超过桌面大小上限".into()); }
    Ok(bytes)
}

const DELIVERY_API: &str = "/vinyl-library/native-deliveries/";

fn reject_native_route(path: &str) -> Result<(), String> {
    if path.split('?').next() == Some("/artwork-models/maintenance") {
        return Err("此操作只能由原生模型安装器调用".into());
    }
    if path.starts_with(DELIVERY_API) { return Err("此操作必须通过原生保存或目录选择窗口".into()); }
    Ok(())
}

async fn delivery_call(session: &Session, method: Method, route: &str, body: Option<Value>) -> Result<Value, String> {
    let response = send(session, method, &format!("{DELIVERY_API}{route}"), body).await?;
    let ok = response.status().is_success();
    let value: Value = serde_json::from_slice(&read_body(response).await?).map_err(|_| "交付服务响应格式无效")?;
    if ok { Ok(value) } else { Err(value["detail"].as_str().unwrap_or("本次交付操作失败").to_string()) }
}

#[tauri::command]
pub async fn change_delivery_location(app: AppHandle, host: State<'_, Host>, directory: String, previous_directory: String, migrate: bool) -> Result<Value, String> {
    let _activity = host.data_activity.read().await;
    let _delivery = host.delivery_activity.try_lock().map_err(|_| "成品正在保存或复制，请稍后更改导出目录")?;
    let downloads = app.path().download_dir().map_err(|_| "无法定位系统下载目录")?;
    if !directory.is_empty() {
        let chosen = std::fs::canonicalize(&directory).map_err(|_| "所选目录不可用")?;
        if !chosen.is_dir() || !host.directories.lock().map_err(|_| "无法检查所选目录")?.contains(&chosen) {
            return Err("请使用文件夹选择窗口指定导出目录".into());
        }
    }
    delivery_call(&*host.session().await?, Method::POST, "location", Some(json!({
        "directory": directory, "previous": previous_directory, "default":downloads, "migrate":migrate
    }))).await
}

fn is_windows_reserved_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or("").trim_end_matches(' ');
    let upper = stem.to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM0"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT0"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

fn delivery_name(name: &str) -> Result<(), String> {
    if name.is_empty()
        || name.len() > 250
        || name == "."
        || name == ".."
        || name.trim().is_empty()
        || name.ends_with(' ')
        || name.ends_with('.')
        || name.chars().any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
        || is_windows_reserved_name(name)
    {
        return Err("请提供有效文件名（不可使用系统保留名称或以空格/点结尾）".into());
    }
    Ok(())
}

async fn pick_delivery_file(app: &AppHandle, session: &Session, name: String, directory: Option<String>) -> Result<Option<PathBuf>, String> {
    let setting = delivery_call(session, Method::GET, "location", None).await?;
    let chosen = setting["directory"].as_str().map(str::to_owned).or(directory);
    let initial = chosen.filter(|s| !s.is_empty()).map(PathBuf::from).or_else(|| app.path().download_dir().ok());
    tauri::async_runtime::spawn_blocking(move || {
        let ext = Path::new(&name).extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase());
        let mut dialog = rfd::FileDialog::new().set_file_name(name);
        match ext.as_deref() {
            Some("zip") => { dialog = dialog.add_filter("织形原生包 / 压缩包 (*.zip)", &["zip"]); }
            Some("json") => { dialog = dialog.add_filter("JSON 文件 (*.json)", &["json"]); }
            Some("svg") => { dialog = dialog.add_filter("SVG 矢量图 (*.svg)", &["svg"]); }
            _ => {}
        }
        if let Some(directory) = initial.filter(|p| p.is_absolute() && p.is_dir()) {
            dialog = dialog.set_directory(directory);
        }
        dialog.save_file()
    }).await.map_err(|_| "保存窗口无法打开".into())
}

fn delivery_file_stamp(path: &Path) -> Result<Option<FileStamp>, String> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() && !crate::process::is_link_metadata(path, &meta) => {
            let modified = meta.modified().map_err(|_| "无法核实已有文件")?;
            Ok(Some((meta.len(), modified, meta.created().ok())))
        }
        Ok(_) => Err("无法将成品保存到此位置".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("无法检查保存位置".into()),
    }
}

#[tauri::command]
pub async fn select_delivery_destination(app: AppHandle, host: State<'_, Host>, name: String, directory: Option<String>) -> Result<Option<u64>, String> {
    let _activity = host.data_activity.read().await;
    let _delivery = host.delivery_activity.lock().await;
    delivery_name(&name)?;
    *host.delivery_target.lock().map_err(|_| "保存窗口暂不可用")? = None;
    let session = host.session().await?;
    let Some(path) = pick_delivery_file(&app, &session, name, directory).await? else { return Ok(None); };
    delivery_call(&session, Method::POST, "destination", Some(json!({ "path": path }))).await?;
    let ticket = host.counter.fetch_add(1, Ordering::Relaxed);
    let stamp = delivery_file_stamp(&path)?;
    *host.delivery_target.lock().map_err(|_| "保存窗口暂不可用")? =
        Some(DeliveryTarget { ticket, session: Arc::downgrade(&session), path, stamp });
    Ok(Some(ticket))
}

fn delivery_extension(path: PathBuf, name: &str) -> Result<(PathBuf, bool), String> {
    let ext = Path::new(name).extension().and_then(|ext| ext.to_str())
        .filter(|ext| matches!(*ext, "zip" | "json" | "svg")).ok_or("成品格式无法确认")?;
    let selected_ext = path.extension().and_then(|value| value.to_str());
    if selected_ext.is_some_and(|value| value.eq_ignore_ascii_case(ext)) {
        return Ok((path, false));
    }
    let updated = if selected_ext.is_some_and(|value| matches!(value.to_ascii_lowercase().as_str(), "zip" | "json" | "svg")) {
        path.with_extension(ext)
    } else {
        let mut filename = path.file_name().ok_or("保存文件名无效")?.to_os_string();
        filename.push(format!(".{ext}"));
        path.with_file_name(filename)
    };
    // The picker did not confirm replacement for a different filename.
    Ok((updated, true))
}

#[tauri::command]
pub async fn save_file(app: AppHandle, host: State<'_, Host>, name: String, data_base64: String, directory: Option<String>, exclusive: Option<bool>, destination_ticket: Option<u64>) -> Result<Option<String>, String> {
    use sha2::{Digest, Sha256};
    let _activity = host.data_activity.read().await;
    let _delivery = host.delivery_activity.lock().await;
    delivery_name(&name)?;
    let session = host.session().await?;
    let mut no_overwrite = exclusive.unwrap_or(false);
    let mut expected = None;
    let dest = if let Some(ticket) = destination_ticket {
        let mut selected = host.delivery_target.lock().map_err(|_| "保存窗口暂不可用")?;
        if !selected.as_ref().is_some_and(|target| {
            target.ticket == ticket && target.session.ptr_eq(&Arc::downgrade(&session))
        }) {
            return Err("保存位置已失效，请重新选择".into());
        }
        let target = selected.take().ok_or("保存位置已失效，请重新选择")?;
        let (file, changed) = delivery_extension(target.path, &name)?;
        expected = if changed { None } else { target.stamp };
        no_overwrite |= expected.is_none();
        Some(file)
    } else {
        pick_delivery_file(&app, &session, name, directory).await?
    };
    let Some(dest) = dest else { return Ok(None); };
    delivery_call(&session, Method::POST, "destination", Some(json!({"path":dest}))).await?;
    let (path, hash) = tauri::async_runtime::spawn_blocking(move || {
        let bytes = decode(&data_base64, MAX_PAYLOAD)?;
        let folder = dest.parent().ok_or("保存目录无效")?;
        let mut temp = tempfile::NamedTempFile::new_in(folder).map_err(|_| "无法建立保存文件")?;
        temp.write_all(&bytes).map_err(|_| "无法写入保存文件")?;
        temp.as_file().sync_all().map_err(|_| "无法完成写盘")?;
        if no_overwrite {
            temp.persist_noclobber(&dest).map_err(|error| {
                if error.error.kind() == std::io::ErrorKind::AlreadyExists {
                    "已有同名文件，请选择新的文件名"
                } else {
                    "无法保存文件"
                }
            })?;
        } else {
            if let Some(expected) = expected {
                if delivery_file_stamp(&dest)? != Some(expected) {
                    return Err("已有文件在准备期间发生变化，请重新选择".into());
                }
            }
            temp.persist(&dest).map_err(|_| "无法保存文件")?;
        }
        let is_zip = dest.extension().is_some_and(|v| v.eq_ignore_ascii_case("zip"))
            && bytes.starts_with(b"PK\x03\x04");
        Ok::<_, String>((dest.to_string_lossy().into_owned(), is_zip.then(|| format!("{:x}", Sha256::digest(&bytes)))))
    }).await.map_err(|_| "保存文件时发生异常")??;
    if let Some(hash) = hash {
        delivery_call(&session, Method::POST, "receipt", Some(json!({"path":path, "sha256":hash})))
            .await.map_err(|e| format!("成品已保存到 {path}。本次迁移记录登记失败：{e}"))?;
    }
    Ok(Some(path))
}

fn temporary_png(session: &Session, data: &str) -> Result<tempfile::NamedTempFile, String> {
    let bytes = decode(data, MAX_FILE)?;
    let mut decoder = png::Decoder::new(Cursor::new(&bytes));
    decoder.set_limits(png::Limits { bytes: 160 * 1024 * 1024 });
    let mut reader = decoder.read_info().map_err(|_| "文件不是有效 PNG")?;
    let (width, height) = reader.info().size();
    let size = reader.output_buffer_size().ok_or("PNG 像素大小无效")?;
    if width > 16384 || height > 16384 || width as u64 * height as u64 > 32_000_000
        || size > 160 * 1024 * 1024
    {
        return Err("PNG 像素尺寸超过导入上限".into());
    }
    let mut decoded = vec![0; size];
    reader.next_frame(&mut decoded).map_err(|_| "PNG 图像数据已损坏")?;
    let directory = session.data_dir.join("desktop-imports");
    std::fs::create_dir_all(&directory).map_err(|_| "无法创建导入目录")?;
    let mut temp = tempfile::Builder::new().suffix(".png").tempfile_in(directory)
        .map_err(|_| "无法建立临时导入文件")?;
    temp.write_all(&bytes).map_err(|_| "无法写入临时导入文件")?;
    Ok(temp)
}

#[tauri::command]
pub async fn import_png(host: State<'_, Host>, data_base64: String) -> Result<Value, String> {
    let _activity = host.data_activity.read().await;
    let session = host.session().await?;
    let temp = {
        let session = session.clone();
        tauri::async_runtime::spawn_blocking(move || temporary_png(&session, &data_base64))
            .await.map_err(|_| "PNG 导入失败")??
    };
    let response = send(&session, Method::POST, "/assets", Some(json!({"path": temp.path()}))).await?;
    if !response.status().is_success() { return Err(format!("服务拒绝导入图片 ({})", response.status())); }
    let value: Value = serde_json::from_slice(&read_body(response).await?).map_err(|_| "图片回执格式无效")?;
    let id = value.get("asset_id").and_then(Value::as_str).ok_or("图片回执缺少资产编号")?;
    Ok(json!({ "asset_id": id }))
}

fn stream_event(app: &AppHandle, stream: &str, job: &str, state: &str, detail: Option<Value>) {
    let mut payload = json!({"streamId": stream, "jobId": job, "state": state});
    if let Some(detail) = detail {
        payload[if state == "error" { "error" } else { "data" }] = detail;
    }
    let _ = app.emit("formloom-job-stream", payload);
}

async fn stream(
    app: &AppHandle, session: &Session, id: &str, job: &str, after: u64, mut stop: oneshot::Receiver<()>,
) -> Result<(), &'static str> {
    let mut url = session.origin.join(&format!("/jobs/{job}/stream?after={after}")).map_err(|_| "事件地址无效")?;
    url.set_scheme("ws").map_err(|_| "事件地址无效")?;
    let mut request = url.as_str().into_client_request().map_err(|_| "事件请求无效")?;
    request.headers_mut().insert(header::AUTHORIZATION, session.auth.clone());
    let (mut socket, _) = tokio::select! {
        _ = &mut stop => return Ok(()),
        result = tokio::time::timeout(Duration::from_secs(12), tokio_tungstenite::connect_async(request)) => {
            result.map_err(|_| "事件通道连接超时")?.map_err(|_| "无法连接任务事件通道")?
        },
    };
    stream_event(app, id, job, "open", None);
    loop {
        tokio::select! {
            _ = &mut stop => {
                let _ = tokio::time::timeout(Duration::from_secs(1), socket.close(None)).await;
                break;
            }
            row = socket.next() => match row {
                Some(Ok(Message::Text(line))) => {
                    let value = serde_json::from_str(&line).map_err(|_| "任务事件格式无效")?;
                    stream_event(app, id, job, "message", Some(value));
                }
                Some(Ok(Message::Ping(data))) => { socket.send(Message::Pong(data)).await.map_err(|_| "任务通道中断")?; }
                Some(Ok(Message::Close(_))) | None => break,
                Some(Err(_)) => return Err("任务通道中断"),
                _ => {}
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn job_stream_open(app: AppHandle, host: State<'_, Host>, job_id: String, after: Option<u64>) -> Result<Value, String> {
    let _activity = host.data_activity.read().await;
    if job_id.len() != 32 || !job_id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("任务编号格式无效".into());
    }
    let session = host.session().await?;
    let id = host.counter.fetch_add(1, Ordering::Relaxed).to_string();
    let streams = host.streams.clone();
    let (stop, signal) = oneshot::channel();
    streams.lock().map_err(|_| "任务事件连接不可用")?.insert(id.clone(), stop);
    let task_id = id.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = stream(&app, &session, &task_id, &job_id, after.unwrap_or(0), signal).await {
            stream_event(&app, &task_id, &job_id, "error", Some(json!(error)));
        }
        if let Ok(mut streams) = streams.lock() { streams.remove(&task_id); }
        stream_event(&app, &task_id, &job_id, "closed", None);
    });
    Ok(json!({"streamId": id}))
}

#[tauri::command]
pub async fn job_stream_close(host: State<'_, Host>, stream_id: String) -> Result<(), String> {
    if let Some(stop) = host.streams.lock().map_err(|_| "任务事件连接不可用")?.remove(&stream_id) {
        let _ = stop.send(());
    }
    Ok(())
}

#[cfg(feature = "host-acceptance")]
#[tauri::command]
pub fn smoke_context() -> Result<Value, String> {
    let source = std::env::var("FORMLOOM_SMOKE_CONTEXT").map_err(|_| "Missing smoke context")?;
    serde_json::from_str(&source).map_err(|_| "Invalid smoke context".into())
}

#[cfg(feature = "host-acceptance")]
#[tauri::command]
pub async fn smoke_artifact(name: String, data_base64: String) -> Result<(), String> {
    if !matches!(name.as_str(), "project.zip" | "face.zip" | "mark.zip" | "editor.zip"
        | "changed-mark.zip" | "prior-mark.zip" | "editor-preview.png" | "portrait-first.png")
    {
        return Err("Unknown smoke artifact".into());
    }
    let location = std::env::var_os("FORMLOOM_SMOKE_RESULT").ok_or("Missing smoke result path")?;
    let path = PathBuf::from(location).with_file_name(name);
    let bytes = decode(&data_base64, MAX_PAYLOAD)?;
    std::fs::write(path, bytes).map_err(|_| "Cannot save smoke artifact".into())
}

#[cfg(feature = "host-acceptance")]
#[tauri::command]
pub fn smoke_complete(app: AppHandle, result: Value) -> Result<(), String> {
    let path = std::env::var_os("FORMLOOM_SMOKE_RESULT").ok_or("Missing smoke result path")?;
    let data = serde_json::to_vec_pretty(&result).map_err(|_| "Invalid smoke result")?;
    std::fs::write(path, data).map_err(|_| "Cannot save smoke result")?;
    app.exit(if result.get("ok").and_then(Value::as_bool) == Some(true) { 0 } else { 1 });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn image_pick_grants_read_for_all_validated_extensions() {
        for ext in ["png", "jpg", "jpeg", "webp", "bmp", "svg", "PNG", "JPG", "WEBP"] {
            let candidate = PathBuf::from(format!(r"C:\Pictures\sample.{ext}"));
            assert_eq!(validate_picked_path(&PickKind::Image, &candidate), Ok(true));
        }
        assert!(validate_picked_path(&PickKind::Image, Path::new(r"C:\Pictures\bad.gif")).is_err());
        assert!(validate_picked_path(&PickKind::Image, Path::new(r"C:\Pictures\bad.exe")).is_err());
    }

    #[test]
    fn working_copy_path_uses_pure_windows_backslashes() {
        let base = Path::new(r"C:\Users\Alice\AppData\Local\Formloom");
        let id = "0123456789abcdef0123456789abcdef";
        let path = working_copy_path(base, id);
        #[cfg(windows)]
        {
            let text = path.to_string_lossy();
            assert!(!text.contains('/'), "unexpected forward slash in {text}");
            assert!(text.ends_with(r"\artwork\working\0123456789abcdef0123456789abcdef\artwork.png"));
        }
    }

    #[test]
    fn check_work_copy_accepts_plain_tree_and_rejects_junction() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path();
        let id = "0123456789abcdef0123456789abcdef";
        let copy = working_copy_path(data, id);
        std::fs::create_dir_all(copy.parent().unwrap()).unwrap();
        std::fs::write(&copy, b"png-bytes").unwrap();
        assert!(check_work_copy(data, &copy).is_ok());

        #[cfg(windows)]
        {
            let target = temp.path().join("outside");
            std::fs::create_dir(&target).unwrap();
            std::fs::write(target.join("artwork.png"), b"png-bytes").unwrap();
            let linked_id = "fedcba9876543210fedcba9876543210";
            let linked_dir = data.join("artwork").join("working").join(linked_id);
            let mklink = std::process::Command::new("cmd.exe")
                .args(["/C", "mklink", "/J"])
                .arg(&linked_dir)
                .arg(&target)
                .output();
            if let Ok(out) = mklink {
                if out.status.success() {
                    let linked_copy = working_copy_path(data, linked_id);
                    assert!(check_work_copy(data, &linked_copy).is_err());
                }
            }
        }
    }
}
