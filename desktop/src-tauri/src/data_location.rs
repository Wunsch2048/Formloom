use serde::Serialize;
use std::{fs, path::{Path, PathBuf}, process::Command};
use std::os::windows::process::CommandExt;
use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

#[cfg(windows)]
#[link(name = "kernel32")]
extern "system" {
    fn GetDiskFreeSpaceExW(
        directory: *const u16,
        free_bytes_available: *mut u64,
        total_bytes: *mut u64,
        total_free_bytes: *mut u64,
    ) -> i32;
}

/// Query free bytes available to the caller on the volume hosting `path` (or its deepest existing ancestor).
pub fn disk_free_bytes(path: &Path) -> Option<u64> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        let mut cursor = Some(path);
        while let Some(dir) = cursor {
            if dir.exists() {
                let wide: Vec<u16> = dir.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
                let mut avail: u64 = 0;
                let mut total: u64 = 0;
                let mut free: u64 = 0;
                let ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut avail, &mut total, &mut free) };
                if ok != 0 {
                    return Some(avail);
                }
            }
            cursor = dir.parent();
        }
        None
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        None
    }
}

#[derive(Serialize)]
pub struct Location {
    pub path: PathBuf,
    pub source: &'static str,
    pub migration_available: bool,
}

fn local_app_data() -> Result<PathBuf, String> {
    let root = PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or("没有 LOCALAPPDATA")?);
    if !root.is_absolute() {
        return Err("Windows 的 LOCALAPPDATA 路径无效".into());
    }
    Ok(root)
}

pub fn locator() -> Result<PathBuf, String> {
    Ok(local_app_data()?.join("FormloomHost/data-root.txt"))
}

fn checked_path(path: PathBuf) -> Result<PathBuf, String> {
    use std::path::{Component, Prefix};
    if !path.is_absolute() || !matches!(path.components().next(),
        Some(Component::Prefix(x)) if matches!(x.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
        || path.components().any(|part| matches!(part, Component::ParentDir))
    {
        return Err("数据目录需要本机磁盘上的绝对路径".into());
    }
    if let Some(path) = path.to_str().and_then(|p| p.strip_prefix(r"\\?\")) {
        Ok(PathBuf::from(path))
    } else {
        Ok(path)
    }
}

#[cfg(windows)]
fn win_io_path(path: &Path) -> PathBuf {
    let clean = crate::process::display_windows_path(path);
    let normalized = clean.replace('/', "\\");
    if normalized.starts_with(r"\\?\") || normalized.starts_with(r"\\.\") {
        return PathBuf::from(normalized);
    }
    if let Some(rest) = normalized.strip_prefix(r"\\") {
        return PathBuf::from(format!(r"\\?\UNC\{rest}"));
    }
    if normalized.len() >= 3
        && normalized.as_bytes()[0].is_ascii_alphabetic()
        && normalized.as_bytes()[1] == b':'
        && normalized.as_bytes()[2] == b'\\'
    {
        return PathBuf::from(format!(r"\\?\{normalized}"));
    }
    PathBuf::from(normalized)
}

#[cfg(not(windows))]
fn win_io_path(path: &Path) -> PathBuf {
    path.to_path_buf()
}

pub fn location() -> Result<Location, String> {
    if let Some(path) = std::env::var_os("FORMLOOM_DATA_ROOT").filter(|p| !p.to_string_lossy().trim().is_empty()) {
        return Ok(Location { path: checked_path(path.into())?, source: "environment", migration_available: false });
    }
    let config = locator()?;
    let config_io = win_io_path(&config);
    match fs::symlink_metadata(&config_io) {
        Ok(info) if !info.is_file() || crate::process::is_link_metadata(&config_io, &info) || info.len() > 4096 => {
            return Err("织形数据目录指向文件无效".into());
        }
        Ok(_) => {
            let raw = fs::read_to_string(&config_io).map_err(|_| "无法读取织形的数据目录设置")?;
            let trimmed = raw.trim_start_matches('\u{feff}').trim();
            if trimmed.contains(['\r', '\n', '\0']) || trimmed.is_empty() {
                return Err("织形数据目录指向文件格式无效".into());
            }
            let path = checked_path(PathBuf::from(trimmed))?;
            if !win_io_path(&path).is_dir() {
                return Err(format!("已设置的数据目录不可用。请重新连接磁盘或还原原路径：{}", path.display()));
            }
            return Ok(Location { path,
                                 source: "configured", migration_available: true });
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err("无法检查织形的数据目录设置".into()),
    }
    Ok(Location { path: local_app_data()?.join("Formloom"), source: "default", migration_available: true })
}

/// Reset an offline or invalid `data-root.txt` pointer back to the default data directory.
/// Refuses to act while the configured data directory is healthy or overridden by FORMLOOM_DATA_ROOT,
/// and never touches any directory or user files on the original disk.
pub fn reset_to_default() -> Result<PathBuf, String> {
    if std::env::var_os("FORMLOOM_DATA_ROOT").is_some_and(|p| !p.to_string_lossy().trim().is_empty()) {
        return Err("当前会话由 FORMLOOM_DATA_ROOT 环境变量指定数据目录，无法在此重置。".into());
    }
    let local = checked_path(local_app_data()?)?;
    let host = local.join("FormloomHost");
    let default = local.join("Formloom");
    let unsafe_path = "无法检查织形的数据目录设置，请手动检查配置路径是否有链接或重定向。";
    // Allow OS-redirected user profile ancestors (e.g. Users / AppData junctions),
    // but strictly require FormloomHost and data-root.txt themselves to be plain entries.
    let local_io = win_io_path(&local);
    let canonical_local = fs::canonicalize(&local_io).map_err(|_| unsafe_path)?;
    if !canonical_local.is_dir() {
        return Err(unsafe_path.into());
    }
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ, FILE_SHARE_WRITE,
    };
    let host_io = win_io_path(&host);
    let host_meta = match fs::symlink_metadata(&host_io) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(default),
        other => other.map_err(|_| unsafe_path)?,
    };
    if !host_meta.is_dir() || crate::process::is_link_metadata(&host_io, &host_meta) {
        return Err(unsafe_path.into());
    }
    let _host_guard = fs::OpenOptions::new().access_mode(0)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(&host_io).map_err(|_| unsafe_path)?;
    let handle_meta = _host_guard.metadata().map_err(|_| unsafe_path)?;
    if !handle_meta.is_dir() || crate::process::is_link_handle(&_host_guard, &handle_meta) {
        return Err(unsafe_path.into());
    }
    let canonical_host = fs::canonicalize(&host_io).map_err(|_| unsafe_path)?;
    if canonical_host != canonical_local.join("FormloomHost") {
        return Err(unsafe_path.into());
    }
    let config = host.join("data-root.txt");
    let config_io = win_io_path(&config);
    let meta = match fs::symlink_metadata(&config_io) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(default),
        other => other.map_err(|_| unsafe_path)?,
    };
    if !meta.is_file() || crate::process::is_link_metadata(&config_io, &meta)
        || fs::canonicalize(&config_io).map_err(|_| unsafe_path)? != canonical_host.join("data-root.txt")
    {
        return Err(unsafe_path.into());
    }
    if location().is_ok() {
        return Err("当前数据目录正常可用，如需更换请在设置中使用迁移功能。".into());
    }
    fs::remove_file(&config_io).map_err(|_| "无法清除失效的数据目录配置，请检查权限或安全软件拦截。")?;
    Ok(default)
}

// The mode belongs to the effective data directory and is independent of model
// verification. Read a small local marker before React chooses its first page.
pub fn startup_install_mode() -> &'static str {
    let Ok(data) = location() else { return "full" };
    let path = win_io_path(&data.path.join("install-mode.txt"));
    let Ok(info) = fs::symlink_metadata(&path) else { return "full" };
    if !info.is_file() || crate::process::is_link_metadata(&path, &info) || info.len() > 32 {
        return "full";
    }
    use std::io::Read;
    let mut value = String::new();
    if fs::File::open(path).and_then(|file| file.take(33).read_to_string(&mut value)).is_ok() {
        match value.trim_start_matches('\u{feff}').trim() {
            "minimal" => "minimal",
            "handdraw" => "handdraw",
            _ => "full",
        }
    } else {
        "full"
    }
}

fn helper_command() -> Result<(PathBuf, PathBuf, PathBuf), String> {
    let service = crate::process::service_directory().map_err(|e| e.to_string())?;
    let bundled = service.join("deps/python/python.exe");
    let helper = service.join("unified/service/data_migration.py");
    if bundled.is_file() && helper.is_file() {
        return Ok((bundled, helper, service));
    }
    let engine = service.parent().ok_or("找不到本机 Python 环境")?;
    let config = fs::read(engine.join("engine.json")).map_err(|_| "本机服务缺少迁移运行环境")?;
    let manifest: serde_json::Value = serde_json::from_slice(&config).map_err(|_| "本机 Python 配置无效")?;
    let interpreter = manifest["python"].as_str().ok_or("本机 Python 配置无效")?;
    let bundled = engine.join(interpreter);
    let helper = service.join("data_migration.py");
    if !bundled.is_file() || !helper.is_file() {
        return Err("本机服务缺少数据迁移组件".into());
    }
    Ok((bundled, helper, service))
}

pub fn run(action: &str, source: &Path, target: &Path) -> Result<serde_json::Value, String> {
    let (python, helper, service) = helper_command()?;
    let installation = service.parent().ok_or("找不到软件安装目录")?;
    let output = Command::new(python)
        .args(["-I", "-B", "-X", "utf8"]).arg(helper).arg(action)
        .arg(source).arg(target).arg(locator()?).arg(installation)
        .current_dir(&service).creation_flags(CREATE_NO_WINDOW)
        .output().map_err(|_| "无法启动数据迁移进程".to_string())?;
    if !output.status.success() {
        let reason = String::from_utf8_lossy(&output.stderr);
        let message = reason.lines().next().unwrap_or("原因未知");
        return Err(format!("迁移未完成。{message}"));
    }
    if action == "preflight" {
        return Ok(serde_json::Value::Null);
    }
    serde_json::from_slice(&output.stdout).map_err(|_| "无法读取迁移回执".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disk_free_bytes_resolves_nonexistent_child() {
        let temp = tempfile::tempdir().unwrap();
        let nested = temp.path().join("does-not-exist").join("deep");
        let free = disk_free_bytes(&nested);
        assert!(free.is_some_and(|n| n > 0), "expected positive free bytes on temp drive, got {free:?}");
    }

    #[test]
    fn reset_rejects_redirects() {
        let temp = tempfile::tempdir().unwrap();
        let base = temp.path();
        let target = base.join("outside");
        let host = base.join("FormloomHost");
        fs::create_dir(&target).unwrap();
        let original = target.join("data-root.txt");
        fs::write(&original, b"invalid").unwrap();
        let check = || {
            assert!(Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "data_location::tests::data_location_priority_isolated"])
                .env_remove("FORMLOOM_DATA_ROOT").env("LOCALAPPDATA", base)
                .env("FORMLOOM_DATA_ROOT_TEST_CASE", "unsafe").status().unwrap().success());
            assert_eq!(fs::read(&original).unwrap(), b"invalid");
        };
        assert!(Command::new("cmd.exe").args(["/d", "/c", "mklink", "/J"])
            .arg(&host).arg(&target).creation_flags(CREATE_NO_WINDOW).status().unwrap().success());
        check();
        fs::remove_dir(&host).unwrap();
        fs::create_dir(&host).unwrap();
        let pointer = host.join("data-root.txt");
        fs::create_dir(&pointer).unwrap();
        check();
        fs::remove_dir(&pointer).unwrap();
        if std::os::windows::fs::symlink_file(&original, &pointer).is_ok() {
            check();
            assert!(pointer.is_symlink());
        }
    }

    #[test]
    fn data_location_priority_isolated() {
        let case = std::env::var("FORMLOOM_DATA_ROOT_TEST_CASE").ok();
        if let Some(case) = case {
            let base = PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap());
            let result = location();
            match case.as_str() {
                "unsafe" => assert!(reset_to_default().is_err()),
                "default" => assert_eq!(result.unwrap().path, base.join("Formloom")),
                "env" => {
                    assert!(reset_to_default().is_err());
                    let loc = result.unwrap();
                    assert_eq!(loc.path, base.join("environment"));
                    assert_eq!(loc.source, "environment");
                    assert!(!loc.migration_available);
                }
                "configured" => {
                    let loc = result.unwrap();
                    assert_eq!(loc.path, base.join("moved directory"));
                    assert_eq!(loc.source, "configured");
                }
                "offline" => {
                    assert!(result.err().unwrap().contains("不可用"));
                    assert!(!base.join("moved directory").exists());
                }
                "reset_refused_healthy" => {
                    assert!(result.is_ok());
                    let err = reset_to_default().unwrap_err();
                    assert!(err.contains("正常可用"));
                    assert!(base.join("FormloomHost/data-root.txt").is_file());
                }
                "reset_offline_recovers" => {
                    assert!(result.is_err());
                    let restored = reset_to_default().unwrap();
                    assert_eq!(restored, base.join("Formloom"));
                    assert!(!base.join("FormloomHost/data-root.txt").exists());
                    let after = location().unwrap();
                    assert_eq!(after.source, "default");
                    assert_eq!(after.path, base.join("Formloom"));
                }
                _ => panic!("unknown case"),
            }
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let base = temp.path();
        let mut child = Command::new(std::env::current_exe().unwrap());
        child.args(["--exact", "data_location::tests::data_location_priority_isolated", "--nocapture"])
            .env_remove("FORMLOOM_DATA_ROOT").env("LOCALAPPDATA", base)
            .env("FORMLOOM_DATA_ROOT_TEST_CASE", "default");
        assert!(child.status().unwrap().success());
        let configured = base.join("moved directory");
        fs::create_dir(&configured).unwrap();
        fs::create_dir(base.join("FormloomHost")).unwrap();
        fs::write(base.join("FormloomHost/data-root.txt"), format!("{}\n", configured.display())).unwrap();
        child.env("FORMLOOM_DATA_ROOT_TEST_CASE", "configured").env("FORMLOOM_DATA_ROOT", "  ");
        assert!(child.status().unwrap().success());
        child.env("FORMLOOM_DATA_ROOT_TEST_CASE", "reset_refused_healthy").env_remove("FORMLOOM_DATA_ROOT");
        assert!(child.status().unwrap().success());
        child.env("FORMLOOM_DATA_ROOT_TEST_CASE", "env").env("FORMLOOM_DATA_ROOT", base.join("environment"));
        assert!(child.status().unwrap().success());
        fs::remove_dir(configured).unwrap();
        child.env("FORMLOOM_DATA_ROOT_TEST_CASE", "offline").env_remove("FORMLOOM_DATA_ROOT");
        assert!(child.status().unwrap().success());
        child.env("FORMLOOM_DATA_ROOT_TEST_CASE", "reset_offline_recovers").env_remove("FORMLOOM_DATA_ROOT");
        assert!(child.status().unwrap().success());
    }
}
