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
      pos.push(x1, (dr ? Terrain.height(x1, z1) : p.y) + lift, z1, x2, (dr ? Terrain.height(x2, z2) : p.y) + lift, z2);
    }
    for (let i = 0; i < n - 1; i++) {
      const a = base + 2 * i;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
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
    for (const id of Net.track) { const e = City.edges[id]; if (!e.tunnel && !e.track0) { nodes.add(e.a); nodes.add(e.b); } }
    const trim = new Map();         // `${edge id}:${node id}` -> how far short of that node its track stops
    for (const n of nodes) {
      const arms = [];
      for (const j of n.adj) {
        if (!isT(j.e) || j.e.a === j.e.b || arms.some((a) => a.e === j.e)) continue;
        let pts = this.edgePts(j.e); if (!j.fwd) pts = [...pts].reverse();
        const t = Math.min(TRIM, j.e.len * 0.4);
        arms.push({ e: j.e, pts, t, P: along(pts, t), G: j.e.cls === TRAMWAY ? 0 : TRACK_GAP });
      }
      if (arms.length < 2) continue;
      for (const a of arms) trim.set(`${a.e.id}:${n.id}`, a.t);
      // which streets are joined here: a bend joins its two; at a junction the track runs straight on, and turns
      // where it was laid turning or a tram line turns; a stub that would join nothing joins all it can
      const pairs = new Set(), key = (A, B) => arms.indexOf(A) * 64 + arms.indexOf(B);
      const join = (A, B) => { if (!(A.e.track0 && B.e.track0)) { pairs.add(key(A, B)); pairs.add(key(B, A)); } };
      const dot = (A, B) => A.P.ux * B.P.ux + A.P.uz * B.P.uz;
      if (arms.length === 2) join(arms[0], arms[1]);
      else {
        const straight = (A) => arms.reduce((b, B) => (B !== A && dot(A, B) < -0.7 && (!b || dot(A, B) < dot(A, b)) ? B : b), null);
        for (const A of arms) { const B = straight(A); if (B && straight(B) === A) join(A, B); }
        for (const A of arms) for (const B of arms) if (A !== B && turns.has(Net.turnKey(A.e, B.e))) join(A, B);
        for (const A of arms) {
          if (A.e.track0 || arms.some((B) => pairs.has(key(A, B)))) continue;
          for (const B of arms) if (B !== A && dot(A, B) < 0.6) join(A, B);
        }
      }
      // the track a tram takes out of arm a (coming in) or into arm a (going out): on the real track where
      // that street has one, otherwise beside the street's middle, on the right
      const end = (a, out) => {
        const dx = out ? a.P.ux : -a.P.ux, dz = out ? a.P.uz : -a.P.uz;
        if (a.e.track0) { const pr = City.trackPair(a.P.x, a.P.z, dx, dz); if (pr) return { x: pr[1].x, y: pr[1].y, z: pr[1].z }; }
        return { x: a.P.x - dz * a.G, y: a.P.y, z: a.P.z + dx * a.G };
      };
      for (const A of arms) for (const B of arms) {
        if (!pairs.has(key(A, B))) continue;
        const S = end(A, false), E = end(B, true), k = Math.hypot(E.x - S.x, E.z - S.z) * 0.4;
        const c1 = { x: S.x - A.P.ux * k, z: S.z - A.P.uz * k }, c2 = { x: E.x - B.P.ux * k, z: E.z - B.P.uz * k };
        const fix = A.e.bridge || B.e.bridge, m = Math.max(4, Math.ceil(Math.hypot(E.x - S.x, E.z - S.z) / 1.5)), pts = [];
        for (let i = 0; i <= m; i++) {
          const t = i / m, u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
          pts.push({ x: a * S.x + b * c1.x + c * c2.x + d * E.x, y: lerp(S.y, E.y, t), z: a * S.z + b * c1.z + c * c2.z + d * E.z, fix });
        }
        lay(pts, 0, false, true);
      }
    }
    for (const id of Net.track) {
      const e = City.edges[id];
      if (e.tunnel || e.track0) continue;
      const pts = this.edgePts(e), ta = trim.get(`${e.id}:${e.a.id}`) || 0, tb = trim.get(`${e.id}:${e.b.id}`) || 0;
      const run = fixed(e, ta || tb ? cut(pts, ta, e.len - tb) : pts);
      if (e.cls === TRAMWAY) lay(run, 0, true, true);
      else for (const side of [-1, 1]) lay(run, side * TRACK_GAP, false, true);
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
    // track: the real tracks just as they lie, and new track down the middle of the street (standard gauge,
    // rails 1.435 m apart, set in a concrete strip in the street or in grass on a track of its own)
    const railP = [], railI = [], bedP = [], bedI = [], grassP = [], grassI = [];
    const lay = (pts, o, grass, drape = false) => {
      if (grass) this.ribbon(pts, o, 3.0, 0.2, grassP, grassI, drape); else this.ribbon(pts, o, 2.5, 0.2, bedP, bedI, drape);
      this.ribbon(pts, o - 0.72, 0.12, 0.27, railP, railI, drape);
      this.ribbon(pts, o + 0.72, 0.12, 0.27, railP, railI, drape);
    };
    for (const t of City.trams || []) {
      if (t.tunnel) continue;
      const pts = this.densify(t.pts, 4, t.bridge);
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
        lay(pts.slice(i, j + 1), 0, !paved[i]);
        i = j;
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
    if (e.oneway && !st.platform) return { sides: [1], o: Math.max(laneOffset(e) + 2.4, e.width / 2 + 1.3) };
    return { sides: [-1, 1], o: laneOffset(e) + (st.platform ? 2.6 : 2.4) };
  },
  stopMesh(st) {
    const g = new THREE.Group(), e = st.e, q = e.poly.at(st.s), { sides, o } = this.stopSides(st);
    const ang = Math.atan2(-q.dz, q.dx);
    for (const side of sides) {
      const x = q.x - q.dz * o * side, z = q.z + q.dx * o * side, y = e.bridge ? q.y : Terrain.height(x, z);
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
  // coloured in itself), made once a model and shared. How the body looks (T.look):
  //   sorNB (the default), sorBN, sorNS, citaro, urbino, hess: today's low-floor bodies, each its maker's (see
  //     BUS_LOOKS and lowFloorGeo)
  //   urbanway: the glass up into the roof under a band in the paint, a black mask round the lamps, the engine in a
  //     tower at the back on the left
  //   karosa, karosa9, ikarus, tr14 (the old high-floor ones, T.high): the floor up three steps, so the windows
  //     higher; two flat panes in front (one on the B 941), the destination in a box over them; cream over the
  //     windows; folding doors
  busGeo(key, T, i) {
    const k = key + ':' + i, cache = this._busGeo || (this._busGeo = new Map());
    if (cache.has(k)) return cache.get(k);
    if (this.BUS_LOOKS[T.look || 'sorNB']) { const res = this.lowFloorGeo(T, i, T.look || 'sorNB'); cache.set(k, res); return res; }
    const look = T.look, old = !!T.high, n = T.sections, L = T.secs ? T.secs[i] : T.len, front = i === 0, rear = i === n - 1;
    const W = 2.55, hw = W / 2, H = old ? 3.05 : 2.95, SKIRT = old ? 0.42 : 0.32, BELT = old ? 1.36 : 1.05, EAVE = old ? 2.66 : 2.45, R = 0.5;
    const paint = [], rest = [], c = new THREE.Color();
    const box = (to, sx, sy, sz, x, y, z, hex) => this.vbox(to, sx, sy, sz, x, y, z, hex);
    const GLASS = 0x1d2530, ROOF = 0xeeeeea, DARK = 0x2a2a2a, TYRE = 0x161616, HUB = 0x9a9a9a, CREAM = 0xefe6cf, AMBER = 0xffb02e, LAMP = 0xfff3c4;
    // the body: side panels and ends in the line's colour, the window band round it, the roof (on an old one the
    // band over the windows cream, and a cream stripe under them)
    box(paint, L, BELT - SKIRT, W, 0, (SKIRT + BELT) / 2, 0);
    box(rest, L - 0.02, EAVE - BELT, W - 0.02, 0, (BELT + EAVE) / 2, 0, GLASS);
    box(old ? rest : paint, L, H - EAVE, W, 0, (EAVE + H) / 2, 0, old ? CREAM : undefined);
    // (pillars between the side windows, in the paint, every 1.6 m or so; an old one's windows narrower)
    const np = Math.max(1, Math.round(L / (old ? 1.25 : 1.6)));
    for (let j = 1; j < np; j++) for (const z of [-hw, hw]) box(paint, 0.12, EAVE - BELT, 0.03, -L / 2 + j * L / np, (BELT + EAVE) / 2, z);
    if (old) for (const z of [-1, 1]) box(rest, L - 0.1, 0.1, 0.04, 0, BELT - 0.07, z * (hw + 0.01), CREAM);
    box(rest, L - 0.3, 0.06, W - 0.1, 0, H + 0.03, 0, ROOF);
    box(rest, L - 0.4, 0.2, W - 0.3, 0, SKIRT - 0.1, 0, DARK);                 // (underneath, between the wheels)
    if (front && old) {
      // two flat panes with a pillar between (one big pane on the B 941), the destination in a box over them; under
      // them a black band with the lamps (round, two a side, on a B 732; square on the others), or on an Ikarus a
      // bumper the full width with the lamps over its corners and a bright grille between
      const y0 = BELT - 0.32, y1 = EAVE + 0.04;
      if (look === 'karosa9') box(rest, 0.04, y1 - y0, W - 0.24, L / 2 + 0.01, (y0 + y1) / 2, 0, GLASS);
      else {
        for (const z of [-1, 1]) box(rest, 0.04, y1 - y0, hw - 0.17, L / 2 + 0.01, (y0 + y1) / 2, z * (hw / 2 + 0.03), GLASS);
        box(paint, 0.03, y1 - BELT, 0.24, L / 2, (BELT + y1) / 2, 0);
      }
      box(rest, 0.08, 0.3, W - 0.6, L / 2 + 0.04, EAVE + 0.2, 0, DARK);
      box(rest, 0.04, 0.2, W - 0.8, L / 2 + 0.09, EAVE + 0.2, 0, AMBER);
      if (look === 'ikarus') {
        box(rest, 0.08, 0.28, W, L / 2 + 0.03, SKIRT + 0.14, 0, DARK);
        box(rest, 0.04, 0.2, 1.0, L / 2 + 0.02, SKIRT + 0.45, 0, 0xb8bcc0);
        for (const z of [-1, 1]) box(rest, 0.05, 0.16, 0.42, L / 2 + 0.03, SKIRT + 0.45, z * (hw - 0.3), LAMP);
      } else {
        box(rest, 0.05, 0.42, W - 0.08, L / 2 + 0.02, SKIRT + 0.4, 0, DARK);
        box(rest, 0.07, 0.18, W, L / 2 + 0.03, SKIRT + 0.07, 0, DARK);           // bumper
        if (look === 'karosa') {
          for (const z of [-1, 1]) for (const zz of [hw - 0.24, hw - 0.5]) {
            rest.push(this.vcolor(new THREE.CylinderGeometry(0.09, 0.09, 0.04, 12).rotateZ(Math.PI / 2).translate(L / 2 + 0.05, SKIRT + 0.42, z * zz), LAMP));
          }
        } else for (const z of [-1, 1]) box(rest, 0.05, 0.16, 0.38, L / 2 + 0.05, SKIRT + 0.42, z * (hw - 0.32), LAMP);
      }
      for (const z of [-1, 1]) {
        box(rest, 0.06, 0.06, 0.32, L / 2 - 0.05, 2.35, z * (hw + 0.14), DARK);
        box(rest, 0.08, 0.36, 0.06, L / 2 - 0.05, 2.15, z * (hw + 0.3), DARK);
      }
    } else if (front) {
      // the glass up under a band in the paint with the display behind it at the top, and a black mask round the
      // lamps below
      const top = EAVE + 0.2, bot = 0.74;
      box(rest, 0.04, top - bot, W - 0.2, L / 2 + 0.015, (top + bot) / 2, 0, GLASS);
      box(rest, 0.05, 0.3, W - 0.24, L / 2 + 0.03, top - 0.2, 0, DARK);
      box(rest, 0.05, 0.2, W - 0.6, L / 2 + 0.045, top - 0.2, 0, AMBER);
      box(rest, 0.05, bot - SKIRT, W - 0.04, L / 2 + 0.02, (SKIRT + bot) / 2, 0, DARK);
      for (const z of [-1, 1]) box(rest, 0.05, 0.1, 0.5, L / 2 + 0.05, bot - 0.2, z * (hw - 0.35), LAMP);
      for (const z of [-1, 1]) {
        box(rest, 0.06, 0.06, 0.32, L / 2 - 0.05, 2.2, z * (hw + 0.14), DARK);
        box(rest, 0.08, 0.36, 0.06, L / 2 - 0.05, 2.0, z * (hw + 0.3), DARK);
      }
    } else box(paint, 0.04, H - SKIRT - 0.3, W - 0.1, L / 2 + 0.01, (SKIRT + H) / 2, 0);
    if (rear && old) {
      // a big rear window, under it the engine's grille (a trolleybus has none), tail lights, the line's number
      box(rest, 0.04, EAVE - BELT - 0.2, W - 0.4, -L / 2 - 0.01, (BELT + EAVE) / 2 + 0.05, 0, GLASS);
      if (T.mode === 'bus') box(rest, 0.04, 0.45, W - 0.6, -L / 2 - 0.01, SKIRT + 0.4, 0, DARK);
      for (const z of [-hw + 0.18, hw - 0.18]) box(rest, 0.05, 0.4, 0.2, -L / 2 - 0.02, BELT - 0.2, z, 0xd8282b);
      box(rest, 0.07, 0.18, W, -L / 2 - 0.03, SKIRT + 0.07, 0, DARK);
      box(rest, 0.05, 0.2, 0.8, -L / 2 - 0.02, EAVE + 0.2, 0, AMBER);
    } else if (rear) {
      // the engine at the back, standing in a tower in the left corner: a small rear window high up on the right
      // only, the last side window on the left shut; the grille, tail lights
      box(rest, 0.04, 0.7, hw - 0.3, -L / 2 - 0.01, EAVE - 0.4, hw / 2, GLASS);
      box(paint, 1.4, EAVE - BELT - 0.02, 0.03, -L / 2 + 0.75, (BELT + EAVE) / 2, -hw - 0.005);
      box(paint, 0.03, EAVE - BELT - 0.02, hw - 0.05, -L / 2 - 0.005, (BELT + EAVE) / 2, -hw / 2 - 0.02);
      box(rest, 0.04, 0.5, W - 0.6, -L / 2 - 0.01, 0.75, 0, DARK);
      for (const z of [-hw + 0.15, hw - 0.15]) box(rest, 0.05, 0.6, 0.18, -L / 2 - 0.02, 1.15, z, 0xd8282b);
      box(rest, 0.05, 0.24, W - 0.8, -L / 2 - 0.02, EAVE + 0.29, 0, AMBER);   // (the line's number at the back)
    } else box(paint, 0.04, H - SKIRT - 0.3, W - 0.1, -L / 2 - 0.01, (SKIRT + H) / 2, 0);
    // axles: on a solo bus 2.7 m behind the front and 3.2 m ahead of the back; an articulated one has its middle
    // axle under the front section's back end and the driven one under the rear section (and a section between,
    // its own under its back half). The old ones' wheels nearer the ends
    const axles = n === 1 ? (old ? (look === 'tr14' ? [L / 2 - 2.3, -L / 2 + 2.95] : [L / 2 - 2.45, -L / 2 + 3.05]) : [L / 2 - 2.7, -L / 2 + 3.2])
      : front ? (old ? [L / 2 - 2.3, -L / 2 + 2.2] : [L / 2 - 2.7, -L / 2 + 2.0]) : rear ? [-L / 2 + 2.6] : [-L / 2 + 2.4];
    for (const x of axles) for (const z of [-1, 1]) {
      box(rest, 1.3, 0.62, 0.04, x, SKIRT + 0.3, z * (hw + 0.005), DARK);      // the arch round it
      const t = new THREE.CylinderGeometry(R, R, 0.3, 14).rotateX(Math.PI / 2).translate(x, R, z * (hw - 0.13));
      const h = new THREE.CylinderGeometry(0.24, 0.24, 0.31, 10).rotateX(Math.PI / 2).translate(x, R, z * (hw - 0.13));
      for (const [gm, hex] of [[t, TYRE], [h, HUB]]) {
        c.setHex(hex); const a = new Float32Array(gm.attributes.position.count * 3);
        for (let j = 0; j < a.length; j += 3) { a[j] = c.r; a[j + 1] = c.g; a[j + 2] = c.b; }
        gm.setAttribute('color', new THREE.BufferAttribute(a, 3)); rest.push(gm);
      }
    }
    // doors on the kerb side (+z): double doors, the first beside the driver, the rest spread over the floor
    // between the axles and behind the back one, as on the real bodies
    const doors = n === 1 ? (old ? [L / 2 - 0.95, 0.3, -L / 2 + 1.35] : T.doors === 2 ? [L / 2 - 1.0, -L / 2 + 1.6] : [L / 2 - 1.0, 0.2, -L / 2 + 1.4])
      : front ? (old ? [L / 2 - 0.95, -0.4] : [L / 2 - 1.0, -0.6]) : rear ? (old ? [L / 2 - 1.2, -L / 2 + 1.0] : [L / 2 - 1.6, -L / 2 + 1.2]) : [L / 2 - 1.4, -L / 2 + 0.9];
    for (const x of doors) {
      if (old) {
        // (folding doors of four leaves, down to the step: a frame, the glass, the leaves' edges, a rail across)
        box(rest, 1.3, EAVE - SKIRT, 0.03, x, (SKIRT + EAVE) / 2, hw + 0.01, 0x8a9199);
        box(rest, 1.18, EAVE - SKIRT - 0.1, 0.04, x, (SKIRT + EAVE) / 2, hw + 0.02, 0x4a5d6e);
        for (const d of [-0.3, 0, 0.3]) box(rest, 0.04, EAVE - SKIRT - 0.1, 0.05, x + d, (SKIRT + EAVE) / 2, hw + 0.03, 0x8a9199);
        box(rest, 1.18, 0.05, 0.05, x, BELT - 0.05, hw + 0.03, 0x8a9199);
        continue;
      }
      // (lighter glass than the windows, in a grey frame, split down the middle)
      box(rest, 1.36, EAVE - SKIRT, 0.03, x, (SKIRT + EAVE) / 2, hw + 0.01, 0x8a9199);
      box(rest, 1.22, EAVE - SKIRT - 0.12, 0.04, x, (SKIRT + EAVE) / 2 - 0.02, hw + 0.02, 0x4a5d6e);
      box(rest, 0.05, EAVE - SKIRT - 0.12, 0.05, x, (SKIRT + EAVE) / 2 - 0.02, hw + 0.03, 0x8a9199);
    }
    // what's on the roof: air conditioning (the newer ones; the old ones have hatches to open), the traction gear (a
    // trolleybus)
    const gear = T.mode === 'trolley' && rear ? -L / 2 + this.POLE_BASE + 0.6 : -Infinity;
    if (old) { for (const x of [L / 4, -L / 4]) if (x - 0.4 > gear) box(rest, 0.75, 0.07, 0.75, x, H + 0.035, 0, 0xcfd0cc); }
    else if (front) box(rest, 2.2, 0.28, 1.7, L / 2 - 3.4, H + 0.14, 0, 0xdedfdc);
    if (T.mode === 'trolley' && rear) {
      // (the gear's cover from the poles' base back towards the end; the base 5 m from the back)
      const base = -L / 2 + this.POLE_BASE;
      box(rest, base + 0.3 - (-L / 2 + 0.5), 0.42, 2.1, (base + 0.3 + (-L / 2 + 0.5)) / 2, H + 0.21, 0, 0xd6d8d6);
      box(rest, 0.6, 0.15, 1.2, base, H + 0.49, 0, DARK);
    }
    // the bellows ahead of a rear section, closing the gap to the one in front
    if (!front) {
      const gap = (T.len - T.secs.reduce((a, b) => a + b, 0)) / (n - 1);
      box(rest, gap + 0.3, H - 0.5, W - 0.15, L / 2 + gap / 2, (0.5 + H) / 2, 0, 0x333333);
    }
    const res = { paint: this.vmerge(paint), rest: this.vmerge(rest), L };
    cache.set(k, res);
    return res;
  },

  // the low-floor bodies of today, each as its maker shapes it (T.look): belt, eave: the side windows' sill and top;
  // H: the roof; rf, rb: how round the front and back corners are; bow: how far the middle of the front stands out
  // ahead of its corners; frame: the doors' frames
  //   sorNB: SOR's NB City (and Škoda's trolleybuses in its body): a flat upright front, the windscreen only its
  //     upper half, the face under it in the paint, a dark band with the badge across it, the lamps low in the
  //     corners
  //   sorBN: SOR's BN midibus: an upright front, the windscreen over twin lamps and a grille, a deep bumper
  //   sorNS: SOR's NS: thick black pillars curving round the corners of the windscreen down to the lamps, a pale
  //     chin between them
  //   citaro: the Citaro C2: the windscreen dipping in the middle over a tall face in the paint, the star on it,
  //     big lamps in the rounded corners
  //   urbino: the fourth Urbino: the windscreen down to the lamps' height, the face in the paint with the oval badge,
  //     small angled lamps low in the corners; at the back the upper half black and the window band sweeping up
  //     into the roof at the end of each side
  //   hess: the Swisstrolley and the lighTram: a tram's rounded glass front and a faired roof the whole length
  BUS_LOOKS: {
    sorNB: { belt: 1.1, eave: 2.46, H: 2.98, rf: 0.26, rb: 0.2, bow: 0.05, frame: 0x8a9199 },
    sorBN: { belt: 1.16, eave: 2.42, H: 2.92, rf: 0.3, rb: 0.24, bow: 0.03, frame: 0x8a9199 },
    sorNS: { belt: 1.04, eave: 2.54, H: 2.98, rf: 0.3, rb: 0.24, bow: 0.08, frame: 0x24282c },
    citaro: { belt: 1.12, eave: 2.5, H: 2.98, rf: 0.3, rb: 0.22, bow: 0.1, frame: 0x24282c },
    urbino: { belt: 1.06, eave: 2.6, H: 2.98, rf: 0.32, rb: 0.24, bow: 0.1, frame: 0x24282c },
    hess: { belt: 0.98, eave: 2.6, H: 2.95, rf: 0.45, rb: 0.36, bow: 0.18, frame: 0x24282c },
  },
  lowFloorGeo(T, i, look) {
    const P = this.BUS_LOOKS[look], n = T.sections, L = T.secs ? T.secs[i] : T.len, front = i === 0, rear = i === n - 1;
    const W = 2.55, hw = W / 2, SKIRT = 0.32, BELT = P.belt, EAVE = P.eave, H = P.H, ROOFE = H - 0.16, R = 0.5;
    const diesel = T.mode === 'bus' && !T.electric, tower = diesel && (look === 'citaro' || look === 'sorNB');
    const paint = [], rest = [];
    const box = (to, sx, sy, sz, x, y, z, hex) => this.vbox(to, sx, sy, sz, x, y, z, hex);
    const GLASS = 0x1d2530, ROOF = 0xe9ebe8, DARK = 0x2a2a2a, BLACK = 0x15181b, TYRE = 0x161616, HUB = 0x9a9a9a;
    const AMBER = 0xffb02e, LAMP = 0xfff3c4, RED = 0xc8202a, SILVER = 0xc4c8cc;
    // the outline in plan: the sides straight, the ends (each [set back from the end, out from the middle as a share
    // of the half width], from the side round to the middle) rounded at the corners as the model's are, and the
    // front bowed; an end against the bellows square
    const prof = (r, bow) => {
      const k = 1 - r / hw, s = (u) => bow * u * u + (u > k ? r * (1 - Math.sqrt(Math.max(0, 1 - ((u - k) * hw / r) ** 2))) : 0);
      return [0.2, 0.45, 0.7 * k, k, ...[0.35, 0.6, 0.8, 0.93].map((a) => k + (1 - k) * a), 1].map((u) => [s(u), u]).reverse();
    };
    const fe = front ? prof(P.rf, P.bow) : [[0, 1]], be = rear ? prof(P.rb, 0.03) : [[0, 1]];
    const ol = (inset, pf = 0, pb = 0) => this.vplan(L, hw, fe, be, inset, front ? pf : 0, rear ? pb : 0);
    // the body in layers: tucked in at the bottom, the panels in the paint, the window band (glazed flush, black),
    // the band over the windows, the roof's edge rounded down to it all round
    this.vloft(paint, ol(0.05), SKIRT, ol(0), SKIRT + 0.12);
    this.vloft(paint, ol(0), SKIRT + 0.12, ol(0), BELT);
    this.vloft(rest, ol(0), BELT, ol(0), EAVE, GLASS);
    this.vloft(paint, ol(0), EAVE, ol(0), ROOFE);
    this.vloft(paint, ol(0), ROOFE, ol(0.12, 0.12, 0.1), H);
    box(rest, L - 0.6, 0.02, W - 0.4, 0, H + 0.01, 0, ROOF);
    box(rest, L - 0.4, 0.2, W - 0.3, 0, SKIRT - 0.1, 0, DARK);                 // (underneath, between the wheels)
    // a piece laid on an end of the body, round its outline (end: 'f' or 'r'): across it from q0 to q1 (q: -1 at the
    // left side, the driver's, 1 at the right; beyond ±1 on back along the side), between the heights y0 and y1
    // (numbers, or functions of q), d out from the body
    const strip = (to, end, q0, q1, y0, y1, hex, d) => {
      const pr = (end === 'f' ? fe : be).slice().reverse(), sx = end === 'f' ? 1 : -1, E = 0.9, h = hw + d, last = pr[pr.length - 1][0];
      const half = pr.map(([s, u]) => [sx * (L / 2 + d - s), h * u, u]);
      const pts = [[sx * (L / 2 - E), -h, -(1 + (E - last) / hw)]];
      for (let j = half.length - 1; j >= 0; j--) pts.push([half[j][0], -half[j][1], -half[j][2]]);
      for (const p of half) pts.push(p);
      pts.push([sx * (L / 2 - E), h, 1 + (E - last) / hw]);
      // (finer, so that the heights can curve; then cut to q0..q1)
      const fine = [];
      for (let j = 0; j < pts.length - 1; j++) {
        const a = pts[j], b = pts[j + 1], m = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.1));
        for (let t = 0; t < m; t++) fine.push(a.map((v, c) => v + (b[c] - v) * t / m));
      }
      fine.push(pts[pts.length - 1]);
      const cut = [];
      for (let j = 0; j < fine.length - 1; j++) {
        const a = fine[j], b = fine[j + 1];
        if (b[2] < q0 || a[2] > q1) continue;
        const at = (q) => a.map((v, c) => v + (b[c] - v) * (q - a[2]) / ((b[2] - a[2]) || 1));
        if (!cut.length) cut.push(a[2] < q0 ? at(q0) : a);
        cut.push(b[2] > q1 ? at(q1) : b);
      }
      const fy = (f, q) => (typeof f === 'function' ? f(q) : f), pos = [], nor = [];
      for (let j = 0; j < cut.length - 1; j++) {
        const a = cut[j], b = cut[j + 1], dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz);
        if (l < 1e-6) continue;
        let nx = dz / l, nz = -dx / l;
        if (nx * ((a[0] + b[0]) / 2 - sx * (L / 2 - 1.5)) + nz * (a[1] + b[1]) / 2 < 0) { nx = -nx; nz = -nz; }
        const a0 = fy(y0, a[2]), b0 = fy(y0, b[2]), a1 = Math.max(a0, fy(y1, a[2])), b1 = Math.max(b0, fy(y1, b[2]));
        // (two triangles, turned to face outwards)
        const A = [a[0], a0, a[1]], B = [b[0], b0, b[1]], C = [b[0], b1, b[1]], D = [a[0], a1, a[1]];
        const ux = B[0] - A[0], uz = B[2] - A[2], vy = C[1] - B[1];
        const tris = (-uz * vy) * nx + (ux * vy) * nz >= 0 ? [A, B, C, A, C, D] : [A, C, B, A, D, C];
        for (const p of tris) { pos.push(...p); nor.push(nx, 0, nz); }
      }
      if (!pos.length) return;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      if (hex !== undefined) this.vcolor(g, hex);
      to.push(g);
    };
    const both = (to, end, q0, q1, y0, y1, hex, d) => { strip(to, end, q0, q1, y0, y1, hex, d); strip(to, end, -q1, -q0, y0, y1, hex, d); };
    const F = (...a) => strip(rest, 'f', ...a), B2 = (...a) => strip(rest, 'r', ...a);
    const up = (a, b, lo, hi) => (q) => lo + (hi - lo) * clamp((Math.abs(q) - a) / (b - a), 0, 1);   // (rising outwards)
    // the side windows: flush, black between them; on the left at the back of a diesel Citaro or NB the engine's
    // tower in the paint, where the last windows would be
    const np = Math.max(1, Math.round(L / 1.55));
    for (let j = 1; j < np; j++) for (const z of [-hw, hw]) box(rest, 0.07, EAVE - BELT, 0.02, -L / 2 + j * L / np, (BELT + EAVE) / 2, z, BLACK);
    if (rear && tower) {
      box(paint, 1.5 - P.rb, EAVE - BELT + 0.01, 0.02, -L / 2 + P.rb + (1.5 - P.rb) / 2 + 0.02, (BELT + EAVE) / 2, -hw - 0.004);
      strip(paint, 'r', -1.6, 0, BELT - 0.005, EAVE + 0.005, undefined, 0.006);
    }
    if (front) {
      const sm = fe[0][0];
      // mirrors hanging forward from the top of the front corners, on arms
      for (const z of [-1, 1]) {
        box(rest, 0.5, 0.05, 0.05, L / 2 - sm + 0.18, ROOFE - 0.25, z * (hw - 0.02), DARK);
        box(rest, 0.05, 0.05, 0.3, L / 2 - sm + 0.42, ROOFE - 0.25, z * (hw + 0.12), DARK);
        box(rest, 0.07, 0.42, 0.2, L / 2 - sm + 0.42, ROOFE - 0.5, z * (hw + 0.26), DARK);
      }
      if (look === 'sorNB') {
        F(-1.14, 1.14, 1.22, ROOFE - 0.02, GLASS, 0.01);                       // the windscreen, the upper half
        F(-1.08, 1.08, 1.15, 1.23, BLACK, 0.012);
        F(-0.98, 0.98, ROOFE - 0.36, ROOFE - 0.05, BLACK, 0.014);            // the destination behind its top
        F(-0.7, 0.7, ROOFE - 0.32, ROOFE - 0.09, AMBER, 0.018);
        F(-0.46, 0.46, 0.86, 1.02, BLACK, 0.012);                             // the band with the badge
        F(-0.08, 0.08, 0.9, 0.98, SILVER, 0.016);
        both(rest, 'f', 0.6, 1.07, 0.5, 0.7, BLACK, 0.012);                  // the lamps low in the corners
        both(rest, 'f', 0.66, 0.9, 0.55, 0.66, LAMP, 0.016);
        both(rest, 'f', 0.93, 1.04, 0.55, 0.66, AMBER, 0.016);
        both(rest, 'f', 0.7, 0.84, 0.4, 0.45, LAMP, 0.016);
        F(-1.12, 1.12, SKIRT, SKIRT + 0.07, BLACK, 0.02);
      } else if (look === 'sorBN') {
        F(-1.0, 1.0, 1.02, EAVE - 0.02, GLASS, 0.01);
        both(rest, 'f', 0.99, 1.16, BELT, EAVE - 0.02, GLASS, 0.01);
        F(-1.12, 1.12, EAVE + 0.02, ROOFE - 0.04, BLACK, 0.012);
        F(-0.7, 0.7, EAVE + 0.07, ROOFE - 0.09, AMBER, 0.016);
        both(rest, 'f', 0.62, 1.02, 0.54, 0.78, BLACK, 0.012);               // twin lamps a side
        both(rest, 'f', 0.67, 0.8, 0.59, 0.73, LAMP, 0.016);
        both(rest, 'f', 0.84, 0.97, 0.59, 0.73, LAMP, 0.016);
        F(-0.5, 0.5, 0.56, 0.78, 0x3a3e42, 0.012);
        for (const y of [0.6, 0.66, 0.72]) F(-0.46, 0.46, y, y + 0.025, 0x8a9096, 0.015);
        F(-1.14, 1.14, SKIRT, SKIRT + 0.22, DARK, 0.045);
      } else if (look === 'sorNS') {
        F(-0.98, 0.98, 0.95, ROOFE - 0.02, GLASS, 0.01);                       // the windscreen
        F(-0.98, 0.98, 0.9, 0.96, BLACK, 0.012);
        both(rest, 'f', 0.8, 1.3, up(0.8, 1.2, 0.9, 0.7), ROOFE - 0.02, BLACK, 0.013);   // the black pillars curving round it
        both(rest, 'f', 0.56, 1.28, SKIRT + 0.07, up(0.56, 1.2, 0.5, 0.71), 0xdfe2e4, 0.011);  // pale corners with the lamps
        both(rest, 'f', 0.76, 1.08, 0.42, 0.6, BLACK, 0.015);
        both(rest, 'f', 0.8, 0.92, 0.46, 0.56, LAMP, 0.019);
        both(rest, 'f', 0.95, 1.04, 0.46, 0.56, LAMP, 0.019);
        F(-0.14, 0.14, 0.62, 0.7, 0x2a2e33, 0.014);
        F(-0.8, 0.8, ROOFE - 0.38, ROOFE - 0.08, BLACK, 0.016);
        F(-0.62, 0.62, ROOFE - 0.34, ROOFE - 0.12, AMBER, 0.02);
        F(-1.14, 1.14, SKIRT, SKIRT + 0.07, BLACK, 0.02);
      } else if (look === 'citaro') {
        F(-1.14, 1.14, (q) => 1.0 + 0.16 * q * q, ROOFE - 0.03, GLASS, 0.01); // dipping in the middle, up into the roof
        F(-1.1, 1.1, (q) => 0.93 + 0.16 * q * q, (q) => 1.01 + 0.16 * q * q, BLACK, 0.012);
        F(-0.9, 0.9, ROOFE - 0.4, ROOFE - 0.05, BLACK, 0.016);                // the display in a black band at the top
        F(-0.68, 0.68, ROOFE - 0.35, ROOFE - 0.1, AMBER, 0.02);
        both(rest, 'f', 0.62, 1.1, up(0.62, 1.05, 0.52, 0.6), up(0.62, 1.05, 0.74, 0.9), 0x3a3f45, 0.013);  // big lamps in the corners
        both(rest, 'f', 0.68, 0.88, 0.58, 0.7, LAMP, 0.017);
        both(rest, 'f', 0.91, 1.04, up(0.91, 1.04, 0.62, 0.68), up(0.91, 1.04, 0.74, 0.84), 0xe8ecef, 0.017);
        rest.push(this.vcolor(new THREE.CylinderGeometry(0.12, 0.12, 0.03, 20).rotateZ(Math.PI / 2).translate(L / 2 + 0.02, 0.74, 0), SILVER));
        rest.push(this.vcolor(new THREE.CylinderGeometry(0.09, 0.09, 0.03, 20).rotateZ(Math.PI / 2).translate(L / 2 + 0.03, 0.74, 0), 0x3a3f45));
        F(-1.12, 1.12, SKIRT, SKIRT + 0.1, BLACK, 0.02);
      } else if (look === 'urbino') {
        F(-1.16, 1.16, 0.88, ROOFE - 0.02, GLASS, 0.01);                       // the windscreen down to the lamps' height
        F(-1.1, 1.1, 0.83, 0.89, BLACK, 0.012);
        F(-0.88, 0.88, ROOFE - 0.38, ROOFE - 0.06, BLACK, 0.016);
        F(-0.66, 0.66, ROOFE - 0.34, ROOFE - 0.1, AMBER, 0.02);
        both(rest, 'f', 0.6, 1.12, 0.4, up(0.6, 1.0, 0.5, 0.66), BLACK, 0.013);   // small angled lamps low in the corners
        both(rest, 'f', 0.7, 0.86, 0.44, 0.52, LAMP, 0.017);
        both(rest, 'f', 0.9, 1.04, up(0.9, 1.04, 0.55, 0.59), up(0.9, 1.04, 0.59, 0.63), 0xf2f6ff, 0.017);
        F(-0.15, 0.15, 0.66, 0.75, SILVER, 0.014);                           // the oval badge
        F(-0.11, 0.11, 0.685, 0.725, 0x5a6068, 0.016);
        F(-1.12, 1.12, SKIRT, SKIRT + 0.08, BLACK, 0.02);
      } else if (look === 'hess') {
        F(-1.18, 1.18, 0.76, H - 0.02, GLASS, 0.01);                          // a tram's glass front, framed in black
        F(-1.18, 1.18, 0.7, 0.77, BLACK, 0.01);
        both(rest, 'f', 0.56, 1.16, 0.46, up(0.56, 1.1, 0.6, 0.68), BLACK, 0.012);   // the chin in the paint, the lamps in it
        both(rest, 'f', 0.64, 0.94, 0.5, 0.6, LAMP, 0.016);
        both(rest, 'f', 0.98, 1.1, 0.5, 0.6, AMBER, 0.016);
        F(-0.3, 0.3, 0.52, 0.56, SILVER, 0.014);
        F(-0.75, 0.75, H - 0.42, H - 0.14, BLACK, 0.016);
        F(-0.58, 0.58, H - 0.38, H - 0.18, AMBER, 0.02);
        F(-1.12, 1.12, SKIRT, SKIRT + 0.1, BLACK, 0.02);
      }
    } else box(paint, 0.04, H - SKIRT - 0.3, W - 0.1, L / 2 + 0.01, (SKIRT + H) / 2, 0);
    if (rear && look === 'urbino') {
      // (an Urbino's window band sweeping up into the roof at the end of each side)
      const x0 = -L / 2 + P.rb + 0.02, x1 = -L / 2 + 2.6;
      for (const sd of [-1, 1]) {
        const z = sd * (hw + 0.004), pos = [x1, EAVE, z, x0, EAVE, z, x0, ROOFE + 0.02, z];
        if (sd > 0) pos.splice(0, 6, x0, EAVE, z, x1, EAVE, z);
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, sd, 0, 0, sd, 0, 0, sd], 3));
        rest.push(this.vcolor(g, BLACK));
      }
    }
    if (rear) {
      // the back: the window band shut in the paint, a window in it (on the right of an engine's tower; a blind
      // panel on a battery bus), the tail lights up the corners, the engine's grille, the bumper, the line's number
      strip(paint, 'r', -1.3, 1.3, BELT - 0.01, EAVE + 0.01, undefined, 0.006);
      if (look === 'urbino') {
        B2(-1.3, 1.3, 1.5, ROOFE - 0.02, BLACK, 0.012);
        for (const q of [0.5, 0.6, 0.7]) both(rest, 'r', q, q + 0.07, 0.44, 0.52, q < 0.6 ? LAMP : RED, 0.018);
        B2(-0.8, 0.8, 0.41, 0.55, BLACK, 0.014);
      } else if (look === 'sorNS') B2(-0.98, 0.98, 0.95, EAVE - 0.02, BLACK, 0.012);
      else if (tower) B2(0.06, 0.9, 1.6, EAVE - 0.06, GLASS, 0.012);
      else B2(-0.86, 0.86, look === 'hess' ? 1.2 : 1.35, EAVE - 0.06, T.electric ? 0x2a3440 : GLASS, 0.012);
      if (look === 'urbino') both(rest, 'r', 0.88, 1.14, 0.44, 1.45, RED, 0.016);
      else both(rest, 'r', 0.86, 1.14, 0.72, 1.6, RED, 0.016);
      if (diesel) B2(-0.6, 0.6, 0.58, 1.22, DARK, 0.012);
      B2(-1.1, 1.1, SKIRT, SKIRT + 0.22, DARK, 0.032);
      B2(tower ? 0.25 : -0.3, tower ? 0.75 : 0.3, EAVE - 0.3, EAVE - 0.12, AMBER, 0.018);
    } else box(paint, 0.04, H - SKIRT - 0.3, W - 0.1, -L / 2 - 0.01, (SKIRT + H) / 2, 0);
    // axles: on a solo bus 2.7 m behind the front and 3.2 m ahead of the back; an articulated one has its middle
    // axle under the front section's back end and the driven one under the rear section (and a section between,
    // its own under its back half)
    const axles = n === 1 ? [L / 2 - 2.7, -L / 2 + 3.2] : front ? [L / 2 - 2.7, -L / 2 + 2.0] : rear ? [-L / 2 + 2.6] : [-L / 2 + 2.4];
    for (const x of axles) for (const z of [-1, 1]) {
      // the arch round it, cut out of the side (on a Hess a box over it)
      if (look === 'hess') box(rest, 1.3, 0.62, 0.04, x, SKIRT + 0.3, z * (hw + 0.005), BLACK);
      else rest.push(this.vcolor(new THREE.CircleGeometry(0.6, 16, 0, Math.PI).rotateY(z < 0 ? Math.PI : 0).translate(x, R, z * (hw + 0.006)), BLACK));
      rest.push(this.vcolor(new THREE.CylinderGeometry(R, R, 0.3, 14).rotateX(Math.PI / 2).translate(x, R, z * (hw - 0.13)), TYRE));
      rest.push(this.vcolor(new THREE.CylinderGeometry(0.24, 0.24, 0.31, 10).rotateX(Math.PI / 2).translate(x, R, z * (hw - 0.13)), HUB));
    }
    // doors on the kerb side (+z), double, glazed nearly to the floor: the first beside the driver (just behind the
    // rounded corner), the rest spread over the floor between the axles and behind the back one
    const sm = front ? fe[0][0] : 0;
    const doors = n === 1 ? (T.doors === 2 ? [L / 2 - 1.0, -L / 2 + 1.6] : [L / 2 - 1.0, 0.2, -L / 2 + 1.4])
      : front ? [L / 2 - 1.0, -0.6] : rear ? [L / 2 - 1.6, -L / 2 + 1.2] : [L / 2 - 1.4, -L / 2 + 0.9];
    const top = Math.min(EAVE, 2.5);
    doors.forEach((x0, j) => {
      const x = front && j === 0 ? Math.min(x0, L / 2 - sm - 0.72) : x0;
      box(rest, 1.36, top - SKIRT, 0.03, x, (SKIRT + top) / 2, hw + 0.01, P.frame);
      box(rest, 1.22, top - SKIRT - 0.14, 0.04, x, (SKIRT + top) / 2 - 0.02, hw + 0.02, look === 'hess' ? 0x3d4d5c : 0x2a3540);
      box(rest, 0.05, top - SKIRT - 0.14, 0.05, x, (SKIRT + top) / 2 - 0.02, hw + 0.03, P.frame);
    });
    // what's on the roof, each in a fairing with its edges cut back: air conditioning; the batteries (an electric
    // bus: an Urbino's in white over the front, an NS's in the paint the most of its length); the traction gear (a
    // trolleybus); on a Hess the whole roof faired over, as a tram's
    const pod = (to, x0, x1, w, ht, hex, y = H) => this.vloft(to, [[x1, w / 2], [x1, -w / 2], [x0, -w / 2], [x0, w / 2]], y,
      [[x1 - 0.2, w / 2 - 0.14], [x1 - 0.2, -w / 2 + 0.14], [x0 + 0.2, -w / 2 + 0.14], [x0 + 0.2, w / 2 - 0.14]], y + ht, hex);
    if (look === 'hess') {
      const a = ol(0.1, 0.25, 0.25), b = ol(0.3, 0.7, 0.6);
      this.vloft(paint, a, H - 0.04, b, H + 0.4);
      box(rest, L - (front ? 1.5 : 0.2) - (rear ? 1.3 : 0.2), 0.02, 1.7, (front ? -0.65 : 0) + (rear ? 0.55 : 0), H + 0.41, 0, ROOF);
    } else if (T.electric && look === 'sorNS') {
      if (front) pod(paint, -L / 2 + 2.2, L / 2 - 0.9, 2.3, 0.4);
    } else if (T.electric) {
      if (front) pod(rest, L / 2 - (n === 1 ? 7.2 : 6.6), L / 2 - 1.1, 2.2, 0.38, 0xe6e8e6);
      else pod(rest, -L / 2 + 0.6, L / 2 - 1.8, 2.2, 0.38, 0xe6e8e6);
    } else if (front) pod(rest, L / 2 - 5.4, L / 2 - 2.6, 1.8, 0.26, 0xdedfdc);
    if (T.mode === 'trolley' && rear) {
      // (the gear's cover from the poles' base back towards the end, the base 5 m from the back; on a Hess under
      // its fairing)
      const base = -L / 2 + this.POLE_BASE;
      if (look !== 'hess') pod(rest, -L / 2 + 0.5, base + 0.3, 2.1, 0.42, 0xd6d8d6);
      box(rest, 0.6, 0.15, 1.2, base, 3.43, 0, DARK);
    }
    // the bellows ahead of a section behind the first, closing the gap to the one in front
    if (!front) {
      const gap = (T.len - T.secs.reduce((a, b) => a + b, 0)) / (n - 1);
      box(rest, gap + 0.3, H - 0.5, W - 0.15, L / 2 + gap / 2, (0.5 + H) / 2, 0, 0x333333);
    }
    return { paint: this.vmerge(paint), rest: this.vmerge(rest), L };
  },

  // a tram's sections: their lengths (as built, or the length shared out evenly) and the gap between two
  tramGap(T) {
    if (T.sections < 2) return 0;
    return T.secs ? (T.len - T.secs.reduce((a, b) => a + b, 0)) / (T.sections - 1) : T.coupled ? 0.9 : 0.25;
  },
  tramSecs(T) { return T.secs || Array(T.sections).fill((T.len - this.tramGap(T) * (T.sections - 1)) / T.sections); },
  // a tram section, as the real ones are built: the panels under the windows in the line's colour, the window band
  // all round, the roof; a cab at the front (and at the back too of one driven from either end), its nose shaped
  // as the model's is; doors on the right (on both sides of one driven from either end), bogies where they are.
  // Two geometries a section (paint and the rest, as a bus's), and top: the height the pantograph stands on.
  // How each is built (T.look): high: a high floor, steps up at the doors and the bogies in sight under it, trimmed in
  // cream; bidi: driven from either end; nose, tail (the back of one driven from the front only): the ends in plan;
  // slope: how far the windscreen leans back, dome: the roof curving down to the ends; pillars: how far apart the
  // side windows' pillars stand (a KT8D5's windows run together); disp, lamps: the destination's width, how far apart
  // the lamps are; fair: the shortest section with a fairing on its roof (the low-floor ones); deep: the windscreen
  // reaching below the side windows; visor: the roof's edge out over the windscreen; header: a black band across the
  // top of the windscreen, the destination in it
  TRAM_LOOKS: {
    tatra: { high: true, W: 2.5, nose: 'round', tail: 'round', slope: 0.1, dome: 0.45, pillars: 1.15, disp: 1.1, lamps: 0.6 },        // Tatra T3
    tatra6: { high: true, W: 2.44, H: 3.1, EAVE: 2.6, nose: 'trapez', tail: 'trapez', slope: 0.16, dome: 0.32, pillars: 1.25, disp: 1.2, lamps: 0.62 }, // T6A5
    kt8: { high: true, W: 2.5, nose: 'chamfer', bidi: true, slope: 0.32, dome: 0.2, pillars: 0, disp: 1.4, lamps: 0.66, deep: 0.3 },  // KT8D5
    lowfloor: { W: 2.46, nose: 'taper', bidi: true, BELT: 0.98, EAVE: 2.5, slope: 0.3, dome: 0.25, pillars: 1.7, disp: 1.3, lamps: 0.72, fair: 6 },
    forcity: { W: 2.46, nose: 'vee', tail: 'taper', BELT: 0.86, EAVE: 2.62, slope: 0.55, dome: 0.3, pillars: 2.0, disp: 1.0, lamps: 0.66, fair: 6 }, // 15T
    elektra: { W: 2.46, H: 3.4, nose: 'taper', tail: 'taper', BELT: 0.95, EAVE: 2.62, slope: 0.42, dome: 0.22, pillars: 1.8, disp: 1.2, lamps: 0.7, fair: 6, visor: 0.28 }, // 14T
    combino: { W: 2.3, H: 3.4, nose: 'blunt', bidi: true, BELT: 0.9, EAVE: 2.55, slope: 0.14, dome: 0.12, pillars: 1.55, disp: 1.3, lamps: 0.62, fair: 3, header: true },
    flexity: { W: 2.4, H: 3.35, nose: 'round', bidi: true, BELT: 0.95, EAVE: 2.55, slope: 0.5, dome: 0.35, pillars: 1.8, disp: 1.2, lamps: 0.6, fair: 4.5 },
  },
  tramGeo(key, T, i) {
    const k = key + ':' + i, cache = this._tramGeo || (this._tramGeo = new Map());
    if (cache.has(k)) return cache.get(k);
    const look = T.look || 'lowfloor', P = this.TRAM_LOOKS[look], high = !!P.high, n = T.sections;
    const secs = this.tramSecs(T), gap = this.tramGap(T), L = secs[i];
    // (a coupled pair: each car a whole tram, its cab in front)
    const bidi = !!P.bidi;
    const cabF = i === 0 || !!T.coupled, cabB = bidi && i === n - 1, tailB = !bidi && (i === n - 1 || !!T.coupled), endB = cabB || tailB;
    const W = P.W, hw = W / 2;
    const SK = high ? 0.5 : 0.16, BELT = P.BELT || 1.42, EAVE = P.EAVE || 2.55, H = P.H || (high ? 3.06 : 3.3);
    const GLASS = 0x1d2530, DARK = 0x2a2a2a, ROOF = 0xdcdcd6, CREAM = 0xefe6cf, AMBER = 0xffb02e, LAMP = 0xfff3c4, RED = 0xd8282b;
    // the ends in plan: [back from the end, part of the half width] from the side round to the middle
    const NOSE = {
      round: [[1.5, 1], [0.9, 0.94], [0.44, 0.82], [0.13, 0.68], [0, 0.56]],
      chamfer: [[0.6, 1], [0, 0.76]],
      trapez: [[1.0, 1], [0.12, 0.72], [0, 0.68]],
      blunt: [[0.55, 1], [0.12, 0.9], [0, 0.84]],
      taper: [[1.5, 1], [0.7, 0.9], [0.2, 0.74], [0, 0.62]],
      vee: [[2.1, 1], [1.15, 0.8], [0.45, 0.46], [0, 0.2]],
      flat: [[0, 1]],
    };
    const fe = NOSE[cabF ? P.nose : 'flat'], be = NOSE[cabB ? P.nose : tailB ? P.tail : 'flat'];
    // and in elevation: at each height, how far in from all round and how far back the ends are (the bottom of a
    // nose tucked in, the windscreen sloping back, the roof curving down to the ends and the sides)
    const slope = P.slope, dome = P.dome;
    const LV = [[SK, 0, 0.12], [BELT, 0, 0], [EAVE, 0, slope], [H - 0.22, 0.02, slope + dome * 0.3], [H, 0.16, slope + dome]];
    const lv = (y) => {
      let j = 0; while (j < LV.length - 2 && y > LV[j + 1][0]) j++;
      const [y0, i0, p0] = LV[j], [y1, i1, p1] = LV[j + 1], f = Math.min(1, Math.max(0, (y - y0) / (y1 - y0)));
      return [i0 + (i1 - i0) * f, p0 + (p1 - p0) * f];
    };
    const plan = (y, out, fwd = 0) => { const [ins, p] = lv(y); return this.vplan(L, hw, fe, be, ins - out, cabF ? p - fwd : 0, endB ? p - fwd : 0); };
    // (a band of the body from y0 up to y1, out from its surface by out; cut where the elevation bends)
    const band = (to, y0, y1, hex, out = 0) => {
      const ys = [y0, ...LV.map((l) => l[0]).filter((y) => y > y0 + 1e-6 && y < y1 - 1e-6), y1];
      for (let j = 0; j + 1 < ys.length; j++) this.vloft(to, plan(ys[j], out), ys[j], plan(ys[j + 1], out), ys[j + 1], hex);
    };
    // (the same over one end only: the nose, s = 1, or the back, s = -1; fwd: further out at the very end)
    const cap = (to, s, y0, y1, hex, out, fwd = 0) => {
      const m = 2 * fe.length, part = (y) => (s > 0 ? plan(y, out, fwd).slice(0, m) : plan(y, out, fwd).slice(m));
      this.vloft(to, part(y0), y0, part(y1), y1, hex);
    };
    // (round an end at height y, from its right side across to its left: the outline of its nose, and laid along it
    // between z0 and z1, a strip hgt high, piece by piece as the nose turns: a display, a bumper, the lamps)
    const rim = (s, y) => {
      const E = s > 0 ? fe : be, [ins, p] = lv(y), h = hw - ins, x = s * (L / 2 - ins - ((s > 0 ? cabF : endB) ? p : 0));
      const pts = E.map(([d, f]) => [x - s * d, h * f]);
      return [...pts, ...pts.slice().reverse().map(([px, pz]) => [px, -pz])];
    };
    const strip = (s, y, z0, z1, hgt, hex) => {
      const R = rim(s, y);
      for (let j = 0; j + 1 < R.length; j++) {
        const [ax, az] = R[j], [bx, bz] = R[j + 1];
        if (az - bz < 1e-6) continue;
        const t0 = Math.max(0, (az - z0) / (az - bz)), t1 = Math.min(1, (az - z1) / (az - bz));
        if (t1 - t0 < 1e-6) continue;
        const px = ax + (bx - ax) * t0, pz = az + (bz - az) * t0, qx = ax + (bx - ax) * t1, qz = az + (bz - az) * t1;
        const len = Math.hypot(qx - px, qz - pz), cx = (px + qx) / 2, cz = (pz + qz) / 2;
        let nx = -(qz - pz) / len, nz = (qx - px) / len;
        if (nx * cx + nz * cz < 0) { nx = -nx; nz = -nz; }
        const g = new THREE.BoxGeometry(0.05, hgt, len + 0.01).rotateY(Math.atan2(-nz, nx)).translate(cx + nx * 0.02, y, cz + nz * 0.02);
        rest.push(this.vcolor(g, hex));
      }
    };
    const paint = [], rest = [];
    const box = (to, sx, sy, sz, x, y, z, hex) => this.vbox(to, sx, sy, sz, x, y, z, hex);
    // the body: the panels under the windows (a high-floor one's with a cream stripe along their top), the window
    // band, the band over it (cream on a high-floor one), the roof
    band(paint, SK, high ? BELT - 0.12 : BELT);
    if (high) band(rest, BELT - 0.12, BELT, CREAM);
    band(rest, BELT, EAVE, GLASS, -0.015);
    band(high ? rest : paint, EAVE, H - 0.22, high ? CREAM : undefined);
    band(rest, H - 0.22, H, ROOF);
    // doors and bogies, section by section as the model's are laid out
    const lay = (j) => {
      const Lj = secs[j], e0 = j === 0, e1 = j === n - 1, s = e0 ? 1 : -1;
      switch (look) {
        case 'tatra': return { doors: [Lj / 2 - 2.3, -0.3, -Lj / 2 + 2.25], bogies: [Lj / 2 - 4.2, -Lj / 2 + 4.2] };
        case 'tatra6': return { doors: [Lj / 2 - 2.0, -0.2, -Lj / 2 + 1.9], bogies: [Lj / 2 - 4.0, -Lj / 2 + 4.0] };
        case 'kt8': return e0 ? { doors: [Lj / 2 - 1.85, -Lj / 2 + 1.3], bogies: [Lj / 2 - 3.9] } : e1 ? { doors: [-Lj / 2 + 1.85, Lj / 2 - 1.3], bogies: [-Lj / 2 + 3.9] }
          : { doors: [0], bogies: [Lj / 2 + gap / 2, -Lj / 2 - gap / 2] };   // (the middle's bogies under the joints)
        case 'forcity': return e0 ? { doors: [Lj / 2 - 2.85, -Lj / 2 + 1.1], bogies: [-0.9] } : e1 ? { doors: [Lj / 2 - 1.1, -Lj / 2 + 2.0], bogies: [0.9] }
          : { doors: [j < n / 2 ? 1.9 : -1.9], bogies: [j < n / 2 ? -0.7 : 0.7] };
        // (a 14T: the ends and the middle on bogies, the short sections between hung from them)
        case 'elektra': return e0 ? { doors: [Lj / 2 - 2.75, -Lj / 2 + 1.0], bogies: [-0.9] } : e1 ? { doors: [Lj / 2 - 1.0, -Lj / 2 + 2.2], bogies: [0.9] }
          : Lj >= 5 ? { doors: [], bogies: [0] } : { doors: [0], bogies: [] };
        // (a Combino: the cab modules and the short ones between on bogies, the long ones hung between them)
        case 'combino': return e0 || e1 ? { doors: [-1.2 * s], bogies: [s * (Lj / 2 - 2.0)] } : Lj < 5 ? { doors: [], bogies: [0] } : { doors: [Lj / 2 - 1.5, -Lj / 2 + 1.5], bogies: [] };
        case 'flexity': return e0 || e1 ? { doors: [-1.4 * s], bogies: [s * (Lj / 2 - 1.5)] } : Lj >= 4.5 ? { doors: [], bogies: [0] } : { doors: [0], bogies: [] };
      }
      if (n === 1) return { doors: [Lj / 2 - 2.3, 0, -Lj / 2 + 2.3], bogies: [Lj / 2 - 4, -Lj / 2 + 4] };
      if (e0 || e1) return { doors: (n === 3 ? [0, -2.6] : [-1.6]).map((x) => x * s), bogies: [s * (Lj / 2 - 1.5)] };
      return Lj >= 6 ? { doors: [Lj / 2 - 1.1, -Lj / 2 + 1.1], bogies: [0] } : { doors: n >= 5 ? [0] : [], bogies: [] };
    };
    const { doors, bogies } = lay(i);
    // pillars between the side windows, where the sides run straight (none where a door is)
    const xa = -L / 2 + be[0][0] + 0.06, xb = L / 2 - fe[0][0] - 0.06, sp = P.pillars;
    if (sp) {
      const m = Math.max(1, Math.round((xb - xa) / sp));
      for (let j = 0; j <= m; j++) {
        const x = xa + (xb - xa) * j / m;
        if (doors.some((d) => Math.abs(d - x) < 0.75)) continue;
        for (const z of [-1, 1]) box(high ? rest : paint, 0.12, EAVE - BELT, 0.03, x, (BELT + EAVE) / 2, z * (hw - 0.015), high ? CREAM : undefined);
      }
    }
    // the doors: on a high-floor one folding ones of four leaves, up the steps from low down; on the others two leaves
    const door = (x, z) => {
      const y0 = SK + 0.02, y1 = EAVE - (high ? 0.03 : 0.08), ym = (y0 + y1) / 2;
      box(rest, 1.32, y1 - y0, 0.03, x, ym, z * (hw + 0.01), 0x8a9199);
      box(rest, 1.2, y1 - y0 - 0.1, 0.04, x, ym, z * (hw + 0.02), 0x4a5d6e);
      for (const d of high ? [-0.3, 0, 0.3] : [0]) box(rest, 0.05, y1 - y0 - 0.1, 0.05, x + d, ym, z * (hw + 0.03), 0x8a9199);
    };
    for (const x of doors) door(x, 1);
    if (bidi) for (const x of lay(n - 1 - i).doors) door(-x, -1);
    // the bogies: two side frames outside the wheels, a bolster across, four wheels
    for (const bx of bogies) {
      const r = high ? 0.33 : 0.3, y = high ? 0.46 : 0.36;
      for (const z of [-1, 1]) box(rest, 2.3, 0.26, 0.1, bx, y, z * 0.9, DARK);
      box(rest, 0.6, 0.22, 1.7, bx, y + 0.02, 0, DARK);
      for (const x of [-0.95, 0.95]) for (const z of [-1, 1]) rest.push(this.vcolor(new THREE.CylinderGeometry(r, r, 0.12, 12).rotateX(Math.PI / 2).translate(bx + x, r, z * 0.72), 0x3a3a3a));
    }
    // (a single Tatra car's gear hangs under its floor between the bogies)
    if (look === 'tatra' || look === 'tatra6') box(rest, 2 * (bogies[0] - 1.3), 0.2, W - 0.6, 0, SK - 0.1, 0, DARK);
    // a cab: its windscreen (a high-floor one's reaching lower than the side windows; the others framed by a black
    // mask), the destination over it, the lamps, the bumper and coupler. The back end of one driven from the front
    // only: its window, the line's number, the tail lights
    const ends = (s, drive) => {
      if (drive && P.deep) cap(rest, s, BELT - P.deep, BELT, GLASS, 0.012);
      if (drive && !high) cap(rest, s, SK + 0.28, BELT, DARK, 0.012);
      if (drive && P.header) cap(rest, s, EAVE - 0.36, EAVE + 0.02, DARK, 0.012);
      if (drive && P.visor) cap(paint, s, EAVE + 0.02, EAVE + 0.14, undefined, 0.012, P.visor);
      const dy = high ? EAVE + 0.14 : EAVE - 0.2;
      if (drive) strip(s, dy, P.disp / 2, -P.disp / 2, 0.24, AMBER);
      else strip(s, EAVE - 0.16, 0.3, -0.3, 0.2, AMBER);
      const ly = high ? SK + 0.36 : SK + 0.5;
      for (const z of [-P.lamps, P.lamps]) strip(s, ly, z + 0.14, z - 0.14, 0.12, drive ? LAMP : RED);
      strip(s, SK + 0.08, hw, -hw, 0.16, DARK);
      if (high) box(rest, 0.35, 0.14, 0.25, s * (L / 2 + 0.1), SK + 0.12, 0, DARK);
    };
    if (cabF) ends(1, true);
    if (endB) ends(-1, cabB);
    // between two sections: the bellows (or between the cars of a coupled pair, the coupling)
    if (i > 0 && !T.coupled) box(rest, gap + 0.3, H - SK - 0.35, W - 0.2, L / 2 + gap / 2, (SK + 0.15 + H - 0.2) / 2, 0, 0x333333);
    if (i > 0 && T.coupled) box(rest, gap + 0.3, 0.14, 0.24, L / 2 + gap / 2, SK + 0.12, 0, DARK);
    // on the roof: a Tatra's resistors and gear; the low-floor ones' fairings over what they carry up there; the
    // pantograph's base (on the middle section, or each car of a pair)
    let top = H;
    if (look === 'tatra' || look === 'tatra6') box(rest, 1.8, 0.22, 1.1, -L / 2 + 3.6, H + 0.08, 0, 0x6b6f72);
    if (look === 'kt8' && (i === 0 || i === n - 1)) box(rest, 3.0, 0.3, 1.4, (i === 0 ? -1 : 1) * (L / 2 - 2.5), H + 0.12, 0, 0x8a8d90);
    if (P.fair && L >= P.fair) {
      const x1 = cabF ? L / 2 - fe[0][0] - slope - 0.4 : L / 2 - 0.4, x0 = endB ? -L / 2 + be[0][0] + slope + 0.4 : -L / 2 + 0.4;
      const w = hw - 0.22, c = 0.25, w2 = w - 0.08, t = 0.45;
      const oct = (a0, a1, ww) => [[a1, ww - c], [a1 - c, ww], [a0 + c, ww], [a0, ww - c], [a0, -ww + c], [a0 + c, -ww], [a1 - c, -ww], [a1, -ww + c]];
      this.vloft(paint, oct(x0, x1, w), H - 0.04, oct(x0 + t, x1 - t, w2), H + 0.4);
      top = H + 0.4;
    }
    if (i === Math.floor(n / 2) || T.coupled) box(rest, 0.9, 0.12, 1.1, 0, top + 0.06, 0, DARK);
    const res = { paint: this.vmerge(paint), rest: this.vmerge(rest), L, top: top + 0.12 };
    cache.set(k, res);
    return res;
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
        if (T.mode === 'trolley' && i === n - 1) {
          // two trolley poles from the roof, trailing back and up to the wires 5.8 m above the road (their heads
          // over the back end, as on the real ones)
          const H = 3.5, base = -G.L / 2 + this.POLE_BASE, len = 6.0, a = Math.asin((5.8 - H) / len);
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
    // trams: their bodies section by section, the pantograph on the middle one (on each car of a coupled pair)
    const n = T.sections, gap = this.tramGap(T);
    let at = 0;
    for (let i = 0; i < n; i++) {
      const G = this.tramGeo(v.model, T, i), s = new THREE.Group();
      s.add(new THREE.Mesh(G.paint, col), new THREE.Mesh(G.rest, restMat));
      if (i === Math.floor(n / 2) || T.coupled) {
        // pantograph pressed up against the contact wire 5.6 m above the rails: a diamond of arms under the head
        const H = G.top, panY = 5.55, knee = [0.75, H + (panY - H) * 0.5];
        const pan = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.06, 1.6), this.mats.under); pan.position.set(0, panY, 0); s.add(pan);
        for (const sx of [-1, 1]) for (const [y0, y1] of [[H, knee[1]], [knee[1], panY]]) {
          const x0 = y0 === H ? 0 : sx * knee[0], x1 = y1 === panY ? 0 : sx * knee[0];
          const len = Math.hypot(x1 - x0, y1 - y0), arm = new THREE.Mesh(new THREE.BoxGeometry(len, 0.05, 0.05), this.mats.under);
          arm.position.set((x0 + x1) / 2, (y0 + y1) / 2, 0); arm.rotation.z = Math.atan2(y1 - y0, x1 - x0); s.add(arm);
        }
      }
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
          const h = (st.id * 97 + k * 31) % 100 / 100, along = (k % 8) * 1.4 - 5 + h * 0.5, out = o + 0.3 + Math.floor(k / 8) * 0.9 + h * 0.3;
          const x = q.x + q.dx * along - q.dz * out * side, z = q.z + q.dz * along + q.dx * out * side;
          M.makeTranslation(x, (e.bridge ? q.y : Terrain.height(x, z)) + (st.platform ? 0.35 : 0), z);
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
