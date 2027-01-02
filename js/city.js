'use strict';
// The real city: the street graph (for routing lines and placing stops), the map drawn on the ground,
// 3D buildings and trees, and the buildings' residents and jobs grouped into zones for travel demand.

// per road class: [name, width m, speed m/s, how much rush-hour traffic slows it 0..1]
const ROADS = [
  ['Motorway', 18, 22, 0.7], ['Trunk road', 15, 17, 0.9], ['Main road', 13, 13.9, 1], ['Main road', 11, 13.9, 1],
  ['Street', 9.5, 12.5, 0.8], ['Street', 7.5, 11, 0.5], ['Residential street', 7, 8.3, 0.3], ['Living street', 6, 4.2, 0.1],
  ['Pedestrian zone', 6, 5.5, 0], ['Busway', 7, 13.9, 0], ['Service road', 5, 5.5, 0.2], ['Tram track', 6, 13.9, 0],
];
const PED = 8, TRAMWAY = 11;
// a lane's width by class (0: the class has no lanes, its width is the one above); a street is as wide as its lanes
// (OpenStreetMap's count, else the usual for its class: two, four on motorways and trunk roads) and a strip at the kerbs
const LANE_W = [3.75, 3.5, 3.25, 3.25, 3.0, 3.0, 2.85, 0, 0, 3.25, 3.0, 0];
const lanesOf = (cls, lanes, oneway) => lanes || (cls === 10 ? 1 : oneway ? (cls <= 1 ? 2 : 1) : (cls <= 1 ? 4 : 2));
function streetWidth(cls, lanes, oneway, track) {
  const lw = LANE_W[cls];
  if (!lw) return ROADS[cls][1];
  const n = lanesOf(cls, lanes, oneway);
  // (no narrower than a car can pass a parked one, or a tram pair fits: their tracks are 3.2 m apart)
  const min = oneway ? (track ? 4.2 : 4) : track ? 6.6 : cls === 10 ? 4.5 : 5.5;
  return clamp(n * lw + (cls <= 1 ? 1.5 : 0.6), min, 24);
}
const TRAM_MAX_GRADE = 0.085;       // steeper than this, trams can't climb (real adhesion trams manage 7–9%)
// the kerb's curve at a junction's corner, metres, by the smaller street's class (none round a footway or a track)
const CORNER_R = [12, 12, 9, 9, 7, 5, 5, 4, 0, 6, 3, 0];
const ZONE = 200;                   // demand zones, metres
// people living on the map, where the floor space counts too many (flats there are larger, and houses hold offices):
// Košice 223,678 (end of 2024) and the villages on its map; Bern 146,455 and the suburbs on it, Lausanne and its
// suburbs, both estimated
const RESIDENTS = { kosice: 230000, bern: 200000, lausanne: 190000 };
const BCOLORS = {
  none: 0xc9c2b6, home: 0xddd2bf, mixed: 0xe0cfb6, work: 0xc9d1d8, shop: 0xe0c9b6, industry: 0xc4c0b9,
  school: 0xdccf9e, health: 0xdcc3c0, civic: 0xd6c9ae, station: 0xcac1b1, hotel: 0xd4c4d6,
};

// the curves streets and tram tracks are laid in (see roundCorners)
const CURVE = (() => {
  const OFF = 0.6, BULGE = 0.5, BEND = 0.6, STEP = 0.05;   // metres a curve may leave the data's line by (per end); radians: the sharpest gentle bend, and the most a curve turns from point to point
  const unit = (a, b) => { const x = b.x - a.x, z = b.z - a.z, l = Math.hypot(x, z) || 1e-9; return { x: x / l, z: z / l, l }; };
  const angle = (u, w) => Math.acos(clamp(u.x * w.x + u.z * w.z, -1, 1));
  // the way through v from p to q, nearer the longer piece's: [arriving, leaving], the same if the bend is gentle
  // enough; null at a real corner
  const through = (p, v, q) => {
    const u = unit(p, v), w = unit(v, q);
    if (u.l < 0.5 || w.l < 0.5 || angle(u, w) > BEND) return null;
    const t = unit({ x: 0, z: 0 }, { x: u.x * u.l + w.x * w.l, z: u.z * u.l + w.z * w.l });
    const f = Math.min(1, 8 * BULGE / Math.max(u.l * angle(u, t), w.l * angle(w, t), 1e-9));
    const to = (d) => unit({ x: 0, z: 0 }, { x: lerp(d.x, t.x, f), z: lerp(d.z, t.z, f) });
    return [to(u), to(w), f === 1];
  };
  // the corner at v between p and q rounded off
  const corner = (p, v, q, off = OFF) => {
    const a = unit(v, p), b = unit(v, q), turn = Math.PI - angle(a, b);
    if (a.l < 0.5 || b.l < 0.5 || turn < 0.02) return [v];
    const T = Math.min(a.l / 2, b.l / 2, 2 * off / Math.sin(turn / 2)), n = 2 * Math.ceil(Math.min(turn / STEP, 24) / 2), out = [];
    for (let i = 0; i <= n; i++) { const t = i / n, s = T * (1 - t) * (1 - t), r = T * t * t; out.push({ x: v.x + a.x * s + b.x * r, z: v.z + a.z * s + b.z * r }); }
    return out;
  };
  const back = (d) => ({ x: -d.x, z: -d.z });
  // the line P as a curve; A, B: at its first / last end { pts: the points there, from the end outwards, d: the way it
  // leaves the end }, or nothing: straight off
  const line = (P, A, B, off) => {
    const L = P.length - 1;
    // each point of the data: the points there, the way in and the way out
    const knots = P.map((v, i) => {
      if (i === 0) return { pts: A ? A.pts : [v], out: A ? A.d : unit(P[0], P[1]) };
      if (i === L) return { pts: B ? B.pts.slice().reverse() : [v], in: B ? back(B.d) : unit(P[L - 1], P[L]) };
      const w = through(P[i - 1], v, P[i + 1]);
      return w && w[2] ? { pts: [v], in: w[0], out: w[1] } : { pts: corner(P[i - 1], v, P[i + 1], off), in: unit(P[i - 1], v), out: unit(v, P[i + 1]) };
    });
    const out = [...knots[0].pts];
    for (let i = 1; i <= L; i++) {
      const a = out[out.length - 1], b = knots[i].pts[0], u = knots[i - 1].out, w = knots[i].in, c = unit(a, b);
      const n = c.l < 1 ? 1 : Math.ceil((angle(u, c) + angle(c, w)) * 1.5 / STEP);
      for (let k = 1; k < n; k++) {
        const t = k / n, t2 = t * t, t3 = t2 * t, h0 = 2 * t3 - 3 * t2 + 1, h1 = (t3 - 2 * t2 + t) * c.l, h2 = 3 * t2 - 2 * t3, h3 = (t3 - t2) * c.l;
        out.push({ x: h0 * a.x + h1 * u.x + h2 * b.x + h3 * w.x, z: h0 * a.z + h1 * u.z + h2 * b.z + h3 * w.z });
      }
      out.push(...knots[i].pts);
    }
    // (two curves can meet in the middle of a piece: one point there, not two)
    return out.filter((q, i) => !i || i === out.length - 1 || Math.hypot(q.x - out[i - 1].x, q.z - out[i - 1].z) > 0.05);
  };
  return { unit, angle, through, corner, line, back };
})();

const City = {
  load(map) {
    this.map = map;
    this.smoothRails(map);
    const N = map.nodes;
    this.nodes = [];
    for (let i = 0; i < N.length; i += 2) {
      const x = N[i] / 10, z = N[i + 1] / 10;
      this.nodes.push({ id: i / 2, x, z, y: Terrain.height(x, z), adj: [], signal: false });
    }
    this.baseNodes = this.nodes.length;          // (the save stamp counts only these: see Game.dataStamp)
    this.edges = this.unspike(map.edges).map((r, id) => {
      const [a, b, cls, flags, nameIdx, lanes, inner] = r;
      const A = this.nodes[a], B = this.nodes[b], pts = [{ x: A.x, z: A.z }];
      for (let i = 0; i < inner.length; i += 2) pts.push({ x: inner[i] / 10, z: inner[i + 1] / 10 });
      pts.push({ x: B.x, z: B.z });
      const bridge = !!(flags & 2), tunnel = !!(flags & 4);
      const e = {
        id, a: A, b: B, cls, oneway: !!(flags & 1), bridge, tunnel, track0: !!(flags & 8), wire0: !!(flags & 16), tramOnly: !!(flags & 32),
        name: map.names[nameIdx] || '', lanes, pts, width: streetWidth(cls, lanes, !!(flags & 1), !!(flags & 40)),
      };
      this.clipToMap(e);
      this.edgeHeights(e);
      if (!e.gone) { e.a.adj.push({ e, to: e.b, fwd: true }); e.b.adj.push({ e, to: e.a, fwd: false }); }
      return e;
    });
    this.evenLanes();
    this.roundCorners();
    this.clearStreets();
    for (const e of this.edges) this.edgeHeights(e);
    // earth ramps up to the bridges, then the heights again on top of them, then the bridge decks
    this._obst = null;
    this.indexEdges();
    // measured ground already has the real embankments; only coarse elevation data needs them made up
    if (!Terrain.measured && this.embankments()) {
      for (const n of this.nodes) n.y = Terrain.height(n.x, n.z);
      for (const e of this.edges) this.edgeHeights(e);
    }
    // every street graded smooth, and the ground shaped to it
    this.planBridges();
    this.grade();
    this.indexEdges();
    this.shapeBridges();
    this.indexEdges();
    this.cutUnderDecks();
    this.gradeRails();
    this.loadTrams();
    this.baseEdges = this.edges.length;          // (the save stamp counts only these: see Game.dataStamp)
    this.fillTrackGaps();
    this.linkTrackPieces();
    this.layTrams();
    this.markMain();                  // after the bridges have their real gradients, and the track is whole
    this.loadRailBridges();
    // traffic lights where a main road meets other proper streets (see Signals)
    this.loadTraffic();
    for (const n of this.nodes) n.signal = Signals.wants(n);
    Signals.setup();
  },
  // how traffic is ruled, from OpenStreetMap: e.ring (part of a roundabout), n.lit (a junction with lights), signs (the
  // ways into junctions, as street * 2 + (1 along it), with a sign to give way or stop). The data has a light or a sign
  // where its stop line is, on the way into the junction: it belongs to the junction ahead
  loadTraffic() {
    const T = this.map.traffic;
    this.signs = new Set(); this.turns = new Map();
    if (!T) return;
    // turns: the street and junction they're made from -> the streets not to turn into, the only ones to, and the same
    // for buses (who may do some that cars may not)
    for (const [a, n, b, only, bus] of T.turns) {
      const k = a + ':' + n;
      if (!this.turns.has(k)) this.turns.set(k, { no: new Set(), only: new Set(), busNo: new Set(), busOnly: new Set() });
      const r = this.turns.get(k);
      (only ? r.only : r.no).add(b);
      if (!bus) (only ? r.busOnly : r.busNo).add(b);
    }
    for (const id of T.ring) if (this.edges[id]) this.edges[id].ring = true;
    const junction = (n) => n.adj.filter((j) => j.e.cls !== PED && !j.e.tunnel).length >= 3;
    const ahead = (L, f) => {
      for (let i = 0; i < L.length; i += 2) {
        const ne = this.nearestEdge(L[i] / 10, L[i + 1] / 10, 4, (e) => e.cls !== PED && e.cls !== TRAMWAY);
        if (!ne) continue;
        const { e, s } = ne, to = [[e.b, e.len - s, 1], [e.a, s, 0]].filter(([n, d]) => d < 35 && junction(n));
        if (!to.length) continue;
        if (!e.oneway) to.sort((a, b) => a[1] - b[1]);
        f(to[0][0], e.id * 2 + to[0][2]);
      }
    };
    ahead(T.signals, (n) => { n.lit = true; });
    this.stopSigns = new Set();
    ahead(T.yield, (n, k) => this.signs.add(k));
    ahead(T.stop, (n, k) => { this.signs.add(k); this.stopSigns.add(k); });
  },
  // may one not turn from street e into f at junction n, by the signs there?
  banned(e, n, f, bus) {
    const r = this.turns && this.turns.get(e.id + ':' + n.id);
    if (!r) return false;
    const no = bus ? r.busNo : r.no, only = bus ? r.busOnly : r.only;
    return no.has(f.id) || only.size > 0 && !only.has(f.id);
  },
  // Tram-only track was joined, when the city was baked, to the nearest street junction up to 40 m off. Where a
  // track only passes near a street (across a roundabout) it was cut there and both pieces went out to that
  // junction and back: a spike, which trams would turn round in. Such pairs are joined to each other instead, at
  // a node of their own where the track is. Returns the edge records (changed ones copied; ids unchanged).
  // A street that runs off the map ends at its edge, where the ground does; one that leaves and comes back keeps to the
  // edge meanwhile. One wholly off it is gone (e.gone: joined to nothing, and like a tunnel not drawn; it keeps its
  // place in the list, as saves count on)
  clipToMap(e) {
    const W = Terrain.W, D = Terrain.D, P = e.pts, inside = (p) => p.x >= 0 && p.z >= 0 && p.x <= W && p.z <= D;
    if (P.every(inside)) return;
    const hold = (p) => ({ x: clamp(p.x, 0, W), z: clamp(p.z, 0, D) });
    // where the way from p (on the map) to q (off it) crosses the edge
    const edge = (p, q) => {
      let t = 1;
      for (const [a, b, M] of [[p.x, q.x, W], [p.z, q.z, D]]) { if (b < 0) t = Math.min(t, a / (a - b)); if (b > M) t = Math.min(t, (M - a) / (b - a)); }
      return hold({ x: lerp(p.x, q.x, t), z: lerp(p.z, q.z, t) });
    };
    const end = (p) => { const n = { id: this.nodes.length, x: p.x, z: p.z, y: Terrain.height(p.x, p.z), adj: [], signal: false }; this.nodes.push(n); return n; };
    let i = P.findIndex(inside), j = P.length - 1;
    while (j >= 0 && !inside(P[j])) j--;
    if (i < 0) { e.gone = e.tunnel = true; const p = hold(P[0]); e.pts = [p, { x: p.x + (p.x > W / 2 ? -1 : 1), z: p.z }]; return; }
    const out = P.slice(i, j + 1).map(hold);
    if (i > 0) { const p = edge(P[i], P[i - 1]); out.unshift(p); e.a = end(p); }
    if (j < P.length - 1) { const p = edge(P[j], P[j + 1]); out.push(p); e.b = end(p); }
    if (out.length < 2) out.push({ ...out[0], x: out[0].x + 0.5 });
    e.pts = out;
  },
  // the buildings by 40 m cell, and the one at (x, z): its place in the list, or -1 (but: those to look through)
  houseAt(x, z, but) {
    const G = 40;
    if (!this.houseGrid) {
      const grid = this.houseGrid = new Map();
      this.map.buildings.forEach((b, i) => {
        let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
        for (let k = 2; k < b.length; k += 2) { x0 = Math.min(x0, b[k]); x1 = Math.max(x1, b[k]); z0 = Math.min(z0, b[k + 1]); z1 = Math.max(z1, b[k + 1]); }
        for (let gi = Math.floor(x0 / 10 / G); gi <= Math.floor(x1 / 10 / G); gi++) for (let gj = Math.floor(z0 / 10 / G); gj <= Math.floor(z1 / 10 / G); gj++) {
          const k = gi * 100000 + gj; let l = grid.get(k); if (!l) grid.set(k, l = []); l.push(i);
        }
      });
    }
    for (const i of this.houseGrid.get(Math.floor(x / G) * 100000 + Math.floor(z / G)) || []) {
      if (but && but.has(i)) continue;
      const b = this.map.buildings[i], X = x * 10, Z = z * 10;
      let c = false;
      for (let k = 2, j = b.length - 2; k < b.length; j = k, k += 2) if ((b[k + 1] > Z) !== (b[j + 1] > Z) && X < (b[j] - b[k]) * (Z - b[k + 1]) / (b[j + 1] - b[k + 1]) + b[k]) c = !c;
      if (c) return i;
    }
    return -1;
  },
  // No street runs into a house. open: the buildings with a street through or under them: { roof: true }, a roof on
  // posts, or { ways: [[street, from, to] ...] }, where it goes through (an opening is left there). Where houses merely
  // stand close, the street is as narrow as it must be there (not under 3.5 m, on a main road 5 m)
  clearStreets() {
    const open = this.open = new Map(), T = this.map.traffic;
    this.houseGrid = null;
    for (const r of (T && T.roofs) || []) {
      let x = 0, z = 0; for (let i = 0; i < r.length; i += 2) { x += r[i] * 20 / r.length; z += r[i + 1] * 20 / r.length; }
      // (the building that roof is: the one with its outline)
      const box = (L, k0) => { let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity; for (let k = k0; k < L.length; k += 2) { a = Math.min(a, L[k]); b = Math.max(b, L[k]); c = Math.min(c, L[k + 1]); d = Math.max(d, L[k + 1]); } return [a, b, c, d]; }, q = box(r, 0);
      for (let but = new Set(), i; (i = this.houseAt(x / 10 || 0, z / 10 || 0, but)) >= 0; but.add(i)) if (box(this.map.buildings[i], 2).every((v, k) => Math.abs(v - q[k]) < 12)) { open.set(i, { roof: true }); break; }
    }
    const streets = this.edges.filter((e) => e.cls !== PED && e.cls !== TRAMWAY && !e.tunnel);
    const at = (e, s, o) => { const q = e.poly.at(s); return [q.x - q.dz * o, q.z + q.dx * o]; };
    for (const e of streets) {
      e.poly = new Polyline(e.pts); e.len = e.poly.len;
      const runs = new Map();
      for (let s = 1; s < e.len; s += 1.5) {
        const i = this.houseAt(...at(e, s, 0));
        if (i < 0) continue;
        const g = runs.get(i); if (g) g[2] = s; else runs.set(i, [e, s, s]);
      }
      for (const [i, g] of runs) {
        if (g[2] - g[1] < 1.4) continue;
        const o = open.get(i) || { ways: [] };
        if (o.ways) o.ways.push(g);
        open.set(i, o);
      }
    }
    for (const e of streets) {
      const w = e.width / 2, min = Math.min(w, e.oneway ? 1.75 : e.cls >= 5 ? 1.8 : 2.5), STEP = 0.25, cut = new Float64Array(Math.ceil((w - min) / STEP) + 1);
      if (w <= min || e.bridge) continue;
      for (let s = 1; s < e.len; s += 2) {
        for (let k = 0; k < cut.length; k++) { const o = min + k * STEP; if (this.houseAt(...at(e, s, o), open) >= 0 || this.houseAt(...at(e, s, -o), open) >= 0) { for (; k < cut.length; k++) cut[k] += 2; } }
      }
      let k = cut.length - 1;
      while (k > 0 && cut[k] > 3) k--;
      if (k < cut.length - 1) e.width = Math.max(2 * min, 2 * (min + k * STEP) - 0.2);
    }
  },
  // The data counts the lanes of every short piece of a road (a turning lane here, a bus bay there), and a road drawn
  // so bulges out and in again every few dozen metres. So along a road, a stretch shorter than SHORT takes the lanes of
  // the longer one beside it; and where the count does change, it does so on a piece long enough to widen gently on.
  evenLanes() {
    const SHORT = 150, EASE = 45, { unit, angle } = CURVE, seen = new Set(), next = new Map();
    const at = (j) => { const P = j.e.pts; return j.fwd ? P[1] : P[P.length - 2]; }, key = (e, n) => e.id * 2 + (e.a === n ? 0 : 1);
    for (const n of this.nodes) {
      const arms = n.adj.filter((j) => LANE_W[j.e.cls] && !j.e.tunnel), pairs = [];
      arms.forEach((g, i) => { for (const h of arms.slice(i + 1)) {
        if (g.e === h.e || g.e.cls !== h.e.cls || g.e.oneway !== h.e.oneway || (g.e.oneway && g.fwd === h.fwd)) continue;
        const c = angle(unit(at(g), n), unit(n, at(h)));
        if (c < 0.6) pairs.push([c, g.e, h.e]);
      } });
      for (const [, g, h] of pairs.sort((a, b) => a[0] - b[0])) {
        if (next.has(key(g, n)) || next.has(key(h, n))) continue;
        next.set(key(g, n), h); next.set(key(h, n), g);
      }
    }
    for (const e0 of this.edges) {
      if (seen.has(e0) || !LANE_W[e0.cls] || e0.tunnel) continue;
      // the whole road through e0, end to end
      const road = [e0]; seen.add(e0);
      for (const back of [false, true]) for (let e = e0, n = back ? e0.a : e0.b; ;) {
        const f = next.get(key(e, n));
        if (!f || seen.has(f)) break;
        seen.add(f); if (back) road.unshift(f); else road.push(f);
        n = f.a === n ? f.b : f.a; e = f;
      }
      const runs = [], join = () => { for (let i = runs.length - 1; i > 0; i--) if (runs[i].n === runs[i - 1].n) { runs[i - 1].E.push(...runs[i].E); runs[i - 1].L += runs[i].L; runs.splice(i, 1); } };
      for (const e of road) runs.push({ n: lanesOf(e.cls, e.lanes, e.oneway), E: [e], L: e.len });
      join();
      while (runs.length > 1) {
        const i = runs.reduce((b, r, k) => (r.L < runs[b].L ? k : b), 0);
        if (runs[i].L >= SHORT) break;
        const a = runs[i - 1], b = runs[i + 1];
        runs[i].n = (!b || (a && a.L >= b.L) ? a : b).n;
        join();
      }
      for (let i = 1; i < runs.length; i++) {
        const a = runs[i - 1], b = runs[i], [N, W] = a.n < b.n ? [a, b] : [b, a];
        while (N.E.length > 1) {
          const e = N === a ? N.E[N.E.length - 1] : N.E[0];
          if (e.len >= EASE) break;
          if (N === a) { N.E.pop(); W.E.unshift(e); } else { N.E.shift(); W.E.push(e); }
        }
      }
      for (const { n, E } of runs) for (const e of E) if (n !== lanesOf(e.cls, e.lanes, e.oneway)) { e.lanes = n; e.width = streetWidth(e.cls, n, e.oneway, e.track0 || e.tramOnly); }
    }
  },
  // The map data's streets are straight pieces between points up to half a metre off the real line, so a bend was a row
  // of corners. A gentle bend becomes one curve through its points, on through the junctions where the street goes on.
  // A real corner is only rounded off, by at most OFF metres.
  roundCorners() {
    const { unit, angle, through, corner, line, back } = CURVE;
    const raw = new Map(this.edges.map((e) => [e, e.pts]));
    const next = (j) => { const P = raw.get(j.e); return j.fwd ? P[1] : P[P.length - 2]; };
    // at each street's a / b end: its points there, from the junction outwards, and the way it leaves
    const ends = new Map(), key = (j) => j.e.id * 2 + (j.fwd ? 0 : 1);
    for (const n of this.nodes) {
      const arms = n.adj.filter((j) => !j.e.tramOnly), v = { x: n.x, z: n.z };
      let best = null, bc = Infinity;                       // (the two that go straightest on, of like importance)
      arms.forEach((g, i) => { for (const h of arms.slice(i + 1)) {
        if (g.e === h.e) continue;
        const c = angle(unit(next(g), v), unit(v, next(h))) + 0.15 * Math.abs(this.IMPORTANCE[g.e.cls] - this.IMPORTANCE[h.e.cls]);
        if (c < bc) { bc = c; best = [g, h]; }
      } });
      if (!best) continue;
      const [g, h] = best, w = through(next(g), v, next(h));
      if (w) { ends.set(key(g), { pts: [v], d: back(w[0]) }); ends.set(key(h), { pts: [v], d: w[1] }); }
      else if (n.adj.length === 2) {
        const c = corner(next(g), v, next(h)), m = (c.length - 1) / 2;
        if (m < 1) continue;
        n.x = c[m].x; n.z = c[m].z; n.y = Terrain.height(n.x, n.z);
        ends.set(key(g), { pts: c.slice(0, m + 1).reverse(), d: unit(v, next(g)) });
        ends.set(key(h), { pts: c.slice(m), d: unit(v, next(h)) });
      }
    }
    for (const e of this.edges) {
      if (e.tramOnly) continue;
      e.pts = line(raw.get(e), ends.get(e.id * 2), ends.get(e.id * 2 + 1));
      for (const p of e.pts) { p.x = clamp(p.x, 0, Terrain.W); p.z = clamp(p.z, 0, Terrain.D); }      // (no curve out over the map's edge)
    }
  },

  // The railway's lines the same way, once, before anything reads them: the track drawn, its bridges and the trains all
  // follow one curve. Where lines meet, each pair that runs on into each other has one direction there, and a branch
  // leaves a switch along the track it comes off; the points where lines meet stay where they are.
  smoothRails(map) {
    if (!map.rails || map.railsSmooth) return;
    map.railsSmooth = true;
    const OFF = 2, { unit, angle, through, corner, line, back } = CURVE, key = (p) => p.x * 1e6 + p.z;
    const ways = map.rails.map(([, f]) => { const P = []; for (let i = 0; i < f.length; i += 2) if (!i || f[i] !== f[i - 2] || f[i + 1] !== f[i - 1]) P.push({ x: f[i] / 10, z: f[i + 1] / 10 }); return P; });
    const near = new Map();                           // each point: its neighbours along the lines, by their keys
    for (const P of ways) P.forEach((p, i) => {
      const m = near.get(key(p)) || new Map(); near.set(key(p), m);
      for (const q of [P[i - 1], P[i + 1]]) if (q) m.set(key(q), q);
    });
    // at a point where lines meet or end: for each neighbour, how the line towards it starts there
    const starts = new Map(), startsAt = (v) => {
      const k = key(v);
      if (starts.has(k)) return starts.get(k);
      const out = new Map(), free = [...near.get(k).values()], pairs = [];
      free.forEach((p, i) => { for (const q of free.slice(i + 1)) pairs.push([angle(unit(p, v), unit(v, q)), p, q]); });
      let main = null;
      for (const [, p, q] of pairs.sort((a, b) => a[0] - b[0])) {
        if (out.has(key(p)) || out.has(key(q))) continue;
        const w = through(p, v, q);
        if (w && (w[2] || free.length > 2)) { out.set(key(p), { pts: [v], d: back(w[0]) }); out.set(key(q), { pts: [v], d: w[1] }); main = main || w; }
        else if (free.length === 2) {
          const c = corner(p, v, q, OFF), m = (c.length - 1) / 2;
          if (m >= 1) { out.set(key(p), { pts: c.slice(0, m + 1).reverse(), d: unit(v, p) }); out.set(key(q), { pts: c.slice(m), d: unit(v, q) }); }
        }
      }
      if (main) for (const q of free) if (!out.has(key(q))) {
        const u = unit(v, q), t = [back(main[0]), main[1]].sort((a, b) => angle(u, a) - angle(u, b))[0], a = angle(u, t);
        if (a < 0.6) { const f = Math.min(1, 4 / Math.max(u.l * a, 1e-9)); out.set(key(q), { pts: [v], d: unit({ x: 0, z: 0 }, { x: lerp(u.x, t.x, f), z: lerp(u.z, t.z, f) }) }); }
      }
      starts.set(k, out);
      return out;
    };
    map.rails.forEach((r, j) => {
      const P = ways[j], out = [], L = P.length - 1;
      if (L < 1) return;
      for (let a = 0, i = 1; i <= L; i++) {
        if (i < L && near.get(key(P[i])).size < 3) continue;       // (cut where another line joins on)
        const c = line(P.slice(a, i + 1), startsAt(P[a]).get(key(P[a + 1])), startsAt(P[i]).get(key(P[i - 1])), OFF);
        out.push(...(a ? c.slice(1) : c)); a = i;
      }
      r[1] = out.flatMap((p) => [Math.round(p.x * 100) / 10, Math.round(p.z * 100) / 10]);
    });
  },

  unspike(raw) {
    const ends = new Map(), out = raw.slice();
    raw.forEach((r, id) => {
      const [a, b, , flags, , , inner] = r;
      if (!(flags & 32) || inner.length < 2) return;
      for (const atA of [true, false]) {
        const n = this.nodes[atA ? a : b], k = atA ? 0 : inner.length - 2, x = inner[k] / 10, z = inner[k + 1] / 10;
        const jump = Math.hypot(x - n.x, z - n.z);
        if (jump <= 2) continue;
        if (!ends.has(n.id)) ends.set(n.id, []);
        ends.get(n.id).push({ id, atA, x, z, jump });
      }
    });
    // how many track edges (street ones with track, or tram-only) each node has
    const tracks = new Map(), bump = (n) => tracks.set(n, (tracks.get(n) || 0) + 1);
    for (const r of raw) if (r[3] & (8 | 32)) { bump(r[0]); bump(r[1]); }
    const move = (E, n) => {
      const r = out[E.id] = out[E.id].slice();
      r[E.atA ? 0 : 1] = n.id;
      // (the end point is the new node now)
      const inner = r[6];
      if (inner.length >= 4) r[6] = E.atA ? inner.slice(2) : inner.slice(0, -2);
    };
    for (const [nid, list] of ends) {
      const made = [], all = list.length;
      while (list.length >= 2) {
        // (two ends that went out to the junction and back: near each other, or with the junction well off to
        // the side of the way between them; a track that runs along the street through the junction goes on there)
        let best = null, bd = 40;
        for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
          const P = list[i], Q = list[j], d = Math.hypot(P.x - Q.x, P.z - Q.z);
          if (d < bd && P.id !== Q.id && (d < 12 || d < 0.7 * (P.jump + Q.jump))) { bd = d; best = [i, j]; }
        }
        if (!best) break;
        const P = list[best[0]], Q = list[best[1]], x = (P.x + Q.x) / 2, z = (P.z + Q.z) / 2;
        const n = { id: this.nodes.length, x, z, y: Terrain.height(x, z), adj: [], signal: false };
        this.nodes.push(n); made.push(n);
        move(P, n); move(Q, n);
        list.splice(best[1], 1); list.splice(best[0], 1);
      }
      // a piece left over whose junction has no other track now: it joins the track there too (at the nearest
      // node made for it, if near enough)
      if (made.length && tracks.get(nid) - (all - list.length) <= list.length) {
        for (const E of list) {
          let bn = null, bd = 30;
          for (const n of made) { const d = Math.hypot(n.x - E.x, n.z - E.z); if (d < bd) { bd = d; bn = n; } }
          if (bn) move(E, bn);
        }
      }
    }
    return out;
  },
  // heights along a street: bridges and tunnels straight between their ends (bridges are shaped later), everything
  // else on the ground; its length, steepest stretch (sampled every ~10 m) and rise
  edgeHeights(e) {
    const pts = e.pts, A = e.a, B = e.b;
    let L = 0; const cum = [0];
    for (let i = 1; i < pts.length; i++) { L += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z); cum.push(L); }
    // a graded street's height is its profile, which its surface is drawn on: the ground under it can be lower
    // (another street's cutting beside it), and vehicles, stops and wires must not follow it down
    e.len = L;
    const onRoad = (x, z, s) => (e.prof ? this.profY(e, s) : Terrain.height(x, z));
    for (let i = 0; i < pts.length; i++) pts[i].y = (e.bridge || e.tunnel) ? lerp(A.y, B.y, L ? cum[i] / L : 0) : onRoad(pts[i].x, pts[i].z, cum[i]);
    let grade = 0;
    if (!e.bridge && !e.tunnel) {
      let px = pts[0].x, pz = pts[0].z, py = pts[0].y, acc = 0;
      for (let i = 1; i < pts.length; i++) {
        const n = Math.max(1, Math.ceil((cum[i] - cum[i - 1]) / 10));
        for (let k = 1; k <= n; k++) {
          const x = lerp(pts[i - 1].x, pts[i].x, k / n), z = lerp(pts[i - 1].z, pts[i].z, k / n), y = onRoad(x, z, lerp(cum[i - 1], cum[i], k / n));
          acc += Math.hypot(x - px, z - pz);
          if (acc >= 9.5) { grade = Math.max(grade, Math.abs(y - py) / acc); px = x; pz = z; py = y; acc = 0; }
        }
      }
    } else grade = L ? Math.abs(B.y - A.y) / L : 0;
    Object.assign(e, { len: L, poly: new Polyline(pts), grade, rise: B.y - A.y });
  },

  // ---------- bridge heights ----------
  // OSM says where a bridge is, not how high it goes. A deck has to clear whatever it crosses (a river, a road,
  // the railway with its overhead wire), so it climbs from its abutments at a road gradient to that height, over a
  // rounded crest, and comes down again on the far side. Bridges that cross nothing still get a slight hog.
  CLEAR: { river: 6.0, creek: 3.6, rail: 7.4, tram: 7.2, road: 6.0, path: 3.8 },  // deck top above what lies below
  // on measured ground the abutments are real, and a deck is only lifted if it would break the legal minimum
  // clearance (rivers: the laser can't see under a deck, so the ground there is only bridged across)
  CLEAR_MEASURED: { river: 0, creek: 0, rail: 6.2, tram: 6.0, road: 5.0, path: 3.0 },
  obstacleIndex() {
    if (this._obst) return this._obst;
    const G = 30, grid = new Map(), m = this.map;
    const addLine = (f, kind, half) => {
      for (let i = 0; i + 3 < f.length; i += 2) {
        const sg = { ax: f[i] / 10, az: f[i + 1] / 10, bx: f[i + 2] / 10, bz: f[i + 3] / 10, kind, half }, seen = new Set();
        const n = Math.max(1, Math.ceil(Math.hypot(sg.bx - sg.ax, sg.bz - sg.az) / (G / 2)));
        for (let k = 0; k <= n; k++) {
          const key = Math.floor(lerp(sg.ax, sg.bx, k / n) / G) * 100000 + Math.floor(lerp(sg.az, sg.bz, k / n) / G);
          if (seen.has(key)) continue; seen.add(key);
          let l = grid.get(key); if (!l) grid.set(key, l = []);
          l.push(sg);
        }
      }
    };
    for (const [w, f] of m.waterLines || []) addLine(f, w >= 10 ? 'river' : 'creek', w / 2 + 1.5);
    for (const [fl, f] of m.rails || []) if (!(fl & 6)) addLine(f, 'rail', 3.5);        // (not one up on a bridge or in a tunnel)
    for (const [fl, f] of m.trams || []) if (!(fl & 6)) addLine(f, 'tram', 2.5);
    const polys = (m.water || []).map(([, ...rings]) => {
      const R = rings.map((f) => { const a = []; for (let i = 0; i < f.length; i += 2) a.push(f[i] / 10, f[i + 1] / 10); return a; });
      let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
      for (const r of R) for (let i = 0; i < r.length; i += 2) { x0 = Math.min(x0, r[i]); x1 = Math.max(x1, r[i]); z0 = Math.min(z0, r[i + 1]); z1 = Math.max(z1, r[i + 1]); }
      return { R, x0, z0, x1, z1 };
    });
    return (this._obst = { G, grid, polys });
  },
  // what a deck at (x, z), heading (dx, dz), has to clear there: the clearance in metres, or 0
  // out.base: how high what lies below actually is. Under a deck the laser saw nothing, so the elevation data there is
  // filled in between the abutments; a road or a railway below is taken at its own height outside the bridge instead.
  clearanceAt(x, z, dx, dz, skip, out) {
    const O = this.obstacleIndex(), C = Terrain.measured ? this.CLEAR_MEASURED : this.CLEAR;
    let need = 0, base = Infinity;
    const set = (c, b) => { if (c > need) { need = c; base = b; } else if (c === need) base = Math.min(base, b); };
    const across = (ex, ez) => { const L = Math.hypot(ex, ez) || 1; return Math.abs((ex * dx + ez * dz) / L) < 0.65; };   // crossing it, not running along under it
    for (const sg of O.grid.get(Math.floor(x / O.G) * 100000 + Math.floor(z / O.G)) || []) {
      if (C[sg.kind] < need || !C[sg.kind]) continue;
      const ex = sg.bx - sg.ax, ez = sg.bz - sg.az, L2 = ex * ex + ez * ez || 1e-9;
      const t = clamp(((x - sg.ax) * ex + (z - sg.az) * ez) / L2, 0, 1);
      if (Math.hypot(sg.ax + ex * t - x, sg.az + ez * t - z) <= sg.half && across(ex, ez))
        set(C[sg.kind], lerp(Terrain.height(sg.ax, sg.az), Terrain.height(sg.bx, sg.bz), t));
    }
    if (need < C.river && C.river) for (const P of O.polys) {
      if (x < P.x0 || x > P.x1 || z < P.z0 || z > P.z1) continue;
      let inside = false;
      for (const r of P.R) for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
        if ((r[i + 1] > z) !== (r[j + 1] > z) && x < (r[j] - r[i]) * (z - r[i + 1]) / (r[j + 1] - r[i + 1]) + r[i]) inside = !inside;
      }
      if (inside) { set(C.river, Infinity); break; }
    }
    if (need < C.road) {
      const ne = this.nearestEdge(x, z, 12, (e) => !e.bridge && !e.tunnel && !skip.has(e.id));
      if (ne && ne.d <= ne.e.width / 2 + 1) {
        const q = ne.e.poly.at(ne.s);
        if (across(q.dx, q.dz)) set(ne.e.cls === PED ? C.path : C.road, Math.min(q.y, lerp(ne.e.a.y, ne.e.b.y, ne.s / (ne.e.len || 1))));
      }
    }
    if (out) out.base = base;
    return need;
  },
  // heights along a deck: P are its points {x, z} (from one abutment to the other), yA and yB the heights there,
  // g the steepest gradient. Returns { S, Y }: distance and height every ~2 m.
  // (memo: an object kept for the same P, to work out what lies under it only once, while the ground stays as it is)
  // (steep: the steepest it may come down to its ends)
  deckProfile(P, yA, yB, g = 0.05, skip = new Set(), memo = null, steep = 0.12) {
    let m = memo && memo.S ? memo : null;
    if (!m) {
      const cum = [0];
      for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + Math.hypot(P[i].x - P[i - 1].x, P[i].z - P[i - 1].z));
      const L = cum[cum.length - 1], n = Math.max(1, Math.round(L / 2)), S = [], X = [], Z = [], D = [];
      for (let k = 0, i = 0; k <= n; k++) {
        const s = L * k / n;
        while (i < P.length - 2 && cum[i + 1] < s) i++;
        const a = P[i], b = P[i + 1], t = clamp((s - cum[i]) / ((cum[i + 1] - cum[i]) || 1), 0, 1), l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
        S.push(s); X.push(lerp(a.x, b.x, t)); Z.push(lerp(a.z, b.z, t)); D.push([(b.x - a.x) / l, (b.z - a.z) / l]);
      }
      // what it must clear (c), the ground, and how high what it clears is (where the elevation data already holds
      // the deck, it is no higher than that)
      const ground = [], C = [], base = [], info = {};
      if (L >= 12) S.forEach((s, k) => {
        ground.push(Terrain.height(X[k], Z[k]));
        C.push(s > 6 && s < L - 6 ? this.clearanceAt(X[k], Z[k], D[k][0], D[k][1], skip, info) : 0);
        base.push(info.base);
      });
      m = { L, S, ground, C, base };
      if (memo) Object.assign(memo, m);
    }
    const { L, S, ground, C, base } = m;
    const chord = (k) => lerp(yA, yB, S[k] / (L || 1));
    if (L < 12) return { S, Y: S.map((_, k) => chord(k)), needA: 0, needB: 0 };
    const req = S.map((s, k) => {
      let r = ground[k] + 0.4;                                 // never under the ground
      if (C[k]) r = Math.max(r, Math.min(ground[k], chord(k), Terrain.measured ? base[k] : Infinity) + C[k]);
      return r;
    });
    // how much higher each abutment would have to be to reach everything at gradient g
    let needA = 0, needB = 0;
    for (let j = 0; j < S.length; j++) { needA = Math.max(needA, req[j] - g * S[j] - yA); needB = Math.max(needB, req[j] - g * (L - S[j]) - yB); }
    // the chord with a slight hog, raised to every requirement with ramps at gradient g either side of it
    const down = Math.max(steep, 1.05 * Math.abs(yB - yA) / L);
    const hog = Terrain.measured ? 0 : Math.min(0.012 * L, 1.5);   // measured: straight between the real ends
    // (the ramps: at each point the highest of every requirement less g per metre away, forwards then back)
    const E = req.slice();
    for (let k = 1; k < S.length; k++) E[k] = Math.max(E[k], E[k - 1] - g * (S[k] - S[k - 1]));
    for (let k = S.length - 2; k >= 0; k--) E[k] = Math.max(E[k], E[k + 1] - g * (S[k + 1] - S[k]));
    const Y = S.map((s, k) => {
      const t = s / L, y = Math.max(chord(k) + hog * 4 * t * (1 - t), E[k]);
      // it must still come down to its ends: steeper ramps if it can't clear something at an ordinary gradient
      return Math.min(y, yA + down * s, yB + down * (L - s));
    });
    // round off the crest and the foot of the ramps (a vertical curve), keeping the ends where they are
    for (let pass = 0; pass < 3; pass++) {
      const src = Y.slice();
      for (let k = 1; k < Y.length - 1; k++) {
        const r = Math.min(5, k, Y.length - 1 - k);
        let a = 0;
        for (let j = k - r; j <= k + r; j++) a += src[j];
        Y[k] = a / (2 * r + 1);
      }
    }
    return { S, Y, needA, needB, req, C };
  },
  // the bridges as chains of bridge edges (joined where a node is bridge on both sides), each with its points from
  // one abutment to the other: { items: [{ e, fwd }], P, A, B, g, skip }
  bridgeChains() {
    const isB = (e) => e.bridge && !e.tunnel;
    const inner = (n) => n.adj.length === 2 && n.adj.every((j) => isB(j.e));
    const done = new Set();
    // chains of bridge edges through nodes that are bridge on both sides
    const chains = [];
    for (const e of this.edges) {
      if (!isB(e) || done.has(e.id)) continue;
      let start = e.a, items = [];
      // walk back to the start of the chain
      for (let cur = e, n = e.a, guard = 0; inner(n) && guard < 500; guard++) {
        const j = n.adj.find((q) => q.e !== cur);
        if (j.e === e) break;
        cur = j.e; n = j.to; start = n;
      }
      for (let n = start, guard = 0; guard < 500; guard++) {
        const j = n.adj.find((q) => isB(q.e) && !done.has(q.e.id) && (items.length === 0 ? true : inner(n)));
        if (!j || (items.length && !inner(n))) break;
        done.add(j.e.id); items.push({ e: j.e, fwd: j.fwd }); n = j.to;
        if (!inner(n)) break;
      }
      if (items.length) chains.push(items);
    }
    return chains.map((items) => {
      const P = [];
      for (const it of items) {
        const pts = it.fwd ? it.e.pts : [...it.e.pts].reverse();
        for (let i = P.length ? 1 : 0; i < pts.length; i++) P.push(pts[i]);
      }
      const first = items[0], last = items[items.length - 1];
      const A = first.fwd ? first.e.a : first.e.b, B = last.fwd ? last.e.b : last.e.a;
      return { items, P, A, B, ped: items.every((it) => it.e.cls === PED), g: items.every((it) => it.e.cls === PED) ? 0.08 : 0.05, steep: Math.min(...items.map((it) => this.STEEP[it.e.cls])), skip: new Set(items.map((it) => it.e.id)) };
    });
  },
  // the steepest a bridge of each class of street may be
  STEEP: [0.05, 0.06, 0.08, 0.08, 0.1, 0.12, 0.12, 0.12, 0.12, 0.08, 0.12, 0.08],
  // Before the streets are graded: where a bridge couldn't clear the road under it without being steeper than that, the
  // road up to it climbs earlier, on a bank (lift: how high the bridge's end is to be; the laser's ground often lacks a
  // newer road's bank), and what is still missing the road below goes down (sink: for a street, [s, half the length,
  // height] of each dip)
  planBridges() {
    const lift = this.lift = new Map(), sink = this.sink = new Map(), ROOM = 5.6;
    if (!Terrain.measured) return;
    // how far a street goes on from node n, come to along e, before it meets another or a bridge
    const alone = (n, e) => {
      let room = 0;
      for (let guard = 0; guard < 20 && room < 250 && n.adj.length === 2; guard++) {
        const j = n.adj.find((q) => q.e !== e);
        if (!j || j.e.bridge || j.e.tunnel) break;
        room += j.e.len; e = j.e; n = j.to;
      }
      return room;
    };
    // how high the road is at a bridge's end: the ground just there often drops away already, so a few metres back
    const bank = (N) => {
      let y = N.y;
      for (const j of N.adj) if (!j.e.bridge && !j.e.tunnel) for (const d of [3, 6, 10, 15]) { const q = j.e.poly.at(j.fwd ? Math.min(d, j.e.len) : Math.max(0, j.e.len - d)); y = Math.max(y, Terrain.height(q.x, q.z)); }
      return Math.min(y, N.y + 4);
    };
    for (const ch of this.bridgeChains()) {
      if (ch.ped) continue;
      const { P, A, B, skip, steep } = ch, ya = bank(A), yb = bank(B), r = this.deckProfile(P, ya, yb, steep, skip, null, steep);
      if (!r.req) continue;
      const L = r.S[r.S.length - 1], end = [A, B].map((N, k) => {
        const y = k ? yb : ya;
        let need = 0;
        r.S.forEach((s, j) => { const d = k ? L - s : s; if (r.C[j] && d <= L / 2) need = Math.max(need, r.req[j] - steep * d - y); });
        // (as far as the road up to it goes without meeting another)
        const h = Math.min(need, 7, alone(N, ch.items[k ? ch.items.length - 1 : 0].e) * this.GRADE[ch.items[0].e.cls] * 0.7);
        return [N, Math.max(y + h, lift.get(N.id) ?? -Infinity)];
      });
      // (not one end so much that the bridge itself gets too steep)
      const most = Math.max(Math.abs(ya - yb), steep * 0.8 * L);
      if (ya - yb > steep * L) end[0][1] = A.y; else if (yb - ya > steep * L) end[1][1] = B.y;      // (nor the higher one where it falls that much already)
      end[0][1] = Math.max(Math.min(ya, end[0][1]), Math.min(end[0][1], end[1][1] + most)); end[1][1] = Math.max(Math.min(yb, end[1][1]), Math.min(end[1][1], end[0][1] + most));
      // (only where it would be too low as the ground is)
      const plain = this.deckProfile(P, A.y, B.y, Math.min(ch.g, steep), skip, null, steep);
      if (plain.Y.some((y, k) => plain.C[k] && y < plain.req[k] - 0.5)) for (const [N, y] of end) if (y > N.y + 0.3) lift.set(N.id, y);
      const { S, Y } = this.deckProfile(P, end[0][1], end[1][1], Math.min(ch.g, steep), skip, null, steep), deck = new Polyline(P), half = Math.max(...ch.items.map((it) => it.e.width)) / 2 + 2.5;
      const low = new Map();
      S.forEach((s, k) => {
        const q = deck.at(s), ne = this.nearestEdge(q.x, q.z, 2.5, (e) => !e.bridge && !e.tunnel && !skip.has(e.id) && e.cls !== PED && ![e.a, e.b].some((n) => n === A || n === B));
        if (!ne) return;
        const c = ne.e.poly.at(ne.s);
        if (Math.abs(c.dx * q.dx + c.dz * q.dz) > 0.92) return;              // (beside it, joining it)
        const y = Y[k] - ROOM, now = lerp(ne.e.a.y, ne.e.b.y, ne.s / (ne.e.len || 1)), was = low.get(ne.e);
        if (y >= now - 0.2 || (was && y >= was[2])) return;
        // (no deeper than it can climb out of again on either side)
        const e = ne.e, h = half / Math.max(0.4, Math.abs(c.dx * q.dz - c.dz * q.dx)), room = Math.min(ne.s + alone(e.a, e), e.len - ne.s + alone(e.b, e)) - h;
        low.set(e, [ne.s, h, Math.max(y, now - Math.min(5, Math.max(0, room) * Math.min(0.12, this.GRADE[e.cls]) * 0.75))]);
      });
      for (const [e, d] of low) { if (!sink.has(e.id)) sink.set(e.id, []); sink.get(e.id).push(d); }
    }
    // (several dips in one street, under bridges side by side: one even slope through them, not a row of waves)
    for (const [id, D] of sink) {
      const g = this.GRADE[this.edges[id].cls] * 0.5, Y = D.map(([s, h]) => Math.min(...D.map(([t, k, y]) => y + g * Math.max(0, Math.abs(s - t) - h - k))));
      D.forEach((d, i) => { d[2] = Y[i]; });
    }
  },
  // ---------- grading: smooth streets, cut into the ground ----------
  // The ground model is lumpy (laser points, or a 10 m grid), and a street laid on it rises and falls with every
  // lump. Real streets are graded: an even climb, level across, the ground cut away or built up beside them. So
  // each road (a run of streets straight on through junctions) gets a smooth height profile of its own, the most
  // important first: a side street meets a main road at the main road's height, not the other way round. Then
  // the ground under each street is made its height, and sloped off beside it to meet the ground around.
  IMPORTANCE: [0, 1, 2, 2, 3, 3, 4, 5, 7, 4, 6, 5],             // by class: lower first
  // the steepest grade each class of street is built to (motorway .. tramway)
  GRADE: [0.055, 0.07, 0.08, 0.1, 0.12, 0.2, 0.24, 0.24, 0.35, 0.12, 0.25, 0.08],
  SMOOTH: [60, 50, 40, 40, 32, 50, 46, 36, 14, 28, 14, 30],      // metres: a bump about this long is smoothed out
  grade() {
    const T = Terrain, imp = (e) => this.IMPORTANCE[e.cls], H = 2;
    const fixedY = new Map(), done = new Set();
    // ---- 1. roads: from each most important street not yet in one, straight on both ways through junctions
    // along streets about as important
    const away = (e, fwd, d = 10) => {              // the way along e leaving its start (fwd) or end node
      const q = e.poly.at(fwd ? Math.min(d, e.len) : Math.max(0, e.len - d)), n = fwd ? e.a : e.b;
      const l = Math.hypot(q.x - n.x, q.z - n.z) || 1;
      return [(q.x - n.x) / l, (q.z - n.z) / l];
    };
    const extend = (items, atEnd) => {
      for (let guard = 0; guard < 2000; guard++) {
        const it = atEnd ? items[items.length - 1] : items[0];
        // leaving node n, heading u
        const n = atEnd ? (it.fwd ? it.e.b : it.e.a) : (it.fwd ? it.e.a : it.e.b);
        const back = atEnd ? away(it.e, !it.fwd) : away(it.e, it.fwd), u = [-back[0], -back[1]];
        // (off the end of a bridge or tunnel on into whatever street goes on from it, however important: the
        // deck has no ground of its own, and its end would otherwise hang wherever the deck happened to point)
        const air = it.e.bridge || it.e.tunnel;
        let best = null, bc = air ? 0.3 : 0.72;
        for (const j of n.adj) {
          const di = Math.abs(imp(j.e) - imp(items[0].e));
          if (done.has(j.e.id) || (di > 1 && !air)) continue;
          const v = away(j.e, j.fwd), c = u[0] * v[0] + u[1] * v[1] + (di === 0 ? 0.05 : 0) - (di > 1 ? 0.1 * (di - 1) : 0);
          if (c > bc) { bc = c; best = j; }
        }
        if (!best) return;
        done.add(best.e.id);
        if (atEnd) items.push({ e: best.e, fwd: best.fwd }); else items.unshift({ e: best.e, fwd: !best.fwd });
      }
    };
    // a bridge across a valley: the measured ground has neither it nor its abutments, so it can end partway down the
    // sides (Bern's Monbijoubrücke), and would run low across the valley with its approaches cut deep into the hills.
    // Where the ground climbs well above both ends just behind them, both are held up there
    for (const ch of this.bridgeChains()) {
      if (ch.items.reduce((a, it) => a + it.e.len, 0) <= 100) continue;
      const tops = [ch.A, ch.B].map((n) => {
        const j = n.adj.find((x) => x.e.bridge);
        if (!j || !n.adj.some((x) => !x.e.bridge && !x.e.tunnel)) return null;
        const [vx, vz] = away(j.e, j.fwd, 15);
        let top = -Infinity;
        for (let s = 0; s <= 130; s += 10) top = Math.max(top, T.coarse(n.x - vx * s, n.z - vz * s));
        return top - T.coarse(n.x, n.z) > 10 ? top : null;
      });
      if (tops.every((t) => t !== null)) for (const n of [ch.A, ch.B]) fixedY.set(n.id, Math.min(...tops));
    }
    const roads = [];
    for (const e of [...this.edges].sort((a, b) => imp(a) - imp(b) || b.len - a.len)) {
      if (done.has(e.id)) continue;
      done.add(e.id);
      const items = [{ e, fwd: true }];
      extend(items, true); extend(items, false);
      roads.push(items);
    }
    // ---- 2. each road's profile: the ground every ~2 m (the middle of three readings across, so a kerb or a
    // ditch doesn't count), smoothed; held at junctions already settled by a more important road. Bridges and
    // tunnels don't count the ground (the deck is shaped later; their ends are on the profile)
    const solve = (w, g, lam) => this.smoothSolve(w, g, lam);
    const profAt = (e, s) => {
      const m = e.prof.length - 1, f = clamp(s / (e.len || 1), 0, 1) * m, k = Math.min(m - 1, Math.floor(f));
      return m ? lerp(e.prof[k], e.prof[k + 1], f - k) : e.prof[0];
    };
    // (level a little way past the street's edge too: the ground's 2.5 m triangles can't rise up through it)
    const VERGE = 1.5, strip = (e) => e.width / 2 + (e.cls >= 2 && e.cls <= 7 ? 2.2 : 1) + VERGE;
    // e's nearest point to (x, z): [distance, way along]
    const onto = (e, x, z) => {
      const P = e.pts;
      let bd = Infinity, bs = 0, acc = 0;
      for (let i = 1; i < P.length; i++) {
        const a = P[i - 1], b = P[i], ex = b.x - a.x, ez = b.z - a.z, l2 = ex * ex + ez * ez, l = Math.sqrt(l2);
        const t = l2 ? clamp(((x - a.x) * ex + (z - a.z) * ez) / l2, 0, 1) : 0, d = Math.hypot(a.x + ex * t - x, a.z + ez * t - z);
        if (d < bd) { bd = d; bs = acc + t * l; }
        acc += l;
      }
      return [bd, acc ? bs * e.len / acc : 0];
    };
    // whether another street than e and o (or o's next piece on the ground) lies over (x, z), or a deck comes down there
    const third = (e, o, x, z) => {
      const on = (f) => !f.bridge && [o.a, o.b].some((n) => n.adj.length === 2 && (f.a === n || f.b === n));
      const r = this.nearestEdge(x, z, 14, (f) => f !== e && f !== o && !on(f));
      return !!r && r.d < r.e.width / 2 + 3;
    };
    // (e.held: how far from its a and b ends a street lies on the strip of another settled before it, at a junction:
    // there it is level with that street's surface, and laid on the ground, which is that street's)
    for (const e of this.edges) e.held = [0, 0];
    for (const items of roads) {
      const w = [], g = [], at = [], also = new Map(), G = [], ds = [];   // G: the steepest it may be; ds: the way from the sample before   // at: [item, k, m] of each sample; also: the joints, as the next street's k = 0
      items.forEach((it, ii) => {
        const e = it.e, m = Math.max(1, Math.ceil(e.len / H)), across = e.width * 0.3, air = e.bridge || e.tunnel;
        if (ii) also.set(w.length - 1, [it, 0, m]);
        for (let k = ii ? 1 : 0; k <= m; k++) {
          const s = (it.fwd ? k : m - k) * e.len / m, q = e.poly.at(s);
          let y = T.height(q.x, q.z);
          if (!air) {
            const y1 = T.height(q.x - q.dz * across, q.z + q.dx * across), y2 = T.height(q.x + q.dz * across, q.z - q.dx * across);
            y = Math.max(Math.min(y, y1), Math.min(Math.max(y, y1), y2));
          }
          w.push(air ? 0 : 1); g.push(y); at.push([it, k, m]); G.push(this.GRADE[e.cls]); ds.push(k ? e.len / m : 0);
        }
      });
      // the ground just off a bridge's end sags where the laser sees past the abutment: count it less
      for (let i = 0; i < w.length; i++) if (w[i] === 0) for (let k = Math.max(0, i - 4); k <= Math.min(w.length - 1, i + 4); k++) if (w[k]) w[k] = 0.05;
      // settled junctions hold
      const nodeAt = (i) => {
        const [it, k, m] = at[i];
        return k === 0 ? (it.fwd ? it.e.a : it.e.b) : k === m ? (it.fwd ? it.e.b : it.e.a) : null;
      };
      // (on the way up to a bridge, and down under one: see planBridges)
      at.forEach(([it, k, m], i) => {
        const n = nodeAt(i), e = it.e;
        if (n && this.lift.has(n.id)) { w[i] = 1e6; g[i] = Math.max(g[i], this.lift.get(n.id)); }
        const s = (it.fwd ? k : m - k) * e.len / m;
        for (const [c, half, y] of this.sink.get(e.id) || []) if (Math.abs(s - c) < half && !(n && fixedY.has(n.id))) { w[i] = 1e6; g[i] = Math.min(g[i], y); }
      });
      for (let i = 0; i < w.length; i++) { const n = nodeAt(i); if (n && fixedY.has(n.id)) { w[i] = 1e6; g[i] = fixedY.get(n.id); } }
      // ... and so does the stretch of the road that lies on the strip of a street settled there: a side street runs
      // onto the main road level with its surface (which is level across), and starts its own climb at the main
      // road's edge, not in its middle (else it stands up off the junction in a step, or dips into the main road)
      const w0 = w.slice(), g0 = g.slice();
      for (let i = 0; i < w.length; i++) {
        const n = nodeAt(i);
        if (!n || !fixedY.has(n.id)) continue;
        for (const j of n.adj) {
          const o = j.e;
          if (!o.prof || o.bridge || o.tunnel || o.cls === TRAMWAY) continue;
          const reach = strip(o);
          for (const dir of [-1, 1]) for (let k = i + dir; k >= 0 && k < w.length && !nodeAt(k); k += dir) {
            const [it, kk, m] = at[k], e = it.e;
            if (e.bridge || e.tunnel) break;
            const s = (it.fwd ? kk : m - kk) * e.len / m, q = e.poly.at(s), [d, so] = onto(o, q.x, q.z);
            if (d > reach) break;
            if (w[k] < 1e6) { w[k] = 1e6; g[k] = profAt(o, so); }
            if (n === e.a) e.held[0] = Math.max(e.held[0], s); else e.held[1] = Math.max(e.held[1], e.len - s);
          }
        }
      }
      // held level with one street and a little further on with another at a different height, it would jump from one to
      // the other in a step: let go of it between them (not at the junctions), as far as its steepest grade needs
      const way = [0]; for (let i = 1; i < w.length; i++) way.push(way[i - 1] + ds[i]);
      const letGo = () => {
        const kept = [];                                 // the held samples so far, each within reach of the one before
        for (let i = 0; i < w.length; i++) {
          if (w[i] < 1e6) continue;
          while (kept.length) {
            const p = kept[kept.length - 1];
            if (Math.abs(g[i] - g[p]) <= Math.max(G[i], G[p]) * (way[i] - way[p]) + 0.02) break;
            if (!nodeAt(i)) { w[i] = w0[i]; g[i] = g0[i]; break; }
            if (nodeAt(p)) break;                        // (two junctions too close for it: as it is)
            w[p] = w0[p]; g[p] = g0[p]; kept.pop();
          }
          if (w[i] >= 1e6) kept.push(i);
        }
      };
      letGo();
      const L = this.SMOOTH[items[0].e.cls], lam = Math.pow(L / (2 * Math.PI * H), 4);
      let Y = solve(w, g, lam);
      // a road that ends at a junction where streets not yet settled carry on (the stem of a T, more important than
      // the street it meets) lies level over the strip those streets will have, at the height it has there: else it
      // climbs from the middle of the junction, and the street across it can't be level across
      let flat = false;
      for (const [i, dir] of [[0, 1], [w.length - 1, -1]]) {
        const n = nodeAt(i), e = at[i][0].e;
        if (!n || fixedY.has(n.id) || e.bridge || e.tunnel) continue;
        const u = away(e, n === e.a);
        let D = 0, others = 0;
        for (const j of n.adj) {
          if (j.e === e || j.e.bridge || j.e.tunnel || j.e.cls === TRAMWAY || items.some((x) => x.e === j.e)) continue;
          others++;
          const v = away(j.e, j.fwd), c = u[0] * v[0] + u[1] * v[1];
          if (Math.abs(c) < 0.8) D = Math.max(D, strip(j.e) / Math.sqrt(1 - c * c));
        }
        if (others < 2 || !D) continue;
        D = Math.min(D, 18, e.len * 0.4);
        for (let k = i, acc = 0; k >= 0 && k < w.length && acc <= D; acc += ds[dir > 0 ? k + 1 : k] || 0, k += dir) {
          if (w[k] < 1e6) { w[k] = 1e6; g[k] = Y[i]; flat = true; }
        }
        e.held[n === e.a ? 0 : 1] = D;
      }
      if (flat) { letGo(); Y = solve(w, g, lam); }
      // readings well off the smooth line (a bump the laser saw: a lorry, a hedge, a heap) count less and less
      for (let pass = 0; pass < 3; pass++) Y = solve(w.map((x, i) => (x >= 1e6 ? x : x / (1 + ((g[i] - Y[i]) / 1.5) ** 2))), g, lam);
      // no steeper than such a street is built: where it is, an even ramp instead, halfway between cutting into the
      // crest and filling up the dip (the lowest it may be is under every reading by the steepest grade from there,
      // the highest over every one; the middle of the two keeps to that grade) ...
      const n = Y.length, Up = Float64Array.from(Y), Lo = Float64Array.from(Y), Z = new Float64Array(n);
      const step = (i) => Math.max(G[i], G[i - 1]) * ds[i];
      for (let i = 1; i < n; i++) { Up[i] = Math.min(Up[i], Up[i - 1] + step(i)); Lo[i] = Math.max(Lo[i], Lo[i - 1] - step(i)); }
      for (let i = n - 2; i >= 0; i--) { Up[i] = Math.min(Up[i], Up[i + 1] + step(i + 1)); Lo[i] = Math.max(Lo[i], Lo[i + 1] - step(i + 1)); }
      for (let i = 0; i < n; i++) Z[i] = (Up[i] + Lo[i]) / 2;
      // ... and within that grade of the junctions already settled, which stay where they are
      if (w.some((x) => x >= 1e6)) {
        const A = new Float64Array(n).fill(Infinity), B = new Float64Array(n).fill(-Infinity);
        for (let i = 0; i < n; i++) if (w[i] >= 1e6) { A[i] = B[i] = g[i]; }
        for (let i = 1; i < n; i++) { A[i] = Math.min(A[i], A[i - 1] + step(i)); B[i] = Math.max(B[i], B[i - 1] - step(i)); }
        for (let i = n - 2; i >= 0; i--) { A[i] = Math.min(A[i], A[i + 1] + step(i + 1)); B[i] = Math.max(B[i], B[i + 1] - step(i + 1)); }
        for (let i = 0; i < n; i++) Z[i] = B[i] > A[i] ? (A[i] + B[i]) / 2 : clamp(Z[i], B[i], A[i]);
      }
      // (rounded where the ramps meet the rest)
      Y = solve(w.map((x) => (x >= 1e6 ? x : 1)), Array.from(Z, (z, i) => (w[i] >= 1e6 ? g[i] : z)), Math.pow(L * 0.5 / (2 * Math.PI * H), 4));
      // each street's profile, from its a end to its b end
      for (let i = 0; i < Y.length; i++) for (const [it, k, m] of also.has(i) ? [at[i], also.get(i)] : [at[i]]) {
        const e = it.e;
        if (!e.prof) e.prof = new Float32Array(m + 1);
        e.prof[it.fwd ? k : m - k] = Y[i];
        const n = nodeAt(i);
        if (n && !fixedY.has(n.id)) fixedY.set(n.id, Y[i]);
      }
    }
    for (const n of this.nodes) if (fixedY.has(n.id)) n.y = fixedY.get(n.id);
    // ---- 3. the ground: under a street (and its pavements) its height, level across; beside it eased back into
    // the ground around (never beyond either: no pits, no ridges). Streets in order of importance: a street's own
    // strip is never changed again by a less important one. Not past the end of a street onto a bridge or into a
    // tunnel
    const F = T.F, fc = T.cell / F, cw = T.nx - 1, claim = new FineStore(T.fnx, T.fnz, F);
    const groundAt = (fi, fj) => { const h = T.fine.getXY(fi, fj); return h !== undefined ? h : T.coarse(fi * fc, fj * fc); };
    // scratch: for the street at hand, each ground point's distance² from it and the way along it to there, in a
    // grid over the street's box (reused; only what was touched is cleared)
    let SW = 0, SH = 0, SD = new Float32Array(0), SS = new Float32Array(0), SC = new Uint8Array(0), touched = new Int32Array(1 << 16), nt = 0;
    // (the cells round a fine point refined: one, or on a cell's side two, at a corner four)
    const refineCell = (i, j) => { if (i >= 0 && j >= 0 && i < cw && j < T.nz - 1 && !T.R[j * cw + i]) T.refine([j * cw + i]); };
    const refineAround = (fi, fj) => {
      const i = Math.floor(fi / F), j = Math.floor(fj / F), ei = fi % F === 0, ej = fj % F === 0;
      refineCell(i, j);
      if (ei) refineCell(i - 1, j);
      if (ej) refineCell(i, j - 1);
      if (ei && ej) refineCell(i - 1, j - 1);
    };
    // the streets beside a bridge don't raise the ground under its deck above the deck's underside: ceil holds
    // that height for the ground points under each deck (the ground that's there already stays: small bridges over
    // a brook are often hardly above it)
    const ceil = new FineStore(T.fnx, T.fnz, F);
    for (const e of this.edges) {
      if (!e.bridge || e.tunnel) continue;
      const half = e.width / 2 + (e.cls >= 2 && e.cls <= 7 ? 2.2 : 1) + 0.5, ya = e.a.y, yb = e.b.y;
      let s0 = 0;
      for (let i = 0; i < e.pts.length - 1; i++) {
        const a = e.pts[i], b = e.pts[i + 1], l = Math.hypot(b.x - a.x, b.z - a.z);
        if (l < 1e-6) continue;
        const i0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - half) / fc)), i1 = Math.min(T.fnx - 1, Math.ceil((Math.max(a.x, b.x) + half) / fc));
        const j0 = Math.max(0, Math.floor((Math.min(a.z, b.z) - half) / fc)), j1 = Math.min(T.fnz - 1, Math.ceil((Math.max(a.z, b.z) + half) / fc));
        for (let fj = j0; fj <= j1; fj++) for (let fi = i0; fi <= i1; fi++) {
          const x = fi * fc, z = fj * fc, t = ((x - a.x) * (b.x - a.x) + (z - a.z) * (b.z - a.z)) / (l * l);
          const s = s0 + t * l;
          if (t < 0 || t > 1 || s < 1.5 || s > e.len - 1.5) continue;       // (not out past its ends)
          if (Math.hypot(a.x + (b.x - a.x) * t - x, a.z + (b.z - a.z) * t - z) > half) continue;
          const id = fj * T.fnx + fi, y = lerp(ya, yb, s / (e.len || 1)) - 1.1, o = ceil.get(id);
          if (o === undefined || y < o) ceil.set(id, y);
        }
        s0 += l;
      }
    }
    let moved = 0;
    // how far out along street o from its end node n the junction's surface reaches (as buildRoads trims the streets
    // there: past their kerbs and the curves of the corners), where the junction lies on the ground; 0 where there's
    // none (a street's two pieces joined end to end, a dead end, a junction up on a deck). The junction surface is laid
    // on the ground, so nothing may dig the ground out from under it
    const reachMemo = new Map();
    const junctionReach = (o, n) => {
      const key = o.id * 2 + (n === o.a ? 0 : 1);
      if (reachMemo.has(key)) return reachMemo.get(key);
      const arms = n.adj.filter((j) => !j.e.tunnel && j.e.cls !== TRAMWAY);
      let t = 0;
      if (arms.length >= 3 && !arms.some((j) => j.e.bridge)) {
        const u = away(o, n === o.a);
        for (const j of arms) {
          if (j.e === o) continue;
          const v = away(j.e, j.fwd), co = clamp(u[0] * v[0] + u[1] * v[1], -1, 1), sn = Math.sqrt(1 - co * co);
          const R = o.cls === PED || j.e.cls === PED ? 0 : Math.min(CORNER_R[o.cls], CORNER_R[j.e.cls]);
          t = Math.max(t, sn < 0.25 ? (o.width + j.e.width) / 2 : (j.e.width / 2 + R + (o.width / 2 + R) * Math.max(0, co)) / sn);
        }
        t = Math.min(t + 1, Math.max(o.len * 0.45, 1), 30);
      }
      reachMemo.set(key, t);
      return t;
    };
    // (in the order the profiles were settled: a junction's ground is the street's whose profile was settled first,
    // the one the others there were held to)
    const rank = new Map();
    roads.forEach((items, r) => items.forEach((it) => rank.set(it.e.id, r)));
    const order = this.edges.filter((e) => !e.bridge && !e.tunnel && e.prof).sort((a, b) => rank.get(a.id) - rank.get(b.id));
    for (const e of order) {
      const hw = e.width / 2 + (e.cls >= 2 && e.cls <= 7 ? 2.2 : 1), side = e.cls <= 3 ? 10 : e.cls <= 6 ? 7 : 4, R = hw + VERGE + side;
      const capA = !e.a.adj.some((j) => j.e.bridge || j.e.tunnel), capB = !e.b.adj.some((j) => j.e.bridge || j.e.tunnel);
      // (where it goes on over a deck: no round end, but a pad 3 m in under the deck's start, level with it, as an
      // abutment, so that a junction just short of a deck lies on level ground and doesn't sag into the dip beyond)
      const padA = !capA && !e.a.adj.some((j) => j.e.tunnel) ? 3 : 0, padB = !capB && !e.b.adj.some((j) => j.e.tunnel) ? 3 : 0;
      let bx0 = Infinity, bz0 = Infinity, bx1 = -Infinity, bz1 = -Infinity;
      for (const p of e.pts) { bx0 = Math.min(bx0, p.x); bx1 = Math.max(bx1, p.x); bz0 = Math.min(bz0, p.z); bz1 = Math.max(bz1, p.z); }
      const gi0 = Math.max(0, Math.floor((bx0 - R) / fc)), gj0 = Math.max(0, Math.floor((bz0 - R) / fc));
      SW = Math.min(T.fnx - 1, Math.ceil((bx1 + R) / fc)) - gi0 + 1; SH = Math.min(T.fnz - 1, Math.ceil((bz1 + R) / fc)) - gj0 + 1;
      if (SD.length < SW * SH) { SD = new Float32Array(SW * SH * 2).fill(Infinity); SS = new Float32Array(SW * SH * 2); SC = new Uint8Array(SW * SH * 2); }
      nt = 0;
      // the other streets at each end, their first stretch out from it: a street's round end (past its end, where it
      // stops, bends or meets others) is levelled only where none of their strips will lie, so it never flattens the
      // start of the street that goes on from there, climbing (their strips are theirs, see below)
      const near = [e.a, e.b].map((n) => {
        const out = [];
        for (const j of n.adj) {
          const o = j.e;
          if (o === e || o.bridge || o.tunnel || !o.prof) continue;
          const P = j.fwd ? o.pts : [...o.pts].reverse(), seg = [];
          for (let i = 1, acc = 0; i < P.length && acc < R + 15; i++) { seg.push(P[i - 1], P[i]); acc += Math.hypot(P[i].x - P[i - 1].x, P[i].z - P[i - 1].z); }
          out.push({ seg, reach: strip(o) });
        }
        return out;
      });
      const onOther = (list, x, z) => list.some(({ seg, reach }) => {
        for (let i = 0; i < seg.length; i += 2) {
          const a = seg[i], b = seg[i + 1], ex = b.x - a.x, ez = b.z - a.z, l2 = ex * ex + ez * ez || 1e-9, t = ((x - a.x) * ex + (z - a.z) * ez) / l2;
          if (i === 0 && t < 0) continue;                  // (behind its end: its round end, not its strip)
          const c = clamp(t, 0, 1);
          if (Math.hypot(a.x + ex * c - x, a.z + ez * c - z) <= reach) return true;
        }
        return false;
      });
      let s0 = 0;
      for (let i = 0; i < e.pts.length - 1; i++) {
        const a = e.pts[i], b = e.pts[i + 1], l = Math.hypot(b.x - a.x, b.z - a.z);
        if (l < 1e-6) continue;
        // (a long segment a piece at a time, so as not to scan the whole box round it)
        for (let p = 0, np = Math.ceil(l / 10); p < np; p++) {
        const pa = { x: lerp(a.x, b.x, p / np), z: lerp(a.z, b.z, p / np) }, pb = { x: lerp(a.x, b.x, (p + 1) / np), z: lerp(a.z, b.z, (p + 1) / np) };
        const j0 = Math.max(0, Math.floor((Math.min(pa.z, pb.z) - R) / fc)), j1 = Math.min(T.fnz - 1, Math.ceil((Math.max(pa.z, pb.z) + R) / fc));
        const ux = (b.x - a.x) / l, uz = (b.z - a.z) / l, pl = l / np;
        for (let fj = j0; fj <= j1; fj++) {
          // the row's stretch inside the band round this piece: within R of its line, and of its length
          const z = fj * fc;
          let x0 = Math.min(pa.x, pb.x) - R, x1 = Math.max(pa.x, pb.x) + R;
          if (Math.abs(uz) > 1e-3) { const c = pa.x + (z - pa.z) * ux / uz, h = R / Math.abs(uz); x0 = Math.max(x0, c - h); x1 = Math.min(x1, c + h); }
          if (Math.abs(ux) > 1e-3) { const u0 = pa.x - ((z - pa.z) * uz) / ux, e0 = u0 - R / ux, e1 = u0 + (pl + R) / ux; x0 = Math.max(x0, Math.min(e0, e1)); x1 = Math.min(x1, Math.max(e0, e1)); }
          const i0 = Math.max(0, Math.floor(x0 / fc)), i1 = Math.min(T.fnx - 1, Math.ceil(x1 / fc));
          for (let fi = i0; fi <= i1; fi++) {
          const x = fi * fc, tr = ((x - a.x) * (b.x - a.x) + (z - a.z) * (b.z - a.z)) / (l * l);
          let pad = 0;
          if (tr < 0 && i === 0 && !capA) { if (-tr * l > padA) continue; pad = 2; }
          if (tr > 1 && i === e.pts.length - 2 && !capB) { if ((tr - 1) * l > padB) continue; pad = 2; }
          const t = tr < 0 ? 0 : tr > 1 ? 1 : tr, ex = a.x + (b.x - a.x) * t - x, ez = a.z + (b.z - a.z) * t - z, d2 = ex * ex + ez * ez;
          if (d2 > R * R) continue;
          const k = (fj - gj0) * SW + (fi - gi0);
          if (SD[k] === Infinity) { if (nt === touched.length) { const g = new Int32Array(nt * 2); g.set(touched); touched = g; } touched[nt++] = k; }
          if (d2 < SD[k]) { SD[k] = d2; SS[k] = s0 + t * l; SC[k] = (tr < 0 && i === 0 ? 1 : tr > 1 && i === e.pts.length - 2 ? 2 : 0) + pad; }
          }
        }
        }
        s0 += l;
      }
      const sc = e.len / (s0 || 1), mine = e.id + 1;          // (the claim: which street's strip it is)
      for (let q = 0; q < nt; q++) {
        const k = touched[q], d = Math.sqrt(SD[k]), s = SS[k];
        let cap = SC[k];
        SD[k] = Infinity; SC[k] = 0;
        const fi = gi0 + k % SW, fj = gj0 + ((k / SW) | 0);
        if (cap > 2) { if (d > hw + VERGE) continue; cap -= 2; }       // (a pad under a deck: its strip only)
        if (cap && onOther(near[cap - 1], fi * fc, fj * fc)) continue;
        const y = profAt(e, s * sc), cur = groundAt(fi, fj);
        if (claim.getXY(fi, fj) !== undefined) {           // a street's strip settled already
          // ... but two strips overlapping at different levels (a ramp climbing beside the road it left, a tramway on
          // its own strip below the street): the lower street's level there, so no ground rises onto it; the higher
          // one's edge gets a wall down (buildRoads). And a little further, in under the higher one's edge (the outer
          // 2.5 m of its carriageway, its verge or pavement), so that the drop lies under the higher street, hidden,
          // and not in 2.5 m triangles standing up in front of its wall (not where a tram track lies in its surface,
          // on the ground). Not where the street runs onto the other at a junction: the junction's ground is that one's
          // (and never from past its ends: its round end, or its pad in under a deck)
          const sl = s * sc, o = !cap && y < cur - 0.5 && d <= hw + VERGE + 6.5 ? this.edges[claim.getXY(fi, fj) - 1] : null;
          if (o && !(sl <= e.held[0] + 2 && (o.a === e.a || o.b === e.a)) && !(sl >= e.len - e.held[1] - 2 && (o.a === e.b || o.b === e.b))) {
            // (under the higher one's junction, whose surface lies on the ground: only the lower one's own carriageway
            // digs, never its pavement or verge, nor the reach in under the higher one's edge)
            const [od, os] = onto(o, fi * fc, fj * fc);
            const dig = os < junctionReach(o, o.a) || os > o.len - junctionReach(o, o.b) ? d <= e.width / 2 + 0.5
              : d <= hw + VERGE || (!o.track0 && !o.tramOnly && od > o.width / 2 - 2.5 && (d <= hw + VERGE + 3.5 || !third(e, o, fi * fc, fj * fc)));
            if (dig) { refineAround(fi, fj); T.fine.setXY(fi, fj, y); moved++; }
          }
          continue;
        }
        let to = cur;
        if (d <= hw + VERGE) { to = y; claim.setXY(fi, fj, mine); }
        else { const t = (d - hw - VERGE) / side; to = y + (cur - y) * t * t * (3 - 2 * t); }
        const c = ceil.getXY(fi, fj);
        if (c !== undefined && to > c && d > hw + VERGE) to = Math.max(c, Math.min(to, cur));   // (a street's own strip goes where it goes)
        if (Math.abs(to - cur) < 0.06) continue;           // (laser crumbs of a few cm: leave them)
        refineAround(fi, fj);
        T.fine.setXY(fi, fj, to); moved++;
      }
    }
    T.fixBorders();
    this.graded = true;
    this._claim = claim;                 // (for cutUnderDecks, once the decks have their heights)
    // ---- 4. the streets on their profiles: a point every ~4 m (the ground under them is the profile now)
    for (const e of this.edges) {
      if (!e.bridge && !e.tunnel) {
        const out = [];
        for (let i = 0; i < e.pts.length - 1; i++) {
          const a = e.pts[i], b = e.pts[i + 1], m = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 4));
          for (let k = 0; k < m; k++) out.push({ x: lerp(a.x, b.x, k / m), z: lerp(a.z, b.z, k / m) });
        }
        out.push({ x: e.pts[e.pts.length - 1].x, z: e.pts[e.pts.length - 1].z });
        e.pts = out;
      }
      this.edgeHeights(e);
    }
    return moved;
  },
  // the smoothest profile through readings g (weights w): least squares with a penalty lam on bending
  smoothSolve(w, g, lam) {
    const n = w.length, d0 = new Float64Array(n), d1 = new Float64Array(n), d2 = new Float64Array(n), b = new Float64Array(n);
    for (let i = 0; i < n; i++) { d0[i] = w[i] + 1e-6; b[i] = (w[i] + 1e-6) * g[i]; }
    const c = [1, -2, 1];
    for (let k = 1; k < n - 1; k++) for (let a = 0; a < 3; a++) for (let q = a; q < 3; q++) {
      const i = k - 1 + a, v = lam * c[a] * c[q];
      if (q === a) d0[i] += v; else if (q - a === 1) d1[i] += v; else d2[i] += v;
    }
    // the banded system, by LDLᵀ
    const D = new Float64Array(n), l1 = new Float64Array(n), l2 = new Float64Array(n), y = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      if (i >= 2) l2[i] = d2[i - 2] / D[i - 2];
      if (i >= 1) l1[i] = (d1[i - 1] - (i >= 2 ? l2[i] * D[i - 2] * l1[i - 1] : 0)) / D[i - 1];
      D[i] = d0[i] - (i >= 1 ? l1[i] * l1[i] * D[i - 1] : 0) - (i >= 2 ? l2[i] * l2[i] * D[i - 2] : 0);
      y[i] = b[i] - (i >= 1 ? l1[i] * y[i - 1] : 0) - (i >= 2 ? l2[i] * y[i - 2] : 0);
    }
    for (let i = 0; i < n; i++) y[i] /= D[i];
    for (let i = n - 1; i >= 0; i--) y[i] -= (i + 1 < n ? l1[i + 1] * y[i + 1] : 0) + (i + 2 < n ? l2[i + 2] * y[i + 2] : 0);
    return y;
  },
  // ---------- railways graded ----------
  // A railway is laid smooth: no steeper than 3.5 % (a siding 5 %), its bumps ironed out over a hundred metres and
  // more, and the ground cut or filled to it: level under the bed, eased back into the slope either side. Where a
  // piece of track meets another the two are at one height; at a level crossing the track is at the street's. The
  // ground of a street stays as the street has it. Tracks on bridges and in tunnels aren't graded (their ends are).
  RAIL_BED: 2.4,                   // metres either side of the track: the level bed
  RAIL_SIDE: 6,                    // and beyond it, the slope back to the ground around
  // tram: the same for the real tram tracks (this.trams), which climb as steeply as streets do
  gradeRails(tram = false) {
    const T = Terrain, F = T.F, fc = T.cell / F, cw = T.nx - 1, H = 2;
    const src = tram ? this.trams.map((t) => [(t.siding ? 1 : 0) | (t.tunnel ? 2 : 0) | (t.bridge ? 4 : 0), t.pts.flatMap((p) => [p.x * 10, p.z * 10])]) : this.map.rails || [];
    const rails = src.filter(([fl, f]) => !(fl & 6) && f.length >= 4).map(([fl, f]) => {
      const P = [];
      for (let i = 0; i < f.length; i += 2) P.push({ x: f[i] / 10, z: f[i + 1] / 10 });
      let L = 0;
      for (let i = 1; i < P.length; i++) L += Math.hypot(P[i].x - P[i - 1].x, P[i].z - P[i - 1].z);
      return { siding: !!(fl & 1), P, L };
    }).filter((r) => r.L > 4);
    // main lines first, the longest first: a joint they settle, later pieces keep to
    rails.sort((a, b) => a.siding - b.siding || b.L - a.L);
    const fixed = new Map(), key = (p) => Math.round(p.x / 1.5) * 100000 + Math.round(p.z / 1.5);
    // is (x, z) on a street (not one up on a bridge): the street pieces that come near each 10 m cell, from the
    // streets' own index (cells of this.G), as the tracks come to it
    const SG = 10, cells = new Map();
    const segsIn = (ci, cj) => {
      const k = ci * 100000 + cj;
      let out = cells.get(k);
      if (out) return out;
      out = [];
      const x0 = ci * SG, z0 = cj * SG, gi = Math.floor((x0 + SG / 2) / this.G), gj = Math.floor((z0 + SG / 2) / this.G), seen = new Set();
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
        const l = this.grid.get((gi + di) * 100000 + gj + dj);
        if (!l) continue;
        for (let q = 0; q < l.length; q += 2) {
          const e = this.edges[l[q]], i = l[q + 1], id = l[q] * 65536 + i;
          if (e.bridge || e.tunnel || e.cls === TRAMWAY || seen.has(id)) continue;
          seen.add(id);
          const a = e.pts[i], b = e.pts[i + 1], h = tram && e.cls >= 2 && e.cls <= 7 ? e.width / 2 + 2.5 : e.width / 2 + (tram ? 1.3 : 0.5);
          if (Math.max(a.x, b.x) < x0 - h || Math.min(a.x, b.x) > x0 + SG + h || Math.max(a.z, b.z) < z0 - h || Math.min(a.z, b.z) > z0 + SG + h) continue;
          out.push(a.x, a.z, b.x, b.z, h);
        }
      }
      cells.set(k, out);
      return out;
    };
    const street = (x, z) => {
      const L = segsIn(Math.floor(x / SG), Math.floor(z / SG));
      if (!L.length) return false;
      for (let q = 0; q < L.length; q += 5) {
        const ax = L[q], az = L[q + 1], dx = L[q + 2] - ax, dz = L[q + 3] - az, h = L[q + 4];
        const t = clamp(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1e-9), 0, 1), px = ax + dx * t - x, pz = az + dz * t - z;
        if (px * px + pz * pz < h * h) return true;
      }
      return false;
    };
    // (where track runs on off a bridge: the ground model has the bridge taken out, and drops away at the abutment)
    const deckEnd = new Set();
    for (const [fl, f] of src) if (fl & 4 && !(fl & 2) && f.length >= 4) { deckEnd.add(key({ x: f[0] / 10, z: f[1] / 10 })); deckEnd.add(key({ x: f[f.length - 2] / 10, z: f[f.length - 1] / 10 })); }
    // samples every ~2 m: the ground (the middle of three readings across the bed; within 10 m of a bridge's end,
    // the embankment's: the highest within 8 m on)
    // (each loop over the tracks here a function of its own: one small function is quick to optimise, where a loop
    // in this long one waits for the whole of it)
    const sampleOne = (r) => {
      const S = [], X = [], Z = [], g = [];
      let acc = 0;
      for (let i = 0; i < r.P.length - 1; i++) {
        const a = r.P[i], b = r.P[i + 1], l = Math.hypot(b.x - a.x, b.z - a.z), m = Math.max(1, Math.ceil(l / H));
        if (l < 1e-6) continue;
        const nx = -(b.z - a.z) / l, nz = (b.x - a.x) / l;
        for (let k = (S.length ? 1 : 0); k <= m; k++) {
          const x = lerp(a.x, b.x, k / m), z = lerp(a.z, b.z, k / m);
          const y0 = T.height(x, z), y1 = T.height(x + nx * 2, z + nz * 2), y2 = T.height(x - nx * 2, z - nz * 2);
          S.push(acc + l * k / m); X.push(x); Z.push(z);
          g.push(Math.max(Math.min(y0, y1), Math.min(Math.max(y0, y1), y2)));
        }
        acc += l;
      }
      const n = S.length;
      if (n && deckEnd.has(key({ x: X[0], z: Z[0] }))) for (let i = 0; i < n && S[i] < 10; i++) for (let j = i + 1; j < n && S[j] - S[i] <= 8; j++) g[i] = Math.max(g[i], g[j]);
      if (n && deckEnd.has(key({ x: X[n - 1], z: Z[n - 1] }))) for (let i = n - 1; i >= 0 && S[n - 1] - S[i] < 10; i--) for (let j = i - 1; j >= 0 && S[i] - S[j] <= 8; j--) g[i] = Math.max(g[i], g[j]);
      // (and where it is off the map, 0, or on a street it crosses, 2)
      const at = Uint8Array.from(S, (_, i) => (!T.inside(X[i], Z[i]) ? 0 : street(X[i], Z[i]) ? 2 : 1));
      Object.assign(r, { S, X, Z, g, at, sy: X.map((x, i) => (at[i] === 2 ? T.height(x, Z[i]) : 0)) });
    };
    for (const r of rails) sampleOne(r);
    // Tracks side by side are one formation, level across as a yard is: where a track runs within 6.5 m of one
    // already graded, alongside it (not crossing it, nor off past its end) and on ground about as high, it is held
    // to that one's height. So the tracks are graded outwards from the first: next, the one with the most of its
    // length beside those done (a new start, where none is, from the main lines and the longest)
    // (the samples by 8 m cell: [track, sample, ...]; and each sample's heading)
    const NG = 8, sgrid = new Map();
    let nb = 0;
    rails.forEach((r, k) => {
      const n = r.S.length, DX = r.DX = new Float64Array(n), DZ = r.DZ = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1), dx = r.X[b] - r.X[a], dz = r.Z[b] - r.Z[a], l = Math.hypot(dx, dz) || 1;
        DX[i] = dx / l; DZ[i] = dz / l;
        const c = Math.floor(r.X[i] / NG) * 100000 + Math.floor(r.Z[i] / NG);
        let s = sgrid.get(c); if (!s) sgrid.set(c, s = []);
        s.push(k, i); nb++;
      }
    });
    // (for the search beside, each cell's samples as x, z, ground, track, sample, ..., all in one array)
    const BX = new Float64Array(nb * 5), bgrid = new Map();
    let pos = 0;
    for (const [c, s] of sgrid) {
      const a = pos;
      for (let q = 0; q < s.length; q += 2) { const r = rails[s[q]], i = s[q + 1]; BX[pos] = r.X[i]; BX[pos + 1] = r.Z[i]; BX[pos + 2] = r.g[i]; BX[pos + 3] = s[q]; BX[pos + 4] = i; pos += 5; }
      bgrid.set(c, BX.subarray(a, pos));
    }
    // (per track: the nearest sample of each other track beside each of its samples, as [track, sample, distance,
    // ...] in one list bl, sample i's from bo[i] to bo[i + 1]; the cells round a sample as for the one before, where
    // they are the same)
    const stamp = new Int32Array(rails.length).fill(-1), bj = new Int32Array(rails.length), bd2 = new Float64Array(rails.length), touched = [], cl = [];
    let st = 0;
    const beside = rails.map((r, k) => {
      const n = r.S.length, bo = new Int32Array(n + 1), bl = [];
      let ci0 = NaN, ci1 = NaN, cj0 = NaN, cj1 = NaN;
      for (let i = 0; i < n; i++) {
        bo[i] = bl.length;
        const x = r.X[i], z = r.Z[i], gi = r.g[i];
        const a0 = Math.floor((x - 6.5) / NG), a1 = Math.floor((x + 6.5) / NG), b0 = Math.floor((z - 6.5) / NG), b1 = Math.floor((z + 6.5) / NG);
        if (a0 !== ci0 || a1 !== ci1 || b0 !== cj0 || b1 !== cj1) {
          ci0 = a0; ci1 = a1; cj0 = b0; cj1 = b1; cl.length = 0;
          for (let ci = a0; ci <= a1; ci++) for (let cj = b0; cj <= b1; cj++) { const l = bgrid.get(ci * 100000 + cj); if (l) cl.push(l); }
        }
        st++; touched.length = 0;
        for (let c = 0; c < cl.length; c++) {
          const l = cl[c];
          for (let q = 0; q < l.length; q += 5) {
            const dx = l[q] - x, dz = l[q + 1] - z, d2 = dx * dx + dz * dz;
            if (d2 > 42.25 || Math.abs(l[q + 2] - gi) > 2.5) continue;
            const o = l[q + 3];
            if (o === k) continue;
            if (stamp[o] !== st) { stamp[o] = st; touched.push(o); bj[o] = l[q + 4]; bd2[o] = d2; } else if (d2 < bd2[o]) { bj[o] = l[q + 4]; bd2[o] = d2; }
          }
        }
        if (!touched.length) continue;
        const ux = r.DX[i], uz = r.DZ[i];
        for (const o of touched) {
          const u = rails[o], j = bj[o], vx = u.DX[j], vz = u.DZ[j], m = u.S.length;
          if (Math.abs(ux * vx + uz * vz) < 0.9) continue;
          if (j === 0 && (x - u.X[0]) * vx + (z - u.Z[0]) * vz < -0.5) continue;
          if (j === m - 1 && (x - u.X[m - 1]) * vx + (z - u.Z[m - 1]) * vz > 0.5) continue;
          bl.push(o, j, Math.sqrt(bd2[o]));
        }
      }
      bo[n] = bl.length;
      return { bo, bl };
    });
    const N = rails.length, score = new Float64Array(N), done = new Uint8Array(N), order = [], along = rails.map(() => new Map());
    beside.forEach(({ bl }, k) => { for (let q = 0; q < bl.length; q += 3) along[k].set(bl[q], (along[k].get(bl[q]) || 0) + 1); });
    for (let step = 0; step < N; step++) {
      let pick = -1;
      for (let k = 0; k < N; k++) if (!done[k] && score[k] > 0 && (pick < 0 || score[k] > score[pick])) pick = k;
      if (pick < 0) for (let k = 0; k < N; k++) if (!done[k]) { pick = k; break; }
      done[pick] = 1; order.push(pick);
      for (const o of along[pick].keys()) if (!done[o]) score[o] += along[o].get(pick) || along[pick].get(o);
    }
    // each track graded: held at settled joints (and the decks' ends), at the streets it crosses, and beside a
    // track already graded (or a deck: see below)
    const gradeOne = (k) => {
      const r = rails[k], { S, X, Z } = r, n = S.length, g = r.g.slice(), w = new Array(n).fill(1), { bo, bl } = beside[k];
      if (n < 3) return;
      for (let i = 0; i < n; i++) {
        if (!r.at[i]) { w[i] = 0.02; continue; }                           // (off the map: no ground to go by)
        if (r.at[i] === 2) { w[i] = 1e6; g[i] = r.sy[i]; continue; }
        let by = null, bd = Infinity;
        for (let q = bo[i]; q < bo[i + 1]; q += 3) {
          const u = rails[bl[q]];
          if (!u.Y || bl[q + 2] >= bd || Math.abs(u.Y[bl[q + 1]] - r.g[i]) > 6) continue;
          by = u.Y[bl[q + 1]]; bd = bl[q + 2];
        }
        const dk = r.deck && r.deck[i];
        if (dk && dk[1] < bd) by = dk[0];
        if (by !== null) { w[i] = 1e6; g[i] = by; }
      }
      for (const i of [0, n - 1]) { const k = key({ x: X[i], z: Z[i] }); if (fixed.has(k)) { w[i] = 1e6; g[i] = fixed.get(k); } }
      const Ls = tram ? 40 : r.siding ? 60 : 130, lam = Math.pow(Ls / (2 * Math.PI * H), 4), G = tram ? 0.08 : r.siding ? 0.05 : 0.035;
      let Y = this.smoothSolve(w, g, lam);
      for (let pass = 0; pass < 3; pass++) Y = this.smoothSolve(w.map((x, i) => (x >= 1e6 ? x : x / (1 + ((g[i] - Y[i]) / 1.5) ** 2))), g, lam);
      // no steeper than G: an even ramp between cutting the crest and filling the dip, and within G of what holds
      const Up = Float64Array.from(Y), Lo = Float64Array.from(Y), A = new Float64Array(n).fill(Infinity), B = new Float64Array(n).fill(-Infinity);
      for (let i = 0; i < n; i++) if (w[i] >= 1e6) { A[i] = B[i] = g[i]; }
      for (let i = 1; i < n; i++) { const d = G * (S[i] - S[i - 1]); Up[i] = Math.min(Up[i], Up[i - 1] + d); Lo[i] = Math.max(Lo[i], Lo[i - 1] - d); A[i] = Math.min(A[i], A[i - 1] + d); B[i] = Math.max(B[i], B[i - 1] - d); }
      for (let i = n - 2; i >= 0; i--) { const d = G * (S[i + 1] - S[i]); Up[i] = Math.min(Up[i], Up[i + 1] + d); Lo[i] = Math.max(Lo[i], Lo[i + 1] - d); A[i] = Math.min(A[i], A[i + 1] + d); B[i] = Math.max(B[i], B[i + 1] - d); }
      const Zp = new Float64Array(n);
      for (let i = 0; i < n; i++) { const z = (Up[i] + Lo[i]) / 2; Zp[i] = B[i] > A[i] ? (A[i] + B[i]) / 2 : clamp(z, B[i], A[i]); }
      Y = this.smoothSolve(w.map((x) => (x >= 1e6 ? x : 1)), Array.from(Zp, (z, i) => (w[i] >= 1e6 ? g[i] : z)), Math.pow(Ls * 0.4 / (2 * Math.PI * H), 4));
      for (const i of [0, n - 1]) { const k = key({ x: X[i], z: Z[i] }); if (!fixed.has(k)) fixed.set(k, Y[i]); }
      r.Y = Y;
    };
    for (const k of order) gradeOne(k);
    // Where track runs on off a bridge, it is at the deck's end; and the deck's end stands on the embankment there,
    // as high as the track is at most in the first 8 m on (the ground model, with the bridge taken out, drops away at
    // the abutment). So: each such end from the tracks as graded, then the tracks graded again, held to the ends
    // (and loadRailBridges builds the decks to the same heights)
    const ends = new Set();
    for (const r of rails) if (r.S.length) { ends.add(key({ x: r.X[0], z: r.Z[0] })); ends.add(key({ x: r.X[r.S.length - 1], z: r.Z[r.S.length - 1] })); }
    const trackY = (x, z) => {
      const ci = Math.floor(x / NG), cj = Math.floor(z / NG);
      let y = null, bd = 3;
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
        const l = sgrid.get((ci + di) * 100000 + cj + dj);
        if (!l) continue;
        for (let q = 0; q < l.length; q += 2) {
          const u = rails[l[q]], j = l[q + 1];
          if (!u.Y) continue;
          const d = Math.sqrt((u.X[j] - x) ** 2 + (u.Z[j] - z) ** 2);
          if (d < bd) { bd = d; y = u.Y[j]; }
        }
      }
      return y;
    };
    if (!tram) this.railDeckEnds = new Map();
    for (const [fl, f] of tram ? [] : src) {
      if (!(fl & 4) || fl & 2 || f.length < 4) continue;
      const m = f.length / 2;
      for (const [i, j] of [[0, 1], [m - 1, m - 2]]) {
        const p = { x: f[2 * i] / 10, z: f[2 * i + 1] / 10 }, q = { x: f[2 * j] / 10, z: f[2 * j + 1] / 10 };
        if (!ends.has(key(p))) continue;
        const l = Math.hypot(p.x - q.x, p.z - q.z) || 1, ux = (p.x - q.x) / l, uz = (p.z - q.z) / l;
        let y = -Infinity;
        for (let d = 0; d <= 8; d += 2) { const x = p.x + ux * d, z = p.z + uz * d; y = Math.max(y, trackY(x, z) ?? T.height(x, z)); }
        this.railDeckEnds.set(key(p), y);
      }
    }
    if (!tram && this.railDeckEnds.size) {
      // A deck that ends beside another one going on past it (its track already off it on the bank, where the
      // next track's deck still crosses the slope, the ground model dropping away under both) ends no lower than
      // that one is there; and track on the ground beside a deck is held to it as to a track. Side by side, on a deck or
      // off it, the tracks are one formation. (Settled in turns: one end raised can raise the next deck's beside it)
      // (the height of a deck beside the end p of piece t, q the point before it, that goes on at least 4 m past it;
      // or, one that ends beside it too, the higher of the two ends: [height, whether it ends there])
      const besideDeck = (decks, t, p, q) => {
        const l = Math.hypot(p.x - q.x, p.z - q.z) || 1, ux = (p.x - q.x) / l, uz = (p.z - q.z) / l;
        let y = null, bd = 6.5, ends = false;
        for (const u of decks) {
          if (u === t) continue;
          const P = u.pts, on = P.some((c) => (c.x - p.x) * ux + (c.z - p.z) * uz > 4);
          for (let i = 1; i < P.length; i++) {
            const a = P[i - 1], b = P[i], ex = b.x - a.x, ez = b.z - a.z, L2 = ex * ex + ez * ez || 1e-9, f = ((p.x - a.x) * ex + (p.z - a.z) * ez) / L2;
            if (f < 0 || f > 1) continue;
            const d = Math.hypot(a.x + ex * f - p.x, a.z + ez * f - p.z);
            if (d >= bd || Math.abs(ex * ux + ez * uz) < 0.9 * Math.sqrt(L2)) continue;
            // (a deck that climbs steeper than track on the ground does, at its ends' behest, is no guide)
            if (on) { if (Math.abs(b.y - a.y) <= 0.04 * Math.sqrt(L2)) { y = lerp(a.y, b.y, f); bd = d; ends = false; } continue; }
            // (one that ends within 3 m of it: the two ends side by side)
            const e = [P[0], P[P.length - 1]].find((c) => Math.abs((c.x - p.x) * ux + (c.z - p.z) * uz) < 3);
            if (e) { y = e.y; bd = d; ends = true; }
          }
        }
        return y === null ? null : [y, ends];
      };
      // (the decks as loadRailBridges will build them: where an end stands on the ground, it will be on the ground
      // as the tracks there are graded)
      const onBed = (x, z) => trackY(x, z) ?? T.height(x, z), memo = new Map();
      let decks = this.railDeckPieces(onBed, memo);
      for (let it = 0; it < 4; it++) {
        let moved = false;
        for (const t of decks) {
          const R = t.raw, m = R.length;
          for (const [p, q] of [[R[0], R[1]], [R[m - 1], R[m - 2]]]) {
            const k = key(p), y0 = this.railDeckEnds.get(k);
            if (y0 === undefined) continue;
            const b = besideDeck(decks, t, p, q);
            // (only ever up: an end from the ground is if anything too low, where the ground model drops away; two
            // ends side by side are of one bridge, however far apart the ground model has them)
            if (b && b[0] > y0 + 0.05 && b[0] < y0 + (b[1] ? 4 : 2.5)) { this.railDeckEnds.set(k, b[0]); moved = true; }
          }
        }
        if (!moved) break;
        decks = this.railDeckPieces(onBed, memo);
      }
      // (each track's samples: the nearest point of a deck beside it, about as high as the track first was)
      const dgrid = new Map();
      decks.forEach((u, o) => u.pts.forEach((c, j) => {
        const g = Math.floor(c.x / NG) * 100000 + Math.floor(c.z / NG);
        let l = dgrid.get(g); if (!l) dgrid.set(g, l = []);
        l.push(o, j);
      }));
      // (the cells a deck comes within reach of)
      const dnear = new Set();
      for (const k of dgrid.keys()) { const ci = Math.floor(k / 100000), cj = k - ci * 100000; for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) dnear.add((ci + di) * 100000 + cj + dj); }
      for (const r of rails) {
        if (!r.Y || !r.S.some((_, i) => dnear.has(Math.floor(r.X[i] / NG) * 100000 + Math.floor(r.Z[i] / NG)))) continue;
        r.deck = r.S.map((_, i) => {
          const x = r.X[i], z = r.Z[i];
          if (!dnear.has(Math.floor(x / NG) * 100000 + Math.floor(z / NG))) return null;
          let near = null;
          // (each deck's nearest point; then as for a track beside: alongside it, and not off past its end)
          for (let ci = Math.floor((x - 6.5) / NG); ci <= Math.floor((x + 6.5) / NG); ci++) for (let cj = Math.floor((z - 6.5) / NG); cj <= Math.floor((z + 6.5) / NG); cj++) {
            const l = dgrid.get(ci * 100000 + cj);
            if (!l) continue;
            for (let q = 0; q < l.length; q += 2) {
              const c = decks[l[q]].pts[l[q + 1]], d = Math.hypot(c.x - x, c.z - z);
              if (d >= 6.5) continue;
              near = near || new Map();
              const b = near.get(l[q]);
              if (!b || d < b[1]) near.set(l[q], [l[q + 1], d]);
            }
          }
          if (!near) return null;
          const ux = r.DX[i], uz = r.DZ[i];
          let best = null;
          for (const [o, [j, d]] of near) {
            const P = decks[o].pts, c = P[j];
            if ((best && d >= best[1]) || Math.abs(c.y - r.Y[i]) > 1.2) continue;
            const a = P[Math.max(0, j - 1)], b = P[Math.min(P.length - 1, j + 1)], vl = Math.hypot(b.x - a.x, b.z - a.z) || 1, vx = (b.x - a.x) / vl, vz = (b.z - a.z) / vl;
            if (Math.abs(ux * vx + uz * vz) < 0.9 || Math.abs(b.y - a.y) > 0.04 * vl) continue;
            if (j === 0 && (x - c.x) * vx + (z - c.z) * vz < -0.5) continue;
            if (j === P.length - 1 && (x - c.x) * vx + (z - c.z) * vz > 0.5) continue;
            best = [c.y, d];
          }
          return best;
        });
      }
      fixed.clear();
      for (const [k, y] of this.railDeckEnds) fixed.set(k, y);
      for (const r of rails) { r.Y1 = r.Y; r.Y = null; }
      // (each track again, in the same order; one that nothing it is held to has moved, as it was: no deck beside
      // it, its ends where it had them, the tracks beside it as they were)
      const moved = new Uint8Array(N);
      for (const k of order) {
        const r = rails[k], n = r.S.length, Y1 = r.Y1;
        let need = !Y1 || (!!r.deck && r.deck.some(Boolean));
        if (!need) for (const i of [0, n - 1]) { const q = key({ x: r.X[i], z: r.Z[i] }); if (fixed.has(q) && Math.abs(fixed.get(q) - Y1[i]) > 0.005) need = true; }
        if (!need) { const { bl } = beside[k]; for (let q = 0; q < bl.length && !need; q += 3) if (moved[bl[q]]) need = true; }
        if (!need) {
          r.Y = Y1;
          for (const i of [0, n - 1]) { const q = key({ x: r.X[i], z: r.Z[i] }); if (!fixed.has(q)) fixed.set(q, Y1[i]); }
          continue;
        }
        gradeOne(k);
        if (r.Y && (!Y1 || r.Y.some((y, i) => Math.abs(y - Y1[i]) > 0.005))) moved[k] = 1;
      }
      for (const r of rails) r.Y1 = null;
    }
    // ---- the ground to the profiles: each track's bed, nearest track first; the slopes beside eased into the
    // ground (where two tracks' slopes meet, the one nearer has it)
    // (each ground point: how far it is from the nearest track, and that track's height there)
    const BED = this.RAIL_BED, R = BED + this.RAIL_SIDE, bd = new FineStore(T.fnx, T.fnz, F), by = new FineStore(T.fnx, T.fnz, F), ids = [];
    const carveOne = (r) => {
      const n = r.S.length, Rr = r.siding ? R - 2 : R;
      // (a stretch of up to five samples at a time: one box of ground points round it)
      for (let i0 = 0; i0 < n - 1; i0 += 5) {
        const i1 = Math.min(n - 1, i0 + 5);
        let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
        for (let i = i0; i <= i1; i++) { x0 = Math.min(x0, r.X[i]); x1 = Math.max(x1, r.X[i]); z0 = Math.min(z0, r.Z[i]); z1 = Math.max(z1, r.Z[i]); }
        const gi0 = Math.max(0, Math.floor((x0 - Rr) / fc)), gi1 = Math.min(T.fnx - 1, Math.ceil((x1 + Rr) / fc));
        const gj0 = Math.max(0, Math.floor((z0 - Rr) / fc)), gj1 = Math.min(T.fnz - 1, Math.ceil((z1 + Rr) / fc));
        for (let fj = gj0; fj <= gj1; fj++) for (let fi = gi0; fi <= gi1; fi++) {
          const x = fi * fc, z = fj * fc;
          let dbest = Rr * Rr, ybest = 0, hit = false;
          for (let i = i0; i < i1; i++) {
            const ax = r.X[i], az = r.Z[i], ex = r.X[i + 1] - ax, ez = r.Z[i + 1] - az, l2 = ex * ex + ez * ez || 1e-9;
            const dot = (x - ax) * ex + (z - az) * ez;
            // (not round the ends of the track, past its last point: the bed stops there)
            if ((i === 0 && dot < 0) || (i === n - 2 && dot > l2)) continue;
            const t = dot < 0 ? 0 : dot > l2 ? 1 : dot / l2, px = ax + ex * t - x, pz = az + ez * t - z, d2 = px * px + pz * pz;
            if (d2 < dbest) { dbest = d2; ybest = r.Y[i] + (r.Y[i + 1] - r.Y[i]) * t; hit = true; }
          }
          if (!hit) continue;
          const d = Math.sqrt(dbest), o = bd.getXY(fi, fj);
          if (o === undefined) ids.push(fj * T.fnx + fi);
          if (o === undefined || d < o) { bd.setXY(fi, fj, r.siding ? d + 0.5 : d); by.setXY(fi, fj, ybest); }
        }
      }
    };
    for (const r of rails) if (r.Y) carveOne(r);
    let moved = 0;
    // (the cells round a fine point refined: one, or on a cell's side two, at a corner four)
    const refineCell = (i, j) => { if (i >= 0 && j >= 0 && i < cw && j < T.nz - 1 && !T.R[j * cw + i]) T.refine([j * cw + i]); };
    const refineAround = (fi, fj) => {
      const i = Math.floor(fi / F), j = Math.floor(fj / F), ei = fi % F === 0, ej = fj % F === 0;
      refineCell(i, j);
      if (ei) refineCell(i - 1, j);
      if (ej) refineCell(i, j - 1);
      if (ei && ej) refineCell(i - 1, j - 1);
    };
    const apply = () => {
      for (const id of ids) {
        const fi = id % T.fnx, fj = (id - fi) / T.fnx, x = fi * fc, z = fj * fc, d = bd.getXY(fi, fj), y = by.getXY(fi, fj);
        if (!T.inside(x, z)) continue;
        const cur = T.fine.getXY(fi, fj) ?? T.coarse(x, z);
        let to = cur;
        if (d <= BED) to = y;
        else { const t = (d - BED) / this.RAIL_SIDE; to = y + (cur - y) * t * t * (3 - 2 * t); }
        if (Math.abs(to - cur) < 0.06) continue;
        if (street(x, z)) continue;
        refineAround(fi, fj);
        T.fine.setXY(fi, fj, to); moved++;
      }
    };
    apply();
    T.fixBorders();
    return moved;
  },
  // whether a street s metres along it is about to run into a tunnel
  atMouth(e, s) {
    const at = (n, d) => d < 7 && n.adj.length === 2 && n.adj.some((j) => j.e.tunnel);
    return !e.tunnel && (at(e.a, s) || at(e.b, e.len - s));
  },
  // a street's height s metres along it: on its graded profile (level across), else its own points
  profY(e, s) {
    if (!e.prof) return e.poly.at(s).y;
    const m = e.prof.length - 1, f = clamp(s / (e.len || 1), 0, 1) * m, k = Math.min(m - 1, Math.floor(f));
    return m ? lerp(e.prof[k], e.prof[k + 1], f - k) : e.prof[0];
  },
  // where a bridge has to climb higher than its ends allow, build earth ramps along the streets leading up to it,
  // the way real overpasses sit on embankments: the ground itself is raised, so the street, the map and the houses
  // beside it follow. Returns whether anything was raised.
  embankments() {
    const T = Terrain, c = T.cell, G = 0.045;           // ramps a little gentler than the deck
    let raised = false;
    const chains = this.bridgeChains();
    for (let pass = 0; pass < 2; pass++) {
    if (pass) for (const ch of chains) { ch.A.y = T.height(ch.A.x, ch.A.z); ch.B.y = T.height(ch.B.x, ch.B.z); }
    for (const ch of chains) {
      if (ch.ped) continue;
      const { needA, needB } = this.deckProfile(ch.P, ch.A.y, ch.B.y, ch.g, ch.skip);
      for (const [N, need, from] of [[ch.A, needA, ch.P[1]], [ch.B, needB, ch.P[ch.P.length - 2]]]) {
        if (N.adj.every((j) => j.e.bridge)) continue;            // a joint up in the air: see shapeBridges
        const h = Math.min(need + 0.4, 9 - (N.y - T.coarse(N.x, N.z)));
        if (h < 0.4 || !from) continue;
        // the approach: the straightest street on away from the bridge, as far as the ramp reaches
        let dx = N.x - from.x, dz = N.z - from.z; const d0 = Math.hypot(dx, dz) || 1; dx /= d0; dz /= d0;
        const ux = dx, uz = dz, path = [{ x: N.x, z: N.z, s: 0 }], len = h / G;
        let n = N, s = 0, prevE = null, half = 4;
        while (s < len) {
          let best = null, bd = 0.5;
          for (const j of n.adj) {
            if (j.e === prevE || j.e.bridge || j.e.tunnel || ch.skip.has(j.e.id)) continue;
            const pts = j.fwd ? j.e.pts : [...j.e.pts].reverse(), q = pts[1], l = Math.hypot(q.x - n.x, q.z - n.z) || 1;
            const dot = ((q.x - n.x) * dx + (q.z - n.z) * dz) / l;
            if (dot > bd) { bd = dot; best = { j, pts }; }
          }
          if (!best) break;
          half = Math.max(half, best.j.e.width / 2);
          for (let i = 1; i < best.pts.length && s < len; i++) {
            const a = best.pts[i - 1], b = best.pts[i], l = Math.hypot(b.x - a.x, b.z - a.z);
            s += l; path.push({ x: b.x, z: b.z, s });
            if (l > 0.5) { dx = (b.x - a.x) / l; dz = (b.z - a.z) / l; }
          }
          prevE = best.j.e; n = best.j.to;
        }
        const top = N.y + h;
        // every fine ground point near the approach: up to the ramp level along it, sloping off 1 : 1.5 to the sides
        const R = half + 3 + h * 1.5, F = T.F, fc = c / F;
        let bx0 = Infinity, bz0 = Infinity, bx1 = -Infinity, bz1 = -Infinity;
        for (const p of path) { bx0 = Math.min(bx0, p.x); bx1 = Math.max(bx1, p.x); bz0 = Math.min(bz0, p.z); bz1 = Math.max(bz1, p.z); }
        T.refineBox(bx0 - R, bz0 - R, bx1 + R, bz1 + R, 1);
        for (let i = 0; i < path.length - 1; i++) {
          const a = path[i], b = path[i + 1], l = Math.hypot(b.x - a.x, b.z - a.z) || 1e-9;
          const i0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - R) / fc)), i1 = Math.min(T.fnx - 1, Math.ceil((Math.max(a.x, b.x) + R) / fc));
          const j0 = Math.max(0, Math.floor((Math.min(a.z, b.z) - R) / fc)), j1 = Math.min(T.fnz - 1, Math.ceil((Math.max(a.z, b.z) + R) / fc));
          for (let gj = j0; gj <= j1; gj++) for (let gi = i0; gi <= i1; gi++) {
            const x = gi * fc, z = gj * fc;
            // in front of the abutment (under the bridge) only a few metres, and only where nothing passes below
            const front = -((x - N.x) * ux + (z - N.z) * uz);
            if (front > 4 || (front > 0 && this.clearanceAt(x, z, -ux, -uz, ch.skip))) continue;
            const t = clamp(((x - a.x) * (b.x - a.x) + (z - a.z) * (b.z - a.z)) / (l * l), 0, 1);
            const d = Math.hypot(a.x + (b.x - a.x) * t - x, a.z + (b.z - a.z) * t - z), sp = lerp(a.s, b.s, t);
            const y = top - G * sp - Math.max(0, d - half - 1.5) / 1.5 - Math.max(0, front) * 0.8;
            if (T.raiseFine(gi, gj, y)) raised = true;
          }
        }
      }
    }
    }
    if (raised) T.fixBorders();
    return raised;
  },
  shapeBridges() {
    const chains = this.bridgeChains();
    // measured ground: an abutment is the top of the embankment the street comes off; where the bridge's end point
    // sits a little out over the drop, take the ground a few metres back along the street (graded streets already
    // come up to it smoothly)
    if (Terrain.measured && !this.graded) for (const ch of chains) for (const N of [ch.A, ch.B]) {
      let y = N.y;
      for (const j of N.adj) {
        if (j.e.bridge || j.e.tunnel) continue;
        for (const d of [2, 4, 6]) { const q = j.e.poly.at(j.fwd ? Math.min(d, j.e.len) : Math.max(0, j.e.len - d)); y = Math.max(y, Terrain.height(q.x, q.z)); }
      }
      N.y = Math.min(y, N.y + 1.5);
    }
    // where bridges meet only other bridges (in an interchange), the joint is up in the air: as high as the
    // decks meeting there need it, not on the ground
    const free = (n) => n.adj.length > 2 && n.adj.every((j) => j.e.bridge && !j.e.tunnel);
    for (let pass = 0; pass < 2; pass++) {
      const up = new Map();
      for (const ch of chains) {
        if (!free(ch.A) && !free(ch.B)) continue;
        const r = this.deckProfile(ch.P, ch.A.y, ch.B.y, Math.min(ch.g, ch.steep), ch.skip, null, ch.steep);
        if (free(ch.A)) up.set(ch.A, Math.max(up.get(ch.A) || 0, r.needA));
        if (free(ch.B)) up.set(ch.B, Math.max(up.get(ch.B) || 0, r.needB));
      }
      // no higher than its shortest link down to the ground allows (at the steepest a ramp may be)
      for (const [n, h] of up) {
        let cap = 9 - (n.y - Terrain.height(n.x, n.z));
        for (const ch of chains) {
          if (ch.A !== n && ch.B !== n) continue;
          const other = ch.A === n ? ch.B : ch.A, L = ch.items.reduce((a, it) => a + it.e.len, 0);
          cap = Math.min(cap, other.y + 0.07 * L - n.y);
        }
        n.y += clamp(h, 0, Math.max(0, cap));
      }
    }
    for (const { items, P, A, B, g, skip, steep } of chains) {
      const { S, Y } = this.deckProfile(P, A.y, B.y, Math.min(g, steep), skip, null, steep);
      const yAt = (s) => { let k = 0; while (k < S.length - 2 && S[k + 1] < s) k++; return lerp(Y[k], Y[k + 1], clamp((s - S[k]) / ((S[k + 1] - S[k]) || 1), 0, 1)); };
      // give each edge a point every ~4 m with its height on the profile
      let s0 = 0;
      for (const it of items) {
        const e = it.e, src = e.pts, out = [];
        for (let i = 0; i < src.length - 1; i++) {
          const a = src[i], b = src[i + 1], l = Math.hypot(b.x - a.x, b.z - a.z), m = Math.max(1, Math.ceil(l / 4));
          for (let k = 0; k < m; k++) out.push({ x: lerp(a.x, b.x, k / m), z: lerp(a.z, b.z, k / m) });
        }
        out.push({ x: src[src.length - 1].x, z: src[src.length - 1].z });
        let c = 0;
        out.forEach((p, i) => { if (i) c += Math.hypot(p.x - out[i - 1].x, p.z - out[i - 1].z); p.y = yAt(s0 + (it.fwd ? c : e.len - c)); });
        // the joints inside a chain sit on the deck too
        for (const [nd, p] of [[e.a, out[0]], [e.b, out[out.length - 1]]]) if (nd !== A && nd !== B) nd.y = p.y; else p.y = nd.y;
        e.pts = out; e.poly = new Polyline(out); e.rise = e.b.y - e.a.y;
        let grade = 0;
        for (let i = 1; i < out.length; i++) { const l = Math.hypot(out[i].x - out[i - 1].x, out[i].z - out[i - 1].z); if (l > 1) grade = Math.max(grade, Math.abs(out[i].y - out[i - 1].y) / l); }
        e.grade = grade;
        s0 += e.len;
      }
    }
  },

  // Where a street's deck comes down to the ground at its ends, no ground rises up through it or beside it: under the
  // deck and a verge either side the ground is no higher than the deck, and beyond that it rises again only as steeply
  // as the side of a cutting. (The laser's ground at an abutment often stands a little above where the street's
  // profile brings the deck down, and its 2.5 m triangles poke up through the deck's edges.) The streets' own strips
  // on the ground stay as they are.
  cutUnderDecks() {
    const T = Terrain, claim = this._claim;
    this._claim = null;
    if (!claim || !T.R) return 0;
    const F = T.F, fc = T.cell / F, cw = T.nx - 1;
    const refineCell = (i, j) => { if (i >= 0 && j >= 0 && i < cw && j < T.nz - 1 && !T.R[j * cw + i]) T.refine([j * cw + i]); };
    let moved = 0;
    for (const e of this.edges) {
      if (!e.bridge || e.tunnel || e.cls === TRAMWAY) continue;
      if (![e.a, e.b].some((n) => n.adj.some((j) => !j.e.bridge && !j.e.tunnel))) continue;     // (up in the air at both ends)
      const hw = e.width / 2 + (e.cls >= 2 && e.cls <= 7 ? 2.2 : 1) + 1.5, R = hw + 8, P = e.pts;
      // the deck's nearest place to each ground point round it: how far, how high, and whether past its ends (none
      // there: the street on the ground goes on). A piece of the deck at a time, over the band round it only
      const near = new Map();
      for (let i = 1; i < P.length; i++) {
        const a = P[i - 1], b = P[i], ex = b.x - a.x, ez = b.z - a.z, l2 = ex * ex + ez * ez || 1e-9;
        const i0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - R) / fc)), i1 = Math.min(T.fnx - 1, Math.ceil((Math.max(a.x, b.x) + R) / fc));
        const j0 = Math.max(0, Math.floor((Math.min(a.z, b.z) - R) / fc)), j1 = Math.min(T.fnz - 1, Math.ceil((Math.max(a.z, b.z) + R) / fc));
        for (let fj = j0; fj <= j1; fj++) for (let fi = i0; fi <= i1; fi++) {
          const x = fi * fc, z = fj * fc, tr = ((x - a.x) * ex + (z - a.z) * ez) / l2;
          const t = tr < 0 ? 0 : tr > 1 ? 1 : tr, d = Math.hypot(a.x + ex * t - x, a.z + ez * t - z);
          if (d > R) continue;
          const k = fj * T.fnx + fi, o = near.get(k);
          if (o === undefined || d < o.d) near.set(k, { d, y: a.y + (b.y - a.y) * t, past: (tr < 0 && i === 1) || (tr > 1 && i === P.length - 1) });
        }
      }
      for (const [k, { d: bd, y: by, past }] of near) {
        const fi = k % T.fnx, fj = (k - fi) / T.fnx;
        if (past || claim.getXY(fi, fj) !== undefined) continue;
        const x = fi * fc, z = fj * fc;
        const top = by + Math.max(0, bd - hw), h = T.fine.getXY(fi, fj), cur = h !== undefined ? h : T.coarse(x, z);
        if (cur <= top + 0.02) continue;
        const ci = Math.floor(fi / F), cj = Math.floor(fj / F), ei = fi % F === 0, ej = fj % F === 0;
        refineCell(ci, cj); if (ei) refineCell(ci - 1, cj); if (ej) refineCell(ci, cj - 1); if (ei && ej) refineCell(ci - 1, cj - 1);
        T.fine.setXY(fi, fj, top); moved++;
      }
    }
    if (moved) T.fixBorders();
    return moved;
  },

  // ---------- the real tram tracks ----------
  // When the city was baked each street was marked if a tram track runs along it, but short pieces (mostly across
  // junctions) were missed: the network fell apart into dozens of pieces and tram lines couldn't get from one to the
  // next. The track itself is whole, so: every street piece the real track runs along, end to end, has track
  // (along: near its middle line and in its direction, so a street that only crosses the track doesn't)
  fillTrackGaps() {
    const G = 30, grid = this.tramGrid;
    const along = (x, z, dx, dz, r) => {
      const gx = Math.floor(x / G), gz = Math.floor(z / G);
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const [t, k] of grid.get((gx + i) * 100000 + gz + j) || []) {
        const a = t.pts[k], b = t.pts[k + 1], ex = b.x - a.x, ez = b.z - a.z, L = Math.hypot(ex, ez) || 1e-9;
        const f = clamp(((x - a.x) * ex + (z - a.z) * ez) / (L * L), 0, 1);
        if (Math.hypot(a.x + ex * f - x, a.z + ez * f - z) <= r && Math.abs(ex * dx + ez * dz) / L > 0.8) return true;
      }
      return false;
    };
    const q = {}, candidate = (e) => !e.track0 && !e.tunnel && e.cls !== PED && e.cls !== TRAMWAY && e.len >= 1;
    const runsAlong = (e, r) => {
      const step = Math.min(5, e.len / 2);
      for (let s = 0; s <= e.len + 1e-6; s += step) { e.poly.at(s, q); if (!along(q.x, q.z, q.dx, q.dz, r)) return false; }
      return true;
    };
    let n = 0;
    // (as far off as a track in the strip between the two halves of a dual carriageway)
    for (const e of this.edges) if (candidate(e) && runsAlong(e, Math.max(5, e.width / 2 + 5))) { e.track0 = true; n++; }
    // then, further off (a track on its own strip beside the street), only to close a gap: a piece that carries on
    // from track already there, again and again while that closes more
    const hasTrack = (nd) => nd.adj.some((j) => j.e.track0 || j.e.tramOnly);
    for (let pass = 0; pass < 8; pass++) {
      let more = 0;
      for (const e of this.edges) if (candidate(e) && (hasTrack(e.a) || hasTrack(e.b)) && runsAlong(e, Math.max(6, e.width / 2 + 11))) { e.track0 = true; more++; }
      n += more;
      if (!more) break;
    }
    this.trackFilled = n;
  },
  // Where the track still comes apart (at big junctions the streets' pieces don't line up with it), the real track
  // shows how it goes on: along each tram track, which pieces of the network it passes over, and where it goes
  // straight from one piece to another, a short tram-only link between the two (along the real track). Links come
  // after all the streets, so their ids never change any street's.
  linkTrackPieces() {
    const isT = (e) => e.track0 || e.tramOnly;
    // the pieces, by node
    const piece = new Map();
    let np = 0;
    for (const e0 of this.edges) {
      if (!isT(e0) || piece.has(e0.a)) continue;
      const st = [e0.a]; piece.set(e0.a, np);
      while (st.length) { const n = st.pop(); for (const j of n.adj) if (isT(j.e) && !piece.has(j.to)) { piece.set(j.to, np); st.push(j.to); } }
      np++;
    }
    const root = Array.from({ length: np }, (_, i) => i), find = (i) => { while (root[i] !== i) i = root[i] = root[root[i]]; return i; };
    // track nodes by 20 m cell
    const G = 20, grid = new Map();
    for (const n of piece.keys()) { const k = Math.floor(n.x / G) * 100000 + Math.floor(n.z / G); let l = grid.get(k); if (!l) grid.set(k, l = []); l.push(n); }
    const nearest = (x, z, r) => {
      let best = null, bd = r;
      const gx = Math.floor(x / G), gz = Math.floor(z / G);
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const n of grid.get((gx + i) * 100000 + gz + j) || []) { const d = Math.hypot(n.x - x, n.z - z); if (d < bd) { bd = d; best = n; } }
      return best;
    };
    let made = 0;
    const link = (A, B, pts) => {
      const e = { id: this.edges.length, a: A, b: B, cls: TRAMWAY, oneway: false, bridge: false, tunnel: false, track0: true, wire0: true, tramOnly: true,
        name: '', lanes: 1, pts, width: ROADS[TRAMWAY][1], link: true };
      this.edgeHeights(e);
      A.adj.push({ e, to: B, fwd: true }); B.adj.push({ e, to: A, fwd: false });
      this.edges.push(e);
      root[find(piece.get(A))] = find(piece.get(B)); made++;
    };
    // a track in OSM is often several ways end to end (split where another joins, or at a bridge): each is read
    // together with the 150 m before it and after it on the ways it runs on from, so that a gap at a split is seen
    const key = (p) => Math.round(p.x / 3) * 100000 + Math.round(p.z / 3), starts = new Map(), ends = new Map();
    const add = (m, p, t) => { const k = key(p); for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) { const kk = k + i * 100000 + j; let l = m.get(kk); if (!l) m.set(kk, l = []); l.push(t); } };
    for (const t of this.trams) { add(starts, t.pts[0], t); add(ends, t.pts[t.pts.length - 1], t); }
    const meets = (m, p, t) => (m.get(key(p)) || []).filter((o) => o !== t);
    const part = (pts, fromEnd) => {
      const out = [];
      let L = 0;
      for (let i = fromEnd ? pts.length - 1 : 0; fromEnd ? i >= 0 : i < pts.length; i += fromEnd ? -1 : 1) {
        out.push(pts[i]);
        if (out.length > 1) L += Math.hypot(pts[i].x - out[out.length - 2].x, pts[i].z - out[out.length - 2].z);
        if (L > 150) break;
      }
      return fromEnd ? out.reverse() : out;
    };
    const runs = [];
    for (const t of this.trams) {
      const before = meets(ends, t.pts[0], t), after = meets(starts, t.pts[t.pts.length - 1], t);
      for (const b of before.length ? before : [null]) for (const a of after.length ? after : [null]) {
        runs.push([...(b ? part(b.pts, true).slice(0, -1) : []), ...t.pts, ...(a ? part(a.pts, false).slice(1) : [])]);
      }
    }
    for (const pts of runs) {
      const t = { pts };
      // along the track every 3 m: the track node it passes (if any, within 14 m), where it passes it closest
      const seq = [], cum = [0];
      for (let i = 1; i < t.pts.length; i++) cum.push(cum[i - 1] + Math.hypot(t.pts[i].x - t.pts[i - 1].x, t.pts[i].z - t.pts[i - 1].z));
      for (let i = 0; i < t.pts.length - 1; i++) {
        const a = t.pts[i], b = t.pts[i + 1], l = cum[i + 1] - cum[i], m = Math.max(1, Math.ceil(l / 3));
        for (let k = 0; k < m; k++) {
          const x = lerp(a.x, b.x, k / m), z = lerp(a.z, b.z, k / m), n = nearest(x, z, 14);
          if (!n) continue;
          // two pieces both by the track here (one can hide the other from "nearest"): joined straight across
          const gx = Math.floor(x / G), gz = Math.floor(z / G), rn = find(piece.get(n));
          let other = null, od = 14;
          for (let i2 = -1; i2 <= 1; i2++) for (let j2 = -1; j2 <= 1; j2++) for (const o of grid.get((gx + i2) * 100000 + gz + j2) || []) {
            const d = Math.hypot(o.x - x, o.z - z);
            if (d < od && find(piece.get(o)) !== rn) { od = d; other = o; }
          }
          if (other && Math.hypot(other.x - n.x, other.z - n.z) < 20) link(n, other, [{ x: n.x, z: n.z }, { x: other.x, z: other.z }]);
          const d = Math.hypot(n.x - x, n.z - z), u = cum[i] + (l * k) / m, last = seq[seq.length - 1];
          if (last && last.n === n) { if (d < last.d) Object.assign(last, { d, u }); }
          else seq.push({ n, u, d });
        }
      }
      for (let k = 1; k < seq.length; k++) {
        const P = seq[k - 1], Q = seq[k];
        if (Q.u - P.u > 300 || P.n === Q.n) continue;          // (a track on its own, away from any street, can run a long way)
        const pa = find(piece.get(P.n)), pb = find(piece.get(Q.n));
        if (pa === pb) continue;
        // the link: from one node to the other along the track between them (leaving room to swing onto it)
        const pts = [{ x: P.n.x, z: P.n.z }], room = Math.min(8, (Q.u - P.u) / 3);
        for (let i = 0; i < t.pts.length; i++) if (cum[i] > P.u + room && cum[i] < Q.u - room) pts.push({ x: t.pts[i].x, z: t.pts[i].z });
        pts.push({ x: Q.n.x, z: Q.n.z });
        link(P.n, Q.n, pts);
      }
    }
    // a track that stops short of another piece, pointing at it (a bridge's track ending at its abutment, a few
    // metres before the junction the line goes on from): joined straight across
    for (const n of piece.keys()) {
      const own = n.adj.filter((j) => isT(j.e));
      if (own.length !== 1) continue;
      const j0 = own[0], q = j0.e.poly.at(j0.fwd ? Math.min(j0.e.len, 12) : Math.max(0, j0.e.len - 12));
      let ux = n.x - q.x, uz = n.z - q.z; const ul = Math.hypot(ux, uz) || 1; ux /= ul; uz /= ul;
      const rn = find(piece.get(n));
      let best = null, bd = 25;
      const gx = Math.floor(n.x / G), gz = Math.floor(n.z / G);
      for (let i = -2; i <= 2; i++) for (let k = -2; k <= 2; k++) for (const o of grid.get((gx + i) * 100000 + gz + k) || []) {
        if (find(piece.get(o)) === rn) continue;
        const dx = o.x - n.x, dz = o.z - n.z, d = Math.hypot(dx, dz);
        if (d < bd && (d < 3 || (dx * ux + dz * uz) / d > 0.3)) { bd = d; best = o; }
      }
      if (best) link(n, best, [{ x: n.x, z: n.z }, { x: best.x, z: best.z }]);
    }
    if (made) this.indexEdges();
    this.trackLinks = made;
    // where the real track ends (trams turn round there: see route)
    for (const n of this.nodes) n.trackEnd = n.adj.filter((j) => j.e.track0 || j.e.tramOnly).length === 1;
  },

  // one polyline per track as it lies in the street (or on its own strip), from OpenStreetMap. They are drawn as
  // they are, trams on streets that have them run along them, and their overhead wire hangs over them.
  loadTrams() {
    this.trams = (this.map.trams || []).map(([fl, f], id) => {
      const pts = [];
      for (let i = 0; i < f.length; i += 2) pts.push({ x: f[i] / 10, z: f[i + 1] / 10 });
      return { id, pts, siding: !!(fl & 1), tunnel: !!(fl & 2), bridge: !!(fl & 4) };
    });
    this.indexTrams();
  },
  // the tracks as they are laid: curves, on a level bed, with their heights. (After the streets with track are settled:
  // those go by the map's own line, so that a save finds the same ones whatever the curves are)
  layTrams() {
    const { unit, angle, through, line } = CURVE;
    // laid in curves, on through where one way ends and the next one starts (the straightest one on)
    const ends = new Map(), at = (p) => Math.round(p.x * 10) + ',' + Math.round(p.z * 10);
    for (const t of this.trams) for (const P of [t.pts, [...t.pts].reverse()]) { const k = at(P[0]); if (!ends.has(k)) ends.set(k, []); ends.get(k).push({ t, q: P[1] }); }
    const leave = (t, v, p) => {
      let best = null, bc = 0.6;
      for (const o of ends.get(at(v))) { const c = o.t === t ? Infinity : angle(unit(o.q, v), unit(v, p)); if (c < bc) { bc = c; best = o; } }
      const w = best && through(best.q, v, p);
      return w ? { pts: [v], d: w[1] } : undefined;
    };
    const laid = this.trams.map((t) => { const P = t.pts, n = P.length; return line(P, leave(t, P[0], P[1]), leave(t, P[n - 1], P[n - 2])); });
    this.trams.forEach((t, i) => { t.pts = laid[i]; });
    if (this.trams.length) this.gradeRails(true);
    // (the streets that are only track lie on that ground)
    for (const e of this.edges) if (e.tramOnly && !e.bridge && !e.tunnel) {
      if (e.prof) e.prof = e.prof.map((_, k, a) => { const q = e.poly.at(e.len * k / Math.max(1, a.length - 1)); return Terrain.height(q.x, q.z); });
      this.edgeHeights(e);
    }
    for (const t of this.trams) {
      let pts = t.pts;
      // heights: on the ground, straight through a tunnel, or over a bridge as its deck rises and falls
      const a = Terrain.height(pts[0].x, pts[0].z), b = Terrain.height(pts[pts.length - 1].x, pts[pts.length - 1].z);
      if (t.bridge && !t.tunnel) pts = t.pts = this.trackDeck(pts, a, b);
      else if (t.tunnel) {
        let L = 0; const cum = [0];
        for (let i = 1; i < pts.length; i++) { L += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z); cum.push(L); }
        pts.forEach((p, i) => { p.y = lerp(a, b, L ? cum[i] / L : 0); });
      } else {
        // a point every 2 m or less, as high as the ground under either side of it, or as the street it runs in
        const out = [];
        for (let i = 0; i < pts.length; i++) {
          const p = pts[i], q = pts[i + 1] || p, l = Math.hypot(q.x - p.x, q.z - p.z), n = i < pts.length - 1 ? Math.max(1, Math.ceil(l / 2)) : 1, u = unit(l ? p : pts[i - 1], l ? q : p);
          for (let k = 0; k < n; k++) {
            const x = lerp(p.x, q.x, k / n), z = lerp(p.z, q.z, k / n), h = Terrain.height(x, z);
            const ne = this.nearestEdge(x, z, 12, (e) => !e.bridge && !e.tunnel && e.cls !== TRAMWAY);
            const y = Math.max(...[-1.3, 1.3].map((o) => Terrain.height(x - u.z * o, z + u.x * o)), ne && ne.d < ne.e.width / 2 ? this.profY(ne.e, ne.s) : h);
            out.push({ x, z, y: clamp(y, h, h + 0.8) });
          }
        }
        pts = t.pts = out;
        this.evenTrack(out);
      }
    }
    this.indexTrams();
  },
  // a track's heights evened out along it: where the edge of a higher street lies over the side of its bed, the ground
  // beside it jumps from point to point. Never lower than it was (the ground would come up through it), its ends kept
  evenTrack(pts) {
    const cum = [0], H = 2, R = 4;                         // samples every H metres or so; R of them either way
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
    const L = cum[cum.length - 1], n = Math.ceil(L / H);
    if (n < 4) return;
    const at = (V, s) => { const f = clamp(s / L, 0, 1) * n, k = Math.min(n - 1, Math.floor(f)); return lerp(V[k], V[k + 1], f - k); };
    const g = [];
    for (let k = 0, i = 0; k <= n; k++) {
      const s = L * k / n;
      while (i < pts.length - 2 && cum[i + 1] < s) i++;
      g.push(lerp(pts[i].y, pts[i + 1].y, clamp((s - cum[i]) / ((cum[i + 1] - cum[i]) || 1), 0, 1)));
    }
    const Y = this.smoothSolve(g.map((_, k) => (k === 0 || k === n ? 1e6 : 1)), g, Math.pow(40 / (2 * Math.PI * H), 4));
    // (how far the heights stand over the even line: the most near by, averaged, so it is nowhere less than here)
    const near = (V, k, f) => { const q = Math.min(R, k, n - k); return f(V.slice(k - q, k + q + 1)); };
    const over = g.map((v, k) => v - Y[k]), top = g.map((_, k) => near(over, k, (l) => Math.max(0, ...l)));
    const up = g.map((_, k) => near(top, k, (l) => l.reduce((a, b) => a + b, 0) / l.length));
    pts.forEach((p, i) => { p.y = at(Y, cum[i]) + at(up, cum[i]); });
  },
  // which tracks run through each 30 m cell: [track, piece]
  indexTrams() {
    const G = 30, grid = this.tramGrid = new Map();
    for (const t of this.trams) {
      const pts = t.pts;
      for (let i = 0; i < pts.length - 1; i++) {
        const p = pts[i], q = pts[i + 1], n = Math.max(1, Math.ceil(Math.hypot(q.x - p.x, q.z - p.z) / (G / 2))), seen = new Set();
        for (let k = 0; k <= n; k++) {
          const key = Math.floor(lerp(p.x, q.x, k / n) / G) * 100000 + Math.floor(lerp(p.z, q.z, k / n) / G);
          if (seen.has(key)) continue; seen.add(key);
          let l = grid.get(key); if (!l) grid.set(key, l = []);
          l.push([t, i]);
        }
      }
    }
  },
  // ---------- what the bridges really are ----------
  // From OSM's bridge:structure, on each bridge's outline (or its way): 1 beam (a girder on piers), 2 arch, 3 truss,
  // 4 cable-stayed, 5 suspension, 6 humpback (an old stone bridge of a few arches); 0 or none: not known. Its type,
  // from OSM's bridge=*: 'viaduct' (a row of spans across a valley), 'covered' (a roofed timber bridge) or ''. A deck
  // is the bridge whose outline most of it lies in (or whose line it runs along). { kind, name, mat, type, used }
  bridgeIndex() {
    if (this._bix) return this._bix;
    const G = 50, grid = new Map(), list = [];
    for (const [kind, name, f, mat, type] of this.map.bridges || []) {
      const P = [];
      for (let i = 0; i < f.length; i += 2) P.push({ x: f[i] / 10, z: f[i + 1] / 10 });
      const n = P.length, closed = n >= 4 && Math.hypot(P[0].x - P[n - 1].x, P[0].z - P[n - 1].z) < 0.5;
      const b = { kind, name, mat: (mat || '').toLowerCase(), type: type || '', P, closed, used: false };
      list.push(b);
      let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
      for (const p of P) { x0 = Math.min(x0, p.x); z0 = Math.min(z0, p.z); x1 = Math.max(x1, p.x); z1 = Math.max(z1, p.z); }
      b.box = [x0 - 6, z0 - 6, x1 + 6, z1 + 6];
      for (let gi = Math.floor(b.box[0] / G); gi <= Math.floor(b.box[2] / G); gi++) for (let gj = Math.floor(b.box[1] / G); gj <= Math.floor(b.box[3] / G); gj++) {
        const k = gi * 100000 + gj; let l = grid.get(k); if (!l) grid.set(k, l = []); l.push(b);
      }
    }
    return (this._bix = { G, grid, list });
  },
  // is (x, z) on bridge b: inside its outline, or within 5 m of its line
  onBridge(b, x, z) {
    if (x < b.box[0] || x > b.box[2] || z < b.box[1] || z > b.box[3]) return false;
    const P = b.P;
    if (b.closed) {
      let c = false;
      for (let i = 0, j = P.length - 1; i < P.length; j = i++) if ((P[i].z > z) !== (P[j].z > z) && x < (P[j].x - P[i].x) * (z - P[i].z) / (P[j].z - P[i].z) + P[i].x) c = !c;
      return c;
    }
    for (let i = 1; i < P.length; i++) {
      const a = P[i - 1], q = P[i], ex = q.x - a.x, ez = q.z - a.z, t = clamp(((x - a.x) * ex + (z - a.z) * ez) / (ex * ex + ez * ez || 1e-9), 0, 1);
      if (Math.hypot(a.x + ex * t - x, a.z + ez * t - z) < 5) return true;
    }
    return false;
  },
  bridgeInfo(pts) {
    const { G, grid } = this.bridgeIndex(), hits = new Map();
    const step = Math.max(1, Math.floor(pts.length / 24));
    let n = 0;
    for (let i = 0; i < pts.length; i += step, n++) {
      const p = pts[i];
      for (const b of grid.get(Math.floor(p.x / G) * 100000 + Math.floor(p.z / G)) || []) if (this.onBridge(b, p.x, p.z)) hits.set(b, (hits.get(b) || 0) + 1);
    }
    let best = null, bh = 0;
    for (const [b, h] of hits) if (h > bh || (h === bh && best && b.kind && !best.kind)) { bh = h; best = b; }
    if (!best || bh < n * 0.3) return null;
    best.used = true;
    return best;
  },

  // ---------- railway bridges ----------
  // each its own deck from abutment to abutment, a point every ~2 m, lifted where it has to clear something
  // (a railway climbs gently: 2.5 % at most, unless its ends leave no other way)
  // a railway bridge's end height (p the end, q the point before it): the embankment it stands on (the ground model
  // has the bridge taken out, and drops away right at the abutment), so the highest ground within 8 m on along the line
  // (h: the ground's height)
  railEndHeight(p, q, h = (x, z) => Terrain.height(x, z)) {
    const l = Math.hypot(p.x - q.x, p.z - q.z) || 1, ux = (p.x - q.x) / l, uz = (p.z - q.z) / l;
    let y = -Infinity;
    for (let d = 0; d <= 8; d += 2) y = Math.max(y, h(p.x + ux * d, p.z + uz * d));
    return y;
  },
  // each railway bridge piece with its deck's heights: { raw, pts, a, b, na, nb, siding } (its ends as gradeRails
  // found them, before it graded the track on from them up to them; any other end on the ground, h)
  railDeckPieces(h, memo = null) {
    const ends = this.railDeckEnds || new Map();
    const end = (p, q) => ends.get(Math.round(p.x / 1.5) * 100000 + Math.round(p.z / 1.5)) ?? this.railEndHeight(p, q, h);
    const deck = (pts, a, b) => {
      let mm = null;
      if (memo) { mm = memo.get(pts.f); if (!mm) memo.set(pts.f, mm = {}); }
      const { S, Y } = this.deckProfile(pts, a, b, 0.025, undefined, mm), out = [];
      let L = 0;
      for (let i = 0, k = 0; k < S.length; k++) {
        while (i < pts.length - 2 && L + Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].z - pts[i].z) < S[k]) { L += Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].z - pts[i].z); i++; }
        const p = pts[i], q = pts[i + 1], l = Math.hypot(q.x - p.x, q.z - p.z) || 1, t = clamp((S[k] - L) / l, 0, 1);
        out.push({ x: lerp(p.x, q.x, t), y: Y[k], z: lerp(p.z, q.z, t) });
      }
      return out;
    };
    const list = [];
    for (const [fl, f] of this.map.rails || []) {
      if (!(fl & 4) || fl & 2 || f.length < 4) continue;
      const raw = [];
      for (let i = 0; i < f.length; i += 2) raw.push({ x: f[i] / 10, z: f[i + 1] / 10 });
      raw.f = f;
      const a = end(raw[0], raw[1]), b = end(raw[raw.length - 1], raw[raw.length - 2]);
      let L = 0;
      for (let i = 1; i < raw.length; i++) L += Math.hypot(raw[i].x - raw[i - 1].x, raw[i].z - raw[i - 1].z);
      list.push({ raw, a, b, L, siding: !!(fl & 1) });
    }
    this.railJoints(list);
    for (const t of list) t.pts = deck(t.raw, t.a, t.b);
    // an end that meets another bridge (a switch out on the deck, or the next piece of the same bridge) is as high
    // as that bridge's deck there, not the ground beyond it
    for (const u of list) { u.x0 = Math.min(...u.raw.map((p) => p.x)) - 1.5; u.x1 = Math.max(...u.raw.map((p) => p.x)) + 1.5; u.z0 = Math.min(...u.raw.map((p) => p.z)) - 1.5; u.z1 = Math.max(...u.raw.map((p) => p.z)) + 1.5; }
    const deckAt = (t, p) => {
      let best = null;
      for (const u of list) {
        if (u === t || p.x < u.x0 || p.x > u.x1 || p.z < u.z0 || p.z > u.z1) continue;
        for (let i = 1; i < u.pts.length; i++) {
          const a = u.pts[i - 1], b = u.pts[i], ex = b.x - a.x, ez = b.z - a.z, f = clamp(((p.x - a.x) * ex + (p.z - a.z) * ez) / (ex * ex + ez * ez || 1e-9), 0, 1);
          const dx = a.x + ex * f - p.x, dz = a.z + ez * f - p.z, d = dx * dx + dz * dz;
          if (d < 2.25 && (!best || d < best.d)) best = { d, y: lerp(a.y, b.y, f) };
        }
      }
      return best && best.y;
    };
    for (const t of list) {
      const ya = deckAt(t, t.raw[0]), yb = deckAt(t, t.raw[t.raw.length - 1]);
      if (ya != null || yb != null) t.next = [ya ?? t.a, yb ?? t.b];
    }
    for (const t of list) if (t.next) t.pts = deck(t.raw, t.next[0], t.next[1]);
    return list;
  },
  loadRailBridges() {
    const list = this.railDeckPieces();
    // each track's pieces end to end as one bridge (where a joint has just the two pieces, one going on from the
    // other): an arch over a valley is then worked out over the whole crossing, not cut at the joints
    const used = new Set(), chains = [];
    // (the way out of a piece at its end w)
    const out = (t, w) => {
      const r = t.raw, p = w === 'a' ? r[0] : r[r.length - 1], q = w === 'a' ? r[1] : r[r.length - 2], l = Math.hypot(p.x - q.x, p.z - q.z) || 1;
      return [(p.x - q.x) / l, (p.z - q.z) / l];
    };
    // (only on the way it was going: two pieces that leave a switch side by side, their far ends close, aren't one)
    const other = (n, t) => {
      const o = n.ends.length === 2 ? n.ends.find(([u]) => u !== t) : null;
      if (!o) return null;
      const [ax, az] = out(t, n === t.na ? 'a' : 'b'), [bx, bz] = out(o[0], o[1]);
      return ax * bx + az * bz < -0.5 ? o : null;
    };
    for (const t0 of list) {
      if (used.has(t0)) continue;
      used.add(t0);
      let pts = t0.pts.slice(), siding = t0.siding;
      // (on from either end: the next piece turned to run the same way)
      for (const back of [true, false]) {
        let t = t0, n = back ? t0.na : t0.nb;
        for (;;) {
          const o = other(n, t);
          if (!o || used.has(o[0])) break;
          const [u, w] = o;
          used.add(u); siding = siding && u.siding;
          let q = u.pts.slice();
          if (back ? w === 'a' : w === 'b') q.reverse();         // (it must end where this begins, or begin where this ends)
          pts = back ? q.concat(pts.slice(1)) : pts.concat(q.slice(1));
          t = u; n = w === 'a' ? u.nb : u.na;
        }
      }
      chains.push({ pts, siding });
    }
    // (only the part on the map: beyond its edge there is no ground to stand on)
    this.railBridges = chains.map(({ pts, siding }) => ({ pts: pts.filter((p) => Terrain.inside(p.x, p.z)), siding })).filter((t) => t.pts.length >= 2);
  },
  // A long viaduct is several pieces in the data, end to end (split at each switch, or where the tracks change).
  // Only where it meets track on the ground does an end stand on the ground; where one piece meets the next, out
  // over the valley, the deck goes on at the height it has there: along the line between the real ends, as if the
  // pieces were one. (t.a, t.b: each piece's end heights, from the ground; changed here for the joints)
  railJoints(list) {
    const nodes = [];
    // the pieces' ends, as nodes: ends within 2 m of each other are one
    const nodeAt = (p) => {
      for (const n of nodes) if (Math.hypot(n.x - p.x, n.z - p.z) < 2) return n;
      const n = { x: p.x, z: p.z, ends: [], fixed: false, y: -Infinity };
      nodes.push(n); return n;
    };
    for (const t of list) { t.na = nodeAt(t.raw[0]); t.nb = nodeAt(t.raw[t.raw.length - 1]); t.na.ends.push([t, 'a']); t.nb.ends.push([t, 'b']); }
    // a node is a real end where track on the ground goes on from it, or nothing does (and it isn't out on another
    // piece's deck, at a switch: see deckAt); its height is the ground's there
    const ground = [];
    for (const [fl, f] of this.map.rails || []) if (!(fl & 4) || fl & 2) ground.push(f);
    const touchesGround = (n) => ground.some((f) => { for (let i = 0; i < f.length; i += 2) if (Math.abs(f[i] / 10 - n.x) < 2 && Math.abs(f[i + 1] / 10 - n.z) < 2) return true; return false; });
    const onDeck = (n) => list.some((u) => !u.raw.slice(1, -1).every((p) => Math.hypot(p.x - n.x, p.z - n.z) > 1.5) && n.ends.every(([t]) => t !== u));
    for (const n of nodes) {
      if (n.ends.length === 1 ? !onDeck(n) : touchesGround(n)) {
        n.fixed = true;
        for (const [t, w] of n.ends) n.y = Math.max(n.y, t[w]);
      }
    }
    // the joints: each as high as the weighted mean of its neighbours along the pieces (straight lines between the
    // real ends, as distance goes), found by relaxing; a group of pieces with no real end keeps its ground heights
    for (const n of nodes) if (!n.fixed) n.y = Math.max(...n.ends.map(([t, w]) => t[w]));
    for (let it = 0; it < 400; it++) {
      let moved = 0;
      for (const n of nodes) {
        if (n.fixed) continue;
        let sw = 0, sy = 0;
        for (const [t, w] of n.ends) { const o = w === 'a' ? t.nb : t.na, k = 1 / Math.max(1, t.L); sw += k; sy += k * o.y; }
        const y = sy / sw; moved = Math.max(moved, Math.abs(y - n.y)); n.y = y;
      }
      if (moved < 0.01) break;
    }
    // (only where the group has a real end somewhere to hang from)
    const seen = new Set();
    for (const n0 of nodes) {
      if (seen.has(n0)) continue;
      const grp = [n0], q = [n0]; seen.add(n0);
      while (q.length) { const n = q.pop(); for (const [t] of n.ends) for (const o of [t.na, t.nb]) if (!seen.has(o)) { seen.add(o); grp.push(o); q.push(o); } }
      if (!grp.some((n) => n.fixed)) continue;
      for (const n of grp) if (!n.fixed) for (const [t, w] of n.ends) t[w] = n.y;
    }
  },
  // a tram bridge's track, a point every ~2 m: on a street bridge it lies on that deck, on its own bridge it gets
  // its own profile
  trackDeck(pts, a, b) {
    const { S, Y } = this.deckProfile(pts, a, b, 0.05);
    const out = [];
    let L = 0;
    for (let i = 0, k = 0; k < S.length; k++) {
      while (i < pts.length - 2 && L + Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].z - pts[i].z) < S[k]) { L += Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].z - pts[i].z); i++; }
      const p = pts[i], q = pts[i + 1], l = Math.hypot(q.x - p.x, q.z - p.z) || 1, t = clamp((S[k] - L) / l, 0, 1);
      const x = lerp(p.x, q.x, t), z = lerp(p.z, q.z, t), ne = this.nearestEdge(x, z, 9, (e) => e.bridge && !e.tunnel);
      out.push({ x, z, y: ne ? ne.e.poly.at(ne.s).y : Y[k], street: !!ne });
    }
    // where it runs onto or off a street deck, blend over ~10 m so it doesn't step
    const Y2 = out.map((p) => p.y);
    for (let k = 1; k < out.length - 1; k++) {
      if (out.slice(Math.max(0, k - 5), k + 6).every((p) => p.street === out[k].street)) continue;
      let a = 0, n = 0;
      for (let j = Math.max(0, k - 5); j <= Math.min(out.length - 1, k + 5); j++) { a += Y2[j]; n++; }
      out[k].y = a / n;
    }
    return out.map(({ x, y, z }) => ({ x, y, z }));
  },
  // real tracks running alongside the direction (dx, dz) within r metres of (x, z): the nearest point of each,
  // and how far it lies to the right of the point (negative: to the left), nearest first
  tracksNear(x, z, dx, dz, r = 7) {
    if (!this.trams || !this.trams.length) return [];
    const G = 30, best = new Map();
    for (let gi = Math.floor((x - r) / G); gi <= Math.floor((x + r) / G); gi++) for (let gj = Math.floor((z - r) / G); gj <= Math.floor((z + r) / G); gj++) {
      for (const [t, i] of this.tramGrid.get(gi * 100000 + gj) || []) {
        if (t.siding || t.tunnel) continue;
        const p = t.pts[i], q = t.pts[i + 1], ex = q.x - p.x, ez = q.z - p.z, L = Math.hypot(ex, ez) || 1e-9;
        if (Math.abs((ex * dx + ez * dz) / L) < 0.82) continue;           // crossing, not alongside
        const u = clamp(((x - p.x) * ex + (z - p.z) * ez) / (L * L), 0, 1), px = p.x + ex * u, pz = p.z + ez * u, d = Math.hypot(px - x, pz - z);
        if (d > r) continue;
        const prev = best.get(t);
        if (!prev || d < prev.d) best.set(t, { x: px, z: pz, y: lerp(p.y, q.y, u), d, off: (px - x) * -dz + (pz - z) * dx, t });
      }
    }
    return [...best.values()].sort((a, b) => a.d - b.d);
  },

  // the street's pair of tracks at (x, z) heading (dx, dz): the two nearest real tracks running alongside,
  // [left, right] (the same one twice where there is a single track), or null. Trams keep to the right one,
  // and the overhead wire hangs over both, so both choose the same way.
  trackPair(x, z, dx, dz, r = 7) {
    const c = this.tracksNear(x, z, dx, dz, r);
    if (!c.length) return null;
    const b = c.slice(1).find((t) => Math.abs(t.off - c[0].off) > 1.5 && Math.abs(t.off - c[0].off) < 6);
    if (!b) return [c[0], c[0]];
    return c[0].off < b.off ? [c[0], b] : [b, c[0]];
  },

  // the connected core of the street network for each mode: streets cut off from it (reached only by
  // service roads or footpaths in the real city, or one-way traps) get no stops
  markMain() {
    const N = this.nodes.length;
    // buses: the largest strongly connected component (Kosaraju, iterative)
    const order = [], seen = new Uint8Array(N);
    for (let s = 0; s < N; s++) {
      if (seen[s]) continue;
      const stack = [[s, 0]]; seen[s] = 1;
      while (stack.length) {
        const top = stack[stack.length - 1], n = this.nodes[top[0]];
        if (top[1] < n.adj.length) {
          const j = n.adj[top[1]++];
          if (this.canUse('bus', j.e, j.fwd) && !seen[j.to.id]) { seen[j.to.id] = 1; stack.push([j.to.id, 0]); }
        } else { order.push(top[0]); stack.pop(); }
      }
    }
    const comp = new Int32Array(N).fill(-1), size = [];
    for (let k = order.length - 1; k >= 0; k--) {
      const s = order[k];
      if (comp[s] >= 0) continue;
      const c = size.length; let cnt = 0; const st = [s]; comp[s] = c;
      while (st.length) {
        const u = this.nodes[st.pop()]; cnt++;
        for (const j of u.adj) if (this.canUse('bus', j.e, !j.fwd) && comp[j.to.id] < 0) { comp[j.to.id] = c; st.push(j.to.id); }
      }
      size.push(cnt);
    }
    const big = size.indexOf(Math.max(...size));
    // trams: track can be laid either way, so the largest connected piece of streets they can use
    const tc = new Int32Array(N).fill(-1), tsize = [];
    for (let s = 0; s < N; s++) {
      if (tc[s] >= 0) continue;
      const c = tsize.length; let cnt = 0; const st = [s]; tc[s] = c;
      while (st.length) {
        const u = this.nodes[st.pop()]; cnt++;
        for (const j of u.adj) if (this.canUse('tram', j.e, true) && tc[j.to.id] < 0) { tc[j.to.id] = c; st.push(j.to.id); }
      }
      tsize.push(cnt);
    }
    const tbig = tsize.indexOf(Math.max(...tsize));
    for (const e of this.edges) {
      e.mainRoad = comp[e.a.id] === big && comp[e.b.id] === big && this.canUse('bus', e, true) || (comp[e.a.id] === big && comp[e.b.id] === big && this.canUse('bus', e, false));
      e.mainTram = tc[e.a.id] === tbig && tc[e.b.id] === tbig && this.canUse('tram', e, true);
    }
  },

  // ---------- spatial index of street segments ----------
  indexEdges() {
    const G = this.G = 50, grid = this.grid = new Map();
    for (const e of this.edges) {
      if (e.tunnel) continue;
      const p = e.pts;
      for (let i = 0; i < p.length - 1; i++) {
        const n = Math.max(1, Math.ceil(Math.hypot(p[i + 1].x - p[i].x, p[i + 1].z - p[i].z) / (G / 2)));
        const seen = new Set();
        for (let k = 0; k <= n; k++) {
          const x = lerp(p[i].x, p[i + 1].x, k / n), z = lerp(p[i].z, p[i + 1].z, k / n);
          const key = Math.floor(x / G) * 100000 + Math.floor(z / G);
          if (seen.has(key)) continue; seen.add(key);
          let l = grid.get(key); if (!l) grid.set(key, l = []);
          l.push(e.id, i);
        }
      }
    }
  },

  // nearest point on a street to (x, z), within maxD: { e, s, x, z, d } or null. filter(e) can skip edges.
  nearestEdge(x, z, maxD = 30, filter = null) {
    const G = this.G, r = Math.ceil(maxD / G);
    const ci = Math.floor(x / G), cj = Math.floor(z / G);
    let best = null, bd = maxD * maxD;
    for (let di = -r; di <= r; di++) for (let dj = -r; dj <= r; dj++) {
      const l = this.grid.get((ci + di) * 100000 + cj + dj);
      if (!l) continue;
      for (let k = 0; k < l.length; k += 2) {
        const e = this.edges[l[k]], i = l[k + 1];
        if (filter && !filter(e)) continue;
        const a = e.pts[i], b = e.pts[i + 1], dx = b.x - a.x, dz = b.z - a.z, L2 = dx * dx + dz * dz || 1e-9;
        const t = clamp(((x - a.x) * dx + (z - a.z) * dz) / L2, 0, 1), px = a.x + dx * t, pz = a.z + dz * t;
        const d = (px - x) ** 2 + (pz - z) ** 2;
        if (d < bd) { bd = d; best = { e, s: e.poly.cum[i] + Math.sqrt(L2) * t, x: px, z: pz, d: Math.sqrt(d) }; }
      }
    }
    return best;
  },

  // ---------- routing ----------
  // may a vehicle of this mode drive along e (forward = from e.a to e.b)?
  canUse(mode, e, forward) {
    // (the limit is for new track: where real track runs trams do too, whatever bumps the ground has along it, as
    // over a railway or under an overpass, which the ground's heights don't know about; and where a save has track laid,
    // e.laid, though the ground has been graded anew since)
    if (mode === 'tram') return e.cls !== 0 && (e.track0 || e.tramOnly || e.laid || e.grade <= TRAM_MAX_GRADE);
    // stringing overhead wire (the 🚎 Wire tool): along any street a trolleybus or tram might take, either way
    if (mode === 'wire') return e.cls !== 0 && e.cls !== PED && !e.tunnel;
    if (e.cls === PED || e.cls === TRAMWAY) return false;
    return !(e.oneway && !forward);
  },
  edgeCost(mode, e, has) {
    let t = e.len / ROADS[e.cls][2];
    if (mode !== 'tram' && e.cls === 7) t *= 2;          // living streets: only if there's no other way
    if (mode === 'tram' && !has.track(e)) t *= 3;        // keep to the track that's there, as real tramways do
    if ((mode === 'trolley' || mode === 'wire') && !has.wire(e)) t *= 1.35;   // prefer existing wires
    return t;
  },

  // shortest drive from one point on a street to another: [{ e, s0, s1 }] (s1 < s0 = against the edge), or null.
  // dir (optional): true / false to set off along from.e forward / backward only (a tram can't turn round at a
  // stop, nor a bus). Trams don't turn sharper than a tram can at a junction (nor reverse through a switch), and nothing
  // turns back into the street it came along, or otherwise than the signs allow: so the search goes by the street
  // arrived on, not just the junction. spin: a bus may turn round on the spot (where there is no other way), or 'any'.
  // end: to arrive at to.e's stop going along it (true) or against it (false) only
  route(mode, from, to, has, dir, spin, end) {
    // has.require(e), if given, keeps the route to streets that pass it (trams: only where there is track)
    const req = has && has.require, use = (e, f) => this.canUse(mode, e, f) && (!req || req(e));
    const fwdOk = (e) => use(e, true), revOk = (e) => use(e, false);
    if (from.e === to.e) {
      if (to.s >= from.s && fwdOk(from.e) && dir !== false && end !== false) return [{ e: from.e, s0: from.s, s1: to.s }];
      if (to.s < from.s && revOk(from.e) && dir !== true && end !== true) return [{ e: from.e, s0: from.s, s1: to.s }];
    }
    const turns = mode === 'tram';
    // a state: at a junction, arrived along j (j.to is the junction); keyed by the junction, or for trams by the street too
    const key = (n, e, fwd) => (e ? e.id * 2 + (fwd ? 1 : 0) : -1 - n.id);
    const dist = new Map(), prev = new Map(), heap = new Heap(), goal = to;
    const H = (n) => Math.hypot(n.x - goal.x, n.z - goal.z) / 22;
    const fe = from.e;
    const start = (n, fwd, cost) => {
      const k = key(n, fe, fwd);
      if (cost < (dist.get(k) ?? Infinity)) { dist.set(k, cost); prev.set(k, null); heap.push(cost + H(n), { n, e: fe, fwd, k }); }
    };
    if (fwdOk(fe) && dir !== false) start(fe.b, true, this.edgeCost(mode, fe, has) * (fe.len - from.s) / (fe.len || 1));
    if (revOk(fe) && dir !== true) start(fe.a, false, this.edgeCost(mode, fe, has) * from.s / (fe.len || 1));
    const te = to.e;
    // may a tram that came along e (fwd: from e.a to e.b) go on along f? Not turning back more than ~120°; on the
    // real track up to ~150° (where the streets that carry it meet at a junction they don't follow its curves), and
    // at the very end of the real track it turns round (the loop real termini have, which the map doesn't)
    // (the same where the real track has no way on that isn't that sharp: the end of a loop the map drew as a point)
    const real = (x) => x.track0 || x.tramOnly;
    const tooSharp = (e, fwd, f, ffwd) => {
      if (f === e && ffwd !== fwd) return true;
      const u = this.leaveDir(e, !fwd), v = this.leaveDir(f, ffwd);
      return u[0] * v[0] + u[1] * v[1] > (real(e) && real(f) ? 0.87 : 0.5);          // (u points back the way it came)
    };
    const stuck = new Map();
    const noWayOn = (e, fwd) => {
      const k = e.id * 2 + (fwd ? 1 : 0);
      if (!stuck.has(k)) stuck.set(k, !(fwd ? e.b : e.a).adj.some((j) => real(j.e) && use(j.e, j.fwd) && !tooSharp(e, fwd, j.e, j.fwd)));
      return stuck.get(k);
    };
    // (a bus: not back the way it came, but for a dead end, nor into the other carriageway beside it)
    const sharp = (e, fwd, f, ffwd) => {
      if (turns) return tooSharp(e, fwd, f, ffwd) && !(real(e) && real(f) && noWayOn(e, fwd));
      if (spin === 'any') return false;
      if (this.banned(e, fwd ? e.b : e.a, f, true)) return true;
      if (spin) return false;
      if (f === e) return ffwd !== fwd;
      const u = this.leaveDir(e, !fwd), v = this.leaveDir(f, ffwd);
      return u[0] * v[0] + u[1] * v[1] > 0.94;
    };
    let bestEnd = null, bestCost = Infinity;
    const done = new Set();
    while (heap.size) {
      const st = heap.pop(), n = st.n;
      if (done.has(st.k)) continue;
      done.add(st.k);
      const dn = dist.get(st.k);
      if (dn + H(n) >= bestCost) break;
      // arriving on the target edge
      if (n === te.a && end !== false && fwdOk(te) && !sharp(st.e, st.fwd, te, true)) { const c = dn + this.edgeCost(mode, te, has) * to.s / (te.len || 1); if (c < bestCost) { bestCost = c; bestEnd = { st, fwd: true }; } }
      if (n === te.b && end !== true && revOk(te) && !sharp(st.e, st.fwd, te, false)) { const c = dn + this.edgeCost(mode, te, has) * (te.len - to.s) / (te.len || 1); if (c < bestCost) { bestCost = c; bestEnd = { st, fwd: false }; } }
      for (const j of n.adj) {
        if (!use(j.e, j.fwd) || sharp(st.e, st.fwd, j.e, j.fwd)) continue;
        const c = dn + this.edgeCost(mode, j.e, has), k = key(j.to, j.e, j.fwd);
        if (c < (dist.get(k) ?? Infinity)) { dist.set(k, c); prev.set(k, { st, j }); heap.push(c + H(j.to), { n: j.to, e: j.e, fwd: j.fwd, k }); }
      }
      if (done.size > 60000) break;
    }
    if (!bestEnd) return null;
    const out = [{ e: te, s0: bestEnd.fwd ? 0 : te.len, s1: to.s }];
    let st = bestEnd.st;
    for (;;) {
      const p = prev.get(st.k);
      if (!p) break;
      out.push({ e: p.j.e, s0: p.j.fwd ? 0 : p.j.e.len, s1: p.j.fwd ? p.j.e.len : 0 });
      st = p.st;
    }
    out.push({ e: fe, s0: from.s, s1: st.n === fe.b ? fe.len : 0 });
    out.reverse();
    return out.filter((p) => Math.abs(p.s1 - p.s0) > 0.01);
  },
  // the way a street leaves its a end (fwd) or its b end, over its first ~8 m
  leaveDir(e, fwd) {
    const k = fwd ? '_da' : '_db';
    if (!e[k]) {
      const n = fwd ? e.a : e.b, q = e.poly.at(fwd ? Math.min(8, e.len) : Math.max(0, e.len - 8)), l = Math.hypot(q.x - n.x, q.z - n.z) || 1;
      e[k] = [(q.x - n.x) / l, (q.z - n.z) / l];
    }
    return e[k];
  },

  // the points of an edge between s0 and s1 (either way round), with heights
  piecePoints(e, s0, s1) {
    const P = e.poly, out = [], fwd = s1 >= s0, lo = Math.min(s0, s1), hi = Math.max(s0, s1);
    const at = (s) => { const q = P.at(s); return { x: q.x, y: q.y, z: q.z }; };
    out.push(at(lo));
    for (let i = 1; i < e.pts.length - 1; i++) if (P.cum[i] > lo && P.cum[i] < hi) out.push({ x: e.pts[i].x, y: e.pts[i].y, z: e.pts[i].z });
    out.push(at(hi));
    return fwd ? out : out.reverse();
  },

  // ---------- the map on the ground ----------
  groundCanvas() {
    const W = Terrain.W, D = Terrain.D;
    const k = this.texScale = Math.min(4096 / W, 4096 / D, 1.5);
    const cv = document.createElement('canvas');
    cv.width = Math.ceil(W * k); cv.height = Math.ceil(D * k);
    const g = cv.getContext('2d');
    g.scale(k, k);
    this.paintGround(g, 0, 0, W, D);
    this.groundCv = cv;
    return cv;
  },
  // a sharper picture of the ground round (x0, z0)–(x0 + size, z0 + size), for the patch near the camera
  groundDetail(cv, x0, z0, size) {
    const g = cv.getContext('2d'), k = cv.width / size;
    g.setTransform(k, 0, 0, k, -x0 * k, -z0 * k);
    this.paintGround(g, x0, z0, size, size);
    g.setTransform(1, 0, 0, 1, 0, 0);
  },
  // the map on the ground in world metres: landuse, green, water, railways, building shadows, street undercoat
  paintGround(g, x0, z0, w, h) {
    const m = this.map;
    g.fillStyle = '#bfbaab'; g.fillRect(x0, z0, w, h);
    const poly = (rings, fill) => {
      g.beginPath();
      for (const r of rings) { g.moveTo(r[0] / 10, r[1] / 10); for (let i = 2; i < r.length; i += 2) g.lineTo(r[i] / 10, r[i + 1] / 10); g.closePath(); }
      g.fillStyle = fill; g.fill('evenodd');
    };
    const LU = { residential: '#c4beb1', commercial: '#c8beb6', retail: '#cabdb3', industrial: '#bab7b6', railway: '#b5b0a9' };
    for (const [kind, ...rings] of m.landuse) poly(rings, LU[kind] || '#e2ddd5');
    const GR = { park: '#8eab74', forest: '#6f8f5e', grass: '#9cb37f', pitch: '#86a86f', cemetery: '#90a77e' };
    for (const kind of ['grass', 'forest', 'cemetery', 'park', 'pitch']) for (const [kk, ...rings] of m.green) if (kk === kind) poly(rings, GR[kind]);
    g.lineCap = 'round'; g.lineJoin = 'round';
    const line = (f) => { g.beginPath(); g.moveTo(f[0] / 10, f[1] / 10); for (let i = 2; i < f.length; i += 2) g.lineTo(f[i] / 10, f[i + 1] / 10); g.stroke(); };
    // the banks (gravel and earth a few metres wide), then the water's bed: the water itself is drawn over it (see
    // Water), see-through at its edge, so the bed is dark and wet there
    const outline = (rings) => { g.beginPath(); for (const r of rings) { g.moveTo(r[0] / 10, r[1] / 10); for (let i = 2; i < r.length; i += 2) g.lineTo(r[i] / 10, r[i + 1] / 10); g.closePath(); } g.stroke(); };
    g.strokeStyle = '#9d9580';
    for (const [w, f] of m.waterLines) { g.lineWidth = w + (w >= 10 ? 7 : 3); line(f); }
    g.lineWidth = 7;
    for (const [, ...rings] of m.water) outline(rings);
    g.strokeStyle = '#4d6f72';
    for (const [w, f] of m.waterLines) { g.lineWidth = w; line(f); }
    for (const [, ...rings] of m.water) poly(rings, '#4d6f72');
    // railways
    // (not those up on bridges: the ground under them is what they cross)
    // (the bed: the tracks themselves are built on it, see buildRoads)
    for (const [fl, f] of m.rails) if (!(fl & 6)) { g.strokeStyle = '#8f8880'; g.lineWidth = fl & 1 ? 3 : 4; line(f); }
    // building shadows (soft, offset away from the sun)
    g.fillStyle = 'rgba(70,60,50,0.16)';
    for (const b of m.buildings) {
      const h = b[1] / 10, o = Math.min(8, h * 0.35);
      g.beginPath(); g.moveTo(b[2] / 10 + o, b[3] / 10 + o * 0.6);
      for (let i = 4; i < b.length; i += 2) g.lineTo(b[i] / 10 + o, b[i + 1] / 10 + o * 0.6);
      g.closePath(); g.fill();
    }
    // streets are drawn as surfaces (buildRoads); under them a soft grey, so far away they still read
    g.strokeStyle = '#8e8d89'; g.lineCap = 'round';
    for (const e of this.edges) {
      if (e.tunnel || e.cls === TRAMWAY) continue;
      g.beginPath(); g.moveTo(e.pts[0].x, e.pts[0].z); for (let i = 1; i < e.pts.length; i++) g.lineTo(e.pts[i].x, e.pts[i].z);
      g.lineWidth = e.width; g.stroke();
    }
  },

  // ---------- streets ----------
  // Streets as 3D surfaces laid on the ground (sharp at any zoom, unlike the ground texture): asphalt (paving in
  // pedestrian zones), raised pavements with kerbs either side, cut back at junctions, round patches so junctions
  // close up, dashed centre lines on two-way main roads, and bridges with a deck, parapets and piers.
  ROADS_NEAR: 1800,                // metres: streets drawn in full within this, plainer beyond
  TREES_NEAR: 1200,                // metres: trees in full within this, cruder out to 3.5 km
  buildRoads() {
    // one shade per rank (below), so that pieces of one rank overlapping at a junction can't flicker between two
    const ASPHALT = [0x676a6f, 0x676a6f, 0x676a6f, 0x676a6f, 0x6d7075, 0x6d7075, 0x6d7075, 0x86857f, 0xb9ad9a, 0x717376, 0x717376];
    const PAVE = 0xb5afa5, KERB = 0x9d988f, PAVING = 0xb9ad9a, SHOULDER = 0x8f8c86, CONCRETE = 0x9a958c;
    // everything with vertex colours, by rank: pedestrian zones, living streets, service roads and busways, streets
    // and main roads each in their own mesh, so where they overlap at a junction the bigger road is always drawn on
    // top and runs straight through; under them all the verges, so that a verge never covers another street
    // (and by tile, so the distant ones can be left out: see Lod)
    const tiles = new Map(), layer = () => ({ P: [], C: [], I: [], G: [] });
    let RANKS, M, B, SH, RL;
    const useTile = (x, z) => {
      const k = Lod.tileOf(x, z);
      let t = tiles.get(k);
      if (!t) tiles.set(k, t = { R: [layer(), layer(), layer(), layer(), layer()], S: layer(), M: { P: [], I: [] }, L: { P: [], U: [], I: [] } });
      RANKS = t.R; M = t.M; SH = t.S; RL = t.L; B = RANKS[0];   // M: lane markings, SH: verges, RL: railings
    };
    useTile(0, 0);
    const rank = (cls) => (cls <= 3 ? 4 : cls <= 6 ? 3 : cls === 9 || cls === 10 ? 2 : cls === 7 ? 1 : 0);
    const boxes = [], cols = [], tapers = [];       // piers and posts, instanced: [x, y, z, height, angle, across, along, colour]
    const col = new THREE.Color();
    // g: the vertex lies on the ground, and takes the ground's normal (the same for every piece over that spot)
    const push = (x, y, z, g = 0) => { B.P.push(x, y, z); B.C.push(col.r, col.g, col.b); B.G.push(g); };
    // Streets on the ground are laid on it point by point rather than level across: a slope across the street can't
    // cut into its edge, and where pieces overlap (at junctions) they lie in one surface and look like one. A deck is
    // level across, but never below the ground (near its ends, where it comes down to the ground)
    const gy = (x, z) => Terrain.height(x, z);
    // (on the ground a street lies on its own profile, but where the ground is higher (the strip of a more important
    // street it runs into or alongside, as the two halves of a dual carriageway) on that, so the two join)
    // (where it runs onto another street at a junction, on the ground there, which is that street's surface: so the
    // two join without a step even where that one climbs across it)
    // (and where it runs into a tunnel, on into the hillside, not up over the mouth)
    const yAt = (p, x, z) => (p.m ? p.y : p.j ? gy(x, z) : p.g || p.b ? Math.max(p.y, gy(x, z)) : p.y);
    // the sideways (right-hand) direction at point i; ends.a / ends.b replace it at the first / last point (mitred
    // joins where two streets meet end to end, already scaled for the corner)
    const norm = (pts, i, ends) => {
      if (ends && i === 0 && ends.a) return ends.a;
      if (ends && i === pts.length - 1 && ends.b) return ends.b;
      if (pts[i].nrm) return pts[i].nrm;                 // (a point laid along a deck: the deck's own)
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      let dx = b.x - a.x, dz = b.z - a.z; const L = Math.hypot(dx, dz) || 1;
      return [-dz / L, dx / L];
    };
    // where a street widens or narrows into the next one (p.dw: how much its half-width p.hw grows by at p; see widens):
    // offset o there: its surface stretched, what lies beside it moved out
    const wideAt = (p, o) => (!p.dw ? o : Math.abs(o) <= p.hw + 0.01 ? o * (1 + p.dw / p.hw) : o + Math.sign(o) * p.dw);
    // a horizontal strip from offset o1 to o2 (right of the line), at height lift above the points; down: facing down.
    // Points on the ground (p.g): lift above the ground under each vertex, in columns at most 4 m apart.
    const flatStrip = (pts, o1, o2, lift, hex, down = false, ends = null) => {
      col.setHex(hex);
      const g = !!(pts[0] && pts[0].g), dr = g || (!down && !!(pts[0] && pts[0].b));
      const nc = dr ? Math.max(1, Math.ceil((o2 - o1) / 4)) : 1, w = nc + 1, base = B.P.length / 3;
      pts.forEach((p, i) => {
        const [rx, rz] = norm(pts, i, ends);
        for (let k = 0; k <= nc; k++) {
          const o = wideAt(p, o1 + (o2 - o1) * k / nc), x = p.x + rx * o, z = p.z + rz * o, y = down ? p.y : yAt(p, x, z);
          // (lit as the ground is only where it lies on it: over a drop in the ground under its edge, as its own)
          push(x, y + lift, z, g && y - gy(x, z) < 0.05 ? 1 : 0);
        }
      });
      for (let i = 0; i < pts.length - 1; i++) for (let k = 0; k < nc; k++) {
        const a = base + i * w + k, b = a + 1, c = a + w, d = c + 1;
        if (down) B.I.push(a, c, b, b, c, d); else B.I.push(a, b, c, b, d, c);
      }
    };
    // a vertical face at offset o, from height y1 to y2 above the points (on the ground: above the ground there), seen
    // from both sides
    const wall = (pts, o, y1, y2, hex, ends = null) => {
      col.setHex(hex);
      const base = B.P.length / 3, g = !!(pts[0] && pts[0].g);
      // (each face with vertices of its own: shared, the two faces' normals would cancel out and leave it unlit)
      for (let f = 0; f < 2; f++) pts.forEach((p, i) => {
        const [rx, rz] = norm(pts, i, ends), u = wideAt(p, o), x = p.x + rx * u, z = p.z + rz * u, y = p.g ? yAt(p, x, z) : p.y;
        push(x, y + y2, z); push(x, y + y1, z);
      });
      const back = base + 2 * pts.length;
      for (let i = 0; i < pts.length - 1; i++) { const k = base + 2 * i, j = back + 2 * i; B.I.push(k, k + 1, k + 2, k + 1, k + 3, k + 2, j, j + 2, j + 1, j + 1, j + 2, j + 3); }
    };
    // a retaining wall along the outer edge (offset o) of a street on the ground, from its top (top above the street)
    // down to the ground, wherever the ground there is well below the street: where the strip of a lower street
    // runs under its edge (see grade())
    const edgeWall = (pts, o, top, hex, ends = null) => {
      col.setHex(hex);
      const sd = Math.sign(o), foot = [], need = [];
      pts.forEach((p, i) => {
        const [rx, rz] = norm(pts, i, ends), u = wideAt(p, o), x = p.x + rx * u, z = p.z + rz * u;
        // (its foot as low as the ground a few metres out, and a little into it: the ground's 2.5 m triangles
        // never show a gap under it)
        let f = gy(x, z);
        for (const t of [1.25, 2.5, 3.75, 5]) f = Math.min(f, gy(x + rx * sd * t, z + rz * sd * t));
        f -= 0.8;
        foot.push([x, f, z]); need.push(p.y + top - f > 1.3);
      });
      for (let i = 0; i < pts.length; i++) {
        if (!need[i] && !need[i - 1] && !need[i + 1]) continue;
        const run0 = i;
        while (i + 1 < pts.length && (need[i] || need[i + 1] || need[i + 2])) i++;
        if (i === run0) continue;
        const n = i - run0 + 1;
        // (the ground beside it drops in slanting triangles up to LEDGE wide, a row of teeth: so the wall stands out
        // beyond them, as far as the lower street leaves room, with a ledge on top)
        const LEDGE = 3.6, out = [];
        for (let k = run0; k <= i; k++) {
          const [rx, rz] = norm(pts, k, ends), [x, , z] = foot[k];
          let t = 0;
          for (; t < LEDGE; t += 0.2) {
            const X = x + rx * sd * (t + 0.2), Z = z + rz * sd * (t + 0.2), ne = this.nearestEdge(X, Z, 14, (e) => road(e) && !e.bridge && e.cls !== PED);
            if (ne && ne.d < ne.e.width / 2 + 0.25) break;
          }
          out.push(t);
        }
        const room = out.map((_, k) => Math.min(...out.slice(Math.max(0, k - 2), k + 3)) * Math.min(1, Math.min(k, n - 1 - k) / 1.5));
        const wallAt = [];
        for (let k = run0; k <= i; k++) {
          const [rx, rz] = norm(pts, k, ends), t = room[k - run0], [x, fy, z] = foot[k], X = x + rx * sd * t, Z = z + rz * sd * t;
          wallAt.push([x, z, X, Z, yAt(pts[k], x, z) + top, Math.min(fy, gy(X, Z) - 0.8)]);
        }
        const lid = B.P.length / 3;
        for (const [x, z, X, Z, y] of wallAt) { push(x, y - 0.02, z); push(X, y - 0.02, Z); }
        for (let k = 0; k < n - 1; k++) { const a = lid + 2 * k; if (sd > 0) B.I.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); else B.I.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
        const base = B.P.length / 3;
        for (let f = 0; f < 2; f++) for (const [, , x, z, y, fy] of wallAt) { push(x, y, z); push(x, Math.min(fy, y), z); }
        const back = base + 2 * n;
        for (let k = 0; k < n - 1; k++) { const a = base + 2 * k, b = back + 2 * k; B.I.push(a, a + 1, a + 2, a + 1, a + 3, a + 2, b, b + 2, b + 1, b + 1, b + 2, b + 3); }
      }
    };
    // a pavement's end closed off: a face across it at point i, from offset o1 to o2, seen from both sides
    const endWall = (pts, i, o1, o2) => {
      col.setHex(KERB);
      const p = pts[i], [rx, rz] = norm(pts, i), base = B.P.length / 3;
      for (let f = 0; f < 2; f++) for (const q of [o1, o2]) {
        const o = wideAt(p, q), x = p.x + rx * o, z = p.z + rz * o, y = yAt(p, x, z);
        push(x, y + 0.3, z); push(x, y - 0.15, z);
      }
      B.I.push(base, base + 1, base + 2, base + 1, base + 3, base + 2, base + 4, base + 6, base + 5, base + 5, base + 6, base + 7);
    };
    // a vertical face along points on the ground (x, z), from y1 to y2 above it (deck: above their own heights y),
    // seen from both sides
    const groundWall = (pts, y1, y2, deck = false, h = gy) => {
      col.setHex(KERB);
      const base = B.P.length / 3;
      for (let f = 0; f < 2; f++) for (const p of pts) { const y = deck ? p.y : h(p.x, p.z); push(p.x, y + y2, p.z); push(p.x, y + y1, p.z); }
      const back = base + 2 * pts.length;
      for (let i = 0; i < pts.length - 1; i++) { const k = base + 2 * i, j = back + 2 * i; B.I.push(k, k + 1, k + 2, k + 1, k + 3, k + 2, j, j + 2, j + 1, j + 1, j + 2, j + 3); }
    };
    // a flat outline filled in (it may be concave), each triangle turned to face up
    const fan = (c, ring, hex) => {
      col.setHex(hex);
      const base = B.P.length / 3;
      for (const p of ring) push(p.x, p.y, p.z);
      let tris;
      try { tris = THREE.ShapeUtils.triangulateShape(ring.map((p) => new THREE.Vector2(p.x, p.z)), []); } catch { tris = []; }
      if (!tris.length) { push(c.x, c.y, c.z); tris = ring.map((_, k) => [ring.length, k, (k + 1) % ring.length]); }
      for (const [i, j, k] of tris) {
        const p = B.P, P = (n) => [p[3 * (base + n)], p[3 * (base + n) + 2]];
        const [ax, az] = P(i), [bx, bz] = P(j), [cx, cz] = P(k);
        const up = (bz - az) * (cx - ax) - (bx - ax) * (cz - az) > 0;
        B.I.push(base + i, base + (up ? j : k), base + (up ? k : j));
      }
    };
    // the same on the ground: the outline cut into the squares of a 3 m grid, each piece laid on the ground
    const FILL = 3;
    const clipSide = (poly, inside, cross) => {
      const out = [];
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i], b = poly[(i + 1) % poly.length], ia = inside(a), ib = inside(b);
        if (ia) out.push(a);
        if (ia !== ib) out.push(cross(a, b));
      }
      return out;
    };
    const atX = (X) => (a, b) => ({ x: X, z: a.z + (b.z - a.z) * (X - a.x) / (b.x - a.x) });
    const atZ = (Z) => (a, b) => ({ x: a.x + (b.x - a.x) * (Z - a.z) / (b.z - a.z), z: Z });
    const fill = (ring, hex, lift, h = gy) => {
      col.setHex(hex);
      let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
      for (const p of ring) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z); }
      for (let gx = Math.floor(x0 / FILL) * FILL; gx < x1; gx += FILL) {
        const strip = clipSide(clipSide(ring, (p) => p.x >= gx, atX(gx)), (p) => p.x <= gx + FILL, atX(gx + FILL));
        if (strip.length < 3) continue;
        for (let gz = Math.floor(z0 / FILL) * FILL; gz < z1; gz += FILL) {
          const piece = clipSide(clipSide(strip, (p) => p.z >= gz, atZ(gz)), (p) => p.z <= gz + FILL, atZ(gz + FILL));
          if (piece.length < 3) continue;
          let tris;
          try { tris = THREE.ShapeUtils.triangulateShape(piece.map((p) => new THREE.Vector2(p.x, p.z)), []); } catch { tris = []; }
          const base = B.P.length / 3;
          for (const p of piece) { const y = h(p.x, p.z); push(p.x, y + lift, p.z, y > gy(p.x, p.z) + 0.1 ? 2 : 1); }
          for (const [i, j, k] of tris) {
            const a = piece[i], b = piece[j], c = piece[k], up = (b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z) > 0;
            B.I.push(base + i, base + (up ? j : k), base + (up ? k : j));
          }
        }
      }
    };
    // where two streets of different widths meet end to end, the narrower widens to the other's width gradually (or, if
    // it is a bridge, the wider one narrows): street end (key) -> [how much its half-width changes by there, over how far]
    const widens = new Map();
    const widening = (e, s) => {
      let dw = 0;
      for (const [k, d] of [[e.id * 2, s], [e.id * 2 + 1, e.len - s]]) { const t = widens.get(k); if (t && d < t[1]) { const u = 1 - d / t[1]; dw += t[0] * u * u * (3 - 2 * u); } }
      return dw;
    };
    const halfAt = (e, s) => e.width / 2 + (e.bridge ? 0 : widening(e, s));
    // two arms a and b that carry on into each other: the taper goes on the narrower, or if that is a bridge, on the
    // wider; 25 m for each metre either side, as far as there is room
    const widenEnd = (a, b, room) => {
      const [N, W] = a.e.width <= b.e.width ? [a, b] : [b, a], T = !N.e.bridge ? N : !W.e.bridge ? W : null, dw = (W.e.width - N.e.width) / 2;
      if (!T || dw < 0.05 || N.e.cls === PED || W.e.cls === PED) return;
      const k = T.e.id * 2 + (T.atA ? 0 : 1), l = Math.min(clamp(25 * dw, 12, 80), room(T)), was = widens.get(k);
      if (l > 1 && !(was && Math.abs(was[0]) >= dw)) { widens.set(k, [T === N ? dw : -dw, l]); T.w = T.e.width / 2 + widens.get(k)[0]; }
    };
    // the street's points every 4 m, from distance s0 to s1 along it (g: on the ground, not up on a bridge)
    const dense = (e, s0 = 0, s1 = e.len) => {
      const out = [], step = 4, n = Math.max(1, Math.ceil((s1 - s0) / step)), at = [s0];
      for (let k = 1; k <= n; k++) {
        // (closer together round a bend: at most 4 degrees from one to the next, but not under half a metre)
        const a = at[at.length - 1], b = s0 + (s1 - s0) * k / n, p = e.poly.at(a), m = e.poly.at((a + b) / 2), q = e.poly.at(b);
        const bend = (u, v) => Math.acos(clamp(u.dx * v.dx + u.dz * v.dz, -1, 1));
        const c = Math.max(1, Math.min(Math.ceil((bend(p, m) + bend(m, q)) / 0.07), Math.floor((b - a) / 0.5)));
        for (let i = 1; i <= c; i++) at.push(a + (b - a) * i / c);
      }
      for (const s of at) {
        const q = e.poly.at(s);
        // (j: on another street's strip at a junction (e.held), so on the ground there: only where it is held, never
        // at an end that merely meets a deck or carries on into the next piece of the same street)
        const h = e.held, j = !!h && ((h[0] > 0 && s < h[0] + 1) || (h[1] > 0 && s > e.len - h[1] - 1));
        out.push(e.bridge ? { x: q.x, z: q.z, y: q.y, b: true } : { x: q.x, z: q.z, y: this.profY(e, s), g: true, m: this.atMouth(e, s), j, hw: e.width / 2, dw: widening(e, s) });
      }
      return out;
    };
    const lift = () => 0.15;
    const road = (e) => !e.tunnel && e.cls !== TRAMWAY;
    // pavements: not along motorways and trunk roads, nor on one-way carriageways of main roads (slip roads,
    // roundabouts, dual carriageways: their footpaths are off beyond the verge)
    const hasPavement = (e) => e.cls >= 2 && e.cls <= 7 && !(e.oneway && e.cls <= 3);
    // the stretches of one side of a street where a pavement fits: not on another street or a junction, not on tram track
    const paveRuns = (e, side, s0, s1) => {
      const w = e.width / 2, runs = [], n = Math.max(1, Math.ceil((s1 - s0) / 3));
      // (only what is at the street's own level: not a street, a junction or a track under a bridge, nor a bridge
      // over the street)
      const lvl = (f, s) => (f.bridge ? f.poly.at(s).y : this.profY(f, s));
      const nearAt = (x, z, y) => {
        const skip = new Set([e]);
        for (let k = 0; k < 4; k++) {
          const ne = this.nearestEdge(x, z, 14, (f) => !skip.has(f) && road(f) && f.cls !== PED);
          if (!ne || Math.abs(lvl(ne.e, ne.s) - y) < 2.5) return ne;
          skip.add(ne.e);
        }
        return null;
      };
      let start = null, last = null;
      for (let k = 0; k <= n; k++) {
        const s = s0 + (s1 - s0) * k / n, q = e.poly.at(s), o = side * (w + widening(e, s) + 1.1), x = q.x - q.dz * o, z = q.z + q.dx * o, y = lvl(e, s);
        const ne = nearAt(x, z, y);
        const ok = !(ne && ne.d < ne.e.width / 2 + 0.9) && !inJunction(x, z, y) && this.houseAt(x, z, this.open) < 0 && !this.tracksNear(x, z, q.dx, q.dz, 2.2).some((t) => !(Math.abs(t.y - y) > 2.5));
        if (ok) { if (start === null) start = s; last = s; }
        if ((!ok || k === n) && start !== null) { if (last - start >= 8) runs.push([start, last]); start = null; }
      }
      return runs;
    };
    const roadsAt = (n) => n.adj.filter((j) => road(j.e));
    // ---------- junctions ----------
    // Where three or more streets meet (or two at a sharp angle), each is cut back to where its corners with its
    // neighbours end, and the gap is filled with one junction surface; where two meet end to end, the two strips are
    // mitred into each other. A corner between two streets is rounded as kerbs are built, the tighter the smaller the
    // street, and the pavement (or the verge) goes round it; along the straight side of a T it carries straight on.
    const key = (e, atA) => e.id * 2 + (atA ? 0 : 1);
    const trim = new Map(), miter = new Map(), junctions = [], mitred = [];
    // where each side of a street's pavement starts at a junction (key -> { side: [metres from the node, whether a
    // corner's pavement carries on from it there] }; side as offsets go: 1 right of the street's way, -1 left), the
    // pieces round the corners and across the straight sides, and the straight sides of junctions out on a deck
    // (where the deck's edge is carried across from one street's to the next's)
    const paveFrom = new Map(), vergeFrom = new Map(), cornerPieces = [], deckJoins = [];
    const ground = (e, x, z, s) => (e.bridge ? e.poly.at(s).y : this.profY(e, s));
    // the height of a junction's surface on the ground: that of its streets near by (the ground may be dug away beside
    // one, for a lower street), or the ground where it is higher
    const surfaceOf = (arms) => {
      const L = arms.map((a) => {
        const l = [], len = Math.min(a.e.len, 36), n = Math.ceil(len / 2), held = a.e.held ? a.e.held[a.atA ? 0 : 1] : 0;
        for (let k = 0; k <= n; k++) { const d = len * k / n, s = a.atA ? d : a.e.len - d, q = a.e.poly.at(s); l.push({ x: q.x, z: q.z, y: this.profY(a.e, s), held: held > 0 && d < held + 1 }); }
        return l;
      });
      return (x, z) => {
        const g = gy(x, z);
        let sum = 0, tot = 0;
        L.forEach((l, i) => {
          let best = Infinity, y = 0, on = 1;
          for (let k = 1; k < l.length; k++) {
            const a = l[k - 1], b = l[k], ex = b.x - a.x, ez = b.z - a.z, t = clamp(((x - a.x) * ex + (z - a.z) * ez) / (ex * ex + ez * ez || 1e-9), 0, 1);
            const d = Math.hypot(a.x + ex * t - x, a.z + ez * t - z);
            if (d < best) { best = d; on = a.held && b.held ? 0.05 : 1; y = on < 1 ? g : lerp(a.y, b.y, t); }
          }
          const o = Math.max(0, best - arms[i].w - 1) + 0.1, w = on / (o * o);
          sum += w * y; tot += w;
        });
        return Math.max(g, sum / tot);
      };
    };
    const inside = (r, x, z) => {
      let c = false;
      for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        const a = r[i], b = r[j];
        if ((a.z > z) !== (b.z > z) && x < (b.x - a.x) * (z - a.z) / (b.z - a.z) + a.x) c = !c;
      }
      return c;
    };
    // an outline that crosses itself can't be filled: then leave out the points where kerbs meet, or failing that
    // take the hull of the corners
    const crosses = (r) => {
      const n = r.length, side = (a, b, c) => (c.z - a.z) * (b.x - a.x) - (b.z - a.z) * (c.x - a.x);
      for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {
        if (i === 0 && j === n - 1) continue;
        const a = r[i], b = r[i + 1], c = r[j], d = r[(j + 1) % n];
        const d1 = side(c, d, a), d2 = side(c, d, b), d3 = side(a, b, c), d4 = side(a, b, d);
        if (d1 * d2 < 0 && d3 * d4 < 0) return true;
      }
      return false;
    };
    const hull = (pts) => {
      const p = [...pts].sort((a, b) => a.x - b.x || a.z - b.z), cr = (o, a, b) => (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x);
      const lo = [], hi = [];
      for (const q of p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
      for (const q of p.reverse()) { while (hi.length >= 2 && cr(hi[hi.length - 2], hi[hi.length - 1], q) <= 0) hi.pop(); hi.push(q); }
      return lo.slice(0, -1).concat(hi.slice(0, -1));
    };
    const untangle = (r) => {
      if (r.length < 4 || !crosses(r)) return r;
      const corners = r.filter((p) => !p.kerb);
      return corners.length >= 3 && !crosses(corners) ? corners : hull(corners);
    };
    // a point o metres out beyond an arm's kerb on side sd (1: towards the next arm round, -1: the one before), d metres
    // out from the node
    const kerbAt = (a, d, sd, o = 0) => {
      const s = a.atA ? d : a.e.len - d, q = a.e.poly.at(s), ox = a.atA ? q.dx : -q.dx, oz = a.atA ? q.dz : -q.dz, w = halfAt(a.e, s) + o;
      // (and the street's height there, for a corner out on a deck)
      return { x: q.x - oz * w * sd, z: q.z + ox * w * sd, y: ground(a.e, q.x, q.z, s) };
    };
    // a rounded corner's kerb (o = 0), or the back of its pavement or verge (o metres out): from a's kerb, sa along it,
    // round to b's, sb along it. On the circle that touches both kerbs (as straight lines from the node), its ends put
    // where the streets' own kerbs are there, the difference spread along it
    const arcOf = (n, c, o) => {
      const { a, b, R, phi } = c, r = Math.max(0, R - o), N = Math.max(3, Math.ceil((Math.PI - phi) / 0.2));
      const cx = n.x - a.uz * (a.w + R) + a.ux * c.sa, cz = n.z + a.ux * (a.w + R) + a.uz * c.sa, t0 = a.ang - Math.PI / 2;
      const pts = [];
      for (let k = 0; k <= N; k++) { const t = t0 - (Math.PI - phi) * k / N; pts.push({ x: cx + r * Math.cos(t), z: cz + r * Math.sin(t) }); }
      const A = kerbAt(a, c.sa, 1, o), Bk = kerbAt(b, c.sb, -1, o), ax = A.x - pts[0].x, az = A.z - pts[0].z, bx = Bk.x - pts[N].x, bz = Bk.z - pts[N].z;
      return pts.map((p, k) => ({ x: p.x + ax * (1 - k / N) + bx * k / N, z: p.z + az * (1 - k / N) + bz * k / N }));
    };
    const mitre = (a, b) => {
      for (const [A, Bm] of [[a, b], [b, a]]) {
        let tx = A.atA ? A.ux - Bm.ux : Bm.ux - A.ux, tz = A.atA ? A.uz - Bm.uz : Bm.uz - A.uz;
        const L = Math.hypot(tx, tz) || 1; tx /= L; tz /= L;
        const dx = A.atA ? A.ux : -A.ux, dz = A.atA ? A.uz : -A.uz, k = 1 / Math.max(0.5, tx * dx + tz * dz);
        miter.set(key(A.e, A.atA), [-tz * k, tx * k]);
      }
    };
    // where a street forks (a slip road leaving or joining): the two arms that are one carriageway running through, the
    // other branching off it at a small angle; or null
    const throughOf = (arms) => {
      if (arms.length !== 3 || arms.some((a) => a.e.cls === PED)) return null;
      const dot = (a, b) => a.ux * b.ux + a.uz * b.uz;
      for (let i = 0; i < 3; i++) {
        const T = arms[i], [p, q] = arms.filter((a) => a !== T);
        if (p.e === q.e || T.e === p.e || T.e === q.e || dot(p, q) < 0.85 || dot(T, p) > -0.85 || dot(T, q) > -0.85) continue;
        return [T, Math.abs(p.w - q.w) > 0.05 ? (p.w > q.w ? p : q) : dot(T, p) < dot(T, q) ? p : q];
      }
      return null;
    };
    for (const n of this.nodes) {
      const js = roadsAt(n);
      if (js.length < 2) continue;
      const arms = js.map((j) => {
        const e = j.e, atA = j.fwd, s = atA ? Math.min(6, e.len / 2) : Math.max(e.len - 6, e.len / 2), q = e.poly.at(s);
        let ux = q.x - n.x, uz = q.z - n.z; const L = Math.hypot(ux, uz) || 1; ux /= L; uz /= L;
        return { e, atA, ux, uz, w: e.width / 2, ang: Math.atan2(uz, ux), max: Math.min(e.len * 0.45, 30), pave: hasPavement(e), verge: !hasPavement(e) && e.cls !== PED };
      });
      if (arms.length === 2 && arms[0].e !== arms[1].e && arms[0].ux * -arms[1].ux + arms[0].uz * -arms[1].uz > 0.2) {
        // a bend or a change of street: one mitred join
        mitre(arms[0], arms[1]);
        mitred.push([n, arms[0], arms[1]]);
        continue;
      }
      arms.sort((a, b) => a.ang - b.ang);
      const m = arms.length, air = arms.some((a) => a.e.bridge);
      // (the kerb on the straight side of a T, or outside a merging lane, runs on without a step)
      const through = throughOf(arms);
      if (through) widenEnd(...through, (T) => T.e.len / 2);
      else for (let i = 0; i < m; i++) {
        const a = arms[i], b = arms[(i + 1) % m], phi = (b.ang - a.ang + 2 * Math.PI) % (2 * Math.PI);
        if (a.e !== b.e && phi >= Math.PI - 0.2 && phi < Math.PI + 0.6) widenEnd(a, b, (T) => T.e.len / 2);
      }
      // the corners, each between an arm and the next one round: rounded (round), across the straight side of a T or
      // round the outside of a bend (straight), or where the two meet at a sharp angle, or up on a deck (sharp)
      const cs = arms.map((a, i) => {
        const b = arms[(i + 1) % m];
        let phi = b.ang - a.ang; if (phi <= 0) phi += 2 * Math.PI;
        const c = { a, b, phi, kind: phi >= Math.PI - 0.2 ? 'straight' : 'sharp' };
        if (!air && phi > 0.45 && phi < Math.PI - 0.2 && a.e.cls !== PED && b.e.cls !== PED) {
          const co = Math.cos(phi), si = Math.sin(phi);
          // (no bigger than lets the curve end well within either street)
          const R = Math.min(CORNER_R[a.e.cls], CORNER_R[b.e.cls], ((a.max - 0.5) * si - b.w - a.w * co) / (1 + co), ((b.max - 0.5) * si - a.w - b.w * co) / (1 + co));
          if (R >= 1) Object.assign(c, { kind: 'round', R, sa: (b.w + R + (a.w + R) * co) / si, sb: (a.w + R + (b.w + R) * co) / si });
        }
        return c;
      });
      // each arm cut back past the corners either side of it
      for (let i = 0; i < m; i++) {
        const a = arms[i];
        let t = 0;
        for (const [c, along] of [[cs[(i + m - 1) % m], 'sb'], [cs[i], 'sa']]) {
          if (c.kind === 'round') { t = Math.max(t, c[along]); continue; }
          const b = c.a === a ? c.b : c.a;
          if (b === a) continue;
          const co = clamp(a.ux * b.ux + a.uz * b.uz, -1, 1), sn = Math.sqrt(1 - co * co);
          t = Math.max(t, sn < 0.25 ? a.w + b.w : (b.w + a.w * co) / sn);
        }
        a.t = clamp(t + 0.3, 1, a.max);
        trim.set(key(a.e, a.atA), a.t);
      }
      // (the carriageway running through a fork isn't cut back: it meets itself at the node, the branch joining it)
      if (through) { mitre(...through); for (const a of through) trim.set(key(a.e, a.atA), 0); }
      // the junction surface: round the trimmed ends in order, in the biggest street's surface (corners where the
      // strips really end, on a curving street too; between two neighbours the corner's kerb, or the point where their
      // kerbs meet, so the surface doesn't cut across the ground in the wedge between them)
      const ring = [];
      for (const a of arms) {
        const s = a.atA ? a.t : a.e.len - a.t, q = a.e.poly.at(s), ox = a.atA ? q.dx : -q.dx, oz = a.atA ? q.dz : -q.dz;
        const w = halfAt(a.e, s);
        a.c = [-1, 1].map((sd) => ({ x: q.x - oz * w * sd, z: q.z + ox * w * sd, ox, oz }));
      }
      for (let i = 0; i < m; i++) {
        const c = cs[i], a = c.a, b = c.b;
        for (const p of a.c) ring.push({ x: p.x, z: p.z, y: ground(a.e, p.x, p.z, a.atA ? a.t : a.e.len - a.t) + 0.15 });
        if (c.kind === 'round') {
          c.kerb = arcOf(n, c, 0);
          for (const p of c.kerb) ring.push({ x: p.x, z: p.z, y: Terrain.height(p.x, p.z) + 0.15, kerb: true });
          continue;
        }
        if (m < 2 || b === a) continue;
        // kerb lines back from a's left corner and b's right corner towards the node: Ca - s·oa = Cb - r·ob
        const A = a.c[1], Bc = b.c[0], den = -A.ox * Bc.oz + A.oz * Bc.ox;
        if (Math.abs(den) < 0.05) continue;
        const dx = Bc.x - A.x, dz = Bc.z - A.z;
        const sA = (dx * Bc.oz - Bc.ox * dz) / den, rB = (A.oz * dx - A.ox * dz) / den;
        if (sA > 0.3 && rB > 0.3 && sA < a.t && rB < b.t) {
          const x = A.x - A.ox * sA, z = A.z - A.oz * sA;
          ring.push({ x, z, y: (a.e.bridge || b.e.bridge) ? ground(a.e, x, z, a.atA ? a.t - sA : a.e.len - a.t + sA) + 0.15 : Terrain.height(x, z) + 0.15, kerb: true });
        }
      }
      const top = arms.reduce((p, a) => (a.e.cls < p.cls ? a.e : p), arms[0].e);
      const cy = ring.reduce((p, q) => p + q.y, 0) / ring.length, onGround = !air, outline = untangle(ring);
      const surf = onGround ? surfaceOf(arms) : gy;
      junctions.push({ c: { x: n.x, z: n.z, y: onGround ? n.y + 0.15 : cy }, ring: outline, top, g: onGround, surf });
      // the pavements and verges at the corners (only where the outline kept its kerbs: otherwise the pavements just
      // stop short of the junction, as at a sharp corner)
      const whole = outline === ring;
      // (out on a deck: where two decks meet along a straight side, the edge is carried across between them)
      if (air) for (const c of cs) if (c.kind === 'straight' && c.a.e.bridge && c.b.e.bridge && c.a.e !== c.b.e) deckJoins.push(c);
      const startOf = (a, c, along) => (whole && c.kind === 'round' ? [c[along], c.a.pave || c.b.pave] : whole && c.kind === 'straight' && c.a.pave && c.b.pave && c.phi < Math.PI + 1.2 ? [a.t, true] : [a.t + 0.4, false]);
      for (let i = 0; i < m; i++) {
        const a = arms[i], next = startOf(a, cs[i], 'sa'), prev = startOf(a, cs[(i + m - 1) % m], 'sb');
        paveFrom.set(key(a.e, a.atA), { [a.atA ? 1 : -1]: next, [a.atA ? -1 : 1]: prev });
        const from = (c, along) => (whole && c.kind === 'round' ? Math.max(0, c[along] - 0.3) : 0);
        vergeFrom.set(key(a.e, a.atA), { [a.atA ? 1 : -1]: from(cs[i], 'sa'), [a.atA ? -1 : 1]: from(cs[(i + m - 1) % m], 'sb') });
      }
      if (!whole) continue;
      for (const c of cs) {
        const { a, b } = c;
        // (none across a tram track running alongside)
        if (c.kind === 'straight') { const p = kerbAt(a, a.t, 1, 1.1), q = kerbAt(b, b.t, -1, 1.1), u = CURVE.unit(p, q); if ([0, 0.5, 1].some((f) => this.tracksNear(lerp(p.x, q.x, f), lerp(p.z, q.z, f), u.x, u.z, 2.5).some((t) => Math.abs(t.y - n.y) < 2.5))) continue; }
        if (c.kind === 'round' && (a.pave || b.pave)) cornerPieces.push({ x: n.x, z: n.z, surf, pave: true, inner: c.kerb, outer: arcOf(n, c, 2.2), open: [a.pave, b.pave] });
        else if (c.kind === 'round' && (a.verge || b.verge)) cornerPieces.push({ x: n.x, z: n.z, surf, pave: false, inner: c.kerb, outer: arcOf(n, c, 1) });
        else if (c.kind === 'straight' && a.pave && b.pave && c.phi < Math.PI + 1.2) {
          cornerPieces.push({ x: n.x, z: n.z, surf, pave: true, inner: [kerbAt(a, a.t, 1), kerbAt(b, b.t, -1)], outer: [kerbAt(a, a.t, 1, 2.2), kerbAt(b, b.t, -1, 2.2)], open: [true, true], air });
        }
      }
    }
    for (const [, a, b] of mitred) widenEnd(a, b, (T) => {
      // (as far as the street goes: to its middle, or short of a junction's surface)
      const far = key(T.e, !T.atA);
      return trim.has(far) && !widens.has(far) ? T.e.len - trim.get(far) - 0.5 : T.e.len / 2;
    });
    // where the junction surfaces lie, for keeping pavements off them
    const JG = 32, jgrid = new Map();
    junctions.forEach((j, k) => {
      let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
      for (const p of j.ring) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z); }
      for (let i = Math.floor(x0 / JG); i <= Math.floor(x1 / JG); i++) for (let m = Math.floor(z0 / JG); m <= Math.floor(z1 / JG); m++) {
        const key = i * 100000 + m;
        let l = jgrid.get(key); if (!l) jgrid.set(key, l = []);
        l.push(k);
      }
    });
    const inJunction = (x, z, y) => {
      const l = jgrid.get(Math.floor(x / JG) * 100000 + Math.floor(z / JG));
      return !!l && l.some((k) => !(Math.abs(junctions[k].c.y - y) > 2.5) && inside(junctions[k].ring, x, z));
    };
    const endsOf = (e, s0, s1) => ({ a: s0 < 0.01 ? miter.get(key(e, true)) : null, b: s1 > e.len - 0.01 ? miter.get(key(e, false)) : null });
    // where one side of a street's pavement starts at end atA (metres from that end), and whether a corner's
    // pavement carries on from it there; by default a little short of the junction surface, if there is one
    const paveStart = (e, atA, side) => {
      const f = paveFrom.get(key(e, atA));
      if (f) return f[side];
      return trim.has(key(e, atA)) ? [trim.get(key(e, atA)) + 0.4, false] : [0, false];
    };
    // street bridges side by side (the two carriageways of a dual road, a ramp beside the main deck): one structure,
    // with no parapets between them. besideDeck(e, side): the gap to a deck on that side (-1: left, 1: right), or null
    const decks = this.edges.filter((e) => e.bridge && !e.tunnel && road(e));
    const deckHalf = (e) => e.width / 2 + (hasPavement(e) ? 2.2 : 1);
    const near = (o, x, z) => {               // o's nearest centre-line point to (x, z): [distance, height]
      let best = Infinity, by = 0;
      for (let i = 1; i < o.pts.length; i++) {
        const a = o.pts[i - 1], b = o.pts[i], ex = b.x - a.x, ez = b.z - a.z, t = clamp(((x - a.x) * ex + (z - a.z) * ez) / (ex * ex + ez * ez || 1e-9), 0, 1);
        const d = Math.hypot(a.x + ex * t - x, a.z + ez * t - z);
        if (d < best) { best = d; by = lerp(a.y, b.y, t); }
      }
      return [best, by];
    };
    const besideDeck = (e, side) => {
      const h = deckHalf(e), gaps = [];
      for (const f of [0.2, 0.5, 0.8]) {
        const q = e.poly.at(e.len * f), rx = -q.dz * side, rz = q.dx * side, tx = q.x + rx * (h + 1.5), tz = q.z + rz * (h + 1.5);
        for (const o of decks) {
          if (o === e) continue;
          const [d, y] = near(o, tx, tz);
          if (d > deckHalf(o) + 1 || Math.abs(y - q.y) > 2.5) continue;
          gaps.push(clamp(near(o, q.x, q.z)[0] - h - deckHalf(o), 0, 6));
          break;
        }
      }
      return gaps.length >= 2 ? gaps.sort((a, b) => a - b)[gaps.length >> 1] : null;
    };
    // is (x, z), at height y, out on another street's deck than e's (within its width and not off past its ends)
    const DG = 16, dgrid = new Map();
    for (const o of decks) for (let i = 1; i < o.pts.length; i++) {
      const a = o.pts[i - 1], b = o.pts[i], r = deckHalf(o) + 1;
      for (let ci = Math.floor((Math.min(a.x, b.x) - r) / DG); ci <= Math.floor((Math.max(a.x, b.x) + r) / DG); ci++) {
        for (let cj = Math.floor((Math.min(a.z, b.z) - r) / DG); cj <= Math.floor((Math.max(a.z, b.z) + r) / DG); cj++) {
          const k = ci * 100000 + cj;
          let l = dgrid.get(k); if (!l) dgrid.set(k, l = []);
          l.push(o, i);
        }
      }
    }
    const onOtherDeck = (e, x, z, y) => {
      const l = dgrid.get(Math.floor(x / DG) * 100000 + Math.floor(z / DG));
      if (!l) return false;
      for (let q = 0; q < l.length; q += 2) {
        const o = l[q], i = l[q + 1];
        if (o === e) continue;
        const a = o.pts[i - 1], b = o.pts[i], ex = b.x - a.x, ez = b.z - a.z, f = ((x - a.x) * ex + (z - a.z) * ez) / (ex * ex + ez * ez || 1e-9);
        if ((i === 1 && f < 0) || (i === o.pts.length - 1 && f > 1)) continue;
        const t = clamp(f, 0, 1);
        if (Math.abs(lerp(a.y, b.y, t) - y) < 1.5 && Math.hypot(a.x + ex * t - x, a.z + ez * t - z) < deckHalf(o) + 0.3) return true;
      }
      return false;
    };
    // a deck's edge at offset o along its points, flagged where it is free: not on another deck (where two part at a
    // fork, or one runs onto another at a junction out on a bridge, each edge stops where it meets the other's)
    const edgeFree = (e, pts, o) => flagsOf(pts.map((p, i) => { const [rx, rz] = norm(pts, i); return !onOtherDeck(e, p.x + rx * o, p.z + rz * o, p.y); }));
    // each street deck as built: its points, how far it reaches either side and where its edges are free
    const deckOf = new Map();
    // ---- bridges, built as real ones are ----
    // The deck's edge is a concrete fascia with a kerb and a see-through steel railing (stone bridges: a stone
    // parapet). Under it, piers chosen by height: round columns under a crossbeam for a low deck, tall tapering wall
    // piers for a high one (and for railways), rounded cutwater piers standing in a wide river; the spans get longer
    // the higher the deck. Piers never stand in a narrow river, nor on a street or a railway below. A high crossing
    // of a river (not a motorway: those are girders on piers) is an arch: open concrete ribs with posts up to the deck
    // for a wide span, a solid sandstone arch with spandrel walls for a shorter one.
    const ARCH = 0xa6a095, STONE = 0xb7a98f, STONE_RING = 0x9d8f76, CAP = 0xb4afa5, STEELWORK = 0x5c6268, CABLE = 0x3d4146;
    const TIMBER = 0x7d5c3e, POST = 0x5a4029, TILES = 0x8c4b37, GIRDER = 0x66766d;
    // a straight bar from a to b (points with x, y, z), w thick: a steel member, a cable, a stay
    const bar = (a, b, w, hex) => {
      const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z, l = Math.hypot(dx, dy, dz) || 1;
      // two directions square to the bar
      let ux = -dz, uy = 0, uz = dx; const ul = Math.hypot(ux, uz);
      if (ul < 1e-6) { ux = 1; uz = 0; } else { ux /= ul; uz /= ul; }
      const vx = (dy * uz - dz * uy) / l, vy = (dz * ux - dx * uz) / l, vz = (dx * uy - dy * ux) / l, h = w / 2;
      col.setHex(hex);
      const C = [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([p, q]) => [ux * p * h + vx * q * h, uy * p * h + vy * q * h, uz * p * h + vz * q * h]);
      for (let f = 0; f < 4; f++) {
        const c0 = C[f], c1 = C[(f + 1) % 4], base = B.P.length / 3;
        push(a.x + c0[0], a.y + c0[1], a.z + c0[2]); push(a.x + c1[0], a.y + c1[1], a.z + c1[2]);
        push(b.x + c0[0], b.y + c0[1], b.z + c0[2]); push(b.x + c1[0], b.y + c1[1], b.z + c1[2]);
        B.I.push(base, base + 1, base + 2, base + 1, base + 3, base + 2, base, base + 2, base + 1, base + 1, base + 2, base + 3);
      }
    };
    // the stretches [first, last point] where a side's flags are set (f: true for all n points, or one flag a point)
    const runsOf = (f, n) => {
      if (f === true) return [[0, n - 1]];
      const out = [];
      for (let i = 0; i < n;) {
        if (!f[i]) { i++; continue; }
        let j = i;
        while (j + 1 < n && f[j + 1]) j++;
        if (j > i) out.push([i, j]);
        i = j + 1;
      }
      return out;
    };
    // (true where they all are, false where none is, else the flags)
    const flagsOf = (fl) => (fl.every(Boolean) ? true : fl.some(Boolean) ? fl : false);
    const cumOf = (pts) => { const c = [0]; for (let i = 1; i < pts.length; i++) c.push(c[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z)); return c; };
    const along = (pts, cum, s) => {
      let i = 1; while (i < pts.length - 1 && cum[i] < s) i++;
      const a = pts[i - 1], b = pts[i], t = clamp((s - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1), 0, 1), l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), z: lerp(a.z, b.z, t), rx: -(b.z - a.z) / l, rz: (b.x - a.x) / l };
    };
    // a vertical face at offset o, from heights lo[i] to hi[i], seen from both sides
    const face = (pts, o, lo, hi, hex) => {
      col.setHex(hex);
      const base = B.P.length / 3;
      for (let f = 0; f < 2; f++) pts.forEach((p, i) => { const [rx, rz] = norm(pts, i), x = p.x + rx * o, z = p.z + rz * o; push(x, hi[i], z); push(x, lo[i], z); });
      const back = base + 2 * pts.length;
      for (let i = 0; i < pts.length - 1; i++) { const k = base + 2 * i, j = back + 2 * i; B.I.push(k, k + 1, k + 2, k + 1, k + 3, k + 2, j, j + 2, j + 1, j + 1, j + 2, j + 3); }
    };
    // a see-through railing at offset o, y1 to y2 above the points (a strip with the railing's picture: railMat)
    const railing = (pts, o, y1, y2) => {
      const base = RL.P.length / 3;
      let u = 0;
      pts.forEach((p, i) => {
        if (i) u += Math.hypot(p.x - pts[i - 1].x, p.z - pts[i - 1].z);
        const [rx, rz] = norm(pts, i), x = p.x + rx * o, z = p.z + rz * o;
        RL.P.push(x, p.y + y2, z, x, p.y + y1, z); RL.U.push(u, 1, u, 0);
      });
      for (let i = 0; i < pts.length - 1; i++) { const k = base + 2 * i; RL.I.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
    };
    // a deck's edge along points ep at offset o (inw: which way the deck is, 1 to the right, -1 to the left): a
    // fascia beam, a kerb on it and the railing (rails: where it has one, true for all of it or one flag a point); a
    // stone bridge's, a parapet
    const deckEdge = (ep, o, inw, top, stone, rails = true, fascia = CONCRETE) => {
      if (stone) { wall(ep, o, top - 1.45, top + 1.0, STONE); flatStrip(ep, Math.min(o, o + inw * 0.45), Math.max(o, o + inw * 0.45), top + 1.0, CAP); return; }
      wall(ep, o, top - 1.45, top + 0.3, fascia);
      flatStrip(ep, Math.min(o, o + inw * 0.4), Math.max(o, o + inw * 0.4), top + 0.3, CAP);
      wall(ep, o + inw * 0.4, top, top + 0.3, CAP);
      for (const [r0, r1] of runsOf(rails, ep.length)) railing(r0 === 0 && r1 === ep.length - 1 ? ep : ep.slice(r0, r1 + 1), o + inw * 0.18, top + 0.3, top + 1.2);
    };
    // a flat triangle (points with heights), dy above them, facing up (or down)
    const tri = (P3, dy, hex, down = false) => {
      col.setHex(hex);
      const base = B.P.length / 3, [a, b, c] = P3, up = (b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z) > 0;
      for (const p of P3) push(p.x, p.y + dy, p.z);
      B.I.push(base, base + (up !== down ? 1 : 2), base + (up !== down ? 2 : 1));
    };
    // a strip along the points, across from offset o1 at height y1 to offset o2 at y2 (above the points): a roof's
    // slope, seen from both sides
    const slope = (pts, o1, y1, o2, y2, hex) => {
      col.setHex(hex);
      const base = B.P.length / 3;
      for (let f = 0; f < 2; f++) pts.forEach((p, i) => { const [rx, rz] = norm(pts, i); push(p.x + rx * o1, p.y + y1, p.z + rz * o1); push(p.x + rx * o2, p.y + y2, p.z + rz * o2); });
      const back = base + 2 * pts.length;
      for (let i = 0; i < pts.length - 1; i++) { const k = base + 2 * i, j = back + 2 * i; B.I.push(k, k + 1, k + 2, k + 1, k + 3, k + 2, j, j + 2, j + 1, j + 1, j + 2, j + 3); }
    };
    // a flat polygon standing up (points with x, y, z, in order round it), seen from both sides: a gable
    const vpoly = (P3, hex) => {
      col.setHex(hex);
      for (let f = 0; f < 2; f++) {
        const base = B.P.length / 3;
        for (const p of P3) push(p.x, p.y, p.z);
        for (let i = 1; i < P3.length - 1; i++) B.I.push(base, base + (f ? i + 1 : i), base + (f ? i : i + 1));
      }
    };
    // where a pier can't stand: on a street, a railway or a tram track below. dir: the deck's heading, for an arcade,
    // whose piers stand beside a street or a track running along under its edge (only one crossing under counts)
    const OB = this.obstacleIndex();
    const onSomething = (x, z, dir) => {
      const across = (ux, uz) => !dir || Math.abs(ux * dir[0] + uz * dir[1]) < 0.87;
      const ne = this.nearestEdge(x, z, 16, (e) => !e.bridge && !e.tunnel);
      if (ne && ne.d < ne.e.width / 2 + 2) {
        const p = dir && ne.e.poly.at(ne.s);
        if (!dir || across(p.dx, p.dz)) return true;
      }
      for (const sg of OB.grid.get(Math.floor(x / OB.G) * 100000 + Math.floor(z / OB.G)) || []) {
        if (sg.kind !== 'rail' && sg.kind !== 'tram') continue;
        const ex = sg.bx - sg.ax, ez = sg.bz - sg.az, el = Math.hypot(ex, ez) || 1e-9, t = clamp(((x - sg.ax) * ex + (z - sg.az) * ez) / (el * el), 0, 1);
        if (Math.hypot(sg.ax + ex * t - x, sg.az + ez * t - z) < sg.half + 1 && across(ex / el, ez / el)) return true;
      }
      return false;
    };
    const wet = (x, z) => (typeof Water !== 'undefined' ? Water.at(x, z) : 0);
    // the arch, if the deck is one: where it springs from the banks (s0, s1, at heights y0, y1) and its crown
    const archOf = (pts, cum, top, opt) => {
      // (a motorway's is a girder, unless the bridge is known to be an arch)
      if (!opt.tagged && opt.cls !== undefined && opt.cls <= 1) return null;
      let i0 = -1, i1 = -1;
      pts.forEach((p, i) => { if (wet(p.x, p.z)) { if (i0 < 0) i0 = i; i1 = i; } });
      // a known arch over dry ground (a road, a railway, a dry valley): over the deepest part of what it crosses
      if (i0 < 0 && opt.tagged) {
        let hmax = 0;
        const hgt = pts.map((p) => p.y + top - 1.3 - gy(p.x, p.z));
        for (const h of hgt) hmax = Math.max(hmax, h);
        hgt.forEach((h, i) => { if (h >= hmax * 0.7) { if (i0 < 0) i0 = i; i1 = i; } });
      }
      if (i0 < 0) return null;
      let yw = Infinity;
      for (let i = i0; i <= i1; i++) yw = Math.min(yw, gy(pts[i].x, pts[i].z));
      const under = (i) => pts[i].y + top - 1.3, rise = under((i0 + i1) >> 1) - yw;
      if (rise < (opt.tagged ? 5 : 10)) return null;
      // (it springs where the banks have come a third of the way up to the deck)
      const lvl = yw + rise * 0.33;
      let a = i0, b = i1;
      while (a > 0 && gy(pts[a].x, pts[a].z) < lvl) a--;
      while (b < pts.length - 1 && gy(pts[b].x, pts[b].z) < lvl) b++;
      // (exactly where the bank crosses that level, between the last point below it and the first above: on a
      // steep bank the first point above can already be most of the way up to the deck)
      const spring = (i, j) => {
        const gi = gy(pts[i].x, pts[i].z), gj = gy(pts[j].x, pts[j].z);
        const s = gi < lvl || i === j ? cum[i] : lerp(cum[i], cum[j], (gi - lvl) / (gi - gj || 1));
        return [s, Math.min(gi < lvl ? gi : lvl, along(pts, cum, s).y + top - 1.3 - 5)];
      };
      const [s0, y0] = spring(a, Math.min(a + 1, i0)), [s1, y1] = spring(b, Math.max(b - 1, i1)), span = s1 - s0;
      // (a railway's can be longer: the Lorraine viaduct's is 150 m, bank to bank more)
      if (span < (opt.tagged ? 10 : 16) || span > (opt.tagged ? 230 : opt.kind === 'rail' ? 200 : 175)) return null;
      const crown = along(pts, cum, (s0 + s1) / 2).y + top - 1.3 - (span < 60 ? 1.0 : 0.2);
      if (crown - Math.max(y0, y1) < (opt.tagged ? 3 : 6)) return null;
      // stone, where the bridge is known to be; steel or concrete, never; otherwise a short span is stone
      const m = opt.mat || '', masonry = /stone|masonry|brick/.test(m) ? true : /steel|iron|concrete|metal/.test(m) ? false : span < 60;
      return { s0, s1, y0, y1, masonry, y: (s) => {
        const t = clamp((s - s0) / span, 0, 1), base = lerp(y0, y1, t), up = 1 - (2 * t - 1) * (2 * t - 1);
        return base + (crown - lerp(y0, y1, 0.5)) * (masonry ? Math.sqrt(up) : up);
      } };
    };
    // a row of arches under the deck, with piers between them: an old stone bridge of a few arches over a river (a
    // humpback), or a viaduct's arcade across a valley. Under the stretch where the deck is 3 m or more over the
    // ground (an end out in the air, where the bridge goes on as another street's deck, standing on a pier): spans of
    // 6 to 20 m for a humpback, 8 to 22 m for a viaduct (the longer the higher it is), each arch round where there is
    // room (as high as half its span), flatter where there isn't, none where the ground comes up under the deck. Stone,
    // unless the bridge is known not to be. { s0, s1, soffit: [[s, y]] under it end to end, arches: [{ s0, s1, y(s) }],
    // piers: [{ s, top, t }], ground: [whether each end is on the ground], stone }
    const arcadeOf = (pts, cum, top, opt) => {
      const L = cum[cum.length - 1], under = (s) => along(pts, cum, s).y + top - 1.3;
      const ground = (s) => { const q = along(pts, cum, s); return gy(q.x, q.z); };
      let a = -1, b = -1, hmax = 0;
      for (let s = 0; ; s = Math.min(L, s + 1)) {
        const h = under(s) - ground(s);
        if (h > 3) { if (a < 0) a = s; b = s; }
        hmax = Math.max(hmax, h);
        if (s >= L) break;
      }
      if (a < 0 || b - a < 6) return null;
      const via = !!opt.viaduct, want = via ? clamp(hmax * 0.8, 8, 22) : clamp(hmax * 2.2, 6, 20);
      const n0 = Math.max(1, Math.round((b - a) / want)), t = via ? clamp(want * 0.14 + hmax * 0.02, 1.4, 4) : clamp(want * 0.16, 1.2, 3.2);
      const airA = a === 0, airB = b === L, lat = opt.lat, mid = (lat[0] + lat[1]) / 2;
      // the piers clear of the streets and railways crossing under the deck: of the layouts with about as many arches,
      // the first with none on one (a pier that would still stand on something isn't built: the arches either side of
      // it make one, wider)
      const blocked = (s) => [-0.5, 0, 0.5].some((d) => {
        const q = along(pts, cum, s + d * t), dir = [q.rz, -q.rx];
        return [lat[0] * 0.8, 0, lat[1] * 0.8].some((o) => onSomething(q.x + q.rx * (mid + o), q.z + q.rz * (mid + o), dir));
      });
      let xs = null, worst = Infinity;
      for (const m of [n0, n0 + 1, n0 - 1, n0 + 2, n0 - 2]) {
        if (m < 1) continue;
        const c = [];
        for (let k = 0; k <= m; k++) c.push(a + (b - a) * k / m);
        const bad = c.slice(1, -1).filter(blocked).length;
        if (bad < worst) { worst = bad; xs = c; }
        if (!bad) break;
      }
      if (worst) xs = xs.filter((x, k) => k === 0 || k === xs.length - 1 || !blocked(x));
      const n = xs.length - 1, slots = [];
      for (let k = 0; k < n; k++) {
        const s0 = xs[k] + (k > 0 || airA ? t / 2 : 0), s1 = xs[k + 1] - (k < n - 1 || airB ? t / 2 : 0), c = s1 - s0, sm = (s0 + s1) / 2;
        let arch = null;
        if (c >= 3) {
          const crown = Math.min(under(s0), under(s1), under(sm)) - clamp(0.5 + c * 0.03, 0.6, 1.2);
          let gmin = Infinity;
          for (let f = 0; f <= 1.001; f += 0.1) gmin = Math.min(gmin, ground(lerp(s0, s1, f)));
          if (crown - gmin >= 1.5) {
            // (a circle's segment through both springs and the crown: a half circle at most)
            const r = clamp(crown - Math.max(ground(s0), ground(s1)) - (via ? 1.2 : 0.3), c * 0.2, c / 2), R = (c * c / 4 + r * r) / (2 * r), yc = crown - R;
            arch = { s0, s1, ys: crown - r, y: (s) => yc + Math.sqrt(Math.max(0, R * R - (s - sm) * (s - sm))) };
          }
        }
        slots.push({ s0, s1, arch });
      }
      if (!slots.some((x) => x.arch)) return null;
      // the soffit end to end: along each arch, over each pier's top (as high as the higher spring of the arches
      // either side), and into the ground where there is no arch
      const soffit = [], piers = [];
      const pier = (k) => {                // the pier at xs[k], between slots k - 1 and k
        const l = slots[k - 1] && slots[k - 1].arch, r = slots[k] && slots[k].arch;
        if (!l && !r) return;
        const yt = Math.max(l ? l.ys : -Infinity, r ? r.ys : -Infinity), s = xs[k];
        piers.push({ s, top: yt, t });
        soffit.push([Math.max(0, s - t / 2), yt], [Math.min(L, s + t / 2), yt]);
      };
      if (airA) pier(0);
      slots.forEach((sl, k) => {
        if (k) pier(k);
        const m = Math.max(2, Math.ceil(sl.s1 - sl.s0));
        for (let i = 0; i <= m; i++) { const s = lerp(sl.s0, sl.s1, i / m); soffit.push([s, sl.arch ? sl.arch.y(s) : ground(s) - 0.5]); }
      });
      if (airB) pier(n);
      const m = opt.mat || '', stone = /stone|masonry|brick/.test(m) || !/steel|iron|concrete|metal/.test(m);
      return { s0: a, s1: b, soffit, arches: slots.filter((x) => x.arch).map((x) => x.arch), piers, ground: [!airA, !airB], stone };
    };
    // a bridge's structure under a deck of half-width `half` (its top `top` above the points): the slab, its
    // edges, the arch if it has one, and the piers. sides: which edges are free (not against another deck), lat:
    // how far the structure reaches either side. opt: { kind: 'road' | 'tram' | 'rail', cls, rails: where each free
    // edge has its railing (as sides; all of it if not given) }
    const bridge = (pts, half, top, sides = [true, true], lat = [-half, half], opt = {}) => {
      const real = opt.real !== undefined ? opt.real : this.bridgeInfo(pts), K = real ? real.kind : 0, mat = real ? real.mat : '', T = real ? real.type : '';
      const cum = cumOf(pts), L = cum[cum.length - 1];
      // a humpback, or a viaduct of arches: a row of arches; a covered bridge: a timber house on stone piers
      const R = (K === 6 || (K === 2 && T === 'viaduct')) && L > 8 ? arcadeOf(pts, cum, top, { mat, viaduct: T === 'viaduct', lat }) : null;
      const covered = !R && T === 'covered' && opt.kind !== 'rail' && L > 8;
      const A = !R && !covered && L > 30 && (K === 0 || K === 2) ? archOf(pts, cum, top, { ...opt, tagged: K === 2, mat }) : null;
      const steelArch = !!(A && !A.masonry && /steel|iron|metal/.test(mat));
      // (a girder known to be steel: plate girders under the deck)
      const steel = !A && !R && !covered && (K === 0 || K === 1) && /steel|iron|metal/.test(mat);
      // (a humpback is stone even where it is too low for arches)
      const stone = !!(A && A.masonry) || (R ? R.stone : K === 6 && !/steel|iron|concrete|metal/.test(mat)), EDGE = stone || covered ? STONE : CONCRETE;
      flatStrip(pts, lat[0], lat[1], top - 1.3, covered ? POST : steel ? GIRDER : EDGE, true);
      // the edges: a fascia beam, a kerb on it and the railing (a stone bridge: its parapet); a side is free (true),
      // against another deck (false), or free only in stretches (one flag a point). (A covered bridge: its walls.)
      if (!covered) for (const k of [0, 1]) {
        if (!sides[k]) continue;
        const rl = opt.rails ? opt.rails[k] : true;
        for (const [r0, r1] of runsOf(sides[k], pts.length)) {
          const all = r0 === 0 && r1 === pts.length - 1;
          deckEdge(all ? pts : pts.slice(r0, r1 + 1), lat[k], k ? -1 : 1, top, stone, all || typeof rl === 'boolean' ? rl : rl.slice(r0, r1 + 1), steel ? GIRDER : CONCRETE);
        }
      }
      const wide = lat[1] - lat[0], mid = (lat[0] + lat[1]) / 2;
      if (A) {
        const span = A.s1 - A.s0, n = Math.max(8, Math.ceil(span / 2)), ap = [];
        for (let k = 0; k <= n; k++) { const sk = A.s0 + span * k / n, q = along(pts, cum, sk); ap.push({ x: q.x, z: q.z, y: A.y(sk) }); }
        if (A.masonry) {
          // the barrel underneath, the walls either side up to the deck, and the ring of arch stones on them
          flatStrip(ap, lat[0], lat[1], 0, STONE, true);
          const deckUnder = ap.map((p, k) => along(pts, cum, A.s0 + span * k / n).y + top - 1.3);
          for (const k of [0, 1]) {
            const o = lat[k], out = k ? 1 : -1;
            face(ap, o, ap.map((p) => p.y), deckUnder, STONE);
            face(ap, o + out * 0.12, ap.map((p) => p.y), ap.map((p, j) => Math.min(p.y + 1.3, deckUnder[j])), STONE_RING);
          }
        } else if (opt.kind === 'rail') {
          // a railway's: one solid arch the width of the deck (the tracks side by side make one wide arch, as the
          // Lorraine viaduct's over the Aare), and cross walls standing on it up to the deck
          const dr = clamp(span / 40, 1.6, 3.4);
          flatStrip(ap, lat[0], lat[1], 0, ARCH);
          flatStrip(ap, lat[0], lat[1], -dr, ARCH, true);
          for (const k of [0, 1]) if (sides[k]) wall(ap, lat[k], -dr, 0, ARCH);
          const np = Math.max(2, Math.round(span / 7));
          for (let k = 1; k < np; k++) {
            const sk = A.s0 + span * k / np, q = along(pts, cum, sk), y = A.y(sk), gap = q.y + top - 1.3 - y;
            if (gap < 0.5) continue;
            boxes.push([q.x + q.rx * mid, y - 0.3, q.z + q.rz * mid, gap + 0.3, Math.atan2(-q.rz, q.rx), wide, 1.1, ARCH]);
          }
        } else {
          // two ribs under the deck's edges, and posts from them up to the deck
          const dr = clamp(span / 45, 1.3, 2.6), ribs = [lat[0] + 1.0, lat[1] - 1.0], RIB = steelArch ? STEELWORK : ARCH;
          for (const o of ribs) {
            if (steelArch) {
              // a steel arch is a lattice: an upper and a lower chord, and diagonals zigzagging between them
              const at = (k, dy) => { const sk = A.s0 + span * k / n, q = along(pts, cum, sk); return { x: q.x + q.rx * o, y: A.y(sk) + dy, z: q.z + q.rz * o }; };
              for (let k = 0; k < n; k++) {
                bar(at(k, 0), at(k + 1, 0), 0.55, RIB); bar(at(k, -dr), at(k + 1, -dr), 0.55, RIB);
                bar(at(k, k % 2 ? 0 : -dr), at(k + 1, k % 2 ? -dr : 0), 0.25, RIB);
                bar(at(k, 0), at(k, -dr), 0.25, RIB);
              }
              continue;
            }
            flatStrip(ap, o - 0.65, o + 0.65, 0, RIB);
            flatStrip(ap, o - 0.65, o + 0.65, -dr, RIB, true);
            wall(ap, o - 0.65, -dr, 0, RIB); wall(ap, o + 0.65, -dr, 0, RIB);
          }
          const np = Math.max(2, Math.round(span / 6.5));
          for (let k = 1; k < np; k++) {
            const sk = A.s0 + span * k / np, q = along(pts, cum, sk), y = A.y(sk), gap = q.y + top - 1.3 - y;
            if (gap < 0.5) continue;
            const ang = Math.atan2(-q.rz, q.rx);
            const PST = steelArch ? STEELWORK : ARCH, pw = steelArch ? 0.45 : 0.8;
            for (const o of ribs) boxes.push([q.x + q.rx * o, y - 0.3, q.z + q.rz * o, gap + 0.3, ang, pw, pw, PST]);
            boxes.push([q.x + q.rx * mid, y + gap - 0.7, q.z + q.rz * mid, 0.7, ang, wide - 2, 0.6, PST]);     // (a crossbeam)
          }
        }
        // where it springs, the arch stands on a heavy concrete footing sunk into the bank: its face square to the
        // arch, its back into the slope, down below the lowest ground under it
        for (const [sk, out] of [[A.s0, -1], [A.s1, 1]]) {
          const q = along(pts, cum, sk), y0 = A.y(sk), len = clamp(span / 12, 4, 9), c = along(pts, cum, sk + out * len * 0.35);
          let lo = Infinity;
          for (const f of [-0.5, 0, 0.5]) for (const o of [lat[0], mid, lat[1]]) {
            const p = along(pts, cum, sk + out * len * f);
            lo = Math.min(lo, gy(p.x + p.rx * o, p.z + p.rz * o));
          }
          const bot = Math.min(lo, y0) - 2, h = y0 + 1.6 - bot;
          if (h > 0.5) boxes.push([c.x + c.rx * mid, bot, c.z + c.rz * mid, h, Math.atan2(-q.rz, q.rx), wide + 1.4, len, stone ? STONE : EDGE]);
        }
        // heavy piers where the arch springs
        for (const sk of [A.s0, A.s1]) {
          const q = along(pts, cum, sk), g = gy(q.x + q.rx * mid, q.z + q.rz * mid), h = q.y + top - 1.3 - g;
          if (h > 2) tapers.push([q.x + q.rx * mid, g - 1.5, q.z + q.rz * mid, h + 1.5, Math.atan2(-q.rz, q.rx), wide + 0.6, clamp(h * 0.12, 2.5, 6), EDGE]);
        }
      } else if (R) {
        // the row of arches: the soffit under them (and over the piers' tops), the walls either side from it up to the
        // deck, a ring of arch stones round each arch, the piers (in a river with rounded cutwaters), and under an end
        // on the ground an abutment
        const FACE = R.stone ? STONE : ARCH, RING = R.stone ? STONE_RING : CAP;
        const P3 = ([s, y]) => { const q = along(pts, cum, s); return { x: q.x, y, z: q.z, nrm: [q.rx, q.rz], u: q.y + top - 1.3 }; };
        const sp = R.soffit.map(P3);
        flatStrip(sp, lat[0], lat[1], 0, FACE, true);
        for (const k of [0, 1]) face(sp, lat[k], sp.map((p) => p.y), sp.map((p) => Math.max(p.y, p.u)), FACE);
        for (const ar of R.arches) {
          const c = ar.s1 - ar.s0, m = Math.max(4, Math.ceil(c)), ring = clamp(c * 0.07, 0.45, 1.1), ap = [];
          for (let i = 0; i <= m; i++) { const s = lerp(ar.s0, ar.s1, i / m); ap.push(P3([s, ar.y(s)])); }
          for (const k of [0, 1]) face(ap, lat[k] + (k ? 0.1 : -0.1), ap.map((p) => p.y), ap.map((p) => Math.min(p.y + ring, Math.max(p.y, p.u))), RING);
        }
        // (the lowest ground under a stretch of the structure, from end to end and side to side)
        const lowest = (sc, len) => {
          let g = Infinity;
          for (const o of [lat[0], mid, lat[1]]) for (const d of [-len / 2, 0, len / 2]) { const p = along(pts, cum, sc + d); g = Math.min(g, gy(p.x + p.rx * o, p.z + p.rz * o)); }
          return g;
        };
        for (const { s, top: yt, t } of R.piers) {
          const q = along(pts, cum, s), ang = Math.atan2(-q.rz, q.rx), cx = q.x + q.rx * mid, cz = q.z + q.rz * mid, g = lowest(s, t);
          if (yt - g < 0.3) continue;
          boxes.push([cx, g - 1.5, cz, yt - g + 1.5, ang, wide + 0.5, t, FACE]);
          if ([lat[0], mid, lat[1]].some((o) => wet(q.x + q.rx * o, q.z + q.rz * o))) cols.push([cx, g - 2, cz, Math.min(yt - g + 2, 5), ang, wide + 2.4, t, FACE]);
        }
        for (const [k, s, out] of [[0, R.s0, -1], [1, R.s1, 1]]) {
          if (!R.ground[k]) continue;
          const len = 3, sc = s + out * len / 2, q = along(pts, cum, sc), g = lowest(sc, len), yu = q.y + top - 1.3;
          if (yu - g > 0.3) boxes.push([q.x + q.rx * mid, g - 1, q.z + q.rz * mid, yu - g + 1, Math.atan2(-q.rz, q.rx), wide + 0.4, len, FACE]);
        }
      }
      if (covered) {
        // a roofed timber bridge: boarded walls either side, open between posts under the eaves, the roof's two slopes
        // overhanging them, and over the portals at the ends a boarded gable
        const eave = 4.0, ridge = eave + clamp(wide * 0.35, 1.4, 3.6), over = 0.7, ey = top + eave - 0.35;
        for (const k of [0, 1]) {
          const o = lat[k];
          wall(pts, o, top - 1.45, top + 1.1, TIMBER);
          wall(pts, o, top + 2.3, top + eave, TIMBER);
          const np = Math.max(1, Math.round(L / 2.6));
          for (let i = 0; i <= np; i++) { const q = along(pts, cum, L * i / np); boxes.push([q.x + q.rx * o, q.y + top + 1.05, q.z + q.rz * o, 1.3, Math.atan2(-q.rz, q.rx), 0.24, 0.24, POST]); }
        }
        slope(pts, lat[0] - over, ey, mid, top + ridge, TILES);
        slope(pts, mid, top + ridge, lat[1] + over, ey, TILES);
        for (const s of [0, L]) {
          const q = along(pts, cum, s), at = (o, y) => ({ x: q.x + q.rx * o, y: q.y + y, z: q.z + q.rz * o });
          vpoly([at(lat[0] - over, ey), at(lat[1] + over, ey), at(mid, top + ridge)], TIMBER);
          vpoly([at(lat[0], top + eave - 0.6), at(lat[1], top + eave - 0.6), at(lat[1], top + eave), at(lat[0], top + eave)], TIMBER);
        }
      }
      // ---- what holds up a deck that isn't an arch or a girder ----
      const deckAt = (sk, o, dy = 0) => { const q = along(pts, cum, sk); return { x: q.x + q.rx * o, y: q.y + top + dy, z: q.z + q.rz * o }; };
      let free = null;                       // [s0, s1]: the stretch the structure carries, with no piers under it
      if (K === 3 && L > 20) {
        // a truss either side of the deck: top and bottom chords, posts, and diagonals between them
        const H = clamp(L / 10, 3.5, 9), n = Math.max(2, Math.round(L / 6)), st = L / n;
        for (const k of [0, 1]) {
          if (!sides[k]) continue;
          const o = lat[k] + (k ? 0.3 : -0.3);
          for (let i = 0; i <= n; i++) {
            const s0 = i * st, lo = deckAt(s0, o, -0.2), hi = deckAt(s0, o, H);
            bar(lo, hi, 0.35, STEELWORK);
            if (i < n) {
              const s1 = (i + 1) * st;
              bar(hi, deckAt(s1, o, H), 0.45, STEELWORK); bar(lo, deckAt(s1, o, -0.2), 0.45, STEELWORK);
              bar(i % 2 ? hi : lo, i % 2 ? deckAt(s1, o, -0.2) : deckAt(s1, o, H), 0.3, STEELWORK);
            }
          }
        }
        // (bracing across the top, where it is wide enough to drive under)
        for (let i = 0; i <= n; i += 2) bar(deckAt(i * st, lat[0] - 0.3, H), deckAt(i * st, lat[1] + 0.3, H), 0.25, STEELWORK);
        if (L < 120) free = [0, L];
      } else if (K === 4 && L > 30) {
        // cable-stayed: one pylon (on the bank, where the ground under the deck is highest in the middle half),
        // the stays fanning out from its top to the deck's edges on both sides
        let sp = L / 2, best = -Infinity;
        for (let sk = L * 0.25; sk <= L * 0.75; sk += 2) { const q = along(pts, cum, sk), g = gy(q.x + q.rx * mid, q.z + q.rz * mid); if (g > best) { best = g; sp = sk; } }
        const H = clamp(L * 0.28, 14, 70), q = along(pts, cum, sp), g = gy(q.x + q.rx * mid, q.z + q.rz * mid), ang = Math.atan2(-q.rz, q.rx);
        const legs = wide > 9 ? [lat[0] - 0.6, lat[1] + 0.6] : [mid];
        for (const o of legs) tapers.push([q.x + q.rx * o, g - 1, q.z + q.rz * o, q.y + top + H - g + 1, ang, 1.6, 2.2, CONCRETE]);
        const ns = Math.max(4, Math.round(Math.max(sp, L - sp) / 9));
        for (const o of legs) for (let i = 1; i <= ns; i++) for (const sd of [-1, 1]) {
          const sk = sp + sd * (sd < 0 ? sp : L - sp) * i / (ns + 0.5);
          const topP = deckAt(sp, o, H - 1.5 - i * 0.6);
          for (const e of legs.length > 1 ? [o] : [lat[0], lat[1]]) bar(topP, deckAt(sk, e, 0.2), 0.12, CABLE);
        }
        free = [Math.max(0, sp - L), L];
      } else if (K === 5 && L > 30) {
        // suspension: two towers, the main cables sagging between them and back down to the ends, hangers from
        // them to the deck every few metres
        const t0 = L * 0.1, t1 = L * 0.9, H = clamp((t1 - t0) * 0.11, 5, 45);
        for (const sk of [t0, t1]) {
          const q = along(pts, cum, sk), ang = Math.atan2(-q.rz, q.rx);
          for (const o of [lat[0] - 0.4, lat[1] + 0.4]) {
            const g = gy(q.x + q.rx * o, q.z + q.rz * o);
            tapers.push([q.x + q.rx * o, Math.min(g, q.y) - 1, q.z + q.rz * o, q.y + top + H - Math.min(g, q.y) + 1, ang, 0.9, 1.2, CONCRETE]);
          }
          boxes.push([q.x + q.rx * mid, q.y + top + H - 0.9, q.z + q.rz * mid, 0.8, ang, wide + 1.6, 0.9, CONCRETE]);
        }
        for (const o of [lat[0] - 0.4, lat[1] + 0.4]) {
          const cab = (sk) => {
            if (sk <= t0) return deckAt(sk, o, lerp(0.3, H, sk / t0));
            if (sk >= t1) return deckAt(sk, o, lerp(H, 0.3, (sk - t1) / (L - t1)));
            const u = (sk - t0) / (t1 - t0);
            return deckAt(sk, o, 1.2 + (H - 1.2) * (2 * u - 1) * (2 * u - 1));
          };
          let prev = cab(0);
          for (let sk = 3; sk <= L + 0.01; sk += 3) { const c = cab(Math.min(sk, L)); bar(prev, c, 0.16, CABLE); prev = c; }
          for (let sk = t0 + 3; sk < t1; sk += 3) bar(cab(sk), deckAt(sk, o, 0.3), 0.05, CABLE);
        }
        free = [t0, t1];
      }
      // the piers: spans the longer the higher the deck; between the ends (and the arch's springs), evenly spaced,
      // each moved a little if it would stand in the water or on something
      let maxH = 0;
      for (const p of pts) maxH = Math.max(maxH, p.y + top - 1.3 - gy(p.x, p.z));
      if (maxH < 2.5) return;
      let wetLen = 0;
      for (let i = 1; i < pts.length; i++) if (wet(pts[i].x, pts[i].z)) wetLen += cum[i] - cum[i - 1];
      // (a covered bridge's timber spans no more than 30 m: its piers stand in the river too)
      const step = covered ? clamp(L / Math.max(1, Math.round(L / 26)), 12, 30) : clamp(16 + maxH * 0.8, 20, 50);
      const gap = A ? [A.s0, A.s1] : R ? [R.s0, R.s1] : free, runs = gap ? [[0, gap[0]], [gap[1], L]] : [[0, L]];
      // steel plate girders under the deck (two under a railway's track, one every 3 m or so under a street), as deep
      // as a fifteenth of a span: the piers stop under them
      const sub = steel ? clamp(step / 15, 0.9, 2.6) : 0;
      if (steel) {
        const ng = Math.max(2, Math.round(wide / 3.2)), os = [];
        if (opt.kind === 'rail') os.push(-0.9, 0.9); else for (let i = 0; i < ng; i++) os.push(lat[0] + 1 + (wide - 2) * i / (ng - 1));
        for (const o of os) {
          wall(pts, o, top - 1.3 - sub, top - 1.3, GIRDER);
          flatStrip(pts, o - 0.3, o + 0.3, top - 1.3 - sub, GIRDER, true);
        }
      }
      for (const [r0, r1] of runs) {
        const n = Math.round((r1 - r0) / step);
        for (let k = 1; k < n; k++) {
          for (const shift of [0, 3, -3, 6, -6, 9, -9, 12, -12]) {
            const sk = r0 + (r1 - r0) * k / n + shift;
            if (sk < r0 + 6 || sk > r1 - 6 || sk < 8 || sk > L - 8) continue;
            const q = along(pts, cum, sk), cx = q.x + q.rx * mid, cz = q.z + q.rz * mid, g = gy(cx, cz), h = q.y + top - 1.3 - sub - g;
            if (h < 2.5) break;                                       // (low enough to stand on the ground: none needed)
            const inWater = !!wet(cx, cz) || !!wet(q.x + q.rx * lat[0], q.z + q.rz * lat[0]) || !!wet(q.x + q.rx * lat[1], q.z + q.rz * lat[1]);
            if (inWater && !covered && (wetLen < 70 || Water.bankDist(cx, cz) < 6)) continue;
            if ([lat[0] * 0.8, 0, lat[1] * 0.8].some((o) => onSomething(q.x + q.rx * (mid + o), q.z + q.rz * (mid + o)))) continue;
            const ang = Math.atan2(-q.rz, q.rx);
            if (inWater) cols.push([cx, g - 3, cz, h + 3, ang, wide * 0.72, 2.6, EDGE]);
            else if (opt.kind === 'rail' || stone || covered || h >= 16) tapers.push([cx, g - 1, cz, h + 1, ang, Math.min(wide * 0.72, 11), clamp(1.4 + h * 0.05, 1.6, 4.5), EDGE]);
            else {
              const nc = wide > 17 ? 3 : wide > 8.5 ? 2 : 1, d = clamp(0.85 + h * 0.035, 0.9, 1.6);
              for (let c = 0; c < nc; c++) {
                const o = mid + (nc === 1 ? 0 : (c / (nc - 1) - 0.5) * wide * 0.62);
                cols.push([q.x + q.rx * o, g - 1, q.z + q.rz * o, h, ang, d, d, CONCRETE]);
              }
              boxes.push([cx, g + h - 1.1, cz, 1.1, ang, wide * 0.86, 1.6, CONCRETE]);       // the crossbeam they carry
            }
            break;
          }
        }
      }
    };

    for (const e of this.edges) {
      if (!road(e)) continue;
      { const q = e.poly.at(e.len / 2); useTile(q.x, q.z); }
      B = RANKS[rank(e.cls)];
      const L = lift(e.cls), w = e.width / 2, ped = e.cls === PED;
      const ta = trim.get(key(e, true)) || 0, tb = trim.get(key(e, false)) || 0;
      // (a trimmed end reaches a little way into the junction surface: the two overlap rather than just meet)
      const sa = ta ? Math.max(0, ta - 0.6) : 0, sb = tb ? Math.min(e.len, e.len - tb + 0.6) : e.len;
      const pts = dense(e, sa, sb), ends = endsOf(e, sa, sb);
      flatStrip(pts, -w, w, L, ASPHALT[e.cls] ?? ASPHALT[6], false, ends);
      if (ped) {
        B = SH; flatStrip(pts, -w - 0.3, -w, L - 0.02, PAVING, false, ends); flatStrip(pts, w, w + 0.3, L - 0.02, PAVING, false, ends);
        B = RANKS[rank(e.cls)];
      } else if (hasPavement(e)) {
        // raised pavements either side, from where the junction's corners leave off (or a little short of the junction
        // surface, or on round a bend into the next street's); where one stops short it is closed off
        B = RANKS[0];
        for (const side of [-1, 1]) {
          const [fa, ca] = paveStart(e, true, side), [fb, cb] = paveStart(e, false, side);
          const s0 = Math.min(fa, e.len / 2), s1 = Math.max(e.len - fb, e.len / 2);
          if (s1 - s0 < 1) continue;
          for (const [r0, r1] of paveRuns(e, side, s0, s1)) {
            (e.paves = e.paves || []).push([side, r0, r1]);
            const sp = dense(e, r0, r1), a = side * w, b = side * (w + 2.2), en = endsOf(e, r0, r1);
            flatStrip(sp, Math.min(a, b), Math.max(a, b), L + 0.15, PAVE, false, en);
            wall(sp, a, L - 0.02, L + 0.15, KERB, en);
            wall(sp, b, L - 0.3, L + 0.15, KERB, en);
            if (!(en.a || (ca && Math.abs(r0 - fa) < 0.05))) endWall(sp, 0, a, b);
            if (!(en.b || (cb && Math.abs(r1 - (e.len - fb)) < 0.05))) endWall(sp, sp.length - 1, a, b);
          }
        }
        B = RANKS[rank(e.cls)];
      } else {
        // a verge either side, from end to end (the junction surfaces cover it where it runs into one)
        // (each side from where a junction's rounded corner carries on from it; none on a short link that lies on the
        // streets it joins from end to end)
        B = SH;
        for (const side of e.held && e.held[0] + e.held[1] > e.len - 1 ? [] : [-1, 1]) {
          const at = (atA) => { const f = vergeFrom.get(key(e, atA)); return f ? f[side] : 0; }, s0 = at(true), s1 = e.len - at(false);
          if (s1 > s0 + 0.1) flatStrip(dense(e, s0, s1), side < 0 ? -w - 1 : 0, side < 0 ? 0 : w + 1, L - 0.03, SHOULDER, false, endsOf(e, s0, s1));
        }
        B = RANKS[rank(e.cls)];
      }
      // dashed centre line on two-way main roads and streets
      if (e.cls <= 4 && !e.oneway && e.len > 12) {
        let acc = 0;
        const ca = ta - sa + 2, cb = e.len - tb - sa - 2;     // not out into the junctions
        for (let i = 0; i < pts.length - 1; i++) {
          const a = pts[i], b = pts[i + 1], d = Math.hypot(b.x - a.x, b.z - a.z);
          if ((acc % 9) < 4 && d > 0.2 && acc > ca && acc + d < cb) {
            const base = M.P.length / 3, [rx, rz] = norm(pts, i);
            for (const p of [a, b]) for (const o of [-0.07, 0.07]) {
              const x = p.x + rx * o, z = p.z + rz * o;
              M.P.push(x, yAt(p, x, z) + L + 0.01, z);
            }
            M.I.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
          }
          acc += d;
        }
      }
      if (e.bridge) {
        const h = w + (hasPavement(e) ? 2.2 : 1), g0 = besideDeck(e, -1), g1 = besideDeck(e, 1), dp = dense(e);
        const lat = [-h - (g0 || 0) / 2, h + (g1 || 0) / 2], free = [g0 === null && edgeFree(e, dp, lat[0]), g1 === null && edgeFree(e, dp, lat[1])];
        deckOf.set(e, { dp, lat, free });
        B = RANKS[0]; bridge(dp, h, L + 0.15, free, lat, { kind: 'road', cls: e.cls });
        // the gap to the deck beside it, closed (half from each side)
        B = RANKS[rank(e.cls)];
        if (g0) flatStrip(dp, -h - g0 / 2 - 0.05, -h, L, PAVING);
        if (g1) flatStrip(dp, h, h + g1 / 2 + 0.05, L, PAVING);
        // and the deck's top under the pavements (a path's: beside it), so it is closed wherever none is laid: by a
        // street alongside, or round a junction
        if (hasPavement(e) || ped) { flatStrip(dp, -h, -w, L - 0.04, PAVING); flatStrip(dp, w, h, L - 0.04, PAVING); }
      }
      // retaining walls only where the strip of a lower street runs under its edge (else the ground beside a street
      // is graded to it, see grade())
      if (!e.bridge && !e.tunnel && e.prof) {
        const o = ped ? w + 0.3 : hasPavement(e) ? w + 2.2 : w + 1, top = hasPavement(e) ? L + 0.15 : L;
        const was = B; B = RANKS[0];
        edgeWall(pts, -o, top, CONCRETE, ends); edgeWall(pts, o, top, CONCRETE, ends);
        B = was;
      }
    }
    // where two street decks meet along the straight side of a junction out on a bridge, their edges part at the
    // node (or one is narrower, its edge starting inside the other's): the edge carried across from where one's
    // stops to where the other's starts, and the deck between them closed, top and underside
    for (const c of deckJoins) {
      let N = null;
      const ends = [[c.a, 1], [c.b, -1]].map(([a, sd]) => {
        const D = deckOf.get(a.e);
        if (!D) return null;
        // (the side the corner is on, in the deck's own terms, and the edge's nearest free point to the node)
        const k = (a.atA ? sd > 0 : sd < 0) ? 1 : 0, f = D.free[k], m = D.dp.length, i0 = a.atA ? 0 : m - 1;
        if (!f) return null;
        N = N || D.dp[i0];
        for (let d = 0; d < Math.min(6, m); d++) {
          const i = a.atA ? d : m - 1 - d;
          if (f !== true && !f[i]) continue;
          const p = D.dp[i], [rx, rz] = norm(D.dp, i);
          return { x: p.x + rx * D.lat[k], z: p.z + rz * D.lat[k], y: p.y };
        }
        return null;
      });
      if (!ends[0] || !ends[1]) continue;
      const [A, Bp] = ends, gap = Math.hypot(Bp.x - A.x, Bp.z - A.z);
      if (gap < 0.3 || gap > 12) continue;
      useTile(N.x, N.z); B = RANKS[0];
      const ep = [{ x: A.x, z: A.z, y: A.y }, { x: Bp.x, z: Bp.z, y: Bp.y }], [rx, rz] = norm(ep, 0);
      deckEdge(ep, 0, (N.x - A.x) * rx + (N.z - A.z) * rz > 0 ? 1 : -1, lift() + 0.15, false);
      tri([N, ep[0], ep[1]], lift() + 0.15 - 1.3, CONCRETE, true);
      B = RANKS[rank(Math.min(c.a.e.cls, c.b.e.cls))];
      tri([N, ep[0], ep[1]], lift() - 0.04, PAVING);
    }
    // real tram bridges get the same structure under their track
    B = RANKS[0];
    // (not where a street's deck already carries the track, and with no parapet between two tracks side by side)
    const tb = (this.trams || []).filter((t) => t.bridge && !t.tunnel);
    const segDist = (x, z, a, b) => {
      const ex = b.x - a.x, ez = b.z - a.z, t = clamp(((x - a.x) * ex + (z - a.z) * ez) / (ex * ex + ez * ez || 1e-9), 0, 1);
      return Math.hypot(a.x + ex * t - x, a.z + ez * t - z);
    };
    const otherTrack = (t, x, z) => tb.some((u) => u !== t && u.pts.some((p, i) => i && segDist(x, z, u.pts[i - 1], p) < 1.2));
    for (const t of tb) {
      { const q = t.pts[t.pts.length >> 1]; useTile(q.x, q.z); B = RANKS[0]; }
      const all = Render.densify(t.pts, 4, true);
      const onDeck = all.map((p) => { const r = this.nearestEdge(p.x, p.z, 14, (e) => e.bridge && !e.tunnel); return !!r && r.d < r.e.width / 2 + 1.5; });
      for (let i = 0; i < all.length;) {
        if (onDeck[i]) { i++; continue; }
        let j = i; while (j < all.length && !onDeck[j]) j++;
        const run = all.slice(Math.max(0, i - 1), Math.min(all.length, j + 1));
        if (run.length >= 2) {
          const m = run[run.length >> 1], [rx, rz] = norm(run, run.length >> 1);
          bridge(run, 1.7, 0.2, [-1, 1].map((sd) => !otherTrack(t, m.x + rx * sd * 3.3, m.z + rz * sd * 3.3)), undefined, { kind: 'tram' });
        }
        i = j;
      }
    }
    // railway bridges: the deck with its ballast and two rails, parapets, piers. Tracks side by side (one way per
    // track) share a deck: each reaches halfway to its neighbour, with no parapet between them
    const BALLAST = 0x8d867c, STEEL = 0x55504c, rbs = this.railBridges || [];
    const neighbour = (t, m, rx, rz, sd) => {          // how far off the next track on side sd is (0: none)
      let best = 0;
      for (const u of rbs) {
        if (u === t) continue;
        for (let i = 1; i < u.pts.length; i++) {
          const a = u.pts[i - 1], b = u.pts[i], ex = b.x - a.x, ez = b.z - a.z, f = clamp(((m.x - a.x) * ex + (m.z - a.z) * ez) / (ex * ex + ez * ez || 1e-9), 0, 1);
          const px = a.x + ex * f - m.x, pz = a.z + ez * f - m.z, d = Math.hypot(px, pz);
          if (d > 2.6 && d < 6.5 && (px * rx + pz * rz) * sd > 0 && (!best || d < best)) best = d;
        }
      }
      return best;
    };
    for (const t of rbs) {
      const pts = t.pts, mi = pts.length >> 1, m = pts[mi], [rx, rz] = norm(pts, mi);
      const nl = neighbour(t, m, rx, rz, -1), nr = neighbour(t, m, rx, rz, 1);
      t.span = [nl ? -nl / 2 : -2.4, nr ? nr / 2 : 2.4];
    }
    // (each deck's edge is free only where no other deck reaches over it: where tracks part at a switch, or one
    // deck ends against another, the decks overlap)
    const RG = 16, rgrid = new Map();
    rbs.forEach((u) => {
      for (let i = 1; i < u.pts.length; i++) {
        const a = u.pts[i - 1], b = u.pts[i], r = 8;
        for (let ci = Math.floor((Math.min(a.x, b.x) - r) / RG); ci <= Math.floor((Math.max(a.x, b.x) + r) / RG); ci++) {
          for (let cj = Math.floor((Math.min(a.z, b.z) - r) / RG); cj <= Math.floor((Math.max(a.z, b.z) + r) / RG); cj++) {
            const k = ci * 100000 + cj;
            let l = rgrid.get(k); if (!l) rgrid.set(k, l = []);
            l.push(u, i);
          }
        }
      }
    });
    const underDeck = (t, x, z, y) => {
      const l = rgrid.get(Math.floor(x / RG) * 100000 + Math.floor(z / RG));
      if (!l) return false;
      for (let q = 0; q < l.length; q += 2) {
        const u = l[q], i = l[q + 1];
        if (u === t) continue;
        const a = u.pts[i - 1], b = u.pts[i], ex = b.x - a.x, ez = b.z - a.z, f = ((x - a.x) * ex + (z - a.z) * ez) / (ex * ex + ez * ez || 1e-9);
        if ((i === 1 && f < 0) || (i === u.pts.length - 1 && f > 1)) continue;
        const c = clamp(f, 0, 1), px = a.x + ex * c, pz = a.z + ez * c;
        if (Math.abs(lerp(a.y, b.y, c) - y) > 1.5) continue;
        // (how far that deck reaches on the side the point is)
        const reach = (x - px) * -ez + (z - pz) * ex >= 0 ? u.span[1] : -u.span[0];
        if (Math.hypot(x - px, z - pz) < reach + 0.3) return true;
      }
      return false;
    };
    for (const t of rbs) {
      const pts = t.pts, m = pts[pts.length >> 1], span = t.span;
      useTile(m.x, m.z); B = RANKS[0];
      const free = span.map((o) => flagsOf(pts.map((p, i) => { const [rx, rz] = norm(pts, i); return !underDeck(t, p.x + rx * o, p.z + rz * o, p.y); })));
      // (a railing only where the ground drops away beside the deck: not where the bank has come up to it, near an
      // abutment, nor by track on the ground alongside)
      const rails = span.map((o) => flagsOf(pts.map((p, i) => {
        const [rx, rz] = norm(pts, i), sd = Math.sign(o);
        return p.y + 0.3 - Math.min(gy(p.x + rx * (o + sd * 0.8), p.z + rz * (o + sd * 0.8)), gy(p.x + rx * (o + sd * 2), p.z + rz * (o + sd * 2))) > 1.5;
      })));
      bridge(pts, 2.4, 0.3, free, span, { kind: 'rail', rails });
      flatStrip(pts, span[0], span[1], 0.3, BALLAST);
      for (const o of [-0.75, 0.68]) flatStrip(pts, o, o + 0.07, 0.45, STEEL);
    }
    // footbridges hung from cables that no street of ours runs over (a path over the river): built from their
    // outlines, straight from bank to bank along the outline's length
    for (const b of this.bridgeIndex().list) {
      if (b.used || b.kind !== 5 || b.P.length < 2) continue;
      let cx = 0, cz = 0;
      for (const p of b.P) { cx += p.x; cz += p.z; }
      cx /= b.P.length; cz /= b.P.length;
      let sxx = 0, sxz = 0, szz = 0;
      for (const p of b.P) { const dx = p.x - cx, dz = p.z - cz; sxx += dx * dx; sxz += dx * dz; szz += dz * dz; }
      const th = 0.5 * Math.atan2(2 * sxz, sxx - szz), ux = Math.cos(th), uz = Math.sin(th);
      let t0 = Infinity, t1 = -Infinity;
      for (const p of b.P) { const t = (p.x - cx) * ux + (p.z - cz) * uz; t0 = Math.min(t0, t); t1 = Math.max(t1, t); }
      if (t1 - t0 < 30 || !Terrain.inside(cx, cz)) continue;
      // (each end as high as the bank there)
      const endY = (t, out) => { let y = -Infinity; for (let d = 0; d <= 6; d += 2) y = Math.max(y, gy(cx + ux * (t + out * d), cz + uz * (t + out * d))); return y; };
      const ya = endY(t0, -1), yb = endY(t1, 1), n = Math.ceil((t1 - t0) / 2), dpts = [];
      for (let k = 0; k <= n; k++) { const t = lerp(t0, t1, k / n); dpts.push({ x: cx + ux * t, z: cz + uz * t, y: lerp(ya, yb, k / n) }); }
      useTile(cx, cz); B = RANKS[0];
      bridge(dpts, 1.6, 0.25, [true, true], undefined, { kind: 'foot', real: b });
      flatStrip(dpts, -1.6, 1.6, 0.25, PAVING);
    }
    // railways on the ground: the ballast bed, the sleepers in it (as one darker band: a sleeper every 60 cm would be
    // too many pieces) and the two rails on top, standard gauge, laid on the ground point by point
    const BED = 0xa59d92, SLEEPERS = 0x7a6e62, RAIL = 0xc4c2be;
    for (const [fl, f] of this.map.rails || []) {
      if (fl & 6 || f.length < 4) continue;      // (bridges have their own; tunnels aren't seen)
      const P = [];             // a point every 3 m or less
      for (let i = 0; i < f.length; i += 2) {
        const x = f[i] / 10, z = f[i + 1] / 10, q = P[P.length - 1];
        if (q) { const n = Math.ceil(Math.hypot(x - q.x, z - q.z) / 3); for (let k = 1; k < n; k++) P.push({ x: lerp(q.x, x, k / n), z: lerp(q.z, z, k / n) }); }
        P.push({ x, z });
      }
      // in pieces of ~120 m, each in the tile it lies in (so far tiles can leave it out)
      for (let i0 = 0; i0 < P.length - 1;) {
        let i1 = i0, L = 0;
        while (i1 < P.length - 1 && L < 120) { L += Math.hypot(P[i1 + 1].x - P[i1].x, P[i1 + 1].z - P[i1].z); i1++; }
        const run = P.slice(i0, i1 + 1).filter((p) => Terrain.inside(p.x, p.z)).map((p) => ({ x: p.x, z: p.z, y: gy(p.x, p.z), g: true }));
        i0 = i1;
        if (run.length < 2) continue;
        const mid = run[run.length >> 1];
        useTile(mid.x, mid.z); B = RANKS[0];
        const side = fl & 1, bw = side ? 1.4 : 1.7;
        flatStrip(run, -bw, bw, 0.22, BED);
        flatStrip(run, -1.15, 1.15, 0.3, SLEEPERS);
        for (const o of [-0.8, 0.71]) flatStrip(run, o, o + 0.09, 0.42, RAIL);
      }
    }
    // round the junctions' corners, the pavements (or verges), and the pavements across their straight sides: on the
    // ground, between the kerb and the back of the pavement, each triangle turned to face up
    for (const k of cornerPieces) {
      useTile(k.x, k.z); B = k.pave ? RANKS[0] : SH;
      col.setHex(k.pave ? PAVE : SHOULDER);
      // (out on a deck: on the deck, at the streets' heights)
      const n = k.inner.length, base = B.P.length / 3, up = k.pave ? 0.3 : 0.12;
      for (let i = 0; i < n; i++) for (const p of [k.inner[i], k.outer[i]]) { const y = k.air ? p.y : k.surf(p.x, p.z); push(p.x, y + up, p.z, k.air ? 0 : y > gy(p.x, p.z) + 0.1 ? 2 : 1); }
      for (let i = 0; i < n - 1; i++) {
        const q = base + 2 * i;
        for (const [u, v, t] of [[q, q + 1, q + 2], [q + 2, q + 1, q + 3]]) {
          const P = B.P, ax = P[3 * u], az = P[3 * u + 2], bx = P[3 * v], bz = P[3 * v + 2], cx = P[3 * t], cz = P[3 * t + 2];
          const face = (bz - az) * (cx - ax) - (bx - ax) * (cz - az) > 0;
          B.I.push(u, face ? v : t, face ? t : v);
        }
      }
      if (!k.pave) continue;
      groundWall(k.inner, 0.13, 0.3, k.air, k.surf); groundWall(k.outer, -0.15, 0.3, k.air, k.surf);
      if (!k.open[0]) groundWall([k.inner[0], k.outer[0]], -0.15, 0.3, k.air, k.surf);
      if (!k.open[1]) groundWall([k.inner[n - 1], k.outer[n - 1]], -0.15, 0.3, k.air, k.surf);
    }
    // the junction surfaces
    for (const j of junctions) {
      useTile(j.c.x, j.c.z); B = RANKS[rank(j.top.cls)];
      const hex = ASPHALT[j.top.cls] ?? ASPHALT[6];
      if (j.g) fill(j.ring, hex, 0.15, j.surf); else fan(j.c, j.ring, hex);
    }

    // ---- far away the same streets plainer: a strip every 12 m or so from end to end (over the junctions too, so
    // no junction surfaces), pavements as flat strips beside it, no kerbs or walls; decks as their tops
    const farTiles = new Map();
    for (const e of this.edges) {
      if (!road(e)) continue;
      const q = e.poly.at(e.len / 2), k = Lod.tileOf(q.x, q.z);
      let FR = farTiles.get(k);
      if (!FR) farTiles.set(k, FR = [layer(), layer(), layer(), layer(), layer()]);
      const n = Math.max(1, Math.ceil(e.len / 12)), pts = [], w = e.width / 2, L = lift(e.cls);
      for (let i = 0; i <= n; i++) {
        const s = e.len * i / n, p = e.poly.at(s);
        pts.push({ x: p.x, z: p.z, y: e.bridge ? p.y : this.profY(e, s) });
      }
      B = FR[rank(e.cls)];
      flatStrip(pts, -w, w, L, ASPHALT[e.cls] ?? ASPHALT[6]);
      if (hasPavement(e) || e.bridge) {
        const h = hasPavement(e) ? 2.2 : 1, hex = e.bridge ? CONCRETE : PAVE;
        B = FR[0]; flatStrip(pts, -w - h, -w, L + 0.1, hex); flatStrip(pts, w, w + h, L + 0.1, hex);
      }
    }

    const grp = new THREE.Group();
    // the ground's normal, for whatever lies on it: every piece over the same spot is lit the same
    const groundNormal = (x, z) => {
      // (the gentler of the slopes on the two sides, none where they disagree, and no steeper than a street is: a
      // cutting or a drop beside the street is not its slope, and would shade it with dark blotches)
      const d = 2.5, h = gy(x, z), slope = (a, b) => {
        const f = (a - h) / d, r = (h - b) / d;
        return f * r <= 0 ? 0 : clamp(Math.abs(f) < Math.abs(r) ? f : r, -0.25, 0.25);
      };
      const dx = slope(gy(x + d, z), gy(x - d, z)), dz = slope(gy(x, z + d), gy(x, z - d)), l = Math.hypot(dx, 1, dz);
      return [-dx / l, 1 / l, -dz / l];
    };
    const geo = (P, C, I, G) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
      if (C) g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
      g.setIndex(P.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(I, 1) : new THREE.Uint16BufferAttribute(I, 1));
      g.computeVertexNormals();
      if (G) {
        const N = g.attributes.normal.array;
        for (let v = 0; v < G.length; v++) if (G[v]) { const n = G[v] === 2 ? [0, 1, 0] : groundNormal(P[3 * v], P[3 * v + 2]); N[3 * v] = n[0]; N[3 * v + 1] = n[1]; N[3 * v + 2] = n[2]; }
      }
      return g;
    };
    // ---------- painted on the road ----------
    // shapes laid on street e at s, for who drives along it (fwd) or against: each a convex outline [metres on, metres
    // to the right]
    const paint = (e, s, fwd, shapes) => {
      const q0 = e.poly.at(clamp(s, 0, e.len)), sg = fwd ? 1 : -1;
      useTile(q0.x, q0.z);
      for (const P of shapes) {
        const base = M.P.length / 3;
        for (const [u, v] of P) {
          const t = clamp(s + sg * u, 0, e.len), q = e.poly.at(t), o = sg * v, x = q.x - q.dz * o, z = q.z + q.dx * o;
          M.P.push(x, yAt(e.bridge ? { y: q.y, b: true } : { y: this.profY(e, t), g: true, m: this.atMouth(e, t) }, x, z) + lift(e.cls) + 0.012, z);
        }
        for (let i = 1; i < P.length - 1; i++) {
          const [a, b, c] = [P[0], P[i], P[i + 1]], up = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) < 0;
          M.I.push(base, base + (up ? i : i + 1), base + (up ? i + 1 : i));
        }
      }
    };
    const rect = (u0, u1, v0, v1) => [[u0, v0], [u0, v1], [u1, v1], [u1, v0]];
    // the part of the road those driving into junction n along k have: [from, to], metres to the right of its middle
    const half = (e) => [e.oneway ? 0.25 - e.width / 2 : 0.15, e.width / 2 - 0.25];
    // a line across it where they stop (at a light or a stop sign), or the row of triangles where they give way
    const across = (k, teeth) => {
      const e = this.edges[k >> 1], fwd = !!(k & 1), n = fwd ? e.b : e.a, back = Signals.line(n, k);
      if (!road(e) || e.cls === PED || e.len < back + 1) return;
      const [v0, v1] = half(e), T = [];
      if (!teeth) T.push(rect(-0.4, 0, v0, v1));
      else { const m = Math.max(2, Math.floor((v1 - v0) / 0.9)), d = (v1 - v0) / m; for (let i = 0; i < m; i++) T.push([[0, v0 + d * (i + 0.18)], [0, v0 + d * (i + 0.82)], [-0.75, v0 + d * (i + 0.5)]]); }
      paint(e, fwd ? e.len - back : back, fwd, T);
    };
    for (const c of Signals.ctls) for (const a of c.appr) across(a.key, false);
    for (const k of this.signs) { const e = this.edges[k >> 1]; if (!Signals.byNode.has(k & 1 ? e.b : e.a)) across(k, !this.stopSigns.has(k)); }
    for (const n of this.nodes) if (n.adj.some((j) => j.e.ring)) for (const j of n.adj) {
      const k = j.e.id * 2 + (j.fwd ? 0 : 1);
      if (!j.e.ring && !(j.e.oneway && j.fwd) && j.e.cls !== TRAMWAY && !this.signs.has(k)) across(k, true);
    }
    const ruled = this.map.traffic;
    if (ruled) {
      // zebra crossings
      for (let i = 0; i < ruled.cross.length; i += 2) {
        // (on the ground, where one is under a bridge)
        const near = (d, f) => this.nearestEdge(ruled.cross[i] / 10, ruled.cross[i + 1] / 10, d, (e) => road(e) && e.cls >= 2 && e.cls <= 7 && f(e));
        const ne = near(3, (e) => !e.bridge) || (near(20, (e) => !e.bridge) ? null : near(3, () => true));
        if (!ne || ne.e.len < 6) continue;
        const w = ne.e.width / 2 - 0.3, m = Math.max(3, Math.round(2 * w / 1.05)), d = 2 * w / m, T = [];
        for (let q = 0; q < m; q++) T.push(rect(-1.6, 1.6, -w + d * (q + 0.25), -w + d * (q + 0.75)));
        paint(ne.e, clamp(ne.s, 1.8, ne.e.len - 1.8), true, T);
      }
      // arrows in the lanes up to a junction (where the road is drawn with as many lanes as the signs have)
      const ARROW = {
        through: [rect(0, 2.6, -0.08, 0.08), [[2.5, -0.35], [2.5, 0.35], [3.9, 0]]],
        right: [rect(0, 1.9, -0.08, 0.08), rect(1.74, 1.9, 0, 0.5), [[1.3, 0.45], [2.34, 0.45], [1.82, 1.15]]],
      };
      ARROW.left = ARROW.right.map((P) => P.map(([u, v]) => [u, -v]));
      const which = (t) => (/left/.test(t) ? 'left' : /right/.test(t) ? 'right' : t === 'through' ? 'through' : null);
      for (const [id, fw, bw] of ruled.lanes) for (const [str, fwd] of [[fw, true], [bw, false]]) {
        const e = this.edges[id], L = str ? str.split('|') : [];
        if (!e || !road(e) || L.length < 2 || e.cls > 6) continue;
        const n = fwd ? e.b : e.a, back = Signals.ways(n) ? Signals.line(n, id * 2 + (fwd ? 1 : 0)) : 0, all = lanesOf(e.cls, e.lanes, e.oneway);
        if (!back || e.len < back + 9 || (e.oneway ? all : Math.round(all / 2)) !== L.length) continue;
        const [v0, v1] = half(e), d = (v1 - v0) / L.length;
        L.forEach((l, i) => {
          const T = [...new Set(l.split(';').map(which))].filter((t) => t && !/merge/.test(l)).flatMap((t) => ARROW[t]).map((P) => P.map(([u, v]) => [u, v + v0 + d * (i + 0.5)]));
          if (T.length) paint(e, fwd ? e.len - back - 7.5 : back + 7.5, fwd, T);
        });
      }
    }
    const off = (f, u) => ({ polygonOffset: true, polygonOffsetFactor: f, polygonOffsetUnits: u });
    const rankMat = [0, 1, 2, 3, 4].map((r) => new THREE.MeshLambertMaterial({ vertexColors: true, ...off(-2 - r, -4 - 2 * r) }));
    const vergeMat = new THREE.MeshLambertMaterial({ vertexColors: true, ...off(-1.5, -3) });
    const markMat = new THREE.MeshLambertMaterial({ color: 0xe8e6df, ...off(-8, -16) });
    // the railing's picture: a handrail, a lower rail and balusters, see-through between them
    const rc = document.createElement('canvas'); rc.width = rc.height = 64;
    { const g = rc.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 64, 7); g.fillRect(0, 50, 64, 4); g.fillRect(0, 60, 64, 4);
      for (let x = 2; x < 64; x += 13) g.fillRect(x, 0, 3, 64); g.fillRect(0, 0, 5, 64); }
    const railTex = new THREE.CanvasTexture(rc);
    railTex.wrapS = THREE.RepeatWrapping; railTex.anisotropy = 4;
    const railMat = new THREE.MeshLambertMaterial({ color: 0x575c61, map: railTex, alphaTest: 0.45, side: THREE.DoubleSide });
    for (const [k, t] of tiles) {
      const c = Lod.tileCentre(k), tg = new THREE.Group();
      if (t.S.P.length) tg.add(new THREE.Mesh(geo(t.S.P, t.S.C, t.S.I, t.S.G), vergeMat));
      t.R.forEach((R, r) => { if (R.P.length) tg.add(new THREE.Mesh(geo(R.P, R.C, R.I, R.G), rankMat[r])); });
      if (t.L.P.length) { const g = geo(t.L.P, null, t.L.I); g.setAttribute('uv', new THREE.Float32BufferAttribute(t.L.U, 2)); tg.add(new THREE.Mesh(g, railMat)); }
      if (!tg.children.length) continue;
      grp.add(tg); Lod.add(tg, c.x, c.z, this.ROADS_NEAR);           // streets in full near by ...
    }
    for (const [k, FR] of farTiles) {
      const c = Lod.tileCentre(k), tg = new THREE.Group();
      FR.forEach((R, r) => { if (R.P.length) tg.add(new THREE.Mesh(geo(R.P, R.C, R.I), rankMat[r])); });
      if (!tg.children.length) continue;
      grp.add(tg); Lod.add(tg, c.x, c.z, 7000, this.ROADS_NEAR);   // ... plainer out to 7 km (then the ground map)
    }
    for (const [k, t] of tiles) {
      const c = Lod.tileCentre(k);
      if (t.M.P.length) { const mk = new THREE.Mesh(geo(t.M.P, null, t.M.I), markMat); grp.add(mk); Lod.add(mk, c.x, c.z, 1500); }
    }
    // piers and posts: round (columns, and cutwater piers in a river), boxes (crossbeams, posts) and tapering walls
    const taper = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), tp = taper.attributes.position;
    for (let v = 0; v < tp.count; v++) if (tp.getY(v) > 0.5) { tp.setX(v, tp.getX(v) * 0.84); tp.setZ(v, tp.getZ(v) * 0.8); }
    taper.computeVertexNormals();
    const kinds = [[boxes, new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)], [cols, new THREE.CylinderGeometry(0.5, 0.5, 1, 14).translate(0, 0.5, 0)], [tapers, taper]];
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), sc = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0);
    for (const [list, g] of kinds) {
      if (!list.length) continue;
      const im = new THREE.InstancedMesh(g, new THREE.MeshLambertMaterial({ color: 0xffffff }), list.length);
      list.forEach(([x, y, z, h, ang, a, b, hex], k) => {
        q.setFromAxisAngle(Y, ang); m4.compose(v.set(x, y, z), q, sc.set(a, h, b)); im.setMatrixAt(k, m4);
        im.setColorAt(k, col.setHex(hex));
      });
      grp.add(im);
    }
    grp.name = 'roads';
    return grp;
  },

  // ---------- 3D buildings ----------
  buildBuildings() {
    const m = this.map, rnd = mulberry32(7), buckets = new Map();
    let pos, nor, col;
    const c = new THREE.Color(), roofC = new THREE.Color(), tile = new THREE.Color(0xa65a44), grey = new THREE.Color(0x8f9296);
    const red = { zilina: 0.45, kosice: 0.45, praha: 0.6, innsbruck: 0.25, bern: 0.55, lausanne: 0.4 }[m.base || m.key] ?? 0.35;
    // a block on the outline P from y0 up to y1: its walls, and its top (lid) and underside (under) if they show
    const block = (P, sgn, y0, y1, lid, under) => {
      const n = P.length;
      for (let i = 0; i < n; i++) {
        const p = P[i], q = P[(i + 1) % n], dx = q.x - p.x, dz = q.z - p.z, L = Math.hypot(dx, dz) || 1;
        const nx = sgn * dz / L, nz = -sgn * dx / L;
        // e1 × up = (-dz, 0, dx); outward is (nx, nz): pick the winding that faces out
        const flip = (-dz * nx + dx * nz) < 0;
        const order = flip ? [[p, y0], [q, y1], [q, y0], [p, y0], [p, y1], [q, y1]]
                           : [[p, y0], [q, y0], [q, y1], [p, y0], [q, y1], [p, y1]];
        const shade = 0.86 + 0.14 * Math.abs(nx);           // a little variation between façades
        for (const [pt, y] of order) {
          pos.push(pt.x, y, pt.z); nor.push(nx, 0, nz);
          const f = y === y0 ? 0.82 : 1;
          col.push(c.r * shade * f, c.g * shade * f, c.b * shade * f);
        }
      }
      if (!lid && !under) return;
      const tris = THREE.ShapeUtils.triangulateShape(P.map((p) => new THREE.Vector2(p.x, p.z)), []);
      for (const [i, j, k] of tris) {
        const a = P[i], bb = P[j], cc = P[k];
        const up = (bb.z - a.z) * (cc.x - a.x) - (bb.x - a.x) * (cc.z - a.z) > 0;
        if (lid) for (const p of (up ? [a, bb, cc] : [a, cc, bb])) { pos.push(p.x, y1, p.z); nor.push(0, 1, 0); col.push(roofC.r, roofC.g, roofC.b); }
        if (under) for (const p of (up ? [a, cc, bb] : [a, bb, cc])) { pos.push(p.x, y0, p.z); nor.push(0, -1, 0); col.push(c.r * 0.7, c.g * 0.7, c.b * 0.7); }
      }
    };
    // what of the outline P lies further than h to one side (sd) of the line through (x, z) along (dx, dz)
    const beside = (P, x, z, dx, dz, h, sd) => {
      const d = (p) => sd * ((p.x - x) * -dz + (p.z - z) * dx) - h, out = [];
      P.forEach((p, i) => {
        const q = P[(i + 1) % P.length], a = d(p), b = d(q);
        if (a >= 0) out.push(p);
        if (a >= 0 !== b >= 0) { const t = a / (a - b); out.push({ x: lerp(p.x, q.x, t), z: lerp(p.z, q.z, t) }); }
      });
      return out.length >= 3 ? out : null;
    };
    const post = (x, z, y0, y1) => block([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => ({ x: x + a * 0.17, z: z + b * 0.17 })), 1, y0, y1);
    m.buildings.forEach((b, at) => {
      const cls = m.bclasses[b[0]], h = b[1] / 10, n = (b.length - 2) / 2;
      const P = [];
      for (let i = 0; i < n; i++) P.push({ x: b[2 + 2 * i] / 10, z: b[3 + 2 * i] / 10 });
      let A = 0, gy = 0, gmin = Infinity;
      for (let i = 0; i < n; i++) {
        const p = P[i], q = P[(i + 1) % n]; A += p.x * q.z - q.x * p.z;
        const y = Terrain.height(p.x, p.z); gy += y; gmin = Math.min(gmin, y);
      }
      A /= 2; gy /= n;
      // into its tile's mesh: small buildings and big ones apart (the small are left out sooner with distance)
      { const small = Math.abs(A) < 250 && h < 12, k = Lod.tileOf(P[0].x, P[0].z) + (small ? 's' : 'b');
        let bk = buckets.get(k); if (!bk) buckets.set(k, bk = { pos: [], nor: [], col: [], small, tile: Lod.tileOf(P[0].x, P[0].z) });
        pos = bk.pos; nor = bk.nor; col = bk.col; }
      const top = gy + h, base = gmin - 1.5, sgn = A > 0 ? 1 : -1;
      const v = 0.94 + rnd() * 0.1;
      c.setHex(BCOLORS[cls] || BCOLORS.none).multiplyScalar(v);
      const tiled = (cls === 'home' || cls === 'mixed' || cls === 'civic') && h < 26 && Math.abs(A) < 2500 && rnd() < red;
      roofC.copy(tiled ? tile : grey).multiplyScalar(0.9 + rnd() * 0.15);
      if (!tiled && cls !== 'none') roofC.lerp(c, 0.45);
      const o = this.open.get(at);
      if (!o) { block(P, sgn, base, top, true); return; }
      // over a street: how high the street is there, and so the underside
      let road = -Infinity;
      for (const [e, s0, s1] of o.ways || []) for (let s = s0; s <= s1; s += 3) road = Math.max(road, e.bridge ? e.poly.at(s).y : this.profY(e, s));
      if (o.roof) for (const p of P) { const ne = this.nearestEdge(p.x, p.z, 8, (e) => e.cls !== PED && e.cls !== TRAMWAY && !e.bridge); if (ne && ne.d < ne.e.width / 2 + 2) road = Math.max(road, this.profY(ne.e, ne.s)); }
      const y0 = Math.max(o.roof ? top - 0.45 : 0, road + ((o.ways || []).some(([e]) => e.wire0) ? 6.6 : 4.7)), long = (o.ways || []).some(([, s0, s1]) => s1 - s0 > 25);
      block(P, sgn, y0, Math.max(top, y0 + 0.45), true, true);
      if (o.roof || long) {
        // on posts: at its corners and along its sides, none in a street
        for (let i = 0; i < n; i++) {
          const p = P[i], q = P[(i + 1) % n], L = Math.hypot(q.x - p.x, q.z - p.z), k = Math.ceil(L / 9);
          if (L < 2) continue;
          for (let t = 0; t < k; t++) {
            const x = lerp(p.x, q.x, (t + 0.04) / k), z = lerp(p.z, q.z, (t + 0.04) / k), ne = this.nearestEdge(x, z, 14, (e) => e.cls !== PED && !e.tunnel && !e.bridge);
            if (!ne || ne.d > ne.e.width / 2 + 0.4) post(x, z, Terrain.height(x, z) - 0.5, y0);
          }
        }
        return;
      }
      // its ground floor either side of the way through
      let parts = [P];
      for (const [e, s0, s1] of o.ways) {
        const a = e.poly.at(s0), b = e.poly.at(Math.max(s1, s0 + 0.5)), L = Math.hypot(b.x - a.x, b.z - a.z) || 1, dx = (b.x - a.x) / L, dz = (b.z - a.z) / L;
        parts = parts.flatMap((q) => [1, -1].map((sd) => beside(q, a.x, a.z, dx, dz, e.width / 2 + 0.5, sd))).filter(Boolean);
      }
      for (const q of parts) block(q, sgn, base, y0);
    });
    const grp = new THREE.Group(), mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    for (const bk of buckets.values()) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(bk.pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(bk.nor, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(bk.col, 3));
      const mesh = new THREE.Mesh(g, mat), c = Lod.tileCentre(bk.tile);
      grp.add(mesh); Lod.add(mesh, c.x, c.z, bk.small ? 2500 : 12000);
    }
    grp.name = 'buildings';
    return grp;
  },

  // ---------- trees in parks and woods ----------
  buildTrees() {
    const m = this.map, rnd = mulberry32(11), pts = [];
    const inside = (r, x, z) => {
      let c = false;
      for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
        const xi = r[i] / 10, zi = r[i + 1] / 10, xj = r[j] / 10, zj = r[j + 1] / 10;
        if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) c = !c;
      }
      return c;
    };
    for (const [kind, outer, ...holes] of m.green) {
      const per = { forest: 70, park: 220, cemetery: 160, grass: 0, pitch: 0 }[kind];
      if (!per) continue;
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, A = 0;
      for (let i = 0; i < outer.length; i += 2) { x0 = Math.min(x0, outer[i] / 10); x1 = Math.max(x1, outer[i] / 10); z0 = Math.min(z0, outer[i + 1] / 10); z1 = Math.max(z1, outer[i + 1] / 10); }
      for (let i = 0, j = outer.length - 2; i < outer.length; j = i, i += 2) A += (outer[j] / 10) * (outer[i + 1] / 10) - (outer[i] / 10) * (outer[j + 1] / 10);
      const want = Math.min(4000, Math.abs(A / 2) / per);
      for (let t = 0, got = 0; t < want * 3 && got < want; t++) {
        const x = lerp(x0, x1, rnd()), z = lerp(z0, z1, rnd());
        if (!inside(outer, x, z) || holes.some((h) => inside(h, x, z))) continue;
        const ne = this.nearestEdge(x, z, 9);
        if (ne && ne.d < ne.e.width / 2 + 2.5) continue;
        pts.push(x, z, kind === 'forest' ? 1 : 0); got++;
      }
      if (pts.length > 3 * 60000) break;
    }
    // one instanced mesh per tile, left out beyond a few km
    const geo = new THREE.IcosahedronGeometry(1, 0), farGeo = new THREE.OctahedronGeometry(1, 0);
    geo.translate(0, 1, 0); farGeo.translate(0, 1, 0);
    const mat = new THREE.MeshLambertMaterial({ color: 0xffffff }), byTile = new Map();
    for (let i = 0; i < pts.length; i += 3) {
      const k = Lod.tileOf(pts[i], pts[i + 1]);
      if (!byTile.has(k)) byTile.set(k, []);
      byTile.get(k).push(i);
    }
    const grp = new THREE.Group();
    const M = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), c = new THREE.Color(), Y = new THREE.Vector3(0, 1, 0);
    for (const [k, list] of byTile) {
      const mesh = new THREE.InstancedMesh(geo, mat, list.length);
      list.forEach((i, n) => {
        const x = pts[i], z = pts[i + 1], forest = pts[i + 2];
        const r = 2.6 + rnd() * 2.6;
        s.set(r, r * (1.1 + rnd() * 0.6), r); p.set(x, Terrain.height(x, z) + 1.2, z);
        q.setFromAxisAngle(Y, rnd() * 6.28);
        M.compose(p, q, s); mesh.setMatrixAt(n, M);
        c.setHSL(0.24 + rnd() * 0.08, 0.38 + rnd() * 0.2, (forest ? 0.3 : 0.36) + rnd() * 0.1);
        mesh.setColorAt(n, c);
      });
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      const ct = Lod.tileCentre(k);
      grp.add(mesh); Lod.add(mesh, ct.x, ct.z, this.TREES_NEAR);
      // further off the same trees cruder (8 faces, not 20), sharing their places and colours
      const far = new THREE.InstancedMesh(farGeo, mat, list.length);
      far.instanceMatrix = mesh.instanceMatrix; far.instanceColor = mesh.instanceColor;
      grp.add(far); Lod.add(far, ct.x, ct.z, 3500, this.TREES_NEAR);
    }
    grp.name = 'trees';
    return grp;
  },

  // ---------- who lives and works where ----------
  // per building: residents, jobs, shoppers, pupils, visitors; summed into ZONE × ZONE m zones
  buildDemand() {
    const m = this.map, B = [];
    const zx = this.zx = Math.ceil(Terrain.W / ZONE), zz = this.zz = Math.ceil(Terrain.D / ZONE);
    const Z = this.zones = [];
    for (let j = 0; j < zz; j++) for (let i = 0; i < zx; i++) {
      Z.push({ id: Z.length, i, j, x: (i + 0.5) * ZONE, z: (j + 0.5) * ZONE, res: 0, jobs: 0, shop: 0, school: 0, visit: 0, tour: 0, b: [] });
    }
    for (const b of m.buildings) {
      const cls = m.bclasses[b[0]], h = b[1] / 10, n = (b.length - 2) / 2;
      if (cls === 'none') continue;
      let A = 0, cx = 0, cz = 0;
      for (let i = 0; i < n; i++) {
        const x1 = b[2 + 2 * i] / 10, z1 = b[3 + 2 * i] / 10, x2 = b[2 + 2 * ((i + 1) % n)] / 10, z2 = b[3 + 2 * ((i + 1) % n)] / 10;
        A += x1 * z2 - x2 * z1; cx += x1; cz += z1;
      }
      A = Math.abs(A / 2); cx /= n; cz /= n;
      const floors = Math.max(1, Math.round((h - 1) / 3.2)), F = A * floors;
      const r = { x: cx, z: cz, res: 0, jobs: 0, shop: 0, school: 0, visit: 0, tour: 0 };
      switch (cls) {
        case 'home': r.res = F / 42; break;
        case 'mixed': r.res = F * 0.55 / 42; r.jobs = F * 0.45 / 40; r.shop = F * 0.12 / 25; break;
        case 'work': r.jobs = F / 28; r.visit = F / 400; break;
        case 'shop': r.jobs = F / 70; r.shop = F / 18; break;
        case 'industry': r.jobs = F / 140; break;
        case 'school': r.school = F / 11; r.jobs = F / 110; break;
        case 'health': r.jobs = F / 45; r.visit = F / 50; break;
        case 'civic': r.visit = F / 45; r.jobs = F / 300; r.tour = F / 120; break;
        case 'station': r.jobs = F / 80; r.shop = F / 60; break;
        case 'hotel': r.tour = F / 40; r.jobs = F / 90; break;
      }
      const zi = clamp(Math.floor(cx / ZONE), 0, zx - 1), zj = clamp(Math.floor(cz / ZONE), 0, zz - 1), zn = Z[zj * zx + zi];
      for (const k of ['res', 'jobs', 'shop', 'school', 'visit', 'tour']) zn[k] += r[k];
      zn.b.push(B.length);
      B.push(r);
    }
    this.blds = B;
    const real = RESIDENTS[m.base || m.key], k = real ? real / B.reduce((a, r) => a + r.res, 0) : 1;
    for (const r of B) r.res *= k;
    for (const zn of Z) zn.res *= k;
    // zone centres follow where the people are, not the middle of the square
    for (const zn of Z) {
      let w = 0, x = 0, z = 0;
      for (const i of zn.b) { const r = B[i], q = r.res + r.jobs + r.shop + 0.1; w += q; x += r.x * q; z += r.z * q; }
      if (w) { zn.x = x / w; zn.z = z / w; }
      zn.size = zn.res + zn.jobs + zn.shop * 0.5;
    }
    const maxSize = Math.max(...Z.map((z) => z.size));
    for (const zn of Z) zn.density = zn.size / (maxSize || 1);
    this.totals = { res: 0, jobs: 0, shop: 0, school: 0, visit: 0, tour: 0 };
    for (const zn of Z) for (const k in this.totals) this.totals[k] += zn[k];
    // the railway stations: everybody arriving by train needs to get on into town
    this.stations = m.stations.map((s) => ({ ...s, zone: this.zoneAt(s.x, s.z) }));
  },

  zoneAt(x, z) {
    const i = clamp(Math.floor(x / ZONE), 0, this.zx - 1), j = clamp(Math.floor(z / ZONE), 0, this.zz - 1);
    return j * this.zx + i;
  },
};
