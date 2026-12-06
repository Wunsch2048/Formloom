"""Build the native upgrade wizard with the verified first-run package payload."""

import argparse
import json
from pathlib import Path
import subprocess
from hashlib import file_digest
import os

from build import ASSEMBLIES


HERE = Path(__file__).resolve().parent


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("starter", type=Path, help="use '-' for the installed launcher without payload")
    parser.add_argument("output", type=Path)
    parser.add_argument("--qa", action="store_true")
    args = parser.parse_args()
    starter = None if str(args.starter) == "-" else args.starter.resolve(strict=True)
    output = args.output.resolve()
    compiler = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    icon = HERE.parents[1] / "desktop/src-tauri/icons/icon.ico"
    command = [str(compiler), "/nologo", "/target:winexe", "/platform:x64", "/optimize+", "/codepage:65001",
               "/main:Formloom.Portable.Upgrade", f"/out:{output}", f"/win32icon:{icon}"]
    command.extend(f"/r:{name}.dll" for name in (*ASSEMBLIES, "Microsoft.CSharp"))
    if starter is not None:
        core = json.loads((starter / "manifest.json").read_bytes())["modules"]["app-core"]
        core_zip = starter / core["asset_name"]
        with core_zip.open("rb") as stream:
            if file_digest(stream, "sha256").hexdigest() != core["sha256"]:
                raise ValueError("Core digest does not match the packaged manifest")
        command.extend(f"/resource:{starter / name},{name}" for name in ("manifest.json", "FILES.json", core_zip.name))
    if args.qa:
        command.append("/define:FORMLOOM_UPGRADE_QA")
    command.extend(str(HERE / name) for name in ("Program.cs", "Wizard.cs", "Installer.cs", "Upgrade.cs", "UpgradePayload.cs"))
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
