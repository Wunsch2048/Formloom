"""Portable software identity and upgrade ordering."""
import hashlib
import json
from pathlib import Path
import re

MARKER = "release-identity.json"
VERSION = re.compile(r"(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})")


def identity(value):
    version = value.get("version")
    if not isinstance(version, str) or not VERSION.fullmatch(version):
        raise ValueError("Invalid three-part software version")
    channel, build = value.get("channel", "stable"), value.get("build", 0)
    if ("channel" in value) != ("build" in value) or type(build) is not int or not (
        channel == "stable" and build == 0 or channel == "preview" and 1 <= build <= 2147483647
    ):
        raise ValueError("Invalid software channel/build")
    return dict(version=version, channel=channel, build=build)


def order(value):
    value = identity(value)
    return (*map(int, value["version"].split(".")), value["channel"] == "stable", value["build"])


def name_for(value):
    value = identity(value)
    return value["version"] + (f"-preview-{value['build']}" if value["channel"] == "preview" else "")


def from_app(app, fallback=None):
    path = Path(app) / MARKER
    if fallback is not None and not path.exists() and not path.is_symlink():
        return identity({"version": fallback})
    result = json.loads(path.read_bytes())
    if set(result) != {"version", "channel", "build"}:
        raise ValueError("Incomplete software identity file")
    return identity(result)


def from_manifest(manifest):
    core = manifest["modules"]["app-core"]
    selected = identity({**core, "version": core["version"].removeprefix("v")})
    if ("version" in manifest and identity(manifest) != selected) or (
        ("channel" in manifest) != ("channel" in core)
    ):
        raise ValueError("Core and manifest software identity disagree")
    if "channel" in core:
        if core.get("asset_name") != "formloom-app-core-v" + name_for(selected) + ".zip":
            raise ValueError("Core filename and software identity disagree")
        for field in ("catalog_sha256", "sha256"):
            if not re.fullmatch(r"[a-f0-9]{64}", core.get(field, "")):
                raise ValueError(f"Core is missing {field}")
    return selected


def sha(path):
    with Path(path).open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def verify_transition(old, new, old_catalog, new_catalog, *, allow_local_preview=False):
    old_order, new_order = order(old), order(new)
    enter_preview = old["channel"] == "stable" and new["channel"] == "preview"
    if (enter_preview and not (allow_local_preview and new_order[:3] > old_order[:3])) or new_order < old_order:
        raise ValueError("A downgrade requires explicit rollback. Stable installations do not take previews.")
    if old == new and old_catalog != new_catalog:
        raise ValueError("The same version identity cannot denote different managed bytes")
