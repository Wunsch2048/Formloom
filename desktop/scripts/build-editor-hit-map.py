"""Refresh canvas selection geometry from the unified renderer's native mesh catalogue."""
import base64
import gzip
import json
import sys
from pathlib import Path

from PIL import Image, ImageDraw

catalog = json.loads(gzip.decompress(Path(sys.argv[1]).read_bytes()))["shapes"]
entries = {}
for key, shape in catalog.items():
    vertices = shape["vertices"]
    x, y = zip(*(v[:2] for v in vertices), strict=True)
    left, right, bottom, top = min(x), max(x), min(y), max(y)
    bitmap = Image.new("1", (32, 32))
    draw = ImageDraw.Draw(bitmap)
    coords = [(31*(vx-left)/max(right-left,.001), 31*(vy-bottom)/max(top-bottom,.001)) for vx, vy, *_ in vertices]
    for tri in shape["triangles"]:
        draw.polygon([coords[i] for i in tri], fill=1)
    entries[key] = [left, bottom, right, top, base64.b64encode(bitmap.tobytes()).decode("ascii")]
entries["2000"], entries["3000"] = entries["2001"], entries["3001"]
target = Path(__file__).resolve().parents[1] / "public" / "editor-hit.json"
target.parent.mkdir(exist_ok=True)
target.write_text(json.dumps(entries, separators=(",", ":")), encoding="utf-8")

