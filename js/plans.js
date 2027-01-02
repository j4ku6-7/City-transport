'use strict';
// The 🛤 Track tool, and planning: with 📐 Plan only switched on, new track, priority lanes, stops and lines
// become blueprints. Plans are free, drawn as blue ghosts, and nobody rides them; the 📐 Plans panel lists them
// with what they would cost now and builds them one at a time or all at once.

const Plans = {
  list: [], next: 1, version: 0,
  reset() { this.list = []; this.next = 1; this.touch(); },
  touch() { this.version++; this._track = null; this._lane = null; this._wire = null; },
  // is this street's track (or lane) planned?
  trackPlanned(e, gauges = ALL_GAUGES) {
    if (!this._track) { this._track = new Map(); for (const p of this.list) if (p.kind === 'track') for (const id of p.edges) this._track.set(id, (this._track.get(id) || 0) | gaugeBit(p.gauge)); }
    return ((this._track.get(e.id) || 0) & gauges) !== 0;
  },
  wirePlanned(e) {
    if (!this._wire) { this._wire = new Set(); for (const p of this.list) if (p.kind === 'wire') for (const id of p.edges) this._wire.add(id); }
    return this._wire.has(e.id);
  },
  lanePlan(e) { return this.list.find((p) => p.kind === 'lane' && p.edges.includes(e.id)) || null; },
  add(p) { p.id = this.next++; this.list.push(p); this.touch(); return p; },
  remove(p) { this.list = this.list.filter((q) => q !== p); this.touch(); },

  // a line's stops as Net.planLine wants them: built stops, or new spots (a stop built here since counts)
  lineRefs(p) {
    return p.refs.map((r) => {
      if (r.via) return { via: true, e: r.e, s: r.s, x: r.x, z: r.z, name: 'via', only: r.only };
      if (r.id) return Net.stops.get(r.id) || null;
      const st = Net.stopNear(r.x, r.z, 6);
      return st || { e: r.e, s: r.s, x: r.x, z: r.z, name: r.name };
    });
  },
  // what a plan would cost to build now, and whether it can be: { cost, ok, why }
  price(p) {
    if (p.kind === 'track') {
      const es = p.edges.map((id) => City.edges[id]);
      return { cost: Net.trackCost(es, p.gauge), ok: true };
    }
    if (p.kind === 'wire') return { cost: Net.wireCost(p.edges.map((id) => City.edges[id])), ok: true };
    if (p.kind === 'lane') {
      let c = 0; for (const id of p.edges) if (!Net.lane.has(id)) c += City.edges[id].len * LANE_COST;
      return { cost: c, ok: true };
    }
    if (p.kind === 'stop') {
      const near = Net.stopNear(p.x, p.z, STOP_GAP);
      return near ? { cost: 0, ok: false, why: `${esc(near.name)} has been built too close` } : { cost: STOP_COST, ok: true };
    }
    // a line
    const refs = this.lineRefs(p);
    if (refs.some((r) => !r)) return { cost: 0, ok: false, why: 'one of its stops is gone' };
    const plan = Net.planLine(p.mode, refs, p.model);
    if (!plan.ok) {
      const pp = Net.planLine(p.mode, refs, p.model, { planned: true });
      return { cost: 0, ok: false, why: pp.ok ? 'build its planned track first' : plan.msg, plan };
    }
    return { cost: plan.cost + p.n * VEHICLES[p.model].cost, ok: true, plan };
  },
  // build it for real (paying for it now); returns an error message, or null
  build(p) {
    const pr = this.price(p);
    if (!pr.ok) return pr.why;
    if (Game.money < pr.cost) return `not enough money: ${money(pr.cost)} needed`;
    if (p.kind === 'track') Net.layTrack(p.edges.map((id) => City.edges[id]), p.gauge);
    else if (p.kind === 'wire') Net.addWire(p.edges.map((id) => City.edges[id]));
    else if (p.kind === 'lane') { for (const id of p.edges) Net.lane.add(id); Net.changed(); }
    else if (p.kind === 'stop') Net.addStop({ e: City.edges[p.e], s: p.s, x: p.x, z: p.z, name: p.name });
    else Net.addLine(pr.plan, this.lineRefs(p), p.model, p.n);
    Game.spend(pr.cost, 'built');
    this.remove(p);
    return null;
  },
  title(p) {
    if (p.kind === 'track') { const L = p.edges.reduce((a, id) => a + City.edges[id].len, 0); return `🛤 ${p.gauge} mm track · ${(L / 1000).toFixed(2)} km · ${esc(p.name || '')}`; }
    if (p.kind === 'wire') { const L = p.edges.reduce((a, id) => a + City.edges[id].len, 0); return `🚎 Overhead wire · ${(L / 1000).toFixed(2)} km · ${esc(p.name || '')}`; }
    if (p.kind === 'lane') return `🟥 Priority lane · ${esc(p.name || '')}`;
    if (p.kind === 'stop') return `🚏 Stop · ${esc(p.name)}`;
    return `${MODES[p.mode].icon} ${MODES[p.mode].name} line · ${p.refs.filter((r) => !r.via).length} stops · ${esc(p.refs[0].name)} – ${esc(p.refs[p.refs.length - 1].name)} · ${p.n} × ${VEHICLES[p.model].name}`;
  },
  where(p) {
    if (p.kind === 'stop') return { x: p.x, z: p.z, d: 500 };
    if (p.kind === 'line') { const r = p.refs[p.refs.length >> 1]; return { x: r.x, z: r.z, d: 1500 }; }
    const e = City.edges[p.edges[p.edges.length >> 1]], q = e.poly.at(e.len / 2);
    return { x: q.x, z: q.z, d: clamp(p.edges.reduce((a, id) => a + City.edges[id].len, 0) * 0.8, 400, 3000) };
  },

  serialize() {
    return this.list.map((p) => p.kind === 'line'
      ? { ...p, refs: p.refs.map((r) => (r.id ? { id: r.id, x: r.x, z: r.z, name: r.name } : { e: r.e.id, s: r.s, x: r.x, z: r.z, name: r.name, via: r.via || undefined, only: r.only })) }
      : { ...p });
  },
  // plans are kept only while the street data is the same as when they were drawn
  restore(list, sameData) {
    this.reset();
    if (!list || !sameData) return (list || []).length;
    for (const p of list) {
      if (p.kind === 'line') p.refs = p.refs.map((r) => (r.id ? r : { ...r, e: City.edges[r.e] }));
      this.list.push(p);
      this.next = Math.max(this.next, p.id + 1);
    }
    this.touch();
    return 0;
  },
};

Object.assign(App, {
  planMode: false,

  // ---------- 🛤 the Track tool ----------
  trackOk(e) { return !e.tunnel && (e.track0 || e.cls !== 0 && e.cls !== PED && e.grade <= TRAM_MAX_GRADE); },
  gauge: 1435,                       // what the Track tool lays
  setGauge(g) {
    if (this.tdraft && this.tdraft.kind === 'track') return;
    this.gauge = g; this.hint();
  },
  // the 🛤 Track and 🚎 Wire tools work alike: click points along the streets, and it follows them
  laying() {
    return this.tool === 'wire'
      ? { kind: 'wire', mode: 'wire', ok: (e) => City.canUse('wire', e, true), has: (e) => Net.has.wire(e), cost: (es) => Net.wireCost(es), what: 'overhead wire', who: 'a trolleybus' }
      : { kind: 'track', mode: 'tram', ok: (e) => this.trackOk(e), has: (e) => (Net.rails(e) & gaugeBit(this.gauge)) !== 0, cost: (es) => Net.trackCost(es, this.gauge), what: `${this.gauge} mm track`, who: 'a tram' };
  },
  layHas(K) { return K.kind === 'track' ? { ...Net.has, track: K.has } : Net.has; },
  trackHover(p, r) {
    const K = this.laying();
    const ne = City.nearestEdge(p.x, p.z, r, K.ok);
    if (!ne) return K.kind === 'wire' ? '<span class="dim">Point at a street (not a footpath).</span>' : '<span class="dim">Point at a street trams can use (not a motorway, not steeper than 8.5%).</span>';
    const ref = { e: ne.e, s: clamp(ne.s, 0, ne.e.len), x: ne.x, z: ne.z };
    this.hover = { kind: 'tpoint', ref };
    this.cursorAt(ref.x, ne.e.poly.at(ref.s).y, ref.z, K.has(ne.e) ? 0x3dff9a : 0xffa31a);
    const d = this.tdraft;
    if (!d) return `${esc(ne.e.name || ROADS[ne.e.cls][0])}${K.has(ne.e) ? ` · has ${K.what}` : K.kind === 'track' && Plans.trackPlanned(ne.e, gaugeBit(this.gauge)) ? ' · track planned' : K.kind === 'wire' && Plans.wirePlanned(ne.e) ? ' · wire planned' : ''}<br>Click to start the ${K.what} here.`;
    const last = d.pts[d.pts.length - 1], r2 = City.route(K.mode, last, ref, this.layHas(K));
    if (!r2) return `<span class="warn">No way for ${K.who} from the last point to here.</span>`;
    const es = r2.map((q) => q.e), c = K.cost(es.filter((e) => !d.edges.has(e.id)));
    const pts = [];
    for (const q of r2) for (const x of City.piecePoints(q.e, q.s0, q.s1)) pts.push(x);
    const pos = [], idx = [], w = clamp(this.camDist() / 300, 2, 14);
    Render.ribbon(pts, 0, w, 1.3, pos, idx);
    this.hoverMesh = Render.meshOf(pos, idx, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, depthTest: false }));
    this.hoverMesh.renderOrder = 8; this.scene.add(this.hoverMesh);
    return `+${Math.round(es.reduce((a, e) => a + (K.has(e) || d.edges.has(e.id) ? 0 : e.len), 0))} m of new ${K.what} · ${money(c)}<br>Click to add this stretch.`;
  },
  trackClick() {
    const h = this.hover;
    if (!h || h.kind !== 'tpoint') return;
    const ref = h.ref;
    const K = this.laying();
    if (!this.tdraft) { this.tdraft = { kind: K.kind, pts: [ref], legs: [], edges: new Set() }; this.drawTrackDraft(); this.hint(); return; }
    const d = this.tdraft, r = City.route(K.mode, d.pts[d.pts.length - 1], ref, this.layHas(K));
    if (!r) { UI.toast(`No way for ${K.who} from the last point to there.`); return; }
    d.pts.push(ref); d.legs.push(r);
    this.trackEdges();
    this.drawTrackDraft(); this.hint();
  },
  trackEdges() { const d = this.tdraft; d.edges = new Set(d.legs.flatMap((r) => r.map((q) => q.e.id))); },
  undoTrack() {
    const d = this.tdraft;
    if (!d) return;
    d.pts.pop(); d.legs.pop();
    if (!d.pts.length) { this.cancelTrack(); return; }
    this.trackEdges(); this.drawTrackDraft(); this.hint();
  },
  cancelTrack() { this.tdraft = null; this.clearPreview(); this.hint(); },
  trackDraftCost() { const d = this.tdraft; return d ? this.laying().cost([...d.edges].map((id) => City.edges[id])) : 0; },
  finishTrack() {
    const d = this.tdraft, K = this.laying();
    if (!d || !d.edges.size) { UI.toast('Click at least two points along the streets.'); return; }
    const es = [...d.edges].map((id) => City.edges[id]), c = K.cost(es);
    const name = [...new Set(es.map((e) => e.name).filter(Boolean))].slice(0, 2).join(', ');
    if (K.kind === 'wire') {
      const L = es.reduce((a, e) => a + (K.has(e) ? 0 : e.len), 0);
      if (this.planMode) {
        Plans.add({ kind: 'wire', edges: [...d.edges], name });
        UI.toast(`Planned ${(L / 1000).toFixed(2)} km of overhead wire. Build it from 📐 Plans.`);
      } else {
        if (!c) { UI.toast('There is overhead wire along all of that already.'); this.cancelTrack(); return; }
        if (Game.money < c) { UI.toast(`Not enough money: ${money(c)} needed.`); return; }
        Net.addWire(es); Game.spend(c, 'built');
        UI.toast(`Strung ${Math.round(L)} m of overhead wire with its supports (${money(c)}). Trolleybus lines can run along it: draw one with the Line tool (3).`);
      }
      this.tdraft = null; this.clearPreview(); this.hint();
      return;
    }
    if (this.planMode) {
      Plans.add({ kind: 'track', gauge: this.gauge, edges: [...d.edges], name });
      UI.toast(`Planned ${(es.reduce((a, e) => a + e.len, 0) / 1000).toFixed(2)} km of ${K.what}. Build it from 📐 Plans.`);
    } else {
      if (!c) { UI.toast(`There is ${K.what} along all of that already.`); this.cancelTrack(); return; }
      if (Game.money < c) { UI.toast(`Not enough money: ${money(c)} needed.`); return; }
      const L = es.reduce((a, e) => a + (K.has(e) ? 0 : e.len), 0);
      Net.layTurns(d.legs); Net.layTrack(es, this.gauge); Game.spend(c, 'built');
      UI.toast(`Laid ${Math.round(L)} m of ${K.what} (${money(c)}). Draw a tram line along it with the Line tool (3).`);
    }
    this.tdraft = null; this.clearPreview(); this.hint();
  },
  drawTrackDraft() {
    this.clearPreview();
    const d = this.tdraft;
    if (!d) return;
    const w = clamp(this.camDist() / 250, 2.5, 18), K = this.laying();
    for (const [col, pick] of [[0x3dff9a, (e) => K.has(e)], [0xffa31a, (e) => !K.has(e)]]) {
      const pos = [], idx = [];
      for (const id of d.edges) { const e = City.edges[id]; if (pick(e)) Render.ribbon(Render.edgePts(e), 0, w * 1.6, 1.0, pos, idx); }
      if (!pos.length) continue;
      const m = Render.meshOf(pos, idx, new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.6, depthTest: false }));
      m.renderOrder = 7; this.preview.add(m);
    }
    for (const r of d.pts) {
      const ring = new THREE.Mesh(new THREE.RingGeometry(w * 1.2, w * 2, 20).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true }));
      ring.position.set(r.x, r.e.poly.at(r.s).y + 1.5, r.z); ring.renderOrder = 9; this.preview.add(ring);
    }
  },
  trackHint() {
    const d = this.tdraft;
    if (this.tool === 'wire') {
      if (!d) return `🚎 <b>Overhead wire</b> (${money(WIRE_COST)}/m of street, plus its supports)${this.planMode ? ' · <b class="plan">📐 planning</b>' : ''}: click a point on a street, then more points along the way; the wire follows the streets. Trolleybuses run only under wire (a new line strings what it's missing by itself, too).`;
      const c = this.trackDraftCost(), L = [...d.edges].reduce((a, id) => a + (Net.has.wire(City.edges[id]) ? 0 : City.edges[id].len), 0);
      return `🚎 ${this.planMode ? '<b class="plan">Planned</b> wire' : 'New overhead wire'} · ${(L / 1000).toFixed(2)} km new · ` +
        (this.planMode ? `free to plan, ${money(c)} to build now` : `<b class="${Game.money >= c ? 'good' : 'bad'}">${money(c)}</b>`) +
        '<br><span class="dim">Click to add points · right-click or Backspace removes the last · Enter strings it · Esc cancels</span>';
    }
    if (!d) return `🛤 <b>${this.gauge} mm track</b> (${money(TRACK_COST)}/m of street, ${money(RAIL_COST)}/m for a third rail beside track of the other gauge)${this.planMode ? ' · <b class="plan">📐 planning</b>' : ''}: click a point on a street, then more points along the way; the track follows the streets, over the track that's there where it can. ${Net.home() ? `${esc(Game.map.name)}'s own track is ${Net.home()} mm. ` : ''}A tram runs only on track of its own gauge.`;
    const c = this.trackDraftCost(), L = [...d.edges].reduce((a, id) => a + (this.laying().has(City.edges[id]) ? 0 : City.edges[id].len), 0);
    return `🛤 ${this.planMode ? `<b class="plan">Planned</b> ${this.gauge} mm track` : `New ${this.gauge} mm track`} · ${(L / 1000).toFixed(2)} km new · ` +
      (this.planMode ? `free to plan, ${money(c)} to build now` : `<b class="${Game.money >= c ? 'good' : 'bad'}">${money(c)}</b>`) +
      '<br><span class="dim">Click to add points · right-click or Backspace removes the last · Enter lays it · Esc cancels</span>';
  },

  // ---------- 📐 planning ----------
  setPlanMode(on = !this.planMode) {
    this.planMode = on;
    if (this.draft && !this.draft.edit) this.cancelDraft();
    if (this.tdraft) this.cancelTrack();
    $('#plan-mode').classList.toggle('active', on);
    document.body.classList.toggle('planning', on);
    this.hint();
  },
  togglePlansPanel(on = $('#plans-panel').hidden) {
    $('#plans-panel').hidden = !on; $('#plans-btn').classList.toggle('active', on);
    if (on) this.refreshPlansPanel();
  },
  refreshPlansPanel() {
    $('#plans-n').textContent = Plans.list.length ? ` (${Plans.list.length})` : '';
    if ($('#plans-panel').hidden) return;
    const body = $('#pp-body');
    if (!Plans.list.length) {
      body.innerHTML = '<p class="small dim">No plans. Switch on <b>📐 Plan only</b>, then lay track, paint lanes, place stops and draw lines as usual: they become blueprints, free until you build them here.</p>';
      return;
    }
    const prices = Plans.list.map((p) => Plans.price(p)), total = prices.reduce((a, q) => a + q.cost, 0);
    body.innerHTML = `<div class="pp-top"><button id="pp-all">Build all · ${money(total)}</button></div>` + Plans.list.map((p, i) => {
      const q = prices[i];
      return `<div class="plan-row" data-i="${i}"><span class="pl-t">${Plans.title(p)}</span>
        <span class="money">${q.ok ? money(q.cost) : ''}</span>
        ${q.ok ? '' : `<span class="meta warn">${q.why}</span>`}
        <span class="pl-b"><button class="pl-build" ${q.ok && Game.money >= q.cost ? '' : 'disabled'}>Build</button><button class="pl-del" title="Delete the plan">✕</button></span></div>`;
    }).join('') + '<p class="small dim">Prices are what building costs today. Track is built before the lines that need it.</p>';
    for (const r of body.querySelectorAll('.plan-row')) {
      const p = Plans.list[+r.dataset.i];
      r.querySelector('.pl-t').onclick = () => { const w = Plans.where(p); this.flyTo({ x: w.x, y: Terrain.height(w.x, w.z), z: w.z }, w.d); };
      r.querySelector('.pl-build').onclick = () => { const err = Plans.build(p); if (err) UI.toast(`Can't build: ${err}.`); this.refreshPlansPanel(); };
      r.querySelector('.pl-del').onclick = () => { Plans.remove(p); this.refreshPlansPanel(); };
    }
    $('#pp-all').onclick = () => {
      const order = ['track', 'wire', 'lane', 'stop', 'line'];
      let built = 0, err = null;
      for (const k of order) for (const p of Plans.list.filter((q) => q.kind === k)) { const e = Plans.build(p); if (e) err = err || e; else built++; }
      UI.toast(`Built ${built} plan${built === 1 ? '' : 's'}.` + (err ? ` Some couldn't be: ${err}.` : ''));
      this.refreshPlansPanel();
    };
  },
  // the blueprints, as blue ghosts
  drawPlans() {
    const key = `${Plans.version}:${Net.version}`;
    if (this.plansKey === key) return;
    this.plansKey = key;
    if (!this.planGroup) { this.planGroup = new THREE.Group(); this.scene.add(this.planGroup); }
    for (const c of [...this.planGroup.children]) { this.planGroup.remove(c); c.geometry && c.geometry.dispose(); }
    this.refreshPlansPanel();
    if (!Plans.list.length) return;
    const mat = (color, op) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity: op, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -12 });
    const add = (pos, idx, color, op) => { if (!pos.length) return; const m = Render.meshOf(pos, idx, mat(color, op)); m.renderOrder = 4; this.planGroup.add(m); };
    const tp = [], ti = [], lp = [], li = [], rp = [], ri = [];
    for (const p of Plans.list) {
      if (p.kind === 'track') for (const id of p.edges) { const e = City.edges[id]; if (!(Net.rails(e) & gaugeBit(p.gauge))) { Render.ribbon(Render.edgePts(e), -TRACK_GAP, 2.6, 0.45, tp, ti); Render.ribbon(Render.edgePts(e), TRACK_GAP, 2.6, 0.45, tp, ti); } }
      if (p.kind === 'wire') for (const id of p.edges) { const e = City.edges[id]; if (!Net.has.wire(e)) Render.ribbon(Render.edgePts(e), 0, 0.8, 6.5, tp, ti); }
      if (p.kind === 'lane') for (const id of p.edges) { const e = City.edges[id], o = laneOffset(e); Render.ribbon(Render.edgePts(e), o, 3, 0.45, tp, ti); Render.ribbon(Render.edgePts(e), -o, 3, 0.45, tp, ti); }
      if (p.kind === 'line') {
        const refs = Plans.lineRefs(p);
        if (refs.every(Boolean)) {
          const pl = Net.planLine(p.mode, refs, p.model, { planned: true });
          if (pl.ok) Render.ribbon(pl.dirs[0].poly.pts, 3, 3.5, 0.7, lp, li);
        }
      }
      const spots = p.kind === 'stop' ? [p] : p.kind === 'line' ? p.refs.filter((r) => !r.id && !r.via) : [];
      for (const s of spots) {
        const y = Terrain.height(s.x, s.z) + 0.8, N = 16, base = rp.length / 3;
        for (let k = 0; k < N; k++) {
          const a = (k / N) * Math.PI * 2;
          rp.push(s.x + Math.cos(a) * 4, y, s.z + Math.sin(a) * 4, s.x + Math.cos(a) * 6, y, s.z + Math.sin(a) * 6);
        }
        for (let k = 0; k < N; k++) { const a = base + 2 * k, b = base + 2 * ((k + 1) % N); ri.push(a, b, a + 1, a + 1, b, b + 1); }
      }
    }
    add(tp, ti, 0x4da3ff, 0.55);
    add(lp, li, 0x2f7de1, 0.75);
    add(rp, ri, 0x4da3ff, 0.9);
  },
  bindPlans() {
    $('#plan-mode').onclick = () => this.setPlanMode();
    $('#plans-btn').onclick = () => this.togglePlansPanel();
    $('#pp-close').onclick = () => this.togglePlansPanel(false);
  },
});
