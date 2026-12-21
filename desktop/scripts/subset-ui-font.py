"""Usage: python subset-ui-font.py SC|HK path/to/variable.ttf (fonttools and brotli)."""
import sys
from pathlib import Path
from fontTools import subset
from fontTools.ttLib import TTFont

base = Path(__file__).resolve().parents[1]
region, source = sys.argv[1:]
assert region in ("SC", "HK")
font = TTFont(source)
assert "Noto Sans " + region in font["name"].getDebugName(1)
assert "Open Font License" in font["name"].getDebugName(13)
chars = set("设备余额設備餘額繁體中文简体中文香港臺灣軟體檔案收藏夾")
for folder in ["src/js", "src/styles", "lib", "src/*.html", "main.js"]:
    files = (base / folder).rglob("*") if (base / folder).is_dir() else base.glob(folder)
    for f in files:
        if f.suffix in (".js", ".cjs", ".html", ".css") and not f.name.endswith(".min.js"):
            chars.update(f.read_text("utf-8", errors="ignore"))
chars = {c for c in chars if 0x3000 <= ord(c) <= 0x9fff or 0xff01 <= ord(c) <= 0xff65}
options = subset.Options()
options.name_IDs += [13, 14, 16, 17]
subsetter = subset.Subsetter(options=options)
subsetter.populate(text="".join(sorted(chars)))
subsetter.subset(font)
font.flavor = "woff2"
dest = base / "src/fonts/noto" / ("ui-" + region.lower() + ".woff2")
dest.parent.mkdir(parents=True, exist_ok=True)
font.save(dest)
print(region, len(font.getBestCmap()), "codepoints,", dest.stat().st_size, "bytes")
