//! Select files by the installed package, never by the GPU detected today.
//! A machine without a usable driver still uses the Vulkan runtime for CPU work.
use std::{fs, io::ErrorKind, path::Path};

const MISMATCH: &str = "计算引擎与安装清单不一致，请用对应版本的双引擎安装向导检查程序目录。";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Engine {
    Cuda,
    Vulkan,
}

impl Engine {
    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Cuda => "cuda",
            Self::Vulkan => "vulkan",
        }
    }

    pub(crate) fn required(self) -> &'static str {
        match self {
            Self::Cuda => include_str!("../../../tools/portable-first-run/runtime-required.txt"),
            Self::Vulkan => include_str!("../runtime-vulkan-required.txt"),
        }
    }

    pub(crate) fn archive(self) -> serde_json::Value {
        serde_json::from_str(match self {
            Self::Cuda => include_str!("../../../tools/portable-first-run/runtime-base.json"),
            Self::Vulkan => include_str!("../../../tools/portable-first-run/runtime-vulkan.json"),
        }).expect("bundled runtime metadata")
    }
}

fn optional_json(path: &Path, limit: u64) -> Result<Option<serde_json::Value>, &'static str> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Ok(m) if m.is_file() && !crate::process::is_link_metadata(path, &m) && m.len() <= limit => {
            let bytes = fs::read(path).map_err(|_| MISMATCH)?;
            serde_json::from_slice(bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&bytes))
                .map(Some).map_err(|_| MISMATCH)
        }
        _ => Err(MISMATCH),
    }
}

pub(crate) fn installed(service: &Path) -> Result<Engine, &'static str> {
    let app = service.parent().ok_or(MISMATCH)?;
    let marker = optional_json(&app.join("engine-profile.json"), 4096)?;
    let portrait = optional_json(&service.join("unified/service/portrait-runtime.json"), 1024 * 1024)?;
    let backend = match portrait.as_ref() {
        Some(value) if !value.is_object() => return Err(MISMATCH),
        Some(value) if value.get("backend").is_some() => Some(value["backend"].as_str().ok_or(MISMATCH)?),
        _ => None,
    };
    let vk_layout = service.join("unified/portrait-vulkan").is_dir()
        || service.join("unified/mark-vulkan").is_dir();
    match marker.as_ref().map(|m| m["engine"].as_str()) {
        Some(Some("vulkan")) if backend == Some("vulkan") || (portrait.is_none() && vk_layout) => Ok(Engine::Vulkan),
        // The original H2 bundle had no marker. Its two runtime slots are still explicit.
        None if backend == Some("vulkan") || (portrait.is_none() && vk_layout) => Ok(Engine::Vulkan),
        None | Some(Some("cuda")) if !vk_layout && matches!(backend, None | Some("cuda")) => Ok(Engine::Cuda),
        _ => Err(MISMATCH),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profile_is_resolved_from_installation_even_on_a_driverless_host() {
        let temp = tempfile::tempdir().unwrap();
        let app = temp.path();
        let service = app.join("service");
        let slot = service.join("unified/service/portrait-runtime.json");
        let marker = app.join("engine-profile.json");
        fs::create_dir_all(slot.parent().unwrap()).unwrap();
        fs::write(&slot, br#"{"schema":"formloom.portrait-active-slots/1"}"#).unwrap();
        assert_eq!(installed(&service), Ok(Engine::Cuda));
        fs::write(&marker, br#"{"engine":"vulkan"}"#).unwrap();
        assert!(installed(&service).is_err());
        fs::write(&slot, br#"{"backend":"vulkan"}"#).unwrap();
        assert_eq!(installed(&service), Ok(Engine::Vulkan));
        fs::write(&marker, br#"{"engine":"unknown"}"#).unwrap();
        assert!(installed(&service).is_err());
        fs::remove_file(&marker).unwrap();
        assert_eq!(installed(&service), Ok(Engine::Vulkan));
        fs::write(&slot, br#"{"backend":"other"}"#).unwrap();
        assert!(installed(&service).is_err());
    }

    #[test]
    fn vulkan_probes_do_not_pull_cuda() {
        assert!(Engine::Cuda.required().contains("/cuda/"));
        let vulkan = Engine::Vulkan.required();
        assert!(!vulkan.contains("/cuda/"));
        assert!(vulkan.contains("DirectML.dll"));
        assert!(vulkan.contains("guard.dll"));
        assert_eq!(vulkan.lines().count(), 19);
        assert_ne!(Engine::Vulkan.archive()["sha256"], Engine::Cuda.archive()["sha256"]);
    }
}
