'use strict';
// Car traffic and the traffic lights you can see. Cars are simulated only around where you're looking (within a
// couple of km, up to MAX of them), as many as the time of day and the weather put on each kind of street. They
// follow the car ahead (the "intelligent driver" model), stop at red lights and queue there, wait behind buses, and
// pick a street at each junction, mostly the bigger one and mostly straight on. Buses queue behind the cars waiting
// at a red light. The lights stand at every way into a junction (see Signals), showing what they really show.

const Traffic = {
  MAX: 900,
  // cars per metre of street, each way, in the rush hour, by road class
  DENS: [1 / 24, 1 / 22, 1 / 20, 1 / 22, 1 / 32, 1 / 60, 1 / 220, 1 / 800, 0, 0, 1 / 600, 0],
  COLORS: [0xf2f2f0, 0xf2f2f0, 0xb9bec4, 0xb9bec4, 0x2a2d31, 0x2a2d31, 0x55595f, 0x23427a, 0x9c1f1f, 0x2f4a36, 0xc9b99a, 0x6b7f99],
  A: 1.6, B: 2.5, T: 1.3, S0: 2.2,         // driving: acceleration, comfortable braking, time gap, gap standing
  show: true, cars: [], nextId: 1,

  init(scene) {
    this.cars = []; this.buckets = new Map(); this.lastPop = null;
    // where cars can be: streets by 250 m cells, weighted by how much traffic each carries
    const cells = new Map(), C = 250;
    for (const e of City.edges) {
      if (!this.drivable(e) || !this.DENS[e.cls]) continue;
      const m = e.poly.at(e.len / 2), k = Math.floor(m.x / C) + ':' + Math.floor(m.z / C);
      let c = cells.get(k);
      if (!c) cells.set(k, c = { x: (Math.floor(m.x / C) + 0.5) * C, z: (Math.floor(m.z / C) + 0.5) * C, w: 0, edges: [] });
      const w = e.len * this.DENS[e.cls] * (e.oneway ? 1 : 2);
      c.edges.push({ e, w }); c.w += w;
    }
    this.cells = [...cells.values()];
    // the cars: one instanced mesh, a body and a cabin
    const geo = this.mergeBoxes([[4.3, 0.8, 1.8, 0, 0.75, 0], [2.3, 0.62, 1.62, -0.25, 1.46, 0]]);
    this.mesh = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ color: 0xffffff }), this.MAX);
    this.mesh.count = 0; this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.setColorAt(0, new THREE.Color());
    this.slot = [];
    scene.add(this.mesh);
    Lights.build(scene);
  },
  // a geometry of boxes [sx, sy, sz, x, y, z]
  mergeBoxes(boxes) {
    const pos = [], nor = [];
    for (const [sx, sy, sz, x, y, z] of boxes) {
      const g = new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z).toNonIndexed();
      pos.push(...g.attributes.position.array); nor.push(...g.attributes.normal.array);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    return g;
  },
  drivable(e) { return e.cls !== PED && e.cls !== 9 && e.cls !== TRAMWAY && !e.tramOnly; },
  // lanes each way, and how far from the centre line lane i (0 = the kerb side) is
  lanes(e) { return clamp(e.lanes ? (e.oneway ? e.lanes : Math.floor(e.lanes / 2)) : (e.cls <= 1 ? 2 : 1), 1, 3); },
  laneOff(e, i) {
    const n = this.lanes(e), half = e.oneway ? e.width / 2 : e.width / 2, lw = (e.oneway ? e.width : half) / n;
    // (with a priority lane and only one lane, cars squeeze in beside it)
    if (n === 1 && Net.lane.has(e.id)) return e.oneway ? -half * 0.35 : half * 0.22;
    return e.oneway ? half - (i + 0.5) * lw : half - (i + 0.5) * lw;
  },
  laneFor(e, want) {
    const n = this.lanes(e);
    let i = Math.min(want, n - 1);
    if (i === 0 && n > 1 && Net.lane.has(e.id)) i = 1;            // the kerb lane is the buses'
    return i;
  },
  key(e, fwd, lane) { return (e.id * 2 + (fwd ? 1 : 0)) * 4 + lane; },

  // how busy the streets are now, 0.1..1 of the rush hour
  busy() { return clamp(0.08 + 1.25 * Game.congestion(), 0.08, 1); },
  // the speed a car wants on street e
  // (cong: Game.congestion(), weather: the weather's car factor; passed in, they're the same for every car)
  speedOn(e, car, cong = Game.congestion(), weather = WEATHER[Game.weather.kind].car) {
    return ROADS[e.cls][2] * car.mood * weather * (1 - 0.45 * ROADS[e.cls][3] * Math.min(0.7, cong));
  },
  // at the end of street e (driven fwd), which street next: bigger roads and straight on are likelier
  chooseNext(e, fwd) {
    const n = fwd ? e.b : e.a, q = e.poly.at(fwd ? Math.max(0, e.len - 8) : Math.min(e.len, 8));
    const ix = fwd ? q.dx : -q.dx, iz = fwd ? q.dz : -q.dz;
    let tot = 0;
    const opts = [];
    for (const j of n.adj) {
      if (j.e === e || !this.drivable(j.e) || j.e.oneway && !j.fwd) continue;
      const r = j.e.poly.at(j.fwd ? Math.min(j.e.len, 8) : Math.max(0, j.e.len - 8));
      const ox = j.fwd ? r.dx : -r.dx, oz = j.fwd ? r.dz : -r.dz, cos = ix * ox + iz * oz;
      const w = (j.e.cls <= 3 ? 5 : j.e.cls <= 5 ? 2.5 : j.e.cls === 6 ? 0.8 : 0.3) * (cos + 1.25);
      opts.push({ e: j.e, fwd: j.fwd, w, cos }); tot += w;
    }
    if (!opts.length) return e.oneway ? null : { e, fwd: !fwd, cos: -1 };
    let r = Math.random() * tot;
    for (const o of opts) if ((r -= o.w) <= 0) return o;
    return opts[opts.length - 1];
  },

  // ---------- each frame ----------
  // gdt: game seconds passed; cam: the camera; target: what it looks at
  update(gdt, cam, target, dist) {
    if (!this.mesh) return;
    Lights.update();
    const on = this.show && dist < 2600 && !NetMap.open;
    if (!on) { if (this.cars.length) { this.cars = []; this.buckets = new Map(); } this.mesh.count = 0; return; }
    // (every 0.3 s, and at once when the view jumps)
    const now = performance.now(), lp = this.lastPop;
    if (!lp || now - lp.t > 300 || Math.hypot(target.x - lp.x, target.z - lp.z) > 150) { this.lastPop = { t: now, x: target.x, z: target.z }; this.populate(target, dist); }
    // in steps of up to half a second of game time (more of them when the game runs fast, to a point)
    if (gdt > 0) {
      const n = Math.min(4, Math.ceil(gdt / 0.5)), h = gdt / n;
      for (let i = 0; i < n; i++) this.step(h);
    }
    this.draw();
  },

  // keep about as many cars round the camera as the streets there carry now
  populate(target, dist) {
    const R = clamp(dist * 1.6, 350, 2200), f = this.busy();
    const near = this.cells.map((c) => ({ c, d: Math.hypot(c.x - target.x, c.z - target.z) })).filter((q) => q.d < R).sort((a, b) => a.d - b.d);
    // as far out as MAX cars reach
    let tot = 0, k = 0;
    for (; k < near.length && tot * f < this.MAX; k++) tot += near[k].c.w;
    const cells = near.slice(0, k), want = Math.min(this.MAX, Math.round(tot * f)), Rm = cells.length ? cells[cells.length - 1].d + 200 : R;
    // the ones that drove out of range go
    this.cars = this.cars.filter((c) => {
      const q = c.e.poly.at(c.e.len / 2);
      return Math.hypot(q.x - target.x, q.z - target.z) < Rm * 1.15;
    });
    if (this.cars.length > want * 1.25) this.cars.length = Math.round(want * 1.1);
    if (!cells.length) return;
    // and new ones come in, out towards the edge once there are a good few (so they don't appear under your nose)
    const sum = cells.reduce((s, q) => s + q.c.w, 0), outer = this.cars.length > want * 0.6;
    let tries = Math.min(150, (want - this.cars.length) * 2);
    while (this.cars.length < want && tries-- > 0) {
      let r = Math.random() * sum, cell = cells[cells.length - 1];
      for (const q of cells) if ((r -= q.c.w) <= 0) { cell = q; break; }
      if (outer && cell.d < Rm * 0.55) continue;
      let r2 = Math.random() * cell.c.w, pick = cell.c.edges[0];
      for (const it of cell.c.edges) if ((r2 -= it.w) <= 0) { pick = it; break; }
      const e = pick.e, fwd = e.oneway || Math.random() < 0.5, lane = this.laneFor(e, Math.floor(Math.random() * 3)), p = Math.random() * e.len;
      const b = this.buckets.get(this.key(e, fwd, lane));
      if (b && b.some((a) => Math.abs(a.p - p) < 14)) continue;
      const car = { id: this.nextId++, e, fwd, lane, p, v: 0, mood: 0.85 + Math.random() * 0.25, len: 4.3, col: this.COLORS[Math.floor(Math.random() * this.COLORS.length)] };
      car.v = this.speedOn(e, car) * 0.7;
      car.nx = this.chooseNext(e, fwd);
      this.cars.push(car);
      if (b) { b.push(car); b.sort((x, y) => x.p - y.p); } else this.buckets.set(this.key(e, fwd, lane), [car]);
    }
  },

  // who's on each street, each way, each lane, in order: cars, and the buses on streets without a priority lane
  sortOut() {
    const B = this.buckets = new Map();
    const put = (k, a) => { let b = B.get(k); if (!b) B.set(k, b = []); b.push(a); };
    for (const c of this.cars) put(this.key(c.e, c.fwd, c.lane), c);
    for (const l of Net.lines) {
      if (l.mode === 'tram' || !l.dirs) continue;
      for (const v of l.vehicles) {
        if (v.state === 'parked') continue;
        const d = l.dirs[v.dir], sp = d.spans[v.span || 0];
        if (!sp || Net.lane.has(sp.e.id)) continue;
        const u = clamp(sp.u0 + (sp.fwd ? 1 : -1) * (v.s - sp.s0), 0, sp.e.len);
        put(this.key(sp.e, sp.fwd, 0), { p: sp.fwd ? u : sp.e.len - u, v: v.v, len: VEHICLES[l.model].len, bus: true });
      }
    }
    for (const b of B.values()) b.sort((x, y) => x.p - y.p);
  },

  step(h) {
    this.sortOut();
    const { A, B, T, S0 } = this, now = Game.time, gone = new Set(), cong = Game.congestion(), wx = WEATHER[Game.weather.kind].car;
    for (const [k, list] of this.buckets) {
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        if (c.bus) continue;
        const e = c.e, v0 = this.speedOn(e, c, cong, wx);
        // the car ahead: on this street, or the first on the next one
        let gap = Infinity, dv = 0;
        const lead = list[i + 1];
        if (lead) { gap = lead.p - lead.len - c.p; dv = c.v - lead.v; }
        else if (c.nx) {
          const nb = this.buckets.get(this.key(c.nx.e, c.nx.fwd, this.laneFor(c.nx.e, c.lane)));
          if (nb && nb.length) { gap = e.len - c.p + nb[0].p - nb[0].len; dv = c.v - nb[0].v; }
        }
        // a red light at the end of the street
        const end = c.fwd ? e.b : e.a, sc = Signals.byNode.get(end);
        if (sc) {
          const ph = sc.ph.get(k >> 2);
          if (ph !== undefined) {
            const stopP = e.len - end.stopBack, to = stopP - c.p;
            if (to > -0.5) {
              const st = Signals.state(sc, ph, now);
              const go = st.c === 'g' || st.c === 'f' || st.c === 'a' && to < c.v * c.v / 5 + 1;
              if (!go && to < gap) { gap = Math.max(0.1, to); dv = c.v; }
            }
          }
        }
        // slow for a turn
        let vmax = v0;
        if (c.nx && c.nx.cos < 0.5) { const to = e.len - c.p; if (to < 30) vmax = Math.min(vmax, 5 + to * 0.25); }
        const s = Math.max(0.1, gap), ss = S0 + c.v * T + c.v * dv / (2 * Math.sqrt(A * B));
        const acc = A * (1 - (c.v / Math.max(1, vmax)) ** 4 - (ss / s) ** 2);
        c.v = clamp(c.v + Math.max(acc, -9) * h, 0, vmax * 1.05);
        c.p += Math.min(c.v * h, Math.max(0, gap - 0.3));
        // on to the next street
        while (c.p >= c.e.len) {
          if (!c.nx) { gone.add(c); break; }
          c.p -= c.e.len;
          c.e = c.nx.e; c.fwd = c.nx.fwd; c.lane = this.laneFor(c.e, c.lane);
          c.nx = this.chooseNext(c.e, c.fwd);
        }
      }
    }
    if (gone.size) this.cars = this.cars.filter((c) => !gone.has(c));
    this.queues = null;
  },

  // how far back from the stop line the cars waiting in the kerb lane reach (for a bus coming up to it); key as Signals'
  queue(key) {
    const list = this.buckets && this.buckets.get(key * 4);
    if (!list || !list.length) return 0;
    const e = City.edges[key >> 1], fwd = !!(key & 1), end = fwd ? e.b : e.a, stopP = e.len - end.stopBack;
    let front = stopP;
    for (let i = list.length - 1; i >= 0; i--) {
      const a = list[i];
      if (a.bus || a.p > stopP + 0.5) continue;
      if (a.v > 1.5 || front - a.p > 12) break;
      front = a.p - a.len - 1.5;
    }
    return Math.min(60, stopP - front);
  },

  draw() {
    const m = this.mesh, A = m.instanceMatrix.array, C = m.instanceColor.array, q = {}, col = new THREE.Color();
    let n = 0, recolor = false;
    for (const c of this.cars) {
      if (c.e.tunnel || n >= this.MAX) continue;
      const e = c.e;
      e.poly.at(c.fwd ? c.p : e.len - c.p, q);
      const dx = c.fwd ? q.dx : -q.dx, dz = c.fwd ? q.dz : -q.dz, o = this.laneOff(e, c.lane), k = n * 16;
      // turned about the vertical to face (dx, dz), written straight into the instance buffer
      A[k] = dx; A[k + 1] = 0; A[k + 2] = dz; A[k + 3] = 0;
      A[k + 4] = 0; A[k + 5] = 1; A[k + 6] = 0; A[k + 7] = 0;
      A[k + 8] = -dz; A[k + 9] = 0; A[k + 10] = dx; A[k + 11] = 0;
      A[k + 12] = q.x - dz * o; A[k + 13] = q.y; A[k + 14] = q.z + dx * o; A[k + 15] = 1;
      // (colours only when a different car is in this slot)
      if (this.slot[n] !== c) { this.slot[n] = c; col.setHex(c.col); C[n * 3] = col.r; C[n * 3 + 1] = col.g; C[n * 3 + 2] = col.b; recolor = true; }
      n++;
    }
    m.count = n;
    m.instanceMatrix.needsUpdate = true;
    if (recolor) m.instanceColor.needsUpdate = true;
  },
};

// the traffic lights you see: a pole at the kerb of every way into a junction, its lamps lit as they are
const Lights = {
  build(scene) {
    this.items = [];
    const tiles = new Map();
    for (const c of Signals.ctls) for (const a of c.appr) {
      const e = a.e, n = a.node, u = clamp(a.inFwd ? e.len - n.stopBack : n.stopBack, 0, e.len), q = e.poly.at(u);
      const dx = a.inFwd ? q.dx : -q.dx, dz = a.inFwd ? q.dz : -q.dz, o = e.width / 2 + 0.8;
      const it = { c, ph: a.phase, x: q.x - dz * o, y: q.y, z: q.z + dx * o, dx, dz, i: 0 };
      const k = Lod.tileOf(it.x, it.z);
      if (!tiles.has(k)) tiles.set(k, []);
      tiles.get(k).push(it);
      this.items.push(it);
    }
    const pole = new THREE.CylinderGeometry(0.08, 0.1, 3.7, 6).translate(0, 1.85, 0);
    const head = new THREE.BoxGeometry(0.36, 1.2, 0.46).translate(0, 3.5, 0);
    const lamp = new THREE.CircleGeometry(0.17, 12).rotateY(-Math.PI / 2);
    const mats = { pole: new THREE.MeshLambertMaterial({ color: 0x5d6670 }), head: new THREE.MeshLambertMaterial({ color: 0x1d2328 }), lamp: new THREE.MeshBasicMaterial({ color: 0xffffff }) };
    const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), Y = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1);
    this.groups = [];
    for (const [k, list] of tiles) {
      const g = new THREE.Group(), ip = new THREE.InstancedMesh(pole, mats.pole, list.length), ih = new THREE.InstancedMesh(head, mats.head, list.length);
      const il = new THREE.InstancedMesh(lamp, mats.lamp, list.length * 3);
      list.forEach((it, i) => {
        // the head faces the traffic coming up to it
        Q.setFromAxisAngle(Y, Math.atan2(-it.dz, it.dx));
        M.compose(new THREE.Vector3(it.x, it.y, it.z), Q, one);
        ip.setMatrixAt(i, M); ih.setMatrixAt(i, M);
        for (let j = 0; j < 3; j++) {
          M.compose(new THREE.Vector3(it.x - it.dx * 0.19, it.y + 3.88 - j * 0.38, it.z - it.dz * 0.19), Q, one);
          il.setMatrixAt(i * 3 + j, M);
          il.setColorAt(i * 3 + j, new THREE.Color(0x222222));
        }
        it.mesh = il; it.i = i * 3;
      });
      g.add(ip, ih, il);
      scene.add(g);
      const c = Lod.tileCentre(k);
      Lod.add(g, c.x, c.z, 1600);
      this.groups.push({ g, il });
    }
    this.t = 0; this.last = new Map();
  },
  update() {
    const now = performance.now();
    if (!this.items || now - this.t < 120) return;
    this.t = now;
    const blink = Math.floor(performance.now() / 600) % 2 === 0, col = new THREE.Color(), dirty = new Set();
    const LIT = [0xff3b24, 0xffb21a, 0x2ef07a], OFF = [0x3a1612, 0x3a2a10, 0x0f2e1c];
    for (const it of this.items) {
      if (!it.mesh.parent.visible) continue;
      const st = Signals.state(it.c, it.ph);
      const lit = st.c === 'f' ? [false, blink, false] : [st.c === 'r', st.c === 'a', st.c === 'g'];
      const key = lit.join();
      if (this.last.get(it) === key) continue;
      this.last.set(it, key);
      for (let j = 0; j < 3; j++) it.mesh.setColorAt(it.i + j, col.setHex(lit[j] ? LIT[j] : OFF[j]));
      dirty.add(it.mesh);
    }
    for (const m of dirty) m.instanceColor.needsUpdate = true;
  },
};
