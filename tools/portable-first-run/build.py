"""Build a local first-run preview from a sealed application and its published modules."""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath, PureWindowsPath
import re
import shutil
import subprocess
import sys
import tempfile
from urllib import request
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo
import zlib

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from modular_release import classify_relpath, require_model_metadata
from check_release_version import check_executable, check_source
from release_identity import from_app, name_for
from release_inventory import (HELPER, SERVICE_CATALOG, UNIFIED_CATALOG,
                               add_nested_catalogs, inventory_bytes, require_helper_pin, seal_app, verify_core)

REPO = "Wunsch2048/Formloom"
CHANNEL = f"https://raw.githubusercontent.com/{REPO}/main/manifest.json"
REMOTE_MODULES = ("runtime-base", "ai-models", "prereq-webview2")
ASSEMBLIES = ("System", "System.Core", "System.Windows.Forms", "System.Drawing",
              "System.Web.Extensions", "System.IO.Compression", "System.IO.Compression.FileSystem",
              "System.Net.Http")


def write_json(path, data):
    path.write_bytes((json.dumps(data, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))


def sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def portable_name(name):
    rel = PurePosixPath(name)
    if (not name or "\\" in name or ":" in name or rel.is_absolute() or ".." in rel.parts
            or PureWindowsPath(name).drive or name != rel.as_posix()):
        raise ValueError(f"Invalid portable path: {name!r}")
    return name


def is_cache(name):
    path = PurePosixPath(name)
    return "__pycache__" in path.parts or path.suffix.lower() in {".pyc", ".pyo"}


def file_record(rel, source):
    return {"path": rel, "bytes": source.stat().st_size, "sha256": sha(source)}


class ZipDirectory(io.RawIOBase):
    """Fetch just the release ZIP's central directory with HTTPS range requests."""

    def __init__(self, url, size):
        super().__init__()
        with request.urlopen(request.Request(url, method="HEAD"), timeout=30) as reply:
            if int(reply.headers["Content-Length"]) != size:
                raise ValueError("Release asset length differs from the channel")
            self.url = reply.geturl()
        self.size = size
        self.pos = 0

    def tell(self):
        return self.pos

    def seek(self, offset, whence=0):
        self.pos = (0, self.pos, self.size)[whence] + offset
        return self.pos

    def read(self, length=-1):
        length = self.size - self.pos if length < 0 else min(length, self.size - self.pos)
        if length <= 0:
            return b""
        query = request.Request(self.url, headers={"Range": f"bytes={self.pos}-{self.pos+length-1}"})
        with request.urlopen(query, timeout=45) as reply:
            if reply.status != 206 or int(reply.headers["Content-Length"]) != length:
                raise RuntimeError("The release host did not honor the ZIP directory range")
            data = reply.read(length)
        if len(data) != length:
            raise RuntimeError("Incomplete release ZIP directory")
        self.pos += length
        return data


def read_channel(source):
    if source == CHANNEL:
        with request.urlopen(source, timeout=20) as reply:
            manifest = json.load(reply)
    else:
        manifest = json.loads(Path(source).read_bytes())
    if manifest.get("schema_version") != 1 or manifest.get("repo") != REPO:
        raise ValueError("Unknown Formloom release channel")
    for mod in REMOTE_MODULES:
        entry = manifest["modules"][mod]
        url = f"https://github.com/{REPO}/releases/download/{entry['release_tag']}/{entry['asset_name']}"
        if (entry["id"] != mod or entry["download_url"] != url
                or PurePosixPath(portable_name(entry["asset_name"])).name != entry["asset_name"]
                or not re.fullmatch(r"[a-zA-Z0-9._-]+", entry["release_tag"])
                or not re.fullmatch(r"[0-9a-f]{64}", entry["sha256"])
                or entry["size_bytes"] <= 0):
            raise ValueError(f"Invalid release entry: {mod}")
    return manifest


def sealed_files(app, host, overlay, catalog_staging=None):
    require_model_metadata(app)
    paths = seal_app(app, verify=True)
    require_helper_pin(host, paths[HELPER][1])
    paths["Formloom.exe"] = host, file_record("Formloom.exe", host)
    if overlay:
        if catalog_staging is None:
            raise ValueError("An overlay requires a staging location for its inventories")
        mods = json.loads((overlay / "OVERLAY.json").read_bytes())["changed_modules"]
        for name in mods:
            if not re.fullmatch(r"[a-zA-Z0-9_]+\.py", name):
                raise ValueError(f"Unexpected overlay type: {name}")
            rel = f"service/unified/service/{name}"
            source = (overlay / "bench" / rel).resolve(strict=True)
            paths[rel] = source, file_record(rel, source)
        paths.pop(SERVICE_CATALOG)
        paths.pop(UNIFIED_CATALOG)
        add_nested_catalogs(paths, catalog_staging)
    return paths


def runtime_overrides(modules, files, local_archives):
    """Keep approved newer files in the local core, without repackaging public modules."""
    prereq = modules["prereq-webview2"]
    webview = files[portable_name(prereq["target_path"])][1]
    if (prereq.get("archive_type") != "file" or webview["sha256"] != prereq["sha256"]
            or webview["bytes"] != prereq["size_bytes"]):
        raise ValueError("The optional WebView2 installer differs from its published release")
    overrides = []
    for mod in ("runtime-base", "ai-models"):
        info = modules[mod]
        if mod == "ai-models":
            embedded = json.loads((HERE / "ai-models.json").read_bytes())
            if any(embedded[k] != info[k] for k in embedded if k != "members"):
                raise ValueError("Released ai-models metadata differs from the on-demand installer")
        if local_archives:
            source = local_archives / info["asset_name"]
            if sha(source) != info["sha256"]:
                raise ValueError(f"Local archive digest differs from the release: {mod}")
        else:
            source = ZipDirectory(info["download_url"], info["size_bytes"])
        with ZipFile(source) as zf:
            published = {portable_name(item.filename): item for item in zf.infolist()
                         if not item.is_dir() and not is_cache(item.filename)}
            wanted = {name for name in files if classify_relpath(name) == mod}
            if mod == "ai-models" and (set(published) != wanted or
                    {name.rsplit("/", 1)[-1] for name in wanted} != set(embedded["members"])):
                raise ValueError("The official AI model archive, file catalog and on-demand installer disagree")
            if set(published) - wanted:
                raise ValueError(f"{mod}: published archive contains unexpected files")
            for name in sorted(wanted):
                path, record = files[name]
                previous = published.get(name)
                if previous is None or previous.file_size != record["bytes"]:
                    overrides.append(name)
                else:
                    # The installer also verifies the complete ZIP SHA and each extracted SHA.
                    with path.open("rb") as fp:
                        crc = 0
                        for block in iter(lambda: fp.read(1024*1024), b""):
                            crc = zlib.crc32(block, crc)
                    if crc != previous.CRC:
                        overrides.append(name)
    if any(classify_relpath(name) == "ai-models" for name in overrides):
        raise ValueError("AI weights must come from the official model module, not core overrides")
    return sorted(overrides)


def compile_setup(dest):
    framework = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    icon = HERE.parents[1] / "desktop/src-tauri/icons/icon.ico"
    command = [str(framework), "/nologo", "/target:winexe", "/platform:x64", "/optimize+",
               "/codepage:65001", f"/win32icon:{icon}", f"/out:{dest}"]
    command += [f"/r:{name}.dll" for name in ASSEMBLIES]
    command += [str(HERE / name) for name in ("Program.cs", "Wizard.cs", "EngineProbe.cs", "Installer.cs")]
    subprocess.run(command, check=True)


def write_core(folder, identity, files, overrides, catalog):
    name = f"formloom-app-core-v{name_for(identity)}.zip"
    out = folder / name
    selected = sorted(p for p in files if classify_relpath(p) == "app-core" or p in overrides)
    with ZipFile(out, "w", compression=ZIP_DEFLATED) as zf:
        for rel in selected:
            data = files[rel][0].read_bytes()
            if hashlib.sha256(data).hexdigest() != files[rel][1]["sha256"]:
                raise ValueError(f"File changed during packaging: {rel}")
            zf.writestr(ZipInfo(rel), data, compress_type=ZIP_DEFLATED, compresslevel=6)
    verify_core(out, {name: files[name][1] for name in selected})
    return dict(id="app-core", **identity, required=True, archive_type="zip", target_path=".",
                asset_name=name, size_bytes=out.stat().st_size, sha256=sha(out),
                catalog_sha256=hashlib.sha256(catalog).hexdigest(),
                unpacked_bytes=sum(files[p][1]["bytes"] for p in selected), file_count=len(selected),
                release_tag=None, download_url=None)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--app-dir", required=True, type=Path, help="Sealed app directory with FILES.json")
    parser.add_argument("--host-exe", required=True, type=Path, help="Actual Tauri EXE with first-run integration")
    parser.add_argument("--out-dir", required=True, type=Path, help="New, absent or empty local preview directory")
    parser.add_argument("--setup-exe", type=Path, help="Reuse prebuilt Formloom.Setup.exe instead of compiling")
    parser.add_argument("--joint-overlay", type=Path, help="Optional specific accepted backend overlay with OVERLAY.json")
    parser.add_argument("--manifest", default=CHANNEL, help="Official channel or local copy of its json")
    parser.add_argument("--archives", type=Path, help="Local copies of published ZIPs; otherwise fetch only ZIP directories")
    parser.add_argument("--version", help="Defaults to the checked desktop software version")
    parser.add_argument("--vulkan-h2", type=Path, default=os.environ.get("FORMLOOM_VULKAN_H2_APP"),
                        help="Frozen H2 app directory for the dual-engine first-run installer")
    parser.add_argument("--vulkan-runtime", type=Path, help="Local pinned H2 ZIP (default: --archives/formloom-runtime-vulkan-h2.zip)")
    args = parser.parse_args()
    args.version = check_source(args.version)
    dest = args.out_dir.resolve()
    app = args.app_dir.resolve(strict=True)
    identity = from_app(app)
    if args.vulkan_runtime and not args.vulkan_h2:
        parser.error("--vulkan-runtime needs --vulkan-h2")
    if args.vulkan_h2:
        if args.setup_exe:
            parser.error("Build dual-engine setup from source so the engine selector is present")
        if not args.vulkan_runtime and not args.archives:
            parser.error("Verify the H2 ZIP with --vulkan-runtime or --archives")
        if not args.vulkan_runtime:
            vk_meta = json.loads((HERE / "runtime-vulkan.json").read_bytes())
            args.vulkan_runtime = args.archives / vk_meta["asset_name"]
    if identity["version"] != args.version:
        parser.error("Staged software identity differs from the build version")
    if dest.is_relative_to(app) or app.is_relative_to(dest):
        parser.error("Use an isolated output directory outside the input app")
    if dest.exists() and (not dest.is_dir() or any(dest.iterdir())):
        parser.error("Use a new or empty preview directory")
    host = args.host_exe.resolve(strict=True)
    check_executable(host, args.version)
    manifest = read_channel(args.manifest)
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent, prefix="formloom-preview-build-") as tmp:
        files = sealed_files(app, host, args.joint_overlay, Path(tmp) / "catalogs")
        overrides = runtime_overrides(manifest["modules"], files, args.archives)
        image = Path(tmp) / "preview"
        starter = image / "starter"
        starter.mkdir(parents=True)
        setup = starter / "Formloom.Setup.exe"
        if args.setup_exe:
            shutil.copyfile(args.setup_exe, setup)
        else:
            compile_setup(setup)
        shutil.copyfile(host, image / "Formloom.exe")
        shutil.copyfile(app / "THIRD-PARTY-NOTICES.txt", image / "THIRD-PARTY-NOTICES.txt")
        manifest["core_overrides"] = overrides
        index = inventory_bytes([files[p][1] for p in sorted(files)])
        core = write_core(starter, identity, files, set(overrides), index)
        manifest["modules"]["app-core"] = core
        manifest.update(identity)
        # The local starter only describes this build. Publication adds its
        # independently packed installer and upgrade-data descriptors later.
        for key in ("installer", "installer_alias", "standalone_upgrade", "upgrade_data", "notes", "changelog"):
            manifest.pop(key, None)
        # A previous channel's alternate catalog must never describe this build.
        manifest.pop("engine_variants", None)
        manifest.pop("engine", None)
        if args.vulkan_h2:
            from engine_bundle import add_vulkan
            add_vulkan(starter, manifest, identity, files, args.vulkan_h2, Path(tmp) / "h2",
                       args.vulkan_runtime, write_core, write_json)
        write_json(starter / "manifest.json", manifest)
        if not args.joint_overlay and sha(host) == sha(app / "Formloom.exe"):
            if index != (app / "FILES.json").read_bytes():
                raise ValueError("Starter and pre-expanded app inventories differ byte-for-byte")
        (starter / "FILES.json").write_bytes(index)
        if dest.exists():
            dest.rmdir()
        image.rename(dest)
    print(f"Preview: {dest}")
    print(f"Core bytes={core['size_bytes']}, SHA256={core['sha256']}")
    print(f"Public-module changes supplied by core: {len(overrides)}")


if __name__ == "__main__":
    main()
