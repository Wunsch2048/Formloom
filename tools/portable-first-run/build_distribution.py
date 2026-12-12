"""Stage a dual Windows installer, separate runtime asset and CUDA upgrade. Never upload."""
import argparse
import json
import shutil
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZIP_STORED, BadZipFile, ZipFile

from build import HERE, REPO, sha, write_json
from check_release_version import check_source, verify_candidate, vulkan_manifest
from distribution_checks import (
    RELEASES,
    SIGNED_FILES,
    check_public,
    checksum,
    filenames,
    release_notes,
    verify_local,
)
from release_identity import from_manifest, name_for
from release_inventory import check_member


def stage(image, runtime, dest):
    starter = image / "starter"
    manifest = json.loads((starter / "manifest.json").read_bytes())
    identity = from_manifest(manifest)
    check_source(identity["version"])
    if manifest.get("repo") != REPO or dest.exists() or dest.is_relative_to(image):
        raise ValueError("Use the official repository and a new output folder outside the installer")
    alt = vulkan_manifest(image, manifest)
    if alt is None:
        raise ValueError("The dual installer requires --vulkan-h2 at first-run build time")
    verify_candidate(image, manifest, identity)
    rt = alt["modules"]["runtime-base"]
    if sha(runtime) != rt["sha256"] or runtime.stat().st_size != rt["size_bytes"]:
        raise ValueError("The release requires the original frozen H2 runtime ZIP")
    slug = name_for(identity)
    names = filenames(identity)
    notes = release_notes(identity["version"])
    # Copy only the explicitly named portable files. No caches, installed app,
    # test data or engine runtime is allowed to enter this first download.
    members = ["Formloom.exe", "THIRD-PARTY-NOTICES.txt", "starter/Formloom.Setup.exe"]
    for folder, channel in (("starter", manifest), ("starter/vulkan", alt)):
        members += [folder + "/" + name for name in
                    ("manifest.json", "FILES.json", channel["modules"]["app-core"]["asset_name"])]
    dest.mkdir(parents=True)
    output = dest / names["installer"]
    with ZipFile(output, "x", compression=ZIP_DEFLATED) as bundle:
        for name in members:
            source = image / name
            check_member(source)
            bundle.write(source, name, compress_type=ZIP_STORED if name.endswith(".zip") else ZIP_DEFLATED)
    with ZipFile(output) as bundle:
        if bundle.namelist() != members or bundle.testzip() is not None:
            raise ValueError("Windows installer readback failed")
    asset = dest / rt["asset_name"]
    shutil.copyfile(runtime, asset)
    if sha(asset) != rt["sha256"]:
        raise ValueError("Staged runtime changed")
    # Older native upgraders accept exactly the three CUDA files. The separate
    # 1.4 migration wizard embeds these same bytes; never include the H2 core.
    upgrade_tool = [sys.executable, "-B", str(HERE / "build_upgrade.py"), str(starter)]
    raw = subprocess.check_output([*upgrade_tool, str(dest / names["upgrade_data"]), "--payload"])
    manifest["upgrade_data"] = json.loads(raw)
    subprocess.run([*upgrade_tool, str(dest / names["standalone_upgrade"])], check=True, stdout=sys.stderr)
    shutil.copyfile(output, dest / names["installer_alias"])
    for key, name in names.items():
        file = dest / name
        if key != "upgrade_data":
            manifest[key] = {"asset_name": name, "sha256": sha(file), "size_bytes": file.stat().st_size}
        info = manifest[key]
        if identity["channel"] == "stable":
            info["release_tag"] = f"v{slug}"
            info["download_url"] = f"{RELEASES}/download/v{slug}/{name}"
        if key in SIGNED_FILES:
            (dest / (name + ".sha256")).write_bytes(checksum(info))
    core = manifest["modules"]["app-core"]
    core.update(notes)
    if identity["channel"] == "stable":
        manifest["installer"]["release_page"] = RELEASES + "/latest"
        core["release_tag"] = f"v{slug}"
    manifest["updated_at"] = datetime.now(UTC).isoformat(timespec="seconds")
    manifest["engine_variants"]["vulkan"]["runtime"] = rt
    # Only a fully verified local set gets a channel manifest. Publishing is
    # always separate and requires --check-public after assets are available.
    verify_local(dest, manifest)
    write_json(dest / "manifest.json", manifest)
    print(json.dumps({"identity": identity, "runtime": rt, "public_checked": False,
                      **{key: manifest[key] for key in names}}, ensure_ascii=False))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--verify-local", type=Path, metavar="DIST", help="Read back staged release files offline")
    mode.add_argument("--check-dependencies", type=Path, metavar="DIST",
                      help="Verify public runtime, model and WebView2 assets without publishing")
    mode.add_argument("--check-public", type=Path, metavar="DIST",
                      help="Require stable/0 and all public assets before switching Latest or the update channel")
    parser.add_argument("image", type=Path, nargs="?")
    parser.add_argument("runtime", type=Path, nargs="?")
    parser.add_argument("dest", type=Path, nargs="?")
    args = parser.parse_args()
    folder = args.verify_local or args.check_dependencies or args.check_public
    if folder:
        if args.image or args.runtime or args.dest:
            parser.error("Use a single DIST argument when checking an existing distribution")
        manifest = verify_local(folder.resolve(strict=True))
        checked = [] if args.verify_local else check_public(manifest, dependencies_only=bool(args.check_dependencies))
        print(json.dumps({"identity": from_manifest(manifest), "verified_assets": checked,
                          "public_checked": bool(args.check_public)}))
    else:
        if not (args.image and args.runtime and args.dest):
            parser.error("Specify the installer image, pinned H2 runtime and a new destination directory")
        stage(args.image.resolve(strict=True), args.runtime.resolve(strict=True), args.dest.resolve())


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, BadZipFile, subprocess.SubprocessError) as error:
        sys.exit(f"Distribution check failed: {error}")
