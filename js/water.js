'use strict';
// Rivers and lakes as water rather than blue paint: a surface over the ground wherever the map has water, with
// ripples that drift downstream (each river flows the way its OpenStreetMap way is drawn), the sky reflected in it
// at a glancing angle, the sun glinting off it, light and see-through by the banks and darker where it's deep.
//
// prepare(map) works out where the water is from the map alone (bridges need to know, to keep their piers out of
// it); build() makes the surface: for each ground tile with water, a copy of that tile's ground, drawn with the
// water shader and cut to the water's outline by a mask.

const Water = {
  // the colour of the water by the bank and out in the middle, by city (the Aare is a glacier river: turquoise)
  COLORS: { bern: [0x4f9a96, 0x1d6270], lausanne: [0x5d9fb0, 0x1d5a78], innsbruck: [0x7aa9a4, 0x3a6f74],
            kosice: [0x75907a, 0x3b5a55], zilina: [0x6f948c, 0x315a5d] },
  DEFAULT: [0x6a8f8c, 0x2f5560],
  FLOW: 12,                       // metres per pixel of the flow map

  prepare(map) {
    const W = Terrain.W, D = Terrain.D;
    this.M = this.Dt = this.fl = this.U = null;
    // the mask: how much of each pixel is water (at most 2 m a pixel, and 4096 pixels across)
    const k = Math.min(0.5, 4096 / W, 4096 / D), cw = Math.ceil(W * k), ch = Math.ceil(D * k);
    const cv = document.createElement('canvas'); cv.width = cw; cv.height = ch;
    const g = cv.getContext('2d', { willReadFrequently: true });     // (drawn and read back on the CPU: much quicker)
    g.fillStyle = '#000'; g.fillRect(0, 0, cw, ch);
    g.scale(k, k);
    g.fillStyle = g.strokeStyle = '#fff'; g.lineCap = g.lineJoin = 'round';
    for (const [w, f] of map.waterLines || []) {
      g.lineWidth = w; g.beginPath(); g.moveTo(f[0] / 10, f[1] / 10);
      for (let i = 2; i < f.length; i += 2) g.lineTo(f[i] / 10, f[i + 1] / 10);
      g.stroke();
    }
    for (const [, ...rings] of map.water || []) {
      g.beginPath();
      for (const r of rings) { g.moveTo(r[0] / 10, r[1] / 10); for (let i = 2; i < r.length; i += 2) g.lineTo(r[i] / 10, r[i + 1] / 10); g.closePath(); }
      g.fill('evenodd');
    }
    const img = g.getImageData(0, 0, cw, ch).data, n = cw * ch, M = new Uint8Array(n);
    let any = false;
    for (let i = 0; i < n; i++) { M[i] = img[4 * i]; if (M[i]) any = true; }
    this.k = k; this.cw = cw; this.ch = ch; this.M = M; this.any = any;
    if (!any) return;
    // how far in from the bank each water pixel is (a chamfer distance, in thirds of a pixel), for the depth
    const big = 65000, Dt = new Uint16Array(n);
    for (let i = 0; i < n; i++) Dt[i] = M[i] >= 128 ? big : 0;
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
      const i = y * cw + x; if (!Dt[i]) continue;
      let d = Dt[i];
      if (x > 0) d = Math.min(d, Dt[i - 1] + 3);
      if (y > 0) { d = Math.min(d, Dt[i - cw] + 3); if (x > 0) d = Math.min(d, Dt[i - cw - 1] + 4); if (x < cw - 1) d = Math.min(d, Dt[i - cw + 1] + 4); }
      else d = Math.min(d, 3);
      Dt[i] = d;
    }
    for (let y = ch - 1; y >= 0; y--) for (let x = cw - 1; x >= 0; x--) {
      const i = y * cw + x; if (!Dt[i]) continue;
      let d = Dt[i];
      if (x < cw - 1) d = Math.min(d, Dt[i + 1] + 3);
      if (y < ch - 1) { d = Math.min(d, Dt[i + cw] + 3); if (x < cw - 1) d = Math.min(d, Dt[i + cw + 1] + 4); if (x > 0) d = Math.min(d, Dt[i + cw - 1] + 4); }
      Dt[i] = d;
    }
    this.Dt = Dt;
    // the flow: each river's direction, painted wide along it and then blurred, so it bends smoothly round its bends
    // and fills the river's whole width (B: how much of a river is there; lakes and ponds have none)
    const F = this.FLOW, fw = Math.ceil(W / F), fh = Math.ceil(D / F);
    const fc = document.createElement('canvas'); fc.width = fw; fc.height = fh;
    const fg = fc.getContext('2d', { willReadFrequently: true });
    fg.fillStyle = 'rgb(128,128,0)'; fg.fillRect(0, 0, fw, fh);
    fg.scale(1 / F, 1 / F); fg.lineCap = 'round';
    for (const [w, f] of map.waterLines || []) {
      if (w < 3) continue;
      fg.lineWidth = clamp(w * 3, 24, 160);
      for (let i = 0; i + 3 < f.length; i += 2) {
        const dx = f[i + 2] - f[i], dz = f[i + 3] - f[i + 1], L = Math.hypot(dx, dz);
        if (L < 1) continue;
        fg.strokeStyle = `rgb(${Math.round(128 + 127 * dx / L)},${Math.round(128 + 127 * dz / L)},${w >= 10 ? 255 : 150})`;
        fg.beginPath(); fg.moveTo(f[i] / 10, f[i + 1] / 10); fg.lineTo(f[i + 2] / 10, f[i + 3] / 10); fg.stroke();
      }
    }
    const fi = fg.getImageData(0, 0, fw, fh).data, fl = new Float32Array(fw * fh * 3);
    for (let i = 0; i < fw * fh; i++) { fl[3 * i] = fi[4 * i] / 127.5 - 1; fl[3 * i + 1] = fi[4 * i + 1] / 127.5 - 1; fl[3 * i + 2] = fi[4 * i + 2] / 255; }
    // (a box blur, twice, along x then along z: running sums, one channel at a time)
    const N = fw * fh, ch3 = [0, 1, 2].map((c) => { const a = new Float32Array(N); for (let i = 0; i < N; i++) a[i] = fl[3 * i + c]; return a; });
    const tmp = new Float32Array(N);
    const pass = (A, r, nA, nB, sA, sB) => {
      for (let a = 0; a < nA; a++) {
        const o = a * sA;
        let sum = 0, m = 0;
        for (let t = 0; t <= Math.min(nB - 1, r); t++) { sum += A[o + t * sB]; m++; }
        for (let b = 0; b < nB; b++) {
          tmp[o + b * sB] = sum / m;
          if (b + r + 1 < nB) { sum += A[o + (b + r + 1) * sB]; m++; }
          if (b - r >= 0) { sum -= A[o + (b - r) * sB]; m--; }
        }
      }
      A.set(tmp);
    };
    const blur = (r) => { for (const A of ch3) { pass(A, r, fh, fw, fw, 1); pass(A, r, fw, fh, 1, fw); } };
    blur(3);
    for (let i = 0; i < N; i++) for (let c = 0; c < 3; c++) fl[3 * i + c] = ch3[c][i];
    this.fw = fw; this.fh = fh; this.fl = fl;
  },

  // is (x, z) in the water (and how far from the bank, in metres)
  at(x, z) {
    if (!this.M) return 0;
    const i = Math.floor(x * this.k), j = Math.floor(z * this.k);
    if (i < 0 || j < 0 || i >= this.cw || j >= this.ch) return 0;
    return this.M[j * this.cw + i] >= 128 ? 1 : 0;
  },
  bankDist(x, z) {
    if (!this.Dt) return 0;
    const i = Math.floor(x * this.k), j = Math.floor(z * this.k);
    if (i < 0 || j < 0 || i >= this.cw || j >= this.ch) return 0;
    return this.Dt[j * this.cw + i] / 3 / this.k;
  },

  build(key) {
    const grp = new THREE.Group();
    grp.name = 'water';
    if (!this.any) return grp;
    const n = this.cw * this.ch, data = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) {
      data[4 * i] = this.M[i];
      data[4 * i + 1] = Math.min(255, Math.round(this.Dt[i] / 3 / this.k / 30 * 255));    // 30 m from the bank: deep
      data[4 * i + 3] = 255;
    }
    const mask = new THREE.DataTexture(data, this.cw, this.ch, THREE.RGBAFormat);
    mask.minFilter = mask.magFilter = THREE.LinearFilter; mask.needsUpdate = true;
    const fd = new Uint8Array(this.fw * this.fh * 4);
    for (let i = 0; i < this.fw * this.fh; i++) {
      for (let c = 0; c < 3; c++) fd[4 * i + c] = Math.round(clamp(c < 2 ? (this.fl[3 * i + c] + 1) * 127.5 : this.fl[3 * i + c] * 255, 0, 255));
      fd[4 * i + 3] = 255;
    }
    const flow = new THREE.DataTexture(fd, this.fw, this.fh, THREE.RGBAFormat);
    flow.minFilter = flow.magFilter = THREE.LinearFilter; flow.needsUpdate = true;
    const [sh, dp] = this.COLORS[key] || this.DEFAULT;
    this.U = {
      ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
      mask: { value: mask }, flowMap: { value: flow },
      sc: { value: new THREE.Vector4(this.k / this.cw, this.k / this.ch, 1 / (this.FLOW * this.fw), 1 / (this.FLOW * this.fh)) },
      time: { value: 0 },
      shallow: { value: new THREE.Color(sh) }, deep: { value: new THREE.Color(dp) },
      sky: { value: new THREE.Color(0xbcd7f0) }, sunDir: { value: new THREE.Vector3(0, 1, 0) }, sunCol: { value: new THREE.Color(0xffffff) },
      hemiSky: { value: new THREE.Color(0xffffff) }, hemiGround: { value: new THREE.Color(0x888888) },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.U, fog: true, transparent: true,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2,
      vertexShader: `
        varying vec3 vW;
        #include <fog_pars_vertex>
        void main() {
          vec4 w = modelMatrix * vec4(position, 1.0);
          vW = w.xyz;
          vec4 mvPosition = viewMatrix * w;
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }`,
      fragmentShader: `
        uniform sampler2D mask, flowMap;
        uniform vec4 sc;
        uniform float time;
        uniform vec3 shallow, deep, sky, sunDir, sunCol, hemiSky, hemiGround;
        varying vec3 vW;
        #include <fog_pars_fragment>
        float hash(vec2 p) { p = mod(p, 256.0); return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        // value noise and its slope
        vec3 noised(vec2 x) {
          vec2 i = floor(x), f = fract(x), u = f * f * (3.0 - 2.0 * f), du = 6.0 * f * (1.0 - f);
          float a = hash(i), b = hash(i + vec2(1.0, 0.0)), c = hash(i + vec2(0.0, 1.0)), d = hash(i + vec2(1.0, 1.0));
          return vec3(a + (b - a) * u.x + (c - a) * u.y + (a - b - c + d) * u.x * u.y, du * (vec2(b - a, c - a) + (a - b - c + d) * u.yx));
        }
        // the slope of the ripples at p (in metres), three sizes of them; on a river drawn out along the current
        // (dir: which way it flows, str: how much), as a current draws the surface into streaks
        vec2 ripples(vec2 p, vec2 dir, float str, float fine) {
          vec2 q = vec2(dot(p, dir), dot(p, vec2(-dir.y, dir.x)));
          q.x *= 1.0 - 0.6 * str;
          vec2 g = noised(q / 4.5).yz / 4.5 * 0.55;
          g += noised(q / 1.7 + 17.3).yz / 1.7 * 0.22;
          g += noised(q / 0.6 + 41.7).yz / 0.6 * 0.07 * fine;
          g.x *= 1.0 - 0.6 * str;
          return dir * g.x + vec2(-dir.y, dir.x) * g.y;
        }
        void main() {
          vec4 m = texture2D(mask, vW.xz * sc.xy);
          float a = smoothstep(0.25, 0.75, m.r);
          if (a < 0.01) discard;
          float depth = m.g;
          vec3 F = texture2D(flowMap, vW.xz * sc.zw).rgb;
          // the water moves with the river (a slow drift with the wind on still water); two layers of ripples, each
          // carried along for a while and then started again, faded in and out in turn so the restart never shows
          float str = clamp(F.b * 1.4, 0.0, 1.0);
          vec2 vel = mix(vec2(0.18, 0.11), (F.rg * 2.0 - 1.0) * 1.1, str), dir = length(vel) > 0.01 ? normalize(vel) : vec2(1.0, 0.0);
          float cyc = 3.0, ph0 = fract(time / cyc), ph1 = fract(time / cyc + 0.5), w0 = 1.0 - abs(1.0 - 2.0 * ph0);
          float dist = length(cameraPosition - vW), fine = clamp(1.0 - dist / 250.0, 0.0, 1.0);
          vec2 g = ripples(vW.xz - vel * ph0 * cyc, dir, str, fine) * w0 + ripples(vW.xz - vel * ph1 * cyc + 23.0, dir, str, fine) * (1.0 - w0);
          // calmer far off (where ripples would only flicker) and right by the bank
          g *= (0.55 + 0.45 * smoothstep(0.0, 0.15, depth)) / (1.0 + dist / 600.0);
          vec3 n = normalize(vec3(-g.x, 1.0, -g.y));
          vec3 V = normalize(cameraPosition - vW);
          // the water itself: light where it's shallow, its own colour where deep, lit by the sky and the sun
          vec3 body = mix(shallow, deep, smoothstep(0.0, 1.0, depth));
          vec3 light = mix(hemiGround, hemiSky, 0.5 + 0.5 * n.y) + sunCol * max(dot(n, sunDir), 0.0);
          body *= light;
          // and what it reflects: the sky, deeper overhead, paler towards the horizon
          vec3 R = reflect(-V, n); R.y = abs(R.y);
          vec3 refl = mix(sky * 1.08, sky * vec3(0.72, 0.82, 1.0), clamp(R.y * 1.5, 0.0, 1.0));
          float fres = 0.04 + 0.96 * pow(1.0 - max(dot(n, V), 0.0), 5.0);
          vec3 col = mix(body, refl, clamp(fres, 0.0, 0.9));
          float s = max(dot(R, sunDir), 0.0);
          col += sunCol * (pow(s, 240.0) * 2.5 + pow(s, 24.0) * 0.08);
          // stirred up and paler right by the bank
          col = mix(col, col * 1.06 + 0.035, (1.0 - smoothstep(0.0, 0.1, depth)) * 0.6);
          gl_FragColor = vec4(col, a * mix(0.82, 0.97, smoothstep(0.0, 0.25, depth)));
          #include <fog_fragment>
        }`,
    });
    this.material = mat;
    // a copy of each ground tile with water in it (sharing its geometry, so it follows the tile's level of detail)
    const c = Terrain.cell, k = this.k;
    for (const t of Terrain.tiles) {
      const x0 = Math.floor(t.i0 * c * k), x1 = Math.min(this.cw - 1, Math.ceil(t.i1 * c * k)), z0 = Math.floor(t.j0 * c * k), z1 = Math.min(this.ch - 1, Math.ceil(t.j1 * c * k));
      let has = false;
      for (let j = z0; j <= z1 && !has; j++) for (let i = x0; i <= x1; i++) if (this.M[j * this.cw + i]) { has = true; break; }
      if (!has) continue;
      t.water = new THREE.Mesh(t.mesh.geometry, mat);
      t.water.renderOrder = 1;
      grp.add(t.water);
    }
    return grp;
  },

  // each frame: time, and the light of the sky and the sun
  update(dt, App) {
    if (!this.U) return;
    const U = this.U;
    U.time.value = (U.time.value + dt) % 3000;
    U.sky.value.copy(App.scene.background);
    U.sunDir.value.copy(App.sun.position).sub(App.sun.target.position).normalize();
    U.sunCol.value.copy(App.sun.color).multiplyScalar(App.sun.intensity);
    U.hemiSky.value.copy(App.hemi.color).multiplyScalar(App.hemi.intensity);
    U.hemiGround.value.copy(App.hemi.groundColor).multiplyScalar(App.hemi.intensity);
  },
};
