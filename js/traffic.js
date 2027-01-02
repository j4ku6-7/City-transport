'use strict';
// Car traffic and the traffic lights you can see. Cars are simulated only around where you're looking (within a
// couple of km, up to MAX of them), as many as the time of day and the weather put on each kind of street. They
// follow the car ahead (the "intelligent driver" model), stop at red lights and queue there, wait behind buses, and
// pick a street at each junction, mostly the bigger one and mostly straight on. Buses queue behind the cars waiting
// at a red light. The lights stand at every way into a junction (see Signals), showing what they really show.
// At a junction they give way (see GiveWay), and so do buses and trams.

// Who goes first at a junction. Everyone coming up to one, or still in it, is noted there each step: { k: the way in
// (street * 2 + (1 along it)), to: the street out, d: metres to the stop line, v, in: past it }. Two whose ways
// through cross (or join) don't both go: those in a roundabout before those coming in; where there are signs, those
// without one first; else the bigger street; else the one from the right; and a left turn after those coming towards
// it, with green lights too. Nobody waits longer than PATIENCE, so that nothing locks up.
const GiveWay = {
  PATIENCE: 9, at: new Map(),
  // the way through: [where in, where out] on the circle round the junction, and the turn (-1 left .. 1 right)
  path(n, a) {
    const W = Signals.ways(n), i = W.get(a.k), o = W.get(a.to);
    if (!i || !o) return null;
    return { i, o, p: i.ang - 0.1, q: o.ang + 0.1, side: i.w[1] * o.w[0] - i.w[0] * o.w[1] };
  },
  cross(n, a, b) {
    if (a.k === b.k) return false;
    if (a.to === b.to) return true;
    const A = a.path || (a.path = this.path(n, a)), B = b.path || (b.path = this.path(n, b));
    if (!A || !B) return false;
    const T = 2 * Math.PI, turn = (x) => (((x - A.p) % T) + T) % T, q = turn(A.q);
    return (turn(B.p) < q) !== (turn(B.q) < q);
  },
  // does a let b go first?
  yields(a, b, lit) {
    const A = a.path, B = b.path;
    if (!A || !B) return false;
    const left = (P) => P.side < -0.4, facing = A.i.w[0] * B.i.w[0] + A.i.w[1] * B.i.w[1] < -0.7;
    if (facing && left(A) !== left(B) && (lit || A.i.rank === B.i.rank)) return left(A);
    if (lit) return false;
    if (A.i.rank !== B.i.rank) return A.i.rank > B.i.rank;
    // (right of a's way in: it drives along -w)
    return -(A.i.w[0] * B.i.w[1] - A.i.w[1] * B.i.w[0]) > 0.35;
  },
  note(n, a) {
    if (!Signals.ways(n)) return;
    let l = this.at.get(n); if (!l) this.at.set(n, l = []);
    l.push(a);
  },
  // may a (noted at n) not go yet? held: how long it has stood there
  wait(n, a, held) {
    const l = this.at.get(n);
    if (!l || l.length < 2 || held > this.PATIENCE * 2) return false;
    const lit = Signals.byNode.has(n);
    for (const b of l) {
      if (b === a || b.red || !this.cross(n, a, b)) continue;
      if (b.in) return true;
      if (held > this.PATIENCE || b.d > 45 || b.d / Math.max(b.v, 2.5) > 3.5) continue;
      if (this.yields(a, b, lit)) return true;
    }
    a.in = true;                     // (and the next to ask sees it on its way)
    return false;
  },
};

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
    // the cars: an instanced mesh for each shape, and a plain one for those far off
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    // (only the paint takes the car's own colour; glass, tyres and lamps keep theirs)
    mat.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float paint;')
        .replace('#include <color_vertex>', 'vColor = mix( color, instanceColor, paint );');
    };
    this.meshes = {};
    for (const k of [...Object.keys(this.SHAPES), 'far']) {
      const m = this.meshes[k] = new THREE.InstancedMesh(k === 'far' ? this.farGeo() : this.carGeo(this.SHAPES[k]), mat, this.MAX);
      m.count = 0; m.frustumCulled = false; m.slot = [];
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.setColorAt(0, new THREE.Color());
      scene.add(m);
    }
    Lights.build(scene);
  },
  // the shapes of car, about as long and high as the common ones of each kind, in metres from the middle, the front
  // towards +x: L, W, H; belt: the windows' sill; bonnet: its height at the front; axles: [front, back]; base and roof:
  // where the windows' foot and the roof start and end [back, front]; posts: the pillars between the side windows;
  // share: how many of the cars are of it
  SHAPES: {
    hatch:  { share: 0.32, L: 4.05, W: 1.76, H: 1.47, belt: 0.93, bonnet: 0.74, axles: [1.2, -1.3], base: [-1.95, 0.95], roof: [-1.55, 0.12], posts: [-0.35, -1.15] },
    estate: { share: 0.24, L: 4.68, W: 1.81, H: 1.48, belt: 0.93, bonnet: 0.74, axles: [1.4, -1.3], base: [-2.26, 0.98], roof: [-1.95, 0.1], posts: [-0.3, -1.2] },
    saloon: { share: 0.14, L: 4.62, W: 1.8, H: 1.45, belt: 0.93, bonnet: 0.73, axles: [1.38, -1.3], base: [-1.72, 0.98], roof: [-1.0, 0.08], posts: [-0.35, -1.15] },
    suv:    { share: 0.2, L: 4.42, W: 1.84, H: 1.65, belt: 1.05, bonnet: 0.88, axles: [1.3, -1.35], base: [-2.13, 1.0], roof: [-1.8, 0.2], posts: [-0.3, -1.2] },
    van:    { share: 0.1, L: 5.0, W: 1.92, H: 1.98, belt: 1.12, bonnet: 0.9, axles: [1.55, -1.45], base: [-2.42, 1.95], roof: [-2.38, 1.0], posts: [0.55], van: true },
  },
  shape() { let r = Math.random(); for (const [k, S] of Object.entries(this.SHAPES)) if ((r -= S.share) <= 0) return k; return 'hatch'; },
  // pieces with colours of their own, or none: the car's paint
  carParts(list) {
    const paint = list.flatMap((g) => { const n = g.index ? g.index.count : g.attributes.position.count, own = !!g.attributes.color; if (!own) Render.vcolor(g, 0xffffff); return Array(n).fill(own ? 0 : 1); });
    const out = Render.vmerge(list);
    out.setAttribute('paint', new THREE.Float32BufferAttribute(paint, 1));
    return out;
  },
  farGeo() {
    const G = [];
    Render.vbox(G, 4.3, 0.7, 1.8, 0, 0.65, 0); Render.vbox(G, 2.4, 0.42, 1.55, -0.35, 1.2, 0, 0x1d2530); Render.vbox(G, 1.9, 0.06, 1.5, -0.45, 1.44, 0);
    return this.carParts(G);
  },
  carGeo({ L, W, H, belt, bonnet, axles, base, roof, posts, van }) {
    const G = [], h = L / 2, hw = W / 2, R = 0.32, A = 0.38, low = 0.24, GLASS = 0x1d2530, BLACK = 0x1a1c1f;
    // the lower body: its outline from the side, the wheel arches cut out of it, as wide as the car, its edges rounded
    const sh = new THREE.Shape(), a = Math.asin((R - low) / A);
    sh.moveTo(-h + 0.1, low);
    for (const x of [axles[1], axles[0]]) { sh.lineTo(x - A * Math.cos(a), low); sh.absarc(x, R, A, Math.PI + a, -a, true); }
    for (const [x, y] of [[h - 0.12, low], [h, 0.4], [h - 0.02, bonnet - 0.12], [h - 0.16, bonnet], [base[1] - 0.05, belt + 0.02], [base[0] + 0.02, belt + 0.02], [-h + 0.06, belt - 0.03], [-h, belt - 0.2], [-h, 0.42]]) sh.lineTo(x, y);
    sh.closePath();
    const b = 0.05;
    G.push(new THREE.ExtrudeGeometry(sh, { depth: W - 2 * b, curveSegments: 7, bevelThickness: b, bevelSize: b, bevelOffset: -b, bevelSegments: 1 }).translate(0, 0, -hw + b));
    Render.vbox(G, L - 0.5, 0.3, W - 0.5, 0, low + 0.2, 0, BLACK);              // (dark inside the arches)
    // the cabin, leaning in to the roof; its windows laid on it
    const z0 = hw - 0.07, z1 = hw - (van ? 0.14 : 0.24), y0 = belt, y1 = H - 0.04;
    const ring = (x0, x1, z) => [[x1, z], [x1, -z], [x0, -z], [x0, z]];
    Render.vloft(G, ring(...base, z0), y0, ring(...roof, z1), y1);
    Render.vloft(G, ring(...roof, z1), y1, ring(roof[0] + 0.12, roof[1] - 0.12, z1 - 0.1), H);
    // (a pane between four corners, each [x, y, z], turned to face away from the car's middle)
    const pane = (q) => {
      const g = new THREE.BufferGeometry(), v = q.map((p) => new THREE.Vector3(...p)), n = v[1].clone().sub(v[0]).cross(v[2].clone().sub(v[0])).normalize();
      const mid = v[0].clone().add(v[2]).multiplyScalar(0.5).sub(new THREE.Vector3((base[0] + base[1]) / 2, belt, 0));
      const o = n.dot(mid) < 0 ? [0, 2, 1, 0, 3, 2] : [0, 1, 2, 0, 2, 3];
      if (n.dot(mid) < 0) n.negate();
      g.setAttribute('position', new THREE.Float32BufferAttribute(o.flatMap((i) => v[i].clone().addScaledVector(n, 0.012).toArray()), 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(o.flatMap(() => n.toArray()), 3));
      G.push(Render.vcolor(g, GLASS));
    };
    const at = (t) => ({ y: lerp(y0, y1, t), z: lerp(z0, z1, t), back: lerp(base[0], roof[0], t), front: lerp(base[1], roof[1], t) });
    const lo = at(0.06), hi = at(0.9);
    pane([[lo.front, lo.y, -lo.z + 0.09], [lo.front, lo.y, lo.z - 0.09], [hi.front, hi.y, hi.z - 0.07], [hi.front, hi.y, -hi.z + 0.07]]);
    if (!van) pane([[lo.back, lo.y + 0.03, -lo.z + 0.12], [lo.back, lo.y + 0.03, lo.z - 0.12], [hi.back, hi.y, hi.z - 0.09], [hi.back, hi.y, -hi.z + 0.09]]);
    // the side windows, between the pillars (a van's only beside the driver)
    const cuts = [null, ...posts, ...(van ? [] : [undefined])];
    for (const sd of [-1, 1]) for (let i = 0; i < cuts.length - 1; i++) {
      const f = (l) => (i ? cuts[i] - 0.05 : l.front - 0.14), k = (l) => (cuts[i + 1] === undefined ? l.back + 0.2 : cuts[i + 1] + 0.05);
      if (f(hi) - k(hi) > 0.08) pane([[k(lo), lo.y, sd * lo.z], [f(lo), lo.y, sd * lo.z], [f(hi), hi.y, sd * hi.z], [k(hi), hi.y, sd * hi.z]]);
    }
    for (const x of axles) for (const sd of [-1, 1]) {
      G.push(Render.vcolor(new THREE.CylinderGeometry(R, R, 0.2, 14).rotateX(Math.PI / 2).translate(x, R, sd * (hw - 0.13)), 0x161616));
      G.push(Render.vcolor(new THREE.CylinderGeometry(0.2, 0.2, 0.21, 10).rotateX(Math.PI / 2).translate(x, R, sd * (hw - 0.13)), 0xa9adb1));
    }
    // the face and the back: grille, lamps in the corners, number plates, the bumpers' dark lower edge
    Render.vbox(G, 0.03, 0.13, W * 0.42, h, bonnet - 0.2, 0, BLACK);
    Render.vbox(G, 0.03, 0.1, W - 0.35, h - 0.02, 0.33, 0, BLACK); Render.vbox(G, 0.03, 0.1, W - 0.35, -h + 0.02, 0.36, 0, BLACK);
    Render.vbox(G, 0.03, 0.11, 0.5, h + 0.005, 0.46, 0, 0xf0f0ea); Render.vbox(G, 0.03, 0.11, 0.5, -h - 0.005, van ? 0.6 : 0.62, 0, 0xf0f0ea);
    for (const sd of [-1, 1]) {
      Render.vbox(G, 0.2, 0.13, 0.36, h - 0.1, bonnet - 0.17, sd * (hw - 0.21), 0xfff6d8);
      Render.vbox(G, 0.12, van ? 0.42 : 0.16, van ? 0.13 : 0.32, -h + 0.055, belt - (van ? 0.28 : 0.19), sd * (hw - (van ? 0.09 : 0.18)), 0xb3151c);
      Render.vbox(G, 0.1, 0.12, 0.2, base[1] - 0.38, belt + 0.08, sd * (hw + 0.01), BLACK);
    }
    return this.carParts(G);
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
      if (j.e === e || !this.drivable(j.e) || j.e.oneway && !j.fwd || City.banned(e, n, j.e)) continue;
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
    if (!this.meshes) return;
    Lights.update();
    const on = this.show && dist < 2600 && !NetMap.open;
    if (!on) { if (this.cars.length) { this.cars = []; this.buckets = new Map(); } for (const k in this.meshes) this.meshes[k].count = 0; return; }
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
      const shape = this.shape(), white = shape === 'van' && Math.random() < 0.6;
      const car = { id: this.nextId++, e, fwd, lane, p, v: 0, mood: 0.85 + Math.random() * 0.25, shape, len: this.SHAPES[shape].L, col: white ? 0xf2f2f0 : this.COLORS[Math.floor(Math.random() * this.COLORS.length)] };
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
    for (const c of this.cars) { c.note = null; put(this.key(c.e, c.fwd, c.lane), c); }
    GiveWay.at.clear();
    for (const l of Net.lines) {
      if (!l.dirs) continue;
      for (const v of l.vehicles) {
        v.note = null;
        if (v.state === 'parked') continue;
        const S = l.dirs[v.dir].spans, i = v.span || 0, sp = S[i], len = VEHICLES[l.model].len;
        if (!sp) continue;
        const u = clamp(sp.u0 + (sp.fwd ? 1 : -1) * (v.s - sp.s0), 0, sp.e.len), p = sp.fwd ? u : sp.e.len - u;
        if (v.state === 'run' || v.state === 'dwell') v.note = this.noteAt(sp.e, sp.fwd, p, v.v, len, S[i + 1], i && S[i - 1]);
        if (l.mode === 'tram' || Net.lane.has(sp.e.id)) continue;
        put(this.key(sp.e, sp.fwd, 0), { p, v: v.v, len, bus: true });
      }
    }
    for (const b of B.values()) {
      b.sort((x, y) => x.p - y.p);
      b.forEach((c, i) => { if (!c.bus) c.note = this.noteAt(c.e, c.fwd, c.p, c.v, c.len, i === b.length - 1 ? c.nx : null, c.was); });
    }
  },
  // noted at the junction ahead (the first in its lane only: next, the street it goes on to), and at the one behind
  // until its back is out of it. Returns the note ahead
  noteAt(e, fwd, p, v, len, next, was) {
    const back = fwd ? e.a : e.b, n = fwd ? e.b : e.a, k = e.id * 2 + (fwd ? 1 : 0);
    if (was && Signals.ways(back) && p - len < back.clear * 0.6) GiveWay.note(back, { k: was.e.id * 2 + (was.fwd ? 1 : 0), to: e.id * 2 + (fwd ? 0 : 1), d: 0, v, in: true });
    if (!next || !Signals.ways(n)) return null;
    const d = e.len - Signals.line(n, k) - p;
    if (d > 60) return null;
    const c = Signals.byNode.get(n), ph = c && c.ph.get(k), st = ph === undefined ? null : Signals.state(c, ph);
    const a = { k, to: next.e.id * 2 + (next.fwd ? 0 : 1), d, v, in: d < -0.5, red: !!st && d >= -0.5 && st.c !== 'g' && st.c !== 'f' };
    GiveWay.note(n, a);
    return a;
  },
  // may this bus or tram not go into the junction ahead yet? (only where cars are shown, and not when time runs so fast
  // that a step is longer than a car takes to cross)
  holds(v, dt) {
    const a = v.note;
    if (!a || a.in || a.red || dt > 2 || !this.show || !this.cars.length) { v.held = 0; return false; }
    const n = City.edges[a.k >> 1][a.k & 1 ? 'b' : 'a'];
    if (a.d > 25 || !GiveWay.wait(n, a, v.held || 0)) { v.held = 0; return false; }
    if (v.v < 0.5) v.held = (v.held || 0) + dt;
    return true;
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
        // two lanes that go on as one: after whoever is ahead in the other
        if (!lead && c.nx && e.len - c.p < 45 && this.lanes(e) > this.lanes(c.nx.e)) {
          const L = this.laneFor(c.nx.e, c.lane);
          for (let m = 0; m < this.lanes(e); m++) {
            if (m === c.lane || this.laneFor(c.nx.e, m) !== L) continue;
            const o = this.buckets.get(this.key(e, c.fwd, m)), f = o && o[o.length - 1];
            if (f && f.nx && f.nx.e === c.nx.e && (f.p > c.p || f.p === c.p && f.id > c.id)) { const g = Math.max(0.1, f.p - f.len - c.p); if (g < gap) { gap = g; dv = c.v - f.v; } }
          }
        }
        // a red light at the end of the street
        const end = c.fwd ? e.b : e.a, sc = Signals.byNode.get(end);
        if (sc) {
          const ph = sc.ph.get(k >> 2);
          if (ph !== undefined) {
            const to = e.len - Signals.line(end, k >> 2) - c.p;
            if (to > -0.5) {
              const st = Signals.state(sc, ph, now);
              const go = st.c === 'g' || st.c === 'f' || st.c === 'a' && to < c.v * c.v / 5 + 1;
              if (!go && to < gap) { gap = Math.max(0.1, to); dv = c.v; }
            }
          }
        }
        // others to let go first at the junction ahead, or no room beyond it
        if (c.note && !c.note.in && !c.note.red) {
          const to = c.note.d;
          if (to < c.v * c.v / 4 + 8) {
            const nb = this.buckets.get(this.key(c.nx.e, c.nx.fwd, this.laneFor(c.nx.e, c.lane))), full = nb && nb[0].v < 2 && nb[0].p - nb[0].len < end.clear * 0.6 + c.len;
            if (c.held < 20 && full || GiveWay.wait(end, c.note, c.held || 0)) {
              if (to < gap) { gap = Math.max(0.1, to); dv = c.v; }
              if (c.v < 0.5) c.held = (c.held || 0) + h;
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
          c.was = { e: c.e, fwd: c.fwd }; c.held = 0;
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
    const e = City.edges[key >> 1], fwd = !!(key & 1), end = fwd ? e.b : e.a, stopP = e.len - Signals.line(end, key);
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
    const M = this.meshes, q = {}, col = new THREE.Color(), cam = App.camera.position, NEAR = 260 * 260;
    for (const k in M) { M[k].n = 0; M[k].recolor = false; }
    for (const c of this.cars) {
      if (c.e.tunnel) continue;
      const e = c.e;
      e.poly.at(c.fwd ? c.p : e.len - c.p, q);
      const dx = c.fwd ? q.dx : -q.dx, dz = c.fwd ? q.dz : -q.dz, o = this.laneOff(e, c.lane);
      const m = M[(q.x - cam.x) ** 2 + (q.y - cam.y) ** 2 + (q.z - cam.z) ** 2 < NEAR ? c.shape : 'far'], n = m.n, k = n * 16, A = m.instanceMatrix.array, C = m.instanceColor.array;
      if (n >= this.MAX) continue;
      // turned about the vertical to face (dx, dz), written straight into the instance buffer
      A[k] = dx; A[k + 1] = 0; A[k + 2] = dz; A[k + 3] = 0;
      A[k + 4] = 0; A[k + 5] = 1; A[k + 6] = 0; A[k + 7] = 0;
      A[k + 8] = -dz; A[k + 9] = 0; A[k + 10] = dx; A[k + 11] = 0;
      A[k + 12] = q.x - dz * o; A[k + 13] = q.y; A[k + 14] = q.z + dx * o; A[k + 15] = 1;
      // (colours only when a different car is in this slot)
      if (m.slot[n] !== c) { m.slot[n] = c; col.setHex(c.col); C[n * 3] = col.r; C[n * 3 + 1] = col.g; C[n * 3 + 2] = col.b; m.recolor = true; }
      m.n++;
    }
    for (const k in M) { const m = M[k]; m.count = m.n; m.instanceMatrix.needsUpdate = true; if (m.recolor) m.instanceColor.needsUpdate = true; }
  },
};

// the traffic lights you see: a pole at the kerb of every way into a junction, its lamps lit as they are
const Lights = {
  build(scene) {
    this.items = [];
    const tiles = new Map();
    for (const c of Signals.ctls) for (const a of c.appr) {
      const e = a.e, n = a.node, back = Signals.line(n, a.key), u = clamp(a.inFwd ? e.len - back : back, 0, e.len), q = e.poly.at(u);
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
