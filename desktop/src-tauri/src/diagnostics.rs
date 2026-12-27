use crate::{bridge::Host, process};
use chrono::Local;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs::{self, File, Metadata},
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::LazyLock,
    time::SystemTime,
};
use tauri::{AppHandle, State};
use zip::{write::SimpleFileOptions, ZipWriter};

const SERVICE_LIMIT: usize = 512 * 1024;
const WORKER_LIMIT: usize = 256 * 1024;
const EVENT_LIMIT: usize = 200;
const SERVICE_LOGS: [&str; 3] = ["desktop-service-stderr.log", "desktop-service-stderr.prev.log", "desktop-webview-recovery.log"];

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ClientSnapshot {
    page: String,
    events: Vec<ClientEvent>,
    capabilities: Option<Capabilities>,
    fh6: GameScan,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
struct ClientEvent {
    at: Option<u64>,
    kind: String,
    method: Option<String>,
    path: Option<String>,
    status: Option<u16>,
    message: String,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct Capabilities {
    at: Option<u64>,
    api_version: Option<String>,
    gpu: Option<Gpu>,
    model_provider_ready: Option<bool>,
    models: BTreeMap<String, bool>,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct Gpu {
    available: Option<bool>,
    status: Option<String>,
    driver: Option<u32>,
    devices: Vec<Device>,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
struct Device {
    name: String,
    compute: Option<[u8; 2]>,
    supported: bool,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct GameScan {
    discovery: Option<String>,
    source_count: Option<u32>,
    indexed: Option<bool>,
    vehicle_count: Option<u32>,
    rescan_required: Option<bool>,
}

static PROFILE: LazyLock<Regex> = LazyLock::new(|| Regex::new(
    r#"(?i)((?:[\\/]+|%5c|%2f)(?:users|home|documents(?: |%20)and(?: |%20)settings)(?:[\\/]+|%5c|%2f))([^\\/\r\n"'<>|,);]+?)([\\/]|%5c|%2f|$|["'<>|,);])"#
).unwrap());
static CREDENTIAL: LazyLock<Regex> = LazyLock::new(|| Regex::new(
    r#"(?i)(?:\bbearer(?:[ \t]+|%20|\\u0020)+[^\s"'\\,;}]+|(?:\bauthorization|\b(?:session[_-]?)?token|\bapi[_-]?key|\bpassword|--token)["']?\s*[:= ]\s*["']?(?:bearer(?:[ \t]+|%20|\\u0020)+)?[^\s,;"'}\\]+)"#
).unwrap());
static OPAQUE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[A-Za-z0-9_+/\-=]{32,}").unwrap());
static INLINE_ASSET: LazyLock<Regex> = LazyLock::new(|| Regex::new(
    r#"(?i)(?:\bdata:[^,]*,|\bbase64\b|<svg\b|["'](?:c_group|image_bytes|save_data|data_base64|layers)["']\s*:|\\x89png)"#
).unwrap());
static SVG_PAYLOAD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?is)<svg\b.*?(?:</svg\s*>|$)").unwrap());
static SAFE_ROUTE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^/[a-zA-Z0-9/_\-.]{0,240}$").unwrap());
static ROUTE_TOKEN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[A-Za-z0-9_-]{32,}").unwrap());

struct Redaction {
    token: Option<String>,
    account: Option<Regex>,
}

impl Redaction {
    fn new(token: Option<String>) -> Self {
        let profile = std::env::var_os("USERPROFILE").map(PathBuf::from);
        let names: Vec<_> = [std::env::var("USERNAME").ok(),
            profile.as_deref().and_then(Path::file_name).map(|name| name.to_string_lossy().into_owned())]
            .into_iter().flatten().filter(|name| !name.is_empty()).map(|name| regex::escape(&name)).collect();
        let account = (!names.is_empty()).then(|| Regex::new(&format!(
            r#"(?i)([\\/]|%5c|%2f)(?:{})([\\/]|%5c|%2f|$)"#, names.join("|")
        )).ok()).flatten();
        Self { token, account }
    }

    fn identities(&self, text: &str) -> String {
        let line = if let Some(token) = self.token.as_ref().filter(|token| !token.is_empty()) {
            text.replace(token, "<REDACTED>")
        } else { text.to_owned() };
        let line = PROFILE.replace_all(&line, "${1}<USER>${3}");
        self.account.as_ref().map_or_else(
            || line.to_string(), |re| re.replace_all(&line, "${1}<USER>${2}").into_owned())
    }

    fn text(&self, text: &str) -> String {
        let text = SVG_PAYLOAD.replace_all(text, "<REDACTED PAYLOAD>");
        text.lines().map(|line| {
            if INLINE_ASSET.is_match(line) {
                return "<REDACTED PAYLOAD>".to_owned();
            }
            let line = self.identities(line);
            let line = CREDENTIAL.replace_all(&line, "<REDACTED CREDENTIAL>");
            OPAQUE.replace_all(&line, "<REDACTED>").into_owned()
        }).collect::<Vec<_>>().join("\n")
    }

    fn field(&self, input: &str, limit: usize) -> String {
        self.text(input).chars().filter(|c| !c.is_control() || *c == '\n').take(limit).collect()
    }
}

fn plain(path: &Path, metadata: &Metadata) -> bool {
    !process::is_link_metadata(path, metadata)
}

fn tail(path: &Path, limit: usize) -> Option<String> {
    let metadata = fs::symlink_metadata(path).ok()?;
    if !metadata.is_file() || !plain(path, &metadata) { return None; }
    let mut file = File::open(path).ok()?;
    let length = file.metadata().ok()?.len();
    let start = length.saturating_sub(limit as u64);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut block = Vec::new();
    file.take(limit as u64).read_to_end(&mut block).ok()?;
    if block.iter().any(|&byte| byte < 0x20 && !matches!(byte, b'\n' | b'\r' | b'\t')) {
        return None;
    }
    // The first partial line may be the tail of a credential or payload.
    let bytes = if start == 0 { &block[..] } else {
        match block.iter().position(|&b| b == b'\n') {
            Some(index) => &block[index + 1..],
            None => &[],
        }
    };
    Some(String::from_utf8_lossy(bytes).into_owned())
}

struct WorkerLog {
    kind: &'static str,
    content: String,
}

fn failure(raw: &str, error_file: bool, redaction: &Redaction) -> Option<String> {
    let value: Value = serde_json::from_str(raw.trim_start_matches('\u{feff}')).ok()?;
    let status = value["status"].as_str().unwrap_or(if error_file { "failed" } else { "" });
    if !matches!(status, "failed" | "error" | "interrupted" | "cancelled" | "canceled") { return None; }
    let field = value.get("error").or_else(|| value.get("detail")).unwrap_or(&value);
    let code = field["code"].as_str().or_else(|| value["error_code"].as_str());
    let message = field.as_str().or_else(|| field["message"].as_str())
        .or_else(|| value["message"].as_str());
    Some(json!({
        "status": status,
        "code": code.map(|s| redaction.field(s, 100)),
        "message": message.map(|s| redaction.field(s, 4096))
    }).to_string())
}

fn worker_logs(data: &Path, redaction: &Redaction) -> Vec<WorkerLog> {
    let mut entries = Vec::new();
    let mut pending: Vec<_> = ["jobs", "module-c", "portrait-scratch"]
        .iter().map(|name| (data.join(name), 0)).collect();
    while let Some((folder, depth)) = pending.pop() {
        if !fs::symlink_metadata(&folder).is_ok_and(|meta| meta.is_dir() && plain(&folder, &meta)) { continue; }
        let Ok(files) = fs::read_dir(&folder) else { continue };
        for entry in files.flatten() {
            let entry_path = entry.path();
            let Ok(meta) = fs::symlink_metadata(&entry_path) else { continue };
            if !plain(&entry_path, &meta) { continue; }
            if meta.is_dir() && depth < 7 {
                pending.push((entry_path, depth + 1));
                continue;
            }
            if !meta.is_file() { continue; }
            let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
            let kind = match name.as_str() {
                "worker.log" | "stderr.log" | "worker-stderr.log" | "worker.stderr.log" => "log",
                "cpu.log" | "cuda.log" if folder == data.join("module-c") => "log",
                "failure.json" | "error.json" | "failed.json" | "job.json" => "json",
                _ if name.ends_with(".stderr.log") || name.ends_with("-stderr.log") => "log",
                _ => continue,
            };
            let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
            entries.push((modified, entry_path, kind));
        }
    }
    entries.sort_unstable_by(|left, right| (right.0, &right.1).cmp(&(left.0, &left.1)));
    entries.into_iter().filter_map(|(_, path, kind)| {
        let raw = tail(&path, WORKER_LIMIT)?;
        let content = if kind == "json" {
            failure(&raw, path.file_name()?.to_str()? != "job.json", redaction)?
        } else { redaction.text(&raw) };
        Some(WorkerLog { kind, content })
    }).take(5).collect()
}

fn limit_tail(text: &str, limit: usize) -> &[u8] {
    let mut start = text.len().saturating_sub(limit);
    while !text.is_char_boundary(start) { start += 1; }
    &text.as_bytes()[start..]
}

fn os_info() -> Value {
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_DWORD, RRF_RT_REG_SZ};
    let wide = |s: &str| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<_>>();
    let key = wide(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion");
    let text = |name| {
        let mut out = [0u16; 128];
        let mut bytes = std::mem::size_of_val(&out) as u32;
        let ok = unsafe { RegGetValueW(HKEY_LOCAL_MACHINE, key.as_ptr(), wide(name).as_ptr(), RRF_RT_REG_SZ,
            std::ptr::null_mut(), out.as_mut_ptr().cast(), &mut bytes) } == 0;
        ok.then(|| String::from_utf16_lossy(&out[..((bytes as usize / 2).min(out.len())).saturating_sub(1)]))
    };
    let mut revision = 0u32;
    let mut bytes = std::mem::size_of_val(&revision) as u32;
    let has_revision = unsafe { RegGetValueW(HKEY_LOCAL_MACHINE, key.as_ptr(), wide("UBR").as_ptr(),
        RRF_RT_REG_DWORD, std::ptr::null_mut(), (&mut revision as *mut u32).cast(), &mut bytes) } == 0;
    json!({"platform": std::env::consts::OS, "architecture": std::env::consts::ARCH,
        "build": text("CurrentBuildNumber").filter(|s| s.bytes().all(|b| b.is_ascii_digit())),
        "release": text("DisplayVersion").filter(|s| s.bytes().all(|b| b.is_ascii_alphanumeric())),
        "revision": has_revision.then_some(revision)})
}

fn install_info(exe: Option<&Path>, install: Option<&Path>) -> Value {
    let flags = |root: &Path| {
        let text = root.to_string_lossy();
        json!({"contains_cjk": text.chars().any(|c| matches!(c as u32, 0x3400..=0x9fff | 0x20000..=0x323af)),
               "contains_spaces": text.contains(' ')})
    };
    let check = |name: &str| install.is_some_and(|root| root.join(name).is_file());
    let check_dir = |name: &str| install.is_some_and(|root| root.join(name).is_dir());
    let app_root = install.and_then(Path::parent).or_else(|| exe.and_then(Path::parent));
    let engine_profile = install.map(|root| match crate::engine_profile::installed(root) {
        Ok(engine) => engine.name(),
        Err(_) => "mismatch",
    });
    json!({
        "app_directory": exe.and_then(Path::parent).map(flags),
        "service_directory": install.map(flags),
        "engine_profile": engine_profile,
        "files": {
            "desktop_executable": exe.is_some_and(Path::is_file),
            "engine-profile.json": app_root.is_some_and(|root| root.join("engine-profile.json").is_file()),
            "start_service.py": check("start_service.py"),
            "Start-Formloom.ps1": check("Start-Formloom.ps1"),
            "deps/python/python.exe": check("deps/python/python.exe"),
            "deps/python/msvcp140.dll": check("deps/python/msvcp140.dll"),
            "deps/cuda/bin/cudart64_12.dll": check("deps/cuda/bin/cudart64_12.dll"),
            "deps/cuda/bin/msvcp140.dll": check("deps/cuda/bin/msvcp140.dll"),
            "deps/subject-ort/onnxruntime/capi/DirectML.dll": check("deps/subject-ort/onnxruntime/capi/DirectML.dll"),
            "deps/engine/engine.json": check("deps/engine/engine.json"),
            "unified/service/start_service.py": check("unified/service/start_service.py"),
            "unified/portrait-vulkan": check_dir("unified/portrait-vulkan"),
            "unified/portrait-vulkan/worker.py": check("unified/portrait-vulkan/worker.py"),
            "unified/portrait-vulkan/FROZEN.json": check("unified/portrait-vulkan/FROZEN.json"),
            "unified/portrait-vulkan/vulkan-kernels.json": check("unified/portrait-vulkan/vulkan-kernels.json"),
            "unified/mark-vulkan": check_dir("unified/mark-vulkan"),
            "unified/service/probe_vulkan.py": check("unified/service/probe_vulkan.py"),
            "unified/service/probe_mark_vulkan.py": check("unified/service/probe_mark_vulkan.py"),
            "unified/service/editor_vulkan.py": check("unified/service/editor_vulkan.py"),
            "unified/service/marks_vulkan_api.py": check("unified/service/marks_vulkan_api.py"),
            "module-c-runtime.json": check("unified/service/module-c-runtime.json") || check("service/module-c-runtime.json"),
            "portrait-runtime.json": check("unified/service/portrait-runtime.json") || check("service/portrait-runtime.json"),
            "shape_geometry.json.gz": check("unified/service/editor_resources/shape_geometry.json.gz")
                || check("service/editor_resources/shape_geometry.json.gz"),
            "mark_fonts.zip": check("unified/service/mark_fonts.zip") || check("service/mark_fonts.zip"),
            "subject_weights_manifest": check("unified/service/subject_models/weights.json")
                || check("service/subject_models/weights.json"),
            "lineart_model_manifest": check("unified/service/lineart_runtime/model.json")
                || check("service/lineart_runtime/model.json")
        }
    })
}

fn create_bundle(
    destination: &Path, data: Option<&Path>, exe: Option<&Path>, install: Option<&Path>,
    version: &str, mut snapshot: ClientSnapshot, redaction: &Redaction,
) -> io::Result<()> {
    if let Some(caps) = &mut snapshot.capabilities {
        caps.api_version = caps.api_version.as_deref().map(|s| redaction.field(s, 48));
        caps.models.retain(|name, _| matches!(name.as_str(),
            "person" | "face" | "isnet" | "birefnet-lite" | "sam2.1-tiny" | "informative-drawings" | "fdog"));
        if let Some(gpu) = &mut caps.gpu {
            gpu.status = gpu.status.as_deref().map(|s| redaction.field(s, 64));
            gpu.devices.truncate(16);
            for device in &mut gpu.devices {
                device.name = redaction.field(&device.name, 120);
            }
        }
    }
    snapshot.fh6.discovery = snapshot.fh6.discovery.filter(|s| matches!(s.as_str(), "checked" | "failed"));
    let mut events = snapshot.events;
    events.drain(..events.len().saturating_sub(EVENT_LIMIT));
    events.retain_mut(|event| {
        if !matches!(event.kind.as_str(), "window_error" | "unhandled_rejection" | "api_failure" | "startup_failure") { return false; }
        event.message = redaction.field(&event.message, 600);
        event.method = event.method.take().filter(|method| matches!(method.as_str(), "GET" | "POST" | "PUT" | "PATCH" | "DELETE"));
        event.path = event.path.as_deref().and_then(|s| s.split(['?', '#']).next())
            .filter(|s| SAFE_ROUTE.is_match(s) && !s.contains("//"))
            .map(|s| ROUTE_TOKEN.replace_all(&redaction.identities(s), "<REDACTED>").into_owned());
        event.status = event.status.filter(|status| (100..=599).contains(status));
        true
    });
    let page = match snapshot.page.as_str() {
        "01" | "02" | "03" | "04" | "05" | "06" | "settings" | "library" | "liveries"
        | "livery3d" | "telemetry" | "projects" | "recovery" => snapshot.page.as_str(),
        _ => "startup",
    };
    let env = json!({
        "schema": 1, "app_version": version, "created_at": Local::now().to_rfc3339(),
        "app_identity": crate::native_upgrade::diagnostic_identity(exe, version),
        "page": page, "os": os_info(), "installation": install_info(exe, install),
        "capabilities": snapshot.capabilities, "fh6": snapshot.fh6,
        "data_directory_available": data.is_some_and(Path::is_dir),
    });
    let parent = destination.parent().ok_or(io::ErrorKind::InvalidInput)?;
    let mut temp = tempfile::NamedTempFile::new_in(parent)?;
    {
        let mut zip = ZipWriter::new(temp.as_file_mut());
        let options = SimpleFileOptions::default();
        let mut add = |name: &str, bytes: &[u8]| -> io::Result<()> {
            zip.start_file(name, options)?;
            zip.write_all(bytes)
        };
        add("environment.json", &serde_json::to_vec_pretty(&env)?)?;
        add("frontend-events.json", &serde_json::to_vec_pretty(&events)?)?;
        if let Some(data) = data.filter(|p| fs::symlink_metadata(p).is_ok_and(|meta| meta.is_dir() && plain(p, &meta))) {
            for name in SERVICE_LOGS {
                if let Some(log) = tail(&data.join(name), SERVICE_LIMIT) {
                    add(name, limit_tail(&redaction.text(&log), SERVICE_LIMIT))?;
                }
            }
            for (index, log) in worker_logs(data, redaction).into_iter().enumerate() {
                add(&format!("worker-{:02}.{}", index + 1, log.kind), limit_tail(&log.content, WORKER_LIMIT))?;
            }
        }
        zip.finish()?;
    }
    temp.persist(destination)?;
    Ok(())
}

#[tauri::command]
pub async fn export_diagnostic_bundle(
    app: AppHandle, host: State<'_, Host>, snapshot: ClientSnapshot,
) -> Result<bool, String> {
    let version = app.package_info().version.to_string();
    let redaction = Redaction::new(host.diagnostic_token());
    tauri::async_runtime::spawn_blocking(move || {
        let name = format!("formloom-diagnostic-{}.zip", Local::now().format("%Y%m%d-%H%M%S"));
        let Some(mut destination) = rfd::FileDialog::new().set_title("导出诊断包").add_filter("ZIP", &["zip"])
            .set_file_name(name).save_file() else { return Ok(false) };
        let mut renamed = false;
        if !destination.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("zip")) {
            let mut filename = destination.file_name().ok_or("保存文件名无效")?.to_os_string();
            filename.push(".zip");
            destination = destination.with_file_name(filename);
            renamed = true;
        }
        if renamed && destination.exists() {
            return Err("已有同名诊断包文件，请选择新的文件名".to_string());
        }
        create_bundle(&destination, process::data_directory_location().ok().as_deref(),
            std::env::current_exe().ok().as_deref(), process::service_directory().ok().as_deref(),
            &version, snapshot, &redaction).map_err(|_| "无法保存诊断包".to_string())?;
        Ok(true)
    }).await.map_err(|_| "无法打开保存窗口")?
}

#[cfg(test)]
mod tests {
    use super::*;
    use zip::ZipArchive;

    #[test]
    fn creates_bounded_archive_without_payloads_or_credentials() {
        let data = tempfile::tempdir().unwrap();
        let root = data.path();
        let token = "bare-active-credential";
        let secret = "old-credential_12345678901234567890123456";
        let source = format!(r#"render C:\Users\Jane Doe\style.png after Bearer {secret} then {token}"#);
        let work = root.join("jobs");
        fs::create_dir(&work).unwrap();
        fs::write(root.join(SERVICE_LOGS[0]), format!("{}\n{}\nlast-line", "history\n".repeat(SERVICE_LIMIT / 6), source)).unwrap();
        fs::write(root.join(SERVICE_LOGS[1]), "previous-crash").unwrap();
        for index in 0..5 {
            let task = work.join(format!("job{index:02}"));
            fs::create_dir(&task).unwrap();
            fs::write(task.join("worker.log"), format!("job-{index}\n{source}")).unwrap();
        }
        let task = work.join("zz-latest");
        fs::create_dir(&task).unwrap();
        fs::write(task.join("failure.json"), json!({
            "status":"failed", "error":{"code":"FAILED", "message":source},
            "token":token, "group_data":"GAME_PAYLOAD_MUST_NOT_APPEAR",
        }).to_string()).unwrap();
        fs::write(task.join("C_group"), b"GAME_PAYLOAD_MUST_NOT_APPEAR").unwrap();
        fs::write(task.join("source.png"), b"IMAGE_MUST_NOT_APPEAR").unwrap();
        fs::write(task.join("job.json"), r#"{"status":"complete","error":"SUCCESS_MUST_NOT_APPEAR"}"#).unwrap();
        fs::write(task.join("binary.stderr.log"), b"\x89PNG\r\n\x1a\nIMAGE_MUST_NOT_APPEAR").unwrap();
        let mut snapshot = ClientSnapshot { page: "settings".into(), ..Default::default() };
        for index in 0..=EVENT_LIMIT {
            snapshot.events.push(ClientEvent {
                kind:"api_failure".into(), message:format!("{index} {source}"),
                path: Some("/jobs?private=USER_QUERY".into()), method:Some("GET".into()),
                status:Some(503),..Default::default()
            });
        }
        let zip = root.join("test.zip");
        create_bundle(&zip, Some(root), None, None, "1", snapshot, &Redaction::new(Some(token.into()))).unwrap();
        let mut opened = ZipArchive::new(File::open(zip).unwrap()).unwrap();
        assert_eq!(opened.len(), 9);
        assert!(opened.file_names().all(|name| !name.contains('/') && !name.contains("C_group")));
        let mut joined = String::new();
        for index in 0..opened.len() {
            let mut entry = opened.by_index(index).unwrap();
            if entry.name().ends_with(".log") {
                assert!(entry.size() <= if entry.name().starts_with("worker") { WORKER_LIMIT } else { SERVICE_LIMIT } as u64);
            }
            entry.read_to_string(&mut joined).unwrap();
        }
        assert!(joined.contains(r"Users\<USER>\style.png"));
        for secret in [token, secret, "Jane Doe", "USER_QUERY", "GAME_PAYLOAD_MUST_NOT_APPEAR",
            "IMAGE_MUST_NOT_APPEAR", "SUCCESS_MUST_NOT_APPEAR"] {
            assert!(!joined.contains(secret));
        }
        assert!(joined.contains("previous-crash") && joined.contains("last-line") && joined.contains("FAILED"));
        let events: Vec<Value> = serde_json::from_reader(opened.by_name("frontend-events.json").unwrap()).unwrap();
        assert_eq!(events.len(), EVENT_LIMIT);
        assert!(events[0]["message"].as_str().unwrap().starts_with("1 "));
        assert_eq!(events[0]["path"], "/jobs");
    }

    #[test]
    fn exports_without_service_or_data_directory() {
        let root = tempfile::tempdir().unwrap();
        let zip = root.path().join("detached.zip");
        create_bundle(&zip, None, None, None, "1", ClientSnapshot::default(), &Redaction::new(None)).unwrap();
        let mut opened = ZipArchive::new(File::open(zip).unwrap()).unwrap();
        assert_eq!(opened.len(), 2);
        let env: Value = serde_json::from_reader(opened.by_name("environment.json").unwrap()).unwrap();
        assert_eq!(env["page"], "startup");
        assert_eq!(env["capabilities"], Value::Null);
    }

    #[test]
    fn redacts_encoded_paths_and_inline_images() {
        let result = Redaction::new(None).text(
            r#"C:%5CUsers%5CSome%20Account%5Cpath.txt
{"authorization":"Bearer very-short"}
data:image/png;base64,tiny
"#
        );
        assert!(result.contains("Users%5C<USER>%5Cpath.txt"));
        assert!(!result.contains("very-short") && !result.contains("tiny") && !result.contains("Some"));
    }
}
