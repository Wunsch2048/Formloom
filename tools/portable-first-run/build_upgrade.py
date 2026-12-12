"""Build the native upgrade wizard with the verified first-run package payload."""

import argparse
import json
from pathlib import Path
import subprocess
from hashlib import file_digest
import os

from build import ASSEMBLIES
from release_identity import from_manifest, sha


HERE = Path(__file__).resolve().parent


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("starter", type=Path, help="use '-' for the installed launcher without payload")
    parser.add_argument("output", type=Path)
    parser.add_argument("--qa", action="store_true")
    parser.add_argument("--payload", action="store_true", help="build the side-by-side upgrade data ZIP and its channel entry")
    args = parser.parse_args()
    starter = None if str(args.starter) == "-" else args.starter.resolve(strict=True)
    output = args.output.resolve()
    if args.payload:
        from zipfile import ZipFile, ZIP_STORED
        from release_identity import name_for
        if starter is None:
            parser.error("An upgrade payload needs a prepared starter")
        manifest = json.loads((starter / "manifest.json").read_bytes())
        core = manifest["modules"]["app-core"]
        selected = from_manifest(manifest)
        if "channel" not in core or sha(starter / "FILES.json") != core["catalog_sha256"]:
            raise ValueError("Starter inventory or software identity is missing")
        if sha(starter / core["asset_name"]) != core["sha256"]:
            raise ValueError("Core digest does not match the packaged manifest")
        if output.name != "formloom-upgrade-data-v" + name_for(selected) + ".zip":
            parser.error("Upgrade data filename must match its version identity")
        with ZipFile(output, "x", compression=ZIP_STORED) as zip_file:
            for name in ("manifest.json", "FILES.json", core["asset_name"]):
                zip_file.write(starter / name, name)
        asset = dict(**selected, asset_name=output.name, sha256=sha(output),
                     size_bytes=output.stat().st_size, catalog_sha256=core["catalog_sha256"],
                     core_sha256=core["sha256"])
        print(json.dumps(asset, ensure_ascii=False))
        return
    compiler = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    icon = HERE.parents[1] / "desktop/src-tauri/icons/icon.ico"
    command = [str(compiler), "/nologo", "/target:winexe", "/platform:x64", "/optimize+", "/codepage:65001",
               "/main:Formloom.Portable.Upgrade", f"/out:{output}", f"/win32icon:{icon}"]
    command.extend(f"/r:{name}.dll" for name in (*ASSEMBLIES, "Microsoft.CSharp"))
    if starter is not None:
        manifest = json.loads((starter / "manifest.json").read_bytes())
        from_manifest(manifest)
        core = manifest["modules"]["app-core"]
        if "channel" in core and sha(starter / "FILES.json") != core["catalog_sha256"]:
            raise ValueError("Starter inventory differs from packaged manifest")
        core_zip = starter / core["asset_name"]
        with core_zip.open("rb") as stream:
            if file_digest(stream, "sha256").hexdigest() != core["sha256"]:
                raise ValueError("Core digest does not match the packaged manifest")
        command.extend(f"/resource:{starter / name},{name}" for name in ("manifest.json", "FILES.json", core_zip.name))
    if args.qa:
        command.append("/define:FORMLOOM_UPGRADE_QA")
    command.extend(str(HERE / name) for name in ("Program.cs", "Wizard.cs", "EngineProbe.cs", "Installer.cs", "Upgrade.cs", "UpgradePayload.cs"))
    receipt = output.with_name("Formloom.Upgrade.exe.sha256")
    if starter is None and not args.qa:
        if output.name != "Formloom.Upgrade.exe":
            parser.error("Name the release installed helper Formloom.Upgrade.exe")
        receipt.unlink(missing_ok=True)
    subprocess.run(command, check=True)
    if starter is None and not args.qa:
        with output.open("rb") as stream:
            digest = file_digest(stream, "sha256").hexdigest()
        receipt.write_text(digest + "\n", encoding="ascii")


if __name__ == "__main__":
    main()
