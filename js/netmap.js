'use strict';
// The network map: the lines as on a printed transit map. Stops keep roughly to where they are, but the way between
// them is straightened to the eight directions, lines sharing a street run side by side, and stops of one name nearby
// are one place. The vehicles on it are where they are now.
const NetMap = {
  U: 64,                 // about how far apart neighbouring stops are drawn (map units; 1 unit = 1 px at zoom 1)
  W: 4.2,                // a line's width
  FONT: '"Roboto Condensed", "Arial Narrow", "Noto Sans", system-ui, sans-serif',
  open: false, ver: -1, L: null, view: null, dirty: true, focus: null, hot: null,

  init() {
    this.el = $('#netmap'); this.cv = $('#nm-canvas'); this.ctx = this.cv.getContext('2d');
    this.layer = document.createElement('canvas');
    this.measure = document.createElement('canvas').getContext('2d');
    this.measure.fontStretch = 'condensed';
    $('#map-btn').onclick = () => this.toggle();
    $('#nm-close').onclick = () => this.toggle(false);
    $('#nm-fit').onclick = () => this.fit();
    $('#nm-in').onclick = () => this.zoomAt(innerWidth / 2, innerHeight / 2, 1.4);
    $('#nm-out').onclick = () => this.zoomAt(innerWidth / 2, innerHeight / 2, 1 / 1.4);
    const cv = this.cv;
    cv.addEventListener('wheel', (e) => { e.preventDefault(); this.zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
    // two fingers: pinch to zoom about the point between them, and move the map with them
    const pts = new Map();
    const pinch = () => { const [a, b] = [...pts.values()]; return { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };
    cv.addEventListener('pointerdown', (e) => {
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      cv.setPointerCapture(e.pointerId);
      if (pts.size === 2) { this.drag = null; this.pinch = pinch(); $('#nm-tip').hidden = true; return; }
      if (pts.size === 1) this.drag = { x: e.clientX, y: e.clientY, tx: this.view.tx, ty: this.view.ty, moved: false };
    });
    const lift = (e) => { pts.delete(e.pointerId); if (pts.size < 2) this.pinch = null; };
    cv.addEventListener('pointercancel', (e) => { lift(e); this.drag = null; });
    cv.addEventListener('pointermove', (e) => {
      if (pts.has(e.pointerId)) pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pinch && pts.size === 2) {
        const p = pinch(), o = this.pinch;
        this.view.tx += p.x - o.x; this.view.ty += p.y - o.y;
        this.zoomAt(p.x, p.y, p.d / (o.d || 1));
        this.pinch = p;
        return;
      }
      const g = this.drag;
      if (g) {
        if (Math.hypot(e.clientX - g.x, e.clientY - g.y) > 4) g.moved = true;
        if (g.moved) { this.view.tx = g.tx + e.clientX - g.x; this.view.ty = g.ty + e.clientY - g.y; this.dirty = true; $('#nm-tip').hidden = true; return; }
      }
      this.mouse = { x: e.clientX, y: e.clientY };
    });
    cv.addEventListener('pointerup', (e) => {
      const was = pts.size;
      lift(e);
      if (was > 1) { this.drag = null; return; }
      const g = this.drag; this.drag = null;
      if (g && !g.moved) this.click(this.pick(e.clientX, e.clientY));
    });
    cv.addEventListener('pointerleave', () => { this.mouse = null; $('#nm-tip').hidden = true; });
    $('#nm-lines').addEventListener('mouseover', (e) => { const r = e.target.closest('[data-line]'); this.setFocus(r ? +r.dataset.line : this.pinned); });
    $('#nm-lines').addEventListener('mouseleave', () => this.setFocus(this.pinned));
    $('#nm-lines').addEventListener('click', (e) => {
      const r = e.target.closest('[data-line]'); if (!r) return;
      this.pinned = this.pinned === +r.dataset.line ? null : +r.dataset.line;
      this.setFocus(this.pinned);
    });
    addEventListener('resize', () => { this.dirty = true; });
  },

  toggle(on = !this.open) {
    this.open = on;
    this.el.hidden = !on;
    $('#map-btn').classList.toggle('active', on);
    $('#nm-tip').hidden = true;
    if (!on) return;
    $('#nm-city').textContent = Game.map.name;
    const fresh = !this.L;
    this.refresh();
    if (fresh || !this.view) this.fit();
  },

  setFocus(id) {
    const f = id == null ? null : id;
    if (f === this.focus) return;
    this.focus = f; this.dirty = true;
    for (const r of document.querySelectorAll('#nm-lines [data-line]')) r.classList.toggle('on', +r.dataset.line === this.pinned);
  },

  // the layout again, if the network changed
  refresh() {
    if (this.ver === Net.version && this.L) return;
    this.ver = Net.version;
    const t0 = performance.now();
    this.L = this.build();
    this.L.ms = performance.now() - t0;
    if (this.focus != null && !Net.lines.some((l) => l.id === this.focus)) this.focus = this.pinned = null;
    this.drawSide();
    this.dirty = true;
  },

  // ---------- the layout ----------
  build() {
    const MO = { tram: 0, trolley: 1, bus: 2 };
    const lines = Net.lines.filter((l) => l.dirs && l.dirs.length === 2 && l.stops.length >= 2)
      .sort((a, b) => MO[a.mode] - MO[b.mode] || (parseInt(a.name, 10) || 0) - (parseInt(b.name, 10) || 0) || a.id - b.id);
    const rank = new Map(lines.map((l, i) => [l.id, i]));
    // places: stops of one name close together are one
    const nodes = [], nodeOf = new Map();
    const place = (st) => {
      let n = nodeOf.get(st.id);
      if (n) return n;
      n = st.name ? nodes.find((q) => q.name === st.name && Math.hypot(q.gx - st.x, q.gz - st.z) < 350) : null;
      if (n) { n.stops.push(st); n.gx = n.stops.reduce((s, q) => s + q.x, 0) / n.stops.length; n.gz = n.stops.reduce((s, q) => s + q.z, 0) / n.stops.length; }
      else { n = { i: nodes.length, name: st.name || '', gx: st.x, gz: st.z, stops: [st], lines: [], nb: new Set(), end: false }; nodes.push(n); }
      nodeOf.set(st.id, n);
      return n;
    };
    // each direction of each line: the places it goes through, and which of them each of its stops is
    const paths = new Map();
    for (const l of lines) {
      paths.set(l.id, l.dirs.map((d) => {
        const ns = [], at = [];
        for (const s of d.stops) {
          const n = place(s.ref);
          if (ns[ns.length - 1] !== n) ns.push(n);
          at.push(ns.length - 1);
          if (!n.lines.includes(l)) n.lines.push(l);
        }
        return { nodes: ns, at };
      }));
      const p = paths.get(l.id)[0].nodes;
      p[0].end = p[p.length - 1].end = true;
    }
    const edges = new Map();
    const edgeOf = (a, b) => {
      const [p, q] = a.i < b.i ? [a, b] : [b, a], k = p.i + ':' + q.i;
      let e = edges.get(k);
      if (!e) edges.set(k, e = { a: p, b: q, lines: [], use: new Map() });
      return e;
    };
    for (const l of lines) paths.get(l.id).forEach((p, di) => {
      for (let i = 1; i < p.nodes.length; i++) {
        const a = p.nodes[i - 1], b = p.nodes[i], e = edgeOf(a, b);
        if (!e.lines.includes(l)) e.lines.push(l);
        e.use.set(l.id, (e.use.get(l.id) || 0) | (1 << di));
        a.nb.add(b); b.nb.add(a);
      }
    });
    const E = [...edges.values()];

    // where they're drawn: start from where they are, then straighten each stretch towards the nearest of the eight
    // directions, keep stops apart, and stretch the long gaps / spread the short ones towards an even spacing
    const U = this.U;
    const geo = E.map((e) => Math.hypot(e.b.gx - e.a.gx, e.b.gz - e.a.gz)).sort((a, b) => a - b);
    const sc = U / (geo[geo.length >> 1] || 400);
    for (const n of nodes) { n.ax = n.x = n.gx * sc; n.ay = n.y = n.gz * sc; }
    const N = 450, R = U * 0.75, oct = Math.PI / 4;
    for (let it = 0; it < N; it++) {
      const cool = 1 - it / N;
      for (const n of nodes) { n.fx = (n.ax - n.x) * 0.015; n.fy = (n.ay - n.y) * 0.015; }
      for (const e of E) {
        const dx = e.b.x - e.a.x, dy = e.b.y - e.a.y, len = Math.hypot(dx, dy) || 1e-6;
        const th = Math.round(Math.atan2(dy, dx) / oct) * oct, L = clamp(len, U * 0.85, U * 2.6);
        const cx = (Math.cos(th) * L - dx) * 0.22, cy = (Math.sin(th) * L - dy) * 0.22;
        e.a.fx -= cx; e.a.fy -= cy; e.b.fx += cx; e.b.fy += cy;
      }
      // a place between two others sits on the way between them
      for (const n of nodes) if (n.nb.size === 2) { const [p, q] = n.nb; n.fx += ((p.x + q.x) / 2 - n.x) * 0.06; n.fy += ((p.y + q.y) / 2 - n.y) * 0.06; }
      // apart
      const grid = new Map(), key = (i, j) => i * 100003 + j;
      for (const n of nodes) { const k = key(Math.floor(n.x / R), Math.floor(n.y / R)); let c = grid.get(k); if (!c) grid.set(k, c = []); c.push(n); }
      for (const n of nodes) {
        const i0 = Math.floor(n.x / R), j0 = Math.floor(n.y / R);
        for (let i = i0 - 1; i <= i0 + 1; i++) for (let j = j0 - 1; j <= j0 + 1; j++) for (const m of grid.get(key(i, j)) || []) {
          if (m.i <= n.i) continue;
          let dx = m.x - n.x, dy = m.y - n.y, d = Math.hypot(dx, dy);
          if (d >= R) continue;
          if (d < 1e-3) { dx = 1; dy = 0.3; d = 1; }
          const f = (R - d) / d * 0.25;
          n.fx -= dx * f; n.fy -= dy * f; m.fx += dx * f; m.fy += dy * f;
        }
      }
      const cap = U * 0.35 * cool + 0.5;
      for (const n of nodes) {
        const m = Math.hypot(n.fx, n.fy);
        if (m > cap) { n.fx *= cap / m; n.fy *= cap / m; }
        n.x += n.fx; n.y += n.fy;
      }
    }

    // each stretch: its lines side by side, in the same order everywhere
    const W = this.W;
    for (const e of E) {
      e.lines.sort((p, q) => rank.get(p.id) - rank.get(q.id));
      const dx = e.b.x - e.a.x, dy = e.b.y - e.a.y, len = Math.hypot(dx, dy) || 1;
      e.ux = dx / len; e.uy = dy / len; e.nx = -e.uy; e.ny = e.ux; e.len = len;
      e.off = new Map(e.lines.map((l, i) => [l.id, (i - (e.lines.length - 1) / 2) * W * 1.3]));
    }
    // a line's way through places, beside the other lines: corner points where the offset stretches meet
    const offPath = (l, ns) => {
      const segs = [];
      for (let i = 1; i < ns.length; i++) {
        const e = edgeOf(ns[i - 1], ns[i]), o = e.off.get(l.id) || 0;
        segs.push([ns[i - 1].x + e.nx * o, ns[i - 1].y + e.ny * o, ns[i].x + e.nx * o, ns[i].y + e.ny * o]);
      }
      const pts = [[segs[0][0], segs[0][1]]], idx = [0];
      for (let i = 1; i < segs.length; i++) {
        const s = segs[i - 1], t = segs[i], n = ns[i];
        const rx = s[2] - s[0], ry = s[3] - s[1], qx = t[2] - t[0], qy = t[3] - t[1], cr = rx * qy - ry * qx;
        let p = null;
        if (Math.abs(cr) > 1e-6 * Math.hypot(rx, ry) * Math.hypot(qx, qy) + 1e-9) {
          const u = ((t[0] - s[0]) * qy - (t[1] - s[1]) * qx) / cr;
          p = [s[0] + rx * u, s[1] + ry * u];
          if (Math.hypot(p[0] - n.x, p[1] - n.y) > W * 3) p = null;
        }
        if (p) { pts.push(p); idx.push(pts.length - 1); }
        else { pts.push([s[2], s[3]]); idx.push(pts.length - 1); if (Math.hypot(t[0] - s[2], t[1] - s[3]) > 0.01) pts.push([t[0], t[1]]); }
      }
      const z = segs[segs.length - 1];
      pts.push([z[2], z[3]]); idx.push(pts.length - 1);
      return { pts, idx };
    };
    const L = { nodes, edges: E, lines, rank, draw: new Map(), badges: [], labels: [], bbox: null };
    for (const l of lines) {
      const [p0, p1] = paths.get(l.id);
      const dirs = [p0, p1].map((p) => (p.nodes.length >= 2 ? { ...offPath(l, p.nodes), at: p.at } : null));
      const extra = [], arrows = [];
      // the way back where it isn't the way out, and the one-way stretches marked with arrows
      let run = null;
      for (let i = 1; i < p1.nodes.length; i++) {
        const e = edgeOf(p1.nodes[i - 1], p1.nodes[i]);
        if (e.use.get(l.id) & 1) { if (run && run.length > 1) extra.push(offPath(l, run)); run = null; continue; }
        if (!run) run = [p1.nodes[i - 1]];
        run.push(p1.nodes[i]);
      }
      if (run && run.length > 1) extra.push(offPath(l, run));
      for (const [di, p] of [p0, p1].entries()) for (let i = 1; i < p.nodes.length; i++) {
        const a = p.nodes[i - 1], b = p.nodes[i], e = edgeOf(a, b);
        if (e.use.get(l.id) === 3) continue;
        const o = e.off.get(l.id);
        arrows.push([(a.x + b.x) / 2 + e.nx * o, (a.y + b.y) / 2 + e.ny * o, Math.atan2(b.y - a.y, b.x - a.x)]);
        void di;
      }
      L.draw.set(l.id, { l, dirs, extra, arrows });
    }

    // stops: a little white square on each line that stops there, as on the printed maps
    const T = W * 1.3;
    for (const n of nodes) { n.ticks = []; n.ext = T; }
    for (const l of lines) {
      const D = L.draw.get(l.id);
      paths.get(l.id).forEach((p, di) => {
        const q = D.dirs[di];
        if (!q) return;
        p.nodes.forEach((n, i) => {
          const [x, y] = q.pts[q.idx[i]], j = Math.min(q.idx[i], q.pts.length - 2);
          if (n.ticks.some((t) => t.l === l && Math.hypot(t.x - x, t.y - y) < W)) return;
          n.ticks.push({ l, x, y, a: Math.atan2(q.pts[j + 1][1] - q.pts[j][1], q.pts[j + 1][0] - q.pts[j][0]) });
          n.ext = Math.max(n.ext, Math.hypot(x - n.x, y - n.y) + T * 0.75);
        });
      });
    }

    // line numbers: at each end, past the terminus, and on the longest stretch of each line
    const B = 15, bw = (l) => Math.max(B, this.textW(l.name, 10, 800) + 7);
    const ends = new Map();
    for (const l of lines) {
      const p = paths.get(l.id)[0].nodes;
      for (const [n, m] of [[p[0], p[1]], [p[p.length - 1], p[p.length - 2]]]) {
        const d = Math.atan2(n.y - m.y, n.x - m.x), k = n.i + ':' + Math.round(d / oct);
        let g = ends.get(k); if (!g) ends.set(k, g = { n, d, ls: [] });
        if (!g.ls.includes(l)) g.ls.push(l);
      }
    }
    for (const g of ends.values()) {
      const cx = Math.cos(g.d), cy = Math.sin(g.d);
      let s = g.n.ext + 5;
      for (const l of g.ls) {
        const w = bw(l), along = Math.abs(cx) * w + Math.abs(cy) * B;
        s += along / 2;
        L.badges.push({ l, x: g.n.x + cx * s, y: g.n.y + cy * s, w, h: B });
        s += along / 2 + 3;
      }
    }
    for (const [id, D] of L.draw) {
      const pts = D.dirs[0].pts;
      let best = -1, bl = U * 2.2;
      for (let i = 1; i < pts.length; i++) { const d = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); if (d > bl) { bl = d; best = i; } }
      if (best > 0) L.badges.push({ l: D.l, x: (pts[best][0] + pts[best - 1][0]) / 2, y: (pts[best][1] + pts[best - 1][1]) / 2, w: bw(D.l), h: B, on: true });
      void id;
    }

    // names: beside each place where they cover least, the busiest places first
    const rects = L.badges.map((b) => [b.x - b.w / 2 - 1, b.y - b.h / 2 - 1, b.x + b.w / 2 + 1, b.y + b.h / 2 + 1]);
    for (const n of nodes) rects.push([n.x - n.ext, n.y - n.ext, n.x + n.ext, n.y + n.ext]);
    const segs = [];
    for (const D of L.draw.values()) for (const p of [D.dirs[0], ...D.extra]) for (let i = 1; i < p.pts.length; i++) segs.push([...p.pts[i - 1], ...p.pts[i]]);
    const over = (r, q) => Math.max(0, Math.min(r[2], q[2]) - Math.max(r[0], q[0])) * Math.max(0, Math.min(r[3], q[3]) - Math.max(r[1], q[1]));
    const cuts = (r) => {
      let c = 0;
      const x0 = r[0] - W / 2, y0 = r[1] - W / 2, x1 = r[2] + W / 2, y1 = r[3] + W / 2;
      for (const s of segs) {
        if (Math.max(s[0], s[2]) < x0 || Math.min(s[0], s[2]) > x1 || Math.max(s[1], s[3]) < y0 || Math.min(s[1], s[3]) > y1) continue;
        // (sampled: precise enough for a label)
        for (let t = 0; t <= 1; t += 0.125) { const x = s[0] + (s[2] - s[0]) * t, y = s[1] + (s[3] - s[1]) * t; if (x > x0 && x < x1 && y > y0 && y < y1) { c++; break; } }
      }
      return c;
    };
    const order = [...nodes].sort((a, b) => b.end - a.end || b.lines.length - a.lines.length || a.i - b.i);
    for (const n of order) {
      if (!n.name) continue;
      // main stops and termini in capitals, with the numbers of the lines stopping there underneath (busy ones)
      const big = n.end || n.lines.length >= 3, size = big ? 10.5 : 9, weight = big ? 700 : 500, text = big ? n.name.toUpperCase() : n.name;
      const tw = this.textW(text, size, weight), th = size * 1.15, g = n.ext + 2.5;
      const rows = [];
      if (n.lines.length >= 3) {
        let row = [], rw = 0;
        for (const l of [...n.lines].sort((p, q) => rank.get(p.id) - rank.get(q.id))) {
          const bw2 = Math.max(10, this.textW(l.name, 7.5, 800) + 4);
          if (row.length === 6) { rows.push({ row, w: rw - 1.5 }); row = []; rw = 0; }
          row.push({ l, dx: rw, w: bw2 }); rw += bw2 + 1.5;
        }
        if (row.length) rows.push({ row, w: rw - 1.5 });
      }
      const w = Math.max(tw, ...rows.map((r) => r.w)), h = th + rows.length * 11.5;
      const main = E.filter((e) => e.a === n || e.b === n).sort((p, q) => q.lines.length - p.lines.length)[0];
      const horiz = main && Math.abs(main.ux) > 0.92, vert = main && Math.abs(main.uy) > 0.92;
      const C = {
        E: [n.x + g, n.y - h / 2], W: [n.x - g - w, n.y - h / 2], N: [n.x - w / 2, n.y - g - h], S: [n.x - w / 2, n.y + g],
        NE: [n.x + g * 0.7, n.y - g * 0.7 - h], NW: [n.x - g * 0.7 - w, n.y - g * 0.7 - h], SE: [n.x + g * 0.7, n.y + g * 0.7], SW: [n.x - g * 0.7 - w, n.y + g * 0.7],
      };
      const pref = horiz ? ['N', 'S', 'NE', 'SE', 'NW', 'SW', 'E', 'W'] : vert ? ['E', 'W', 'NE', 'SE', 'NW', 'SW', 'N', 'S'] : ['E', 'W', 'NE', 'SW', 'NW', 'SE', 'N', 'S'];
      let best = null;
      pref.forEach((k, i) => {
        const [x, y] = C[k], r = [x, y, x + w, y + h];
        let o = 0; for (const q of rects) o += over(r, q);
        const sc = o * 4 + cuts(r) * 60 + i * 2;
        if (!best || sc < best.sc) best = { sc, r, x, y, o };
      });
      if (!big && best.o > w * h * 0.35) continue;
      rects.push(best.r);
      L.labels.push({ n, text, x: best.x, y: best.y + th * 0.82, size, weight, r: best.r, rows: rows.map((r, i) => ({ ...r, y: best.y + th + 1 + i * 11.5 })) });
    }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const r of rects) { x0 = Math.min(x0, r[0]); y0 = Math.min(y0, r[1]); x1 = Math.max(x1, r[2]); y1 = Math.max(y1, r[3]); }
    L.bbox = isFinite(x0) ? [x0, y0, x1, y1] : [0, 0, 1, 1];
    return L;
  },
  textW(s, size, weight) { this.measure.font = `${weight} ${size}px ${this.FONT}`; this.measure.fontStretch = 'condensed'; return this.measure.measureText(s).width; },

  // ---------- the view ----------
  fit() {
    const b = this.L.bbox, top = $('#nm-head').offsetHeight + 16, pad = 24;
    const narrow = innerWidth < 760;
    const left = narrow ? 12 : $('#nm-lines').offsetWidth + 28, right = narrow ? 12 : 16;
    const cw = innerWidth - left - right, ch = innerHeight - top - pad - (narrow ? $('#nm-lines').offsetHeight + 8 : 0);
    const k = clamp(Math.min(cw / (b[2] - b[0] || 1), ch / (b[3] - b[1] || 1)), 0.15, 2.5);
    this.view = { k, tx: left + (cw - (b[2] - b[0]) * k) / 2 - b[0] * k, ty: top + (ch - (b[3] - b[1]) * k) / 2 - b[1] * k };
    this.dirty = true;
  },
  zoomAt(x, y, f) {
    const v = this.view, k = clamp(v.k * f, 0.1, 8);
    v.tx = x - (x - v.tx) * k / v.k; v.ty = y - (y - v.ty) * k / v.k; v.k = k;
    this.dirty = true;
  },

  // ---------- drawing ----------
  // every frame while open: the map (drawn again only when it changed) and the vehicles over it
  frame() {
    if (!this.open) return;
    this.refresh();
    const dpr = Math.min(devicePixelRatio || 1, 2), w = innerWidth, h = innerHeight;
    if (this.cv.width !== Math.round(w * dpr) || this.cv.height !== Math.round(h * dpr)) {
      this.cv.width = this.layer.width = Math.round(w * dpr); this.cv.height = this.layer.height = Math.round(h * dpr); this.dirty = true;
    }
    if (this.dirty) { this.dirty = false; this.drawMap(this.layer.getContext('2d'), dpr); }
    const c = this.ctx, v = this.view;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.drawImage(this.layer, 0, 0);
    c.setTransform(dpr * v.k, 0, 0, dpr * v.k, dpr * v.tx, dpr * v.ty);
    this.vehicles = this.drawVehicles(c);
    this.hover();
    if ((this.sideT = (this.sideT || 0) - 1) <= 0) { this.sideT = 15; $('#nm-now').textContent = `${$('#clock').textContent} · ${this.vehicles.length} vehicle${this.vehicles.length === 1 ? '' : 's'} running`; }
  },

  drawMap(c, dpr) {
    const L = this.L, v = this.view, W = this.W;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = '#fff'; c.fillRect(0, 0, c.canvas.width, c.canvas.height);
    if (!L.lines.length) return;
    c.setTransform(dpr * v.k, 0, 0, dpr * v.k, dpr * v.tx, dpr * v.ty);
    const alpha = (l) => (this.focus == null || this.focus === l.id ? 1 : 0.16);
    c.lineCap = 'round'; c.lineJoin = 'round';
    for (const D of L.draw.values()) {
      c.globalAlpha = alpha(D.l);
      c.strokeStyle = D.l.color; c.lineWidth = W;
      for (const p of [D.dirs[0], ...D.extra]) { c.beginPath(); this.roundPath(c, p.pts, this.U * 0.4); c.stroke(); }
      c.strokeStyle = '#fff'; c.lineWidth = 1.4;
      for (const [x, y, a] of D.arrows) {
        const ca = Math.cos(a), sa = Math.sin(a), q = (u, w) => [x + ca * u - sa * w, y + sa * u + ca * w];
        c.beginPath(); c.moveTo(...q(-1.8, -2.1)); c.lineTo(...q(1.2, 0)); c.lineTo(...q(-1.8, 2.1)); c.stroke();
      }
    }
    c.globalAlpha = 1;
    // stops: a white square on each line stopping there (bolder at the ends of lines)
    const T = W * 1.3;
    for (const n of L.nodes) {
      c.lineWidth = n.end ? 1.3 : 0.9; c.strokeStyle = '#1b2430'; c.fillStyle = '#fff';
      for (const t of n.ticks) {
        c.globalAlpha = alpha(t.l) < 1 ? 0.3 : 1;
        c.save(); c.translate(t.x, t.y); c.rotate(t.a);
        c.beginPath(); c.rect(-T / 2, -T / 2, T, T); c.fill(); c.stroke();
        c.restore();
      }
    }
    // line numbers
    for (const b of L.badges) { c.globalAlpha = alpha(b.l); this.badge(c, b.l, b.x, b.y, b.w, b.h, b.on); }
    c.globalAlpha = 1;
    // names (with a white edge, so they read over the lines)
    if (v.k * 9.5 >= 4.5) {
      c.textBaseline = 'alphabetic'; c.lineJoin = 'round';
      for (const t of L.labels) {
        if (v.k * t.size < 4.5) continue;
        const dim = this.focus != null && !t.n.lines.some((l) => l.id === this.focus);
        c.globalAlpha = dim ? 0.3 : 1;
        c.font = `${t.weight} ${t.size}px ${this.FONT}`; c.fontStretch = 'condensed';
        c.strokeStyle = 'rgba(255,255,255,.9)'; c.lineWidth = 2.6; c.strokeText(t.text, t.x, t.y);
        c.fillStyle = '#1b2430'; c.fillText(t.text, t.x, t.y);
        for (const r of t.rows) for (const b of r.row) this.badge(c, b.l, t.x + b.dx + b.w / 2, r.y + 5, b.w, 10, false, 7.5);
      }
      c.globalAlpha = 1;
    }
  },
  // a polyline with its corners rounded
  roundPath(c, pts, r) {
    c.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length - 1; i++) {
      const [ax, ay] = pts[i - 1], [bx, by] = pts[i], [cx, cy] = pts[i + 1];
      const l1 = Math.hypot(bx - ax, by - ay), l2 = Math.hypot(cx - bx, cy - by);
      if (l1 < 0.01 || l2 < 0.01) continue;
      const cos = ((bx - ax) * (cx - bx) + (by - ay) * (cy - by)) / (l1 * l2), turn = Math.acos(clamp(cos, -1, 1));
      // (no rounder than keeps the line within a little of the corner: the stops are there)
      const dev = 1 / Math.max(Math.cos(turn / 2), 0.05) - 1;
      const rr = Math.min(r, this.W * 0.5 / Math.max(dev, 1e-3), (Math.min(l1, l2) * 0.48) / Math.max(Math.tan(turn / 2), 1e-3));
      if (turn > 0.02 && rr > 0.3) c.arcTo(bx, by, cx, cy, rr); else c.lineTo(bx, by);
    }
    const z = pts[pts.length - 1]; c.lineTo(z[0], z[1]);
  },
  // a line's number: trams in a circle, trolleybuses and buses in a rounded square (trolleybuses with a white inner edge)
  badge(c, l, x, y, w, h, on, fs = 10) {
    c.fillStyle = l.color; c.strokeStyle = '#fff'; c.lineWidth = on ? 1.6 : 0;
    c.beginPath();
    if (l.mode === 'tram' && w <= h + 1) c.arc(x, y, h / 2 + 0.5, 0, Math.PI * 2);
    else this.rrect(c, x - w / 2, y - h / 2, w, h, l.mode === 'tram' ? h / 2 : 3);
    c.fill(); if (on) c.stroke();
    if (l.mode === 'trolley') { c.strokeStyle = 'rgba(255,255,255,.85)'; c.lineWidth = 1; c.beginPath(); this.rrect(c, x - w / 2 + 1.8, y - h / 2 + 1.8, w - 3.6, h - 3.6, 2); c.stroke(); }
    c.fillStyle = '#fff'; c.font = `800 ${fs}px ${this.FONT}`; c.fontStretch = 'condensed'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText(l.name, x, y + 0.5);
    c.textAlign = 'left'; c.textBaseline = 'alphabetic';
  },
  rrect(c, x, y, w, h, r) {
    c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
  },

  // ---------- the vehicles, where they are now ----------
  // where vehicle v of line l is on the map: { x, y, a (heading) }, or null in the depot
  where(l, v) {
    const D = this.L.draw.get(l.id), d = l.dirs && l.dirs[v.dir], p = D && D.dirs[v.dir];
    if (!p || !d || v.state === 'parked') return null;
    const last = d.stops.length - 1;
    let k, t = 0;
    if (v.state === 'layover') k = 0;
    else if (v.state === 'dwell') k = Math.min(v.next, last);
    else {
      const j = clamp(v.next, 1, last), s0 = d.stops[j - 1].s, s1 = d.stops[j].s;
      k = j - 1; t = s1 > s0 ? clamp((v.s - s0) / (s1 - s0), 0, 1) : 1;
    }
    const i0 = p.idx[p.at[k]], i1 = k < last ? p.idx[p.at[k + 1]] : i0, P = p.pts;
    if (i1 <= i0) {
      const j = Math.min(i0, P.length - 2), a = Math.atan2(P[j + 1][1] - P[j][1], P[j + 1][0] - P[j][0]);
      return { x: P[i0][0], y: P[i0][1], a, at: true };
    }
    let total = 0;
    for (let i = i0 + 1; i <= i1; i++) total += Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]);
    let want = total * t;
    for (let i = i0 + 1; i <= i1; i++) {
      const sl = Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]);
      if (want <= sl || i === i1) {
        const u = sl ? Math.min(1, want / sl) : 0;
        return { x: P[i - 1][0] + (P[i][0] - P[i - 1][0]) * u, y: P[i - 1][1] + (P[i][1] - P[i - 1][1]) * u, a: Math.atan2(P[i][1] - P[i - 1][1], P[i][0] - P[i - 1][0]), at: t === 0 };
      }
      want -= sl;
    }
    return null;
  },
  drawVehicles(c) {
    const out = [], r = Math.max(4.2, 3.5 / this.view.k);
    for (const l of this.L.lines) {
      if (this.focus != null && this.focus !== l.id) continue;
      for (const v of l.vehicles) {
        const p = this.where(l, v);
        if (!p) continue;
        // (a little to the right of the line, as they drive: the two directions pass each other)
        const side = r * 0.55, x = p.x - Math.sin(p.a) * side, y = p.y + Math.cos(p.a) * side;
        out.push({ l, v, x, y, a: p.a, r });
        const ca = Math.cos(p.a), sa = Math.sin(p.a);
        c.beginPath();
        c.moveTo(x + ca * r * 1.7, y + sa * r * 1.7);
        c.arc(x, y, r, p.a + 1.0, p.a - 1.0 + Math.PI * 2);
        c.closePath();
        c.fillStyle = l.color; c.fill();
        c.strokeStyle = '#1b2430'; c.lineWidth = Math.max(1.1, 1 / this.view.k); c.stroke();
        // how full: a white centre for empty, filling with the line's colour as it fills
        const full = clamp(v.load / VEHICLES[l.model].cap, 0, 1);
        c.beginPath(); c.arc(x, y, r * 0.5, 0, Math.PI * 2); c.fillStyle = `rgba(255,255,255,${0.95 - full * 0.95})`; c.fill();
      }
    }
    return out;
  },

  // ---------- pointing ----------
  pick(sx, sy) {
    if (!this.L) return null;
    const v = this.view, x = (sx - v.tx) / v.k, y = (sy - v.ty) / v.k, tol = 6 / v.k;
    let best = null, bd = Infinity;
    for (const q of this.vehicles || []) { const d = Math.hypot(q.x - x, q.y - y); if (d < q.r + tol && d < bd) { bd = d; best = { kind: 'vehicle', ...q }; } }
    if (best) return best;
    for (const b of this.L.badges) if (Math.abs(b.x - x) < b.w / 2 + 2 / v.k && Math.abs(b.y - y) < b.h / 2 + 2 / v.k) return { kind: 'line', l: b.l };
    for (const n of this.L.nodes) { const d = Math.hypot(n.x - x, n.y - y); if (d < n.ext + tol && d < bd) { bd = d; best = { kind: 'stop', n }; } }
    if (best) return best;
    for (const t of this.L.labels) if (x > t.r[0] && x < t.r[2] && y > t.r[1] && y < t.r[3]) return { kind: 'stop', n: t.n };
    return null;
  },
  hover() {
    const tip = $('#nm-tip');
    if (!this.mouse || this.drag) { tip.hidden = true; this.cv.style.cursor = this.drag ? 'grabbing' : ''; return; }
    const h = this.pick(this.mouse.x, this.mouse.y);
    this.cv.style.cursor = h ? 'pointer' : 'grab';
    if (!h) { tip.hidden = true; return; }
    const badge = (l) => `<span class="nmb ${l.mode}" style="background:${l.color}">${esc(l.name)}</span>`;
    let html;
    if (h.kind === 'vehicle') {
      const { l, v } = h, d = l.dirs[v.dir], T = VEHICLES[l.model], to = d.stops[d.stops.length - 1].ref.name;
      const at = (k) => esc(d.stops[clamp(k, 0, d.stops.length - 1)].ref.name);
      const where = v.state === 'layover' ? `waiting at ${at(0)} to leave` : v.state === 'dwell' ? `at ${at(v.next)}` : `next stop ${at(v.next)}`;
      html = `${badge(l)} <b>→ ${esc(to)}</b><br>${where}<br>${T.name} · ${Math.round(v.load)} / ${T.cap} on board`;
    } else if (h.kind === 'line') {
      const l = h.l;
      html = `${badge(l)} ${MODES[l.mode].icon} ${esc(Net.stops.get(l.stops[0]).name)} – ${esc(Net.stops.get(l.stops[l.stops.length - 1]).name)}<br><span class="dim">Click to open the line</span>`;
    } else {
      const n = h.n;
      html = `<b>${esc(n.name || 'Stop')}</b><br>${n.lines.map(badge).join(' ')}<br><span class="dim">Click to see it in the city</span>`;
    }
    if (tip.innerHTML !== html) tip.innerHTML = html;
    tip.hidden = false;
    tip.style.left = `${Math.min(this.mouse.x + 14, innerWidth - tip.offsetWidth - 8)}px`;
    tip.style.top = `${Math.min(this.mouse.y + 14, innerHeight - tip.offsetHeight - 8)}px`;
  },
  click(h) {
    if (!h) { if (this.pinned != null) { this.pinned = null; this.setFocus(null); } return; }
    if (h.kind === 'stop') { const st = h.n.stops[0]; this.toggle(false); App.flyTo({ x: st.x, y: st.y, z: st.z }, 500); App.openStop(st); }
    else { this.toggle(false); App.openLine(h.l); }
  },

  // the lines, listed beside the map, and the legend
  drawSide() {
    const L = this.L, b = (l) => `<span class="nmb ${l.mode}" style="background:${l.color}">${esc(l.name)}</span>`;
    const groups = [['tram', 'Trams'], ['trolley', 'Trolleybuses'], ['bus', 'Buses']];
    $('#nm-lines').innerHTML = L.lines.length
      ? groups.map(([m, title]) => {
        const ls = L.lines.filter((l) => l.mode === m);
        return ls.length ? `<div class="nm-sec">${title}</div>` + ls.map((l) => `<div class="nm-row" data-line="${l.id}">${b(l)}<span>${esc(Net.stops.get(l.stops[0]).name)} – ${esc(Net.stops.get(l.stops[l.stops.length - 1]).name)}</span>${l.down ? `<span class="nm-down" title="Not running: ${esc(l.down)}">⚠ stopped</span>` : ''}</div>`).join('') : '';
      }).join('') + '<div class="dim small nm-hint">Point at a line to pick it out; click to keep it.</div>'
      : `<div class="dim">No lines yet. Draw one with the <b>Line</b> tool${App.touch ? '' : ' (3)'}, and it appears here.</div>`;
    for (const r of document.querySelectorAll('#nm-lines [data-line]')) r.classList.toggle('on', +r.dataset.line === this.pinned);
  },
};
