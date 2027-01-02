'use strict';
// Traffic lights, at the junctions that have them (see City.loadTraffic); the nodes of one
// junction (a dual carriageway crossing is several) share one controller. Each controller runs a fixed cycle in two
// phases: the main road's direction first, then the cross streets, with amber and a moment of all red between.
// Buses and trams with priority (a priority lane, or their own track) ask for green and get it sooner.
// Late at night the lights flash amber and everyone goes.

const Signals = {
  AMBER: 3, ALLRED: 2,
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
    const sig = City.nodes.filter((n) => n.signal);
    // a junction: lit nodes within 40 m of each other
    const seen = new Set();
    for (const n0 of sig) {
      if (seen.has(n0)) continue;
      const nodes = [n0], st = [n0];
      seen.add(n0);
      while (st.length) {
        const m = st.pop();
        for (const j of m.adj) if (j.to.signal && !seen.has(j.to) && Math.hypot(j.to.x - m.x, j.to.z - m.z) < 40) { seen.add(j.to); nodes.push(j.to); st.push(j.to); }
      }
      const inside = new Set(nodes), c = { id: this.ctls.length, nodes, x: 0, z: 0, ph: new Map(), appr: [], shiftAt: -1e9, adj: 0 };
      for (const n of nodes) { c.x += n.x / nodes.length; c.z += n.z / nodes.length; }
      // the ways in: streets coming into the junction from outside it, in the direction traffic may drive them
      for (const n of nodes) {
        n.stopBack = Math.max(4, ...n.adj.map((j) => j.e.width / 2 + 1.5));
        for (const j of n.adj) {
          if (inside.has(j.to) || j.e.cls === PED) continue;          // (trams on their own way have lights too)
          const inFwd = j.e.b === n;                       // driving into n is driving the edge a → b
          if (j.e.oneway && !inFwd) continue;
          const q = j.e.poly.at(inFwd ? Math.max(0, j.e.len - 15) : Math.min(j.e.len, 15));
          c.appr.push({ e: j.e, node: n, inFwd, key: j.e.id * 2 + (inFwd ? 1 : 0), ang: Math.atan2(n.z - q.z, n.x - q.x) });
        }
      }
      // phases: the biggest road's direction (both ways) first, everything else second
      const main = c.appr.reduce((m, a) => (!m || a.e.cls < m.e.cls || a.e.cls === m.e.cls && a.e.len > m.e.len ? a : m), null);
      for (const a of c.appr) {
        let d = Math.abs(((a.ang - (main ? main.ang : 0)) % Math.PI + Math.PI) % Math.PI);
        d = Math.min(d, Math.PI - d);
        a.phase = d < 0.7 ? 0 : 1;
        c.ph.set(a.key, a.phase);
      }
      // lights with nothing crossing (a slip road, a carriageway with no street across) would only hold traffic up
      if (c.appr.length < 2 || !c.appr.some((x) => x.phase === 1)) { for (const n of nodes) n.signal = false; continue; }
      c.id = this.ctls.length;
      c.C = c.appr.length >= 6 || nodes.length >= 3 ? 90 : c.appr.length >= 4 ? 75 : 60;
      c.g0 = Math.round((c.C - 2 * (this.AMBER + this.ALLRED)) * 0.58);
      c.off = ((c.id * 2654435761) >>> 0) % c.C;          // not all in step
      for (const n of nodes) this.byNode.set(n, c);
      this.ctls.push(c);
    }
  },

  // where controller c's cycle is at time t, 0..C
  pos(c, t) { return ((t + c.off) % c.C + c.C) % c.C; },
  // the light for phase ph at time t: 'g', 'a' or 'r' (or 'f', flashing amber, at night), and how long until green
  state(c, ph, t = Game.time) {
    const h = (t / 3600) % 24;
    if (h < 5 || h >= 23) return { c: 'f', wait: 0 };
    const u = this.pos(c, t), A = this.AMBER, R = this.ALLRED, g0 = c.g0, C = c.C;
    // phase 0: green [0, g0), amber, all red; phase 1: green [g0 + A + R, C - A - R), amber, all red
    const gs = ph === 0 ? 0 : g0 + A + R, ge = ph === 0 ? g0 : C - A - R;
    if (u >= gs && u < ge) return { c: 'g', wait: 0, left: ge - u };
    const wait = ((gs - u) % C + C) % C;
    return { c: u >= ge && u < ge + A ? 'a' : 'r', wait };
  },
  // a bus or tram with priority asks for green: unless the junction did that for someone this cycle already, the
  // other phase's green is cut short (through its amber and all red, so in A + R seconds)
  request(c, ph, t = Game.time) {
    const s = this.state(c, ph, t);
    if (s.c === 'g' || s.c === 'f' || s.wait <= this.AMBER + this.ALLRED) return;
    if (t - c.shiftAt < c.C) return;
    c.shiftAt = t;
    const gs = ph === 0 ? 0 : c.g0 + this.AMBER + this.ALLRED;
    const want = ((gs - (this.AMBER + this.ALLRED)) % c.C + c.C) % c.C;       // the other phase's amber starts now
    c.off = ((want - t) % c.C + c.C) % c.C;
  },
  // on average, how long a vehicle arriving at a random moment waits at this light (for timetables)
  expectedWait(c, ph, pri) {
    const green = ph === 0 ? c.g0 : c.C - c.g0 - 2 * (this.AMBER + this.ALLRED), red = c.C - green;
    const w = red * red / (2 * c.C);
    return pri ? Math.min(w, 0.25 * w + 1.5) : w;
  },
};
