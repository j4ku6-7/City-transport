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
const TRAM_MAX_GRADE = 0.085;       // steeper than this, trams can't climb (real adhesion trams manage 7–9%)
const ZONE = 200;                   // demand zones, metres
const BCOLORS = {
  none: 0xc9c2b6, home: 0xddd2bf, mixed: 0xe0cfb6, work: 0xc9d1d8, shop: 0xe0c9b6, industry: 0xc4c0b9,
  school: 0xdccf9e, health: 0xdcc3c0, civic: 0xd6c9ae, station: 0xcac1b1, hotel: 0xd4c4d6,
};

const City = {
  load(map) {
    this.map = map;
    this.smoothRails(map);
    this.bridgeDips(map);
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
        name: map.names[nameIdx] || '', lanes, pts, width: ROADS[cls][1],
      };
      this.edgeHeights(e);
      A.adj.push({ e, to: B, fwd: true }); B.adj.push({ e, to: A, fwd: false });
      return e;
    });
    // earth ramps up to the bridges, then the heights again on top of them, then the bridge decks
    this._obst = null; this._bed = null;
    this.indexEdges();
    // measured ground already has the real embankments; only coarse elevation data needs them made up
    if (!Terrain.measured && this.embankments()) {
      for (const n of this.nodes) n.y = Terrain.height(n.x, n.z);
      for (const e of this.edges) this.edgeHeights(e);
    }
    // every street graded smooth, and the ground shaped to it
    this.grade();
    this.indexEdges();
    this.shapeBridges();
    this.indexEdges();
    // the railway on the ground now the streets have shaped it: a hole one dug (a street passing under the track)
    // bridged, then the track's bed graded smooth
    this.bridgeDips(map);
    this.gradeRails();
    this.tunnelMouths();
    this.loadTrams();
    this.baseEdges = this.edges.length;          // (the save stamp counts only these: see Game.dataStamp)
    this.fillTrackGaps();
    this.linkTrackPieces();
    this.markMain();                  // after the bridges have their real gradients, and the track is whole
    this.loadRailBridges();
    // traffic lights where a main road meets other proper streets (see Signals)
    for (const n of this.nodes) n.signal = Signals.wants(n);
    Signals.setup();
  },
  // Tram-only track was joined, when the city was baked, to the nearest street junction up to 40 m off. Where a
  // track only passes near a street (across a roundabout) it was cut there and both pieces went out to that
  // junction and back: a spike, which trams would turn round in. Such pairs are joined to each other instead, at
  // a node of their own where the track is. Returns the edge records (changed ones copied; ids unchanged).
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
    for (let i = 0; i < pts.length; i++) pts[i].y = (e.bridge || e.tunnel) ? lerp(A.y, B.y, L ? cum[i] / L : 0) : Terrain.height(pts[i].x, pts[i].z);
    let grade = 0;
    if (!e.bridge && !e.tunnel) {
      let px = pts[0].x, pz = pts[0].z, py = pts[0].y, acc = 0;
      for (let i = 1; i < pts.length; i++) {
        const n = Math.max(1, Math.ceil((cum[i] - cum[i - 1]) / 10));
        for (let k = 1; k <= n; k++) {
          const x = lerp(pts[i - 1].x, pts[i].x, k / n), z = lerp(pts[i - 1].z, pts[i].z, k / n), y = Terrain.height(x, z);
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
  // the fine ground points on the bed of a railway track on the ground (within its half-width and a metre more):
  // the ground there is the track's, and nothing built beside it (a ramp's embankment, a street eased into the
  // ground around it) piles earth onto it. A set of fine point ids, made once
  trackBed() {
    if (this._bed) return this._bed;
    const T = Terrain, fc = T.cell / T.F, bits = new Uint8Array(Math.ceil(T.fnx * T.fnz / 8)), O = this.obstacleIndex(), done = new Set();
    for (const l of O.grid.values()) for (const sg of l) {
      if (sg.kind !== 'rail' || done.has(sg)) continue;
      done.add(sg);
      // (a piece of 5 m at a time: a long diagonal one's box would be mostly far from it)
      const R = sg.half + 1, len = Math.hypot(sg.bx - sg.ax, sg.bz - sg.az), np = Math.max(1, Math.ceil(len / 5));
      if (Math.max(sg.ax, sg.bx) < -R || Math.min(sg.ax, sg.bx) > T.W + R || Math.max(sg.az, sg.bz) < -R || Math.min(sg.az, sg.bz) > T.D + R) continue;   // (off the map)
      for (let p = 0; p < np; p++) {
        const ax = lerp(sg.ax, sg.bx, p / np), az = lerp(sg.az, sg.bz, p / np), bx = lerp(sg.ax, sg.bx, (p + 1) / np), bz = lerp(sg.az, sg.bz, (p + 1) / np);
        const ex = bx - ax, ez = bz - az, L2 = ex * ex + ez * ez || 1e-9;
        const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - R) / fc)), i1 = Math.min(T.fnx - 1, Math.ceil((Math.max(ax, bx) + R) / fc));
        const j0 = Math.max(0, Math.floor((Math.min(az, bz) - R) / fc)), j1 = Math.min(T.fnz - 1, Math.ceil((Math.max(az, bz) + R) / fc));
        for (let fj = j0; fj <= j1; fj++) for (let fi = i0; fi <= i1; fi++) {
          const x = fi * fc, z = fj * fc, t = clamp(((x - ax) * ex + (z - az) * ez) / L2, 0, 1), dx = ax + ex * t - x, dz = az + ez * t - z;
          if (dx * dx + dz * dz <= R * R) { const id = fj * T.fnx + fi; bits[id >> 3] |= 1 << (id & 7); }
        }
      }
    }
    return (this._bed = { has: (id) => (bits[id >> 3] & (1 << (id & 7))) !== 0 });
  },
  // whether the railway nearest (x, z) on the ground runs along direction (dx, dz) (within ~35°), not across it
  railAlong(x, z, dx, dz) {
    const O = this.obstacleIndex(), gi = Math.floor(x / O.G), gj = Math.floor(z / O.G), L = Math.hypot(dx, dz) || 1;
    let best = null, bd = Infinity;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const sg of O.grid.get((gi + a) * 100000 + gj + b) || []) {
      if (sg.kind !== 'rail') continue;
      const ex = sg.bx - sg.ax, ez = sg.bz - sg.az, t = clamp(((x - sg.ax) * ex + (z - sg.az) * ez) / (ex * ex + ez * ez || 1e-9), 0, 1);
      const d = Math.hypot(sg.ax + ex * t - x, sg.az + ez * t - z);
      if (d < bd) { bd = d; best = sg; }
    }
    if (!best) return false;
    const ex = best.bx - best.ax, ez = best.bz - best.az;
    return Math.abs(ex * dx + ez * dz) / ((Math.hypot(ex, ez) || 1) * L) > 0.82;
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
  deckProfile(P, yA, yB, g = 0.05, skip = new Set()) {
    const cum = [0];
    for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + Math.hypot(P[i].x - P[i - 1].x, P[i].z - P[i - 1].z));
    const L = cum[cum.length - 1], n = Math.max(1, Math.round(L / 2)), S = [], X = [], Z = [], D = [];
    for (let k = 0, i = 0; k <= n; k++) {
      const s = L * k / n;
      while (i < P.length - 2 && cum[i + 1] < s) i++;
      const a = P[i], b = P[i + 1], t = clamp((s - cum[i]) / ((cum[i + 1] - cum[i]) || 1), 0, 1), l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      S.push(s); X.push(lerp(a.x, b.x, t)); Z.push(lerp(a.z, b.z, t)); D.push([(b.x - a.x) / l, (b.z - a.z) / l]);
    }
    const chord = (k) => lerp(yA, yB, S[k] / (L || 1));
    if (L < 12) return { S, Y: S.map((_, k) => chord(k)), needA: 0, needB: 0 };
    // what it must clear, and the ground (where the elevation data already holds the deck, it is no higher than that)
    const info = {};
    const req = S.map((s, k) => {
      const ground = Terrain.height(X[k], Z[k]);
      let r = ground + 0.4;                                    // never under the ground
      if (s > 6 && s < L - 6) {
        const c = this.clearanceAt(X[k], Z[k], D[k][0], D[k][1], skip, info);
        if (c) r = Math.max(r, Math.min(ground, chord(k), Terrain.measured ? info.base : Infinity) + c);
      }
      return r;
    });
    // how much higher each abutment would have to be to reach everything at gradient g
    let needA = 0, needB = 0;
    for (let j = 0; j < S.length; j++) { needA = Math.max(needA, req[j] - g * S[j] - yA); needB = Math.max(needB, req[j] - g * (L - S[j]) - yB); }
    // the chord with a slight hog, raised to every requirement with ramps at gradient g either side of it
    const hog = Terrain.measured ? 0 : Math.min(0.012 * L, 1.5);   // measured: straight between the real ends
    const Y = S.map((s, k) => {
      const t = s / L;
      let y = chord(k) + hog * 4 * t * (1 - t);
      for (let j = 0; j < S.length; j++) y = Math.max(y, req[j] - g * Math.abs(s - S[j]));
      // it must still come down to its ends: steeper ramps if it can't clear something at an ordinary gradient
      return Math.min(y, yA + 0.12 * s, yB + 0.12 * (L - s));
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
    return { S, Y, needA, needB };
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
      return { items, P, A, B, ped: items.every((it) => it.e.cls === PED), g: items.every((it) => it.e.cls === PED) ? 0.08 : 0.05, skip: new Set(items.map((it) => it.e.id)) };
    });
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
  SMOOTH: [60, 50, 40, 40, 32, 28, 22, 16, 14, 28, 14, 30],      // metres: a bump about this long is smoothed out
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
    const solve = (w, g, lam) => {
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
    };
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
      for (let i = 0; i < w.length; i++) { const n = nodeAt(i); if (n && fixedY.has(n.id)) { w[i] = 1e6; g[i] = fixedY.get(n.id); } }
      const L = this.SMOOTH[items[0].e.cls], lam = Math.pow(L / (2 * Math.PI * H), 4);
      let Y = solve(w, g, lam);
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
    const profAt = (e, s) => {
      const m = e.prof.length - 1, f = clamp(s / (e.len || 1), 0, 1) * m, k = Math.min(m - 1, Math.floor(f));
      return m ? lerp(e.prof[k], e.prof[k + 1], f - k) : e.prof[0];
    };
    // ---- 3. the ground: under a street (and its pavements) its height, level across; beside it eased back into
    // the ground around (never beyond either: no pits, no ridges). Streets in order of importance: a street's own
    // strip is never changed again by a less important one. Not past the end of a street onto a bridge or into a
    // tunnel
    const F = T.F, fc = T.cell / F, cw = T.nx - 1, claim = new FineStore(T.fnx, T.fnz, F);
    const groundAt = (fi, fj) => { const h = T.fine.getXY(fi, fj); return h !== undefined ? h : T.coarse(fi * fc, fj * fc); };
    // scratch: for the street at hand, each ground point's distance² from it and the way along it to there, in a
    // grid over the street's box (reused; only what was touched is cleared)
    let SW = 0, SH = 0, SD = new Float32Array(0), SS = new Float32Array(0), touched = new Int32Array(1 << 16), nt = 0;
    const refineAround = (fi, fj) => {
      const is = fi % F === 0 ? [fi / F - 1, fi / F] : [Math.floor(fi / F)], js = fj % F === 0 ? [fj / F - 1, fj / F] : [Math.floor(fj / F)], ks = [];
      for (const j of js) for (const i of is) if (i >= 0 && j >= 0 && i < cw && j < T.nz - 1 && !T.R[j * cw + i]) ks.push(j * cw + i);
      if (ks.length) T.refine(ks);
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
    // (level a little way past the street's edge too: the ground's 2.5 m triangles can't rise up through it)
    const VERGE = 1.5;
    let moved = 0;
    const order = this.edges.filter((e) => !e.bridge && !e.tunnel && e.prof).sort((a, b) => imp(a) - imp(b) || b.len - a.len), bed = this.trackBed();
    for (const e of order) {
      const hw = e.width / 2 + (e.cls >= 2 && e.cls <= 7 ? 2.2 : 1), side = e.cls <= 3 ? 10 : e.cls <= 6 ? 7 : 4, R = hw + VERGE + side;
      const capA = !e.a.adj.some((j) => j.e.bridge || j.e.tunnel), capB = !e.b.adj.some((j) => j.e.bridge || j.e.tunnel);
      let bx0 = Infinity, bz0 = Infinity, bx1 = -Infinity, bz1 = -Infinity;
      for (const p of e.pts) { bx0 = Math.min(bx0, p.x); bx1 = Math.max(bx1, p.x); bz0 = Math.min(bz0, p.z); bz1 = Math.max(bz1, p.z); }
      const gi0 = Math.max(0, Math.floor((bx0 - R) / fc)), gj0 = Math.max(0, Math.floor((bz0 - R) / fc));
      SW = Math.min(T.fnx - 1, Math.ceil((bx1 + R) / fc)) - gi0 + 1; SH = Math.min(T.fnz - 1, Math.ceil((bz1 + R) / fc)) - gj0 + 1;
      if (SD.length < SW * SH) { SD = new Float32Array(SW * SH * 2).fill(Infinity); SS = new Float32Array(SW * SH * 2); }
      nt = 0;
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
          if ((tr < 0 && i === 0 && !capA) || (tr > 1 && i === e.pts.length - 2 && !capB)) continue;
          const t = tr < 0 ? 0 : tr > 1 ? 1 : tr, ex = a.x + (b.x - a.x) * t - x, ez = a.z + (b.z - a.z) * t - z, d2 = ex * ex + ez * ez;
          if (d2 > R * R) continue;
          const k = (fj - gj0) * SW + (fi - gi0);
          if (SD[k] === Infinity) { if (nt === touched.length) { const g = new Int32Array(nt * 2); g.set(touched); touched = g; } touched[nt++] = k; }
          if (d2 < SD[k]) { SD[k] = d2; SS[k] = s0 + t * l; }
          }
        }
        }
        s0 += l;
      }
      const sc = e.len / (s0 || 1), mine = imp(e) + 1;
      for (let q = 0; q < nt; q++) {
        const k = touched[q], d = Math.sqrt(SD[k]), s = SS[k];
        SD[k] = Infinity;
        const fi = gi0 + k % SW, fj = gj0 + ((k / SW) | 0);
        const y = profAt(e, s * sc), cur = groundAt(fi, fj);
        // a railway's bed beside the street stays as it is, even under its pavement or verge, and wherever the street
        // runs along the line (one on a hillside above the track would lift it onto its own level, and the mapped
        // width can reach over it); only the carriageway of a street crossing the track takes the bed with it
        if (bed.has(fj * T.fnx + fi)) {
          if (d > e.width / 2) continue;
          const u = e.poly.at(Math.max(0, s * sc - 2)), v = e.poly.at(Math.min(e.len, s * sc + 2));
          if (this.railAlong(fi * fc, fj * fc, v.x - u.x, v.z - u.z)) continue;
        }
        if (claim.getXY(fi, fj) !== undefined) {           // a street's strip settled already
          // ... but two strips overlapping at different levels (a ramp climbing beside the road it left): the lower
          // street's level there, so no ground rises onto it; the higher one's edge gets a wall down (buildRoads)
          if (d <= hw + VERGE && y < cur - 0.5) { refineAround(fi, fj); T.fine.setXY(fi, fj, y); moved++; }
          continue;
        }
        let to = cur;
        if (d <= hw + VERGE) { to = y; claim.setXY(fi, fj, mine); }
        else if (bed.has(fj * T.fnx + fi)) continue;          // (beside it, a railway's bed stays as it is)
        else { const t = (d - hw - VERGE) / side; to = y + (cur - y) * t * t * (3 - 2 * t); }
        const c = ceil.getXY(fi, fj);
        if (c !== undefined && to > c && d > hw + VERGE) to = Math.max(c, Math.min(to, cur));   // (a street's own strip goes where it goes)
        if (Math.abs(to - cur) < 0.06) continue;           // (laser crumbs of a few cm: leave them)
        refineAround(fi, fj);
        T.fine.setXY(fi, fj, to); moved++;
      }
    }
    T.fixBorders();
    this.graded = true; this._claim = claim;          // (gradeRails keeps its slopes off the streets)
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
            if (this.trackBed().has(gj * T.fnx + gi)) continue;          // (not over a railway beside it)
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
        const r = this.deckProfile(ch.P, ch.A.y, ch.B.y, ch.g, ch.skip);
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
    for (const { items, P, A, B, g, skip } of chains) {
      const { S, Y } = this.deckProfile(P, A.y, B.y, g, skip);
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
    const G = 30, grid = this.tramGrid = new Map();
    this.trams = (this.map.trams || []).map(([fl, f], id) => {
      let pts = [];
      for (let i = 0; i < f.length; i += 2) pts.push({ x: f[i] / 10, z: f[i + 1] / 10 });
      const t = { id, pts, siding: !!(fl & 1), tunnel: !!(fl & 2), bridge: !!(fl & 4) };
      // heights: on the ground, straight through a tunnel, or over a bridge as its deck rises and falls
      const a = Terrain.height(pts[0].x, pts[0].z), b = Terrain.height(pts[pts.length - 1].x, pts[pts.length - 1].z);
      if (t.bridge && !t.tunnel) pts = t.pts = this.trackDeck(pts, a, b);
      else {
        let L = 0; const cum = [0];
        for (let i = 1; i < pts.length; i++) { L += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z); cum.push(L); }
        pts.forEach((p, i) => { p.y = t.tunnel ? lerp(a, b, L ? cum[i] / L : 0) : Terrain.height(p.x, p.z); });
      }
      for (let i = 0; i < pts.length - 1; i++) {
        const p = pts[i], q = pts[i + 1], n = Math.max(1, Math.ceil(Math.hypot(q.x - p.x, q.z - p.z) / (G / 2))), seen = new Set();
        for (let k = 0; k <= n; k++) {
          const key = Math.floor(lerp(p.x, q.x, k / n) / G) * 100000 + Math.floor(lerp(p.z, q.z, k / n) / G);
          if (seen.has(key)) continue; seen.add(key);
          let l = grid.get(key); if (!l) grid.set(key, l = []);
          l.push([t, i]);
        }
      }
      return t;
    });
  },
  // ---------- the railway's curves ----------
  // The data has each line simplified to straight pieces, so a curve is a row of kinks. Every bend where the track
  // simply runs on (two neighbours, wherever the line's ways are cut: a bridge's end too) is rounded off here, once,
  // before anything else reads the lines: the track drawn, the bridges and the trains all follow the same curve.
  // A bend's curve starts and ends at most halfway along each piece (so the next bend's has room), so a curve the
  // simplification cut into pieces comes back as one curve. Switches and ends stay where they are.
  smoothRails(map) {
    if (!map.rails || map._railsSmooth) return;
    map._railsSmooth = true;
    // (the data's in decimetres) the widest radius tried, the longest reach, the sharpest bend (rad) rounded
    const R = 12000, MAXT = 900, STEP = 30, MAXTURN = 1.6;
    const key = (x, z) => x * 4e6 + z;
    const nbr = new Map();                    // each point: the points it's joined to
    for (const [, f] of map.rails) for (let i = 0; i < f.length; i += 2) {
      const k = key(f[i], f[i + 1]);
      let s = nbr.get(k); if (!s) nbr.set(k, s = new Set());
      if (i > 0) s.add(key(f[i - 2], f[i - 1]));
      if (i + 2 < f.length) s.add(key(f[i + 2], f[i + 3]));
    }
    const arcs = new Map();                   // the rounded bends, by point: from the side towards `from` to the other
    const arc = (k, px, pz, vx, vz, qx, qz) => {
      if (arcs.has(k)) {
        const { from, pts } = arcs.get(k);
        if (!pts || from === key(px, pz)) return pts;
        const o = []; for (let i = pts.length - 2; i >= 0; i -= 2) o.push(pts[i], pts[i + 1]);   // (the other way round)
        return o;
      }
      let ax = vx - px, az = vz - pz, bx = qx - vx, bz = qz - vz;
      const la = Math.hypot(ax, az), lb = Math.hypot(bx, bz);
      let pts = null;
      if (la > 0 && lb > 0) {
        ax /= la; az /= la; bx /= lb; bz /= lb;
        const turn = Math.acos(clamp(ax * bx + az * bz, -1, 1));
        if (turn > 0.003 && turn < MAXTURN) {
          const T = Math.min(R * Math.tan(turn / 2), la / 2, lb / 2, MAXT);
          if (T > 5) {
            // a quadratic curve from T before the bend to T after it (an even count of steps: both halves of a bend
            // where two ways meet end at the same middle point)
            const n = 2 * Math.max(1, Math.ceil(Math.max(T / STEP, turn / 0.035) / 2));
            const sx = vx - ax * T, sz = vz - az * T, ex = vx + bx * T, ez = vz + bz * T;
            pts = [];
            for (let i = 0; i <= n; i++) {
              const t = i / n, u = 1 - t;
              pts.push(Math.round(u * u * sx + 2 * u * t * vx + t * t * ex), Math.round(u * u * sz + 2 * u * t * vz + t * t * ez));
            }
          }
        }
      }
      arcs.set(k, { from: key(px, pz), pts });
      return pts;
    };
    // a point's two neighbours (if it has exactly two), the one this way comes from first
    const pair = (f, i) => {
      const s = nbr.get(key(f[i], f[i + 1]));
      if (!s || s.size !== 2) return null;
      const [m, n] = [...s], here = i > 0 ? key(f[i - 2], f[i - 1]) : key(f[i + 2], f[i + 3]);
      return { here, other: m === here ? n : m };
    };
    const unkey = (k) => { const x = Math.round(k / 4e6); return [x, k - x * 4e6]; };
    for (const r of map.rails) {
      const f = r[1], out = [];
      for (let i = 0; i < f.length; i += 2) {
        const x = f[i], z = f[i + 1], k = key(x, z), p = pair(f, i);
        if (!p) { out.push(x, z); continue; }
        const [hx, hz] = unkey(p.here), [ox, oz] = unkey(p.other);
        const first = i === 0, last = i + 2 >= f.length;
        // the bend as this way runs through it: from the neighbour behind to the one ahead
        const pts = first ? arc(k, ox, oz, x, z, hx, hz) : arc(k, hx, hz, x, z, ox, oz);
        if (!pts) { out.push(x, z); continue; }
        const mid = pts.length / 2 - 1;            // (the middle point's index, x)
        if (first) out.push(...pts.slice(mid));          // a way that starts here: the bend's second half
        else if (last) out.push(...pts.slice(0, mid + 2)); // one that ends here: its first half
        else out.push(...pts);
      }
      // (no two points within 2 m: where one bend's curve ends and the next one's starts, a rounding apart.
      // The way's own ends stay, they're where it meets the next)
      const g = [];
      for (let i = 0; i < out.length; i += 2) {
        const n = g.length, near = n && Math.hypot(g[n - 2] - out[i], g[n - 1] - out[i + 1]) < 20;
        if (!near) g.push(out[i], out[i + 1]);
        else if (i + 2 >= out.length && n > 2) { g[n - 2] = out[i]; g[n - 1] = out[i + 1]; }
      }
      r[1] = g;
    }
  },
  // ---------- the bridges and tunnels the data leaves out ----------
  // A railway can't dip or hump. Where the ground under a track the data has on the ground drops away sharply and
  // comes back (a stream, a canal or a street underneath that the data has no bridge over, or a hole the elevation
  // data has where it took a bridge out), that stretch becomes a bridge, so the deck is drawn and the trains keep
  // level. Where it rises sharply and falls back (a street crossing over it, which the elevation data holds as a
  // hump), the track goes under it: a short tunnel. A dip or a hump: more than DEPTH below (above) the ground on
  // both sides within a reach (several reaches, so narrow and wider ones are both found; a slope, a crest or a
  // valley the line runs gently through is neither).
  // And the other way round: a short tunnel with less than COVER of ground over it anywhere (a passage under a
  // building, a covered stretch) is drawn and run on the ground like any other track.
  bridgeDips(map) {
    if (!map.rails) return;
    const STEP = 3, REACH = [5, 10, 20], DEPTH = 2, PAD = 6, COVER = 5, SHORT = 60;     // (steps of 3 m: 15, 30 and 60 m either side)
    // the way every 3 m: how far along, how high the ground is
    const sample = (f) => {
      const cum = [0];
      for (let i = 2; i < f.length; i += 2) cum.push(cum[cum.length - 1] + Math.hypot(f[i] - f[i - 2], f[i + 1] - f[i - 1]) / 10);
      const L = cum[cum.length - 1], n = Math.max(1, Math.ceil(L / STEP)), S = [], Y = [];
      for (let k = 0, i = 0; k <= n; k++) {
        const s = L * k / n;
        while (i < cum.length - 2 && cum[i + 1] < s) i++;
        const t = clamp((s - cum[i]) / ((cum[i + 1] - cum[i]) || 1), 0, 1);
        const x = lerp(f[2 * i], f[2 * i + 2], t) / 10, z = lerp(f[2 * i + 1], f[2 * i + 3], t) / 10;
        S.push(s); Y.push(Terrain.inside(x, z) ? Terrain.height(x, z) : NaN);
      }
      return { cum, L, n, S, Y };
    };
    // the way cut into stretches: runs [[s0, s1, flags], ...] in order, the rest keeping the way's own flags
    const cut = (fl, f, cum, L, runs) => {
      const at = (s) => {
        let i = 0; while (i < cum.length - 2 && cum[i + 1] < s) i++;
        const t = clamp((s - cum[i]) / ((cum[i + 1] - cum[i]) || 1), 0, 1);
        return [Math.round(lerp(f[2 * i], f[2 * i + 2], t)), Math.round(lerp(f[2 * i + 1], f[2 * i + 3], t))];
      };
      const piece = (s0, s1) => {
        const g = [...at(s0)];
        for (let i = 1; i < cum.length - 1; i++) if (cum[i] > s0 + 0.5 && cum[i] < s1 - 0.5) g.push(f[2 * i], f[2 * i + 1]);
        g.push(...at(s1));
        return g;
      };
      const out = [];
      let s = 0;
      for (const [a, b, rf] of runs) {
        if (a > s + 0.5) out.push([fl, piece(s, a)]);
        out.push([rf, piece(a, b)]);
        s = b;
      }
      if (s < L - 0.5) out.push([fl, piece(s, L)]);
      return out;
    };
    // stretches where mark[k], a little longer either side and joined where close (kept clear of the way's ends)
    const runsOf = (mark, S, L, pad, rf) => {
      const runs = [];
      for (let k = 0; k < mark.length; k++) {
        if (!mark[k]) continue;
        let j = k; while (j < mark.length - 1 && mark[j + 1]) j++;
        const a = Math.max(S[k] - pad, 1), b = Math.min(S[j] + pad, L - 1);
        if (runs.length && a - runs[runs.length - 1][1] < 12) runs[runs.length - 1][1] = b; else if (b > a) runs.push([a, b, rf]);
        k = j;
      }
      return runs;
    };
    // a hole right where tracks meet (a street passing under a switch): no single way sees it, each has it at its
    // end. One where the ground at least two ways out from the point lies DEPTH above it: every way from there is
    // a bridge until its ground is back up
    const forced = new Map(), ends = new Map(), samples = new Map();
    map.rails.forEach(([fl, f], w) => {
      if (f.length < 4) return;
      const bridge = !!(fl & 4) && !(fl & 2), tunnel = !!(fl & 2);
      if (!bridge && !tunnel) samples.set(w, sample(f));
      for (const [i, end] of [[0, 0], [f.length - 2, 1]]) {
        const k = f[i] * 4e6 + f[i + 1];
        let l = ends.get(k); if (!l) ends.set(k, l = []);
        l.push({ w, end, bridge, tunnel, x: f[i] / 10, z: f[i + 1] / 10 });
      }
    });
    // (a bridge going on from the point counts as a side that's up: the track comes off it at a height, not down
    // the slope into the hole before it)
    // And the same upside down: a hump right where tracks meet, or a track climbing the hillside to a tunnel's
    // portal (the tunnel counts as a side that's down): the tunnel starts at the foot of it
    for (const all of ends.values()) {
      const l = all.filter((o) => !o.bridge && !o.tunnel), nb = all.filter((o) => o.bridge).length, nt = all.filter((o) => o.tunnel).length;
      if (all.length < 2 || !l.length || !Terrain.inside(l[0].x, l[0].z)) continue;
      const y0 = Terrain.height(l[0].x, l[0].z);
      // each way's ground w samples out from the point (or its far end)
      const out = (o, w) => { const { Y, n } = samples.get(o.w), k = o.end ? Math.max(0, n - w) : Math.min(n, w); return Y[k]; };
      for (const [sg, others, fl] of [[1, nb, 4], [-1, nt, 2]]) {
        let rim = null;
        for (const w of REACH) {
          const v = l.map((o) => out(o, w)).filter((y) => !isNaN(y) && (y - y0) * sg > DEPTH).sort((a, b) => (b - a) * sg);
          if (v.length + others >= 2 && v.length) { rim = v[Math.min(v.length - 1, 1)]; break; }
        }
        if (rim === null) continue;
        for (const o of l) {
          const { Y, S, n, L } = samples.get(o.w);
          let k = 0;
          while (k < n && !((Y[o.end ? n - k : k] - rim) * sg >= -1)) k++;
          const d = Math.min(S[k] + (fl === 4 ? PAD : 3), L);
          let fr = forced.get(o.w); if (!fr) forced.set(o.w, fr = []);
          fr.push(o.end ? [L - d, L, fl] : [0, d, fl]);
        }
        break;
      }
    }
    const out = [];
    for (const [w, r] of map.rails.entries()) {
      const [fl, f] = r;
      if (f.length < 4 || fl & 4) { out.push(r); continue; }
      const { cum, L, n, S, Y } = samples.get(w) || sample(f);
      let runs;
      if (fl & 2) {
        // a tunnel: a short one barely under the ground (a passage under a building, a covered stretch of a few
        // tens of metres) is simply track on the ground; the rest stay tunnels, which the trains dive into (see
        // Trains.geometry). Only one wholly on the map: beyond its edge there's no knowing
        // (one on its own: a piece leading on into a longer tunnel is that tunnel's mouth)
        const alone = [0, f.length - 2].every((i) => (ends.get(f[i] * 4e6 + f[i + 1]) || []).filter((o) => o.tunnel).length < 2);
        if (alone && !Y.some(isNaN) && L < SHORT && Y.every((y, k) => y - lerp(Y[0], Y[n], S[k] / (L || 1)) < COVER)) out.push([fl & ~2, f]);
        else out.push(r);
        continue;
      } else {
        // (near the way's ends, as far as it goes: a dip or a hump right by a switch counts too)
        const near = (k, w) => [Y[Math.max(0, k - w)], Y[Math.min(n, k + w)]];
        const dip = S.map((_, k) => k >= 2 && k <= n - 2 && REACH.some((w) => Y[k] < Math.min(...near(k, w)) - DEPTH));
        const hump = S.map((_, k) => k >= 2 && k <= n - 2 && REACH.some((w) => Y[k] > Math.max(...near(k, w)) + DEPTH));
        runs = [...(forced.get(w) || []).map(([a, b, ff]) => [a, b, fl | ff]), ...runsOf(dip, S, L, PAD, fl | 4), ...runsOf(hump, S, L, 3, fl | 2)].sort((a, b) => a[0] - b[0]);
        // (overlapping: bridges joined into one; a hump inside a bridge's stretch is under it)
        for (let i = 1; i < runs.length; i++) {
          const p = runs[i - 1], q = runs[i];
          if (q[0] > p[1] + 1e-6) continue;
          if (p[2] === q[2] || q[2] & 2) { p[1] = Math.max(p[1], q[1]); runs.splice(i, 1); i--; }
          else if (p[2] & 2) { runs[i - 1] = q; runs.splice(i, 1); i--; }   // (a bridge over a hump: the bridge, from its start)
        }
        // (a whole way one bridge)
        if (runs.length === 1 && runs[0][0] <= 1e-6 && runs[0][1] >= L - 1e-6) { out.push([runs[0][2], f]); continue; }
      }
      if (!runs.length) { out.push(r); continue; }
      out.push(...cut(fl, f, cum, L, runs));
    }
    map.rails = out.filter(([, f]) => f.length >= 4);
  },
  // ---------- the track bed ----------
  // The elevation data is rough, a metre or more up and down every few metres, and a railway on it would rattle
  // up and down with it. So every track on the ground, yards too, gets a smooth profile (the ground along it with
  // the bumps taken out, then evened over ~40 m), tracks side by side the same (so a double line or a yard lies
  // level across), and the ground under it is cut or filled to that: a flat bed, with a slope down or up to
  // the ground beside it as wide as the cut is deep. Where a street crosses on the level the track keeps the
  // street's height (and the street's ground is left alone); where tracks meet, each one's end is the same height
  // (the ground round that point), so they join; the slopes stay off the streets.
  gradeRails() {
    const T = Terrain, F = T.F, fc = T.cell / F, STEP = 2, BED = 3.2, SLOPE = 1.6, SMIN = 2, SMAX = 7;
    const raw = (x, z) => Terrain.height(clamp(x, 0, T.W), clamp(z, 0, T.D));
    // (a joint's height: the middle of the ground round it, the same for every track that meets there)
    const joint = (x, z) => {
      const h = [];
      for (let dx = -3; dx <= 3; dx += 1.5) for (let dz = -3; dz <= 3; dz += 1.5) h.push(raw(x + dx, z + dz));
      h.sort((a, b) => a - b);
      return h[h.length >> 1];
    };
    const onStreet = (x, z) => {
      const n = this.nearestEdge(x, z, 12, (e) => !e.bridge && !e.tunnel);
      return n && n.d <= n.e.width / 2 + 1.5;
    };
    const jobs = [];
    for (const [fl, f] of this.map.rails || []) {
      if (fl & 6 || f.length < 4) continue;
      // the way every 2 m
      let P = [];
      for (let i = 2; i < f.length; i += 2) {
        const ax = f[i - 2] / 10, az = f[i - 1] / 10, bx = f[i] / 10, bz = f[i + 1] / 10, n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / STEP));
        for (let k = i === 2 ? 0 : 1; k <= n; k++) P.push({ x: lerp(ax, bx, k / n), z: lerp(az, bz, k / n) });
      }
      // (only the part on the map, and a little way beyond for the smoothing)
      const near = (p) => p.x > -40 && p.z > -40 && p.x < T.W + 40 && p.z < T.D + 40;
      let p0 = 0, p1 = P.length - 1;
      while (p0 < P.length && !near(P[p0])) p0++;
      while (p1 > p0 && !near(P[p1])) p1--;
      if (p0 > 0 || p1 < P.length - 1) P = P.slice(p0, p1 + 1);
      if (P.length < 2 || !P.some((p) => T.inside(p.x, p.z))) continue;
      const Y = P.map((p) => raw(p.x, p.z)), N = P.length;
      const street = P.map((p) => T.inside(p.x, p.z) && onStreet(p.x, p.z));
      // the bumps out (the middle of each 26 m), then evened (an average over 42 m, twice)
      let H = Y.map((_, k) => { const w = Y.slice(Math.max(0, k - 6), k + 7).sort((a, b) => a - b); return w[w.length >> 1]; });
      for (let pass = 0; pass < 2; pass++) {
        const src = H;
        H = src.map((_, k) => { const r = Math.min(10, k, N - 1 - k); let a = 0; for (let j = k - r; j <= k + r; j++) a += src[j]; return a / (2 * r + 1); });
      }
      // pinned: the ends to their joints, a level crossing to its street; eased in over 20 m either side
      const pins = [[0, joint(P[0].x, P[0].z)], [N - 1, joint(P[N - 1].x, P[N - 1].z)]];
      for (let k = 0; k < N; k++) if (street[k]) pins.push([k, Y[k]]);
      const EASE = 10;           // (samples: 20 m)
      const W = new Float64Array(N), D = new Float64Array(N);
      for (const [k, y] of pins) for (let j = Math.max(0, k - EASE); j <= Math.min(N - 1, k + EASE); j++) {
        const t = 1 - Math.abs(j - k) / (EASE + 1), w = t * t * (3 - 2 * t);
        if (w > W[j]) { W[j] = w; D[j] = y; }
      }
      for (let k = 0; k < N; k++) if (W[k]) H[k] = lerp(H[k], D[k], W[k]);
      jobs.push({ P, H, W, street, smax: fl & 1 ? 3 : SMAX });
    }
    // tracks side by side level with each other: each point's height evened with the nearest point of every
    // other track within 5.5 m (a few rounds, so a whole yard settles into one level); pins stay where they are
    const G = 8, grid = new Map();
    jobs.forEach((jb, j) => jb.P.forEach((p, k) => {
      const key = Math.floor(p.x / G) * 100000 + Math.floor(p.z / G);
      let l = grid.get(key); if (!l) grid.set(key, l = []);
      l.push(j, k);
    }));
    const NEAR = 5.5;
    const mates = jobs.map((jb, j) => jb.P.map((p) => {
      const m = [];                   // [track, point, distance²] for each other track's nearest point
      const gi = Math.floor(p.x / G), gj = Math.floor(p.z / G);
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
        const l = grid.get((gi + a) * 100000 + gj + b);
        if (l) for (let q = 0; q < l.length; q += 2) {
          const o = l[q];
          if (o === j) continue;
          const r = jobs[o].P[l[q + 1]], dx = r.x - p.x, dz = r.z - p.z, d2 = dx * dx + dz * dz;
          if (d2 >= NEAR * NEAR) continue;
          let i = 0;
          while (i < m.length && m[i] !== o) i += 3;
          if (i === m.length) m.push(o, l[q + 1], d2); else if (d2 < m[i + 2]) { m[i + 1] = l[q + 1]; m[i + 2] = d2; }
        }
      }
      const out = [];
      for (let i = 0; i < m.length; i += 3) out.push(m[i], m[i + 1]);
      return out;
    }));
    for (let round = 0; round < 4; round++) {
      const next = jobs.map((jb, j) => jb.H.map((h, k) => {
        const m = mates[j][k];
        if (!m.length) return h;
        let s = h;
        for (let q = 0; q < m.length; q += 2) s += jobs[m[q]].H[m[q + 1]];
        return lerp(s / (1 + m.length / 2), h, jb.W[k]);
      }));
      jobs.forEach((jb, j) => { jb.H = next[j]; });
    }
    // the ground: under the bed the profile, beside it a slope to the ground as it is (the nearest track's profile
    // wins). Per fine point the nearest distance and the profile's height there; a piece of 10 m of track at a time
    // (a yard's tracks with narrower slopes: there are many, and the ground round a yard is mostly level anyway)
    const DD = new FineStore(T.fnx, T.fnz, F), YY = new FineStore(T.fnx, T.fnz, F), SM = new FineStore(T.fnx, T.fnz, F), list = [], PIECE = 5;
    for (const { P, H, street, smax } of jobs) {
      const R = BED + smax;
      for (let k0 = 0; k0 < P.length - 1; k0 += PIECE) {
        const k1 = Math.min(P.length - 1, k0 + PIECE);
        let on = false;
        for (let k = k0; k <= k1; k++) if (T.inside(P[k].x, P[k].z)) on = true;
        if (!on) continue;
        let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
        for (let k = k0; k <= k1; k++) { x0 = Math.min(x0, P[k].x); x1 = Math.max(x1, P[k].x); z0 = Math.min(z0, P[k].z); z1 = Math.max(z1, P[k].z); }
        const i0 = Math.max(0, Math.floor((x0 - R) / fc)), i1 = Math.min(T.fnx - 1, Math.ceil((x1 + R) / fc));
        const j0 = Math.max(0, Math.floor((z0 - R) / fc)), j1 = Math.min(T.fnz - 1, Math.ceil((z1 + R) / fc));
        for (let fj = j0; fj <= j1; fj++) for (let fi = i0; fi <= i1; fi++) {
          const x = fi * fc, z = fj * fc;
          let bd = R * R, by = 0;
          for (let k = k0 + 1; k <= k1; k++) {
            if (street[k] || street[k - 1]) continue;
            const a = P[k - 1], b = P[k], ex = b.x - a.x, ez = b.z - a.z, l2 = ex * ex + ez * ez || 1e-9;
            let t = ((x - a.x) * ex + (z - a.z) * ez) / l2; t = t < 0 ? 0 : t > 1 ? 1 : t;
            const px = a.x + ex * t - x, pz = a.z + ez * t - z, d2 = px * px + pz * pz;
            if (d2 < bd) { bd = d2; by = H[k - 1] + (H[k] - H[k - 1]) * t; }
          }
          if (bd >= R * R) continue;
          const d = Math.sqrt(bd), was = DD.getXY(fi, fj);
          if (was === undefined) list.push(fi, fj);
          if (was === undefined || d < was) { DD.setXY(fi, fj, d); YY.setXY(fi, fj, by); SM.setXY(fi, fj, smax); }
        }
      }
    }
    // each point's new height (from what it is, or would be once the ground there is in fine points), then the
    // ground in fine points only where something changes (every cell the point touches), and those set
    const cw = T.nx - 1, cells = new Set(), set = [], claim = this._claim;
    for (let q = 0; q < list.length; q += 2) {
      const fi = list[q], fj = list[q + 1], d = DD.getXY(fi, fj), y = YY.getXY(fi, fj);
      let cur = T.fine.getXY(fi, fj);
      if (cur === undefined) cur = T.smooth(fi * fc, fj * fc);
      let to = y;
      if (d > BED) {
        if (claim && claim.getXY(fi, fj) !== undefined) continue;        // (a street's strip: the street's)
        const side = clamp(Math.abs(cur - y) * SLOPE, SMIN, SM.getXY(fi, fj)), t = (d - BED) / side;
        if (t >= 1) continue;
        to = y + (cur - y) * t * t * (3 - 2 * t);
      }
      if (Math.abs(to - cur) < 0.05) continue;           // (a few cm: leave them)
      set.push(fi, fj, to);
      const is = fi % F === 0 ? [fi / F - 1, fi / F] : [Math.floor(fi / F)], js = fj % F === 0 ? [fj / F - 1, fj / F] : [Math.floor(fj / F)];
      for (const j of js) for (const i of is) if (i >= 0 && j >= 0 && i < cw && j < T.nz - 1) cells.add(j * cw + i);
    }
    T.refine([...cells]);
    for (let i = 0; i < set.length; i += 3) T.fine.setXY(set[i], set[i + 1], set[i + 2]);
    T.fixBorders();
  },
  // ---------- tunnel mouths ----------
  // Where a street or a railway goes into a tunnel: its mouth, as this.portals [{ x, y, z, ux, uz, w, h, rail, len, lead }]
  // (where the tunnel starts at road / rail level, the way in, the opening's half-width and height, the tunnel's
  // length, how much further in the last of those side by side starts), the street carriageways or tracks side by side going in together as one. Drawn (buildRoads) as a
  // concrete hood standing a little out in front of it with a dark opening, as the ground is only heights on a
  // 2.5 m grid and can't close over an opening itself; behind the hood the ground banked up over the tunnel, so the
  // hill (or a mound of its own, on flat ground) goes on from it.
  HOOD: 4,                         // metres: how far into the tunnel a mouth's hood reaches (and out: one grid step)
  tunnelMouths() {
    const T = Terrain, F = T.F, fc = T.cell / F, raw = [];
    for (const n of this.nodes) {
      if (!n.adj.some((j) => !j.e.tunnel) || !T.inside(n.x, n.z)) continue;
      for (const j of n.adj) {
        const e = j.e;
        if (!e.tunnel || e.len < 8) continue;
        const q = e.poly.at(j.fwd ? Math.min(6, e.len / 2) : Math.max(e.len - 6, e.len / 2)), l = Math.hypot(q.x - n.x, q.z - n.z) || 1;
        const small = e.cls === PED || e.cls === TRAMWAY;
        raw.push({ x: n.x, z: n.z, y: n.y, ux: (q.x - n.x) / l, uz: (q.z - n.z) / l, w: e.width / 2 + (small ? 0.5 : 1), h: small ? 3.2 : 5, rail: false, len: e.len });
      }
    }
    const ends = new Map();
    for (const [fl, f] of this.map.rails || []) {
      if (f.length < 4) continue;
      for (const i of [0, f.length - 2]) { const k = f[i] * 4e6 + f[i + 1]; let l = ends.get(k); if (!l) ends.set(k, l = []); l.push(fl); }
    }
    for (const [fl, f] of this.map.rails || []) {
      if (!(fl & 2) || f.length < 4) continue;
      let len = 0;
      for (let i = 2; i < f.length; i += 2) len += Math.hypot(f[i] - f[i - 2], f[i + 1] - f[i - 1]) / 10;
      for (const [i, o] of [[0, 2], [f.length - 2, f.length - 4]]) {
        const x = f[i] / 10, z = f[i + 1] / 10;
        if (!T.inside(x, z) || !(ends.get(f[i] * 4e6 + f[i + 1]) || []).some((g) => !(g & 2))) continue;
        let ux = f[o] / 10 - x, uz = f[o + 1] / 10 - z; const l = Math.hypot(ux, uz) || 1;
        raw.push({ x, z, y: T.height(x, z), ux: ux / l, uz: uz / l, w: 2.6, h: 6.2, rail: true, len });
      }
    }
    // (side by side, going the same way at the same level: one mouth, as wide as all of them)
    const out = [], used = new Set();
    for (let a = 0; a < raw.length; a++) {
      if (used.has(a)) continue;
      const grp = [raw[a]]; used.add(a);
      for (let grow = true; grow;) {
        grow = false;
        for (let b = 0; b < raw.length; b++) {
          if (used.has(b)) continue;
          const r = raw[b];
          if (grp.some((g) => g.rail === r.rail && g.ux * r.ux + g.uz * r.uz > 0.8 && Math.abs(g.y - r.y) < 2.5 && Math.hypot(g.x - r.x, g.z - r.z) < g.w + r.w + 3)) { grp.push(r); used.add(b); grow = true; }
        }
      }
      let ux = 0, uz = 0;
      for (const g of grp) { ux += g.ux; uz += g.uz; }
      const L = Math.hypot(ux, uz) || 1; ux /= L; uz /= L;
      const rx = -uz, rz = ux, o = grp[0];
      let lo = Infinity, hi = -Infinity, al = Infinity, am = -Infinity, y = Infinity;
      for (const g of grp) {
        const c = (g.x - o.x) * rx + (g.z - o.z) * rz;
        lo = Math.min(lo, c - g.w); hi = Math.max(hi, c + g.w);
        al = Math.min(al, (g.x - o.x) * ux + (g.z - o.z) * uz); am = Math.max(am, (g.x - o.x) * ux + (g.z - o.z) * uz);
        y = Math.min(y, g.y);
      }
      const m = (lo + hi) / 2;
      out.push({ x: o.x + rx * m + ux * al, z: o.z + rz * m + uz * al, y, ux, uz, w: (hi - lo) / 2, h: Math.max(...grp.map((g) => g.h)), rail: o.rail, len: Math.min(...grp.map((g) => g.len)), lead: am - al });
    }
    // the earth over each: from the back of the hood a metre and a bit over the opening for 5 m, then down at about
    // 1 : 1 to the ground; never past halfway through (a short tunnel's other mouth is open), nor onto a street's
    // strip or a railway's bed beside it: they keep their levels
    const claim = this._claim, bed = this.trackBed(), cw = T.nx - 1, cells = new Set(), set = new Map();
    for (const p of out) {
      const top = p.y + p.h + 1.2, rx = -p.uz, rz = p.ux, reach = p.w + 1.5 + p.h + 1.2, deep = this.HOOD + p.lead + 5 + p.h + 1.2;
      const xs = [p.x + rx * reach, p.x - rx * reach, p.x + rx * reach + p.ux * deep, p.x - rx * reach + p.ux * deep];
      const zs = [p.z + rz * reach, p.z - rz * reach, p.z + rz * reach + p.uz * deep, p.z - rz * reach + p.uz * deep];
      const i0 = Math.max(0, Math.floor(Math.min(...xs) / fc)), i1 = Math.min(T.fnx - 1, Math.ceil(Math.max(...xs) / fc));
      const j0 = Math.max(0, Math.floor(Math.min(...zs) / fc)), j1 = Math.min(T.fnz - 1, Math.ceil(Math.max(...zs) / fc));
      for (let fj = j0; fj <= j1; fj++) for (let fi = i0; fi <= i1; fi++) {
        const dx = fi * fc - p.x, dz = fj * fc - p.z, a = dx * p.ux + dz * p.uz, c = Math.abs(dx * rx + dz * rz);
        if (a < this.HOOD + p.lead || a > p.len / 2) continue;
        const id = fj * T.fnx + fi;
        if ((claim && claim.getXY(fi, fj) !== undefined) || bed.has(id)) continue;
        const want = top - Math.max(c - p.w - 1.5, a - this.HOOD - p.lead - 5, 0);
        let cur = set.get(id);
        if (cur === undefined) { cur = T.fine.getXY(fi, fj); if (cur === undefined) cur = T.smooth(fi * fc, fj * fc); }
        if (want <= cur + 0.05) continue;
        set.set(id, want);
        const is = fi % F === 0 ? [fi / F - 1, fi / F] : [Math.floor(fi / F)], js = fj % F === 0 ? [fj / F - 1, fj / F] : [Math.floor(fj / F)];
        for (const j of js) for (const i of is) if (i >= 0 && j >= 0 && i < cw && j < T.nz - 1) cells.add(j * cw + i);
      }
    }
    T.refine([...cells]);
    for (const [id, y] of set) T.fine.set(id, y);
    T.fixBorders();
    this.portals = out;
  },
  // ---------- railway bridges ----------
  // each its own deck from abutment to abutment, a point every ~2 m, lifted where it has to clear something
  // (a railway climbs gently: 2.5 % at most, unless its ends leave no other way)
  loadRailBridges() {
    // an end's height: the embankment it stands on (the ground model has the bridge taken out, and drops away
    // right at the abutment), so the highest ground within 8 m on along the line
    const end = (p, q) => {
      const l = Math.hypot(p.x - q.x, p.z - q.z) || 1, ux = (p.x - q.x) / l, uz = (p.z - q.z) / l;
      let y = -Infinity;
      for (let d = 0; d <= 8; d += 2) y = Math.max(y, Terrain.height(p.x + ux * d, p.z + uz * d));
      return y;
    };
    const deck = (pts, a, b) => {
      const { S, Y } = this.deckProfile(pts, a, b, 0.025), out = [];
      let L = 0;
      for (let i = 0, k = 0; k < S.length; k++) {
        while (i < pts.length - 2 && L + Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].z - pts[i].z) < S[k]) { L += Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].z - pts[i].z); i++; }
        const p = pts[i], q = pts[i + 1], l = Math.hypot(q.x - p.x, q.z - p.z) || 1, t = clamp((S[k] - L) / l, 0, 1);
        out.push({ x: lerp(p.x, q.x, t), y: Y[k], z: lerp(p.z, q.z, t) });
      }
      return out;
    };
    // A long bridge often comes as several pieces, and a piece can end anywhere: out over a river, or high above
    // a valley floor. So the heights where pieces meet are worked out over the whole bridge: an end that lands
    // (it meets track on the ground or in a tunnel, or nothing at all) stands on the ground there; a point where
    // only bridge pieces meet lies on the line between the landings either side, weighted by distance.
    const K = (p) => Math.round(p.x * 10) * 4e6 + Math.round(p.z * 10);
    const ground = new Set();                 // points a track off the bridges touches
    for (const [fl, f] of this.map.rails || []) {
      if (fl & 4 && !(fl & 2)) continue;
      for (let i = 0; i < f.length; i += 2) ground.add(f[i] * 4e6 + f[i + 1]);
    }
    const list = [], node = new Map();
    const at = (p, q) => {
      const k = K(p);
      let n = node.get(k);
      if (!n) node.set(k, n = { p, q, ends: [], fixed: false, y: 0 });
      return n;
    };
    for (const [fl, f] of this.map.rails || []) {
      if (!(fl & 4) || fl & 2 || f.length < 4) continue;
      const raw = [];
      for (let i = 0; i < f.length; i += 2) raw.push({ x: f[i] / 10, z: f[i + 1] / 10 });
      let L = 0;
      for (let i = 1; i < raw.length; i++) L += Math.hypot(raw[i].x - raw[i - 1].x, raw[i].z - raw[i - 1].z);
      const t = { raw, L, siding: !!(fl & 1) };
      t.A = at(raw[0], raw[1]); t.B = at(raw[raw.length - 1], raw[raw.length - 2]);
      t.A.ends.push(t); t.B.ends.push(t);
      list.push(t);
    }
    for (const [k, n] of node) {
      n.fixed = ground.has(k) || n.ends.length < 2 || !Terrain.inside(n.p.x, n.p.z);
      n.g = end(n.p, n.q);
      n.y = n.g;
    }
    const solve = () => {
      for (let it = 0; it < 400; it++) {
        let moved = 0;
        for (const n of node.values()) {
          if (n.fixed) continue;
          let w = 0, y = 0;
          for (const t of n.ends) { const o = t.A === n ? t.B : t.A, wt = 1 / Math.max(t.L, 1); w += wt; y += wt * o.y; }
          const v = y / w; moved = Math.max(moved, Math.abs(v - n.y)); n.y = v;
        }
        if (moved < 0.01) break;
      }
    };
    solve();
    // (never under the ground: a meeting point the line would bury stands on the ground, and the rest again)
    let buried = false;
    for (const n of node.values()) if (!n.fixed && n.y < Terrain.height(n.p.x, n.p.z) + 0.4) { n.fixed = true; n.y = Terrain.height(n.p.x, n.p.z) + 0.4; buried = true; }
    if (buried) solve();
    for (const t of list) t.pts = deck(t.raw, t.A.y, t.B.y);
    // an end that lands on another bridge's deck between its points (a switch out on the deck) is as high as that
    // deck there, not the ground beyond it
    const deckAt = (t, p) => {
      let best = null;
      for (const u of list) {
        if (u === t) continue;
        for (let i = 1; i < u.pts.length; i++) {
          const a = u.pts[i - 1], b = u.pts[i], ex = b.x - a.x, ez = b.z - a.z, f = clamp(((p.x - a.x) * ex + (p.z - a.z) * ez) / (ex * ex + ez * ez || 1e-9), 0, 1);
          const d = Math.hypot(a.x + ex * f - p.x, a.z + ez * f - p.z);
          if (d < 1.5 && (!best || d < best.d)) best = { d, y: lerp(a.y, b.y, f) };
        }
      }
      return best && best.y;
    };
    for (const t of list) {
      const ya = t.A.fixed && t.A.ends.length < 2 && !ground.has(K(t.raw[0])) ? deckAt(t, t.raw[0]) : null;
      const yb = t.B.fixed && t.B.ends.length < 2 && !ground.has(K(t.raw[t.raw.length - 1])) ? deckAt(t, t.raw[t.raw.length - 1]) : null;
      if (ya != null || yb != null) t.next = [ya ?? t.A.y, yb ?? t.B.y];
    }
    for (const t of list) if (t.next) t.pts = deck(t.raw, t.next[0], t.next[1]);
    // (only the part on the map: beyond its edge there is no ground to stand on)
    this.railBridges = list.map(({ pts, siding }) => ({ pts: pts.filter((p) => Terrain.inside(p.x, p.z)), siding })).filter((t) => t.pts.length >= 2);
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
    // over a railway or under an overpass, which the ground's heights don't know about)
    if (mode === 'tram') return e.cls !== 0 && (e.track0 || e.tramOnly || e.grade <= TRAM_MAX_GRADE);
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
  // stop). Trams don't turn sharper than a tram can at a junction (nor reverse through a switch): for them the
  // search goes by the street arrived on, not just the junction.
  route(mode, from, to, has, dir) {
    // has.require(e), if given, keeps the route to streets that pass it (trams: only where there is track)
    const req = has && has.require, use = (e, f) => this.canUse(mode, e, f) && (!req || req(e));
    const fwdOk = (e) => use(e, true), revOk = (e) => use(e, false);
    if (from.e === to.e) {
      if (to.s >= from.s && fwdOk(from.e) && dir !== false) return [{ e: from.e, s0: from.s, s1: to.s }];
      if (to.s < from.s && revOk(from.e) && dir !== true) return [{ e: from.e, s0: from.s, s1: to.s }];
    }
    const turns = mode === 'tram';
    // a state: at a junction, arrived along j (j.to is the junction); keyed by the junction, or for trams by the street too
    const key = (n, e, fwd) => (turns ? (e ? e.id * 2 + (fwd ? 1 : 0) : -1 - n.id) : n.id);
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
    const sharp = (e, fwd, f, ffwd) => turns && tooSharp(e, fwd, f, ffwd) && !(real(e) && real(f) && noWayOn(e, fwd));
    let bestEnd = null, bestCost = Infinity;
    const done = new Set();
    while (heap.size) {
      const st = heap.pop(), n = st.n;
      if (done.has(st.k)) continue;
      done.add(st.k);
      const dn = dist.get(st.k);
      if (dn + H(n) >= bestCost) break;
      // arriving on the target edge
      if (n === te.a && fwdOk(te) && !sharp(st.e, st.fwd, te, true)) { const c = dn + this.edgeCost(mode, te, has) * to.s / (te.len || 1); if (c < bestCost) { bestCost = c; bestEnd = { st, fwd: true }; } }
      if (n === te.b && revOk(te) && !sharp(st.e, st.fwd, te, false)) { const c = dn + this.edgeCost(mode, te, has) * (te.len - to.s) / (te.len || 1); if (c < bestCost) { bestCost = c; bestEnd = { st, fwd: false }; } }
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
    const yAt = (p, x, z) => (p.g || p.b ? Math.max(p.y, gy(x, z)) : p.y);
    // the sideways (right-hand) direction at point i; ends.a / ends.b replace it at the first / last point (mitred
    // joins where two streets meet end to end, already scaled for the corner)
    const norm = (pts, i, ends) => {
      if (ends && i === 0 && ends.a) return ends.a;
      if (ends && i === pts.length - 1 && ends.b) return ends.b;
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      let dx = b.x - a.x, dz = b.z - a.z; const L = Math.hypot(dx, dz) || 1;
      return [-dz / L, dx / L];
    };
    // a horizontal strip from offset o1 to o2 (right of the line), at height lift above the points; down: facing down.
    // Points on the ground (p.g): lift above the ground under each vertex, in columns at most 4 m apart.
    const flatStrip = (pts, o1, o2, lift, hex, down = false, ends = null) => {
      col.setHex(hex);
      const g = !!(pts[0] && pts[0].g), dr = g || (!down && !!(pts[0] && pts[0].b));
      const nc = dr ? Math.max(1, Math.ceil((o2 - o1) / 4)) : 1, w = nc + 1, base = B.P.length / 3;
      pts.forEach((p, i) => {
        const [rx, rz] = norm(pts, i, ends);
        for (let k = 0; k <= nc; k++) {
          const o = o1 + (o2 - o1) * k / nc, x = p.x + rx * o, z = p.z + rz * o;
          push(x, (down ? p.y : yAt(p, x, z)) + lift, z, g ? 1 : 0);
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
        const [rx, rz] = norm(pts, i, ends), x = p.x + rx * o, z = p.z + rz * o, y = p.y;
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
        const [rx, rz] = norm(pts, i, ends), x = p.x + rx * o, z = p.z + rz * o;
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
        const base = B.P.length / 3, n = i - run0 + 1;
        for (let f = 0; f < 2; f++) for (let k = run0; k <= i; k++) {
          const [x, fy, z] = foot[k], y = pts[k].y + top;
          push(x, y, z); push(x, Math.min(fy, y), z);
        }
        const back = base + 2 * n;
        for (let k = 0; k < n - 1; k++) { const a = base + 2 * k, b = back + 2 * k; B.I.push(a, a + 1, a + 2, a + 1, a + 3, a + 2, b, b + 2, b + 1, b + 1, b + 2, b + 3); }
      }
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
    const fill = (ring, hex, lift) => {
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
          for (const p of piece) push(p.x, gy(p.x, p.z) + lift, p.z, 1);
          for (const [i, j, k] of tris) {
            const a = piece[i], b = piece[j], c = piece[k], up = (b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z) > 0;
            B.I.push(base + i, base + (up ? j : k), base + (up ? k : j));
          }
        }
      }
    };
    // the street's points every 4 m, from distance s0 to s1 along it (g: on the ground, not up on a bridge)
    const dense = (e, s0 = 0, s1 = e.len) => {
      const out = [], step = 4, n = Math.max(1, Math.ceil((s1 - s0) / step));
      for (let k = 0; k <= n; k++) {
        const s = s0 + (s1 - s0) * k / n, q = e.poly.at(s);
        out.push(e.bridge ? { x: q.x, z: q.z, y: q.y, b: true } : { x: q.x, z: q.z, y: this.profY(e, s), g: true });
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
      let start = null, last = null;
      for (let k = 0; k <= n; k++) {
        const s = s0 + (s1 - s0) * k / n, q = e.poly.at(s), x = q.x - q.dz * side * (w + 1.1), z = q.z + q.dx * side * (w + 1.1);
        const ne = this.nearestEdge(x, z, 14, (f) => f !== e && road(f) && f.cls !== PED);
        const ok = !(ne && ne.d < ne.e.width / 2 + 0.9) && !inJunction(x, z) && !this.tracksNear(x, z, q.dx, q.dz, 2.2).length;
        if (ok) { if (start === null) start = s; last = s; }
        if ((!ok || k === n) && start !== null) { if (last - start >= 8) runs.push([start, last]); start = null; }
      }
      return runs;
    };
    const roadsAt = (n) => n.adj.filter((j) => road(j.e));
    // ---------- junctions ----------
    // Where three or more streets meet, each is cut back to where its edges cross its neighbours' and the gap is
    // filled with one junction surface; where two meet end to end, the two strips are mitred into each other.
    const key = (e, atA) => e.id * 2 + (atA ? 0 : 1);
    const trim = new Map(), miter = new Map(), junctions = [];
    const ground = (e, x, z, s) => (e.bridge ? e.poly.at(s).y : this.profY(e, s));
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
    for (const n of this.nodes) {
      const js = roadsAt(n);
      if (js.length < 2) continue;
      const arms = js.map((j) => {
        const e = j.e, atA = j.fwd, s = atA ? Math.min(6, e.len / 2) : Math.max(e.len - 6, e.len / 2), q = e.poly.at(s);
        let ux = q.x - n.x, uz = q.z - n.z; const L = Math.hypot(ux, uz) || 1; ux /= L; uz /= L;
        return { e, atA, ux, uz, w: e.width / 2, ang: Math.atan2(uz, ux) };
      });
      if (arms.length === 2 && arms[0].e !== arms[1].e && arms[0].ux * -arms[1].ux + arms[0].uz * -arms[1].uz > 0.2) {
        // a bend or a change of street: one mitred join
        for (const [A, Bm] of [[arms[0], arms[1]], [arms[1], arms[0]]]) {
          let tx = A.atA ? A.ux - Bm.ux : Bm.ux - A.ux, tz = A.atA ? A.uz - Bm.uz : Bm.uz - A.uz;
          const L = Math.hypot(tx, tz) || 1; tx /= L; tz /= L;
          const dx = A.atA ? A.ux : -A.ux, dz = A.atA ? A.uz : -A.uz, k = 1 / Math.max(0.5, tx * dx + tz * dz);
          miter.set(key(A.e, A.atA), [-tz * k, tx * k]);
        }
        continue;
      }
      arms.sort((a, b) => a.ang - b.ang);
      const m = arms.length;
      for (let i = 0; i < m; i++) {
        const a = arms[i];
        let t = 0;
        for (const b of [arms[(i + m - 1) % m], arms[(i + 1) % m]]) {
          if (b === a) continue;
          const c = clamp(a.ux * b.ux + a.uz * b.uz, -1, 1), sn = Math.sqrt(1 - c * c);
          t = Math.max(t, sn < 0.25 ? a.w + b.w : (b.w + a.w * c) / sn);
        }
        a.t = clamp(t + 0.3, 1, Math.min(a.e.len * 0.45, 30));
        trim.set(key(a.e, a.atA), a.t);
      }
      // the junction surface: round the trimmed ends in order, in the biggest street's surface
      // (corners where the strips really end, on a curving street too; between two neighbours, the point where
      // their kerbs meet, so the surface doesn't cut across the ground in the wedge between them)
      const ring = [];
      for (const a of arms) {
        const s = a.atA ? a.t : a.e.len - a.t, q = a.e.poly.at(s), ox = a.atA ? q.dx : -q.dx, oz = a.atA ? q.dz : -q.dz;
        a.c = [-1, 1].map((sd) => ({ x: q.x - oz * a.w * sd, z: q.z + ox * a.w * sd, ox, oz }));
      }
      for (let i = 0; i < m; i++) {
        const a = arms[i], b = arms[(i + 1) % m];
        for (const p of a.c) ring.push({ x: p.x, z: p.z, y: ground(a.e, p.x, p.z, a.atA ? a.t : a.e.len - a.t) + 0.15 });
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
      const cy = ring.reduce((p, q) => p + q.y, 0) / ring.length, onGround = !arms.some((a) => a.e.bridge);
      junctions.push({ c: { x: n.x, z: n.z, y: onGround ? n.y + 0.15 : cy }, ring: untangle(ring), top, g: onGround });
    }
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
    const inJunction = (x, z) => {
      const l = jgrid.get(Math.floor(x / JG) * 100000 + Math.floor(z / JG));
      return !!l && l.some((k) => inside(junctions[k].ring, x, z));
    };
    const endsOf = (e, s0, s1) => ({ a: s0 < 0.01 ? miter.get(key(e, true)) : null, b: s1 > e.len - 0.01 ? miter.get(key(e, false)) : null });
    // how far back from a junction the pavements stop
    const cut = (e, n) => (trim.get(key(e, n === e.a)) || 0) + (trim.has(key(e, n === e.a)) ? 0.4 : 0);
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
    // ---- bridges, built as real ones are ----
    // The deck's edge is a concrete fascia with a kerb and a see-through steel railing (stone bridges: a stone
    // parapet). Under it, piers chosen by height: round columns under a crossbeam for a low deck, tall tapering wall
    // piers for a high one (and for railways), rounded cutwater piers standing in a wide river; the spans get longer
    // the higher the deck. Piers never stand in a narrow river, nor on a street or a railway below. A high crossing
    // of a river (not a motorway: those are girders on piers) is an arch: open concrete ribs with posts up to the deck
    // for a wide span, a solid sandstone arch with spandrel walls for a shorter one.
    const ARCH = 0xa6a095, STONE = 0xb7a98f, STONE_RING = 0x9d8f76, CAP = 0xb4afa5;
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
    // where a pier can't stand: on a street, a railway or a tram track below
    const OB = this.obstacleIndex();
    const onSomething = (x, z) => {
      const ne = this.nearestEdge(x, z, 16, (e) => !e.bridge && !e.tunnel);
      if (ne && ne.d < ne.e.width / 2 + 2) return true;
      for (const sg of OB.grid.get(Math.floor(x / OB.G) * 100000 + Math.floor(z / OB.G)) || []) {
        if (sg.kind !== 'rail' && sg.kind !== 'tram') continue;
        const ex = sg.bx - sg.ax, ez = sg.bz - sg.az, t = clamp(((x - sg.ax) * ex + (z - sg.az) * ez) / (ex * ex + ez * ez || 1e-9), 0, 1);
        if (Math.hypot(sg.ax + ex * t - x, sg.az + ez * t - z) < sg.half + 1) return true;
      }
      return false;
    };
    const wet = (x, z) => (typeof Water !== 'undefined' ? Water.at(x, z) : 0);
    // the arch, if the deck is one: where it springs from the banks (s0, s1, at heights y0, y1) and its crown
    const archOf = (pts, cum, top, opt) => {
      if (opt.cls !== undefined && opt.cls <= 1) return null;
      let i0 = -1, i1 = -1;
      pts.forEach((p, i) => { if (wet(p.x, p.z)) { if (i0 < 0) i0 = i; i1 = i; } });
      if (i0 < 0) return null;
      let yw = Infinity;
      for (let i = i0; i <= i1; i++) yw = Math.min(yw, gy(pts[i].x, pts[i].z));
      const under = (i) => pts[i].y + top - 1.3, rise = under((i0 + i1) >> 1) - yw;
      if (rise < 10) return null;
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
      if (span < 16 || span > 175) return null;
      const crown = along(pts, cum, (s0 + s1) / 2).y + top - 1.3 - (span < 60 ? 1.0 : 0.2);
      if (crown - Math.max(y0, y1) < 6) return null;
      const masonry = span < 60;
      return { s0, s1, y0, y1, masonry, y: (s) => {
        const t = clamp((s - s0) / span, 0, 1), base = lerp(y0, y1, t), up = 1 - (2 * t - 1) * (2 * t - 1);
        return base + (crown - lerp(y0, y1, 0.5)) * (masonry ? Math.sqrt(up) : up);
      } };
    };
    // a bridge's structure under a deck of half-width `half` (its top `top` above the points): the slab, its
    // edges, the arch if it has one, and the piers. sides: which edges are free (not against another deck), lat:
    // how far the structure reaches either side. opt: { kind: 'road' | 'tram' | 'rail', cls }
    const bridge = (pts, half, top, sides = [true, true], lat = [-half, half], opt = {}) => {
      const cum = cumOf(pts), L = cum[cum.length - 1], A = L > 30 ? archOf(pts, cum, top, opt) : null;
      const stone = !!(A && A.masonry), EDGE = stone ? STONE : CONCRETE;
      flatStrip(pts, lat[0], lat[1], top - 1.3, EDGE, true);
      // the edges: a fascia beam, a kerb on it and the railing (a stone bridge: its parapet)
      for (const k of [0, 1]) {
        if (!sides[k]) continue;
        const o = lat[k], inw = k ? -1 : 1;
        if (stone) { wall(pts, o, top - 1.45, top + 1.0, STONE); flatStrip(pts, Math.min(o, o + inw * 0.45), Math.max(o, o + inw * 0.45), top + 1.0, CAP); continue; }
        wall(pts, o, top - 1.45, top + 0.3, CONCRETE);
        flatStrip(pts, Math.min(o, o + inw * 0.4), Math.max(o, o + inw * 0.4), top + 0.3, CAP);
        wall(pts, o + inw * 0.4, top, top + 0.3, CAP);
        railing(pts, o + inw * 0.18, top + 0.3, top + 1.2);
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
        } else {
          // two ribs under the deck's edges, and posts from them up to the deck
          const dr = clamp(span / 45, 1.3, 2.6), ribs = [lat[0] + 1.0, lat[1] - 1.0];
          for (const o of ribs) {
            flatStrip(ap, o - 0.65, o + 0.65, 0, ARCH);
            flatStrip(ap, o - 0.65, o + 0.65, -dr, ARCH, true);
            wall(ap, o - 0.65, -dr, 0, ARCH); wall(ap, o + 0.65, -dr, 0, ARCH);
          }
          const np = Math.max(2, Math.round(span / 6.5));
          for (let k = 1; k < np; k++) {
            const sk = A.s0 + span * k / np, q = along(pts, cum, sk), y = A.y(sk), gap = q.y + top - 1.3 - y;
            if (gap < 0.5) continue;
            const ang = Math.atan2(-q.rz, q.rx);
            for (const o of ribs) boxes.push([q.x + q.rx * o, y - 0.3, q.z + q.rz * o, gap + 0.3, ang, 0.8, 0.8, ARCH]);
            boxes.push([q.x + q.rx * mid, y + gap - 0.7, q.z + q.rz * mid, 0.7, ang, wide - 2, 0.6, ARCH]);     // (a crossbeam)
          }
        }
        // heavy piers where the arch springs
        for (const sk of [A.s0, A.s1]) {
          const q = along(pts, cum, sk), g = gy(q.x + q.rx * mid, q.z + q.rz * mid), h = q.y + top - 1.3 - g;
          if (h > 2) tapers.push([q.x + q.rx * mid, g - 1.5, q.z + q.rz * mid, h + 1.5, Math.atan2(-q.rz, q.rx), wide + 0.6, clamp(h * 0.12, 2.5, 6), EDGE]);
        }
      }
      // the piers: spans the longer the higher the deck; between the ends (and the arch's springs), evenly spaced,
      // each moved a little if it would stand in the water or on something
      let maxH = 0;
      for (const p of pts) maxH = Math.max(maxH, p.y + top - 1.3 - gy(p.x, p.z));
      if (maxH < 2.5) return;
      let wetLen = 0;
      for (let i = 1; i < pts.length; i++) if (wet(pts[i].x, pts[i].z)) wetLen += cum[i] - cum[i - 1];
      const step = clamp(16 + maxH * 0.8, 20, 50), runs = A ? [[0, A.s0], [A.s1, L]] : [[0, L]];
      for (const [r0, r1] of runs) {
        const n = Math.round((r1 - r0) / step);
        for (let k = 1; k < n; k++) {
          for (const shift of [0, 3, -3, 6, -6, 9, -9, 12, -12]) {
            const sk = r0 + (r1 - r0) * k / n + shift;
            if (sk < r0 + 6 || sk > r1 - 6 || sk < 8 || sk > L - 8) continue;
            const q = along(pts, cum, sk), cx = q.x + q.rx * mid, cz = q.z + q.rz * mid, g = gy(cx, cz), h = q.y + top - 1.3 - g;
            if (h < 2.5) break;                                       // (low enough to stand on the ground: none needed)
            const inWater = !!wet(cx, cz) || !!wet(q.x + q.rx * lat[0], q.z + q.rz * lat[0]) || !!wet(q.x + q.rx * lat[1], q.z + q.rz * lat[1]);
            if (inWater && (wetLen < 70 || Water.bankDist(cx, cz) < 6)) continue;
            if ([lat[0] * 0.8, 0, lat[1] * 0.8].some((o) => onSomething(q.x + q.rx * (mid + o), q.z + q.rz * (mid + o)))) continue;
            const ang = Math.atan2(-q.rz, q.rx);
            if (inWater) cols.push([cx, g - 3, cz, h + 3, ang, wide * 0.72, 2.6, EDGE]);
            else if (opt.kind === 'rail' || stone || h >= 16) tapers.push([cx, g - 1, cz, h + 1, ang, Math.min(wide * 0.72, 11), clamp(1.4 + h * 0.05, 1.6, 4.5), EDGE]);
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
        // raised pavements, stopping short of the junctions at both ends
        const s0 = Math.min(cut(e, e.a), e.len / 2), s1 = Math.max(e.len - cut(e, e.b), e.len / 2);
        if (s1 - s0 > 1) {
          B = RANKS[0];
          for (const side of [-1, 1]) for (const [r0, r1] of paveRuns(e, side, s0, s1)) {
            const sp = dense(e, r0, r1), a = side * w, b = side * (w + 2.2), en = endsOf(e, r0, r1);
            flatStrip(sp, Math.min(a, b), Math.max(a, b), L + 0.15, PAVE, false, en);
            wall(sp, a, L - 0.02, L + 0.15, KERB, en);
            wall(sp, b, L - 0.3, L + 0.15, KERB, en);
          }
          B = RANKS[rank(e.cls)];
        }
      } else { B = SH; flatStrip(pts, -w - 1, w + 1, L - 0.03, SHOULDER, false, ends); B = RANKS[rank(e.cls)]; }
      // dashed centre line on two-way main roads and streets
      if (e.cls <= 4 && !e.oneway && e.len > 12) {
        let acc = 0;
        const ca = ta - sa + 2, cb = e.len - tb - sa - 2;     // not out into the junctions
        for (let i = 0; i < pts.length - 1; i++) {
          const a = pts[i], b = pts[i + 1], d = Math.hypot(b.x - a.x, b.z - a.z);
          if ((acc % 9) < 4 && d > 0.5 && acc > ca && acc + d < cb) {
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
        B = RANKS[0]; bridge(dp, h, L + 0.15, [g0 === null, g1 === null], [-h - (g0 || 0) / 2, h + (g1 || 0) / 2], { kind: 'road', cls: e.cls });
        // the gap to the deck beside it, closed (half from each side)
        B = RANKS[rank(e.cls)];
        if (g0) flatStrip(dp, -h - g0 / 2 - 0.05, -h, L, PAVING);
        if (g1) flatStrip(dp, h, h + g1 / 2 + 0.05, L, PAVING);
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
      useTile(m.x, m.z); B = RANKS[0];
      const nl = neighbour(t, m, rx, rz, -1), nr = neighbour(t, m, rx, rz, 1);
      const span = [nl ? -nl / 2 : -2.4, nr ? nr / 2 : 2.4];
      bridge(pts, 2.4, 0.3, [!nl, !nr], span, { kind: 'rail' });
      flatStrip(pts, span[0], span[1], 0.3, BALLAST);
      for (const o of [-0.75, 0.68]) flatStrip(pts, o, o + 0.07, 0.45, STEEL);
    }
    // tunnel mouths: a concrete hood over the start of the tunnel, out in front of it by one step of the ground's
    // grid (so the ground rising behind never shows in the opening), a dark opening in its face (see tunnelMouths)
    const quad = (a, b, c, d, hex) => {          // a flat four-sided face, seen from both sides
      col.setHex(hex);
      for (let f = 0; f < 2; f++) {
        const base = B.P.length / 3;
        for (const p of [a, b, c, d]) push(p[0], p[1], p[2]);
        if (f) B.I.push(base, base + 2, base + 1, base, base + 3, base + 2); else B.I.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
    };
    const DARK = 0x262422, DARKER = 0x0b0b0b;
    for (const p of this.portals || []) {
      useTile(p.x, p.z); B = RANKS[0];
      const rx = -p.uz, rz = p.ux, at = (c, a, y) => [p.x + rx * c + p.ux * a, y, p.z + rz * c + p.uz * a];
      const w = p.w, W = w + 1.5, y0 = p.y - 1.5, top = p.y + p.h + 1.2, roof = p.y + p.h;
      const F0 = -Terrain.cell / Terrain.F - 0.1, F1 = Math.max(F0 + 2, Math.min(this.HOOD + p.lead, p.len / 2)), R = F0 + 0.8;
      // the face: either side of the opening and over it, a coping along its top
      quad(at(-W, F0, y0), at(-w, F0, y0), at(-w, F0, top), at(-W, F0, top), CONCRETE);
      quad(at(w, F0, y0), at(W, F0, y0), at(W, F0, top), at(w, F0, top), CONCRETE);
      quad(at(-w, F0, roof), at(w, F0, roof), at(w, F0, top), at(-w, F0, top), CONCRETE);
      quad(at(-W - 0.2, F0 - 0.4, top + 0.35), at(W + 0.2, F0 - 0.4, top + 0.35), at(W + 0.2, F0 - 0.4, top), at(-W - 0.2, F0 - 0.4, top), CAP);
      // the hood: its roof and sides back to where the earth takes over
      quad(at(-W - 0.2, F0 - 0.4, top + 0.35), at(W + 0.2, F0 - 0.4, top + 0.35), at(W + 0.2, F1, top + 0.35), at(-W - 0.2, F1, top + 0.35), CAP);
      for (const c of [-W, W]) quad(at(c, F0, y0), at(c, F1, y0), at(c, F1, top), at(c, F0, top), CONCRETE);
      quad(at(-W, F1, y0), at(W, F1, y0), at(W, F1, top), at(-W, F1, top), CONCRETE);
      // the opening: a short reveal, then dark
      quad(at(-w, F0, roof), at(w, F0, roof), at(w, R, roof), at(-w, R, roof), DARK);
      for (const c of [-w, w]) quad(at(c, F0, p.y - 0.3), at(c, R, p.y - 0.3), at(c, R, roof), at(c, F0, roof), DARK);
      quad(at(-w, R, p.y - 0.3), at(w, R, p.y - 0.3), at(w, R, roof), at(-w, R, roof), DARKER);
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
    // the junction surfaces
    for (const j of junctions) {
      useTile(j.c.x, j.c.z); B = RANKS[rank(j.top.cls)];
      const hex = ASPHALT[j.top.cls] ?? ASPHALT[6];
      if (j.g) fill(j.ring, hex, 0.15); else fan(j.c, j.ring, hex);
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
      const d = 2.5, dx = (gy(x + d, z) - gy(x - d, z)) / (2 * d), dz = (gy(x, z + d) - gy(x, z - d)) / (2 * d), l = Math.hypot(dx, 1, dz);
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
        for (let v = 0; v < G.length; v++) if (G[v]) { const n = groundNormal(P[3 * v], P[3 * v + 2]); N[3 * v] = n[0]; N[3 * v + 1] = n[1]; N[3 * v + 2] = n[2]; }
      }
      return g;
    };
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
    for (const b of m.buildings) {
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
      for (let i = 0; i < n; i++) {
        const p = P[i], q = P[(i + 1) % n], dx = q.x - p.x, dz = q.z - p.z, L = Math.hypot(dx, dz) || 1;
        const nx = sgn * dz / L, nz = -sgn * dx / L;
        // e1 × up = (-dz, 0, dx); outward is (nx, nz): pick the winding that faces out
        const flip = (-dz * nx + dx * nz) < 0;
        const order = flip ? [[p, base], [q, top], [q, base], [p, base], [p, top], [q, top]]
                           : [[p, base], [q, base], [q, top], [p, base], [q, top], [p, top]];
        const shade = 0.86 + 0.14 * Math.abs(nx);           // a little variation between façades
        for (const [pt, y] of order) {
          pos.push(pt.x, y, pt.z); nor.push(nx, 0, nz);
          const f = y === base ? 0.82 : 1;
          col.push(c.r * shade * f, c.g * shade * f, c.b * shade * f);
        }
      }
      const tris = THREE.ShapeUtils.triangulateShape(P.map((p) => new THREE.Vector2(p.x, p.z)), []);
      for (const [i, j, k] of tris) {
        const a = P[i], bb = P[j], cc = P[k];
        const up = (bb.z - a.z) * (cc.x - a.x) - (bb.x - a.x) * (cc.z - a.z) > 0;
        for (const p of (up ? [a, bb, cc] : [a, cc, bb])) { pos.push(p.x, top, p.z); nor.push(0, 1, 0); col.push(roofC.r, roofC.g, roofC.b); }
      }
    }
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
