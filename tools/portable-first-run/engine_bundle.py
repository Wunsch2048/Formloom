"""Compose an isolated H2 core from the immutable service, never from the CUDA tree."""
from __future__ import annotations

from copy import deepcopy
import hashlib
import json
from pathlib import Path
import shutil
import sys
from zipfile import ZipFile
import zlib

from modular_release import classify_relpath, require_model_metadata
from release_inventory import (
    HELPER, SERVICE_CATALOG, UNIFIED_CATALOG, add_nested_catalogs, check_member, file_record,
    inventory_bytes, sha256_file,
)


HERE = Path(__file__).resolve().parent
_PORTABLE_DIR = HERE.parents[1] / "backend" / "portable"
if str(_PORTABLE_DIR) not in sys.path:
    sys.path.insert(0, str(_PORTABLE_DIR))
from protect_core import (
    COMPACT_MARK_CORE_STEMS,
    LINEART_CORE_STEMS,
    PYD_SUFFIX,
    RESIDUAL_RUNTIME_FILES,
    RUNTIME_HELPER_STEMS,
    SERVICE_CORE_STEMS,
    default_cache_dir,
    get_cython_version,
    protect_app_dir,
    pyd_cache_path,
)
from source_leak_gate import assert_clean as assert_no_source_leaks, audit_file_map
H2_CATALOG = "5d1ecc620f309ae0ea4b75609dcd5a09178721e387781e5af26bee526329cc2e"
SERVICE = "service/unified/service/"
H2_OVERLAYS = (
    "service.py", "editor.py", "editor_native.py", "editor_vulkan.py", "portrait_patch_api.py",
    "probe_vulkan.py", "probe_mark_vulkan.py", "marks_vulkan_api.py",
)
H2_PROTECTED = frozenset(H2_OVERLAYS) | {"module_c.py", "portrait_patch_tile16.py"}
PORTRAIT_VK_PREFIX = "service/unified/portrait-vulkan/"
PORTRAIT_VK_30K = (
    "budget_contract.py",
    "content_cache.py",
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
    "livery_layout.py", "livery_documents.py", "livery_export.py", "c_livery.py", "livery_library.py",
    "livery_transplant.py", "paint_finishes.py", "telemetry_stats.py", "player_risks.py",
    "appearance.py", "vehicle_coverage.py", "vehicle_overlap.py", "layergroup_header.py", "editor_bindings.py",
)
LIVERY_GEOMETRY = ("showroom.py", "stock_shell.py", "carbin.py", "civic.py", "modelbin.py", "appearance_names.py", "appearance_badges.py")
SHARED_EDITOR_RESOURCES = ("shape-catalog.json", "shape_geometry.json.gz", "coverage.dll", "alpha228.f32")
BUNDLED_PAINT_FINISHES = "paint-finishes.json"
BUNDLED_MARK_FONTS = "mark_fonts.zip"
RUNTIME_SHARED_SCRIPTS = ("mark_progress.py", "mark_native_quality.py")
RUNTIME_SYNCED_HELPER_STEMS = ("approved_openings", "mark_tip_refit")
SUBJECT_MODEL_FILES = ("subject.py", "subject_dispatch.py", "subject_gpu.py", "weights.json", "README.md")
SHARED_SERVICE_MODULES = (
    "gpu_platform.py", "app_updater.py", "seasonal_banner.py",
    "unified_runtime.py", "vinyl_library.py", "fp_export.py",
    "vehicles.py", "vehicle_sources.py", "vehicle_projection.py",
    "vehicle_split.py", "civic_capture.py", "car_scene.py", "scene_hazards.py",
    *LIVERY_SHARED,
    "projects.py",
    "player_garage.py", "garage_reader_win.py", "data_location.py", "data_migration.py", "windows_paths.py",
    "delivery_location.py", "library_location.py", "slot_rehearsal.py",
    "portrait_slicer.py", "portrait_wire.py", "editable_group.py", "portrait_slots.py",
    "artifacts.py", "art_models.py", "artwork.py", "marks.py", "mark_fonts.py",
    "mark_cover.py", "mark_geometry.py", "mark_group.py", "photo_planes.py",
    "workshop_edges.py", "workshop_lineart.py", "paint_recipe.py",
    "face_delivery.py", "export_history.py", "backing.py", "project_slots.py",
    "project_assets.py", "store.py", "storage.py",
    "replay.py", "face_compact.py", "face_compact_worker.py", "lowest_risk_retained_stack.py",
    "art_effect_cache.py", "compute_gate.py", "oneclick_tint.py", "structure_brush.py",
    "module_c_routing.py", "module_c_small_pixels.py", "module_c_undercoat.py",
    "module_c_mark21.py", "module_c_compact.py", "module_c_extract.py",
    "mark_progress.py", "module_c_replay.py", "portrait_patch.py",
    "poster_lab.py", "winworker.py",
)
if set(SHARED_SERVICE_MODULES) & H2_PROTECTED:
    raise RuntimeError("SHARED_SERVICE_MODULES must not overlap Vulkan-specific modules")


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
    host_lg = backend / "portrait_host" / "layergroup_header.py"
    check_member(host_lg)
    host_lg_sha = sha256_file(host_lg)
    host_lg_rel = PORTRAIT_VK_PREFIX + "layergroup_header.py"
    files[host_lg_rel] = host_lg, file_record(host_lg_rel, host_lg)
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
    if frozen["files"].get("layergroup_header.py") != host_lg_sha:
        raise ValueError("Vulkan portrait_30k FROZEN.json layergroup_header.py hash mismatch")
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
    if runtime["files"].get("../portrait-vulkan/layergroup_header.py") != host_lg_sha:
        raise ValueError("Vulkan portrait_30k portrait-runtime.json missing or stale layergroup_header.py")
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
    wanted = {n: files[n] for n in files if classify_relpath(n) == "runtime-base"}
    overrides = []
    with ZipFile(path) as archive:
        published = {entry.filename: entry for entry in archive.infolist()}
        if (len(archive.infolist()) != len(published) or set(published) != set(wanted)
                or len(published) != info["file_count"]
                or sum(e.file_size for e in published.values()) != info["unpacked_bytes"]
                or any(n.startswith("service/deps/cuda/") for n in published)):
            raise ValueError("H2 runtime and program inventory disagree")
        for name in sorted(wanted):
            src_path, rec = wanted[name]
            prev = published[name]
            if prev.file_size != rec["bytes"]:
                overrides.append(name)
            else:
                with src_path.open("rb") as fp:
                    crc = 0
                    for block in iter(lambda: fp.read(1024 * 1024), b""):
                        crc = zlib.crc32(block, crc)
                if crc != prev.CRC:
                    overrides.append(name)
    return info, sorted(overrides)


def _protect_vulkan_h2_files(files, staging):
    """Materialize H2-specific mutable files, protect them, and merge back into files."""
    work = staging / "h2_protect"
    work.mkdir(parents=True, exist_ok=True)

    # Copy all files that protect_app_dir needs to inspect, strip, compile, or re-hash.
    prefixes = (
        PORTRAIT_VK_PREFIX,
        SERVICE + "patch-vk-shaders/",
        "service/unified/mark-vulkan/",
    )
    dsh_out_prefix = "service/deps/dsh/_vinyl_gen/out/"
    exact_rels = {
        SERVICE + "portrait-runtime.json",
        SERVICE + "http_vk_patch.py",
        SERVICE + "portrait_patch_tile16.py",
        "service/unified/runtime/HOST-DEPENDENCIES.json",
        "service/unified/runtime/AUTO-HOST.json",
        "service/unified/runtime/QUALITY-HOST.json",
        *RESIDUAL_RUNTIME_FILES,
    }
    copied_rels: set[str] = set()
    for rel, (src_path, _) in files.items():
        if (
            rel in exact_rels
            or rel.startswith(prefixes)
            or (rel.startswith(dsh_out_prefix) and Path(rel).suffix.lower() in {".json", ".py"})
        ):
            dst = work / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src_path, dst)
            copied_rels.add(rel)

    # Also copy any H2 host-referenced files in 04-FROZEN.json? No — protect_app_dir only
    # re-hashes files that exist under work/, leaving untouched host entries intact!
    protect_app_dir(work, reseal=False)

    # Remove any file that protect_app_dir deleted (residual .cu/.cuh/build scripts & compiled .py)
    for rel in copied_rels:
        if not (work / rel).is_file():
            files.pop(rel, None)

    # Add or refresh every file produced/updated under work/
    for path in sorted(work.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(work).as_posix()
        files[rel] = path, file_record(rel, path)


def add_vulkan(starter, manifest, identity, standard, h2_app, staging, runtime, write_core, write_json):
    staging.mkdir(parents=True)
    files = frozen_files(h2_app)
    core_service_py = {f"{stem}.py" for stem in SERVICE_CORE_STEMS}
    # Reuse exactly the desktop, tool and common model installers from this release.
    # H2's module_c.py, editor, portrait workers and native code are profile-specific.
    for name in ("Formloom.exe", "release-identity.json", HELPER, "使用说明.txt", "THIRD-PARTY-NOTICES.txt",
                 "service/start_service.py",
                 "service/python-hook/formloom_portable.py",
                 SERVICE + "compact_mark/__init__.py",
                 SERVICE + "compact_mark/worker.py",
                 SERVICE + BUNDLED_MARK_FONTS,
                 SERVICE + BUNDLED_PAINT_FINISHES,
                 *("service/unified/runtime/" + name for name in RUNTIME_SHARED_SCRIPTS),
                 *(SERVICE + "vehicle_geometry/" + name for name in LIVERY_GEOMETRY),
                 *(SERVICE + "editor_resources/" + name for name in SHARED_EDITOR_RESOURCES),
                 *(SERVICE + "subject_models/" + name for name in SUBJECT_MODEL_FILES)):
        files[name] = standard[name]

    for hook_rel in (
        "service/deps/python/Lib/formloom_portable.py",
        "service/deps/engine/python/Lib/formloom_portable.py",
    ):
        if hook_rel in standard:
            files[hook_rel] = standard[hook_rel]

    # Shared service modules: core algorithm modules arrive compiled as .pyd from standard.
    for name in SHARED_SERVICE_MODULES:
        if name in core_service_py:
            pyd_rel = SERVICE + name[:-3] + PYD_SUFFIX
            if pyd_rel not in standard:
                raise ValueError(f"Re-stage the standard engine with compiled {pyd_rel}")
            files.pop(SERVICE + name, None)
            files[pyd_rel] = standard[pyd_rel]
        else:
            files[SERVICE + name] = standard[SERVICE + name]

    # Also propagate compiled shared core .pyd binaries outside SHARED_SERVICE_MODULES.
    for rel_prefix, stems in (
        (SERVICE + "compact_mark/", COMPACT_MARK_CORE_STEMS),
        (SERVICE + "lineart_runtime/", LINEART_CORE_STEMS),
        ("service/unified/runtime/", RUNTIME_HELPER_STEMS),
    ):
        for stem in stems:
            pyd_rel = rel_prefix + stem + PYD_SUFFIX
            if pyd_rel in standard:
                files.pop(rel_prefix + stem + ".py", None)
                files[pyd_rel] = standard[pyd_rel]

    for mod in ("ai-models", "prereq-webview2"):
        wanted = {n: rec for n, (_, rec) in standard.items() if classify_relpath(n) == mod}
        actual = {n: rec for n, (_, rec) in files.items() if classify_relpath(n) == mod}
        if wanted != actual:
            raise ValueError(f"H2 cannot share a different {mod} archive")
    backend = HERE.parents[1] / "backend"
    if standard["service/start_service.py"][1]["sha256"] != sha256_file(backend / "portable" / "start_service.py"):
        raise ValueError("Re-stage the standard engine with the current service/start_service.py")
    portable_hook_sha = sha256_file(backend / "portable" / "formloom_portable.py")
    if standard["service/python-hook/formloom_portable.py"][1]["sha256"] != portable_hook_sha:
        raise ValueError("Re-stage the standard engine with the current service/python-hook/formloom_portable.py")
    for hook_rel in (
        "service/deps/python/Lib/formloom_portable.py",
        "service/deps/engine/python/Lib/formloom_portable.py",
    ):
        if hook_rel in standard:
            if standard[hook_rel][1]["sha256"] != portable_hook_sha:
                raise ValueError(f"Re-stage the standard engine with the current {hook_rel}")
        elif hook_rel in files and files[hook_rel][1]["sha256"] != portable_hook_sha:
            raise ValueError(f"Stale {hook_rel} in H2 tree; ensure standard engine includes it")
    for cm_py in ("__init__.py", "worker.py"):
        cm_rel = SERVICE + "compact_mark/" + cm_py
        if standard[cm_rel][1]["sha256"] != sha256_file(backend / "compact_mark" / cm_py):
            raise ValueError(f"Re-stage the standard engine with the current compact_mark/{cm_py}")

    cache_dir = default_cache_dir()
    cy_ver = None
    if cache_dir.is_dir():
        try:
            cy_ver = get_cython_version()
        except FileNotFoundError:
            cy_ver = None

    for name in (*SHARED_SERVICE_MODULES,
                 "service.py", "module_c.py", "editor.py", "editor_native.py", "portrait_patch_api.py"):
        if name in core_service_py:
            stem = name[:-3]
            pyd_rel = SERVICE + stem + PYD_SUFFIX
            if SERVICE + name in standard:
                raise ValueError(f"Unprotected plaintext core module found in standard engine: {name}")
            if pyd_rel not in standard:
                raise ValueError(f"Missing compiled core module in standard engine: {stem}{PYD_SUFFIX}")
            if cy_ver is not None:
                cached_pyd = pyd_cache_path(stem, backend / name, cache_dir=cache_dir, cython_version=cy_ver)
                if not cached_pyd.is_file() or standard[pyd_rel][1]["sha256"] != sha256_file(cached_pyd):
                    raise ValueError(
                        f"Re-stage the standard engine with freshly compiled {pyd_rel} for current backend/{name}"
                    )
            continue
        if standard[SERVICE + name][1]["sha256"] != sha256_file(backend / name):
            raise ValueError(f"Re-stage the standard engine with the current {name}")
    for stem in COMPACT_MARK_CORE_STEMS:
        pyd_rel = SERVICE + "compact_mark/" + stem + PYD_SUFFIX
        if pyd_rel in standard and cy_ver is not None:
            cached_pyd = pyd_cache_path(
                f"compact_mark.{stem}",
                backend / "compact_mark" / f"{stem}.py",
                cache_dir=cache_dir,
                cython_version=cy_ver,
            )
            if not cached_pyd.is_file() or standard[pyd_rel][1]["sha256"] != sha256_file(cached_pyd):
                raise ValueError(
                    f"Re-stage the standard engine with freshly compiled {pyd_rel} for current compact_mark/{stem}.py"
                )
    for name in RUNTIME_SHARED_SCRIPTS:
        rt_rel = "service/unified/runtime/" + name
        if standard[rt_rel][1]["sha256"] != sha256_file(backend / name):
            raise ValueError(f"Re-stage the standard engine with the current {rt_rel}")
    for stem in RUNTIME_SYNCED_HELPER_STEMS:
        pyd_rel = "service/unified/runtime/" + stem + PYD_SUFFIX
        py_rel = "service/unified/runtime/" + stem + ".py"
        src_py = backend / f"{stem}.py"
        if pyd_rel in standard:
            if cy_ver is not None:
                cached_pyd = pyd_cache_path(
                    stem,
                    src_py,
                    cache_dir=cache_dir,
                    cython_version=cy_ver,
                )
                if not cached_pyd.is_file() or standard[pyd_rel][1]["sha256"] != sha256_file(cached_pyd):
                    raise ValueError(
                        f"Re-stage the standard engine with freshly compiled {pyd_rel} for current backend/{stem}.py"
                    )
        elif py_rel in standard:
            if standard[py_rel][1]["sha256"] != sha256_file(src_py):
                raise ValueError(f"Re-stage the standard engine with the current {py_rel}")
        else:
            raise ValueError(f"Missing runtime helper in standard engine: {pyd_rel}")
    mark_fonts_source = backend / BUNDLED_MARK_FONTS
    if standard[SERVICE + BUNDLED_MARK_FONTS][1]["sha256"] != sha256_file(mark_fonts_source):
        raise ValueError(f"Re-stage the standard engine with the current backend/{BUNDLED_MARK_FONTS}")
    for name in SHARED_EDITOR_RESOURCES:
        source = backend / "editor_resources" / name
        if standard[SERVICE + "editor_resources/" + name][1]["sha256"] != sha256_file(source):
            raise ValueError(f"Re-stage the standard engine with the current editor_resources/{name}")
    paint_dict_source = HERE.parents[1] / "docs" / BUNDLED_PAINT_FINISHES
    if standard[SERVICE + BUNDLED_PAINT_FINISHES][1]["sha256"] != sha256_file(paint_dict_source):
        raise ValueError(f"Re-stage the standard engine with the current docs/{BUNDLED_PAINT_FINISHES}")
    for name in LIVERY_GEOMETRY:
        source = HERE.parents[1] / "vehicle_geometry" / name
        if standard[SERVICE + "vehicle_geometry/" + name][1]["sha256"] != sha256_file(source):
            raise ValueError(f"Re-stage the standard engine with the current vehicle_geometry/{name}")
    for name in SUBJECT_MODEL_FILES:
        source = HERE.parents[1] / "subject_models" / name
        if standard[SERVICE + "subject_models/" + name][1]["sha256"] != sha256_file(source):
            raise ValueError(f"Re-stage the standard engine with the current subject_models/{name}")
    for name in H2_OVERLAYS:
        source = backend / "engine_profiles" / "vulkan" / name
        check_member(source)
        rel = SERVICE + name
        files[rel] = source, file_record(rel, source)
    files.pop(SERVICE + "editor_resources/native_readback_cached.py", None)
    overlay_vulkan_portrait_30k(files, backend)
    _protect_vulkan_h2_files(files, staging)
    assert_no_source_leaks(audit_file_map(files, label="vulkan-h2", require_app_core=True))
    write_json(staging / PROFILE, {"engine": "vulkan"})
    files[PROFILE] = staging / PROFILE, file_record(PROFILE, staging / PROFILE)
    for name in (SERVICE_CATALOG, UNIFIED_CATALOG):
        files.pop(name)
    add_nested_catalogs(files, staging)
    local = starter / "vulkan"
    local.mkdir()
    catalog = inventory_bytes([files[name][1] for name in sorted(files)])
    (local / "FILES.json").write_bytes(catalog)
    runtime_info, vk_overrides = runtime_for_h2(runtime, files)
    alt = {**identity, "schema_version": 1, "repo": manifest["repo"], "engine": "vulkan",
           "core_overrides": vk_overrides, "modules": {key: deepcopy(manifest["modules"][key])
                                              for key in ("prereq-webview2", "ai-models")}}
    alt["modules"]["runtime-base"] = runtime_info
    alt["modules"]["app-core"] = write_core(local, identity, files, set(vk_overrides), catalog)
    write_json(local / "manifest.json", alt)
    manifest["engine"] = "cuda"
    manifest["engine_variants"] = {"vulkan": {
        "manifest_sha256": sha256_file(local / "manifest.json"),
        "catalog_sha256": hashlib.sha256(catalog).hexdigest(),
    }}
