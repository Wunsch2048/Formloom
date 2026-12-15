"""Formloom modular release packager and manifest builder.

Splits a sealed portable ``app/`` directory into 4 disjoint, lossless modules:
  1. runtime-base     : CPython + CUDA + Python dependencies + static studio geometry
  2. ai-models        : ONNX weights under service/unified/service/subject_models/weights
  3. prereq-webview2  : Optional offline WebView2 Evergreen standalone installer
  4. app-core         : Formloom.exe, backend/service/portrait/lineart/editor code & light assets

Extracting (runtime-base + ai-models + app-core [+ optional prereq-webview2]) into
the same ``app/`` root reproduces the exact sealed directory bit-for-bit.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import zipfile
from datetime import datetime, timezone
from pathlib import Path

MODULE_ORDER = ("runtime-base", "ai-models", "prereq-webview2", "app-core")
MODEL_METADATA = "service/unified/service/ai-models.json"
MODEL_METADATA_SOURCE = Path(__file__).resolve().parent / "portable-first-run" / "ai-models.json"
MODEL_WEIGHT_PREFIX = "service/unified/service/subject_models/weights/"


def classify_relpath(rel_posix: str) -> str:
    """Return the single owning module ID for a path relative to ``app/``."""
    if rel_posix.startswith("service/prerequisites/"):
        return "prereq-webview2"
    if rel_posix.startswith(MODEL_WEIGHT_PREFIX):
        return "ai-models"
    if rel_posix.startswith("service/deps/") or rel_posix.startswith(
        "service/unified/service/dependencies/"
    ):
        return "runtime-base"
    return "app-core"


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def require_model_metadata(app_dir: Path) -> None:
    """The status API needs this core file even in installs without any weights."""
    metadata = app_dir / MODEL_METADATA
    expected = sha256_file(MODEL_METADATA_SOURCE)
    if not metadata.is_file() or sha256_file(metadata) != expected:
        raise ValueError(f"Missing or stale {MODEL_METADATA}; stage the portable app again")
    catalog = json.loads((app_dir / "FILES.json").read_bytes())
    records = [item for item in catalog["files"] if item["path"] == MODEL_METADATA]
    if (len(records) != 1 or records[0]["sha256"] != expected or records[0]["bytes"] != metadata.stat().st_size):
        raise ValueError(f"Unsealed {MODEL_METADATA}; stage the portable app again")


def collect_module_files(app_dir: Path) -> dict[str, list[tuple[Path, str]]]:
    buckets: dict[str, list[tuple[Path, str]]] = {m: [] for m in MODULE_ORDER}
    for dp, _dn, fn in os.walk(app_dir):
        _dn[:] = [name for name in _dn if name not in {"__pycache__", "post-work"}]
        for name in fn:
            fp = Path(dp) / name
            if fp.suffix.lower() in {".pyc", ".pyo"}:
                continue
            rel = fp.relative_to(app_dir).as_posix()
            mod = classify_relpath(rel)
            buckets[mod].append((fp, rel))
    for mod in buckets:
        buckets[mod].sort(key=lambda item: item[1])
    return buckets


def build_module_artifact(
    module_id: str,
    version: str,
    files: list[tuple[Path, str]],
    out_dir: Path,
) -> dict:
    out_dir.mkdir(parents=True, exist_ok=True)
    raw_bytes = sum(fp.stat().st_size for fp, _ in files)

    if module_id == "prereq-webview2" and len(files) == 1:
        src_fp, rel = files[0]
        asset_name = src_fp.name
        dst_fp = out_dir / asset_name
        shutil.copy2(src_fp, dst_fp)
        archive_type = "file"
        target_path = rel
    else:
        asset_name = f"formloom-{module_id}-{version}.zip"
        dst_fp = out_dir / asset_name
        # Weights/dlls are mostly incompressible or moderately compressible; level 6 is balanced.
        compress_type = zipfile.ZIP_DEFLATED
        with zipfile.ZipFile(dst_fp, "w", compression=compress_type, compresslevel=6) as zf:
            for src_fp, rel in files:
                zf.write(src_fp, arcname=rel)
        archive_type = "zip"
        target_path = "."

    digest = sha256_file(dst_fp)
    (out_dir / f"{asset_name}.sha256").write_text(
        f"{digest}  {asset_name}\n", encoding="utf-8"
    )

    return {
        "id": module_id,
        "version": version,
        "required": module_id != "prereq-webview2",
        "archive_type": archive_type,
        "target_path": target_path,
        "asset_name": asset_name,
        "size_bytes": dst_fp.stat().st_size,
        "unpacked_bytes": raw_bytes,
        "file_count": len(files),
        "sha256": digest,
    }


def reuse_official_models(archive: Path, version: str, files, out_dir: Path) -> dict:
    release = json.loads(MODEL_METADATA_SOURCE.read_bytes())
    expected = {MODEL_WEIGHT_PREFIX + member for member in release["members"]}
    if version != release["version"] or {name for _, name in files} != expected:
        raise ValueError("AI model inventory differs from the official module; external weights cannot be distributed")
    if archive.stat().st_size != release["size_bytes"] or sha256_file(archive) != release["sha256"]:
        raise ValueError("Official AI model archive failed SHA-256 or size verification")
    with zipfile.ZipFile(archive) as bundle:
        entries = bundle.infolist()
        if len(entries) != len(expected) or {entry.filename for entry in entries} != expected:
            raise ValueError("Official AI model archive has unexpected members")
        for path, name in files:
            with bundle.open(name) as source:
                if hashlib.file_digest(source, "sha256").hexdigest() != sha256_file(path):
                    raise ValueError(f"Staged AI model differs from the official archive: {name}")
    out_dir.mkdir(parents=True, exist_ok=True)
    output = out_dir / release["asset_name"]
    if output.resolve() != archive.resolve():
        shutil.copyfile(archive, output)
    (out_dir / f"{output.name}.sha256").write_text(
        f"{release['sha256']}  {output.name}\n", encoding="utf-8"
    )
    return {key: value for key, value in release.items() if key != "members"} | {"required": True}


def main() -> None:
    parser = argparse.ArgumentParser(description="Build Formloom modular release artifacts")
    parser.add_argument("--app-dir", required=True, type=Path, help="Path to sealed app/ directory")
    parser.add_argument("--out-dir", required=True, type=Path, help="Output directory for archives")
    parser.add_argument(
        "--repo",
        default="Wunsch2048/Formloom",
        help="GitHub owner/repo hosting Releases",
    )
    parser.add_argument(
        "--modules",
        nargs="+",
        choices=MODULE_ORDER,
        default=list(MODULE_ORDER),
        help="Modules to package",
    )
    parser.add_argument("--runtime-version", default="v1")
    parser.add_argument("--models-version", default="v1")
    parser.add_argument("--prereq-version", default="v1")
    parser.add_argument("--app-version", help="Software version used for the app-core release")
    parser.add_argument("--manifest", type=Path, help="Optional existing manifest.json to merge into")
    parser.add_argument("--official-model-archive", type=Path, help="Verified, unchanged official AI model ZIP when packaging ai-models")
    args = parser.parse_args()
    if "ai-models" in args.modules and args.official_model_archive is None:
        parser.error("Packaging ai-models requires --official-model-archive; use --modules app-core for a core-only build")
    if "app-core" in args.modules:
        if __package__:
            from .check_release_version import check_executable, check_source
            from .release_inventory import HELPER, require_helper_pin, seal_app
            from .release_identity import from_app, sha
        else:
            from check_release_version import check_executable, check_source
            from release_inventory import HELPER, require_helper_pin, seal_app
            from release_identity import from_app, sha
        version = check_source(args.app_version, public_release=True)
        identity = from_app(args.app_dir)
        if identity["version"] != version:
            parser.error("Staged software identity differs from the source version")
        if identity["channel"] != "stable":
            parser.error("Preview artifacts use the isolated portable builder, never the public release channel")
        check_executable(args.app_dir / "Formloom.exe", version)
        require_model_metadata(args.app_dir)
        indexed = seal_app(args.app_dir, verify=True)
        require_helper_pin(args.app_dir / "Formloom.exe", indexed[HELPER][1])
        args.app_version = f"v{version}"

    buckets = collect_module_files(args.app_dir)
    total_files = sum(len(v) for v in buckets.values())
    print(f"Scanned {total_files} files in {args.app_dir} (disjoint 4-module partition)")

    versions = {
        "runtime-base": args.runtime_version,
        "ai-models": args.models_version,
        "prereq-webview2": args.prereq_version,
        "app-core": args.app_version,
    }
    tags = {
        "runtime-base": f"assets-runtime-{args.runtime_version}",
        "ai-models": f"assets-models-{args.models_version}",
        "prereq-webview2": f"assets-prereq-{args.prereq_version}",
        "app-core": args.app_version,
    }

    manifest: dict = {
        "schema_version": 1,
        "repo": args.repo,
        "updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "modules": {},
    }
    if args.manifest and args.manifest.exists():
        old = json.loads(args.manifest.read_text(encoding="utf-8"))
        manifest.update({key: old[key] for key in ("version", "channel", "build") if key in old})
        manifest["modules"].update(old.get("modules", {}))

    for mod in args.modules:
        ver = versions[mod]
        tag = tags[mod]
        print(f"Packaging {mod} ({ver}, {len(buckets[mod])} files)...")
        if mod == "ai-models":
            info = reuse_official_models(args.official_model_archive, ver, buckets[mod], args.out_dir)
        else:
            info = build_module_artifact(mod, ver, buckets[mod], args.out_dir)
        if mod == "app-core":
            manifest.update(identity)
            info.update(identity, catalog_sha256=sha(args.app_dir / "FILES.json"), status="manual")
        info["release_tag"] = tag
        info["download_url"] = (
            f"https://github.com/{args.repo}/releases/download/{tag}/{info['asset_name']}"
        )
        manifest["modules"][mod] = info
        print(
            f"  -> {info['asset_name']}  "
            f"{info['size_bytes']/1024/1024:.2f} MB (unpacked {info['unpacked_bytes']/1024/1024:.2f} MB)  "
            f"sha256={info['sha256'][:12]}..."
        )

    out_manifest = args.manifest or (args.out_dir / "manifest.json")
    out_manifest.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"Wrote manifest: {out_manifest}")


if __name__ == "__main__":
    main()
