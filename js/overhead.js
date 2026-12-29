'use strict';
// Overhead wire (catenary) for trolleybuses and trams: the supports that hold it up, where the wire runs between
// them, and the safety check.
//
// Wired streets are joined into runs: stretches of street that carry on through plain bends and end at junctions.
// Supports are stored per street (edge) at a distance along it, with the contact-wire height there and how the
// wire is hung: two poles with a span wire across, one pole with a bracket arm, or anchors on the building walls
// either side. Between supports the wire runs straight (in plan) and sags a little, so on a curve it cuts inside
// the bend: too far, and trolley poles or pantographs lose it. That, the wire's height above the road and the
// span lengths make the check that colours the wire in the pole editor.

const POLE_COST = 350, ARM_COST = 150, WALL_COST = 120;          // €
const MOUNTS = {
  span: { name: 'Two poles and a span wire', short: 'Span wire', cost: 2 * POLE_COST },
  arm: { name: 'One pole with a bracket arm', short: 'Bracket arm', cost: POLE_COST + ARM_COST },
  wall: { name: 'Anchors on the building walls', short: 'Wall anchors', cost: 2 * WALL_COST },
};
const MOUNT_CODES = ['span', 'arm', 'wall'];
const POLE_REFUND = 0.5;

const OH = {
  SPACING: 30, END_GAP: 3,
  H_TROLLEY: 5.8, H_TRAM: 5.6,          // contact wire above the road
  H_MIN: 4.6, H_MAX: 7.0,               // what the editor allows
  ARM_REACH: 8.5,                        // longest bracket arm, from the pole to past the far wire
  WALL_REACH: 10,                        // how far behind the kerb a wall can carry a span wire
  nextId: 1,

  reset() { this.poles = new Map(); this.walls = null; this.cacheV = -1; this.cache = null; this.version = 0; this.checkV = -1; },
  // poles changed (the wired streets themselves change with Net.changed)
  touch() { this.version++; },

  // tram streets get one wire over each track; streets that trolleybuses use a pair each way (trams share them)
  single(e) { return !!(e.tramOnly || e.cls === TRAMWAY) || (Net.has.track(e) && !this.trolleyStreets().has(e.id)); },
  trolleyStreets() {
    if (this.tsV !== Net.version) {
      this.tsV = Net.version; this.ts = new Set();
      for (const l of Net.lines) if (l.mode === 'trolley') for (const d of l.dirs || []) for (const sp of d.spans) this.ts.add(sp.e.id);
    }
    return this.ts;
  },
  defaultH(e) { return this.single(e) ? this.H_TRAM : this.H_TROLLEY; },
  kind(e) { return e.tunnel || !Net.wire.has(e.id) ? 0 : this.single(e) ? 2 : 1; },
  mountCost(type, h, single) { return Math.round(MOUNTS[type].cost * (1 + Math.max(0, h - (single ? this.H_TRAM : this.H_TROLLEY)) * 0.25)); },

  // ---------- runs ----------
  // chains of streets of the same kind, through nodes where nothing else branches off (among `ok` streets)
  chains(ok, kind = (e) => this.kind(e)) {
    const deg = new Map();
    for (const e of City.edges) if (ok(e)) for (const n of [e.a, e.b]) deg.set(n, (deg.get(n) || 0) + 1);
    const seen = new Set(), out = [];
    const extend = (node, from, k) => {
      const list = [];
      for (;;) {
        if (deg.get(node) !== 2) return list;
        const j = node.adj.find((q) => q.e !== from && ok(q.e) && kind(q.e) === k && !seen.has(q.e));
        if (!j) return list;
        seen.add(j.e); list.push({ e: j.e, fwd: j.fwd }); from = j.e; node = j.to;
      }
    };
    for (const e of City.edges) {
      if (!ok(e) || seen.has(e)) continue;
      seen.add(e);
      const k = kind(e);
      const back = extend(e.a, e, k).reverse().map((r) => ({ e: r.e, fwd: !r.fwd }));
      out.push(this.makeRun(k, [...back, { e, fwd: true }, ...extend(e.b, e, k)]));
    }
    return out;
  },
  makeRun(k, items) {
    const P = [], starts = [];
    let acc = 0;
    for (const it of items) {
      starts.push(acc);
      let pts = this.edgePts(it.e); if (!it.fwd) pts = [...pts].reverse();
      for (let i = P.length ? 1 : 0; i < pts.length; i++) P.push({ x: pts[i].x, y: pts[i].y, z: pts[i].z, o: laneOffset(it.e), half: it.e.width / 2 + 0.6, bridge: it.e.bridge, e: it.e });
      acc += it.e.len;
    }
    const cum = [0];
    for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + Math.hypot(P[i].x - P[i - 1].x, P[i].z - P[i - 1].z));
    const L = cum[cum.length - 1];
    // edge lengths and the densified points can differ by rounding: scale the item starts onto the points
    const kk = acc ? L / acc : 1;
    return { k, single: k === 2, items, starts: starts.map((s) => s * kk), scale: kk, P, cum, L, id: items[0].e.id };
  },
  // the street's points every ~8 m on its surface, which can lie above the ground (shared with the renderer)
  edgePts(e) {
    if (e._dense) return e._dense;
    const out = [];
    for (let i = 0; i < e.pts.length - 1; i++) {
      const a = e.pts[i], b = e.pts[i + 1], n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 8));
      for (let k = 0; k < n; k++) {
        const t = k / n, x = lerp(a.x, b.x, t), z = lerp(a.z, b.z, t);
        out.push({ x, z, y: e.bridge || e.tunnel ? lerp(a.y, b.y, t) : e.prof ? Math.max(lerp(a.y, b.y, t), Terrain.height(x, z)) : Terrain.height(x, z) });
      }
    }
    const l = e.pts[e.pts.length - 1]; out.push({ x: l.x, y: l.y, z: l.z });
    return (e._dense = out);
  },
  // all runs of wired street, recomputed when the network changes
  runs() {
    if (this.cacheV !== Net.version) {
      this.cacheV = Net.version;
      const runs = this.chains((e) => this.kind(e) > 0);
      const byEdge = new Map();
      for (const r of runs) for (const it of r.items) byEdge.set(it.e.id, r);
      this.cache = { runs, byEdge, checks: new Map(), blocked: null };
      this.checkV = this.version;
    }
    if (this.checkV !== this.version) { this.checkV = this.version; this.cache.checks = new Map(); this.cache.blocked = null; }
    return this.cache.runs;
  },
  runOf(e) { this.runs(); return this.cache.byEdge.get(e.id) || null; },

  // the point at distance s along a run, with its sideways direction and street data
  // (the direction is taken over a few metres, so it turns smoothly round corners instead of flipping)
  at(run, s) {
    const p = this.pointAt(run, s), f = this.pointAt(run, Math.min(run.L, s + 2)), r = this.pointAt(run, Math.max(0, s - 2));
    let dx = f.x - r.x, dz = f.z - r.z; const d = Math.hypot(dx, dz) || 1; dx /= d; dz /= d;
    return Object.assign(p, { s, dx, dz, rx: -dz, rz: dx });
  },
  pointAt(run, s) {
    const { cum, P } = run;
    let lo = 0, hi = cum.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m; }
    const a = P[lo], b = P[hi], t = clamp((s - cum[lo]) / ((cum[hi] - cum[lo]) || 1), 0, 1), n = t < 0.5 ? a : b;
    return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), z: lerp(a.z, b.z, t), o: lerp(a.o, b.o, t), half: lerp(a.half, b.half, t), bridge: a.bridge && b.bridge, e: n.e };
  },
  offsets(run, q) {
    if (!run.single) return [-q.o - 0.3, -q.o + 0.3, q.o - 0.3, q.o + 0.3];
    const P = this.trackProfile(run), f = clamp(q.s / 2, 0, P.length - 1), i = Math.min(P.length - 2, f | 0), t = f - i;
    if (P.length < 2) return P[0];
    return [lerp(P[i][0], P[i + 1][0], t), lerp(P[i][1], P[i + 1][1], t)];
  },
  // where a tram run's two wires hang, every 2 m along it: over the real tracks where the street has them, over
  // new track in the middle of the street elsewhere. Gaps where no track is found are bridged, and the whole
  // profile is evened out over a few metres, so the wire never jumps sideways.
  trackProfile(run) {
    if (run._prof) return run._prof;
    const n = Math.max(1, Math.ceil(run.L / 2)), raw = [];
    for (let k = 0; k <= n; k++) {
      const s = Math.min(run.L, k * 2), p = this.pointAt(run, s), f = this.pointAt(run, Math.min(run.L, s + 2)), r = this.pointAt(run, Math.max(0, s - 2));
      let dx = f.x - r.x, dz = f.z - r.z; const d = Math.hypot(dx, dz) || 1; dx /= d; dz /= d;
      if (!p.e.track0) { raw.push(p.e.cls === TRAMWAY ? [0, 0] : [-TRACK_GAP, TRACK_GAP]); continue; }
      const pr = City.trackPair(p.x, p.z, dx, dz);
      raw.push(pr ? [pr[0].off, pr[1].off] : null);
    }
    // bridge the gaps between found positions (or hold the nearest one at the ends)
    const found = raw.map((v, i) => (v ? i : -1)).filter((i) => i >= 0);
    if (!found.length) return (run._prof = raw.map(() => [-TRACK_GAP, TRACK_GAP]));
    for (let i = 0; i < raw.length; i++) {
      if (raw[i]) continue;
      const a = [...found].reverse().find((j) => j < i), b = found.find((j) => j > i);
      if (a === undefined) raw[i] = raw[b]; else if (b === undefined) raw[i] = raw[a];
      else { const t = (i - a) / (b - a); raw[i] = [lerp(raw[a][0], raw[b][0], t), lerp(raw[a][1], raw[b][1], t)]; }
    }
    // even out over ±6 m
    const out = raw.map((_, i) => {
      let a = 0, b = 0, w = 0;
      for (let j = Math.max(0, i - 3); j <= Math.min(raw.length - 1, i + 3); j++) { a += raw[j][0]; b += raw[j][1]; w++; }
      return [a / w, b / w];
    });
    return (run._prof = out);
  },
  // a tram run's wires as smooth lines on the ground plan, a point every 2 m: the street line plus the track offset
  // has kinks wherever an OSM street bends sharply with the track off its centre, which no chord could follow
  wirePaths(run) {
    if (run._wp) return run._wp;
    const P = this.trackProfile(run), nW = P[0].length, paths = [];
    for (let w = 0; w < nW; w++) {
      const raw = P.map((o, k) => { const q = this.at(run, Math.min(run.L, k * 2)); return [q.x + q.rx * o[w], q.z + q.rz * o[w]]; });
      paths.push(raw.map((_, i) => {
        if (i === 0 || i === raw.length - 1) return raw[i];
        const r = Math.min(3, i, raw.length - 1 - i);
        let x = 0, z = 0;
        for (let j = i - r; j <= i + r; j++) { x += raw[j][0]; z += raw[j][1]; }
        return [x / (2 * r + 1), z / (2 * r + 1)];
      }));
    }
    return (run._wp = paths);
  },
  // where wire w crosses the ground plan at distance s along the run (q = this.at(run, s))
  wirePoint(run, s, w, q = this.at(run, s)) {
    if (!run.single) { const o = this.offsets(run, q)[w]; return [q.x + q.rx * o, q.z + q.rz * o]; }
    const W = this.wirePaths(run)[w], f = clamp(s / 2, 0, W.length - 1), i = Math.min(W.length - 2, f | 0), t = f - i;
    if (W.length < 2) return W[0];
    return [lerp(W[i][0], W[i + 1][0], t), lerp(W[i][1], W[i + 1][1], t)];
  },
  // run distance <-> street and distance along it
  toEdge(run, s) {
    let i = run.items.length - 1;
    while (i > 0 && run.starts[i] > s) i--;
    const it = run.items[i], es = clamp((s - run.starts[i]) / run.scale, 0, it.e.len);
    return { e: it.e, s: it.fwd ? es : it.e.len - es };
  },
  // the supports along a run, in order: { p (the stored pole), s (along the run) }
  supports(run) {
    const out = [];
    run.items.forEach((it, i) => {
      for (const p of this.poles.get(it.e.id) || []) out.push({ p, s: run.starts[i] + (it.fwd ? p.s : it.e.len - p.s) * run.scale });
    });
    return out.sort((a, b) => a.s - b.s);
  },
  // replace a run's supports (list of { s along the run, h, type, id })
  setSupports(run, list) {
    for (const it of run.items) this.poles.delete(it.e.id);
    for (const q of list) {
      const { e, s } = this.toEdge(run, clamp(q.s, 0.3, run.L - 0.3));
      if (!this.poles.has(e.id)) this.poles.set(e.id, []);
      this.poles.get(e.id).push({ id: q.id || this.nextId++, s, h: q.h, type: q.type });
    }
    for (const arr of this.poles.values()) arr.sort((a, b) => a.s - b.s);
    this.touch();
  },

  // ---------- building walls, for wall anchors ----------
  buildWalls() {
    const G = 25, grid = new Map();
    for (const b of City.map.buildings) {
      if (b[1] / 10 < 8) continue;            // too low to hang a span wire from
      const n = (b.length - 2) / 2;
      for (let i = 0; i < n; i++) {
        const x1 = b[2 + 2 * i] / 10, z1 = b[3 + 2 * i] / 10, x2 = b[2 + 2 * ((i + 1) % n)] / 10, z2 = b[3 + 2 * ((i + 1) % n)] / 10;
        const seg = [x1, z1, x2, z2];
        const i0 = Math.floor(Math.min(x1, x2) / G), i1 = Math.floor(Math.max(x1, x2) / G), j0 = Math.floor(Math.min(z1, z2) / G), j1 = Math.floor(Math.max(z1, z2) / G);
        for (let gi = i0; gi <= i1; gi++) for (let gj = j0; gj <= j1; gj++) {
          const k = gi * 100000 + gj;
          if (!grid.has(k)) grid.set(k, []);
          grid.get(k).push(seg);
        }
      }
    }
    this.walls = { G, grid };
  },
  // distance along the ray (x,z)+(dx,dz)*t to the first building wall, t in [t0, t1]; null if none
  wallHit(x, z, dx, dz, t0, t1) {
    if (!this.walls) this.buildWalls();
    const { G, grid } = this.walls;
    let best = null;
    const ax = x + dx * t0, az = z + dz * t0, bx = x + dx * t1, bz = z + dz * t1;
    const i0 = Math.floor(Math.min(ax, bx) / G), i1 = Math.floor(Math.max(ax, bx) / G), j0 = Math.floor(Math.min(az, bz) / G), j1 = Math.floor(Math.max(az, bz) / G);
    for (let gi = i0; gi <= i1; gi++) for (let gj = j0; gj <= j1; gj++) {
      for (const [x1, z1, x2, z2] of grid.get(gi * 100000 + gj) || []) {
        const ex = x2 - x1, ez = z2 - z1, den = dx * ez - dz * ex;
        if (Math.abs(den) < 1e-9) continue;
        const t = ((x1 - x) * ez - (z1 - z) * ex) / den, u = ((x1 - x) * dz - (z1 - z) * dx) / den;
        if (u >= 0 && u <= 1 && t >= t0 && t <= t1 && (best === null || t < best)) best = t;
      }
    }
    return best;
  },
  // where the wall anchors of a support at this point would go: distances to the walls left and right, or null
  wallsAt(q, reach = this.WALL_REACH) {
    const l = this.wallHit(q.x, q.z, -q.rx, -q.rz, q.half - 1.5, q.half + reach);
    const r = this.wallHit(q.x, q.z, q.rx, q.rz, q.half - 1.5, q.half + reach);
    return l !== null && r !== null ? { l, r } : null;
  },
  // the cheapest mount that works here
  autoMount(run, q) {
    if (this.wallsAt(q, this.WALL_REACH - 1)) return 'wall';     // with a margin, so it still holds after rounding
    if (q.half - (Math.min(...this.offsets(run, q)) - 0.4) <= this.ARM_REACH - 0.3) return 'arm';
    return 'span';
  },

  // ---------- automatic layout ----------
  // supports for the runs made of these streets (ids), evenly ~30 m apart and a little in from each end.
  // dry: only work out what they would cost
  autoLayout(ids, dry = false) {
    const set = ids instanceof Set ? ids : new Set(ids);
    // (the streets may not have their wire yet: this also prices a planned line)
    const chains = this.chains((e) => set.has(e.id) && !e.tunnel, (e) => this.single(e) ? 2 : 1);
    let cost = 0;
    for (const run of chains) {
      const list = this.layoutRun(run);
      for (const q of list) cost += this.mountCost(q.type, q.h, run.single);
      if (!dry) {
        for (const it of run.items) this.poles.delete(it.e.id);
        for (const q of list) {
          const { e, s } = this.toEdge(run, q.s);
          if (!this.poles.has(e.id)) this.poles.set(e.id, []);
          this.poles.get(e.id).push({ id: this.nextId++, s, h: q.h, type: q.type });
        }
      }
    }
    if (!dry) { for (const arr of this.poles.values()) arr.sort((a, b) => a.s - b.s); this.touch(); this.repair(set); }
    return cost;
  },
  // new wire can join old wire into longer runs, which changes the geometry near where they meet: on the runs
  // through these streets, switch mounts that no longer work, and add supports to spans that fail
  repair(ids) {
    // the new streets and every street touching them (a new junction can split an old run in two)
    const near = new Set(ids);
    for (const id of ids) for (const n of [City.edges[id].a, City.edges[id].b]) for (const j of n.adj) near.add(j.e.id);
    for (let pass = 0; pass < 6; pass++) {
      let changed = false;
      const runs = [...new Set([...near].map((id) => this.runOf(City.edges[id])).filter(Boolean))];
      for (const run of runs) {
        const c = this.check(run);
        if (c.level < 2) continue;
        const sups = this.supports(run), list = sups.map((q) => ({ id: q.p.id, s: q.s, h: q.p.h, type: q.p.type }));
        sups.forEach((q, i) => { if ((c.sups.get(q.p) || {}).level >= 2) { list[i].type = this.autoMount(run, this.at(run, q.s)); changed = true; } });
        for (const sp of c.spans) if (sp.level >= 2 && sp.b - sp.a >= 3) {
          list.push({ s: (sp.a + sp.b) / 2, h: lerp(...[sp.a, sp.b].map((x) => (sups.find((q) => Math.abs(q.s - x) < 0.01) || { p: { h: run.single ? this.H_TRAM : this.H_TROLLEY } }).p.h), 0.5), type: 'span' });
          list[list.length - 1].type = this.autoMount(run, this.at(run, (sp.a + sp.b) / 2));
          changed = true;
        }
        if (changed) this.setSupports(run, list.sort((x, y) => x.s - y.s));
      }
      if (!changed) return;
    }
  },
  layoutRun(run) {
    const L = run.L;
    if (L < 1) return [];
    const s0 = Math.min(this.END_GAP, L / 2), s1 = Math.max(L - this.END_GAP, L / 2);
    // a support on every corner of the street (the wire turns there, as on a pull-off), evenly between them
    const fixed = [s0];
    const { P, cum } = run;
    for (let i = 1; i < P.length - 1; i++) {
      const a = Math.atan2(P[i].z - P[i - 1].z, P[i].x - P[i - 1].x), b = Math.atan2(P[i + 1].z - P[i].z, P[i + 1].x - P[i].x);
      let turn = Math.abs(b - a); if (turn > Math.PI) turn = 2 * Math.PI - turn;
      if (turn > 0.2 && cum[i] > fixed[fixed.length - 1] + 3 && cum[i] < s1 - 3) fixed.push(cum[i]);
    }
    fixed.push(s1);
    let ss = [];
    if (s1 - s0 < 2) ss = [L / 2];
    else for (let i = 0; i < fixed.length - 1; i++) {
      const a = fixed[i], b = fixed[i + 1], n = Math.max(1, Math.ceil((b - a) / (this.SPACING + 3)));
      for (let k = i ? 1 : 0; k <= n; k++) ss.push(a + (b - a) * k / n);
    }
    // on curves the straight wire between supports cuts the corner: add supports until every span passes
    const H = run.single ? this.H_TRAM : this.H_TROLLEY;
    const list = ss.map((s) => ({ s, h: H }));
    for (let guard = 0; guard < 400; guard++) {
      const bad = this.worstDeviationSpan(run, list);
      if (!bad) break;
      list.splice(bad.i + 1, 0, { s: (bad.a + bad.b) / 2, h: H });
    }
    for (const q of list) q.type = this.autoMount(run, this.at(run, q.s));
    return list;
  },
  // the first span whose wire strays too far from the lanes (green limit), for the automatic layout
  worstDeviationSpan(run, list) {
    const lim = run.single ? 0.25 : 0.8;
    const anchors = [0, ...list.map((q) => q.s), run.L];
    for (let i = 0; i < anchors.length - 1; i++) {
      const a = anchors[i], b = anchors[i + 1];
      if (b - a < 3) continue;
      if (this.spanDeviation(run, a, b) > lim) return { i: i - 1, a, b };
    }
    return null;
  },
  spanDeviation(run, a, b) {
    const qa = this.at(run, a), qb = this.at(run, b), nW = this.offsets(run, qa).length;
    let worst = 0;
    const n = Math.max(2, Math.ceil((b - a) / 2));
    for (let w = 0; w < nW; w++) {
      const [ax, az] = this.wirePoint(run, a, w, qa), [bx, bz] = this.wirePoint(run, b, w, qb);
      for (let k = 1; k < n; k++) {
        const t = k / n, s = lerp(a, b, t), q = this.at(run, s), [lx, lz] = this.wirePoint(run, s, w, q);
        const cx = lerp(ax, bx, t), cz = lerp(az, bz, t);
        worst = Math.max(worst, Math.abs((cx - lx) * q.rx + (cz - lz) * q.rz));
      }
    }
    return worst;
  },

  // ---------- the wire itself ----------
  // anchors: run ends (at junctions the wire carries on into the next run) and the supports
  anchors(run, sups = this.supports(run)) {
    const H = run.single ? this.H_TRAM : this.H_TROLLEY, out = [];
    if (!sups.length || sups[0].s > 0.5) out.push({ s: 0, h: H, end: true });
    for (const q of sups) out.push({ s: q.s, h: q.p.h, sup: q });
    if (!sups.length || sups[sups.length - 1].s < run.L - 0.5) out.push({ s: run.L, h: H, end: true });
    return out;
  },
  sag(len) { return 0.12 * (len / this.SPACING) ** 2; },
  // each contact wire as a list of points { x, y, z, span }, straight between anchors and sagging
  wires(run, anchors = this.anchors(run)) {
    const AP = anchors.map((a) => { const q = this.at(run, a.s); return { q, wp: this.offsets(run, q).map((_, w) => this.wirePoint(run, a.s, w, q)), h: a.h }; });
    const nW = AP[0].wp.length, out = [];
    for (let w = 0; w < nW; w++) {
      const pts = [];
      for (let i = 0; i < anchors.length - 1; i++) {
        const A = AP[i], B = AP[i + 1], len = anchors[i + 1].s - anchors[i].s, sg = this.sag(len);
        const [ax, az] = A.wp[w], ay = A.q.y + A.h;
        const [bx, bz] = B.wp[w], by = B.q.y + B.h;
        const n = Math.max(1, Math.ceil(len / 4));
        for (let k = i ? 1 : 0; k <= n; k++) {
          const t = k / n;
          pts.push({ x: lerp(ax, bx, t), y: lerp(ay, by, t) - sg * 4 * t * (1 - t), z: lerp(az, bz, t), span: Math.min(i, anchors.length - 2), s: lerp(anchors[i].s, anchors[i + 1].s, t) });
        }
      }
      out.push(pts);
    }
    return out;
  },

  // ---------- safety check ----------
  // level 0 fine, 1 tight (orange), 2 fails (red). Returns per span and per support, with reasons.
  check(run, custom = null) {
    this.runs();
    if (!custom && this.cache.checks.has(run)) return this.cache.checks.get(run);
    const anchors = custom || this.anchors(run);
    const spans = [], sups = new Map();
    const devLim = run.single ? [0.3, 0.45] : [1.0, 1.6];
    const add = (o, lvl, why) => { if (lvl > o.level) o.level = lvl; if (lvl) o.why.push(why); };
    for (let i = 0; i < anchors.length - 1; i++) {
      const A = anchors[i], B = anchors[i + 1], len = B.s - A.s, r = { a: A.s, b: B.s, level: 0, why: [] };
      if (len > 40) add(r, 2, `span ${Math.round(len)} m: too long, the wire sags`); else if (len > 35) add(r, 1, `span ${Math.round(len)} m is long`);
      const dev = this.spanDeviation(run, A.s, B.s);
      if (dev > devLim[1]) add(r, 2, `the wire cuts ${dev.toFixed(1)} m inside the curve: ${run.single ? 'pantographs' : 'trolley poles'} lose it`);
      else if (dev > devLim[0]) add(r, 1, `the wire strays ${dev.toFixed(1)} m from the lane`);
      // height above the road along the span
      const qa = this.at(run, A.s), qb = this.at(run, B.s), sg = this.sag(len);
      let lo = Infinity, hi = -Infinity;
      const n = Math.max(2, Math.ceil(len / 3));
      for (let k = 0; k <= n; k++) {
        const t = k / n, q = this.at(run, lerp(A.s, B.s, t));
        const y = lerp(qa.y + A.h, qb.y + B.h, t) - sg * 4 * t * (1 - t), c = y - q.y;
        lo = Math.min(lo, c); hi = Math.max(hi, c);
      }
      if (lo < 4.7) add(r, 2, `only ${lo.toFixed(1)} m above the road: lorries hit it`); else if (lo < 5.0) add(r, 1, `low over the road (${lo.toFixed(1)} m)`);
      if (hi > 6.8) add(r, 2, `${hi.toFixed(1)} m up: out of the ${run.single ? 'pantographs\'' : 'trolley poles\''} reach`); else if (hi > 6.5) add(r, 1, `high (${hi.toFixed(1)} m)`);
      spans.push(r);
    }
    // supports: does the mount work here?
    for (let i = 0; i < anchors.length; i++) {
      const A = anchors[i];
      if (!A.sup) continue;
      const p = A.sup.p, q = this.at(run, A.s), r = { level: 0, why: [] };
      if (p.type === 'arm') {
        const reach = q.half - (Math.min(...this.offsets(run, q)) - 0.4);
        if (reach > this.ARM_REACH) add(r, 2, `the street is too wide for a bracket arm (${reach.toFixed(1)} m, at most ${this.ARM_REACH} m)`);
      }
      if (p.type === 'wall' && !this.wallsAt(q)) add(r, 2, 'no building wall close enough on both sides for the anchors');
      sups.set(p, r);
    }
    const level = Math.max(0, ...spans.map((x) => x.level), ...[...sups.values()].map((x) => x.level));
    const out = { spans, sups, level };
    if (!custom) this.cache.checks.set(run, out);
    return out;
  },
  // streets whose wire fails the check: lines over them can't run
  blocked() {
    this.runs();
    if (!this.cache.blocked) {
      const b = new Set();
      for (const run of this.cache.runs) {
        const c = this.check(run);
        if (c.level < 2) continue;
        // the failing spans (and spans either side of a failing support) block the streets they cross
        const anchors = this.anchors(run);
        const bad = c.spans.map((sp) => sp.level >= 2);
        anchors.forEach((A, i) => { if (A.sup && (c.sups.get(A.sup.p) || {}).level >= 2) { if (i > 0) bad[i - 1] = true; if (i < bad.length) bad[i] = true; } });
        c.spans.forEach((sp, i) => {
          if (!bad[i]) return;
          for (let s = sp.a; s <= sp.b; s += 5) b.add(this.toEdge(run, s).e.id);
          b.add(this.toEdge(run, sp.b).e.id);
        });
      }
      this.cache.blocked = b;
    }
    return this.cache.blocked;
  },
  // why a trolleybus or tram line can't run now, or null
  lineDown(line) {
    if (line.mode === 'bus' || !line.dirs) return null;
    const b = this.blocked();
    for (const d of line.dirs) for (const sp of d.spans) {
      if (!sp.e.tunnel && !Net.wire.has(sp.e.id)) return `no overhead wire on ${sp.e.name || 'a street'}`;
      if (b.has(sp.e.id)) return `the overhead wire on ${sp.e.name || 'a street'} fails the check`;
    }
    return null;
  },

  // ---------- saving ----------
  serialize() {
    const out = [];
    for (const [id, arr] of this.poles) for (const p of arr) out.push([id, +p.s.toFixed(2), +p.h.toFixed(2), MOUNT_CODES.indexOf(p.type)]);
    return out;
  },
  restore(list) {
    for (const [id, s, h, t] of list || []) {
      const e = City.edges[id];
      if (!e || !Net.wire.has(id)) continue;
      if (!this.poles.has(id)) this.poles.set(id, []);
      this.poles.get(id).push({ id: this.nextId++, s: clamp(s, 0, e.len), h: clamp(h, this.H_MIN, this.H_MAX), type: MOUNT_CODES[t] || 'span' });
    }
    for (const arr of this.poles.values()) arr.sort((a, b) => a.s - b.s);
    this.touch();
  },
  // wired streets with no supports at all (old saves, or a changed map): lay them out automatically
  // (only whole runs with none: short streets between their neighbours' supports rightly have none of their own)
  fillMissing() {
    const bare = new Set();
    for (const run of this.runs()) if (!this.supports(run).length) for (const it of run.items) bare.add(it.e.id);
    if (bare.size) this.autoLayout(bare);
  },
};
