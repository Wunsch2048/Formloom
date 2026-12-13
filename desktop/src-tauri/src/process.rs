use reqwest::header::HeaderValue;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    error::Error,
    fs::File,
    io::{self, BufRead, BufReader, Read, Write},
    mem::{size_of, zeroed},
    os::windows::{
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
        process::CommandExt,
    },
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{mpsc, Mutex},
    time::Duration,
};
use url::Url;
use windows_sys::Win32::System::{
    JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectBasicAccountingInformation, JobObjectExtendedLimitInformation,
        QueryInformationJobObject, SetInformationJobObject, TerminateJobObject,
        JOBOBJECT_BASIC_ACCOUNTING_INFORMATION, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_BREAKAWAY_OK, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    },
    Threading::CREATE_NO_WINDOW,
};

const STARTUP_WAIT: Duration = Duration::from_secs(90);
const MAX_GREETING: u64 = 16 * 1024;
const DESKTOP_SETTINGS: &str = "desktop-host.settings.json";
static SETTINGS_LOCK: Mutex<()> = Mutex::new(());

#[derive(Default, Deserialize, serde::Serialize)]
struct HostSettings {
    pgs_root: Option<PathBuf>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    working_copy_editor: Option<Editor>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    theme: Option<String>,
}

#[derive(Deserialize, serde::Serialize)]
struct Editor {
    path: PathBuf,
    bytes: u64,
    sha256: String,
}

pub fn display_windows_path(path: &Path) -> String {
    let text = path.to_string_lossy();
    if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{unc}")
    } else if let Some(local) = text.strip_prefix(r"\\?\") {
        local.to_owned()
    } else {
        text.into_owned()
    }
}

pub fn strip_windows_verbatim(path: &Path) -> PathBuf {
    PathBuf::from(display_windows_path(path))
}

pub fn data_directory_location() -> Result<PathBuf, String> {
    Ok(crate::data_location::location()?.path)
}

pub fn data_directory() -> Result<PathBuf, String> {
    let data = crate::data_location::location()?;
    if data.source != "configured" {
        std::fs::create_dir_all(&data.path).map_err(|_| "无法创建桌面数据目录")?;
    }
    Ok(data.path)
}

fn service_stderr(data: &Path) -> io::Result<File> {
    let current = data.join("desktop-service-stderr.log");
    let _ = std::fs::rename(&current, data.join("desktop-service-stderr.prev.log"));
    match File::create(&current) {
        Ok(file) => Ok(file),
        Err(_) => File::create(data.join(format!("desktop-service-stderr-{}.log", std::process::id()))),
    }
}

fn read_settings(data: &Path) -> Result<HostSettings, String> {
    match std::fs::read(data.join(DESKTOP_SETTINGS)) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| "桌面设置文件无效".into()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(HostSettings::default()),
        Err(_) => Err("无法读取桌面设置".into()),
    }
}

fn update_settings(data: &Path, update: impl FnOnce(&mut HostSettings)) -> Result<(), String> {
    let _lock = SETTINGS_LOCK.lock().map_err(|_| "无法锁定桌面设置")?;
    let mut settings = read_settings(data)?;
    update(&mut settings);
    let settings = serde_json::to_vec_pretty(&settings)
        .map_err(|_| "无法编码桌面设置")?;
    let mut temp = tempfile::NamedTempFile::new_in(data).map_err(|_| "无法创建桌面设置")?;
    temp.write_all(&settings).map_err(|_| "无法写入桌面设置")?;
    temp.persist(data.join(DESKTOP_SETTINGS)).map_err(|_| "无法保存桌面设置")?;
    Ok(())
}

pub fn set_pgs_root(path: Option<PathBuf>) -> Result<(), String> {
    let clean = path.map(|p| strip_windows_verbatim(&p));
    update_settings(&data_directory()?, |settings| settings.pgs_root = clean)
}

pub fn save_theme(theme: String) -> Result<(), String> {
    if !matches!(theme.as_str(), "system" | "light" | "dark") {
        return Err("无效的主题设置".into());
    }
    let data = data_directory()?;
    if read_settings(&data)?.theme.as_deref() == Some(theme.as_str()) {
        return Ok(());
    }
    update_settings(&data, |settings| settings.theme = Some(theme))
}

pub fn saved_theme() -> Option<String> {
    data_directory_location().ok().and_then(|data| read_settings(&data).ok())
        .and_then(|settings| settings.theme)
        .filter(|theme| matches!(theme.as_str(), "dark" | "light" | "system"))
}

pub fn system_dark() -> bool {
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};
    let key: Vec<u16> = "Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize\0".encode_utf16().collect();
    let name: Vec<u16> = "AppsUseLightTheme\0".encode_utf16().collect();
    let mut light = 1u32;
    let mut bytes = size_of::<u32>() as u32;
    unsafe {
        RegGetValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr(), RRF_RT_REG_DWORD,
            std::ptr::null_mut(), (&mut light as *mut u32).cast(), &mut bytes) == 0 && light == 0
    }
}

fn editor_fingerprint(path: &Path) -> io::Result<(u64, String)> {
    let mut file = File::open(path)?;
    if !file.metadata()?.is_file() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "expected a regular file"));
    }
    let mut digest = Sha256::new();
    let bytes = io::copy(&mut file, &mut digest)?;
    Ok((bytes, format!("{:x}", digest.finalize())))
}

pub fn save_editor(data: &Path, path: PathBuf) -> Result<(), String> {
    let (bytes, sha256) = editor_fingerprint(&path).map_err(|_| "无法核对所选程序")?;
    update_settings(data, |settings| {
        settings.working_copy_editor = Some(Editor { path, bytes, sha256 });
    })
}

pub fn editor_is_authorized(data: &Path, path: &Path) -> Result<bool, String> {
    let Some(saved) = read_settings(data)?.working_copy_editor else {
        return Ok(false);
    };
    if saved.path != path {
        return Ok(false);
    }
    Ok(editor_fingerprint(path).is_ok_and(|(bytes, sha256)| {
        bytes == saved.bytes && sha256 == saved.sha256
    }))
}

pub fn working_copy_editor(data: &Path) -> Result<Option<String>, String> {
    let Some(saved) = read_settings(data)?.working_copy_editor else { return Ok(None) };
    if !editor_is_authorized(data, &saved.path)? {
        return Ok(None);
    }
    Ok(Some(display_windows_path(&saved.path)))
}

pub fn clear_working_copy_editor(data: &Path) -> Result<(), String> {
    update_settings(data, |settings| settings.working_copy_editor = None)
}

fn pgs_directory(data: &Path) -> Result<Option<PathBuf>, Box<dyn Error>> {
    if std::env::var_os("FORMLOOM_DESKTOP_ISOLATE_PGS").is_some() {
        let isolated = data.join("pgs-isolated");
        std::fs::create_dir_all(&isolated)?;
        return Ok(Some(isolated));
    }
    let settings = read_settings(data)?;
    // A missing volume must stay selected. Dropping this value activates a different save.
    let pgs = settings.pgs_root.map(|p| strip_windows_verbatim(&p));
    if pgs.as_ref().is_some_and(|path| !path.is_absolute()) {
        return Err("指定的游戏存档目录不是绝对路径，已停止连接存档".into());
    }
    Ok(pgs)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retains_the_most_recent_service_log_across_restarts() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path();
        service_stderr(data).unwrap().write_all(b"first crash").unwrap();
        service_stderr(data).unwrap().write_all(b"second crash").unwrap();
        assert_eq!(std::fs::read(data.join("desktop-service-stderr.prev.log")).unwrap(), b"first crash");
        drop(service_stderr(data).unwrap());
        assert_eq!(std::fs::read(data.join("desktop-service-stderr.prev.log")).unwrap(), b"second crash");
        assert_eq!(std::fs::metadata(data.join("desktop-service-stderr.log")).unwrap().len(), 0);
    }

    #[test]
    fn missing_save_directory_never_enables_auto_discovery() {
        if std::env::var_os("FORMLOOM_DESKTOP_ISOLATE_PGS").is_some() { return; }
        let fixture = tempfile::tempdir().unwrap();
        let data = fixture.path();
        let missing = data.join("disconnected-pgs");
        update_settings(data, |settings| settings.pgs_root = Some(missing.clone())).unwrap();
        assert_eq!(pgs_directory(data).unwrap(), Some(missing.clone()));
        assert!(!missing.exists());
        update_settings(data, |settings| settings.pgs_root = Some(PathBuf::from("relative"))).unwrap();
        assert!(pgs_directory(data).is_err());
        update_settings(data, |settings| settings.pgs_root = None).unwrap();
        assert_eq!(pgs_directory(data).unwrap(), None);
    }

    #[test]
    fn editor_settings_survive_process_restarts() {
        const FIXTURE: &str = "FORMLOOM_EDITOR_SETTINGS_TEST";
        if let Some(data) = std::env::var_os(FIXTURE).map(PathBuf::from) {
            let first = data.join("已选 编辑器.exe").canonicalize().unwrap();
            let other = data.join("手输.exe").canonicalize().unwrap();
            let pgs = data.join("isolated-pgs");
            assert_eq!(pgs_directory(&data).unwrap(), Some(pgs.clone()));
            if std::env::var_os("FORMLOOM_EDITOR_SETTINGS_WRITE").is_some() {
                assert!(!editor_is_authorized(&data, &first).unwrap());
                save_editor(&data, first).unwrap();
                assert_eq!(pgs_directory(&data).unwrap(), Some(pgs));
            } else {
                assert!(editor_is_authorized(&data, &first).unwrap());
                assert!(!editor_is_authorized(&data, &other).unwrap());
                std::fs::write(&first, b"MZ test replacement").unwrap();
                assert!(!editor_is_authorized(&data, &first).unwrap());
                save_editor(&data, other.clone()).unwrap();
                assert!(!editor_is_authorized(&data, &first).unwrap());
                assert!(editor_is_authorized(&data, &other).unwrap());
                update_settings(&data, |settings| settings.pgs_root = None).unwrap();
                assert_eq!(pgs_directory(&data).unwrap(), None);
                assert!(editor_is_authorized(&data, &other).unwrap());
            }
            return;
        }

        let fixture = tempfile::tempdir().unwrap();
        let data = fixture.path();
        let pgs = data.join("isolated-pgs");
        std::fs::create_dir(&pgs).unwrap();
        std::fs::write(data.join("已选 编辑器.exe"), b"MZ test executable!").unwrap();
        std::fs::write(data.join("手输.exe"), b"MZ unselected editor").unwrap();
        std::fs::write(data.join(DESKTOP_SETTINGS), serde_json::json!({"pgs_root": pgs}).to_string()).unwrap();

        for write in [true, false] {
            let mut child = Command::new(std::env::current_exe().unwrap());
            child.args(["--exact", "process::tests::editor_settings_survive_process_restarts", "--nocapture"])
                .env(FIXTURE, data)
                .env_remove("FORMLOOM_DESKTOP_ISOLATE_PGS")
                .env_remove("FORMLOOM_EDITOR_SETTINGS_WRITE");
            if write {
                child.env("FORMLOOM_EDITOR_SETTINGS_WRITE", "1");
            }
            assert!(child.status().unwrap().success());
        }
    }
}

struct Job(OwnedHandle);

impl Job {
    fn new() -> io::Result<Self> {
        unsafe {
            let raw = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if raw.is_null() {
                return Err(io::Error::last_os_error());
            }
            let handle = OwnedHandle::from_raw_handle(raw);
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
            // Only the deferred installer requests explicit breakaway. Normal
            // service children remain in the kill-on-close job.
            info.BasicLimitInformation.LimitFlags =
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK;
            if SetInformationJobObject(
                raw,
                JobObjectExtendedLimitInformation,
                (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            ) == 0
            {
                return Err(io::Error::last_os_error());
            }
            Ok(Self(handle))
        }
    }

    fn attach(&self, child: &std::process::Child) -> io::Result<()> {
        let result = unsafe { AssignProcessToJobObject(self.0.as_raw_handle(), child.as_raw_handle()) };
        if result == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    fn stop(&self) {
        unsafe { TerminateJobObject(self.0.as_raw_handle(), 0); }
    }
}

pub struct Session {
    job: Job,
    pub client: reqwest::Client,
    pub origin: Url,
    pub auth: HeaderValue,
    pub data_dir: PathBuf,
}

impl Session {
    pub fn stop(&self) {
        self.job.stop();
    }

    pub fn stop_and_wait(&self) -> Result<(), String> {
        self.stop();
        let deadline = std::time::Instant::now() + Duration::from_secs(15);
        loop {
            let mut info: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION = unsafe { zeroed() };
            let ok = unsafe {
                QueryInformationJobObject(self.job.0.as_raw_handle(), JobObjectBasicAccountingInformation,
                    (&mut info as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast(),
                    size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>() as u32, std::ptr::null_mut())
            };
            if ok == 0 {
                return Err("无法核对本机服务是否已退出".into());
            }
            if info.ActiveProcesses == 0 {
                return Ok(());
            }
            if std::time::Instant::now() >= deadline {
                return Err("本机服务未能及时退出，原数据目录保持不变".into());
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}

#[derive(Deserialize)]
struct Greeting {
    address: String,
    token: String,
}

pub fn start() -> Result<Session, String> {
    start_service().map_err(|error| format!("本机服务启动失败。{error}"))
}

pub fn service_directory() -> Result<PathBuf, Box<dyn Error>> {
    let install = match std::env::var_os("FORMLOOM_SERVICE_ROOT").filter(|path| !path.is_empty()) {
        Some(override_dir) => PathBuf::from(override_dir),
        None => {
            let executable = std::env::current_exe()?;
            executable.parent().ok_or("找不到程序目录")?.join("service")
        }
    };
    if !install.is_absolute() {
        return Err("本机服务目录需要绝对路径".into());
    }
    Ok(install)
}

fn start_service() -> Result<Session, Box<dyn Error>> {
    let install = service_directory()?;
    let data = crate::data_location::location()?;
    let data_dir = data.path;
    if data.source == "configured" && !data_dir.is_dir() {
        return Err("已设置的数据目录不可用，请重新连接原磁盘".into());
    }
    let missing = crate::runtime_repair::missing(&install);
    if !missing.is_empty() && !crate::runtime_repair::interrupted(&install) {
        return Err(format!("缺少基础运行环境。{}", missing.join("、")).into());
    }
    if data.source != "configured" {
        std::fs::create_dir_all(&data_dir)?;
    }
    let data_dir = std::fs::canonicalize(&data_dir)
        .map(|p| strip_windows_verbatim(&p))
        .unwrap_or(data_dir);
    let pgs = pgs_directory(&data_dir)?;

    // Both entry points wait until the host has assigned them to its job object.
    let job = Job::new()?;
    let stderr = service_stderr(&data_dir)?;
    let portable = install.join("start_service.py");
    let mut service = if portable.is_file() && install.join("deps/python").is_dir() {
        let python = install.join("deps/python/python.exe");
        if !python.is_file() {
            return Err(format!("找不到便携 Python {}", python.display()).into());
        }
        let mut command = Command::new(python);
        command.args(["-I", "-B", "-X", "utf8"]).arg(&portable)
            .args(["--wait-for-host", "--port", "0", "--data"]).arg(&data_dir);
        command
    } else {
        let script = install.join("Start-Formloom.ps1");
        if !script.is_file() {
            return Err(format!("找不到启动脚本 {}", script.display()).into());
        }
        let powershell = PathBuf::from(std::env::var_os("SystemRoot").ok_or("找不到 Windows 系统目录")?)
            .join("System32/WindowsPowerShell/v1.0/powershell.exe");
        let mut command = Command::new(powershell);
        command.args(["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command",
            "$ErrorActionPreference='Stop'; if ([Console]::ReadLine() -ne 'start') { exit 2 }; & $env:FORMLOOM_START_SCRIPT -Port 0 -DataDirectory $env:FORMLOOM_START_DATA; exit $LASTEXITCODE"])
            .env("FORMLOOM_START_SCRIPT", &script)
            .env("FORMLOOM_START_DATA", &data_dir);
        command
    };
    if let Some(pgs) = pgs {
        service.env("FORMLOOM_PGS_ROOT", pgs);
    } else {
        service.env_remove("FORMLOOM_PGS_ROOT");
    }
    if data.source == "environment" {
        service.env_remove("FORMLOOM_HOST_DATA_LOCATOR");
    } else {
        service.env("FORMLOOM_HOST_DATA_LOCATOR", crate::data_location::locator()?);
    }
    // A driver change never changes the installed package. The service probes each module at startup.
    if portable.is_file() {
        let engine = crate::engine_profile::installed(&install)?;
        if std::env::var("FORMLOOM_ENGINE").as_deref() != Ok("none") {
            service.env("FORMLOOM_ENGINE", engine.name());
        }
    }
    let mut child = service
        .env_remove("FORMLOOM_SESSION_TOKEN")
        .env("FORMLOOM_DESKTOP_PID", std::process::id().to_string())
        .env("FORMLOOM_RUNNING_EXE", std::env::current_exe()?)
        .env("FORMLOOM_DATA_ROOT", &data_dir)
        .current_dir(&install)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::from(stderr))
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()?;
    if let Err(error) = job.attach(&child) {
        let _ = child.kill();
        let _ = child.wait();
        return Err(error.into());
    }
    child.stdin.take().ok_or("服务启动管道不可用")?.write_all(b"start\n")?;
    let stdout = child.stdout.take().ok_or("服务应答管道不可用")?;
    let (sender, receiver) = mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        let mut greeting = Vec::new();
        let result = reader.by_ref().take(MAX_GREETING).read_until(b'\n', &mut greeting);
        let _ = sender.send(result.map(|_| greeting));
        let _ = io::copy(&mut reader, &mut io::sink());
        let _ = child.wait();
    });
    let bytes = receiver.recv_timeout(STARTUP_WAIT)
        .map_err(|_| "等候本机服务启动超时")??;
    if bytes.last() != Some(&b'\n') {
        return Err("未收到服务握手。请查看 desktop-service-stderr.log".into());
    }
    let greeting: Greeting = serde_json::from_slice(&bytes).map_err(|_| "服务握手格式无效")?;
    let origin = Url::parse(&greeting.address).map_err(|_| "服务地址无效")?;
    if origin.scheme() != "http" || origin.host_str() != Some("127.0.0.1")
        || origin.port().is_none() || origin.path() != "/" || origin.query().is_some()
        || origin.fragment().is_some() || !origin.username().is_empty() || origin.password().is_some()
    {
        return Err("服务未绑定到预期的本机地址".into());
    }
    if greeting.token.len() < 32 || !greeting.token.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
        return Err("服务提供的凭据无效".into());
    }
    let mut auth = HeaderValue::from_str(&format!("Bearer {}", greeting.token))?;
    auth.set_sensitive(true);
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(180))
        .build()?;
    Ok(Session { job, client, origin, auth, data_dir })
}
