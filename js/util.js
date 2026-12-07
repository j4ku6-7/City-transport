'use strict';
// Small helpers shared by every module.
const $ = (s) => document.querySelector(s);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const lerp = (a, b, t) => a + (b - a) * t;
const fmt = (n) => Math.round(n).toLocaleString('en').replace(/,/g, ' ');
const money = (n) => (n < 0 ? '−€' : '€') + fmt(Math.abs(n));
const kmh = (ms) => Math.round(ms * 3.6);
const hhmm = (t) => { const h = Math.floor(t / 3600) % 24, m = Math.floor((t % 3600) / 60); return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`; };
const mins = (s) => s < 90 ? `${Math.round(s)} s` : `${Math.round(s / 60)} min`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// cumulative-weight sampler: pick an index with probability proportional to its weight
function makeCdf(weights) {
  const c = new Float64Array(weights.length);
  let s = 0;
  for (let i = 0; i < weights.length; i++) { s += Math.max(0, weights[i]); c[i] = s; }
  return { c, total: s };
}
function sampleCdf(cdf, r) {
  const t = r * cdf.total, c = cdf.c;
  let lo = 0, hi = c.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (c[m] < t) lo = m + 1; else hi = m; }
  return lo;
}

// a binary min-heap of [key, value] pairs, for Dijkstra
class Heap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  push(key, val) {
    const k = this.k, v = this.v; let i = k.length; k.push(key); v.push(val);
    while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= key) break; k[i] = k[p]; v[i] = v[p]; i = p; }
    k[i] = key; v[i] = val;
  }
  pop() {
    const k = this.k, v = this.v, top = v[0], key = k.pop(), val = v.pop(), n = k.length;
    if (n) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1; if (c >= n) break;
        if (c + 1 < n && k[c + 1] < k[c]) c++;
        if (k[c] >= key) break;
        k[i] = k[c]; v[i] = v[c]; i = c;
      }
      k[i] = key; v[i] = val;
    }
    return top;
  }
  peekKey() { return this.k[0]; }
}

// a polyline with cumulative distances, for paths that vehicles drive along
// the nearest point of a polyline to (x, z), from distance `from` along it on: { s, d }
function polyNearest(poly, x, z, from = 0) {
  const p = poly.pts, c = poly.cum;
  let best = { s: from, d: Infinity };
  for (let i = 0; i < p.length - 1; i++) {
    if (c[i + 1] < from) continue;
    const a = p[i], b = p[i + 1], ex = b.x - a.x, ez = b.z - a.z, L2 = ex * ex + ez * ez || 1e-9;
    let t = clamp(((x - a.x) * ex + (z - a.z) * ez) / L2, 0, 1);
    if (c[i] + t * (c[i + 1] - c[i]) < from) t = (from - c[i]) / ((c[i + 1] - c[i]) || 1);
    const d = Math.hypot(a.x + ex * t - x, a.z + ez * t - z);
    if (d < best.d) best = { s: c[i] + t * (c[i + 1] - c[i]), d };
  }
  return best;
}

class Polyline {
  constructor(pts) {          // pts: [{x, y, z}]
    this.pts = pts;
    const n = pts.length, cum = new Float64Array(n);
    for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
    this.cum = cum; this.len = n ? cum[n - 1] : 0; this._i = 0;
  }
  seg(s) {                     // index i such that cum[i] <= s < cum[i+1]; remembers the last answer for speed
    const c = this.cum, n = c.length;
    let i = Math.min(this._i, n - 2);
    if (i < 0) return 0;
    while (i > 0 && c[i] > s) i--;
    while (i < n - 2 && c[i + 1] < s) i++;
    this._i = i;
    return i;
  }
  at(s, out = {}) {            // position, heading (unit dx, dz) at distance s
    const p = this.pts;
    if (p.length < 2) { Object.assign(out, p[0] || { x: 0, y: 0, z: 0 }); out.dx = 1; out.dz = 0; return out; }
    s = clamp(s, 0, this.len);
    const i = this.seg(s), a = p[i], b = p[i + 1], L = this.cum[i + 1] - this.cum[i] || 1e-6, t = (s - this.cum[i]) / L;
    out.x = a.x + (b.x - a.x) * t; out.y = a.y + (b.y - a.y) * t; out.z = a.z + (b.z - a.z) * t;
    out.dx = (b.x - a.x) / L; out.dz = (b.z - a.z) / L;
    return out;
  }
}
