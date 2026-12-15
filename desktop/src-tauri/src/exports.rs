use crate::bridge::MAX_PAYLOAD;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, Metadata, OpenOptions},
    io::{Cursor, Read, Write},
    os::windows::fs::OpenOptionsExt,
    path::{Path, PathBuf},
};
use zip::{write::SimpleFileOptions, ZipWriter};

const OPEN_REPARSE_POINT: u32 = 0x0020_0000;
const MAX_MANIFEST: usize = 8 * 1024 * 1024;

#[derive(Clone)]
pub struct ExportGrant {
    data: PathBuf,
    folder: PathBuf,
    manifest_name: &'static str,
    manifest: Value,
}

fn ascii_hex(value: &str, len: usize) -> bool {
    value.len() == len && value.bytes().all(|b| b.is_ascii_hexdigit())
}

fn checked(path: &Path, metadata: Metadata, directory: bool) -> Result<Metadata, String> {
    if crate::process::is_link_metadata(path, &metadata)
        || (directory && !metadata.is_dir()) || (!directory && !metadata.is_file())
    {
        return Err("导出包含非普通文件或链接".into());
    }
    Ok(metadata)
}

fn checked_handle(file: &File, metadata: &Metadata, directory: bool) -> Result<(), String> {
    if crate::process::is_link_handle(file, metadata)
        || (directory && !metadata.is_dir()) || (!directory && !metadata.is_file())
    {
        return Err("导出包含非普通文件或链接".into());
    }
    Ok(())
}

fn within(base: &Path, parts: &[&str]) -> Result<PathBuf, String> {
    let mut path = base.to_owned();
    for (index, part) in parts.iter().enumerate() {
        if part.is_empty() || *part == "." || *part == ".." || part.ends_with('.')
            || !part.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
        {
            return Err("导出成员路径无效".into());
        }
        path.push(part);
        let metadata = fs::symlink_metadata(&path).map_err(|_| "导出文件不存在")?;
        checked(&path, metadata, index + 1 != parts.len())?;
    }
    Ok(path)
}

// Compare the opened object itself, including when a filter hydrates the file.
fn verify_source(base: &Path, file: &File, probe: Option<&File>) -> Result<(), String> {
    use std::os::windows::{ffi::OsStringExt, io::AsRawHandle};
    use std::ffi::{c_void, OsString};
    #[repr(C)]
    #[derive(Default, PartialEq)]
    struct FileIdInfo { volume: u64, id: [u8; 16] }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetFileInformationByHandleEx(h: *mut c_void, class: i32, buf: *mut c_void, size: u32) -> i32;
        fn GetFinalPathNameByHandleW(h: *mut c_void, buf: *mut u16, len: u32, flags: u32) -> u32;
    }
    fn identity(f: &File) -> Result<FileIdInfo, String> {
        let mut info = FileIdInfo::default();
        let ok = unsafe { GetFileInformationByHandleEx(f.as_raw_handle(), 18,
            std::ptr::addr_of_mut!(info).cast(), std::mem::size_of::<FileIdInfo>() as u32) };
        if ok == 0 { return Err("无法验证导出文件身份".into()); }
        Ok(info)
    }
    if let Some(first) = probe {
        if identity(first)? != identity(file)? { return Err("导出文件已变化，请重试".into()); }
    }
    let mut path = vec![0u16; 512];
    loop {
        let len = unsafe { GetFinalPathNameByHandleW(file.as_raw_handle(), path.as_mut_ptr(), path.len() as u32, 0) } as usize;
        if len == 0 || len > 32768 { return Err("无法验证导出文件路径".into()); }
        if len < path.len() {
            let actual = PathBuf::from(OsString::from_wide(&path[..len]));
            if !actual.starts_with(base) { return Err("文件不在导出目录内".into()); }
            return Ok(());
        }
        path.resize(len + 1, 0);
    }
}

fn bounded_file(base: &Path, name: &str, limit: usize) -> Result<Vec<u8>, String> {
    let root = base.canonicalize().map_err(|_| "无法验证导出目录")?;
    let path = within(base, &name.split('/').collect::<Vec<_>>())?;
    let probe: File = OpenOptions::new().read(true).custom_flags(OPEN_REPARSE_POINT)
        .open(&path).map_err(|_| "无法读取导出文件")?;
    let probe_meta = probe.metadata().map_err(|_| "无法读取导出文件信息")?;
    checked_handle(&probe, &probe_meta, false)?;
    // Allowed non-link reparse points (OneDrive Cloud Files, NTFS CompactOS/WOF)
    // must be opened without FILE_FLAG_OPEN_REPARSE_POINT so filesystem filters
    // hydrate or decompress content transparently.
    let (file, size) = if crate::process::has_reparse_point(&probe_meta) {
        let file = OpenOptions::new().read(true).open(&path).map_err(|_| "无法读取导出文件")?;
        verify_source(&root, &file, Some(&probe))?;
        let meta = file.metadata().map_err(|_| "无法读取导出文件信息")?;
        checked_handle(&file, &meta, false)?;
        let link_meta = fs::symlink_metadata(&path).map_err(|_| "无法读取导出文件信息")?;
        checked(&path, link_meta, false)?;
        (file, meta.len())
    } else {
        verify_source(&root, &probe, None)?;
        let len = probe_meta.len();
        (probe, len)
    };
    if size > limit as u64 { return Err("导出超过桌面传输上限".into()); }
    let mut bytes = Vec::new();
    file.take(limit as u64 + 1).read_to_end(&mut bytes).map_err(|_| "无法读取导出文件")?;
    if bytes.len() > limit { return Err("导出超过桌面传输上限".into()); }
    Ok(bytes)
}

impl ExportGrant {
    pub fn from_response(data: &Path, method: &str, route: &str, body: &Value) -> Result<Option<(String, Self)>, String> {
        let route = route.split('?').next().unwrap_or("");
        let parts: Vec<_> = route.split('/').collect();
        let (project, side, manifest_name, history_id) = match (method, parts.as_slice()) {
            ("POST", ["", "projects", project, "export"]) => (*project, None, "project-placement.json", None),
            ("POST", ["", "projects", project, "faces", side, "export"]) =>
                (*project, Some(*side), "placement.json", None),
            ("GET", ["", "projects", project, "exports", id]) => {
                let side = body.get("face").and_then(Value::as_str);
                let file = if side.is_some() { "placement.json" } else { "project-placement.json" };
                (*project, side, file, Some(*id))
            }
            _ => return Ok(None),
        };
        let folder = body.get("folder").and_then(Value::as_str).ok_or("工程导出缺少目录")?;
        if body.get("manifest").and_then(Value::as_str) != Some(manifest_name)
            || body.get("project").and_then(Value::as_str) != Some(project)
            || !ascii_hex(project, 32)
            || side.is_some_and(|s| !matches!(s, "left" | "right" | "top_rear" | "front" | "rear"))
            || side.is_some_and(|label| body.get("face").and_then(Value::as_str) != Some(label))
        {
            return Err("工程导出清单身份无效".into());
        }
        let folder = PathBuf::from(folder);
        let export_id = folder.file_name().and_then(|t| t.to_str()).ok_or("工程导出目录无效")?;
        if !ascii_hex(export_id, 64) || history_id.is_some_and(|id| id != export_id) {
            return Err("工程导出目录编号无效".into());
        }
        let folder_expected = if let Some(side) = side {
            data.join("face-exports").join(project).join(side).join(export_id)
        } else {
            data.join("project-exports").join(project).join(export_id)
        };
        if folder != folder_expected && fs::canonicalize(&folder).ok() != fs::canonicalize(&folder_expected).ok() {
            return Err("工程导出目录超出本机会话".into());
        }
        let data = fs::canonicalize(data).map_err(|_| "无法核对工程数据目录")?;
        let relative = if let Some(side) = side {
            PathBuf::from("face-exports").join(project).join(side).join(export_id)
        } else {
            PathBuf::from("project-exports").join(project).join(export_id)
        };
        let mut manifest = body.clone();
        let obj = manifest.as_object_mut().ok_or("工程导出清单缺失")?;
        obj.remove("folder");
        obj.remove("manifest");
        Ok(Some((folder.to_string_lossy().into_owned(), Self { data, folder: relative, manifest_name, manifest })))
    }

    fn checked_manifest(&self) -> Result<(PathBuf, Vec<u8>), String> {
        let mut base = self.data.clone();
        for relative in self.folder.components() {
            base.push(relative);
            checked(&base, fs::symlink_metadata(&base).map_err(|_| "工程导出目录不存在")?, true)?;
        }
        let manifest_bytes = bounded_file(&base, self.manifest_name, MAX_MANIFEST)?;
        if serde_json::from_slice::<Value>(&manifest_bytes).map_err(|_| "工程导出清单损坏")? != self.manifest {
            return Err("工程导出清单在发布后发生变化".into());
        }
        Ok((base, manifest_bytes))
    }

    pub fn open_folder(&self, folder: &str) -> Result<(), String> {
        let (verified, _) = self.checked_manifest()?;
        let target = Path::new(folder);
        if fs::canonicalize(target).map_err(|_| "导出目录不存在")? != verified {
            return Err("导出目录与已核验位置不一致".into());
        }
        open_directory(target)
    }

    pub fn zip(self) -> Result<Vec<u8>, String> {
        let (base, manifest_bytes) = self.checked_manifest()?;
        let pinned = self.manifest.get("files").and_then(Value::as_object).ok_or("工程导出缺少成员索引")?;
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        zip.start_file(self.manifest_name, options).map_err(|_| "无法写入工程 ZIP")?;
        zip.write_all(&manifest_bytes).map_err(|_| "无法写入工程 ZIP")?;
        let mut remaining = MAX_PAYLOAD - manifest_bytes.len();
        for (name, pin) in pinned {
            let length = pin.get("bytes").and_then(Value::as_u64).ok_or("导出文件大小缺失")?;
            let hash = pin.get("sha256").and_then(Value::as_str).ok_or("导出文件校验值缺失")?;
            if length > remaining as u64 || name == self.manifest_name { return Err("工程导出成员无效或过大".into()); }
            let bytes = bounded_file(&base, name, length as usize)?;
            if bytes.len() != length as usize || format!("{:x}", Sha256::digest(&bytes)) != hash {
                return Err("导出文件与发布清单不符".into());
            }
            remaining -= bytes.len();
            zip.start_file(name, options).map_err(|_| "无法写入工程 ZIP")?;
            zip.write_all(&bytes).map_err(|_| "无法写入工程 ZIP")?;
        }
        let bytes = zip.finish().map_err(|_| "无法完成工程 ZIP")?.into_inner();
        if bytes.len() > MAX_PAYLOAD { return Err("工程 ZIP 过大".into()); }
        Ok(bytes)
    }
}

pub(crate) fn open_directory(target: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use std::ptr::null;
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};

    let path: Vec<u16> = target.as_os_str().encode_wide().chain(Some(0)).collect();
    let result = unsafe {
        ShellExecuteW(std::ptr::null_mut(), windows_sys::w!("open"), path.as_ptr(), null(), null(), SW_SHOWNORMAL)
    };
    if result as isize <= 32 { return Err("无法在资源管理器打开目录".into()); }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn export_checks_identity_and_handle_location() {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().canonicalize().unwrap();
        let one = tempfile::NamedTempFile::new_in(&base).unwrap();
        let two = tempfile::NamedTempFile::new_in(&base).unwrap();
        let reopened = File::open(one.path()).unwrap();
        assert!(verify_source(&base, &reopened, Some(one.as_file())).is_ok());
        assert!(verify_source(&base, &reopened, Some(two.as_file())).is_err());
        assert!(verify_source(&base.join("child"), &reopened, None).is_err());
    }

    #[test]
    fn bounded_file_reads_plain_and_compactos_files_but_rejects_junctions() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let payload = "formloom export verification payload ".repeat(512);
        let plain = root.join("placement.json");
        fs::write(&plain, &payload).unwrap();
        assert_eq!(bounded_file(root, "placement.json", payload.len() + 64).unwrap(), payload.as_bytes());

        #[cfg(windows)]
        {
            // Verify WOF CompactOS reparse point file reads full content instead of 0 bytes.
            let compact = std::process::Command::new("compact.exe")
                .args(["/C", "/EXE:XPRESS4K"])
                .arg(&plain)
                .output();
            if let Ok(out) = compact {
                if out.status.success() {
                    let bytes = bounded_file(root, "placement.json", payload.len() + 64).unwrap();
                    assert_eq!(bytes, payload.as_bytes());
                }
            }

            // Verify NTFS directory junction inside export tree is rejected.
            let real_dir = root.join("real");
            fs::create_dir(&real_dir).unwrap();
            fs::write(real_dir.join("layer.png"), b"png").unwrap();
            let linked = root.join("linked");
            let mklink = std::process::Command::new("cmd.exe")
                .args(["/C", "mklink", "/J"])
                .arg(&linked)
                .arg(&real_dir)
                .output();
            if let Ok(out) = mklink {
                if out.status.success() {
                    assert!(bounded_file(root, "linked/layer.png", 1024).is_err());
                }
            }
        }
    }
}
