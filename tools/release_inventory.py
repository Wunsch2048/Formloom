"""Seal the three inventories derived from a final portable application tree."""
from hashlib import file_digest
import json
import os
from pathlib import Path
import re
from tempfile import NamedTemporaryFile
from zipfile import ZipFile


SERVICE = "service/unified/service/"
UNIFIED = "service/unified/"
SERVICE_CATALOG = SERVICE + "service-files.json"
UNIFIED_CATALOG = UNIFIED + "installation-files.json"
APP_CATALOG = "FILES.json"
HELPER = "service/native/Formloom.Upgrade.exe"
CATALOGS = {APP_CATALOG, SERVICE_CATALOG, UNIFIED_CATALOG}


def inventory_bytes(files):
    return (json.dumps({"schema": 1, "files": files}, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


def sha256_file(path):
    with path.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest()


def file_record(name, path):
    return {"path": name, "bytes": path.stat().st_size, "sha256": sha256_file(path)}


def check_member(path):
    if path.is_symlink() or getattr(path.lstat(), "st_file_attributes", 0) & 0x400:
        raise ValueError(f"Portable program tree contains a link: {path}")


def files_on_disk(app):
    check_member(app)
    found = {}
    for directory, folders, names in os.walk(app):
        parent = Path(directory)
        folders[:] = sorted(name for name in folders if name not in {"__pycache__", "post-work"})
        for folder in folders:
            check_member(parent / folder)
        for name in sorted(names):
            path = parent / name
            rel = path.relative_to(app).as_posix()
            if rel in CATALOGS or path.suffix.lower() in {".pyc", ".pyo"}:
                continue
            check_member(path)
            found[rel] = path, file_record(rel, path)
    return found


def install_catalog(path, records, *, verify):
    raw = inventory_bytes(records)
    if verify:
        if not path.is_file() or json.loads(path.read_bytes()) != json.loads(raw):
            raise ValueError(f"Inventory does not match the final package: {path}")
    else:
        path.parent.mkdir(parents=True, exist_ok=True)
        with NamedTemporaryFile(dir=path.parent, prefix=".seal-", delete=False) as temporary:
            temporary.write(raw)
            pending = Path(temporary.name)
        try:
            os.replace(pending, path)
        finally:
            pending.unlink(missing_ok=True)


def catalog_records(files):
    service = [{"path": name.removeprefix(SERVICE), "sha256": value["sha256"]}
               for name, (_, value) in sorted(files.items()) if name.startswith(SERVICE)]
    unified = {name.removeprefix(UNIFIED): value["sha256"]
               for name, (_, value) in sorted(files.items()) if name.startswith(UNIFIED)}
    return service, unified


def add_nested_catalogs(files, app, *, verify=False):
    # The unified catalog includes the actual service catalog. The app catalog
    # includes both, so every downstream artifact uses these same bytes.
    service, _ = catalog_records(files)
    service_path = app / SERVICE_CATALOG
    install_catalog(service_path, service, verify=verify)
    files[SERVICE_CATALOG] = service_path, file_record(SERVICE_CATALOG, service_path)
    _, unified = catalog_records(files)
    unified_path = app / UNIFIED_CATALOG
    install_catalog(unified_path, unified, verify=verify)
    files[UNIFIED_CATALOG] = unified_path, file_record(UNIFIED_CATALOG, unified_path)


def seal_app(app, *, verify=False):
    files = files_on_disk(app)
    add_nested_catalogs(files, app, verify=verify)
    install_catalog(app / APP_CATALOG, [files[name][1] for name in sorted(files)], verify=verify)
    return files


def require_helper_pin(host, helper_record):
    digest = helper_record["sha256"]
    marker = b"formloom-upgrade-helper-sha256:"
    pins = set(re.findall(marker + b"([0-9a-f]{64})", host.read_bytes()))
    if pins != {digest.encode("ascii")}:
        raise ValueError("Release executable is not pinned to the installed upgrade helper")


def verify_core(zip_path, expected):
    with ZipFile(zip_path) as bundle:
        names = bundle.namelist()
        if len(names) != len(expected) or set(names) != set(expected):
            raise ValueError("Offline core members do not match the final inventory")
        for name in names:
            with bundle.open(name) as member:
                if (bundle.getinfo(name).file_size != expected[name]["bytes"]
                        or file_digest(member, "sha256").hexdigest() != expected[name]["sha256"]):
                    raise ValueError(f"Offline core member differs from the final inventory: {name}")
