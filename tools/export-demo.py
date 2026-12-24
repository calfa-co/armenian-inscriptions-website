#!/usr/bin/env python3
"""Export the site as one standalone HTML file, for a demo.

    python3 tools/export-demo.py ../armenian-inscriptions-data OUT.html

The file holds the site's own HTML, CSS and JS plus the whole corpus
(compressed), read from a checkout of the data repository. It opens by double
click. Page scans and fonts are still loaded from the network. Corrections can
be tried out, but nothing is sent to GitHub.
"""
import base64, gzip, json, re, sys
from pathlib import Path

SITE = Path(__file__).resolve().parent.parent
DATA, OUT = Path(sys.argv[1]).resolve(), Path(sys.argv[2]).expanduser().resolve()

EXAMPLES = [  # address, label in the demo bar
    ('#/', 'Accueil'), ('#/browse', 'Liste'), ('#/notice/v5-n1', 'Notice relue'),
    ('#/notice/v5-n100', 'Relevé à confirmer'), ('#/notice/v2-n126', 'Relevé à choisir'),
    ('#/notice/v2-n124', 'Trois photos'), ('#/proofreading', 'Relecture'), ('#/data', 'Données'), ('#/about', 'À propos'),
]


def b64(path, mime):
    return f'data:{mime};base64,' + base64.b64encode(path.read_bytes()).decode()


def corpus():
    notices = [json.loads(line) for line in (DATA / 'notices.jsonl').open(encoding='utf-8')]
    for n in notices:
        n.pop('raw_text', None)
    ids = {n['id'] for n in notices}
    missing = [a for a, _ in EXAMPLES if '/notice/' in a and a.split('/')[-1] not in ids]
    if missing:
        sys.exit(f'examples not in the corpus: {missing}')
    corrections = json.loads((DATA / 'corrections.json').read_text(encoding='utf-8'))
    raw = json.dumps({'notices': notices, 'corrections': corrections}, ensure_ascii=False, separators=(',', ':'))
    return base64.b64encode(gzip.compress(raw.encode('utf-8'), 9)).decode()


# The demo answers the page's two data requests from the file itself, and stops
# at the point where the site would hand over to GitHub.
SHIM = """
window.RVW.live = null;
(() => {
  const real = window.fetch.bind(window);
  const corpus = (async () => {
    const bytes = Uint8Array.from(atob(document.getElementById('corpus').textContent), c => c.charCodeAt(0));
    return JSON.parse(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text());
  })();
  window.fetch = (u, o) => {
    const m = /(?:^|\\/)data\\/(notices|corrections)\\.json/.exec(String(u));
    if (m) return corpus.then(c => new Response(JSON.stringify(c[m[1]])));
    return /api\\.github\\.com/.test(String(u)) ? Promise.reject(new Error('demo')) : real(u, o);
  };
  const open = window.open.bind(window);
  window.open = (u, ...r) => /github\\.com.*issues\\/new/.test(String(u))
    ? (alert('Démo : sur le site, la correction s’ouvrirait ici dans GitHub. Rien n’a été envoyé.'), null) : open(u, ...r);
})();
"""

BAR_CSS = """
#demo{display:flex;gap:6px 22px;align-items:center;flex-wrap:wrap;padding:9px 22px;background:#1a1917;color:#b9b5ac;font:13px var(--ui)}
#demo a{color:#b9b5ac;text-decoration:none}
#demo a:hover,#demo a.on{color:#fff}
#demo b{font-weight:500;color:#fff}
@media (max-width:900px){#demo .ex{display:none}}
"""


def bar():
    ex = ''.join(f'<a class="ex" href="{i}" data-ex="{i}">{label}</a>' for i, label in EXAMPLES)
    return f'''<div id="demo"><b>Démo</b>{ex}</div>
<script>
(() => {{
  const mark = () => document.querySelectorAll('[data-ex]').forEach(a =>
    a.classList.toggle('on', (location.hash.split('?')[0] || '#/') === a.dataset.ex));
  mark(); setInterval(mark, 400);
}})();
</script>'''


def main():
    OUT.parent.mkdir(parents=True, exist_ok=True)
    data = corpus()
    html = (SITE / 'index.html').read_text(encoding='utf-8')
    css, config, notice, app = ((SITE / f).read_text(encoding='utf-8') for f in ('style.css', 'config.js', 'notice.js', 'app.js'))
    for f in sorted({m for m in re.findall(r'assets/[\w./-]+\.(?:png|jpg|svg)', html + app)}, key=len, reverse=True):
        path = SITE / f
        if not path.exists():
            continue
        mime = {'png': 'image/png', 'jpg': 'image/jpeg', 'svg': 'image/svg+xml'}[path.suffix[1:]]
        uri = b64(path, mime)
        html, app = html.replace(f, uri), app.replace(f, uri)

    # Images whose name is built at run time are looked up in a table.
    featured = {p.stem: b64(p, 'image/png') for p in sorted((SITE / 'assets' / 'featured').glob('*.png'))}
    call = 'assets/featured/${n.id}.png'
    assert app.count(call) == 1
    app = app.replace(call, '${FEATURED_PNG[n.id]}')
    config += f'\nconst FEATURED_PNG = {json.dumps(featured)};\n'

    page = re.sub(r'<link rel="stylesheet" href="style\.css[^>]*>',
                  lambda _: f'<style>\n{css}\n{BAR_CSS}</style>', html)
    inline = lambda js: '<script>\n' + js.replace('</script', '<\\/script') + '\n</script>\n'
    scripts = (f'<script type="application/octet-stream" id="corpus">{data}</script>\n'
               + inline(config + SHIM) + inline(notice) + inline(app))
    page, count = re.subn(r'<script src="config\.js.*</script>\s*$', lambda _: scripts, page, flags=re.S)
    assert count == 1 and 'href="style.css' not in page, 'index.html changed shape'
    page = page.replace('<header>', bar() + '\n<header>', 1)
    OUT.write_text(page, encoding='utf-8')
    print(f'{OUT}  {len(page.encode()) / 1e6:.1f} MB')


main()
