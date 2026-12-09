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
  // a bus or trolleybus section, as the real one is built (SOR's low-floor City and NS bodies): 2.55 m wide, the
  // side panels in the line's colour under the window band, the white roof with what's on it; the big windscreen
  // and the destination display, the doors on the kerb side, wheels where the axles are. Two geometries a section
  // (the paint, coloured by the line, and the rest, coloured in itself), made once a model and shared.
  busGeo(key, T, i) {
    const k = key + ':' + i, cache = this._busGeo || (this._busGeo = new Map());
    if (cache.has(k)) return cache.get(k);
    const n = T.sections, L = T.secs ? T.secs[i] : T.len, front = i === 0, rear = i === n - 1;
    const W = 2.55, hw = W / 2, H = 2.95, SKIRT = 0.32, BELT = 1.05, EAVE = 2.45, R = 0.5;
    const paint = [], rest = [], c = new THREE.Color();
    const box = (to, sx, sy, sz, x, y, z, hex) => {
      const g = new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z);
      if (hex !== undefined) { c.setHex(hex); const a = new Float32Array(g.attributes.position.count * 3); for (let j = 0; j < a.length; j += 3) { a[j] = c.r; a[j + 1] = c.g; a[j + 2] = c.b; } g.setAttribute('color', new THREE.BufferAttribute(a, 3)); }
      to.push(g);
    };
    const GLASS = 0x1d2530, ROOF = 0xeeeeea, DARK = 0x2a2a2a, TYRE = 0x161616, HUB = 0x9a9a9a;
    // the body: side panels and ends in the line's colour, the window band round it, the roof
    box(paint, L, BELT - SKIRT, W, 0, (SKIRT + BELT) / 2, 0);
    box(rest, L - 0.02, EAVE - BELT, W - 0.02, 0, (BELT + EAVE) / 2, 0, GLASS);
    box(paint, L, H - EAVE, W, 0, (EAVE + H) / 2, 0);
    // (pillars between the side windows, in the paint, every 1.6 m or so)
    const np = Math.max(1, Math.round(L / 1.6));
    for (let j = 1; j < np; j++) for (const z of [-hw, hw]) box(paint, 0.12, EAVE - BELT, 0.03, -L / 2 + j * L / np, (BELT + EAVE) / 2, z);
    box(rest, L - 0.3, 0.06, W - 0.1, 0, H + 0.03, 0, ROOF);
    box(rest, L - 0.4, 0.2, W - 0.3, 0, SKIRT - 0.1, 0, DARK);                 // (underneath, between the wheels)
    if (front) {
      // windscreen down to the bumper, destination display over it, headlights, mirrors on stalks
      box(rest, 0.04, EAVE + 0.15 - 0.72, W - 0.2, L / 2 + 0.01, (0.72 + EAVE + 0.15) / 2, 0, GLASS);
      box(rest, 0.05, 0.24, W - 0.5, L / 2 + 0.03, EAVE + 0.29, 0, 0xffb02e);
      box(rest, 0.06, 0.2, W, L / 2 + 0.02, SKIRT + 0.1, 0, DARK);             // bumper
      for (const z of [-hw + 0.3, hw - 0.3]) box(rest, 0.05, 0.12, 0.4, L / 2 + 0.03, 0.62, z, 0xfff3c4);
      for (const z of [-1, 1]) {
        box(rest, 0.06, 0.06, 0.32, L / 2 - 0.05, 2.2, z * (hw + 0.14), DARK);
        box(rest, 0.08, 0.36, 0.06, L / 2 - 0.05, 2.0, z * (hw + 0.3), DARK);
      }
    } else box(paint, 0.04, H - SKIRT - 0.3, W - 0.1, L / 2 + 0.01, (SKIRT + H) / 2, 0);
    if (rear) {
      // the engine at the back: a small rear window high up, the grille, tail lights
      box(rest, 0.04, 0.7, W - 0.5, -L / 2 - 0.01, EAVE - 0.4, 0, T.mode === 'bus' && key !== 'ebus' ? GLASS : 0x2a3440);
      box(rest, 0.04, 0.5, W - 0.6, -L / 2 - 0.01, 0.75, 0, DARK);
      for (const z of [-hw + 0.15, hw - 0.15]) box(rest, 0.05, 0.6, 0.18, -L / 2 - 0.02, 1.15, z, 0xd8282b);
      box(rest, 0.05, 0.24, W - 0.8, -L / 2 - 0.02, EAVE + 0.29, 0, 0xffb02e);   // (the line's number at the back)
    } else box(paint, 0.04, H - SKIRT - 0.3, W - 0.1, -L / 2 - 0.01, (SKIRT + H) / 2, 0);
    // axles: on a solo bus 2.7 m behind the front and 3.2 m ahead of the back; an articulated one has its middle
    // axle under the front section's back end and the driven one under the rear section
    const axles = n === 1 ? [L / 2 - 2.7, -L / 2 + 3.2] : front ? [L / 2 - 2.7, -L / 2 + 2.0] : [-L / 2 + 2.6];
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
    const doors = n === 1 ? (T.doors === 2 ? [L / 2 - 1.0, -L / 2 + 1.6] : [L / 2 - 1.0, 0.2, -L / 2 + 1.4]) : front ? [L / 2 - 1.0, -0.6] : [L / 2 - 1.6, -L / 2 + 1.2];
    for (const x of doors) {
      // (lighter glass than the windows, in a grey frame, split down the middle)
      box(rest, 1.36, EAVE - SKIRT, 0.03, x, (SKIRT + EAVE) / 2, hw + 0.01, 0x8a9199);
      box(rest, 1.22, EAVE - SKIRT - 0.12, 0.04, x, (SKIRT + EAVE) / 2 - 0.02, hw + 0.02, 0x4a5d6e);
      box(rest, 0.05, EAVE - SKIRT - 0.12, 0.05, x, (SKIRT + EAVE) / 2 - 0.02, hw + 0.03, 0x8a9199);
    }
    // what's on the roof: air conditioning (all), the batteries (electric bus), the traction gear (trolleybus)
    if (front) box(rest, 2.2, 0.28, 1.7, L / 2 - 3.4, H + 0.14, 0, 0xdedfdc);
    if (key === 'ebus') { box(rest, 2.6, 0.34, 2.0, -0.4, H + 0.17, 0, 0xcfd2d4); box(rest, 2.6, 0.34, 2.0, -3.2, H + 0.17, 0, 0xcfd2d4); }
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
    const merge = (list) => {
      const pos = [], nor = [], col = [];
      for (const g0 of list) {
        const g = g0.toNonIndexed();
        pos.push(...g.attributes.position.array); nor.push(...g.attributes.normal.array);
        if (g.attributes.color) col.push(...g.attributes.color.array);
        g.dispose(); g0.dispose();
      }
      const out = new THREE.BufferGeometry();
      out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      if (col.length) out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      out.userData.shared = true;
      return out;
    };
    const res = { paint: merge(paint), rest: merge(rest), L };
    cache.set(k, res);
    return res;
  },
  vehicleMesh(v) {
    const T = VEHICLES[v.model], line = v.line, g = new THREE.Group(), col = this.colorMat(line.color);
    if (T.mode !== 'tram') {
      // buses and trolleybuses: their real bodies, in sections with their bellows between
      const n = T.sections, gap = T.secs ? (T.len - T.secs.reduce((a, b) => a + b, 0)) / Math.max(1, n - 1) : 0;
      const restMat = this.mats.vehicle || (this.mats.vehicle = new THREE.MeshLambertMaterial({ vertexColors: true }));
      g.userData.sections = [];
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
        g.userData.sections.push({ obj: s, off: at + G.L / 2 });
        at += G.L + gap;
      }
      g.userData.vehicle = v;
      return g;
    }
    const n = T.sections, gap = T.coupled ? 0.9 : 0.25, secL = (T.len - gap * (n - 1)) / n;
    const H = T.mode === 'tram' ? 3.3 : 3.0, W = T.mode === 'tram' ? 2.4 : 2.5;
    g.userData.sections = [];
    for (let i = 0; i < n; i++) {
      const s = new THREE.Group();
      const body = new THREE.Mesh(new THREE.BoxGeometry(secL, 1.25, W), col); body.position.y = 0.35 + 0.62; s.add(body);
      const win = new THREE.Mesh(new THREE.BoxGeometry(secL - 0.1, 1.05, W - 0.04), this.mats.dark); win.position.y = 1.6 + 0.52; s.add(win);
      const top = new THREE.Mesh(new THREE.BoxGeometry(secL, H - 2.65, W), this.mats.roof); top.position.y = 2.65 + (H - 2.65) / 2; s.add(top);
      const under = new THREE.Mesh(new THREE.BoxGeometry(secL - 1, 0.35, W - 0.3), this.mats.under); under.position.y = 0.18; s.add(under);
      if (T.mode === 'tram' && (i === Math.floor(n / 2) || T.coupled)) {
        // pantograph pressed up against the contact wire 5.6 m above the rails: a diamond of arms under the head
        const panY = 5.55, knee = [0.75, H + (panY - H) * 0.5];
        const pan = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.06, 1.6), this.mats.under); pan.position.set(0, panY, 0); s.add(pan);
        for (const sx of [-1, 1]) for (const [y0, y1] of [[H + 0.05, knee[1]], [knee[1], panY]]) {
          const x0 = y0 === H + 0.05 || y0 === panY ? 0 : sx * knee[0], x1 = y1 === panY ? 0 : sx * knee[0];
          const len = Math.hypot(x1 - x0, y1 - y0), arm = new THREE.Mesh(new THREE.BoxGeometry(len, 0.05, 0.05), this.mats.under);
          arm.position.set((x0 + x1) / 2, (y0 + y1) / 2, 0); arm.rotation.z = Math.atan2(y1 - y0, x1 - x0); s.add(arm);
        }
      }
      if (i === 0) {
        const sign = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.35, 1.6), new THREE.MeshBasicMaterial({ color: 0xffc94d }));
        sign.position.set(secL / 2 + 0.01, 2.45, 0); s.add(sign);
      }
      g.add(s);
      g.userData.sections.push({ obj: s, off: secL / 2 + i * (secL + gap) });
    }
    g.userData.vehicle = v;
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
      const d = l.dirs[v.dir], P = d.poly;
      for (const sec of m.userData.sections) {
        const s = v.s - sec.off;
        // before the start of the path (just pulled out of the terminus): extend straight back
        P.at(Math.max(0, s), tmp);
        if (s < 0) { tmp.x += tmp.dx * s; tmp.z += tmp.dz * s; }
        P.at(Math.max(0, s - 3), tmp2); const yb = tmp2.y; P.at(Math.max(0, s + 3), tmp2); const yf = tmp2.y;
        sec.obj.position.set(tmp.x, tmp.y, tmp.z);
        sec.obj.rotation.set(0, Math.atan2(-tmp.dz, tmp.dx), Math.atan2(yf - yb, 6));
      }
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
