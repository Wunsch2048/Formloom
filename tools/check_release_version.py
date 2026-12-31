"""Verify software version agreement before packaging or updating a local portable copy."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tomllib
from zipfile import ZipFile
try:
    from .release_identity import MARKER, from_app, from_manifest, identity, sha, verify_transition
    from .release_inventory import check_member, verify_core
    from .modular_release import classify_relpath
except ImportError:
    from release_identity import MARKER, from_app, from_manifest, identity, sha, verify_transition
    from release_inventory import check_member, verify_core
    from modular_release import classify_relpath


ROOT = Path(__file__).resolve().parents[1]


def version_tuple(value):
    if not isinstance(value, str) or not re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}", value):
        raise ValueError(f"Invalid application version: {value!r}")
    return tuple(map(int, value.split(".")))


def read_json(path):
    return json.loads(path.read_bytes())


def check_source(requested=None, *, public_release=False):
    desktop = ROOT / "desktop"
    rust = desktop / "src-tauri"
    version = read_json(desktop / "package.json")["version"]
    version_tuple(version)
    npm_lock = read_json(desktop / "package-lock.json")
    cargo_lock = tomllib.loads((rust / "Cargo.lock").read_text(encoding="utf-8"))
    updater = (ROOT / "backend/app_updater.py").read_text(encoding="utf-8")
    entries = {
        "release notes": [read_json(ROOT / "docs" / f"release-{version}.json")["version"]],
        "package-lock": [npm_lock["version"], npm_lock["packages"][""]["version"]],
        "Tauri": [read_json(rust / "tauri.conf.json")["version"]],
        "Cargo": [tomllib.loads((rust / "Cargo.toml").read_text(encoding="utf-8"))["package"]["version"]],
        "Cargo.lock": [p["version"] for p in cargo_lock["package"] if p["name"] == "formloom"],
        "updater": re.findall(r'^DEFAULT_VERSION = "([^"]+)"$', updater, re.MULTILINE),
    }
    if requested is not None:
        entries["package argument"] = [requested.removeprefix("v")]
    # A local Vite build also sees untracked files. A clean checkout will not.
    if public_release and (ROOT / ".git").exists():
        path = f"docs/release-{version}.json"
        tracked = subprocess.run(["git", "ls-files", "--error-unmatch", "--", path],
                                 cwd=ROOT, capture_output=True)
        if tracked.returncode:
            raise ValueError(f"Release notes must be tracked before packaging: {path}")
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


def vulkan_manifest(root, manifest, *, require_current_runtime=True):
    variants = manifest.get("engine_variants")
    if variants is None:
        return None
    if (manifest.get("engine") != "cuda" or not isinstance(variants, dict)
            or set(variants) != {"vulkan"} or not isinstance(variants["vulkan"], dict)):
        raise ValueError("Invalid engine variants")
    folder = root / "starter/vulkan"
    child = folder / "manifest.json"
    for item in (root / "starter", folder, child, folder / "FILES.json"):
        check_member(item)
    if sha(child) != variants["vulkan"].get("manifest_sha256"):
        raise ValueError("Vulkan manifest changed after sealing")
    alt = read_json(child)
    rt_ok = (alt["modules"]["runtime-base"] == read_json(ROOT / "tools/portable-first-run/runtime-vulkan.json")
             if require_current_runtime else
             isinstance(alt.get("modules", {}).get("runtime-base"), dict)
             and alt["modules"]["runtime-base"].get("id") == "runtime-base")
    if (alt.get("engine") != "vulkan" or alt.get("engine_variants") is not None
            or from_manifest(alt) != from_manifest(manifest)
            or sha(folder / "FILES.json") != variants["vulkan"].get("catalog_sha256")
            or not rt_ok
            or any(alt["modules"][m] != manifest["modules"][m] for m in ("ai-models", "prereq-webview2"))):
        raise ValueError("Vulkan profile does not match the sealed release")
    return alt


def verify_candidate(root, manifest, selected, *, starter_only=False, require_current_runtime=True, require_dual_engine=False):
    alt = vulkan_manifest(root, manifest, require_current_runtime=require_current_runtime)
    if require_dual_engine and alt is None:
        raise ValueError("Release candidate is missing the sealed Vulkan engine variant")
    app = root / "app"
    use_vk = ((app / "engine-profile.json").is_file() or (app / "service/unified/portrait-vulkan").is_dir())
    if use_vk and not alt and not starter_only:
        raise ValueError("Vulkan installation is missing its alternate starter")
    catalog = verify_profile(root, manifest, selected, root / "starter", starter_only or use_vk)
    if alt:
        vk_catalog = verify_profile(root, alt, selected, root / "starter/vulkan", starter_only or not use_vk)
        if use_vk:
            return vk_catalog
    return catalog


def verify_profile(root, manifest, selected, starter, starter_only):
    index = starter / "FILES.json"
    for path in (root, starter, index, root / "Formloom.exe"):
        check_member(path)
    catalog = read_json(index)
    records = {row["path"]: row for row in catalog["files"]}
    if catalog.get("schema") != 1 or len({name.casefold() for name in records}) != len(catalog["files"]):
        raise ValueError("Invalid or duplicate portable inventory")
    for name in records:
        path = Path(name)
        if path.is_absolute() or path.drive or "\\" in name or ".." in path.parts or path.as_posix() != name:
            raise ValueError(f"Invalid managed path: {name}")
    core = manifest["modules"]["app-core"]
    overrides = set(manifest.get("core_overrides", []))
    if overrides - records.keys() or any(classify_relpath(p) != "runtime-base" for p in overrides):
        raise ValueError("Invalid offline core runtime overrides")
    core_name = core["asset_name"]
    if Path(core_name).name != core_name or ":" in core_name or "\\" in core_name:
        raise ValueError("Invalid offline core archive name")
    archive = starter / core_name
    check_member(archive)
    if archive.stat().st_size != core["size_bytes"] or sha(archive) != core["sha256"]:
        raise ValueError("Offline core and its digest disagree")
    core_files = {name: row for name, row in records.items()
                  if name in overrides or classify_relpath(name) == "app-core"}
    verify_core(archive, core_files)
    if manifest.get("engine") == "vulkan":
        if ("engine-profile.json" not in core_files or any(n.startswith("service/deps/cuda/") for n in records)
                or not all(any(n.startswith("service/unified/" + prefix) for n in records)
                           for prefix in ("portrait-vulkan/", "mark-vulkan/"))):
            raise ValueError("Incomplete or mixed Vulkan profile")
        with ZipFile(archive) as package:
            if json.loads(package.read("engine-profile.json")) != {"engine": "vulkan"}:
                raise ValueError("Vulkan profile marker does not match the archive")
    if "channel" in core and (sha(index) != core["catalog_sha256"] or MARKER not in core_files):
        raise ValueError("Software identity or catalog disagrees with the core")
    if "channel" in core:
        with ZipFile(archive) as package:
            item = package.getinfo(MARKER)
            if item.file_size > 4096 or identity(json.loads(package.read(item))) != selected:
                raise ValueError("Offline software identity does not match the starter")
    if sha(root / "Formloom.exe") != records["Formloom.exe"]["sha256"]:
        raise ValueError("Root executable disagrees with the catalog")
    app = root / "app"
    if starter_only or not app.exists():  # First-run bundle or separately verified preview app.
        return sha(index)
    for path in (app, app / "FILES.json"):
        check_member(path)
    if fingerprint(app / "FILES.json") != fingerprint(index):
        raise ValueError("App and installer catalogs disagree")
    if from_app(app, selected["version"]) != selected:
        raise ValueError("App and installer software identity disagree")
    verify_app_files(app, records)
    return sha(index)


def verify_app_files(app, records):
    weights = {name for name in records if classify_relpath(name) == "ai-models"}
    minimal = not any((app / name).exists() for name in weights)
    for name, row in records.items():
        path = app / name
        part = app
        for piece in ("", *Path(name).parts):
            part /= piece
            if part.is_symlink():
                raise ValueError(f"Managed path cannot be a link: {name}")
            if not part.exists():
                break
            if getattr(part.lstat(), "st_file_attributes", 0) & 0x400:
                raise ValueError(f"Managed path cannot be a link: {name}")
        if not path.exists() and (classify_relpath(name) == "prereq-webview2" or minimal and name in weights):
            continue
        if not path.is_file() or path.stat().st_size != row["bytes"] or sha(path) != row["sha256"]:
            raise ValueError(f"Managed file disagrees with the installed catalog: {name}")


def check_local_upgrade(installed, candidate, *, allow_local_preview=False, repair_split_preview=False):
    version = check_source()
    old = read_json(installed / "starter/manifest.json")
    new = read_json(candidate / "starter/manifest.json")
    old_identity, new_identity = map(from_manifest, (old, new))
    old_vk = vulkan_manifest(installed, old, require_current_runtime=False)
    active_vk = ((installed / "app/engine-profile.json").is_file() or
                 (installed / "app/service/unified/portrait-vulkan").is_dir())
    if active_vk:
        if old_vk is None or repair_split_preview:
            raise ValueError("Cannot repair a Vulkan installation with a CUDA-only starter")
        old = old_vk
    if new["version"] != version:
        raise ValueError(f"The candidate starter must declare {version}")
    check_executable(candidate / "Formloom.exe", version)
    old_index = installed / "app/FILES.json"
    if not old_index.exists():
        old_index = installed / "starter/FILES.json"
    if repair_split_preview:
        # An app-only development install may have a newer identity than its launcher.
        # A repair must advance both identities, with both original trees verified.
        app = installed / "app"
        for path in (app, old_index, app / MARKER):
            check_member(path)
        current = from_app(app)
        if not (old_identity["channel"] == current["channel"] == new_identity["channel"] == "preview"
                and old_identity["version"] == current["version"] == new_identity["version"]
                and old_identity["build"] < current["build"] < new_identity["build"]):
            raise ValueError("Repair requires consecutive newer preview identities within one software version")
        verify_candidate(installed, old, old_identity, starter_only=True, require_current_runtime=False)
        index = read_json(old_index)
        records = {row["path"]: row for row in index["files"]}
        if (index.get("schema") != 1 or len({name.casefold() for name in records}) != len(index["files"])
                or not {MARKER, "Formloom.exe"} <= records.keys()):
            raise ValueError("Invalid installed preview inventory")
        for name in records:
            path = Path(name)
            if path.is_absolute() or path.drive or "\\" in name or ".." in path.parts or path.as_posix() != name:
                raise ValueError(f"Invalid managed path: {name}")
        verify_app_files(app, records)
        check_executable(app / "Formloom.exe", version)
        old_identity = current
    elif "channel" in old["modules"]["app-core"]:
        if (installed / "app").exists() and from_app(installed / "app") != old_identity:
            raise ValueError("Installed app and starter record different software identities")
        if sha(old_index) != old["modules"]["app-core"]["catalog_sha256"]:
            raise ValueError("Installed software inventory no longer matches the starter")
    new_catalog = verify_candidate(candidate, new, new_identity)
    next_vk = (candidate / "app/engine-profile.json").is_file()
    if active_vk and not (candidate / "app").exists():
        alternate = vulkan_manifest(candidate, new)
        if alternate is None:
            raise ValueError("Cannot upgrade Vulkan from a CUDA-only payload")
        new_catalog = alternate["modules"]["app-core"]["catalog_sha256"]
        next_vk = True
    if active_vk != next_vk:
        raise ValueError("Use a new component directory to switch engine profiles")
    if next_vk:
        new = vulkan_manifest(candidate, new)
    if old_identity == new_identity and (read_json(installed / "starter/manifest.json").get("engine_variants") !=
                                         read_json(candidate / "starter/manifest.json").get("engine_variants")):
        raise ValueError("The same version identity cannot denote different engine variants")
    verify_transition(old_identity, new_identity, sha(old_index), new_catalog,
                      allow_local_preview=allow_local_preview)
    if old_identity == new_identity and (old["modules"]["app-core"]["sha256"] != new["modules"]["app-core"]["sha256"] or any(
        fingerprint(installed / p) != fingerprint(candidate / p)
        for p in ("Formloom.exe", "starter/Formloom.Setup.exe", "starter/FILES.json")
    )):
        raise ValueError("The same version identity cannot denote a different installer")
    return version


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--local-upgrade", nargs=2, type=Path, metavar=("INSTALLED", "CANDIDATE"))
    action.add_argument("--stamp", type=Path, metavar="UNSEALED_APP")
    parser.add_argument("--channel", choices=("stable", "preview"), default="stable")
    parser.add_argument("--build", type=int, default=0)
    parser.add_argument("--repair-split-preview", action="store_true",
                        help="Verify and reunify a newer preview app and an older preview starter")
    parser.add_argument("--allow-local-preview", action="store_true",
                        help="Allow a deliberately selected higher-version local preview")
    args = parser.parse_args()
    if args.stamp:
        value = identity({"version": check_source(), "channel": args.channel, "build": args.build})
        marker = args.stamp / MARKER
        if marker.exists():
            if from_app(args.stamp) != value:
                parser.error("Use a fresh isolated staging tree for a new build identity")
        else:
            with marker.open("x", encoding="utf-8", newline="\n") as out:
                out.write(json.dumps(value, indent=2) + "\n")
        print(json.dumps(value))
    else:
        print(check_local_upgrade(*args.local_upgrade, allow_local_preview=args.allow_local_preview,
                                  repair_split_preview=args.repair_split_preview)
              if args.local_upgrade else check_source())
