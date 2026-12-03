'use strict';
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
    this.fixBorders();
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
    this.fine = new Map();                                       // fine vertex (fj * fnx + fi) -> height
    this.fnx = (this.nx - 1) * this.F + 1; this.fnz = (this.nz - 1) * this.F + 1;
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
    const F = this.F, fc = this.cell / F;
    this.fixed = new Set();
    for (const id of this.fine.keys()) {
      const fi = id % this.fnx, fj = (id / this.fnx) | 0, i = Math.floor(fi / F), j = Math.floor(fj / F), oi = fi % F === 0, oj = fj % F === 0;
      // the cells this point touches
      const is = oi ? [i - 1, i] : [i], js = oj ? [j - 1, j] : [j];
      let all = true;
      for (const a of is) for (const b of js) if (!this.isR(a, b)) all = false;
      if (!all) { this.fine.set(id, this.coarse(fi * fc, fj * fc)); this.fixed.add(id); }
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
    const a = Math.floor(fx), b = Math.floor(fz), tx = fx - a, tz = fz - b, g = (p, q) => this.fine.get(q * this.fnx + p);
    if (tx + tz <= 1) { const h0 = g(a, b); return h0 + (g(a + 1, b) - h0) * tx + (g(a, b + 1) - h0) * tz; }
    const h3 = g(a + 1, b + 1);
    return h3 + (g(a, b + 1) - h3) * (1 - tx) + (g(a + 1, b) - h3) * (1 - tz);
  },

  // the ground surface over cells i0..i1-1, j0..j1-1 (refined cells with their fine points); uv(x, z) -> [u, v]
  surface(i0, j0, i1, j1, uv) {
    const nx = this.nx, c = this.cell, F = this.F, fc = c / F, w = i1 - i0 + 1;
    const pos = [], tex = [], nor = [], idx = [];
    const normal = (x, z, e) => {
      const dx = (this.height(x + e, z) - this.height(x - e, z)) / (2 * e), dz = (this.height(x, z + e) - this.height(x, z - e)) / (2 * e);
      const l = Math.hypot(dx, 1, dz); return [-dx / l, 1 / l, -dz / l];
    };
    const add = (x, y, z, n) => { pos.push(x, y, z); const t = uv(x, z); tex.push(t[0], t[1]); nor.push(n[0], n[1], n[2]); return pos.length / 3 - 1; };
    // plain grid points
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) add(i * c, this.H[j * nx + i], j * c, normal(i * c, j * c, c));
    const fineIdx = new Map();
    const fv = (fi, fj) => {
      const id = fj * this.fnx + fi;
      let v = fineIdx.get(id);
      if (v === undefined) {
        const x = fi * fc, z = fj * fc;
        v = add(x, this.fine.get(id), z, normal(x, z, this.fixed.has(id) ? c : fc));
        fineIdx.set(id, v);
      }
      return v;
    };
    for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) {
      if (this.R && this.R[j * (nx - 1) + i]) {
        for (let b = 0; b < F; b++) for (let a = 0; a < F; a++) {
          const fi = i * F + a, fj = j * F + b;
          const p = fv(fi, fj), q = fv(fi + 1, fj), d = fv(fi, fj + 1), e = fv(fi + 1, fj + 1);
          idx.push(p, d, q, q, d, e);
        }
      } else {
        const a = (j - j0) * w + (i - i0), b = a + 1, d = a + w, e = d + 1;
        idx.push(a, d, b, b, d, e);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(tex, 2));
    g.setIndex(pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
    return g;
  },

  // the ground, textured with the city map drawn by City.groundCanvas()
  buildMesh(texture) {
    const W = (this.nx - 1) * this.cell, D = (this.nz - 1) * this.cell;
    const g = this.surface(0, 0, this.nx - 1, this.nz - 1, (x, z) => [x / W, 1 - z / D]);
    this.geometry = g;
    const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ map: texture }));
    m.name = 'ground';
    return m;
  },

  // a square piece of the ground surface, (x0, z0) to (x0 + size, z0 + size), with its own 0..1 texture coordinates
  patchGeometry(x0, z0, size) {
    const c = this.cell, i0 = Math.max(0, Math.floor(x0 / c)), j0 = Math.max(0, Math.floor(z0 / c));
    const i1 = Math.min(this.nx - 1, Math.ceil((x0 + size) / c)), j1 = Math.min(this.nz - 1, Math.ceil((z0 + size) / c));
    return this.surface(i0, j0, i1, j1, (x, z) => [(x - x0) / size, 1 - (z - z0) / size]);
  },

  // the same surface, for a see-through overlay (demand map)
  overlayMesh(texture) {
    const m = new THREE.Mesh(this.geometry, new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }));
    m.renderOrder = 2;
    return m;
  },

  // walls round the edge of the map, so it looks like a model on a table
  buildSkirt() {
    const pos = [], base = -30, c = this.cell;
    const edge = (pts) => {
      for (let i = 0; i < pts.length - 1; i++) {
        const [x1, z1] = pts[i], [x2, z2] = pts[i + 1], y1 = this.height(x1, z1), y2 = this.height(x2, z2);
        pos.push(x1, y1, z1, x1, base, z1, x2, y2, z2, x2, y2, z2, x1, base, z1, x2, base, z2);
      }
    };
    const side = (fn, n) => { const a = []; for (let i = 0; i < n; i++) a.push(fn(i)); return a; };
    edge(side((i) => [i * c, 0], this.nx));
    edge(side((i) => [this.W - i * c, this.D], this.nx));
    edge(side((j) => [0, this.D - j * c], this.nz));
    edge(side((j) => [this.W, j * c], this.nz));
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
