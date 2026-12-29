'use strict';
// The 2.5 m points of refined ground, by id (fj * fnx + fi), as a Map would keep them (get, set, has, keys, size),
// but in blocks of F × F floats, one per 10 m cell that has any: millions of points in a few tens of megabytes.
class FineStore {
  constructor(fnx, fnz, F) {
    this.fnx = fnx; this.F = F; this.FF = F * F; this.bw = Math.ceil(fnx / F);
    this.slot = new Int32Array(this.bw * Math.ceil(fnz / F)).fill(-1);
    this.data = new Float32Array(this.FF * 1024).fill(NaN); this.block = new Int32Array(1024); this.n = 0; this.count = 0;
  }
  // the point's place in data (or -1, where no block has been made and make is false)
  atXY(fi, fj, make) {
    const F = this.F, bi = (fi / F) | 0, bj = (fj / F) | 0, k = bj * this.bw + bi;
    let s = this.slot[k];
    if (s < 0) {
      if (!make) return -1;
      s = this.slot[k] = this.n++;
      if (this.n > this.block.length) {
        const d = new Float32Array(this.data.length * 2).fill(NaN); d.set(this.data); this.data = d;
        const b = new Int32Array(this.block.length * 2); b.set(this.block); this.block = b;
      }
      this.block[s] = k;
    }
    return s * this.FF + (fj - bj * F) * F + (fi - bi * F);
  }
  getXY(fi, fj) { const a = this.atXY(fi, fj, false); if (a < 0) return undefined; const v = this.data[a]; return v === v ? v : undefined; }
  setXY(fi, fj, v) { const a = this.atXY(fi, fj, true); if (this.data[a] !== this.data[a]) this.count++; this.data[a] = v; return this; }
  get(id) { const fi = id % this.fnx; return this.getXY(fi, (id - fi) / this.fnx); }
  has(id) { return this.get(id) !== undefined; }
  set(id, v) { const fi = id % this.fnx; return this.setXY(fi, (id - fi) / this.fnx, v); }
  get size() { return this.count; }
  *keys() {
    const F = this.F, FF = this.FF;
    for (let s = 0; s < this.n; s++) {
      const k = this.block[s], bi = k % this.bw, bj = (k - bi) / this.bw;
      for (let q = 0; q < FF; q++) if (this.data[s * FF + q] === this.data[s * FF + q]) yield (bj * F + ((q / F) | 0)) * this.fnx + bi * F + (q % F);
    }
  }
}

// Real-world heightfield: x = metres east, z = metres south (from the NW corner),
// y = metres above the lowest point of the map (add map.minH for elevation a.s.l.).
const Terrain = {
  load(map) {
    this.map = map;
    this.nx = map.w; this.nz = map.h; this.cell = map.cell;
    const bin = atob(map.heights), n = this.nx * this.nz, H = new Float32Array(n);
    let max = 0;
    for (let i = 0; i < n; i++) {
      H[i] = (bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8)) * map.scale;
      if (H[i] > max) max = H[i];
    }
    this.H = H; this.maxY = max;
    this.W = (this.nx - 1) * this.cell;
    this.D = (this.nz - 1) * this.cell;
    this.fineReset();
    // measured detail where the map has it (laser terrain); otherwise smooth out the grid's sharpest folds
    this.measured = !!map.fine;
    if (map.fine) this.loadFine(map.fine); else this.refineCreases();
    this.fillPits(map);
    this.fixBorders();
  },

  // ---------- pits ----------
  // The laser sees the bare ground, holes and all: a building site's excavation, a shaft, a cellar left open, a
  // few metres across and many deep. Each such pit is filled to its rim, unless a street or a track goes down into
  // it (a cutting; a siding into a building site doesn't count) or a tunnel starts there. A pit is a point at least 3 m below all the ground 30 m round it; what
  // gets filled is what would hold water there, if that is no more than 2500 m².
  fillPits(map) {
    const c = this.cell, nx = this.nx, nz = this.nz, H = this.H, R = 3, ring = 16;
    this.pits = [];
    const seeds = [];
    for (let j = R; j < nz - R; j++) for (let i = R; i < nx - R; i++) {
      const k = j * nx + i, h = H[k];
      if (h > H[k - 1] || h > H[k + 1] || h > H[k - nx] || h > H[k + nx]) continue;      // (not a low point)
      if (H[k - R] - h < 3 || H[k + R] - h < 3 || H[k - R * nx] - h < 3 || H[k + R * nx] - h < 3) continue;
      let low = Infinity;
      for (let a = 0; a < ring && low - h > 3; a++) {
        const an = (a / ring) * Math.PI * 2;
        low = Math.min(low, this.coarse((i + R * Math.cos(an)) * c, (j + R * Math.sin(an)) * c));
      }
      if (low - h > 3 && !seeds.some((s) => Math.hypot(s.x - i * c, s.z - j * c) < 40)) seeds.push({ x: i * c, z: j * c });
    }
    if (!seeds.length) return;
    // what can't be filled: the streets and tracks, and the tunnels' mouths
    const polys = [], N = map.nodes || [];
    for (const [a, b, , flags, , , inner] of map.edges || []) polys.push([[N[2 * a], N[2 * a + 1], ...(inner || []), N[2 * b], N[2 * b + 1]], !!(flags & 4)]);
    for (const [fl, f] of map.rails || []) if (!(fl & 1) || fl & 2) polys.push([f, !!(fl & 2)]);      // (a siding can end in a building site)
    for (const [fl, f] of map.trams || []) polys.push([f, !!(fl & 2)]);
    const STEP = 2.5, HALF = 45, n = 2 * HALF / STEP + 1;
    for (const sd of seeds) {
      const x0 = sd.x - HALF, z0 = sd.z - HALF, h = new Float32Array(n * n), fill = new Float32Array(n * n).fill(Infinity);
      for (let b = 0; b < n; b++) for (let a = 0; a < n; a++) h[b * n + a] = this.height(clamp(x0 + a * STEP, 0, this.W), clamp(z0 + b * STEP, 0, this.D));
      // (filled from the edge of the window inwards, always over the lowest point reached so far)
      const Q = [], push = (v, k) => { Q.push([v, k]); let i = Q.length - 1; while (i) { const p = (i - 1) >> 1; if (Q[p][0] <= Q[i][0]) break; [Q[p], Q[i]] = [Q[i], Q[p]]; i = p; } };
      const pop = () => { const top = Q[0], last = Q.pop(); if (Q.length) { Q[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < Q.length && Q[l][0] < Q[m][0]) m = l; if (r < Q.length && Q[r][0] < Q[m][0]) m = r; if (m === i) break; [Q[m], Q[i]] = [Q[i], Q[m]]; i = m; } } return top; };
      for (let b = 0; b < n; b++) for (let a = 0; a < n; a++) if (!a || !b || a === n - 1 || b === n - 1) { fill[b * n + a] = h[b * n + a]; push(h[b * n + a], b * n + a); }
      while (Q.length) {
        const [v, k] = pop(), a = k % n, b = (k - a) / n;
        for (const [da, db] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const aa = a + da, bb = b + db;
          if (aa < 0 || bb < 0 || aa >= n || bb >= n) continue;
          const kk = bb * n + aa;
          if (fill[kk] !== Infinity) continue;
          fill[kk] = Math.max(h[kk], v); push(fill[kk], kk);
        }
      }
      let area = 0, depth = 0, bx0 = Infinity, bz0 = Infinity, bx1 = -Infinity, bz1 = -Infinity;
      for (let k = 0; k < n * n; k++) {
        const d = fill[k] - h[k];
        if (d < 0.3) continue;
        const x = x0 + (k % n) * STEP, z = z0 + Math.floor(k / n) * STEP;
        area += STEP * STEP; depth = Math.max(depth, d);
        bx0 = Math.min(bx0, x); bz0 = Math.min(bz0, z); bx1 = Math.max(bx1, x); bz1 = Math.max(bz1, z);
      }
      if (depth < 3 || area > 2500) continue;
      const wetAt = (x, z) => { const a = Math.round((x - x0) / STEP), b = Math.round((z - z0) / STEP); return a >= 0 && b >= 0 && a < n && b < n && fill[b * n + a] - h[b * n + a] >= 1; };
      let busy = false;
      const mx = (bx0 + bx1) / 2, mz = (bz0 + bz1) / 2, reach = 30 + (bx1 - bx0 + bz1 - bz0) / 4;
      for (const [f, tunnel] of polys) {
        const L = f.length;
        if (tunnel && (Math.hypot(f[0] / 10 - mx, f[1] / 10 - mz) < reach || Math.hypot(f[L - 2] / 10 - mx, f[L - 1] / 10 - mz) < reach)) { busy = true; break; }
        for (let i = 0; i + 3 < L && !busy; i += 2) {
          const ax = f[i] / 10, az = f[i + 1] / 10, bx = f[i + 2] / 10, bz = f[i + 3] / 10;
          if (Math.max(ax, bx) < bx0 - 3 || Math.min(ax, bx) > bx1 + 3 || Math.max(az, bz) < bz0 - 3 || Math.min(az, bz) > bz1 + 3) continue;
          const m = Math.ceil(Math.hypot(bx - ax, bz - az) / 2);
          for (let q = 0; q <= m; q++) if (wetAt(lerp(ax, bx, q / m), lerp(az, bz, q / m))) { busy = true; break; }
        }
        if (busy) break;
      }
      if (busy) continue;
      // filled: the grid's points, and the refined ground's, up to the level the water would stand at
      const at = (x, z) => { const a = clamp(Math.round((x - x0) / STEP), 0, n - 1), b = clamp(Math.round((z - z0) / STEP), 0, n - 1); return fill[b * n + a]; };
      for (let j = Math.max(0, Math.floor((bz0 - c) / c)); j <= Math.min(nz - 1, Math.ceil((bz1 + c) / c)); j++) {
        for (let i = Math.max(0, Math.floor((bx0 - c) / c)); i <= Math.min(nx - 1, Math.ceil((bx1 + c) / c)); i++) H[j * nx + i] = Math.max(H[j * nx + i], at(i * c, j * c));
      }
      const F = this.F, fc = c / F;
      for (let fj = Math.max(0, Math.floor(bz0 / fc) - 1); fj <= Math.min(this.fnz - 1, Math.ceil(bz1 / fc) + 1); fj++) {
        for (let fi = Math.max(0, Math.floor(bx0 / fc) - 1); fi <= Math.min(this.fnx - 1, Math.ceil(bx1 / fc) + 1); fi++) {
          const v = this.fine.getXY(fi, fj);
          if (v !== undefined) this.fine.setXY(fi, fj, Math.max(v, at(fi * fc, fj * fc)));
        }
      }
      this.pits.push({ x: (bx0 + bx1) / 2, z: (bz0 + bz1) / 2, area, depth });
    }
  },
  // the baked 2.5 m detail: which cells, and each new point's offset (cm) from the plain surface, in cell order
  loadFine(f) {
    const bits = atob(f.cells), cm = atob(f.cm), F = this.F, fc = this.cell / F, cw = this.nx - 1;
    let n = 0;
    for (let k = 0; k < this.R.length; k++) {
      if (!((bits.charCodeAt(k >> 3) >> (k & 7)) & 1)) continue;
      this.R[k] = 1;
      const i = k % cw, j = (k / cw) | 0;
      for (let b = 0; b <= F; b++) for (let a = 0; a <= F; a++) {
        const fi = i * F + a, fj = j * F + b, id = fj * this.fnx + fi;
        if (this.fine.has(id)) continue;
        let v = cm.charCodeAt(2 * n) | (cm.charCodeAt(2 * n + 1) << 8); n++;
        if (v > 32767) v -= 65536;
        this.fine.set(id, this.coarse(fi * fc, fj * fc) + v / 100);
      }
    }
  },

  inside(x, z) { return x >= 0 && z >= 0 && x <= this.W && z <= this.D; },
  elev(y) { return Math.round(y + this.map.minH); },

  // ---------- finer ground where it's needed ----------
  // The elevation data comes on a 10 m grid. Where that is too coarse (embankments up to bridges, sharp creases in
  // the hills) a cell is refined into F × F smaller cells, 2.5 m apart, with heights of their own. Where refined
  // ground meets plain cells, its edge follows the plain cell's edge exactly, so the surface has no cracks.
  F: 4,
  fineReset() {
    this.R = new Uint8Array((this.nx - 1) * (this.nz - 1));   // refined coarse cells
    this.fnx = (this.nx - 1) * this.F + 1; this.fnz = (this.nz - 1) * this.F + 1;
    this.fine = new FineStore(this.fnx, this.fnz, this.F);       // fine vertex (fj * fnx + fi) -> height
    this.fixed = new Set();                                      // fine vertices held to the plain grid's edge
  },
  // the plain 10 m surface (the two triangles per cell)
  coarse(x, z) {
    const c = this.cell, nx = this.nx, H = this.H;
    const fx = Math.min(Math.max(x / c, 0), nx - 1.0001);
    const fz = Math.min(Math.max(z / c, 0), this.nz - 1.0001);
    const i = fx | 0, j = fz | 0, tx = fx - i, tz = fz - j, k = j * nx + i;
    if (tx + tz <= 1) return H[k] + (H[k + 1] - H[k]) * tx + (H[k + nx] - H[k]) * tz;
    return H[k + nx + 1] + (H[k + nx] - H[k + nx + 1]) * (1 - tx) + (H[k + 1] - H[k + nx + 1]) * (1 - tz);
  },
  // a smooth (Catmull-Rom) reading of the grid between its points, for newly refined cells
  smooth(x, z) {
    const c = this.cell, nx = this.nx, nz = this.nz, H = this.H, fx = clamp(x / c, 0, nx - 1), fz = clamp(z / c, 0, nz - 1);
    const i = Math.min(nx - 2, Math.floor(fx)), j = Math.min(nz - 2, Math.floor(fz)), tx = fx - i, tz = fz - j;
    const i0 = Math.max(0, i - 1), i3 = Math.min(nx - 1, i + 2);
    const r = [0, 0, 0, 0];
    for (let q = 0; q < 4; q++) {
      const row = Math.min(nz - 1, Math.max(0, j - 1 + q)) * nx, p0 = H[row + i0], p1 = H[row + i], p2 = H[row + i + 1], p3 = H[row + i3];
      r[q] = p1 + 0.5 * tx * (p2 - p0 + tx * (2 * p0 - 5 * p1 + 4 * p2 - p3 + tx * (3 * (p1 - p2) + p3 - p0)));
    }
    const [p0, p1, p2, p3] = r;
    return p1 + 0.5 * tz * (p2 - p0 + tz * (2 * p0 - 5 * p1 + 4 * p2 - p3 + tz * (3 * (p1 - p2) + p3 - p0)));
  },
  // refine coarse cells (indices j * (nx - 1) + i); new fine points start on the smooth surface
  refine(cells) {
    const F = this.F, fc = this.cell / F, cw = this.nx - 1;
    for (const k of cells) {
      if (k < 0 || k >= this.R.length || this.R[k]) continue;
      this.R[k] = 1;
      const i = k % cw, j = (k / cw) | 0;
      for (let b = 0; b <= F; b++) for (let a = 0; a <= F; a++) {
        const fi = i * F + a, fj = j * F + b, id = fj * this.fnx + fi;
        if (!this.fine.has(id)) this.fine.set(id, this.smooth(fi * fc, fj * fc));
      }
    }
  },
  // every refined cell in a box of the map (plus `pad` cells round it)
  refineBox(x0, z0, x1, z1, pad = 1) {
    const c = this.cell, cw = this.nx - 1, out = [];
    const i0 = Math.max(0, Math.floor(x0 / c) - pad), i1 = Math.min(cw - 1, Math.floor(x1 / c) + pad);
    const j0 = Math.max(0, Math.floor(z0 / c) - pad), j1 = Math.min(this.nz - 2, Math.floor(z1 / c) + pad);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) out.push(j * cw + i);
    this.refine(out);
  },
  isR(i, j) { return i >= 0 && j >= 0 && i < this.nx - 1 && j < this.nz - 1 && this.R[j * (this.nx - 1) + i] === 1; },
  // hold the fine points on the border of refined ground to the plain surface
  fixBorders() {
    const F = this.F, fc = this.cell / F, st = this.fine, FF = F * F, cw = this.nx - 1, ch = this.nz - 1, R = this.R;
    // (past the map's edge there is no cell to match: the edge's points stay as shaped, not snapped back)
    const isR = (a, b) => a < 0 || b < 0 || a >= cw || b >= ch || R[b * cw + a] === 1;
    this.fixed = new Set();
    // (straight through the store's blocks: millions of points)
    for (let s = 0; s < st.n; s++) {
      const k = st.block[s], i = k % st.bw, j = (k - i) / st.bw;
      for (let q = 0; q < FF; q++) {
        const at = s * FF + q;
        if (st.data[at] !== st.data[at]) continue;
        const a = q % F, b = (q - a) / F, fi = i * F + a, fj = j * F + b;
        // the cells this point touches
        let all = isR(i, j);
        if (all && a === 0) all = isR(i - 1, j);
        if (all && b === 0) all = isR(i, j - 1) && (a !== 0 || isR(i - 1, j - 1));
        if (!all) { st.data[at] = this.coarse(fi * fc, fj * fc); this.fixed.add(fj * this.fnx + fi); }
      }
    }
  },
  // the height of fine point (fi, fj), or undefined
  fineAt(fi, fj) { return this.fine.get(fj * this.fnx + fi); },
  // raise fine point (fi, fj) to at least y (it must lie in refined ground)
  raiseFine(fi, fj, y) {
    const id = fj * this.fnx + fi, h = this.fine.get(id);
    if (h !== undefined && y > h) { this.fine.set(id, y); return true; }
    return false;
  },
  // a few cells refined where the 10 m grid folds sharply (ridges, valley floors, cuttings)
  refineCreases(limit = 0.7) {
    const nx = this.nx, nz = this.nz, H = this.H, cells = [], fold = new Float32Array(nx * nz);
    // how sharply the grid folds at each point
    for (let j = 1; j < nz - 1; j++) for (let i = 1; i < nx - 1; i++) {
      const k = j * nx + i;
      fold[k] = Math.max(Math.abs(H[k - 1] - 2 * H[k] + H[k + 1]), Math.abs(H[k - nx] - 2 * H[k] + H[k + nx]));
    }
    for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) {
      const k = j * nx + i;
      if (fold[k] > limit || fold[k + 1] > limit || fold[k + nx] > limit || fold[k + nx + 1] > limit) cells.push(j * (nx - 1) + i);
    }
    this.refine(cells);
    return cells.length;
  },

  height(x, z) {
    const c = this.cell;
    const i = Math.min(Math.max(Math.floor(x / c), 0), this.nx - 2), j = Math.min(Math.max(Math.floor(z / c), 0), this.nz - 2);
    if (!this.R || !this.R[j * (this.nx - 1) + i]) return this.coarse(x, z);
    // on the same split as the mesh, in the fine cell
    const F = this.F, fc = c / F;
    const fx = clamp(x / fc, i * F, (i + 1) * F - 0.0001), fz = clamp(z / fc, j * F, (j + 1) * F - 0.0001);
    const a = Math.floor(fx), b = Math.floor(fz), tx = fx - a, tz = fz - b, st = this.fine;
    const h0 = st.getXY(a, b), h1 = st.getXY(a + 1, b), h2 = st.getXY(a, b + 1), h3 = st.getXY(a + 1, b + 1);
    if (Terrain.splitPE(h0, h1, h2, h3)) {         // split along (a, b)-(a+1, b+1)
      return tx >= tz ? h0 + (h1 - h0) * tx + (h3 - h1) * tz : h0 + (h2 - h0) * tz + (h3 - h2) * tx;
    }
    if (tx + tz <= 1) return h0 + (h1 - h0) * tx + (h2 - h0) * tz;
    return h3 + (h2 - h3) * (1 - tx) + (h1 - h3) * (1 - tz);
  },

  // a refined cell is split along the diagonal whose ends are nearer in height, so a sharp step (a cut between two
  // roads at different levels) runs along the step rather than zig-zagging across it
  splitPE(h0, h1, h2, h3) { return Math.abs(h0 - h3) < Math.abs(h1 - h2); },

  // the ground surface over cells i0..i1-1, j0..j1-1 (refined cells with their fine points); uv(x, z) -> [u, v].
  // step > 1: only every step-th grid point, for far away (and no refined cells); plain: no refined cells;
  // fs: in refined cells only every fs-th fine point (2: 5 m instead of 2.5 m, a little further away).
  // skirt: a strip hanging that far down round the edge, to hide the cracks where it meets a piece drawn coarser or finer
  surface(i0, j0, i1, j1, uv, { step = 1, plain = false, skirt = 0, fs = 1 } = {}) {
    const nx = this.nx, c = this.cell, F = this.F, fc = c / F;
    const pos = [], tex = [], nor = [], idx = [];
    const normal = (x, z, e) => {
      const dx = (this.height(x + e, z) - this.height(x - e, z)) / (2 * e), dz = (this.height(x, z + e) - this.height(x, z - e)) / (2 * e);
      const l = Math.hypot(dx, 1, dz); return [-dx / l, 1 / l, -dz / l];
    };
    const add = (x, y, z, n) => { pos.push(x, y, z); const t = uv(x, z); tex.push(t[0], t[1]); nor.push(n[0], n[1], n[2]); return pos.length / 3 - 1; };
    // plain grid points (every step-th, and always the last)
    const cols = [], rows = [];
    for (let i = i0; i < i1; i += step) cols.push(i); cols.push(i1);
    for (let j = j0; j < j1; j += step) rows.push(j); rows.push(j1);
    const w = cols.length, H = this.H, nz = this.nz, n3 = [0, 0, 0];
    // normals straight from the grids (the slope between the neighbours either side)
    const gridNormal = (i, j) => {
      const ia = Math.max(0, i - step), ib = Math.min(nx - 1, i + step), ja = Math.max(0, j - step), jb = Math.min(nz - 1, j + step);
      const dx = (H[j * nx + ib] - H[j * nx + ia]) / ((ib - ia) * c), dz = (H[jb * nx + i] - H[ja * nx + i]) / ((jb - ja) * c);
      const l = Math.hypot(dx, 1, dz); n3[0] = -dx / l; n3[1] = 1 / l; n3[2] = -dz / l; return n3;
    };
    // (where a grid point is in refined ground, its fine height: the coarse drawing keeps to the graded streets)
    for (const j of rows) for (const i of cols) { const f = this.fine.getXY(i * F, j * F); add(i * c, f !== undefined ? f : H[j * nx + i], j * c, gridNormal(i, j)); }
    const fine = step === 1 && !plain && this.R;
    // the tile's fine points in flat arrays (one row and column of margin): heights, and their vertex once added
    const fmap = this.fine, fnx = this.fnx, LW = (i1 - i0) * F + 3, LH = (j1 - j0) * F + 3, fi0 = i0 * F - 1, fj0 = j0 * F - 1;
    let lh = null, li = null;
    if (fine) {
      lh = new Float32Array(LW * LH).fill(NaN); li = new Int32Array(LW * LH).fill(-1);
      for (let j = Math.max(0, j0 - 1); j < Math.min(nz - 1, j1 + 1); j++) for (let i = Math.max(0, i0 - 1); i < Math.min(nx - 1, i1 + 1); i++) {
        if (!this.R[j * (nx - 1) + i]) continue;
        for (let b = 0; b <= F; b++) for (let a = 0; a <= F; a++) {
          const fi = i * F + a, fj = j * F + b, li2 = fi - fi0, lj2 = fj - fj0;
          if (li2 >= 0 && lj2 >= 0 && li2 < LW && lj2 < LH) lh[lj2 * LW + li2] = fmap.get(fj * fnx + fi);
        }
      }
    }
    const fh = (fi, fj) => { const h = lh[(fj - fj0) * LW + fi - fi0]; return h === h ? h : this.height(fi * fc, fj * fc); };
    const fv = (fi, fj) => {
      const k = (fj - fj0) * LW + fi - fi0;
      let v = li[k];
      if (v < 0) {
        const x = fi * fc, z = fj * fc, id = fj * fnx + fi;
        let n;
        if (this.fixed.has(id)) n = normal(x, z, c);
        else {
          const dx = (fh(fi + 1, fj) - fh(fi - 1, fj)) / (2 * fc), dz = (fh(fi, fj + 1) - fh(fi, fj - 1)) / (2 * fc), l = Math.hypot(dx, 1, dz);
          n3[0] = -dx / l; n3[1] = 1 / l; n3[2] = -dz / l; n = n3;
        }
        v = li[k] = add(x, lh[k], z, n);
      }
      return v;
    };
    for (let r = 0; r < rows.length - 1; r++) for (let q = 0; q < w - 1; q++) {
      const i = cols[q], j = rows[r];
      if (fine && this.R[j * (nx - 1) + i]) {
        for (let b = 0; b < F; b += fs) for (let a = 0; a < F; a += fs) {
          const fi = i * F + a, fj = j * F + b;
          const p = fv(fi, fj), q2 = fv(fi + fs, fj), d = fv(fi, fj + fs), e = fv(fi + fs, fj + fs);
          if (this.splitPE(pos[3 * p + 1], pos[3 * q2 + 1], pos[3 * d + 1], pos[3 * e + 1])) idx.push(p, d, e, p, e, q2);
          else idx.push(p, d, q2, q2, d, e);
        }
      } else {
        const a = r * w + q, b = a + 1, d = a + w, e = d + 1;
        idx.push(a, d, b, b, d, e);
      }
    }
    if (skirt) {
      // the edge as drawn: plain points, and the fine points along refined cells' outer sides
      const F2 = fine ? F : 1;
      const edgePt = (gi, gj) => {                 // (gi, gj) in fine units: the fine vertex there, else the plain one, else none
        const v = li[(gj - fj0) * LW + gi - fi0];
        if (v >= 0) return v;
        if (gi % F === 0 && gj % F === 0) return (gj / F - j0) * w + (gi / F - i0);
        return undefined;
      };
      const ring = [];
      const side = (list) => { for (const v of list) if (v !== undefined && ring[ring.length - 1] !== v) ring.push(v); };
      if (F2 === 1) {
        const h = rows.length - 1, top = cols.map((_, q) => q), bot = cols.map((_, q) => h * w + q);
        side(top); side(rows.map((_, r) => r * w + w - 1)); side(bot.reverse()); side(rows.map((_, r) => r * w).reverse());
      } else {
        const run = (n0, n1) => { const a = []; for (let k = n0 * F; k <= n1 * F; k++) a.push(k); return a; };
        side(run(i0, i1).map((g) => edgePt(g, j0 * F)));
        side(run(j0, j1).map((g) => edgePt(i1 * F, g)));
        side(run(i0, i1).reverse().map((g) => edgePt(g, j1 * F)));
        side(run(j0, j1).reverse().map((g) => edgePt(i0 * F, g)));
      }
      const low = ring.map((v) => {
        const k = pos.length / 3;
        pos.push(pos[3 * v], pos[3 * v + 1] - skirt, pos[3 * v + 2]); tex.push(tex[2 * v], tex[2 * v + 1]); nor.push(nor[3 * v], nor[3 * v + 1], nor[3 * v + 2]);
        return k;
      });
      for (let k = 0; k < ring.length; k++) {
        const a = ring[k], b = ring[(k + 1) % ring.length], la = low[k], lb = low[(k + 1) % ring.length];
        idx.push(a, la, b, b, la, lb, a, b, la, b, lb, la);      // both faces: it's seen from whichever side the crack is on
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(tex, 2));
    g.setIndex(pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
    return g;
  },

  // ---------- the ground, in tiles drawn finer the closer they are ----------
  // Each Lod.TILE-metre tile is drawn at one of five levels: 0 every 4th grid point (40 m), 1 every other (20 m),
  // 2 the plain 10 m grid, 3 with its refined cells at 5 m, 4 at their full 2.5 m. Level 0 of every tile is built
  // at load; the finer ones the first time the camera comes near, a few milliseconds' worth per frame, nearest first.
  LEVELS: [Infinity, 7500, 3500, 2000, 800],     // metres from the camera within which each level is wanted
  LEVEL_OPTS: [{ step: 4, plain: true }, { step: 2, plain: true }, { step: 1, plain: true }, { fs: 2 }, { fs: 1 }],
  buildMesh(texture) {
    const W = this.W, D = this.D, c = this.cell, T = Math.round(Lod.TILE / c);
    this.uv = (x, z) => [x / W, 1 - z / D];
    this.material = new THREE.MeshLambertMaterial({ map: texture });
    // the sharper patch of map round the camera (setDetail) is drawn by the ground itself, in place of the map
    // there, rather than as a second copy of the ground on top
    const U = this.detailU = { detailMap: { value: null }, detailRect: { value: new THREE.Vector4(0, 0, 1, 0) } };
    this.material.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, U);
      sh.vertexShader = 'varying vec2 vWorldXZ;\n' + sh.vertexShader.replace('#include <project_vertex>',
        '#include <project_vertex>\n  vWorldXZ = (modelMatrix * vec4(transformed, 1.0)).xz;');
      sh.fragmentShader = 'uniform sampler2D detailMap;\nuniform vec4 detailRect;\nvarying vec2 vWorldXZ;\n' + sh.fragmentShader.replace('#include <map_fragment>', `
        #ifdef USE_MAP
          vec4 sampledDiffuseColor = texture2D(map, vUv);
          vec2 du = (vWorldXZ - detailRect.xy) / detailRect.z;
          if (detailRect.w > 0.5 && du.x >= 0.0 && du.x <= 1.0 && du.y >= 0.0 && du.y <= 1.0) sampledDiffuseColor = texture2D(detailMap, vec2(du.x, 1.0 - du.y));
          diffuseColor *= sampledDiffuseColor;
        #endif`);
    };
    const grp = new THREE.Group();
    grp.name = 'ground';
    this.tiles = [];
    for (let j0 = 0; j0 < this.nz - 1; j0 += T) for (let i0 = 0; i0 < this.nx - 1; i0 += T) {
      const i1 = Math.min(this.nx - 1, i0 + T), j1 = Math.min(this.nz - 1, j0 + T);
      // how far the 40 m drawing strays from the grid along the tile's sides: its skirt hangs that far and more
      let dev = 0, ysum = 0, yn = 0;
      for (let i = i0; i <= i1; i++) for (const j of [j0, j1]) {
        const a = i0 + Math.floor((i - i0) / 4) * 4, b = Math.min(i1, a + 4), t = b > a ? (i - a) / (b - a) : 0;
        dev = Math.max(dev, Math.abs(this.H[j * this.nx + i] - lerp(this.H[j * this.nx + a], this.H[j * this.nx + b], t)));
      }
      for (let j = j0; j <= j1; j++) for (const i of [i0, i1]) {
        const a = j0 + Math.floor((j - j0) / 4) * 4, b = Math.min(j1, a + 4), t = b > a ? (j - a) / (b - a) : 0;
        dev = Math.max(dev, Math.abs(this.H[j * this.nx + i] - lerp(this.H[a * this.nx + i], this.H[b * this.nx + i], t)));
      }
      for (let j = j0; j <= j1; j += 4) for (let i = i0; i <= i1; i += 4) { ysum += this.H[j * this.nx + i]; yn++; }
      const t = { i0, j0, i1, j1, x: (i0 + i1) / 2 * c, z: (j0 + j1) / 2 * c, y: ysum / yn, r: Math.hypot(i1 - i0, j1 - j0) * c / 2,
        skirt: dev + 12, geo: [null, null, null, null, null], level: 0, over: null, refined: false };
      for (let j = j0; j < j1 && !t.refined; j++) for (let i = i0; i < i1; i++) if (this.R[j * (this.nx - 1) + i]) { t.refined = true; break; }
      t.geo[0] = this.tileGeometry(t, 0);
      t.mesh = new THREE.Mesh(t.geo[0], this.material);
      grp.add(t.mesh); this.tiles.push(t);
    }
    this.lodPending = true;
    return grp;
  },
  tileGeometry(t, level) {
    return this.surface(t.i0, t.j0, t.i1, t.j1, this.uv, { ...this.LEVEL_OPTS[level], skirt: t.skirt });
  },
  // the level each tile should be at for a camera at c
  updateLod(c) {
    if (!this.tiles) return;
    const t0 = performance.now();
    const list = this.tiles.map((t) => ({ t, d: Lod.dist(t, c) })).sort((a, b) => a.d - b.d);
    this.lodPending = false;
    for (const { t, d } of list) {
      let want = 0;
      while (want < 4 && d < this.LEVELS[want + 1]) want++;
      if (want > 2 && !t.refined) want = 2;
      if (!t.geo[want]) {
        if (performance.now() - t0 < 10) t.geo[want] = this.tileGeometry(t, want);
        else this.lodPending = true;
      }
      // the finest built level up to the one wanted (a coarser one till the finer is ready)
      let l = want; while (!t.geo[l]) l--;
      if (l !== t.level) { t.level = l; t.mesh.geometry = t.geo[l]; if (t.over) t.over.geometry = t.geo[l]; if (t.water) t.water.geometry = t.geo[l]; }
      // let go of detail well out of range (a little past where it's wanted, so it isn't rebuilt back and forth)
      for (let v = 1; v <= 4; v++) if (t.geo[v] && l < v && d > this.LEVELS[v] * 1.4) { t.geo[v].dispose(); t.geo[v] = null; }
    }
  },

  // show tex over the square (x0, z0) to (x0 + size, z0 + size) of the ground, in place of the map (on: false hides it)
  setDetail(tex, x0, z0, size, on) {
    const U = this.detailU;
    U.detailMap.value = tex; U.detailRect.value.set(x0, z0, size, on && tex ? 1 : 0);
  },

  // the same surface, for a see-through overlay (demand map)
  overlayMesh(texture) {
    const mat = new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
    const grp = new THREE.Group();
    for (const t of this.tiles) { t.over = new THREE.Mesh(t.mesh.geometry, mat); t.over.renderOrder = 2; grp.add(t.over); }
    return grp;
  },

  // walls round the edge of the map, so it looks like a model on a table
  buildSkirt() {
    // (a point every fine step, as the ground's own edge has where it is refined, so there are no slits between)
    const pos = [], base = -30, c = this.cell / this.F;
    const edge = (pts) => {
      for (let i = 0; i < pts.length - 1; i++) {
        const [x1, z1] = pts[i], [x2, z2] = pts[i + 1], y1 = this.height(x1, z1), y2 = this.height(x2, z2);
        pos.push(x1, y1, z1, x1, base, z1, x2, y2, z2, x2, y2, z2, x1, base, z1, x2, base, z2);
      }
    };
    const side = (fn, n) => { const a = []; for (let i = 0; i < n; i++) a.push(fn(i)); return a; };
    edge(side((i) => [i * c, 0], this.fnx));
    edge(side((i) => [this.W - i * c, this.D], this.fnx));
    edge(side((j) => [0, this.D - j * c], this.fnz));
    edge(side((j) => [this.W, j * c], this.fnz));
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    return new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: 0x8a7f72, side: THREE.DoubleSide }));
  },

  // where a camera ray meets the ground (marching the heightfield), or null
  pick(ray) {
    const o = ray.origin, d = ray.direction;
    let t = 0, prev = null;
    const step = Math.max(4, this.cell * 0.6);
    for (let k = 0; k < 6000; k++) {
      const x = o.x + d.x * t, y = o.y + d.y * t, z = o.z + d.z * t;
      const inside = this.inside(x, z);
      if (inside && y <= this.height(x, z)) {
        if (prev === null) return { x, y: this.height(x, z), z };
        let a = prev, b = t;                 // refine between the last point above ground and this one
        for (let r = 0; r < 12; r++) {
          const m = (a + b) / 2, mx = o.x + d.x * m, mz = o.z + d.z * m;
          if (o.y + d.y * m <= this.height(mx, mz)) b = m; else a = m;
        }
        const fx = o.x + d.x * b, fz = o.z + d.z * b;
        return { x: fx, y: this.height(fx, fz), z: fz };
      }
      if (!inside && prev !== null && t > 1000) {
        // left the map after being over it
        if ((d.x > 0 && x > this.W) || (d.x < 0 && x < 0) || (d.z > 0 && z > this.D) || (d.z < 0 && z < 0)) return null;
      }
      if (inside) prev = t;
      t += step * (1 + t / 3000);
      if (y < -100 && d.y < 0) return null;
    }
    return null;
  },
};
