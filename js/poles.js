'use strict';
// The pole editor: place, move, raise and lower the supports of the overhead wire and choose how each holds the
// wire up, one run of street at a time, with the safety check colouring the wire and a side view along the
// bottom of the screen. Changes are paid for on Done (removed supports refunded at half), or undone by Cancel.

Object.assign(App, {
  pe: null,

  // ---------- opening and closing ----------
  // the runs a line's wire is made of, in the order the line meets them
  lineRuns(line) {
    const seeds = [], seen = new Set();
    for (const d of line.dirs || []) for (const sp of d.spans) {
      const r = OH.runOf(sp.e);
      if (r && !seen.has(r.id)) { seen.add(r.id); seeds.push(sp.e); }
    }
    return seeds;
  },
  openPoles(edge, line = null) {
    if (!OH.runOf(edge)) { UI.toast('This street has no overhead wire.'); return; }
    if (this.draft) this.cancelDraft();
    this.closePanels();
    if (this.tool !== 'poles') { this.tool = 'poles'; for (const b of document.querySelectorAll('#tools [data-tool]')) b.classList.toggle('active', b.dataset.tool === 'poles'); }
    const parts = line ? this.lineRuns(line) : [edge];
    this.pe = { seed: edge, line, parts, part: Math.max(0, parts.findIndex((e) => OH.runOf(e) === OH.runOf(edge))), sel: null, drag: null,
                snap: new Map([...OH.poles].map(([k, a]) => [k, a.map((p) => ({ ...p }))])), lastApply: 0 };
    $('#pole-panel').hidden = false; $('#profile-dock').hidden = false;
    this.focusRun();
    this.refreshPoles();
  },
  closePoles(keep) {
    const pe = this.pe;
    if (!pe) return;
    if (keep) {
      const c = this.poleChangeCost();
      if (c > 0 && Game.money < c) { UI.toast(`Not enough money: these changes cost ${money(c)}.`); return; }
      if (c) Game.spend(c, c > 0 ? 'built' : 'sold');
      const down = Net.lines.filter((l) => OH.lineDown(l));
      UI.toast((c > 0 ? `Supports built for ${money(c)}.` : c < 0 ? `Supports taken down: ${money(-c)} back.` : 'Overhead wire saved.') +
        (down.length ? ` <span class="warn">Line ${down.map((l) => esc(l.name)).join(', ')} can't run until the wire passes the check.</span>` : ''));
    } else {
      OH.poles = pe.snap; OH.touch();
    }
    this.pe = null; Render.ohEdit = null;
    $('#pole-panel').hidden = true; $('#profile-dock').hidden = true;
    this.clearPreview();
    this.hint();
  },
  peRun() { return this.pe && OH.runOf(this.pe.seed); },
  focusRun() {
    const run = this.peRun();
    if (!run) return;
    Render.ohEdit = { run: run.id };
    const mid = OH.at(run, run.L / 2);
    this.flyTo({ x: mid.x, y: mid.y, z: mid.z }, clamp(run.L * 0.75, 90, 2500));
  },
  goPart(d) {
    const pe = this.pe;
    if (!pe || pe.parts.length < 2) return;
    pe.part = (pe.part + d + pe.parts.length) % pe.parts.length;
    pe.seed = pe.parts[pe.part]; pe.sel = null;
    this.focusRun(); this.refreshPoles();
  },

  // ---------- editing ----------
  peList() { return OH.supports(this.peRun()).map((q) => ({ id: q.p.id, s: q.s, h: q.p.h, type: q.p.type })); },
  peApply(list) { OH.setSupports(this.peRun(), list.sort((a, b) => a.s - b.s)); this.refreshPoles(); },
  peDefaultH(run) { return run.single ? OH.H_TRAM : OH.H_TROLLEY; },
  addPole(s, h = null) {
    const run = this.peRun(), list = this.peList();
    s = clamp(s, 0.3, run.L - 0.3);
    if (list.some((q) => Math.abs(q.s - s) < 1.5)) { UI.toast('There is already a support there.'); return; }
    if (h === null) {
      // the height the wire has there now
      const before = [...list].reverse().find((q) => q.s < s), after = list.find((q) => q.s > s);
      h = before && after ? lerp(before.h, after.h, (s - before.s) / (after.s - before.s)) : (before || after || { h: this.peDefaultH(run) }).h;
    }
    const q = { id: OH.nextId++, s, h: clamp(Math.round(h * 10) / 10, OH.H_MIN, OH.H_MAX), type: OH.autoMount(run, OH.at(run, s)) };
    list.push(q); this.pe.sel = q.id;
    this.peApply(list);
  },
  peSel() { return this.pe && this.pe.sel !== null ? this.peList().find((q) => q.id === this.pe.sel) || null : null; },
  setSel(patch) {
    const list = this.peList(), q = list.find((x) => x.id === this.pe.sel);
    if (!q) return;
    Object.assign(q, patch);
    if (patch.h !== undefined) q.h = clamp(Math.round(q.h * 10) / 10, OH.H_MIN, OH.H_MAX);
    if (patch.s !== undefined) q.s = clamp(q.s, 0.3, this.peRun().L - 0.3);
    this.peApply(list);
  },
  delSel() {
    const list = this.peList(), i = list.findIndex((x) => x.id === this.pe.sel);
    if (i < 0) return;
    list.splice(i, 1);
    this.pe.sel = list.length ? list[Math.min(i, list.length - 1)].id : null;
    this.peApply(list);
  },
  stepSel(d) {
    const list = this.peList();
    if (!list.length) return;
    const i = list.findIndex((x) => x.id === this.pe.sel);
    this.pe.sel = list[i < 0 ? (d > 0 ? 0 : list.length - 1) : (i + d + list.length) % list.length].id;
    this.refreshPoles();
  },
  autoPlace() {
    const run = this.peRun();
    const list = OH.layoutRun(run).map((q) => ({ ...q, id: OH.nextId++ }));
    this.pe.sel = null;
    this.peApply(list);
  },
  // what Done would cost: new supports in full, changed mounts minus half the old one back, taller ones the
  // difference; removed supports bring half their price back. Moving one is free.
  poleChangeCost() {
    const before = new Map();
    for (const [eid, arr] of this.pe.snap) for (const p of arr) before.set(p.id, { p, single: OH.single(City.edges[eid]) });
    let c = 0;
    const now = new Set();
    for (const [eid, arr] of OH.poles) for (const p of arr) {
      now.add(p.id);
      const single = OH.single(City.edges[eid]), cn = OH.mountCost(p.type, p.h, single), b = before.get(p.id);
      if (!b) c += cn;
      else if (b.p.type !== p.type) c += cn - OH.mountCost(b.p.type, b.p.h, b.single) * POLE_REFUND;
      else c += Math.max(0, cn - OH.mountCost(b.p.type, b.p.h, b.single));
    }
    for (const [id, b] of before) if (!now.has(id)) c -= OH.mountCost(b.p.type, b.p.h, b.single) * POLE_REFUND;
    return Math.round(c);
  },

  // ---------- the panel ----------
  refreshPoles() {
    const pe = this.pe, run = this.peRun();
    if (!pe) return;
    if (!run) { this.closePoles(false); return; }
    Render.ohEdit = { run: run.id };
    const names = [...new Set(run.items.map((it) => it.e.name).filter(Boolean))];
    $('#pe-title').textContent = `⊥ Overhead wire · ${names.slice(0, 2).join(', ') || 'street'}${names.length > 2 ? '…' : ''}`;
    $('#pe-part').hidden = pe.parts.length < 2;
    $('#pe-part-of').textContent = `Line ${pe.line ? esc(pe.line.name) : ''}: stretch ${pe.part + 1} of ${pe.parts.length}`;
    const list = this.peList(), c = OH.check(run), sel = this.peSel();
    const i = sel ? list.findIndex((q) => q.id === sel.id) : -1;
    $('#pe-count-of').textContent = sel ? `support ${i + 1} of ${list.length}` : 'select a support';
    $('#pe-sel').hidden = !sel;
    if (sel) {
      const tsel = $('#pe-type');
      if (!tsel.options.length) tsel.innerHTML = MOUNT_CODES.map((k) => `<option value="${k}">${MOUNTS[k].name}</option>`).join('');
      tsel.value = sel.type;
      for (const o of tsel.options) o.textContent = `${MOUNTS[o.value].name} · ${money(OH.mountCost(o.value, sel.h, run.single))}`;
      $('#pe-h').min = OH.H_MIN; $('#pe-h').max = OH.H_MAX; $('#pe-h').value = sel.h;
      $('#pe-h-v').textContent = `${sel.h.toFixed(1)} m`;
      const p = OH.supports(run).find((q) => q.p.id === sel.id), r = p && c.sups.get(p.p);
      $('#pe-sel-note').innerHTML = (r && r.why.length ? `<span class="${r.level > 1 ? 'neg' : 'warn'}">${r.why.join('; ')}</span><br>` : '') +
        `<span class="dim">${Math.round(sel.s)} m along · ${sel.h > this.peDefaultH(run) + 0.05 ? 'taller supports cost more' : `standard height ${this.peDefaultH(run).toFixed(1)} m`}</span>`;
    }
    // what fails, worst first
    const issues = [];
    c.spans.forEach((sp, k) => { if (sp.level) issues.push({ level: sp.level, s: sp.a, text: `Span ${k + 1} (${Math.round(sp.a)}–${Math.round(sp.b)} m): ${sp.why.join('; ')}` }); });
    for (const q of OH.supports(run)) { const r = c.sups.get(q.p); if (r && r.level) issues.push({ level: r.level, s: q.s, text: `Support at ${Math.round(q.s)} m: ${r.why.join('; ')}` }); }
    issues.sort((a, b) => b.level - a.level || a.s - b.s);
    $('#pe-issues').innerHTML = issues.length
      ? issues.slice(0, 6).map((x) => `<div class="issue ${x.level > 1 ? 'bad' : ''}">${x.text}</div>`).join('') + (issues.length > 6 ? `<div class="dim small">and ${issues.length - 6} more</div>` : '')
      : '<div class="ok">✓ The wire passes the check.</div>';
    $('#pe-len').textContent = `${Math.round(run.L)} m · ${run.single ? 'tram wire' : 'trolleybus wire pair'} each way`;
    $('#pe-count').textContent = list.length;
    const cost = this.poleChangeCost();
    $('#pe-cost').innerHTML = `<span class="${cost > Game.money ? 'neg' : ''}">${cost >= 0 ? money(cost) : money(cost) + ' back'}</span>`;
    this.drawPoleMarks();
    this.drawProfile();
    this.hint();
  },
  bindPoles() {
    $('#pe-done').onclick = () => this.closePoles(true);
    $('#pe-cancel').onclick = () => this.closePoles(false);
    $('#pe-auto').onclick = () => this.autoPlace();
    $('#pe-del').onclick = () => this.delSel();
    $('#pe-prev').onclick = () => this.stepSel(-1);
    $('#pe-next').onclick = () => this.stepSel(1);
    $('#pe-part-prev').onclick = () => this.goPart(-1);
    $('#pe-part-next').onclick = () => this.goPart(1);
    $('#pe-type').onchange = () => this.setSel({ type: $('#pe-type').value });
    $('#pe-h').oninput = () => this.setSel({ h: +$('#pe-h').value });
    $('#lp-poles').onclick = () => { const l = this.panelLine, seeds = l && this.lineRuns(l); if (seeds && seeds.length) this.openPoles(seeds[0], l); };
    this.bindProfile();
  },
  // keys while the editor is open; true if handled
  poleKey(e, k) {
    if (!this.pe) return false;
    const big = e.shiftKey ? 0.5 : 0.1, sel = this.peSel();
    if ((k === '+' || k === '=' || k === 'add') && sel) this.setSel({ h: sel.h + big });
    else if ((k === '-' || k === '_' || k === 'subtract') && sel) this.setSel({ h: sel.h - big });
    else if ((k === 'delete' || k === 'backspace') && sel) { this.delSel(); e.preventDefault(); }
    else if (k === '[') this.stepSel(-1);
    else if (k === ']') this.stepSel(1);
    else if (k === 'enter') this.closePoles(true);
    else if (k === 'escape') this.closePoles(false);
    else return false;
    return true;
  },

  // ---------- in the 3D view ----------
  // the nearest point of the run to a ground point: { s, d }
  runPoint(run, p) {
    let best = { s: 0, d: Infinity };
    const { P, cum } = run;
    for (let i = 0; i < P.length - 1; i++) {
      const a = P[i], b = P[i + 1], dx = b.x - a.x, dz = b.z - a.z, L2 = dx * dx + dz * dz || 1e-9;
      const t = clamp(((p.x - a.x) * dx + (p.z - a.z) * dz) / L2, 0, 1), d = Math.hypot(a.x + dx * t - p.x, a.z + dz * t - p.z);
      if (d < best.d) best = { s: cum[i] + (cum[i + 1] - cum[i]) * t, d };
    }
    return best;
  },
  // the support under the mouse (on screen, near its hangers), or null
  poleAtMouse() {
    const run = this.peRun();
    if (!run) return null;
    const v = new THREE.Vector3();
    let best = null, bd = 16;
    for (const q of OH.supports(run)) {
      const a = OH.at(run, q.s);
      for (const y of [a.y + q.p.h, a.y + q.p.h * 0.5]) {
        v.set(a.x, y, a.z).project(this.camera);
        if (v.z > 1) continue;
        const d = Math.hypot((v.x + 1) / 2 * innerWidth - this.mx, (1 - v.y) / 2 * innerHeight - this.my);
        if (d < bd) { bd = d; best = q.p.id; }
      }
    }
    return best;
  },
  // rings over the supports, the selected one highlighted
  drawPoleMarks() {
    this.clearPreview();
    const run = this.peRun();
    if (!run) return;
    this.pe.markD = this.camDist();
    const c = OH.check(run), w = clamp(this.pe.markD / 260, 0.5, 8);
    for (const q of OH.supports(run)) {
      const a = OH.at(run, q.s), r = c.sups.get(q.p), sel = q.p.id === this.pe.sel;
      const ring = new THREE.Mesh(new THREE.RingGeometry(w * (sel ? 0.9 : 0.6), w * (sel ? 1.5 : 1.0), 20).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ color: sel ? 0x0aa8d6 : r && r.level > 1 ? 0xff3b3b : r && r.level ? 0xffa31a : 0xffffff, depthTest: false, transparent: true }));
      ring.position.set(a.x, a.y + q.p.h + 0.9, a.z); ring.renderOrder = 9; this.preview.add(ring);
    }
  },
  poleHover(p) {
    const run = this.peRun();
    if (!run) return null;
    // keep the rings a steady size on screen while zooming
    if (Math.abs(this.camDist() - (this.pe.markD || 0)) > 0.25 * (this.pe.markD || 1)) this.drawPoleMarks();
    if (!p || this.pe.drag !== null) return null;
    const id = this.poleAtMouse();
    if (id !== null) return '<b>Support</b>: click to select · drag to move it along the street';
    const rp = this.runPoint(run, p);
    if (rp.d < Math.max(12, this.camDist() / 50)) {
      const a = OH.at(run, rp.s);
      this.cursorAt(a.x, a.y, a.z, 0xffffff);
      const t = OH.autoMount(run, a);
      return `Click to add a support here: ${MOUNTS[t].short}, ${money(OH.mountCost(t, this.peDefaultH(run), run.single))}`;
    }
    return '<span class="dim">Click the wire to add a support, or another wired street to edit that one.</span>';
  },
  poleClick(p) {
    const run = this.peRun();
    if (!run || !p) return;
    const id = this.poleAtMouse();
    if (id !== null) { this.pe.sel = id; this.refreshPoles(); return; }
    const rp = this.runPoint(run, p);
    if (rp.d < Math.max(12, this.camDist() / 50)) { this.addPole(rp.s); return; }
    // another wired street: edit that run (the session, and what it will cost, carry on)
    const ne = City.nearestEdge(p.x, p.z, Math.max(12, this.camDist() / 50), (e) => OH.kind(e) > 0);
    if (ne) { this.pe.seed = ne.e; this.pe.parts = [ne.e]; this.pe.part = 0; this.pe.line = null; this.pe.sel = null; this.refreshPoles(); }
  },
  poleDown(e) {
    if (!this.pe || e.button !== 0) return false;
    const id = this.poleAtMouse();
    if (id === null) return false;
    this.pe.sel = id; this.pe.drag = id; this.controls.enabled = false;
    this.refreshPoles();
    return true;
  },
  poleMove() {
    const pe = this.pe;
    if (!pe || pe.drag === null) return;
    const now = performance.now();
    if (now - pe.lastApply < 50) return;
    pe.lastApply = now;
    const p = this.pickGround(), run = this.peRun();
    if (!p || !run) return;
    const s = this.runPoint(run, p).s, list = this.peList();
    if (list.some((q) => q.id !== pe.drag && Math.abs(q.s - s) < 1.5)) return;
    this.setSel({ s });
  },
  poleUp() {
    if (!this.pe || this.pe.drag === null) return false;
    this.pe.drag = null; this.controls.enabled = true;
    return true;
  },

  // ---------- side view ----------
  // distance along the run across, height up (stretched so the wire and supports stand out against the road)
  profileView() {
    const cv = $('#profile'), run = this.peRun(), r = cv.getBoundingClientRect();
    const W = Math.max(50, r.width), H = Math.max(40, r.height);
    let lo = Infinity, hi = -Infinity;
    const n = Math.min(600, Math.ceil(run.L / 2));
    const road = [];
    for (let k = 0; k <= n; k++) { const s = run.L * k / n, y = OH.at(run, s).y; road.push([s, y]); lo = Math.min(lo, y); hi = Math.max(hi, y); }
    hi += 8.5;
    const span = Math.max(hi - lo, 14), padL = 34, padR = 8, padT = 8, padB = 16;
    const X = (s) => padL + (s / run.L) * (W - padL - padR), Y = (y) => H - padB - ((y - lo) / span) * (H - padT - padB);
    const S = (x) => clamp((x - padL) / (W - padL - padR), 0, 1) * run.L, Yinv = (py) => lo + (H - padB - py) / (H - padT - padB) * span;
    return { cv, W, H, X, Y, S, Yinv, road, run };
  },
  drawProfile() {
    if (!this.pe || $('#profile-dock').hidden) return;
    const v = this.profileView(), { cv, W, H, X, Y, road, run } = v, dpr = devicePixelRatio || 1;
    cv.width = W * dpr; cv.height = H * dpr;
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#eef4fa'; g.fillRect(0, 0, W, H);
    // road and ground
    g.beginPath(); g.moveTo(X(0), H);
    for (const [s, y] of road) g.lineTo(X(s), Y(y));
    g.lineTo(X(run.L), H); g.closePath(); g.fillStyle = '#cfc8bb'; g.fill();
    // the allowed band for the wire: 5.0–6.5 m above the road
    g.beginPath();
    road.forEach(([s, y], i) => (i ? g.lineTo(X(s), Y(y + 6.5)) : g.moveTo(X(s), Y(y + 6.5))));
    for (let i = road.length - 1; i >= 0; i--) g.lineTo(X(road[i][0]), Y(road[i][1] + 5.0));
    g.closePath(); g.fillStyle = 'rgba(47,174,90,0.12)'; g.fill();
    // wire, coloured by the check
    const c = OH.check(run), wires = OH.wires(run), cols = ['#2fae5a', '#ff9f1a', '#e03b3b'];
    const wire = wires[0];
    g.lineWidth = 2;
    for (let i = 0; i < wire.length - 1; i++) {
      const a = wire[i], b = wire[i + 1];
      g.strokeStyle = cols[c.spans[a.span] ? c.spans[a.span].level : 0];
      g.beginPath(); g.moveTo(X(a.s), Y(a.y)); g.lineTo(X(b.s), Y(b.y)); g.stroke();
    }
    // supports
    for (const q of OH.supports(run)) {
      const a = OH.at(run, q.s), r = c.sups.get(q.p), sel = q.p.id === this.pe.sel;
      g.strokeStyle = sel ? '#0aa8d6' : r && r.level > 1 ? '#e03b3b' : r && r.level ? '#ff9f1a' : '#4a5563';
      g.lineWidth = sel ? 4 : 2.5;
      g.beginPath(); g.moveTo(X(q.s), Y(a.y)); g.lineTo(X(q.s), Y(a.y + q.p.h + (q.p.type === 'wall' ? 0 : 1.6))); g.stroke();
      g.fillStyle = g.strokeStyle; g.beginPath(); g.arc(X(q.s), Y(a.y + q.p.h), sel ? 5 : 3.5, 0, Math.PI * 2); g.fill();
    }
    // scale
    g.fillStyle = '#5b6675'; g.font = '11px system-ui, sans-serif';
    g.fillText(`${Math.round(run.L)} m`, W - 44, H - 3); g.fillText('0', X(0), H - 3);
    const y0 = road[0][1];
    g.fillText('+6.5', 2, Y(y0 + 6.5) + 4); g.fillText('+5.0', 2, Y(y0 + 5) + 4);
  },
  bindProfile() {
    const cv = $('#profile');
    let drag = null;
    const hit = (ev) => {
      const v = this.profileView(), r = cv.getBoundingClientRect(), x = ev.clientX - r.left, y = ev.clientY - r.top;
      let best = null, bd = 10;
      // a support is hit anywhere along its mast, from the road to just above the wire
      for (const q of OH.supports(v.run)) {
        const a = OH.at(v.run, q.s), dx = Math.abs(v.X(q.s) - x);
        if (dx < bd && y > v.Y(a.y + q.p.h + 2) && y < v.Y(a.y) + 4) { bd = dx; best = q.p.id; }
      }
      return { v, x, y, id: best };
    };
    cv.addEventListener('contextmenu', (ev) => ev.preventDefault());
    cv.addEventListener('pointerdown', (ev) => {
      if (!this.pe) return;
      const h = hit(ev);
      if (ev.button === 2) { if (h.id !== null) { this.pe.sel = h.id; this.delSel(); } return; }
      if (h.id !== null) { this.pe.sel = h.id; drag = { id: h.id, x: ev.clientX, y: ev.clientY, moved: false }; cv.setPointerCapture(ev.pointerId); this.refreshPoles(); return; }
      // empty: add a support with its wire at the height clicked
      const s = h.v.S(h.x), a = OH.at(h.v.run, s);
      this.addPole(s, clamp(h.v.Yinv(h.y) - a.y, OH.H_MIN, OH.H_MAX));
    });
    cv.addEventListener('pointermove', (ev) => {
      if (!drag || !this.pe) return;
      if (!drag.moved && Math.hypot(ev.clientX - drag.x, ev.clientY - drag.y) < 3) return;
      drag.moved = true;
      const now = performance.now();
      if (now - this.pe.lastApply < 40) return;
      this.pe.lastApply = now;
      const v = this.profileView(), r = cv.getBoundingClientRect(), s = v.S(ev.clientX - r.left), a = OH.at(v.run, s);
      if (this.peList().some((q) => q.id !== drag.id && Math.abs(q.s - s) < 1.5)) return;
      this.setSel({ s, h: v.Yinv(ev.clientY - r.top) - a.y });
    });
    const end = () => { drag = null; };
    cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
    addEventListener('resize', () => this.drawProfile());
  },
});
