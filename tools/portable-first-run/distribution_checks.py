"""Read back the Windows distribution. Network access is opt-in and read-only."""
from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from http.client import HTTPException
from pathlib import Path
from urllib import request
from urllib.parse import urlsplit
from zipfile import ZipFile

from build import HERE, REMOTE_MODULES, REPO, read_channel, sha
from check_release_version import check_source
from release_identity import from_manifest, identity, name_for
from release_inventory import check_member

_PORTABLE_DIR = HERE.parents[1] / "backend" / "portable"
if str(_PORTABLE_DIR) not in sys.path:
    sys.path.insert(0, str(_PORTABLE_DIR))
from source_leak_gate import assert_clean as assert_no_source_leaks, audit_zip

RELEASES = f"https://github.com/{REPO}/releases"
ALIAS = "Formloom-Windows-x64.zip"
SIGNED_FILES = ("installer", "standalone_upgrade", "upgrade_data")
MAX_PAYLOAD = 100 * 1024 * 1024  # v1.5–1.10.2 PayloadWindow limit


def release_notes(version):
    path = HERE.parents[1] / "docs" / f"release-{version}.json"
    data = json.loads(path.read_bytes())
    if not isinstance(data, dict):
        raise TypeError(f"Malformed release notes in {path}")
    notes, lines = data.get("notes"), data.get("changelog")
    if (data.get("version") != version or not isinstance(notes, str) or not notes.strip()
            or not isinstance(lines, list) or not lines
            or any(not isinstance(line, str) or not line.strip() for line in lines)):
        raise ValueError(f"Missing release notes or mismatched version in {path}")
    return {"notes": notes, "changelog": lines}


def filenames(selected):
    slug = name_for(selected)
    return {
        "installer": f"Formloom-v{slug}-Windows-x64.zip",
        "installer_alias": ALIAS,
        "standalone_upgrade": f"Formloom-Upgrade-v{slug}-Windows-x64.exe",
        "upgrade_data": f"formloom-upgrade-data-v{slug}.zip",
    }


def checksum(record):
    return f"{record['sha256']}  {record['asset_name']}\n".encode("ascii")


def member_hashes(archive):
    with ZipFile(archive) as package:
        if len(package.namelist()) != len(set(package.namelist())):
            raise ValueError(f"Duplicate package entries in {archive.name}")
        result = {}
        for name in package.namelist():
            with package.open(name) as member:
                result[name] = hashlib.file_digest(member, "sha256").hexdigest()
        return result


def embedded_hashes(executable):
    # Reflection-only inspection reads the managed resources without starting the wizard.
    shell = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    script = r"""
$ErrorActionPreference='Stop'
$assembly=[Reflection.Assembly]::ReflectionOnlyLoadFrom($env:FORMLOOM_VERIFY_UPGRADE)
$files=@{}
foreach($name in $assembly.GetManifestResourceNames()) {
    $stream=$assembly.GetManifestResourceStream($name)
    $hash=[Security.Cryptography.SHA256]::Create()
    try { $files.Add($name,[BitConverter]::ToString($hash.ComputeHash($stream)).Replace('-','').ToLowerInvariant()) }
    finally { $hash.Dispose(); $stream.Dispose() }
}
$files | ConvertTo-Json -Compress
"""
    raw = subprocess.check_output(
        [str(shell), "-NoProfile", "-NonInteractive", "-Command", script],
        env={**os.environ, "FORMLOOM_VERIFY_UPGRADE": str(executable.resolve(strict=True))}, timeout=60,
    )
    return json.loads(raw)


def verify_bundles(folder, manifest):
    selected = from_manifest(manifest)
    names = filenames(selected)
    setup = folder / names["installer"]
    payload = folder / names["upgrade_data"]
    core = manifest["modules"]["app-core"]
    variant = manifest["engine_variants"]["vulkan"]
    with ZipFile(setup) as z:
        main = json.loads(z.read("starter/manifest.json"))
        alt = json.loads(z.read("starter/vulkan/manifest.json"))
    if (from_manifest(main) != selected or from_manifest(alt) != selected or main.get("engine") != "cuda"
            or alt.get("engine") != "vulkan" or main.get("repo") != REPO or alt.get("repo") != REPO
            or any(main["modules"][key] != manifest["modules"][key] for key in REMOTE_MODULES)
            or any(alt["modules"][key] != main["modules"][key] for key in ("ai-models", "prereq-webview2"))
            or alt["modules"]["runtime-base"] != variant["runtime"]
            or main["engine_variants"]["vulkan"] != {k: variant[k] for k in ("manifest_sha256", "catalog_sha256")}
            or main["core_overrides"] != manifest["core_overrides"]):
        raise ValueError("The installer and channel describe different engines or dependencies")
    expected_core = {**main["modules"]["app-core"], **release_notes(selected["version"])}
    if selected["channel"] == "stable":
        expected_core["release_tag"] = "v" + selected["version"]
    if core != expected_core:
        raise ValueError("Channel core or release notes differ from this build")
    members = member_hashes(setup)
    vk_core = alt["modules"]["app-core"]
    legacy = ("manifest.json", "FILES.json", core["asset_name"])
    expected = {"Formloom.exe", "THIRD-PARTY-NOTICES.txt", "starter/Formloom.Setup.exe"}
    for prefix in ("starter/", "starter/vulkan/"):
        expected.update(prefix + name for name in legacy)
    if (set(members) != expected or members["starter/vulkan/manifest.json"] != variant["manifest_sha256"]
            or members["starter/vulkan/FILES.json"] != variant["catalog_sha256"]
            or vk_core["catalog_sha256"] != variant["catalog_sha256"]
            or members["starter/vulkan/" + vk_core["asset_name"]] != vk_core["sha256"]
            or members["starter/FILES.json"] != core["catalog_sha256"]
            or members["starter/" + core["asset_name"]] != core["sha256"]):
        raise ValueError("Dual installer inventory or embedded core mismatch")
    upgrade = manifest["upgrade_data"]
    if (identity(upgrade) != selected or upgrade["core_sha256"] != core["sha256"]
            or upgrade["catalog_sha256"] != core["catalog_sha256"] or upgrade["size_bytes"] > MAX_PAYLOAD):
        raise ValueError("Incompatible native upgrade data")
    with ZipFile(payload) as package:
        if package.getinfo("manifest.json").file_size > 1024**2 or package.getinfo("FILES.json").file_size > 12 * 1024**2:
            raise ValueError("Upgrade metadata exceeds the previous client's limits")
    resources = {name: members["starter/" + name] for name in legacy}
    if member_hashes(payload) != resources or embedded_hashes(folder / names["standalone_upgrade"]) != resources:
        raise ValueError("Upgrade payload and standalone upgrade must embed the same three CUDA files")
    # Mandatory source-leakage hard gate on BOTH embedded CUDA & Vulkan app-core ZIPs.
    with tempfile.TemporaryDirectory(prefix="formloom-leak-check-") as tmp_str:
        tmp = Path(tmp_str)
        with ZipFile(setup) as z:
            for tag, member in (("cuda", "starter/" + core["asset_name"]),
                                ("vulkan", "starter/vulkan/" + vk_core["asset_name"])):
                extracted = tmp / f"{tag}-{Path(member).name}"
                extracted.write_bytes(z.read(member))
                assert_no_source_leaks(audit_zip(extracted, require_app_core=True))


def verify_local(folder, manifest=None):
    if manifest is None:
        manifest = read_channel(folder / "manifest.json")
    selected = from_manifest(manifest)
    check_source(selected["version"])
    if (manifest.get("schema_version") != 1 or manifest["repo"] != REPO or manifest.get("channel") != selected["channel"]
            or manifest.get("engine") != "cuda"):
        raise ValueError("Invalid release channel")
    for key, name in filenames(selected).items():
        record = manifest[key]
        file = folder / name
        check_member(file)
        if (record["asset_name"] != name or record["size_bytes"] != file.stat().st_size
                or record["sha256"] != sha(file)):
            raise ValueError(f"Missing or modified release asset: {name}")
        if selected["channel"] == "stable":
            tag = "v" + selected["version"]
            if record["release_tag"] != tag or record["download_url"] != f"{RELEASES}/download/{tag}/{name}":
                raise ValueError(f"Release URL mismatch for {name}")
        elif any(record.get(k) for k in ("release_tag", "download_url", "release_page")):
            raise ValueError("A preview must not publish a public release link")
        if key in SIGNED_FILES:
            sidecar = folder / (name + ".sha256")
            check_member(sidecar)
            if sidecar.read_bytes() != checksum(record):
                raise ValueError(f"Incorrect checksum file for {name}")
    if manifest["installer_alias"]["sha256"] != manifest["installer"]["sha256"]:
        raise ValueError("The fixed download alias differs from the versioned Windows ZIP")
    rt = manifest["engine_variants"]["vulkan"]["runtime"]
    if rt != json.loads((HERE / "runtime-vulkan.json").read_bytes()):
        raise ValueError("Unrecognized H2 release asset")
    runtime = folder / rt["asset_name"]
    check_member(runtime)
    if runtime.stat().st_size != rt["size_bytes"] or sha(runtime) != rt["sha256"]:
        raise ValueError("Staged H2 runtime does not match its pin")
    assert_no_source_leaks(audit_zip(runtime, require_app_core=False))
    cuda_rt_name = manifest["modules"]["runtime-base"]["asset_name"]
    cuda_rt = folder / cuda_rt_name
    if cuda_rt.is_file():
        assert_no_source_leaks(audit_zip(cuda_rt, require_app_core=False))
    verify_bundles(folder, manifest)
    return manifest


def check_download(record):
    # Public GET only. Digest as a stream; never retain another copy or trust length alone.
    url = record["download_url"]
    tag, name = record["release_tag"], record["asset_name"]
    if (url != f"{RELEASES}/download/{tag}/{name}"
            or any(not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", part) for part in (tag, name))):
        raise ValueError(f"Invalid official asset URL: {name}")
    expected = record["size_bytes"]
    digest = hashlib.sha256()
    total = 0
    with request.urlopen(request.Request(url, headers={"User-Agent": "Formloom-Release-Check"}), timeout=60) as response:
        final = urlsplit(response.geturl())
        if (response.status != 200 or final.scheme != "https"
                or final.hostname not in {"github.com", "release-assets.githubusercontent.com",
                                          "objects.githubusercontent.com", "github-releases.githubusercontent.com"}):
            raise ValueError(f"Unexpected response for {name}")
        for chunk in iter(lambda: response.read(1024 * 1024), b""):
            total += len(chunk)
            if total > expected:
                raise ValueError(f"Too many bytes for {name}")
            digest.update(chunk)
    if total != expected or digest.hexdigest() != record["sha256"]:
        raise ValueError(f"Size or SHA-256 mismatch for {name}")


def check_public(manifest, *, dependencies_only=False):
    selected = from_manifest(manifest)
    if not dependencies_only and selected["channel"] != "stable":
        raise ValueError("Preview builds are not eligible for public distribution")
    items = [manifest["engine_variants"]["vulkan"]["runtime"]]
    items.extend(manifest["modules"][key] for key in REMOTE_MODULES)
    if not dependencies_only:
        # Check the exact release tag, before changing Latest or the live manifest.
        for key in filenames(selected):
            item = manifest[key]
            items.append(item)
            if key in SIGNED_FILES:
                raw = checksum(item)
                items.append({"asset_name": item["asset_name"] + ".sha256", "release_tag": item["release_tag"],
                              "download_url": item["download_url"] + ".sha256",
                              "sha256": hashlib.sha256(raw).hexdigest(), "size_bytes": len(raw)})
    for item in items:
        try:
            check_download(item)
        except (OSError, ValueError, HTTPException) as error:
            raise ValueError(f"Public distribution blocked: {item['download_url']} ({error})") from error
    return [item["asset_name"] for item in items]
