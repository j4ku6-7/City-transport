# City Transport

A 3D public-transport manager on real cities, built with Three.js (vendored, no build step). A sister game to *Ski Resort*: same menu, saves, player ID and save server.

Run the buses, trolleybuses and trams of a real city. Streets, buildings, rivers, rail and hills come from real map data. Every building holds homes, jobs, shops, schools or hotel beds; each day people plan trips between them and choose walking, the car or your lines, whichever gets them there quicker and more cheaply.

**Play:** at https://j4ku6-7.github.io/City-transport/, or open `index.html` in a browser. Everything is loaded with plain script tags, so double-clicking the file works. To save to a server and play on several computers, run `node server.js` instead and open the address it prints (see below).

## Cities
| City | Level | Start money | |
|---|---|---|---|
| **Žilina** (Slovakia) | Easy | €800 000 | Compact old town on a hill above the Váh, panel-block estates, a busy railway junction. |
| **Košice** (Slovakia) | Easy | €800 000 | Flat and spread out: Hlavná boulevard, the Hornád valley, big housing estates from Ťahanovce and Furča up to Kavečany, and south over the VSS bridge to the Nippon Steel works. |
| **Bern** (Switzerland) | Hard | €700 000 | The old town on its rock in a bend of the Aare, the river deep in its gorge with only the high bridges across, the station squeezed in at the neck. |
| **Lausanne** (Switzerland) | Expert | €600 000 | A whole town up a steep hillside, 430 m from the lake to the top: streets climb 10 % and more, ravines bridged at roof height. |
| **Innsbruck** (Tirol) | Hard | €700 000 | Between the Inn and the Nordkette: few bridges, steep streets, lots of tourists. |
| **Praha** (Czechia) | Expert | €600 000 | Dense crooked streets, the Vltava and its bridges, castle hill, crowds all day. |

The harder the city, the less money you start with, the more people prefer their cars, and the more stations and platforms cost. Existing tram tracks from OpenStreetMap are already there to use, laid where they really are: down the middle of the street, on their own grass strip or across their own bridges. Trams keep to the right-hand track of the pair, and new track you lay with 🛤 Track goes down the middle of the street. Overhead wire never is there: you string it yourself, for trolleybuses and trams alike.

The streets are modelled in 3D: asphalt by road class with centre lines (main roads run straight through junctions, side streets meet them), raised pavements with kerbs where there is room for them, bridges with decks, parapets and piers, each built as the map says it is: girders on piers, a stone or concrete arch, a truss, cable-stayed or suspension, an old stone bridge of a few arches, a viaduct's row of arches, a roofed timber bridge, or steel plate girders. Bridges rise to clear what they cross (a river, a road, the railway and its wires) and come down again, and where an overpass needs it the approach streets climb to it on earth embankments. The ground is on a 10 m grid, refined to 2.5 m where that is too coarse (embankments, ridges, cuttings), and close up the map on it is redrawn at higher resolution around the camera.

Map data is baked into `data/<city>.js` by `tools/fetch_city.py` (OpenStreetMap through Overpass, elevation from the AWS Terrain Tiles on a 10 m grid):

```
python3 tools/fetch_city.py              # every city
python3 tools/fetch_city.py innsbruck    # one city
```
It needs Python 3 with `numpy` and `Pillow`. Downloads are cached in `.osm-cache/` and `.dem-cache/`. To add a city, add an entry with its bounding box to `CITIES` in the script, bake it and add a `<script>` tag for it in `index.html`.

## How to play
1. **Stop** (2): click a street to place a stop (€2 000; tram platforms €5 000). Stops must be at least 60 m apart. Tram stops go only on streets with track.
2. **Line** (3): pick bus, trolleybus or tram, then click stops in order and press **Finish line** (Enter). The route follows the streets. Trams and trolleybuses both need overhead wire (€30/m plus its supports) along the whole route; whatever's missing is strung with the line, with the supports laid out automatically.
3. **🛤 Track** (4): trams run only where there is track, so lay it first. Click a point on a street, then more points along the way: the track follows the streets (over the track already there where it can) and costs €150 per metre of new track. Choose the gauge first, **1000 mm** or **1435 mm**, with the buttons by the hint. Where there is track of the other gauge already, a third rail is laid beside it for €90 per metre, and both kinds of tram share the street. Enter lays it, right-click or Backspace removes the last point, Esc cancels.
4. In the line panel, choose the **vehicle** model and how many run. Outside rush hours (6:15–9:00, 14:30–18:00) you can run fewer to save on drivers and energy.
5. **Priority lane** (5): €25 per metre keeps buses out of car traffic on jammed streets.
6. **🎫 Fare**: one ticket covers the whole trip, transfers included, and the city pays €1.40 per passenger on top. Locals care about the price; tourists hardly do.
7. **👥 Demand** (P) shows where people live, work, study and visit, and the 400 m each stop reaches.
8. **⊥ Poles** (7), or *Edit poles* in a trolleybus or tram line's panel: edit the supports of the overhead wire (see below).

### Planning
Switch on **📐 Plan only** (L) in the toolbar, and new track, priority lanes, stops and lines become blueprints, drawn as blue ghosts. Plans are free and nobody rides them; a planned tram line may run over planned track. The **📐 Plans** panel in the top bar lists every plan with what it would cost to build today and anything in the way (a planned line whose track is still only planned, a stop built too close since), and builds them one at a time or all at once (track first, then lanes, stops and lines). Plans are saved; if the map data changes they are dropped.

### Overhead wire and the pole editor
Trolleybus streets carry a pair of contact wires each way, tram-only streets one wire over each track. The wire hangs from supports, and each support holds it up in one of three ways:

| Mount | Cost | Where it works |
|---|---|---|
| Two poles and a span wire | €700 | anywhere |
| One pole with a bracket arm | €500 | streets narrow enough for an arm of at most 8.5 m to reach the far wire |
| Anchors on the building walls | €240 | where buildings at least 8 m tall stand close to the kerb on both sides |

Building a line lays the supports out for you: about every 30 m, one on every corner, more on curves, and the cheapest mount that works at each. In the editor (pick ⊥ Poles and click a wired street, or *Edit poles* in the line panel, where ◀ ▶ step through the line's stretches of wire):

- click the wire to add a support, drag one along the street to move it, **+ / −** raise or lower the wire there (Shift: 0.5 m steps), **Del** removes it, **[ ]** step through them;
- choose each support's mount in the panel; taller supports cost more;
- the **side view** along the bottom shows the road, the wire and the supports, with the 5–6.5 m band the wire should stay in. Click it to add a support at that height, drag one left/right and up/down, right-click to remove it;
- **Done** (Enter) pays for the changes, with removed supports refunded at half; **Cancel** (Esc) puts everything back. *Auto-place* lays the stretch out again.

The wire is checked as you edit and coloured **green** (fine), **orange** (tight) or **red** (fails). It fails when a span is longer than 40 m (it sags), when the straight wire between two supports cuts more than 1.6 m inside a curve (0.45 m for trams: pantographs are narrow), when it hangs lower than 4.7 m or higher than 6.8 m above the road, when a bracket arm can't reach across, or when wall anchors have no wall. **A line over red wire stops** until it's fixed, and its panel says why.

### Vehicles
Real models, as they run in the game's cities: their length, sections, doors and price as built. The old high-floor ones (*steps*) are cheap second-hand but rattly, and slower at stops: everyone climbs steps at the doors. Battery buses need no wire and climb hills as trolleybuses do. Every one is in 3D in the 🚌 **Garage** (G).

| Buses | Length | Carries | Price | |
|---|---|---|---|---|
| SOR BN 9.5 midibus | 9.6 m | 74 | €35 000 | Quiet routes, narrow streets |
| Karosa B 732 | 11.1 m | 94 | €18 000 | The boxy classic; *steps* |
| SOR NB 12 City | 12.2 m | 116 | €50 000 | The diesel workhorse |
| Iveco Urbanway 12M | 12 m | 95 | €56 000 | A little thriftier and smoother |
| Mercedes-Benz Citaro | 12.1 m | 100 | €62 000 | Roomy, smooth and frugal |
| SOR NS 12 Electric | 12 m | 105 | €90 000 | Battery: cheap to run, no wires |
| Solaris Urbino 12 electric | 12 m | 94 | €95 000 | Battery, a little less room |
| Ikarus 280 | 16.5 m | 150 | €28 000 | The old "accordion"; *steps* |
| Karosa B 941 | 17.6 m | 160 | €32 000 | Articulated, cheap and thirsty; *steps* |
| SOR NB 18 City | 18.75 m | 161 | €75 000 | Same one driver, many more people |
| Mercedes-Benz Citaro G | 18.1 m | 150 | €92 000 | Rides better |
| Solaris Urbino 18 electric | 18 m | 125 | €140 000 | Articulated battery bus |

| Trolleybuses | Length | Carries | Price | |
|---|---|---|---|---|
| Škoda 14Tr | 11.3 m | 95 | €30 000 | Cheap and tough; *steps* |
| Škoda 30Tr SOR | 12.2 m | 95 | €80 000 | Quick away from stops and up hills |
| Škoda 15Tr | 17.4 m | 155 | €42 000 | Cheap and roomy; *steps* |
| Škoda 31Tr SOR | 18.75 m | 163 | €110 000 | For the busiest wired routes |
| Hess Swisstrolley | 18.7 m | 159 | €130 000 | Quiet and quick up steep streets |
| Hess lighTram 25 | 24.7 m | 213 | €170 000 | Double-articulated: a tram's crowd on wires |

| Trams | Length | Carries | Price | |
|---|---|---|---|---|
| Tatra T3 | 14 m | 110 | €65 000 | The cheapest way onto the rails; *steps* |
| Tatra T3 pair | 29.2 m | 220 | €140 000 | Roomy and rattly; *steps* |
| Tatra T6A5 pair | 30.6 m | 230 | €175 000 | The last Tatras, thriftier; *steps* |
| Tatra KT8D5 | 30.3 m | 230 | €150 000 | Articulated, a cab at each end; *steps* |
| Vario LF2+ | 22.6 m | 140 | €200 000 | Step-free and smooth |
| Bombardier Flexity Outlook | 27.6 m | 183 | €260 000 | Innsbruck's, quick away from stops |
| Škoda 30T ForCity Plus | 32.5 m | 230 | €300 000 | For trunk lines |
| Škoda 14T Elektra | 30.3 m | 200 | €290 000 | Prague's, with the Porsche nose |
| Škoda 15T ForCity | 31.4 m | 210 | €330 000 | The smoothest ride on rails |
| Siemens Combino 42 m | 42 m | 264 | €400 000 | Bern's: the most people one driver can take |

Trams run only on track of their own gauge. Bern's real track is 1000 mm, Košice's and Lausanne's 1435 mm; Žilina has none, so there you choose. A ⚠ marks a tram that can't run on the city's own track: lay its gauge first. The Flexity Outlook, 30T and Combino need 1000 mm, the KT8D5, Vario LF2+, 14T and 15T 1435 mm; the T3 and T6A5 were built for both.

Drivers cost €24 per vehicle-hour; energy is paid per kilometre, and vehicles, stops, track and wires have daily upkeep. Removed vehicles sell back for 60% of their price.

### Days, weather and reputation
Service runs from 5:00 to midnight; at the end of each day a summary shows riders, transit share, happiness and the books for each line. Rain and snow make walking less attractive and the streets more congested. Each night your **reputation** moves towards how people liked their trips and how much of the city your stops reach. When they choose how to travel, people also look at the queue at the stop, how packed the vehicles on the line have been, and how comfortable they are.

**You lose** if you're in debt for 3 days in a row, owe more than €150 000, or reputation falls below 15%.

**Keys:** 1–7 tools · L plan only · G garage · WASD / arrows / Q E move the camera · Space pause · T real time · R routes · P demand map · Enter finish the line or lay the track · Backspace undo the last stop or point · Esc cancel.

**🚌 Garage** (in the game's bar and on the menu) shows every vehicle in 3D on a turntable, the SOR buses, the Škoda trolleybuses, the trams and the railway's trains, with what each carries, costs and runs at; drag to turn it round, and try it in any line colour.

## Saving and playing on another computer
Progress saves automatically in the browser every 20 seconds and when you close the tab. **💾 Save file** downloads it, and **📂 Import save file** in the menu loads it on another computer.

### Player ID and the save server
1. Start the server on one computer: `node server.js` (Node 18 or newer, no install needed). It prints the addresses to open, for example `http://localhost:8652/` and `http://192.168.1.20:8652/` for other computers on the same network. Saves are kept in `saves/` (or wherever `SAVES_DIR` points; `PORT` changes the port).
2. Open the game from that address. The menu shows your player ID, for example `K7QM4-XPA2B`.
3. On the other computer, open the same address, type the ID under **Load progress** and confirm.

From then on both computers stay in sync on their own: the game uploads while you play (at most every 15 seconds) and downloads the newest progress when the menu opens. If a city was played on both without syncing in between, its card shows both versions and you pick one. Opened as a file, the game still finds a server running on the same computer (ports 8652–8654).

## Android app
`android/` holds a small Android app that runs the game full screen and offline: the game's files are copied into the APK when it is built, and served to a WebView from there. **Save file** writes to the phone's Downloads folder, **Import save file** opens the phone's file picker.

Building it needs the Android SDK (platform 35, build-tools 35.0.0) and Java 17:
```
sdkmanager --licenses                                   # once: read and accept the SDK licences
sdkmanager "platforms;android-35" "build-tools;35.0.0" "platform-tools"
cd android && ./gradlew assembleDebug                   # → app/build/outputs/apk/debug/app-debug.apk
adb install -r app/build/outputs/apk/debug/app-debug.apk   # or copy the APK to the phone and open it
```
`android/local.properties` says where the SDK is (`sdk.dir=/home/you/Android/Sdk`), or set `ANDROID_HOME`. The APK is signed with the debug key: fine to install yourself, not for the Play Store.

## iPhone and iPad
The game runs on an iPhone or iPad as a web app, from **https://j4ku6-7.github.io/City-transport/** (GitHub Pages, from this repository's `master` branch). Open it in Safari, then Share → **Add to Home Screen**: it starts full screen from its own icon. The icon's app keeps its saves apart from Safari's, so play from the icon. Served from a web address, `sw.js` keeps the game's files, so it plays offline too: every city once it has been played online from the icon. (A native iOS app would need Xcode on a Mac.)

## Development
`node tools/sim.js [city] [days]` runs the simulation without a browser: it builds a few lines automatically and prints each day's trips, riders and money.

Map data © OpenStreetMap contributors (ODbL). Elevation: AWS Terrain Tiles (Mapzen / SRTM and others).
