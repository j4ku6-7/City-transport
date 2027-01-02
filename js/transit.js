'use strict';
// The network the player builds: stops, lines, tram track, trolleybus wires, priority lanes,
// and the vehicles that run the lines.

const MODES = {
  bus: { name: 'Bus', icon: '🚌', desc: 'Runs on any street. Cheapest to start, diesel costs add up.' },
  trolley: { name: 'Trolleybus', icon: '🚎', desc: 'Needs overhead wires on its whole route. Cheap to run, quiet, strong on hills.' },
  tram: { name: 'Tram', icon: '🚋', desc: 'Needs track and platforms. Big, comfortable, carries crowds; can\'t climb steep streets.' },
};
// cap = everyone, seated and standing. perKm = energy, perDay = upkeep; drivers are paid by the hour.
// look: how the body is built (see Render.busGeo and Render.tramGeo); electric: a battery bus (no diesel to haul up
// hills); high: a high floor, steps up at every door (slower to get on and off)
const VEHICLES = {
  // (real models, as they run in Slovak, Czech and Swiss towns: their length, doors and sections as built; secs = each
  // section's length, the rest of len is the bellows or couplings between them; cap: seats and, on trams, 5 standing to
  // a square metre, on buses the makers' and operators' own total; doorsAt: its doors, metres back from the front, where
  // they aren't as on others of its look; gauge: the track gauges, in mm, its type runs on)
  midi:  { mode: 'bus', name: 'SOR BN 9.5 midibus', look: 'sorBN', cap: 74, len: 9.6, sections: 1, vmax: 50, acc: 1.1, cost: 35000, perKm: 0.55, perDay: 45, doors: 2, comfort: 0,
           desc: 'Small and cheap, 9.6 m long. Fine for quiet routes and narrow old-town streets.' },
  karosa: { mode: 'bus', name: 'Karosa B 732', look: 'karosa', high: true, cap: 94, len: 11.1, sections: 1, vmax: 50, acc: 0.8, cost: 18000, perKm: 0.85, perDay: 70, doors: 3, comfort: -5,
           desc: 'The boxy Czechoslovak classic from Vysoké Mýto, bought second-hand: very cheap, but thirsty, with steps up at every door and a rattle over the cobbles.' },
  solo:  { mode: 'bus', name: 'SOR NB 12 City', cap: 116, len: 12.18, sections: 1, vmax: 50, acc: 1.0, cost: 50000, perKm: 0.75, perDay: 60, doors: 3, comfort: 0,
           desc: 'The 12 m low-floor diesel workhorse, seen in towns all over Slovakia and Czechia.' },
  urbanway: { mode: 'bus', name: 'Iveco Urbanway 12M', look: 'urbanway', cap: 95, len: 12, sections: 1, vmax: 50, acc: 1.05, cost: 56000, perKm: 0.7, perDay: 58, doors: 3, comfort: 2,
           desc: 'Karosa\'s heir, still built in Vysoké Mýto: a 12 m low-floor diesel, a little thriftier and smoother than the SOR.' },
  citaro: { mode: 'bus', name: 'Mercedes-Benz Citaro', look: 'citaro', cap: 100, len: 12.1, sections: 1, vmax: 50, acc: 1.1, cost: 62000, perKm: 0.72, perDay: 58, doors: 3, comfort: 3,
           desc: 'The bus of half of Europe, in Košice, Bern, Lausanne, Innsbruck and Prague alike: dearer than the Czech and Slovak ones, but roomy, smooth and frugal.' },
  ebus:  { mode: 'bus', name: 'SOR NS 12 Electric', look: 'sorNS', electric: true, cap: 105, len: 12, sections: 1, vmax: 50, acc: 1.2, cost: 90000, perKm: 0.25, perDay: 55, doors: 3, comfort: 4,
           desc: '12 m battery bus: quiet and smooth, needs no wires. Dear to buy, cheap to run; the batteries on the roof take a little room inside.' },
  urbino12: { mode: 'bus', name: 'Solaris Urbino 12 electric', look: 'urbino', electric: true, cap: 94, len: 12, sections: 1, vmax: 50, acc: 1.2, cost: 95000, perKm: 0.25, perDay: 55, doors: 3, comfort: 4,
           desc: 'The 12 m battery Urbino from Poland: quiet and smooth with no wires overhead, and a little less room than in the SOR. Dear to buy, cheap to run.' },
  ikarus: { mode: 'bus', name: 'Ikarus 280', look: 'ikarus', high: true, cap: 150, len: 16.5, sections: 2, secs: [9.9, 5.9], vmax: 50, acc: 0.7, cost: 28000, perKm: 1.15, perDay: 95, doors: 4, comfort: -6,
           desc: 'The Hungarian articulated "accordion" that carried Slovak towns for decades: cheap second-hand and roomy, but slow to fill and empty up its steps.' },
  b941:  { mode: 'bus', name: 'Karosa B 941', look: 'karosa9', high: true, cap: 160, len: 17.6, sections: 2, secs: [10.3, 6.7], vmax: 50, acc: 0.75, cost: 32000, perKm: 1.05, perDay: 90, doors: 4, comfort: -5,
           desc: 'Karosa\'s articulated bus of the nineties, with the big one-piece windscreen: second-hand, cheap and roomy, but thirsty, and up steps at every door.' },
  artic: { mode: 'bus', name: 'SOR NB 18 City', cap: 161, len: 18.75, sections: 2, secs: [11.1, 7.1], vmax: 50, acc: 0.9, cost: 75000, perKm: 1.0, perDay: 80, doors: 5, doorsAt: [1.0, 4.4, 7.0, 12.95, 17.0], comfort: 0,
           desc: 'The 18.75 m articulated version, for busy routes: half again as many people, same one driver.' },
  citarog: { mode: 'bus', name: 'Mercedes-Benz Citaro G', look: 'citaro', cap: 150, len: 18.1, sections: 2, secs: [10.9, 6.6], vmax: 50, acc: 0.95, cost: 92000, perKm: 0.98, perDay: 78, doors: 4, comfort: 3,
           desc: 'The articulated Citaro, on the busy lines of Bern, Lausanne and Innsbruck: dearer than the SOR, but rides better.' },
  urbino18e: { mode: 'bus', name: 'Solaris Urbino 18 electric', look: 'urbino', electric: true, cap: 125, len: 18, sections: 2, secs: [10.8, 6.6], vmax: 50, acc: 1.15, cost: 140000, perKm: 0.35, perDay: 75, doors: 4, comfort: 4,
           desc: 'An 18 m articulated battery bus: carries crowds quietly with no wires overhead. Costly to buy, cheap to run.' },
  tr14:  { mode: 'trolley', name: 'Škoda 14Tr', look: 'tr14', high: true, cap: 95, len: 11.3, sections: 1, vmax: 50, acc: 1.1, cost: 30000, perKm: 0.35, perDay: 60, doors: 3, comfort: -4,
           desc: 'The classic Czechoslovak trolleybus, bought second-hand: cheap and tough, with steps at the doors and a hum you hear coming.' },
  tb12:  { mode: 'trolley', name: 'Škoda 30Tr SOR', cap: 95, len: 12.18, sections: 1, vmax: 50, acc: 1.3, cost: 80000, perKm: 0.3, perDay: 50, doors: 4, doorsAt: [1.0, 4.4, 7.05, 10.6], comfort: 4,
           desc: '12 m trolleybus, Škoda\'s electrics in a SOR body: quick away from stops and up hills.' },
  tr15:  { mode: 'trolley', name: 'Škoda 15Tr', look: 'tr14', high: true, cap: 155, len: 17.4, sections: 2, secs: [10.4, 6.4], vmax: 50, acc: 1.0, cost: 42000, perKm: 0.45, perDay: 85, doors: 4, comfort: -4,
           desc: 'The 14Tr\'s articulated sister, bought second-hand: cheap and roomy for the busiest wired routes, with steps at the doors.' },
  tb18:  { mode: 'trolley', name: 'Škoda 31Tr SOR', cap: 163, len: 18.75, sections: 2, secs: [11.1, 7.1], vmax: 50, acc: 1.2, cost: 110000, perKm: 0.4, perDay: 65, doors: 5, doorsAt: [1.0, 4.4, 7.0, 12.95, 17.0], comfort: 4,
           desc: 'The 18.75 m articulated one, for the busiest wired routes.' },
  hess18: { mode: 'trolley', name: 'Hess Swisstrolley', look: 'hess', cap: 159, len: 18.7, sections: 2, secs: [11.1, 7], vmax: 50, acc: 1.25, cost: 130000, perKm: 0.4, perDay: 70, doors: 4, comfort: 5,
           desc: 'The Swiss articulated trolleybus of Bern and Lausanne: quick and quiet up the steepest streets.' },
  hess25: { mode: 'trolley', name: 'Hess lighTram 25', look: 'hess', cap: 213, len: 24.7, sections: 3, secs: [10.5, 6.8, 6.2], vmax: 50, acc: 1.15, cost: 170000, perKm: 0.55, perDay: 90, doors: 6, comfort: 5,
           desc: 'A Swiss double-articulated trolleybus nearly 25 m long, as in Lausanne: a tram\'s crowd on a trolleybus\'s wires.' },
  t3:    { mode: 'tram', gauge: [1000, 1435], name: 'Tatra T3', look: 'tatra', high: true, cap: 110, len: 14, sections: 1, vmax: 65, acc: 0.9, cost: 65000, perKm: 0.5, perDay: 70, doors: 3, comfort: -6,
           desc: 'One classic high-floor Tatra car, second-hand: the cheapest way onto the rails, for the quieter lines.' },
  tram2: { mode: 'tram', gauge: [1000, 1435], name: 'Tatra T3 pair', look: 'tatra', high: true, cap: 220, len: 29.2, sections: 2, vmax: 65, acc: 0.9, cost: 140000, perKm: 0.9, perDay: 130, doors: 6, comfort: -6, coupled: true,
           desc: 'Two coupled high-floor Tatras, bought second-hand: cheap and roomy, but rattly, with steps to climb.' },
  t6pair: { mode: 'tram', gauge: [1000, 1435], name: 'Tatra T6A5 pair', look: 'tatra6', high: true, cap: 230, len: 30.6, sections: 2, vmax: 65, acc: 1.0, cost: 175000, perKm: 0.8, perDay: 125, doors: 6, comfort: -4, coupled: true,
           desc: 'Two coupled T6A5s, the last high-floor Tatras, from Prague and Košice: second-hand, roomier and thriftier than a T3 pair, still up steps.' },
  kt8:   { mode: 'tram', gauge: [1435], name: 'Tatra KT8D5', look: 'kt8', high: true, cap: 230, len: 30.3, sections: 3, secs: [11.1, 6.9, 11.1], vmax: 65, acc: 1.0, cost: 150000, perKm: 0.85, perDay: 120, doors: 5, comfort: -3,
           desc: 'Tatra\'s long articulated tram with a cab at each end, as in Košice and Prague: big and sturdy, with steps up at the doors.' },
  tram3: { mode: 'tram', gauge: [1435], name: 'Vario LF2+', look: 'vario', cap: 140, len: 22.6, sections: 2, secs: [12.4, 9.6], vmax: 60, acc: 1.2, cost: 200000, perKm: 0.5, perDay: 90, doors: 3, comfort: 5,
           desc: 'The two-section Czech tram that Košice runs: a low middle with step-free doors, on tried and tested bogies.' },
  flexity: { mode: 'tram', gauge: [1000], name: 'Bombardier Flexity Outlook', look: 'flexity', cap: 183, len: 27.6, sections: 5, secs: [6, 5.4, 3.6, 5.4, 6], vmax: 70, acc: 1.25, cost: 260000, perKm: 0.6, perDay: 100, doors: 4, comfort: 6,
           desc: 'Innsbruck\'s low-floor tram, driven from either end: smooth, quick away from stops, and at home on steep track.' },
  tram5: { mode: 'tram', gauge: [1000], name: 'Škoda 30T ForCity Plus', look: 'plus', cap: 230, len: 32.5, sections: 5, secs: [9.4, 4, 4.9, 4, 9.4], vmax: 60, acc: 1.2, cost: 300000, perKm: 0.7, perDay: 120, doors: 5, comfort: 6,
           desc: 'Bratislava\'s red low-floor tram in five sections, a cab at each end: a big one for trunk lines.' },
  elektra: { mode: 'tram', gauge: [1435], name: 'Škoda 14T Elektra', look: 'elektra', cap: 200, len: 30.3, sections: 5, secs: [6.2, 6.3, 3.7, 6.3, 6.2], vmax: 60, acc: 1.2, cost: 290000, perKm: 0.7, perDay: 120, doors: 6, comfort: 5,
           desc: 'Prague\'s low-floor tram with the Porsche-designed nose: nearly as big as a ForCity, a little cheaper, not quite as smooth.' },
  forcity: { mode: 'tram', gauge: [1435], name: 'Škoda 15T ForCity', look: 'forcity', cap: 210, len: 31.4, sections: 3, secs: [10.7, 8.9, 10.7], vmax: 60, acc: 1.25, cost: 330000, perKm: 0.65, perDay: 115, doors: 6, comfort: 8,
           desc: 'Prague\'s sleek three-section low-floor tram, with its tall windscreen and black glass sides: the smoothest ride on rails.' },
  combino: { mode: 'tram', gauge: [1000], name: 'Siemens Combino 42 m', look: 'combino', cap: 264, len: 42, sections: 7, secs: [7, 6.7, 3.4, 6.7, 3.4, 6.7, 7], vmax: 70, acc: 1.15, cost: 400000, perKm: 0.9, perDay: 150, doors: 8, comfort: 6,
           desc: 'Bern\'s longest tram, seven sections and narrow enough for the old town: the most people one driver can take.' },
};
// the gauge (mm) of each city's real tram track; a city not listed has no trams of its own
const CITY_GAUGE = { bern: 1000, kosice: 1435, lausanne: 1435 };
// what to say of a tram that can't run on the city's own track ('' if it can)
function misfit(T) {
  const g = T.gauge && Net.home();
  return g && !T.gauge.includes(g) ? `Needs ${T.gauge.join(' or ')} mm track, ${Game.map.name} has ${g} mm: lay it first with 🛤 Track (4).` : '';
}
const DRIVER_HOUR = 24;            // € per vehicle-hour in service
const MOVE_COST = 500;              // moving a stop to another spot
const STOP_COST = 2000, PLATFORM_COST = 5000, TRACK_COST = 150, RAIL_COST = 90, WIRE_COST = 30, LANE_COST = 25;   // € (track, a third rail in track of the other gauge, and wire per metre of street)
const UPKEEP = { stop: 6, platform: 10, track: 0.06, wire: 0.025, lane: 0.01 };                    // € per day (per metre for track, wire, lanes)
const STOP_GAP = 60;               // metres between stops on the same street
const LAYOVER = 150;               // seconds at least at each end of a line
const LINE_COLORS = ['#e0393e', '#1f6feb', '#2fae5a', '#ff9f1a', '#9b4dff', '#00a3a3', '#d6336c', '#795548', '#5c7cfa', '#f06595', '#20c997', '#495057'];
const SELL_BACK = 0.6;             // vehicles sell for this share of their price
const laneOffset = (e) => Math.min(clamp(e.width / 4, 1.6, 3.4), e.width / 2 - 0.9);       // (on a lane as wide as one car, in its middle)
// new tram track goes down the middle of the street, as on most real tramways: two tracks 3.2 m apart
const TRACK_GAP = 1.6;
const GAUGES = [1000, 1435], ALL_GAUGES = 3, gaugeBit = (g) => 1 << GAUGES.indexOf(g);      // (sets of gauges are bit masks: 1 = 1000 mm, 2 = 1435 mm)

const Net = {
  reset() {
    this.stops = new Map(); this.lines = []; this.track = new Map(); this.wire = new Set(); this.lane = new Set();
    this.turns = new Set();         // where laid track turns from one street into another: 'id-id', lower id first
    this.nextStop = 1; this.nextLine = 1; this.version = 0;
    // (track: the streets with track the player laid, each with the gauges laid there. Real tram tracks in the streets
    // are there to use as well; overhead wire is always the player's own)
    this.has = { track: (e) => !!this.rails(e), wire: (e) => this.wire.has(e.id) };
    OH.reset();
  },
  changed() { this.version++; },
  hasTrack(e) { return this.has.track(e); },
  // ---------- track gauges ----------
  home() { const m = City.map; return (m && CITY_GAUGE[m.base || m.key]) || 0; },
  base() { return this.home() || 1435; },
  // the gauges a tram can run on along e; with both, they share the left rail and a third one lies beside the right
  rails(e) { return (e.track0 ? gaugeBit(this.base()) : 0) | (this.track.get(e.id) || 0); },
  // how far right of the track's middle a tram of gauge g runs there (the city's own gauge keeps the middle)
  railShift(e, g) { return g && this.rails(e) === ALL_GAUGES ? (g - this.base()) / 2000 : 0; },
  addTrack(edges, g) { for (const e of edges) this.track.set(e.id, (this.track.get(e.id) || 0) | gaugeBit(g)); },
  // rails of a shared street that no tram line runs on, and so can go
  spareRails(e) {
    if (this.rails(e) !== ALL_GAUGES) return 0;
    return this.usersOf(e).reduce((m, l) => (l.mode === 'tram' ? m & ~gaugeBit(l.gauge) : m), this.track.get(e.id) || 0);
  },
  // the tram most like this one that runs on gauge g
  likeTram(model, g) {
    const A = VEHICLES[model], far = (B) => Math.abs(B.cap - A.cap) + (!!A.high === !!B.high ? 0 : 60);
    return Object.keys(VEHICLES).filter((k) => VEHICLES[k].gauge && VEHICLES[k].gauge.includes(g)).sort((a, b) => far(VEHICLES[a]) - far(VEHICLES[b]))[0];
  },
  hasWire(e) { return this.has.wire(e); },
  stopList() { return [...this.stops.values()]; },

  // ---------- stops ----------
  // where a stop would go near (x, z): { ok, msg, e, s, x, z, name }
  // (ignore: a stop that's being moved, and so isn't in its own way)
  stopSpot(x, z, mode = null, planned = false, ignore = null, model = null) {
    const fits = (e) => mode === 'tram' ? e.mainTram : mode ? e.mainRoad : (e.mainRoad || e.mainTram);
    const ne = City.nearestEdge(x, z, 35, (e) => !e.tunnel && e.cls !== 0 && fits(e));
    if (!ne) {
      const any = City.nearestEdge(x, z, 35, (e) => !e.tunnel);
      if (any && mode) return { ok: false, msg: mode === 'tram' ? 'Trams can\'t reach this street (too steep, or cut off).' : `${MODES[mode].name}es can't use this street (pedestrian zone, tram track, or cut off from the network).` };
      return { ok: false, msg: 'Stops go on a street: click on one.' };
    }
    if (mode === 'tram' && !this.hasFor(mode, { planned, gauges: model && VEHICLES[model].gauge }).require(ne.e)) {
      return { ok: false, msg: `No ${this.has.track(ne.e) ? VEHICLES[model].gauge.join(' or ') + ' mm' : 'tram'} track on ${ne.e.name || 'this street'}${planned ? ' (built or planned)' : ''}: lay it first with the 🛤 Track tool (4).` };
    }
    const out = { ok: true, e: ne.e, s: clamp(ne.s, 0, ne.e.len), x: ne.x, z: ne.z };
    const near = this.stopNear(ne.x, ne.z, STOP_GAP, ignore);
    if (near) return { ok: false, msg: `Too close to ${near.name}: keep stops ${STOP_GAP} m apart.`, stop: near };
    out.name = this.nameFor(ne.e, ne.x, ne.z);
    return out;
  },
  stopNear(x, z, r, ignore = null) {
    let best = null, bd = r;
    for (const s of this.stops.values()) { if (s === ignore) continue; const d = Math.hypot(s.x - x, s.z - z); if (d < bd) { bd = d; best = s; } }
    return best;
  },
  // name a stop after its street, and the nearest cross street or place if the street already has one
  nameFor(e, x, z) {
    let street = e.name;
    if (!street) { const n = City.nearestEdge(x, z, 120, (q) => !!q.name); street = n ? n.e.name : City.map.name; }
    const taken = (nm) => [...this.stops.values()].some((s) => s.name === nm);
    if (!taken(street)) return street;
    // nearest junction with a differently named street
    let best = null, bd = 260;
    for (const n of [e.a, e.b]) for (const j of n.adj) {
      if (j.e.name && j.e.name !== street) { const d = Math.hypot(n.x - x, n.z - z); if (d < bd) { bd = d; best = j.e.name; } }
    }
    if (!best) {
      for (const p of City.map.places) { const d = Math.hypot(p.x - x, p.z - z); if (d < bd + 200) { bd = d - 200; best = p.name; } }
    }
    let nm = best ? `${street} / ${best}` : street;
    for (let k = 2; taken(nm); k++) nm = `${best ? `${street} / ${best}` : street} ${k}`;
    return nm;
  },
  addStop(spot) {
    const st = { id: this.nextStop++, x: spot.x, z: spot.z, y: spot.e.poly.at(spot.s).y, e: spot.e, s: spot.s, name: spot.name, platform: false,
                 q: new Map(), board: 0, alight: 0, waitSum: 0, waitN: 0 };
    this.stops.set(st.id, st);
    this.changed();
    return st;
  },
  linesAt(st) { return this.lines.filter((l) => l.stops.includes(st.id)); },
  removeStop(st) { this.stops.delete(st.id); this.changed(); },

  // ---------- lines ----------
  // plan a line through these stops (existing stop objects or spots for new ones). Returns the routes and what must be built.
  // opts.planned: may run on planned track (for plans); opts.layTrack: lay the track it needs (old saves)
  // opts.gauges: the track gauges that will do (any, if not given)
  hasFor(mode, opts = {}) {
    if (mode !== 'tram') return this.has;
    const m = opts.gauges ? opts.gauges.reduce((a, g) => a | gaugeBit(g), 0) : ALL_GAUGES, track = (e) => (this.rails(e) & m) !== 0;
    // trams run only where track is laid (or, for plans, planned)
    return { ...this.has, track, require: opts.layTrack ? undefined : (e) => track(e) || (!!opts.planned && Plans.trackPlanned(e, m)) };
  },
  // refs may include via points ({ via: true, e, s, x, z }): the line is routed through them, without stopping
  // (a tram made for both gauges: on the one opts.prefer says, or the city's own, if its stops are joined by that)
  planLine(mode, refs, model, opts = {}) {
    if (mode === 'tram' && !opts.gauge) {
      const first = (g) => (g === opts.prefer ? 2 : g === this.base() ? 1 : 0);
      let bad = null;
      for (const gauge of [...VEHICLES[model].gauge].sort((a, b) => first(b) - first(a))) {
        const p = this.planLine(mode, refs, model, { ...opts, gauge });
        if (p.ok) return p;
        bad = bad || p;
      }
      return bad;
    }
    const has = this.hasFor(mode, { ...opts, gauges: opts.gauge && [opts.gauge] });
    const out = { gauge: opts.gauge, ok: true, msg: null, mode, dirs: [], newStops: 0, platforms: 0, track: [], wire: [], trackLen: 0, wireLen: 0, cost: 0, len: 0 };
    // (a line starts and ends at a stop: via points before the first or after the last are left out)
    let a0 = 0, a1 = refs.length - 1;
    while (a0 < refs.length && refs[a0].via) a0++;
    while (a1 >= 0 && refs[a1].via) a1--;
    refs = refs.slice(a0, a1 + 1);
    if (refs.filter((r) => !r.via).length < 2) { out.ok = false; out.msg = 'A line needs at least two stops.'; return out; }
    const pos = refs.map((r) => ({ e: r.e, s: r.s, x: r.x, z: r.z }));
    const len = (r) => r.reduce((s, p) => s + Math.abs(p.s1 - p.s0), 0);
    // skip = may leave out a middle stop whose leg would be a long detour (one-way streets): the line then
    // serves it in one direction only, and takes a parallel street the other way, as real lines do
    // (it goes on from a stop the way it came in: round the block, if it has to come back. Only where there is no such
    // way does a bus turn round on the spot, or a tram at its stop)
    const leg = (a, b, arr, c) => {
      const r = City.route(mode, a, b, has, arr);
      if (r) {
        // (a bus that could only go on from b the long way round, or not at all, comes to b from the other side if that
        // makes the two legs shorter)
        if (mode === 'tram' || !c) return r;
        const on = (q) => { const p = q.length && City.route(mode, b, c, has, q[q.length - 1].s1 >= q[q.length - 1].s0); return p ? len(p) : 1e5; };
        const straight = Math.hypot(c.x - b.x, c.z - b.z), l = on(r);
        if (!r.length || l <= Math.max(1.6 * straight, straight + 250)) return r;
        const o = City.route(mode, a, b, has, arr, false, !(r[r.length - 1].s1 >= r[r.length - 1].s0));
        return o && len(o) + on(o) < len(r) + l ? o : r;
      }
      const t = arr === undefined && mode === 'tram' ? null : City.route(mode, a, b, has, undefined, true) || City.route(mode, a, b, has, undefined, 'any');
      if (t && mode !== 'tram') t.spin = a;
      return t;
    };
    const legs = (order, skip) => {
      const pieces = [], stopS = [0], kept = [order[0]];
      let arr;
      for (let i = 0; i < order.length - 1;) {
        const a = pos[order[i]];
        let j = i + 1, r = leg(a, pos[order[j]], arr, pos[order[j + 1]]);
        if (skip) {
          while (j < order.length - 1) {
            const b = pos[order[j]], straight = Math.hypot(b.x - a.x, b.z - a.z);
            if (r && len(r) <= Math.max(2.2 * straight, straight + 500)) break;
            const r2 = leg(a, pos[order[j + 1]], arr, pos[order[j + 2]]);
            if (!r2) break;
            const c = pos[order[j + 1]];
            if (r && len(r2) > len(r)) break;          // skipping doesn't help
            if (!r && len(r2) > 3 * Math.hypot(c.x - a.x, c.z - a.z) + 800) break;
            j++; r = r2;
          }
        }
        if (!r) return { fail: [order[i], order[j]] };
        if (r.length) arr = r[r.length - 1].s1 >= r[r.length - 1].s0;
        if (r.spin && !out.spins.includes(refs[order[i]])) out.spins.push(refs[order[i]]);
        pieces.push(...r);
        stopS.push(stopS[stopS.length - 1] + len(r));
        kept.push(order[j]);
        i = j;
      }
      return { pieces, stopS, kept };
    };
    // a via point with only: 0 steers just the way out, only: 1 just the way back (else both)
    const all = [...refs.keys()];
    const fwd = all.filter((i) => !(refs[i].via && refs[i].only === 1)), back = all.filter((i) => !(refs[i].via && refs[i].only === 0)).reverse();
    out.oneWay = []; out.spins = [];
    for (const order of [fwd, back]) {
      const L = legs(order, order === back && mode !== 'tram');
      if (L.fail) {
        const nm = (i) => (refs[i].via ? 'a via point' : refs[i].name || 'the new stop');
        out.ok = false;
        out.msg = `No way for a ${MODES[mode].name.toLowerCase()} from ${nm(L.fail[0])} to ${nm(L.fail[1])}` +
          (mode === 'tram' ? (opts.layTrack ? ' (trams can\'t use motorways or climb streets steeper than 8.5%).' : ` on ${VEHICLES[model].gauge.join(' or ')} mm track. Lay it first with the 🛤 Track tool (4).`) : ' (one-way streets and pedestrian zones count).');
        return out;
      }
      if (order === back) for (const i of fwd) if (!L.kept.includes(i) && !refs[i].via) out.oneWay.push(refs[i]);
      // via points steer the route but aren't stops
      const k = L.kept.map((i, n) => n).filter((n) => !refs[L.kept[n]].via);
      out.dirs.push(this.buildDir(L.pieces, k.map((n) => L.stopS[n]), k.map((n) => refs[L.kept[n]]), mode, opts.gauge));
    }
    out.len = out.dirs[0].len + out.dirs[1].len;
    // what has to be built
    const need = new Map();
    for (const d of out.dirs) for (const p of d.spans) need.set(p.e.id, p.e);
    if (mode === 'tram' && opts.layTrack) for (const e of need.values()) if (!has.track(e)) { out.track.push(e); out.trackLen += e.len; }
    if (opts.planned) out.plannedTrack = mode === 'tram' && [...need.values()].some((e) => !has.track(e));
    // trolleybuses and trams both run off overhead wire (in tunnels it's on the ceiling, no poles needed)
    if (mode === 'trolley' || mode === 'tram') for (const e of need.values()) if (!this.has.wire(e)) { out.wire.push(e); out.wireLen += e.len; }
    for (const r of refs) {
      if (r.via) continue;
      if (!r.id) out.newStops++;
      if (mode === 'tram' && !r.platform) out.platforms++;
    }
    out.poleCost = out.wire.length ? OH.autoLayout(out.wire.map((e) => e.id), true) : 0;
    out.cost = out.newStops * STOP_COST + out.platforms * PLATFORM_COST + out.trackLen * TRACK_COST + out.wireLen * WIRE_COST + out.poleCost;
    return out;
  },

  // one direction of a line: the path as a polyline, the street pieces along it, stop positions, traffic lights
  buildDir(pieces, stopS, stops, mode = 'bus', gauge = 0) {
    let pts = [];
    const spans = [];
    let s = 0;
    for (const p of pieces) {
      const pp = City.piecePoints(p.e, p.s0, p.s1);
      const L = Math.abs(p.s1 - p.s0);
      spans.push({ e: p.e, s0: s, s1: s + L, fwd: p.s1 >= p.s0, u0: p.s0, u1: p.s1 });   // (u: along the street itself)
      for (const q of pp) {
        const last = pts[pts.length - 1];
        if (!last || Math.hypot(last.x - q.x, last.z - q.z) > 0.05) pts.push(q);
      }
      s += L;
    }
    if (pts.length === 1) pts.push({ ...pts[0], x: pts[0].x + 0.1 });
    // trams follow the rails closely: sample the path every 4 m so it can take the real track's curves
    if (mode === 'tram') {
      const dense = [pts[0]];
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i], n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 4));
        for (let k = 1; k <= n; k++) dense.push({ x: lerp(a.x, b.x, k / n), y: lerp(a.y, b.y, k / n), z: lerp(a.z, b.z, k / n) });
      }
      pts = dense;
    }
    // offset the path to the right-hand side of the street: vehicles drive in their own lane
    const off = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      let dx = b.x - a.x, dz = b.z - a.z; const L = Math.hypot(dx, dz) || 1; dx /= L; dz /= L;
      // which street is this point on? use the span covering it
      off.push({ x: pts[i].x, y: pts[i].y, z: pts[i].z, rx: -dz, rz: dx });
    }
    const center = new Polyline(pts), snapped = [];
    for (let i = 0; i < off.length; i++) {
      const sp = spans.find((q) => center.cum[i] <= q.s1 + 0.01) || spans[spans.length - 1];
      if (mode === 'tram') {
        const sh = this.railShift(sp.e, gauge);
        // on the real track where the street has one: the track on the right, or a single track down the middle
        if (sp.e.track0) {
          const pr = City.trackPair(off[i].x, off[i].z, off[i].rz, -off[i].rx), t = pr && pr[1];
          if (t) { off[i] = { x: t.x + off[i].rx * sh, y: Math.abs(t.y - off[i].y) < 1.5 ? t.y : off[i].y, z: t.z + off[i].rz * sh }; snapped[i] = true; continue; }
        }
        const o = (sp.e.cls === TRAMWAY ? 0 : TRACK_GAP) + sh;
        off[i] = { x: off[i].x + off[i].rx * o, y: off[i].y, z: off[i].z + off[i].rz * o };
        continue;
      }
      const o = laneOffset(sp.e);
      off[i] = { x: off[i].x + off[i].rx * o, y: off[i].y, z: off[i].z + off[i].rz * o };
    }
    // trams: a tram-only way is joined to the street at a junction node a little off its rails; a short stretch
    // that found no track between two that did is that stub out to the node and back, which no tram drives
    let cs = center.cum;
    if (mode === 'tram') {
      const keep = off.map(() => true);
      for (let i = 0; i < off.length;) {
        if (snapped[i]) { i++; continue; }
        let j = i;
        while (j < off.length && !snapped[j]) j++;
        if (i > 0 && j < off.length && center.cum[j] - center.cum[i - 1] < 45) for (let q = i; q < j; q++) keep[q] = false;
        i = j;
      }
      cs = center.cum.filter((_, i) => keep[i]);
      off.splice(0, off.length, ...off.filter((_, i) => keep[i]));
    }
    // trams: even out the snapped path over ±8 m, so they glide between track positions as the wire does
    if (mode === 'tram') {
      const src = off.map((p) => ({ ...p }));
      for (let i = 1; i < off.length - 1; i++) {
        const r = Math.min(2, i, off.length - 1 - i);
        let x = 0, z = 0;
        for (let j = i - r; j <= i + r; j++) { x += src[j].x; z += src[j].z; }
        off[i].x = x / (2 * r + 1); off[i].z = z / (2 * r + 1);
      }
    }
    let poly = new Polyline(off);
    // the offset path is a little longer or shorter on bends: map distances across, point by point
    const across = (from, to) => (v) => {
      if (v <= from[0]) return to[0];
      let lo = 0, hi = from.length - 1;
      if (v >= from[hi]) return to[hi];
      while (hi - lo > 1) { const m = (lo + hi) >> 1; if (from[m] <= v) lo = m; else hi = m; }
      return lerp(to[lo], to[hi], (v - from[lo]) / ((from[hi] - from[lo]) || 1));
    };
    const k = center.len ? poly.len / center.len : 1;
    let map = cs.length === poly.cum.length ? across(cs, poly.cum) : (v) => v * k;
    // buses and trolleybuses: the corners where one street meets the next rounded off, so that they sweep round a
    // junction as a real one does rather than turning on the spot (the path taken every 1.5 m and evened out over
    // ±4.5 m, three times over; straight stretches stay as they are)
    if (mode !== 'tram' && poly.len > 3) {
      const n = Math.ceil(poly.len / 1.5), q = {}, at = [], pts2 = [];
      for (let j = 0; j <= n; j++) { at.push(poly.len * j / n); poly.at(at[j], q); pts2.push({ x: q.x, y: q.y, z: q.z }); }
      for (let it = 0; it < 3; it++) {
        const src = pts2.map((p) => ({ x: p.x, z: p.z }));
        for (let i = 1; i < pts2.length - 1; i++) {
          const r = Math.min(3, i, pts2.length - 1 - i);
          let x = 0, z = 0;
          for (let j = i - r; j <= i + r; j++) { x += src[j].x; z += src[j].z; }
          pts2[i].x = x / (2 * r + 1); pts2[i].z = z / (2 * r + 1);
        }
      }
      const round = new Polyline(pts2), first = map, second = across(at, Array.from(round.cum));
      map = (v) => second(first(v));
      poly = round;
    }
    for (const sp of spans) { sp.s0 = map(sp.s0); sp.s1 = map(sp.s1); }
    // traffic lights: where a stretch drives into a junction with lights (not where it ends at a stop short of it,
    // nor inside the junction, through its lights already); s is the stop line
    const signals = [];
    for (const sp of spans) {
      const end = sp.fwd ? sp.e.b : sp.e.a, c = Signals.byNode.get(end), key = sp.e.id * 2 + (sp.fwd ? 1 : 0);
      if (!c || Math.abs(sp.u1 - (sp.fwd ? sp.e.len : 0)) > 0.5 || !c.ph.has(key)) continue;
      const at = sp.s1 - Signals.line(end, key);
      if (at > 2 && at < poly.len - 5) signals.push({ s: at, c, ph: c.ph.get(key), key, e: sp.e });
    }
    const dir = { poly, center, spans, stops: stops.map((st, i) => ({ ref: st, s: Math.min(map(stopS[i]), poly.len) })), signals, len: poly.len };
    return dir;
  },

  // free-flow running time from stop i to each later stop, including dwell: for journey planning
  rideTimes(line, dir) {
    const d = line.dirs[dir], T = VEHICLES[line.model], out = [0];
    let t = 0;
    for (let i = 1; i < d.stops.length; i++) {
      const a = d.stops[i - 1].s, b = d.stops[i].s;
      let tt = 0;
      for (const sp of d.spans) {
        const lo = Math.max(a, sp.s0), hi = Math.min(b, sp.s1);
        if (hi > lo) tt += (hi - lo) / (this.spanSpeed(line, sp, 0.25) * 0.85);
      }
      for (const sg of d.signals) if (sg.s >= a && sg.s < b) tt += Signals.expectedWait(sg.c, sg.ph, this.priAt(line, sg.e));
      t += tt + 18 + 10;            // dwell and pulling in and out
      out.push(t);
    }
    void T;
    return out;
  },

  // whether line's vehicles get priority at the lights on street e: a priority lane, or a tram on its own way
  priAt(line, e) { return this.lane.has(e.id) || line.mode === 'tram' && (e.tramOnly || e.cls >= 5); },

  // cruising speed on a span (m/s), with traffic `cong` 0..1
  spanSpeed(line, sp, cong) {
    const T = VEHICLES[line.model], e = sp.e;
    let v = Math.min(T.vmax / 3.6, ROADS[e.cls][2] * (line.mode === 'tram' && e.cls >= 5 ? 1.25 : 1));
    if (e.tramOnly || e.cls === TRAMWAY) v = T.vmax / 3.6;
    if (line.mode === 'tram' && e.cls === PED) v = 5;
    const traffic = ROADS[e.cls][3] * cong * (this.lane.has(e.id) ? 0.12 : 1) * (line.mode === 'tram' ? 0.65 : 1);
    v *= 1 - traffic;
    // climbing: diesel buses crawl up steep streets; electric vehicles barely notice
    const rise = (sp.fwd ? 1 : -1) * e.rise / (e.len || 1);
    if (rise > 0.03) v *= Math.max(0.45, 1 - (rise - 0.03) * (T.mode === 'bus' && !T.electric ? 6 : 2.5));
    return Math.max(2, v);
  },

  // a line's stops and via points in order, as planLine takes them
  // (via points are copies: changing the draft leaves the line as it is until it's saved)
  lineRefs(line) {
    const out = [], via = line.via || [];
    line.stops.forEach((id, i) => { for (const v of via) if (v.k === i) out.push({ ...v }); out.push(this.stops.get(id)); });
    return out;
  },
  // the via points among refs, each with k: how many stops come before it
  viaOf(refs) {
    const out = [];
    let k = 0;
    for (const r of refs) if (r.via) out.push({ via: true, k, e: r.e, s: r.s, x: r.x, z: r.z, name: 'via', only: r.only }); else k++;
    return out.filter((v) => v.k > 0 && v.k < k);
  },
  addLine(plan, refs, model, count) {
    const T = VEHICLES[model];
    // build what's missing
    const stops = refs.filter((r) => !r.via).map((r) => r.id ? r : this.addStop(r));
    if (plan.mode === 'tram') for (const s of stops) s.platform = true;
    this.addTrack(plan.track, plan.gauge);
    this.addWire(plan.wire);
    const used = new Set(this.lines.map((l) => l.color));
    const color = LINE_COLORS.find((c) => !used.has(c)) || LINE_COLORS[this.nextLine % LINE_COLORS.length];
    const sameMode = this.lines.filter((l) => l.mode === plan.mode).length;
    const base = { tram: 1, trolley: 21, bus: 31 }[plan.mode];
    let num = base + sameMode;
    while (this.lines.some((l) => l.name === String(num))) num++;
    const line = { id: this.nextLine++, name: String(num), color, mode: plan.mode, model, stops: stops.map((s) => s.id), via: this.viaOf(refs), n: count, offpeak: 0.6,
                   vehicles: [], lastDep: [-1e9, -1e9], stats: Line.newStats() };
    this.lines.push(line);
    Line.route(line);
    Line.setCount(line, count);
    this.changed();
    void T;
    return line;
  },

  // lay tram track of gauge g along these streets (whole streets; what's there already is skipped): returns the cost
  // (a third rail is enough where there is track of the other gauge)
  trackCost(edges, g = this.base()) {
    let c = 0;
    for (const e of new Set(edges)) { const m = this.rails(e); if (!(m & gaugeBit(g))) c += e.len * (m ? RAIL_COST : TRACK_COST); }
    return c;
  },
  layTrack(edges, g = this.base()) { this.addTrack(edges.filter((e) => !(this.rails(e) & gaugeBit(g))), g); this.changed(); },
  // stringing overhead wire along these streets (what's there already is skipped): wire and supports
  wireCost(edges) {
    const ids = [...new Set(edges.filter((e) => !this.has.wire(e)).map((e) => e.id))];
    return ids.reduce((a, id) => a + City.edges[id].len * WIRE_COST, 0) + (ids.length ? OH.autoLayout(ids, true) : 0);
  },
  turnKey(a, b) { return a.id < b.id ? `${a.id}-${b.id}` : `${b.id}-${a.id}`; },
  // the turns along routes laid with the Track tool (lists of street pieces), so the switches go where it was laid
  layTurns(legs) {
    const es = legs.flat().map((q) => q.e);
    for (let i = 1; i < es.length; i++) if (es[i] !== es[i - 1]) this.turns.add(this.turnKey(es[i - 1], es[i]));
  },
  // string new overhead wire along these streets, with poles laid out automatically
  addWire(edges) {
    const ids = edges.map((e) => e.id).filter((id) => !this.wire.has(id));
    for (const id of ids) this.wire.add(id);
    if (ids.length) OH.autoLayout(ids);
    this.changed();
  },
  removeWire(e) { this.wire.delete(e.id); OH.poles.delete(e.id); OH.touch(); this.changed(); },

  removeLine(line, refund = true) {
    for (const v of line.vehicles) Game.dropRiders(v, 'line closed');
    if (refund) Game.spend(-line.vehicles.length * VEHICLES[line.model].cost * SELL_BACK, 'sold');
    for (const v of line.vehicles) Render.removeVehicle(v);
    line.vehicles = [];
    this.lines.splice(this.lines.indexOf(line), 1);
    for (const st of this.stops.values()) st.q.delete(line.id * 2), st.q.delete(line.id * 2 + 1);
    this.changed();
  },

  // what's on a street: lines, track, wires, lane
  usersOf(e) { return this.lines.filter((l) => l.dirs.some((d) => d.spans.some((sp) => sp.e === e))); },

  upkeep() {
    let stops = 0, plat = 0, track = 0, wire = 0, lane = 0;
    for (const s of this.stops.values()) { stops++; if (s.platform) plat++; }
    for (const id of this.track.keys()) track += City.edges[id].len;
    for (const id of this.wire) wire += City.edges[id].len;
    for (const id of this.lane) lane += City.edges[id].len;
    return { stops, plat, track, wire, lane,
      total: stops * UPKEEP.stop + plat * UPKEEP.platform + track * UPKEEP.track + wire * UPKEEP.wire + lane * UPKEEP.lane };
  },
};

// ---------- running a line ----------
const Line = {
  newStats() { return { riders: 0, revenue: 0, cost: 0, km: 0, loadSum: 0, loadN: 0, full: 0 }; },
  // (re)compute both directions' paths from the line's stops
  route(line) {
    const plan = Net.planLine(line.mode, Net.lineRefs(line), line.model, { prefer: line.gauge });
    if (!plan.ok) return false;
    line.gauge = plan.gauge; line.dirs = plan.dirs; line.spins = plan.spins.map((r) => r.name || 'a via point');
    line.ride = [Net.rideTimes(line, 0), Net.rideTimes(line, 1)];
    line.cycle = line.ride[0][line.ride[0].length - 1] + line.ride[1][line.ride[1].length - 1] + 2 * LAYOVER;
    return true;
  },
  // vehicles that should be running now: all of them in the rush hours, fewer the rest of the day
  target(line, t = Game.time) {
    if (!Game.serviceHours(t) || line.down) return 0;
    return Game.isPeak(t) ? line.n : Math.max(Math.min(1, line.n), Math.round(line.n * line.offpeak));
  },
  active(line) { return line.vehicles.filter((v) => v.state !== 'parked').length; },
  headway(line, n = this.target(line)) { return n ? line.cycle / n : Infinity; },
  setCount(line, n) {
    const T = VEHICLES[line.model];
    while (line.vehicles.length < n) {
      const v = { id: Game.nextVeh++, line, model: line.model, dir: line.vehicles.length % 2, s: 0, v: 0, state: 'parked', timer: 0, next: 0,
                  riders: new Map(), load: 0, hold: 0, sig: 0, km: 0 };
      line.vehicles.push(v);
    }
    while (line.vehicles.length > n) {
      // sell parked vehicles first, then the emptiest
      line.vehicles.sort((a, b) => (b.state === 'parked') - (a.state === 'parked') || a.load - b.load);
      const v = line.vehicles.shift();
      Game.dropRiders(v, 'vehicle withdrawn');
      Render.removeVehicle(v);
    }
    line.n = n;
    void T;
  },

  // move every vehicle of the line by dt game seconds
  update(line, dt) {
    // no power: everything on the line stops, and the passengers find another way
    const down = OH.lineDown(line);
    if (down !== (line.down || null)) {
      line.down = down;
      Net.changed();                  // passengers plan their trips without (or again with) this line
      if (down) {
        UI.toast(`Line <b>${esc(line.name)}</b> has stopped: ${down}. Fix it with ⊥ Poles.`);
        for (const v of line.vehicles) if (v.state !== 'parked') { Game.dropRiders(v, 'no power'); v.state = 'parked'; v.s = 0; v.next = 0; v.span = undefined; v.sig = 0; }
      } else UI.toast(`Line <b>${esc(line.name)}</b> is running again.`);
    }
    if (down) return;
    const want = this.target(line);
    let active = this.active(line);
    // wake parked vehicles when more are needed
    if (active < want) {
      for (const v of line.vehicles) {
        if (active >= want) break;
        if (v.state !== 'parked') continue;
        v.state = 'layover'; v.s = 0; v.next = 0; v.sig = 0; v.v = 0; v.ready = Game.time; active++;
      }
    }
    for (const v of line.vehicles) this.step(line, v, dt);
  },

  step(line, v, dt) {
    if (v.state === 'parked') return;
    const d = line.dirs[v.dir], T = VEHICLES[line.model];
    if (v.state === 'layover') {
      const head = this.headway(line);
      if (this.active(line) > this.target(line) && v.load === 0) { v.state = 'parked'; return; }
      if (Game.time >= Math.max(v.ready, line.lastDep[v.dir] + Math.min(head, 3600) * 0.92)) {
        line.lastDep[v.dir] = Game.time;
        v.state = 'dwell'; v.next = 0; v.timer = Game.serveStop(v, 0, true);
      }
      return;
    }
    if (v.state === 'dwell') {
      v.timer -= dt;
      if (v.timer > 0) return;
      v.next++;
      v.state = 'run';
      if (v.next >= d.stops.length) { this.endOfDir(line, v); return; }
    }
    // drive towards the next stop
    const stopS = d.stops[v.next].s;
    while (v.span === undefined || v.span >= d.spans.length || d.spans[v.span].s1 < v.s || d.spans[v.span].s0 > v.s) {
      v.span = d.spans.findIndex((sp) => sp.s1 >= v.s);
      if (v.span < 0) { v.span = d.spans.length - 1; break; }
    }
    const sp = d.spans[v.span];
    let vt = Net.spanSpeed(line, sp, Game.congestion()) * Game.weatherSpeed(line.mode);
    const brake = 1.1, gap = stopS - v.s;
    // traffic lights: stop at a red one (behind the cars queued at it), and at amber if there's room to;
    // with priority, ask for green on the way up to it
    let lim = gap;
    v.red = false;
    const sg = d.signals[v.sig];
    if (sg && sg.s < stopS) {
      const at = sg.s - v.s, pri = Net.priAt(line, sg.e);
      let st = Signals.state(sg.c, sg.ph);
      if (pri && (st.c === 'r' || st.c === 'a') && at < 150) { Signals.request(sg.c, sg.ph); st = Signals.state(sg.c, sg.ph); }
      const go = st.c === 'g' || st.c === 'f' || st.c === 'a' && at < v.v * v.v / 5 + 1;
      if (!go) {
        const q = pri || typeof Traffic === 'undefined' ? 0 : Traffic.queue(sg.key);
        lim = Math.min(gap, Math.max(0, at - q));
        v.red = at < 60;
      }
    }
    // giving way at a junction
    if (typeof Traffic !== 'undefined' && Traffic.holds(v, dt)) lim = Math.min(lim, Math.max(0, v.note.d));
    vt = Math.min(vt, Math.sqrt(2 * brake * Math.max(0, lim)) + (lim < gap ? 0.2 : 0.4));
    v.v = vt > v.v ? Math.min(vt, v.v + T.acc * dt) : vt;
    const ds = Math.min(lim, v.v * dt);
    v.s += ds; v.km += ds / 1000;
    if (lim < gap && lim - ds <= 0.05) v.v = 0;
    while (v.sig < d.signals.length && d.signals[v.sig].s < v.s - 0.01) v.sig++;
    if (lim === gap && gap - ds <= 0.05) {
      v.s = stopS; v.v = 0;
      const last = v.next === d.stops.length - 1;
      const dwell = Game.serveStop(v, v.next, false, last);
      if (dwell > 0 || last) { v.state = 'dwell'; v.timer = dwell; }
      else { v.next++; if (v.next >= d.stops.length) this.endOfDir(line, v); }
    }
  },

  endOfDir(line, v) {
    Game.dropRiders(v, null);          // anyone still on board gets off at the end of the line
    v.dir = 1 - v.dir; v.s = 0; v.next = 0; v.sig = 0; v.span = undefined; v.v = 0;
    v.state = 'layover'; v.ready = Game.time + LAYOVER;
  },
};
