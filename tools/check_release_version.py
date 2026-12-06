"""Verify software version agreement before packaging or updating a local portable copy."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tomllib


ROOT = Path(__file__).resolve().parents[1]


def version_tuple(value):
    if not isinstance(value, str) or not re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}", value):
        raise ValueError(f"Invalid application version: {value!r}")
    return tuple(map(int, value.split(".")))


def read_json(path):
    return json.loads(path.read_bytes())


def check_source(requested=None):
    desktop = ROOT / "desktop"
    rust = desktop / "src-tauri"
    version = read_json(desktop / "package.json")["version"]
    version_tuple(version)
    npm_lock = read_json(desktop / "package-lock.json")
    cargo_lock = tomllib.loads((rust / "Cargo.lock").read_text(encoding="utf-8"))
    updater = (ROOT / "backend/app_updater.py").read_text(encoding="utf-8")
    entries = {
        "package-lock": [npm_lock["version"], npm_lock["packages"][""]["version"]],
        "Tauri": [read_json(rust / "tauri.conf.json")["version"]],
        "Cargo": [tomllib.loads((rust / "Cargo.toml").read_text(encoding="utf-8"))["package"]["version"]],
        "Cargo.lock": [p["version"] for p in cargo_lock["package"] if p["name"] == "formloom"],
        "updater": re.findall(r'^DEFAULT_VERSION = "([^"]+)"$', updater, re.MULTILINE),
    }
    if requested is not None:
        entries["package argument"] = [requested.removeprefix("v")]
    for name, values in entries.items():
        if not values or any(item != version for item in values):
            raise ValueError(f"{name}: expected {version}, got {values}")
    return version


def fingerprint(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").digest()


def check_executable(path, version):
    if os.name == "nt":
        powershell = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
        result = subprocess.run(
            [str(powershell), "-NoProfile", "-NonInteractive", "-Command",
             "$ErrorActionPreference='Stop'; (Get-Item -LiteralPath $env:FORMLOOM_VERSION_EXE).VersionInfo.ProductVersion"],
            env={**os.environ, "FORMLOOM_VERSION_EXE": str(path.resolve(strict=True))},
            check=True, capture_output=True, text=True, timeout=15,
        )
        if result.stdout.strip() != version:
            raise ValueError(f"{path.name}: expected Windows product version {version}, got {result.stdout.strip()!r}")


def check_local_upgrade(installed, candidate):
    version = check_source()
    old = read_json(installed / "starter/manifest.json")
    new = read_json(candidate / "starter/manifest.json")
    for manifest in (old, new):
        if manifest["version"] != manifest["modules"]["app-core"]["version"]:
            raise ValueError("The starter and core versions disagree")
    if new["version"] != version:
        raise ValueError(f"The candidate starter must declare {version}")
    check_executable(candidate / "Formloom.exe", version)
    if version_tuple(version) < version_tuple(old["version"]):
        raise ValueError("A downgrade requires an explicit rollback")
    if version == old["version"]:
        artifacts = ("Formloom.exe", "starter/Formloom.Setup.exe", "starter/FILES.json")
        if (old["modules"]["app-core"]["sha256"] != new["modules"]["app-core"]["sha256"]
                or any(fingerprint(installed / p) != fingerprint(candidate / p) for p in artifacts)):
            raise ValueError(f"Changed local installation must have a new version after {version}")
    return version


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--local-upgrade", nargs=2, type=Path, metavar=("INSTALLED", "CANDIDATE"))
    args = parser.parse_args()
    print(check_local_upgrade(*args.local_upgrade) if args.local_upgrade else check_source())
