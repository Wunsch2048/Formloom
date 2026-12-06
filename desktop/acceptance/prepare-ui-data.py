"""Copy the accepted service fixture into a new directory for desktop regression."""
import json
import shutil
import sqlite3
import sys
from pathlib import Path

src = Path(sys.argv[1]).resolve(strict=True)
dest = Path(sys.argv[2]).resolve()
dest.mkdir(parents=True, exist_ok=False)
for name in ("jobs.sqlite3", "vinyl-library.sqlite3"):
    with (
        sqlite3.connect((src / name).as_uri() + "?mode=ro", uri=True) as old,
        sqlite3.connect(dest / name) as copy,
    ):
        old.backup(copy)

for name in ("assets", "artwork", "portrait-backings", "editor-artifacts", "jobs", "module-c", "face-exports", "project-exports"):
    if (src / name).is_dir():
        shutil.copytree(src / name, dest / name)

def relocate(value):
    if isinstance(value, dict):
        return {key: relocate(item) for key, item in value.items()}
    if isinstance(value, list):
        return [relocate(item) for item in value]
    if isinstance(value, str):
        path = value.replace(chr(92), "/")
        if path.startswith(src.as_posix() + "/"):
            return dest.as_posix() + path[len(src.as_posix()):]
    return value

with sqlite3.connect(dest / "jobs.sqlite3") as db:
    for job, result in db.execute("select id,result from jobs").fetchall():
        if not result:
            continue
        for name in ("final.json", "run.json"):
            record = dest / "jobs" / job / "output" / name
            if record.is_file():
                record.write_text(json.dumps(relocate(json.loads(record.read_bytes())), ensure_ascii=False), encoding="utf-8")
        db.execute("update jobs set result=? where id=?", (relocate(result), job))

