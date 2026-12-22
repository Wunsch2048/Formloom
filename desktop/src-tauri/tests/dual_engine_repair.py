"""Offline host repair acceptance, using a frozen H2 app + local runtime archive."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import shutil
import subprocess


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def check(args):
    source, dst = args.h2 / "app", args.output / "app"
    index = json.loads((source / "FILES.json").read_bytes())
    metadata = Path(__file__).resolve().parents[3] / "tools/portable-first-run"
    pins = json.loads((metadata / "runtime-vulkan.json").read_bytes())
    frozen = json.loads((args.h2 / "starter/manifest.json").read_bytes())["modules"]["runtime-base"]
    assert frozen["sha256"] == pins["sha256"]
    archive = args.h2 / "starter" / frozen["asset_name"]
    assert digest(archive) == pins["sha256"]
    args.output.mkdir(parents=True, exist_ok=False)
    data = args.output / "data"
    cache = data / "runtime-repair/cache"
    cache.mkdir(parents=True)
    shutil.copy2(archive, cache / pins["asset_name"])
    runtime = []
    for item in index["files"]:
        name = item["path"]
        if name.startswith(("service/prerequisites/", "service/unified/service/subject_models/weights/")):
            continue
        if name.startswith(("service/deps/", "service/unified/service/dependencies/")):
            runtime.append(item)
            continue
        target = dst / name
        assert target.resolve().is_relative_to(dst.resolve())
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source / name, target)
    assert len(runtime) == pins["file_count"]
    marker = dst / "engine-profile.json"
    if not marker.exists():
        marker.write_text('{"engine":"vulkan"}', encoding="utf8")
        index["files"].append(dict(path=marker.name, bytes=marker.stat().st_size, sha256=digest(marker)))
    (dst / "FILES.json").write_text(json.dumps(index, ensure_ascii=False), encoding="utf8")

    def repair(expected):
        r = subprocess.run([args.repair, dst, data], capture_output=True, timeout=300)
        message = r.stdout.decode("utf8", errors="replace")
        print(r.returncode, message, flush=True)
        if r.returncode != expected:
            raise AssertionError(message)
        assert not (dst / "service/deps/cuda").exists()
        assert not (cache / "formloom-runtime-base-v1.zip").exists()

    # An unrelated missing program file must prevent a partial runtime fix.
    core = dst / "service/unified/service/probe_vulkan.py"
    original = core.read_bytes()
    core.write_bytes(original + b"#")
    repair(1)
    assert not (dst / "service/deps/python/python.exe").exists()
    core.write_bytes(original)
    repair(0)
    for item in runtime:
        assert digest(dst / item["path"]) == item["sha256"], item["path"]
    repair(0)
    print(f"PASS {len(runtime)} Vulkan runtime entries; corrupt core refused; no CUDA")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    for field in ("h2", "repair", "output"):
        parser.add_argument("--" + field, type=Path, required=True)
    check(parser.parse_args())
