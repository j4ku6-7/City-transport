'use strict';
// The garage: every vehicle in the game in 3D on a turntable, with what it can do. Opened from the game's bar or the
// menu. It has its own small renderer, made when it opens and let go when it closes (while it's open in a city, the
// city isn't drawn).

const Garage = {
  open: false,
  pick: 'solo',
  color: null,

  // (the mark for the city being played; on the menu there is none)
  misfit(T) { return $('#hud').hidden ? '' : misfit(T); },

  // what's in it: the vehicles you can buy by kind, then the railway's own trains
  groups() {
    const out = [];
    for (const mode of ['bus', 'trolley', 'tram']) {
      out.push({ title: { bus: 'Buses', trolley: 'Trolleybuses', tram: 'Trams' }[mode],
        items: Object.keys(VEHICLES).filter((k) => VEHICLES[k].mode === mode).map((k) => ({ key: k, name: (this.misfit(VEHICLES[k]) ? '⚠ ' : '') + VEHICLES[k].name, sub: `${VEHICLES[k].len} m · ${VEHICLES[k].cap} people` })) });
    }
    out.push({ title: 'Trains (the railway\'s)', items: Object.keys(Trains.TYPES).map((k) => {
      const T = Trains.TYPES[k];
      return { key: 'train:' + k, name: T.name, sub: `${T.cars.length} cars · ${T.cap} people` };
    }) });
    return out;
  },

  init() {
    $('#garage-close').onclick = () => this.toggle(false);
    for (const b of document.querySelectorAll('.garage-open')) b.onclick = () => this.toggle(true);
    addEventListener('keydown', (e) => { if (this.open && e.key === 'Escape') this.toggle(false); });
  },

  toggle(on = !this.open) {
    if (on === this.open) return;
    this.open = on;
    $('#garage').hidden = !on;
    for (const b of document.querySelectorAll('.garage-open')) b.classList.toggle('active', on);
    if (on) {
      // (in a city: the game holds still while you look)
      if (!$('#hud').hidden) { this.prevSpeed = App.speed; App.setSpeed('0'); }
      this.start();
    } else {
      this.stop();
      if (this.prevSpeed !== undefined && !$('#hud').hidden) App.setSpeed(this.prevSpeed);
      this.prevSpeed = undefined;
    }
  },

  start() {
    if (!Render.mats) Render.materials();
    const cv = $('#garage-canvas');
    const r = this.renderer = new THREE.WebGLRenderer({ canvas: cv, antialias: true });
    r.setPixelRatio(Math.min(2, devicePixelRatio || 1));
    const scene = this.scene = new THREE.Scene();
    scene.background = new THREE.Color(0xdfe5ec);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8d8a80, 0.75));
    const sun = new THREE.DirectionalLight(0xffffff, 0.75); sun.position.set(30, 50, 22); scene.add(sun);
    const back = new THREE.DirectionalLight(0xffffff, 0.25); back.position.set(-30, 20, -25); scene.add(back);
    // the turntable: a round floor with a soft shadow in the middle
    // (radius 1, scaled to each vehicle)
    const floor = this.floor = new THREE.Group();
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 0.3, 72), new THREE.MeshLambertMaterial({ color: 0x8e979f }));
    disc.position.y = -0.15; floor.add(disc);
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.985, 1.005, 72).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x5f6870 }));
    ring.position.y = 0.01; floor.add(ring);
    scene.add(floor);
    const sh = document.createElement('canvas'); sh.width = sh.height = 128;
    const g = sh.getContext('2d'), grad = g.createRadialGradient(64, 64, 4, 64, 64, 64);
    grad.addColorStop(0, 'rgba(0,0,0,0.38)'); grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad; g.fillRect(0, 0, 128, 128);
    this.shadow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(sh), transparent: true, depthWrite: false }));
    this.shadow.position.y = 0.02; scene.add(this.shadow);
    this.turn = new THREE.Group(); scene.add(this.turn);
    this.camera = new THREE.PerspectiveCamera(35, 1, 0.5, 2000);
    const c = this.controls = new THREE.OrbitControls(this.camera, cv);
    c.enableDamping = true; c.dampingFactor = 0.12; c.maxPolarAngle = Math.PI * 0.49; c.enablePan = false;
    c.autoRotate = true; c.autoRotateSpeed = 1.2;
    c.addEventListener('start', () => { c.autoRotate = false; });
    this.list();
    this.resize();
    this.show(this.pick);
    this.onResize = () => this.resize();
    addEventListener('resize', this.onResize);
    const frame = () => {
      if (!this.open) return;
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
      this.raf = requestAnimationFrame(frame);
    };
    frame();
  },

  stop() {
    cancelAnimationFrame(this.raf);
    removeEventListener('resize', this.onResize);
    this.clear();
    if (this.controls) this.controls.dispose();
    if (this.scene) this.scene.traverse((o) => { if (o.geometry && !o.geometry.userData.shared) o.geometry.dispose(); });
    if (this.renderer) { this.renderer.dispose(); this.renderer.forceContextLoss(); }
    this.renderer = this.scene = this.camera = this.controls = null;
  },

  resize() {
    const cv = $('#garage-canvas'), w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h || !this.renderer) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  },

  list() {
    const el = $('#garage-list');
    el.innerHTML = this.groups().map((gr) => `<div class="gl-sec">${esc(gr.title)}</div>` +
      gr.items.map((it) => `<button class="gl-row${it.key === this.pick ? ' on' : ''}" data-key="${it.key}"><b>${esc(it.name)}</b><span>${esc(it.sub)}</span></button>`).join('')).join('');
    for (const b of el.querySelectorAll('[data-key]')) b.onclick = () => this.show(b.dataset.key);
  },

  clear() {
    if (!this.turn) return;
    for (const o of [...this.turn.children]) {
      this.turn.remove(o);
      o.traverse((m) => { if (m.geometry && !m.geometry.userData.shared) m.geometry.dispose(); });
    }
  },

  // put a vehicle on the turntable, its middle over the middle, and the camera round it
  show(key) {
    this.pick = key;
    for (const b of document.querySelectorAll('#garage-list [data-key]')) b.classList.toggle('on', b.dataset.key === key);
    this.clear();
    const train = key.startsWith('train:'), T = train ? Trains.TYPES[key.slice(6)] : VEHICLES[key];
    const color = this.color || (train ? null : LINE_COLORS[1]);
    let len = 0, wide = 2.55, high = 3.3;
    if (!train) {
      const m = Render.vehicleMesh({ model: key, line: { color } });
      len = T.len;
      // (the sections laid out straight along x, the front towards +x, the whole centred)
      for (const s of m.userData.sections) s.obj.position.set(len / 2 - s.off, 0, 0);
      this.turn.add(m);
      high = T.mode === 'bus' ? 3.3 : 5.8;
    } else {
      // a unit whole; a locomotive with its first three coaches
      const cars = T.cars.slice(0, 4), LEN = cars.map((k) => Trains.CARS[k].L);
      len = LEN.reduce((a, l) => a + l, 0) + T.gap * (cars.length - 1);
      let x = len / 2;
      cars.forEach((k, i) => {
        const m = new THREE.Mesh(Trains.carGeo(k), Trains.carMat());
        m.position.x = x - LEN[i] / 2;
        // (the last car of a unit turned round, its cab at the back)
        if (Trains.CARS[k].cab === 1 && i === cars.length - 1) m.rotation.y = Math.PI;
        this.turn.add(m);
        x -= LEN[i] + T.gap;
      });
      wide = 2.9; high = 4.6;
    }
    this.shadow.scale.set(len * 1.25, 1, wide * 3);
    const R = Math.max(12, len * 0.62); this.floor.scale.set(R, 1, R);
    // the camera: back far enough to see it all, a little above, from the front corner
    // (a narrow screen, as a phone upright: far enough back for the length to fit across it)
    const hf = Math.atan(Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * this.camera.aspect);
    const D = Math.max(14, len * 1.15 + 6, len * 0.7 / Math.tan(hf));
    this.controls.target.set(0, high * 0.4, 0);
    this.camera.position.set(D * 0.62, D * 0.32, D * 0.78);
    this.controls.minDistance = Math.max(6, len * 0.35); this.controls.maxDistance = D * 2.2;
    this.controls.autoRotate = true;
    this.info(key, T, train);
  },

  info(key, T, train) {
    const el = $('#garage-info');
    if (train) {
      const L = T.cars.reduce((a, k) => a + Trains.CARS[k].L, 0) + T.gap * (T.cars.length - 1);
      el.innerHTML = `<h3>${esc(T.name)}</h3>
        <div class="gi-grid"><span>Length</span><b>${Math.round(L)} m, ${T.cars.length} cars</b><span>Carries</span><b>${T.cap} people</b>
        <span>Top speed</span><b>${T.top} km/h</b></div>
        <p>${T.desc} The railway runs it to its own timetable, not you, but people change between it and your lines at the stations.${T.dwell > 60 ? ' It stops only at the main station.' : ''}</p>`;
      return;
    }
    const icon = { bus: '🚌', trolley: '🚎', tram: '🚋' }[T.mode];
    el.innerHTML = `<h3>${icon} ${esc(T.name)}</h3>
      <div class="gi-grid">
        <span>Length</span><b>${T.len} m${T.sections > 1 ? `, ${T.sections} sections` : ''}</b>
        <span>Carries</span><b>${T.cap} people</b>
        <span>Doors</span><b>${T.doors}</b>
        <span>Floor</span><b>${T.high ? 'high: steps up at the doors, slower to board' : 'low, step-free'}</b>
        <span>Runs on</span><b>${T.mode === 'bus' ? (T.electric ? 'batteries' : 'diesel') : 'overhead wire'}</b>
        ${T.gauge ? `<span>Track gauge</span><b>${T.gauge.join(' or ')} mm</b>` : ''}
        <span>Top speed</span><b>${T.vmax} km/h</b>
        <span>Price</span><b>${money(T.cost)}</b>
        <span>Energy</span><b>€${T.perKm.toFixed(2)} per km</b>
        <span>Upkeep</span><b>${money(T.perDay)} a day</b>
        <span>Comfort</span><b>${T.comfort > 0 ? '+' + T.comfort : T.comfort < 0 ? T.comfort : 'ordinary'}</b>
      </div>
      ${this.misfit(T) ? `<p class="misfit">⚠ ${this.misfit(T)}</p>` : ''}<p>${esc(T.desc)}</p>
      <div class="gi-colors">${LINE_COLORS.map((c) => `<button style="background:${c}" data-c="${c}" class="${c === (this.color || LINE_COLORS[1]) ? 'on' : ''}" aria-label="Line colour ${c}"></button>`).join('')}</div>`;
    for (const b of el.querySelectorAll('[data-c]')) b.onclick = () => { this.color = b.dataset.c; const a = this.controls.autoRotate; const p = this.camera.position.clone(); this.show(key); this.camera.position.copy(p); this.controls.autoRotate = a; };
  },
};
