'use strict';

// Checking the drawings and the photographs one printed page at a time. Loaded only
// by tools/proofread.py, between notice.js and app.js. It uses their functions, and
// every choice goes to the data repository on this computer.
//
// This tool is not published: the site's own files know nothing of it, and it hooks
// itself into them (see the end of the file).
//
//   #/pages                     what is left, by volume
//   #/page/<scan>?q=…&vol=…     one page, or one plate of photographs
//
// A box is { box, ids, src }: a rectangle on the scan, the notices it belongs to, and
// where it comes from: 'found' (outlined beforehand), 'set' (recorded for a notice) or
// 'drawn' (outlined here, and not saved until it is given to a notice).

(() => {
  const QUEUES = {
    choose: ['Drawings to choose', 'the page has drawings, none given to a notice'],
    auto: ['Drawings matched automatically', 'given in reading order, to be confirmed'],
    none: ['No drawing found', 'is there one that was missed?'],
    photos: ['Photographs', 'the plates at the end of the volume'],
  };
  const kindOf = q => q === 'photos' ? 'photographs' : 'drawings';

  // ---------------------------------------------------------------- the views
  document.querySelector('nav.top').insertAdjacentHTML('beforeend', '<a href="#/pages" data-nav="pages">By page</a>');
  document.querySelector('main').insertAdjacentHTML('beforeend', `
    <section class="view page" id="v-pages" hidden>
      <div class="side"><div class="side-t"><h1>By page</h1>
        <p class="lead">Drawings and photographs, checked one page at a time.</p></div>
        <div class="side-x" id="pg-about"></div></div>
      <div class="body"><h2>What needs checking</h2><table class="tbl pg-table" id="pg-table"></table></div>
    </section>
    <section class="view" id="v-page" hidden></section>`);
  const steps = document.querySelector('#v-proofreading .steps');
  if (steps) steps.innerHTML = `<li><b>Correct</b>Open a notice and press Proofread, or check a whole page with <a href="#/pages">By page</a>.</li>
    <li><b>Saved</b>Every change is written to the data repository on this computer.</li>
    <li><b>Published</b>Commit and push the data repository when you are done.</li>`;

  // ---------------------------------------------------------------- state
  let INFO = null, CHECKED = { drawings: {}, photographs: {} }, UNDO = 0, GIT = null;
  let IX = null, PHOTOS = null, W = null;
  const DRAFTS = new Map();   // scan → boxes outlined here and given to no notice yet
  const HIDDEN = new Map();   // scan → found boxes adjusted or set aside, this session only
  const OPEN = new Set();     // notices whose drawing is deliberately left open
  const at = (map, k, make) => map.get(k) || map.set(k, make()).get(k);

  let READY = null;
  const ready = () => READY || (READY = (async () => {
    INFO = await (await fetch('/api/pages')).json();
    CHECKED = INFO.checked; UNDO = INFO.undo;
    askGit(); setInterval(askGit, 6e5);
  })());
  async function askGit() {
    try { GIT = await (await fetch('/api/git')).json(); } catch (_) { return; }
    if (VIEWNAME === 'pages') about();
    if (VIEWNAME === 'page' && W) warn();
  }

  // ---------------------------------------------------------------- pages
  const volOf = pid => pid.split('_')[1];
  const byPid = (a, b) => volOf(a) - volOf(b) || a.localeCompare(b);
  const numKey = n => parseInt(pub(n, 'numero'), 10) || 1e6;
  const byNum = (a, b) => numKey(a) - numKey(b) || pub(a, 'numero').localeCompare(pub(b, 'numero'));

  function index() {
    if (IX) return IX;
    const text = new Map(), plates = new Set(Object.keys(INFO.plates)), found = new Map(), geo = new Map();
    for (const n of NOTICES) {
      for (const p of n.pages) at(text, p, () => []).push(n);
      const d = n.divan_picture;
      for (const b of (d && d.boxes) || []) {
        plates.add(b.page); at(found, b.page, () => []).push(b);
        if (d.geometry[b.page]) geo.set(b.page, d.geometry[b.page]);
      }
    }
    for (const c of Object.values(CORR)) for (const [p, v] of Object.entries(c.photos || {})) {
      plates.add(p); if (!geo.has(p)) geo.set(p, { width: v.width, height: v.height });
    }
    for (const [p, v] of Object.entries(INFO.plates)) if (v.width && !geo.has(p)) geo.set(p, { width: v.width, height: v.height });
    const q = { choose: [], auto: [], none: [], photos: [...plates].sort(byPid) };
    for (const [p, list] of text) {
      list.sort(byNum);
      const own = list.filter(n => n.pages[0] === p);
      if (!own.length && plates.has(p)) { text.delete(p); continue; }   // a plate that a notice cites
      q[own.some(n => n.yolo_pairing === 'ambiguous') ? 'choose' : own.some(n => n.yolo_pairing === 'auto') ? 'auto' : 'none'].push(p);
    }
    for (const k of ['choose', 'auto', 'none']) q[k].sort(byPid);
    return IX = { text, plates, found, geo, q };
  }
  const textPages = n => n.pages.filter(p => index().text.has(p));

  // Who has which photograph, on every plate.
  function photoIndex() {
    if (PHOTOS) return PHOTOS;
    PHOTOS = new Map();
    for (const n of NOTICES) if (n.divan_picture || (CORR[n.id] || {}).photos)
      for (const b of photosOf(n)) at(PHOTOS, b.page, () => []).push({ n, b });
    return PHOTOS;
  }

  const isDone = (pid, q) => {
    if (CHECKED[kindOf(q)][pid]) return true;
    if (q === 'photos') return false;
    const own = index().text.get(pid).filter(n => n.pages[0] === pid);
    return !!own.length && own.every(n => cropState(n) === 'human');
  };
  const pagesIn = (q, vol) => index().q[q].filter(p => !vol || volOf(p) === vol);
  const link = (pid, q, vol) => `#/page/${encodeURIComponent(pid)}?q=${q}${vol ? `&vol=${vol}` : ''}`;
  const toDo = (q, vol) => pagesIn(q, vol).find(p => !isDone(p, q));

  // ---------------------------------------------------------------- overview
  async function overview() {
    await ready();
    if (VIEWNAME !== 'pages') return;
    const cell = (q, vol) => {
      const l = pagesIn(q, vol), d = l.filter(p => isDone(p, q)).length;
      if (!l.length) return '<td class="r void">–</td>';
      const text = `${fmtN(d)} / ${fmtN(l.length)}`;
      return `<td class="r"><a href="${link(toDo(q, vol) || l[0], q, vol)}" class="${d === l.length ? 'pg-all' : ''}">${text}</a></td>`;
    };
    $('#pg-table').innerHTML = `<thead><tr><th>Pages checked</th>${Object.values(QUEUES).map(([t, s]) =>
      `<th class="r" title="${s}">${t}</th>`).join('')}</tr></thead><tbody>
      ${VOLS().map(v => `<tr><td><b>${roman(v)}</b> <span class="small">${esc((VOL_EN[v] || [''])[0])}</span></td>
        ${Object.keys(QUEUES).map(q => cell(q, v)).join('')}</tr>`).join('')}
      <tr><td><b>All volumes</b></td>${Object.keys(QUEUES).map(q => cell(q, '')).join('')}</tr></tbody>`;
    about();
  }

  const behind = () => GIT && GIT.behind ? `<p class="pg-warn">${GIT.behind} commit${GIT.behind > 1 ? 's' : ''} on GitHub
    ${GIT.behind > 1 ? 'are' : 'is'} not in your copy of the data. Run <code>git pull</code> in <code>${esc(INFO.folder)}</code>.</p>` : '';
  function about() {
    if (!INFO) return;
    $('#pg-about').innerHTML = `${behind()}
      <p>Every choice is saved at once in <code>${esc(INFO.folder)}</code>, under the name ${esc(INFO.by)}.
        ${GIT && GIT.uncommitted ? `${fmtN(GIT.uncommitted)} notice${GIT.uncommitted > 1 ? 's are' : ' is'} changed and not committed.` : ''}</p>
      <h2>On a page</h2>
      <p>Select a box, then the notice it belongs to, or type its number. Drag across the page to outline an image that was missed.
        When everything is right, press Enter.</p>
      <h2>Keys</h2>
      <dl class="pg-keys">${KEYS.map(([k, t]) => `<dt>${k.split(' ').map(x => `<kbd>${x}</kbd>`).join(' ')}</dt><dd>${t}</dd>`).join('')}</dl>`;
  }
  const KEYS = [['Enter', 'All correct: go to the next page'], ['0–9', 'Number of the notice, then Enter'], ['+', 'One more notice for the same image'],
    ['↑ ↓', 'Previous or next box'], ['← →', 'Previous or next page'], ['Delete', 'Not this notice’s; again to remove the box'],
    ['R', 'Turn a photograph'], ['Z', 'Whole page or full width'], ['⌘Z', 'Undo'], ['Esc', 'Select nothing']];

  // ---------------------------------------------------------------- one page
  const size = src => new Promise((ok, no) => {
    const im = new Image();
    im.onload = () => ok({ width: im.naturalWidth, height: im.naturalHeight });
    im.onerror = () => no(new Error('the scan could not be loaded'));
    im.src = src;
  });

  async function open(r) {
    await ready();
    const pid = r.arg, ix = index(), vol = r.params.get('vol') || '';
    let q = r.params.get('q');
    if (!QUEUES[q] || (q === 'photos' ? !ix.plates.has(pid) : !ix.text.has(pid)))
      q = ix.text.has(pid) ? Object.keys(ix.q).find(k => k !== 'photos' && ix.q[k].includes(pid)) : ix.plates.has(pid) ? 'photos' : null;
    if (!q) return go('#/pages');
    const w = W = { pid, q, vol, kind: kindOf(q), sel: null, want: null, msg: '', geo: null };
    document.querySelector('nav.top [data-nav=pages]').classList.add('on');
    try {
      w.geo = (q === 'photos' ? ix.geo.get(pid) : ix.text.get(pid).map(n => n.page_geometry[pid]).find(Boolean)) || await size(q === 'photos' ? photoURL(pid) : pageURL(pid));
    } catch (e) { w.msg = `${pid}: ${e.message}.`; w.geo = { width: 2550, height: 3300 }; }
    if (W !== w || VIEWNAME !== 'page') return;
    w.frame = q === 'photos' ? [0, 0, w.geo.width, w.geo.height] : pageFrame(w.geo);
    frame();
    const first = boxes().find(b => !b.ids.length) || (q === 'photos' ? boxes()[0] : null);
    if (first && !isDone(pid, q)) w.sel = key(first);
    draw();
    const nx = near(1); if (nx) new Image().src = q === 'photos' ? photoURL(nx) : pageURL(nx);
  }

  const key = b => b.box.join();
  const same = (list, box, t) => list.find(o => overlap(o.box, box) > t);

  function boxes() {
    const { pid, q } = W, ix = index(), out = [], hidden = HIDDEN.get(pid) || new Set();
    if (q === 'photos') {
      for (const { n, b } of photoIndex().get(pid) || []) {
        let o = out.find(x => key(x) === key(b));
        if (!o) out.push(o = { ...b, angle: b.angle || 0, ids: [], notes: {}, src: 'set' });
        o.ids.push(n.id); o.notes[n.id] = b.match === 'checked' ? '' : PHOTO_NOTE[b.match] ? PHOTO_NOTE[b.match](b) : 'matched automatically';
        o.checked = (o.checked ?? true) && b.match === 'checked';
      }
      for (const b of [...(INFO.plates[pid] || { boxes: [] }).boxes, ...(ix.found.get(pid) || [])]) {
        const o = same(out, b.box, .5);
        if (!o && !hidden.has(key(b))) out.push({ ...b, angle: b.angle || 0, ids: [], src: 'found' });
      }
    } else {
      const own = ix.text.get(pid).find(n => n.pages[0] === pid);
      for (const b of (own && own.yolo_boxes) || []) out.push({ box: b.box, ids: [], src: 'found' });
      const has = ix.text.get(pid).map(n => [n, effCrop(n)]).filter(([, c]) => c && c.page === pid);
      const later = has.filter(([n, c]) => { const o = out.find(x => key(x) === c.box.join()); if (o) o.ids.push(n.id); return !o; });
      for (const [n, c] of later) {
        let o = out.find(x => key(x) === c.box.join());
        if (!o) {
          o = same(out.filter(x => x.src === 'found' && !x.ids.length), c.box, .6);
          if (o) Object.assign(o, { box: c.box, src: 'set' }); else out.push(o = { box: c.box, ids: [], src: 'set' });
        }
        o.ids.push(n.id);
      }
      for (let i = out.length - 1; i >= 0; i--) if (!out[i].ids.length && hidden.has(key(out[i]))) out.splice(i, 1);
    }
    for (const b of DRAFTS.get(pid) || []) if (!out.some(o => key(o) === key(b))) out.push({ ...b, ids: [], src: 'drawn' });
    return inOrder(out);
  }
  // Row by row, left to right.
  function inOrder(list) {
    const rows = [];
    for (const b of [...list].sort((a, c) => a.box[1] - c.box[1])) {
      const r = rows.find(l => b.box[1] < l[0].box[1] + .5 * (l[0].box[3] - l[0].box[1]));
      if (r) r.push(b); else rows.push([b]);
    }
    return rows.flatMap(r => r.sort((a, c) => a.box[0] - c.box[0]));
  }

  // ---------------------------------------------------------------- saving
  // One after the other, each worked out from what the one before it left.
  let CHAIN = Promise.resolve();
  const act = make => (CHAIN = CHAIN.then(async () => {
    const w = W, body = make();
    if (!body) return null;
    w.sure = false;
    let d;
    try {
      const r = await fetch(body.url || '/api/save', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ page: w.pid, kind: w.kind, ...body }) });
      d = await r.json();
    } catch (_) { d = { error: 'Not saved: tools/proofread.py does not answer. Is it still running?' }; }
    if (d.error) { w.msg = d.error; if (W === w) draw(); return null; }
    for (const [id, c] of Object.entries(d.corrections)) {
      if (c) CORR[id] = c; else delete CORR[id];
      HAY.delete(id);
    }
    CHECKED = d.checked; UNDO = d.undo; PHOTOS = null; w.msg = '';
    return d;
  }).catch(e => { if (W) { W.msg = `Not saved: ${e.message}`; draw(); } return null; }));

  const cropOn = (n, b, status) => ({ id: n.id, crop: { page: W.pid, box: b.box }, crop_status: status });
  // Without a record, a notice falls back on the automatic match, when it has one.
  const cropOff = n => ({ id: n.id, crop: null, crop_status: n.yolo_box ? 'rejected' : 'unreviewed' });

  const autoHere = n => ((n.divan_picture || {}).boxes || []).some(b => b.page === W.pid && PHOTO_OK.includes(b.match));
  const photosHere = n => photosOf(n).filter(b => b.page === W.pid);
  const clean = b => Object.fromEntries(['box', 'angle', 'plate', 'number', 'letter', 'bis'].filter(k => b[k] != null && b[k] !== false).map(k => [k, b[k]]));
  const photosAre = (n, list) => ({ id: n.id, photos: { [W.pid]: list.length || autoHere(n)
    ? { width: W.geo.width, height: W.geo.height, boxes: list.map(clean) } : null } });

  const noDraft = k => DRAFTS.set(W.pid, (DRAFTS.get(W.pid) || []).filter(d => key(d) !== k));
  const N = id => BYID.get(id);

  function give(k, notices, add = false) {
    let from = null;
    return act(() => {
      const b = boxes().find(x => key(x) === k);
      if (!b) return null;
      from = b;
      const ids = notices.map(n => n.id), out = add ? [] : b.ids.filter(id => !ids.includes(id)), put = ids.filter(id => !b.ids.includes(id));
      const changes = W.q === 'photos'
        ? [...out.map(id => photosAre(N(id), photosHere(N(id)).filter(x => key(x) !== k))), ...put.map(id => photosAre(N(id), [...photosHere(N(id)), b]))]
        : [...out.map(id => cropOff(N(id))), ...put.map(id => cropOn(N(id), b, b.src === 'found' ? 'accepted' : 'corrected'))];
      return changes.length ? { changes } : null;
    }).then(d => {
      if (d) { noDraft(k); notices.forEach(n => OPEN.delete(n.id)); }
      W.want = null;
      // On to the next drawing without a notice; a photograph stays, to be compared.
      if (d && W.q !== 'photos') {
        const l = boxes(), i = l.findIndex(x => key(x) === k), nx = [...l.slice(i + 1), ...l.slice(0, i + 1)].find(x => !x.ids.length);
        W.sel = nx ? key(nx) : null;
      }
      draw(true);
      return from;
    });
  }

  function takeOff(k) {
    const b = boxes().find(x => key(x) === k);
    if (!b) return;
    if (!b.ids.length) {                     // nobody's: remove the box itself
      noDraft(k);
      at(HIDDEN, W.pid, () => new Set()).add(k);
      W.sel = null;
      return draw();
    }
    act(() => ({ changes: b.ids.map(id => W.q === 'photos'
      ? photosAre(N(id), photosHere(N(id)).filter(x => key(x) !== k)) : cropOff(N(id))) })).then(() => draw());
  }

  function adjust(k, change) {
    const b = boxes().find(x => key(x) === k), now = { ...b, ...change };
    if (!b || (key(now) === k && now.angle === b.angle)) return draw();
    W.sel = key(now);
    if (!b.ids.length) {
      noDraft(k);
      at(HIDDEN, W.pid, () => new Set()).add(k);
      DRAFTS.get(W.pid).push(clean(now));
      return draw();
    }
    act(() => ({ changes: b.ids.map(id => W.q === 'photos'
      ? photosAre(N(id), photosHere(N(id)).map(x => key(x) === k ? { ...x, ...change } : x)) : cropOn(N(id), now, 'corrected')) }))
      .then(d => { if (d) at(HIDDEN, W.pid, () => new Set()).add(k); else W.sel = k; draw(); });
  }

  // What checking the page will record for the notices nobody has settled yet.
  function remaining() {
    if (W.q === 'photos')
      return [...new Set((photoIndex().get(W.pid) || []).map(x => x.n))]
        .filter(n => !((CORR[n.id] || {}).photos || {})[W.pid]).map(n => photosAre(n, photosHere(n)));
    return index().text.get(W.pid).map(n => {
      const c = effCrop(n);
      if (cropState(n) === 'human' || OPEN.has(n.id)) return null;
      if (c) return c.page === W.pid ? { id: n.id, crop: c, crop_status: 'accepted' } : null;
      return textPages(n).pop() === W.pid ? { id: n.id, crop: null, crop_status: 'rejected' } : null;
    }).filter(Boolean);
  }
  function validate() {
    const lost = boxes().find(b => b.src === 'drawn');
    if (lost) {
      W.sel = key(lost);
      W.msg = 'The box you outlined belongs to no notice and would be lost. Give it one, or press Delete.';
      return draw(true);
    }
    // Boxes left over and notices left without a drawing: most likely the page is not finished.
    const free = W.q === 'photos' ? 0 : boxes().filter(b => !b.ids.length).length, none = remaining().filter(c => c.crop_status === 'rejected').length;
    if (free && none && !W.sure) {
      W.sure = true;
      W.msg = `${some(free, 'box is', 'boxes are')} given to no notice. If that is right, press Enter again: ${some(none, 'notice')} will be marked as having no drawing.`;
      return draw();
    }
    act(() => ({ changes: remaining(), checked: true })).then(d => {
      if (!d) return;
      const next = near(1, true);
      if (next) go(link(next, W.q, W.vol)); else go('#/pages');
    });
  }
  const undo = () => act(() => ({ url: '/api/undo' })).then(d => {
    if (!d) return;
    if (d.page && (d.page !== W.pid || d.kind !== W.kind)) go(link(d.page, d.kind === 'photographs' ? 'photos' : '', W.vol));
    else { if (W.sel && !boxes().some(b => key(b) === W.sel)) W.sel = null; draw(); }
  });

  // The next page of the queue; with `open`, the next one still to check, from the start again at the end.
  function near(d, open = false) {
    const l = pagesIn(W.q, W.vol), i = l.indexOf(W.pid);
    if (!open) return l[i + d];
    return [...l.slice(i + 1), ...l.slice(0, Math.max(i, 0))].find(p => !isDone(p, W.q));
  }

  // ---------------------------------------------------------------- the page on screen
  function frame() {
    const { pid, q, vol, geo } = W, src = q === 'photos' ? photoURL(pid) : pageURL(pid), first = q !== 'photos' && index().text.get(pid)[0];
    $('#v-page').innerHTML = `<div class="pg">
      <div class="pg-bar">
        <a class="b" href="#/pages">${ICON.left}All pages</a>
        <div class="pg-title"><b>${volShort(volOf(pid))}${first ? `, p. ${esc(pub(first.pages[0] === pid ? first : index().text.get(pid).find(n => n.pages[0] === pid) || first, 'page'))}` : ', plate'}</b>
          <span>scan ${+pid.split('_')[2] || esc(pid)} · ${QUEUES[q][0]}</span></div>
        <div class="nt-steps"><button class="b b-icon" data-go="-1" aria-label="Previous page" ${near(-1) ? '' : 'disabled'}>${ICON.left}</button>
          <span data-count></span><button class="b b-icon" data-go="1" aria-label="Next page" ${near(1) ? '' : 'disabled'}>${ICON.right}</button></div>
        <div class="seg2" data-zoom><button data-z="fit">Whole page</button><button data-z="width">Width</button></div>
        <a class="b b-bare" href="${src}" target="_blank" rel="noopener">Full scan</a>
        <button class="b" data-undo>Undo</button>
      </div>
      <div class="pg-view"><div class="pg-stage">${cropWin(geo, pid, W.frame, src, `Scan ${pid}`)}<div class="pg-boxes ${q === 'photos' ? '' : 'pg-text'}"></div></div></div>
      <aside class="pg-side"><div class="pg-pick"></div><div class="pg-cards"></div>
        <div class="pg-foot"><div data-warn></div><p class="pg-msg" role="alert"></p><p class="pg-sum"></p>
          <div class="pg-act"><button class="b b-main" data-ok></button><button class="b b-bare" data-reopen>Mark as not checked</button></div></div></aside>
    </div>`;
    const el = $('#v-page'), on = (s, f) => el.querySelectorAll(s).forEach(b => { b.onclick = e => { b.blur(); f(b, e); }; });
    on('[data-go]', b => step(+b.dataset.go));
    on('[data-z]', b => setZoom(b.dataset.z));
    on('[data-undo]', undo);
    on('[data-ok]', validate);
    on('[data-reopen]', () => act(() => ({ checked: false })).then(() => draw()));
    wireStage(el.querySelector('.pg-view'), el.querySelector('.pg-stage'));
    warn();
  }
  const warn = () => { const w = $('#v-page [data-warn]'); if (w) w.innerHTML = behind(); };
  const step = d => { const p = near(d); if (p) go(link(p, W.q, W.vol)); };

  function setZoom(z) {
    const v = $('.pg-view'), s = $('.pg-stage'), w = W.frame[2] - W.frame[0], h = W.frame[3] - W.frame[1];
    if (!v) return;
    if (typeof z === 'string') pref('pages.zoom', z);
    W.zoom = z;
    const W1 = v.clientWidth - 40, H1 = v.clientHeight - 40;
    W.scale = z === 'fit' ? Math.min(W1 / w, H1 / h) : z === 'width' ? W1 / w : z;
    s.style.width = `${w * W.scale}px`;
    document.querySelectorAll('#v-page [data-z]').forEach(b => b.classList.toggle('on', b.dataset.z === z));
  }

  const names = b => b.ids.map(id => pub(N(id), 'numero')).join(', ');
  function drawBoxes(list, scroll) {
    const host = $('.pg-boxes'), area = b => (b.box[2] - b.box[0]) * (b.box[3] - b.box[1]);
    host.innerHTML = [...list].sort((a, b) => area(b) - area(a)).map(b => {     // the smaller above the larger
      const on = key(b) === W.sel;
      return `<div class="pg-box ${b.ids.length ? '' : 'free'} ${on ? 'on' : ''}" data-k="${key(b)}" style="${boxStyle(b.box, W.frame)}"><b>${esc(names(b)) || '?'}</b>${
        on ? ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].map(h => `<span class="hd" data-h="${h}"></span>`).join('') : ''}</div>`;
    }).join('');
    const on = scroll && host.querySelector('.on');
    if (on && W.zoom !== 'fit') on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function draw(scroll = false) {
    if (VIEWNAME !== 'page' || !W || !W.frame) return;
    const el = $('#v-page'), list = boxes(), done = isDone(W.pid, W.q), all = pagesIn(W.q, W.vol);
    if (W.scale == null) setZoom(pref('pages.zoom') || 'fit');
    if (W.sel && !list.some(b => key(b) === W.sel)) W.sel = null;
    drawBoxes(list, scroll);
    const cards = el.querySelector('.pg-cards'), top = cards.scrollTop;
    el.querySelector('.pg-pick').innerHTML = pickBar(list);
    cards.innerHTML = W.q === 'photos' ? photoCards(list) : drawingCards(list);
    cards.scrollTop = top;
    const sel = cards.querySelector('.pg-card.on');
    if (sel) sel.scrollIntoView({ block: 'nearest' });
    el.querySelector('[data-count]').textContent = `${fmtN(all.filter(p => isDone(p, W.q)).length)} of ${fmtN(all.length)} checked`;
    el.querySelector('[data-undo]').disabled = !UNDO;
    el.querySelector('.pg-msg').textContent = W.msg;
    el.querySelector('.pg-sum').innerHTML = summary(list, done);
    el.querySelector('[data-ok]').innerHTML = `${ICON.check}${done && !remaining().length ? 'Next page' : 'All correct, next page'}`;
    el.querySelector('[data-reopen]').hidden = !CHECKED[W.kind][W.pid];
    wireSide(el, list);
  }

  const some = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
  function summary(list, done) {
    const free = list.filter(b => !b.ids.length).length, c = CHECKED[W.kind][W.pid];
    const say = [];
    if (W.q === 'photos') {
      say.push(`${some(list.length - free, 'photograph')} given to a notice${free ? `, ${free} to none` : ''}.`);
    } else {
      const l = index().text.get(W.pid), none = l.filter(n => state(n).k === 'none' || state(n).k === 'willnone').length;
      say.push(`${some(list.length - free, 'drawing')} given to a notice; ${some(none, 'notice')} without a drawing.`);
      if (free) say.push(`${some(free, 'box', 'boxes')} given to none.`);
    }
    if (c) say.push(`Checked by ${esc(c.by)}, ${longDate(c.at)}.`); else if (done) say.push('Every notice of this page is settled.');
    return say.join(' ');
  }

  // ---------------------------------------------------------------- the side
  const thumb = (b, cls = 'pg-thumb') => `<span class="${cls}" style="--ar:${ratioOf(b).toFixed(3)}">${imageHTML({ kind: 'thumb', geo: W.geo, pid: W.pid,
    box: b.box, angle: b.angle, src: W.q === 'photos' ? photoURL(W.pid) : pageURL(W.pid), cap: '' })}</span>`;
  const drawingOf = (n, cls) => { const c = effCrop(n); return c && n.page_geometry[c.page]
    ? `<span class="${cls}" style="--ar:${ratioOf(c).toFixed(3)}">${cropWin(n.page_geometry[c.page], c.page, c.box)}</span>` : ''; };
  const first = n => pub(n, 'transcription').replace(/\s+/g, ' ').trim();
  const titleOf = n => `<b>${esc(pub(n, 'numero')) || '—'}</b> <span class="arm">${esc(pub(n, 'monument').trim())}</span>`;
  const openNotice = n => `<a href="#/notice/${encodeURIComponent(n.id)}" target="_blank" title="Open the notice in a new tab">Notice</a>`;

  function pickBar(list) {
    const b = list.find(x => key(x) === W.sel), what = W.q === 'photos' ? 'photograph' : 'drawing';
    if (!b) return `<p class="hint">${W.want ? `Select the ${what} of no. ${esc(pub(N(W.want), 'numero'))} on the page, or drag across it.`
      : `Select a box on the page, or drag across a ${what} that is not outlined.`}</p>`;
    return `<label>${b.ids.length ? `This ${what} belongs to no. ${esc(names(b))}. Another?` : `Which notice does this ${what} belong to?`}
        <input data-num inputmode="numeric" autocomplete="off" placeholder="No." aria-label="Number of the notice"></label>
      <button class="b b-sm" data-off>${b.ids.length ? 'Not this notice’s' : 'Remove the box'}</button>
      ${W.q === 'photos' ? '<button class="b b-sm" data-turn>Turn</button>' : ''}
      <div class="pg-found" data-found></div>`;
  }

  // What the page says of a notice's drawing, and what is recorded.
  function state(n) {
    const c = effCrop(n), human = cropState(n) === 'human';
    if (c && c.page !== W.pid) return { k: 'away', t: 'Its drawing is on another page' };
    if (c) return human ? { k: 'ok', t: cropStatusOf(n) === 'corrected' ? 'Outlined by hand' : 'Confirmed' } : { k: 'auto', t: 'Matched automatically' };
    if (human) return { k: 'none', t: 'No drawing' };
    if (OPEN.has(n.id)) return { k: 'open', t: 'Left open' };
    if (textPages(n).pop() !== W.pid) return { k: 'away', t: 'Nothing here; the notice goes on to another page' };
    return { k: 'willnone', t: 'No drawing' };
  }

  function drawingCards(list) {
    const sel = list.find(b => key(b) === W.sel);
    return index().text.get(W.pid).map(n => {
      const b = list.find(x => x.ids.includes(n.id)), st = state(n), on = W.want === n.id || (sel && sel.ids.includes(n.id));
      return `<div class="pg-card ${on ? 'on' : ''}" data-id="${esc(n.id)}">
        <div class="pg-slot">${b ? thumb(b) : '<span class="pg-empty"></span>'}</div>
        <div class="pg-txt"><p>${titleOf(n)}</p><p class="arm pg-ex">${esc(first(n))}</p>
          <p class="pg-st ${st.k}">${st.k === 'ok' || st.k === 'none' ? ICON.check : ''}${st.t}${n.pages[0] !== W.pid ? ` · begins p. ${esc(pub(n, 'page'))}` : ''} · ${openNotice(n)}${
            ['willnone', 'none'].includes(st.k) ? ' · <button class="link" data-open>Leave open</button>' : ''}</p></div>
        ${sel && !sel.ids.includes(n.id) ? `<div class="pg-give"><button class="b b-sm ${sel.ids.length ? '' : 'b-main'}" data-give>Give</button>${
          sel.ids.length ? '<button class="b b-sm" data-also title="Several notices share this drawing">Also</button>' : ''}</div>` : ''}</div>`;
    }).join('');
  }

  // Which notices could an unclaimed photograph be of: those its caption names, those that cite its number.
  function hints(b) {
    const vol = NOTICES.filter(n => n.volume === volOf(W.pid)), out = new Map();
    for (const c of [].concat(b.caption || [])) for (const n of vol)
      if (pub(n, 'numero').replace('*', '') === String(c)) out.set(n.id, 'caption');
    if (b.number != null) for (const n of vol) {
      const ph = (splitRefs(pub(n, 'reference').trim()) || {}).ph || '';
      if ((ph.match(/\d+/g) || []).includes(String(b.number)) && (!b.plate || ph.includes(b.plate))) out.set(n.id, 'citation');
    }
    return [...out].slice(0, 5).map(([id, why]) => `<button class="b b-sm" data-hint="${esc(id)}">no. ${esc(pub(N(id), 'numero'))} <small>${why}</small></button>`).join('');
  }

  function photoCards(list) {
    if (!list.length) return '<p class="hint">No photograph is outlined on this plate. Drag across one to outline it.</p>';
    return list.map(b => {
      const on = key(b) === W.sel, num = [b.plate ? `plate ${b.plate}` : '', b.number != null ? `no. ${b.number}${b.letter || (b.bis ? 'ա' : '')}` : ''].filter(Boolean).join(', ');
      const who = b.ids.map(N).map(n => {
        const ph = (splitRefs(pub(n, 'reference').trim()) || {}).ph;
        return `<div class="pg-owner"><p>${titleOf(n)}</p>
          ${on ? `${drawingOf(n, 'pg-big')}<div class="arm pg-full" lang="hy">${markup(pub(n, 'transcription').trim())}</div>
            ${pub(n, 'description').trim() ? `<p class="arm pg-desc">${esc(pub(n, 'description').trim())}</p>` : ''}` : `<p class="arm pg-ex">${esc(first(n))}</p>`}
          <p class="pg-st ${b.notes[n.id] ? 'auto' : 'ok'}">${b.notes[n.id] ? '' : ICON.check}${esc(b.notes[n.id] ? b.notes[n.id][0].toUpperCase() + b.notes[n.id].slice(1) : 'Checked')}${
            ph ? ` · <span class="arm">${esc(ph)}</span>` : ''} · p. ${esc(pub(n, 'page'))} · ${openNotice(n)}</p></div>`;
      }).join('');
      return `<div class="pg-card pg-photo ${on ? 'on' : ''}" data-k="${key(b)}">
        <div class="pg-slot">${thumb(b)}${num ? `<small>${esc(num)}</small>` : ''}</div>
        <div class="pg-txt">${who || `<p class="pg-st willnone">No notice</p>${b.note ? `<p class="small">${esc(b.note)}</p>` : ''}<div class="pg-hints">${hints(b)}</div>`}</div></div>`;
    }).join('');
  }

  // ---------------------------------------------------------------- typing a number
  const known = () => W.q === 'photos' ? NOTICES.filter(n => n.volume === volOf(W.pid)) : index().text.get(W.pid);
  function typed(value) {
    const add = value.trim().startsWith('+'), out = [];
    for (const t of value.replace(/^\s*\+/, '').split(/[,;\s]+/).filter(Boolean)) {
      const hit = known().filter(n => pub(n, 'numero').trim().toLowerCase() === t.toLowerCase());
      if (hit.length !== 1) return { error: hit.length ? `Several notices are numbered ${t}: choose one below.`
        : `There is no notice ${t} ${W.q === 'photos' ? 'in this volume' : 'on this page'}.`, look: t };
      out.push(hit[0]);
    }
    return { add, notices: out };
  }
  function suggest(value) {
    const host = $('#v-page [data-found]'), t = value.replace(/^\s*\+/, '').split(/[,;\s]+/).pop().toLowerCase();
    if (!host) return;
    if (!t || W.q !== 'photos') { host.innerHTML = ''; return; }
    const l = known().filter(n => pub(n, 'numero').trim().toLowerCase().startsWith(t)).sort(byNum).slice(0, 6), add = value.trim().startsWith('+');
    host.innerHTML = l.map(n => `<button data-hint="${esc(n.id)}" ${add ? 'data-plus' : ''}><span>${titleOf(n)}<span class="arm pg-ex">${esc(first(n))}</span></span>${drawingOf(n, 'pg-thumb')}</button>`).join('')
      || `<p class="hint">No notice ${esc(t)} in this volume.</p>`;
    wireHints(host);
  }
  const wireHints = host => host.querySelectorAll('[data-hint]').forEach(b => b.onclick = e => {
    e.stopPropagation();
    const card = b.closest('.pg-card');
    give(card ? card.dataset.k : W.sel, [N(b.dataset.hint)], 'plus' in b.dataset);
  });

  function wireSide(el, list) {
    const on = (s, f) => el.querySelectorAll(s).forEach(b => { b.onclick = e => { e.stopPropagation(); f(b, b.closest('.pg-card')); }; });
    el.querySelectorAll('.pg-card a').forEach(a => { a.onclick = e => e.stopPropagation(); });
    on('[data-give]', (b, c) => give(W.sel, [N(c.dataset.id)]));
    on('[data-also]', (b, c) => give(W.sel, [N(c.dataset.id)], true));
    on('[data-open]', (b, c) => {
      const n = N(c.dataset.id);
      OPEN.add(n.id);
      if (cropState(n) === 'human') act(() => ({ changes: [{ id: n.id, crop: null, crop_status: 'unreviewed' }] })).then(() => draw()); else draw();
    });
    on('[data-off]', () => takeOff(W.sel));
    on('[data-turn]', turn);
    wireHints(el.querySelector('.pg-cards'));
    el.querySelectorAll('.pg-card').forEach(c => c.onclick = () => {
      if (getSelection().toString()) return;
      if (c.dataset.k) W.sel = c.dataset.k;
      else {
        const b = list.find(x => x.ids.includes(c.dataset.id));
        W.sel = b ? key(b) : null; W.want = b ? null : c.dataset.id;
      }
      draw(true);
    });
    const num = el.querySelector('[data-num]');
    if (num) {
      num.oninput = () => suggest(num.value);
      num.onkeydown = e => {
        if (e.key === 'Escape') { e.stopPropagation(); num.value = ''; suggest(''); num.blur(); return; }
        if (e.key !== 'Enter' || !num.value.trim()) return;
        e.preventDefault(); e.stopPropagation();
        const t = typed(num.value);
        if (t.error) { W.msg = t.error; el.querySelector('.pg-msg').textContent = t.error; return; }
        if (t.notices.length) give(W.sel, t.notices, t.add);
      };
    }
  }
  const turn = () => {
    const b = boxes().find(x => key(x) === W.sel);
    if (b) adjust(key(b), { angle: { 0: 90, 90: 180, 180: -90, [-90]: 0 }[b.angle || 0] });
  };

  // ---------------------------------------------------------------- pointer
  // A click selects; dragging the selected box moves it, dragging a handle resizes it,
  // and dragging anywhere else outlines a new one.
  function wireStage(view, stage) {
    const [fx, fy, fx2, fy2] = W.frame, MIN = Math.max(12, (fx2 - fx) / 120);
    const pt = e => { const r = stage.getBoundingClientRect(); return [
      clamp(fx + (e.clientX - r.left) / r.width * (fx2 - fx), fx, fx2), clamp(fy + (e.clientY - r.top) / r.height * (fy2 - fy), fy, fy2)]; };
    let g = null;
    stage.onpointerdown = e => {
      if (e.button || g) return;
      e.preventDefault();
      if (document.activeElement) document.activeElement.blur();
      const el = e.target.closest('.pg-box'), hd = e.target.closest('.hd');
      g = { id: e.pointerId, from: pt(e), x: e.clientX, y: e.clientY, k: el && el.dataset.k,
        mode: hd ? hd.dataset.h : el && el.classList.contains('on') ? 'move' : 'new' };
      if (g.mode !== 'new') g.box = g.k.split(',').map(Number);
      stage.setPointerCapture(e.pointerId);
    };
    stage.onpointermove = e => {
      if (!g || e.pointerId !== g.id) return;
      if (!g.el && Math.hypot(e.clientX - g.x, e.clientY - g.y) < 5) return;
      if (!g.el) {
        g.el = g.mode === 'new' ? document.createElement('div') : stage.querySelector('.pg-box.on');
        if (g.mode === 'new') { g.el.className = 'pg-box on'; stage.querySelector('.pg-boxes').append(g.el); }
      }
      const [x, y] = pt(e), dx = x - g.from[0], dy = y - g.from[1];
      if (g.mode === 'new') g.now = [Math.min(g.from[0], x), Math.min(g.from[1], y), Math.max(g.from[0], x), Math.max(g.from[1], y)];
      else if (g.mode === 'move') {
        const [a, b, c, d] = g.box, mx = clamp(dx, fx - a, fx2 - c), my = clamp(dy, fy - b, fy2 - d);
        g.now = [a + mx, b + my, c + mx, d + my];
      } else {
        const n = g.now = [...g.box];
        if (g.mode.includes('w')) n[0] = clamp(g.box[0] + dx, fx, n[2] - MIN);
        if (g.mode.includes('e')) n[2] = clamp(g.box[2] + dx, n[0] + MIN, fx2);
        if (g.mode.includes('n')) n[1] = clamp(g.box[1] + dy, fy, n[3] - MIN);
        if (g.mode.includes('s')) n[3] = clamp(g.box[3] + dy, n[1] + MIN, fy2);
      }
      g.el.style.cssText = boxStyle(g.now, W.frame);
    };
    stage.onpointerup = stage.onpointercancel = e => {
      if (!g || e.pointerId !== g.id) return;
      const { mode, k, now } = g, dropped = e.type === 'pointercancel';
      g = null;
      if (dropped) return draw();
      if (!now) { W.sel = k || null; W.msg = ''; W.sure = false; if (!k) W.want = null; return draw(); }
      const box = now.map(Math.round);
      if (box[2] - box[0] < MIN || box[3] - box[1] < MIN) return draw();
      if (mode !== 'new') return adjust(k, { box });
      const d = { box, ...(W.q === 'photos' ? { angle: 0 } : {}) }, want = W.want;
      at(DRAFTS, W.pid, () => []).push(d);
      W.sel = key(d); W.msg = '';
      if (want) give(key(d), [N(want)]); else draw();
    };
    view.addEventListener('wheel', e => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const r = stage.getBoundingClientRect(), u = (e.clientX - r.left) / r.width, v = (e.clientY - r.top) / r.height;
      setZoom(clamp(W.scale * Math.exp(-e.deltaY / 180), .05, 4));
      const s = stage.getBoundingClientRect();
      view.scrollLeft += s.left + u * s.width - e.clientX; view.scrollTop += s.top + v * s.height - e.clientY;
    }, { passive: false });
    new ResizeObserver(() => { if (W && typeof W.zoom === 'string' && view.isConnected) setZoom(W.zoom); }).observe(view);
  }

  // ---------------------------------------------------------------- keyboard
  addEventListener('keydown', e => {
    if (VIEWNAME !== 'page' || !W || !W.frame) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !typing()) { e.preventDefault(); return undo(); }
    if (typing() || e.metaKey || e.ctrlKey || e.altKey) return;
    const list = boxes(), i = list.findIndex(b => key(b) === W.sel);
    const press = f => { e.preventDefault(); f(); };
    if (e.key === 'Enter') { if (!e.repeat && !['BUTTON', 'A'].includes(document.activeElement.tagName)) press(validate); }
    else if (e.key === 'ArrowLeft') press(() => step(-1));
    else if (e.key === 'ArrowRight') press(() => step(1));
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') press(() => {
      if (!list.length) return;
      const d = e.key === 'ArrowDown' ? 1 : -1;
      W.sel = key(list[i < 0 ? (d > 0 ? 0 : list.length - 1) : clamp(i + d, 0, list.length - 1)]); W.want = null; draw(true);
    });
    else if (e.key === 'Escape') press(() => { W.sel = W.want = null; W.msg = ''; W.sure = false; draw(); });
    else if ((e.key === 'Delete' || e.key === 'Backspace') && W.sel) press(() => takeOff(W.sel));
    else if (e.key.toLowerCase() === 'r' && W.sel && W.q === 'photos') press(turn);
    else if (e.key.toLowerCase() === 'z') press(() => setZoom(W.zoom === 'fit' ? 'width' : 'fit'));
    else if (/^[0-9+Ա-Ֆ]$/.test(e.key) && W.sel) { const n = $('#v-page [data-num]'); if (n) n.focus(); }   // the character lands in the field
  });

  // ---------------------------------------------------------------- hooks into the site
  // Its router sends an address it does not know back to the home page, so ours are
  // taken before it sees them.
  const VIEWS = { pages: overview, page: open };
  const mine = () => VIEWS[location.hash.replace(/^#\/?/, '').split(/[/?]/)[0]];
  const show = () => {
    if (location.hash === lastRouted) return;
    lastRouted = location.hash;
    const r = parseHash();
    showView(r.view);
    if (LOADED) VIEWS[r.view](r);
  };
  for (const t of ['hashchange', 'popstate']) addEventListener(t, e => { if (mine()) { e.stopImmediatePropagation(); show(); } });
  const start = mine() ? location.hash : null;
  if (start) history.replaceState(null, '', '#/');
  const wrap = (name, f) => { const was = window[name]; window[name] = (...a) => f(was, ...a); };
  addEventListener('DOMContentLoaded', () => {
    wrap('route', was => mine() ? show() : was());
    if (start) { history.replaceState(null, '', start); lastRouted = null; route(); }
    wrap('openPicker', (was, ...a) => {
      was(...a);
      const b = document.querySelector('.picker [data-send]');
      if (b) b.textContent = 'Save this choice';
    });
    // From an image of a notice to the page it is on.
    wrap('mountViewer', (was, host, items, ...a) => {
      const v = was(host, items, ...a), scan = host.querySelector('[data-scan]');
      scan.insertAdjacentHTML('beforebegin', '<a class="b b-bare" data-fix>Correct on the page</a>');
      const tabs = [...host.querySelectorAll('[role=tab]')];
      const aim = () => {
        const it = items[tabs.findIndex(b => b.getAttribute('aria-selected') === 'true')];
        if (it) host.querySelector('[data-fix]').href = link(it.pid, it.kind === 'photo' ? 'photos' : '');
      };
      host.addEventListener('click', aim);
      aim();
      return v;
    });
  });
})();
