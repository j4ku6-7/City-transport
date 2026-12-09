# City Transport

A 3D public-transport manager on real cities, built with Three.js (vendored, no build step). A sister game to *Ski Resort*: same menu, saves, player ID and save server.

Run the buses, trolleybuses and trams of a real city. Streets, buildings, rivers, rail and hills come from real map data. Every building holds homes, jobs, shops, schools or hotel beds; each day people plan trips between them and choose walking, the car or your lines, whichever gets them there quicker and more cheaply.

**Run:** open `index.html` in a browser. Everything is loaded with plain script tags, so double-clicking the file works. To save to a server and play on several computers, run `node server.js` instead and open the address it prints (see below).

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

The streets are modelled in 3D: asphalt by road class with centre lines (main roads run straight through junctions, side streets meet them), raised pavements with kerbs where there is room for them, bridges with decks, parapets and piers. Bridges rise to clear what they cross (a river, a road, the railway and its wires) and come down again, and where an overpass needs it the approach streets climb to it on earth embankments. The ground is on a 10 m grid, refined to 2.5 m where that is too coarse (embankments, ridges, cuttings), and close up the map on it is redrawn at higher resolution around the camera.

Map data is baked into `data/<city>.js` by `tools/fetch_city.py` (OpenStreetMap through Overpass, elevation from the AWS Terrain Tiles on a 10 m grid):

```
python3 tools/fetch_city.py              # every city
python3 tools/fetch_city.py innsbruck    # one city
```
It needs Python 3 with `numpy` and `Pillow`. Downloads are cached in `.osm-cache/` and `.dem-cache/`. To add a city, add an entry with its bounding box to `CITIES` in the script, bake it and add a `<script>` tag for it in `index.html`.

## How to play
1. **Stop** (2): click a street to place a stop (€2 000; tram platforms €5 000). Stops must be at least 60 m apart. Tram stops go only on streets with track.
2. **Line** (3): pick bus, trolleybus or tram, then click stops in order and press **Finish line** (Enter). The route follows the streets. Trams and trolleybuses both need overhead wire (€30/m plus its supports) along the whole route; whatever's missing is strung with the line, with the supports laid out automatically.
3. **🛤 Track** (4): trams run only where there is track, so lay it first. Click a point on a street, then more points along the way: the track follows the streets (over the track already there where it can) and costs €150 per metre of new track. Enter lays it, right-click or Backspace removes the last point, Esc cancels.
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
| | Capacity | Price | Notes |
|---|---|---|---|
| Midibus 9 m | 45 | €35 000 | Quiet routes, narrow streets |
| Standard bus 12 m | 90 | €50 000 | The diesel workhorse |
| Articulated bus 18 m | 140 | €75 000 | Same one driver, half again as many people |
| Electric bus 12 m | 80 | €90 000 | Cheap to run, no wires |
| Trolleybus 12 / 18 m | 90 / 140 | €80 000 / €110 000 | Needs wires; quick away from stops and on hills |
| Classic tram pair 2 × 15 m | 220 | €140 000 | Second-hand, roomy, rattly |
| Low-floor tram 20 / 32 m | 140 / 230 | €200 000 / €300 000 | Comfortable, for trunk lines |

Drivers cost €24 per vehicle-hour; energy is paid per kilometre, and vehicles, stops, track and wires have daily upkeep. Removed vehicles sell back for 60% of their price.

### Days, weather and reputation
Service runs from 5:00 to midnight; at the end of each day a summary shows riders, transit share, happiness and the books for each line. Rain and snow make walking less attractive and the streets more congested. Each night your **reputation** moves towards how people liked their trips and how much of the city your stops reach.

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

## Development
`node tools/sim.js [city] [days]` runs the simulation without a browser: it builds a few lines automatically and prints each day's trips, riders and money.

Map data © OpenStreetMap contributors (ODbL). Elevation: AWS Terrain Tiles (Mapzen / SRTM and others).
