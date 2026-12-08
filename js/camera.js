'use strict';
// Moving the camera, as on a map. What you grab stays under the pointer or the finger; the wheel and a pinch zoom
// towards where you point; right-drag (or Ctrl/Alt + drag) turns and tilts the view; double-click flies to a spot.
// On a touch screen: one finger moves the map, two pinch, twist to turn, and slide up or down together to tilt.
// (OrbitControls still keeps the camera looking at its target, within its limits; it no longer takes the input.)

Object.assign(App, {
  bindCamera() {
    const el = this.renderer.domElement, c = this.camera, ctl = this.controls;
    ctl.enableRotate = false; ctl.enablePan = false; ctl.enableZoom = false; ctl.enableDamping = false;
    const ray = new THREE.Raycaster(), v2 = new THREE.Vector2();
    const rayAt = (x, y) => {
      const r = el.getBoundingClientRect();
      v2.set(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
      // (from where the camera is now: several moves can come between two frames)
      ctl.update(); c.updateMatrixWorld();
      ray.setFromCamera(v2, c);
      return ray.ray;
    };
    const planeHit = (r, h) => {
      if (r.direction.y > -1e-3) return null;
      const t = (h - r.origin.y) / r.direction.y;
      return { x: r.origin.x + r.direction.x * t, y: h, z: r.origin.z + r.direction.z * t };
    };
    // the ground under a point of the screen (off the map: the level of the view's centre)
    const groundAt = (x, y) => { const r = rayAt(x, y); return Terrain.pick(r) || planeHit(r, ctl.target.y); };
    const move = (dx, dz) => { ctl.target.x += dx; ctl.target.z += dz; c.position.x += dx; c.position.z += dz; };
    // move the view so that ground point P is under screen point (x, y)
    const keepUnder = (P, x, y) => {
      const h = planeHit(rayAt(x, y), P.y);
      if (!h) return;
      let dx = P.x - h.x, dz = P.z - h.z;
      const L = Math.hypot(dx, dz), lim = this.camDist() * 2;        // (near the horizon a pixel is a long way)
      if (L > lim) { dx *= lim / L; dz *= lim / L; }
      move(dx, dz);
    };
    // closer (f < 1) or further, towards P: P stays where it is on the screen
    const zoomAbout = (P, f) => {
      const d = this.camDist();
      f = clamp(f, ctl.minDistance / d, ctl.maxDistance / d);
      for (const v of [c.position, ctl.target]) { v.x = P.x + (v.x - P.x) * f; v.y = P.y + (v.y - P.y) * f; v.z = P.z + (v.z - P.z) * f; }
    };
    // turned by a about the vertical through P (positive: the ground turns clockwise on the screen)
    const turn = (P, a) => {
      const co = Math.cos(a), si = Math.sin(a);
      for (const v of [c.position, ctl.target]) { const x = v.x - P.x, z = v.z - P.z; v.x = P.x + x * co + z * si; v.z = P.z - x * si + z * co; }
    };
    // tilted by b round the view's centre (negative: towards looking straight down)
    const sph = new THREE.Spherical(), off = new THREE.Vector3();
    const tilt = (b) => {
      off.copy(c.position).sub(ctl.target); sph.setFromVector3(off);
      sph.phi = clamp(sph.phi + b, 0.05, ctl.maxPolarAngle);
      off.setFromSpherical(sph); c.position.copy(ctl.target).add(off);
    };
    this.cam = { groundAt, zoomAbout, turn, tilt, keepUnder, busy: false };

    // ---- mouse ----
    let drag = null;
    el.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch') return;
      const P = groundAt(e.clientX, e.clientY);
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, P, turn: e.button === 2 || e.button === 1 || e.ctrlKey || e.altKey || e.metaKey };
      this.fly = null; this.zoomQ = null;
    });
    el.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch' || !drag || e.pointerId !== drag.id) return;
      if (!e.buttons) { drag = null; return; }
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y, h = el.clientHeight || 1;
      drag.x = e.clientX; drag.y = e.clientY;
      if (!ctl.enabled) return;                      // (a line or a pole being dragged instead)
      this.cam.busy = true;
      if (drag.turn) { turn(ctl.target, (-2 * Math.PI * dx) / h * 0.7); tilt((-Math.PI * dy) / h * 0.8); }
      else if (drag.P) keepUnder(drag.P, e.clientX, e.clientY);
    });
    const release = (e) => { if (e.pointerType !== 'touch' && drag && e.pointerId === drag.id) { drag = null; this.cam.busy = false; } };
    el.addEventListener('pointerup', release);
    el.addEventListener('pointercancel', release);
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (!ctl.enabled) return;
      const P = groundAt(e.clientX, e.clientY);
      if (!P) return;
      const dy = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1);
      // (eased over a few frames; a new turn of the wheel zooms towards where the pointer is now)
      this.zoomQ = { P, k: (this.zoomQ ? this.zoomQ.k : 0) + clamp(dy, -400, 400) * 0.0016 };
      this.fly = null;
    }, { passive: false });
    // double-click on the map (when not building): fly there
    const focus = (x, y) => {
      const P = groundAt(x, y);
      if (P) this.flyTo(P, clamp(this.camDist() * 0.45, 140, this.camDist()));
    };
    el.addEventListener('dblclick', (e) => { if (this.tool === 'select') focus(e.clientX, e.clientY); });

    // ---- fingers ----
    const fingers = new Map();
    let one = null, two = null, lastTap = null;
    const regrip = () => {
      const p = [...fingers.values()];
      one = two = null;
      if (p.length === 1) one = { P: groundAt(p[0].x, p[0].y), x0: p[0].x, y0: p[0].y };
      else if (p.length >= 2) two = { a: { ...p[0] }, b: { ...p[1] }, mode: null, d0: Math.hypot(p[1].x - p[0].x, p[1].y - p[0].y) };
      this.cam.busy = p.length > 0;
    };
    el.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'touch') return;
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now() });
      this.fly = null; this.zoomQ = null;
      regrip();
    });
    el.addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'touch' || !fingers.has(e.pointerId)) return;
      const f = fingers.get(e.pointerId);
      f.x = e.clientX; f.y = e.clientY;
      if (!ctl.enabled) { regrip(); return; }
      if (one && fingers.size === 1) { if (one.P) keepUnder(one.P, e.clientX, e.clientY); return; }
      if (!two) return;
      const p = [...fingers.values()], A = p[0], B = p[1], a = two.a, b = two.b;
      // what the gesture is: both fingers sliding up or down together tilts; anything else moves the map
      if (!two.mode) {
        // (a and b stay where the fingers came down until then: the first movement counts once it's known)
        const ma = { x: A.x - a.x, y: A.y - a.y }, mb = { x: B.x - b.x, y: B.y - b.y };
        if (Math.hypot(ma.x, ma.y) + Math.hypot(mb.x, mb.y) > 14) {
          const together = ma.y * mb.y > 0 && Math.abs(ma.y) > 2 * Math.abs(ma.x) && Math.abs(mb.y) > 2 * Math.abs(mb.x);
          const pinch = Math.abs(Math.hypot(B.x - A.x, B.y - A.y) - two.d0);
          two.mode = together && pinch < 0.35 * (Math.abs(ma.y) + Math.abs(mb.y)) / 2 + 4 ? 'tilt' : 'map';
        }
      }
      const h = el.clientHeight || 1;
      const m0 = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, m1 = { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2 };
      if (two.mode === 'tilt') tilt((-Math.PI * (m1.y - m0.y)) / h);
      else if (two.mode === 'map') {
        // the two spots of ground the fingers came down on stay under them: the view zooms, turns and moves so
        // that they do (worked out on the ground, which in a tilted view isn't in step with the screen)
        if (!two.Pa) { two.Pa = groundAt(a.x, a.y); two.Pb = groundAt(b.x, b.y); }
        const Pa = two.Pa, Pb = two.Pb;
        if (Pa && Pb) {
          const y = (Pa.y + Pb.y) / 2, want = Math.hypot(Pb.x - Pa.x, Pb.z - Pa.z), M = { x: (Pa.x + Pb.x) / 2, y, z: (Pa.z + Pb.z) / 2 };
          for (let it = 0; it < 3; it++) {
            const Ga = planeHit(rayAt(A.x, A.y), y), Gb = planeHit(rayAt(B.x, B.y), y), Gm = planeHit(rayAt(m1.x, m1.y), y);
            if (!Ga || !Gb || !Gm) break;
            const now = Math.hypot(Gb.x - Ga.x, Gb.z - Ga.z);
            if (now > 1 && want > 1) zoomAbout(Gm, want / now);
            let da = Math.atan2(Gb.z - Ga.z, Gb.x - Ga.x) - Math.atan2(Pb.z - Pa.z, Pb.x - Pa.x);
            da = Math.atan2(Math.sin(da), Math.cos(da));
            turn(Gm, da);
            keepUnder(M, m1.x, m1.y);
          }
        }
      }
      if (two.mode === 'tilt') { two.a = { x: A.x, y: A.y }; two.b = { x: B.x, y: B.y }; }      // (the map's spots stay those it came down on)
    });
    const lift = (e) => {
      if (e.pointerType !== 'touch' || !fingers.has(e.pointerId)) return;
      const f = fingers.get(e.pointerId), alone = fingers.size === 1;
      fingers.delete(e.pointerId);
      // a double tap on the map (when not building): fly there
      const tap = alone && performance.now() - f.t < 300 && one && Math.hypot(f.x - one.x0, f.y - one.y0) < 10;
      if (tap && e.type === 'pointerup') {
        const now = performance.now();
        if (lastTap && now - lastTap.t < 350 && Math.hypot(f.x - lastTap.x, f.y - lastTap.y) < 30 && this.tool === 'select') { focus(f.x, f.y); lastTap = null; }
        else lastTap = { t: now, x: f.x, y: f.y };
      }
      regrip();
    };
    el.addEventListener('pointerup', lift);
    el.addEventListener('pointercancel', lift);
  },

  // each frame: the wheel's zoom, eased
  stepZoom(dt) {
    const z = this.zoomQ;
    if (!z || !this.cam) return;
    const s = z.k * Math.min(1, dt * 14);
    this.cam.zoomAbout(z.P, Math.exp(s));
    z.k -= s;
    if (Math.abs(z.k) < 0.002) this.zoomQ = null;
  },
});
