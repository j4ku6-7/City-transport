'use strict';
// Myslava, on the western edge of Košice: its people out walking its streets, and every so often one of them stops,
// looks at something and shoots red lasers out of both eyes at it. For show only: they aren't riders, nobody is
// hurt, and nothing they hit is harmed (it glows a moment where the beams meet it).
const Myslava = {
  N: 70,                       // people out walking
  R: 650,                      // metres round Myslava's middle that they walk in
  NEAR: 2500,                  // drawn while the camera looks at a point this close
  people: [], group: null,

  init(scene, map) {
    this.people = []; this.group = null;
    if ((map.base || map.key) !== 'kosice') return;
    const c = (map.places || []).find((p) => p.name === 'Myslava');
    if (!c) return;
    this.c = c;
    // the streets they walk: on the ground, not motorways or main roads, within reach of the middle
    const ok = (e) => !e.bridge && !e.tunnel && e.cls >= 3 && e.len > 8 && (() => { const m = e.poly.at(e.len / 2); return Math.hypot(m.x - c.x, m.z - c.z) < this.R; })();
    this.ok = ok;
    const edges = City.edges.filter(ok);
    if (!edges.length) return;
    const rnd = mulberry32(1977);
    this.rnd = rnd;
    for (let i = 0; i < this.N; i++) {
      const e = edges[Math.floor(rnd() * edges.length)], fwd = rnd() < 0.5;
      this.people.push({ e, fwd, s: rnd() * e.len, side: rnd() < 0.5 ? -1 : 1, v: 1.1 + rnd() * 0.5, x: 0, y: 0, z: 0, hx: 1, hz: 0,
        wait: 2 + rnd() * 20, fire: 0, aim: null, hue: rnd(), tall: 0.92 + rnd() * 0.16 });
    }
    // one instanced mesh each for bodies, heads, glowing eyes, beams (a hot core and a wider glow) and the flash where
    // the beams strike
    const g = this.group = new THREE.Group(); g.name = 'myslava';
    const inst = (geo, mat, n) => { const m = new THREE.InstancedMesh(geo, mat, n); m.frustumCulled = false; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); g.add(m); return m; };
    const glow = (color, opacity) => new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, blending: THREE.AdditiveBlending, depthWrite: false });
    this.body = inst(new THREE.CylinderGeometry(0.2, 0.24, 1.35, 8).translate(0, 0.675, 0), new THREE.MeshLambertMaterial({ color: 0xffffff }), this.N);
    this.head = inst(new THREE.SphereGeometry(0.15, 10, 8).translate(0, 1.55, 0), new THREE.MeshLambertMaterial({ color: 0xd9a77f }), this.N);
    this.eyes = inst(new THREE.SphereGeometry(0.035, 6, 4), glow(0xff2a1a, 1), this.N * 2);
    const beam = new THREE.BoxGeometry(1, 1, 1).translate(0, 0, 0.5);
    this.core = inst(beam, glow(0xffd0c8, 1), this.N * 2);
    this.halo = inst(beam, glow(0xff1a0a, 0.45), this.N * 2);
    this.flash = inst(new THREE.SphereGeometry(1, 12, 8), glow(0xff5a20, 0.7), this.N);
    const col = new THREE.Color();
    this.people.forEach((p, i) => this.body.setColorAt(i, col.setHSL(p.hue, 0.5, 0.42)));
    scene.add(g);
    this.update(0, null);
  },

  // where person p stands, and which way it faces
  place(p) {
    const q = p.e.poly.at(p.s), d = p.fwd ? 1 : -1, o = (p.e.width / 2 + 1.1) * p.side;
    p.hx = q.dx * d; p.hz = q.dz * d;
    p.x = q.x - q.dz * o; p.z = q.z + q.dx * o; p.y = Terrain.height(p.x, p.z) + 0.15;
  },
  // on along its street, and at the end on into another one of Myslava's (or back the way it came)
  walk(p, dt) {
    p.s += (p.fwd ? 1 : -1) * p.v * dt;
    if (p.s >= 0 && p.s <= p.e.len) return;
    const node = p.s > p.e.len ? p.e.b : p.e.a;
    const next = node.adj.filter((j) => j.e !== p.e && this.ok(j.e));
    if (!next.length) { p.fwd = !p.fwd; p.s = clamp(p.s, 0, p.e.len); return; }
    const j = next[Math.floor(this.rnd() * next.length)];
    p.e = j.e; p.fwd = j.fwd; p.s = j.fwd ? 0 : j.e.len;
  },
  // what it shoots at: someone else out walking, a passing car, or (now and then) the sky
  pickAim(p) {
    const r = this.rnd();
    if (r < 0.55) {
      const o = this.people[Math.floor(this.rnd() * this.people.length)];
      if (o !== p && Math.hypot(o.x - p.x, o.z - p.z) < 120) return { who: o };
    }
    if (r < 0.85 && typeof Traffic !== 'undefined') {
      for (const car of Traffic.cars || []) {
        if (!car.e || car.e.bridge || car.e.tunnel) continue;
        const q = car.e.poly.at(clamp(car.p, 0, car.e.len));
        if (Math.hypot(q.x - p.x, q.z - p.z) < 90) return { at: { x: q.x, y: Terrain.height(q.x, q.z) + 1, z: q.z } };
      }
    }
    const a = this.rnd() * Math.PI * 2;
    return { at: { x: p.x + Math.cos(a) * 60, y: p.y + 25 + this.rnd() * 40, z: p.z + Math.sin(a) * 60 }, sky: true };
  },

  update(dt, cam) {
    if (!this.group) return;
    const t = cam ? App.controls.target : null, near = !t || Math.hypot(t.x - this.c.x, t.z - this.c.z) < this.NEAR;
    this.group.visible = near;
    if (!near) return;
    dt = Math.min(dt, 0.1) * (App.speed === '0' ? 0 : 1);
    const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), S = new THREE.Vector3(), V = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1);
    let nb = 0, nf = 0, ne = 0;
    this.people.forEach((p, i) => {
      if (p.fire > 0) {
        p.fire -= dt;
        if (p.fire <= 0) { p.aim = null; p.wait = 6 + this.rnd() * 22; }
      } else {
        this.walk(p, dt);
        if ((p.wait -= dt) <= 0) { p.aim = this.pickAim(p); p.fire = 0.8 + this.rnd() * 1.4; }
      }
      this.place(p);
      // (turned to face what it is shooting at)
      const aim = p.aim && (p.aim.who ? { x: p.aim.who.x, y: p.aim.who.y + 1.3, z: p.aim.who.z } : p.aim.at);
      if (aim) { const l = Math.hypot(aim.x - p.x, aim.z - p.z) || 1; p.hx = (aim.x - p.x) / l; p.hz = (aim.z - p.z) / l; }
      const ang = Math.atan2(p.hx, p.hz);
      Q.setFromAxisAngle(Y, ang);
      M.compose(V.set(p.x, p.y, p.z), Q, S.set(1, p.tall, 1));
      this.body.setMatrixAt(i, M); this.head.setMatrixAt(i, M);
      for (const sd of [-1, 1]) {
        const ex = p.x + p.hx * 0.13 + p.hz * 0.06 * sd, ez = p.z + p.hz * 0.13 - p.hx * 0.06 * sd, ey = p.y + 1.58 * p.tall;
        M.makeTranslation(ex, ey, ez); this.eyes.setMatrixAt(ne++, M);
        if (!aim) continue;
        // a beam from each eye to the target, flickering
        V.set(aim.x - ex, aim.y - ey, aim.z - ez);
        const L = V.length(), w = 1 + 0.25 * Math.sin(performance.now() / 23 + i);
        Q.setFromUnitVectors(Z, V.normalize());
        M.compose(S.set(ex, ey, ez), Q, new THREE.Vector3(0.045 * w, 0.045 * w, L)); this.core.setMatrixAt(nb, M);
        M.compose(S.set(ex, ey, ez), Q, new THREE.Vector3(0.2 * w, 0.2 * w, L)); this.halo.setMatrixAt(nb, M);
        nb++;
      }
      if (aim && !p.aim.sky) {
        const r = 0.6 + 0.3 * Math.sin(performance.now() / 41 + i);
        M.compose(V.set(aim.x, aim.y, aim.z), Q.identity(), S.set(r, r, r)); this.flash.setMatrixAt(nf++, M);
      }
    });
    this.body.count = this.head.count = this.people.length; this.eyes.count = ne;
    this.core.count = this.halo.count = nb; this.flash.count = nf;
    for (const m of [this.body, this.head, this.eyes, this.core, this.halo, this.flash]) m.instanceMatrix.needsUpdate = true;
    if (this.body.instanceColor) this.body.instanceColor.needsUpdate = true;
  },
};
