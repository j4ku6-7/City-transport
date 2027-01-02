'use strict';
// Trains: the railway's own services, which the player doesn't run but has to meet. They come in where a main line
// enters the map and leave where another one does, on the real tracks, to a timetable: a regional train on each
// route stopping at every station on the way (every half hour in the rush hours, hourly otherwise), and on the
// busiest route an express stopping only at the main station. People arriving by train get off in a crowd when one
// comes in; people leaving by train wait at the station until the next one takes them.
//
// init() finds the routes in the map's railway lines and works out the timetable (no 3D: the headless simulator
// runs it too); step(dt) runs the trains and swaps the passengers; build(scene) and draw() show them.

const Trains = {
  TURN: 0.5,               // radians: the sharpest bend from one piece of track to the next (a switch, never a reversal)
  STATION_REACH: { major: 160, minor: 70 },       // how far from a station's point its platforms can be
  // the trains themselves, as each country has them: its regional train and its express (vmax: m/s, how fast
  // they go in the town; top: km/h, what they are built for)
  TYPES: {
    panter: { name: 'Škoda Panter (ZSSK 661)', cars: ['panter', 'panterMid', 'panterMid', 'panter'], gap: 0.5, top: 160, vmax: 25, acc: 0.8, dec: 0.75, dwell: 50, dwellMain: 90, cap: 420,
      desc: 'Slovakia\'s regional electric unit, as it runs through Žilina and Košice.' },
    r350: { name: 'ZSSK 350 with coaches', cars: ['r350', 'zssk', 'zssk', 'zssk', 'zssk', 'zssk', 'zssk'], gap: 0.7, top: 160, vmax: 30, acc: 0.45, dec: 0.6, dwell: 120, dwellMain: 150, cap: 600,
      desc: 'The Slovak express: a class 350 locomotive, the Gorila, and its coaches.' },
    flirt: { name: 'Stadler FLIRT (SBB RABe 523)', cars: ['flirt', 'flirtMid', 'flirtMid', 'flirt'], gap: 0.3, top: 160, vmax: 25, acc: 0.8, dec: 0.75, dwell: 50, dwellMain: 90, cap: 420,
      desc: 'The Swiss regional unit of the S-Bahn and the RER Vaud, its cars sharing the bogies between them.' },
    re460: { name: 'SBB Re 460 with coaches', cars: ['re460', 'ew4', 'ew4', 'ew4', 'ew4', 'ew4', 'ew4'], gap: 0.7, top: 200, vmax: 30, acc: 0.45, dec: 0.6, dwell: 120, dwellMain: 150, cap: 600,
      desc: 'The Swiss InterCity: a red Re 460 locomotive and Einheitswagen IV coaches.' },
  },
  typeOf(s) { const swiss = ['bern', 'lausanne'].includes(this.map.base || this.map.key); return this.TYPES[s.type === 'express' ? (swiss ? 're460' : 'r350') : swiss ? 'flirt' : 'panter']; },
  // The cars, measured on photos and to their makers' dimensions, metres from the car's middle and above the rails; the
  // front towards +x. L, W, foot, nose, lv, bands, face, lamps as the trams have them (Render.TRAM_LOOKS); cab: a cab at
  // the front only (1) or at both ends (2); row: windows [from, to, how many, bottom, top] (frame: the colour round them); doors: [where, half its
  // width], door: [bottom, top, colour]; lay: more laid along both sides [from, to, bottom, top, colour, out, round];
  // bogies (one at a joint is shared by the two cars); pan: where the pantograph stands; gear: boxes on the roof
  CARS: {
    panter: {
      L: 26.2, W: 2.82, foot: 0.5, cab: 1, nose: [[2.4, 1], [1.3, 0.94], [0.6, 0.83], [0.25, 0.7], [0.08, 0.5], [0, 0]],
      lv: [[0.5, 0.06, 0.2], [0.95, 0, 0], [1.6, 0, 0.08], [2.1, 0, 0.24], [3.3, 0.02, 0.78], [3.8, 0.07, 1.1], [4.08, 0.22, 1.5], [4.2, 0.55, 2.2]],
      bands: [[0.95, 'I'], [1.32, 'W'], [2.02, 'Z'], [3.35, 'W'], [3.62, 'Z'], [3.92, 'W'], [4.2, 'I']],
      face: [[-4.7, 4.7, 0.96, 3.9, 'W', 0.006], [-0.8, 0.8, 1.0, 4.05, 'Z', 0.012], [-0.78, 0.78, 2.05, 3.5, 'K', 0.018, 0.1], [-0.7, 0.7, 2.12, 3.2, 'G', 0.024, 0.08], [-0.4, 0.4, 3.26, 3.42, 'A', 0.026], [-0.5, 0.5, 3.62, 3.92, 'K', 0.018, 0.06],
        [1.0, 1.55, 1.42, [1.8, 2.0], 'K', 0.014, 0.04], [3.1, 4.8, 1.32, 2.02, 'Z', 0.012], [3.1, 4.8, [1.32, 3.1], [2.02, 3.62], 'Z', 0.012], [2.5, 3.75, [2.5, 2.9], [3.3, 3.4], 'K', 0.016, 0.05], [-1.6, 1.6, 0.52, 0.72, 'Q', 0.03]],
      lamps: [[1.26, 1.62, 0.1, 'L'], [0, 3.77, 0.09, 'L']],
      row: [[3.2, -1.95, 4, 1.62, 2.72], [-3.5, -12.8, 5, 2.1, 3.2]], lay: [[7.2, 8.3, 1.75, 3.1, 'K', 0.014, 0.12], [5.6, 6.7, 1.62, 2.72, 'G', 0.014, 0.1]],
      doors: [[4.25, 0.72], [-2.6, 0.48]], door: [0.72, 2.95, 'Z'], bogies: [8.9, -9.2], gear: [[1.5, 5, 1.7, 0.3], [-7.6, 6, 1.7, 0.34]],
    },
    panterMid: {
      L: 26.2, W: 2.82, foot: 0.5, lv: 'panter', bands: 'panter', row: [[3.3, -3.3, 5, 1.62, 2.72], [12.8, 5.1, 4, 2.1, 3.2], [-5.1, -12.8, 4, 2.1, 3.2]],
      doors: [[4.2, 0.72], [-4.2, 0.72]], door: [0.72, 2.95, 'Z'], bogies: [9.2, -9.2], pan: 6.5, gear: [[0.5, 6, 1.7, 0.3], [-7.6, 6, 1.7, 0.34]],
    },
    flirt: {
      L: 20.4, W: 2.88, foot: 0.42, cab: 1, nose: [[2.3, 1], [1.2, 0.95], [0.6, 0.86], [0.25, 0.71], [0.07, 0.45], [0, 0]],
      lv: [[0.42, 0.08, 0.35], [0.95, 0, 0], [1.45, 0, 0.06], [1.9, 0, 0.3], [3.1, 0.01, 1.15], [3.7, 0.06, 1.65], [4.02, 0.2, 2.1], [4.15, 0.5, 2.8]],
      bands: [[1.0, 'B'], [3.62, 'W'], [4.02, 'I'], [4.15, 'I']],
      face: [[-4.2, 4.2, 1.0, 3.62, 'W', 0.006], [-1.25, 1.25, 1.5, 4.0, 'X', 0.012, 0.25], [-1.08, 1.08, 2.02, 3.95, 'K', 0.018, 0.2], [-0.98, 0.98, 2.08, 3.2, 'G', 0.024, 0.14], [-0.6, 0.6, 3.36, 3.6, 'A', 0.026],
        [1.0, 1.75, [1.6, 1.72], [1.78, 1.92], 'K', 0.02, 0.05], [2.5, 4.05, [2.3, 1.95], [2.7, 3.15], 'K', 0.014, 0.16], [-1.9, 1.9, 0.98, 1.4, 'I', 0.03]],
      lamps: [[1.2, 1.72, 0.08, 'L'], [0, 3.8, 0.07, 'L']],
      row: [[4.8, 3.0, 1, 1.72, 2.95], [0.6, -2.4, 2, 1.72, 2.95], [-4.6, -9.9, 3, 1.72, 2.95]], doors: [[1.7, 0.68], [-3.5, 0.68]], door: [0.62, 2.98, 'X'], bogies: [6.7, -10.35], pan: -6.5, gear: [[-1.5, 6, 1.7, 0.26]],
    },
    flirtMid: {
      L: 16.3, W: 2.88, foot: 0.42, lv: 'flirt', bands: 'flirt', row: [[7.9, 4.9, 2, 1.72, 2.95], [2.9, -2.9, 4, 1.72, 2.95], [-4.9, -7.9, 2, 1.72, 2.95]],
      doors: [[3.9, 0.68], [-3.9, 0.68]], door: [0.62, 2.98, 'X'], bogies: [8.3], rest: [8.3, -8.3], gear: [[3.5, 4.5, 1.7, 0.26], [-3.5, 4.5, 1.7, 0.26]],
    },
    re460: {
      L: 18.5, W: 2.96, foot: 0.75, cab: 2, nose: [[1.7, 1], [0.8, 0.95], [0.35, 0.86], [0.12, 0.72], [0.02, 0.48], [0, 0]],
      lv: [[0.75, 0.06, 0.12], [1.1, 0, 0], [1.6, 0, 0.05], [2.2, 0, 0.35], [3.3, 0.04, 1.1], [3.5, 0.1, 1.3], [4.1, 0.55, 2.3], [4.22, 0.8, 2.7]],
      bands: [[1.4, 'D'], [3.35, 'X'], [4.22, 'B']],
      face: [[-1.22, 1.22, 2.28, 3.32, 'K', 0.012, 0.14], [-1.14, 1.14, 2.34, 3.26, 'G', 0.018, 0.1], [0.7, 1.2, 1.62, 1.78, 'L', 0.02], [-0.18, 0.18, 3.6, 3.74, 'L', 0.02], [2.35, 3.5, 2.35, 3.2, 'K', 0.012, 0.08], [2.75, 3.4, 2.42, 3.12, 'G', 0.018, 0.05]],
      lamps: [], lay: [1.72, 1.94, 2.16, 2.38, 2.6, 2.82, 3.04].map((y) => [-6.3, 6.3, y, y + 0.03, 'D', 0.01]).concat([[4.0, 4.3, 2.0, 2.9, 'W', 0.018], [3.7, 4.6, 2.3, 2.6, 'W', 0.018]]),
      bogies: [5.5, -5.5], buffers: true, pan: -4.6, gear: [[0, 5, 1.5, 0.12]],
    },
    ew4: {
      L: 26.4, W: 2.84, foot: 0.85, lv: [[0.85, 0.05, 0], [1.2, 0, 0], [3.1, 0, 0], [3.55, 0.08, 0], [3.9, 0.4, 0], [4.05, 0.85, 0]], bands: [[2.0, 'W'], [3.02, 'N'], [3.3, 'W'], [4.05, 'B']],
      row: [[11.0, -11.0, 11, 2.06, 2.96]], doors: [[12.2, 0.42], [-12.2, 0.42]], door: [1.15, 3.1, 'X'], bogies: [9.5, -9.5],
    },
    r350: {
      L: 16.24, W: 2.94, foot: 0.85, cab: 2, nose: [[0.7, 1], [0.25, 0.93], [0.08, 0.84], [0.02, 0.6], [0, 0]],
      lv: [[0.85, 0.04, 0.1], [1.2, 0, 0], [2.1, 0, 0], [3.35, 0.02, 0.42], [3.6, 0.1, 0.55], [3.95, 0.5, 1.1]],
      bands: [[1.3, 'I'], [1.95, 'W'], [3.4, 'Z'], [3.95, 'I']],
      face: [[-2.6, 2.6, 1.3, 3.4, 'W', 0.006], [-1.9, 1.9, 1.3, 1.78, 'Z', 0.012], [-1.9, 1.9, 2.34, 3.4, 'I', 0.012], [0.06, 1.2, 2.44, 3.28, 'K', 0.018, 0.08], [0.11, 1.14, 2.5, 3.22, 'G', 0.024, 0.05]],
      lamps: [[0.76, 1.56, 0.11, 'L'], [1.04, 1.56, 0.11, 'L'], [0, 3.55, 0.12, 'L']],
      lay: [1, -1].flatMap((e) => [[4.9, 7.5, 1.3, 3.4, 'W', 0.008], [5.5, 6.2, 1.35, 3.25, 'I', 0.012, 0.04], [5.58, 6.12, 2.35, 3.15, 'G', 0.018, 0.05], ...[2.02, 2.47, 2.92].flatMap((y) => [[2.5, 3.5, y, y + 0.38, 'V', 0.012], [3.6, 4.6, y, y + 0.38, 'V', 0.012]])].map(([a, b, ...q]) => (e > 0 ? [a, b, ...q] : [-b, -a, ...q])))
        .concat([[-1.5, 1.5, 2.75, 3.3, 'V', 0.012]]),
      bogies: [4.15, -4.15], buffers: true, pan: 4.2, gear: [[0, 4, 1.4, 0.2]],
    },
    zssk: {
      L: 26.4, W: 2.84, foot: 0.85, lv: 'ew4', bands: [[1.15, 'I'], [2.02, 'W'], [3.28, 'Z'], [4.05, 'I']], frame: 'W',
      row: [[11.0, -11.0, 11, 2.02, 2.95]], doors: [[12.2, 0.42], [-12.2, 0.42]], door: [1.15, 3.1, 'Z'], bogies: [9.5, -9.5],
    },
  },

  services: [], trains: [], served: null,

  // ---------- the railway as a graph ----------
  init(map) {
    this.map = map;
    this.services = []; this.trains = []; this.mesh = null; this._bi = null;
    const st = City.stations || [];
    this.served = st.map(() => false);
    this.bank = st.map(() => 0);          // people on their way in, who will get off the next train here
    this.out = st.map(() => []);          // people on their way out: when each gets to the station
    this.boarded = st.map(() => 0); this.alighted = st.map(() => 0);
    if (!map.rails || !map.rails.length || !st.length) return;
    const t0 = Date.now();
    const G = this.graph(map.rails);
    const exits = this.exits(G);
    this.routes(G, exits);
    this.timetable();
    this.reset();
    this.stats = { ms: Date.now() - t0, vertices: G.X.length, exits: exits.length };
  },

  graph(rails) {
    const X = [], Z = [], key = new Map(), adj = [];
    const EA = [], EB = [], EL = [], EF = [];          // edges: ends, length, flags (1 siding, 2 tunnel, 4 bridge)
    const vid = (x10, z10) => {
      const k = (x10 + 2e6) * 5e6 + (z10 + 2e6);
      let v = key.get(k);
      if (v === undefined) { v = X.length; key.set(k, v); X.push(x10 / 10); Z.push(z10 / 10); adj.push([]); }
      return v;
    };
    const edge = (a, b, fl) => {
      if (a === b) return;
      for (const e of adj[a]) if (EA[e] + EB[e] - a === b) return;          // (already joined)
      const e = EA.length;
      EA.push(a); EB.push(b); EL.push(Math.hypot(X[b] - X[a], Z[b] - Z[a])); EF.push(fl);
      adj[a].push(e); adj[b].push(e);
    };
    for (const [fl, f] of rails) {
      let p = vid(f[0], f[1]);
      for (let i = 2; i < f.length; i += 2) { const q = vid(f[i], f[i + 1]); edge(p, q, fl & 7); p = q; }
    }
    // a branch that stops just short of the track it joins (the junction's point was simplified away): joined to
    // it there, the track split at that spot
    const CELL = 25, grid = new Map(), gk = (x, z) => Math.floor(x / CELL) * 100000 + Math.floor(z / CELL);
    const addSeg = (e) => {
      const x0 = Math.min(X[EA[e]], X[EB[e]]), x1 = Math.max(X[EA[e]], X[EB[e]]), z0 = Math.min(Z[EA[e]], Z[EB[e]]), z1 = Math.max(Z[EA[e]], Z[EB[e]]);
      for (let gx = Math.floor(x0 / CELL); gx <= Math.floor(x1 / CELL); gx++) for (let gz = Math.floor(z0 / CELL); gz <= Math.floor(z1 / CELL); gz++) {
        const k = gx * 100000 + gz; let l = grid.get(k); if (!l) grid.set(k, l = []); l.push(e);
      }
    };
    for (let e = 0; e < EA.length; e++) addSeg(e);
    const dead = new Set();
    let joined = 0;
    for (let v = 0; v < X.length; v++) {
      if (adj[v].length !== 1 || Math.min(X[v], Z[v], Terrain.W - X[v], Terrain.D - Z[v]) < 40) continue;   // (not where it leaves the map)
      const own = adj[v][0], ox = X[v] - X[EA[own] + EB[own] - v], oz = Z[v] - Z[EA[own] + EB[own] - v], ol = Math.hypot(ox, oz) || 1;
      let best = null;
      for (const e of grid.get(gk(X[v], Z[v])) || []) {
        if (dead.has(e) || e === own || EA[e] === v || EB[e] === v) continue;
        const a = EA[e], b = EB[e], ex = X[b] - X[a], ez = Z[b] - Z[a], L2 = ex * ex + ez * ez || 1e-9;
        const t = clamp(((X[v] - X[a]) * ex + (Z[v] - Z[a]) * ez) / L2, 0, 1), px = X[a] + ex * t, pz = Z[a] + ez * t;
        const d = Math.hypot(px - X[v], pz - Z[v]);
        // (only a track it meets at a switch's shallow angle, not one it merely ends beside)
        const cos = (ox * ex + oz * ez) / ol / Math.sqrt(L2);
        if (d < 3 && Math.abs(cos) > 0.82 && (!best || d < best.d)) {
          // it joins a little way on in the direction it was heading, as a switch would (not straight across)
          const L = Math.sqrt(L2), tt = clamp(t + Math.sign(cos) * Math.max(6, d * 4) / L, 0, 1);
          best = { e, t: tt, d, px: X[a] + ex * tt, pz: Z[a] + ez * tt };
        }
      }
      if (!best) continue;
      const { e, t } = best, a = EA[e], b = EB[e];
      let m;
      if (t * EL[e] < 1) m = a; else if ((1 - t) * EL[e] < 1) m = b;
      else {
        m = X.length; X.push(best.px); Z.push(best.pz); adj.push([]);
        dead.add(e); adj[a].splice(adj[a].indexOf(e), 1); adj[b].splice(adj[b].indexOf(e), 1);
        const e1 = EA.length; edge(a, m, EF[e]); edge(m, b, EF[e]);
        addSeg(e1); addSeg(e1 + 1);
      }
      edge(v, m, EF[own]); joined++;
    }
    return { X, Z, adj, EA, EB, EL, EF, joined };
  },

  // where a line leaves the map (or ends at its edge): the places trains come in from and go out to, in groups
  // (the tracks of one line side by side). A point at the edge the track doesn't run on through: an end, or where
  // the two tracks of a line meet just beyond the edge (where the data stops). A siding counts only if it really
  // leaves the map (where a line's last stretch to the edge is tagged as yard track).
  exits(G) {
    const { X, Z, adj, EA, EB, EF } = G, W = Terrain.W, D = Terrain.D, out = [], ct = Math.cos(this.TURN);
    for (let v = 0; v < X.length; v++) {
      const x = X[v], z = Z[v], edge = Math.min(x, z, W - x, D - z);
      if (edge > 40) continue;
      const E = adj[v];
      if (!E.some((e) => !(EF[e] & 1)) && edge > -20) continue;
      const dir = (e) => { const w = EA[e] + EB[e] - v, dx = X[w] - x, dz = Z[w] - z, l = Math.hypot(dx, dz) || 1; return [dx / l, dz / l]; };
      let through = false;
      for (let i = 0; i < E.length && !through; i++) for (let j = i + 1; j < E.length; j++) {
        const a = dir(E[i]), b = dir(E[j]);
        if (-(a[0] * b[0] + a[1] * b[1]) >= ct) { through = true; break; }
      }
      if (!through) out.push(v);
    }
    const group = out.map((_, i) => i);
    const root = (i) => (group[i] === i ? i : (group[i] = root(group[i])));
    for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) {
      if (Math.hypot(G.X[out[i]] - G.X[out[j]], G.Z[out[i]] - G.Z[out[j]]) < 250) group[root(i)] = root(j);
    }
    const by = new Map();
    out.forEach((v, i) => { const r = root(i); if (!by.has(r)) by.set(r, []); by.get(r).push(v); });
    return [...by.values()];
  },

  // the cheapest way along the track from any of the vertices `from` to any of `to`, never bending more than TURN
  // from one piece to the next. Over directed edges (2e: a→b, 2e+1: b→a); `avoid`: edges to stay off if there's
  // another track (the other direction's)
  path(G, from, to, avoid = null) {
    const T = this.tree(G, from, avoid, new Set(to));
    return T.end < 0 ? null : this.trace(G, T, T.end);
  },
  // the search itself: from `from` until it gets to one of `goal` (or everywhere it can, without a goal)
  tree(G, from, avoid = null, goal = null) {
    const { X, Z, adj, EA, EB, EL, EF } = G, nD = EA.length * 2, ct = Math.cos(this.TURN);
    const dist = new Float64Array(nD).fill(Infinity), prev = new Int32Array(nD).fill(-1);
    const head = (d) => (d & 1 ? EA[d >> 1] : EB[d >> 1]), tail = (d) => (d & 1 ? EB[d >> 1] : EA[d >> 1]);
    const cost = (e) => EL[e] * (EF[e] & 1 ? 3 : 1) * (avoid && avoid.has(e) ? 2.5 : 1);
    const H = [], push = (c, d) => { H.push([c, d]); let i = H.length - 1; while (i) { const p = (i - 1) >> 1; if (H[p][0] <= H[i][0]) break; [H[p], H[i]] = [H[i], H[p]]; i = p; } };
    const pop = () => { const top = H[0], last = H.pop(); if (H.length) { H[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < H.length && H[l][0] < H[m][0]) m = l; if (r < H.length && H[r][0] < H[m][0]) m = r; if (m === i) break; [H[m], H[i]] = [H[i], H[m]]; i = m; } } return top; };
    for (const v of from) for (const e of adj[v]) { const d = 2 * e + (EA[e] === v ? 0 : 1); dist[d] = cost(e); push(dist[d], d); }
    let end = -1;
    while (H.length) {
      const [c, d] = pop();
      if (c > dist[d]) continue;
      const v = head(d);
      if (goal && goal.has(v)) { end = d; break; }
      const u = tail(d), ux = X[v] - X[u], uz = Z[v] - Z[u], ul = Math.hypot(ux, uz) || 1;
      for (const e of adj[v]) {
        if (e === d >> 1) continue;
        const n = 2 * e + (EA[e] === v ? 0 : 1), w = head(n), wx = X[w] - X[v], wz = Z[w] - Z[v], wl = Math.hypot(wx, wz) || 1;
        if ((ux * wx + uz * wz) / ul / wl < ct) continue;
        const nc = c + cost(e);
        if (nc < dist[n]) { dist[n] = nc; prev[n] = d; push(nc, n); }
      }
    }
    return { dist, prev, end, head, tail };
  },
  // the way a search found to the directed edge `end`, as vertices and edges
  trace(G, T, end) {
    const vs = [T.head(end)], es = [];
    for (let d = end; d >= 0; d = T.prev[d]) { vs.push(T.tail(d)); es.push(d >> 1); }
    vs.reverse(); es.reverse();
    return { vs, es, cost: T.dist[end] };
  },
  // from a whole search, the cheapest way in to any of the vertices `to`
  reach(G, T, to) {
    let best = -1;
    for (const v of to) for (const e of G.adj[v]) {
      const d = 2 * e + (G.EB[e] === v ? 0 : 1);
      if (T.dist[d] < Infinity && (best < 0 || T.dist[d] < T.dist[best])) best = d;
    }
    return best < 0 ? null : this.trace(G, T, best);
  },

  // ---------- routes ----------
  routes(G, exits) {
    const st = City.stations, cand = [];
    for (let i = 0; i < exits.length; i++) {
      const T = this.tree(G, exits[i]);
      for (let j = i + 1; j < exits.length; j++) {
      const p = this.reach(G, T, exits[j]);
      if (!p) continue;
      const geo = this.geometry(G, p);
      if (!geo || geo.L < 800) continue;
      const stops = this.stopsOn(geo);
      if (!stops.length) continue;
      const score = stops.reduce((a, s) => a + (st[s.k].major ? 1 : 0.35), 0);
      cand.push({ i, j, p, geo, stops, score });
      }
    }
    // the routes: each time the one that serves the most stations not served yet, using each way in at most twice
    const use = exits.map(() => 0), got = new Set(), chosen = [];
    while (chosen.length < 5) {
      let best = null, bv = 0;
      for (const c of cand) {
        if (chosen.includes(c) || use[c.i] >= 2 || use[c.j] >= 2) continue;
        // (not another way between the same places: a second track through the same yard)
        if (chosen.some((o) => this.same(o, c))) continue;
        const fresh = c.stops.filter((s) => !got.has(s.k)).reduce((a, s) => a + (st[s.k].major ? 1 : 0.35), 0);
        const ways = (use[c.i] === 0) + (use[c.j] === 0);
        const v = fresh + ways * 0.6 + c.score * 0.05;
        if ((fresh > 0 || ways) && v > bv) { bv = v; best = c; }
      }
      if (!best) break;
      chosen.push(best); use[best.i]++; use[best.j]++;
      for (const s of best.stops) got.add(s.k);
    }
    // the main station: of the major ones at least half the routes call at, the one with the most jobs and shops
    // within a walk of it (in the middle of town; not a junction out in the yards, nor a stop by one big works)
    const calls = st.map(() => 0);
    for (const c of chosen) for (const s of c.stops) calls[s.k] += st[s.k].major ? 1 : 0;
    const WALK = 1000, busy = st.map((s) => {
      let v = 0;
      for (const z of City.zones || []) { const d = Math.hypot(z.x - s.x, z.z - s.z); if (d < WALK) v += (z.jobs + z.shop) * (1 - d / WALK); }
      return v;
    });
    const top = Math.max(...calls);
    let main = -1, mv = -1;
    st.forEach((s, k) => { if (top && calls[k] * 2 >= top && busy[k] > mv) { mv = busy[k]; main = k; } });
    if (main < 0) { main = st.findIndex((s) => s.major); if (main < 0) main = 0; }
    this.main = main;
    chosen.forEach((c, n) => {
      // the way back, on the other track where there is one
      const back = this.path(G, exits[c.j], exits[c.i], new Set(c.p.es));
      const geoB = back && this.geometry(G, back);
      const dirs = [c.geo, geoB || this.reversed(c.geo)].map((geo) => ({ geo, stops: this.stopsOn(geo) }));
      const ends = [this.compass(c.geo.P[0]), this.compass(c.geo.P[c.geo.P.length - 1])];
      this.services.push({ id: n, type: 'regional', name: this.routeName(dirs, ends), dirs, ends });
    });
    // a line no through route uses: its trains come in to the main station and go back (as where a branch line
    // ends at a junction station, or the only way on means reversing)
    const ms = st[main], near = [];
    for (let v = 0; v < G.X.length; v++) if (Math.hypot(G.X[v] - ms.x, G.Z[v] - ms.z) < 60) near.push(v);
    exits.forEach((g, i) => {
      if (use[i] || !near.length || this.services.length >= 7) return;
      const p = this.path(G, g, near);
      const geo = p && this.geometry(G, p);
      if (!geo || geo.L < 800) return;
      const stops = this.stopsOn(geo).filter((x) => x.k !== main);
      stops.push({ k: main, s: geo.L, term: true });
      if (this.services.some((o) => o.turn && this.same({ stops: o.dirs[0].stops, geo: o.dirs[0].geo }, { stops, geo }))) return;
      const back = this.reversed(geo);
      this.services.push({ id: this.services.length, type: 'regional', turn: true, name: `${st[main].name} – ${this.compass(geo.P[0])}`,
        ends: [this.compass(geo.P[0]), st[main].name], dirs: [{ geo, stops }, { geo: back, stops: this.stopsOn(back).filter((x) => x.k !== main) }] });
    });
    // an express on the main line through the main station (stopping only there): of the through routes, the one on
    // double track (not a single-track branch) whose track bends least (laid for speed, not wound round the hills)
    const bends = (geo) => {
      let tot = 0, h0 = null;
      const A = {}, B = {};
      for (let x = 0; x + 50 <= geo.L; x += 50) {
        this.at(geo, x, A); this.at(geo, x + 50, B);
        const h = Math.atan2(B.z - A.z, B.x - A.x);
        if (h0 !== null) { let d = Math.abs(h - h0); if (d > Math.PI) d = 2 * Math.PI - d; tot += d; }
        h0 = h;
      }
      return tot * 180 / Math.PI / geo.L * 1000;            // degrees a kilometre
    };
    // (the share of the way the other direction's track is a separate one)
    const twin = (a, b) => {
      if (!b) return 0;
      // (b's points every 5 m or less: a point of a's on the same track is within 2.5 m of one of them)
      const C = 5, grid = new Map();
      for (const q of b.P) { const k = Math.floor(q.x / C) * 100000 + Math.floor(q.z / C); let l = grid.get(k); if (!l) grid.set(k, l = []); l.push(q); }
      let n = 0, m = 0;
      for (let i = 0; i < a.P.length; i += 4, m++) {
        const p = a.P[i], gx = Math.floor(p.x / C), gz = Math.floor(p.z / C);
        let hit = false;
        for (let dx = -1; dx <= 1 && !hit; dx++) for (let dz = -1; dz <= 1 && !hit; dz++) {
          for (const q of grid.get((gx + dx) * 100000 + gz + dz) || []) if (Math.hypot(q.x - p.x, q.z - p.z) < 2.6) { hit = true; break; }
        }
        if (!hit) n++;
      }
      return n / m;
    };
    const ex = cand.filter((c) => c.stops.some((x) => x.k === main))
      .map((c) => ({ c, v: c.geo.L / (bends(c.geo) + 5) ** 2 })).sort((a, b) => b.v - a.v).slice(0, 4)
      .map(({ c, v }) => {
        const back = this.path(G, exits[c.j], exits[c.i], new Set(c.p.es)), geoB = back && this.geometry(G, back);
        return { c, geoB, v: v * (0.1 + twin(c.geo, geoB)) };
      }).sort((a, b) => b.v - a.v)[0];
    if (ex) {
      const { c, geoB } = ex, ends = [this.compass(c.geo.P[0]), this.compass(c.geo.P[c.geo.P.length - 1])];
      const dirs = [c.geo, geoB || this.reversed(c.geo)].map((geo) => ({ geo, stops: this.stopsOn(geo) }));
      this.services.push({ id: this.services.length, type: 'express', name: this.routeName(dirs, ends), ends,
        dirs: dirs.map((d) => ({ geo: d.geo, stops: d.stops.filter((x) => x.k === main) })) });
    }
    for (const s of this.services) for (const d of s.dirs) for (const x of d.stops) this.served[x.k] = true;
  },

  // a path as a line to run along: a point every 5 m or less, with its height (a bridge's deck, or the ground),
  // only the part on the map
  geometry(G, p) {
    const { X, Z, EF } = G, P = [];
    const bridgeY = this.bridgeIndex();
    for (let i = 0; i < p.vs.length - 1; i++) {
      const a = p.vs[i], b = p.vs[i + 1], fl = EF[p.es[i]], n = Math.max(1, Math.ceil(Math.hypot(X[b] - X[a], Z[b] - Z[a]) / 5));
      for (let k = i ? 1 : 0; k <= n; k++) {
        const x = lerp(X[a], X[b], k / n), z = lerp(Z[a], Z[b], k / n);
        P.push({ x, z, br: !!(fl & 4), tun: !!(fl & 2) && k > 0 && k < n });
      }
    }
    let i0 = 0, i1 = P.length - 1;
    while (i0 < P.length && !Terrain.inside(P[i0].x, P[i0].z)) i0++;
    while (i1 > i0 && !Terrain.inside(P[i1].x, P[i1].z)) i1--;
    const Q = P.slice(i0, i1 + 1);
    if (Q.length < 2) return null;
    const S = [0];
    for (let i = 1; i < Q.length; i++) S.push(S[i - 1] + Math.hypot(Q[i].x - Q[i - 1].x, Q[i].z - Q[i - 1].z));
    for (const q of Q) {
      const g = Terrain.height(clamp(q.x, 0, Terrain.W), clamp(q.z, 0, Terrain.D)), b = q.br ? bridgeY(q.x, q.z) : null;
      q.y = b !== null ? b + 0.55 : g + 0.47;            // (the top of the rails)
    }
    // through a tunnel the track runs straight from one portal's height to the other's (under the hill)
    for (let i = 0; i < Q.length; i++) {
      if (!Q[i].tun) continue;
      let j = i; while (j < Q.length - 1 && Q[j + 1].tun) j++;
      const a = i > 0 ? Q[i - 1] : null, b = j < Q.length - 1 ? Q[j + 1] : null;
      for (let k = i; k <= j; k++) {
        const t = a && b ? (S[k] - S[i - 1]) / ((S[j + 1] - S[i - 1]) || 1) : 0;
        Q[k].y = a && b ? lerp(a.y, b.y, t) : (a || b).y - 12;
        Q[k].under = true;
      }
      i = j;
    }
    return { P: Q, S, L: S[S.length - 1] };
  },
  reversed(geo) {
    const P = geo.P.slice().reverse(), S = P.map((_, i) => geo.L - geo.S[geo.S.length - 1 - i]);
    return { P, S, L: geo.L };
  },
  // two routes the same but for the tracks they take: calling at the same stations, from and to the same places
  same(a, b) {
    if (a.stops.length !== b.stops.length || !a.stops.every((x) => b.stops.some((y) => y.k === x.k))) return false;
    const P = a.geo.P, Q = b.geo.P, near = (p, q) => Math.hypot(p.x - q.x, p.z - q.z) < 2000;
    const [a0, a1, b0, b1] = [P[0], P[P.length - 1], Q[0], Q[Q.length - 1]];
    return (near(a0, b0) && near(a1, b1)) || (near(a0, b1) && near(a1, b0));
  },
  // the deck's height at (x, z), if a railway bridge's deck is there
  bridgeIndex() {
    if (this._bi) return this._bi;
    const C = 8, grid = new Map();
    for (const t of City.railBridges || []) for (const p of t.pts) {
      const k = Math.floor(p.x / C) * 100000 + Math.floor(p.z / C);
      let l = grid.get(k); if (!l) grid.set(k, l = []); l.push(p);
    }
    return (this._bi = (x, z) => {
      let best = null, bd = 4;
      for (let gx = Math.floor(x / C) - 1; gx <= Math.floor(x / C) + 1; gx++) for (let gz = Math.floor(z / C) - 1; gz <= Math.floor(z / C) + 1; gz++) {
        for (const p of grid.get(gx * 100000 + gz) || []) { const d = Math.hypot(p.x - x, p.z - z); if (d < bd) { bd = d; best = p.y; } }
      }
      return best;
    });
  },
  // the stations a line passes: where along it each one's platforms are (the point nearest the station)
  stopsOn(geo) {
    const out = [];
    City.stations.forEach((s, k) => {
      const R = s.major ? this.STATION_REACH.major : this.STATION_REACH.minor;
      let best = null, bd = R;
      for (let i = 0; i < geo.P.length; i++) { const d = Math.hypot(geo.P[i].x - s.x, geo.P[i].z - s.z); if (d < bd) { bd = d; best = i; } }
      if (best !== null && geo.S[best] > 60 && geo.S[best] < geo.L - 60) out.push({ k, s: geo.S[best] });
    });
    return out.sort((a, b) => a.s - b.s);
  },
  compass(p) {
    const dx = p.x - Terrain.W / 2, dz = p.z - Terrain.D / 2, a = Math.atan2(dx, -dz) * 180 / Math.PI;
    return ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round(((a + 360) % 360) / 45) % 8];
  },
  routeName(dirs, ends) {
    const st = City.stations, names = dirs[0].stops.map((x) => st[x.k].name);
    return names.length > 1 ? `${names[0]} – ${names[names.length - 1]}` : `${ends[0]} – ${ends[1]} via ${names[0]}`;
  },

  // ---------- the timetable ----------
  // every service each way: when it sets off from the edge of the map, and (from one practice run) when it's at
  // each station and how long it is on the map
  timetable() {
    const PEAK = [[6 * 3600, 9 * 3600], [15.5 * 3600, 18.75 * 3600]];
    const peak = (t) => PEAK.some(([a, b]) => t >= a && t < b);
    this.deps = [];
    for (const s of this.services) {
      const T = this.typeOf(s);
      s.dirs.forEach((d, dir) => {
        if (s.turn && dir) return;          // (a train that turns back runs both ways in one go)
        // a practice run: the times at each stop
        const tr = this.newTrain(s, dir, 0);
        tr.log = [[], []];
        let t = 0;
        while (!tr.done && t < 4 * 3600) this.move(tr, 1, true, ++t);
        d.times = tr.log[dir]; d.run = t;
        if (s.turn) s.dirs[1].times = tr.log[1];
        const off = ((s.id * 17 + dir * 31) % 30) * 60;
        let t0 = (s.type === 'express' ? 6 * 3600 : 5 * 3600) + off;
        const last = s.type === 'express' ? 22 * 3600 : 23 * 3600;
        while (t0 <= last) {
          this.deps.push({ t: t0, s, dir });
          t0 += s.type === 'express' ? 3600 : peak(t0) ? 1800 : 3600;
        }
        void T;
      });
    }
    this.deps.sort((a, b) => a.t - b.t);
    // the day's arrivals at each station, for the boards
    this.board = City.stations.map(() => []);
    for (const dp of this.deps) {
      for (const dir of dp.s.turn ? [0, 1] : [dp.dir]) {
        const d = dp.s.dirs[dir];
        d.stops.forEach((x, i) => { if (d.times[i] !== undefined) this.board[x.k].push({ t: dp.t + d.times[i], s: dp.s, dir }); });
      }
    }
    for (const b of this.board) b.sort((a, c) => a.t - c.t);
  },

  // a new day (or a game loaded part way through one)
  reset() {
    this.trains = []; this.ptr = 0;
    this.bank = this.bank.map(() => 0); this.out = this.out.map(() => []);
    this.boarded = this.boarded.map(() => 0); this.alighted = this.alighted.map(() => 0);
    this.lastT = null;
  },

  newTrain(s, dir, t) {
    const T = this.typeOf(s), cars = T.cars.map((c) => ({ kind: c, len: this.CARS[c].L }));
    const len = cars.reduce((a, c) => a + c.len, 0) + T.gap * (cars.length - 1);
    return { s, dir, d: s.dirs[dir], T, cars, len, pos: 0, v: T.vmax * 0.8, next: 0, state: 'run', dwell: 0, t0: t, load: 0, on: 0, off: 0, done: false };
  },

  // ---------- running ----------
  step(dt, now) {
    if (!this.services.length) return;
    if (this.lastT === null || now < this.lastT - 1 || now > this.lastT + 60) this.catchUp(now);      // (a new day, a loaded game, a jump)
    this.lastT = now;
    while (this.ptr < this.deps.length && this.deps[this.ptr].t <= now) {
      const dp = this.deps[this.ptr++];
      this.trains.push(this.newTrain(dp.s, dp.dir, dp.t));
    }
    for (const tr of this.trains) this.move(tr, dt, false, now);
    if (this.trains.some((t) => t.done)) this.trains = this.trains.filter((t) => !t.done);
  },
  // the trains already out when the game starts (or is loaded) at `now`: where they'd be by now
  catchUp(now) {
    this.reset();
    while (this.ptr < this.deps.length && this.deps[this.ptr].t <= now) {
      const dp = this.deps[this.ptr++], d = dp.s.dirs[dp.dir];
      if (dp.t + d.run <= now) continue;
      const tr = this.newTrain(dp.s, dp.dir, dp.t);
      for (let t = dp.t; t < now && !tr.done; t++) this.move(tr, 1, true);
      if (!tr.done) this.trains.push(tr);
    }
  },

  // a train's front moves on along its line, slowing for its next stop; at a stop it waits, and people get off and on
  move(tr, dt, quiet, now) {
    const d = tr.d, T = tr.T, L = d.geo.L;
    if (tr.state === 'dwell') {
      tr.dwell -= dt;
      if (tr.dwell > 0) return;
      const here = d.stops[tr.next];
      if (!quiet) this.depart(tr, here.k, now);
      tr.state = 'run'; tr.next++;
      if (here.term) {
        // the end of the line: back the other way, the last car now the first (both ends are cabs)
        tr.dir = 1; tr.d = tr.s.dirs[1]; tr.pos = tr.len; tr.v = 0;
        tr.next = tr.d.stops.findIndex((x) => x.s + tr.len / 2 > tr.pos + 1);
        if (tr.next < 0) tr.next = tr.d.stops.length;
        return;
      }
    }
    const stop = d.stops[tr.next];
    // (it stops with its middle at the station, its front no further than the end of the line)
    const target = stop ? Math.min(L, stop.term ? L : stop.s + tr.len / 2) : L + tr.len + 10;
    const gap = target - tr.pos;
    const vStop = stop ? Math.sqrt(2 * T.dec * Math.max(0, gap - 0.5)) : Infinity;
    tr.v = Math.min(T.vmax, tr.v + T.acc * dt, vStop);
    tr.pos += Math.min(tr.v * dt, Math.max(gap, 0));
    if (stop && gap - tr.v * dt <= 0.6) {
      tr.pos = target; tr.v = 0; tr.state = 'dwell';
      tr.dwell = stop.term ? 300 : stop.k === this.main ? T.dwellMain : T.dwell;
      if (tr.log) tr.log[tr.dir][tr.next] = now;
      if (!quiet) this.arrive(tr, stop.k, now);
    }
    if (tr.pos - tr.len > L) tr.done = true;
  },

  arrive(tr, k, now) {
    // everyone who came for this station gets off (what built up since the last train in)
    const n = this.bank[k];
    this.bank[k] = 0; this.alighted[k] += n;
    tr.off = n; tr.on = 0; tr.at = k;
    tr.load = Math.max(0, tr.load - n);
    if (n && typeof Game !== 'undefined' && Game.trainArrival) Game.trainArrival(k, n, now);
    this.board_(tr, k, now);
  },
  depart(tr, k, now) { this.board_(tr, k, now); tr.at = null; },
  // everyone who's got to the station by now gets on
  board_(tr, k, now) {
    const q = this.out[k], keep = [];
    let on = 0;
    for (const t of q) { if (t <= now) on++; else keep.push(t); }
    if (!on) return;
    this.out[k] = keep; this.boarded[k] += on;
    tr.on += on; tr.load += on;
    if (typeof Game !== 'undefined' && Game.trainDeparture) Game.trainDeparture(k, on);
  },

  // ---------- the game's side ----------
  // someone arriving in town by train at station k: held until a train brings them (false: no train calls there)
  hold(k) { if (!this.served || !this.served[k]) return false; this.bank[k]++; return true; },
  // someone leaving town by train from station k, there at time t
  toStation(k, t) { if (this.served && this.served[k]) this.out[k].push(t); },
  // the next train in at station k after now
  nextAt(k, now) { const b = this.board && this.board[k]; if (!b) return null; for (const a of b) if (a.t > now) return a; return null; },
  inStation(k) { return this.trains.find((t) => t.state === 'dwell' && t.d.stops[t.next] && t.d.stops[t.next].k === k) || null; },
  waiting(k, now) { let n = 0; for (const t of this.out[k] || []) if (t <= now) n++; return n; },

  // ---------- 3D ----------
  build(scene) {
    if (!this.services.length) return;
    const max = 60 * 8;
    this.mesh = {};
    for (const kind of new Set(this.services.flatMap((v) => this.typeOf(v).cars))) {
      const im = new THREE.InstancedMesh(this.carGeo(kind), this.carMat(), max);
      im.count = 0; im.frustumCulled = false; im.name = 'trains-' + kind;
      scene.add(im); this.mesh[kind] = im;
    }
    this._m = new THREE.Matrix4();
  },
  // a car's shape, in its own colours
  carGeo(kind) {
    const cache = this._geo || (this._geo = {});
    if (cache[kind]) return cache[kind];
    const P0 = this.CARS[kind], P = { ...P0, lv: this.CARS[P0.lv] ? this.CARS[P0.lv].lv : P0.lv, bands: this.CARS[P0.bands] ? this.CARS[P0.bands].bands : P0.bands };
    const L = P.L, H = P.lv[P.lv.length - 1][0], FLAT = [[0, 1], [0, 0]], HEX = Render.TRAM_HEX;
    const { rest, box, side, lay2, discs } = Render.vbody(P, L, P.cab ? P.nose : FLAT, P.cab === 2 ? P.nose : FLAT, !!P.cab, P.cab === 2);
    for (const s of P.cab === 2 ? [1, -1] : P.cab ? [1] : []) { lay2(s, P.face); discs(s, P.lamps); }
    for (const z of [-1, 1]) {
      for (const a of P.lay || []) side(a[4], z, ...a.slice(0, 4), a[5], a[6]);
      for (const [a, b, n, lo, hi] of P.row || []) for (let k = 0; k < n; k++) { const w = (a - b) / n, x = b + w * k; if (P.frame) side(P.frame, z, x + w * 0.05, x + w * 0.95, lo - 0.05, hi + 0.05, 0.007, 0.12); side('G', z, x + w * 0.07, x + w * 0.93, lo, hi, 0.012, 0.1); }
      for (const [x, w] of P.doors || []) {
        const [lo, hi, c] = P.door;
        side(c, z, x - w, x + w, lo, hi, 0.02);
        for (const q of w > 0.6 ? [-1, 1] : [0]) { const m = x + q * w / 2, h = q ? w / 2 - 0.12 : w - 0.16; side('G', z, m - h, m + h, lo + 1.0, hi - 0.2, 0.028, 0.08); }
        if (w > 0.6) side('D', z, x - 0.012, x + 0.012, lo, hi, 0.028);
      }
    }
    // the bogies, and the gear hung between them
    for (const bx of P.bogies) {
      for (const z of [-1, 1]) box('D', 3.1, 0.24, 0.12, bx, 0.62, z * 1.02);
      box('D', 0.7, 0.3, 1.9, bx, 0.62, 0);
      for (const x of [-1.25, 1.25]) for (const z of [-1, 1]) rest.push(Render.vcolor(new THREE.CylinderGeometry(0.46, 0.46, 0.13, 16).rotateX(Math.PI / 2).translate(bx + x, 0.46, z * 0.75), 0x3a3a3a));
    }
    const a = P.bogies[0] - 2, b = (P.bogies[1] ?? -P.bogies[0]) + 2;
    box('D', a - b, 0.5, P.W - 0.5, (a + b) / 2, P.foot - 0.1, 0);
    if (P.buffers) for (const s of [-1, 1]) for (const z of [-0.88, 0.88]) { box('D', 0.5, 0.16, 0.16, s * (L / 2 + 0.05), 1.05, z); box('D', 0.06, 0.36, 0.5, s * (L / 2 + 0.3), 1.05, z); }
    // the bellows (or gangway) to the car behind
    if (P.cab !== 2) box('D', 0.8, H - 1.5, 1.7, -L / 2, H / 2 + 0.35, 0);
    for (const [x, sx, sz, h] of P.gear || []) {
      const q = (e) => [[x + sx / 2 - e, sz / 2 - e], [x + sx / 2 - e, e - sz / 2], [x - sx / 2 + e, e - sz / 2], [x - sx / 2 + e, sz / 2 - e]];
      Render.vloft(rest, q(0), H - 0.04, q(0.12), H + h, 0x7d8284);
    }
    if (P.pan !== undefined) Render.panto(rest, P.pan, H, 5.75, true);
    const g = cache[kind] = Render.vsmooth(Render.vmerge(rest));
    g.userData.shared = true;
    return g;
  },
  carMat() { return this._mat || (this._mat = new THREE.MeshLambertMaterial({ vertexColors: true })); },

  // where along a line the point s is (and its height)
  at(geo, s, out) {
    const S = geo.S, P = geo.P;
    let lo = 0, hi = S.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (S[m] <= s) lo = m; else hi = m; }
    const a = P[lo], b = P[hi], t = clamp((s - S[lo]) / ((S[hi] - S[lo]) || 1), 0, 1);
    out.x = lerp(a.x, b.x, t); out.y = lerp(a.y, b.y, t); out.z = lerp(a.z, b.z, t);
    out.under = !!(a.under && b.under);
    return out;
  },

  draw() {
    if (!this.mesh) return;
    const M = this.mesh, m4 = this._m, A = {}, B = {};
    for (const k in M) M[k].count = 0;
    const X = new THREE.Vector3(), Y = new THREE.Vector3(), Zv = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);
    for (const tr of this.trains) {
      const geo = tr.d.geo;
      let s = tr.pos;
      tr.cars.forEach((car, i) => {
        const s0 = s, s1 = s - car.len;
        s = s1 - tr.T.gap;
        if (s1 < 0 || s0 > geo.L) return;                  // (not on the map yet, or gone)
        const im = M[car.kind];
        if (im.count >= im.instanceMatrix.count) return;
        // the car rests on its two bogies; the last one of a unit turned round, its cab at the back
        const P = this.CARS[car.kind], [xf, xb] = P.rest || P.bogies, h = car.len / 2, back = P.cab === 1 && i === tr.cars.length - 1;
        const mid = s0 - h, sg = back ? -1 : 1;
        this.at(geo, mid + sg * xf, A); this.at(geo, mid + sg * xb, B);
        if (A.under && B.under) return;                     // (in a tunnel)
        X.set(A.x - B.x, A.y - B.y, A.z - B.z).normalize();
        Zv.crossVectors(X, UP).normalize(); Y.crossVectors(Zv, X);
        const t = -xb / (xf - xb);
        m4.makeBasis(X, Y, Zv).setPosition(lerp(B.x, A.x, t), lerp(B.y, A.y, t), lerp(B.z, A.z, t));
        im.setMatrixAt(im.count++, m4);
      });
    }
    for (const k in M) { M[k].instanceMatrix.needsUpdate = true; }
  },

  // the station's label: the next train, and when one is in, who got off and on
  label(k, now) {
    const s = City.stations[k], name = `🚆 ${esc(s.name)}`;
    if (!this.served || !this.served[k]) return name;
    const tr = this.inStation(k);
    if (tr) {
      const stop = tr.d.stops[tr.next], to = tr.dir || (stop && stop.term) ? tr.s.ends[0] : tr.s.ends[1];
      const where = City.stations.some((x) => x.name === to) ? esc(to) : `the ${to}`;
      return `${name}<small>${tr.s.type === 'express' ? 'Express' : 'Train'} to ${where} · ${fmt(tr.off || 0)} off${tr.on ? ` · ${fmt(tr.on)} on` : ''}</small>`;
    }
    const nx = this.nextAt(k, now), w = this.waiting(k, now);
    return `${name}<small>${nx ? `next ${hhmm(nx.t)}` : 'no more trains today'}${w ? ` · ${fmt(w)} waiting` : ''}</small>`;
  },
};
