'use strict';

// Where the data and the page scans come from. The local editing tool injects
// nothing and the defaults apply; the GitHub Pages build ships a config.js that
// points `data` at committed JSON and `images` at object storage.
const CFG = Object.assign({
  api: '/api',        // null on the public site: nothing is POSTed anywhere
  data: null,         // directory of notices.json (written by tools/build-pages.mjs) and corrections.json
  images: null,       // base URL of the page scans; null = this server
  photos: null,       // base URL of the photographic plates; null = same as `images`
  propose: null,      // "owner/repo": edits become a prefilled GitHub issue
  live: null,         // raw URL of the data repo's corrections.json
  site: null,         // canonical address used in permalinks and citations
  paths: false,       // true where every notice has a page of its own (tools/build-pages.mjs)
  introductions: [],  // volumes whose introductions are in `data` (tools/build-pages.mjs)
  readOnly: false,
}, window.RVW || {});
const SITE = CFG.site || (location.origin + location.pathname);

// A correction is handed to GitHub as a prefilled issue against the data repo:
// GitHub signs the submission, and an Action turns the issue into a commit.
// Until then it lives only in this browser.
const PROPOSE_KEY = 'pending.corrections';
let PENDING = {};
try { PENDING = JSON.parse(localStorage.getItem(PROPOSE_KEY) || '{}'); } catch (_) { PENDING = {}; }
const savePending = () => {
  try { localStorage.setItem(PROPOSE_KEY, JSON.stringify(PENDING)); } catch (_) {}
};
const pref = (k, v) => {
  try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (_) {}
  return null;
};

// Always the FULL scan: the crop is cut from this same image in the browser,
// and a downscaled copy made the letters illegible.
const pageURL = pid => {
  if (!CFG.images) return `/page/${encodeURIComponent(pid)}.jpg`;
  const m = /^CatInsc_(\d+)_/.exec(pid);
  return `${CFG.images}/vol${m ? m[1] : '0'}/${encodeURIComponent(pid)}.jpg`;
};
// The plates of photographs at the end of a volume are page scans like the others,
// laid out the same way; `photos` only lets them be served from elsewhere.
const photoURL = pid => {
  if (!CFG.photos) return pageURL(pid);
  const m = /^CatInsc_(\d+)_/.exec(pid);
  return `${CFG.photos}/vol${m ? m[1] : '0'}/${encodeURIComponent(pid)}.jpg`;
};

// ---------------------------------------------------------------- state
let NOTICES = [], BYID = new Map(), CORR = {}, VIEW = [], SEL = null, LOADED = false;
let MISSING = null;   // an identifier in the address that matches no notice
const FILTERS = ['vol', 'district', 'place', 'status', 'flag', 'q'];
const filters = get => Object.fromEntries(FILTERS.map(k => [k, get(k) || '']));
let F = filters(() => '');
let sortKey = 'volume', sortAsc = true, page = 0;
// The edit session. It starts from one notice's Edit button and follows the
// reader through the result list until Done, a change of filter, or leaving
// Browse. Memory only: a returning visitor always lands in reading mode.
let EDITING = false;
const PAGE_SIZE = 150;
const EDITABLE = ['monument', 'description', 'transcription', 'nb_lignes',
                  'reference', 'note', 'page', 'numero'];
// `monument` holds the bold opening words of the printed notice - usually a
// locator that runs on into the description, not the name of a monument.
const LABEL = {
  monument: 'Lemma', description: 'Location and description', transcription: 'Text',
  nb_lignes: 'Lines', reference: 'References', note: 'Note', page: 'Page', numero: 'No.',
};

const $ = s => document.querySelector(s);
// A built page shows one view and keeps the others aside, unread by search engines.
document.querySelectorAll('template[data-view]').forEach(t => t.replaceWith(t.content));
const esc = s => String(s ?? '').replace(/[&<>"]/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const fmtN = n => n.toLocaleString('en');
const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];
const roman = v => ROMAN[+v] || v;

// Unsent edits are shown only inside the edit session, on the notice being
// edited. Everywhere else - reading, lists, counts, exports - the published
// record is what a visitor sees.
const P = id => (EDITING && id === SEL) ? PENDING[id] : undefined;

// Effective value: the human correction when one exists, the machine value
// otherwise. The machine value is never overwritten, only shadowed.
const pub = (n, k) => {
  const c = CORR[n.id];
  return (c && c.fields && k in c.fields) ? c.fields[k] : (n[k] ?? '');
};
const eff = (n, k) => {
  const p = P(n.id);
  if (p && p.fields && k in p.fields) return p.fields[k];
  return pub(n, k);
};
const isEdited = (n, k) => {
  const p = P(n.id);
  if (p && p.fields && k in p.fields) return p.fields[k] !== (n[k] ?? '');
  const c = CORR[n.id];
  return !!(c && c.fields && k in c.fields && c.fields[k] !== (n[k] ?? ''));
};
const anyEdit = n => EDITABLE.some(k => isEdited(n, k));
const editedFields = n => EDITABLE.filter(k => isEdited(n, k));
// All five accessors must consult the same source, or a control shows one
// state while the record holds another.
const reviewOf = n => (P(n.id) && P(n.id).review_status)
  || (CORR[n.id] && CORR[n.id].review_status) || 'unreviewed';
const cropStatusOf = n => (P(n.id) && P(n.id).crop_status)
  || (CORR[n.id] && CORR[n.id].crop_status) || 'unreviewed';
const humanCrop = n => (P(n.id) && P(n.id).crop !== undefined
  ? P(n.id).crop : (CORR[n.id] && CORR[n.id].crop)) || null;
// The detector's box is on the notice's first page, unless it names another one.
const detected = n => n.yolo_box
  ? { page: n.yolo_box.page || n.pages[0], box: n.yolo_box.box } : null;
// The box actually used: the human's when they adjusted one, else the
// detector's pair. "Rejected" means no usable box, so fall back to nothing.
const effCrop = n => {
  const hc = humanCrop(n);
  if (hc) return hc;
  if (cropStatusOf(n) === 'rejected') return null;
  return detected(n);
};
const cropState = n => humanCrop(n) || cropStatusOf(n) === 'rejected' ? 'human' : n.yolo_pairing;
const cropSource = n => humanCrop(n) ? 'editor' : effCrop(n) ? 'detector' : null;

const UNBAL = t => {
  const c = ch => (t.split(ch).length - 1);
  return c('⎡') !== c('⎤') || c('⎣') !== c('⎦') || c('[') !== c(']');
};
const HAS_NOTATION = t => /[⎡⎣\[]/.test(t) || t.includes('...') || t.includes('/');
const REQUIRED = ['monument', 'description', 'transcription', 'nb_lignes'];

// ---------------------------------------------------------------- volumes
// Read off each volume's own title page: the scholarly titles of the Divan.
const VOLUMES = {
  '1':  ['ԱՆԻ ՔԱՂԱՔ', 'Հ. Ա. Օրբելի', 1966],
  '2':  ['Գորիսի, Սիսիանի և Ղափանի շրջաններ', 'Ս. Գ. Բարխուդարյան', 1960],
  '3':  ['Վայոց ձոր — Եղեգնաձորի և Ազիզբեկովի շրջաններ', 'Ս. Գ. Բարխուդարյան', 1967],
  '4':  ['Գեղարքունիք — Կամոյի, Մարտունու և Վարդենիսի շրջաններ', 'Ս. Գ. Բարխուդարյան', 1973],
  '5':  ['Արցախ', 'Ս. Գ. Բարխուդարյան', 1982],
  '6':  ['Իջևանի շրջան', 'Ս. Ա. Ավագյան, Հ. Մ. Ջանփոլադյան', 1977],
  '7':  ['Ուկրաինա, Մոլդովա', 'Գ. Մ. Գրիգորյան', 1996],
  '8':  ['Ռուսաստանի Դաշնություն', 'Գր. Մ. Գրիգորյան', 1999],
  '9':  ['Լոռու մարզ', 'Ս. Գ. Բարխուդարյան, Կ. Ղ. Ղաֆադարյան, Ս. Տ. Սաղումյան', 2012],
  '10': ['Շիրակի մարզ', 'Ս. Գ. Բարխուդարյան', 2017],
};
// English gloss and romanised editors, for readers who do not read Armenian.
const VOL_EN = {
  '1':  ['The city of Ani', 'H. A. Orbeli'],
  '2':  ['Goris, Sisian and Ghapan districts', 'S. G. Barkhudaryan'],
  '3':  ['Vayots Dzor: Yeghegnadzor and Azizbekov districts', 'S. G. Barkhudaryan'],
  '4':  ['Gegharkunik: Kamo, Martuni and Vardenis districts', 'S. G. Barkhudaryan'],
  '5':  ['Artsakh', 'S. G. Barkhudaryan'],
  '6':  ['Ijevan district', 'S. A. Avagyan, H. M. Janpoladyan'],
  '7':  ['Ukraine, Moldova', 'G. M. Grigoryan'],
  '8':  ['Russian Federation', 'Gr. M. Grigoryan'],
  '9':  ['Lori province', 'S. G. Barkhudaryan, K. Gh. Ghafadaryan, S. T. Saghumyan'],
  '10': ['Shirak province', 'S. G. Barkhudaryan'],
};
const surname = v => ((VOL_EN[v] || [, ''])[1].split(',')[0].split(' ').pop()) || '';
const volShort = v => `Divan ${roman(v)}`;
const volLine = v => VOLUMES[v]
  ? `${volShort(v)} · ${arm(VOLUMES[v][0])} · ${esc(surname(v))} ${VOLUMES[v][2]}`
  : volShort(v);

// The signs, described so the wording holds for every volume. Each volume's
// own table of conventional signs remains the authority.
const SIGNS = [
  ['⎡ ⎤', 'text restored by the editor'],
  ['⎣ ⎦', 'editor’s correction or addition (omission, abbreviation)'],
  ['[ ]', 'square brackets as printed, usually letters supplied by the editor'],
  ['...', 'lost text (lacuna)'],
  ['/', 'line division as printed'],
  ['( )', 'editor’s parenthesis, usually a year converted to AD'],
  ['։Ա։', 'letters used as numerals'],
];

// ---------------------------------------------------------------- load
async function load() {
  const [d, table] = await Promise.all([
    fetch(CFG.api ? CFG.api + '/notices' : `${CFG.data}/notices.json`).then(r => r.json()).then(r => CFG.api ? r : { notices: r }),
    CFG.data ? fetch(`${CFG.data}/places.json`).then(r => r.json()).catch(() => null) : null,
  ]);
  NOTICES = d.notices;
  if (table) ({ places: GAZ, zones: ZONES } = table);
  NOTICES.forEach(n => BYID.set(n.id, n));

  // Corrections come from the data repository itself, not from the copy that
  // shipped with this page, so one applied minutes ago is already here. That
  // copy serves when GitHub does not answer.
  CORR = await fetchCorrections({ fresh: Object.keys(PENDING).length > 0 })
    || d.corrections || await (await fetch(`${CFG.data}/corrections.json`)).json();
  CORR_AT = new Date();
  HAY.clear();
  reconcilePending();
  if (CFG.api) {
    const mode = $('#mode');
    mode.textContent = 'local';
    mode.title = 'Edits save straight to corrections.jsonl on this computer.';
  }
  const vols = [...new Set(NOTICES.map(n => n.volume))].sort((a, b) => a - b);
  $('#fvol').innerHTML = $('#mvol').innerHTML = '<option value="">All volumes</option>' + vols.map(v =>
    `<option value="${esc(v)}">${volShort(v)}${VOL_EN[v] ? ' — ' + esc(VOL_EN[v][0]) : ''}</option>`).join('');
  LOADED = true;
  document.querySelectorAll('.loading').forEach(p => { p.hidden = true; });
  lastRouted = null;
  route();
  renderBanner();
  if (Object.values(PENDING).some(p => p.proposed_at)) startPolling();
}
let CORR_AT = null;

// The introductions of a volume are fetched with the first of its notices to be opened,
// and kept. Without them the notice is shown all the same; the next one asks again.
const INTROS = {};
function loadIntroductions(v) {
  if (!CFG.introductions.includes(v)) return Promise.resolve();
  return INTROS[v] = INTROS[v] || fetch(`${CFG.data}/introductions/${v}.json`)
    .then(r => r.json()).then(addIntroductions).catch(() => { INTROS[v] = null; });
}

// ---------------------------------------------------------------- addresses
// In the code an address is always written '#/…':
//   #/  #/browse?vol=5&q=…  #/notice/<id>?…  #/map?vol=5  #/data  #/about/<section>  #/proofreading
// That is also what the address bar shows when index.html is served as it is.
// Search engines ignore whatever follows a '#', so the published site has a real
// page for each instead, and href() gives its address:
//   #/notice/v5-n27  →  /notice/v5-n27      #/browse?vol=5  →  /volume/5
//   #/about/cite     →  /about#cite
let VIEWNAME = 'home', lastRouted = null;
const VIEWS = ['home', 'browse', 'map', 'data', 'about', 'proofreading'];

function parseRoute(r = here()) {
  const h = r.replace(/^#\/?/, '');
  const i = h.indexOf('?');
  const path = i < 0 ? h : h.slice(0, i), qs = i < 0 ? '' : h.slice(i + 1);
  const [name, ...rest] = path.split('/');
  return { name, view: { '': 'home', notice: 'browse', contribute: 'proofreading' }[name] || name,
           arg: decodeURIComponent(rest.join('/')), path, qs, params: new URLSearchParams(qs) };
}

function href(r) {
  if (!CFG.paths) return r;
  const { name, view, arg, path, qs } = parseRoute(r), q = qs ? '?' + qs : '';
  if (!VIEWS.includes(view) || view === 'home') return '/';
  if (view === 'about') return `/about${q}${arg ? '#' + arg : ''}`;
  if (name === 'browse' && /^vol=\d+$/.test(qs)) return `/volume/${qs.slice(4)}`;
  return `/${name === 'notice' ? path : view}${q}`;
}

// The other way round: the '#/…' form of the current address, or of a link's.
function here(at = location) {
  if (!CFG.paths) return at.hash;
  const [name, ...rest] = at.pathname.replace(/^\/|\/$/g, '').replace(/\.html$/, '').split('/');
  if (name === 'about') return `#/about${at.hash ? '/' + at.hash.slice(1) : ''}${at.search}`;
  if (name === 'volume') return `#/browse?vol=${rest[0]}${at.search.replace('?', '&')}`;
  return `#/${[name === 'index' ? '' : name, ...rest].join('/')}${at.search}`;
}

const permalink = n => address(`#/notice/${encodeURIComponent(n.id)}`);
const address = r => CFG.paths ? new URL(href(r), SITE).href : SITE + r;

// Addresses cited before the notices had pages of their own go on working.
const moved = () => {
  if (!CFG.paths || !location.hash.startsWith('#/')) return false;
  const to = new URL(href(location.hash), location.href);
  if (to.pathname + to.search === location.pathname + location.search) {
    history.replaceState(null, '', to);
    return false;
  }
  location.replace(to);
  return true;
};

// ---------------------------------------------------------------- titles
const SITE_NAME = 'Corpus Inscriptionum Armenicarum Electronicum';
const region = v => ((VOL_EN[v] || [''])[0]).split(':')[0].replace(/^The city of /, '');
const shorten = (t, max) => {
  t = t.replace(/\s+/g, ' ').trim();
  return t.length <= max ? t : t.slice(0, max).replace(/\s+\S*$/, '').replace(/[\s,.;:։՝]+$/, '') + '…';
};
const noticeTitle = n => {
  const twin = /--(\d+)$/.exec(n.id);     // two notices printed under the same number
  const p = placeOf(n), where = [p ? p.en : '', region(n.volume)];
  return [[shorten(pub(n, 'monument'), 60), n.lieu].filter(Boolean).join(', '),
    `Armenian inscription, ${where.filter((w, i) => w && !(i && where[0].startsWith(w))).join(', ')}`,
    `${volShort(n.volume)}, no. ${pub(n, 'numero')}${twin ? ` (${twin[1]})` : ''}, p. ${pub(n, 'page')}`,
  ].filter(Boolean).join(' | ');
};
const volumeTitle = v => `${VOL_EN[v][0]} | Armenian inscriptions, ${volShort(v)}`;
function retitle() {
  const n = VIEWNAME === 'browse' && SEL ? BYID.get(SEL) : null;
  const volume = VIEWNAME === 'browse' && VOL_EN[F.vol] && FILTERS.every(k => k === 'vol' || !F[k]);
  const name = { browse: 'Inscriptions', map: 'Map', data: 'Data', about: 'About', proofreading: 'Proofreading' }[VIEWNAME];
  document.title = n ? noticeTitle(n) : volume ? volumeTitle(F.vol)
    : name ? `${name} | ${SITE_NAME}` : `${SITE_NAME} | Armenian inscriptions`;
  if (CFG.paths) redescribe(n ? permalink(n) : address(volume ? `#/browse?vol=${F.vol}` : name ? `#/${VIEWNAME}` : '#/'));
}

// Browsers share the canonical address and reference managers read the tags, so
// neither may go on describing the page the reader came in by. What only a built
// page can say is dropped rather than left wrong.
function redescribe(url) {
  const canonical = $('link[rel=canonical]');
  if (!canonical || canonical.href === url) return;
  canonical.href = url;
  $('meta[property="og:url"]').content = url;
  $('meta[property="og:title"]').content = document.title;
  document.querySelectorAll('meta[name=description],meta[property="og:description"],meta[property="og:image"],script[type="application/ld+json"]')
    .forEach(e => e.remove());
}

// ---------------------------------------------------------------- router
function showView(name) {
  if (VIEWNAME === 'browse' && name !== 'browse') endEdit(false);
  VIEWNAME = name;
  document.querySelectorAll('.view').forEach(v => v.hidden = v.id !== 'v-' + name);
  document.querySelectorAll('nav.top a').forEach(a => a.classList.toggle('on', a.dataset.nav === name));
  document.body.dataset.view = name;
}

function route() {
  if (moved() || here() === lastRouted) return;
  lastRouted = here();
  const r = parseRoute(), view = r.view;
  if (!VIEWS.includes(view)) { go('#/'); return; }
  if (!$('#v-' + view)) { location.reload(); return; }   // Back to About, which only its own page holds
  showView(view);
  renderFooters();
  if (view === 'about') { retitle(); return renderAbout(r.arg, r.params); }
  if (!LOADED) return;
  if (view !== 'browse') retitle();
  if (view === 'home') return renderHome();
  if (view === 'proofreading') return renderDash();
  if (view === 'data') { readFilters(r.params, true); apply(false); return renderData(r.params); }
  // browse, map
  readFilters(r.params);
  apply(false);
  if (view === 'map') { syncHash(); return openMap(); }
  if (r.name === 'notice' && r.arg) {
    const idx = VIEW.findIndex(n => n.id === r.arg);
    if (idx >= 0) page = Math.floor(idx / PAGE_SIZE);
    select(r.arg, { keepEdit: r.arg === SEL });
    render();
    const tr = document.querySelector(`#rows tr[data-id="${CSS.escape(r.arg)}"]`);
    if (tr) tr.scrollIntoView({ block: 'nearest' });
  } else {
    clearSelection();
  }
}

function readFilters(p, keep = false) {
  if (keep && !FILTERS.some(k => p.has(k))) return;
  F = filters(k => p.get(k));
  page = Math.max(0, (parseInt(p.get('p'), 10) || 1) - 1);
  $('#fstatus').value = F.status;
  if (document.activeElement !== $('#q')) $('#q').value = F.q;
}

function filterQS(f = F, at = page) {
  const p = new URLSearchParams();
  for (const k of FILTERS) if (f[k]) p.set(k, f[k]);
  if (at) p.set('p', at + 1);
  const s = p.toString();
  return s ? '?' + s : '';
}

const lists = () => VIEWNAME === 'browse' || VIEWNAME === 'map';
function syncHash() {
  if (!lists()) return;
  // The page of the list is left out of a notice's address: it follows from the notice.
  const map = '#/map' + filterQS(F, 0), onMap = VIEWNAME === 'map';
  const r = onMap ? map : SEL ? `#/notice/${encodeURIComponent(SEL)}${filterQS(F, 0)}` : '#/browse' + filterQS();
  if (here() !== r) history.replaceState(null, '', href(r));
  lastRouted = here();
  // The list and the map show the same results: going from one to the other keeps them.
  $('nav.top a[data-nav=browse]').href = href(onMap ? '#/browse' + filterQS(F, 0) : r);
  $('nav.top a[data-nav=map]').href = href(map);
  retitle();
}

function go(r) {
  if (!CFG.paths && location.hash !== r) { location.hash = r; return; }
  if (CFG.paths) {
    if (!$('#v-' + parseRoute(r).view)) { location.href = href(r); return; }
    if (here() !== r) history.pushState(null, '', href(r));
  }
  lastRouted = null;
  route();
}
addEventListener('hashchange', route);
addEventListener('popstate', route);

// The site's own links change the view without loading the corpus again. A click
// meant for a new tab or window is left to the browser.
const elsewhere = e => e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey;
if (CFG.paths) document.addEventListener('click', e => {
  const a = e.target.closest('a[href]');
  if (!a || e.defaultPrevented || elsewhere(e) || a.target || a.origin !== location.origin) return;
  const r = here(a), { view } = parseRoute(r);
  if (!VIEWS.includes(view) || !$('#v-' + view) || /\.\w+$/.test(a.pathname)) return;
  e.preventDefault();
  go(r);
});

// ---------------------------------------------------------------- home
const stats = rows => {
  const s = { n: rows.length, reviewed: 0, attention: 0, edited: 0,
              noTr: 0, unbal: 0, missing: 0, ambiguous: 0, auto: 0, noDet: 0, human: 0 };
  for (const r of rows) {
    const rv = reviewOf(r);
    if (rv === 'reviewed') s.reviewed++;
    if (rv === 'needs_attention') s.attention++;
    if (anyEdit(r)) s.edited++;
    const t = eff(r, 'transcription');
    if (!t.trim()) s.noTr++;
    if (UNBAL(t)) s.unbal++;
    if (!REQUIRED.every(k => eff(r, k).trim())) s.missing++;
    const cs = cropState(r);
    if (cs === 'ambiguous') s.ambiguous++;
    if (cs === 'auto') s.auto++;
    if (cs === 'none') s.noDet++;
    if (cs === 'human') s.human++;
  }
  return s;
};
const VOLS = () => [...new Set(NOTICES.map(n => n.volume))].sort((a, b) => a - b);

// Proofread notices whose drawing has been confirmed; one a day on the home page.
// The images are cut out beforehand by tools/make-featured.py.
const FEATURED = ['v5-n26', 'v5-n48', 'v5-n3', 'v5-n22', 'v2-n2', 'v3-n1'];

function renderHome() {
  const all = stats(NOTICES), vols = VOLS();
  $('#figures').hidden = true;
  $('#home-note').innerHTML = `All the notices have been checked against the printed volumes, and ${fmtN(all.reviewed)} proofread in full.
    The printed page is authoritative. <a href="${href('#/about/method')}">About the data</a>`;
  $('#vol-list').innerHTML = vols.map(v => {
    const [title, , year] = VOLUMES[v] || ['', '', ''], [en] = VOL_EN[v] || [''];
    return `<a class="vol" href="${href(`#/browse?vol=${v}`)}"><b>${roman(v)}</b>
      <span class="vol-t">${arm(title)}<small>${esc(en)}</small></span>
      <span class="vol-n">${fmtN(NOTICES.filter(n => n.volume === v).length)} notices<small>${year}</small></span></a>`;
  }).join('');
  const pool = FEATURED.map(id => BYID.get(id)).filter(Boolean);
  const n = pool[Math.floor(Date.now() / 864e5) % pool.length];
  if (n) {
    $('#home-feature').innerHTML = `<a href="${href(`#/notice/${n.id}`)}"><img src="assets/featured/${n.id}.png" alt="Facsimile drawing of ${divanRef(n)}"></a>
      <p><a href="${href(`#/notice/${n.id}`)}">${divanRef(n)}</a><span>${esc((VOL_EN[n.volume] || [''])[0])}</span></p>`;
  }
}

// Calfa's other heritage projects, as the manuscript catalogue lists them.
// `short` is the footer label; the About page gives the full name.
const OTHER_PROJECTS = [
  { name: 'Armenian Manuscript Catalogues', short: 'Manuscript catalogues',
    url: 'https://catalogs.calfa.fr', logo: 'assets/projects/catalogs.svg',
    description: 'A digital edition of the printed catalogues of the Armenian manuscripts of Jerusalem, Vienna and Venice, machine-read by Calfa. Each record can be compared with the scan of the printed catalogue page.' },
  { name: 'Index of Digitized Armenian Manuscripts', short: 'Index of digitized manuscripts',
    url: 'https://www.armenian-manuscripts-index.com', logo: 'assets/projects/iarm.png',
    description: 'A list of Armenian manuscripts digitized by libraries and collections, with their metadata. IIIF links give direct access to the images, with tools for consultation and annotation.' },
  { name: 'Enriched Dictionaries of Classical and Modern Armenian', short: 'Armenian dictionaries',
    url: 'https://dictionary.calfa.fr', logo: 'assets/projects/dictionary.png',
    description: 'Dictionaries of Classical and Modern Armenian, with French and English, built on major lexicons. Entries give proper nouns, synonyms, etymology and inflection, with examples from 400 sources.' },
];
const domainOf = url => url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');

function renderFooters() {
  const html = `
    <div class="f-logos">
      <a href="https://calfa.fr" target="_blank" rel="noopener"><img src="assets/calfa-logo.png" alt="Calfa" class="lg-calfa"></a>
      <img src="assets/dalih-logo.png" alt="DALiH: Digitizing Armenian Linguistic Heritage" class="lg-dalih">
      <img src="assets/distam-logo.png" alt="DISTAM+" class="lg-distam">
      <img src="assets/ANR-logo.jpg" alt="ANR: Agence nationale de la recherche" class="lg-anr">
      <img src="assets/institut-logo.png" alt="Institute of Archaeology and Ethnography, National Academy of Sciences of Armenia" class="lg-inst">
    </div>
    <div class="f-line">
      <span><i>Corpus Inscriptionum Armenicarum Electronicum</i> · data under
        <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener">CC BY-SA 4.0</a></span>
      <nav>${CFG.propose ? `<a href="https://github.com/${CFG.propose}" target="_blank" rel="noopener">Data repository</a>` : ''}
        <a href="${href('#/data')}">Download</a><a href="${href('#/about/cite')}">How to cite</a><a href="${href('#/about')}">About</a></nav>
    </div>
    <div class="f-also">Also by Calfa: ${OTHER_PROJECTS.map(p =>
      `<a href="${p.url}" target="_blank" rel="noopener" title="${esc(p.name)}">${esc(p.short)}</a>`).join(' · ')}</div>`;
  document.querySelectorAll('footer.site').forEach(f => f.innerHTML = html);
}

// ---------------------------------------------------------------- dashboard
const FLAGS = {
  unbalanced: ['Unbalanced brackets', 'an opening sign with no match'],
  no_transcription: ['No text', 'nothing was read from the page'],
  missing_fields: ['Missing fields', 'lemma, description, lines or text absent'],
  notation: ['With editorial signs', 'text contains ⎡⎤ ⎣⎦ [ ] … /'],
  crop_ambiguous: ['Drawing to choose', 'the page has drawings, none matched to the notice yet'],
  crop_none: ['No drawing found', 'look for one on the page, or mark the notice as having none'],
  crop_auto: ['Drawing to confirm', 'matched automatically, in reading order'],
  crop_human: ['Drawing checked', 'chosen or confirmed by a specialist, or marked as having none'],
  edited: ['Corrected', 'at least one field changed by a specialist'],
  pending: ['My corrections, not submitted', 'saved in this browser only: open each and press Send to GitHub'],
  awaiting: ['My corrections, submitted', 'GitHub issue opened, awaiting validation or review by an editor'],
};

function renderDash() {
  const all = stats(NOTICES), pc = x => 100 * x / all.n;
  $('#dash-progress').innerHTML = `
    <p class="big"><b>${fmtN(all.reviewed)}</b> of ${fmtN(all.n)} texts proofread in full</p>
    <div class="progress"><i class="p-rev" style="width:${pc(all.reviewed)}%"></i><i class="p-att" style="width:${pc(all.attention)}%"></i></div>
    <div class="key">
      <button data-st="reviewed">See them</button>
      ${all.attention ? `<button data-st="needs_attention">${fmtN(all.attention)} under review</button>` : ''}
    </div>
    <p class="big"><b>${fmtN(all.human)}</b> of ${fmtN(all.n)} drawings checked</p>
    <div class="progress"><i class="p-rev" style="width:${pc(all.human)}%"></i></div>
    <div class="key"><button data-fl="crop_human">See them</button></div>`;
  $('#dash-progress').querySelectorAll('[data-st]').forEach(b =>
    b.onclick = () => go(`#/browse?status=${b.dataset.st}`));
  $('#dash-progress').querySelectorAll('[data-fl]').forEach(b =>
    b.onclick = () => go(`#/browse?flag=${b.dataset.fl}`));
  const unsent = Object.values(PENDING).filter(p => !p.proposed_at).length;
  const sent = Object.values(PENDING).filter(p => p.proposed_at).length;
  const q = [
    ['crop_ambiguous', all.ambiguous], ['crop_auto', all.auto], ['unbalanced', all.unbal],
    ['no_transcription', all.noTr], ['missing_fields', all.missing], ['crop_none', all.noDet],
    ...(unsent ? [['pending', unsent]] : []), ...(sent ? [['awaiting', sent]] : []),
  ];
  $('#queues').innerHTML = `<thead><tr><th>To do</th><th class="small"></th><th class="r">Notices</th></tr></thead><tbody>` +
    q.map(([k, c]) => `<tr class="go" data-flag="${k}"><td><a href="${href(`#/browse?flag=${k}`)}">${esc(FLAGS[k][0])}</a></td>
      <td class="small">${esc(FLAGS[k][1])}</td><td class="r">${fmtN(c)}</td></tr>`).join('') + '</tbody>';
  $('#queues').querySelectorAll('[data-flag]').forEach(tr =>
    tr.onclick = e => { if (e.target.tagName !== 'A') go(`#/browse?flag=${tr.dataset.flag}`); });
  $('#dash-vols').innerHTML = `<thead><tr><th>Vol.</th><th class="r">Notices</th><th class="r">Texts proofread</th>
    <th class="r">Drawings checked</th></tr></thead><tbody>` +
    VOLS().map(v => {
      const s = stats(NOTICES.filter(n => n.volume === v));
      return `<tr class="go" data-vol="${esc(v)}"><td><b>${roman(v)}</b> <span class="small">${esc((VOL_EN[v] || [''])[0])}</span></td>
        <td class="r">${fmtN(s.n)}</td><td class="r">${fmtN(s.reviewed)}</td><td class="r">${fmtN(s.human)}</td></tr>`;
    }).join('') + '</tbody>';
  $('#dash-vols').querySelectorAll('[data-vol]').forEach(tr =>
    tr.onclick = () => go(`#/browse?vol=${tr.dataset.vol}`));
}

// ---------------------------------------------------------------- search
// The index ignores the editorial signs, so ՓԱԹՇԱՀԻՆ finds ՓԱԹՇԱ⎡ՀԻՆ⎤ and
// ՍՈՒՐԲ finds Ս[ՈՒՐ]Բ. Display only: the stored text is untouched.
const norm = t => String(t || '').toLowerCase()
  .replace(/[⎡⎤⎣⎦\[\]()]/g, '')
  .replace(/\.{2,}/g, ' ')
  .replace(/(\S)\/(?=\S)/g, '$1')
  .replace(/\//g, ' ')
  .replace(/[։՝՛՜՞:]/g, ' ')
  .replace(/և|եվ/g, 'եւ')   // ՏԱԹԵՎ finds Տաթև
  .replace(/\s+/g, ' ');
const HAY = new Map();
const hay = n => {
  let h = HAY.get(n.id);
  if (h === undefined) {
    h = norm(['monument', 'transcription', 'description', 'reference', 'note']
      .map(k => pub(n, k)).concat(n.lieu || '', placeOf(n) ? placeOf(n).en : '').join(' ')) + ' ' + n.id.toLowerCase();
    HAY.set(n.id, h);
  }
  return h;
};

// ---------------------------------------------------------------- filter
function matchFlag(n, iss) {
  const t = eff(n, 'transcription');
  if (iss.startsWith('crop_')) return cropState(n) === iss.slice(5);
  switch (iss) {
    case 'edited': return anyEdit(n);
    case 'pending': return !!(PENDING[n.id] && !PENDING[n.id].proposed_at);
    case 'awaiting': return !!(PENDING[n.id] && PENDING[n.id].proposed_at);
    case 'no_transcription': return !t.trim();
    case 'missing_fields': return !REQUIRED.every(k => eff(n, k).trim());
    case 'unbalanced': return UNBAL(t);
    case 'notation': return HAS_NOTATION(t);
  }
  return true;
}

function filtered(f) {
  const q = norm(f.q).trim();
  return NOTICES.filter(n => {
    if (f.vol && n.volume !== f.vol) return false;
    if (f.district && !inDistrict(placeOf(n), f.district)) return false;
    if (f.place && !isPlace(placeOf(n), f)) return false;
    if (f.status === 'edited') { if (!anyEdit(n)) return false; }
    else if (f.status && reviewOf(n) !== f.status) return false;
    if (f.flag && !matchFlag(n, f.flag)) return false;
    if (q && !hay(n).includes(q)) return false;
    return true;
  });
}

function apply(sync = true) {
  VIEW = filtered(F);
  const num = v => { const f = parseFloat(v); return isNaN(f) ? Infinity : f; };
  // Catalogue order: volume, then PRINTED page, then number.
  const ref = n => [num(n.volume), num(pub(n, 'page')), num(pub(n, 'numero'))];
  VIEW.sort((a, b) => {
    let c;
    if (sortKey === 'volume') {
      const x = ref(a), y = ref(b);
      c = x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
    } else {
      if (sortKey === 'lieu' && !a.lieu !== !b.lieu) return a.lieu ? -1 : 1;   // without a place: last
      c = String(pub(a, sortKey)).localeCompare(String(pub(b, sortKey)), 'hy');
    }
    if (!c) { const x = ref(a), y = ref(b); c = x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; }
    return sortAsc ? c : -c;
  });
  if (page * PAGE_SIZE >= VIEW.length) page = 0;
  render();
  renderBanner();
  if (sync) syncHash();
  if (sync && VIEWNAME === 'map') drawMap();
}

// ---------------------------------------------------------------- lapis
// Type its name anywhere, or search for it.
function showLapis() {
  const l = $('#lapis'), img = l.querySelector('img');
  if (!img.src) img.src = 'assets/lapis-calfa.png';
  l.hidden = false;
}
$('#lapis').onclick = () => { $('#lapis').hidden = true; };
let lapisKeys = '';
addEventListener('keydown', e => {
  if (e.key === 'Escape') $('#lapis').hidden = true;
  if (typing() || e.key.length !== 1) return;
  lapisKeys = (lapisKeys + e.key.toLowerCase()).slice(-5);
  if (lapisKeys === 'calfa') showLapis();
});

function setFilter(change) {
  if (change.q && change.q.toLowerCase() === 'calfa') showLapis();
  // A wider choice undoes the narrower ones: a volume, its district, its place.
  if ('vol' in change) change = { district: '', ...change };
  if ('district' in change) change = { place: '', ...change };
  Object.assign(F, change);
  page = 0;
  endEdit(false);
  if (!lists()) { showView('browse'); SEL = null; clearSelection(); }
  else if (SEL) clearSelection();
  apply();
}

// ---------------------------------------------------------------- list
const incipit = n => (pub(n, 'transcription').split(/\/|\n/)[0] || '').trim();

// One mark at most per row, and none for the ordinary case.
function rowMark(n) {
  const p = PENDING[n.id], rv = reviewOf(n);
  if (p) return `<span class="row-mark mine">${p.proposed_at ? 'Submitted' : 'Not submitted'}</span>`;
  if (rv === 'reviewed') return `<span class="row-mark done" title="Proofread">${ICON.check}</span>`;
  if (rv === 'needs_attention') return '<span class="row-mark">Under review</span>';
  return '';
}

// The link is the notice's own address; an ordinary click also keeps the filters.
function rowHTML(n) {
  const mon = pub(n, 'monument'), inc = incipit(n), p = placeOf(n);
  return `<tr data-id="${esc(n.id)}" class="${n.id === SEL ? 'sel' : ''}">
      <td><div class="ref"><a href="${href(`#/notice/${encodeURIComponent(n.id)}`)}"><b>No. ${esc(pub(n, 'numero'))}</b></a><br>
        <span>${roman(n.volume)} · p. ${esc(pub(n, 'page'))}</span></div></td>
      <td>${rowMark(n)}${mon ? `<div class="mon" lang="hy">${esc(mon)}</div>` : ''}
        ${inc ? `<div class="inc" lang="hy">${esc(inc)}</div>` : '<div class="void">No text</div>'}</td>
      <td class="c-place"><div class="place" lang="hy">${esc(n.lieu || '')}${p ? `<small lang="en">${esc(p.en)}</small>${
        hasDistrict(p) && !p.en.startsWith(p.district_en) ? `<small lang="en">${esc(p.district_en)}</small>` : ''}` : ''}</div></td>
    </tr>`;
}

function render() {
  const start = page * PAGE_SIZE, slice = VIEW.slice(start, start + PAGE_SIZE);
  $('#rows').innerHTML = slice.map(rowHTML).join('');
  $('table.rows').classList.toggle('no-place', !VIEW.some(n => n.lieu));

  $('#count').textContent = VIEW.length === NOTICES.length
    ? `${fmtN(NOTICES.length)} notices` : `${fmtN(VIEW.length)} of ${fmtN(NOTICES.length)}`;

  const pages = Math.max(1, Math.ceil(VIEW.length / PAGE_SIZE));
  $('#pager').innerHTML = `<button class="b b-sm" ${page === 0 ? 'disabled' : ''} id="prev" aria-label="Previous page">${ICON.left}</button>
     <span>${VIEW.length ? start + 1 : 0}&ndash;${Math.min(start + PAGE_SIZE, VIEW.length)} of ${fmtN(VIEW.length)}
       · <a href="${href(`#/data${filterQS() ? filterQS() + '&' : '?'}scope=results`)}">Export</a></span>
     <button class="b b-sm" ${page >= pages - 1 ? 'disabled' : ''} id="next" aria-label="Next page">${ICON.right}</button>`;
  $('#prev').onclick = () => { page--; render(); syncHash(); $('#scroll').scrollTop = 0; };
  $('#next').onclick = () => { page++; render(); syncHash(); $('#scroll').scrollTop = 0; };

  renderVolNav();
  if (MISSING) $('#empty').innerHTML = `<p>No notice with the identifier <code>${esc(MISSING)}</code>.</p>`;
  document.querySelectorAll('.rows thead th[data-sort]').forEach(th => {
    th.classList.toggle('sorted', th.dataset.sort === sortKey);
    th.querySelector('.caret').innerHTML = sortAsc ? '&#9650;' : '&#9660;';
  });
}

// The volumes, and the districts of the one chosen, with the number of notices each holds
// in the current results. The same on the side of the list and of the map.
function renderVolNav() {
  const by = {}, rows = filtered({ ...F, vol: '', district: '', place: '' }), districts = F.vol ? districtsOf(F.vol) : [];
  for (const n of rows) by[n.volume] = (by[n.volume] || 0) + 1;
  const link = (view, change, c, cls, inner) => `<a class="${cls}" ${c
    ? `href="${esc(href(`#/${view}` + filterQS({ ...F, district: '', place: '', ...change }, 0)))}"` : 'aria-disabled="true"'}>${inner}<i>${fmtN(c)}</i></a>`;
  const inside = view => districts.map(d => link(view, { district: d.en }, rows.filter(n => n.volume === F.vol && inDistrict(placeOf(n), d.en)).length,
    `d d${d.level}${F.district === d.en ? ' on' : ''}`, `<span>${esc(d.name)}</span>`)).join('');
  const item = (view, v, name, c) => link(view, { vol: v }, c, F.vol === v && !F.district ? 'on' : '', `<b>${v && roman(v)}</b><span>${name}</span>`);
  for (const [nav, view] of [['#volnav', 'browse'], ['#mapnav', 'map']])
    $(nav).innerHTML = item(view, '', 'All volumes', rows.length)
      + VOLS().map(v => item(view, v, esc((VOL_EN[v] || [''])[0]), by[v] || 0) + (v === F.vol ? inside(view) : '')).join('');
  for (const id of ['#fvol', '#mvol']) $(id).value = F.vol;
  for (const id of ['#fdist', '#mdist']) {
    $(id).hidden = !districts.length;
    $(id).innerHTML = '<option value="">All districts</option>' + districts.map(d =>
      `<option value="${esc(d.en)}" ${F.district === d.en ? 'selected' : ''}>${esc(d.en)}</option>`).join('');
  }
  // The filters that show nowhere else.
  const status = $('#fstatus').querySelector(`[value="${F.status}"]`), chip = (k, text) => text
    ? `<span class="chip">${esc(text)}<button title="Remove this filter" data-unset="${k}">&times;</button></span>` : '';
  const flag = chip('flag', F.flag && FLAGS[F.flag] ? FLAGS[F.flag][0] : '');
  $('#fchip').innerHTML = chip('place', F.place) + flag;
  $('#mchip').innerHTML = chip('status', F.status && status ? status.textContent : '') + flag;
}

// ---------------------------------------------------------------- notation
// Wraps the signs in spans WITHOUT altering a single character. Tags go in as
// sentinels and become HTML only at the end: the "/" sign is highlighted too,
// and replacing it directly would chew through every "</span>" already emitted.
const SENT = {
  'n-rest': ['', ''], 'n-err': ['', ''],
  'n-ext': ['', ''], 'n-dot': ['', ''],
  'n-slash': ['', ''], 'gl': ['', ''],
};
function markup(t) {
  const w = (cls, m) => SENT[cls][0] + m + SENT[cls][1];
  const pair = (cls, m) => w(cls, w('gl', m[0]) + m.slice(1, -1) + w('gl', m.slice(-1)));
  let h = esc(t);
  h = h.replace(/⎡[\s\S]*?⎤/g, m => pair('n-rest', m));
  h = h.replace(/⎣[\s\S]*?⎦/g, m => pair('n-err', m));
  h = h.replace(/\[[^\[\]]*?\]/g, m => pair('n-ext', m));
  h = h.replace(/\.{2,}/g, m => w('n-dot', m));
  h = h.replace(/\//g, m => w('n-slash', m));
  for (const [cls, [o, c]] of Object.entries(SENT))
    h = h.split(o).join(`<span class="${cls}">`).split(c).join('</span>');
  return h;
}

// `reference` mixes previous editions (Հրատ.) and photographs (Լուսանկ.). It is
// split for display only, and only when every segment starts with one of the
// two prefixes as printed; otherwise it is shown whole.
function splitRefs(t) {
  const idx = [...t.matchAll(/Հրատ\.|Լուսանկ(?:\.|(?=\s*\d))/g)].map(m => m.index);
  if (!idx.length || t.slice(0, idx[0]).trim()) return null;
  const segs = idx.map((s, i) => t.slice(s, idx[i + 1] ?? t.length).trim());
  return { ed: segs.filter(s => s.startsWith('Հրատ.')).join('\n'),
           ph: segs.filter(s => s.startsWith('Լուսանկ')).join('\n') };
}

// ---------------------------------------------------------------- detail
const seg = (attr, opts, cur) => `<div class="grp">${opts.map(([v, lbl]) =>
  `<button data-${attr}="${v}" class="${cur === v ? 'on' : ''}">${lbl}</button>`).join('')}</div>`;

function clearSelection() {
  const last = SEL;
  SEL = MISSING = null;
  $('#empty').hidden = false; $('#work').hidden = true;
  document.body.classList.remove('editing', 'has-notice');
  leaveNotice();
  render();
  syncHash();
  // Back from a notice, the list is where the reader left it.
  const tr = last && document.querySelector(`#rows tr[data-id="${CSS.escape(last)}"]`);
  if (tr) tr.scrollIntoView({ block: 'center' });
}

function citation(n) {
  const v = n.volume, vt = VOLUMES[v];
  const ed = vt ? ` (${surname(v)} ${vt[2]})` : '';
  const today = new Date().toISOString().slice(0, 10);
  return `Divan hay vimagrutʻyan ${roman(v)}${ed}, p. ${pub(n, 'page')}, no. ${pub(n, 'numero')}. `
    + `Corpus Inscriptionum Armenicarum Electronicum, Calfa, record ${n.id}, ${permalink(n)} `
    + `(${proofState(n).cite}; accessed ${today}). CC BY-SA 4.0.`;
}

function reportURL(n) {
  const body = [
    `Notice: ${n.id} (vol. ${roman(n.volume)}, p. ${pub(n, 'page')}, no. ${pub(n, 'numero')})`,
    pub(n, 'monument') ? `Lemma: ${pub(n, 'monument')}` : '',
    'Field concerned: (text / description / references / facsimile box / other)',
    'What is wrong:', '', '',
    `Source: ${permalink(n)}`,
    '_Reported from the reading interface; not an automatic correction._',
  ].filter(x => x !== null).join('\n');
  return `https://github.com/${CFG.propose}/issues/new?` +
    new URLSearchParams({ title: `Report: ${n.id}`, body });
}

function select(id, { keepEdit = true } = {}) {
  const n = BYID.get(id);
  if (!n) {
    SEL = null;
    $('#empty').hidden = false; $('#work').hidden = true;
    document.body.classList.add('has-notice');
    MISSING = id;
    return;
  }
  if (id !== SEL && !keepEdit) EDITING = false;
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  SEL = id; MISSING = null;
  document.body.classList.toggle('editing', EDITING);
  document.body.classList.add('has-notice');
  $('#empty').hidden = true; $('#work').hidden = false;
  document.querySelectorAll('#rows tr').forEach(tr => tr.classList.toggle('sel', tr.dataset.id === id));
  syncHash();

  const idx = VIEW.indexOf(n);
  $('#read').hidden = EDITING; $('#desk').hidden = !EDITING;
  if (EDITING) { leaveNotice(); renderDesk(n, idx); } else { leaveDesk(); renderNotice(n, idx); }
  renderBanner();
}

// ------------------------------------------------- the proofreading desk
// Fields on the left, the printed page on the right. Everything that serves
// checking and correcting lives here, and only here.
function renderDesk(n, idx) {
  const mine = PENDING[n.id];
  $('#dtop').innerHTML = `
    <div class="desk-top">
      <h1><span>Proofreading</span>${divanRef(n)}</h1>
      <div class="nt-steps">
        <button class="b b-icon" id="st-prev" aria-label="Previous notice" ${idx > 0 ? '' : 'disabled'}>${ICON.left}</button>
        <span>${idx >= 0 ? `${fmtN(idx + 1)} of ${fmtN(VIEW.length)}` : ''}</span>
        <button class="b b-icon" id="st-next" aria-label="Next notice" ${idx >= 0 && idx < VIEW.length - 1 ? '' : 'disabled'}>${ICON.right}</button>
      </div>
      <div class="desk-act">
        <span class="saved flash" id="saved">Saved</span>
        ${CFG.propose && mine ? `<button class="b b-main" id="pb-send">${mine.proposed_at ? 'Send again' : 'Send to GitHub'}</button>`
          : canValidate(n) ? `<button class="b b-main" id="validate-go" title="I have read this notice against the printed page and it is correct">${ICON.check}No errors, validate</button>` : ''}
        <button class="b" id="edit-done">${ICON.close}Close</button>
      </div>
    </div>
    ${editBar(n)}`;
  renderEditText(n);
  // Open on the page the crop is actually on: a notice can span two pages.
  const ec = effCrop(n);
  renderPage(n, PV.pid && n.pages.includes(PV.pid) ? PV.pid
    : (ec && n.pages.includes(ec.page) ? ec.page : n.pages[0]));
  wireDesk(n, idx);
}

function leaveDesk() {
  if (PV.off) { PV.off(); PV.off = null; }
  if (PV.ro) { PV.ro.disconnect(); PV.ro = null; }
  $('#dtop').innerHTML = $('#pane-text').innerHTML = $('#pane-page').innerHTML = '';
}

function editBar(n) {
  const mine = PENDING[n.id];
  return `<div class="editbar">
    <div class="seg"><label>Text</label>${seg('rev',
      [['unreviewed', 'Not proofread'], ['reviewed', 'Proofread'], ['needs_attention', 'Flag']],
      reviewOf(n))}</div>
    ${mine && mine.review_status === 'reviewed' && !(CORR[n.id] || {}).review_status
      ? '<span class="auto-rev" title="Correcting the text marks it proofread. Change it if you only fixed part of it.">proofread by your edit</span>' : ''}
    <span class="note">${CFG.propose
      ? 'Changes stay in this browser until you send them as a GitHub issue (a GitHub account is required).'
      : 'Changes are saved to this computer.'}</span>
  </div>`;
}

// Previous and next in the current results, from the reading view or the desk.
const makeStep = idx => d => {
  const m = VIEW[idx + d];
  if (!m) return;
  const i = idx + d;
  if (Math.floor(i / PAGE_SIZE) !== page) { page = Math.floor(i / PAGE_SIZE); render(); }
  select(m.id);
  const tr = document.querySelector(`#rows tr[data-id="${CSS.escape(m.id)}"]`);
  if (tr) tr.scrollIntoView({ block: 'nearest' });
};

function wireDesk(n, idx) {
  STEP = makeStep(idx);
  $('#st-prev').onclick = () => STEP(-1);
  $('#st-next').onclick = () => STEP(1);
  $('#edit-done').onclick = () => endEdit(true);
  const vg = $('#validate-go');
  if (vg) vg.onclick = () => validate(n.id);
  $('#dtop').querySelectorAll('[data-rev]').forEach(b =>
    b.onclick = () => save(n.id, { review_status: b.dataset.rev }));
  const send = $('#pb-send');
  if (send) send.onclick = () => propose(n.id);
}
let STEP = null;
document.addEventListener('click', () =>
  document.querySelectorAll('.menu .pop').forEach(p => p.hidden = true));

function endEdit(rerender) {
  if (!EDITING) return;
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  EDITING = false;
  document.body.classList.remove('editing');
  if (rerender && SEL) select(SEL);
  if (rerender) render();
  renderBanner();
}

// None of the signs is on a keyboard, and the corpus is defined by getting
// them exactly right - so they are buttons. Wrap the selection, or insert at
// the cursor with the caret left between the pair.
const MARKS = [
  ['⎡', '⎤', 'restored', 'text restored by the editor'],
  ['⎣', '⎦', 'correction', 'editor’s correction or addition'],
  ['[', ']', 'brackets', 'square brackets as printed'],
  ['...', '', 'lacuna', 'lost text'],
  ['/', '', 'line', 'line division as printed'],
];

function insertMark(el, open, close) {
  const s = el.selectionStart, e = el.selectionEnd, v = el.value;
  const sel = v.slice(s, e);
  el.value = v.slice(0, s) + open + sel + close + v.slice(e);
  const at = sel ? s + open.length + sel.length + close.length : s + open.length;
  el.focus();
  el.setSelectionRange(at, at);
  el.dataset.touched = '1';
}

// Changed by this visitor and not published yet.
const isMine = (n, k) => {
  const p = PENDING[n.id];
  return !!(p && p.fields && k in p.fields && p.fields[k] !== pub(n, k));
};

function renderEditText(n) {
  const order = ['transcription', 'monument', 'description', 'nb_lignes', 'reference', 'note', 'page', 'numero'];
  $('#pane-text').innerHTML = `
    <div class="preview">${eff(n, 'transcription') ? markup(eff(n, 'transcription')) : '<span class="void">No transcription</span>'}</div>
    ${order.map(k => {
      const v = eff(n, k), dirty = isMine(n, k), before = isEdited(n, k);
      const big = ['transcription', 'description', 'reference', 'note'].includes(k);
      const rows = k === 'transcription' ? 8 : k === 'description' ? 3 : 2;
      return `<div class="fld ${dirty ? 'dirty' : ''}" data-k="${k}">
        <label>${LABEL[k]}
          ${dirty || (CFG.api && before) ? '<button class="rev">Undo</button>' : ''}
          ${!String(v).trim() ? '<span class="empty-note">empty</span>' : ''}</label>
        ${big ? `<textarea rows="${rows}">${esc(v)}</textarea>` : `<input value="${esc(v)}">`}
        ${k === 'transcription' ? `<div class="marks">${MARKS.map(([o, c, lbl, tip], i) =>
          `<button data-m="${i}" title="${esc(tip)} — wraps the selection"><b>${esc(o + (c ? ' ' + c : ''))}</b>${esc(lbl)}</button>`
          ).join('')}</div>` : ''}
        ${before ? `<details class="initial"><summary>Initial reading</summary><div>${esc(n[k] || '—')}</div></details>` : ''}
      </div>`;
    }).join('')}`;

  $('#pane-text').querySelectorAll('.fld').forEach(d => {
    const k = d.dataset.k, el = d.querySelector('textarea,input');
    const commit = () => {
      delete el.dataset.touched;
      save(n.id, { fields: { [k]: el.value === (n[k] ?? '') ? null : el.value } });
    };
    el.onchange = commit;
    // A sign inserted by button does not always set the browser's own dirty
    // flag, so a blur after clicking only buttons would otherwise lose the edit.
    el.onblur = () => { if (el.dataset.touched) commit(); };
    d.querySelectorAll('[data-m]').forEach(b => b.onmousedown = ev => {
      ev.preventDefault();
      const [o, c] = MARKS[+b.dataset.m];
      insertMark(el, o, c);
    });
    const rev = d.querySelector('.rev');
    if (rev) rev.onclick = () => save(n.id, { fields: { [k]: null } });
  });
}

// ------------------------------------------------- page viewer, in the pane
// Proofreading is a comparison, so the page scales inside its own pane, next
// to the text. The view state survives the re-render that follows every save.
let PV = { pid: null, zoom: 'width', sl: 0, st: 0, scale: 1, off: null };

function drawingBar(n, opts) {
  const ec = effCrop(n), st = cropStatusOf(n), settled = !!humanCrop(n) || st !== 'unreviewed';
  const say = st === 'rejected' ? 'This notice has no drawing.'
    : settled ? (st === 'corrected' ? 'Box set by hand.' : 'Confirmed.')
    : ec ? 'Matched automatically, to be confirmed.'
    : opts.length ? 'Choose the drawing of this notice.' : 'None found on this page. Draw a box if there is one.';
  return `<div class="dw">
    <div class="dw-head"><h3>Drawing</h3><span>${say}</span>
      ${ec && !settled ? `<button class="b b-sm b-main" id="crop-ok">Confirm drawing ${opts.findIndex(o => isCurrent(n, o)) + 1}</button>` : ''}
      ${settled ? '<button class="b b-bare" id="draw-clear">Undo</button>' : ''}</div>
    <div class="dw-row">${opts.map((o, i) => `<button data-opt="${i}" class="${isCurrent(n, o) ? 'on' : ''}"
        style="--ar:${ratioOf(o).toFixed(3)}" aria-label="Use drawing ${i + 1}">${optionThumb(n, o)}<b>${i + 1}</b></button>`).join('')}
      <button id="crop-remove" class="dw-none ${st === 'rejected' ? 'on' : ''}">No drawing</button></div>
  </div>`;
}

function renderPage(n, pid) {
  const geo = n.page_geometry[pid];
  if (PV.pid !== pid) Object.assign(PV, { pid, zoom: 'width', sl: 0, st: 0, scale: 1 });

  if (!geo) {
    $('#pane-page').innerHTML = `<div class="nocrop">No page image for ${esc(pid || '-')}</div>`;
    return;
  }
  const hc = humanCrop(n), ec = effCrop(n);
  const tabs = n.pages.length > 1
    ? `<div class="pagetabs">${n.pages.map(p =>
        `<button data-pg="${esc(p)}" class="${p === pid ? 'on' : ''}"
           title="${ec && ec.page === p ? 'the facsimile drawing is on this page' : ''}"
          >${esc(p.replace(/^CatInsc_\d+_0*/, 'scan '))}${ec && ec.page === p ? ' &#9679;' : ''}</button>`).join('')}</div>` : '';

  const opts = drawingOptions(n), numOf = b => opts.findIndex(o => o.pid === pid && o.box.join() === b.join()) + 1;
  const pcBox = b => `left:${100 * b[0] / geo.width}%;top:${100 * b[1] / geo.height}%;` +
                     `width:${100 * (b[2] - b[0]) / geo.width}%;height:${100 * (b[3] - b[1]) / geo.height}%`;
  const effBox = ec && ec.page === pid
    ? `<div class="bx edit" id="ebox" style="${pcBox(ec.box)}">
        <label>${numOf(ec.box) || ''}</label>
        ${['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].map(h => `<span class="hd" data-h="${h}"></span>`).join('')}
      </div>` : '';

  $('#pane-page').innerHTML = `
    <div class="pagecard">
      ${drawingBar(n, opts)}
      <div class="pvtools">
        <h3>Printed page</h3>
        <div class="seg2" id="zoom">
          <button data-z="fit">Fit</button><button data-z="width">Width</button>
          <button data-z="1">100%</button><button data-z="2">200%</button>
        </div>
        <span class="zpct" id="zpct" title="Pinch, or hold Ctrl and scroll, to zoom"></span>
        ${tabs}
        <a class="vopen" href="${pageURL(pid)}" target="_blank" rel="noopener">Full scan &#8599;</a>
      </div>
      <div class="pageview" id="pv"><div class="stage" id="stage">
        <img src="${pageURL(pid)}" alt="Page ${esc(pid)}" draggable="false">
        ${opts.filter(o => o.pid === pid && !isCurrent(n, o)).map(o =>
          `<div class="bx" data-box="${o.box.join(',')}" style="${pcBox(o.box)}"
             title="Click if this is the drawing of the notice"><label>${numOf(o.box)}</label></div>`).join('')}
        ${effBox}
      </div></div>
      <div class="pvmeta">
        <span><kbd>Shift</kbd> + drag to draw a box${ec ? ', <kbd>Del</kbd> to remove it' : ''}</span>
        <span>${esc(pid)}</span>
      </div>
    </div>`;

  wirePage(n, pid, geo);
}

// A crop is coordinates, so the browser cuts it out of the page scan with CSS.
const cropWin = (g, pid, [x1, y1, x2, y2], src = pageURL(pid), alt = `Facsimile drawing from ${pid}`) => {
  const cw = x2 - x1, ch = y2 - y1;
  return `<div class="cropwin" style="aspect-ratio:${cw} / ${ch};--ar:${cw / ch}">
    <img src="${src}" alt="${esc(alt)}"
         style="width:${100 * g.width / cw}%;left:${-100 * x1 / cw}%;top:${-100 * y1 / ch}%"></div>`;
};
// Photographs: the plate's printed number was read and matched to the notice's
// reference ("Լուսանկ. տախտ. I, 1"). Like a facsimile, a photograph is only
// coordinates on the plate scan, in `divan_picture`; its `pairing` says how sure the match is.
const PHOTO_OK = ['auto', 'plate_fixed', 'fuzzy', 'number_only', 'notice_only', 'notice_differs', 'plate', 'content'];
const photoBoxes = n => ((n.divan_picture || {}).boxes || []).filter(b => PHOTO_OK.includes(b.match));
const PHOTO_NOTE = {
  plate_fixed: b => `printed on plate ${b.plate}; the notice cites ${b.cited}`,
  fuzzy: b => `printed number one character from the citation (${b.cited}): to be checked`,
  number_only: b => `printed on plate ${b.plate}; the notice cites ${b.cited}: to be checked`,
  // vol. 3: each photograph's caption also prints the number of its notice
  notice_only: b => b.cited ? `the caption names this notice; the notice cites ${b.cited}: to be checked`
    : `found by the notice number in its caption`,
  notice_differs: b => `the caption names notice ${(b.notices || []).join(', ')}: to be checked`,
  // vols. 5-7: given by hand, the inscription on the photograph being the notice's
  content: b => b.cited ? `identified by its inscription; the notice cites ${b.cited}`
    : `identified by its inscription; the notice does not cite it`,
};
function wirePage(n, pid, geo) {
  const pv = $('#pv'), stage = $('#stage');

  // Zoom: four presets, plus pinch. macOS reports a pinch as a wheel event
  // with ctrlKey, which must be prevented or the browser zooms itself.
  const fitScale = () => Math.min((pv.clientWidth - 20) / geo.width,
                                  (pv.clientHeight - 20) / geo.height);
  const frame = pageFrame(geo);
  const widthScale = () => (pv.clientWidth - 20) / (frame[2] - frame[0]);
  const paintScale = () => {
    stage.style.width = Math.round(geo.width * PV.scale) + 'px';
    $('#zoom').querySelectorAll('button').forEach(b =>
      b.classList.toggle('on', b.dataset.z === String(PV.zoom)));
    $('#zpct').textContent = Math.round(PV.scale * 100) + '%';
  };
  const setZoom = z => {
    PV.zoom = z;
    PV.scale = z === 'fit' ? fitScale() : z === 'width' ? widthScale() : parseFloat(z);
    paintScale();
    if (z === 'width') {
      pv.scrollLeft = frame[0] * PV.scale;
      if (!PV.st) pv.scrollTop = frame[1] * PV.scale;
    }
  };
  // Scale about the point under the cursor.
  const zoomAt = (scale, cx, cy) => {
    const r0 = stage.getBoundingClientRect();
    const fx = (cx - r0.left) / r0.width, fy = (cy - r0.top) / r0.height;
    PV.zoom = 'custom';
    PV.scale = clamp(scale, 0.04, 6);
    paintScale();
    const r1 = stage.getBoundingClientRect();
    pv.scrollLeft += (r1.left + fx * r1.width) - cx;
    pv.scrollTop += (r1.top + fy * r1.height) - cy;
  };

  if (PV.zoom === 'custom') paintScale(); else setZoom(PV.zoom);
  if (PV.sl || PV.st) { pv.scrollLeft = PV.sl; pv.scrollTop = PV.st; }
  pv.onscroll = () => { PV.sl = pv.scrollLeft; PV.st = pv.scrollTop; };
  $('#zoom').querySelectorAll('button').forEach(b => b.onclick = () => setZoom(b.dataset.z));

  // The pane has no width on the first frame after it is revealed; recompute
  // whenever it actually resizes.
  if (window.ResizeObserver) {
    const ro = new ResizeObserver(() => {
      if (PV.zoom === 'fit' || PV.zoom === 'width') setZoom(PV.zoom);
    });
    ro.observe(pv);
    if (PV.ro) PV.ro.disconnect();
    PV.ro = ro;
  }

  pv.addEventListener('wheel', e => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    zoomAt(PV.scale * Math.exp(-e.deltaY / 180), e.clientX, e.clientY);
  }, { passive: false });

  $('#pane-page').querySelectorAll('[data-pg]').forEach(b =>
    b.onclick = () => { PV.pid = null; renderPage(n, b.dataset.pg); });
  const clear = $('#draw-clear');
  if (clear) clear.onclick = () => save(n.id, { crop: null, crop_status: 'unreviewed' });
  const rm = $('#crop-remove');
  if (rm) rm.onclick = () => save(n.id, { crop: null, crop_status: 'rejected' });
  // Confirming is a judgement about a specific rectangle: pin it.
  const ok = $('#crop-ok');
  if (ok) ok.onclick = () => save(n.id, { crop: effCrop(n), crop_status: 'accepted' });
  const opts = drawingOptions(n);
  $('#pane-page').querySelectorAll('[data-opt]').forEach(b => b.onclick = () => {
    const o = opts[+b.dataset.opt];
    PV.pid = o.pid === pid ? PV.pid : null;
    save(n.id, { crop: { page: o.pid, box: o.box }, crop_status: 'accepted' });
  });

  // Clicking one of the detector's other boxes adopts it for this notice.
  stage.querySelectorAll('.bx[data-box]').forEach(b => b.onclick = e => {
    e.stopPropagation();
    save(n.id, { crop: { page: pid, box: b.dataset.box.split(',').map(Number) },
                 crop_status: 'accepted' });
  });

  // ---- pan / move / resize / draw, all decided at mousedown.
  const ebox = $('#ebox');
  const toPage = e => {
    const r = stage.getBoundingClientRect();
    return [(e.clientX - r.left) / PV.scale, (e.clientY - r.top) / PV.scale];
  };
  const paint = (el, b) => Object.assign(el.style, {
    left: 100 * b[0] / geo.width + '%', top: 100 * b[1] / geo.height + '%',
    width: 100 * (b[2] - b[0]) / geo.width + '%', height: 100 * (b[3] - b[1]) / geo.height + '%'
  });
  const boxOf = el => [el.offsetLeft / PV.scale, el.offsetTop / PV.scale,
                       (el.offsetLeft + el.offsetWidth) / PV.scale,
                       (el.offsetTop + el.offsetHeight) / PV.scale].map(Math.round);

  let mode = null, start = null, box0 = null, live = null, ghost = null, pan0 = null;

  pv.onmousedown = e => {
    if (e.button !== 0) return;
    const hd = e.target.closest('.hd');
    const onEdit = e.target.closest('.bx.edit');
    if (EDITING && e.target.closest('.bx[data-box]')) return;
    start = toPage(e); live = null;
    if (EDITING && hd && ebox) { mode = 'resize:' + hd.dataset.h; box0 = boxOf(ebox); }
    else if (EDITING && onEdit && ebox) { mode = 'move'; box0 = boxOf(ebox); }
    else if (EDITING && e.shiftKey) {
      mode = 'draw'; box0 = null;
      ghost = document.createElement('div');
      ghost.className = 'bx edit'; stage.appendChild(ghost);
    } else {
      mode = 'pan'; pan0 = [pv.scrollLeft, pv.scrollTop, e.clientX, e.clientY];
      pv.classList.add('pan');
    }
    e.preventDefault();
  };

  const onMove = e => {
    if (!mode) return;
    if (mode === 'pan') {
      pv.scrollLeft = pan0[0] - (e.clientX - pan0[2]);
      pv.scrollTop = pan0[1] - (e.clientY - pan0[3]);
      return;
    }
    const [x, y] = toPage(e), dx = x - start[0], dy = y - start[1];
    let b;
    if (mode === 'draw') {
      b = [Math.min(start[0], x), Math.min(start[1], y), Math.max(start[0], x), Math.max(start[1], y)];
    } else if (mode === 'move') {
      const w = box0[2] - box0[0], h = box0[3] - box0[1];
      const nx = clamp(box0[0] + dx, 0, geo.width - w), ny = clamp(box0[1] + dy, 0, geo.height - h);
      b = [nx, ny, nx + w, ny + h];
    } else {
      b = box0.slice();
      const d = mode.slice(7);
      if (d.includes('n')) b[1] = clamp(box0[1] + dy, 0, b[3] - 20);
      if (d.includes('s')) b[3] = clamp(box0[3] + dy, b[1] + 20, geo.height);
      if (d.includes('w')) b[0] = clamp(box0[0] + dx, 0, b[2] - 20);
      if (d.includes('e')) b[2] = clamp(box0[2] + dx, b[0] + 20, geo.width);
    }
    live = b.map(Math.round);
    paint(mode === 'draw' ? ghost : ebox, live);
  };

  const onUp = () => {
    if (!mode) return;
    const m = mode, b = live;
    mode = null; pv.classList.remove('pan');
    if (ghost) { ghost.remove(); ghost = null; }
    if (m === 'pan' || !b) return;
    if (b[2] - b[0] < 20 || b[3] - b[1] < 20) return;
    // The detector's box is never written to; this creates a human crop that shadows it.
    save(n.id, { crop: { page: pid, box: b }, crop_status: 'corrected' });
  };

  if (PV.off) PV.off();
  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
  PV.off = () => {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
  };
}

const refit = () => {
  const z = $('#zoom');
  if (z && (PV.zoom === 'fit' || PV.zoom === 'width')) z.querySelector(`[data-z="${PV.zoom}"]`).click();
};
addEventListener('resize', refit);

// Coming back to the tab is the moment a correction is most likely to have
// landed - the issue was just filed in the other one.
addEventListener('visibilitychange', () => {
  if (document.hidden || !Object.keys(PENDING).length) return;
  checkNow(null);
});

// ---------------------------------------------------------------- splitters
// Widths persist; double-click a divider to reset it.
function makeSplit(handle, target, key, min, max) {
  const saved = parseFloat(pref(key) || '');
  if (saved) target.style.width = saved + 'px';
  handle.addEventListener('dblclick', () => {
    try { localStorage.removeItem(key); } catch (_) {}
    target.style.width = ''; refit();
  });
  handle.addEventListener('mousedown', e => {
    e.preventDefault();
    const x0 = e.clientX, w0 = target.getBoundingClientRect().width;
    handle.classList.add('on'); document.body.classList.add('resizing');
    const mv = ev => {
      const avail = target.parentElement.getBoundingClientRect().width;
      target.style.width = clamp(w0 + (ev.clientX - x0), min, Math.min(max, avail - min)) + 'px';
    };
    const up = () => {
      removeEventListener('mousemove', mv); removeEventListener('mouseup', up);
      handle.classList.remove('on'); document.body.classList.remove('resizing');
      pref(key, parseFloat(target.style.width));
      refit();
    };
    addEventListener('mousemove', mv); addEventListener('mouseup', up);
  });
}
makeSplit($('#split-detail'), $('#pane-text'), 'pane.text', 260, 1000);

// ---------------------------------------------------------------- save
// The single gate on every write path: outside the edit session of this very
// notice, nothing a visitor does can stage or save a correction.
async function save(id, payload) {
  if (!EDITING || id !== SEL) return;
  if (!CFG.api) return stage(id, payload);
  const r = await fetch(CFG.api + '/notices/' + encodeURIComponent(id),
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  const d = await r.json();
  if (d.error) { alert(d.error); return; }
  if (d.correction) CORR[id] = d.correction; else delete CORR[id];
  HAY.delete(id);
  select(id);
  const s = $('#saved');
  if (s) { s.classList.add('show'); setTimeout(() => s.classList.remove('show'), 1100); }
}

// ------------------------------------------------- proposals (public site)
// raw.githubusercontent is unlimited but cached for about five minutes; the
// API is current but allows 60 requests an hour. So: the CDN for ordinary
// reading, the API only while someone is waiting on a correction of their own.
const LIVE_API = CFG.propose
  ? `https://api.github.com/repos/${CFG.propose}/contents/corrections.json` : null;

async function fetchCorrections({ fresh = false } = {}) {
  if (fresh && LIVE_API) {
    try {
      const r = await fetch(LIVE_API, { headers: { Accept: 'application/vnd.github.raw' } });
      if (r.ok) return await r.json();
    } catch (_) { /* fall through to the CDN */ }
  }
  if (CFG.live) {
    try {
      const r = await fetch(CFG.live, { cache: 'no-cache' });
      if (r.ok) return await r.json();
    } catch (_) { /* keep whatever we have */ }
  }
  return null;
}

async function checkNow(btn) {
  if (btn) { btn.disabled = true; btn.textContent = 'Checking…'; }
  const live = await fetchCorrections({ fresh: true });
  if (live) { CORR = live; CORR_AT = new Date(); HAY.clear(); }
  const before = Object.keys(PENDING).length;
  reconcilePending();
  if (VIEWNAME === 'browse') { render(); if (SEL) select(SEL); }
  renderBanner();
  return before - Object.keys(PENDING).length;
}

// While something is awaiting GitHub, look again on a timer - a bounded
// number of times, so an abandoned tab does not spend the API limit.
let pollsLeft = 0, pollTimer = null;
function startPolling() {
  pollsLeft = 10;
  if (pollTimer) return;
  pollTimer = setInterval(async () => {
    const waiting = Object.values(PENDING).some(p => p.proposed_at);
    if (!waiting || pollsLeft-- <= 0 || document.hidden) {
      if (!waiting || pollsLeft <= 0) { clearInterval(pollTimer); pollTimer = null; }
      return;
    }
    await checkNow(null);
  }, 60000);
}
// A correction stops being "unsubmitted" when it turns up in the published
// data, not when the issue form opens: we never learn whether someone pressed
// Create. Comparing against what actually landed is the only honest signal.
function reconcilePending() {
  let changed = false;
  for (const [id, p] of Object.entries(PENDING)) {
    const live = CORR[id];
    if (!live) continue;
    const fieldsDone = Object.entries(p.fields || {})
      .every(([k, v]) => (live.fields || {})[k] === v);
    const cropDone = !p.crop || (live.crop
      && live.crop.page === p.crop.page
      && String(live.crop.box) === String(p.crop.box));
    const statusDone = !p.review_status || live.review_status === p.review_status;
    const cropStatusDone = !p.crop_status || live.crop_status === p.crop_status;
    if (fieldsDone && cropDone && statusDone && cropStatusDone) {
      delete PENDING[id]; changed = true;
    }
  }
  if (changed) savePending();
}
function stage(id, payload) {
  const p = PENDING[id] || (PENDING[id] = { id, fields: {} });
  // Correcting the text IS reviewing it - you cannot fix a transcription without
  // having read it against the page. So the first field edit marks it reviewed.
  // Moving a facsimile box does not: it says nothing about the text, and has
  // its own crop_status. Only as a default: an explicit choice wins, and it
  // never overrides a state already recorded in the published data.
  const substantive = Object.keys(payload.fields || {}).length;
  if (substantive && !payload.review_status && !p.review_status
      && !(CORR[id] || {}).review_status) {
    p.review_status = 'reviewed';
  }
  for (const [k, v] of Object.entries(payload.fields || {})) {
    if (v === null) delete p.fields[k]; else p.fields[k] = v;
  }
  if ('crop' in payload) p.crop = payload.crop;
  const base = CORR[id] || {};
  for (const k of ['review_status', 'crop_status']) {
    if (!payload[k]) continue;
    const isDefault = payload[k] === (base[k] || 'unreviewed');
    if (isDefault) delete p[k]; else p[k] = payload[k];
  }
  if (!Object.keys(p.fields).length && p.crop == null && !p.review_status && !p.crop_status)
    delete PENDING[id];
  else if (!PENDING[id]) PENDING[id] = p;
  savePending(); select(id); render(); renderBanner();
}

// The body carries ONLY the corrected value: including the model's value
// pushed 1% of notices past GitHub's URL cap for information the Action can
// look up itself.
function issueBody(n, p) {
  const payload = { id: n.id, fields: p.fields || {} };
  if (p.crop) payload.crop = p.crop;
  if (p.crop_status) payload.crop_status = p.crop_status;
  if (p.review_status) payload.review_status = p.review_status;
  return [
    `Notice **${n.id}** - volume ${n.volume}, page ${pub(n, 'page')}, no ${pub(n, 'numero')}`,
    pub(n, 'monument') ? `Monument: ${pub(n, 'monument')}` : '',
    '', 'Corrected: ' + ([...Object.keys(p.fields || {}),
        p.crop ? 'crop' : null, p.crop_status ? `crop marked ${p.crop_status}` : null,
        p.review_status ? `marked ${p.review_status.replace('_', ' ')}` : null]
        .filter(Boolean).join(', ') || 'nothing'),
    '', '<!-- correction:begin -->', '```json',
    JSON.stringify(payload, null, 1), '```', '<!-- correction:end -->', '',
    '_Submitted from the proofreading interface. Do not edit the block above -',
    'it is checked automatically and published, after review by an editor for contributors outside the team._',
  ].filter(x => x !== null).join('\n');
}

function issueURL(n, p) {
  const q = new URLSearchParams({
    title: `Correction: ${n.id} (${[...Object.keys(p.fields || {}),
      p.crop ? 'crop' : (p.crop_status ? 'crop ' + p.crop_status : null)]
      .filter(Boolean).join(', ') || 'review'})`,
    labels: 'correction',
    body: issueBody(n, p),
  });
  return `https://github.com/${CFG.propose}/issues/new?${q}`;
}

// Before anything opens: precisely what will go.
function describe(n, p) {
  const rows = [];
  for (const [k, v] of Object.entries(p.fields || {})) {
    const was = n[k] ?? '';
    rows.push(`<div class="cf-row"><b>${esc(LABEL[k] || k)}</b>
      <div class="cf-was">${was ? esc(was.slice(0, 240)) + (was.length > 240 ? '…' : '')
        : '<i>nothing was extracted</i>'}</div>
      <div class="cf-now">${esc(v.slice(0, 240))}${v.length > 240 ? '…' : ''}</div></div>`);
  }
  if (p.crop && n.page_geometry[p.crop.page]) rows.push(`<div class="cf-row"><b>Drawing</b>
    <div class="cf-crop" style="--ar:${ratioOf(p.crop).toFixed(3)}">${optionThumb(n, { pid: p.crop.page, box: p.crop.box })}</div></div>`);
  else if (p.crop_status) rows.push(`<div class="cf-row"><b>Drawing</b>
    <div class="cf-now">${esc({ rejected: 'this notice has no drawing', accepted: 'confirmed',
      unreviewed: 'left open' }[p.crop_status] || p.crop_status)}</div></div>`);
  if (p.review_status) rows.push(`<div class="cf-row"><b>Notice marked</b>
    <div class="cf-now">${esc({ reviewed: 'proofread against the printed page', needs_attention: 'flagged for review',
      unreviewed: 'not proofread' }[p.review_status] || p.review_status)}</div></div>`);
  return rows.join('') || '<div class="cf-row"><i>nothing to send</i></div>';
}

function propose(id, { title = 'Review correction', onCancel = null, onSend = null } = {}) {
  const n = BYID.get(id), p = PENDING[id];
  if (!n || !p) return;
  $('#cf-title').textContent = title;
  $('#cf-what').innerHTML = describe(n, p);
  $('#confirm').hidden = false;
  $('#cf-go').onclick = () => { $('#confirm').hidden = true; if (onSend) onSend(); sendToGitHub(id); };
  CF_CANCEL = () => { $('#confirm').hidden = true; if (onCancel) onCancel(); };
  $('#cf-cancel').onclick = CF_CANCEL;
}
let CF_CANCEL = null;

// Reading a notice against the page and finding nothing wrong is work too, and
// it deserves a record. Validate states exactly that, without opening the
// editor: it goes through the same GitHub issue as any correction. Unsent
// edits to the notice, if any, travel with it.
const canValidate = n => (CFG.propose || CFG.api) && reviewOf(n) !== 'reviewed'
  && !(PENDING[n.id] && PENDING[n.id].review_status === 'reviewed');

// One judgement, made from the reading view and sent through the same GitHub
// issue as any correction. Unsent edits to the notice, if any, travel with it.
async function submit(id, change, title, done) {
  if (CFG.api) {
    const was = EDITING;
    EDITING = true;
    await save(id, change);
    EDITING = was;
    if (done) done();
    return select(id);
  }
  const before = PENDING[id] ? JSON.parse(JSON.stringify(PENDING[id])) : null;
  const p = PENDING[id] || (PENDING[id] = { id, fields: {} });
  Object.assign(p, change);
  delete p.proposed_at;
  savePending();
  propose(id, {
    title, onSend: done,
    // Cancelling must leave nothing behind, or a reader who changed their mind
    // would find a "not submitted" change waiting for them.
    onCancel: () => {
      if (before) PENDING[id] = before; else delete PENDING[id];
      savePending(); select(id); render(); renderBanner();
    },
  });
}
const validate = id => submit(id, { review_status: 'reviewed' }, 'Validate this notice');
const chooseDrawing = (id, crop, crop_status, done) => submit(id, { crop, crop_status }, 'Propose this choice', done);

async function sendToGitHub(id) {
  const n = BYID.get(id), p = PENDING[id];
  if (!n || !p) return;
  const url = issueURL(n, p);
  p.proposed_at = new Date().toISOString();
  savePending(); renderBanner(); startPolling();
  if (SEL === id) select(id);
  if (url.length < 8000) { open(url, '_blank', 'noopener'); return; }
  // Above GitHub's cap the query string 414s, so hand it over by clipboard.
  try {
    await navigator.clipboard.writeText(issueBody(n, p));
    alert('This correction is too long for a pre-filled link, so it has been '
        + 'copied to your clipboard. A blank issue will open: paste it in.');
  } catch (_) {
    alert('This correction is too long for a pre-filled link. Copy the text from '
        + 'the transcription box, open the issue, and paste it in.');
  }
  open(`https://github.com/${CFG.propose}/issues/new?labels=correction`, '_blank', 'noopener');
}

// Readers never see the pending bar. Inside an edit session it is the list of
// what is waiting; outside, a small header badge keeps unsent work findable.
function renderBanner() {
  const bar = $('#propose-bar'), badge = $('#unsent');
  const ids = Object.keys(PENDING);
  const sent = ids.filter(i => PENDING[i].proposed_at).length;
  const unsent = ids.length - sent;
  badge.hidden = !CFG.propose || EDITING || !ids.length;
  if (!badge.hidden) {
    badge.textContent = unsent ? `${unsent} correction${unsent > 1 ? 's' : ''} not submitted`
                               : `${sent} awaiting publication`;
    badge.title = unsent ? 'Saved in this browser only. Open them and press Send to GitHub.'
                         : 'Submitted as GitHub issues; they appear once published, after review by an editor for contributors outside the team.';
    badge.onclick = () => go(`#/browse?flag=${unsent ? 'pending' : 'awaiting'}`);
  }
  bar.hidden = !CFG.propose || !EDITING || !ids.length;
  if (bar.hidden) return;
  bar.innerHTML = `
    ${unsent ? `<button class="link" data-goto="pending" title="Saved in this browser only. Press Send to GitHub on each notice."><b>${unsent}</b> not submitted</button>` : ''}
    ${sent ? `<button class="link" data-goto="awaiting"
        title="Submitted as GitHub issues. They appear once published, after review by an editor for contributors outside the team."><b>${sent}</b> awaiting publication</button>` : ''}
    ${sent ? '<button class="b b-sm" id="pb-check">Refresh</button>' : ''}
    ${SEL && PENDING[SEL] && PENDING[SEL].proposed_at ? '<button class="b b-sm" id="pb-done">Dismiss</button>' : ''}
    <button class="link end" id="pb-clear">Discard all</button>`;
  bar.querySelectorAll('[data-goto]').forEach(b =>
    b.onclick = () => { setFilter({ flag: b.dataset.goto }); EDITING = true; renderBanner(); });
  const chk = $('#pb-check');
  if (chk) chk.onclick = async () => {
    const n = await checkNow(chk);
    if (!n && $('#pb-check')) {
      $('#pb-check').disabled = false;
      $('#pb-check').textContent = 'Not yet';
    }
  };
  const done = $('#pb-done');
  if (done) done.onclick = () => { delete PENDING[SEL]; savePending(); select(SEL); render(); };
  $('#pb-clear').onclick = () => {
    if (!confirm(`Discard all ${ids.length} unsubmitted corrections?`)) return;
    PENDING = {}; savePending(); renderBanner(); if (SEL) select(SEL); render();
  };
}

// ---------------------------------------------------------------- keyboard
const typing = () => {
  const t = document.activeElement;
  return t && (['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) || t.isContentEditable);
};
addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    if (!$('#confirm').hidden) { if (CF_CANCEL) CF_CANCEL(); else $('#confirm').hidden = true; return; }
    document.querySelectorAll('.menu .pop').forEach(p => p.hidden = true);
    return;
  }
  if (VIEWNAME !== 'browse' || !SEL || typing() || !$('#confirm').hidden) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'ArrowLeft' && STEP) { e.preventDefault(); STEP(-1); return; }
  if (e.key === 'ArrowRight' && STEP) { e.preventDefault(); STEP(1); return; }
  // Delete removes the box, but only inside the edit session.
  if ((e.key === 'Delete' || e.key === 'Backspace') && EDITING) {
    if (document.activeElement && document.activeElement.tagName === 'BUTTON') return;
    const n = BYID.get(SEL);
    if (!n || !effCrop(n)) return;
    e.preventDefault();
    save(SEL, { crop: null, crop_status: 'rejected' });
  }
});

// ---------------------------------------------------------------- export
// Built in the browser from what this page holds: the extraction it shipped
// with and the corrections it read live from the data repository. Unsent
// local edits are never included.
const EXPORT_FIELDS = ['page', 'numero', 'monument', 'description', 'transcription',
                       'nb_lignes', 'reference', 'note'];

function pubCrop(n) {
  const c = CORR[n.id];
  if (c && c.crop) return { page: c.crop.page, box: c.crop.box, source: 'editor' };
  if (c && c.crop_status === 'rejected') return null;
  return n.yolo_box ? { ...detected(n), source: 'detector' } : null;
}

function record(n, vals, geo = false) {
  const c = CORR[n.id] || {};
  const corrected = EDITABLE.filter(k => c.fields && k in c.fields && c.fields[k] !== (n[k] ?? ''));
  const vt = VOLUMES[n.volume];
  const r = { id: n.id, volume: n.volume,
    volume_title: vt ? vt[0] : '', volume_editors: vt ? vt[1] : '', volume_year: vt ? vt[2] : '' };
  for (const k of EXPORT_FIELDS) r[k] = vals === 'machine' ? (n[k] ?? '') : pub(n, k);
  if (vals === 'both') { r.machine = {}; for (const k of EXPORT_FIELDS) r.machine[k] = n[k] ?? ''; }
  Object.assign(r, {
    review_status: ['reviewed', 'needs_attention'].includes(c.review_status) ? c.review_status : 'checked',
    corrected_fields: corrected,
    corrected_by: c.updated_by && c.updated_by !== 'local' ? c.updated_by : '',
    corrected_at: c.updated_at || '',
    approved_by: c.approved_by || '', approved_at: c.approved_at || '',
    crop: pubCrop(n), crop_status: c.crop_status || 'unreviewed',
    scan_pages: n.pages, scan_urls: n.pages.map(pageURL),
    permalink: permalink(n),
  });
  const p = placeOf(n) || {};
  Object.assign(r, { place: n.lieu || '', place_en: p.en || '', district: p.district || '', district_en: p.district_en || '',
    latitude: p.at ? p.at[0] : '', longitude: p.at ? p.at[1] : '', position: p.at ? p.position || 'exact' : '' });
  if (geo) Object.assign(r, { page_geometry: n.page_geometry, yolo_boxes: n.yolo_boxes,
                              yolo_box: n.yolo_box, yolo_pairing: n.yolo_pairing });
  return r;
}

const csvCell = v => {
  const s = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
function toCSV(rows, vals, geo = false) {
  const head = ['id', 'volume', 'volume_title', 'volume_year', ...EXPORT_FIELDS,
    ...(vals === 'both' ? EXPORT_FIELDS.map(k => k + '_machine') : []),
    'review_status', 'corrected_fields', 'corrected_by', 'corrected_at', 'approved_by', 'approved_at',
    'crop_page', 'crop_box', 'crop_source', 'scan_pages', 'scan_urls', 'permalink',
    'place', 'place_en', 'district', 'district_en', 'latitude', 'longitude', 'position',
    ...(geo ? ['page_geometry', 'yolo_boxes', 'yolo_pairing'] : [])];
  const lines = [head.join(',')];
  for (const n of rows) {
    const r = record(n, vals, geo);
    const flat = { ...r,
      ...(vals === 'both' ? Object.fromEntries(EXPORT_FIELDS.map(k => [k + '_machine', r.machine[k]])) : {}),
      corrected_fields: r.corrected_fields.join(' '),
      crop_page: r.crop ? r.crop.page : '', crop_box: r.crop ? r.crop.box.join(' ') : '',
      crop_source: r.crop ? r.crop.source : '',
      scan_pages: r.scan_pages.join(' '), scan_urls: r.scan_urls.join(' ') };
    lines.push(head.map(k => csvCell(flat[k])).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

function download(name, text, mime) {
  const bom = mime === 'text/csv' ? '﻿' : '';
  const url = URL.createObjectURL(new Blob([bom + text], { type: mime + ';charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

let PROV = null;
async function provenance() {
  if (PROV) return PROV;
  const noticesURL = CFG.data ? new URL(`${CFG.data}/notices.json`, document.baseURI).href : null;
  PROV = { notices: { url: noticesURL }, corrections: { url: CFG.live } };
  if (noticesURL) {
    try {
      const r = await fetch(noticesURL, { method: 'HEAD', cache: 'no-cache' });
      PROV.notices.modified = r.headers.get('last-modified');
    } catch (_) {}
  }
  if (CFG.propose) {
    try {
      const r = await fetch(`https://api.github.com/repos/${CFG.propose}/commits?path=corrections.json&per_page=1`);
      if (r.ok) {
        const [c] = await r.json();
        if (c) Object.assign(PROV.corrections, { commit: c.sha, date: c.commit.committer.date, html: c.html_url,
          pinned: `https://raw.githubusercontent.com/${CFG.propose}/${c.sha}/corrections.json` });
      }
    } catch (_) {}
  }
  return PROV;
}

function exportMeta(rows, vals, scopeLabel = '') {
  const p = PROV || {};
  return {
    title: 'Corpus Inscriptionum Armenicarum Electronicum (Divan Hay Vimagrutʻyan, vols I–X)',
    publisher: 'Calfa', site: SITE, licence: 'CC BY-SA 4.0',
    licence_url: 'https://creativecommons.org/licenses/by-sa/4.0/',
    generated_at: new Date().toISOString(),
    scope: scopeLabel, records: rows.length, values: vals,
    sources: {
      notices: { url: (p.notices || {}).url || null, last_modified: (p.notices || {}).modified || null },
      corrections: { url: CFG.live, loaded_at: CORR_AT ? CORR_AT.toISOString() : null,
                     latest_commit: (p.corrections || {}).commit || null,
                     latest_commit_date: (p.corrections || {}).date || null,
                     records: Object.keys(CORR).length },
      scans: CFG.images,
    },
    merge_rule: 'Each field takes the published correction when one exists, otherwise the machine extraction. Unsent local edits are excluded.',
    note: `Read automatically from the printed volumes and checked by ${CHECKED.by}. The printed page is authoritative.`,
  };
}

const describeFilters = f => [
  f.vol ? volShort(f.vol) : '', f.district, f.place, f.status ? `status: ${$('#fstatus').querySelector(`[value="${f.status}"]`).textContent.toLowerCase()}` : '',
  f.flag && FLAGS[f.flag] ? FLAGS[f.flag][0].toLowerCase() : '', f.q ? `search “${f.q}”` : '',
].filter(Boolean).join(', ');

function renderData(params) {
  const vols = VOLS();
  const scopeParam = params.get('scope');
  const hasResults = VIEW.length !== NOTICES.length;
  $('#exp-scope').innerHTML = `
    <label><input type="radio" name="scope" value="all" ${scopeParam !== 'results' ? 'checked' : ''}> All notices (${fmtN(NOTICES.length)})</label>
    <label><input type="radio" name="scope" value="vol"> Volume
      <select id="exp-vol">${vols.map(v => `<option value="${esc(v)}">${volShort(v)} — ${esc((VOL_EN[v] || [''])[0])}</option>`).join('')}</select></label>
    <label><input type="radio" name="scope" value="results" ${scopeParam === 'results' ? 'checked' : ''} ${hasResults ? '' : 'disabled'}>
      Current results (${fmtN(VIEW.length)})${hasResults ? ` <span class="small">${esc(describeFilters(F))}</span>` : ''}</label>
    <span class="hint">“Current results” follows the filters and search set in Browse.</span>`;
  $('#exp-vol').onfocus = () => { document.querySelector('input[name=scope][value=vol]').checked = true; summary(); };

  const opts = () => {
    const scope = document.querySelector('input[name=scope]:checked').value;
    const vals = document.querySelector('input[name=vals]:checked').value;
    const fmt = document.querySelector('input[name=fmt]:checked').value;
    const geo = $('#exp-geo').checked;
    const vol = $('#exp-vol').value;
    const rows = scope === 'all' ? NOTICES : scope === 'vol' ? NOTICES.filter(n => n.volume === vol) : VIEW;
    const label = scope === 'all' ? 'all notices' : scope === 'vol' ? volShort(vol) : `results: ${describeFilters(F)}`;
    const tag = scope === 'all' ? 'all' : scope === 'vol' ? `vol${vol}` : 'results';
    return { scope, vals, fmt, geo, rows, label, tag };
  };
  const summary = () => {
    const o = opts();
    $('#exp-sum').textContent = `${fmtN(o.rows.length)} records · ${o.fmt.toUpperCase()} · ${
      { current: 'current values', machine: 'machine values only', both: 'current and machine values' }[o.vals]}`;
  };
  document.querySelectorAll('#exp input, #exp select').forEach(i => i.onchange = summary);
  summary();

  const go = $('#exp-go');
  go.disabled = false;
  go.onclick = async () => {
    const o = opts();
    go.disabled = true; go.textContent = 'Preparing…';
    await provenance();
    const date = new Date().toISOString().slice(0, 10);
    const sha = PROV.corrections.commit ? '_' + PROV.corrections.commit.slice(0, 7) : '';
    const base = `armenian-inscriptions_${o.tag}_${date}${sha}`;
    if (o.fmt === 'csv') download(base + '.csv', toCSV(o.rows, o.vals, o.geo), 'text/csv');
    else if (o.fmt === 'json') download(base + '.json', JSON.stringify({
      meta: exportMeta(o.rows, o.vals, o.label), records: o.rows.map(n => record(n, o.vals, o.geo)) }, null, 1), 'application/json');
    else download(base + '.jsonl', o.rows.map(n => JSON.stringify(record(n, o.vals, o.geo))).join('\n') + '\n', 'application/x-ndjson');
    go.disabled = false; go.textContent = 'Download';
  };

  renderSources();
  provenance().then(renderSources);

  $('#fields-dict').innerHTML = `<thead><tr><th>Field</th><th>Content</th></tr></thead><tbody>${[
    ['id', 'Record identifier, used in permalinks.'],
    ['volume, volume_title, volume_year', 'Volume of the Divan, its title and year of publication.'],
    ['page, numero', 'Printed page and number of the notice in the volume.'],
    ['monument', 'Lemma: the opening words of the printed notice, usually a locator that continues into the description.'],
    ['description', 'Location of the inscription and description of its support, as printed.'],
    ['transcription', 'Diplomatic text with the editorial signs as printed.'],
    ['nb_lignes', 'Number of lines, as stated by the editor.'],
    ['reference', 'Previous editions (Հրատ.) and photographs (Լուսանկ.), as printed.'],
    ['note', 'Editor’s note.'],
    ['*_machine', 'With “Both”: the machine extraction of each field, whether or not it was corrected.'],
    ['review_status', `checked (against the printed page, by ${CHECKED.by}), reviewed (proofread in full) or needs_attention (flagged).`],
    ['corrected_fields, corrected_by, corrected_at', 'Fields changed by a specialist, with the contributor and date recorded in the data repository.'],
    ['approved_by, approved_at', 'Editor who reviewed and published a correction from outside the team, and when. Empty for corrections made by the team.'],
    ['crop, crop_status', 'Facsimile drawing box on the scan: page, [x1, y1, x2, y2] in scan pixels, and whether it came from the detector or an editor.'],
    ['scan_pages, scan_urls', 'Scanned page(s) the notice was read from, and their full-resolution images.'],
    ['permalink', 'Address of the notice on this site.'],
    ['place, place_en', 'Place, as named in the volume, and its English name.'],
    ['district, district_en', 'District under which the volume lists the place, or the title of the volume.'],
    ['latitude, longitude, position', 'Position of the place: exact, probable, approximate, or that of the place that contains it.'],
  ].map(([k, d]) => `<tr><td><code>${esc(k)}</code></td><td>${esc(d)}</td></tr>`).join('')}</tbody>`;
}

function renderSources() {
  const p = PROV || { notices: {}, corrections: {} };
  const repo = CFG.propose ? `https://github.com/${CFG.propose}` : null;
  const ext = (u, t) => `<a href="${esc(u)}" target="_blank" rel="noopener">${t}</a>`;
  $('#srcs').innerHTML = rowsHTML([
    ['Notices', `${fmtN(NOTICES.length)} records${p.notices.modified ? `, published ${esc(longDate(p.notices.modified))}` : ''}
      ${repo ? `<br>${ext(`${repo}/blob/main/notices.jsonl`, 'notices.jsonl')} on GitHub` : ''}`],
    ['Corrections', `${fmtN(Object.keys(CORR).length)} records${CORR_AT && CFG.live ? `, read live at ${CORR_AT.toTimeString().slice(0, 5)}` : ''}
      ${CFG.live ? `<br>${ext(CFG.live, 'corrections.json')}` : ''}${repo ? `<br>${ext(`${repo}/commits/main/corrections`, 'History')}` : ''}
      ${p.corrections.commit ? `<br>Latest commit ${ext(p.corrections.html, `<code>${p.corrections.commit.slice(0, 7)}</code>`)}, ${esc(longDate(p.corrections.date))}
        (${ext(p.corrections.pinned, 'pinned copy')})` : ''}`],
    ['Page scans', `<code>${esc((CFG.images || '/page').replace(/^https?:\/\//, ''))}/vol&lt;n&gt;/&lt;scan&gt;.jpg</code>`],
  ]);
}

// ---------------------------------------------------------------- about
// The corpus and the research projects built on it are credited separately,
// so a reader never mistakes a project's team or funders for the corpus's own.
const PEOPLE = {
  cvg: ['Chahan Vidal-Gorène', 'Calfa'],
  vk:  ['Victoria Khurshudyan', 'Inalco'],
  em:  ['Edita Matevosyan', 'Calfa · UFAR'],
  sk:  ['Seda Kirakosyan', 'Calfa · UFAR'],
  aa:  ['Arpine Avetisyan', 'Sorbonne-Nouvelle'],
  jg:  ['Jost Gippert', 'University of Hamburg'],
};
const TEAM = {
  corpus: [['cvg', 'Project leader'], ['vk', 'Project leader'], ['em', 'IT and ML engineer'],
           ['sk', 'IT and ML engineer'], ['aa', 'Scientific expert'], ['jg', 'Scientific advisor']],
  artsakh: [['aa', 'Project leader']],
  mesrop: [['cvg', 'Project leader']],
};
const PROJECTS = { corpus: 'Corpus', artsakh: 'The Artsakh corpus', mesrop: 'MESROP' };
// One entry per publication, tagged with the project it belongs to.
const PUBLICATIONS = [
  { project: 'mesrop', year: 2024, html: 'Vidal-Gorène, Chahan, and Aliénor Decours-Perez. “Detecting and Deciphering Damaged Medieval Armenian Inscriptions Using YOLO and Vision Transformers.” In <i>Document Analysis and Recognition – ICDAR 2024 Workshops</i>, edited by H. Mouchère and A. Zhu, 22–36. Lecture Notes in Computer Science 14936. Cham: Springer, 2024. <a href="https://doi.org/10.1007/978-3-031-70642-4_2" target="_blank" rel="noopener">doi:10.1007/978-3-031-70642-4_2</a>' },
];
const AVATAR = '<svg viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="15" r="7"/><path d="M6 37c1.5-8 7-12 14-12s12.5 4 14 12"/></svg>';
const personCard = ([k, role]) => `<div class="person"><div class="avatar">${AVATAR}</div>
  <b>${esc(PEOPLE[k][0])}</b><span>${esc(role)}</span><span class="team">${esc(PEOPLE[k][1])}</span></div>`;
const personLine = ([k]) => `<b>${esc(PEOPLE[k][0])}</b> <span class="small">(${esc(PEOPLE[k][1])})</span>`;

function renderPubs(project) {
  const sel = PROJECTS[project] ? project : '';
  $('#pubfilter').innerHTML = [['', 'All'], ...Object.entries(PROJECTS)].map(([k, l]) =>
    `<a href="${href(`#/about/publications${k ? '?project=' + k : ''}`)}" class="${k === sel ? 'on' : ''}">${esc(l)}</a>`).join('');
  const rows = PUBLICATIONS.filter(p => !sel || p.project === sel).sort((a, b) => b.year - a.year);
  const years = [...new Set(rows.map(p => p.year))];
  $('#pubs').innerHTML = rows.length ? years.map(y => `<h4 class="h4">${y}</h4><ol class="bib">${
    rows.filter(p => p.year === y).map(p => `<li>${p.html} <span class="ptag">${esc(PROJECTS[p.project])}</span></li>`).join('')
  }</ol>`).join('') : '<p class="small">No publications yet.</p>';
}

function renderAbout(sec, params = new URLSearchParams()) {
  if (!$('#notation').innerHTML) {
    $('#notation').innerHTML = `<tbody>${SIGNS.map(([g, d]) =>
      `<tr><td>${esc(g)}</td><td>${esc(d)}</td></tr>`).join('')}</tbody>`;
    $('#bib-divan').innerHTML = Object.keys(VOLUMES).map(v => {
      const [t, , y] = VOLUMES[v], [en, ed] = VOL_EN[v];
      return `<li>${esc(ed)}. ${arm('Դիվան հայ վիմագրության')}, ${roman(v)}:
        ${arm(t)} [Corpus of Armenian Inscriptions ${roman(v)}: ${esc(en)}]. Yerevan, ${y}.</li>`;
    }).join('');
    $('#cite-example').textContent = 'Divan hay vimagrutʻyan V (Barkhudaryan 1982), p. 20, no. 27. '
      + `Corpus Inscriptionum Armenicarum Electronicum, Calfa, record v5-n27, ${address('#/notice/v5-n27')} `
      + '(proofread; accessed 2026-12-31). CC BY-SA 4.0.';
    $('#team-corpus').innerHTML = TEAM.corpus.map(personCard).join('');
    $('#lead-artsakh').innerHTML = TEAM.artsakh.map(personLine).join(', ');
    $('#lead-mesrop').innerHTML = TEAM.mesrop.map(personLine).join(', ');
    $('#others').innerHTML = OTHER_PROJECTS.map(p => `<li><span class="plogo"><img src="${p.logo}" alt=""></span>
      <div><a href="${p.url}" target="_blank" rel="noopener">${esc(p.name)}</a> <span class="small">${esc(domainOf(p.url))}</span>
      <p>${esc(p.description)}</p></div></li>`).join('');
  }
  renderPubs(params.get('project'));
  if (LOADED) $('#artsakh-count').textContent = `Vol. V · ${fmtN(NOTICES.filter(n => n.volume === '5').length)} notices`;
  const id = sec || 'project';
  document.querySelectorAll('#toc a').forEach(a => a.classList.toggle('on', a.dataset.sec === id));
  const el = $('#s-' + id);
  if (el && sec) {
    const show = () => { if (VIEWNAME === 'about') el.scrollIntoView({ block: 'start' }); };
    show();
    document.fonts.ready.then(show);       // the text above takes its place with its fonts
  } else for (const e of [$('#v-about'), $('#v-about .body')]) e.scrollTop = 0;
}

// ---------------------------------------------------------------- wiring
$('#rows').addEventListener('click', e => {
  const tr = e.target.closest('tr');
  if (!tr || (e.target.closest('a') && elsewhere(e))) return;
  e.preventDefault();
  go(`#/notice/${encodeURIComponent(tr.dataset.id)}${filterQS()}`);   // so that Back returns to the list
});
document.querySelectorAll('.rows thead th[data-sort]').forEach(th => {
  th.insertAdjacentHTML('beforeend', '<span class="caret">&#9650;</span>');
  th.onclick = () => {
    if (sortKey === th.dataset.sort) sortAsc = !sortAsc;
    else { sortKey = th.dataset.sort; sortAsc = true; }
    apply();
  };
});
let qt;
$('#q').oninput = () => {
  clearTimeout(qt);
  qt = setTimeout(() => { if (LOADED) setFilter({ q: $('#q').value.trim() }); }, 200);
};
$('#q').onkeydown = e => { if (e.key === 'Enter' && LOADED) { clearTimeout(qt); setFilter({ q: $('#q').value.trim() }); } };
for (const id of ['#fvol', '#mvol']) $(id).onchange = () => setFilter({ vol: $(id).value });
for (const id of ['#fdist', '#mdist']) $(id).onchange = () => setFilter({ district: $(id).value });
for (const id of ['#volnav', '#mapnav']) $(id).onclick = e => {
  const a = e.target.closest('a[href]');
  if (!a || elsewhere(e)) return;
  e.preventDefault();
  const p = parseRoute(here(a)).params;
  setFilter({ vol: p.get('vol') || '', district: p.get('district') || '' });
};
for (const id of ['#fchip', '#mchip']) $(id).onclick = e => {
  const b = e.target.closest('[data-unset]');
  if (b) setFilter({ [b.dataset.unset]: '' });
};
$('#fstatus').onchange = () => setFilter({ status: $('#fstatus').value });
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-copy-text]');
  if (!b) return;
  try { await navigator.clipboard.writeText(b.dataset.copyText); b.textContent = 'Copied'; } catch (_) { /* it can still be selected by hand */ }
});
$('#home-search').onsubmit = e => {
  e.preventDefault();
  const q = $('#hq').value.trim();
  if (!LOADED) return;
  $('#q').value = q;
  setFilter({ q });
};

if (!moved()) {
  route();
  load().catch(err => {
    document.querySelectorAll('.loading').forEach(p => {
      p.textContent = `The corpus could not be loaded (${err.message}).`;
      p.classList.add('failed');
      p.hidden = false;
    });
  });
}
