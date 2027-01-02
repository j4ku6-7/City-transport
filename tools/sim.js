#!/usr/bin/env node
// Headless check of the simulation: loads a city, builds a few lines automatically, runs some days,
// prints what happened. No browser or 3D.   node tools/sim.js [city] [days]
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.join(__dirname, '..');
const city = process.argv[2] || 'zilina', days = +(process.argv[3] || 2);

const ctx = { window: {}, console, Math, Date, JSON, Map, Set, Float32Array, Float64Array, Int32Array, Uint8Array, Uint32Array,
  atob: (s) => Buffer.from(s, 'base64').toString('latin1'), localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, location: { protocol: 'file:' } };
ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
const load = (f) => vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
load(`data/${city}.js`);
for (const f of ['js/util.js', 'js/terrain.js', 'js/city.js', 'js/trains.js', 'js/signals.js', 'js/overhead.js', 'js/transit.js', 'js/game.js']) load(f);
vm.runInContext(`
  var Render = { removeVehicle() {}, recolor() {} };
  var UI = { toast(m) { if (globalThis.VERBOSE) console.log('  toast:', m.replace(/<[^>]+>/g, '')); } };
`, ctx);

const out = vm.runInContext(`(() => {
  const map = CITY_MAPS[${JSON.stringify(city)}];
  let t0 = Date.now();
  Terrain.load(map); City.load(map); City.buildDemand();
  console.log(map.name + ': loaded in ' + (Date.now() - t0) + ' ms; ' + City.edges.length + ' streets, ' + City.blds.length + ' buildings with people');
  const T = City.totals;
  console.log('  residents ' + Math.round(T.res) + ', jobs ' + Math.round(T.jobs) + ', shop ' + Math.round(T.shop) + ', school ' + Math.round(T.school) + ', visit ' + Math.round(T.visit) + ', tourist beds ' + Math.round(T.tour));
  t0 = Date.now();
  Game.init(map);
  console.log('  demand prepared in ' + (Date.now() - t0) + ' ms; trips per day: ' + Game.purposes.map((p) => p.key + ' ' + Math.round(p.total)).join(', '));
  if (Trains.stats) {
    const st = City.stations;
    console.log('  trains: ' + Trains.services.length + ' services, ' + Trains.deps.length + ' departures a day (railway graph ' + Trains.stats.vertices + ' points, ' + Trains.stats.exits + ' ways in, ' + Trains.stats.ms + ' ms); main station ' + st[Trains.main].name);
    for (const s of Trains.services) console.log('    ' + s.type + ' ' + s.name + (s.turn ? ' (turns back)' : '') + ': ' + s.dirs.map((d) => (d.geo.L / 1000).toFixed(1) + ' km, ' + (d.run ? Math.round(d.run / 60) + ' min' : 'same train') + ', stops ' + d.stops.map((x) => st[x.k].name + '@' + (d.times[x.k === undefined ? 0 : d.stops.indexOf(x)] !== undefined ? Math.round(d.times[d.stops.indexOf(x)] / 60) : '?')).join(', ')).join(' | '));
    const un = st.filter((s, k) => !Trains.served[k]).map((s) => s.name);
    if (un.length) console.log('    no trains at: ' + un.join(', '));
  } else console.log('  trains: none');
  // a few lines across the densest zones: stops every ~400 m along straight-ish routes
  const Z = [...City.zones].sort((a, b) => b.size - a.size);
  const spot = (x, z, mode) => { const ne = City.nearestEdge(x, z, 400, (e) => mode === 'tram' ? e.mainTram && Net.has.track(e) : e.mainRoad); if (ne) { x = ne.x; z = ne.z; } const s = Net.stopSpot(x, z, mode); return s.ok ? s : (s.stop || null); };
  const mk = (mode, model, ax, az, bx, bz, n) => {
    // route between the two ends first (trams: lay the track along it), then a stop about every 400 m along the way
    const end = (x, z) => { const ok = (e) => mode === 'tram' ? e.mainTram : e.mainRoad, ne = City.nearestEdge(x, z, 400, ok) || City.nearestEdge(x, z, 1500, ok); return ne && { e: ne.e, s: ne.s, x: ne.x, z: ne.z }; };
    const ea = end(ax, az), eb = end(bx, bz);
    if (!ea || !eb) { console.log('  no street at the ends'); return null; }
    const r = City.route(mode, ea, eb, Net.has);
    if (!r) { console.log('  no route'); return null; }
    if (mode === 'tram') { const es = r.map((p) => p.e), tc = Net.trackCost(es); Net.layTrack(es); Game.spend(tc, 'built'); console.log('  laid ' + Math.round(tc / TRACK_COST) + ' m of track'); }
    const a = spot(ea.x, ea.z, mode), b = spot(eb.x, eb.z, mode);
    if (!a || !b) { console.log('  no stop at the ends'); return null; }
    const pts = []; for (const p of r) for (const q of City.piecePoints(p.e, p.s0, p.s1)) pts.push(q);
    const P = new Polyline(pts), refs = [a];
    for (let s = 400; s < P.len - 200; s += 400) { const q = P.at(s); const sp = spot(q.x, q.z, mode); if (sp && !refs.some((x) => Math.hypot(x.x - sp.x, x.z - sp.z) < 200)) refs.push(sp); }
    if (!refs.some((x) => Math.hypot(x.x - b.x, x.z - b.z) < 150)) refs.push(b);
    const plan = Net.planLine(mode, refs, model);
    if (!plan.ok) { console.log('  plan failed: ' + plan.msg); return null; }
    const l = Net.addLine(plan, refs, model, n);
    const cost = plan.cost + n * VEHICLES[model].cost;
    Game.spend(cost, 'built');
    console.log('  line ' + l.name + ' ' + mode + ': ' + refs.length + ' stops, ' + (plan.dirs[0].len / 1000).toFixed(1) + ' km, cycle ' + Math.round(l.cycle / 60) + ' min, cost ' + Math.round(cost) + (plan.trackLen ? ', new track ' + Math.round(plan.trackLen) + ' m' : '') + (plan.wireLen ? ', new wire ' + Math.round(plan.wireLen) + ' m' : ''));
    console.log('    dirs ' + l.dirs.map((d) => (d.len / 1000).toFixed(2) + ' km').join(' / ') + ', ride ' + l.ride.map((r) => Math.round(r[r.length - 1] / 60) + ' min').join(' / ') + ', signals ' + l.dirs.map((d) => d.signals.length).join('/') + ', avg speed ' + l.dirs.map((d, i) => (d.len / (l.ride[i][l.ride[i].length - 1] - 28 * (d.stops.length - 1)) * 3.6).toFixed(0)).join('/') + ' km/h');
    return l;
  };
  const c = Z[0], W = Terrain.W, D = Terrain.D;
  mk('bus', 'solo', W * 0.12, c.z, W * 0.88, c.z, 5);
  mk('trolley', 'tb12', c.x, D * 0.12, c.x, D * 0.88, 5);
  mk('tram', Net.base() === 1000 ? 'flexity' : 'tram3', W * 0.2, D * 0.2, W * 0.8, D * 0.8, 4);
  console.log('  money after building: ' + Math.round(Game.money));
  for (let d = 0; d < ${days}; d++) {
    t0 = Date.now();
    while (!Game.dayOver && !Game.over) Game.update(1, 240);
    const S = Game.lastStats;
    console.log('day ' + Game.day + ' (' + ((Date.now() - t0) / 1000).toFixed(1) + ' s): trips ' + S.trips + ', transit ' + S.pt + ' (' + (100 * S.share).toFixed(1) + '%), car ' + S.car + ', walk ' + S.walk +
      ' | riders ' + S.riders + ', boardings ' + S.boardings + ', gave up ' + S.gaveUp + ', left behind ' + S.leftBehind +
      ' | wait ' + Math.round(S.waitN ? S.waitSum / S.waitN : 0) + ' s, happy ' + Math.round(S.happy || 0) + ', coverage ' + Math.round(S.coverage * 100) + '%, rep ' + Math.round(S.repEnd) +
      ' | income ' + Math.round(S.income) + ' (fares ' + Math.round(S.fares) + '), drivers ' + Math.round(S.drivers) + ', energy ' + Math.round(S.energy) + ', upkeep ' + Math.round(S.upkeep) + ' → profit ' + Math.round(S.income - S.costs) + ', bank ' + Math.round(Game.money));
    if (Trains.services.length) console.log('   trains: ' + S.trainIn + ' came in, ' + S.trainOut + ' left; still waiting ' + Trains.out.reduce((a, q) => a + q.length, 0) + ', still to come ' + Trains.bank.reduce((a, n) => a + n, 0) + ', on the map now ' + Trains.trains.length);
    for (const l of Net.lines) console.log('   line ' + l.name + ': riders ' + l.stats.riders + ', load ' + Math.round(100 * l.stats.loadSum / Math.max(1, l.stats.loadN)) + '%, full ' + l.stats.full + ', km ' + Math.round(l.stats.km) + ', profit ' + Math.round(l.stats.revenue - l.stats.cost));
    if (Game.over) { console.log('GAME OVER: ' + Game.over); break; }
    const save = JSON.stringify(Game.serialize());
    Game.nextDay();
    if (d === 0) {
      // round-trip the save
      const s = JSON.parse(save);
      Game.init(map); Game.restore(s);
      console.log('  save ' + (save.length / 1024).toFixed(1) + ' KB restored: ' + Net.lines.length + ' lines, ' + Net.stops.size + ' stops, day ' + Game.day + (Game.lost.length ? ', lost ' + Game.lost.join(', ') : ''));
    }
  }
})()`, ctx);
void out;
