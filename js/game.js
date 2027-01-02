'use strict';
// The simulation: people deciding how to travel, riders waiting and riding, money, reputation, weather, days.

const DAY_START = 5 * 3600, DAY_END = 24 * 3600;
const SPEED_1X = 60;                         // game seconds per real second at 1×
const MIN_REP = 15, DEBT_DAYS = 3, MAX_DEBT = 150000;
const SUBSIDY = 1.4;                         // the city pays this per passenger on top of the fare
const FARE_DEFAULT = 1.2;
const ACCESS = 600, EGRESS = 650, TRANSFER_WALK = 250;   // metres people will walk to, from and between stops
const WALK = 1.3;                            // m/s, with streets 25% longer than the straight line
const CAR_SHARE = 0.55;                      // share of trips where a car is at hand
const BETA = 0.14;                           // how sharply people pick the quicker way (per minute)
// what a ride is worth to them beside its time, in minutes: a point of a vehicle's comfort, and standing in a packed one
const COMFORT_MIN = 0.6, PACKED_MIN = 10;
// maps that have been enlarged: the box older saves were made on (south, west, north, east)
const OLD_BBOX = { kosice: [48.700, 21.228, 48.738, 21.285] };
// a point in metres from one map box's north-west corner, measured from another's
function reproject(x, z, from, to) {
  const kx = (b) => 111320 * Math.cos((b[0] + b[2]) / 2 * Math.PI / 180), KZ = 110574;
  const lon = from[1] + x / kx(from), lat = from[2] - z / KZ;
  return [(lon - to[1]) * kx(to), (to[2] - lat) * KZ];
}
const LEVELS = { Easy: { money: 800000, station: 3000 }, Hard: { money: 700000, station: 5000 }, Expert: { money: 600000, station: 9000 },
  Test: { money: 1e9, station: 3000, unlimited: true } };
// a copy of Košice to try things out in: the same city with money that never runs out, and no bankruptcy or
// council taking the contract away (its own save, apart from the real game's)
if (window.CITIES && CITIES.kosice) {
  CITIES['kosice-test'] = { ...CITIES.kosice, key: 'kosice-test', base: 'kosice', name: 'Košice (test)', level: 'Test',
    about: 'All of Košice with unlimited money and no bankruptcy: for trying out trams, track, lines and wires.' };
}
const WEATHER = {
  sun: { name: 'Sunny', icon: '☀️', walk: 1, car: 1, veh: 1, sky: 0xbcd7f0, fog: 9000 },
  cloud: { name: 'Cloudy', icon: '☁️', walk: 1.05, car: 1, veh: 1, sky: 0xc5ccd6, fog: 7000 },
  rain: { name: 'Rain', icon: '🌧️', walk: 1.4, car: 0.9, veh: 0.94, sky: 0x9aa5b2, fog: 4500, cong: 0.1 },
  snow: { name: 'Snow', icon: '🌨️', walk: 1.55, car: 0.8, veh: 0.85, sky: 0xd5dbe2, fog: 3000, cong: 0.15 },
};
// trip purposes: from what to what, trips per day per unit of origin, the hours they start, how far people go
const PURPOSES = [
  { key: 'work', from: 'res', to: 'jobs', rate: 0.42, peaks: [[7.2, 0.8, 1]], reach: 2200 },
  { key: 'home', from: 'jobs', to: 'res', rate: 0.42, of: 'res', peaks: [[16.2, 1.3, 1]], reach: 2200 },
  { key: 'school', from: 'res', to: 'school', rate: 0.1, peaks: [[7.4, 0.45, 1]], reach: 1500 },
  { key: 'school-home', from: 'school', to: 'res', rate: 0.1, of: 'res', peaks: [[14, 1.2, 1]], reach: 1500 },
  { key: 'errand', from: 'res', to: 'shopvisit', rate: 0.45, peaks: [[10.5, 2.2, 0.6], [17.5, 1.4, 0.4]], reach: 1400 },
  { key: 'errand-home', from: 'shopvisit', to: 'res', rate: 0.45, of: 'res', peaks: [[12.2, 2.2, 0.6], [19, 1.6, 0.4]], reach: 1400 },
  { key: 'tourist', from: 'tour', to: 'tourist', rate: 2.2, peaks: [[13, 3, 1]], reach: 2500 },
];

const Game = {
  // ---------- set-up ----------
  init(map) {
    this.map = map;
    this.level = LEVELS[map.level] || LEVELS.Easy;
    this.seed = 1234;
    this.rand = mulberry32(this.seed);
    this.money = this.level.money; this.day = 1; this.time = DAY_START; this.rep = 50; this.debtDays = 0;
    this.fare = FARE_DEFAULT; this.over = null; this.dayOver = false; this.nextVeh = 1;
    this.riders = 0; this.pending = []; this.history = [];
    this.happyEma = null;
    this.weather = { kind: 'sun', tomorrow: 'cloud' };
    this.warned = new Map();
    Net.reset();
    if (typeof Plans !== 'undefined') Plans.reset();
    if (typeof Trains !== 'undefined') Trains.init(map);
    this.prepareDemand();
    this.stats = this.newStats();
    this.tables = null; this.tableVersion = -1; this.tableHour = -1;
  },

  newStats() {
    return { trips: 0, pt: 0, car: 0, walk: 0, riders: 0, boardings: 0, fares: 0, subsidy: 0, drivers: 0, energy: 0, upkeep: 0, bought: 0, built: 0, sold: 0,
             happySum: 0, happyN: 0, gaveUp: 0, leftBehind: 0, waitSum: 0, waitN: 0, xfers: 0, crowded: 0, slow: 0, coverage: 0, repStart: this.rep,
             trainIn: 0, trainOut: 0 };
  },

  // origin and destination samplers for every purpose
  prepareDemand() {
    const Z = City.zones, B = City.blds, nZ = Z.length;
    const role = {
      res: (b) => b.res, jobs: (b) => b.jobs, school: (b) => b.school, shopvisit: (b) => b.shop + b.visit, tour: (b) => b.tour,
      tourist: (b) => b.visit * 2 + b.shop + b.tour * 0.3,
    };
    // per zone and role: which building
    this.zoneB = {};
    for (const r in role) this.zoneB[r] = Z.map((z) => makeCdf(z.b.map((i) => role[r](B[i]))));
    const zw = (r) => Z.map((z, k) => this.zoneB[r][k].total);
    this.purposes = PURPOSES.map((p) => {
      const ow = zw(p.from), dw = zw(p.to);
      const total = p.rate * (p.of ? zw(p.of).reduce((a, b) => a + b, 0) : ow.reduce((a, b) => a + b, 0));
      const dest = [], dI = [];
      for (let d = 0; d < nZ; d++) if (dw[d]) dI.push(d);
      const n = dI.length, DX = new Float64Array(n), DZ = new Float64Array(n), DW = new Float64Array(n), k = -1 / p.reach;
      dI.forEach((d, i) => { DX[i] = Z[d].x; DZ[i] = Z[d].z; DW[i] = dw[d]; });
      const idx = Int32Array.from(dI);
      // over the zones that draw this kind of trip only; .idx turns a pick back into a zone
      for (let o = 0; o < nZ; o++) {
        if (!ow[o]) { dest.push(null); continue; }
        const c = new Float64Array(n), ox = Z[o].x, oz = Z[o].z;
        let t = 0;
        for (let i = 0; i < n; i++) { const dx = DX[i] - ox, dz = DZ[i] - oz; t += DW[i] * Math.exp(k * Math.sqrt(dx * dx + dz * dz)); c[i] = t; }
        dest.push({ c, total: t, idx });
      }
      return { ...p, origin: makeCdf(ow), dest, total };
    });
    // the railway stations: arrivals into town and departures out of it
    const st = City.stations;
    if (st.length) {
      const sw = st.map((s) => (s.major ? 1 : 0.2));
      const swt = sw.reduce((a, b) => a + b, 0);
      const dw = Z.map((z, k) => this.zoneB.jobs[k].total + this.zoneB.shopvisit[k].total + this.zoneB.tour[k].total * 2);
      const dest = makeCdf(dw);
      const n = this.level.station * swt / Math.max(1, st.filter((s) => s.major).length || 1);
      this.purposes.push({ key: 'rail-in', station: 'in', stationCdf: makeCdf(sw), dest, total: n, peaks: [[7.6, 1.2, 0.5], [12, 3, 0.25], [17, 1.5, 0.25]] });
      this.purposes.push({ key: 'rail-out', station: 'out', stationCdf: makeCdf(sw), origin: dest, total: n, peaks: [[8.5, 1.5, 0.2], [13, 3, 0.3], [17.2, 1.5, 0.5]] });
    }
    for (const p of this.purposes) {
      // share of the day's trips starting in each minute: sum of Gaussian bumps, normalised over 5:00–24:00
      const prof = new Float64Array(24 * 60);
      let s = 0;
      for (let m = DAY_START / 60; m < DAY_END / 60; m++) {
        const h = m / 60;
        let v = 0;
        for (const [mu, sd, w] of p.peaks) v += w * Math.exp(-0.5 * ((h - mu) / sd) ** 2);
        prof[m] = v; s += v;
      }
      for (let m = 0; m < prof.length; m++) prof[m] /= s || 1;
      p.profile = prof;
    }
  },

  // ---------- clock ----------
  hour(t = this.time) { return t / 3600; },
  serviceHours(t = this.time) { return t >= DAY_START && t < DAY_END; },
  isPeak(t = this.time) { const h = t / 3600; return (h >= 6.25 && h < 9) || (h >= 14.5 && h < 18); },
  // how badly car traffic is clogging the streets now, 0..~0.7
  congestion(t = this.time) {
    const h = t / 3600, W = WEATHER[this.weather.kind];
    return 0.55 * Math.exp(-0.5 * ((h - 7.7) / 0.7) ** 2) + 0.5 * Math.exp(-0.5 * ((h - 16.6) / 1.1) ** 2) +
      (h > 9 && h < 20 ? 0.15 : 0.04) + (W.cong || 0);
  },
  weatherSpeed(mode) {
    const W = WEATHER[this.weather.kind];
    return mode === 'tram' ? 1 - (1 - W.veh) * 0.4 : W.veh;
  },
  carSpeed(t = this.time) { return 9.5 * WEATHER[this.weather.kind].car * (1 - 0.6 * Math.min(0.7, this.congestion(t))); },

  // ---------- spending ----------
  spend(amount, kind) {
    this.money -= amount;
    if (this.level.unlimited) this.money = Math.max(this.money, this.level.money);
    if (kind && this.stats[kind] !== undefined) this.stats[kind] += amount;
  },

  warn(key, msg, every = 2 * 3600) {
    const last = this.warned.get(key);
    if (last !== undefined && this.time - last < every && last <= this.time) return;
    this.warned.set(key, this.time);
    if (typeof UI !== 'undefined') UI.toast(msg);
  },

  // ---------- journey planning: for every zone, the quickest way from every stop ----------
  // dist[stop] = seconds to the zone; next[stop] = the line-direction to board (line id * 2 + dir), -1 = walk there, -2 = walk to stop alt[stop]
  rebuildTables() {
    const stops = Net.stopList(), S = stops.length;
    stops.forEach((s, i) => { s.idx = i; });
    this.stopArr = stops;
    // stops on a coarse grid, for "which stops are near"
    const G = 200, grid = new Map();
    stops.forEach((s, i) => { const k = Math.floor(s.x / G) * 10000 + Math.floor(s.z / G); let l = grid.get(k); if (!l) grid.set(k, l = []); l.push(i); });
    this.stopGrid = { G, grid };
    // line-directions in service
    const LD = [];
    for (const line of Net.lines) {
      const n = Math.max(Line.target(line), Game.serviceHours() ? 0 : line.n);
      if (!n || !line.dirs) continue;
      const head = Line.headway(line, n);
      for (const dir of [0, 1]) {
        const d = line.dirs[dir];
        LD.push({ code: line.id * 2 + dir, line, dir, stops: d.stops.map((q) => q.ref.idx), ride: line.ride[dir],
                  wait: Math.min(head / 2, 900) + 60 });
      }
    }
    const at = stops.map(() => []);
    LD.forEach((ld, li) => ld.stops.forEach((si, j) => at[si].push(li, j)));
    const walkN = stops.map((s) => this.stopsNear(s.x, s.z, TRANSFER_WALK).filter(([j]) => j !== s.idx));
    const tables = new Array(City.zones.length).fill(null);
    if (S && LD.length) {
      for (const zn of City.zones) {
        if (!zn.res && !zn.jobs && !zn.shop && !zn.school && !zn.visit && !zn.tour) continue;
        const near = this.stopsNear(zn.x, zn.z, EGRESS);
        if (!near.length) continue;
        const dist = new Float32Array(S).fill(Infinity), next = new Int32Array(S).fill(-3), alt = new Int32Array(S).fill(-1);
        const heap = new Heap();
        for (const [i, d] of near) { const t = d * 1.25 / WALK; if (t < dist[i]) { dist[i] = t; next[i] = -1; heap.push(t, i); } }
        const done = new Uint8Array(S);
        while (heap.size) {
          const sp = heap.pop();
          if (done[sp]) continue;
          done[sp] = 1;
          const ds = dist[sp], a = at[sp];
          for (let k = 0; k < a.length; k += 2) {
            const ld = LD[a[k]], j = a[k + 1];
            for (let i = 0; i < j; i++) {
              const si = ld.stops[i];
              const c = ds + ld.wait + 60 + (ld.ride[j] - ld.ride[i]);
              if (c < dist[si]) { dist[si] = c; next[si] = ld.code; alt[si] = sp; heap.push(c, si); }
            }
          }
          for (const [j, d] of walkN[sp]) {
            const c = ds + d * 1.25 / WALK + 60;
            if (c < dist[j]) { dist[j] = c; next[j] = -2; alt[j] = sp; heap.push(c, j); }
          }
        }
        tables[zn.id] = { dist, next, alt };
      }
    }
    this.tables = tables;
    this.LD = LD;
    this.tableVersion = Net.version;
    this.tableHour = Math.floor(this.time / 3600) + (this.isPeak() ? 100 : 0);
    // a moved or closed line: waiting riders re-plan
    for (const st of stops) {
      for (const [code, q] of st.q) {
        if (LD.some((ld) => ld.code === code)) continue;
        st.q.delete(code);
        for (const r of q) this.atStop(r, st, true);
      }
    }
    this.computeCoverage();
  },

  stopsNear(x, z, r) {
    const out = [], g = this.stopGrid, G = g.G, R = Math.ceil(r / G), ci = Math.floor(x / G), cj = Math.floor(z / G);
    for (let i = ci - R; i <= ci + R; i++) for (let j = cj - R; j <= cj + R; j++) {
      const l = g.grid.get(i * 10000 + j);
      if (!l) continue;
      for (const k of l) { const s = this.stopArr[k], d = Math.hypot(s.x - x, s.z - z); if (d <= r) out.push([k, d]); }
    }
    return out;
  },

  // residents within 400 m of a stop with a vehicle at least every 20 minutes
  computeCoverage() {
    const good = this.stopArr.filter((s) => Net.lines.some((l) => l.stops.includes(s.id) && Line.headway(l, Math.max(1, Line.target(l, 8 * 3600))) <= 1200));
    const G = 200, grid = new Map();
    for (const s of good) { const k = Math.floor(s.x / G) * 10000 + Math.floor(s.z / G); let l = grid.get(k); if (!l) grid.set(k, l = []); l.push(s); }
    let cov = 0, all = 0;
    for (const b of City.blds) {
      if (!b.res) continue;
      all += b.res;
      const ci = Math.floor(b.x / G), cj = Math.floor(b.z / G);
      let ok = false;
      for (let i = ci - 2; i <= ci + 2 && !ok; i++) for (let j = cj - 2; j <= cj + 2 && !ok; j++) {
        const l = grid.get(i * 10000 + j);
        if (l) for (const s of l) if (Math.hypot(s.x - b.x, s.z - b.z) <= 400) { ok = true; break; }
      }
      if (ok) cov += b.res;
    }
    this.coverage = all ? cov / all : 0;
  },

  // ---------- people deciding how to travel ----------
  generate(dt) {
    if (!this.tables) return;
    const m = Math.floor(this.time / 60);
    for (const p of this.purposes) {
      const want = p.total * (p.profile[m] || 0) * dt / 60;
      let n = Math.floor(want); if (this.rand() < want - n) n++;
      for (let k = 0; k < n; k++) this.trip(p);
    }
  },

  pickB(roleKey, zone) {
    const cdf = this.zoneB[roleKey][zone];
    if (!cdf || !cdf.total) return null;
    return City.blds[City.zones[zone].b[sampleCdf(cdf, this.rand())]];
  },

  // a train has come in at station k with n people for the town on it: off they go
  trainArrival(k, n) {
    const p = this.purposes && this.purposes.find((q) => q.station === 'in');
    if (!p) return;
    this.stats.trainIn += n;
    for (let i = 0; i < n; i++) this.trip(p, k);
  },
  trainDeparture(k, n) { this.stats.trainOut += n; },

  // a trip starts (at: the station someone arriving by train got off at)
  trip(p, at) {
    const R = this.rand;
    let ox, oz, oz2, dz2, dx, dzz, si = -1;
    if (p.station === 'in') {
      si = at !== undefined ? at : sampleCdf(p.stationCdf, R());
      // (where trains call, people arrive with the next one)
      if (at === undefined && typeof Trains !== 'undefined' && Trains.hold(si)) return;
      const s = City.stations[si];
      ox = s.x; oz = s.z;
      const dz = sampleCdf(p.dest, R()), b = this.pickB(R() < 0.5 ? 'jobs' : 'shopvisit', dz) || this.pickB('jobs', dz) || this.pickB('shopvisit', dz) || this.pickB('tour', dz);
      if (!b) return;
      dx = b.x; dzz = b.z; dz2 = dz; oz2 = s.zone;
    } else if (p.station === 'out') {
      const o = sampleCdf(p.origin, R()), b = this.pickB('jobs', o) || this.pickB('shopvisit', o) || this.pickB('tour', o);
      if (!b) return;
      si = sampleCdf(p.stationCdf, R());
      const s = City.stations[si];
      ox = b.x; oz = b.z; dx = s.x; dzz = s.z; dz2 = s.zone; oz2 = o;
    } else {
      const o = sampleCdf(p.origin, R()), cdf = p.dest[o];
      if (!cdf || !cdf.total) return;
      const d = cdf.idx[sampleCdf(cdf, R())];
      const role = p.to === 'shopvisit' ? 'shopvisit' : p.to;
      const bo = this.pickB(p.from, o), bd = this.pickB(role, d);
      if (!bo || !bd) return;
      ox = bo.x; oz = bo.z; dx = bd.x; dzz = bd.z; dz2 = d; oz2 = o;
    }
    void oz2;
    this.stats.trips++;
    const dist = Math.hypot(dx - ox, dzz - oz);
    const W = WEATHER[this.weather.kind];
    const walkT = dist * 1.3 / WALK;
    // transit: the best stop within reach of the start
    let pt = Infinity, from = null;
    const tbl = this.tables[dz2];
    if (tbl && dist > 350) {
      for (const [i, d] of this.stopsNear(ox, oz, ACCESS)) {
        if (tbl.next[i] < 0) continue;            // from here you'd just walk
        const t = d * 1.25 / WALK + tbl.dist[i];
        if (t < pt) { pt = t; from = i; }
      }
    }
    const tourist = p.key === 'tourist' || p.station;
    const carOk = !tourist && R() < CAR_SHARE;
    const carT = 180 + dist * 1.4 / this.carSpeed() + 60 * this.map.carPain * (2 + 9 * City.zones[dz2].density);
    const fareMin = this.fare * (tourist ? 2 : 5);
    const uWalk = -(walkT / 60) * 1.25 * W.walk - (walkT > 1800 ? (walkT - 1800) / 60 : 0);
    const uCar = carOk ? -(carT / 60 + dist / 1000 * 0.25 * 5 + 3) : -Infinity;
    const uPt = from !== null ? -(pt / 60 * (0.9 + 0.1 * W.walk) + fareMin + this.rideCost(tbl, from)) + (this.rep - 50) / 8 : -Infinity;
    const m = Math.max(uWalk, uCar, uPt);
    const eW = Math.exp(BETA * (uWalk - m)), eC = Math.exp(BETA * (uCar - m)), eP = Math.exp(BETA * (uPt - m));
    const r = R() * (eW + eC + eP);
    // (leaving by train: at the station when they'd get there, by whichever way they go)
    if (p.station === 'out' && typeof Trains !== 'undefined') Trains.toStation(si, this.time + (r < eP ? pt : r < eP + eC ? carT : walkT));
    if (r < eP) {
      this.stats.pt++;
      const st = this.stopArr[from], acc = Math.hypot(st.x - ox, st.z - oz) * 1.25 / WALK;
      const rider = { Z: dz2, dx, dz: dzz, t0: this.time, wait: 0, xfers: -1, crowd: 0, comfort: 0, rides: 0, paid: false,
                      car: Math.min(carOk ? carT : Infinity, walkT, isFinite(carT) ? carT : walkT), pat: 1200 + R() * 900 };
      this.later(this.time + acc, rider, st);
    } else if (r < eP + eC) this.stats.car++;
    else this.stats.walk++;
  },

  // what puts people off the line they'd take from stop i, or draws them to it, in minutes: the vehicles that go by full
  // before the queue there is through, how packed they have been on the way, and how comfortable they are
  rideCost(tbl, i) {
    if (tbl.next[i] === -2) i = tbl.alt[i];
    const code = tbl.next[i], line = code >= 0 && Net.lines.find((l) => l.id === code >> 1);
    if (!line) return 0;
    const st = this.stopArr[i], to = this.stopArr[tbl.alt[i]], T = VEHICLES[line.model], stops = line.dirs[code & 1].stops;
    const k = stops.findIndex((s) => s.ref === st), q = st.q.get(code);
    if (k < 0) return 0;
    let packed = 0;
    for (let j = k; j < stops.length - 1 && stops[j].ref !== to; j++) packed = Math.max(packed, stops[j].load || 0);
    const room = Math.max(T.cap * 0.05, stops[k].room === undefined ? T.cap : stops[k].room);
    const full = Math.floor((q ? q.length : 0) / room);
    return full * Line.headway(line) / 60 + clamp((packed - 0.6) / 0.4, 0, 1) * PACKED_MIN - T.comfort * COMFORT_MIN;
  },

  // riders walking to a stop appear there later
  later(t, r, st) { this.pending.push([t, r, st]); },
  releasePending() {
    if (!this.pending.length) return;
    const keep = [];
    for (const it of this.pending) {
      if (it[0] <= this.time) { if (this.stops_ok(it[2])) this.atStop(it[1], it[2]); else this.finish(it[1], 0, true); }
      else keep.push(it);
    }
    this.pending = keep;
  },
  stops_ok(st) { return Net.stops.get(st.id) === st; },

  // a rider is at stop st: what next?
  atStop(r, st, replan = false) {
    const tbl = this.tables && this.tables[r.Z];
    if (!tbl || st.idx === undefined || !this.stops_ok(st)) { this.finish(r, 0, true); return; }
    const nx = tbl.next[st.idx];
    if (nx === -1) {                                   // walk the rest of the way
      this.finish(r, Math.hypot(r.dx - st.x, r.dz - st.z) * 1.25 / WALK);
      return;
    }
    if (nx === -2) {
      const other = this.stopArr[tbl.alt[st.idx]];
      this.later(this.time + Math.hypot(other.x - st.x, other.z - st.z) * 1.25 / WALK, r, other);
      return;
    }
    if (nx < 0 || !isFinite(tbl.dist[st.idx])) { this.finish(r, 0, true); return; }
    if (!replan) r.xfers++;
    r.code = nx; r.alight = this.stopArr[tbl.alt[st.idx]].id; r.tArr = this.time;
    let q = st.q.get(nx); if (!q) st.q.set(nx, q = []);
    q.push(r);
  },

  // a vehicle stops at stop k of its direction: people get off, then on. Returns the dwell time.
  serveStop(v, k, departing, last = false) {
    const line = v.line, d = line.dirs[v.dir], st = d.stops[k].ref, T = VEHICLES[line.model];
    let off = 0, on = 0;
    const out = v.riders.get(st.id);
    if (out) {
      v.riders.delete(st.id);
      off = out.length; v.load -= off; st.alight += off;
      for (const r of out) this.atStop(r, st);
    }
    if (!last) {
      const q = st.q.get(line.id * 2 + v.dir), at = d.stops[k], free = T.cap - v.load;
      at.room = at.room === undefined ? free : lerp(at.room, free, 0.4);      // (how much room there has been here lately)
      if (q && q.length) {
        const room = T.cap - v.load;
        // only people whose stop is still ahead
        const ahead = new Set(d.stops.slice(k + 1).map((x) => x.ref.id));
        const stay = [];
        for (const r of q) {
          if (on < room && ahead.has(r.alight)) {
            on++;
            const w = this.time - r.tArr;
            r.wait += w; st.waitSum += w; st.waitN++;
            this.stats.waitSum += w; this.stats.waitN++;
            let l = v.riders.get(r.alight); if (!l) v.riders.set(r.alight, l = []);
            l.push(r);
            r.rides++; r.comfort += T.comfort;
            if (!r.paid) { r.paid = true; this.money += this.fare + SUBSIDY; this.stats.fares += this.fare; this.stats.subsidy += SUBSIDY; this.stats.riders++; line.stats.riders++; line.stats.revenue += this.fare + SUBSIDY; }
            this.stats.boardings++;
          } else if (!ahead.has(r.alight)) { this.atStop(r, st, true); }
          else stay.push(r);
        }
        if (stay.length && on >= room) { this.stats.leftBehind += stay.length; line.stats.full++; this.warn('full' + line.id, `Line ${line.name} is full at ${st.name}: ${stay.length} left on the platform. Add vehicles or bigger ones.`); }
        st.q.set(line.id * 2 + v.dir, stay);
        v.load += on; st.board += on;
        const lf = v.load / T.cap;
        for (const l of v.riders.values()) for (const r of l) if (lf > r.crowd) r.crowd = lf;
        line.stats.loadSum += lf; line.stats.loadN++;
      }
    }
    if (!last) d.stops[k].load = lerp(d.stops[k].load || 0, v.load / T.cap, 0.4);
    if (!on && !off && !departing && line.mode !== 'tram') return 0;     // a bus with nobody to let off or pick up drives by
    // (up steps at a high floor, each takes longer)
    return 10 + (on + off) * 1.8 * (T.high ? 1.35 : 1) / T.doors + (T.coupled ? 4 : 0);
  },

  // everyone off this vehicle (end of the line, or the vehicle leaves service)
  dropRiders(v, why) {
    for (const [, l] of v.riders) for (const r of l) {
      if (why) this.finish(r, 0, true);
      else {
        const st = v.line.dirs[v.dir].stops[v.line.dirs[v.dir].stops.length - 1].ref;
        this.atStop(r, st);
      }
    }
    v.riders.clear(); v.load = 0;
  },

  // a trip is over: how did it go?
  finish(r, egress, failed = false) {
    const S = this.stats;
    let h;
    if (failed) { h = 5; S.gaveUp++; }
    else {
      const total = this.time + egress - r.t0, waitMin = r.wait / 60;
      h = 100 - 3 * Math.max(0, waitMin - 5) - 7 * Math.max(0, r.xfers) - Math.max(0, r.crowd - 0.75) * 70 - clamp((total - r.car) / 60, 0, 30) +
        (r.rides ? r.comfort / r.rides : 0);
      h = clamp(h, 0, 100);
      if (r.xfers > 0) S.xfers++;
      if (r.crowd > 0.95) S.crowded++;
      if (total - r.car > 600) S.slow++;
    }
    S.happySum += h; S.happyN++;
    this.happyEma = this.happyEma === null ? h : this.happyEma + (h - this.happyEma) * 0.01;
  },

  // riders who have waited too long give up
  impatience() {
    for (const st of Net.stops.values()) {
      for (const [code, q] of st.q) {
        if (!q.length) continue;
        const keep = [];
        let gone = 0;
        for (const r of q) { if (this.time - r.tArr > r.pat) { r.wait += this.time - r.tArr; this.finish(r, 0, true); gone++; } else keep.push(r); }
        if (gone) {
          st.q.set(code, keep);
          const line = Net.lines.find((l) => l.id === code >> 1);
          this.warn('wait' + st.id, `People at ${st.name} gave up after waiting over 20 minutes${line ? ` for line ${line.name}` : ''}.`);
        }
      }
    }
  },

  waitingAt(st) { let n = 0; for (const q of st.q.values()) n += q.length; return n; },
  totalWaiting() { let n = 0; for (const st of Net.stops.values()) n += this.waitingAt(st); return n; },
  onBoard() { let n = 0; for (const l of Net.lines) for (const v of l.vehicles) n += v.load; return n; },
  avgHappy() { return this.stats.happyN ? this.stats.happySum / this.stats.happyN : this.happyEma; },

  // ---------- the clock ticks ----------
  update(realDt, speed) {
    if (this.over || this.dayOver || !speed) return;
    let left = realDt * speed;
    while (left > 0) {
      const dt = Math.min(left, 1);
      left -= dt;
      this.step(dt);
      if (this.dayOver || this.over) break;
    }
  },

  step(dt) {
    this.time += dt;
    const hourKey = Math.floor(this.time / 3600) + (this.isPeak() ? 100 : 0);
    if (!this.tables || this.tableVersion !== Net.version || this.tableHour !== hourKey) this.rebuildTables();
    this.generate(dt);
    if (typeof Trains !== 'undefined') Trains.step(dt, this.time);
    this.releasePending();
    for (const line of Net.lines) {
      Line.update(line, dt);
      // drivers and energy
      const T = VEHICLES[line.model];
      for (const v of line.vehicles) {
        if (v.state === 'parked') continue;
        const c = DRIVER_HOUR * (T.mode === 'tram' ? 1.1 : 1) * dt / 3600;
        this.money -= c; this.stats.drivers += c; line.stats.cost += c;
      }
    }
    if ((this._imp = (this._imp || 0) + dt) >= 30) { this._imp = 0; this.impatience(); this.energy(); }
    if (this.time >= DAY_END) this.endDay();
  },

  // energy for the distance driven since last time
  energy() {
    for (const line of Net.lines) {
      const T = VEHICLES[line.model];
      for (const v of line.vehicles) {
        const km = v.km - (v.kmPaid || 0);
        if (km <= 0) continue;
        v.kmPaid = v.km;
        const c = km * T.perKm;
        this.money -= c; this.stats.energy += c; line.stats.cost += c; line.stats.km += km;
      }
    }
  },

  // ---------- end of the day ----------
  endDay() {
    this.energy();
    const S = this.stats;
    // upkeep: vehicles and infrastructure
    let veh = 0;
    for (const l of Net.lines) { const c = l.vehicles.length * VEHICLES[l.model].perDay; veh += c; l.stats.cost += c; }
    const inf = Net.upkeep().total;
    this.money -= veh + inf; S.upkeep = veh + inf; S.upkeepVeh = veh; S.upkeepInf = inf;
    // everyone still out there finishes the trip some other way
    for (const st of Net.stops.values()) { for (const q of st.q.values()) for (const r of q) this.finish(r, 0, true); st.q.clear(); }
    for (const it of this.pending) this.finish(it[1], 0, true);
    this.pending = [];
    for (const l of Net.lines) for (const v of l.vehicles) { Game.dropRiders(v, 'night'); v.state = 'parked'; v.s = 0; v.next = 0; v.dir = l.vehicles.indexOf(v) % 2; v.span = undefined; v.sig = 0; }
    S.coverage = this.coverage || 0;
    S.happy = this.avgHappy();
    S.share = S.trips ? S.pt / S.trips : 0;
    // reputation drifts towards how people found the service and how much of the city it reaches
    const target = this.repTarget();
    S.repTarget = target;
    this.rep = clamp(this.rep + (target - this.rep) * 0.35, 0, 100);
    S.repEnd = this.rep;
    S.income = S.fares + S.subsidy;
    S.costs = S.drivers + S.energy + S.upkeep;
    S.day = this.day; S.money = this.money;
    this.history.push({ day: this.day, riders: S.riders, share: S.share, happy: S.happy, rep: this.rep, profit: S.income - S.costs, money: this.money });
    if (this.history.length > 60) this.history.shift();
    if (this.level.unlimited) this.money = Math.max(this.money, this.level.money);
    this.debtDays = this.money < 0 ? this.debtDays + 1 : 0;
    if (this.level.unlimited) { /* (the test city: nothing ends it) */ }
    else if (this.money < -MAX_DEBT) this.over = `The bank called in your ${money(-this.money)} debt. The transport company is bankrupt.`;
    else if (this.debtDays >= DEBT_DAYS) this.over = `You were in debt for ${DEBT_DAYS} days in a row. The transport company is bankrupt.`;
    else if (this.rep < MIN_REP && this.day > 2) this.over = 'The city council has had enough complaints and gives the contract to someone else.';
    this.lastStats = S;
    this.dayOver = true;
  },

  repTarget() {
    const S = this.stats, h = S.happyN ? S.happySum / S.happyN : 35;
    // people only rate a service they can use: a tiny network can't earn a top reputation
    return clamp(0.6 * h * (0.5 + 0.5 * Math.min(1, (this.coverage || 0) * 2)) + 0.4 * (this.coverage || 0) * 100 - (S.gaveUp > 50 ? Math.min(15, S.gaveUp / 40) : 0), 0, 100);
  },

  nextDay() {
    this.prevStats = this.stats;
    this.day++; this.time = DAY_START; this.dayOver = false;
    this.weather = this.rollWeather(this.weather.tomorrow);
    this.stats = this.newStats();
    for (const l of Net.lines) l.stats = Line.newStats(), l.lastDep = [-1e9, -1e9];
    for (const st of Net.stops.values()) { st.board = st.alight = st.waitSum = st.waitN = 0; }
    this.tables = null;
  },

  rollWeather(kind) {
    const R = this.rand, snowy = { innsbruck: 0.18, zilina: 0.12, kosice: 0.1, praha: 0.08, bern: 0.1, lausanne: 0.07 }[this.map.base || this.map.key] || 0.1;
    const pick = (prev) => {
      const r = R();
      if (r < 0.4) return prev;            // spells of weather
      const u = R();
      return u < 0.38 ? 'sun' : u < 0.68 ? 'cloud' : u < 1 - snowy ? 'rain' : 'snow';
    };
    return { kind, tomorrow: pick(kind) };
  },

  // ---------- save ----------
  serialize() {
    return {
      v: 6, key: this.map.key, money: this.money, day: this.day, time: this.dayOver ? DAY_END : this.time, rep: this.rep, debtDays: this.debtDays,
      fare: this.fare, weather: this.weather, seed: this.seed, history: this.history, dayOver: this.dayOver,
      stops: Net.stopList().map((s) => ({ id: s.id, x: +s.x.toFixed(2), z: +s.z.toFixed(2), e: s.e.id, s: +s.s.toFixed(2), name: s.name, platform: s.platform })),
      lines: Net.lines.map((l) => ({ id: l.id, name: l.name, color: l.color, mode: l.mode, model: l.model, stops: l.stops, n: l.n, offpeak: l.offpeak, gauge: l.gauge,
        via: (l.via || []).map((v) => ({ k: v.k, e: v.e.id, s: +v.s.toFixed(2), x: +v.x.toFixed(2), z: +v.z.toFixed(2), only: v.only })) })),
      track: [...Net.track.keys()], gauges: [...Net.track.values()], turns: [...Net.turns], wire: [...Net.wire], lane: [...Net.lane], nextStop: Net.nextStop, nextLine: Net.nextLine,
      // where the map was and which street data it used, so a save survives the map being enlarged or re-downloaded
      bbox: this.map.bbox, data: this.dataStamp(), poles: OH.serialize(), plans: typeof Plans !== 'undefined' ? Plans.serialize() : [], nextPlan: typeof Plans !== 'undefined' ? Plans.next : 1,
      at: { track: this.edgeSpots(Net.track.keys()), wire: this.edgeSpots(Net.wire), lane: this.edgeSpots(Net.lane) },
    };
  },
  dataStamp() { return `${City.baseEdges ?? City.edges.length}/${City.baseNodes}/${this.map.bbox.join(',')}`; },
  edgeSpots(ids) { return [...ids].map((id) => { const p = City.edges[id].poly.at(City.edges[id].len / 2); return [+p.x.toFixed(1), +p.z.toFixed(1)]; }); },

  restore(d) {
    Object.assign(this, { money: d.money, day: d.day, time: d.time, rep: d.rep, debtDays: d.debtDays || 0, fare: d.fare ?? FARE_DEFAULT,
                          weather: d.weather || this.weather, history: d.history || [] });
    this.rand = mulberry32((d.seed || 1) + d.day * 7919);
    const lost = [];
    // saves made before the map was enlarged: positions count from the old map's north-west corner
    const from = d.bbox || OLD_BBOX[this.map.base || this.map.key] || this.map.bbox;
    const move = from.join() !== this.map.bbox.join() ? (x, z) => reproject(x, z, from, this.map.bbox) : null;
    const sameData = d.data === this.dataStamp();
    for (const s of d.stops) {
      if (move) [s.x, s.z] = move(s.x, s.z);
      let e = sameData ? City.edges[s.e] : null;
      // the street data may have changed since the save: find the street at the stop's spot again
      if (!e || Math.hypot(e.poly.at(s.s).x - s.x, e.poly.at(s.s).z - s.z) > 3) {
        const ne = City.nearestEdge(s.x, s.z, 40, (q) => !q.tunnel && q.cls !== 0 && (q.mainRoad || q.mainTram)) || City.nearestEdge(s.x, s.z, 40);
        if (!ne) { lost.push(s.name); continue; }
        e = ne.e; s.s = ne.s;
      }
      Net.stops.set(s.id, { id: s.id, x: s.x, z: s.z, y: e.poly.at(s.s).y, e, s: s.s, name: s.name, platform: !!s.platform, q: new Map(), board: 0, alight: 0, waitSum: 0, waitN: 0 });
    }
    if (sameData) {
      const steep = (d.track || []).map((id) => City.edges[id]).filter((e) => e && !City.canUse('tram', e, true));
      for (const e of steep) e.laid = true;
      if (steep.length) City.markMain();
    }
    // before version 6 track had no gauge, and any tram ran on it: it gets the city's own (in a city without one, the
    // one most of its trams need), and trams that can't run on that are swapped for the most similar ones that can
    const swapped = [], noGauge = (d.v || 1) < 6, trams = d.lines.filter((l) => l.mode === 'tram');
    const need = (g) => trams.reduce((n, l) => n + (VEHICLES[l.model].gauge.includes(g) ? l.n : 0), 0);
    const g0 = Net.home() || (need(1000) > need(1435) ? 1000 : 1435);
    if (noGauge) {
      for (const l of [...trams, ...(d.plans || []).filter((p) => p.kind === 'line' && p.mode === 'tram')]) {
        if (VEHICLES[l.model].gauge.includes(g0)) continue;
        const k = Net.likeTram(l.model, g0);
        if (l.name) swapped.push(`line ${l.name}: ${VEHICLES[l.model].name} → ${VEHICLES[k].name}`);
        l.model = k;
      }
      for (const p of d.plans || []) if (p.kind === 'track') p.gauge = g0;
    }
    this.swapped = swapped;
    const put = (kind, e, i) => { if (kind === 'track') Net.track.set(e.id, (Net.track.get(e.id) || 0) | (noGauge ? gaugeBit(g0) : (d.gauges || [])[i] || gaugeBit(g0))); else Net[kind].add(e.id); };
    let lanesLost = 0;
    for (const kind of ['track', 'wire', 'lane']) {
      if (sameData) { (d[kind] || []).forEach((id, i) => { if (City.edges[id]) put(kind, City.edges[id], i); }); continue; }
      // new street data: find each built street again by where its middle was
      const spots = (d.at && d.at[kind]) || [];
      for (let [i, [x, z]] of spots.entries()) {
        if (move) [x, z] = move(x, z);
        const ne = City.nearestEdge(x, z, 12);
        if (ne) put(kind, ne.e, i); else if (kind === 'lane') lanesLost++;
      }
      if (kind === 'lane' && !spots.length) lanesLost += (d.lane || []).length;
    }
    if (sameData) { OH.restore(d.poles); for (const k of d.turns || []) Net.turns.add(k); }
    const plansLost = typeof Plans !== 'undefined' ? Plans.restore(d.plans, sameData) : 0;
    if (d.nextPlan && typeof Plans !== 'undefined') Plans.next = Math.max(Plans.next, d.nextPlan);
    if (plansLost) lost.push(`${plansLost} plan${plansLost > 1 ? 's' : ''} (the map has changed)`);
    // saves from before overhead wire had to be built: trams got it free and trolleybuses used the real wires
    Net.nextStop = d.nextStop || Net.stops.size + 1; Net.nextLine = d.nextLine || d.lines.length + 1;
    for (const ld of d.lines) {
      const line = { ...ld, stops: ld.stops.filter((id) => Net.stops.has(id)), vehicles: [], lastDep: [-1e9, -1e9], stats: Line.newStats() };
      // via points: on their street, found again by where they were if the street data has changed
      line.via = (ld.via || []).map((v) => {
        let [x, z] = move ? move(v.x, v.z) : [v.x, v.z], e = sameData ? City.edges[v.e] : null, s = v.s;
        if (!e) { const ne = City.nearestEdge(x, z, 20, (q) => !q.tunnel && q.cls !== 0); if (!ne) return null; e = ne.e; s = ne.s; x = ne.x; z = ne.z; }
        return { via: true, k: Math.min(v.k, line.stops.length - 1), e, s, x, z, name: 'via', only: v.only };
      }).filter((v) => v && v.k > 0);
      if ((!sameData || (d.v || 1) < 2 || (d.v || 1) < 5 && line.mode === 'trolley') && line.stops.length >= 2 && line.mode !== 'bus') {
        // track and wires this line ran on were paid for: lay them again where the new streets need them, or (before
        // version 5 they turned round on the spot) where it goes round a block now
        const plan = Net.planLine(line.mode, Net.lineRefs(line), line.model, { layTrack: true, prefer: line.gauge || g0 });
        if (plan.ok) { Net.addTrack(plan.track, plan.gauge); for (const e of plan.wire || []) Net.wire.add(e.id); Net.changed(); }
      }
      if (line.stops.length < 2 || !Line.route(line)) { lost.push('line ' + ld.name); continue; }
      Net.lines.push(line);
      Line.setCount(line, ld.n);
    }
    Net.changed();                   // (the wire's runs worked out before the save was opened are out of date)
    OH.fillMissing();
    // (before version 4 the streets had other heights, widths and corners: supports set for those can fail now)
    if ((d.v || 1) < 5) OH.repair(Net.wire);
    if (lanesLost) lost.push(`${lanesLost} priority lane${lanesLost > 1 ? 's' : ''}`);
    this.lost = lost;
    if (d.dayOver || this.time >= DAY_END) { this.time = DAY_END; this.nextDay(); }
    Net.changed();
  },
};

// ---------- persistence (browser localStorage, one save per city) ----------
const Save = {
  key: (k) => 'citytransport.save.' + k,
  get(name) { try { return JSON.parse(localStorage.getItem(name)); } catch { return null; } },
  set(name, v) { try { localStorage.setItem(name, JSON.stringify(v)); } catch { /* storage unavailable */ } },
  read(k) { return this.get(this.key(k)); },
  meta(k) { return Object.assign({ rev: 0, pushed: 0, syncedAt: null, savedAt: null }, this.get('citytransport.meta.' + k)); },
  setMeta(k, m) { this.set('citytransport.meta.' + k, m); },
  changed(k) { const m = this.meta(k); m.rev++; m.savedAt = Date.now(); this.setMeta(k, m); return m; },
  lastWrite: null,
  write(final) {
    if (!Game.map || Game.over) return;
    const k = Game.map.key;
    this.set(this.key(k), Game.serialize());
    this.changed(k);
    this.lastWrite = Date.now();
    Cloud.queue(k, final);
    if (Cloud.onState) Cloud.onState();
  },
  clear(k) {
    try { localStorage.removeItem(this.key(k)); } catch { /* ignore */ }
    const m = this.meta(k); m.rev = m.pushed = 0; m.force = true; this.setMeta(k, m);
    Cloud.remove(k);
  },
  best(k) { return this.get('citytransport.best.' + k); },
  record(k, days) { const b = this.best(k); if (!b || days > b.days) this.set('citytransport.best.' + k, { days }); },

  exportFile() {
    if (!Game.map || Game.over) return null;
    const data = { format: 'city-transport-save', version: 1, city: Game.map.key, cityName: Game.map.name,
                   savedAt: new Date().toISOString(), best: this.best(Game.map.key), save: Game.serialize() };
    const name = `city-transport-${Game.map.key}-day${Game.day}.json`;
    // (in the Android app the page can't download: the app writes the file to Downloads itself)
    if (window.AndroidApp) return AndroidApp.saveFile(name, JSON.stringify(data)) ? name : null;
    const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    return name;
  },
  parseFile(text) {
    let d;
    try { d = JSON.parse(text); } catch { return { error: 'That file is not a City Transport save (it is not valid JSON).' }; }
    if (!d || d.format !== 'city-transport-save' || !d.save || !d.city) return { error: 'That file is not a City Transport save.' };
    if (!window.CITIES[d.city]) return { error: `This save is for a city this version doesn't have (${d.city}).` };
    return { data: d };
  },
  importData(d) {
    this.set(this.key(d.city), d.save);
    if (d.best) this.record(d.city, d.best.days);
    const m = this.changed(d.city); m.force = true; this.setMeta(d.city, m);
    Cloud.queue(d.city, true);
  },
};

// ---------- cloud saves: progress stored on the save server (server.js) under a player ID ----------
const PLAYER_ID_RE = /^[0-9A-HJKMNP-TV-Z]{10}$/;
const Cloud = {
  ALPHA: '0123456789ABCDEFGHJKMNPQRSTVWXYZ',
  PUSH_GAP: 15000,
  state: 'off', lastSync: null, onState: null, onConflict: null, playing: null,
  timers: {}, lastPush: {}, blocked: {}, inflight: {},

  server() {
    let s = null;
    try { s = localStorage.getItem('citytransport.server'); } catch { /* ignore */ }
    if (s) return s.replace(/\/+$/, '');
    return this.found;
  },
  found: null, count: 0, DETECT_PORTS: [8652, 8653, 8654],
  // the save server: the page's own address when node server.js serves it (a plain web host, as GitHub Pages or the
  // Android app's own files, has none: its /api answers 404); opened as a file, one running on this computer
  async detect() {
    if (this.server()) return;
    const web = /^https?:$/.test(location.protocol), tries = web ? [location.origin] : this.DETECT_PORTS.map((p) => `http://localhost:${p}`);
    for (const base of tries) {
      try {
        const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), web ? 4000 : 1200);
        const r = await fetch(`${base}/api/ping`, { signal: ctl.signal, cache: 'no-store' });
        clearTimeout(t);
        if (r.ok && (await r.json()).ok) { this.found = base; return; }
      } catch { /* not there */ }
    }
  },
  setServer(url) {
    try { if (url) localStorage.setItem('citytransport.server', url); else localStorage.removeItem('citytransport.server'); } catch { /* ignore */ }
  },
  normalizeServer(text) {
    let t = String(text || '').trim();
    if (!t) return null;
    if (!/^https?:\/\//i.test(t)) t = 'http://' + t;
    try { return new URL(t).origin; } catch { return null; }
  },
  id() {
    let v = null;
    try { v = localStorage.getItem('citytransport.player'); } catch { /* ignore */ }
    if (!PLAYER_ID_RE.test(v || '')) {
      const r = new Uint8Array(10); crypto.getRandomValues(r);
      v = Array.from(r, (b) => this.ALPHA[b & 31]).join('');
      try { localStorage.setItem('citytransport.player', v); } catch { /* ignore */ }
    }
    return v;
  },
  setId(v) { try { localStorage.setItem('citytransport.player', v); } catch { /* ignore */ } },
  pretty(id) { return id.slice(0, 5) + '-' + id.slice(5); },
  parseId(text) {
    const v = String(text || '').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
    return PLAYER_ID_RE.test(v) ? v : null;
  },
  set(state) { this.state = state; if (this.onState) this.onState(); },
  url(id, city) { return `${this.server()}/api/players/${id}` + (city ? '/' + city : ''); },
  async fetchPlayer(id) {
    const r = await fetch(this.url(id), { cache: 'no-store' });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('server error ' + r.status);
    return r.json();
  },
  take(k, c) {
    Save.set(Save.key(k), c.save);
    if (c.best) Save.record(k, c.best.days);
    const m = Save.meta(k); m.pushed = m.rev; m.syncedAt = c.updatedAt; m.savedAt = c.savedAt; delete m.force;
    Save.setMeta(k, m); delete this.blocked[k];
  },
  async sync() {
    const out = { conflicts: {} };
    if (!this.server()) { this.set('checking'); await this.detect(); }
    if (!this.server()) { this.set('off'); return out; }
    this.set('checking');
    let doc;
    try {
      doc = await this.fetchPlayer(this.id());
      if (!doc) await fetch(this.url(this.id()), { method: 'POST' });
    } catch { this.set('offline'); return out; }
    if (this.playing) return out;
    const cities = (doc && doc.cities) || {};
    for (const k of Object.keys(window.CITIES)) {
      const c = cities[k], m = Save.meta(k), local = Save.read(k), dirty = !!local && m.rev !== m.pushed;
      if (c && c.updatedAt !== m.syncedAt && !m.force) {
        if (!dirty) this.take(k, c);
        else out.conflicts[k] = c;
      } else if (local && (dirty || !c)) {
        if (!c) { const m2 = Save.changed(k); if (m.syncedAt) { m2.syncedAt = null; m2.force = true; } Save.setMeta(k, m2); }
        this.queue(k, true);
      }
    }
    this.count = Object.keys(window.CITIES).filter((k) => cities[k] || Save.read(k)).length;
    this.lastSync = Date.now();
    this.set(Object.keys(out.conflicts).length ? 'conflict' : 'ok');
    return out;
  },
  keepLocal(k) { const m = Save.meta(k); m.force = true; Save.setMeta(k, m); delete this.blocked[k]; this.queue(k, true); },
  queue(k, now) {
    if (!this.server() || this.blocked[k]) return;
    if (now) { clearTimeout(this.timers[k]); this.timers[k] = null; this.push(k, true); return; }
    if (this.timers[k]) return;
    const wait = Math.max(0, this.PUSH_GAP - (Date.now() - (this.lastPush[k] || 0)));
    this.timers[k] = setTimeout(() => { this.timers[k] = null; this.push(k); }, wait);
  },
  async push(k, keepalive) {
    if (!this.server() || this.blocked[k]) return;
    if (this.inflight[k]) { this.inflight[k].again = true; return; }
    const m = Save.meta(k), save = Save.read(k);
    if (!save || (m.rev === m.pushed && !m.force)) return;
    const rev = m.rev;
    const body = JSON.stringify({ base: m.syncedAt, force: !!m.force, save, best: Save.best(k), savedAt: m.savedAt });
    let done; const job = this.inflight[k] = { again: false, p: new Promise((r) => { done = r; }) };
    this.lastPush[k] = Date.now();
    if (this.state !== 'conflict') this.set('saving');
    try {
      const r = await fetch(this.url(this.id(), k), { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body,
        keepalive: !!keepalive && body.length < 60000 });
      if (r.status === 409) { this.blocked[k] = true; this.set('conflict'); if (this.onConflict) this.onConflict(k); return; }
      if (!r.ok) throw new Error('server error ' + r.status);
      const j = await r.json();
      const m2 = Save.meta(k);
      m2.syncedAt = j.updatedAt; m2.pushed = rev; delete m2.force;
      Save.setMeta(k, m2);
      this.lastSync = Date.now();
      this.set('ok');
    } catch {
      this.set('offline');
    } finally {
      this.inflight[k] = null; done();
      if (job.again) this.queue(k);
    }
  },
  async remove(k) {
    if (!this.server()) return;
    clearTimeout(this.timers[k]); this.timers[k] = null; delete this.blocked[k];
    try {
      const r = await fetch(this.url(this.id(), k) + '?force=1', { method: 'DELETE' });
      if (r.ok) { const m = Save.meta(k); if (m.rev === 0) { m.syncedAt = null; delete m.force; Save.setMeta(k, m); } }
    } catch { /* offline: the forced next save replaces it */ }
  },
  adopt(id, doc) {
    this.setId(id);
    this.blocked = {};
    const cities = (doc && doc.cities) || {};
    for (const k of Object.keys(window.CITIES)) {
      if (cities[k]) this.take(k, cities[k]);
      else if (Save.read(k)) { const m = Save.changed(k); m.syncedAt = null; m.force = true; Save.setMeta(k, m); this.queue(k, true); }
      else Save.setMeta(k, { rev: 0, pushed: 0, syncedAt: null, savedAt: null });
    }
  },
};
