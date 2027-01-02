'use strict';
// Traffic lights, at the junctions that have them (see City.loadTraffic); the nodes of one
// junction (a dual carriageway crossing is several) share one controller. Each controller runs a fixed cycle in two
// phases or more: the main road's direction first, then the cross streets, with amber and a moment of all red between.
// Buses and trams with priority (a priority lane, or their own track) ask for green and get it sooner.
// Late at night the lights flash amber and everyone goes.

const Signals = {
  AMBER: 3, ALLRED: 2,
  SPREAD: 45, NEAR: 60, APART: 0.88,          // metres, metres, radians (50°)
  ctls: [],
  byNode: new Map(),          // node → its controller

  // which nodes get lights: those that have them in the data, never one on a roundabout; in a city without that data, a
  // main road (class 1–3) meeting at least two other streets of class 1–5
  wants(n) {
    if (n.adj.some((j) => j.e.ring)) return false;
    if (City.map.traffic) return !!n.lit;
    const a = n.adj.filter((j) => j.e.cls > 0 && j.e.cls <= 5);
    return a.length >= 3 && a.some((j) => j.e.cls <= 3);
  },

  // a junction's ways in and out: for each, round it, where one comes in and goes out (keeping right)
  ways(n) {
    if (n.ways !== undefined) return n.ways;
    const A = n.adj.filter((j) => j.e.cls !== PED && !j.e.tunnel);
    if (A.length < 3) return (n.ways = null);
    const W = n.ways = new Map(), signed = A.some((j) => City.signs.has(j.e.id * 2 + (j.fwd ? 0 : 1))), ring = A.some((j) => j.e.ring);
    for (const j of A) {
      const w = City.leaveDir(j.e, j.fwd), k = j.e.id * 2 + (j.fwd ? 0 : 1);        // (k: driving into n along it)
      W.set(k, { w, ang: Math.atan2(w[1], w[0]), rank: ring ? (j.e.ring ? 0 : 1) : signed ? (City.signs.has(k) ? 1 : 0) : City.IMPORTANCE[j.e.cls] });
    }
    n.clear = Math.max(4, ...A.map((j) => j.e.width / 2 + 1.5));
    // (the stop line of each: further back where another street leaves beside it, to where the two are apart)
    for (const j of A) {
      const a = W.get(j.e.id * 2 + (j.fwd ? 0 : 1));
      a.clear = n.clear;
      for (const h of A) {
        const b = W.get(h.e.id * 2 + (h.fwd ? 0 : 1)), co = a.w[0] * b.w[0] + a.w[1] * b.w[1];
        if (b !== a && co > 0.3) a.clear = Math.max(a.clear, Math.min(32, (j.e.width + h.e.width) / 2 / Math.sqrt(Math.max(1e-4, 1 - co * co))));
      }
      a.clear = Math.min(a.clear, Math.max(n.clear, j.e.len * 0.7));
    }
    return W;
  },
  // how far back from junction n the stop line is on the way in k
  line(n, k) { const W = this.ways(n), a = W && W.get(k); return a ? a.clear : n.stopBack || 4; },

  setup() {
    this.ctls = []; this.byNode = new Map();
    const sig = City.nodes.filter((n) => n.signal), seen = new Set(), parts = [];
    for (const n of City.nodes) n.stopBack = Math.max(4, ...n.adj.map((j) => j.e.width / 2 + 1.5));
    // a junction: lit nodes within 40 m of each other along the streets, and not more than SPREAD from its middle
    for (const n0 of sig) {
      if (seen.has(n0)) continue;
      const nodes = [n0], st = [n0];
      seen.add(n0);
      while (st.length) {
        const m = st.shift();
        for (const j of m.adj) {
          if (!j.to.signal || seen.has(j.to) || Math.hypot(j.to.x - m.x, j.to.z - m.z) >= 40 || nodes.length >= 5) continue;
          const all = [...nodes, j.to], x = all.reduce((a, n) => a + n.x, 0) / all.length, z = all.reduce((a, n) => a + n.z, 0) / all.length;
          if (all.some((n) => Math.hypot(n.x - x, n.z - z) > this.SPREAD)) continue;
          seen.add(j.to); nodes.push(j.to); st.push(j.to);
        }
      }
      parts.push(nodes);
    }
    const taken = new Set(sig);
    for (const nodes of parts) {
      const inside = new Set(nodes), c = { id: 0, nodes, x: 0, z: 0, ph: new Map(), appr: [] };
      for (const n of nodes) { c.x += n.x / nodes.length; c.z += n.z / nodes.length; }
      // the ways in: streets coming into the junction from outside it, in the direction traffic may drive them. Where
      // one is no longer than its stop line is back, the light stands before the street's piece before it
      const waysIn = (n, depth) => {
        for (const j of n.adj) {
          if (inside.has(j.to) || j.e.cls === PED) continue;          // (trams on their own way have lights too)
          const inFwd = j.e.b === n;                       // driving into n is driving the edge a → b
          if (j.e.oneway && !inFwd) continue;
          const key = j.e.id * 2 + (inFwd ? 1 : 0), m = j.to;
          if (j.e.len < Math.max(n.stopBack, this.line(n, key)) + 3.1 && depth < 5 && !taken.has(m) && !j.e.tunnel && !m.adj.some((h) => h.e.ring) && m.adj.length > 1) {
            inside.add(m); taken.add(m); waysIn(m, depth + 1);
            continue;
          }
          const q = j.e.poly.at(inFwd ? Math.max(0, j.e.len - 15) : Math.min(j.e.len, 15));
          c.appr.push({ e: j.e, node: n, inFwd, key, ang: Math.atan2(n.z - q.z, n.x - q.x) });
        }
      };
      for (const n of nodes) waysIn(n, 0);
      if (!this.phases(c)) { for (const n of nodes) n.signal = false; continue; }
      c.id = this.ctls.length;
      for (const n of inside) this.byNode.set(n, c);
      this.ctls.push(c);
    }
    // neighbours less than NEAR apart run together: one cycle, in step, the same direction first (sync: what they share)
    const rest = new Set(this.ctls);
    for (const c0 of this.ctls) {
      if (!rest.delete(c0)) continue;
      const g = [c0];
      for (let i = 0; i < g.length; i++) for (const c of rest) if (Math.hypot(c.x - g[i].x, c.z - g[i].z) < this.NEAR) { rest.delete(c); g.push(c); }
      const C = Math.max(...g.map((c) => c.C)), lead = g.reduce((a, c) => (c.appr.length > a.appr.length ? c : a)), sync = { off: ((lead.id * 2654435761) >>> 0) % C, shiftAt: -1e9, ctls: g };
      for (const c of g) { c.sync = sync; c.C = C; this.times(c, lead.axes[0]); }
    }
  },

  // junction c's phases: its ways in grouped so that none that cross are green together (the streets' axes, no two in a
  // group more than APART from each other), as few groups as that takes. False: nothing crosses here
  phases(c) {
    const ax = (a) => ((a.ang % Math.PI) + Math.PI) % Math.PI, A = [...c.appr].sort((a, b) => ax(a) - ax(b)), n = A.length;
    let best = null;
    for (let s = 0; s < n; s++) {
      const G = [];
      let from = 0;
      for (let i = 0; i < n; i++) {
        const a = A[(s + i) % n], x = ax(a) + (s + i >= n ? Math.PI : 0);
        if (!G.length || x - from > this.APART) { G.push([]); from = x; }
        G[G.length - 1].push(a);
      }
      if (!best || G.length < best.length) best = G;
    }
    // (lights with nothing crossing, a slip road, a carriageway with no street across, would only hold traffic up)
    if (!best || best.length < 2) return false;
    // the biggest road's first
    const big = (g) => Math.min(...g.map((a) => a.e.cls)) * 1000 - Math.max(...g.map((a) => a.e.len)) / 10;
    best.sort((a, b) => big(a) - big(b));
    best.forEach((g, k) => { for (const a of g) { a.phase = k; c.ph.set(a.key, k); } });
    c.groups = best;
    c.axes = best.map((g) => { let x = 0, z = 0; for (const a of g) { x += Math.cos(2 * a.ang); z += Math.sin(2 * a.ang); } return Math.atan2(z, x) / 2; });
    c.C = (n >= 6 || c.nodes.length >= 3 ? 90 : n >= 4 ? 75 : 60) + 15 * (best.length - 2);
    return true;
  },
  // when each phase is green: [from, to] in the cycle; first the one most along axis, which gets the most
  times(c, axis) {
    const k = c.axes.length, lost = this.AMBER + this.ALLRED, off = (x) => { const d = Math.abs((((x - axis) % Math.PI) + Math.PI) % Math.PI); return Math.min(d, Math.PI - d); };
    const order = [...c.axes.keys()].sort((a, b) => off(c.axes[a]) - off(c.axes[b])), w = order.map((p) => (p === 0 ? 1.4 : 1)), sum = w.reduce((a, b) => a + b, 0);
    c.green = [];
    let t = 0;
    order.forEach((p, i) => { const g = Math.round((c.C - k * lost) * w[i] / sum); c.green[p] = [t, i === k - 1 ? c.C - lost : t + g]; t += g + lost; });
  },

  // where controller c's cycle is at time t, 0..C
  pos(c, t) { return ((t + c.sync.off) % c.C + c.C) % c.C; },
  // the light for phase ph at time t: 'g', 'a' or 'r' (or 'f', flashing amber, at night), and how long until green
  state(c, ph, t = Game.time) {
    const h = (t / 3600) % 24;
    if (h < 5 || h >= 23) return { c: 'f', wait: 0 };
    const u = this.pos(c, t), [gs, ge] = c.green[ph], C = c.C;
    if (u >= gs && u < ge) return { c: 'g', wait: 0, left: ge - u };
    const wait = ((gs - u) % C + C) % C;
    return { c: u >= ge && u < ge + this.AMBER ? 'a' : 'r', wait };
  },
  // a bus or tram with priority asks for green: unless the junction did that for someone this cycle already, the
  // phase before its own is cut short (through its amber and all red, so in A + R seconds), its neighbours' with it
  request(c, ph, t = Game.time) {
    const s = this.state(c, ph, t);
    if (s.c === 'g' || s.c === 'f' || s.wait <= this.AMBER + this.ALLRED) return;
    if (t - c.sync.shiftAt < c.C) return;
    c.sync.shiftAt = t;
    const want = ((c.green[ph][0] - (this.AMBER + this.ALLRED)) % c.C + c.C) % c.C;       // the phase before's amber starts now
    c.sync.off = ((want - t) % c.C + c.C) % c.C;
  },
  // on average, how long a vehicle arriving at a random moment waits at this light (for timetables)
  expectedWait(c, ph, pri) {
    const green = c.green[ph][1] - c.green[ph][0], red = c.C - green;
    const w = red * red / (2 * c.C);
    return pri ? Math.min(w, 0.25 * w + 1.5) : w;
  },
};
