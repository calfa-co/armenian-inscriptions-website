#!/usr/bin/env python3
"""Cut the drawings shown on the home page out of their page scans.

    python3 tools/make-featured.py ../armenian-inscriptions-data v5-n48 v5-n26:4 …

Writes assets/featured/<id>.png: the ink alone, on a transparent ground, so
that the home page does not load a whole scan for one drawing. "id:4" also cuts
4 % off the top, where a box catches the line above. Needs Pillow.
"""
import io, json, re, sys, urllib.request
from pathlib import Path
from PIL import Image, ImageOps

SITE = Path(__file__).resolve().parent.parent
DATA = Path(sys.argv[1])
TRIM = {i: float(t or 0) for i, _, t in (a.partition(':') for a in sys.argv[2:])}
IDS = list(TRIM)
BASE = re.search(r'images: "([^"]+)"', (SITE / 'config.js').read_text()).group(1)
Image.MAX_IMAGE_PIXELS = None

notices = {n['id']: n for n in map(json.loads, (DATA / 'notices.jsonl').open(encoding='utf-8')) if n['id'] in IDS}
fixes = json.loads((DATA / 'corrections.json').read_text(encoding='utf-8'))
out = SITE / 'assets' / 'featured'
out.mkdir(exist_ok=True)
for i in IDS:
    crop = fixes[i]['crop']            # confirmed by a specialist, or it is not shown
    url = f"{BASE}/vol{notices[i]['volume']}/{crop['page']}.jpg"
    page = Image.open(io.BytesIO(urllib.request.urlopen(url).read())).convert('L')
    x1, y1, x2, y2 = crop['box']
    im = page.crop((x1, round(y1 + (y2 - y1) * TRIM[i] / 100), x2, y2))
    if im.width < 1000:
        im = im.resize((1000, round(im.height * 1000 / im.width)), Image.LANCZOS)
    paper = sorted(im.resize((60, 60)).tobytes())[int(3600 * .7)]     # most of a drawing is paper
    ink = im.point(lambda v: round(255 * min(1, max(0, (paper * .80 - v) / (paper * .42)))))
    box = ink.point(lambda v: 255 if v > 120 else 0).getbbox()
    png = Image.new('LA', im.size, 26); png.putalpha(ink)
    png.crop(box).save(out / f'{i}.png', optimize=True)
    print(i, png.crop(box).size, (out / f'{i}.png').stat().st_size // 1024, 'KB')
