#!/usr/bin/env node
/* Build the published site: one real page per notice, per volume and per view.

       node tools/build-pages.mjs [OUT] [--data DIR] [--corrections FILE]

   OUT defaults to _site. Search engines ignore what follows a '#', and not all
   of them run the scripts that load the corpus, so every page is written here
   with its text, title, description and links. The scripts then take over in
   the browser as before.

   Nothing is rendered twice: the pages come from the site's own notice.js and
   app.js, run here without a browser. The notices and the corrections are read
   from the data repository: from GitHub, or from the checkout named by --data.
   data/notices.json, which the site loads, is written here from notices.jsonl,
   data/places.json from places.tsv, and data/introductions/, one file per volume,
   from introductions.jsonl. */
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { zonesOf } from './zones.mjs';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = name => { const at = args.indexOf(name); return at < 0 ? null : args.splice(at, 2)[1]; };
const dataDir = option('--data'), correctionsFile = option('--corrections') || (dataDir && join(dataDir, 'corrections.json'));
const OUT = resolve(args[0] || join(SRC, '_site'));
const MARK = '.built-by-build-pages';     // only a folder made here is ever emptied

const read = f => readFileSync(join(SRC, f), 'utf8');
const fail = m => { console.error(`build-pages: ${m}`); process.exit(1); };

// ------------------------------------------------------- the site, without a browser
// An element remembers what is written into it and shrugs off everything else.
const nothing = new Proxy(function () {}, {
  get: (_, k) => k === Symbol.toPrimitive ? () => '' : k === Symbol.iterator ? function* () {}
    : k === 'then' ? undefined : k === 'length' ? 0 : nothing,
  set: () => true, apply: () => nothing, construct: () => nothing,
});
const element = () => new Proxy({ innerHTML: '', textContent: '', value: '' }, {
  get: (o, k) => k in o ? o[k] : nothing,
  set: (o, k, v) => { o[k] = v; return true; },
});
const elements = new Map();
const $ = s => elements.get(s) || elements.set(s, element()).get(s);

const never = () => new Promise(() => {});
const page = {
  document: new Proxy({ querySelector: $, querySelectorAll: s => s === 'footer.site' ? [$(s)] : [], baseURI: 'http://localhost/' },
    { get: (o, k) => k in o ? o[k] : nothing, set: () => true }),
  location: { hash: '', search: '', pathname: '/', origin: 'http://localhost', href: 'http://localhost/' },
  localStorage: { getItem: () => null, setItem() {} },
  history: nothing, navigator: {}, console, URL, URLSearchParams, fetch: never,
  addEventListener() {}, setTimeout() {}, clearTimeout() {}, setInterval() {}, clearInterval() {},
};
page.window = page;
vm.createContext(page);
let config = `${read('config.js').trimEnd()}\nwindow.RVW.paths = true;   // every notice has a page: see tools/build-pages.mjs\n`;
for (const [f, js] of [['config.js', config], ...['places.js', 'notice.js', 'app.js'].map(f => [f, read(f)])])
  vm.runInContext(js, page, { filename: f });
const site = code => vm.runInContext(code, page);

// ---------------------------------------------------------------- the corpus
async function dataFile(name, file, optional = false) {
  if (file) return optional && !existsSync(file) ? '' : readFileSync(file, 'utf8');
  const url = page.RVW.live.replace(/[^/]+$/, name), r = await fetch(url).catch(e => fail(`${url}: ${e.message}`));
  return r.ok ? r.text() : optional && r.status === 404 ? '' : fail(`${url} answered ${r.status}`);
}
// One record per line.
const records = async (name, optional) =>
  (await dataFile(name, dataDir && join(dataDir, name), optional)).split('\n').flatMap((line, i) => {
    if (!line.trim()) return [];
    try { return [JSON.parse(line)]; }
    catch (e) { return fail(`${name}, line ${i + 1}: ${e.message}`); }
  });
// The raw answer of the model is large, and nothing on the site uses it.
page.corpus = { notices: (await records('notices.jsonl')).map(({ raw_text, ...n }) => n),
                corrections: JSON.parse(await dataFile('corrections.json', correctionsFile)),
                introductions: await records('introductions.jsonl', true) };
// The table of places: names in both languages, district, position and links.
const [columns, ...lines] = (await dataFile('places.tsv', dataDir && join(dataDir, 'places.tsv'))).split(/\r?\n/).filter(Boolean).map(l => l.split('\t'));
const lacking = ['volume', 'lieu', 'en', 'district', 'district_en', 'latitude', 'longitude', 'position', 'wikipedia', 'encyclopedia', 'encyclopedia_url']
  .filter(c => !columns.includes(c));
if (lacking.length) fail(`places.tsv has no column ${lacking.join(', ')}`);
page.corpus.places = lines.map(cells => {
  const p = Object.fromEntries(columns.map((c, i) => [c, (cells[i] || '').trim()])), at = [p.latitude, p.longitude].map(parseFloat);
  const urls = p.encyclopedia_url.split(' ').filter(Boolean), refs = p.encyclopedia.split('; ');
  return { volume: p.volume, lieu: p.lieu, en: p.en || p.lieu, district: p.district, district_en: p.district_en,
    ...(at.every(Number.isFinite) ? { at, ...(p.position === 'exact' ? {} : { position: p.position || 'approximate' }) } : {}),
    ...(p.wikipedia ? { wikipedia: p.wikipedia.split(' ') } : {}), ...(urls.length ? { encyclopedia: urls.map((u, i) => [refs[i] || u, u]) } : {}) };
});
// A notice has the place of its name in its volume. Two villages of volume V are both called
// Ղարաբուլաղ: the district printed in the introductions tells which.
const printed = new Map(page.corpus.introductions.flatMap(i => i.district ? i.notices.map(id => [id, i.district.toLowerCase()]) : []));
const named = new Map(), unknown = new Set(), key = (volume, lieu) => `${volume}\t${lieu}`;
page.corpus.places.forEach((p, i) => named.set(key(p.volume, p.lieu), [...named.get(key(p.volume, p.lieu)) || [], i]));
for (const n of page.corpus.notices) {
  const found = named.get(key(n.volume, n.lieu)) || [];
  const at = found.find(i => page.corpus.places[i].district.toLowerCase() === printed.get(n.id)) ?? found[0];
  if (at !== undefined) n.place = at; else if (n.lieu) unknown.add(`${n.volume} ${n.lieu}`);
}
if (unknown.size) console.warn(`build-pages: not in places.tsv: ${[...unknown].join('; ')}`);
page.corpus.zones = zonesOf(page.corpus.places, JSON.parse(read('assets/border.json')).line);
if (!page.corpus.notices.length || !Object.keys(page.corpus.corrections).length) fail('the corpus is empty');
site('NOTICES = corpus.notices; CORR = corpus.corrections; GAZ = corpus.places; NOTICES.forEach(n => BYID.set(n.id, n)); addIntroductions(corpus.introductions); apply(false)');
// The text of an introduction is written in the page of the first notice of the place only.
// Repeated in all of them it would be most of the page, and search engines leave out pages
// that look alike. The others say where it is, until the scripts bring it.
site(`const introWhole = introBody;
introBody = (intro, n) => {
  const first = BYID.get(intro.notices[0]);
  return first === n ? introWhole(intro) : '<p class="small elsewhere">The text is with the first inscription of the place, <a href="'
    + href('#/notice/' + encodeURIComponent(first.id)) + '">' + volShort(first.volume) + ', no. ' + esc(pub(first, 'numero')) + '</a>.</p>';
}`);
// They come volume after volume: the site asks only for those there are.
const introduced = [...new Set(page.corpus.introductions.map(i => i.volume))];
if (introduced.length) config += `window.RVW.introductions = ${JSON.stringify(introduced)};\n`;
const { esc, href, address, region, shorten, noticeTitle, volumeTitle, pub, arm, imagesOf, viewerHTML, drawingAsk,
        noticeHTML, placeOf, hasDistrict, VOLUMES, VOL_EN, volShort, roman, SITE_NAME, SITE, renderNoticeList } = site(`({
  esc, href, address, region, shorten, noticeTitle, volumeTitle, pub, arm, imagesOf, viewerHTML, drawingAsk,
  noticeHTML, placeOf, hasDistrict, VOLUMES, VOL_EN, volShort, roman, SITE_NAME, SITE,
  renderNoticeList: vol => { F = filters(k => k === 'vol' && vol); apply(false); return VIEW; } })`);
const noticeRoute = n => `#/notice/${encodeURIComponent(n.id)}`, volumeRoute = v => `#/browse?vol=${v}`;

// ---------------------------------------------------------------- the template
const VIEW_RE = /<section class="view[^"]*" id="v-(\w+)"[^>]*>[\s\S]*?\n  <\/section>/g;
const hashOf = text => createHash('sha1').update(text).digest('hex').slice(0, 10);
let template = read('index.html')
  .replace(/href="(#\/[^"]*)"/g, (_, r) => `href="${esc(href(r))}"`)
  .replace(/(href|src)="(style\.css|config\.js|places\.js|notice\.js|app\.js)\?v=\w+"/g, (_, a, f) =>
    `${a}="${f}?v=${hashOf(f === 'config.js' ? config : read(f))}"`);
// Google shows a site's icon only if it is a file of its own.
let icon = null;
template = template.replace(/(<link rel="icon" href=")data:image\/svg\+xml,([^"]*)"/, (_, open, svg) => { icon = decodeURIComponent(svg); return `${open}/favicon.svg"`; });
if (!icon) fail('index.html changed shape: no icon');
const VIEWS = [...template.matchAll(VIEW_RE)].map(m => m[1]);
if (VIEWS.join() !== 'home,browse,map,data,about,proofreading') fail(`index.html changed shape: views ${VIEWS}`);

const once = (html, from, to, what) => {
  const parts = html.split(from);
  if (parts.length !== 2) fail(`index.html changed shape: ${what} found ${parts.length - 1} times`);
  return parts.join(to);
};
// Write `inner` into the element with this id, which index.html leaves without markup.
function fill(html, id, inner, attrs = '') {
  let n = 0;
  html = html.replace(new RegExp(`(<(\\w+)[^>]*\\bid="${id}"[^>]*)>[^<]*(</\\2>)`), (_, open, tag, close) => { n++; return `${open}${attrs}>${inner}${close}`; });
  return n ? html : fail(`index.html changed shape: no empty #${id}`);
}

const jsonLD = o => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, '\\u003c')}</script>`;
// `view` is the one shown. The others wait in a <template>, which is not part of
// the page; About, by far the longest, is left to its own page.
function write(file, { route, view, title, description, image, type = 'website', ld, notice = false, places = true, fills = {} }) {
  let html = template.replace(VIEW_RE, (s, v) => v === view ? s.replace(/^(<section[^>]*?) hidden>/, '$1>')
    : v === 'about' ? '' : `<template data-view="${v}">${s}</template>`);
  for (const [id, inner] of Object.entries(fills)) html = Array.isArray(inner) ? fill(html, id, ...inner) : fill(html, id, inner);
  if (notice) {      // in index.html the reader starts on the list
    html = once(html, '<div id="empty">', '<div id="empty" hidden>', '#empty');
    html = once(html, '<div id="work" hidden>', '<div id="work">', '#work');
  }
  if (!places) html = once(html, '<table class="rows">', '<table class="rows no-place">', 'the list');
  html = html.replace(`data-nav="${view}"`, `data-nav="${view}" class="on"`).replace('class="on" class="minor"', 'class="minor on"');
  if (html.includes('<footer class="site"></footer>'))
    html = html.replace('<footer class="site"></footer>', () => `<footer class="site">${$('footer.site').innerHTML}</footer>`);
  const url = address(route);
  html = once(html, '<meta charset="utf-8">', '<meta charset="utf-8">\n<base href="/">', 'charset');
  html = html.replace(/<title>[^<]*<\/title>/, () => `<title>${esc(title)}</title>`)
    .replace(/<meta name="description"[^>]*>/, () => [
      `<meta name="description" content="${esc(description)}">`,
      `<link rel="canonical" href="${esc(url)}">`,
      `<meta property="og:type" content="${type}">`,
      `<meta property="og:site_name" content="${SITE_NAME}">`,
      `<meta property="og:title" content="${esc(title)}">`,
      `<meta property="og:description" content="${esc(description)}">`,
      `<meta property="og:url" content="${esc(url)}">`,
      ...(image ? [`<meta property="og:image" content="${esc(image)}">`] : []),
      `<meta name="twitter:card" content="summary">`,
      ...(ld ? [jsonLD(ld)] : []),
    ].join('\n'));
  html = once(html, '\n<body>', `\n<body data-view="${view}"${notice ? ' class="has-notice"' : ''}>`, 'body');
  put(file, html);
  pages.push({ url, date: null });
  return pages[pages.length - 1];
}
const pages = [];
const put = (file, text) => { const f = join(OUT, file); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); };

// ---------------------------------------------------------------- output folder
if (existsSync(OUT)) {
  if (!existsSync(join(OUT, MARK))) fail(`${OUT} exists and was not made by this script; remove it or name another folder`);
  rmSync(OUT, { recursive: true });
}
mkdirSync(OUT, { recursive: true });
put(MARK, '');
for (const f of ['assets', 'data', 'style.css', 'places.js', 'notice.js', 'app.js', 'CNAME']) cpSync(join(SRC, f), join(OUT, f), { recursive: true });
writeFileSync(join(OUT, 'data/notices.json'), JSON.stringify(page.corpus.notices));
writeFileSync(join(OUT, 'data/places.json'), JSON.stringify({ places: page.corpus.places, zones: page.corpus.zones }));
// The copy the site falls back on when GitHub does not answer: the corrections of today.
writeFileSync(join(OUT, 'data/corrections.json'), JSON.stringify(page.corpus.corrections));
// Without what the site does not need: a place and its district are named by the notices.
for (const v of introduced) put(`data/introductions/${v}.json`, JSON.stringify(page.corpus.introductions
  .filter(i => i.volume === v).map(({ id, volume, numero, district, ...i }) => i)));
put('config.js', config);
put('favicon.svg', icon);

// ---------------------------------------------------------------- views
const CORPUS = 'Divan hay vimagrutʻyan';
const LICENCE = 'https://creativecommons.org/licenses/by-sa/4.0/';
const total = page.corpus.notices.length;
const publisher = { '@type': 'Organization', name: 'Calfa', url: 'https://calfa.fr' };
const repository = `https://github.com/${page.RVW.propose}`, raw = page.RVW.live.replace(/[^/]+$/, '');
const dataset = {
  '@context': 'https://schema.org', '@type': 'Dataset', '@id': `${SITE}#dataset`, name: SITE_NAME, alternateName: 'CIAE',
  description: `${total.toLocaleString('en')} notices of Armenian inscriptions from the ten volumes of the Corpus of Armenian Inscriptions `
    + `(${CORPUS}): text, place, description, bibliography and link to the printed page. Machine-read from the printed volumes and corrected by hand.`,
  url: SITE, sameAs: repository, license: LICENCE, inLanguage: 'hy', isAccessibleForFree: true, creator: publisher, publisher,
  keywords: ['Armenian inscriptions', 'Armenian epigraphy', CORPUS, 'Դիվան հայ վիմագրության'],
  spatialCoverage: Object.keys(VOL_EN).map(v => ({ '@type': 'Place', name: VOL_EN[v][0] })),
  distribution: [
    { '@type': 'DataDownload', name: 'Notices', encodingFormat: 'application/x-ndjson', contentUrl: `${raw}notices.jsonl` },
    { '@type': 'DataDownload', name: 'Corrections', encodingFormat: 'application/json', contentUrl: page.RVW.live },
  ],
};
const homeText = `Read and search ${total.toLocaleString('en')} Armenian inscriptions: the online version of the ${CORPUS}, `
  + 'the Corpus of Armenian Inscriptions, with text, place, bibliography and the printed page.';
const got = (...ids) => Object.fromEntries(ids.map(id => [id, $('#' + id).innerHTML || $('#' + id).textContent]));

site('renderFooters(); renderHome()');
write('index.html', { route: '#/', view: 'home', title: `${SITE_NAME} | Armenian inscriptions`, description: homeText,
  image: `${SITE}assets/featured/v5-n26.png`, fills: got('vol-list', 'home-note'),
  ld: [{ '@context': 'https://schema.org', '@type': 'WebSite', name: SITE_NAME, alternateName: 'CIAE', url: SITE, publisher }, dataset] });

site("renderAbout('')");
write('about.html', { route: '#/about', view: 'about', title: `About | ${SITE_NAME}`,
  description: `The ${SITE_NAME} (CIAE) is a digital version of the ${CORPUS}: project, team, method, editorial signs, bibliography and how to cite.`,
  fills: got('notation', 'bib-divan', 'cite-example', 'team-corpus', 'lead-artsakh', 'lead-mesrop', 'others', 'pubfilter', 'pubs') });

site('renderDash()');
write('proofreading.html', { route: '#/proofreading', view: 'proofreading', title: `Proofreading | ${SITE_NAME}`,
  description: 'Anyone can correct a notice of the corpus of Armenian inscriptions against the printed page. What needs checking, and progress by volume.',
  fills: got('dash-progress', 'queues', 'dash-vols') });

// The folder data/ holds the corpus itself: the page is written both ways, so
// that it is found whichever of the two GitHub Pages looks for first.
site('renderData(new URLSearchParams())');
const data = { route: '#/data', view: 'data', title: `Data | ${SITE_NAME}`, ld: dataset, fills: got('fields-dict'),
  description: `Download the corpus of ${total.toLocaleString('en')} Armenian inscriptions, one volume or a selection, as CSV, JSON or JSON Lines, under CC BY-SA 4.0.` };
write('data.html', data);
write('data/index.html', data); pages.pop();

const listFills = rows => ({ ...got('volnav', 'count'), rows });
renderNoticeList('');
write('browse.html', { route: '#/browse', view: 'browse', title: `Inscriptions | ${SITE_NAME}`,
  description: `Browse and search ${total.toLocaleString('en')} Armenian inscriptions by volume, place and text.`, fills: listFills($('#rows').innerHTML) });

site('countPlaces()');
write('map.html', { route: '#/map', view: 'map', title: `Map | ${SITE_NAME}`,
  description: `Map of the places of the ${total.toLocaleString('en')} Armenian inscriptions of the ${CORPUS}, by volume and district.`, fills: got('mapnav', 'mapcount') });

// ---------------------------------------------------------------- notices and volumes
const oneLine = t => t.replace(/\s+/g, ' ').trim();
const dateOf = n => {
  const c = page.corpus.corrections[n.id] || {};
  return [c.updated_at, c.images_at, c.approved_at].filter(Boolean).sort().pop()?.slice(0, 10) || null;
};
const latest = ns => ns.map(dateOf).filter(Boolean).sort().pop() || null;

function noticeLD(n, image) {
  const v = n.volume, url = address(noticeRoute(n)), text = pub(n, 'transcription').trim(), desc = oneLine(pub(n, 'description'));
  const about = [pub(n, 'monument'), n.lieu].map(t => oneLine(t || '')).filter(Boolean).join(', ');
  const date = dateOf(n), volume = { '@type': 'Place', name: VOL_EN[v][0] }, p = placeOf(n);
  const place = hasDistrict(p) ? { '@type': 'Place', name: p.district_en, alternateName: p.district, containedInPlace: volume } : volume;
  const here = p && { name: p.en, alternateName: oneLine(n.lieu), ...(p.wikipedia ? { sameAs: p.wikipedia.map(encodeURI) } : {}),
    ...(p.at && !p.position ? { geo: { '@type': 'GeoCoordinates', latitude: p.at[0], longitude: p.at[1] } } : {}) };
  return [{
    '@context': 'https://schema.org', '@type': 'CreativeWork', '@id': url, url, name: noticeTitle(n), identifier: n.id,
    genre: 'Inscription', inLanguage: 'hy', ...(about ? { about } : {}), ...(desc ? { description: desc } : {}), ...(text ? { text } : {}),
    contentLocation: n.lieu ? { '@type': 'Place', ...(here || { name: oneLine(n.lieu) }), containedInPlace: place } : place,
    // The site, not the Dataset: Google takes every Dataset it meets for a whole one, and reports what it lacks.
    isPartOf: { '@type': 'WebSite', name: SITE_NAME, url: SITE },
    isBasedOn: { '@type': 'Book', name: `${CORPUS} ${roman(v)}: ${VOLUMES[v][0]}`, inLanguage: 'hy', datePublished: String(VOLUMES[v][2]),
      author: VOL_EN[v][1].split(', ').map(name => ({ '@type': 'Person', name })) },
    pagination: String(pub(n, 'page')), publisher, license: LICENCE, ...(image ? { image } : {}), ...(date ? { dateModified: date } : {}),
  }, {
    '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [
      [SITE_NAME, SITE], [`${volShort(v)}: ${VOL_EN[v][0]}`, address(volumeRoute(v))], [`No. ${pub(n, 'numero')}`, url],
    ].map(([name, item], i) => ({ '@type': 'ListItem', position: i + 1, name, item })),
  }];
}

function describe(n) {
  const v = n.volume, text = oneLine(pub(n, 'transcription')), desc = oneLine([pub(n, 'monument'), pub(n, 'description')].join(' '));
  return [`Armenian inscription (${region(v)}), ${CORPUS} ${roman(v)}, no. ${pub(n, 'numero')}, p. ${pub(n, 'page')}.`,
    n.lieu ? `${placeOf(n) ? `${placeOf(n).en}, ` : ''}${oneLine(n.lieu)}.` : '', shorten(desc, 110), shorten(text, 130)].filter(Boolean).join(' ');
}

const all = renderNoticeList(''), files = new Set();
all.forEach((n, i) => {
  if (/[/\\\0]|^\./.test(n.id)) fail(`this identifier cannot be an address: ${n.id}`);
  const file = `notice/${n.id}.html`, key = file.normalize('NFC').toLowerCase();
  if (files.has(key)) fail(`two notices for one address: ${n.id}`);
  files.add(key);
  const im = imagesOf(n);
  let article = noticeHTML(n, i)
    .replace('<div class="nt-stage" data-viewer></div>', () =>
      `<div class="nt-stage" data-viewer>${im.length ? viewerHTML(im, drawingAsk(n), im[0]) : ''}</div>`)
    .replace(/; accessed \d{4}-\d\d-\d\d/, '');     // the reader's own date, added by the scripts
  const featured = `assets/featured/${n.id}.png`;
  write(file, { route: noticeRoute(n), view: 'browse', type: 'article', title: noticeTitle(n), description: describe(n),
    image: existsSync(join(SRC, featured)) ? SITE + featured : im[0]?.src, ld: noticeLD(n, im[0]?.src), notice: true,
    fills: { read: [article, ` data-id="${esc(n.id)}"`] } }).date = dateOf(n);
});

for (const v of Object.keys(VOLUMES)) {
  const list = renderNoticeList(v), [en, by] = VOL_EN[v];
  if (!list.length) fail(`no notice in volume ${v}`);
  site('F = filters(() => "")');
  page.list = list;
  const places = [...new Set(list.map(n => n.lieu).filter(Boolean))];
  const p = write(`volume/${v}.html`, { route: volumeRoute(v), view: 'browse', title: volumeTitle(v),
    description: shorten(`${list.length.toLocaleString('en')} Armenian inscriptions, ${en}: ${CORPUS} ${roman(v)}, ${VOLUMES[v][0]} (${by}, ${VOLUMES[v][2]}).`
      + (places.length ? ` ${places.join(', ')}.` : ''), 300),
    places: places.length > 0, fills: listFills(site('list.map(rowHTML).join("")')) });
  p.date = latest(list);
}

// ---------------------------------------------------------------- for the crawlers
if (new Set(pages.map(p => p.url)).size !== pages.length) fail('two pages share an address');
put('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pages.map(p =>
  `<url><loc>${esc(p.url)}</loc>${p.date ? `<lastmod>${p.date}</lastmod>` : ''}</url>`).join('\n')}\n</urlset>\n`);
put('robots.txt', `User-agent: *\nAllow: /\n\nSitemap: ${SITE}sitemap.xml\n`);

// A page of its own for wrong addresses: no scripts, so no search field either.
put('404.html', once(template.replace(/<title>[^<]*<\/title>/, `<title>Page not found | ${SITE_NAME}</title>`), '<meta charset="utf-8">', '<meta charset="utf-8">\n<base href="/">', 'charset')
  .replace(/<meta name="description"[^>]*>\n/, '')
  .replace(/  <div class="search">[\s\S]*?\n  <\/div>\n/, '')
  .replace(/<main>[\s\S]*$/, () => `<main>
  <section class="view page">
    <div class="side"><div class="side-t"><h1>Page not found</h1></div></div>
    <div class="body">
      <p class="lead">There is nothing at this address.</p>
      <p><a href="${href('#/browse')}">Browse the inscriptions</a> or go to the <a href="/">home page</a>.</p>
    </div>
  </section>
</main>
`));

console.log(`${OUT}: ${all.length} notices, ${page.corpus.introductions.length} introductions, ${Object.keys(VOLUMES).length} volumes, ${pages.length} addresses in the sitemap`);
