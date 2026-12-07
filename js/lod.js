// Level of detail: the city is cut into square tiles, and each tile's pieces are shown only while the camera is
// close enough for them to matter (lane markings up close, small buildings and trees within a few km, the streets'
// surfaces further out; beyond that the ground map already shows them). The ground itself is drawn coarser with
// distance (Terrain.updateLod).
const Lod = {
  TILE: 1000,                   // metres
  items: [],
  last: null,
  reset() { this.items = []; this.last = null; },
  tileOf(x, z) { return Math.floor(x / this.TILE) + ':' + Math.floor(z / this.TILE); },
  tileCentre(key) { const [i, j] = key.split(':').map(Number); return { x: (i + 0.5) * this.TILE, z: (j + 0.5) * this.TILE }; },
  // show obj while the camera is within `far` metres of the tile around (x, z) and no nearer than `near` (r: the
  // tile's half-diagonal)
  add(obj, x, z, far, near = 0, r = this.TILE * 0.71) {
    const y = Terrain.height(clamp(x, 0, Terrain.W), clamp(z, 0, Terrain.D));
    this.items.push({ obj, x, y, z, r, far, near });
    obj.visible = false;
  },
  dist(it, c) { return Math.hypot(Math.max(0, Math.hypot(c.x - it.x, c.z - it.z) - it.r), c.y - it.y); },
  // called every frame; does the work only when the camera has moved a little
  update(camera) {
    const c = camera.position, L = this.last;
    if (L && Math.abs(L.x - c.x) + Math.abs(L.y - c.y) + Math.abs(L.z - c.z) < 15 && !Terrain.lodPending) return;
    this.last = { x: c.x, y: c.y, z: c.z };
    for (const it of this.items) { const d = this.dist(it, c); it.obj.visible = d < it.far && d >= it.near; }
    Terrain.updateLod(c);
  },
};
