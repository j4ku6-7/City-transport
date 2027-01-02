'use strict';
// Drawing the network: track, wires and poles, priority lanes, stops and platforms, line ribbons,
// vehicles, and people waiting at stops.

const Render = {
  init(scene) {
    this.scene = scene;
    this.group = new THREE.Group(); scene.add(this.group);
    this.vehGroup = new THREE.Group(); scene.add(this.vehGroup);
    this.lineGroup = new THREE.Group(); scene.add(this.lineGroup);
    this.ohGroup = new THREE.Group(); scene.add(this.ohGroup); this.ohKey = null; this.ohEdit = null;
    this.version = -1; this.lineWidth = 4; this.linesV = -1; this.showLines = true;
    this.materials();
    this.vehMeshes = new Map();
    // people waiting at stops
    const pg = new THREE.CylinderGeometry(0.25, 0.3, 1.7, 6); pg.translate(0, 0.85, 0);
    this.people = new THREE.InstancedMesh(pg, new THREE.MeshLambertMaterial({ color: 0xffffff }), 6000);
    this.people.count = 0; this.people.frustumCulled = false;
    scene.add(this.people);
    this.peopleTimer = 0;
  },
  // the materials (also for the garage, which shows the vehicles before any city is open)
  materials() {
    this.mats = {
      rail: new THREE.MeshLambertMaterial({ color: 0x9a9ea4, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -8 }),
      bed: new THREE.MeshLambertMaterial({ color: 0x6f6e6c, polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -6 }),
      trackGrass: new THREE.MeshLambertMaterial({ color: 0x7f9a62, polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -6 }),
      lane: new THREE.MeshBasicMaterial({ color: 0xb4483a, transparent: true, opacity: 0.6, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -6 }),
      wire: new THREE.LineBasicMaterial({ vertexColors: true }),
      pole: new THREE.MeshLambertMaterial({ color: 0x5d6670 }),
      shelter: new THREE.MeshLambertMaterial({ color: 0x3b4a5c }),
      glass: new THREE.MeshLambertMaterial({ color: 0xa8d0e6, transparent: true, opacity: 0.55 }),
      platform: new THREE.MeshLambertMaterial({ color: 0xbab3a8 }),
      dark: new THREE.MeshLambertMaterial({ color: 0x27313c }),
      roof: new THREE.MeshLambertMaterial({ color: 0xeeeeea }),
      under: new THREE.MeshLambertMaterial({ color: 0x3a3a3a }),
    };
    this.colorMats = new Map();
  },

  colorMat(c) {
    let m = this.colorMats.get(c);
    if (!m) this.colorMats.set(c, m = new THREE.MeshLambertMaterial({ color: c }));
    return m;
  },

  // a flat strip along points [{x,y,z}], shifted sideways by `off`, `w` wide, `lift` above them
  // drape: each edge of the strip on the ground beneath it (as the streets are), except points marked fix (bridges)
  ribbon(pts, off, w, lift, pos, idx, drape = false) {
    const n = pts.length;
    if (n < 2) return;
    const base = pos.length / 3;
    for (let i = 0; i < n; i++) {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
      let dx = b.x - a.x, dz = b.z - a.z; const L = Math.hypot(dx, dz) || 1; dx /= L; dz /= L;
      const rx = -dz, rz = dx, o = typeof off === 'function' ? off(i) : off;
      const p = pts[i], x1 = p.x + rx * (o - w / 2), z1 = p.z + rz * (o - w / 2), x2 = p.x + rx * (o + w / 2), z2 = p.z + rz * (o + w / 2);
      const dr = drape && !p.fix;
      pos.push(x1, (dr ? Math.max(p.y, Terrain.height(x1, z1)) : p.y) + lift, z1, x2, (dr ? Math.max(p.y, Terrain.height(x2, z2)) : p.y) + lift, z2);
    }
    for (let i = 0; i < n - 1; i++) {
      const a = base + 2 * i;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  },
  // a face down from a strip's edge (off: sideways from the points), from top above them to deep below, seen from both sides
  skirt(pts, off, top, deep, pos, idx) {
    for (let f = 0; f < 2; f++) {
      const base = pos.length / 3;
      pts.forEach((p, i) => {
        const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], L = Math.hypot(b.x - a.x, b.z - a.z) || 1;
        const x = p.x - (b.z - a.z) / L * off, z = p.z + (b.x - a.x) / L * off;
        pos.push(x, p.y + top, z, x, p.y - deep, z);
      });
      for (let i = 0; i < pts.length - 1; i++) { const k = base + 2 * i; if (f) idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); else idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3); }
    }
  },
  meshOf(pos, idx, mat) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx); g.computeVertexNormals();
    return new THREE.Mesh(g, mat);
  },
  // the edge's points, densified so ribbons follow the ground
  edgePts(e) { return OH.edgePts(e); },
  // a polyline with a point every `step` metres, on the ground (or keeping its own heights, on a bridge)
  densify(P, step, keepY = false) {
    const out = [];
    for (let i = 0; i < P.length - 1; i++) {
      const a = P[i], b = P[i + 1], n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / step));
      for (let k = 0; k < n; k++) {
        const t = k / n, x = lerp(a.x, b.x, t), z = lerp(a.z, b.z, t);
        out.push({ x, z, y: keepY ? lerp(a.y, b.y, t) : Terrain.height(x, z) });
      }
    }
    const l = P[P.length - 1]; out.push({ x: l.x, y: keepY ? l.y : Terrain.height(l.x, l.z), z: l.z });
    return out;
  },

  // New track, as one network: each street's pair of tracks (a single one down a tram-only way) stops short of a
  // junction, and curves join every pair of streets a tram can turn between, on the right-hand track each way,
  // just as the trams drive it (into the real tracks too, where new track meets them). On the ground it is laid
  // on the ground point by point, as the streets are.
  newTrack(lay) {
    const TRIM = 7, isT = (e) => !e.tunnel && Net.has.track(e);
    const fixed = (e, pts) => (e.bridge ? pts.map((p) => ({ ...p, fix: true })) : pts);
    // the point d metres along pts, with the direction there
    const along = (pts, d) => {
      let i = 0, acc = 0;
      for (; i < pts.length - 2; i++) { const l = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].z - pts[i].z); if (acc + l >= d) break; acc += l; }
      const a = pts[i], b = pts[i + 1], l = Math.hypot(b.x - a.x, b.z - a.z) || 1, t = clamp((d - acc) / l, 0, 1);
      return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), z: lerp(a.z, b.z, t), ux: (b.x - a.x) / l, uz: (b.z - a.z) / l };
    };
    // pts from d0 to d1 metres along
    const cut = (pts, d0, d1) => {
      const out = [along(pts, d0)];
      let acc = 0;
      for (let i = 1; i < pts.length - 1; i++) {
        acc += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
        if (acc > d0 + 0.3 && acc < d1 - 0.3) out.push(pts[i]);
      }
      out.push(along(pts, d1));
      return out.map(({ x, y, z }) => ({ x, y, z }));
    };
    // turns: laid with the Track tool, and taken by the tram lines
    const turns = new Set(Net.turns);
    for (const l of Net.lines) if (l.mode === 'tram') for (const d of l.dirs || []) for (let i = 1; i < d.spans.length; i++) if (d.spans[i].e !== d.spans[i - 1].e) turns.add(Net.turnKey(d.spans[i - 1].e, d.spans[i].e));
    const nodes = new Set();
    for (const id of Net.track.keys()) { const e = City.edges[id]; if (!e.tunnel && !e.track0) { nodes.add(e.a); nodes.add(e.b); } }
    const trim = new Map();         // `${edge id}:${node id}` -> how far short of that node its track stops
    for (const n of nodes) {
      const arms = [];
      for (const j of n.adj) {
        if (!isT(j.e) || j.e.a === j.e.b || arms.some((a) => a.e === j.e)) continue;
        let pts = this.edgePts(j.e); if (!j.fwd) pts = [...pts].reverse();
        const t = Math.min(TRIM, j.e.len * 0.4);
        arms.push({ e: j.e, pts, t, m: Net.rails(j.e), P: along(pts, t), G: j.e.cls === TRAMWAY ? 0 : TRACK_GAP });
      }
      if (arms.length < 2) continue;
      for (const a of arms) if (arms.some((b) => b !== a && a.m & b.m)) trim.set(`${a.e.id}:${n.id}`, a.t);
      // which streets are joined here: a bend joins its two; at a junction the track runs straight on, and turns
      // where it was laid turning or a tram line turns; a stub that would join nothing joins all it can
      const pairs = new Set(), key = (A, B) => arms.indexOf(A) * 64 + arms.indexOf(B);
      const join = (A, B) => { if (A.m & B.m && !(A.e.track0 && B.e.track0)) { pairs.add(key(A, B)); pairs.add(key(B, A)); } };
      const dot = (A, B) => A.P.ux * B.P.ux + A.P.uz * B.P.uz;
      if (arms.length === 2) join(arms[0], arms[1]);
      else {
        const straight = (A) => arms.reduce((b, B) => (B !== A && A.m & B.m && dot(A, B) < -0.7 && (!b || dot(A, B) < dot(A, b)) ? B : b), null);
        for (const A of arms) { const B = straight(A); if (B && straight(B) === A) join(A, B); }
        for (const A of arms) for (const B of arms) if (A !== B && turns.has(Net.turnKey(A.e, B.e))) join(A, B);
        for (const A of arms) {
          if (A.e.track0 || arms.some((B) => pairs.has(key(A, B)))) continue;
          for (const B of arms) if (B !== A && dot(A, B) < 0.6) join(A, B);
        }
      }
      // the track a tram takes out of arm a (coming in) or into arm a (going out): on the real track where
      // that street has one, otherwise beside the street's middle, on the right
      // (g: the one gauge the two share, if it's only one: its rails lie a little to the side where the street has both)
      const end = (a, out, g) => {
        const dx = out ? a.P.ux : -a.P.ux, dz = out ? a.P.uz : -a.P.uz, sh = Net.railShift(a.e, g);
        if (a.e.track0) { const pr = City.trackPair(a.P.x, a.P.z, dx, dz); if (pr) return { x: pr[1].x - dz * sh, y: pr[1].y, z: pr[1].z + dx * sh }; }
        return { x: a.P.x - dz * (a.G + sh), y: a.P.y, z: a.P.z + dx * (a.G + sh) };
      };
      for (const A of arms) for (const B of arms) {
        if (!pairs.has(key(A, B))) continue;
        const m2 = A.m & B.m, g = m2 === ALL_GAUGES ? 0 : GAUGES[m2 - 1], S = end(A, false, g), E = end(B, true, g), k = Math.hypot(E.x - S.x, E.z - S.z) * 0.4;
        const c1 = { x: S.x - A.P.ux * k, z: S.z - A.P.uz * k }, c2 = { x: E.x - B.P.ux * k, z: E.z - B.P.uz * k };
        const fix = A.e.bridge || B.e.bridge, m = Math.max(4, Math.ceil(Math.hypot(E.x - S.x, E.z - S.z) / 1.5)), pts = [];
        for (let i = 0; i <= m; i++) {
          const t = i / m, u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
          pts.push({ x: a * S.x + b * c1.x + c * c2.x + d * E.x, y: lerp(S.y, E.y, t), z: a * S.z + b * c1.z + c * c2.z + d * E.z, fix });
        }
        lay(pts, 0, false, true, m2);
      }
    }
    for (const id of Net.track.keys()) {
      const e = City.edges[id];
      if (e.tunnel || e.track0) continue;
      const pts = this.edgePts(e), ta = trim.get(`${e.id}:${e.a.id}`) || 0, tb = trim.get(`${e.id}:${e.b.id}`) || 0;
      const run = fixed(e, ta || tb ? cut(pts, ta, e.len - tb) : pts);
      if (e.cls === TRAMWAY) lay(run, 0, true, true, Net.rails(e));
      else for (const side of [-1, 1]) lay(run, side * TRACK_GAP, false, true, Net.rails(e), side);
    }
  },

  // ---------- infrastructure: rebuilt when the network changes ----------
  rebuild() {
    // the overhead wire: redrawn on its own when poles change, and coloured by the check while being edited
    const key = `${Net.version}:${OH.version}:${this.ohEdit ? this.ohEdit.run : ''}`;
    if (key !== this.ohKey) {
      this.ohKey = key;
      for (const c of [...this.ohGroup.children]) { this.ohGroup.remove(c); c.geometry && c.geometry.dispose(); }
      this.catenary();
    }
    if (this.version === Net.version) return;
    this.version = Net.version;
    for (const c of [...this.group.children]) { this.group.remove(c); c.geometry && c.geometry.dispose(); }
    // track (real tracks already in the street, and new)
    // track: the real tracks just as they lie, and new track down the middle of the street (its rails
    // 1 m or 1.435 m apart, or three rails for both, set in a concrete strip in the street or in grass on a track of its own)
    const railP = [], railI = [], bedP = [], bedI = [], grassP = [], grassI = [];
    // (gauges: which it is for; dir: -1 for the track trams take against the way the points go)
    const base = Net.base() / 2000, rail = (pts, o, drape) => this.ribbon(pts, o, 0.12, 0.27, railP, railI, drape);
    const third = (pts, o, drape, dir) => rail(pts, o + dir * ((1000 + 1435 - Net.base()) / 1000 - base), drape);
    const lay = (pts, o, grass, drape = false, gauges = gaugeBit(Net.base()), dir = 1) => {
      if (grass) this.ribbon(pts, o, 3.0, 0.2, grassP, grassI, drape); else this.ribbon(pts, o, 2.5, 0.2, bedP, bedI, drape);
      const h = gauges === ALL_GAUGES ? base : GAUGES[gauges - 1] / 2000;
      rail(pts, o - h, drape); rail(pts, o + h, drape);
      if (gauges === ALL_GAUGES) third(pts, o, drape, dir);
    };
    const both = [...Net.track.keys()].some((id) => City.edges[id].track0 && Net.rails(City.edges[id]) === ALL_GAUGES);
    for (const t of City.trams || []) {
      if (t.tunnel) continue;
      const pts = t.bridge ? this.densify(t.pts, 4, true) : t.pts;
      // paved where it runs in or beside the road (streets, junctions, the ring inside a roundabout), grassed
      // where it has a strip of its own
      const paved = pts.map((p) => {
        if (t.bridge) return true;
        const ne = City.nearestEdge(p.x, p.z, 16, (e) => e.cls !== TRAMWAY && e.cls !== PED && !e.tunnel);
        return !!ne && ne.d < ne.e.width / 2 + 12;
      });
      for (let i = 0; i < pts.length - 1;) {
        let j = i + 1;
        while (j < pts.length - 1 && paved[j] === paved[i]) j++;
        const run = pts.slice(i, j + 1);
        lay(run, 0, !paved[i]);
        // (its sides down into the ground, where that falls away beside it)
        if (!t.bridge) for (const sd of [-1, 1]) this.skirt(run, sd * (paved[i] ? 1.25 : 1.5), 0.2, 1, ...(paved[i] ? [bedP, bedI] : [grassP, grassI]));
        i = j;
      }
      // the player's third rail in it, along the streets that have one, on the right of the way trams take it
      if (both) {
        const on = pts.map((p) => { const ne = City.nearestEdge(p.x, p.z, 16, (e) => e.track0 && !e.tunnel); return !!ne && Net.rails(ne.e) === ALL_GAUGES; });
        for (let i = 0; i < pts.length - 1; i++) {
          if (!on[i]) continue;
          let j = i + 1;
          while (j < pts.length - 1 && on[j]) j++;
          const run = pts.slice(i, j + 1), a = run[(run.length - 1) >> 1], b = run[((run.length - 1) >> 1) + 1], L = Math.hypot(b.x - a.x, b.z - a.z) || 1;
          const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2, pr = City.trackPair(mx, mz, (b.x - a.x) / L, (b.z - a.z) / L);
          const off = (q) => Math.hypot(q.x - mx, q.z - mz);
          third(run, 0, false, pr && off(pr[0]) < off(pr[1]) ? -1 : 1);
          i = j - 1;
        }
      }
    }
    this.newTrack(lay);
    if (bedP.length) this.group.add(this.meshOf(bedP, bedI, this.mats.bed));
    if (grassP.length) this.group.add(this.meshOf(grassP, grassI, this.mats.trackGrass));
    if (railP.length) this.group.add(this.meshOf(railP, railI, this.mats.rail));
    // priority lanes
    const lp = [], li = [];
    for (const id of Net.lane) {
      const e = City.edges[id], pts = this.edgePts(e), o = laneOffset(e);
      this.ribbon(pts, o, 3, 0.3, lp, li); this.ribbon(pts, -o, 3, 0.3, lp, li);
    }
    if (lp.length) this.group.add(this.meshOf(lp, li, this.mats.lane));
    // stops: a shelter on each side, platforms for trams
    for (const st of Net.stops.values()) this.group.add(this.stopMesh(st));
    this.linesV = -1;
  },

  // ---------- overhead lines ----------
  // The wire and its supports as OH (overhead.js) lays them out: two poles and a span wire, one pole with a bracket
  // arm, or a span wire between anchors on the walls; hangers carry the contact wires down from the span or arm.
  catenary() {
    const wp = [], wc = [], poles = [], arms = [], anchors = [], used = new Map();
    const BLACK = [0.17, 0.17, 0.17], LEVEL = [[0.2, 0.85, 0.35], [1, 0.62, 0.1], [1, 0.2, 0.2]];
    const seg = (a, b, c = BLACK) => { wp.push(...a, ...b); wc.push(...c, ...c); };
    // one pole per spot, shared by supports of runs that meet there
    const MERGE = 5.5, cell = (v) => Math.floor(v / MERGE);
    const pole = (x, y, z, h) => {
      const gx = cell(x), gz = cell(z);
      for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
        for (const p of used.get(`${gx + dx},${gz + dz}`) || []) if (Math.hypot(p[0] - x, p[2] - z) < MERGE) { p[3] = Math.max(p[3], h); return p; }
      }
      const p = [x, y, z, h], k = `${gx},${gz}`;
      if (!used.has(k)) used.set(k, []);
      used.get(k).push(p); poles.push(p); return p;
    };
    const edit = this.ohEdit;              // the run open in the pole editor: its wire coloured by the check
    for (const run of OH.runs()) {
      const sups = OH.supports(run), anc = OH.anchors(run, sups);
      const chk = edit && edit.run === run.id ? OH.check(run) : null;
      for (const pts of OH.wires(run, anc)) {
        for (let i = 0; i < pts.length - 1; i++) {
          const a = pts[i], b = pts[i + 1];
          seg([a.x, a.y, a.z], [b.x, b.y, b.z], chk ? LEVEL[chk.spans[a.span] ? chk.spans[a.span].level : 0] : BLACK);
        }
      }
      for (const { p, s } of sups) {
        const q = OH.at(run, s), offs = OH.offsets(run, q), top = q.y + p.h + 0.8;
        const ground = (x, z) => q.bridge ? q.y : Terrain.height(x, z);
        const bad = chk && chk.sups.get(p), col = bad ? LEVEL[bad.level] : BLACK;
        const hang = offs.map((o, w) => { const [x, z] = OH.wirePoint(run, s, w, q); return [x, top, z]; });
        offs.forEach((o, i) => seg(hang[i], [hang[i][0], q.y + p.h, hang[i][2]], col));
        if (p.type === 'arm') {
          // one pole on the right with a bracket arm out over the wires, and a stay holding the arm up
          const px = q.x + q.rx * q.half, pz = q.z + q.rz * q.half, P = pole(px, ground(px, pz), pz, p.h + 1.6);
          const far = Math.min(...offs) - 0.4, ex = q.x + q.rx * far, ez = q.z + q.rz * far;
          arms.push([P[0], top, P[2], ex, top, ez]);
          seg([P[0], q.y + p.h + 1.5, P[2]], [lerp(P[0], ex, 0.6), top, lerp(P[2], ez, 0.6)], col);
        } else {
          // a span wire across, from two poles or from anchors on the walls either side
          let L, R;
          const w = p.type === 'wall' ? OH.wallsAt(q) : null;
          if (p.type === 'wall') {
            const dl = w ? w.l : q.half, dr = w ? w.r : q.half;
            L = [q.x - q.rx * dl, top + 0.6, q.z - q.rz * dl]; R = [q.x + q.rx * dr, top + 0.6, q.z + q.rz * dr];
            anchors.push(L, R);
          } else {
            const lx = q.x - q.rx * q.half, lz = q.z - q.rz * q.half, rx = q.x + q.rx * q.half, rz = q.z + q.rz * q.half;
            const pl = pole(lx, ground(lx, lz), lz, p.h + 1.6), pr = pole(rx, ground(rx, rz), rz, p.h + 1.6);
            L = [pl[0], q.y + p.h + 1.2, pl[2]]; R = [pr[0], q.y + p.h + 1.2, pr[2]];
          }
          const chain = [L, ...hang, R];
          for (let i = 0; i < chain.length - 1; i++) seg(chain[i], chain[i + 1], col);
        }
      }
    }
    if (wp.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(wp, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(wc, 3));
      this.ohGroup.add(new THREE.LineSegments(g, this.mats.wire));
    }
    const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), V = new THREE.Vector3(), S = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0);
    if (poles.length) {
      const pg = new THREE.CylinderGeometry(0.12, 0.17, 1, 6); pg.translate(0, 0.5, 0);
      const im = new THREE.InstancedMesh(pg, this.mats.pole, poles.length);
      poles.forEach(([x, y, z, h], i) => { M.compose(V.set(x, y, z), Q.identity(), S.set(1, h, 1)); im.setMatrixAt(i, M); });
      this.ohGroup.add(im);
    }
    if (arms.length) {
      const im = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.12, 0.12), this.mats.pole, arms.length);
      arms.forEach(([x0, y0, z0, x1, y1, z1], i) => {
        Q.setFromAxisAngle(Y, Math.atan2(-(z1 - z0), x1 - x0));
        M.compose(V.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2), Q, S.set(Math.hypot(x1 - x0, z1 - z0), 1, 1));
        im.setMatrixAt(i, M);
      });
      this.ohGroup.add(im);
    }
    if (anchors.length) {
      // wall rosettes: a small plate on the facade
      const im = new THREE.InstancedMesh(new THREE.BoxGeometry(0.35, 0.35, 0.35), this.mats.dark, anchors.length);
      anchors.forEach(([x, y, z], i) => { M.makeTranslation(x, y, z); im.setMatrixAt(i, M); });
      this.ohGroup.add(im);
    }
  },
  side(pts, i, o) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    let dx = b.x - a.x, dz = b.z - a.z; const L = Math.hypot(dx, dz) || 1; dx /= L; dz /= L;
    return { x: pts[i].x - dz * o, y: pts[i].y, z: pts[i].z + dx * o };
  },

  // where a stop's shelters stand: either side of a two-way street, only the right-hand kerb of a one-way one
  // (one carriageway of a dual carriageway: the traffic on it all goes the same way)
  stopSides(st) {
    const e = st.e;
    if (st.platform) return { sides: [-1, 1], o: laneOffset(e) + 2.6 };
    // (on a deck with no pavement: on its edge strip)
    const pave = e.cls >= 2 && e.cls <= 7 && !(e.oneway && e.cls <= 3);
    return { sides: e.oneway ? [1] : [-1, 1], o: e.bridge && !pave ? e.width / 2 - 0.1 : Math.max(laneOffset(e) + 2.4, e.width / 2 + 1.1) };
  },
  // how high one stands at (x, z) beside or on street e, s along it: on its pavement where it has one there
  standY(e, s, side, x, z) {
    const y = e.bridge ? e.poly.at(s).y : Math.max(City.profY(e, s), Terrain.height(x, z));
    return y + ((e.paves || []).some(([d, a, b]) => d === side && s >= a && s <= b) ? 0.3 : 0.15);
  },
  stopMesh(st) {
    const g = new THREE.Group(), e = st.e, q = e.poly.at(st.s), { sides, o } = this.stopSides(st);
    const ang = Math.atan2(-q.dz, q.dx);
    for (const side of sides) {
      const x = q.x - q.dz * o * side, z = q.z + q.dx * o * side, y = this.standY(e, st.s, side, x, z);
      const s = new THREE.Group();
      s.position.set(x, y, z); s.rotation.y = ang + (side < 0 ? Math.PI : 0);
      if (st.platform) {
        const pl = new THREE.Mesh(new THREE.BoxGeometry(26, 0.35, 2.4), this.mats.platform);
        pl.position.set(0, 0.17, -0.7); s.add(pl);
      }
      const lift = st.platform ? 0.35 : 0;
      const roof = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.12, 1.7), this.mats.shelter); roof.position.set(0, lift + 2.6, 0.2); s.add(roof);
      const back = new THREE.Mesh(new THREE.BoxGeometry(4.2, 2.4, 0.06), this.mats.glass); back.position.set(0, lift + 1.35, 0.95); s.add(back);
      for (const px of [-2, 2]) { const p = new THREE.Mesh(new THREE.BoxGeometry(0.1, 2.6, 0.1), this.mats.shelter); p.position.set(px, lift + 1.3, 0.9); s.add(p); }
      const sign = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.7, 0.7), this.colorMat(0x1f6feb)); sign.position.set(2.6, lift + 2.9, -0.4); s.add(sign);
      const sp = new THREE.Mesh(new THREE.BoxGeometry(0.08, 3.2, 0.08), this.mats.pole); sp.position.set(2.6, lift + 1.6, -0.4); s.add(sp);
      g.add(s);
    }
    g.userData.stop = st;
    return g;
  },

  // ---------- line ribbons: each line in its colour, side by side where they share a street ----------
  drawLines(width) {
    if (this.linesV === Net.version && Math.abs(width - this.lineWidth) / this.lineWidth < 0.25) return;
    this.linesV = Net.version; this.lineWidth = width;
    for (const c of [...this.lineGroup.children]) { this.lineGroup.remove(c); c.geometry.dispose(); }
    // far out the ground is drawn coarser than the streets, and would cover stretches of line: there the lines go over
    // everything, as on a map; nearer they're lifted with their width, so the street surfaces don't cut into them
    const onTop = width >= 8, lift = 0.5 + width * 0.3;
    const slots = new Map();
    for (const l of Net.lines) for (const d of l.dirs || []) for (const sp of d.spans) {
      let a = slots.get(sp.e.id); if (!a) slots.set(sp.e.id, a = []);
      if (!a.includes(l.id)) a.push(l.id);
    }
    for (const l of Net.lines) {
      if (!l.dirs) continue;
      const pos = [], idx = [], tram = VEHICLES[l.model].mode === 'tram';
      for (const d of l.dirs) {
        const pts = d.poly.pts, cum = d.poly.cum;
        let k = 0;
        const off = (i) => {
          while (k < d.spans.length - 1 && d.spans[k].s1 < cum[i]) k++;
          const a = slots.get(d.spans[k].e.id) || [l.id];
          // trams already run on their track, off the street centre: keep the ribbon right beside it
          return width * 0.55 + a.indexOf(l.id) * width * 1.05 - (tram ? 0 : laneOffset(d.spans[k].e) * 0.6);
        };
        this.ribbon(pts, off, width, lift, pos, idx);
      }
      const m = this.meshOf(pos, idx, new THREE.MeshBasicMaterial({ color: l.color, transparent: true, opacity: 0.9, depthWrite: false, depthTest: !onTop,
        polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -6 }));
      m.renderOrder = 3; m.userData.line = l;
      this.lineGroup.add(m);
    }
    this.lineGroup.visible = this.showLines;
  },
  highlight(line) {
    for (const m of this.lineGroup.children) m.material.opacity = !line || m.userData.line === line ? 0.9 : 0.25;
  },

  // ---------- vehicles ----------
  POLE_BASE: 5.0,                  // a trolleybus's poles stand this far from its back end
  // the pieces the bodies are made of: a box, or a solid from one outline up to another above it (a tram's nose,
  // a roof curving down at the ends), each coloured in itself (hex) or left for the paint, which takes the line's
  // colour; then all of a body's pieces made one geometry
  vcolor(g, hex) {
    const c = this._vc || (this._vc = new THREE.Color());
    c.setHex(hex);
    const a = new Float32Array(g.attributes.position.count * 3);
    for (let j = 0; j < a.length; j += 3) { a[j] = c.r; a[j + 1] = c.g; a[j + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    return g;
  },
  vbox(to, sx, sy, sz, x, y, z, hex) {
    const g = new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z);
    if (hex !== undefined) this.vcolor(g, hex);
    to.push(g);
  },
  // (a and b: lists of [x, z] round a convex outline, as many in each, each corner of b over its own in a)
  vloft(to, a, y0, b, y1, hex) {
    const n = a.length, P = [];
    const tri = (p, py, q, qy, r, ry) => P.push(p[0], py, p[1], q[0], qy, q[1], r[0], ry, r[1]);
    for (let k = 0; k < n; k++) {
      const k1 = (k + 1) % n;
      tri(a[k], y0, a[k1], y0, b[k1], y1); tri(a[k], y0, b[k1], y1, b[k], y1);
    }
    for (let k = 1; k < n - 1; k++) { tri(b[0], y1, b[k], y1, b[k + 1], y1); tri(a[0], y0, a[k + 1], y0, a[k], y0); }
    // (every face turned outwards, away from the middle of the solid)
    let mx = 0, my = 0, mz = 0;
    for (let j = 0; j < P.length; j += 3) { mx += P[j]; my += P[j + 1]; mz += P[j + 2]; }
    mx /= P.length / 3; my /= P.length / 3; mz /= P.length / 3;
    for (let j = 0; j < P.length; j += 9) {
      const ux = P[j + 3] - P[j], uy = P[j + 4] - P[j + 1], uz = P[j + 5] - P[j + 2], wx = P[j + 6] - P[j], wy = P[j + 7] - P[j + 1], wz = P[j + 8] - P[j + 2];
      const fx = (P[j] + P[j + 3] + P[j + 6]) / 3 - mx, fy = (P[j + 1] + P[j + 4] + P[j + 7]) / 3 - my, fz = (P[j + 2] + P[j + 5] + P[j + 8]) / 3 - mz;
      if ((uy * wz - uz * wy) * fx + (uz * wx - ux * wz) * fy + (ux * wy - uy * wx) * fz < 0) for (let q = 3; q < 6; q++) { const t = P[j + q]; P[j + q] = P[j + q + 3]; P[j + q + 3] = t; }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    g.computeVertexNormals();
    if (hex !== undefined) this.vcolor(g, hex);
    to.push(g);
  },
  vmerge(list) {
    const pos = [], nor = [], col = [];
    for (const g0 of list) {
      const g = g0.index ? g0.toNonIndexed() : g0;
      pos.push(...g.attributes.position.array); nor.push(...g.attributes.normal.array);
      if (g.attributes.color) col.push(...g.attributes.color.array);
      if (g !== g0) g.dispose();
      g0.dispose();
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    if (col.length) out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    out.userData.shared = true;
    return out;
  },

  // a bus or trolleybus section, as the real one is built: 2.55 m wide, the side panels in the line's colour under
  // the window band, the white roof with what's on it; the windscreen and the destination display, the doors on the
  // kerb side, wheels where the axles are. Two geometries a section (the paint, coloured by the line, and the rest,
  // coloured in itself), made once a model and shared; how the body looks: BOX_LOOKS[T.look], or SOR's NB City
  busGeo(key, T, i) {
    const k = key + ':' + i, cache = this._busGeo || (this._busGeo = new Map());
    if (cache.has(k)) return cache.get(k);
    // (doors and axles in metres back from the front of the whole bus)
    const P = this.BOX_LOOKS[T.look || 'sorNB'], n = T.sections, secs = T.secs || [T.len], L = secs[i], front = i === 0, rear = i === n - 1;
    const gap = n > 1 ? (T.len - secs.reduce((a, b) => a + b, 0)) / (n - 1) : 0, x0 = secs.slice(0, i).reduce((a, b) => a + b + gap, 0) + L / 2;
    const own = (list) => list.map((d) => x0 - d).filter((x) => Math.abs(x) < L / 2);
    // (round at the corners by r, the middle standing out by bow)
    const plan = (r, bow) => { const k = 1 - r / (P.W / 2); return [[r + bow, 1], [r * 0.5 + bow, 1 - (1 - k) * 0.13], [r * 0.13 + bow, 1 - (1 - k) * 0.5], [bow * 0.9, k], [bow * 0.4, k * 0.6], [0, 0]]; };
    const FLAT = [[0, 1], [0, 0]], { paint, rest, box, lv, side, sides, lay2, discs } = this.vbody(P, L, front ? plan(...P.nose) : FLAT, rear ? plan(...P.tail) : FLAT, front, false);
    const hw = P.W / 2, H = P.lv[P.lv.length - 1][0], m = n - 1, doors = own(T.doorsAt || P.doors[m]), axles = own(P.axles[m]);
    sides([[1, doors], [-1, []]], rear ? 0.5 - L / 2 : 0.12 - L / 2, front ? L / 2 - P.nose[0] - 0.25 : L / 2 - 0.12);
    if (front) { lay2(1, P.face); discs(1, P.lamps || []); }
    if (rear) lay2(-1, [...(T.mode === 'trolley' ? P.back.map((q) => (q[4] === 'G' ? q.slice(0, 7) : q)) : P.back), ...(T.mode === 'bus' && !T.electric ? [[-0.85, 0.85, 0.66, 1.2, 'K', 0.012, 0.03]] : [])]);
    if (rear) discs(-1, P.tails || []);
    for (const x of axles) for (const z of [-1, 1]) {
      rest.push(this.vcolor(new THREE.CircleGeometry(0.6, 16, 0, Math.PI).rotateY(z < 0 ? Math.PI : 0).translate(x, 0.5, z * (hw + 0.012)), 0x121518));
      rest.push(this.vcolor(new THREE.CylinderGeometry(0.5, 0.5, 0.3, 16).rotateX(Math.PI / 2).translate(x, 0.5, z * (hw - 0.13)), 0x161616));
      rest.push(this.vcolor(new THREE.CylinderGeometry(0.26, 0.26, 0.31, 12).rotateX(Math.PI / 2).translate(x, 0.5, z * (hw - 0.13)), 0x9a9a9a));
    }
    box('D', L - 1.2, 0.2, P.W - 0.5, 0, P.foot - 0.05, 0);                       // (underneath, between the wheels)
    if (front) for (const z of [-1, 1]) {
      const x = L / 2 - lv(2.4)[1] - P.nose[0] - P.nose[1] + 0.1;
      box('D', 0.06, 0.05, 0.3, x + 0.06, 2.42, z * (hw + 0.1)); box('D', 0.08, 0.4, 0.2, x + 0.1, 2.2, z * (hw + 0.24));
    }
    if (!front) box('D', gap + 0.1, H - 0.62, P.W - 0.12, L / 2 + gap / 2, (0.5 + H) / 2, 0);   // the bellows
    // on the roof, metres from the section's middle: hatches to open, or air conditioning; an electric one's batteries;
    // a trolleybus's gear ahead of its poles: on an old articulated one these stand at the back of the front section
    // (pole: where; otherwise vehicleMesh puts them on the last section)
    const pod = (a, b, w, h) => { const q = (e) => [[b - e, w / 2 - e], [b - e, e - w / 2], [a + e, e - w / 2], [a + e, w / 2 - e]]; this.vloft(rest, q(0), H - 0.03, q(0.2), H + h, 0xdedfdc); };
    const old = T.mode === 'trolley' && P.folding, pole = old && front ? (m ? 0.7 - L / 2 : this.POLE_BASE - L / 2) : undefined;
    if (old) { if (front) { box('R', L / 2 - 1.6 - (pole + 0.5), 0.3, 1.7, (L / 2 - 1.6 + pole + 0.5) / 2, H + 0.14, 0); box('D', 0.6, 0.3, 1.2, pole, H + 0.15, 0); } }
    else if (T.mode === 'trolley') { const b = this.POLE_BASE - L / 2; if (front && P.ac) pod(L / 2 - 5.4, L / 2 - 2.6, 1.8, 0.26); if (rear) { if (P.ac) pod(0.5 - L / 2, b + 0.3, 2.1, 0.4); box('D', 0.6, 3.5 - H, 1.2, b, (3.5 + H) / 2, 0); } }
    else if (T.electric) pod(rear ? 1.6 - L / 2 : 0.4 - L / 2, front ? L / 2 - 2.0 : L / 2 - 0.6, 2.1, 0.3);
    else if (P.ac) { if (front) pod(L / 2 - 5.2, L / 2 - 2.6, 1.8, 0.26); }
    else for (const x of L > 9 ? [L * 0.28, 0, -L * 0.28] : [L * 0.2, -L * 0.2]) box('W', 0.7, 0.1, 0.7, x, H + 0.03, 0);
    // (a diesel's engine tower, on the left at the back)
    if (rear && P.tower && T.mode === 'bus') side('P', -1, 0.1 - L / 2, 1.5 - L / 2, P.win[0] - 0.08, P.win[1] + 0.08, 0.014);
    const res = { paint: this.vsmooth(this.vmerge(paint)), rest: this.vsmooth(this.vmerge(rest)), L, pole };
    cache.set(k, res);
    return res;
  },
  // the buses and trolleybuses, measured on photos and to their makers' dimensions, written as the trams are (see
  // TRAM_LOOKS); nose, tail: [how round the corners are, how far the middle stands out];
  // axles, doors: metres back from the front, on a solo bus, on an articulated one and on one in three sections; leaf:
  // the folding doors' colour; ac: air conditioning; tower: an engine tower in the paint at the back
  BOX_LOOKS: {
    karosa: {                                                          // Karosa B 732: four round lamps in a black band
      W: 2.5, foot: 0.34, axles: [[2.46, 8.06]], doors: [[1.0, 5.3, 9.65]], door: [0.36, 2.72], folding: true, leaf: 'W', nose: [0.1, 0.03], tail: [0.1, 0.02],
      lv: [[0.34, 0, 0.02], [1.42, 0, 0], [2.92, 0.02, 0.17], [3.02, 0.08, 0.24], [3.08, 0.3, 0.5]],
      bands: [[0.94, 'P'], [1.42, 'W'], [1.62, 'P'], [3.08, 'W']], win: [1.66, 2.68, 1.42, 0.05],
      face: [[-1.17, 1.17, 1.42, 2.95, 'K', 0.008, 0.05], [-1.11, 1.11, 1.48, 2.9, 'G', 0.014, 0.04], [-0.05, 0.95, 2.64, 2.84, 'W', 0.018], [0, 0.9, 2.67, 2.81, 'A', 0.022], [-1.18, 1.18, 0.93, 1.34, 'P', 0.012], [0.98, 1.08, 1.06, 1.22, 'A', 0.02],
        [-0.86, 0.3, 1.08, 1.24, 'D', 0.018], [-1.13, 1.13, 0.64, 0.93, 'K', 0.014], [-0.42, 0.42, 0.72, 0.84, 'D', 0.022], [-1.28, 1.28, 0.36, 0.62, 'P', 0.08], [0.5, 0.58, 0.36, 0.64, 'K', 0.09], [-0.26, 0.26, 0.43, 0.55, 'Y', 0.09]],
      lamps: [[0.97, 0.79, 0.085, 'L'], [0.64, 0.79, 0.085, 'L']],
      back: [[-0.95, 0.95, 1.68, 2.66, 'K', 0.008, 0.06], [-0.9, 0.9, 1.73, 2.61, 'G', 0.014, 0.05], [0.98, 1.16, 0.96, 1.4, 'T', 0.02], [-1.28, 1.28, 0.36, 0.6, 'P', 0.07], [-0.26, 0.26, 0.43, 0.55, 'Y', 0.08]],
    },
    karosa9: {                                                         // Karosa B 941: the big windscreen, the lamps in the bumper
      W: 2.5, foot: 0.32, axles: [[2.46, 8.06], [2.46, 8.06, 14.33]], doors: [[], [1.0, 5.3, 12.2, 16.1]], door: [0.34, 2.72], folding: true, leaf: 'W', nose: [0.13, 0.06], tail: [0.12, 0.03],
      lv: [[0.32, 0, 0.02], [1.45, 0, 0], [2.95, 0.02, 0.22], [3.05, 0.08, 0.3], [3.12, 0.3, 0.55]],
      bands: [[0.94, 'P'], [1.42, 'W'], [1.62, 'P'], [3.12, 'W']], win: [1.66, 2.7, 1.42, 0.06],
      face: [[-1.22, 1.22, 0.92, 1.5, 'W', 0.006], [-1.2, 1.2, 1.5, 2.98, 'K', 0.01, 0.07], [-1.13, 1.13, 1.56, 2.58, 'G', 0.016, 0.05], [-0.72, 0.72, 2.66, 2.88, 'A', 0.018], [-0.12, 0.8, 1.04, 1.07, 'K', 0.012], [-0.12, 0.8, 1.13, 1.16, 'K', 0.012],
        [-1.3, 1.3, 0.34, 0.9, 'P', 0.06], [-0.62, 0.62, 0.68, 0.84, 'K', 0.07], [0.7, 0.98, 0.7, 0.84, 'L', 0.075], [1.0, 1.24, 0.7, 0.82, 'A', 0.072], [-0.26, 0.26, 0.48, 0.6, 'Y', 0.07]],
      back: [[-1.0, 1.0, 1.66, 2.66, 'K', 0.008, 0.06], [-0.95, 0.95, 1.71, 2.61, 'G', 0.014, 0.05], [0.3, 0.8, 2.3, 2.54, 'A', 0.018, 0, 1], [1.0, 1.18, 0.66, 1.3, 'T', 0.02], [-1.28, 1.28, 0.32, 0.56, 'S', 0.05]],
    },
    ikarus: {                                                          // Ikarus 280: two rounded panes, the grille, the white bumper
      W: 2.5, foot: 0.34, axles: [[2.46, 7.86], [2.46, 7.86, 14.06]], doors: [[], [1.0, 6.0, 11.45, 15.7]], door: [0.36, 2.7], folding: true, nose: [0.16, 0.05], tail: [0.16, 0.05],
      lv: [[0.34, 0, 0.05], [0.7, 0, 0], [1.5, 0, 0], [2.92, 0.02, 0.14], [3.04, 0.1, 0.22], [3.1, 0.34, 0.5]],
      bands: [[1.52, 'P'], [3.1, 'W']], win: [1.58, 2.66, 1.35, 0.08],
      face: [[-1.22, 1.22, 1.52, 2.96, 'K', 0.008, 0.2], [-1.16, 1.16, 1.58, 2.9, 'G', 0.014, 0.17], [-0.035, 0.035, 1.56, 2.92, 'S', 0.022], [-0.95, -0.1, 2.62, 2.8, 'A', 0.02], [0.1, 0.95, 2.62, 2.8, 'A', 0.02], [0.92, 1.1, 1.14, 1.22, 'A', 0.02],
        [-1.14, 1.14, 0.7, 1.0, 'K', 0.014, 0.03], [-0.76, 0.76, 0.79, 0.81, 'S', 0.02], [-0.76, 0.76, 0.9, 0.92, 'S', 0.02], [-1.3, 1.3, 0.4, 0.64, 'W', 0.08], [0.5, 0.66, 0.38, 0.66, 'K', 0.09], [-0.26, 0.26, 0.46, 0.58, 'Y', 0.09]],
      lamps: [[0.95, 0.85, 0.1, 'L']],
      back: [[-1.0, 1.0, 1.62, 2.7, 'K', 0.008, 0.16], [-0.95, 0.95, 1.67, 2.65, 'G', 0.014, 0.14], [0.95, 1.15, 0.8, 1.2, 'T', 0.02], [-1.3, 1.3, 0.4, 0.62, 'W', 0.07], [-0.26, 0.26, 0.45, 0.57, 'Y', 0.08]],
    },
    tr14: {                                                            // Škoda 14Tr, 15Tr: the black-framed front, the sign in it
      W: 2.5, foot: 0.34, axles: [[2.3, 7.72], [2.3, 7.72, 14.1]], doors: [[0.98, 5.3, 10.25], [0.98, 5.3, 12.1, 16.2]], door: [0.36, 2.7], folding: true, nose: [0.09, 0.02], tail: [0.09, 0.02],
      lv: [[0.34, 0, 0.02], [0.95, 0, 0], [1.4, 0, 0.05], [2.96, 0.02, 0.22], [3.06, 0.08, 0.28], [3.1, 0.3, 0.5]],
      bands: [[1.0, 'P'], [1.08, 'C'], [1.46, 'P'], [3.1, 'C']], win: [1.56, 2.62, 1.35, 0.06],
      face: [[-1.19, 1.19, 1.38, 3.0, 'K', 0.008, 0.06], [-1.1, 1.1, 1.45, 2.5, 'G', 0.014, 0.05], [-0.9, 0.9, 2.6, 2.88, 'D', 0.014], [-0.75, 0.75, 2.64, 2.84, 'A', 0.02], [-1.16, 1.16, 0.6, 1.34, 'P', 0.012], [0.72, 1.02, 0.68, 0.86, 'S', 0.022], [0.75, 0.99, 0.7, 0.84, 'L', 0.028], [1.04, 1.13, 0.68, 0.86, 'A', 0.024],
        [-0.26, 0.26, 0.72, 0.83, 'W', 0.02], [-0.18, 0.18, 0.75, 0.8, 'K', 0.024], [-1.27, 1.27, 0.35, 0.58, 'D', 0.08], [0.84, 1.04, 0.42, 0.52, 'L', 0.09]],
      back: [[-1.0, 1.0, 1.56, 2.64, 'K', 0.008, 0.06], [-0.95, 0.95, 1.61, 2.59, 'G', 0.014, 0.05], [1.0, 1.16, 0.72, 1.16, 'T', 0.02], [-1.27, 1.27, 0.35, 0.58, 'D', 0.07], [-0.4, 0.4, 2.7, 2.88, 'A', 0.02]],
    },
    urbanway: {                                                        // Iveco Urbanway: black glass sides, the face in the paint
      W: 2.5, foot: 0.3, axles: [[2.7, 8.8]], doors: [[1.05, 5.9, 10.25]], door: [0.32, 2.56], ac: true, nose: [0.24, 0.09], tail: [0.18, 0.03],
      lv: [[0.3, 0.02, 0.05], [0.5, 0, 0], [1.1, 0, 0.02], [2.8, 0.01, 0.18], [2.94, 0.07, 0.26], [3.02, 0.26, 0.5]],
      bands: [[1.04, 'P'], [2.64, 'K'], [2.94, 'P'], [3.02, 'W']], win: [1.12, 2.56, 1.5, 0.04],
      face: [[-1.4, 1.4, 1.02, 2.66, 'P', 0.006], [-1.27, 1.27, 1.2, 2.9, 'K', 0.012, 0.09], [-1.18, 1.18, 1.27, 2.5, 'G', 0.018, 0.06], [-0.92, 0.92, 2.58, 2.8, 'A', 0.02], [-0.32, 0.32, 1.05, 1.12, 'S', 0.014],
        [0.74, 1.26, 0.72, [0.86, 0.98], 'K', 0.014, 0.04], [0.8, 1.16, 0.76, [0.83, 0.92], 'L', 0.02, 0.03], [-0.72, 0.72, 0.34, 0.5, 'K', 0.014, 0.04], [-0.26, 0.26, 0.56, 0.68, 'W', 0.02], [0.98, 1.08, 0.5, 0.58, 'S', 0.016]],
      back: [[-1.32, 1.32, 1.02, 2.66, 'P', 0.006], [0.02, 1.0, 1.62, 2.5, 'G', 0.014, 0.05, 1], [1.04, 1.18, 0.75, 1.5, 'T', 0.018], [-1.25, 1.25, 0.3, 0.52, 'D', 0.03], [0.25, 0.75, 2.2, 2.42, 'A', 0.02, 0, 1], [-0.26, 0.26, 0.56, 0.62, 'Y', 0.03]],
    },
    sorNB: {                                                           // SOR NB City, and Škoda's 30Tr and 31Tr in its body: upright, a black belt under the windscreen
      W: 2.55, foot: 0.3, axles: [[2.65, 8.75], [2.65, 8.61, 15.3]], doors: [[1.0, 5.75, 10.5], [1.0, 5.75, 12.95, 17.0]], door: [0.32, 2.5], ac: true, tower: true, nose: [0.2, 0.06], tail: [0.16, 0.03],
      lv: [[0.3, 0.02, 0.03], [0.5, 0, 0], [1.1, 0, 0.01], [2.8, 0.01, 0.13], [2.94, 0.07, 0.2], [3.0, 0.26, 0.45]],
      bands: [[1.08, 'P'], [2.5, 'K'], [2.94, 'P'], [3.0, 'W']], win: [1.14, 2.44, 1.5, 0.05],
      face: [[-1.5, 1.5, 1.06, 2.52, 'P', 0.005], [-1.24, 1.24, 1.0, 2.86, 'K', 0.012, 0.07], [-1.17, 1.17, 1.24, 2.5, 'G', 0.018, 0.05], [-0.85, 0.85, 2.55, 2.79, 'A', 0.02], [-0.55, 0.55, 0.84, 1.02, 'K', 0.014, 0.03], [-0.1, 0.1, 0.89, 0.98, 'S', 0.02],
        [0.76, 1.3, 0.6, 0.86, 'K', 0.014, 0.03], [0.82, 1.06, 0.64, 0.82, 'L', 0.02, 0.03], [1.1, 1.26, 0.64, 0.82, 'A', 0.02, 0.03], [0.86, 1.04, 0.42, 0.5, 'L', 0.016], [-0.26, 0.26, 0.44, 0.56, 'W', 0.02], [-1.2, 1.2, 0.3, 0.36, 'K', 0.012]],
      back: [[-1.4, 1.4, 1.06, 2.52, 'P', 0.005], [0.02, 1.04, 1.5, 2.46, 'G', 0.014, 0.05, 1], [1.04, 1.18, 0.75, 1.4, 'T', 0.018, 0.03], [-1.22, 1.22, 0.3, 0.52, 'D', 0.03], [0.25, 0.8, 2.22, 2.42, 'A', 0.02, 0, 1]],
    },
    sorBN: {                                                           // SOR BN: the windscreen over a face in the paint, oblong lamps in the bumper
      W: 2.525, foot: 0.32, axles: [[2.45, 7.0]], doors: [[1.12, 4.75]], door: [0.34, 2.46], ac: true, nose: [0.24, 0.09], tail: [0.18, 0.03],
      lv: [[0.32, 0.02, 0.06], [0.52, 0, 0], [0.95, 0, 0], [1.1, 0, 0.03], [2.75, 0.02, 0.24], [2.9, 0.08, 0.32], [2.97, 0.28, 0.55]],
      bands: [[1.12, 'P'], [2.44, 'K'], [2.9, 'P'], [2.97, 'W']], win: [1.18, 2.38, 1.45, 0.05],
      face: [[-1.5, 1.5, 1.1, 2.46, 'P', 0.005], [-1.22, 1.22, 1.12, 2.84, 'K', 0.012, 0.12], [-1.15, 1.15, 1.19, 2.5, 'G', 0.018, 0.08], [-0.75, 0.75, 2.56, 2.76, 'A', 0.02], [-0.5, 0.5, 1.0, 1.03, 'D', 0.012], [-0.1, 0.1, 0.82, 0.9, 'S', 0.014],
        [-1.36, 1.36, 0.34, 0.74, 'W', 0.035], [0.74, 1.24, 0.56, 0.7, 'K', 0.042, 0.02], [0.78, 1.02, 0.58, 0.68, 'L', 0.048], [1.05, 1.2, 0.58, 0.68, 'A', 0.048], [-0.26, 0.26, 0.44, 0.56, 'S', 0.045]],
      back: [[-1.4, 1.4, 1.1, 2.46, 'P', 0.005], [-0.98, 0.98, 1.5, 2.42, 'K', 0.01, 0.06], [-0.92, 0.92, 1.55, 2.37, 'G', 0.016, 0.05], [1.04, 1.18, 0.8, 1.4, 'T', 0.018, 0.03], [-1.22, 1.22, 0.32, 0.56, 'D', 0.03]],
    },
    sorNS: {                                                           // SOR NS: glass curving back into the roof, the paint in an arch round it
      W: 2.55, foot: 0.28, axles: [[2.75, 8.75]], doors: [[1.42, 5.8, 10.5]], door: [0.32, 2.5], nose: [0.34, 0.2], tail: [0.24, 0.05],
      lv: [[0.28, 0.02, 0.22], [0.5, 0, 0.04], [0.8, 0, 0], [1.1, 0, 0.05], [1.7, 0, 0.14], [2.3, 0.01, 0.28], [2.75, 0.03, 0.46], [2.98, 0.1, 0.7], [3.1, 0.3, 1.2]],
      bands: [[1.0, 'P'], [2.62, 'K'], [2.98, 'W'], [3.1, 'W']], win: [1.08, 2.54, 1.6, 0.05],
      face: [[-1.66, 1.66, 0.98, 2.95, 'P', 0.01], [-1.3, 1.3, 1.02, 2.97, 'K', 0.03, 0.24], [-1.2, 1.2, 1.12, 2.6, 'G', 0.036, 0.18], [-0.62, 0.62, 2.62, 2.82, 'A', 0.042],
        [0.72, 1.6, [0.62, 0.82], [0.8, 1.2], 'S', 0.014, 0.05], [-0.95, 0.95, 0.42, 0.58, 'K', 0.014, 0.05], [-0.12, 0.12, 0.84, 0.92, 'S', 0.014], [-1.7, 1.7, 0.28, 0.34, 'K', 0.012]],
      lamps: [[1.02, 0.79, 0.065, 'L'], [1.28, 0.9, 0.065, 'L']],
      back: [[-1.5, 1.5, 0.98, 2.64, 'P', 0.005], [-1.0, 1.0, 1.42, 2.7, 'K', 0.012, 0.1], [-0.92, 0.92, 1.5, 2.62, 'G', 0.018, 0.08], [0.2, 0.7, 2.0, 2.2, 'A', 0.022, 0, 1], [-0.26, 0.26, 0.68, 0.8, 'Y', 0.014], [-1.2, 1.2, 0.28, 0.4, 'D', 0.02]],
      tails: [[1.12, 0.8, 0.07, 'T'], [1.12, 0.98, 0.07, 'T'], [1.12, 1.16, 0.06, 'A']],
    },
    citaro: {                                                          // Mercedes-Benz Citaro: the windscreen dipping in the middle, big lamps in round corners, the star
      W: 2.55, foot: 0.3, axles: [[2.72, 8.62], [2.72, 8.62, 14.6]], doors: [[1.3, 5.75, 10.6], [1.3, 5.75, 12.35, 16.6]], door: [0.32, 2.52], ac: true, tower: true, nose: [0.3, 0.14], tail: [0.2, 0.04],
      lv: [[0.3, 0.02, 0.1], [0.55, 0, 0.01], [0.95, 0, 0], [1.2, 0, 0.04], [2.0, 0, 0.11], [2.75, 0.01, 0.24], [2.95, 0.07, 0.34], [3.05, 0.28, 0.65]],
      bands: [[1.08, 'P'], [2.56, 'K'], [2.95, 'P'], [3.05, 'W']], win: [1.14, 2.5, 1.55, 0.05],
      face: [[-1.7, 1.7, 1.06, 2.58, 'P', 0.005], [0.001, 1.3, [1.0, 1.2], 2.92, 'K', 0.012], [0.001, 1.22, [1.07, 1.27], 2.5, 'G', 0.018], [-0.8, 0.8, 2.56, 2.8, 'A', 0.02],
        [0.84, 1.5, [0.6, 0.74], [0.84, 1.06], 'K', 0.014, 0.08], [0.9, 1.14, 0.68, [0.8, 0.86], 'L', 0.02, 0.05], [1.18, 1.42, [0.76, 0.8], [0.88, 0.98], 'S', 0.02, 0.04], [-0.5, 0.5, 0.44, 0.56, 'K', 0.014, 0.03], [-0.26, 0.26, 0.6, 0.71, 'W', 0.016], [-1.4, 1.4, 0.3, 0.38, 'K', 0.012]],
      lamps: [[0, 0.86, 0.11, 'D']], tails: [],
      back: [[-1.5, 1.5, 1.06, 2.58, 'P', 0.005], [0.02, 1.06, 1.55, 2.5, 'G', 0.014, 0.06, 1], [1.06, 1.22, 0.8, 1.6, 'T', 0.018, 0.04], [-1.22, 1.22, 0.3, 0.5, 'D', 0.03], [0.25, 0.85, 2.24, 2.44, 'A', 0.02, 0, 1]],
    },
    urbino: {                                                          // the fourth Solaris Urbino: glass low down in the middle, angled lamps, black over the windows at the back
      W: 2.55, foot: 0.28, axles: [[2.7, 8.6], [2.7, 8.6, 14.6]], doors: [[1.25, 5.75, 10.6], [1.25, 5.75, 12.35, 16.6]], door: [0.3, 2.54], nose: [0.2, 0.13], tail: [0.22, 0.05],
      lv: [[0.28, 0.02, 0.12], [0.5, 0, 0.02], [0.85, 0, 0], [1.1, 0, 0.05], [1.9, 0, 0.1], [2.6, 0.01, 0.18], [2.9, 0.05, 0.25], [3.02, 0.16, 0.4], [3.08, 0.36, 0.7]],
      bands: [[1.02, 'P'], [2.66, 'K'], [3.02, 'P'], [3.08, 'W']], win: [1.08, 2.58, 1.6, 0.04],
      face: [[-1.75, 1.75, 1.0, 2.68, 'P', 0.005], [0.001, 1.62, [0.88, 1.06], 2.97, 'K', 0.012], [0.001, 1.2, [0.97, 1.1], 2.56, 'G', 0.018], [-0.95, 0.95, 2.62, 2.86, 'A', 0.02], [-0.14, 0.14, 0.7, 0.79, 'S', 0.014, 0.04],
        [0.78, 1.55, [0.5, 0.68], [0.64, 0.92], 'K', 0.014, 0.04], [0.86, 1.1, [0.55, 0.6], [0.63, 0.7], 'L', 0.02], [1.16, 1.46, [0.66, 0.74], [0.73, 0.83], 'L', 0.02], [-0.7, 0.7, 0.36, 0.46, 'K', 0.014, 0.03], [-0.26, 0.26, 0.5, 0.61, 'W', 0.016]],
      back: [[-1.6, 1.6, 1.0, 2.68, 'P', 0.005], [-1.5, 1.5, 1.5, 2.98, 'K', 0.012, 0.06], [0.1, 0.75, 2.4, 2.62, 'A', 0.018, 0, 1], [0.98, 1.24, 0.72, 1.46, 'T', 0.016, 0.05], [-0.95, 0.95, 0.44, 0.58, 'K', 0.014, 0.03], [-1.22, 1.22, 0.28, 0.4, 'D', 0.02]],
    },
    hess: {                                                            // Hess Swisstrolley and lighTram: a tram's rounded glass front, the roof faired over from end to end
      W: 2.55, foot: 0.28, axles: [[], [2.7, 9.1, 16.1], [2.7, 8.5, 15.35, 22.1]], doors: [[], [1.4, 6.2, 13.3, 17.4], [1.4, 5.9, 12.2, 17.0, 20.1, 23.3]], door: [0.3, 2.54], nose: [0.38, 0.22], tail: [0.36, 0.08],
      lv: [[0.28, 0.02, 0.14], [0.5, 0, 0.02], [0.9, 0, 0], [1.2, 0, 0.05], [2.0, 0, 0.15], [2.7, 0.01, 0.32], [3.0, 0.05, 0.46], [3.28, 0.2, 0.85], [3.36, 0.42, 1.25]],
      bands: [[0.98, 'P'], [2.62, 'K'], [3.28, 'P'], [3.36, 'W']], win: [1.05, 2.54, 1.6, 0.05],
      face: [[-1.8, 1.8, 0.96, 2.64, 'P', 0.005], [-1.34, 1.34, 1.0, 3.2, 'K', 0.02, 0.18], [-1.24, 1.24, 1.1, 2.66, 'G', 0.026, 0.12], [-0.72, 0.72, 2.7, 2.92, 'A', 0.032], [-0.2, 0.2, 1.02, 1.08, 'S', 0.016], [-1.3, 1.3, 0.28, 0.38, 'K', 0.012]],
      lamps: [[1.28, 0.8, 0.08, 'L'], [1.08, 0.58, 0.065, 'L']],
      back: [[-1.7, 1.7, 0.96, 2.64, 'P', 0.005], [-1.1, 1.1, 1.25, 2.6, 'K', 0.012, 0.12], [-1.02, 1.02, 1.32, 2.52, 'G', 0.018, 0.1], [0.98, 1.24, 0.72, 1.16, 'T', 0.016, 0.05], [-1.2, 1.2, 0.28, 0.42, 'D', 0.02]],
    },
  },

  // a tram's sections: their lengths (as built, or the length shared out evenly) and the gap between two
  tramGap(T) {
    if (T.sections < 2) return 0;
    return T.secs ? (T.len - T.secs.reduce((a, b) => a + b, 0)) / (T.sections - 1) : T.coupled ? 1.2 : 0.25;
  },
  tramSecs(T) { return T.secs || Array(T.sections).fill((T.len - this.tramGap(T) * (T.sections - 1)) / T.sections); },
  // a tram section, as the real ones are built, measured on photos and to their makers' dimensions. Two geometries a
  // section (paint, in the line's colour, and the rest, coloured in itself). How each is built (T.look), in metres:
  //   nose, tail (the back of one driven from the front only): the ends in plan, [back from the end, part of the half
  //     width] from the side round to the middle; bidi: driven from either end, the nose at both
  //   lv: the elevation, [height, in from all round, the end set back]: the belly, the windscreen leaning back, the roof
  //     curving down; bands: the body's colours from its foot up, [up to this height, colour]
  //   win: the side windows' [sill, top, how far apart, the round of their corners, from how far back they start]
  //   face, back: what is laid on the ends, [from, to, bottom, top, colour, out, round]: from and to in metres round
  //     the nose from its middle (from 0 up: on both sides), a height as a pair rising from the one to the other
  //   lamps, tails: [round from the middle, height, radius, colour], on both sides
  //   lay: each section's doors (a single one: [where, half its width]) and bogies, metres from its middle; edge: the
  //     doors' edges in the paint; pan: [section, x, single arm, folded down]
  // Colours: P paint, C cream, W white, G glass, K black, N dark window band, D dark, R roof, S silver, A amber, L lamp, T tail light, Y number plate; for trains Z and X the reds of ZSSK and SBB, V a darker one, B and I dark and light grey, Q yellow
  TRAM_LOOKS: {
    tatra: {                                                           // Tatra T3: the egg-shaped front, cream round it
      W: 2.5, high: true, foot: 0.36, door: [0.24, 2.5], folding: true,
      nose: [[2.0, 1], [1.0, 0.95], [0.55, 0.89], [0.32, 0.81], [0.16, 0.67], [0.06, 0.42], [0, 0]],
      lv: [[0.36, 0.05, 0.16], [0.7, 0, 0], [1.1, 0, 0], [1.5, 0, 0.05], [1.72, 0, 0.1], [2.2, 0.01, 0.24], [2.62, 0.03, 0.4], [2.82, 0.08, 0.54], [2.94, 0.18, 0.74], [3.02, 0.38, 1.05], [3.05, 0.7, 1.6]],
      bands: [[0.64, 'C'], [1.46, 'P'], [2.82, 'C'], [3.05, 'R']], win: [1.56, 2.44, 1.32, 0.1, 1.3],
      face: [[-1.13, 1.13, 1.6, 2.6, 'K', 0.008, 0.2], [-1.08, 1.08, 1.65, 2.55, 'G', 0.014, 0.17], [-0.02, 0.02, 1.65, 2.55, 'S', 0.02], [-0.6, 0.6, 2.7, 2.92, 'K', 0.03, 0.08], [-0.46, 0.46, 2.75, 2.87, 'A', 0.04],
        [-1.9, 1.9, 0.62, 0.72, 'S', 0.05], [-0.95, 0.95, 0.36, 0.6, 'K', 0.012]],
      back: [[-1.13, 1.13, 1.6, 2.6, 'K', 0.008, 0.2], [-0.52, 0.52, 1.65, 2.55, 'G', 0.014], [0.56, 1.08, 1.65, 2.55, 'G', 0.014, 0.12], [-1.9, 1.9, 0.62, 0.72, 'S', 0.05], [0.62, 0.92, 0.84, 0.92, 'T', 0.03, 0.03], [-0.95, 0.95, 0.36, 0.6, 'K', 0.012]],
      lamps: [[0.8, 0.98, 0.12, 'L']], tails: [],
      lay: () => ({ doors: [5.15, 0, -5.15], bogies: [3.2, -3.2] }), pan: [[0, 2.7, false]], gear: [[-3.6, 1.7, 1.2, 0.2], [-0.9, 1.6, 1.0, 0.14]],
    },
    tatra6: {                                                          // Tatra T6A5: flat and leaning, cut at the corners
      W: 2.5, high: true, foot: 0.36, door: [0.26, 2.62], folding: true,
      nose: [[1.15, 1], [0.1, 0.85], [0.03, 0.79], [0, 0.7], [0, 0]],
      lv: [[0.36, 0, 0.2], [0.72, 0, 0.05], [1.45, 0, 0], [1.7, 0, 0.03], [2.96, 0.02, 0.32], [3.08, 0.07, 0.4], [3.165, 0.24, 0.6]],
      bands: [[0.78, 'W'], [1.42, 'P'], [1.62, 'W'], [2.72, 'N'], [2.98, 'W'], [3.165, 'R']], win: [1.68, 2.64, 1.25, 0.05, 1.3],
      face: [[-1.04, 1.04, 1.68, 3.03, 'K', 0.008, 0.08], [-0.97, 0.97, 1.74, 2.98, 'G', 0.014, 0.06], [-0.72, 0.72, 2.68, 2.92, 'K', 0.018], [-0.6, 0.6, 2.72, 2.88, 'A', 0.022], [1.12, 2.0, 1.72, [2.94, 2.7], 'G', 0.012, 0.05],
        [-1.2, 1.2, 0.64, 0.78, 'S', 0.05], [-1.0, 1.0, 0.36, 0.63, 'K', 0.012]],
      back: [[-1.04, 1.04, 1.7, 2.72, 'K', 0.008, 0.06], [-0.97, 0.97, 1.76, 2.66, 'G', 0.014, 0.05], [1.12, 2.0, 1.72, 2.64, 'G', 0.012, 0.05], [-1.2, 1.2, 0.64, 0.78, 'S', 0.05], [0.8, 0.98, 0.86, 1.2, 'T', 0.02], [-1.0, 1.0, 0.36, 0.63, 'K', 0.012]],
      lamps: [[0.74, 1.04, 0.11, 'L']], tails: [],
      lay: () => ({ doors: [5.35, 0, -5.35], bogies: [3.35, -3.35] }), pan: [[0, 3.4, true]], gear: [[-0.4, 2.2, 1.5, 0.24], [-4.4, 2.0, 1.5, 0.24]],
    },
    kt8: {                                                             // Tatra KT8D5: the wide leaning windscreen, a white waist
      W: 2.48, high: true, bidi: true, foot: 0.3, door: [0.22, 2.6], folding: true,
      nose: [[1.0, 1], [0.1, 0.83], [0.03, 0.77], [0, 0.7], [0, 0]],
      lv: [[0.3, 0, 0.18], [0.6, 0, 0.03], [1.42, 0, 0], [2.95, 0.02, 0.42], [3.06, 0.07, 0.5], [3.145, 0.24, 0.7]],
      bands: [[0.6, 'P'], [1.42, 'W'], [3.06, 'P'], [3.145, 'R']], win: [1.56, 2.58, 1.12, 0.1, 1.1],
      face: [[-0.97, 0.97, 1.62, 2.98, 'K', 0.008, 0.08], [-0.9, 0.9, 1.68, 2.93, 'G', 0.014, 0.06], [-0.76, 0.76, 2.6, 2.87, 'K', 0.018], [-0.62, 0.62, 2.65, 2.82, 'A', 0.022], [1.06, 1.86, 1.66, [2.9, 2.72], 'G', 0.012, 0.08],
        [-1.1, 1.1, 0.6, 0.76, 'D', 0.05], [-0.9, 0.9, 0.3, 0.58, 'K', 0.012], [1.0, 1.07, 0.86, 1.3, 'T', 0.02]],
      lamps: [[0.7, 1.02, 0.12, 'L']],
      lay: (j) => (j === 1 ? { doors: [0], bogies: [3.75, -3.75] } : { doors: j ? [3.0, -3.9] : [3.9, -3.0], bogies: [j ? -1.65 : 1.65] }), pan: [[0, 1.8, false, true], [2, -1.8, false]], gear: [[0, 3.0, 1.5, 0.3], [-3.6, 2.4, 1.5, 0.3]],
    },
    elektra: {                                                         // Škoda 14T: the Porsche nose, silver
      W: 2.46, foot: 0.2, door: [0.26, 2.5],
      nose: [[2.1, 1], [1.2, 0.95], [0.68, 0.87], [0.34, 0.73], [0.13, 0.52], [0.03, 0.26], [0, 0]],
      lv: [[0.2, 0.04, 0.22], [0.5, 0, 0.04], [0.8, 0, 0], [1.15, 0, 0.06], [1.6, 0, 0.24], [2.4, 0.01, 0.62], [2.95, 0.04, 0.95], [3.15, 0.12, 1.15], [3.25, 0.34, 1.6]],
      bands: [[2.55, 'P'], [3.15, 'S'], [3.25, 'R']], win: [1.12, 2.46, 1.5, 0.05, 2.0],
      face: [[-2.75, 2.75, 0.2, 3.13, 'S', 0.006], [-0.98, 0.98, 1.42, 3.06, 'K', 0.012, 0.3], [-0.92, 0.92, 1.48, 3.0, 'G', 0.018, 0.26], [-0.62, 0.62, 2.68, 2.9, 'A', 0.024], [1.2, 2.45, [1.5, 1.2], [2.75, 2.45], 'G', 0.014, 0.12],
        [-1.6, 1.6, 0.52, 0.56, 'D', 0.012], [-0.14, 0.14, 1.12, 1.2, 'D', 0.014]],
      back: [[-2.75, 2.75, 0.2, 3.13, 'S', 0.006], [-0.98, 0.98, 1.6, 2.95, 'K', 0.012, 0.3], [-0.92, 0.92, 1.66, 2.9, 'G', 0.018, 0.26], [1.2, 2.45, [1.5, 1.2], [2.75, 2.45], 'G', 0.014, 0.12], [-1.6, 1.6, 0.52, 0.56, 'D', 0.012]],
      lamps: [[1.12, 0.86, 0.08, 'L'], [1.12, 1.05, 0.08, 'L']], tails: [[1.12, 0.86, 0.08, 'T'], [1.12, 1.05, 0.08, 'T'], [1.12, 1.24, 0.07, 'A']],
      lay: (j) => (j % 4 === 0 ? { doors: [[j ? -0.75 : 0.75, 0.4]], bogies: [j ? 1.2 : -1.2] } : j === 2 ? { doors: [], bogies: [0] } : { doors: [1.7, -1.7], bogies: [] }),
      pan: [[0, -1.6, true]], gear: [[0, 2.6, 1.7, 0.22]],
    },
    forcity: {                                                         // Škoda 15T: the tall windscreen, black sides
      W: 2.46, foot: 0.16, door: [0.3, 2.62], edge: true,
      nose: [[1.5, 1], [0.8, 0.97], [0.42, 0.91], [0.22, 0.82], [0.1, 0.64], [0.03, 0.36], [0, 0]],
      lv: [[0.16, 0.03, 0.14], [0.4, 0, 0], [0.75, 0, 0.02], [1.05, 0, 0.1], [1.7, 0, 0.3], [2.4, 0.01, 0.58], [3.0, 0.03, 0.88], [3.3, 0.1, 1.08], [3.42, 0.3, 1.4]],
      bands: [[0.68, 'P'], [0.98, 'S'], [3.0, 'K'], [3.1, 'P'], [3.42, 'N']], win: [1.12, 2.72, 1.55, 0.06, 1.7],
      face: [[-1.62, 1.62, 0.96, 3.34, 'P', 0.01], [-1.24, 1.24, 1.0, 3.3, 'K', 0.016, 0.2], [-1.12, 1.12, 1.28, 2.86, 'G', 0.022, 0.14], [-0.62, 0.62, 2.92, 3.14, 'A', 0.024], [-1.62, 1.62, 0.66, 0.99, 'S', 0.012],
        [0.7, 1.2, 0.76, [0.88, 0.96], 'K', 0.018, 0.03], [0.78, 1.12, 0.81, [0.85, 0.91], 'L', 0.024], [-1.15, 1.15, 0.46, 0.56, 'K', 0.016], [0.82, 1.0, 0.47, 0.55, 'L', 0.022]],
      back: [[-1.62, 1.62, 0.96, 3.34, 'P', 0.01], [-1.24, 1.24, 1.1, 3.2, 'K', 0.016, 0.2], [-1.08, 1.08, 1.5, 2.8, 'G', 0.022, 0.14], [0.86, 1.14, 0.72, 0.9, 'T', 0.02, 0.03]],
      lamps: [], tails: [],
      lay: (j) => (j === 1 ? { doors: [2.0, -2.0], bogies: [4.72, -4.72] } : { doors: j ? [2.9, -0.7] : [0.7, -2.9], bogies: [j ? -2.5 : 2.5] }), pan: [[0, 0.2, true]], gear: [[3.0, 2.2, 1.7, 0.2], [-3.2, 3.0, 1.7, 0.2]],
    },
    combino: {                                                         // Siemens Combino, as Bern has it
      W: 2.3, foot: 0.18, door: [0.28, 2.5],
      nose: [[1.3, 1], [0.7, 0.96], [0.36, 0.88], [0.16, 0.74], [0.05, 0.48], [0, 0]],
      lv: [[0.18, 0.03, 0.14], [0.45, 0, 0.0], [0.9, 0, 0.04], [1.3, 0, 0.18], [2.0, 0, 0.52], [2.7, 0.01, 0.9], [3.15, 0.05, 1.2], [3.32, 0.14, 1.36], [3.4, 0.34, 1.7]],
      bands: [[1.1, 'P'], [1.16, 'W'], [2.62, 'K'], [3.15, 'W'], [3.4, 'R']], win: [1.22, 2.54, 2.4, 0.05, 2.3],
      face: [[-1.65, 1.65, 0.9, 3.3, 'P', 0.008], [-0.94, 0.94, [1.24, 1.24], 3.22, 'K', 0.014, 0.12], [-0.88, 0.88, 1.32, 2.74, 'G', 0.02, 0.1], [-0.56, 0.56, 2.84, 3.06, 'A', 0.02], [1.24, 2.5, [1.7, 1.2], [2.6, 2.56], 'G', 0.014, 0.05],
        [1.0, 1.1, 0.62, 1.12, 'K', 0.016, 0.03], [-1.6, 1.6, 0.36, 0.4, 'D', 0.012]],
      back: [[-1.65, 1.65, 0.9, 3.3, 'P', 0.008], [-0.94, 0.94, 1.24, 3.22, 'K', 0.014, 0.12], [-0.88, 0.88, 1.32, 2.74, 'G', 0.02, 0.1], [1.24, 2.5, [1.7, 1.2], [2.6, 2.56], 'G', 0.014, 0.05], [1.0, 1.1, 0.62, 1.12, 'K', 0.016, 0.03], [-1.6, 1.6, 0.36, 0.4, 'D', 0.012]],
      lamps: [[1.05, 0.76, 0.045, 'L'], [1.05, 0.9, 0.045, 'L'], [1.05, 1.03, 0.04, 'L']], tails: [[1.05, 0.76, 0.045, 'T'], [1.05, 0.9, 0.045, 'T'], [1.05, 1.03, 0.04, 'A']],
      lay: (j, n, Lj) => (j === 0 || j === n - 1 ? { doors: [j ? 1.3 : -1.3], bogies: [j ? -1.3 : 1.3] } : Lj < 5 ? { doors: [], bogies: [0] } : { doors: [1.8, -1.8], bogies: [] }), pan: [[2, 0, true]], gear: [[0, 2.6, 1.6, 0.22]],
    },
    flexity: {                                                         // Bombardier Flexity Outlook, as Innsbruck has it
      W: 2.4, bidi: true, foot: 0.18, door: [0.28, 2.45],
      nose: [[1.2, 1], [0.6, 0.94], [0.3, 0.85], [0.12, 0.68], [0.03, 0.4], [0, 0]],
      lv: [[0.18, 0.03, 0.16], [0.45, 0, 0.0], [1.0, 0, 0.04], [1.3, 0, 0.1], [2.5, 0.01, 0.42], [2.95, 0.03, 0.58], [3.2, 0.1, 0.8], [3.3, 0.32, 1.2]],
      bands: [[3.05, 'P'], [3.3, 'R']], win: [1.02, 2.45, 1.4, 0.06, 1.7],
      face: [[-1.06, 1.06, 1.2, 2.56, 'K', 0.01, 0.14], [-1.0, 1.0, 1.26, 2.5, 'G', 0.016, 0.1], [-0.72, 0.72, 2.64, 2.92, 'K', 0.014, 0.05], [-0.58, 0.58, 2.69, 2.87, 'A', 0.02], [1.24, 2.1, [1.35, 1.1], 2.48, 'G', 0.012, 0.1],
        [0.66, 1.06, 0.72, [0.82, 0.9], 'K', 0.012, 0.03], [0.72, 1.0, 0.76, [0.8, 0.86], 'L', 0.018], [-1.4, 1.4, 0.42, 0.47, 'D', 0.012]],
      lamps: [[0, 3.04, 0.07, 'L']],
      lay: (j, n, Lj) => (j === 0 || j === n - 1 ? { doors: [[j ? -0.7 : 0.7, 0.42]], bogies: [j ? 0.9 : -0.9] } : Lj < 4.5 ? { doors: [], bogies: [0] } : { doors: [0], bogies: [] }), pan: [[2, 0, true]], gear: [[0, 2.8, 1.6, 0.24]],
    },
    vario: {                                                           // Vario LF2+, as Košice has it: a flat face, windows dropped in the low middle
      W: 2.48, foot: 0.24, door: [0.3, 2.5], edge: true,
      nose: [[1.0, 1], [0.5, 0.95], [0.22, 0.87], [0.08, 0.76], [0.02, 0.5], [0, 0]],
      lv: [[0.24, 0.04, 0.14], [0.5, 0, 0.03], [0.95, 0, 0], [1.3, 0, 0.04], [2.2, 0.01, 0.2], [2.7, 0.03, 0.34], [2.95, 0.1, 0.46], [3.08, 0.24, 0.64], [3.14, 0.5, 1.0]],
      bands: [[0.68, 'P'], [1.16, 'W'], [2.52, 'K'], [3.14, 'P']], win: [1.22, 2.46, 1.3, 0.04, 1.0],
      face: [[-1.5, 1.5, 1.14, 2.56, 'W', 0.004], [-1.0, 1.0, 1.22, 2.9, 'K', 0.012, 0.2], [-0.93, 0.93, 1.28, 2.84, 'G', 0.018, 0.16], [-0.62, 0.62, 2.54, 2.76, 'A', 0.024], [1.12, 2.3, 1.22, 2.56, 'K', 0.012, 0.12], [1.17, 2.24, 1.27, 2.5, 'G', 0.018, 0.09],
        [-1.45, 1.45, 0.62, 0.66, 'D', 0.012], [-0.5, 0.5, 0.4, 0.46, 'D', 0.012]],
      back: [[-1.5, 1.5, 1.14, 2.56, 'W', 0.004], [-1.0, 1.0, 1.4, 2.8, 'K', 0.012, 0.2], [-0.93, 0.93, 1.46, 2.74, 'G', 0.018, 0.16], [-1.45, 1.45, 0.62, 0.66, 'D', 0.012]],
      lamps: [[0.86, 0.94, 0.08, 'L'], [0.62, 0.92, 0.06, 'L']], tails: [[0.86, 0.94, 0.08, 'T'], [0.66, 0.92, 0.06, 'A']],
      lay: (j, n, Lj) => (j ? { doors: [0.9], bogies: [-2.0] } : { doors: [Lj / 2 - 2.55, -2.45], bogies: [1.4, -Lj / 2 - 0.3] }),
      pan: [[0, 2.6, true]], gear: [[-1.2, 2.6, 1.6, 0.2], [-3.9, 1.6, 1.6, 0.2], [0.6, 3.0, 1.6, 0.2]],
    },
    plus: {                                                            // Škoda 30T ForCity Plus, as Bratislava has it: glass up to the roof, a red face
      W: 2.5, bidi: true, foot: 0.18, door: [0.28, 2.5],
      nose: [[1.5, 1], [0.8, 0.96], [0.42, 0.9], [0.2, 0.8], [0.08, 0.62], [0.02, 0.34], [0, 0]],
      lv: [[0.18, 0.04, 0.2], [0.42, 0, 0.02], [0.8, 0, 0], [1.1, 0, 0.08], [1.7, 0, 0.26], [2.4, 0.01, 0.5], [2.95, 0.03, 0.74], [3.25, 0.09, 0.95], [3.38, 0.24, 1.2], [3.44, 0.5, 1.7]],
      bands: [[0.98, 'P'], [2.92, 'K'], [3.38, 'P'], [3.44, 'R']], win: [1.08, 2.5, 1.6, 0.04, 2.35],
      face: [[-2.6, 2.6, 0.96, 2.96, 'P', 0.006], [-1.18, 1.18, 1.04, 3.42, 'K', 0.012, 0.16], [-1.08, 1.08, 1.12, 2.86, 'G', 0.018, 0.12], [-0.6, 0.6, 2.62, 2.8, 'A', 0.024], [1.4, 2.02, [1.6, 1.2], 2.66, 'K', 0.012, 0.08],
        [0.62, 1.42, 0.76, [0.84, 1.02], 'S', 0.014, 0.03], [-0.64, 0.64, 0.8, 0.86, 'S', 0.014], [-1.4, 1.4, 0.44, 0.48, 'D', 0.012]],
      lamps: [[1.0, 0.86, 0.055, 'T'], [1.22, 0.9, 0.065, 'L'], [0, 0.83, 0.07, 'D']],
      lay: (j, n, Lj) => (j === 0 || j === n - 1 ? { doors: [-0.9, -3.4].map((x) => (j ? -x : x)), bogies: [j ? -1.8 : 1.8] } : j === 2 ? { doors: [0], bogies: [] } : { doors: [], bogies: [0] }),
      pan: [[0, -3.0, true]], gear: [[0, 3.0, 1.6, 0.18]],
    },
  },
  TRAM_HEX: { C: 0xefe6cf, W: 0xf1f1ec, G: 0x1d2530, K: 0x121518, N: 0x34383c, D: 0x2a2a2a, R: 0xb9bcbc, S: 0xb4b9be, A: 0xffb02e, L: 0xfff3c4, T: 0xc8202a, Y: 0xe9d36a,
    Z: 0xb3172c, V: 0x7a1020, X: 0xdc1a22, B: 0x4d5358, I: 0xa7adb1, Q: 0xe8c81e },
  // what trams and the older buses are shaped with (P: their entry in TRAM_LOOKS or BOX_LOOKS; L: the section's length; fe,
  // be: its front and back in plan; lf, lb: whether they lean as P.lv has it): the body itself, and what lays things on it
  vbody(P, L, fe, be, lf, lb) {
    const HEX = this.TRAM_HEX, hw = P.W / 2, LV = P.lv, H = LV[LV.length - 1][0], FOOT = P.foot;
    const paint = [], rest = [], to = (c) => (c === 'P' ? paint : rest), hex = (c) => HEX[c];
    const box = (c, sx, sy, sz, x, y, z) => this.vbox(to(c), sx, sy, sz, x, y, z, hex(c));
    const lv = (y) => {
      let j = 0; while (j < LV.length - 2 && y > LV[j + 1][0]) j++;
      const a = LV[j], b = LV[j + 1], f = clamp((y - a[0]) / (b[0] - a[0]), 0, 1);
      return [lerp(a[1], b[1], f), lerp(a[2], b[2], f)];
    };
    // the part of the half width at a distance back from an end
    const share = (E, d) => {
      if (d >= E[0][0]) return 1;
      for (let j = 1; j < E.length; j++) if (d >= E[j][0]) return lerp(E[j][1], E[j - 1][1], (d - E[j][0]) / ((E[j - 1][0] - E[j][0]) || 1));
      return 0;
    };
    // a piece of the surface: a grid of points turned to face outwards
    const grid = (c, rows, out) => {
      const pos = [], tri = (a, b, d) => {
        const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
        const m = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        if (Math.hypot(...m) < 1e-9) return;
        pos.push(...a, ...(m[0] * out[0] + m[1] * out[1] + m[2] * out[2] * Math.sign(out[2] ? 1 : a[2]) < 0 ? [...d, ...b] : [...b, ...d]));
      };
      for (let r = 0; r + 1 < rows.length; r++) for (let j = 0; j + 1 < rows[r].length; j++) {
        const A = rows[r][j], B = rows[r][j + 1], C = rows[r + 1][j + 1], D = rows[r + 1][j];
        tri(A, B, C); tri(A, C, D);
      }
      this.vsurf(to(c), pos, hex(c));
    };
    // the body: a shell in bands of colour, closed at the top and the foot
    const ring = (y) => { const [ins, p] = lv(y); const o = this.vplan(L, hw, fe, be, ins, lf ? p : 0, lb ? p : 0); return [...o, o[0]].map(([x, z]) => [x, y, z]); };
    let y0 = FOOT;
    for (const [y1, c] of P.bands) {
      const ys = [y0, ...LV.map((l) => l[0]).filter((y) => y > y0 + 1e-6 && y < y1 - 1e-6), y1], pos = [];
      for (let r = 0; r + 1 < ys.length; r++) {
        const a = ring(ys[r]), b = ring(ys[r + 1]);
        for (let j = 0; j + 1 < a.length; j++) pos.push(...a[j], ...a[j + 1], ...b[j + 1], ...a[j], ...b[j + 1], ...b[j]);
      }
      this.vsurf(to(c), pos, hex(c));
      y0 = y1;
    }
    const top = ring(H), foot = ring(FOOT), lid = [];
    for (let j = 1; j + 2 < top.length; j++) lid.push(...top[0], ...top[j], ...top[j + 1]);
    this.vsurf(rest, lid, HEX.R, 1); lid.length = 0;
    for (let j = 1; j + 2 < foot.length; j++) lid.push(...foot[0], ...foot[j], ...foot[j + 1]);
    this.vsurf(rest, lid, HEX.D, -1);
    // laid on it, out by d, its corners rounded by r: from a to b along, the heights lo to hi (each a number, or a pair)
    const patch = (c, at, a, b, lo, hi, d, r = 0, knots = []) => {
      const m = Math.max(1, Math.ceil((b - a) / 0.3)), us = new Set(knots.filter((u) => u > a && u < b));
      for (let j = 0; j <= m; j++) us.add(a + (b - a) * j / m);
      if (r) for (const f of [0.08, 0.3, 0.62, 1]) { us.add(a + r * f); us.add(b - r * f); }
      const U = [...us].sort((p, q) => p - q), val = (v, u) => (Array.isArray(v) ? lerp(v[0], v[1], (u - a) / (b - a)) : v);
      const cut = (u) => { const e = Math.min(u - a, b - u); return r && e < r ? r - Math.sqrt(Math.max(0, r * r - (r - e) ** 2)) : 0; };
      const l0 = Math.min(...[lo].flat()), h1 = Math.max(...[hi].flat()), K = Math.max(1, Math.ceil((h1 - l0) / 0.16)), rows = [];
      const fs = new Set(LV.map((l) => (l[0] - l0) / (h1 - l0)).filter((f) => f > 0.02 && f < 0.98));   // (bent where the body is)
      for (let q = 0; q <= K; q++) fs.add(q / K);
      for (const f of [...fs].sort((p, q) => p - q)) rows.push(U.map((u) => at(u, lerp(val(lo, u) + cut(u), val(hi, u) - cut(u), f), d)));
      return rows;
    };
    // (a point of an end's surface, u metres round it from its middle, + towards the doors' side)
    const arc = (E) => { const o = [[0, 0, 0]]; for (let j = E.length - 2; j >= 0; j--) { const [dp, up] = o[o.length - 1]; o.push([E[j][0], E[j][1], o[o.length - 1][2] + Math.hypot(E[j][0] - dp, (E[j][1] - up) * hw)]); } return o; };
    const onEnd = (s) => {
      const Q = arc(s > 0 ? fe : be), last = Q[Q.length - 1];
      const at = (u, y, d) => {
        const w = Math.abs(u), [ins, lean] = lv(y), p = (s > 0 ? lf : lb) ? lean : 0;
        let dep = last[0] + w - last[2], sh = 1;
        if (w < last[2]) { let j = 1; while (Q[j][2] < w) j++; const f = (w - Q[j - 1][2]) / ((Q[j][2] - Q[j - 1][2]) || 1); dep = lerp(Q[j - 1][0], Q[j][0], f); sh = lerp(Q[j - 1][1], Q[j][1], f); }
        return [s * (L / 2 - ins - p - dep + d), y, Math.sign(u) * ((hw - ins) * sh + d * Math.min(1, sh * 1.2))];
      };
      return { at, knots: Q.flatMap((q) => [q[2], -q[2]]) };
    };
    const lay2 = (s, list) => {
      const { at, knots } = onEnd(s);
      for (const [a, b, lo, hi, c, d, r, one] of list) {      // (one: not on the other side too)
        grid(c, patch(c, at, a, b, lo, hi, d, r, knots), [s, 0.15, 0.3]);
        if (a > 0 && !one) grid(c, patch(c, (u, y, dd) => { const q = at(u, y, dd); return [q[0], q[1], -q[2]]; }, a, b, lo, hi, d, r, knots), [s, 0.15, 0.3]);
      }
    };
    const discs = (s, list) => {
      const { at } = onEnd(s), v = (q) => new THREE.Vector3(...q);
      for (const [u0, y, r, c] of list) for (const u of u0 ? [u0, -u0] : [0.001]) {
        const o = v(at(u, y, 0)), nrm = v(at(u + 0.04, y, 0)).sub(v(at(u - 0.04, y, 0))).cross(v(at(u, y + 0.04, 0)).sub(v(at(u, y - 0.04, 0)))).normalize();
        if (nrm.x * s < 0) nrm.negate();
        const put = (rad, h, cc) => rest.push(this.vcolor(new THREE.CylinderGeometry(rad, rad, h, 16).applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), nrm)).translate(o.x, o.y, o.z), cc));
        put(r * 1.25, 0.07, HEX.S); put(r, 0.1, HEX[c]);
      }
    };
    // along a side (z = 1: the doors')
    const side = (c, z, x0, x1, lo, hi, d, r) => {
      const at = (x, y, dd) => { const [ins, p] = lv(y); return [x, y, z * ((hw - ins) * Math.min(share(fe, L / 2 - ins - (lf ? p : 0) - x), share(be, x + L / 2 - ins - (lb ? p : 0))) + dd)]; };
      // (finer round the ends, where it curves)
      const kn = []; for (let k = 0; k < 24; k++) { if (fe.length > 2) kn.push(L / 2 - k * 0.08); if (be.length > 2) kn.push(k * 0.08 - L / 2); }
      grid(c, patch(c, at, x0, x1, lo, hi, d, r, kn), [0, 0, z]);
    };
    const sides = (list, xb, xf) => {
      const [sill, head, pitch, wr] = P.win, DW = 0.67;
      for (const [z, D0] of list) {
      const D = D0.map((d) => (Array.isArray(d) ? d : [d, DW]));
      // the windows, sharing out the lengths between the doors
      const cuts = [...D].sort((a, b) => a[0] - b[0]).flatMap(([x, w]) => [x - w - 0.08, x + w + 0.08]);
      const S = [xb, ...cuts, xf];
      for (let j = 0; j + 1 < S.length; j += 2) {
        const w = S[j + 1] - S[j], m = Math.max(1, Math.round(w / pitch));
        if (w > 0.4) for (let q = 0; q < m; q++) side('G', z, S[j] + w * q / m + 0.07, S[j] + w * (q + 1) / m - 0.07, sill, head, 0.01, wr);
      }
      // the doors: on a high-floor one folding, four painted leaves with a narrow pane above and one below, down over the
      // steps; on the others two leaves of glass
      for (const [x, w] of D) {
        const [d0, d1] = P.door;
        side('K', z, x - w, x + w, d0, d1, 0.012);
        if (P.folding) for (let q = 0; q < 4; q++) {
          const a = x - DW + 0.04 + q * 0.315;
          side(P.leaf || 'P', z, a, a + 0.3, d0 + 0.05, d1 - 0.05, 0.02);
          side('G', z, a + 0.05, a + 0.25, 1.36, d1 - 0.14, 0.026, 0.04); side('G', z, a + 0.05, a + 0.25, d0 + 0.32, 1.26, 0.026, 0.04);
        } else if (w < 0.5) side('G', z, x - w + 0.06, x + w - 0.06, d0 + 0.09, d1 - 0.08, 0.022, 0.04);
        else {
          for (const q of [-1, 0]) side('G', z, x + q * 0.63 + 0.02, x + q * 0.63 + 0.61, d0 + 0.09, d1 - 0.08, 0.022, 0.04);
          if (P.edge) side('P', z, x - 0.05, x + 0.05, d0 + 0.05, d1 - 0.05, 0.026);
        }
      }
    }
    };
    return { paint, rest, box, lv, side, sides, lay2, discs };
  },
  tramGeo(key, T, i) {
    const k = key + ':' + i, cache = this._tramGeo || (this._tramGeo = new Map());
    if (cache.has(k)) return cache.get(k);
    const P = this.TRAM_LOOKS[T.look], n = T.sections, HEX = this.TRAM_HEX;
    const secs = this.tramSecs(T), gap = this.tramGap(T), L = secs[i], hw = P.W / 2, H = P.lv[P.lv.length - 1][0], FOOT = P.foot;
    // (a coupled pair: each car a whole tram, its cab in front)
    const cabF = i === 0 || !!T.coupled, endB = i === n - 1 || !!T.coupled;
    const FLAT = [[0, 1], [0, 0]], fe = cabF ? P.nose : FLAT, be = endB ? P.tail || P.nose : FLAT;
    const { paint, rest, box, lv, side, sides, lay2, discs } = this.vbody(P, L, fe, be, cabF, endB);
    const { doors, bogies } = P.lay(i, n, L), from = P.win[4];
    const left = P.bidi ? P.lay(n - 1 - i, n, L).doors.map((d) => (Array.isArray(d) ? [-d[0], d[1]] : -d)) : [];
    sides([[1, doors], [-1, left]], endB ? from - L / 2 : 0.14 - L / 2, cabF ? L / 2 - from : L / 2 - 0.14);
    // the skirt open over the bogies of a high-floor one
    if (P.high) for (const z of [-1, 1]) for (const b of bogies) { const a0 = Math.max(b - 1.25, -L / 2 + 0.02), a1 = Math.min(b + 1.25, L / 2 - 0.02); if (a1 > a0) side('K', z, a0, a1, P.foot, 0.6, 0.012, 0.08); }
    // the bogies: two side frames outside the wheels, a bolster across, four wheels (one under a joint is hung on the
    // middle section, its half under the next)
    for (const bx of bogies) {
      const r = P.high ? 0.35 : 0.3, y = P.high ? 0.42 : 0.34;
      for (const z of [-1, 1]) box('D', 2.3, 0.2, 0.1, bx, y, z * 0.95);
      box('D', 0.6, 0.2, 1.7, bx, y, 0);
      for (const x of [-0.93, 0.93]) for (const z of [-1, 1]) rest.push(this.vcolor(new THREE.CylinderGeometry(r, r, 0.12, 14).rotateX(Math.PI / 2).translate(bx + x, r, z * 0.78), 0x3a3a3a));
    }
    if (P.high && bogies.length > 1 && !(gap && i && !T.coupled)) box('D', bogies[0] - bogies[1] - 2.8, 0.22, P.W - 0.5, (bogies[0] + bogies[1]) / 2, FOOT - 0.06, 0);
    if (cabF) { lay2(1, P.face); discs(1, P.lamps); }
    if (endB) { lay2(-1, P.bidi ? P.face : P.back); discs(-1, P.bidi ? P.lamps : P.tails); }
    if (P.high) for (const s of [cabF && 1, endB && -1]) if (s) box('D', 0.45, 0.14, 0.22, s * (L / 2 + 0.1), 0.5, 0);
    // mirrors on arms at a cab's front corners
    const mirrors = (s) => { for (const z of [-1, 1]) { const x = s * (L / 2 - lv(2.4)[1] - P.nose[2][0]), w = z * (hw * P.nose[2][1]); box('D', 0.05, 0.05, 0.26, x, 2.36, w + z * 0.1); box('D', 0.07, 0.34, 0.18, x + s * 0.02, 2.2, w + z * 0.24); } };
    if (cabF) mirrors(1);
    if (endB && P.bidi) mirrors(-1);
    // between two sections: the bellows (or between the cars of a coupled pair, the coupling)
    if (i > 0 && !T.coupled) box('D', gap + 0.1, H - FOOT - 0.5, P.W - 0.16, L / 2 + gap / 2, (FOOT + H) / 2 - 0.03, 0);
    if (i > 0 && T.coupled) box('D', gap + 0.3, 0.14, 0.2, L / 2 + gap / 2, 0.5, 0);
    // on the roof: the gear in its boxes, and the pantographs up against the contact wire 5.6 m above the rails: the old
    // diamond, or one arm with its knee to the back
    const pans = P.pan.filter(([j]) => T.coupled || j === i), rh = H - 0.02;
    for (const [x, sx, sz, h] of P.gear) if (Math.abs(x) + sx / 2 < L / 2 - (cabF || endB ? 1.9 : 0.3) && !pans.some((p) => Math.abs(p[1] - x) < sx / 2 + 0.9)) {
      const q = (e) => [[x + sx / 2 - e, sz / 2 - e], [x + sx / 2 - e, e - sz / 2], [x - sx / 2 + e, e - sz / 2], [x - sx / 2 + e, sz / 2 - e]];
      this.vloft(rest, q(0), rh, q(0.12), rh + h, 0x9a9ea0);
    }
    for (const [, x, arm, down] of pans) this.panto(rest, x, H, down ? H + 0.42 : 5.55, arm);
    const res = { paint: this.vsmooth(this.vmerge(paint)), rest: this.vsmooth(this.vmerge(rest)), L };
    cache.set(k, res);
    return res;
  },
  // a pantograph on a roof H high, at x along it, its head up at y: one arm with its knee to the back, or the old diamond
  panto(rest, x, H, y, arm) {
    const beam = (a, b, th, hx) => {
      const l = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), g = new THREE.BoxGeometry(l, th, th);
      g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1, 0, 0), new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize()));
      rest.push(this.vcolor(g.translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2), hx));
    };
    const b = H + 0.16, m = (b + y) / 2, C = arm ? 0xb98a2c : 0x5a2f2a, w = arm ? 0.04 : 0.03;
    this.vbox(rest, 1.3, 0.1, 1.0, x, H + 0.08, 0, 0x2a2a2a);
    for (const s of arm ? [-1] : [-1, 1]) {
      const k = x + s * Math.min(1.5, Math.sqrt(Math.max(0.1, 2.0 - ((y - b) / 2) ** 2)));
      if (arm) { beam([x + 0.5, b, 0], [k, m, 0], 0.1, C); for (const z of [-1, 1]) beam([k, m, z * 0.08], [x, y - 0.05, z * 0.42], w, C); }
      else for (const z of [-1, 1]) { beam([x + s * 0.5, b, z * 0.42], [k, m, z * 0.5], w * 1.5, C); beam([k, m, z * 0.5], [x, y - 0.05, z * 0.42], w, C); }
      if (!arm) beam([k, m, -0.5], [k, m, 0.5], w, C);
    }
    for (const s of [-0.13, 0.13]) { beam([x + s, y, -0.58], [x + s, y, 0.58], 0.05, 0x2a2a2a); for (const z of [-1, 1]) beam([x + s, y, z * 0.58], [x + s, y - 0.16, z * 0.82], 0.04, 0x2a2a2a); }
  },
  // a surface of triangles, each three points in a row (up: lying flat, to be turned to face up, 1, or down, -1)
  vsurf(to, pos, hex, up) {
    const nor = [];
    for (let j = 0; j < pos.length; j += 9) {
      const a = pos.slice(j, j + 9), u = [a[3] - a[0], a[4] - a[1], a[5] - a[2]], v = [a[6] - a[0], a[7] - a[1], a[8] - a[2]];
      let m = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const l = Math.hypot(...m) || 1;
      if (up && m[1] * up < 0) { for (let q = 3; q < 6; q++) { pos[j + q] = a[q + 3]; pos[j + q + 3] = a[q]; } m = m.map((w) => -w); }
      for (let q = 0; q < 3; q++) nor.push(m[0] / l, m[1] / l, m[2] / l);
    }
    if (!pos.length) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    if (hex !== undefined) this.vcolor(g, hex);
    to.push(g);
  },
  // a body's edges of less than some 35° shaded round, the sharper ones left sharp
  vsmooth(g) {
    const P = g.attributes.position.array, N = g.attributes.normal.array, at = new Map(), O = N.slice();
    for (let j = 0; j < P.length; j += 3) {
      const k = Math.round(P[j] * 500) + ',' + Math.round(P[j + 1] * 500) + ',' + Math.round(P[j + 2] * 500), l = at.get(k);
      if (l) l.push(j); else at.set(k, [j]);
    }
    for (const l of at.values()) for (const a of l) {
      let x = 0, y = 0, z = 0;
      for (const b of l) if (O[a] * O[b] + O[a + 1] * O[b + 1] + O[a + 2] * O[b + 2] > 0.82) { x += O[b]; y += O[b + 1]; z += O[b + 2]; }
      const m = Math.hypot(x, y, z) || 1;
      N[a] = x / m; N[a + 1] = y / m; N[a + 2] = z / m;
    }
    return g;
  },
  // the outline of a tram's body at some height, round in order: its sides straight, its ends as the profiles fe
  // (front) and be (back) have them; inset: in from all round; pf, pb: the front, the back set back further
  vplan(L, hw, fe, be, inset = 0, pf = 0, pb = 0) {
    const out = [], h = hw - inset, xf = L / 2 - inset - pf, xb = -L / 2 + inset + pb;
    for (let j = 0; j < fe.length; j++) out.push([xf - fe[j][0], h * fe[j][1]]);
    for (let j = fe.length - 1; j >= 0; j--) out.push([xf - fe[j][0], -h * fe[j][1]]);
    for (let j = 0; j < be.length; j++) out.push([xb + be[j][0], -h * be[j][1]]);
    for (let j = be.length - 1; j >= 0; j--) out.push([xb + be[j][0], h * be[j][1]]);
    return out;
  },

  vehicleMesh(v) {
    const T = VEHICLES[v.model], line = v.line, g = new THREE.Group(), col = this.colorMat(line.color);
    const restMat = this.mats.vehicle || (this.mats.vehicle = new THREE.MeshLambertMaterial({ vertexColors: true }));
    g.userData.sections = [];
    g.userData.vehicle = v;
    if (T.mode !== 'tram') {
      // buses and trolleybuses: their real bodies, in sections with their bellows between
      const n = T.sections, gap = T.secs ? (T.len - T.secs.reduce((a, b) => a + b, 0)) / Math.max(1, n - 1) : 0;
      let at = 0;
      for (let i = 0; i < n; i++) {
        const G = this.busGeo(v.model, T, i), s = new THREE.Group();
        s.add(new THREE.Mesh(G.paint, col), new THREE.Mesh(G.rest, restMat));
        if (G.pole !== undefined || (T.mode === 'trolley' && !T.high && i === n - 1)) {
          // two trolley poles from the roof, trailing back and up to the wires 5.8 m above the road (their heads
          // over the back end, as on the real ones)
          const H = G.pole === undefined ? 3.5 : 3.4, base = G.pole === undefined ? -G.L / 2 + this.POLE_BASE : G.pole, len = 6.0, a = Math.asin((5.8 - H) / len);
          for (const z of [-0.3, 0.3]) {
            const pole = new THREE.Mesh(new THREE.BoxGeometry(len, 0.07, 0.07), this.mats.under);
            pole.position.set(base - Math.cos(a) * len / 2, H + Math.sin(a) * len / 2, z); pole.rotation.z = -a; s.add(pole);
          }
        }
        g.add(s);
        g.userData.sections.push({ obj: s, off: at + G.L / 2, L: G.L, gap });
        at += G.L + gap;
      }
      return g;
    }
    // trams: their bodies section by section
    const n = T.sections, gap = this.tramGap(T);
    let at = 0;
    for (let i = 0; i < n; i++) {
      const G = this.tramGeo(v.model, T, i), s = new THREE.Group();
      s.add(new THREE.Mesh(G.paint, col), new THREE.Mesh(G.rest, restMat));
      g.add(s);
      g.userData.sections.push({ obj: s, off: at + G.L / 2, L: G.L, gap });
      at += G.L + gap;
    }
    return g;
  },

  removeVehicle(v) {
    const m = this.vehMeshes.get(v);
    if (m) { this.vehGroup.remove(m); this.vehMeshes.delete(v); m.traverse((o) => o.geometry && !o.geometry.userData.shared && o.geometry.dispose()); }
  },
  recolor(line) { for (const v of line.vehicles) this.removeVehicle(v); },

  updateVehicles() {
    const tmp = {}, tmp2 = {};
    const alive = new Set();
    for (const l of Net.lines) for (const v of l.vehicles) {
      alive.add(v);
      let m = this.vehMeshes.get(v);
      if (v.state === 'parked' || !l.dirs) { if (m) m.visible = false; continue; }
      if (!m) { m = this.vehicleMesh(v); this.vehMeshes.set(v, m); this.vehGroup.add(m); }
      m.visible = true;
      const d = l.dirs[v.dir], P = d.poly, tram = l.mode === 'tram';
      // (a point of the path; before its start, just pulled out of the terminus, or past its end, on straight)
      const on = (s, out) => {
        P.at(s, out);
        if (s < 0) { out.x += out.dx * s; out.z += out.dz * s; } else if (s > P.len) { out.x += out.dx * (s - P.len); out.z += out.dz * (s - P.len); }
        return out;
      };
      // each section hung on the one in front, as a trailer is: the first steered by its front wheels along the
      // path, each one after drawn by the joint at its front end; each turned to point from its own rear wheels on
      // the path to the front, so that in a turn the sections swing in and the bellows bend
      let jx = 0, jz = 0;
      m.userData.sections.forEach((sec, i) => {
        const s = v.s - sec.off, L = sec.L || 10, half = L / 2 + (sec.gap || 0) / 2;
        const fo = i === 0 ? L / 2 - (tram ? 1.6 : 2.6) : half, ro = tram ? L / 2 - Math.min(1.6, L * 0.3) : L / 2 - Math.min(3, L * 0.3);
        if (i === 0) { on(s + fo, tmp); jx = tmp.x; jz = tmp.z; }
        on(s - ro, tmp2);
        let ux = jx - tmp2.x, uz = jz - tmp2.z;
        const n = Math.hypot(ux, uz);
        if (n < 0.5) { on(s, tmp2); ux = tmp2.dx; uz = tmp2.dz; } else { ux /= n; uz /= n; }
        const cx = jx - ux * fo, cz = jz - uz * fo;
        on(s, tmp); const y = tmp.y;
        on(s - 3, tmp2); const yb = tmp2.y; on(s + 3, tmp2); const yf = tmp2.y;
        sec.obj.position.set(cx, y, cz);
        sec.obj.rotation.set(0, Math.atan2(-uz, ux), Math.atan2(yf - yb, 6));
        jx = cx - ux * half; jz = cz - uz * half;
      });
      // hidden in tunnels
      const sp = d.spans[v.span || 0];
      m.visible = !(sp && sp.e.tunnel);
    }
    for (const v of [...this.vehMeshes.keys()]) if (!alive.has(v)) this.removeVehicle(v);
  },

  // ---------- little people waiting at the stops ----------
  updatePeople(dt) {
    if ((this.peopleTimer -= dt) > 0) return;
    this.peopleTimer = 0.5;
    const M = new THREE.Matrix4(), c = new THREE.Color(), im = this.people;
    let n = 0;
    for (const st of Net.stops.values()) {
      const e = st.e, q = e.poly.at(st.s), o = this.stopSides(st).o - (st.platform ? 0.2 : 0), one = this.stopSides(st).sides.length === 1;
      let k = 0;
      for (const [code, list] of st.q) {
        const line = Net.lines.find((l) => l.id === code >> 1);
        if (!line) continue;
        // people wait on the side the vehicle stops on (direction 0 and 1 drive on opposite sides)
        const d = line.dirs[code & 1], sIdx = d.stops.findIndex((x) => x.ref === st);
        if (sIdx < 0) continue;
        const pt = d.poly.at(d.stops[sIdx].s);
        const side = one ? 1 : Math.sign((pt.x - q.x) * -q.dz + (pt.z - q.z) * q.dx) || 1;
        const shown = Math.min(list.length, 24);
        for (let i = 0; i < shown && n < im.instanceMatrix.count; i++, k++) {
          const h = (st.id * 97 + k * 31) % 100 / 100, along = (k % 8) * 1.4 - 5 + h * 0.5, out = o + (e.bridge ? Math.floor(k / 8) * 0.3 : 0.3 + Math.floor(k / 8) * 0.9) + h * 0.3;
          const x = q.x + q.dx * along - q.dz * out * side, z = q.z + q.dz * along + q.dx * out * side;
          M.makeTranslation(x, this.standY(e, clamp(st.s + along, 0, e.len), side, x, z) + (st.platform ? 0.35 : 0), z);
          im.setMatrixAt(n, M);
          c.setHSL(h, 0.45, 0.45 + (k % 3) * 0.1); im.setColorAt(n, c);
          n++;
        }
      }
    }
    im.count = n;
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
  },
};
