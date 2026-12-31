'use strict';

// The reading view of a notice. It shows the published record and nothing
// about how it was made: editing tools live on the proofreading desk (app.js),
// and the initial machine reading is kept under "Updates".
//
// The images are on the left, the notice on the right. The notice takes the
// whole width; the list comes back on leaving it.
//
// Loaded before app.js; nothing here runs until a notice is opened.

const svg = d => `<svg class="ic" viewBox="0 0 20 20" aria-hidden="true">${d}</svg>`;
const ICON = {
  left: svg('<path d="M16 10H4M9 5l-5 5 5 5"/>'),
  right: svg('<path d="M4 10h12M11 5l5 5-5 5"/>'),
  cite: svg('<path d="M8 6c-3 .6-4 2.600-4 5v3h4v-4H5.500M16 6c-3 .6-4 2.600-4 5v3h4v-4h-2.500"/>'),
  down: svg('<path d="M10 3v10M5.500 9l4.500 4.500L14.500 9M4 17h12"/>'),
  pen: svg('<path d="M4 16l.8-3.600L13 4.200l2.800 2.800-8.200 8.200z"/>'),
  check: svg('<path d="M4 10.500l4 4 8-9"/>'),
  close: svg('<path d="M5 5l10 10M15 5L5 15"/>'),
  plus: svg('<path d="M10 4v12M4 10h12"/>'),
  minus: svg('<path d="M4 10h12"/>'),
};

// ---------------------------------------------------------------- what to say
const longDate = iso => new Date(iso).toLocaleDateString('en-GB',
  { day: 'numeric', month: 'long', year: 'numeric' });

// Every notice was checked against the printed volumes; some have also been proofread
// in full. The page says which next to its number, and in "About this record".
const CHECKED = { by: 'CVidalG', at: '2026-12-31' };
function proofState(n) {
  const c = CORR[n.id] || {}, rv = reviewOf(n);
  if (rv === 'reviewed') {
    const who = c.updated_by && !['local', 'pre-github'].includes(c.updated_by) ? ` by ${c.updated_by}` : '';
    return { k: 'done', short: 'Proofread', cite: 'proofread',
      long: `Proofread against the printed page${who}${c.updated_at ? `, ${longDate(c.updated_at)}` : ''}.`
        + (c.approved_by ? ` Approved by ${c.approved_by}.` : '') };
  }
  if (rv === 'needs_attention') return { k: 'open', short: 'Under review', cite: 'under review',
    long: 'A proofreader has flagged this notice: some readings are still to be settled. The printed page is authoritative.' };
  return { k: 'open', short: `Checked by ${CHECKED.by}`, cite: `checked by ${CHECKED.by}`,
    long: `Checked against the printed page by ${CHECKED.by}, ${longDate(CHECKED.at)}. The printed page is authoritative.` };
}

const divanRef = n => `${volShort(n.volume)}, no. ${esc(pub(n, 'numero')) || '—'}`;
const arm = t => `<span class="arm" lang="hy">${esc(t)}</span>`;

// Only the signs this text uses.
const SIGN_TEST = [/[⎡⎤]/, /[⎣⎦]/, /[\[\]]/, /\.{2,}/, /\//, /\([^)]*\)/, /։[Ա-Ֆ]+։/];
const signsIn = t => SIGNS.filter((_, i) => SIGN_TEST[i].test(t));

// ---------------------------------------------------------------- images
// Every image is a rectangle on a scan: { src, geo, box, angle }.
const isTurned = it => Math.abs(it.angle || 0) === 90;
const sizeOf = ({ box: [x1, y1, x2, y2], angle }) =>
  Math.abs(angle || 0) === 90 ? [y2 - y1, x2 - x1] : [x2 - x1, y2 - y1];
const ratioOf = it => { const [w, h] = sizeOf(it); return w / h; };

// Some scans put a page of ordinary size in the middle of an oversized white
// sheet; the reader is shown the page, not the sheet.
const pageFrame = ({ width: w, height: h }) =>
  (w === 5400 && h === 7200) || (w === 2550 && h === 3900)
    ? [(w - 2550) / 2, (h - 3300) / 2, (w + 2550) / 2, (h + 3300) / 2] : [0, 0, w, h];

function imagesOf(n) {
  const out = [], ec = effCrop(n), printed = `${volShort(n.volume)}, p. ${pub(n, 'page')}`;
  if (ec && n.page_geometry[ec.page]) out.push({
    kind: 'drawing', label: 'Drawing', pid: ec.page, src: pageURL(ec.page),
    geo: n.page_geometry[ec.page], box: ec.box, cap: `Facsimile drawing, ${printed}` });

  const photos = photoBoxes(n).filter(b => n.divan_picture.geometry[b.page]);
  photos.forEach((b, i) => {
    // vol. 3: 29ա (`bis`); vol. 5: 65բ (`letter`); vol. 7: plates without a number
    const num = b.number == null ? '' : `${b.number}${b.letter || (b.bis ? 'ա' : '')}`;
    const where = [b.plate == null ? '' : `plate ${b.plate}`, num ? `no. ${num}` : ''].filter(Boolean).join(', ');
    out.push({ kind: 'photo', label: photos.length > 1 ? `Photograph ${i + 1}` : 'Photograph',
      pid: b.page, src: photoURL(b.page), geo: n.divan_picture.geometry[b.page], box: b.box, angle: b.angle,
      cap: `Photograph${where ? `, ${where}` : ''}`,
      note: PHOTO_NOTE[b.match] ? PHOTO_NOTE[b.match](b) : '' });
  });

  n.pages.forEach((pid, i) => {
    const geo = n.page_geometry[pid];
    if (!geo) return;
    // Drawings not matched to this notice are outlined and numbered on the page,
    // never shown as its own.
    const loose = i === 0 && !ec && cropStatusOf(n) !== 'rejected' ? drawingOptions(n) : [];
    out.push({ kind: 'page', label: n.pages.length > 1 ? `Printed page ${i + 1}` : 'Printed page',
      pid, src: pageURL(pid), geo, box: pageFrame(geo),
      mark: ec && ec.page === pid ? ec.box : null, loose: loose.map(o => o.box),
      cap: i ? `${printed}, continued` : printed });
  });
  return out;
}

const boxStyle = (b, [x1, y1, x2, y2]) => `left:${100 * (b[0] - x1) / (x2 - x1)}%;top:${100 * (b[1] - y1) / (y2 - y1)}%;`
  + `width:${100 * (b[2] - b[0]) / (x2 - x1)}%;height:${100 * (b[3] - b[1]) / (y2 - y1)}%`;

function imageHTML(it) {
  const { geo, box: [x1, y1, x2, y2] } = it, cw = x2 - x1, ch = y2 - y1;
  const crop = cropWin(geo, it.pid, it.box, it.src, it.cap);
  const at = (b, cls, num = '') => `<i class="${cls}" style="${boxStyle(b, it.box)}">${num}</i>`;
  // A plate printed sideways, or upside down: the crop is turned upright.
  const body = isTurned(it)
    ? `<div class="turnwin" style="aspect-ratio:${ch} / ${cw}"><div class="turned"
         style="width:${100 * cw / ch}%;transform:translate(-50%,-50%) rotate(${it.angle}deg)">${crop}</div></div>`
    : Math.abs(it.angle || 0) === 180 ? `<div style="transform:rotate(180deg)">${crop}</div>` : crop;
  return `<div class="im im-${it.kind}">${body}${it.mark ? at(it.mark, 'im-mark') : ''}${
    (it.loose || []).map((b, i) => at(b, 'im-mark loose', `<b>${i + 1}</b>`)).join('')}</div>`;
}

// One image at a time: tabs, zoom, pan. `extra` goes between the image and its caption.
// A built page shows `still`, fitted by the style sheet, until the viewer takes over.
const capHTML = it => esc(it.cap) + (it.note ? `<span>${esc(it.note)}</span>` : '');
const viewerHTML = (items, extra = '', still = null) => `
    <div class="vw-bar">
      <div class="vw-tabs" role="tablist">${items.map((it, i) =>
        `<button role="tab" data-i="${i}" aria-selected="${it === still}">${esc(it.label)}</button>`).join('')}</div>
    </div>
    <div class="vw-stage" tabindex="0" aria-label="Image. Drag to move, plus and minus to zoom.">${still
      ? `<div class="vw-still" style="--ar:${ratioOf(still).toFixed(3)}">${imageHTML(still)}</div>` : '<div class="vw-world"></div>'}</div>
    ${extra}
    <div class="vw-foot">
      <p class="vw-cap">${still ? capHTML(still) : ''}</p>
      <a class="b b-bare" data-scan ${still ? `href="${esc(still.src)}"` : ''} target="_blank" rel="noopener">Full scan</a>
      <div class="vw-zoom">
        <button class="b b-icon" data-z="-" aria-label="Zoom out">${ICON.minus}</button>
        <button class="b" data-z="0">Fit</button>
        <button class="b b-icon" data-z="+" aria-label="Zoom in">${ICON.plus}</button>
      </div>
    </div>`;

function mountViewer(host, items, first, extra = '') {
  host.innerHTML = viewerHTML(items, extra);
  const q = s => host.querySelector(s), stage = q('.vw-stage'), world = q('.vw-world');
  let cur = first, s = 1, x = 0, y = 0, touched = false;
  const PAD = 28;

  const paint = () => {
    const [w, h] = sizeOf(items[cur]), W = stage.clientWidth, H = stage.clientHeight, ww = w * s, hh = h * s;
    x = ww <= W ? (W - ww) / 2 : clamp(x, W - ww - PAD, PAD);
    y = hh <= H ? (H - hh) / 2 : clamp(y, H - hh - PAD, PAD);
    world.style.width = `${ww}px`;
    world.style.transform = `translate(${x}px,${y}px)`;
    stage.classList.toggle('pan', ww > W || hh > H);
  };
  const fit = () => {
    const it = items[cur], [w, h] = sizeOf(it), W = stage.clientWidth, H = stage.clientHeight;
    if (!W || !H) return;
    touched = false;
    if (it.kind === 'page') {           // readable width, opened where the notice's drawing is
      s = Math.min(W - 2 * PAD, 900) / w;
      y = it.mark ? H * .2 - (it.mark[1] - it.box[1]) * s : PAD;
    } else s = Math.min((W - 2 * PAD) / w, (H - 2 * PAD) / h, 1.5);
    paint();
  };
  const zoom = (k, cx = stage.clientWidth / 2, cy = stage.clientHeight / 2) => {
    const s1 = clamp(s * k, .03, 5);
    x = cx - (cx - x) * s1 / s; y = cy - (cy - y) * s1 / s;
    s = s1; touched = true; paint();
  };
  const show = i => {
    cur = i;
    const it = items[cur];
    world.innerHTML = imageHTML(it);
    host.querySelectorAll('[role=tab]').forEach((b, j) => b.setAttribute('aria-selected', j === cur));
    q('.vw-cap').innerHTML = capHTML(it);
    q('[data-scan]').href = it.src;
    fit();
  };

  host.querySelectorAll('[role=tab]').forEach(b => b.onclick = () => show(+b.dataset.i));
  host.querySelectorAll('[data-z]').forEach(b => b.onclick = () =>
    b.dataset.z === '0' ? fit() : zoom(b.dataset.z === '+' ? 1.4 : 1 / 1.4));

  const local = e => { const r = stage.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  stage.addEventListener('wheel', e => {
    if (e.ctrlKey || e.metaKey) { e.preventDefault(); zoom(Math.exp(-e.deltaY / 180), ...local(e)); return; }
    if (!stage.classList.contains('pan')) return;
    const x0 = x, y0 = y;
    x -= e.deltaX; y -= e.deltaY; touched = true; paint();
    if (x !== x0 || y !== y0) e.preventDefault();
  }, { passive: false });
  stage.ondblclick = e => zoom(2, ...local(e));
  let grab = null;
  stage.onpointerdown = e => {
    if (e.button || !stage.classList.contains('pan')) return;
    grab = [e.clientX - x, e.clientY - y]; stage.setPointerCapture(e.pointerId); stage.classList.add('held');
  };
  stage.onpointermove = e => { if (grab) { x = e.clientX - grab[0]; y = e.clientY - grab[1]; touched = true; paint(); } };
  stage.onpointerup = stage.onpointercancel = () => { grab = null; stage.classList.remove('held'); };
  stage.onkeydown = e => {
    if (e.key === '+' || e.key === '=') zoom(1.4);
    else if (e.key === '-') zoom(1 / 1.4);
    else if (e.key === '0') fit();
  };
  const ro = new ResizeObserver(() => touched ? paint() : fit());
  ro.observe(stage);
  show(first);

  // Photographs are on plates of their own, slow to arrive: once the image shown is
  // there, their plates are fetched too, so that their tabs open at once.
  const plates = new Set(items.filter(it => it.kind === 'photo' && it.src !== items[first].src).map(it => it.src));
  let ahead = [], left = false;
  if (plates.size) world.querySelector('img').decode().catch(() => {}).then(() => {
    if (!left) ahead = [...plates].map(src => Object.assign(new Image(), { src }));
  });
  return { off: () => { left = true; ahead = []; ro.disconnect(); } };
}

// ------------------------------------------------- which drawing is it?
// On a page with several drawings the match with a notice is a judgement, and
// anyone reading can make it: from the images of the notice, not the desk.
const overlap = (a, b) => {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (w <= 0 || h <= 0) return 0;
  const area = r => (r[2] - r[0]) * (r[3] - r[1]);
  return w * h / (area(a) + area(b) - w * h);
};
// Every drawing this notice could have, top to bottom; its present one included.
function drawingOptions(n) {
  const pid = n.pages[0], ec = effCrop(n);
  const out = (n.yolo_boxes || []).map(b => ({ pid, box: b.box }));
  if (ec) {
    const same = out.find(o => o.pid === ec.page && overlap(o.box, ec.box) > .6);
    if (same) same.box = ec.box; else out.push({ pid: ec.page, box: ec.box });
  }
  return out.filter(o => n.page_geometry[o.pid])
    .sort((a, b) => a.pid.localeCompare(b.pid) || a.box[1] - b.box[1] || a.box[0] - b.box[0]);
}
const isCurrent = (n, o) => {
  const ec = effCrop(n);
  return !!ec && ec.page === o.pid && ec.box.join() === o.box.join();
};
// Other notices of the page that already show this drawing.
let ON_PAGE = null;
function sharedWith(n, o) {
  if (!ON_PAGE) {
    ON_PAGE = new Map();
    for (const m of NOTICES) for (const p of m.pages) ON_PAGE.has(p) ? ON_PAGE.get(p).push(m) : ON_PAGE.set(p, [m]);
  }
  return (ON_PAGE.get(o.pid) || []).filter(m => {
    const ec = m !== n && effCrop(m);
    return ec && ec.page === o.pid && overlap(ec.box, o.box) > .6;
  });
}
const optionThumb = (n, o) => cropWin(n.page_geometry[o.pid], o.pid, o.box);

// What is still open about the drawing, or nothing once someone has settled it.
function drawingAsk(n) {
  const p = PENDING[n.id];
  if (p && (p.crop !== undefined || p.crop_status)) return '';
  if (humanCrop(n) || cropStatusOf(n) !== 'unreviewed') return '';
  const opts = drawingOptions(n);
  if (effCrop(n)) return reviewOf(n) === 'reviewed' ? '' : `<div class="ask">
    <p>The drawing was matched to this notice automatically.</p>
    <button class="b" data-choose>Confirm or change</button></div>`;
  if (!opts.length) return '';
  return `<div class="ask ask-many">
    <p>${opts.length === 1 ? 'One drawing was found on this page. Does it belong to this notice?'
      : `${opts.length} drawings were found on this page. Does one of them belong to this notice?`}</p>
    <div class="ask-row">${opts.slice(0, 8).map((o, i) => `<button data-choose="${i}" style="--ar:${ratioOf(o).toFixed(3)}"
      aria-label="Drawing ${i + 1}">${optionThumb(n, o)}<b>${i + 1}</b></button>`).join('')}</div>
    <button class="b b-main" data-choose>${opts.length === 1 ? 'Check the drawing' : 'Choose the drawing'}</button></div>`;
}

// The answer is one of the drawings, 'draw' (the detector missed it: the reader
// outlines it on the page) or 'none' (the notice has no drawing). The last two
// are kept apart, since "none of these" would be read as the notice having none.
function openPicker(n, first = null) {
  const opts = drawingOptions(n), pages = n.pages.filter(p => n.page_geometry[p]);
  if (!pages.length) return;
  const box = document.createElement('div'), back = document.activeElement;
  let sel = String(first ?? opts.findIndex(o => isCurrent(n, o))), drawn = null;
  if (sel === '-1') sel = null;
  box.className = 'lightbox picker';
  for (const [k, v] of [['role', 'dialog'], ['aria-modal', 'true'], ['aria-labelledby', 'pk-title']]) box.setAttribute(k, v);
  const t = pub(n, 'transcription').trim();
  box.innerHTML = `
    <div class="vw-bar"><h2 id="pk-title">Which drawing belongs to ${divanRef(n)}?</h2>
      <button class="b" data-close>${ICON.close}Close</button></div>
    <div class="pk">
      <div class="pk-page">${pages.map((pid, k) => {
        const geo = n.page_geometry[pid], frame = pageFrame(geo);
        return `<div class="im" data-pid="${esc(pid)}">${cropWin(geo, pid, frame, pageURL(pid), `Printed page, ${volShort(n.volume)}, p. ${pub(n, 'page')}${k ? ', continued' : ''}`)}
          ${opts.map((o, i) => o.pid === pid ? `<button class="pk-box" data-pick="${i}" style="${boxStyle(o.box, frame)}" aria-label="Drawing ${i + 1}"><b>${i + 1}</b></button>` : '').join('')}</div>`;
      }).join('')}</div>
      <div class="pk-side">
        <p class="pk-lemma arm">${esc([pub(n, 'monument'), pub(n, 'description')].filter(Boolean).join(' '))}</p>
        ${t ? `<div class="pk-text" lang="hy">${markup(t)}</div>` : ''}
        <div class="pk-opts" role="radiogroup" aria-label="Drawings">
          ${opts.map((o, i) => {
            const others = sharedWith(n, o).map(m => `no. ${esc(pub(m, 'numero'))}`);
            return `<button role="radio" data-pick="${i}"><b>${i + 1}</b><span class="pk-thumb" style="--ar:${ratioOf(o).toFixed(3)}">${optionThumb(n, o)}</span>
              ${others.length ? `<small>Shown with ${others.join(', ')}</small>` : ''}</button>`;
          }).join('')}
          <button role="radio" data-pick="draw" class="pk-other">Its drawing is not outlined: draw it<span data-drawn></span></button>
          <button role="radio" data-pick="none" class="pk-other">This notice has no drawing</button>
        </div>
        <div class="pk-act"><button class="b b-main" data-send disabled>Propose this choice</button>
          <p class="hint" data-hint aria-live="polite"></p></div>
      </div>
    </div>`;
  document.body.append(box);
  const q = s => box.querySelector(s), all = (s, f) => box.querySelectorAll(s).forEach(f);
  const close = () => {
    removeEventListener('keydown', keys, true); box.remove();
    if (back && back.isConnected) back.focus();
  };
  const mark = document.createElement('i');
  mark.className = 'pk-new';
  const outline = d => {
    if (!d) return mark.remove();
    mark.style.cssText = boxStyle(d.box, pageFrame(n.page_geometry[d.pid]));
    q(`.im[data-pid="${CSS.escape(d.pid)}"]`).append(mark);
  };
  const paint = (scroll = true) => {
    all('[data-pick]', b => {
      const on = b.dataset.pick === sel;
      b.classList.toggle('on', on);
      if (b.getAttribute('role') === 'radio') b.setAttribute('aria-checked', on);
    });
    const draw = sel === 'draw';
    q('.pk').classList.toggle('drawing', draw);
    q('[data-drawn]').innerHTML = drawn ? `<span class="pk-thumb" style="--ar:${ratioOf(drawn).toFixed(3)}">${optionThumb(n, drawn)}</span>` : '';
    q('[data-hint]').textContent = !draw ? '' : drawn ? 'Drag on the page again to redo it.'
      : 'Drag across the drawing on the page, from one corner to the other.';
    outline(draw ? drawn : null);
    q('[data-send]').disabled = sel === null || (draw && !drawn);
    const on = scroll && q('.pk-box.on');
    if (on) on.scrollIntoView({ block: 'center', behavior: 'smooth' });
  };
  const keys = e => {
    if (e.key === 'Escape' && $('#confirm').hidden) { close(); e.stopImmediatePropagation(); }
    else if (['ArrowLeft', 'ArrowRight'].includes(e.key)) e.stopImmediatePropagation();
  };
  addEventListener('keydown', keys, true);
  all('[data-pick]', b => b.onclick = () => {
    sel = b.dataset.pick;
    paint(!b.classList.contains('pk-box'));
    if (sel === 'draw' && innerWidth <= 900) q('.pk').scrollTop = 0;   // the page is above the choices
  });

  all('.im[data-pid]', im => im.onpointerdown = e => {
    if (sel !== 'draw' || e.button) return;
    e.preventDefault();
    const pid = im.dataset.pid, [x1, y1, x2, y2] = pageFrame(n.page_geometry[pid]), r = im.getBoundingClientRect();
    const at = v => [clamp(x1 + (v.clientX - r.left) / r.width * (x2 - x1), x1, x2),
                     clamp(y1 + (v.clientY - r.top) / r.height * (y2 - y1), y1, y2)].map(Math.round);
    const [ax, ay] = at(e);
    let b = null;
    im.setPointerCapture(e.pointerId);
    im.onpointermove = v => {
      const [x, y] = at(v);
      b = [Math.min(ax, x), Math.min(ay, y), Math.max(ax, x), Math.max(ay, y)];
      outline({ pid, box: b });
    };
    im.onpointerup = im.onpointercancel = v => {
      im.onpointermove = im.onpointerup = im.onpointercancel = null;
      // A click or an interrupted gesture leaves the previous box in place.
      if (v.type === 'pointerup' && b && b[2] - b[0] >= 20 && b[3] - b[1] >= 20) drawn = { pid, box: b };
      paint(false);
    };
  });

  q('[data-close]').onclick = close;
  q('[data-send]').onclick = () => {
    if (sel === 'none') return chooseDrawing(n.id, null, 'rejected', close);
    const o = sel === 'draw' ? drawn : opts[+sel];
    chooseDrawing(n.id, { page: o.pid, box: o.box }, sel === 'draw' ? 'corrected' : 'accepted', close);
  };
  paint(); q('[data-close]').focus();
}

// ---------------------------------------------------------------- blocks
const rowsHTML = rows => `<dl class="rows-dl">${rows.filter(r => r && r[1]).map(([k, v, cls = '']) =>
  `<div class="${cls}"><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`;

// Where the inscription is: in both languages, beside a small map.
const whereRows = n => {
  const v = n.volume, p = placeOf(n), both = (hy, en) => `${arm(hy)}${en ? `<small>${esc(en)}</small>` : ''}`;
  return [
    ['Region', VOLUMES[v] ? both(VOLUMES[v][0], VOL_EN[v][0]) : ''],
    [p && /district$/.test(p.district_en) ? 'District' : 'Area', hasDistrict(p) ? both(p.district, p.district_en) : ''],
    ['Place', n.lieu ? `${both(n.lieu, p && p.en)}${p ? `<small class="links">${placeLinks(p)}</small>` : ''}` : ''],
  ];
};
const monumentRows = n => {
  const lemma = pub(n, 'monument').trim(), desc = pub(n, 'description').trim();
  return [
    // The lemma opens the sentence that the description carries on, as in print.
    ['Location and description', lemma || desc ? arm([lemma, desc].filter(Boolean).join(' ')) : '', 'wide'],
    ['Lines', esc(pub(n, 'nb_lignes').trim())],
  ];
};

const biblioRows = n => {
  const v = n.volume, refs = pub(n, 'reference').trim(), sp = refs ? splitRefs(refs) : null;
  return [
    ['Edition', `${VOL_EN[v] ? `${esc(VOL_EN[v][1])}, ` : ''}<i>Divan hay vimagrutʻyan</i> ${roman(v)}${VOLUMES[v] ? `, ${VOLUMES[v][2]}` : ''}, p. ${esc(pub(n, 'page'))}, no. ${esc(pub(n, 'numero'))}`],
    ...(sp ? [['Earlier editions', sp.ed ? arm(sp.ed) : ''], ['Photographs', sp.ph ? arm(sp.ph) : '']]
           : [['References', refs ? arm(refs) : '']]),
  ];
};

// What people corrected or checked in a notice, the latest first. Images are dated apart
// from the text; those without a date of their own were settled along with it.
function updatesOf(n) {
  const c = CORR[n.id];
  if (!c) return [];
  const line = (what, by, at, then = '') => ({ at: at || '', html: esc(what
    + (by && !['local', 'pre-github'].includes(by) ? ` by ${by}` : '') + (at ? `, ${longDate(at)}` : '') + then) });
  const photos = Object.values(c.photos || {}).reduce((s, p) => s + p.boxes.length, 0);
  const images = [c.crop ? 'drawing' : '', photos ? `photograph${photos > 1 ? 's' : ''}` : ''].filter(Boolean).join(' and ');
  const out = [], by = c.images_by || c.updated_by, at = c.images_at || c.updated_at;
  if (images) out.push(line(`${images[0].toUpperCase()}${images.slice(1)} checked`, by, at));
  else if (c.crop_status === 'rejected') out.push(line('Drawings checked', by, at, ': none for this notice'));
  if (Object.keys(c.fields || {}).length) out.push(line('Text corrected', c.updated_by, c.updated_at));
  else if (c.review_status === 'reviewed') out.push(line('Text proofread', c.updated_by, c.updated_at));
  return out.sort((a, b) => b.at.localeCompare(a.at)).map(l => l.html);
}

function recordRows(n) {
  const st = proofState(n), ups = updatesOf(n).join('<br>');
  const auto = effCrop(n) && cropSource(n) === 'detector' && cropStatusOf(n) === 'unreviewed';
  return [
    ['Status', `${esc(st.long)}${auto ? ' The drawing was matched to the notice automatically.' : ''}`],
    ['Identifier', esc(n.id)],
    ['Licence', '<a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener">CC BY-SA 4.0</a>'],
    CFG.propose ? ['Contact', `<a href="${esc(reportURL(n))}" target="_blank" rel="noopener">Report a problem</a>`] : null,
    ['Updates', ups + (editedFields(n).length
      ? '<details class="revs"><summary>Show what changed in the text</summary><div data-revs></div></details>' : ''), 'wide'],
  ];
}

// The initial reading and the corrected one as a single text: what was taken
// out is struck through, what was put in is underlined.
function diffHTML(a, b) {
  let s = 0, e = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const x = a.slice(s, a.length - e), y = b.slice(s, b.length - e), W = y.length + 1;
  const L = new Uint16Array((x.length + 1) * W);
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--)
    L[i * W + j] = x[i] === y[j] ? L[(i + 1) * W + j + 1] + 1 : Math.max(L[(i + 1) * W + j], L[i * W + j + 1]);
  const out = [];
  const put = (t, c) => { const l = out[out.length - 1]; if (l && l[0] === t) l[1] += c; else out.push([t, c]); };
  let i = 0, j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) { put('', x[i]); i++; j++; }
    else if (i < x.length && (j >= y.length || L[(i + 1) * W + j] >= L[i * W + j + 1])) put('del', x[i++]);
    else put('ins', y[j++]);
  }
  return esc(a.slice(0, s)) + out.map(([t, c]) => t ? `<${t}>${esc(c)}</${t}>` : esc(c)).join('')
    + esc(e ? a.slice(-e) : '');
}
const revisionsHTML = n => `
  <p>What proofreading changed in the initial automatic reading: <del>removed</del>, <ins>added</ins>.</p>
  ${editedFields(n).map(k => `<h4>${LABEL[k]}</h4><div class="arm">${diffHTML(String(n[k] ?? ''), String(pub(n, k)))}</div>`).join('')}
  ${CFG.propose ? `<p><a href="https://github.com/${CFG.propose}/issues?q=${encodeURIComponent('"' + n.id + '"')}" target="_blank" rel="noopener">Discussion on GitHub</a></p>` : ''}`;

function textBlock(n) {
  const t = pub(n, 'transcription').trim(), cont = pref('ui.continuous') === '1';
  const signs = signsIn(t), broken = /\n/.test(t);
  const size = t.length <= 320 ? 'l' : t.length <= 900 ? 'm' : 's';
  return `
    ${t ? `<div class="tx tx-${size}" lang="hy">${markup(cont ? t.replace(/\s*\n\s*/g, ' ') : t)}</div>`
        : '<p class="tx-none">No text is recorded for this notice.</p>'}
    ${t && (broken || signs.length) ? `<div class="tx-tools">
      ${broken ? `<div class="sw" role="group" aria-label="Line breaks">
        <button data-cont="0" aria-pressed="${!cont}">Lines as printed</button><button data-cont="1" aria-pressed="${cont}">Continuous text</button></div>` : ''}
      ${signs.length ? `<details class="signs"><summary>Editorial signs</summary><dl>${signs.map(([g, d]) =>
        `<dt>${esc(g)}</dt><dd>${esc(d)}</dd>`).join('')}</dl></details>` : ''}</div>` : ''}`;
}

function navBlock(n, idx) {
  const near = (m, dir) => m
    ? `<a class="b b-bare" href="${href(`#/notice/${encodeURIComponent(m.id)}`)}" data-step="${dir}" title="${dir < 0 ? 'Previous' : 'Next'} notice">${dir < 0 ? ICON.left : ''}${divanRef(m)}${dir > 0 ? ICON.right : ''}</a>` : '';
  const filtered = FILTERS.some(k => F[k]);
  return `<nav class="nt-nav" aria-label="Notices">
    <a class="b" href="${href(`#/browse${filterQS()}`)}">${ICON.left}${filtered ? 'Back to results' : 'All notices'}</a>
    ${idx >= 0 ? `<div class="nt-steps">${near(VIEW[idx - 1], -1)}<span>${fmtN(idx + 1)} of ${fmtN(VIEW.length)}</span>${near(VIEW[idx + 1], 1)}</div>` : ''}
  </nav>`;
}

function headBlock(n) {
  const lemma = pub(n, 'monument').trim(), len = lemma.length, st = proofState(n);
  return `<div class="nt-head">
    <p class="nt-ref">${divanRef(n)}<span>p. ${esc(pub(n, 'page'))}</span><span class="state ${st.k}">${st.k === 'done' ? ICON.check : ''}${st.short}</span></p>
    <h1 class="${len > 70 ? 'long' : len > 28 ? 'mid' : ''}" ${lemma ? 'lang="hy"' : ''}>${esc(lemma) || `No. ${esc(pub(n, 'numero'))}`}</h1>
  </div>`;
}

const actionsBlock = n => `<div class="nt-actions">
  <div class="menu"><button class="b b-main" data-pop="cite">${ICON.cite}Cite</button>
    <div class="pop pop-cite" data-panel="cite" hidden><p>${esc(citation(n))}</p>
      <div><button class="b b-main" data-copy="cite">Copy citation</button><button class="b" data-copy="link">Copy link</button></div></div></div>
  <div class="menu"><button class="b" data-pop="dl">${ICON.down}Download</button>
    <div class="pop" data-panel="dl" hidden>
      <button data-dl="csv">Notice as CSV</button><button data-dl="json">Notice as JSON</button>
      <a href="${pageURL(effCrop(n) ? effCrop(n).page : n.pages[0])}" target="_blank" rel="noopener">Scan of the printed page</a></div></div>
  <button class="b" data-proofread>${ICON.pen}${reviewOf(n) === 'reviewed' ? 'Suggest an edit' : 'Proofread'}</button>
</div>`;

const pendingBlock = n => {
  const p = PENDING[n.id];
  return p ? `<div class="nt-pending"><p>${p.proposed_at
    ? 'Your correction to this notice has been sent. It will appear here once published.'
    : 'You have an unsent correction to this notice, saved in this browser.'}</p>
    <button class="b" data-proofread>${p.proposed_at ? 'Open it' : 'Continue'}</button>
    ${p.proposed_at ? '' : '<button class="b b-bare" data-discard>Discard</button>'}</div>` : '';
};

const section = (cls, title, html) => html ? `<section class="nt-sec ${cls}"><h2>${title}</h2><div class="nt-body">${html}</div></section>` : '';
const noteBlock = n => pub(n, 'note').trim() ? `<div class="nt-note" lang="hy">${esc(pub(n, 'note').trim())}</div>` : '';

// ---------------------------------------------------------------- the place
// What the volume prints around the notices of a place: its introduction, and the
// sub-headings between them. They are tied to a notice by its identifier, never by the
// name of the place, which two villages can share; the name shown is always `lieu`.
// A town and its church can each have an introduction: their notices then have both.
const PLACES = new Map();     // notice → [{ intro, parts }], the widest place first
function addIntroductions(list) {
  for (const intro of list) {
    const ids = intro.notices, starts = intro.sections.map(s => ids.indexOf(s.before));
    // A sub-heading holds until the next one, or the end of the place, unless it lists its notices.
    const holds = intro.sections.map((s, i) => new Set(s.notices || (s.before
      ? ids.slice(starts[i], Math.min(ids.length, ...starts.filter(at => at > starts[i]))) : [])));
    for (const id of ids)
      PLACES.set(id, [...PLACES.get(id) || [], { intro, parts: intro.sections.filter((s, i) => holds[i].has(id)) }]);
  }
}

// As printed: one paragraph per line, then the footnotes.
const paras = (cls, t) => t ? `<div class="${cls}" lang="hy">${t.split('\n').map(p => `<p>${esc(p)}</p>`).join('')}</div>` : '';
const printedText = ({ title, text, note }) => paras('nt-note', [title, text].filter(Boolean).join('\n')) + paras('nt-foot', note);

// Some scans are not on the server; those of the notices are.
let SCANS = null;
const hasScan = pid => (SCANS = SCANS || new Set(NOTICES.flatMap(n => Object.keys(n.page_geometry)))).has(pid);

const afterLast = intro => intro.sections.filter(s => !s.before);      // printed after the last notice
const introPage = (intro, i) => esc(+intro.page + i || intro.page);
function introBody(intro) {
  const scans = intro.pages.map((pid, i) => hasScan(pid)
    ? `<a href="${pageURL(pid)}" target="_blank" rel="noopener">p. ${introPage(intro, i)}</a>` : '').filter(Boolean).join(', ');
  return `${printedText({ text: intro.text, note: intro.note })}${afterLast(intro).map(s =>
        `<p class="small">After the last inscription, p. ${esc(s.page)}</p>${printedText(s)}`).join('')}
      ${scans ? `<p class="small">Full scan: ${scans}</p>` : ''}`;
}
// Closed at the top of the notice: the reader comes for the inscription.
function introBlock(n) {
  const intros = (PLACES.get(n.id) || []).map(p => p.intro).filter(i => i.text || afterLast(i).length), many = intros.length > 1;
  return intros.length ? `<section class="nt-sec s-place">${many ? '<h2>Introductions to the place</h2>' : ''}${intros.map(i => `<details>
      <summary>${many ? `<b lang="hy">${esc(i.title)}</b>` : '<h2>Introduction to the place</h2>'}<span class="small">${volShort(n.volume)}, ${
        i.pages.length > 1 ? `pp. ${introPage(i, 0)}–${introPage(i, i.pages.length - 1)}` : `p. ${introPage(i, 0)}`}</span></summary>
      ${introBody(i, n)}</details>`).join('')}</section>` : '';
}
// The sub-headings, often a cemetery or a church, follow the monument.
const partBlock = n => section('s-part', 'Section of the volume', (PLACES.get(n.id) || []).flatMap(p => p.parts).map((s, i, all) =>
  `${s.page === all[i - 1]?.page ? '' : `<p class="small">${volShort(n.volume)}, p. ${esc(s.page)}</p>`}${printedText(s)}`).join(''));

// ---------------------------------------------------------------- render
let RD = { id: null, kind: null, viewer: null };

function leaveNotice() {
  if (RD.viewer) RD.viewer.off();
  RD.viewer = null;
}

const noticeHTML = (n, idx) => `<article class="nt">
  <div class="nt-stage" data-viewer></div>
  <div class="nt-col">
    ${navBlock(n, idx)}${pendingBlock(n)}
    ${headBlock(n)}${actionsBlock(n)}
    <div class="nt-place">${introBlock(n)}</div>
    ${section('s-text', 'Inscription', textBlock(n))}
    ${section('s-monument', 'Monument', `<div class="where">${rowsHTML(whereRows(n))}${smallMap(placeOf(n))}</div>${rowsHTML(monumentRows(n))}`)}
    <div class="nt-place">${partBlock(n)}</div>
    ${section('s-note', 'Commentary', noteBlock(n))}
    ${section('s-biblio', 'Bibliography', rowsHTML(biblioRows(n)))}
    ${section('s-record', 'About this record', rowsHTML(recordRows(n)))}
  </div></article>`;

function renderNotice(n, idx) {
  const el = $('#read'), im = imagesOf(n), col = () => el.querySelector('.nt-col');
  const same = (RD.id || el.dataset.id) === n.id && !!col(), top = same ? col().scrollTop : 0;
  const places = () => [...el.querySelectorAll('.nt-place')], was = same ? places() : [];
  leaveNotice();
  RD.id = n.id;
  el.innerHTML = noticeHTML(n, idx);
  // On the same notice the introduction stays as it is: the reader may have opened it before
  // the scripts took over a built page. For another notice it may have to be fetched; so is
  // the text that a built page leaves out (tools/build-pages.mjs), when the reader opens it.
  const introduce = () => loadIntroductions(n.volume).then(() => {
    if (RD.id !== n.id || !PLACES.has(n.id)) return;
    places().forEach((p, i) => {
      const open = [...p.querySelectorAll('details')].map(d => d.open);
      p.innerHTML = [introBlock, partBlock][i](n);
      p.querySelectorAll('details').forEach((d, j) => { d.open = !!open[j]; });
    });
  });
  if (same) places().forEach((p, i) => p.replaceWith(was[i]));
  else introduce();
  el.querySelectorAll('.s-place .elsewhere').forEach(p => {
    const d = p.closest('details');
    if (d.open) introduce(); else d.ontoggle = introduce;
  });
  col().scrollTop = top;

  // The kind of image the reader was looking at stays on from notice to notice.
  const host = el.querySelector('[data-viewer]');
  if (im.length) RD.viewer = mountViewer(host, im, Math.max(0, im.findIndex(it => it.kind === RD.kind)), drawingAsk(n));
  host.querySelectorAll('[role=tab]').forEach(b =>
    b.addEventListener('click', () => { RD.kind = im[+b.dataset.i].kind; }));

  const all = (s, f) => el.querySelectorAll(s).forEach(f);
  all('[data-proofread]', b => b.onclick = () => { EDITING = true; select(n.id); render(); });
  all('[data-choose]', b => b.onclick = () => openPicker(n, b.dataset.choose ? +b.dataset.choose : null));
  all('[data-discard]', b => b.onclick = () => {
    if (!confirm('Discard your unsent correction to this notice?')) return;
    delete PENDING[n.id]; savePending(); select(n.id); render();
  });
  all('[data-cont]', b => b.onclick = () => { pref('ui.continuous', b.dataset.cont); renderNotice(n, idx); });
  all('.revs', d => d.ontoggle = () => {
    const r = d.querySelector('[data-revs]');
    if (d.open && !r.innerHTML) r.innerHTML = revisionsHTML(n);
  });

  STEP = makeStep(idx);
  all('[data-step]', a => a.onclick = e => {
    if (elsewhere(e)) return;
    e.preventDefault();
    STEP(+a.dataset.step);
  });

  all('[data-pop]', b => b.onclick = e => {
    e.stopPropagation();
    const p = el.querySelector(`[data-panel="${b.dataset.pop}"]`), open = p.hidden;
    all('.pop', x => { x.hidden = true; });
    p.hidden = !open;
  });
  all('.pop-cite', p => p.onclick = e => e.stopPropagation());
  all('[data-copy]', b => b.onclick = async () => {
    const txt = b.dataset.copy === 'cite' ? citation(n) : permalink(n), was = b.textContent;
    try { await navigator.clipboard.writeText(txt); } catch (_) { prompt('Copy:', txt); return; }
    b.textContent = 'Copied';
    setTimeout(() => { b.textContent = was; }, 1400);
  });
  all('[data-dl]', b => b.onclick = () => b.dataset.dl === 'csv'
    ? download(`${n.id}.csv`, toCSV([n], 'current'), 'text/csv')
    : download(`${n.id}.json`, JSON.stringify({ meta: exportMeta([n], 'current'), records: [record(n, 'current')] }, null, 1), 'application/json'));
}
