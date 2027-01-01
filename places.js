'use strict';

// The places: names, districts and links, the small map of a notice, and the Map.
// All that is said of a place comes from places.tsv in the data repository, through
// data/places.json (tools/build-pages.mjs). Only the relief is asked of a map service.
// The border of Armenia is in assets/border.json, with its source.
//
// Loaded before notice.js and app.js; nothing here runs until they call it.

let GAZ = [], ZONES = [];              // the table of places; the area of each district
const placeOf = n => GAZ[n.place];     // nothing for a notice whose place is not in the table

// ---------------------------------------------------------------- districts
// A district that only repeats the title of the volume is not shown.
const hasDistrict = p => !!(p && p.district && p.district.toLowerCase() !== VOLUMES[p.volume][0].toLowerCase());
const districtLine = p => p ? (hasDistrict(p) ? p.district_en : VOL_EN[p.volume][0]) : '';
// “Ukraine” holds “Ukraine, Odesa region”.
const inDistrict = (p, name) => !!p && (p.district_en === name || p.district_en.startsWith(name + ', '));

// In the order of the volume, each one after the wider one that holds it.
const districtsOf = v => {
  const out = new Map();
  for (const p of GAZ) if (p.volume === v && hasDistrict(p)) p.district_en.split(', ').forEach((name, level, all) => {
    const en = all.slice(0, level + 1).join(', ');
    if (!out.has(en)) out.set(en, { en, name, level });
  });
  return [...out.values()];
};

// ---------------------------------------------------------------- one place
// Its address, in the list or on the map. Two villages of a volume can share a name: the district tells them apart.
const placeQS = p => '?' + new URLSearchParams({ vol: p.volume,
  ...(GAZ.some(o => o !== p && o.volume === p.volume && o.en === p.en) ? { district: p.district_en } : {}), place: p.en });

const outside = (url, text) => `<a href="${esc(url)}" target="_blank" rel="noopener">${text}</a>`;
function placeLinks(p) {
  const wiki = p.wikipedia || [], ency = p.encyclopedia || [];
  return [
    ...wiki.map(url => {
      const lang = new URL(url).hostname.split('.')[0], title = url.split('/wiki/')[1].replace(/_/g, ' ');
      return outside(url, `Wikipedia${lang === 'hy' ? '' : ` (${lang})`}${wiki.length > 1 ? `: <span lang="${lang}">${esc(title)}</span>` : ''}`);
    }),
    ency.length ? `Soviet Armenian Encyclopedia, ${ency.map(([ref, url]) => outside(url, esc(ref))).join('; ')}` : '',
  ].filter(Boolean).join(' · ');
}

// How many inscriptions a place has in all.
let HELD = null;
const held = p => {
  if (!HELD) { HELD = new Map(); for (const n of NOTICES) HELD.set(placeOf(n), (HELD.get(placeOf(n)) || 0) + 1); }
  return HELD.get(p) || 0;
};

// The name to write on a map. “Ani, Palace Church” is “Ani” from afar and “Palace Church”
// from near; “Odesa region, Odesa city” is “Odesa city”.
const partsOf = p => p.en.split(/, (?![^(]*\))/);        // not at a comma between brackets
function nameOnMap(p, far) {
  const wider = [...p.district_en.split(', '), VOL_EN[p.volume][0]];
  let parts = partsOf(p);
  while (parts.length > 1 && wider.includes(parts[0])) parts.shift();
  if (far) parts = [parts[0].replace(/ \(.*\)$/, '')];
  else if (parts.length > 1 && GAZ.some(o => o !== p && o.volume === p.volume && partsOf(o)[0] === parts[0])) parts.shift();
  const name = parts.join(', ');
  return name[0].toUpperCase() + name.slice(1);
}

// ---------------------------------------------------------------- the small map of a notice
const RELIEF = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Shaded_Relief/MapServer/tile/';
// Where a position falls, in pixels, on the whole map of the world at this zoom.
const pixels = ([lat, lon], z) => {
  const size = 256 * 2 ** z, s = Math.sin(lat * Math.PI / 180);
  return [size * (lon / 360 + .5), size * (.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI))];
};

// Plain images around a point, so that a built page has it too: the relief, the place,
// and the names of the places around that hold the most inscriptions and have room.
const SMALL = new Map();
function smallMap(p) {
  if (!p || !p.at) return '';
  if (SMALL.has(p)) return SMALL.get(p);
  const z = { 7: 5, 8: 4 }[p.volume] || 9, W = 480, H = 240, [cx, cy] = pixels(p.at, z);
  const at = (x, y) => `left:calc(50% + ${Math.round(x)}px);top:${Math.round(y + H / 2)}px`;
  const tiles = [];
  for (let y = Math.floor((cy - H / 2) / 256); y * 256 < cy + H / 2; y++)
    for (let x = Math.floor((cx - W / 2) / 256); x * 256 < cx + W / 2; x++)
      tiles.push(`<img src="${RELIEF}${z}/${y}/${x}" alt="" loading="lazy" style="${at(x * 256 - cx, y * 256 - cy)}">`);
  const taken = [[-14, -12, 14, 12]], names = [];
  for (const o of GAZ.filter(o => o.at).sort((a, b) => held(b) - held(a))) {
    if (names.length === 5) break;
    const [x, y] = pixels(o.at, z).map((v, i) => v - [cx, cy][i]), name = nameOnMap(o, true), w = 6.4 * name.length;
    const box = [x - 4, y - 9, x + 9 + w, y + 9];
    if (box[0] < -145 || box[2] > 145 || box[1] < -112 || box[3] > 100 || names.some(s => s.includes(`>${esc(name)}<`))
      || taken.some(t => box[0] < t[2] && t[0] < box[2] && box[1] < t[3] && t[1] < box[3])) continue;
    taken.push(box);
    names.push(`<b style="${at(x, y)}">${esc(name)}</b>`);
  }
  const html = `<a class="smallmap" href="${esc(href('#/map' + placeQS(p)))}" aria-label="${esc(p.en)} on the map">${tiles.join('')}${names.join('')}<i></i><small>Powered by Esri</small></a>`;
  SMALL.set(p, html);
  return html;
}

// ---------------------------------------------------------------- the Map
// One circle for each position, as large as the number of inscriptions there.
const HOME = [[38.75, 43.35], [41.45, 47.25]];         // Armenia and Artsakh
let LMAP = null, POINTS = [], AREAS = [], SEEN = [], BORDER = null;

const later = (tag, attrs) => new Promise((done, failed) =>
  document.head.append(Object.assign(document.createElement(tag), attrs, { onload: done, onerror: failed })));
let leaflet = null;
const loadLeaflet = () => leaflet = leaflet || Promise.all([
  later('link', { rel: 'stylesheet', href: 'assets/leaflet/leaflet.css' }), later('script', { src: 'assets/leaflet/leaflet.js' }),
  fetch('assets/border.json').then(r => r.json()).then(b => { BORDER = b; }).catch(() => {}),     // the map does without
]).catch(() => { leaflet = null; });

async function openMap() {
  await loadLeaflet();
  if (VIEWNAME !== 'map') return;
  if (!window.L) { $('#map').innerHTML = '<p class="loading failed">The map could not be loaded.</p>'; return; }
  if (!LMAP) makeMap(); else LMAP.invalidateSize();
  drawMap();
}

function makeMap() {
  const box = $('#map');
  box.innerHTML = '';
  LMAP = L.map(box, { zoomSnap: .5, wheelPxPerZoomLevel: 90, minZoom: 4, maxZoom: 16, zoomControl: false });
  LMAP.attributionControl.setPrefix(false);
  L.control.zoom({ position: 'bottomright' }).addTo(LMAP);     // a popup opens above its circle
  L.control.scale({ imperial: false }).addTo(LMAP);
  L.tileLayer(`${RELIEF}{z}/{y}/{x}`, { maxZoom: 16, maxNativeZoom: 13,
    attribution: outside('https://www.esri.com', 'Powered by Esri') }).addTo(LMAP);
  for (const [name, z] of [['zones', 402], ['border', 403], ['districts', 404], ['circles', 420], ['names', 440]])
    Object.assign(LMAP.createPane(name).style, { zIndex: z, pointerEvents: 'none' });
  const still = { interactive: false, bubblingMouseEvents: false };

  // One line only, and it is a real one: the area of a district has none.
  if (BORDER) L.polyline([...BORDER.line, BORDER.line[0]], { ...still, className: 'map-border', pane: 'border', smoothFactor: 0,
    attribution: outside(BORDER.url, 'border: OCHA') }).addTo(LMAP);
  AREAS = ZONES.map(z => {
    const name = z.district_en.split(', ').pop(), label = document.createElement('div');
    label.className = 'map-district'; label.textContent = name;
    const shape = L.polygon(z.rings.map(r => [r]), { ...still, className: `map-zone t${z.tint}`, pane: 'zones', smoothFactor: 0 });
    return { ...z, label, shape, centre: shape.getBounds().getCenter() };
  });
  const by = new Map();
  for (const p of GAZ) if (p.at) by.set(p.at.join(), [...by.get(p.at.join()) || [], p]);
  POINTS = [...by.values()].map(places => ({ places, at: places[0].at, circle: L.circleMarker(places[0].at, { ...still, className: 'map-point', pane: 'circles' }) }));

  LMAP.setView([40.1, 45.3], 8);
  LMAP.on('zoomstart', () => box.classList.add('zooming')).on('zoomend', () => { sizeCircles(); box.classList.remove('zooming'); })
    .on('moveend resize', writeNames);

  // The circle nearest to the pointer answers, however small it is.
  const tip = L.tooltip({ direction: 'top', opacity: 1, offset: [0, -4] });
  let over = null;
  LMAP.on('mousemove', e => {
    const q = nearestPoint(e.layerPoint);
    if (q === over) return;
    over = q; box.style.cursor = q ? 'pointer' : '';
    if (q) tip.setLatLng(q.at).setContent(`<b>${esc(titleOf(q))}</b><br>${inscriptions(q.n)}`).addTo(LMAP); else tip.remove();
  }).on('mouseout', () => { over = null; tip.remove(); }).on('click', e => {
    const q = nearestPoint(e.layerPoint);
    if (q) { tip.remove(); openPoint(q); }
  });
}

const inscriptions = n => `${fmtN(n)} inscription${n === 1 ? '' : 's'}`;
// Several places at one position: the town they are all in, or the one with the most inscriptions.
const mainPlace = q => q.places.reduce((a, b) => (b.n || 0) > (a.n || 0) ? b : a);
const titleOf = q => {
  const seen = q.places.filter(p => p.n), towns = new Set(seen.map(p => nameOnMap(p, true)));
  return seen.length > 1 && towns.size === 1 ? [...towns][0] : nameOnMap(mainPlace(q));
};
const nearestPoint = at => {
  let best = null, least = 9;
  for (const q of SEEN) {
    const p = LMAP.latLngToLayerPoint(q.at), d = Math.max(0, Math.hypot(p.x - at.x, p.y - at.y) - q.r) + q.r / 1000;
    if (d < least) [best, least] = [q, d];
  }
  return best;
};

// The inscriptions each place has in the current results. One place asked for is a place
// to look at: the others stay on the map.
function countPlaces() {
  for (const p of GAZ) p.n = 0;
  for (const n of filtered({ ...F, place: '' })) if (placeOf(n)) placeOf(n).n++;
  const seen = GAZ.filter(p => p.n && p.at);
  $('#mapcount').textContent = `${inscriptions(seen.reduce((s, p) => s + p.n, 0))} in ${fmtN(seen.length)} place${seen.length === 1 ? '' : 's'}`;
}

// The circles of the current results. The map moves only when these have changed.
function drawMap() {
  countPlaces();
  if (!LMAP) return;
  POINTS.forEach(q => { q.circle.remove(); q.n = q.places.reduce((s, p) => s + p.n, 0); });
  SEEN = POINTS.filter(q => q.n).sort((a, b) => b.n - a.n);
  SEEN.forEach(q => q.circle.addTo(LMAP));       // the small ones over the large ones
  for (const z of AREAS) {
    z.on = SEEN.some(q => q.places.some(p => p.n && p.volume === z.volume && p.district_en === z.district_en));
    if (z.on) z.shape.addTo(LMAP); else z.shape.remove();
  }
  const now = filterQS(F, 0);
  if (LMAP.shows !== now) { LMAP.shows = now; LMAP.closePopup(); frameMap(); }
  sizeCircles();
}

function frameMap() {
  const one = F.place && SEEN.find(q => q.places.some(p => p.n && isPlace(p, F)));
  if (one) {
    LMAP.setView(one.at, ['7', '8'].includes(one.places[0].volume) ? 7 : 11, { animate: false });
    return openPoint(one);
  }
  const all = !F.vol && !F.district && !F.q && !F.status && !F.flag;
  if (all || SEEN.length) LMAP.fitBounds(all ? HOME : SEEN.map(q => q.at), { padding: [40, 40], maxZoom: 13, animate: false });
}
const isPlace = (p, f) => !!p && p.en === f.place && (!f.vol || p.volume === f.vol) && (!f.district || inDistrict(p, f.district));

function sizeCircles() {
  const z = LMAP.getZoom(), k = clamp(.45 + (z - 6) * .11, .45, 1);
  $('#map').classList.toggle('near', z > 10);
  for (const q of SEEN) q.circle.setRadius(q.r = (3.2 + 1.55 * Math.sqrt(q.n)) * k);
  writeNames();
}

function openPoint(q) {
  const seen = q.places.filter(p => p.n).sort((a, b) => (isPlace(b, F) ? 1e9 : b.n) - (isPlace(a, F) ? 1e9 : a.n));
  const card = document.createElement('div');
  card.innerHTML = seen.map(p => `<section><h3>${esc(p.en)}</h3><p class="arm" lang="hy">${esc(p.lieu)}</p>
      <p class="small">${esc(districtLine(p))}${p.position ? ' · approximate position' : ''}</p>
      <p><a href="${esc(href('#/browse' + placeQS(p)))}">${inscriptions(p.n)}</a></p>
      <p class="small">${placeLinks(p)}</p></section>`).join('');
  // Leaflet keeps the clicks of a popup to itself: its links are followed from here.
  card.onclick = e => {
    const a = e.target.closest('a:not([target])');
    if (a && !elsewhere(e)) { e.preventDefault(); go(here(a)); }
  };
  L.popup({ minWidth: 230, maxWidth: 320, maxHeight: Math.max(220, LMAP.getSize().y - 120), autoPanPadding: [24, 24] }).setLatLng(q.at)
    .setContent(card).openOn(LMAP);
}

// ---------------------------------------------------------------- the names on the map
// A name is written where it hides no other and no circle: districts first, then the
// places with the most inscriptions. The others appear on moving closer.
let ruler = null;
const NAMES = new Map(), WIDEST = 210;
const widthOf = text => {
  ruler = ruler || document.createElement('canvas').getContext('2d');
  ruler.font = `500 12.5px ${getComputedStyle(document.body).fontFamily}`;
  return Math.min(WIDEST, Math.ceil(ruler.measureText(text).width) + 5);
};
const AWAY = [];
for (let a = -60; a <= 60; a += 6) for (let b = -48; b <= 48; b += 6) AWAY.push([a, b]);
AWAY.sort((p, q) => Math.hypot(...p) - Math.hypot(...q));

function writeNames() {
  const z = LMAP.getZoom(), size = LMAP.getSize(), o = LMAP.containerPointToLayerPoint([0, 0]), taken = [], kept = new Set();
  const inView = p => p.x > o.x - 40 && p.y > o.y - 20 && p.x < o.x + size.x + 40 && p.y < o.y + size.y + 20;
  const dots = SEEN.map(q => ({ q, p: LMAP.latLngToLayerPoint(q.at) })).filter(d => inView(d.p));
  const free = ([l, t, r, b]) => !taken.some(c => l < c[2] && c[0] < r && t < c[3] && c[1] < b)
    && !dots.some(({ q, p }) => Math.hypot(p.x - clamp(p.x, l, r), p.y - clamp(p.y, t, b)) < q.r - 1);
  const put = (el, box, pane) => {
    taken.push(box);
    Object.assign(el.style, { left: `${box[0]}px`, top: `${box[1]}px` });
    if (!el.isConnected) LMAP.getPane(pane).append(el);
  };

  for (const d of AREAS) {
    d.label.remove();
    if (!d.on || z < 8) continue;
    const c = LMAP.latLngToLayerPoint(d.centre);
    if (!inView(c)) continue;
    LMAP.getPane('districts').append(d.label);
    const w = d.label.offsetWidth, h = d.label.offsetHeight, box = [c.x - w / 2, c.y - h / 2, c.x + w / 2, c.y + h / 2];
    const by = AWAY.find(([x, y]) => free([box[0] + x, box[1] + y, box[2] + x, box[3] + y]));
    if (by) put(d.label, box.map((v, i) => v + by[i % 2]), 'districts'); else d.label.remove();
  }
  const far = z < 10, written = [];
  for (const { q, p } of dots) {
    const main = mainPlace(q);
    let text = far ? nameOnMap(main, true) : titleOf(q);
    if (!far && written.some(w => w.text === text)) text = nameOnMap(main);     // the town is named once
    if (far && written.some(w => w.text === text && Math.hypot(w.p.x - p.x, w.p.y - p.y) < 160)) continue;
    const w = widthOf(text), h = 16, g = q.r + 3, s = g * .72;
    const box = [[p.x + g, p.y - h / 2], [p.x - g - w, p.y - h / 2], [p.x - w / 2, p.y - g - h], [p.x - w / 2, p.y + g],
      [p.x + s, p.y - s - h + 3], [p.x + s, p.y + s - 3], [p.x - s - w, p.y - s - h + 3], [p.x - s - w, p.y + s - 3]]
      .map(([l, t]) => [l, t, l + w, t + h]).find(free);
    if (!box) continue;
    let el = NAMES.get(q);
    if (!el) NAMES.set(q, el = Object.assign(document.createElement('div'), { className: 'map-name' }));
    el.textContent = text;
    put(el, box, 'names');
    kept.add(q); written.push({ text, p });
  }
  for (const [q, el] of NAMES) if (!kept.has(q)) el.remove();
}
