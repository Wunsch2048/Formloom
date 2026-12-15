use serde::Serialize;
use std::{fs, path::{Path, PathBuf}, process::Command};
use std::os::windows::process::CommandExt;
use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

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

pub fn location() -> Result<Location, String> {
    if let Some(path) = std::env::var_os("FORMLOOM_DATA_ROOT").filter(|p| !p.to_string_lossy().trim().is_empty()) {
        return Ok(Location { path: checked_path(path.into())?, source: "environment", migration_available: false });
    }
    let config = locator()?;
    match fs::symlink_metadata(&config) {
        Ok(info) if !info.is_file() || crate::process::is_link_metadata(&config, &info) || info.len() > 4096 => {
            return Err("织形数据目录指向文件无效".into());
        }
        Ok(_) => {
            let raw = fs::read_to_string(&config).map_err(|_| "无法读取织形的数据目录设置")?;
            if raw.trim().contains(['\r', '\n', '\0']) || raw.trim().is_empty() {
                return Err("织形数据目录指向文件格式无效".into());
            }
            let path = checked_path(PathBuf::from(raw.trim()))?;
            if !path.is_dir() {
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

// The mode belongs to the effective data directory and is independent of model
// verification. Read a small local marker before React chooses its first page.
pub fn startup_install_mode() -> &'static str {
    let Ok(data) = location() else { return "full" };
    let path = data.path.join("install-mode.txt");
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
    fn data_location_priority_isolated() {
        let case = std::env::var("FORMLOOM_DATA_ROOT_TEST_CASE").ok();
        if let Some(case) = case {
            let base = PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap());
            let result = location();
            match case.as_str() {
                "default" => assert_eq!(result.unwrap().path, base.join("Formloom")),
                "env" => {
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
        child.env("FORMLOOM_DATA_ROOT_TEST_CASE", "env").env("FORMLOOM_DATA_ROOT", base.join("environment"));
        assert!(child.status().unwrap().success());
        fs::remove_dir(configured).unwrap();
        child.env("FORMLOOM_DATA_ROOT_TEST_CASE", "offline").env_remove("FORMLOOM_DATA_ROOT");
        assert!(child.status().unwrap().success());
    }
}
