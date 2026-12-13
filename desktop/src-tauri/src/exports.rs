use crate::bridge::MAX_PAYLOAD;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, Metadata, OpenOptions},
    io::{Cursor, Read, Write},
    os::windows::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
};
use zip::{write::SimpleFileOptions, ZipWriter};

const REPARSE_POINT: u32 = 0x400;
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

fn checked(metadata: Metadata, directory: bool) -> Result<Metadata, String> {
    if metadata.file_attributes() & REPARSE_POINT != 0
        || (directory && !metadata.is_dir()) || (!directory && !metadata.is_file())
    {
        return Err("导出包含非普通文件或链接".into());
    }
    Ok(metadata)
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
        checked(metadata, index + 1 != parts.len())?;
    }
    Ok(path)
}

fn bounded_file(base: &Path, name: &str, limit: usize) -> Result<Vec<u8>, String> {
    let path = within(base, &name.split('/').collect::<Vec<_>>())?;
    let file: File = OpenOptions::new().read(true).custom_flags(OPEN_REPARSE_POINT)
        .open(path).map_err(|_| "无法读取导出文件")?;
    let size = checked(file.metadata().map_err(|_| "无法读取导出文件信息")?, false)?.len();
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
            checked(fs::symlink_metadata(&base).map_err(|_| "工程导出目录不存在")?, true)?;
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
