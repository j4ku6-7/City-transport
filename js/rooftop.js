'use strict';
// A picture on the roof of every building: a cute femboy, cartoon-drawn, each different. They are drawn here once
// into one sheet (hair, ears, outfit, socks, face and what each holds picked at random, so no two alike, and each
// also shown the other way round), and stand on their roofs turned always towards the camera.
const Rooftop = {
  COLS: 32, ROWS: 21,            // pictures across and down the sheet
  CW: 64, CH: 96,                // each picture's pixels on the sheet (drawn twice the size and shrunk)
  NEAR: 2500,                    // shown within this many metres of the camera, as the small buildings are
  group: null,

  init(scene, map) {
    this.group = null;
    if (!map.buildings || !map.buildings.length) return;
    const tex = new THREE.CanvasTexture(this.sheet());
    tex.anisotropy = 4;
    const mat = new THREE.MeshBasicMaterial({ map: tex, alphaTest: 0.5, side: THREE.DoubleSide });
    const cols = this.COLS.toFixed(1), cw = (this.CW / 2048).toFixed(6), ch = (this.CH / 2048).toFixed(6);
    mat.onBeforeCompile = (sh) => {
      // (which picture: its place on the sheet, and mirrored or not; turned about the upright towards the camera)
      sh.vertexShader = 'attribute vec2 pick;\n' + sh.vertexShader
        .replace('#include <uv_vertex>', `#include <uv_vertex>
          vec2 uu = vec2(pick.y > 0.5 ? 1.0 - uv.x : uv.x, uv.y);
          float col = mod(pick.x, ${cols}), row = floor(pick.x / ${cols});
          vUv = vec2((col + uu.x) * ${cw}, 1.0 - (row + 1.0 - uu.y) * ${ch});`)
        .replace('#include <project_vertex>', `
          vec3 c0 = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
          float sx = length(instanceMatrix[0].xyz), sy = length(instanceMatrix[1].xyz);
          vec3 tc = cameraPosition - c0; tc.y = 0.0; tc = normalize(tc + vec3(1e-4, 0.0, 0.0));
          vec3 wp = c0 + vec3(tc.z, 0.0, -tc.x) * transformed.x * sx + vec3(0.0, transformed.y * sy, 0.0);
          vec4 mvPosition = viewMatrix * vec4(wp, 1.0);
          gl_Position = projectionMatrix * mvPosition;`);
    };
    // one picture a building, on the middle of its roof, its size by the building's; handed out in turn so that
    // buildings near each other (near in the map's list) never share one
    const N = this.COLS * this.ROWS, byTile = new Map();
    m: for (let bi = 0; bi < map.buildings.length; bi++) {
      const b = map.buildings[bi], h = b[1] / 10, n = (b.length - 2) / 2;
      let A = 0, cx = 0, cz = 0, gy = 0;
      for (let i = 0; i < n; i++) {
        const x0 = b[2 + 2 * i] / 10, z0 = b[3 + 2 * i] / 10, j = (i + 1) % n, x1 = b[2 + 2 * j] / 10, z1 = b[3 + 2 * j] / 10, f = x0 * z1 - x1 * z0;
        A += f; cx += (x0 + x1) * f; cz += (z0 + z1) * f; gy += Terrain.height(x0, z0);
      }
      if (Math.abs(A) < 1e-3) continue m;
      cx /= 3 * A; cz /= 3 * A; A = Math.abs(A / 2); gy /= n;
      const w = clamp(Math.sqrt(A) * 0.32, 2.2, 9), k = Lod.tileOf(cx, cz);
      let t = byTile.get(k); if (!t) byTile.set(k, t = []);
      const pic = (bi * 7919) % (2 * N);
      t.push([cx, gy + h + 0.35 + w * 0.75, cz, w, pic % N, pic >= N ? 1 : 0]);
    }
    const geo = new THREE.PlaneGeometry(1, 1.5), M = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
    const g = this.group = new THREE.Group(); g.name = 'rooftop';
    for (const [k, list] of byTile) {
      const ig = geo.clone(), pick = new Float32Array(list.length * 2);
      list.forEach((it, i) => { pick[2 * i] = it[4]; pick[2 * i + 1] = it[5]; });
      ig.setAttribute('pick', new THREE.InstancedBufferAttribute(pick, 2));
      const mesh = new THREE.InstancedMesh(ig, mat, list.length);
      list.forEach((it, i) => mesh.setMatrixAt(i, M.compose(p.set(it[0], it[1], it[2]), q, s.set(it[3], it[3], 1))));
      mesh.frustumCulled = false;
      const c = Lod.tileCentre(k);
      g.add(mesh); Lod.add(mesh, c.x, c.z, this.NEAR);
    }
    scene.add(g);
  },

  // the sheet of pictures
  sheet() {
    const cv = document.createElement('canvas'); cv.width = cv.height = 2048;
    const out = cv.getContext('2d'), one = document.createElement('canvas'); one.width = this.CW * 2; one.height = this.CH * 2;
    const g = one.getContext('2d'), rnd = mulberry32(2024);
    for (let i = 0; i < this.COLS * this.ROWS; i++) {
      g.clearRect(0, 0, one.width, one.height);
      this.draw(g, rnd);
      out.drawImage(one, (i % this.COLS) * this.CW, Math.floor(i / this.COLS) * this.CH, this.CW, this.CH);
    }
    return cv;
  },

  // one picture, 128 × 192: a framed card, and on it him, standing, with his big head
  draw(g, rnd) {
    const pick = (a) => a[Math.floor(rnd() * a.length)];
    const fill = (c) => { g.fillStyle = c; g.fill(); };
    const rr = (x, y, w, h, r) => { g.beginPath(); if (g.roundRect) g.roundRect(x, y, w, h, r); else g.rect(x, y, w, h); };
    const ell = (x, y, rx, ry) => { g.beginPath(); g.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); };
    const PASTEL = ['#ffd6e8', '#d6e6ff', '#e6d6ff', '#d6fff0', '#fff0d6', '#fff9c4', '#ffe0f0', '#d0f4ff', '#f0ffd6', '#ffe4d6'];
    const CLOTH = ['#f8a5c2', '#a29bfe', '#74b9ff', '#81ecec', '#ffeaa7', '#fab1a0', '#ffffff', '#2d3436', '#e84393', '#6c5ce7', '#55efc4', '#fdcb6e', '#b2bec3', '#ff7675'];
    const bg = pick(PASTEL), hair = pick(['#f5d76e', '#3b2a20', '#8a5a3c', '#f4a7c0', '#b9a3e3', '#9ad3f5', '#f2f2f2', '#2b2b40', '#e0703c', '#c94f7c', '#7ed1a8', '#a0522d']);
    const skin = pick(['#ffe0cc', '#f6cfb0', '#e8b48f', '#c98e67', '#9c6646', '#fde7d9']);
    const style = pick(['bob', 'long', 'pony', 'messy', 'twin', 'short']), ears = pick(['cat', 'cat', 'fox', 'bunny', 'none', 'none']);
    const top = pick(['hoodie', 'sweater', 'cardigan', 'tee']), topC = pick(CLOTH), skirtC = pick(CLOTH), pattern = pick(['plain', 'plaid', 'pleats']);
    const socks = pick(['stripe', 'stripe', 'white', 'black', 'pink', 'none']), sockC = pick(['#ffffff', '#f8a5c2', '#a29bfe', '#2d3436', '#74b9ff']);
    const shoe = pick(['#ffffff', '#2d3436', '#f48fb1', '#90caf9', '#ffeaa7']), item = pick(['heart', 'boba', 'flower', 'star', 'none', 'wave']);
    const face = pick(['smile', 'wink', 'cat', 'open']), eyeC = pick(['#3b2a5a', '#2a4d7a', '#3d6b3a', '#7a3b5a', '#5a3b2a', '#c0392b']);
    const shade = (c, k) => { const n = parseInt(c.slice(1), 16), f = (v) => Math.round(clamp(v * k, 0, 255)); return `rgb(${f(n >> 16)},${f((n >> 8) & 255)},${f(n & 255)})`; };
    // the card: a white frame, the pastel, a few hearts and sparkles
    rr(2, 2, 124, 188, 16); fill('#ffffff');
    rr(8, 8, 112, 176, 12); fill(bg);
    for (let k = 0; k < 5; k++) {
      const x = 16 + rnd() * 96, y = 14 + rnd() * 50, r = 3 + rnd() * 3;
      g.fillStyle = shade(bg, 0.9); g.beginPath();
      if (rnd() < 0.5) { g.arc(x - r / 2, y, r / 2, Math.PI, 0); g.arc(x + r / 2, y, r / 2, Math.PI, 0); g.lineTo(x, y + r); g.closePath(); } else { for (let a = 0; a < 8; a++) { const rad = a % 2 ? r / 3 : r; g.lineTo(x + Math.cos(a * Math.PI / 4) * rad, y + Math.sin(a * Math.PI / 4) * rad); } g.closePath(); }
      g.fill();
    }
    // hair behind the head
    if (style === 'long') { rr(35, 40, 58, 70, 18); fill(hair); }
    if (style === 'twin') { ell(32, 84, 9, 22); fill(hair); ell(96, 84, 9, 22); fill(hair); }
    if (style === 'pony') { ell(95, 70, 9, 24); fill(hair); }
    // legs, socks, shoes
    for (const x of [52, 68]) {
      rr(x, 140, 9, 36, 3); fill(skin);
      if (socks !== 'none') {
        rr(x, 148, 9, 28, 2); fill(socks === 'white' ? '#ffffff' : socks === 'black' ? '#2d3436' : socks === 'pink' ? '#f8a5c2' : sockC);
        if (socks === 'stripe') { g.fillStyle = shade(sockC === '#ffffff' ? '#f8a5c2' : '#ffffff', 1); for (let y = 151; y < 175; y += 6) g.fillRect(x, y, 9, 2.5); }
      }
      ell(x + 4.5, 178, 7.5, 4.5); fill(shoe);
    }
    // the skirt
    g.beginPath(); g.moveTo(45, 120); g.lineTo(83, 120); g.lineTo(92, 147); g.lineTo(36, 147); g.closePath(); fill(skirtC);
    g.strokeStyle = shade(skirtC, 0.8); g.lineWidth = 1.5;
    if (pattern === 'pleats') for (let k = 0; k < 6; k++) { g.beginPath(); g.moveTo(49 + k * 6, 122); g.lineTo(42 + k * 9, 146); g.stroke(); }
    if (pattern === 'plaid') { for (let k = 0; k < 5; k++) { g.beginPath(); g.moveTo(47 + k * 8, 121); g.lineTo(41 + k * 11, 146); g.stroke(); } for (const y of [128, 138]) { g.beginPath(); g.moveTo(40, y); g.lineTo(88, y); g.stroke(); } }
    // the arms (one waving, if so), the hands, the top
    const wave = item === 'wave', sleeve = top === 'tee' ? skin : topC;
    rr(33, 88, 11, 34, 5); fill(sleeve); ell(38.5, 122, 5.5, 5); fill(skin);
    if (wave) { rr(84, 60, 11, 34, 5); fill(sleeve); ell(89.5, 58, 5.5, 5); fill(skin); } else { rr(84, 88, 11, 34, 5); fill(sleeve); ell(89.5, 122, 5.5, 5); fill(skin); }
    if (top === 'tee') { rr(32, 86, 13, 10, 4); fill(topC); if (!wave) { rr(83, 86, 13, 10, 4); fill(topC); } else { rr(83, 84, 13, 10, 4); fill(topC); } }
    if (top === 'sweater' || top === 'hoodie') { ell(38.5, 119, 6.5, 3.5); fill(topC); if (!wave) { ell(89.5, 119, 6.5, 3.5); fill(topC); } }   // (sweater paws)
    rr(58, 78, 12, 10, 3); fill(skin);
    if (top === 'hoodie') { ell(64, 87, 22, 8); fill(shade(topC, 0.85)); }
    rr(41, 84, 46, 40, 11); fill(topC);
    g.strokeStyle = shade(topC, 0.78); g.lineWidth = 1.5;
    if (top === 'hoodie') { g.beginPath(); g.moveTo(59, 88); g.lineTo(59, 100); g.moveTo(69, 88); g.lineTo(69, 100); g.stroke(); rr(52, 106, 24, 11, 4); g.stroke(); }
    if (top === 'sweater') for (let x = 45; x < 85; x += 4) { g.beginPath(); g.moveTo(x, 118); g.lineTo(x, 123); g.stroke(); }
    if (top === 'cardigan') { rr(58, 86, 12, 37, 3); fill('#ffffff'); g.fillStyle = shade(topC, 0.7); for (const y of [95, 104, 113]) { ell(56, y, 1.6, 1.6); g.fill(); } }
    if (top === 'tee') { ell(64, 100, 6, 6); fill(shade(topC, 0.82)); }
    // what he holds
    const hx = 38.5, hy = 118;
    if (item === 'heart') { g.beginPath(); g.arc(hx - 5, hy - 4, 5, Math.PI, 0); g.arc(hx + 5, hy - 4, 5, Math.PI, 0); g.lineTo(hx, hy + 9); g.closePath(); fill('#ff4d6d'); }
    if (item === 'boba') { g.beginPath(); g.moveTo(hx - 6, hy - 12); g.lineTo(hx + 6, hy - 12); g.lineTo(hx + 4.5, hy + 6); g.lineTo(hx - 4.5, hy + 6); g.closePath(); fill('#f3e0c7'); g.fillStyle = '#4a2c1a'; for (const [x, y] of [[-2, 3], [2, 3], [0, 0], [-3, 0], [3, 0]]) { ell(hx + x, hy + y, 1.3, 1.3); g.fill(); } rr(hx + 1, hy - 20, 2.5, 9, 1); fill('#ff7aa2'); }
    if (item === 'flower') { rr(hx - 1, hy - 4, 2, 14, 1); fill('#3fa34d'); g.fillStyle = pick(['#ff8fb1', '#fff176', '#ffffff', '#b39ddb']); for (let a = 0; a < 5; a++) { ell(hx + Math.cos(a * 1.257) * 4, hy - 8 + Math.sin(a * 1.257) * 4, 3, 3); g.fill(); } ell(hx, hy - 8, 2.2, 2.2); fill('#ffb300'); }
    if (item === 'star') { rr(hx - 1, hy - 4, 2, 14, 1); fill('#d1c4e9'); g.beginPath(); for (let a = 0; a < 10; a++) { const r = a % 2 ? 3 : 7.5; g.lineTo(hx + Math.sin(a * Math.PI / 5) * r, hy - 10 - Math.cos(a * Math.PI / 5) * r); } g.closePath(); fill('#ffd54f'); }
    // the head, the ears, the hair over it
    ell(64, 55, 27, 26); fill(skin);
    const ear = (sx) => {
      if (ears === 'cat' || ears === 'fox') {
        g.beginPath(); g.moveTo(64 + sx * 13, 33); g.lineTo(64 + sx * 24, ears === 'fox' ? 8 : 14); g.lineTo(64 + sx * 28, 40); g.closePath(); fill(hair);
        g.beginPath(); g.moveTo(64 + sx * 17, 33); g.lineTo(64 + sx * 23.5, ears === 'fox' ? 15 : 20); g.lineTo(64 + sx * 25, 36); g.closePath(); fill(ears === 'fox' ? '#ffffff' : '#ffb6c9');
      }
      if (ears === 'bunny') { g.save(); g.translate(64 + sx * 13, 26); g.rotate(sx * 0.2); ell(0, -10, 6, 16); fill('#ffffff'); ell(0, -10, 3, 11); fill('#ffc1d3'); g.restore(); }
    };
    ear(-1); ear(1);
    g.beginPath(); g.ellipse(64, 50, 29, 25, 0, Math.PI, 0); g.closePath(); fill(hair);
    g.beginPath(); g.moveTo(36, 48);
    for (let k = 0; k <= 6; k++) { const x = 36 + k * 9.3; g.quadraticCurveTo(x - 4.6, 44, x, k % 2 ? 56 : 52); }
    g.lineTo(93, 44); g.closePath(); fill(hair);
    if (style === 'bob' || style === 'long' || style === 'twin') { rr(34, 44, 9, style === 'bob' ? 32 : 40, 5); fill(hair); rr(85, 44, 9, style === 'bob' ? 32 : 40, 5); fill(hair); }
    if (style === 'messy') { g.beginPath(); g.moveTo(44, 32); g.lineTo(50, 20); g.lineTo(56, 30); g.lineTo(64, 18); g.lineTo(71, 30); g.lineTo(79, 21); g.lineTo(84, 33); g.closePath(); fill(hair); }
    if (style === 'short') { rr(36, 42, 6, 16, 3); fill(hair); rr(86, 42, 6, 16, 3); fill(hair); }
    if (style === 'pony' || style === 'twin') { ell(style === 'pony' ? 89 : 40, 44, 4, 4); fill(pick(['#ff7aa2', '#74b9ff', '#ffeaa7'])); }
    // the face
    const eye = (x, shut) => {
      if (shut) { g.strokeStyle = '#3b2a3a'; g.lineWidth = 2; g.beginPath(); g.arc(x, 60, 4, Math.PI * 1.1, Math.PI * 1.9); g.stroke(); return; }
      ell(x, 60, 4.2, 5.6); fill(eyeC); ell(x + 1.4, 57.8, 1.6, 1.8); fill('#ffffff');
    };
    eye(54, false); eye(74, face === 'wink');
    g.globalAlpha = 0.45; ell(47, 67, 5, 3); fill('#ff6b8b'); ell(81, 67, 5, 3); fill('#ff6b8b'); g.globalAlpha = 1;
    g.strokeStyle = '#5a2e3a'; g.lineWidth = 1.6; g.beginPath();
    if (face === 'cat') { g.moveTo(59, 68); g.quadraticCurveTo(61.5, 71, 64, 68); g.quadraticCurveTo(66.5, 71, 69, 68); g.stroke(); }
    else if (face === 'open') { g.arc(64, 68, 3.5, 0, Math.PI); g.closePath(); g.fillStyle = '#e8506e'; g.fill(); }
    else { g.arc(64, 66, 4, Math.PI * 0.15, Math.PI * 0.85); g.stroke(); }
  },
};
