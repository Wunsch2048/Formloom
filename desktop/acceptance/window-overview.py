"""Assemble the six 1440×900 release-window screenshots for each tested theme."""

import json
import sys
from pathlib import Path

from PIL import Image, ImageOps


def write_overviews(folder: Path) -> None:
    audit = json.loads((folder / "audit.json").read_bytes())
    if not audit.get("complete") or audit["errors"] or audit["issues"]:
        raise ValueError("需要通过验收的发行窗口截图")
    for suffix, background in (("", "#ebece9"), ("-dark", "#171819")):
        width, height, gap = 864, 540, 12
        sheet = Image.new("RGB", (2 * width + 3 * gap, 3 * height + 4 * gap), background)
        for index in range(6):
            filename = f"{index + 1:02d}{suffix}-1440x900.png"
            with Image.open(folder / filename) as screen:
                if screen.size != (1440, 900):
                    raise ValueError(f"窗口尺寸不符：{filename}")
                tile = ImageOps.contain(screen.convert("RGB"), (width, height), Image.Resampling.LANCZOS)
            x = gap + (index % 2) * (width + gap)
            y = gap + (index // 2) * (height + gap)
            sheet.paste(tile, (x, y))
        sheet.save(folder / f"desktop-overview{suffix}.jpg", quality=94, subsampling=0)


if __name__ == "__main__":
    write_overviews(Path(sys.argv[1]))
