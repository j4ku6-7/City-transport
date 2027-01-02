#!/usr/bin/env node
// Checks the track gauges: what track costs, which trams run where, saves old and new.   node tools/gaugetest.js [city]
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.join(__dirname, '..');
const city = process.argv[2] || 'bern';

const ctx = { window: {}, console, Math, Date, JSON, Map, Set, Float32Array, Float64Array, Int32Array, Uint8Array, Uint32Array,
  atob: (s) => Buffer.from(s, 'base64').toString('latin1'), localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, location: { protocol: 'file:' } };
ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
const load = (f) => vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
ctx.App = {};
load(`data/${city}.js`);
for (const f of ['js/util.js', 'js/terrain.js', 'js/city.js', 'js/trains.js', 'js/signals.js', 'js/overhead.js', 'js/transit.js', 'js/plans.js', 'js/game.js']) load(f);
vm.runInContext(`
  var Render = { removeVehicle() {}, recolor() {} };
  var UI = { toast(m) { if (globalThis.VERBOSE) console.log('  toast:', m.replace(/<[^>]+>/g, '')); } };
`, ctx);


vm.runInContext(`(() => {
  const ok = (what, v) => { console.log((v ? 'ok    ' : 'FAIL  ') + what); if (!v) globalThis.failed = true; };
  const map = CITY_MAPS[${JSON.stringify(city)}];
  Terrain.load(map); City.load(map); City.buildDemand(); Game.init(map); Game.money = 1e9;
  const own = Net.base(), other = 2435 - own, ownTram = own === 1000 ? 'combino' : 'forcity', otherTram = own === 1000 ? 'forcity' : 'combino';
  // two points about a kilometre apart, joined by streets trams can use (by real track, if the city has any)
  const real = City.edges.some((e) => e.track0), es = City.edges.filter((e) => e.mainTram && !e.tunnel && e.len > 30 && e.cls > 1 && !!e.track0 === real);
  const mid = (e) => { const p = e.poly.at(e.len / 2); return { e, s: e.len / 2, x: p.x, z: p.z }; };
  let a, b, r;
  for (const e of es) { a = mid(e); for (const f of es) { b = mid(f); const d = Math.hypot(a.x - b.x, a.z - b.z); if (d < 800 || d > 1200) continue; r = City.route('tram', a, b, Net.hasFor('tram', { layTrack: true })); if (r && r.every((q) => !real || q.e.track0) && City.route('tram', b, a, Net.hasFor('tram', { layTrack: true }))) break; r = null; } if (r) break; }
  ok('a test route', r);
  const E = [...new Set([...r, ...City.route('tram', b, a, Net.hasFor('tram', { layTrack: true }))].map((q) => q.e))], L = E.reduce((n, e) => n + e.len, 0);
  const plan = (m, x) => Net.planLine('tram', [a, b], m, x);
  ok('the other gauge has no way before it is laid', !plan(otherTram).ok);
  const had = E.filter((e) => Net.rails(e)).reduce((n, e) => n + e.len, 0), cost = Net.trackCost(E, other);
  ok('a third rail costs less than new track', Math.abs(cost - had * RAIL_COST - (L - had) * TRACK_COST) < 1);
  Net.layTrack(E, other);
  ok('nothing left to pay', Net.trackCost(E, other) === 0);
  const p = plan(otherTram);
  ok('the other gauge runs there now: ' + (p.msg || p.gauge), p.ok && p.gauge === other);
  ok('the city\\'s own trams ' + (real ? 'still run' : 'do not'), plan(ownTram).ok === real);
  Net.layTrack(E, own);
  const q = plan(ownTram), t3 = plan('t3'), t3o = plan('t3', { prefer: other });
  ok('both share the street', q.ok && q.gauge === own && E.every((e) => Net.rails(e) === ALL_GAUGES));
  ok('a T3 takes the own gauge, or the one its line has', t3.gauge === own && t3o.gauge === other);
  ok('planned track counts by gauge', (() => { Plans.list = [{ kind: 'track', gauge: other, edges: [es[0].id] }]; Plans.touch(); const v = Plans.trackPlanned(es[0], gaugeBit(other)) && !Plans.trackPlanned(es[0], gaugeBit(own)); Plans.reset(); return v; })());
  const l = Net.addLine(p, [a, b], otherTram, 2);
  ok('only the unused rail can go', Net.spareRails(E[0]) === (Net.track.get(E[0].id) & gaugeBit(own)));
  const save = JSON.stringify(Game.serialize()), rails = E.map((e) => Net.rails(e)).join();
  Game.init(map); Game.restore(JSON.parse(save));
  ok('a save keeps it all', Net.lines.length === 1 && Net.lines[0].model === otherTram && Net.lines[0].gauge === other && !Game.swapped.length && E.map((e) => Net.rails(e)).join() === rails);
  // as a save from before gauges, in which any tram ran on any track
  const old = JSON.parse(save); old.v = 5; delete old.gauges; for (const x of old.lines) delete x.gauge;
  Game.init(map); Game.restore(old);
  const g = Net.lines[0] && Net.lines[0].gauge;
  ok('an old save keeps its line and money: ' + (Game.swapped[0] || 'no swap'), Net.lines.length === 1 && Net.lines[0].n === 2 && Game.money === JSON.parse(save).money && VEHICLES[Net.lines[0].model].gauge.includes(g) && (real ? Game.swapped.length === 1 && g === own : !Game.swapped.length && g === other));
  void l;
})()`, ctx);
process.exitCode = ctx.failed ? 1 : 0;
