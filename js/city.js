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
    const N = map.nodes;
    this.nodes = [];
    for (let i = 0; i < N.length; i += 2) {
      const x = N[i] / 10, z = N[i + 1] / 10;
      this.nodes.push({ id: i / 2, x, z, y: Terrain.height(x, z), adj: [], signal: false });
    }
    this.edges = map.edges.map((r, id) => {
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
    this._obst = null;
    this.indexEdges();
    // measured ground already has the real embankments; only coarse elevation data needs them made up
    if (!Terrain.measured && this.embankments()) {
      for (const n of this.nodes) n.y = Terrain.height(n.x, n.z);
      for (const e of this.edges) this.edgeHeights(e);
    }
    // measured ground at 2.5 m still slopes over the edge of a street down in a cutting: dig the street's width out
    if (Terrain.measured) this.cuttings();
    // traffic lights where a main road meets other streets
    for (const n of this.nodes) n.signal = n.adj.length >= 3 && n.adj.some((j) => j.e.cls <= 4) && !n.adj.every((j) => j.e.cls === TRAMWAY);
    this.indexEdges();
    this.shapeBridges();
    this.indexEdges();
    this.markMain();                  // after the bridges have their real gradients
    this.loadTrams();
    this.loadRailBridges();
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
    for (const [fl, f] of m.rails || []) if (!(fl & 4)) addLine(f, 'rail', 3.5);        // (not one up on a bridge)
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
  // where a bridge has to climb higher than its ends allow, build earth ramps along the streets leading up to it,
  // the way real overpasses sit on embankments: the ground itself is raised, so the street, the map and the houses
  // beside it follow. Returns whether anything was raised.
  cuttings() {
    const T = Terrain, fc = T.cell / T.F;
    let n = 0;
    for (const e of this.edges) {
      if (e.bridge || e.tunnel || e.cls === TRAMWAY) continue;
      const half = e.width / 2 + (e.cls >= 2 && e.cls <= 7 ? 2.2 : 1), steps = Math.max(1, Math.ceil(e.len / 2));
      for (let k = 0; k <= steps; k++) {
        const q = e.poly.at(e.len * k / steps), ci = Math.floor(q.x / T.cell), cj = Math.floor(q.z / T.cell);
        if (!T.isR(ci, cj) && !T.isR(ci - 1, cj) && !T.isR(ci + 1, cj) && !T.isR(ci, cj - 1) && !T.isR(ci, cj + 1)) continue;
        const y = Terrain.height(q.x, q.z);
        const i0 = Math.floor((q.x - half) / fc), i1 = Math.ceil((q.x + half) / fc), j0 = Math.floor((q.z - half) / fc), j1 = Math.ceil((q.z + half) / fc);
        for (let fj = Math.max(0, j0); fj <= Math.min(T.fnz - 1, j1); fj++) for (let fi = Math.max(0, i0); fi <= Math.min(T.fnx - 1, i1); fi++) {
          const dx = fi * fc - q.x, dz = fj * fc - q.z;
          if (Math.abs(dx * q.dx + dz * q.dz) > 1.3 || Math.abs(-dx * q.dz + dz * q.dx) > half) continue;
          const id = fj * T.fnx + fi, h = T.fine.get(id);
          if (h !== undefined && h > y + 0.3 && h < y + 8 && !T.fixed?.has?.(id)) { T.fine.set(id, y + 0.1); n++; }
        }
      }
    }
    return n;                         // (only inner points were moved: the borders stay as they are)
  },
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
    // sits a little out over the drop, take the ground a few metres back along the street
    if (Terrain.measured) for (const ch of chains) for (const N of [ch.A, ch.B]) {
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
    const list = [];
    for (const [fl, f] of this.map.rails || []) {
      if (!(fl & 4) || f.length < 4) continue;
      const raw = [];
      for (let i = 0; i < f.length; i += 2) raw.push({ x: f[i] / 10, z: f[i + 1] / 10 });
      const a = end(raw[0], raw[1]), b = end(raw[raw.length - 1], raw[raw.length - 2]);
      list.push({ raw, a, b, siding: !!(fl & 1), pts: deck(raw, a, b) });
    }
    // an end that meets another bridge (a switch out on the deck, or the next piece of the same bridge) is as high
    // as that bridge's deck there, not the ground beyond it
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
      const ya = deckAt(t, t.raw[0]), yb = deckAt(t, t.raw[t.raw.length - 1]);
      if (ya != null || yb != null) t.next = [ya ?? t.a, yb ?? t.b];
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
    if (mode === 'tram') return e.cls !== 0 && e.grade <= TRAM_MAX_GRADE;
    if (e.cls === PED || e.cls === TRAMWAY) return false;
    return !(e.oneway && !forward);
  },
  edgeCost(mode, e, has) {
    let t = e.len / ROADS[e.cls][2];
    if (mode !== 'tram' && e.cls === 7) t *= 2;          // living streets: only if there's no other way
    if (mode === 'tram' && !has.track(e)) t *= 3;        // keep to the track that's there, as real tramways do
    if (mode === 'trolley' && !has.wire(e)) t *= 1.35;   // prefer existing wires
    return t;
  },

  // shortest drive from one point on a street to another: [{ e, s0, s1 }] (s1 < s0 = against the edge), or null
  route(mode, from, to, has) {
    // has.require(e), if given, keeps the route to streets that pass it (trams: only where there is track)
    const req = has && has.require, use = (e, f) => this.canUse(mode, e, f) && (!req || req(e));
    const fwdOk = (e) => use(e, true), revOk = (e) => use(e, false);
    const speed = (e) => ROADS[e.cls][2];
    if (from.e === to.e) {
      if (to.s >= from.s && fwdOk(from.e)) return [{ e: from.e, s0: from.s, s1: to.s }];
      if (to.s < from.s && revOk(from.e)) return [{ e: from.e, s0: from.s, s1: to.s }];
    }
    const dist = new Map(), prev = new Map(), heap = new Heap(), goal = to;
    const H = (n) => Math.hypot(n.x - goal.x, n.z - goal.z) / 22;
    const fe = from.e;
    const start = (n, cost) => { if (cost < (dist.get(n.id) ?? Infinity)) { dist.set(n.id, cost); prev.set(n.id, null); heap.push(cost + H(n), n); } };
    if (fwdOk(fe)) start(fe.b, this.edgeCost(mode, fe, has) * (fe.len - from.s) / (fe.len || 1));
    if (revOk(fe)) start(fe.a, this.edgeCost(mode, fe, has) * from.s / (fe.len || 1));
    const te = to.e;
    let bestEnd = null, bestCost = Infinity;
    const done = new Set();
    while (heap.size) {
      const n = heap.pop();
      if (done.has(n.id)) continue;
      done.add(n.id);
      const dn = dist.get(n.id);
      if (dn + H(n) >= bestCost) break;
      // arriving on the target edge
      if (n === te.a && fwdOk(te)) { const c = dn + this.edgeCost(mode, te, has) * to.s / (te.len || 1); if (c < bestCost) { bestCost = c; bestEnd = { n, fwd: true }; } }
      if (n === te.b && revOk(te)) { const c = dn + this.edgeCost(mode, te, has) * (te.len - to.s) / (te.len || 1); if (c < bestCost) { bestCost = c; bestEnd = { n, fwd: false }; } }
      for (const j of n.adj) {
        if (!use(j.e, j.fwd)) continue;
        const c = dn + this.edgeCost(mode, j.e, has);
        if (c < (dist.get(j.to.id) ?? Infinity)) { dist.set(j.to.id, c); prev.set(j.to.id, { n, j }); heap.push(c + H(j.to), j.to); }
      }
      if (done.size > 60000) break;
    }
    if (!bestEnd) return null;
    const out = [{ e: te, s0: bestEnd.fwd ? 0 : te.len, s1: to.s }];
    let n = bestEnd.n;
    for (;;) {
      const p = prev.get(n.id);
      if (!p) break;
      out.push({ e: p.j.e, s0: p.j.fwd ? 0 : p.j.e.len, s1: p.j.fwd ? p.j.e.len : 0 });
      n = p.n;
    }
    out.push({ e: fe, s0: from.s, s1: n === fe.b ? fe.len : 0 });
    out.reverse();
    return out.filter((p) => Math.abs(p.s1 - p.s0) > 0.01);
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
    g.strokeStyle = '#7ea9c9';
    for (const [w, f] of m.waterLines) { g.lineWidth = w; line(f); }
    for (const [, ...rings] of m.water) poly(rings, '#7ea9c9');
    // railways
    // (not those up on bridges: the ground under them is what they cross)
    for (const [fl, f] of m.rails) if (!(fl & 4)) { g.strokeStyle = '#9b958c'; g.lineWidth = fl & 1 ? 2.5 : 4; line(f); }
    g.setLineDash([1.2, 2.6]);
    for (const [fl, f] of m.rails) if (!(fl & 4)) { g.strokeStyle = '#5f5a55'; g.lineWidth = fl & 1 ? 2 : 3.2; line(f); }
    g.setLineDash([]);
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
  buildRoads() {
    const ASPHALT = [0x65686d, 0x66696e, 0x686b70, 0x696c71, 0x6b6e73, 0x6d7075, 0x707377, 0x86857f, 0xb9ad9a, 0x6e6a6c, 0x737578];
    const PAVE = 0xb5afa5, KERB = 0x9d988f, PAVING = 0xb9ad9a, SHOULDER = 0x8f8c86, CONCRETE = 0x9a958c;
    // everything with vertex colours, by rank: side streets, streets and main roads each in their own mesh, so
    // where they overlap at a junction the bigger road is always drawn on top and runs straight through
    // (and by tile, so the distant ones can be left out: see Lod)
    const tiles = new Map();
    let RANKS, M, B;
    const useTile = (x, z) => {
      const k = Lod.tileOf(x, z);
      let t = tiles.get(k);
      if (!t) tiles.set(k, t = { R: [{ P: [], C: [], I: [] }, { P: [], C: [], I: [] }, { P: [], C: [], I: [] }], M: { P: [], I: [] } });
      RANKS = t.R; M = t.M; B = RANKS[0];            // M: lane markings
    };
    useTile(0, 0);
    const rank = (cls) => (cls <= 3 ? 2 : cls <= 6 ? 1 : 0);
    const piers = [];
    const col = new THREE.Color();
    const push = (x, y, z) => { B.P.push(x, y, z); B.C.push(col.r, col.g, col.b); };
    // the sideways (right-hand) direction at point i; ends.a / ends.b replace it at the first / last point (mitred
    // joins where two streets meet end to end, already scaled for the corner)
    const norm = (pts, i, ends) => {
      if (ends && i === 0 && ends.a) return ends.a;
      if (ends && i === pts.length - 1 && ends.b) return ends.b;
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      let dx = b.x - a.x, dz = b.z - a.z; const L = Math.hypot(dx, dz) || 1;
      return [-dz / L, dx / L];
    };
    // a horizontal strip from offset o1 to o2 (right of the line), at height lift above the points; down: facing down
    const flatStrip = (pts, o1, o2, lift, hex, down = false, ends = null) => {
      col.setHex(hex);
      const base = B.P.length / 3;
      pts.forEach((p, i) => { const [rx, rz] = norm(pts, i, ends); push(p.x + rx * o1, p.y + lift, p.z + rz * o1); push(p.x + rx * o2, p.y + lift, p.z + rz * o2); });
      for (let i = 0; i < pts.length - 1; i++) {
        const k = base + 2 * i;
        if (down) B.I.push(k, k + 2, k + 1, k + 1, k + 2, k + 3); else B.I.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
      }
    };
    // a vertical face at offset o, from height y1 to y2 above the points, seen from both sides
    const wall = (pts, o, y1, y2, hex, ends = null) => {
      col.setHex(hex);
      const base = B.P.length / 3;
      // (each face with vertices of its own: shared, the two faces' normals would cancel out and leave it unlit)
      for (let f = 0; f < 2; f++) pts.forEach((p, i) => { const [rx, rz] = norm(pts, i, ends); push(p.x + rx * o, p.y + y2, p.z + rz * o); push(p.x + rx * o, p.y + y1, p.z + rz * o); });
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
    // the street's points every 4 m, from distance s0 to s1 along it
    const dense = (e, s0 = 0, s1 = e.len) => {
      const out = [], step = 4, n = Math.max(1, Math.ceil((s1 - s0) / step));
      for (let k = 0; k <= n; k++) {
        const q = e.poly.at(s0 + (s1 - s0) * k / n);
        out.push({ x: q.x, z: q.z, y: e.bridge ? q.y : Terrain.height(q.x, q.z) });
      }
      return out;
    };
    const lift = () => 0.15;
    const road = (e) => !e.tunnel && e.cls !== TRAMWAY;
    // pavements: not along motorways and trunk roads, nor on one-way carriageways of main roads (slip roads,
    // roundabouts, dual carriageways: their footpaths are off beyond the verge)
    const hasPavement = (e) => e.cls >= 2 && e.cls <= 7 && !(e.oneway && e.cls <= 3);
    // the stretches of one side of a street where a pavement fits: not on another street, not on tram track
    const paveRuns = (e, side, s0, s1) => {
      const w = e.width / 2, runs = [], n = Math.max(1, Math.ceil((s1 - s0) / 3));
      let start = null, last = null;
      for (let k = 0; k <= n; k++) {
        const s = s0 + (s1 - s0) * k / n, q = e.poly.at(s), x = q.x - q.dz * side * (w + 1.1), z = q.z + q.dx * side * (w + 1.1);
        const ne = this.nearestEdge(x, z, 14, (f) => f !== e && road(f) && f.cls !== PED);
        const ok = !(ne && ne.d < ne.e.width / 2 + 0.9) && !this.tracksNear(x, z, q.dx, q.dz, 2.2).length;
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
    const ground = (e, x, z, s) => (e.bridge ? e.poly.at(s).y : Terrain.height(x, z));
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
          ring.push({ x, z, y: (a.e.bridge || b.e.bridge) ? ground(a.e, x, z, a.atA ? a.t - sA : a.e.len - a.t + sA) + 0.15 : Terrain.height(x, z) + 0.15 });
        }
      }
      const top = arms.reduce((p, a) => (a.e.cls < p.cls ? a.e : p), arms[0].e);
      const cy = ring.reduce((p, q) => p + q.y, 0) / ring.length;
      junctions.push({ c: { x: n.x, z: n.z, y: arms.some((a) => a.e.bridge) ? cy : Terrain.height(n.x, n.z) + 0.15 }, ring, top });
    }
    const endsOf = (e, s0, s1) => ({ a: s0 < 0.01 ? miter.get(key(e, true)) : null, b: s1 > e.len - 0.01 ? miter.get(key(e, false)) : null });
    // how far back from a junction the pavements stop
    const cut = (e, n) => (trim.get(key(e, n === e.a)) || 0) + (trim.has(key(e, n === e.a)) ? 0.4 : 0);
    // a bridge's structure under a deck of half-width `half`: slab sides and underside, parapets, piers
    const bridge = (pts, half, top, sides = [true, true], span = [-half, half]) => {
      flatStrip(pts, span[0], span[1], top - 1.3, CONCRETE, true);
      if (sides[0]) wall(pts, span[0], top - 1.3, top + 1.0, CONCRETE);
      if (sides[1]) wall(pts, span[1], top - 1.3, top + 1.0, CONCRETE);
      let acc = 0, next = 14;
      const total = pts.reduce((a, p, i) => a + (i ? Math.hypot(p.x - pts[i - 1].x, p.z - pts[i - 1].z) : 0), 0);
      for (let i = 1; i < pts.length; i++) {
        acc += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
        if (acc < next || acc > total - 10) continue;
        next = acc + 28;
        const p = pts[i], g = Terrain.height(p.x, p.z), h = p.y + top - 1.3 - g;
        if (h > 2.5) { const [rx, rz] = norm(pts, i); piers.push([p.x, g - 1, p.z, h + 1, Math.atan2(-rz, rx), half * 1.6]); }
      }
    };

    for (const e of this.edges) {
      if (!road(e)) continue;
      { const q = e.poly.at(e.len / 2); useTile(q.x, q.z); }
      B = RANKS[rank(e.cls)];
      const L = lift(e.cls), w = e.width / 2, ped = e.cls === PED;
      const ta = trim.get(key(e, true)) || 0, tb = trim.get(key(e, false)) || 0;
      const pts = dense(e, ta, e.len - tb), ends = endsOf(e, ta, e.len - tb);
      flatStrip(pts, -w, w, L, ASPHALT[e.cls] ?? ASPHALT[6], false, ends);
      if (ped) flatStrip(pts, -w - 0.3, -w, L - 0.02, PAVING, false, ends), flatStrip(pts, w, w + 0.3, L - 0.02, PAVING, false, ends);
      else if (hasPavement(e)) {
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
      } else flatStrip(pts, -w - 1, w + 1, L - 0.03, SHOULDER, false, ends);
      // dashed centre line on two-way main roads and streets
      if (e.cls <= 4 && !e.oneway && e.len > 12) {
        let acc = 0;
        const ca = 2, cb = e.len - ta - tb - 2;     // not out into the junctions
        for (let i = 0; i < pts.length - 1; i++) {
          const a = pts[i], b = pts[i + 1], d = Math.hypot(b.x - a.x, b.z - a.z);
          if ((acc % 9) < 4 && d > 0.5 && acc > ca && acc + d < cb) {
            const base = M.P.length / 3, [rx, rz] = norm(pts, i);
            M.P.push(a.x - rx * 0.07, a.y + L + 0.01, a.z - rz * 0.07, a.x + rx * 0.07, a.y + L + 0.01, a.z + rz * 0.07,
                     b.x - rx * 0.07, b.y + L + 0.01, b.z - rz * 0.07, b.x + rx * 0.07, b.y + L + 0.01, b.z + rz * 0.07);
            M.I.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
          }
          acc += d;
        }
      }
      if (e.bridge) { B = RANKS[0]; bridge(dense(e), w + (hasPavement(e) ? 2.2 : 1), L + 0.15); }
      else if (!e.tunnel && !ped) {
        // in a cutting (the ground beside the street a metre or more above it): a retaining wall up to the ground
        const edge = w + (hasPavement(e) ? 2.2 : 1);
        B = RANKS[0]; col.setHex(CONCRETE);
        for (const side of [-1, 1]) {
          const tops = pts.map((p, i) => { const [rx, rz] = norm(pts, i, ends); return Terrain.height(p.x + rx * side * (edge + 3), p.z + rz * side * (edge + 3)) - p.y; });
          for (let i = 0; i < pts.length - 1; i++) {
            if (Math.min(tops[i], tops[i + 1]) < 1.0) continue;
            const base = B.P.length / 3;
            for (let f = 0; f < 2; f++) for (const k of [i, i + 1]) {     // (each face its own vertices, as in wall())
              const p = pts[k], [rx, rz] = norm(pts, k, ends), o = side * edge;
              push(p.x + rx * o, p.y + tops[k] + 0.3, p.z + rz * o); push(p.x + rx * o, p.y - 0.3, p.z + rz * o);
            }
            B.I.push(base, base + 1, base + 2, base + 1, base + 3, base + 2, base + 4, base + 6, base + 5, base + 5, base + 6, base + 7);
          }
        }
        B = RANKS[rank(e.cls)];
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
          bridge(run, 1.7, 0.2, [-1, 1].map((sd) => !otherTrack(t, m.x + rx * sd * 3.3, m.z + rz * sd * 3.3)));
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
      bridge(pts, 2.4, 0.3, [!nl, !nr], span);
      flatStrip(pts, span[0], span[1], 0.3, BALLAST);
      for (const o of [-0.75, 0.68]) flatStrip(pts, o, o + 0.07, 0.45, STEEL);
    }
    // the junction surfaces
    for (const j of junctions) { useTile(j.c.x, j.c.z); B = RANKS[rank(j.top.cls)]; fan(j.c, j.ring, ASPHALT[j.top.cls] ?? ASPHALT[6]); }

    const grp = new THREE.Group();
    const geo = (P, C, I) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
      if (C) g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
      g.setIndex(I); g.computeVertexNormals();
      return g;
    };
    const off = (f, u) => ({ polygonOffset: true, polygonOffsetFactor: f, polygonOffsetUnits: u });
    const rankMat = [0, 1, 2].map((r) => new THREE.MeshLambertMaterial({ vertexColors: true, ...off(-2 - r, -4 - 2 * r) }));
    const markMat = new THREE.MeshLambertMaterial({ color: 0xe8e6df, ...off(-5, -10) });
    for (const [k, t] of tiles) {
      const c = Lod.tileCentre(k), tg = new THREE.Group();
      t.R.forEach((R, r) => { if (R.P.length) tg.add(new THREE.Mesh(geo(R.P, R.C, R.I), rankMat[r])); });
      if (!tg.children.length) continue;
      grp.add(tg); Lod.add(tg, c.x, c.z, 7000);                       // streets: out to 7 km (then the ground map)
      if (t.M.P.length) { const mk = new THREE.Mesh(geo(t.M.P, null, t.M.I), markMat); grp.add(mk); Lod.add(mk, c.x, c.z, 1500); }
    }
    if (piers.length) {
      const im = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), new THREE.MeshLambertMaterial({ color: CONCRETE }), piers.length);
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), sc = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0);
      piers.forEach(([x, y, z, h, ang, wd], k) => { q.setFromAxisAngle(Y, ang); m4.compose(v.set(x, y, z), q, sc.set(wd, h, 1.4)); im.setMatrixAt(k, m4); });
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
    const red = { zilina: 0.45, kosice: 0.45, praha: 0.6, innsbruck: 0.25 }[m.key] ?? 0.35;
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
    const geo = new THREE.IcosahedronGeometry(1, 0);
    geo.translate(0, 1, 0);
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
      grp.add(mesh); Lod.add(mesh, ct.x, ct.z, 3500);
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
