'use strict';
// Menu, HUD, tools, panels, camera.

const SPEEDS = { 0: 0, real: 1, slow: 10, 1: SPEED_1X, 2: SPEED_1X * 2, 4: SPEED_1X * 4 };

const UI = {
  ask(title, body, ok, then, danger = false) {
    $('#confirm-title').textContent = title;
    $('#confirm-body').innerHTML = body;
    $('#confirm-ok').textContent = ok;
    $('#confirm-ok').className = danger ? 'danger-btn' : '';
    $('#confirm').hidden = false;
    const close = (v) => { $('#confirm').hidden = true; $('#confirm-ok').onclick = $('#confirm-cancel').onclick = null; if (v) then(); };
    $('#confirm-ok').onclick = () => close(true);
    $('#confirm-cancel').onclick = () => close(false);
  },

  toast(msg) {
    const t = document.createElement('div');
    t.className = 'toast'; t.innerHTML = msg;
    $('#toasts').appendChild(t);
    while ($('#toasts').children.length > 5) $('#toasts').firstChild.remove();
    setTimeout(() => t.classList.add('out'), 6500);
    setTimeout(() => t.remove(), 7100);
  },

  row: (a, b, cls = '') => `<div class="row ${cls}"><span>${a}</span><b>${b}</b></div>`,

  daySummary(S) {
    const r = UI.row, pct = (v) => `${Math.round(v * 100)}%`;
    const build = S.built + S.bought + S.sold;
    const profit = S.income - S.costs;
    const lines = [...Net.lines].sort((a, b) => b.stats.riders - a.stats.riders).slice(0, 6);
    const tips = [];
    if (!Net.lines.length) tips.push('Nobody rode today: draw a line with the <b>Line</b> tool, through stops near homes and jobs (the <b>Demand</b> map shows where).');
    if (S.gaveUp > Math.max(30, S.riders * 0.08)) tips.push(`${fmt(S.gaveUp)} people gave up waiting or couldn't get through. Run vehicles more often, or check lines that fill up.`);
    if (S.leftBehind > 50) tips.push(`Vehicles were full ${fmt(S.leftBehind)} times. More or bigger vehicles on the busy lines.`);
    if (S.coverage < 0.4 && Net.lines.length) tips.push(`Only ${pct(S.coverage)} of residents live within 400 m of a stop with a vehicle at least every 20 minutes. Reach more streets.`);
    if (S.waitN && S.waitSum / S.waitN > 480) tips.push(`The average wait was ${mins(S.waitSum / S.waitN)}. People hate waiting more than riding.`);
    if (S.slow > S.riders * 0.3 && S.riders > 100) tips.push('Many trips were much slower than by car. Straighter lines, priority lanes on busy main roads, and fewer changes help.');
    if (profit < 0 && S.riders > 0) tips.push('You lost money today. Check each line in 📋 Lines: thin off-peak service on quiet ones, or raise the fare a little.');
    const rep = S.repEnd - S.repStart;
    return `<div class="cols"><div>
        <div class="sec">Passengers</div>
        ${r('Passengers', fmt(S.riders))}${r('Transit share of trips', pct(S.share))}
        ${r('Happiness', S.happy === null || S.happy === undefined ? '—' : Math.round(S.happy) + '%')}
        ${r('Average wait', S.waitN ? mins(S.waitSum / S.waitN) : '—')}${r('Gave up', fmt(S.gaveUp))}
        ${r('Left behind by full vehicles', fmt(S.leftBehind))}
        <div class="sec">Reputation</div>
        ${r('Reputation', `${Math.round(S.repStart)}% → <span class="${rep >= 0 ? 'pos' : 'neg'}">${Math.round(S.repEnd)}%</span>`)}
        ${r('Residents near a good stop', pct(S.coverage))}
      </div><div>
        <div class="sec">Money</div>
        ${r('Tickets', money(S.fares))}${r('City pays per passenger', money(S.subsidy))}
        ${r('Drivers', money(-S.drivers))}${r('Energy', money(-S.energy))}
        ${r('Vehicle upkeep', money(-(S.upkeepVeh || 0)))}${r('Stops, track, wires', money(-(S.upkeepInf || 0)))}
        ${r('Running profit', `<span class="${profit >= 0 ? 'pos' : 'neg'}">${money(profit)}</span>`, 'total')}
        ${build ? r('Building & vehicles', money(-build)) : ''}
        ${r('Bank', `<span class="${Game.money >= 0 ? '' : 'neg'}">${money(Game.money)}</span>`)}
      </div></div>
      ${lines.length ? `<div class="sec">Lines</div>` + lines.map((l) => r(`<span class="badge" style="background:${l.color};min-width:26px;height:20px;font-size:12px">${esc(l.name)}</span> ${MODES[l.mode].icon} ${esc(Net.stops.get(l.stops[0]).name)} – ${esc(Net.stops.get(l.stops[l.stops.length - 1]).name)}`,
        `${fmt(l.stats.riders)} · <span class="${l.stats.revenue - l.stats.cost >= 0 ? 'pos' : 'neg'}">${money(l.stats.revenue - l.stats.cost)}</span>`)).join('') : ''}
      ${Game.history.length > 1 ? `<div class="sec">Passengers per day</div>${UI.spark(Game.history.map((h) => h.riders))}` : ''}
      ${tips.length ? `<div class="sec">Tips</div>` + tips.map((t) => `<p class="small">• ${t}</p>`).join('') : ''}
      ${Game.debtDays ? `<p class="danger">In debt for ${Game.debtDays} day${Game.debtDays > 1 ? 's' : ''}. After ${DEBT_DAYS} in a row the bank closes the company.</p>` : ''}
      ${Game.rep < MIN_REP + 10 ? `<p class="danger">Reputation is close to ${MIN_REP}%: below it the city gives the contract to someone else.</p>` : ''}
      <p class="dim small">Tomorrow: ${WEATHER[Game.weather.tomorrow].icon} ${WEATHER[Game.weather.tomorrow].name.toLowerCase()}.</p>`;
  },

  spark(vals) {
    const W = 500, H = 46, max = Math.max(1, ...vals), n = vals.length;
    const pts = vals.map((v, i) => `${(i / Math.max(1, n - 1)) * W},${H - 3 - (v / max) * (H - 8)}`).join(' ');
    return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="#1f6feb" stroke-width="2.5" vector-effect="non-scaling-stroke"/></svg>`;
  },

  dangers() {
    const out = [];
    if (Game.money < 0) out.push(`In debt (${money(Game.money)}). ${DEBT_DAYS - Game.debtDays} more night${DEBT_DAYS - Game.debtDays > 1 ? 's' : ''} in debt and the bank closes the company.`);
    if (Game.rep < MIN_REP + 8 && Game.day > 1) out.push(`Reputation ${Math.round(Game.rep)}%: below ${MIN_REP}% the city takes the contract away.`);
    return out;
  },
};

const App = {
  tool: 'select', model: 'solo', draft: null, hover: null, panelLine: null, panelStop: null, speed: 'x',

  init() {
    this.bindImport();
    this.bindCloud();
    this.renderCities({});
    this.syncCloud();
  },

  // ---------- menu ----------
  renderCities(conflicts) {
    const menu = $('#cities');
    menu.innerHTML = '';
    for (const key of Object.keys(window.CITIES)) {
      const m = window.CITIES[key];
      const save = Save.read(key), best = Save.best(key), other = conflicts[key];
      const b = document.createElement('div');
      b.className = 'card'; b.dataset.key = key;
      b.innerHTML = `<span class="card-name">${m.name}${m.level ? ` <span class="card-level level-${m.level.toLowerCase()}">${m.level}</span>` : ''}</span>
        <span class="card-region">${m.region}</span>
        <span class="card-about">${m.about}</span>
        <span class="card-meta">${((m.w * m.cell) / 1000).toFixed(1)} × ${((m.h * m.cell) / 1000).toFixed(1)} km · ${fmt(m.buildings)} buildings · ${m.minH}–${m.maxH} m` +
        `</span><span class="card-meta">${[m.tracks && '🚋 real tram tracks in the streets', m.wires && '🚎 trolleybus wires', m.stations && `🚆 ${m.stations} railway station${m.stations > 1 ? 's' : ''}`].filter(Boolean).join(' · ') || 'no tracks or wires yet: build your own'}` +
        (best ? ` · best: ${best.days} days` : '') + `</span>` +
        (other ? `<span class="card-note">This city was also played on another computer. Pick which progress to keep; the other is replaced.</span>` : '') +
        `<span class="card-actions">` +
        (save ? `<button class="primary" data-act="continue">Continue · Day ${save.day} · ${money(save.money)}${other ? ' (this computer)' : ''}</button>` : '') +
        (other ? `<button class="primary" data-act="cloud">☁ Day ${other.save.day} · ${money(other.save.money)} (other computer)</button>` : '') +
        `<button class="${save || other ? '' : 'primary'}" data-act="new">New game</button></span>` +
        `<span class="card-load" hidden><i></i><b></b></span>`;
      b.querySelector('[data-act="new"]').onclick = () => {
        if ((save || other) && !b.classList.contains('confirm')) {
          b.classList.add('confirm');
          b.querySelector('[data-act="new"]').textContent = 'Overwrite save? Click again';
          return;
        }
        Save.clear(key); this.start(key, null);
      };
      if (save) b.querySelector('[data-act="continue"]').onclick = () => { if (other) Cloud.keepLocal(key); this.start(key, Save.read(key)); };
      if (other) b.querySelector('[data-act="cloud"]').onclick = () => { Cloud.take(key, other); this.start(key, Save.read(key)); };
      menu.appendChild(b);
    }
  },

  async syncCloud() {
    const r = await Cloud.sync();
    if (!Cloud.playing && !this.loadingMap) this.renderCities(r.conflicts);     // (not while a map loads: the card shows its progress)
  },

  bindCloud() {
    $('#cloud-id').textContent = Cloud.pretty(Cloud.id());
    $('#cloud-copy').onclick = async () => {
      const txt = Cloud.pretty(Cloud.id());
      let ok = false;
      try { await navigator.clipboard.writeText(txt); ok = true; } catch { /* needs a secure page */ }
      if (!ok) { const r = document.createRange(); r.selectNodeContents($('#cloud-id')); getSelection().removeAllRanges(); getSelection().addRange(r); ok = document.execCommand && document.execCommand('copy'); }
      $('#cloud-copy').textContent = ok ? 'Copied ✓' : 'Select & copy';
      setTimeout(() => { $('#cloud-copy').textContent = 'Copy'; }, 1800);
    };
    const status = () => {
      const el = $('#cloud-status'), at = Cloud.lastSync ? new Date(Cloud.lastSync).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
      const srv = Cloud.server();
      $('#cloud-server-form').hidden = !!srv && Cloud.state !== 'offline';
      el.innerHTML = {
        off: 'Saves stay in this browser. To continue on another computer with this ID, start the save server with <code>node server.js</code> and open the address it prints (or enter it below).',
        checking: 'Checking the save server…',
        saving: 'Saving to the server…',
        ok: Cloud.count
          ? `Synced with the save server${Cloud.found && /\/\/localhost:/.test(Cloud.found) ? ' on this computer (' + srv.replace(/^https?:\/\//, '') + ')' : ''}${at ? ' at ' + at : ''}: ${Cloud.count} cit${Cloud.count > 1 ? 'ies' : 'y'} saved under this ID. On another computer, open the server's address and enter this ID.`
          : 'Connected to the save server, but nothing is saved under this ID yet. Start a city, or import a save file.',
        offline: `Can't reach the save server${srv ? ' at ' + srv : ''}. Progress still saves in this browser and is uploaded once the server is back.`,
        conflict: 'Some cities were played on two computers. Pick which progress to keep on their cards.',
      }[Cloud.state] || '';
      if (srv) $('#cloud-server').placeholder = srv.replace(/^https?:\/\//, '');
    };
    Cloud.onState = () => { if (!$('#menu').hidden) status(); else this.saveState(); };
    status();
    const box = $('#cloud-result');
    $('#cloud-load-form').onsubmit = async (e) => {
      e.preventDefault();
      const other = Cloud.parseId($('#cloud-other').value);
      box.hidden = false;
      if (!other) { box.innerHTML = '<p class="danger">A player ID has 10 letters and digits, like <b>K7QM4-XPA2B</b>.</p>'; return; }
      if (other === Cloud.id()) { box.innerHTML = '<p>That is already the ID of this computer.</p>'; return; }
      if (!Cloud.server()) { box.innerHTML = '<p class="danger">Connect to the save server first (see above).</p>'; return; }
      box.innerHTML = '<p>Looking up ' + Cloud.pretty(other) + '…</p>';
      let doc;
      try { doc = await Cloud.fetchPlayer(other); } catch { box.innerHTML = `<p class="danger">Can't reach the save server at ${Cloud.server()}.</p>`; return; }
      if (!doc) { box.innerHTML = `<p class="danger">This server doesn't know ${Cloud.pretty(other)}. Check the ID, and that both computers use the same save server.</p>`; return; }
      const list = Object.entries(doc.cities || {}).filter(([k]) => window.CITIES[k]);
      if (!list.length) { box.innerHTML = `<p class="danger">${Cloud.pretty(other)} exists, but nothing is saved under it yet.</p>`; return; }
      const here = Object.keys(window.CITIES).filter((k) => Save.read(k)), replaced = here.filter((k) => doc.cities[k]);
      box.innerHTML = `<p><b>${Cloud.pretty(other)}</b> has:</p>` +
        list.map(([k, c]) => UI.row(window.CITIES[k].name, `Day ${c.save.day} · ${money(c.save.money)}`)).join('') +
        (replaced.length ? `<p class="danger">This replaces the progress on this computer for ${replaced.map((k) => window.CITIES[k].name).join(', ')}.</p>` : '') +
        `<p class="dim">This computer then uses ${Cloud.pretty(other)}. Write down ${Cloud.pretty(Cloud.id())} first if you want to come back to it.</p>` +
        `<div class="btns"><button id="cloud-ok">Use ${Cloud.pretty(other)} here</button><button id="cloud-cancel" class="ghost">Cancel</button></div>`;
      $('#cloud-cancel').onclick = () => { box.hidden = true; };
      $('#cloud-ok').onclick = () => {
        Cloud.adopt(other, doc);
        box.hidden = true; $('#cloud-other').value = '';
        $('#cloud-id').textContent = Cloud.pretty(other);
        Cloud.lastSync = Date.now(); Cloud.set('ok');
        this.renderCities({});
      };
    };
    $('#cloud-server-form').onsubmit = (e) => {
      e.preventDefault();
      const url = Cloud.normalizeServer($('#cloud-server').value);
      if (!url && $('#cloud-server').value.trim()) { box.hidden = false; box.innerHTML = '<p class="danger">That is not a server address. Use the one <code>node server.js</code> prints.</p>'; return; }
      Cloud.setServer(url); box.hidden = true;
      this.syncCloud();
    };
  },

  saveState() {
    const el = $('#save-state');
    if (!el) return;
    const t = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    el.textContent = (Save.lastWrite ? 'Saved ' + t(Save.lastWrite) : '') +
      ({ ok: ' · ☁ synced', saving: ' · ☁ saving…', offline: ' · ☁ offline', conflict: ' · ☁ not synced' }[Cloud.state] || '');
    el.classList.toggle('warn', Cloud.state === 'conflict' || Cloud.state === 'offline');
  },

  bindImport() {
    const input = $('#import-file'), box = $('#import-result');
    $('#import-btn').onclick = () => input.click();
    input.onchange = async () => {
      const f = input.files && input.files[0];
      input.value = '';
      if (!f) return;
      const r = Save.parseFile(await f.text());
      box.hidden = false;
      if (r.error) { box.innerHTML = `<p class="danger">${r.error}</p>`; return; }
      const d = r.data, s = d.save, name = window.CITIES[d.city].name, existing = Save.read(d.city);
      box.innerHTML = `<p><b>${name}</b> · day ${s.day} · ${money(s.money)} · ${s.lines.length} lines, ${s.stops.length} stops</p>` +
        (existing ? `<p class="danger">This replaces your current ${name} save (day ${existing.day}, ${money(existing.money)}).</p>` : '') +
        `<div class="btns"><button id="import-ok">${existing ? 'Replace and load' : 'Load this save'}</button><button id="import-cancel" class="ghost">Cancel</button></div>`;
      $('#import-cancel').onclick = () => { box.hidden = true; };
      $('#import-ok').onclick = () => { Save.importData(d); box.hidden = true; this.start(d.city, Save.read(d.city)); };
    };
  },

  // ---------- loading a city's map ----------
  // The maps are big (Košice's is 18 MB), so the page doesn't load them up front: a phone would sit on a blank menu
  // for a long time, or run out of memory. A city's map loads when it's played, with the progress on its card.
  async fetchMap(src, show) {
    window.CITY_MAPS = window.CITY_MAPS || {};
    if (CITY_MAPS[src]) return;
    const url = `data/${src}.js`;
    if (location.protocol === 'file:') {          // opened as a file: no fetch, but a script tag works
      await new Promise((ok, fail) => {
        const el = document.createElement('script');
        el.src = url; el.onload = ok; el.onerror = () => fail(new Error(`${url} is missing`));
        document.head.appendChild(el);
      });
    } else {
      const r = await fetch(url);
      if (!r.ok) throw new Error(r.status === 404 ? `${url} is missing` : `the server answered ${r.status}`);
      const total = (CITIES[src] && CITIES[src].bytes) || +r.headers.get('Content-Length') || 0;
      let text = '';
      if (r.body && r.body.getReader && window.TextDecoder) {
        const rd = r.body.getReader(), dec = new TextDecoder();
        let n = 0;
        for (;;) {
          const { done, value } = await rd.read();
          if (done) break;
          n += value.length; text += dec.decode(value, { stream: true });
          show(n, total);
        }
        text += dec.decode();
      } else text = await r.text();
      // the file is `window.CITY_MAPS["key"] = {…};`: parsing it as JSON is quicker and lighter than running it
      const a = text.indexOf('] = ', text.indexOf('CITY_MAPS[')), z = text.lastIndexOf(';');
      if (a < 0 || z < a) throw new Error(`${url} isn't a city map`);
      const m = JSON.parse(text.slice(a + 4, z));
      text = '';
      CITY_MAPS[m.key || src] = m;
    }
    if (!CITY_MAPS[src]) throw new Error(`${url} isn't a city map`);
  },

  async loadMap(key) {
    const info = CITIES[key], src = info.base || key;
    if (window.CITY_MAPS && CITY_MAPS[key]) return CITY_MAPS[key];
    const card = $(`#cities .card[data-key="${key}"]`), bar = card && card.querySelector('.card-load');
    const show = (n, total) => {
      if (!bar) return;
      bar.hidden = false; bar.classList.remove('failed');
      bar.querySelector('i').style.width = total ? `${Math.min(100, (100 * n) / total).toFixed(1)}%` : '100%';
      bar.querySelector('b').textContent = n < total ? `Loading the map… ${(n / 1e6).toFixed(1)} of ${(total / 1e6).toFixed(1)} MB` : 'Building the city…';
    };
    if (card) card.classList.add('loading');
    show(0, info.bytes || 1);
    try {
      await this.fetchMap(src, show);
    } catch (e) {
      if (card) card.classList.remove('loading');
      if (bar) { bar.hidden = false; bar.classList.add('failed'); bar.querySelector('i').style.width = '0'; bar.querySelector('b').textContent = `Couldn't load the map: ${e.message}. Try again in a moment.`; }
      throw e;
    }
    show(1, 1);
    // (let the page draw "Building the city…" before the work that takes a few seconds)
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));
    if (info.base) CITY_MAPS[key] = { ...CITY_MAPS[src], key, base: src, name: info.name, level: info.level, about: info.about };
    return CITY_MAPS[key];
  },

  // ---------- starting a city ----------
  async start(key, save) {
    if (this.loadingMap) return;
    // a phone goes full screen for the game (asked now, while the tap that started it still counts as one)
    if (matchMedia('(hover: none) and (pointer: coarse)').matches && !window.AndroidApp) this.fullscreen(true);
    this.loadingMap = true;
    let map;
    try { map = await this.loadMap(key); } catch (e) { console.error(e); return; } finally { this.loadingMap = false; }
    Cloud.playing = key;
    $('#menu').hidden = true; $('#hud').hidden = false;
    Lod.reset();
    Terrain.load(map);
    City.load(map);
    City.buildDemand();

    const renderer = this.renderer = new THREE.WebGLRenderer({ antialias: true });
    // (phones and tablets: fewer pixels and fewer cars, for the battery and the frame rate)
    const coarse = matchMedia('(pointer: coarse)').matches;
    renderer.setPixelRatio(Math.min(devicePixelRatio, coarse ? 1.5 : 2));
    if (coarse) Traffic.MAX = 450;
    renderer.setSize(innerWidth, innerHeight);
    $('#view').appendChild(renderer.domElement);
    const scene = this.scene = new THREE.Scene();
    scene.background = new THREE.Color(0xbcd7f0);
    scene.fog = new THREE.Fog(0xbcd7f0, 6000, 16000);
    this.hemi = new THREE.HemisphereLight(0xeef4ff, 0x8a8478, 0.75);
    this.sun = new THREE.DirectionalLight(0xfff1dc, 0.8);
    scene.add(this.hemi, this.sun, this.sun.target);
    // rain or snow round the camera
    {
      const N = 4000, pos = new Float32Array(N * 3);
      for (let i = 0; i < N; i++) { pos[3 * i] = (Math.random() - 0.5) * 600; pos[3 * i + 1] = (Math.random() - 0.5) * 400; pos[3 * i + 2] = (Math.random() - 0.5) * 600; }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      this.precip = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xffffff, size: 1.6, transparent: true, opacity: 0.7, depthWrite: false }));
      this.precip.frustumCulled = false; this.precip.visible = false; scene.add(this.precip);
    }

    const tex = new THREE.CanvasTexture(City.groundCanvas());
    tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    tex.encoding = THREE.sRGBEncoding !== undefined ? tex.encoding : tex.encoding;
    Water.prepare(map);              // (before the streets: bridges keep their piers out of the river)
    scene.add(Terrain.buildMesh(tex), Water.build(map.base || map.key), Terrain.buildSkirt(), City.buildRoads(), City.buildBuildings(), City.buildTrees());
    // a sharper patch of ground round the camera, repainted as it moves
    this.detail = { cv: document.createElement('canvas'), size: 1600, x0: null, z0: null, on: false };
    this.detail.cv.width = this.detail.cv.height = Math.min(2048, renderer.capabilities.maxTextureSize);
    this.detail.tex = new THREE.CanvasTexture(this.detail.cv);
    this.detail.tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    this.demandCv = document.createElement('canvas');
    this.demandTex = new THREE.CanvasTexture(this.demandCv);
    this.demandMesh = Terrain.overlayMesh(this.demandTex); this.demandMesh.visible = false; scene.add(this.demandMesh);

    Labels.init($('#labels'));
    this.placeLabels = [];
    for (const p of map.places) {
      const big = p.kind === 'suburb' || p.kind === 'quarter';
      const it = Labels.add(esc(p.name), 'place' + (big ? '' : ' square'), { x: p.x, y: Terrain.height(p.x, p.z) + 25, z: p.z });
      it.kind = p.kind; this.placeLabels.push(it);
    }
    this.stationLabels = [];
    City.stations.forEach((s, k) => { if (s.major) this.stationLabels.push([k, Labels.add(`🚆 ${esc(s.name)}`, 'station', { x: s.x, y: Terrain.height(s.x, s.z) + 18, z: s.z })]); });

    Game.init(map);
    Render.init(scene);
    Traffic.init(scene);
    Trains.build(scene);
    Myslava.init(scene, map);
    if (save) Game.restore(save);
    this.stopLabels = new Map();

    // camera: over the busiest part of town, looking north-west across it
    const Z = [...City.zones].sort((a, b) => b.size - a.size).slice(0, 12);
    const cx = Z.reduce((s, z) => s + z.x, 0) / Z.length, cz = Z.reduce((s, z) => s + z.z, 0) / Z.length, cy = Terrain.height(cx, cz);
    const camera = this.camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 2, 40000);
    camera.position.set(cx + 900, cy + 1300, cz + 1500);
    const controls = this.controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.target.set(cx, cy, cz);
    controls.enableDamping = true; controls.dampingFactor = 0.12;
    controls.maxPolarAngle = 1.42; controls.minDistance = 25; controls.maxDistance = 9000;
    controls.zoomSpeed = 1.2; controls.screenSpacePanning = false;
    controls.update();          // (the mouse and fingers move it through bindCamera, camera.js)

    this.cursor = new THREE.Mesh(new THREE.RingGeometry(8, 12, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true }));
    this.cursor.renderOrder = 10; this.cursor.visible = false; scene.add(this.cursor);
    this.preview = new THREE.Group(); scene.add(this.preview);
    this.hoverMesh = null;

    this.bindInput();
    this.bindCamera();
    this.bindLinePanel();
    this.bindPoles();
    this.bindPlans();
    NetMap.init();
    this.bindRoutePanel();
    // the tools and side panels start below the top bar, however many rows it wraps to
    // (not while the phone's ⋯ has it open over everything)
    const bar = $('#topbar'), place = () => { if (!bar.classList.contains('open')) document.documentElement.style.setProperty('--below-top', `${Math.round(bar.getBoundingClientRect().bottom + 8)}px`); };
    new ResizeObserver(place).observe(bar); place();
    new ResizeObserver(() => this.placeToasts()).observe($('#hintbar'));
    addEventListener('resize', () => this.placeToasts());
    this.bindStopPanel();
    this.bindFare();
    this.bindPhone();
    this.buildLinePicker();
    this.gauge = Net.base();
    for (const b of document.querySelectorAll('.pick-gauge')) b.onclick = () => this.setGauge(+b.dataset.gauge);
    $('#city-name').textContent = map.name;
    this.setTool('select');
    this.setSpeed('1');
    this.last = performance.now();
    this.hudTimer = 0;
    addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); });
    if (save) {
      UI.toast(`Welcome back: day ${Game.day}, ${money(Game.money)}.`);
      if (Game.lost && Game.lost.length) UI.toast(`The street map changed since this save: ${Game.lost.join(', ')} could not be placed again.`);
      if (Game.swapped && Game.swapped.length) UI.toast(`Trams now run only on track of their own gauge. Swapped for free, for ones that fit: ${Game.swapped.map(esc).join('; ')}.`);
    } else {
      const T = City.totals;
      UI.toast(`${map.name}: about ${fmt(T.res)} people live and ${fmt(T.jobs)} work on this map. Nobody has a bus yet.`);
      UI.toast('Pick <b>Line</b>, choose a vehicle, then click along streets to place stops in order. <b>Enter</b> finishes the line.');
    }
    setInterval(() => Save.write(), 20000);
    addEventListener('beforeunload', () => Save.write(true));
    addEventListener('visibilitychange', () => { if (document.hidden) Save.write(true); });
    Cloud.onConflict = () => UI.toast('This city was saved from another computer meanwhile. Your progress keeps saving in this browser; open the Menu to choose which to keep.');
    this.saveState();
    requestAnimationFrame(() => this.loop());
  },

  // ---------- input ----------
  bindInput() {
    const el = this.renderer.domElement;
    this.mouse = new THREE.Vector2(); this.ray = new THREE.Raycaster();
    let down = null;
    // where the pointer is (a finger has no position until it touches, so this is set on every event)
    const at = (e) => {
      this.mouse.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
      this.mx = e.clientX; this.my = e.clientY;
    };
    // fingers on the screen: with two, it's the camera's (pinch, turn), never a tap or a drag of a line
    const fingers = new Set();
    const letGo = () => { if (this.grab) { this.grab = null; this.controls.enabled = true; } clearTimeout(this.holdT); down = null; };
    el.addEventListener('pointerdown', (e) => {
      at(e);
      if ((e.pointerType === 'touch') !== !!this.touch) { this.touch = e.pointerType === 'touch'; this.hint(); }
      if (this.touch) this.touchAt = performance.now();
      if (e.pointerType === 'touch') { fingers.add(e.pointerId); if (fingers.size > 1) { letGo(); return; } }
      if (this.poleDown(e)) { down = null; return; }
      down = { x: e.clientX, y: e.clientY, b: e.button, touch: e.pointerType === 'touch' };
      // the line being drawn under the pointer, or a built one (to change): may be dragged. With a finger, only
      // after holding it there a moment: a plain drag moves the map, as on any map on a phone
      this.grab = e.button === 0 ? this.routeGrab() || this.lineGrab() : null;
      if (this.grab && down.touch) {
        const g = this.grab;
        g.wait = true;
        clearTimeout(this.holdT);
        this.holdT = setTimeout(() => {
          if (this.grab !== g || !down || down.far) return;
          g.wait = false; this.controls.enabled = false;
          if (navigator.vibrate) navigator.vibrate(15);
          UI.toast('Drag to send the line another way.');
        }, 450);
      } else if (this.grab) this.controls.enabled = false;        // (so the camera doesn't turn instead)
    });
    const up = (e) => {
      at(e);
      if (e.pointerType === 'touch') this.touchAt = performance.now();
      if (e.pointerType === 'touch') { const many = fingers.size > 1; fingers.delete(e.pointerId); if (many || !down) { if (!fingers.size) letGo(); return; } }
      clearTimeout(this.holdT);
      if (this.poleUp()) { down = null; return; }
      if (this.grab) {
        const g = this.grab;
        this.grab = null; this.controls.enabled = true;
        if (g.on) { this.routeDrop(g); down = null; return; }
      }
      if (!down) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y) > (down.touch ? 10 : 5);
      if (!moved && down.b === 0) this.click();
      if (!moved && down.b === 2 && this.draft) this.undoStop();
      if (!moved && down.b === 2 && this.tdraft) this.undoTrack();
      down = null;
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', (e) => { fingers.delete(e.pointerId); letGo(); });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('pointermove', (e) => {
      at(e);
      this.moved = true; this.shift = e.shiftKey;
      this.poleMove();
      const far = down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > (down.touch ? 10 : 5);
      if (far) down.far = true;
      if (this.grab && this.grab.wait && far) { this.grab = null; clearTimeout(this.holdT); }   // (a pan, not a hold)
      if (this.grab && !this.grab.on && !this.grab.wait && far) this.routeDragStart(this.grab);
    });
    el.addEventListener('pointerleave', () => { $('#tooltip').hidden = true; });
    this.keys = new Set();
    addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || $('#hud').hidden) return;
      const k = e.key.toLowerCase();
      // (the garage takes no game keys: Esc closes it, G too)
      if (Garage.open) { if (k === 'g') Garage.toggle(false); return; }
      if (k === 'g') { Garage.toggle(true); return; }
      if (k === 'shift') { this.shift = true; this.moved = true; return; }
      if (k === 'm') { NetMap.toggle(); return; }
      if (NetMap.open) {
        // (over the map, only the keys for it and for time)
        if (k === 'escape') NetMap.toggle(false);
        else if (k === ' ') { this.setSpeed(this.speed === '0' ? (this.prevSpeed || '1') : '0'); e.preventDefault(); }
        else if (k === 't') this.setSpeed(this.speed === 'real' ? '1' : 'real');
        return;
      }
      if (this.poleKey(e, k)) return;
      if (['w', 'a', 's', 'd', 'q', 'e', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) { this.keys.add(k); e.preventDefault(); return; }
      if (k === ' ') { this.setSpeed(this.speed === '0' ? (this.prevSpeed || '1') : '0'); e.preventDefault(); }
      else if (k === 't') this.setSpeed(this.speed === 'real' ? '1' : 'real');
      else if (k >= '1' && k <= '8') this.setTool(['select', 'stop', 'line', 'track', 'lane', 'remove', 'poles', 'wire'][+k - 1]);
      else if (k === 'r') this.toggleLines();
      else if (k === 'p') this.toggleDemand();
      else if (k === 'c') this.toggleTraffic();
      else if (k === 'f') this.fullscreen();
      else if (k === 'l') this.setPlanMode();
      else if (k === 'enter' && this.draft) this.finishLine();
      else if (k === 'enter' && this.tdraft) this.finishTrack();
      else if (k === 'backspace' && this.draft) { this.undoStop(); e.preventDefault(); }
      else if (k === 'backspace' && this.tdraft) { this.undoTrack(); e.preventDefault(); }
      else if (k === 'escape') { if (this.draft) this.cancelDraft(); else if (this.tdraft) this.cancelTrack(); else { this.closePanels(); this.setTool('select'); } }
    });
    addEventListener('keyup', (e) => { const k = e.key.toLowerCase(); this.keys.delete(k); if (k === 'shift') { this.shift = false; this.moved = true; } });
    for (const b of document.querySelectorAll('#tools [data-tool]')) b.onclick = () => this.setTool(b.dataset.tool);
    for (const b of document.querySelectorAll('.speed button')) b.onclick = () => this.setSpeed(b.dataset.speed);
    $('#toggle-lines').onclick = () => this.toggleLines();
    $('#toggle-demand').onclick = () => this.toggleDemand();
    $('#toggle-traffic').onclick = () => this.toggleTraffic();
    $('#finish-line').onclick = () => (this.tdraft ? this.finishTrack() : this.finishLine());
    $('#pick-vehicle').onclick = () => { this.pickerShut = false; this.showPicker(); this.hint(); };
    $('#undo-step').onclick = () => (this.tdraft ? this.undoTrack() : this.undoStop());
    $('#cancel-draft').onclick = () => (this.tdraft ? this.cancelTrack() : this.cancelDraft());
    $('#lines-btn').onclick = () => this.toggleLinesPanel();
    $('#lsp-close').onclick = () => this.toggleLinesPanel(false);
    $('#export-save').onclick = () => { Save.write(); const n = Save.exportFile(); if (n) UI.toast(`Saved <b>${n}</b> to your downloads.`); };
    $('#to-menu').onclick = () => { Save.write(true); location.reload(); };
    $('#next-day').onclick = () => { $('#summary').hidden = true; Game.nextDay(); this.summaryShown = false; Save.write(); };
    $('#over-retry').onclick = () => { Save.clear(Game.map.key); location.search = '?new=' + Game.map.key; };
    $('#over-menu').onclick = () => { Save.clear(Game.map.key); location.href = location.pathname; };
  },

  setTool(t) {
    if (this.draft && t !== 'line') this.cancelDraft();
    if (this.tdraft && t !== this.tdraft.kind) this.cancelTrack();
    if (this.pe && t !== 'poles') { this.closePoles(false); UI.toast('Pole changes cancelled.'); }
    this.moving = null;
    if (t === 'line') this.pickerShut = false;          // (tapping Line again brings the vehicle picker back)
    this.tool = t;
    for (const b of document.querySelectorAll('#tools [data-tool]')) b.classList.toggle('active', b.dataset.tool === t);
    this.showPicker();
    if (t !== 'select') this.closePanels();
    this.clearHover();
    this.hint();
  },
  // the vehicles a stop has to suit: trams need track at it, buses and trolleybuses a street they can use
  moveMode(st) {
    const ms = Net.linesAt(st).map((l) => l.mode);
    return ms.includes('tram') ? 'tram' : ms.length ? 'bus' : null;
  },
  // put a stop somewhere else: every line through it must still be able to get there (with new overhead wire
  // where a trolleybus or tram line now needs it)
  moveStopTo(st, spot) {
    const old = { e: st.e, s: st.s, x: st.x, z: st.z, y: st.y }, ls = Net.linesAt(st);
    Object.assign(st, { e: spot.e, s: spot.s, x: spot.x, z: spot.z, y: spot.e.poly.at(spot.s).y });
    const plans = ls.map((l) => Net.planLine(l.mode, Net.lineRefs(l), l.model, { prefer: l.gauge }));
    const bad = plans.findIndex((p) => !p.ok);
    const wire = [...new Map(plans.flatMap((p) => p.wire || []).map((e) => [e.id, e])).values()];
    const cost = bad >= 0 ? 0 : MOVE_COST + wire.reduce((a, e) => a + e.len * WIRE_COST, 0) + (wire.length ? OH.autoLayout(wire.map((e) => e.id), true) : 0);
    if (bad >= 0 || Game.money < cost) {
      Object.assign(st, old);
      UI.toast(bad >= 0 ? `Line ${esc(ls[bad].name)} can't get there: ${plans[bad].msg}` : `Not enough money: moving it needs ${money(cost)}.`);
      return;
    }
    if (wire.length) Net.addWire(wire);
    for (const l of ls) this.rerouted(l);
    const lb = this.stopLabels.get(st); if (lb) { lb.remove(); this.stopLabels.delete(st); }
    Game.spend(cost, 'built');
    Net.changed();
    UI.toast(`Moved <b>${esc(st.name)}</b>${ls.length ? `; line${ls.length > 1 ? 's' : ''} ${ls.map((l) => esc(l.name)).join(', ')} rerouted` : ''} (${money(cost)}).`);
    this.setTool('select'); this.openStop(st);
  },
  // after a line's stops or route change: work out its paths again, and start its vehicles afresh from the ends
  rerouted(line) {
    Line.route(line);
    for (const v of line.vehicles) { Game.dropRiders(v, 'rerouted'); v.state = 'parked'; v.s = 0; v.next = 0; v.span = undefined; v.sig = 0; Render.removeVehicle(v); }
    line.lastDep = [-1e9, -1e9];
  },

  setSpeed(s) {
    if (this.speed !== '0') this.prevSpeed = this.speed;
    this.speed = s;
    for (const b of document.querySelectorAll('.speed button')) b.classList.toggle('active', b.dataset.speed === s);
    $('#speed-cycle').textContent = { 0: '▶', real: 'Real', slow: 'Slow' }[s] || `${s}×`;
  },

  // ---------- small screens ----------
  // A phone has room for the city and little else: the top bar keeps money, time and speed, with the rest behind
  // ⋯, and only one panel is open along the bottom at a time.
  bindPhone() {
    const phone = matchMedia('(max-width: 760px)'), bar = $('#topbar');
    // (no mouse: what's under the pointer shows only just after a touch, and the hints talk about tapping)
    if (matchMedia('(hover: none) and (pointer: coarse)').matches) { this.touch = true; this.touchAt = -1e9; }
    $('#more-btn').onclick = () => this.toggleMore();
    const fsBtn = $('#fullscreen-btn'), app = matchMedia('(display-mode: fullscreen), (display-mode: standalone)').matches || navigator.standalone || window.AndroidApp;
    fsBtn.hidden = !!app;                         // (opened from the home screen, or the Android app: full screen already)
    fsBtn.onclick = () => {
      if (!this.fullscreen()) UI.toast(/iPhone|iPod/.test(navigator.userAgent)
        ? 'An iPhone can\'t show a web page full screen. Tap <b>Share</b> → <b>Add to Home Screen</b> and open City Transport from there: it runs full screen, like an app.'
        : 'This browser can\'t go full screen. Add the page to your home screen and open it from there.');
    };
    const fsLabel = () => { fsBtn.textContent = document.fullscreenElement || document.webkitFullscreenElement ? '⛶ Leave full screen' : '⛶ Full screen'; };
    document.addEventListener('fullscreenchange', fsLabel); document.addEventListener('webkitfullscreenchange', fsLabel);
    for (const b of bar.querySelectorAll('button')) if (b.id !== 'more-btn') b.addEventListener('click', () => this.toggleMore(false));
    $('#speed-cycle').onclick = () => {
      const order = ['1', '2', '4'];
      this.setSpeed(this.speed === '0' ? this.prevSpeed || '1' : order[(order.indexOf(this.speed) + 1) % order.length]);
    };
    const close = {
      'line-panel': () => { $('#line-panel').hidden = true; this.panelLine = null; if (Render.lineGroup) Render.highlight(null); },
      'stop-panel': () => { $('#stop-panel').hidden = true; this.panelStop = null; },
      'lines-panel': () => this.toggleLinesPanel(false),
      'plans-panel': () => this.togglePlansPanel(false),
      'fare-panel': () => { $('#fare-panel').hidden = true; $('#fare-btn').classList.remove('active'); },
    };
    const mo = new MutationObserver((recs) => {
      if (!phone.matches) return;
      for (const r of recs) {
        if (r.target.hidden) continue;
        this.toggleMore(false);
        for (const id in close) if (id !== r.target.id && !$('#' + id).hidden) close[id]();
      }
    });
    for (const id in close) mo.observe($('#' + id), { attributes: true, attributeFilter: ['hidden'] });
  },
  // full screen: the browser's own where it has one; an iPhone has none for pages, only for an app on the home screen
  fullscreen(on = !(document.fullscreenElement || document.webkitFullscreenElement)) {
    const d = document, el = d.documentElement;
    const req = el.requestFullscreen || el.webkitRequestFullscreen, exit = d.exitFullscreen || d.webkitExitFullscreen;
    if (on && !req) return false;
    try {
      const p = on ? !(d.fullscreenElement || d.webkitFullscreenElement) && req.call(el, { navigationUI: 'hide' })
        : (d.fullscreenElement || d.webkitFullscreenElement) && exit.call(d);
      if (p && p.catch) p.catch(() => {});
    } catch { /* (not allowed without a tap, or not here) */ }
    return true;
  },
  toggleMore(on = !$('#topbar').classList.contains('open')) {
    $('#topbar').classList.toggle('open', on);
    $('#more-btn').textContent = on ? '✕' : '⋯';
  },

  toggleLines(on = !Render.showLines) {
    Render.showLines = on; Render.lineGroup.visible = on;
    $('#toggle-lines').classList.toggle('active', on);
  },
  toggleTraffic(on = !Traffic.show) { Traffic.show = on; $('#toggle-traffic').classList.toggle('active', on); },
  toggleDemand(on = !this.demandOn) {
    this.demandOn = on; this.demandMesh.visible = on; this.demandV = -1;
    $('#toggle-demand').classList.toggle('active', on);
    $('#demand-legend').hidden = !on;
  },

  // the demand map: dots for homes and jobs, circles round the stops
  drawDemand() {
    if (!this.demandOn || this.demandV === Net.version) return;
    this.demandV = Net.version;
    const cv = this.demandCv, k = Math.min(2048 / Terrain.W, 2048 / Terrain.D);
    cv.width = Math.ceil(Terrain.W * k); cv.height = Math.ceil(Terrain.D * k);
    const g = cv.getContext('2d');
    g.clearRect(0, 0, cv.width, cv.height);
    g.scale(k, k);
    g.fillStyle = 'rgba(20,28,40,0.28)'; g.fillRect(0, 0, Terrain.W, Terrain.D);
    // stop catchments
    g.fillStyle = 'rgba(255,255,255,0.22)';
    for (const s of Net.stops.values()) { g.beginPath(); g.arc(s.x, s.z, 400, 0, Math.PI * 2); g.fill(); }
    g.strokeStyle = 'rgba(255,255,255,0.8)'; g.lineWidth = 3;
    for (const s of Net.stops.values()) { g.beginPath(); g.arc(s.x, s.z, 400, 0, Math.PI * 2); g.stroke(); }
    const dot = (b, v, c) => { if (v <= 0) return; g.fillStyle = c; g.beginPath(); g.arc(b.x, b.z, Math.min(30, 2.5 + Math.sqrt(v) * 2.2), 0, Math.PI * 2); g.fill(); };
    for (const b of City.blds) {
      dot(b, b.res, 'rgba(47,125,225,0.75)');
      dot(b, b.jobs + b.shop, 'rgba(255,138,31,0.7)');
      dot(b, b.school, 'rgba(192,77,255,0.75)');
      dot(b, b.tour + b.visit * 0.5, 'rgba(47,174,90,0.75)');
    }
    this.demandTex.needsUpdate = true;
  },

  // ---------- what's under the mouse ----------
  pickGround() {
    this.ray.setFromCamera(this.mouse, this.camera);
    return Terrain.pick(this.ray.ray);
  },
  lineAt(p, maxD) {
    let best = null, bd = maxD;
    for (const l of Net.lines) for (const d of l.dirs || []) {
      const P = d.poly.pts;
      for (let i = 0; i < P.length - 1; i++) {
        const a = P[i], b = P[i + 1], dx = b.x - a.x, dz = b.z - a.z, L2 = dx * dx + dz * dz || 1e-9;
        const t = clamp(((p.x - a.x) * dx + (p.z - a.z) * dz) / L2, 0, 1), dd = Math.hypot(a.x + dx * t - p.x, a.z + dz * t - p.z);
        if (dd < bd) { bd = dd; best = l; }
      }
    }
    return best;
  },
  vehicleAt(p, maxD) {
    let best = null, bd = maxD;
    for (const [v, m] of Render.vehMeshes) {
      if (!m.visible) continue;
      const o = m.userData.sections[0].obj.position, d = Math.hypot(o.x - p.x, o.z - p.z);
      if (d < bd) { bd = d; best = v; }
    }
    return best;
  },

  clearHover() {
    if (this.hoverMesh) { this.scene.remove(this.hoverMesh); this.hoverMesh.geometry.dispose(); this.hoverMesh = null; }
    this.cursor.visible = false; this.hover = null;
    $('#tooltip').hidden = true;
    if (Render.lineGroup) Render.highlight(this.panelLine);
  },
  edgeHighlight(e, color) {
    const pos = [], idx = [];
    Render.ribbon(Render.edgePts(e), 0, e.width + 2, 0.6, pos, idx);
    const m = Render.meshOf(pos, idx, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.55, depthTest: false }));
    m.renderOrder = 9;
    return m;
  },

  updateHover() {
    if (this.grab && this.grab.on) { this.routeDrag(); return; }
    const p = this.pickGround();
    this.clearHover();
    this.ground = p;
    if (!p) { this.hint(); return; }
    const dist = this.camDist(), r = clamp(dist / 60, 15, 60);
    const t = this.tool;
    let tip = null;
    if (t === 'select' || t === 'remove') {
      const st = Net.stopNear(p.x, p.z, r);
      const v = !st && t === 'select' ? this.vehicleAt(p, r * 0.8) : null;
      const l = !st && !v && Render.showLines ? this.lineAt(p, Math.max(Render.lineWidth * 1.5, r * 0.6)) : null;
      if (st) { this.hover = { kind: 'stop', st }; tip = this.stopTip(st); this.cursorAt(st.x, st.y, st.z, 0x3dff9a); }
      else if (v) { this.hover = { kind: 'vehicle', v }; tip = this.vehicleTip(v); }
      else if (l) { this.hover = { kind: 'line', l }; Render.highlight(l); tip = this.lineTip(l) + (t === 'select' ? '<br><span class="dim">Drag it to send it another way.</span>' : ''); }
      else if (t === 'remove') {
        const ne = City.nearestEdge(p.x, p.z, r, (e) => (Net.track.has(e.id) || Net.wire.has(e.id) || Net.lane.has(e.id)));
        if (ne) {
          this.hover = { kind: 'edge', e: ne.e };
          this.hoverMesh = this.edgeHighlight(ne.e, 0xff4d4d); this.scene.add(this.hoverMesh);
          const used = Net.usersOf(ne.e);
          tip = `${esc(ne.e.name || 'Street')}: ${[Net.track.has(ne.e.id) && `${GAUGES.filter((g) => Net.track.get(ne.e.id) & gaugeBit(g)).join(' and ')} mm track`, Net.wire.has(ne.e.id) && 'overhead wire and its supports', Net.lane.has(ne.e.id) && 'priority lane'].filter(Boolean).join(', ')}` +
            (used.length ? `<br><span class="warn">Used by line ${used.map((l) => l.name).join(', ')}: only ${Net.spareRails(ne.e) ? 'the unused rail and ' : ''}the priority lane can go.</span>` : '<br>Click to remove (no refund).');
        }
      }
      if (t === 'remove' && this.hover && this.hover.kind === 'stop') {
        const ls = Net.linesAt(this.hover.st);
        tip += ls.length ? `<br><span class="warn">Used by line ${ls.map((l) => l.name).join(', ')}. Take it out of those lines first (✎ Change stops).</span>` : `<br>Click to remove (${money(STOP_COST * 0.5)} back).`;
      }
      if (t === 'remove' && this.hover && this.hover.kind === 'line') tip += '<br>Click to remove this line and sell its vehicles.';
    } else if (t === 'stop' && this.moving) {
      // moving a stop: where it would go (it doesn't count as being in the way of itself)
      const st = this.moving, spot = Net.stopSpot(p.x, p.z, this.moveMode(st), false, st);
      if (spot.ok) {
        this.hover = { kind: 'spot', spot };
        this.cursorAt(spot.x, spot.e.poly.at(spot.s).y, spot.z, 0x7fd4ff);
        tip = `Move <b>${esc(st.name)}</b> here · ${money(MOVE_COST)}<br><span class="dim">Esc: leave it where it is</span>`;
      } else if (spot.msg) tip = `<span class="warn">${spot.msg}</span>`;
    } else if (t === 'stop' || t === 'line') {
      const d = this.draft;
      // a via point of the line being drawn: clicking it takes it off again
      const dv = t === 'line' && d && d.refs.find((q) => q.via && Math.hypot(q.x - p.x, q.z - p.z) < Math.max(12, r * 0.5));
      const st = !dv && !(t === 'line' && this.shift) && Net.stopNear(p.x, p.z, Math.max(25, r * 0.7));
      if (dv) { this.hover = { kind: 'dvia', ref: dv }; this.cursorAt(dv.x, dv.e.poly.at(dv.s).y, dv.z, 0x7fd4ff); tip = 'Via point: drag it to another street, or click to take it off the route.'; }
      else if (t === 'line' && this.shift) {
        // Shift: a via point, to steer the route along this street without a stop
        const mode = d ? d.mode : VEHICLES[this.model].mode, ref = this.viaAt(p, r, mode, d ? !!d.planned : this.planMode, d ? d.model : this.model);
        if (ref) ref.only = 0;                         // (the way out; the route points panel can change that)
        if (ref) {
          this.hover = { kind: 'via', ref };
          this.cursorAt(ref.x, ref.e.poly.at(ref.s).y, ref.z, 0x7fd4ff);
          tip = `Route via <b>${esc(ref.e.name || ROADS[ref.e.cls][0])}</b>: the line runs along here, without stopping.`;
        } else tip = `<span class="dim">Point at a street ${mode === 'tram' ? 'with track' : 'this line can use'}.</span>`;
      } else if (st) {
        this.hover = { kind: 'stop', st }; this.cursorAt(st.x, st.y, st.z, 0x3dff9a); tip = this.stopTip(st);
        if (d && d.refs.some((q) => q === st || q.id === st.id)) tip += '<br><span class="warn">On this line: click to take it off.</span>';
      } else {
        const spot = Net.stopSpot(p.x, p.z, t === 'line' ? (d ? d.mode : VEHICLES[this.model].mode) : null, d ? !!d.planned : this.planMode, null, t === 'line' ? (d ? d.model : this.model) : null);
        if (spot.ok) {
          this.hover = { kind: 'spot', spot };
          this.cursorAt(spot.x, spot.e.poly.at(spot.s).y, spot.z, 0xffffff);
          tip = `New stop: <b>${esc(spot.name)}</b> · ${money(STOP_COST)}`;
        } else if (spot.msg) tip = `<span class="warn">${spot.msg}</span>`;
      }
      if (t === 'line' && this.hover) this.previewNext();
      if (t === 'line' && tip && this.hover && this.hover.kind !== 'dvia' && this.routeGrab(p)) tip += '<br><span class="dim">Drag the line to send it another way.</span>';
    } else if (t === 'track' || t === 'wire') {
      tip = this.trackHover(p, r);
    } else if (t === 'poles') {
      if (this.pe) tip = this.poleHover(p);
      else {
        const ne = City.nearestEdge(p.x, p.z, r, (e) => OH.kind(e) > 0);
        if (ne) {
          const run = OH.runOf(ne.e), c = OH.check(run);
          this.hover = { kind: 'run', e: ne.e };
          const pos = [], idx = [];
          for (const it of run.items) Render.ribbon(Render.edgePts(it.e), 0, it.e.width + 2, 0.6, pos, idx);
          this.hoverMesh = Render.meshOf(pos, idx, new THREE.MeshBasicMaterial({ color: [0x3dff9a, 0xffc94d, 0xff4d4d][c.level], transparent: true, opacity: 0.5, depthTest: false }));
          this.hoverMesh.renderOrder = 9; this.scene.add(this.hoverMesh);
          tip = `Overhead wire · ${Math.round(run.L)} m · ${OH.supports(run).length} supports · ${['✓ passes the check', '<span class="warn">tight in places</span>', '<span class="bad">fails the check</span>'][c.level]}<br>Click to edit its supports.`;
        } else tip = '<span class="dim">Point at a street with overhead wire. String it with the 🚎 Wire tool (8), or it comes with a new trolleybus or tram line.</span>';
      }
    } else if (t === 'lane') {
      const ne = City.nearestEdge(p.x, p.z, r, (e) => e.cls !== PED && e.cls !== TRAMWAY && e.cls !== 0);
      if (ne) {
        const on = Net.lane.has(ne.e.id), e = ne.e;
        this.hover = { kind: 'edge', e };
        this.hoverMesh = this.edgeHighlight(e, on ? 0xff4d4d : 0xffc94d); this.scene.add(this.hoverMesh);
        tip = on ? `${esc(e.name || ROADS[e.cls][0])}: priority lane. Click to remove it.`
          : `${esc(e.name || ROADS[e.cls][0])} · ${Math.round(e.len)} m · ${money(e.len * LANE_COST)}<br>` +
            (ROADS[e.cls][3] >= 0.5 ? 'Busy in rush hour: a lane lets your vehicles past the jams and gets them green lights sooner.' : '<span class="dim">Little traffic here: a lane would hardly help.</span>');
      }
    }
    this.showTip(tip);
    this.hint();
  },
  cursorAt(x, y, z, color) { this.cursor.visible = true; this.cursor.position.set(x, y + 1, z); this.cursor.material.color.setHex(color); this.cursor.scale.setScalar(clamp(this.camDist() / 900, 0.6, 5)); },
  showTip(html) {
    const el = $('#tooltip');
    // (with a finger there's no hovering: what was under it shows a moment after a touch, then goes)
    if (!html || this.touch && performance.now() - this.touchAt > 2000) { el.hidden = true; return; }
    html = this.touchText(html);
    el.innerHTML = html; el.hidden = false;
    el.style.left = Math.max(6, Math.min(innerWidth - el.offsetWidth - 6, this.mx + 16)) + 'px';
    el.style.top = Math.min(innerHeight - el.offsetHeight - 6, this.my + (this.touch ? -el.offsetHeight - 30 : 16)) + 'px';
  },
  // (phones: the messages just above whatever is along the bottom, so they don't cover the panels at the top)
  // (and on a phone, where the hint sits at the top: what goes below it)
  placeToasts() {
    const bar = $('#hintbar'), tools = $('#tools'), root = document.documentElement.style;
    let top = tools.getBoundingClientRect().top;
    if (!bar.hidden) top = Math.min(top, bar.getBoundingClientRect().top);
    root.setProperty('--toast-bottom', `${Math.round(innerHeight - top + 8)}px`);
    const tb = $('#topbar').classList.contains('open') ? null : $('#topbar').getBoundingClientRect().bottom;
    if (tb != null) root.setProperty('--below-hint', `${Math.round((bar.hidden ? tb : Math.max(tb, bar.getBoundingClientRect().bottom)) + 6)}px`);
  },
  // the hints, said for a finger: tap, no keys, hold a line before dragging it
  touchText(h) {
    if (!this.touch) return h;
    h = h.replace(/ \(or (<b>)?Shift\+click(<\/b>)? a street\)/g, '').replace(/<b>drag the line<\/b>/g, '<b>hold the line, then drag</b>')
      .replace(/\bClick/g, 'Tap').replace(/\bclick/g, 'tap').replace(/ ⏎/g, '');
    return h.split(' · ').filter((x) => !/Shift|right-tap|Backspace|Enter |Enter<|Esc\b|\(\d\)/.test(x)).join(' · ');
  },
  stopTip(st) {
    const ls = Net.linesAt(st), w = Game.waitingAt(st);
    return `<b>${esc(st.name)}</b>${st.platform ? ' · tram platform' : ''}<br>` +
      (ls.length ? ls.map((l) => `<span class="badge" style="background:${l.color};min-width:24px;height:18px;font-size:11px">${esc(l.name)}</span>`).join(' ') : '<span class="dim">No line stops here yet.</span>') +
      (w ? `<br>${w} waiting` : '') + (st.board ? ` · ${fmt(st.board)} got on today` : '');
  },
  vehicleTip(v) {
    const l = v.line, T = VEHICLES[l.model], d = l.dirs[v.dir];
    return `<span class="badge" style="background:${l.color};min-width:24px;height:18px;font-size:11px">${esc(l.name)}</span> ${T.name}<br>` +
      `to ${esc(d.stops[d.stops.length - 1].ref.name)} · ${v.load}/${T.cap} on board · ${kmh(v.v)} km/h` +
      (v.state === 'layover' ? ' · waiting to depart' : v.red && v.v < 0.5 ? ' · at a red light' : v.state === 'dwell' ? ' · at a stop' : '');
  },
  lineTip(l) {
    return `<span class="badge" style="background:${l.color};min-width:24px;height:18px;font-size:11px">${esc(l.name)}</span> ${MODES[l.mode].icon} ${esc(Net.stops.get(l.stops[0]).name)} – ${esc(Net.stops.get(l.stops[l.stops.length - 1]).name)}<br>` +
      `${l.n} × ${VEHICLES[l.model].name} · every ${mins(Line.headway(l, Math.max(1, Line.target(l))))} · ${fmt(l.stats.riders)} passengers today`;
  },

  // ---------- clicks ----------
  click() {
    this.updateHover();
    const h = this.hover, t = this.tool;
    if (t === 'select') {
      if (!h) { this.closePanels(); return; }
      if (h.kind === 'stop') this.openStop(h.st);
      else if (h.kind === 'vehicle') this.openLine(h.v.line);
      else if (h.kind === 'line') this.openLine(h.l);
    } else if (t === 'stop') {
      if (!h || h.kind !== 'spot') return;
      if (this.moving) { this.moveStopTo(this.moving, h.spot); return; }
      if (this.planMode) {
        Plans.add({ kind: 'stop', e: h.spot.e.id, s: h.spot.s, x: h.spot.x, z: h.spot.z, name: h.spot.name });
        UI.toast(`Planned stop <b>${esc(h.spot.name)}</b>.`);
        return;
      }
      if (Game.money < STOP_COST) { UI.toast(`Not enough money: a stop costs ${money(STOP_COST)}.`); return; }
      const st = Net.addStop(h.spot);
      Game.spend(STOP_COST, 'built');
      UI.toast(`Built stop <b>${esc(st.name)}</b>. Now draw a line through it with the <b>Line</b> tool.`);
    } else if (t === 'line') this.addDraftStop(h);
    else if (t === 'track' || t === 'wire') this.trackClick();
    else if (t === 'poles') {
      if (this.pe) this.poleClick(this.ground);
      else if (h && h.kind === 'run') this.openPoles(h.e);
    }
    else if (t === 'lane') {
      if (!h) return;
      const e = h.e;
      if (this.planMode) {
        const lp = Plans.lanePlan(e);
        if (lp) Plans.remove(lp); else if (!Net.lane.has(e.id)) Plans.add({ kind: 'lane', edges: [e.id], name: e.name || ROADS[e.cls][0] });
        return;
      }
      if (Net.lane.has(e.id)) { Net.lane.delete(e.id); Net.changed(); return; }
      const c = e.len * LANE_COST;
      if (Game.money < c) { UI.toast(`Not enough money: ${money(c)} needed.`); return; }
      Net.lane.add(e.id); Game.spend(c, 'built'); Net.changed();
    } else if (t === 'remove') {
      if (!h) return;
      if (h.kind === 'stop') {
        const ls = Net.linesAt(h.st);
        if (ls.length) { UI.toast(`${esc(h.st.name)} is used by line ${ls.map((l) => l.name).join(', ')}.`); return; }
        for (const q of h.st.q.values()) for (const r of q) Game.finish(r, 0, true);
        Net.removeStop(h.st); Game.spend(-STOP_COST * 0.5, 'sold');
      } else if (h.kind === 'line') {
        const l = h.l, back = l.vehicles.length * VEHICLES[l.model].cost * SELL_BACK;
        UI.ask(`Remove line ${esc(l.name)}?`, `<p>Its ${l.vehicles.length} vehicle${l.vehicles.length === 1 ? '' : 's'} are sold for ${money(back)}. Stops, track and wires stay.</p>`, 'Remove line', () => {
          if (this.panelLine === l) this.closePanels();
          Net.removeLine(l);
        }, true);
      } else if (h.kind === 'edge') {
        const e = h.e, used = Net.usersOf(e).length;
        if (Net.lane.has(e.id)) Net.lane.delete(e.id);
        const spare = used ? Net.spareRails(e) : 0;
        if (spare) { const m = Net.track.get(e.id) & ~spare; if (m) Net.track.set(e.id, m); else Net.track.delete(e.id); }
        if (!used) { Net.track.delete(e.id); if (Net.wire.has(e.id)) Net.removeWire(e); }
        Net.changed();
      }
    }
  },

  // ---------- drawing a line ----------
  buildLinePicker() {
    const el = $('#line-types');
    let html = `<b class="pk-title">Pick a vehicle, then ${this.touch ? 'tap' : 'click'} stops in order</b>`;
    for (const mode of Object.keys(MODES)) {
      html += `<div class="pk-group">${MODES[mode].icon} ${MODES[mode].name}</div><p class="dim small">${MODES[mode].desc}</p>`;
      for (const [k, T] of Object.entries(VEHICLES)) {
        if (T.mode !== mode) continue;
        html += `<button class="pick" data-model="${k}"><span class="pk-ico">${MODES[mode].icon}</span><span class="pk-name">${T.name}${misfit(T) ? ' <span class="misfit">⚠</span>' : ''}</span>
          <span class="pk-meta">${[`${T.cap} people`, `${T.vmax} km/h`, T.gauge ? `${T.gauge.join(' or ')} mm track` : '', money(T.cost), `${money(T.perKm)}/km`, T.comfort > 0 ? '😊 comfy' : T.comfort < 0 ? '😕 rattly' : '', T.high ? 'steps up' : ''].filter(Boolean).join(' · ')}</span>
          ${misfit(T) ? `<span class="pk-desc misfit">⚠ ${misfit(T)}</span>` : ''}<span class="pk-desc">${T.desc}</span></button>`;
      }
    }
    html += `<p class="dim small">New stops ${money(STOP_COST)} · tram platforms ${money(PLATFORM_COST)} · overhead wire ${money(WIRE_COST)}/m plus its supports (from ${money(MOUNTS.wall.cost)} each, laid out for you; change them with ⊥ Poles). Trolleybuses and trams both need overhead wire. Trams run only on track: the real tracks in the streets, or track you lay first with 🛤 Track (4).</p>`;
    el.innerHTML = html;
    // (on a phone the picker goes once a vehicle is chosen, to leave the screen to the city; ↺ in the hint brings it back)
    for (const b of el.querySelectorAll('.pick')) b.onclick = () => { this.model = b.dataset.model; this.markPicker(); if (this.phone()) { this.pickerShut = true; this.showPicker(); } this.hint(); };
    this.markPicker();
  },
  phone() { return matchMedia('(max-width: 760px)').matches; },
  showPicker() { $('#line-types').hidden = this.tool !== 'line' || !!this.draft || (!!this.pickerShut && this.phone()); },
  markPicker() { for (const b of document.querySelectorAll('#line-types .pick')) b.classList.toggle('active', b.dataset.model === this.model); },

  addDraftStop(h) {
    if (!h) return;
    if (h.kind === 'dvia') { const d = this.draft; d.refs.splice(d.refs.indexOf(h.ref), 1); this.replan(); return; }
    const ref = h.kind === 'stop' ? h.st : h.kind === 'spot' ? h.spot : h.kind === 'via' ? h.ref : null;
    if (!ref) return;
    if (!this.draft) {
      if (ref.via) { UI.toast('Start the line at a stop. Then Shift+click streets between stops to choose which way it goes.'); return; }
      this.draft = { model: this.model, mode: VEHICLES[this.model].mode, refs: [], plan: null, planned: this.planMode };
    }
    const d = this.draft, nStops = () => d.refs.filter((r) => !r.via).length;
    // a stop that's on the line already: take it off
    const at = ref.via ? -1 : d.refs.findIndex((r) => r === ref || (ref.id && r.id === ref.id));
    if (at >= 0) {
      if (d.edit && nStops() <= 2) { UI.toast('A line needs at least two stops: add another before taking this one off.'); return; }
      d.refs.splice(at, 1);
      UI.toast(`Took <b>${esc(ref.name)}</b> off the line.`);
      if (!nStops() && !d.edit) { this.cancelDraft(); return; }
      this.replan();
      return;
    }
    // a new spot too close to another new spot in this draft
    if (!ref.id && !ref.via && d.refs.some((r) => !r.id && !r.via && Math.hypot(r.x - ref.x, r.z - ref.z) < STOP_GAP)) { UI.toast(`Keep stops ${STOP_GAP} m apart.`); return; }
    // drawing a new line, each click goes on the end; changing a line, it goes in where it's the least detour
    if (d.edit && nStops() >= 2) d.refs.splice(this.bestSlot(d.refs, ref), 0, ref);
    else d.refs.push(ref);
    $('#line-types').hidden = true;
    this.replan();
  },
  // a via point on the street nearest (x, z) within r that a line of this mode can use, or null
  viaAt(p, r, mode, planned, model) {
    const has = Net.hasFor(mode, { planned, gauges: VEHICLES[model].gauge });
    const ne = City.nearestEdge(p.x, p.z, r, (e) => !e.tunnel && e.cls !== 0 && (City.canUse(mode, e, true) || City.canUse(mode, e, false)) && (!has.require || has.require(e)));
    return ne ? { via: true, e: ne.e, s: clamp(ne.s, 0, ne.e.len), x: ne.x, z: ne.z, name: 'via' } : null;
  },

  // ---------- the route points panel: the stops and via points of the line being drawn or changed, in order ----------
  drawRoutePanel() {
    const d = this.draft, el = $('#route-panel');
    el.hidden = !d || !d.refs.length;
    if (el.hidden) { this.rpHot = null; return; }
    const stops = d.refs.filter((r) => !r.via), first = stops[0], last = stops[stops.length - 1];
    const DIR = { 0: '→ out', 1: '← back', undefined: '↔ both' };
    let n = 0;
    $('#rp-body').innerHTML = d.refs.map((r, i) => {
      const via = !!r.via;
      if (!via) n++;
      const name = via ? `via ${esc(r.e.name || ROADS[r.e.cls][0])}` : `${esc(r.name || 'new stop')}${r.id ? '' : ' <span class="dim">(new)</span>'}`;
      return `<div class="rp-row ${via ? 'via' : 'stop'} ${i === this.rpHot ? 'hot' : ''}" data-i="${i}">
        <span class="rp-mark">${via ? '↪' : n}</span><span class="rp-name" title="Show it on the map">${name}</span>
        ${via ? `<button class="rp-dir" title="Which way it steers: out (towards ${esc(last.name || 'the last stop')}), back (towards ${esc(first.name || 'the first stop')}) or both">${DIR[r.only]}</button>` : ''}
        <button class="rp-up" title="Earlier" ${i ? '' : 'disabled'}>▲</button><button class="rp-down" title="Later" ${i < d.refs.length - 1 ? '' : 'disabled'}>▼</button>
        <button class="rp-x" title="${via ? 'Take this via point off' : 'Take this stop off the line'}">✕</button></div>`;
    }).join('');
    $('#rp-foot').innerHTML = stops.length >= 2
      ? `<b>→ out</b>: ${esc(first.name || 'first stop')} to ${esc(last.name || 'last stop')} (white) · <b>← back</b>: the other way (blue)<br>Via points only steer the line; they aren't stops. Drag the line or a via point on the map to move them.`
      : 'Add a second stop to see the route.';
  },
  bindRoutePanel() {
    const body = $('#rp-body'), row = (ev) => { const r = ev.target.closest('.rp-row'); return r ? +r.dataset.i : -1; };
    body.addEventListener('click', (ev) => {
      const d = this.draft, i = row(ev);
      if (!d || i < 0) return;
      const r = d.refs[i], b = ev.target.closest('button');
      if (!b) { if (ev.target.closest('.rp-name')) this.flyTo({ x: r.x, y: r.e ? r.e.poly.at(r.s).y : r.y, z: r.z }, Math.min(this.camDist(), 700)); return; }
      if (b.classList.contains('rp-dir')) r.only = r.only === 0 ? 1 : r.only === 1 ? undefined : 0;
      else if (b.classList.contains('rp-up') && i > 0) [d.refs[i - 1], d.refs[i]] = [d.refs[i], d.refs[i - 1]];
      else if (b.classList.contains('rp-down') && i < d.refs.length - 1) [d.refs[i + 1], d.refs[i]] = [d.refs[i], d.refs[i + 1]];
      else if (b.classList.contains('rp-x')) {
        const nStops = d.refs.filter((q) => !q.via).length;
        if (!r.via && d.edit && nStops <= 2) { UI.toast('A line needs at least two stops: add another before taking this one off.'); return; }
        d.refs.splice(i, 1);
        if (!d.refs.some((q) => !q.via) && !d.edit) { this.cancelDraft(); return; }
      }
      this.rpHot = null;
      this.replan();
    });
    body.addEventListener('mouseover', (ev) => { const i = row(ev); if (i !== this.rpHot) { this.rpHot = i < 0 ? null : i; this.drawPreview(); for (const el of body.children) el.classList.toggle('hot', +el.dataset.i === this.rpHot); } });
    body.addEventListener('mouseleave', () => { this.rpHot = null; this.drawPreview(); for (const el of body.children) el.classList.remove('hot'); });
  },

  // start changing a built line: it becomes the draft (Enter saves, Esc leaves it as it was)
  editLine(l) {
    this.closePanels();
    this.setTool('line');
    this.model = l.model; this.markPicker();
    this.draft = { model: l.model, mode: l.mode, refs: Net.lineRefs(l), plan: null, edit: l };
    $('#line-types').hidden = true;
    this.replan();
  },

  // ---------- dragging the line being drawn (or changed) to another way, as on a route planner ----------
  // a built line under the pointer (with the select tool, the lines shown): dragging it starts changing it
  lineGrab(p = this.pickGround()) {
    if (this.tool !== 'select' || this.draft || !p || !Render.showLines) return null;
    const r = clamp(this.camDist() / 60, 15, 60);
    if (Net.stopNear(p.x, p.z, r)) return null;
    const l = this.lineAt(p, Math.max(Render.lineWidth * 1.5, r * 0.6));
    return l ? { line: l, p } : null;
  },
  // what's under the pointer that could be dragged: a via point of the draft, or its route (the way there, away from
  // its stops); null if nothing. p: the ground point (else picked)
  routeGrab(p = this.pickGround()) {
    const d = this.draft;
    if (this.tool !== 'line' || !d || !p || !d.plan || !d.plan.ok) return null;
    const r = clamp(this.camDist() / 60, 15, 60);
    const dv = d.refs.find((q) => q.via && Math.hypot(q.x - p.x, q.z - p.z) < Math.max(12, r * 0.5));
    if (dv) return { ref: dv, p };
    // (either way the line runs: the way back may be on other streets)
    let best = null;
    d.plan.dirs.forEach((dir, k) => { const near = polyNearest(dir.poly, p.x, p.z); if (!best || near.d < best.d) best = { ...near, dir: k }; });
    if (best.d > Math.max(10, r * 0.5, clamp(this.camDist() / 250, 2.5, 18) * 1.5)) return null;
    if (d.refs.some((q) => !q.via && Math.hypot(q.x - p.x, q.z - p.z) < Math.max(25, r * 0.7))) return null;
    return { s: best.s, dir: best.dir, p };
  },
  routeDragStart(g) {
    if (g.line) {
      // a built line: change it, and drag its route from where it was grabbed
      this.editLine(g.line);
      const g2 = this.routeGrab(g.p);
      if (!g2) { this.cancelDraft(); this.setTool('select'); this.grab = null; this.controls.enabled = true; return; }
      g2.fromLine = true; this.grab = g = g2;
    }
    const d = this.draft;
    g.before = d.refs.slice();
    if (!g.ref) {
      // a new via point, in among the stops and via points where it was grabbed along the way (on the way back,
      // they come in the other order)
      const ref = this.viaAt(g.p, Math.max(40, clamp(this.camDist() / 60, 15, 60) * 2), d.mode, !!d.planned, d.model);
      if (!ref) { this.grab = null; this.controls.enabled = true; return; }
      const poly = d.plan.dirs[g.dir].poly, order = g.dir ? d.refs.slice().reverse() : d.refs;
      let from = 0, slot = order.length;
      for (let i = 0; i < order.length; i++) {
        const at = polyNearest(poly, order[i].x, order[i].z, from).s;
        if (at > g.s) { slot = i; break; }
        from = at;
      }
      if (g.dir) slot = d.refs.length - slot;
      ref.only = g.dir;                                // (it steers only the way that was dragged)
      d.refs.splice(Math.max(1, Math.min(slot, d.refs.length - 1)), 0, ref);
      g.ref = ref;
    }
    g.on = true; g.last = 0; g.key = null;
    this.controls.enabled = false;
    this.clearHover();
  },
  // the via point follows the pointer onto the nearest street it can use; the line is planned again as it goes
  routeDrag() {
    const g = this.grab, d = this.draft, p = this.pickGround();
    if (!d || !p) return;
    // (snapping to the nearest street it can use, from a fair way off)
    const ref = this.viaAt(p, Math.max(40, clamp(this.camDist() / 60, 15, 60) * 2), d.mode, !!d.planned, d.model);
    if (!ref) { this.showTip(`<span class="dim">Drag onto a street ${d.mode === 'tram' ? 'with track' : 'this line can use'}.</span>`); return; }
    Object.assign(g.ref, { e: ref.e, s: ref.s, x: ref.x, z: ref.z });
    const key = ref.e.id + ':' + Math.round(ref.s / 5), now = performance.now();
    if (key === g.key) return;
    if (now - g.last < 120) { this.moved = true; return; }      // (again next frame)
    g.key = key; g.last = now;
    this.replan();
    this.showTip(d.plan && d.plan.ok ? `Via <b>${esc(ref.e.name || ROADS[ref.e.cls][0])}</b>` : `<span class="warn">${d.plan ? d.plan.msg : ''}</span>`);
  },
  routeDrop(g) {
    const d = this.draft;
    if (!d) return;
    this.replan();
    if (!d.plan || !d.plan.ok) {
      UI.toast(`${d.plan ? d.plan.msg : 'No way there.'} The line goes the way it went.`);
      d.refs = g.before; this.replan();
    } else if (g.fromLine) UI.toast(`Changing line <b>${esc(d.edit.name)}</b>: drag it more, <b>Enter</b> saves, <b>Esc</b> leaves it as it was.`);
    $('#tooltip').hidden = true;
  },

  // where in refs a new stop or via point fits best: where it adds the least to the way (as the crow flies);
  // a stop may also go on either end, a via point only between two stops
  bestSlot(refs, ref) {
    const D = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
    let best = refs.length, bc = Infinity;
    if (!ref.via) { bc = D(refs[refs.length - 1], ref); if (D(ref, refs[0]) < bc) { bc = D(ref, refs[0]); best = 0; } }
    for (let i = 1; i < refs.length; i++) {
      const c = D(refs[i - 1], ref) + D(ref, refs[i]) - D(refs[i - 1], refs[i]);
      if (c < bc) { bc = c; best = i; }
    }
    return best;
  },
  undoStop() {
    const d = this.draft;
    if (!d) return;
    d.refs.pop();
    if (!d.refs.length && !d.edit) { this.cancelDraft(); return; }
    this.replan();
  },
  cancelDraft() {
    this.draft = null;
    this.clearPreview();
    this.drawRoutePanel();
    this.showPicker();
    this.hint();
  },
  replan() {
    const d = this.draft;
    d.plan = d.refs.length >= 2 ? Net.planLine(d.mode, d.refs, d.model, { planned: !!d.planned, prefer: d.edit && d.edit.gauge }) : null;
    this.drawPreview();
    this.hint();
    this.drawRoutePanel();
  },
  clearPreview() { for (const c of [...this.preview.children]) { this.preview.remove(c); c.geometry && c.geometry.dispose(); } },
  drawPreview() {
    this.clearPreview();
    const d = this.draft;
    if (!d) return;
    const w = clamp(this.camDist() / 250, 2.5, 18);
    if (d.plan && d.plan.ok) {
      for (const [i, dir] of d.plan.dirs.entries()) {
        const pos = [], idx = [];
        Render.ribbon(dir.poly.pts, 0, w, 1.2, pos, idx);
        const m = Render.meshOf(pos, idx, new THREE.MeshBasicMaterial({ color: i ? 0x9fd8ff : 0xffffff, transparent: true, opacity: i ? 0.55 : 0.95, depthTest: false }));
        m.renderOrder = 8; this.preview.add(m);
      }
      // new track or wire in orange
      const need = [...d.plan.track, ...d.plan.wire];
      if (need.length) {
        const pos = [], idx = [];
        for (const e of need) Render.ribbon(Render.edgePts(e), 0, w * 1.8, 0.9, pos, idx);
        const m = Render.meshOf(pos, idx, new THREE.MeshBasicMaterial({ color: 0xffa31a, transparent: true, opacity: 0.5, depthTest: false }));
        m.renderOrder = 7; this.preview.add(m);
      }
    }
    d.refs.forEach((r, i) => {
      const y = r.e.poly.at(r.s).y;
      if (i === this.rpHot) {
        // (the point the mouse is on in the route points panel)
        const hot = new THREE.Mesh(new THREE.RingGeometry(w * 3, w * 4, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffd23f, depthTest: false, transparent: true }));
        hot.position.set(r.x, y + 1.6, r.z); hot.renderOrder = 10; this.preview.add(hot);
      }
      if (r.via) {
        // coloured as the way it steers: the way out white, the way back blue, both: white ringed blue
        const dot = new THREE.Mesh(new THREE.CircleGeometry(w * 1.3, 16).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: r.only === 1 ? 0x9fd8ff : 0xffffff, depthTest: false, transparent: true }));
        dot.position.set(r.x, y + 1.5, r.z); dot.renderOrder = 9; this.preview.add(dot);
        if (r.only === undefined) {
          const ring = new THREE.Mesh(new THREE.RingGeometry(w * 1.3, w * 1.9, 20).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x5ab8ff, depthTest: false, transparent: true }));
          ring.position.set(r.x, y + 1.5, r.z); ring.renderOrder = 9; this.preview.add(ring);
        }
        return;
      }
      const ring = new THREE.Mesh(new THREE.RingGeometry(w * 1.6, w * 2.6, 24).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ color: i === 0 ? 0x3dff9a : r.id ? 0xffffff : 0xffc94d, depthTest: false, transparent: true }));
      ring.position.set(r.x, y + 1.5, r.z); ring.renderOrder = 9; this.preview.add(ring);
    });
  },
  // the dashed preview of the next leg, from the last stop to the hovered one
  previewNext() {
    const d = this.draft, h = this.hover;
    if (!d || !d.refs.length || !h || h.kind === 'dvia' || (d.edit && d.refs.length >= 2)) return;
    const ref = h.kind === 'stop' ? h.st : h.kind === 'via' ? h.ref : h.spot, last = d.refs[d.refs.length - 1];
    if (d.refs.includes(ref) || (ref.id && d.refs.some((q) => q.id === ref.id))) return;
    if (ref === last) return;
    // (a tram goes on from the last stop the way the line came into it)
    const sp = d.mode === 'tram' && !last.via && d.plan && d.plan.ok ? d.plan.dirs[0].spans : null, arr = sp && sp.length ? sp[sp.length - 1].fwd : undefined;
    const gauge = d.plan && d.plan.ok ? d.plan.gauge : undefined, has = Net.hasFor(d.mode, { planned: !!d.planned, gauges: gauge ? [gauge] : VEHICLES[d.model].gauge });
    const r = (arr !== undefined && City.route(d.mode, last, ref, has, arr)) || City.route(d.mode, last, ref, has);
    if (!r) { this.showTip(`<span class="warn">No way for a ${MODES[d.mode].name.toLowerCase()} from ${esc(last.name)} to here.</span>`); return; }
    let pts = [];
    if (d.mode === 'tram') pts = Net.buildDir(r, [], [], 'tram', gauge).poly.pts;     // on the rails, as the line will run
    else for (const p of r) for (const q of City.piecePoints(p.e, p.s0, p.s1)) pts.push(q);
    const pos = [], idx = [], w = clamp(this.camDist() / 300, 2, 14);
    Render.ribbon(pts, 0, w, 1.3, pos, idx);
    this.hoverMesh = Render.meshOf(pos, idx, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, depthTest: false }));
    this.hoverMesh.renderOrder = 8; this.scene.add(this.hoverMesh);
  },

  draftCost() {
    const d = this.draft, T = VEHICLES[d.model];
    if (!d.plan || !d.plan.ok) return null;
    const n = d.edit ? 0 : this.suggestCount(d.plan, d.model);
    return { n, vehicles: n * T.cost, build: d.plan.cost, total: n * T.cost + d.plan.cost };
  },
  // enough vehicles for one about every 10 minutes
  suggestCount(plan, model) {
    const T = VEHICLES[model], cycle = plan.len / (Math.min(T.vmax / 3.6, 12) * 0.55) + 2 * LAYOVER;
    return clamp(Math.round(cycle / 600), 1, 12);
  },

  finishLine() {
    const d = this.draft;
    if (!d) return;
    if (d.refs.filter((r) => !r.via).length < 2) { UI.toast('A line needs at least two stops.'); return; }
    if (!d.plan || !d.plan.ok) { UI.toast(d.plan ? d.plan.msg : 'This line can\'t be routed.'); return; }
    // (no via points before the first stop or after the last)
    while (d.refs[0].via) d.refs.shift();
    while (d.refs[d.refs.length - 1].via) d.refs.pop();
    const c = this.draftCost();
    if (d.planned && !d.edit) {
      Plans.add({ kind: 'line', mode: d.mode, model: d.model, n: c.n, refs: d.refs.map((r) => (r.id ? { id: r.id, x: r.x, z: r.z, name: r.name } : { e: r.e, s: r.s, x: r.x, z: r.z, name: r.name, via: r.via || undefined, only: r.only })) });
      UI.toast(`Planned a ${MODES[d.mode].name.toLowerCase()} line with ${d.refs.filter((r) => !r.via).length} stops. Build it from 📐 Plans.`);
      this.cancelDraft();
      return;
    }
    if (Game.money < c.total) { UI.toast(`Not enough money: this needs ${money(c.total)}.`); return; }
    if (d.edit) {
      const line = d.edit;
      const stops = d.refs.filter((r) => !r.via).map((r) => r.id ? r : Net.addStop(r));
      if (line.mode === 'tram') for (const s of stops) s.platform = true;
      Net.addTrack(d.plan.track, d.plan.gauge);
      Net.addWire(d.plan.wire);
      line.stops = stops.map((s) => s.id);
      line.via = Net.viaOf(d.refs);
      this.rerouted(line);
      Game.spend(c.build, 'built');
      Net.changed();
      UI.toast(`Line ${esc(line.name)} now runs ${esc(stops[0].name)} – ${esc(stops[stops.length - 1].name)}.`);
      this.cancelDraft();
      this.setTool('select'); this.openLine(line);
      return;
    }
    const line = Net.addLine(d.plan, d.refs, d.model, c.n);
    Game.spend(c.build, 'built'); Game.spend(c.vehicles, 'bought');
    UI.toast(`Line <b>${esc(line.name)}</b> opened with ${c.n} vehicle${c.n > 1 ? 's' : ''}. Adjust how many in its panel.`);
    this.cancelDraft();
    this.setTool('select');
    this.openLine(line);
  },

  hint() {
    const bar = $('#hintbar'), el = $('#hint');
    let h = null;
    const d = this.draft;
    $('#finish-line').hidden = $('#cancel-draft').hidden = !d && !this.tdraft;
    $('#pick-vehicle').hidden = !(this.tool === 'line' && !d && this.pickerShut && this.phone());
    for (const b of document.querySelectorAll('.pick-gauge')) { b.hidden = this.tool !== 'track' || !!this.tdraft; b.classList.toggle('active', +b.dataset.gauge === this.gauge); b.setAttribute('aria-pressed', +b.dataset.gauge === this.gauge); }
    $('#undo-step').hidden = !(d && !d.edit && d.refs.length) && !(this.tdraft && this.tdraft.pts && this.tdraft.pts.length);
    $('#finish-line').textContent = this.tdraft ? (this.planMode ? `Plan ${this.tdraft.kind} ⏎` : this.tdraft.kind === 'wire' ? 'String wire ⏎' : 'Lay track ⏎') : d && d.edit ? 'Save line ⏎' : d && d.planned ? 'Plan line ⏎' : 'Finish line ⏎';
    if (this.tool === 'track' || this.tool === 'wire') h = this.trackHint();
    else if (this.tool === 'line') {
      const T = VEHICLES[this.model];
      if (!d) h = `${MODES[T.mode].icon} <b>${T.name}</b>: click a street or an existing stop to start the line. Stops go in the order you click them.${misfit(T) ? `<br><span class="warn">⚠ ${misfit(T)}</span>` : ''}`;
      else {
        const c = this.draftCost(), p = d.plan;
        const ns = d.refs.filter((r) => !r.via).length, nv = d.refs.length - ns;
        h = `${MODES[d.mode].icon} ${d.edit ? `Changing line ${esc(d.edit.name)}` : `New ${MODES[d.mode].name.toLowerCase()} line`} · ${ns} stop${ns > 1 ? 's' : ''}${nv ? ` · ${nv} via point${nv > 1 ? 's' : ''}` : ''}`;
        if (p && !p.ok) h += ` · <span class="bad">${p.msg}</span>`;
        else if (p) {
          h += ` · ${(p.dirs[0].len / 1000).toFixed(1)} km each way`;
          const parts = [];
          if (p.newStops) parts.push(`${p.newStops} new stop${p.newStops > 1 ? 's' : ''}`);
          if (p.platforms) parts.push(`${p.platforms} platform${p.platforms > 1 ? 's' : ''}`);
          if (p.trackLen) parts.push(`<span class="warn">${(p.trackLen / 1000).toFixed(2)} km of new track</span>`);
          if (p.wireLen) parts.push(`<span class="warn">${(p.wireLen / 1000).toFixed(2)} km of overhead wire and supports (${money(p.wireLen * WIRE_COST + p.poleCost)})</span>`);
          if (c.n) parts.push(`${c.n} vehicles`);
          if (p.spins.length) parts.push(`<span class="warn">⚠ has to turn round on the spot at ${esc(p.spins[0].name || 'a new stop')}${p.spins.length > 1 ? ` and ${p.spins.length - 1} more` : ''}</span>`);
          const what = parts.length ? ` · ${parts.join(', ')}` : '';
          h += d.planned ? `${what} · <b class="plan">📐 plan: free</b> (${money(c.total)} to build now)` : `${what} · <b class="${Game.money >= c.total ? 'good' : 'bad'}">${money(c.total)}</b>`;
        }
        h += d.edit
          ? '<br><span class="dim">Click a street or stop to add it where it fits · click a stop of the line to take it off · <b>drag the line</b> (or Shift+click a street) to send it another way · Enter saves · Esc cancels</span>'
          : '<br><span class="dim">Click to add stops · click one again to take it off · <b>drag the line</b> (or Shift+click a street) to send it another way · right-click or Backspace removes the last · Enter finishes · Esc cancels</span>';
      }
    } else if (this.tool === 'stop' && this.moving) h = `Moving <b>${esc(this.moving.name)}</b>: click a street to put it there (${money(MOVE_COST)}); its lines are rerouted. Esc leaves it where it is.`;
    else if (this.tool === 'stop') h = `Click a street to build a stop (${money(STOP_COST)}). Lines through it are drawn with the Line tool; or just click streets with the Line tool and stops come with it.`;
    else if (this.tool === 'lane') h = `Click a street to paint a priority lane both ways (${money(LANE_COST)}/m): buses, trolleybuses and trams skip the rush-hour jams there. Click again to remove.`;
    else if (this.tool === 'remove') h = 'Click a stop (no line may use it), a line, or a street\'s track, overhead wire or priority lane to remove it.';
    else if (this.tool === 'poles') h = this.pe ? `⊥ Editing supports · click the wire to add one · drag to move · + / − height · Del removes · [ ] next · <b>Enter</b> Done (${money(Math.max(0, this.poleChangeCost()))}) · <b>Esc</b> Cancel`
      : 'Click a street with overhead wire to edit its supports: where they stand, how high the wire hangs, and how they hold it up.';
    bar.hidden = !h;
    if (h) el.innerHTML = this.touchText(h);
    if (this.touch) $('#finish-line').textContent = $('#finish-line').textContent.replace(' ⏎', '');
    this.placeToasts();
  },

  // ---------- line panel ----------
  openLine(l) {
    this.closePanels();
    this.panelLine = l;
    $('#line-panel').hidden = false;
    $('#lp-name').value = l.name;
    const sel = $('#lp-model');
    sel.innerHTML = Object.entries(VEHICLES).filter(([, T]) => T.mode === l.mode).map(([k, T]) => `<option value="${k}">${T.gauge && !T.gauge.includes(l.gauge) ? '⚠ ' : ''}${T.name} · ${T.cap} people · ${money(T.cost)}</option>`).join('');
    sel.value = l.model;
    $('#lp-off').value = Math.round(l.offpeak * 100);
    $('#lp-colors').innerHTML = LINE_COLORS.map((c) => `<button class="swatch" data-c="${c}" style="background:${c}"></button>`).join('');
    for (const b of document.querySelectorAll('#lp-colors .swatch')) b.onclick = () => { l.color = b.dataset.c; Render.recolor(l); Render.linesV = -1; this.refreshLinePanel(); };
    Render.highlight(l);
    this.refreshLinePanel();
  },
  refreshLinePanel() {
    const l = this.panelLine;
    if (!l) return;
    if (!Net.lines.includes(l)) { this.closePanels(); return; }
    const T = VEHICLES[l.model], S = l.stats, r = UI.row;
    $('#lp-badge').textContent = l.name; $('#lp-badge').style.background = l.color;
    $('#lp-type').innerHTML = `${MODES[l.mode].icon} ${MODES[l.mode].name} line${l.gauge ? ` · ${l.gauge} mm track` : ''}` + (l.down ? `<br><span class="neg">Stopped: ${esc(l.down)}.</span>` : '') +
      (l.spins && l.spins.length ? `<br><span class="small neg">⚠ Has to turn round on the spot at ${l.spins.slice(0, 3).map(esc).join(', ')}${l.spins.length > 3 ? ` and ${l.spins.length - 3} more` : ''}: no other way out of there.</span>` : '');
    $('#lp-poles').hidden = l.mode === 'bus';
    const a = Net.stops.get(l.stops[0]).name, b = Net.stops.get(l.stops[l.stops.length - 1]).name;
    $('#lp-route').innerHTML = `<b>${esc(a)}</b> ⇄ <b>${esc(b)}</b> · ${l.stops.length} stops · ${(l.dirs[0].len / 1000).toFixed(1)} km`;
    const head = (n) => n ? `every ${mins(l.cycle / n)}` : '—';
    const load = S.loadN ? S.loadSum / S.loadN : 0;
    const now = l.vehicles.reduce((s, v) => s + v.load, 0), running = Line.active(l);
    const profit = S.revenue - S.cost;
    $('#lp-stats').innerHTML =
      r('Round trip', mins(l.cycle)) +
      r('Rush hour', `${l.n} vehicle${l.n > 1 ? 's' : ''}, ${head(l.n)}`) +
      r('Rest of the day', `${Line.target(l, 12 * 3600)}, ${head(Line.target(l, 12 * 3600))}`) +
      r('Running now', `${running} · ${now} on board`) +
      r('Passengers today', fmt(S.riders)) +
      `<div class="row"><span>Average load</span><b>${Math.round(load * 100)}%</b></div><div class="bar"><i class="${load > 0.85 ? 'bad' : load > 0.6 ? 'warn' : ''}" style="width:${Math.min(100, load * 100)}%"></i></div>` +
      (S.full ? `<p class="small neg">Full ${S.full} time${S.full > 1 ? 's' : ''} today: people were left at stops.</p>` : '') +
      r('Income today', money(S.revenue)) + r('Costs today', money(-S.cost)) +
      r('Profit today', `<span class="${profit >= 0 ? 'pos' : 'neg'}">${money(profit)}</span>`);
    $('#lp-n').textContent = l.n;
    $('#lp-n-cost').textContent = `+${money(T.cost)} / −${money(T.cost * SELL_BACK)}`;
    $('#lp-off-v').textContent = `${Math.round(l.offpeak * 100)}% · ${Line.target(l, 12 * 3600)} vehicles`;
    for (const b of document.querySelectorAll('#lp-colors .swatch')) b.classList.toggle('on', b.dataset.c === l.color);
  },
  bindLinePanel() {
    $('#lp-close').onclick = () => this.closePanels();
    $('#lp-name').onchange = () => { const l = this.panelLine; const v = $('#lp-name').value.trim(); if (l && v) { l.name = v; this.refreshLinePanel(); this.refreshLinesPanel(); } };
    $('#lp-plus').onclick = () => {
      const l = this.panelLine, T = VEHICLES[l.model];
      if (Game.money < T.cost) { UI.toast(`Not enough money: a ${T.name} costs ${money(T.cost)}.`); return; }
      Line.setCount(l, l.n + 1); Game.spend(T.cost, 'bought'); Net.changed(); this.refreshLinePanel();
    };
    $('#lp-minus').onclick = () => {
      const l = this.panelLine, T = VEHICLES[l.model];
      if (l.n <= 1) { UI.toast('A line needs at least one vehicle. Remove the line to close it.'); return; }
      Line.setCount(l, l.n - 1); Game.spend(-T.cost * SELL_BACK, 'sold'); Net.changed(); this.refreshLinePanel();
    };
    $('#lp-off').oninput = () => { const l = this.panelLine; l.offpeak = $('#lp-off').value / 100; Net.changed(); this.refreshLinePanel(); };
    $('#lp-model').onchange = () => {
      const l = this.panelLine, k = $('#lp-model').value, T0 = VEHICLES[l.model], T = VEHICLES[k];
      // (a tram of another gauge needs track of its own all the way, and maybe wire along it)
      const plan = Net.planLine(l.mode, Net.lineRefs(l), k, { prefer: l.gauge });
      if (!plan.ok) { UI.toast(`A ${T.name} can't run line ${esc(l.name)}: ${plan.msg}`); $('#lp-model').value = l.model; return; }
      const cost = l.n * T.cost - l.n * T0.cost * SELL_BACK + plan.cost;
      UI.ask(`Switch line ${esc(l.name)} to ${T.name}?`, `<p>Sell ${l.n} × ${T0.name} for ${money(l.n * T0.cost * SELL_BACK)} and buy ${l.n} × ${T.name} for ${money(l.n * T.cost)}${plan.cost ? `, and string overhead wire for ${money(plan.cost)}` : ''}: <b>${money(cost)}</b> in all.</p>`, 'Switch', () => {
        if (Game.money < cost) { UI.toast(`Not enough money: ${money(cost)} needed.`); $('#lp-model').value = l.model; return; }
        const n = l.n;
        Line.setCount(l, 0); l.model = k; Net.addWire(plan.wire); Line.route(l); Line.setCount(l, n);
        Game.spend(plan.cost, 'built'); Game.spend(n * T.cost, 'bought'); Game.spend(-n * T0.cost * SELL_BACK, 'sold');
        Net.changed(); this.refreshLinePanel();
      });
      setTimeout(() => { if (!$('#confirm').hidden) return; $('#lp-model').value = l.model; }, 0);
      $('#lp-model').value = l.model;
    };
    $('#lp-edit').onclick = () => {
      this.editLine(this.panelLine);
      UI.toast('Changing the line: click streets or stops to add them where they fit, click a stop of the line to take it off, <b>Shift+click</b> a street to route the line along it. Enter saves.');
    };
    $('#lp-remove').onclick = () => {
      const l = this.panelLine, back = l.vehicles.length * VEHICLES[l.model].cost * SELL_BACK;
      UI.ask(`Remove line ${esc(l.name)}?`, `<p>Its vehicles are sold for ${money(back)}. Stops, track and wires stay.</p>`, 'Remove line', () => { this.closePanels(); Net.removeLine(l); }, true);
    };
  },

  // ---------- stop panel ----------
  openStop(st) {
    this.closePanels();
    this.panelStop = st;
    $('#stop-panel').hidden = false;
    $('#sp-name').value = st.name;
    this.refreshStopPanel();
  },
  refreshStopPanel() {
    const st = this.panelStop;
    if (!st) return;
    if (!Net.stops.has(st.id)) { this.closePanels(); return; }
    const ls = Net.linesAt(st), r = UI.row;
    let html = ls.length ? ls.map((l) => {
      const w = (st.q.get(l.id * 2) || []).length + (st.q.get(l.id * 2 + 1) || []).length;
      return r(`<span class="badge" style="background:${l.color};min-width:26px;height:20px;font-size:12px">${esc(l.name)}</span> ${MODES[l.mode].icon} every ${mins(Line.headway(l, Math.max(1, Line.target(l))))}`, `${w} waiting`);
    }).join('') : '<p class="small dim">No line stops here. Draw one through it with the Line tool.</p>';
    html += r('Got on today', fmt(st.board)) + r('Got off today', fmt(st.alight)) + r('Average wait', st.waitN ? mins(st.waitSum / st.waitN) : '—');
    if (st.platform) html += '<p class="small dim">Has a tram platform.</p>';
    $('#sp-info').innerHTML = html;
    $('#sp-remove').textContent = ls.length ? 'In use: take it out of its lines to remove it' : `Remove stop (${money(STOP_COST * 0.5)} back)`;
    $('#sp-remove').disabled = !!ls.length;
  },
  bindStopPanel() {
    $('#sp-close').onclick = () => this.closePanels();
    $('#sp-move').onclick = () => {
      const st = this.panelStop;
      this.setTool('stop'); this.moving = st;
      UI.toast(`Click a street to move <b>${esc(st.name)}</b> there.`);
      this.hint();
    };
    $('#sp-name').onchange = () => { const st = this.panelStop, v = $('#sp-name').value.trim(); if (st && v) { st.name = v; const lb = this.stopLabels.get(st); if (lb) lb.set(''); } };
    $('#sp-remove').onclick = () => {
      const st = this.panelStop;
      if (!st || Net.linesAt(st).length) return;
      for (const q of st.q.values()) for (const r of q) Game.finish(r, 0, true);
      Net.removeStop(st); Game.spend(-STOP_COST * 0.5, 'sold'); this.closePanels();
    };
  },

  // ---------- lines list, fare ----------
  toggleLinesPanel(on = $('#lines-panel').hidden) {
    $('#lines-panel').hidden = !on; $('#lines-btn').classList.toggle('active', on);
    if (on) this.refreshLinesPanel();
  },
  refreshLinesPanel() {
    if ($('#lines-panel').hidden) return;
    const body = $('#lsp-body');
    if (!Net.lines.length) { body.innerHTML = `<p class="small dim">No lines yet. Pick the Line tool${this.touch ? '' : ' (3)'} and ${this.touch ? 'tap' : 'click'} stops along the streets.</p>`; return; }
    body.innerHTML = Net.lines.map((l, i) => {
      const p = l.stats.revenue - l.stats.cost, load = l.stats.loadN ? l.stats.loadSum / l.stats.loadN : 0;
      return `<div class="line-row" data-i="${i}"><span class="badge" style="background:${l.color}">${esc(l.name)}</span>
        <span>${MODES[l.mode].icon} ${esc(Net.stops.get(l.stops[0]).name)} – ${esc(Net.stops.get(l.stops[l.stops.length - 1]).name)}</span>
        <span class="money ${p >= 0 ? 'pos' : 'neg'}">${money(p)}</span>
        <span class="meta">${l.n} × ${VEHICLES[l.model].name} · every ${mins(Line.headway(l, Math.max(1, Line.target(l))))} · ${fmt(l.stats.riders)} passengers · load ${Math.round(load * 100)}%</span></div>`;
    }).join('') + `<p class="small dim">Profit is today's: tickets and the city's payment minus drivers and energy (upkeep is charged at night).</p>`;
    for (const r of body.querySelectorAll('.line-row')) r.onclick = () => {
      const l = Net.lines[+r.dataset.i];
      this.openLine(l);
      const st = Net.stops.get(l.stops[Math.floor(l.stops.length / 2)]);
      this.flyTo({ x: st.x, y: st.y, z: st.z }, Math.max(900, l.dirs[0].len * 0.8));
    };
  },
  bindFare() {
    const set = () => { $('#fare-val').textContent = `€${Game.fare.toFixed(2)}`; $('#fare-v').textContent = `€${Game.fare.toFixed(2)}`; };
    $('#fare').value = Game.fare;
    $('#fare').oninput = () => { Game.fare = +$('#fare').value; set(); };
    $('#fare-btn').onclick = () => { const on = $('#fare-panel').hidden; $('#fare-panel').hidden = !on; $('#fare-btn').classList.toggle('active', on); };
    $('#fp-close').onclick = () => { $('#fare-panel').hidden = true; $('#fare-btn').classList.remove('active'); };
    set();
  },

  closePanels() {
    $('#line-panel').hidden = true; $('#stop-panel').hidden = true;
    this.panelLine = null; this.panelStop = null;
    if (Render.lineGroup) Render.highlight(null);
  },

  // ---------- camera ----------
  camDist() { return this.camera.position.distanceTo(this.controls.target); },
  flyTo(target, dist) {
    const c = this.camera, t = this.controls.target;
    const off = c.position.clone().sub(t).normalize();
    this.fly = { t0: performance.now(), dur: 700, fromT: t.clone(), toT: new THREE.Vector3(target.x, target.y, target.z),
                 fromP: c.position.clone(), toP: new THREE.Vector3(target.x, target.y, target.z).add(off.multiplyScalar(dist)) };
  },
  updateCamera(dt) {
    const c = this.camera, t = this.controls.target;
    if (this.fly) {
      const f = this.fly, u = Math.min(1, (performance.now() - f.t0) / f.dur), e = u * u * (3 - 2 * u);
      t.lerpVectors(f.fromT, f.toT, e); c.position.lerpVectors(f.fromP, f.toP, e);
      if (u >= 1) this.fly = null;
    }
    this.stepZoom(dt);
    const k = this.keys, dist = this.camDist();
    let fx = 0, fz = 0, rot = 0;
    if (k.has('w') || k.has('arrowup')) fz += 1;
    if (k.has('s') || k.has('arrowdown')) fz -= 1;
    if (k.has('a') || k.has('arrowleft')) fx -= 1;
    if (k.has('d') || k.has('arrowright')) fx += 1;
    if (k.has('q')) rot += 1;
    if (k.has('e')) rot -= 1;
    if (fx || fz) {
      const fwd = t.clone().sub(c.position); fwd.y = 0; fwd.normalize();
      const right = new THREE.Vector3(-fwd.z, 0, fwd.x), sp = dist * 0.9 * dt;
      const mv = fwd.multiplyScalar(fz * sp).add(right.multiplyScalar(fx * sp));
      t.add(mv); c.position.add(mv);
    }
    if (rot) { const off = c.position.clone().sub(t).applyAxisAngle(new THREE.Vector3(0, 1, 0), rot * 1.4 * dt); c.position.copy(t).add(off); }
    const cx = clamp(t.x, 0, Terrain.W), cz = clamp(t.z, 0, Terrain.D);
    if (cx !== t.x || cz !== t.z) { c.position.x += cx - t.x; c.position.z += cz - t.z; t.x = cx; t.z = cz; }
    // the view's centre settles onto the ground under it: gently, and not while the map is held (that would slide it
    // out from under the pointer), from the ground round about rather than the one spot (no bobbing over every bump)
    if (!this.fly && !(this.cam && this.cam.busy) && !this.zoomQ) {
      const r = Math.min(dist * 0.08, 120);
      const g = (Terrain.height(t.x, t.z) * 2 + Terrain.height(t.x + r, t.z) + Terrain.height(t.x - r, t.z) + Terrain.height(t.x, t.z + r) + Terrain.height(t.x, t.z - r)) / 6;
      const dy = (g - t.y) * Math.min(1, dt * 3); t.y += dy; c.position.y += dy;
    }
    const floor = Terrain.inside(c.position.x, c.position.z) ? Terrain.height(c.position.x, c.position.z) + 8 : -Infinity;
    if (c.position.y < floor) c.position.y = floor;
    const near = clamp(dist / 500, 0.5, 15);
    if (Math.abs(near - c.near) / c.near > 0.2) { c.near = near; c.updateProjectionMatrix(); }
  },

  // ---------- the frame ----------
  loop() {
    const now = performance.now(), dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const t0 = Game.time;
    if ($('#confirm').hidden) Game.update(dt, SPEEDS[this.speed]);
    Render.rebuild();
    Render.drawLines(clamp(this.camDist() / 320, 2.2, 22));
    Render.updateVehicles();
    Trains.draw();
    Render.updatePeople(dt);
    Myslava.update(dt, this.camera);
    this.drawDemand();
    this.updateDetail();
    Lod.update(this.camera);
    this.drawPlans();
    this.lighting(dt);
    Water.update(dt, this);
    this.updateCamera(dt);
    this.controls.update();
    if (this.moved || this.tool !== 'select' || this.draft) { this.moved = false; this.updateHover(); }
    Traffic.update(Game.time - t0, this.camera, this.controls.target, this.camDist());
    // (the city isn't drawn while the network map covers it)
    // (nor while the garage does: it draws itself)
    if (Garage.open) { /* (the garage's own loop draws it) */ } else if (NetMap.open) NetMap.frame(); else this.renderer.render(this.scene, this.camera);
    if ((this.hudTimer -= dt) <= 0) {
      this.hudTimer = 0.25; this.updateHud();
      for (const [k, it] of this.stationLabels) it.set(Trains.label(k, Game.time));
    }
    Labels.update(this.camera, innerWidth, innerHeight);
    if (Game.dayOver && !this.summaryShown && !Game.over) {
      this.summaryShown = true;
      Save.record(Game.map.key, Game.day);
      $('#sum-title').textContent = `Day ${Game.day} in ${Game.map.name}`;
      $('#sum-body').innerHTML = UI.daySummary(Game.lastStats);
      $('#summary').hidden = false;
      Save.write();
    }
    if (Game.over && !this.overShown) {
      this.overShown = true;
      $('#over-reason').textContent = Game.over;
      $('#over-body').innerHTML = `<p>You lasted ${Game.day} day${Game.day > 1 ? 's' : ''}.</p>`;
      Save.record(Game.map.key, Game.day);
      $('#gameover').hidden = false; $('#summary').hidden = true;
    }
    requestAnimationFrame(() => this.loop());
  },

  // the detail patch: centred on a 400 m grid near what the camera looks at, shown when close enough to matter
  updateDetail() {
    const D = this.detail, t = this.controls.target, near = this.camDist() < 2600;
    if (near !== D.on) { D.on = near; Terrain.setDetail(D.tex, D.x0, D.z0, D.size, near && D.x0 !== null); }
    if (!near) return;
    const G = 400, x0 = Math.round(t.x / G) * G - D.size / 2, z0 = Math.round(t.z / G) * G - D.size / 2;
    if (x0 === D.x0 && z0 === D.z0) return;
    D.x0 = x0; D.z0 = z0;
    City.groundDetail(D.cv, x0, z0, D.size);
    D.tex.needsUpdate = true;
    Terrain.setDetail(D.tex, x0, z0, D.size, true);
  },

  // sun, sky and street lights follow the clock and the weather
  lighting(dt) {
    const h = Game.time / 3600, W = WEATHER[Game.weather.kind];
    const day = clamp(Math.min((h - 4.5) / 1.5, (21.5 - h) / 1.5), 0, 1);       // dawn and dusk ramps
    const f = clamp((h - 6) / 14, 0, 1), ang = Math.PI * (0.12 + 0.76 * f);
    this.sun.position.set(Terrain.W / 2 + Math.cos(ang) * 8000, Math.sin(ang) * 6000 + 800, Terrain.D / 2 + 4000);
    this.sun.target.position.set(Terrain.W / 2, 0, Terrain.D / 2);
    const dim = W === WEATHER.sun ? 1 : W === WEATHER.cloud ? 0.75 : 0.6;
    // soft enough that light walls and pale ground don't wash out at noon, bright enough at dawn and dusk
    this.sun.intensity = (0.22 + 0.48 * day) * dim;
    this.hemi.intensity = 0.42 + 0.26 * day;
    const sky = new THREE.Color(W.sky).lerp(new THREE.Color(0x1c2438), 1 - day);
    this.scene.background.copy(sky); this.scene.fog.color.copy(sky);
    this.scene.fog.far = W.fog + 9000; this.scene.fog.near = W.fog * 0.6;
    const wet = W === WEATHER.rain || W === WEATHER.snow;
    this.precip.visible = wet;
    if (wet) {
      const c = this.camera.position, P = this.precip.geometry.attributes.position, a = P.array, snow = W === WEATHER.snow;
      const fall = (snow ? 5 : 40) * dt;
      this.precip.position.copy(c);
      this.precip.material.size = snow ? 1.8 : 0.9;
      for (let i = 0; i < a.length; i += 3) { a[i + 1] -= fall * (0.7 + ((i * 7) % 10) / 20); if (a[i + 1] < -200) a[i + 1] += 400; }
      P.needsUpdate = true;
    }
  },

  updateHud() {
    $('#money').textContent = Game.level.unlimited ? '∞' : money(Game.money);
    $('#money').classList.toggle('neg', Game.money < 0);
    $('#clock').textContent = `Day ${Game.day} · ${hhmm(Game.time)}${Game.isPeak() ? ' · rush hour' : ''}`;
    $('#riders').textContent = fmt(Game.stats.riders);
    $('#waiting').textContent = `${fmt(Game.totalWaiting())} · ${fmt(Game.onBoard())}`;
    $('#share').textContent = Game.stats.trips ? `${(100 * Game.stats.pt / Game.stats.trips).toFixed(1)}%` : '—';
    const a = Game.avgHappy();
    $('#happy').textContent = a === null || a === undefined ? '—' : `${a > 70 ? '😀' : a > 45 ? '🙂' : '😟'} ${Math.round(a)}%`;
    $('#rep').textContent = `${Math.round(Game.rep)}%`;
    $('#rep').classList.toggle('neg', Game.rep < MIN_REP + 10);
    const W = WEATHER[Game.weather.kind], cg = Game.congestion();
    $('#weather').textContent = `${W.icon} ${W.name} · ${cg > 0.45 ? '🚗 jams' : cg > 0.25 ? '🚗 busy' : '🚗 light'}`;
    $('#weather-stat').title = `${W.name}${W.walk > 1.2 ? ': people would rather not walk far, more take the bus' : ''}. Tomorrow: ${WEATHER[Game.weather.tomorrow].name.toLowerCase()}.`;
    const danger = UI.dangers()[0];
    $('#danger').hidden = !danger || Game.dayOver;
    if (danger) $('#danger').textContent = danger;
    this.refreshLinePanel();
    this.refreshStopPanel();
    if ((this.lpTick = (this.lpTick || 0) + 1) % 4 === 0) this.refreshLinesPanel();
    this.updateStopLabels();
    const dist = this.camDist();
    for (const it of this.placeLabels) it.show(it.kind === 'suburb' || it.kind === 'quarter' ? dist > 700 : dist < 1600);
  },

  updateStopLabels() {
    const dist = this.camDist();
    for (const [st, lb] of this.stopLabels) if (!Net.stops.has(st.id)) { lb.remove(); this.stopLabels.delete(st); }
    for (const st of Net.stops.values()) {
      let lb = this.stopLabels.get(st);
      if (!lb) { lb = Labels.add('', 'stop', { x: st.x, y: st.y + 7, z: st.z }); this.stopLabels.set(st, lb); }
      const w = Game.waitingAt(st);
      let longest = 0;
      for (const q of st.q.values()) for (const r of q) longest = Math.max(longest, Game.time - r.tArr);
      lb.show(dist < 1400 || (w > 0 && dist < 5000));
      lb.set(`${dist < 1400 ? esc(st.name) : ''}${w ? `${dist < 1400 ? ' · ' : ''}${w}${longest > 600 ? ` · ${Math.round(longest / 60)} min` : ''}` : ''}` || '🚏');
      lb.el.classList.toggle('busy', w >= 40 && longest <= 900);
      lb.el.classList.toggle('long', longest > 900);
    }
  },
};

addEventListener('DOMContentLoaded', () => {
  App.init();
  Garage.init();
  const again = new URLSearchParams(location.search).get('new');
  if (again && window.CITIES[again]) { history.replaceState(null, '', location.pathname); App.start(again, null); }
});
