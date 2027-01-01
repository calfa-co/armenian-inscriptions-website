/* The area of each district on the map: a rounded shape around its places, which stops halfway
   to the places of another district, and at the border of Armenia. It follows the table of
   places and that border, and nothing else: it is not the limit of the district. */

const AROUND = 4, GAP = .6;     // km: beyond the outermost places, and between two districts
const APART = 20;               // km: a place further than this from all the others is left out
const FEWEST = 3;               // positions a district needs to have an area, and
const MOST = 2 / 3;             // the part of them that must stand together: a country has no area,
                                // nor has a town, whose places are all within AROUND of each other
const STEP = .5;                // km: the grid the shape is drawn on

export function zonesOf(places, border) {
  const districts = new Map();
  for (const { at, volume, district_en } of places) {
    if (!at || !district_en) continue;
    const key = `${volume}\t${district_en}`, d = districts.get(key) || districts.set(key, { volume, district_en, at: new Map() }).get(key);
    d.at.set(at.join(), at);
  }
  const all = [...districts.values()].map(d => ({ ...d, at: together([...d.at.values()]), positions: d.at.size }));
  const zones = all.filter(d => d.at.length >= FEWEST && d.at.length >= MOST * d.positions && width(d.at) > AROUND)
    .map(d => ({ volume: d.volume, district_en: d.district_en, rings: outline(d, all), at: d.at })).filter(z => z.rings.length);
  // One of a few tints, never that of a neighbour.
  zones.forEach((z, i) => {
    const beside = new Set(zones.slice(0, i).filter(o => touching(z, o)).map(o => o.tint));
    z.tint = [0, 1, 2, 3].find(t => !beside.has(t)) ?? 0;
  });
  // A district keeps to the side of the border where most of its places are.
  return zones.map(({ at, rings, ...z }) => {
    const inside = at.filter(p => within(p, border)).length * 2 > at.length;
    return { ...z, rings: rings.flatMap(r => cut(r, border, inside)) };
  });
}
const touching = (a, b) => a.rings.flat().some(p => {
  const [kx, ky] = scale(p[0]);
  return b.rings.flat().some(q => Math.hypot((p[1] - q[1]) * kx, (p[0] - q[0]) * ky) < 4 * AROUND);
});

// The largest group of places reached from one to the next in steps of at most APART.
function together(at) {
  let best = [];
  const left = new Set(at);
  for (const first of at) {
    if (!left.delete(first)) continue;
    const group = [first], [kx, ky] = scale(first[0]);
    for (const a of group) for (const b of left)
      if (Math.hypot((a[1] - b[1]) * kx, (a[0] - b[0]) * ky) <= APART) { left.delete(b); group.push(b); }
    if (group.length > best.length) best = group;
  }
  return best;
}
const scale = lat => [111.32 * Math.cos(lat * Math.PI / 180), 110.57];     // km in a degree
const width = at => Math.max(...at.flatMap(a => at.map(b => Math.hypot((a[1] - b[1]) * scale(a[0])[0], (a[0] - b[0]) * scale(a[0])[1]))));

function outline(d, all) {
  const lat0 = d.at.reduce((s, a) => s + a[0], 0) / d.at.length, lon0 = d.at.reduce((s, a) => s + a[1], 0) / d.at.length;
  const [kx, ky] = scale(lat0), km = ([lat, lon]) => [(lon - lon0) * kx, (lat - lat0) * ky];
  const own = d.at.map(km), hull = hullOf(own), edge = AROUND + 2 * STEP;
  const near = p => q => Math.hypot(p[0] - q[0], p[1] - q[1]);
  const nearest = (p, points) => points.reduce((m, q) => Math.min(m, near(p)(q)), Infinity);
  const [x0, x1, y0, y1] = [0, 1].flatMap(i => [Math.min(...own.map(p => p[i])) - edge, Math.max(...own.map(p => p[i])) + edge]);
  const others = all.filter(o => o !== d).flatMap(o => o.at.map(km)).filter(([x, y]) => x > x0 - 30 && x < x1 + 30 && y > y0 - 30 && y < y1 + 30);

  // Positive inside, zero on the line; then smoothed, which rounds the corners.
  const w = Math.ceil((x1 - x0) / STEP) + 1, h = Math.ceil((y1 - y0) / STEP) + 1;
  let f = Float64Array.from({ length: w * h }, (_, i) => {
    const p = [x0 + (i % w) * STEP, y0 + Math.floor(i / w) * STEP];
    return Math.min(AROUND - fromHull(p, hull), (nearest(p, others) - nearest(p, own) - GAP) / 2);
  });
  for (let turn = 0; turn < 3; turn++) for (const [a, b] of [[1, 0], [0, 1]]) f = f.map((_, i) => {
    let s = 0, c = 0;
    const x = i % w, y = Math.floor(i / w);
    for (let k = -2; k <= 2; k++) { const X = x + a * k, Y = y + b * k; if (X >= 0 && Y >= 0 && X < w && Y < h) { s += f[Y * w + X]; c++; } }
    return s / c;
  });
  return contours(f, w, h).filter(r => r.length > 12).map(r => simplify(r.map(([x, y]) => [x0 + x * STEP, y0 + y * STEP]), .12)
    .map(([x, y]) => [+(lat0 + y / ky).toFixed(4), +(lon0 + x / kx).toFixed(4)]));
}

function hullOf(points) {
  const s = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = list => {
    const out = [];
    for (const p of list) {
      while (out.length > 1) {
        const [a, b] = out.slice(-2);
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break;
        out.pop();
      }
      out.push(p);
    }
    return out.slice(0, -1);
  };
  return [...half(s), ...half(s.reverse())];
}
// Distance to the hull, 0 inside it.
function fromHull(p, hull) {
  let out = false, best = Infinity;
  hull.forEach((a, i) => {
    const b = hull[(i + 1) % hull.length], [dx, dy] = [b[0] - a[0], b[1] - a[1]], [px, py] = [p[0] - a[0], p[1] - a[1]];
    if (dx * py - dy * px < 0) out = true;
    const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(px - t * dx, py - t * dy));
  });
  return out ? best : 0;
}

// Is a point inside a ring?
const within = ([y, x], ring) => ring.reduce((is, [b, a], i) => {
  const [d, c] = ring.at(i - 1);
  return (b > y) !== (d > y) && x < a + (c - a) * (y - b) / (d - b) ? !is : is;
}, false);

// The part of a ring inside the border, or outside it. Both lines are turned so that this part is
// on their left; then one is followed to where they cross, and the other from there, and so on.
function cut(ring, border, inside) {
  const area = r => r.reduce((s, [y, x], i) => s + r.at(i - 1)[1] * y - x * r.at(i - 1)[0], 0);
  const turned = (r, left) => area(r) > 0 === left ? r : [...r].reverse();
  // Moved by a centimetre: no point of one line is then on the other.
  const a = turned(ring.map(([y, x]) => [y + 1.3e-7, x + 1.7e-7]), true), b = turned(border, inside);
  const crossings = [];
  a.forEach((p, i) => b.forEach((q, j) => {
    const p2 = a[(i + 1) % a.length], q2 = b[(j + 1) % b.length];
    const [dy, dx, ey, ex, fy, fx] = [p2[0] - p[0], p2[1] - p[1], q2[0] - q[0], q2[1] - q[1], q[0] - p[0], q[1] - p[1]];
    const turn = dx * ey - dy * ex, t = (fx * ey - fy * ex) / turn, u = (fx * dy - fy * dx) / turn;
    if (t >= 0 && t < 1 && u >= 0 && u < 1) crossings.push({ at: [p[0] + t * dy, p[1] + t * dx], a: i + t, b: j + u, enters: turn < 0 });
  }));
  if (!crossings.length) return within(a[0], border) === inside ? [ring] : [];
  const follow = (line, k, from, out) => {
    const order = [...crossings].sort((c, d) => c[k] - d[k]), to = order[(order.indexOf(from) + 1) % order.length], n = line.length;
    out.push(from.at);
    for (let i = Math.floor(from[k]) + 1, end = Math.floor(to[k]) + (to[k] > from[k] ? 0 : n); i <= end; i++) out.push(line[i % n]);
    return to;
  };
  return crossings.filter(c => c.enters).flatMap(first => {
    const out = [];
    for (let c = first; !c.seen;) { c.seen = true; c = follow(b, 'b', follow(a, 'a', c, out), out); }
    return out.length ? [out.map(p => p.map(v => +v.toFixed(4)))] : [];
  });
}

// Marching squares: the closed lines where the field crosses zero.
function contours(f, w, h) {
  const next = new Map(), at = (x, y) => f[y * w + x], key = p => p.map(v => v.toFixed(4)).join();
  const cut = (x, y, X, Y) => { const a = at(x, y), t = a / (a - at(X, Y)); return [x + t * (X - x), y + t * (Y - y)]; };
  for (let y = 0; y < h - 1; y++) for (let x = 0; x < w - 1; x++) {
    const corner = [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]], inside = corner.map(([a, b]) => at(a, b) > 0);
    const into = [], out = [];      // going round the square: where the line enters the inside, and leaves it
    corner.forEach((c, i) => { const j = (i + 1) % 4; if (inside[i] !== inside[j]) (inside[j] ? into : out).push(cut(...c, ...corner[j])); });
    out.forEach((p, i) => next.set(key(p), [p, into[into.length - 1 - i]]));
  }
  const rings = [];
  while (next.size) {
    const ring = [];
    for (let k = next.keys().next().value; next.has(k);) { const [p, q] = next.get(k); next.delete(k); ring.push(p); k = key(q); }
    rings.push(ring);
  }
  return rings;
}

// Douglas and Peucker: without the points that change the line by less than `tolerance`.
function simplify(line, tolerance) {
  const keep = (a, b) => {
    const [p, q] = [line[a], line[b % line.length]], [dx, dy] = [q[0] - p[0], q[1] - p[1]], len = Math.hypot(dx, dy);
    let far = 0, at = 0;
    for (let i = a + 1; i < b; i++) {
      const d = len ? Math.abs(dx * (line[i][1] - p[1]) - dy * (line[i][0] - p[0])) / len : Math.hypot(line[i][0] - p[0], line[i][1] - p[1]);
      if (d > far) [far, at] = [d, i];
    }
    return far > tolerance ? [...keep(a, at), ...keep(at, b)] : [p];
  };
  const half = Math.floor(line.length / 2);
  return [...keep(0, half), ...keep(half, line.length)];
}
