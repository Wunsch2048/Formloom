"""Compose an isolated H2 core from the immutable service, never from the CUDA tree."""
from __future__ import annotations

from copy import deepcopy
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile

from modular_release import classify_relpath, require_model_metadata
from release_inventory import (
    HELPER, SERVICE_CATALOG, UNIFIED_CATALOG, add_nested_catalogs, check_member, file_record,
    inventory_bytes, sha256_file,
)


HERE = Path(__file__).resolve().parent
H2_CATALOG = "3b8f67bf5ccabda901b47d81f5aecf2250e6a82af40e8f8aa9e492b212a5bf0c"
SERVICE = "service/unified/service/"
H2_OVERLAYS = (
    "service.py", "editor.py", "editor_native.py", "portrait_patch_api.py",
    "probe_vulkan.py", "probe_mark_vulkan.py", "marks_vulkan_api.py",
)
PORTRAIT_VK_PREFIX = "service/unified/portrait-vulkan/"
PORTRAIT_VK_30K = (
    "budget_contract.py",
    "formloom_portrait_engine.py",
    "independent.py",
    "mixed_backend.py",
    "portrait_slicer.py",
    "queue_vulkan.py",
    "worker.py",
    "vulkan-kernels.json",
    "shaders/backward.spv",
    "shaders/base.spv",
    "shaders/bins.spv",
    "shaders/forward.spv",
    "shaders/hard_bins.spv",
    "shaders/hard_render.spv",
    "shaders/loo.spv",
    "shaders/norm_final.spv",
    "shaders/visibility.spv",
    "FROZEN.json",
)
PROFILE = "engine-profile.json"
LIVERY_SHARED = (
    "livery_layout.py", "livery_documents.py", "livery_export.py", "c_livery.py", "livery_library.py", "telemetry_stats.py", "player_risks.py",
    "appearance.py", "vehicle_coverage.py", "vehicle_overlap.py", "layergroup_header.py", "editor_bindings.py",
)
LIVERY_GEOMETRY = ("showroom.py", "stock_shell.py", "carbin.py", "civic.py", "modelbin.py", "appearance_names.py", "appearance_badges.py")


def frozen_files(app):
    # The frozen catalog pins the 03/04 solvers, shader assets and all run-time DLLs.
    # Ignore unlisted local files. A new freeze requires a new audited pin.
    app = app.resolve(strict=True)
    index = app / "FILES.json"
    check_member(index)
    if sha256_file(index) != H2_CATALOG:
        raise ValueError("Expected the reviewed H2 app/FILES.json, not another research snapshot")
    require_model_metadata(app)
    result = {}
    parents = set()
    for record in json.loads(index.read_bytes())["files"]:
        name = record["path"]
        path = app / name
        if path.parent.relative_to(app) not in parents:
            for folder in path.relative_to(app).parents:
                if folder not in parents:
                    check_member(app / folder)
                    parents.add(folder)
        check_member(path)
        if not path.is_file() or record != file_record(name, path):
            raise ValueError(f"H2 source does not match the sealed file: {name}")
        result[name] = path, record
    return result


def overlay_vulkan_portrait_30k(files, backend):
    """Overlay the reviewed Vulkan H2 30K portrait runtime delta and verify all pins."""
    overlay_root = backend / "engine_profiles" / "vulkan" / "portrait_30k"
    slicer_sha = sha256_file(backend / "portrait_slicer.py")
    overlay_slicer = overlay_root / "portrait_slicer.py"
    check_member(overlay_slicer)
    if sha256_file(overlay_slicer) != slicer_sha:
        raise ValueError("Vulkan portrait_30k/portrait_slicer.py differs from backend/portrait_slicer.py")
    for name in PORTRAIT_VK_30K:
        source = overlay_root / name
        check_member(source)
        rel = PORTRAIT_VK_PREFIX + name
        files[rel] = source, file_record(rel, source)
    runtime_src = overlay_root / "portrait-runtime.json"
    check_member(runtime_src)
    runtime_rel = SERVICE + "portrait-runtime.json"
    files[runtime_rel] = runtime_src, file_record(runtime_rel, runtime_src)
    # Verify FROZEN.json, vulkan-kernels.json and portrait-runtime.json internal hashes 100%.
    frozen = json.loads((overlay_root / "FROZEN.json").read_bytes())
    if frozen["files"].get("portrait_slicer.py") != slicer_sha:
        raise ValueError("Vulkan portrait_30k FROZEN.json portrait_slicer.py hash mismatch")
    for name, expected in frozen["files"].items():
        rel = PORTRAIT_VK_PREFIX + name
        if rel not in files or files[rel][1]["sha256"] != expected:
            raise ValueError(f"Vulkan portrait_30k FROZEN.json hash mismatch: {name}")
    kernels = json.loads((overlay_root / "vulkan-kernels.json").read_bytes())
    for name, expected in kernels.items():
        rel = PORTRAIT_VK_PREFIX + "shaders/" + name
        if rel not in files or files[rel][1]["sha256"] != expected:
            raise ValueError(f"Vulkan portrait_30k vulkan-kernels.json hash mismatch: {name}")
    runtime = json.loads(runtime_src.read_bytes())
    if runtime.get("backend") != "vulkan" or runtime.get("worker") != "../portrait-vulkan/worker.py":
        raise ValueError("Vulkan portrait_30k portrait-runtime.json header mismatch")
    if runtime["files"].get("../portrait-vulkan/portrait_slicer.py") != slicer_sha:
        raise ValueError("Vulkan portrait_30k portrait-runtime.json missing or stale portrait_slicer.py")
    for key, expected in runtime["files"].items():
        if not key.startswith("../portrait-vulkan/"):
            raise ValueError(f"Unexpected Vulkan portrait-runtime.json member: {key}")
        rel = PORTRAIT_VK_PREFIX + key[len("../portrait-vulkan/"):]
        if rel not in files or files[rel][1]["sha256"] != expected:
            raise ValueError(f"Vulkan portrait_30k portrait-runtime.json hash mismatch: {key}")


def runtime_for_h2(path, files):
    info = json.loads((HERE / "runtime-vulkan.json").read_bytes())
    check_member(path)
    if path.stat().st_size != info["size_bytes"] or sha256_file(path) != info["sha256"]:
        raise ValueError("H2 runtime archive is not the reviewed package")
    wanted = {n: r["bytes"] for n, (_, r) in files.items() if classify_relpath(n) == "runtime-base"}
    with ZipFile(path) as archive:
        actual = {entry.filename: entry.file_size for entry in archive.infolist()}
        if (len(archive.infolist()) != len(actual) or actual != wanted or len(actual) != info["file_count"]
                or sum(actual.values()) != info["unpacked_bytes"] or any(n.startswith("service/deps/cuda/") for n in actual)):
            raise ValueError("H2 runtime and program inventory disagree")
    return info


def add_vulkan(starter, manifest, identity, standard, h2_app, staging, runtime, write_core, write_json):
    staging.mkdir(parents=True)
    files = frozen_files(h2_app)
    # Reuse exactly the desktop, tool and common model installers from this release.
    # H2's module_c.py, editor, portrait workers and native code are profile-specific.
    for name in ("Formloom.exe", "release-identity.json", HELPER, "使用说明.txt", "THIRD-PARTY-NOTICES.txt",
                 SERVICE + "gpu_platform.py", SERVICE + "app_updater.py",
                 SERVICE + "unified_runtime.py", SERVICE + "vinyl_library.py", SERVICE + "fp_export.py",
                 SERVICE + "vehicles.py", SERVICE + "vehicle_sources.py", SERVICE + "vehicle_projection.py",
                 SERVICE + "vehicle_split.py", SERVICE + "car_scene.py", SERVICE + "scene_hazards.py",
                 *(SERVICE + name for name in LIVERY_SHARED),
                 *(SERVICE + "vehicle_geometry/" + name for name in LIVERY_GEOMETRY),
                 SERVICE + "projects.py",
                 SERVICE + "player_garage.py", SERVICE + "data_migration.py", SERVICE + "delivery_location.py",
                 SERVICE + "library_location.py", SERVICE + "slot_rehearsal.py",
                 SERVICE + "portrait_slicer.py", SERVICE + "portrait_wire.py", SERVICE + "editable_group.py", SERVICE + "portrait_slots.py", SERVICE + "artifacts.py", SERVICE + "artwork.py", SERVICE + "marks.py", SERVICE + "mark_fonts.py",
                 SERVICE + "face_delivery.py", SERVICE + "backing.py", SERVICE + "project_slots.py",
                 SERVICE + "project_assets.py", SERVICE + "store.py", SERVICE + "storage.py",
                 SERVICE + "art_effect_cache.py", SERVICE + "oneclick_tint.py",
                 SERVICE + "module_c_routing.py", SERVICE + "module_c_small_pixels.py", SERVICE + "module_c_undercoat.py",
                 SERVICE + "module_c_mark21.py", SERVICE + "module_c_compact.py", SERVICE + "module_c_extract.py", SERVICE + "portrait_patch.py",
                 SERVICE + "editor_resources/shape-catalog.json", SERVICE + "editor_resources/shape_geometry.json.gz",
                 SERVICE + "subject_models/README.md"):
        files[name] = standard[name]
    for mod in ("ai-models", "prereq-webview2"):
        wanted = {n: rec for n, (_, rec) in standard.items() if classify_relpath(n) == mod}
        actual = {n: rec for n, (_, rec) in files.items() if classify_relpath(n) == mod}
        if wanted != actual:
            raise ValueError(f"H2 cannot share a different {mod} archive")
    backend = HERE.parents[1] / "backend"
    for name in ("service.py", "module_c.py", "editor.py", "editor_native.py", "fp_export.py",
                 "app_updater.py", "gpu_platform.py", "unified_runtime.py", "vinyl_library.py",
                 "vehicles.py", "vehicle_sources.py", "vehicle_projection.py", "vehicle_split.py",
                 "car_scene.py", "scene_hazards.py", "projects.py", "player_garage.py",
                 *LIVERY_SHARED,
                 "data_migration.py", "delivery_location.py", "library_location.py", "slot_rehearsal.py",
                 "portrait_slicer.py", "portrait_wire.py", "editable_group.py", "portrait_slots.py", "artifacts.py", "artwork.py", "marks.py", "mark_fonts.py",
                 "face_delivery.py", "backing.py", "project_slots.py",
                 "project_assets.py", "store.py", "storage.py",
                 "art_effect_cache.py", "oneclick_tint.py",
                 "module_c_routing.py", "module_c_small_pixels.py", "module_c_extract.py", "module_c_undercoat.py",
                 "module_c_mark21.py", "module_c_compact.py", "portrait_patch.py", "portrait_patch_api.py"):
        if standard[SERVICE + name][1]["sha256"] != sha256_file(backend / name):
            raise ValueError(f"Re-stage the standard engine with the current {name}")
    for name in ("shape-catalog.json", "shape_geometry.json.gz"):
        source = backend / "editor_resources" / name
        if standard[SERVICE + "editor_resources/" + name][1]["sha256"] != sha256_file(source):
            raise ValueError(f"Re-stage the standard engine with the current editor_resources/{name}")
    for name in LIVERY_GEOMETRY:
        source = HERE.parents[1] / "vehicle_geometry" / name
        if standard[SERVICE + "vehicle_geometry/" + name][1]["sha256"] != sha256_file(source):
            raise ValueError(f"Re-stage the standard engine with the current vehicle_geometry/{name}")
    for name in H2_OVERLAYS:
        source = backend / "engine_profiles" / "vulkan" / name
        check_member(source)
        rel = SERVICE + name
        files[rel] = source, file_record(rel, source)
    overlay_vulkan_portrait_30k(files, backend)
    write_json(staging / PROFILE, {"engine": "vulkan"})
    files[PROFILE] = staging / PROFILE, file_record(PROFILE, staging / PROFILE)
    for name in (SERVICE_CATALOG, UNIFIED_CATALOG):
        files.pop(name)
    add_nested_catalogs(files, staging)
    local = starter / "vulkan"
    local.mkdir()
    catalog = inventory_bytes([files[name][1] for name in sorted(files)])
    (local / "FILES.json").write_bytes(catalog)
    runtime_info = runtime_for_h2(runtime, files)
    alt = {**identity, "schema_version": 1, "repo": manifest["repo"], "engine": "vulkan",
           "core_overrides": [], "modules": {key: deepcopy(manifest["modules"][key])
                                              for key in ("prereq-webview2", "ai-models")}}
    alt["modules"]["runtime-base"] = runtime_info
    alt["modules"]["app-core"] = write_core(local, identity, files, set(), catalog)
    write_json(local / "manifest.json", alt)
    manifest["engine"] = "cuda"
    manifest["engine_variants"] = {"vulkan": {
        "manifest_sha256": sha256_file(local / "manifest.json"),
        "catalog_sha256": hashlib.sha256(catalog).hexdigest(),
    }}
