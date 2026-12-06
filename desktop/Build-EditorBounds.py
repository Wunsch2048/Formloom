"""Append visible native bounds to the existing hit-mask asset."""
import gzip
import json
from pathlib import Path


HERE = Path(__file__).resolve().parent


def visible_box(record):
    vertices = record["vertices"]
    cutoff = 1 / 255
    points = [point[:2] for point in vertices if point[2] >= cutoff]
    for face in record["triangles"]:
        for a,b in zip(face, face[1:] + face[:1]):
            x,y = vertices[a], vertices[b]
            if (x[2] >= cutoff) == (y[2] >= cutoff):
                continue
            frac = (cutoff - x[2]) / (y[2] - x[2])
            points.append([x[axis] + frac * (y[axis] - x[axis]) for axis in (0,1)])
    if not points:
        return None
    x,y = zip(*points)
    return list(map(lambda v: round(v, 7), [min(x), min(y), max(x), max(y)]))


if __name__ == "__main__":
    geometry = HERE.parent / "backend/editor_resources/shape_geometry.json.gz"
    with gzip.open(geometry, "rt", encoding="utf8") as stream:
        meshes = json.load(stream)["shapes"]
    hit = HERE / "public/editor-hit.json"
    rows = json.loads(hit.read_bytes())
    aliases = {"2000": "2001", "3000": "3001"}
    assert {aliases.get(key,key) for key in rows} == set(meshes)
    for key,value in rows.items():
        rows[key] = value[:5] + [visible_box(meshes[aliases.get(key,key)])]
    hit.write_text(json.dumps(rows, ensure_ascii=False, separators=(",", ":")), encoding="utf8")
