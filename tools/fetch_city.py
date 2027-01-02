#!/usr/bin/env python3
"""Download a real city (streets, buildings, water, parks, rail, places from OpenStreetMap; elevation from
the AWS Terrain Tiles) and bake it into a JS data file the game loads with a <script> tag.

Usage:  python3 tools/fetch_city.py [city ...]      (writes data/<city>.js and the menu's list data/cities.js; no names = all cities)
        python3 tools/fetch_city.py --rails [city ...]   (only the railways again, in cities already baked)

Elevation: Slovak cities use the national airborne-laser terrain model DMR 5.0 (ÚGKK SR, CC BY 4.0), the bare
ground measured to the metre, through its INSPIRE download service; Swiss ones swissALTI3D (swisstopo, open data),
the laser-measured ground on a 2 m grid, in 1 km tiles from the federal STAC catalogue; others the AWS Terrain Tiles. The ground is
stored on a 10 m grid, plus 2.5 m detail in the cells where the 10 m grid misses the real shape by more than
FINE_TOL (embankments, ramps, cuttings, river banks).

Coordinates: x = metres east, z = metres south of the map's north-west corner, stored in decimetres.
OpenStreetMap data © OpenStreetMap contributors, ODbL.
"""
import base64, collections, hashlib, io, json, math, os, sys, time, urllib.parse, urllib.request
import numpy as np
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OSM_CACHE = os.path.join(ROOT, ".osm-cache")
DEM_CACHE = os.path.join(ROOT, ".dem-cache")
LIDAR_CACHE = os.path.join(ROOT, ".lidar-cache")
SK_WCS = "https://inspirews.skgeodesy.sk/geoserver/el/ows"
CH_STAC = "https://data.geo.admin.ch/api/stac/v0.9/collections/ch.swisstopo.swissalti3d/items"
FINE = 2.5            # detail grid, metres (CELL / 4)
FINE_TOL = 0.8        # refine a 10 m cell where its plain surface is this far off the measured ground
UA = {"User-Agent": "city-transport-data-fetch"}
OVERPASS = ["https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter", "https://maps.mail.ru/osm/tools/overpass/api/interpreter", "https://overpass.kumi.systems/api/interpreter"]
# Switzerland has its own Overpass, run by the Swiss OSM association: it holds only Switzerland and is far less busy
OVERPASS_CH = "https://overpass.osm.ch/api/interpreter"
TILE_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
ZOOM = 15
CELL = 10.0

# level: how hard the city is to serve (menu card). levels: storeys of a building with no height in OSM.
# carPain: how hard driving and parking are (higher = people take transit more readily).
CITIES = {
    "zilina": {
        "name": "Žilina", "region": "Slovakia", "level": "Easy",
        "bbox": [49.208, 18.718, 49.238, 18.770], "levels": 4, "carPain": 0.6, "lidar": "sk",
        "about": "Compact old town on a hill above the Váh, panel-block estates around it and a busy railway junction.",
    },
    "kosice": {
        "name": "Košice", "region": "Slovakia", "level": "Easy",
        "bbox": [48.612, 21.180, 48.789, 21.310], "levels": 4, "carPain": 0.7, "lidar": "sk",
        # downloaded in parts (the first is the map as it was before it grew south): smaller queries get through
        # busy Overpass servers more often, and parts already in the cache aren't fetched again
        "parts": [[48.700, 21.196, 48.789, 21.310], [48.700, 21.180, 48.789, 21.196],
                  [48.656, 21.180, 48.700, 21.310], [48.612, 21.180, 48.656, 21.310]],
        "about": "Spread out along the Hornád: the long Hlavná boulevard through the old town, big housing estates up on Ťahanovce and Furča, Kavečany in the hills above, and the fast tram south over the VSS bridge to the Nippon Steel works.",
    },
    "bern": {
        "name": "Bern", "region": "Switzerland", "level": "Hard",
        "bbox": [46.912, 7.385, 46.975, 7.480], "levels": 4, "carPain": 1.2, "lidar": "ch",
        "parts": [[46.944, 7.385, 46.975, 7.432], [46.944, 7.432, 46.975, 7.480],
                  # (the south in smaller pieces: the busy servers kept timing out on the bigger ones)
                  [46.912, 7.385, 46.928, 7.409], [46.912, 7.409, 46.928, 7.432], [46.912, 7.432, 46.928, 7.456], [46.912, 7.456, 46.928, 7.48],
                  [46.928, 7.385, 46.944, 7.409], [46.928, 7.409, 46.944, 7.432], [46.928, 7.432, 46.944, 7.456], [46.928, 7.456, 46.944, 7.48]],
        "about": "The old town on its rock in a tight bend of the Aare, the river 30 m below in its gorge with only the high bridges across, the station squeezed in at the neck, and the Gurten looking down from the south. People here ride trams and trolleybuses more than anywhere.",
    },
    "lausanne": {
        "name": "Lausanne", "region": "Switzerland", "level": "Expert",
        "bbox": [46.503, 6.585, 46.552, 6.670], "levels": 5, "carPain": 1.1, "lidar": "ch",
        "parts": [[46.528, 6.585, 46.552, 6.628], [46.528, 6.628, 46.552, 6.670], [46.503, 6.585, 46.528, 6.628], [46.503, 6.628, 46.528, 6.670]],
        "about": "Built up a hillside: 450 m from the lake at Ouchy to Epalinges above, streets climbing 10% and more, the old town on its ridges between ravines bridged at roof height. Trolleybuses and a rack-steep metro do the climbing; buses struggle.",
    },
    "innsbruck": {
        "name": "Innsbruck", "region": "Tirol, Austria", "level": "Hard",
        "bbox": [47.252, 11.365, 47.288, 11.430], "levels": 4, "carPain": 1.0,
        "parts": [[47.270, 11.365, 47.288, 11.3975], [47.270, 11.3975, 47.288, 11.430], [47.252, 11.365, 47.270, 11.3975], [47.252, 11.3975, 47.270, 11.430]],
        "about": "Squeezed between the Inn and the Nordkette: few bridges, steep streets up to Hötting and Mühlau, lots of tourists.",
    },
    "praha": {
        "name": "Praha", "region": "Czechia", "level": "Expert",
        "bbox": [50.065, 14.395, 50.100, 14.455], "levels": 5, "carPain": 1.4,
        # (the old town is dense: in smaller pieces, as Bern)
        "parts": [[50.0825, 14.395, 50.100, 14.415], [50.0825, 14.415, 50.100, 14.435], [50.0825, 14.435, 50.100, 14.455],
                  [50.065, 14.395, 50.0825, 14.415], [50.065, 14.415, 50.0825, 14.435], [50.065, 14.435, 50.0825, 14.455]],
        "about": "Dense, crooked old streets, the Vltava with its bridges, Petřín and the castle hill, and huge crowds all day.",
    },
}

ROAD_CLASSES = ["motorway", "trunk", "primary", "secondary", "tertiary", "unclassified", "residential",
                "living_street", "pedestrian", "busway", "service"]
ROAD_RE = "^(motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|unclassified|residential|living_street|pedestrian|busway)$"

# building classes (index = code in the data file)
BCLS = ["none", "home", "mixed", "work", "shop", "industry", "school", "health", "civic", "station", "hotel"]
HOME = {"apartments", "residential", "house", "detached", "semidetached_house", "terrace", "dormitory", "bungalow", "flats"}
WORK = {"commercial", "office", "government", "public", "civic", "bank"}
SHOP = {"retail", "supermarket", "kiosk", "mall", "shop", "market"}
IND = {"industrial", "warehouse", "factory", "manufacture", "depot", "hangar", "storage_tank", "silo", "service"}
SCHOOL = {"school", "kindergarten", "university", "college"}
HEALTH = {"hospital", "clinic"}
CIVIC = {"church", "cathedral", "chapel", "mosque", "synagogue", "temple", "religious", "museum", "theatre", "castle", "monastery", "palace"}
STATION = {"train_station", "transportation"}
NONE = {"garage", "garages", "shed", "roof", "carport", "hut", "cabin", "greenhouse", "ruins", "construction",
        "toilets", "bunker", "container", "kiosk_roof", "farm_auxiliary", "barn", "stable", "parking", "tank", "bridge"}
LANDUSE_CODE = {"residential": 1, "commercial": 2, "retail": 3, "industrial": 4, "railway": 4, "education": 5,
                "religious": 6, "construction": 4, "military": 4}


def overpass(key, bbox):
    os.makedirs(OSM_CACHE, exist_ok=True)
    s, w, n, e = bbox
    q = f"""[out:json][timeout:300][maxsize:1073741824][bbox:{s},{w},{n},{e}];
(
  way[highway~"{ROAD_RE}"];
  way[railway~"^(tram|rail|light_rail|narrow_gauge|funicular)$"];
  way[building]; relation[building][type=multipolygon];
  way[natural=water]; relation[natural=water]; way[waterway=riverbank]; relation[waterway=riverbank];
  way[waterway~"^(river|canal|stream)$"];
  way[landuse]; relation[landuse][type=multipolygon];
  way[leisure~"^(park|garden|pitch|playground|stadium|track)$"]; relation[leisure~"^(park|garden)$"];
  way[natural~"^(wood|scrub|grassland|heath)$"]; relation[natural~"^(wood|scrub)$"];
  way[amenity~"^(grave_yard|university|college|school|hospital)$"];
  node[place~"^(suburb|quarter|neighbourhood|square)$"]; way[place=square];
  node[railway~"^(station|halt)$"];
  relation[route=trolleybus];
);
out geom;"""
    path = os.path.join(OSM_CACHE, key + "-" + hashlib.sha1(q.encode()).hexdigest()[:10] + ".json")
    if os.path.exists(path):
        with open(path) as f:
            return json.load(f)
    data = urllib.parse.urlencode({"data": q}).encode()
    servers = ([OVERPASS_CH] if CITIES.get(key, {}).get("lidar") == "ch" else []) + OVERPASS
    for attempt in range(6):
        url = servers[attempt % len(servers)]
        try:
            print(f"  overpass ({url.split('/')[2]})…", flush=True)
            req = urllib.request.Request(url, data=data, headers=UA)
            with urllib.request.urlopen(req, timeout=400) as r:
                raw = r.read()
            try:
                j = json.loads(raw)
            except ValueError:
                raise ValueError("not JSON: " + raw[:160].decode("utf-8", "replace").replace("\n", " "))
            with open(path, "wb") as f:
                f.write(raw)
            return j
        except Exception as ex:  # busy server: wait and retry
            print("   failed:", ex, flush=True)
            time.sleep(20 + 20 * attempt)
    raise SystemExit("Overpass failed")


def tile(z, x, y):
    os.makedirs(DEM_CACHE, exist_ok=True)
    p = os.path.join(DEM_CACHE, f"{z}_{x}_{y}.png")
    if not os.path.exists(p):
        req = urllib.request.Request(TILE_URL.format(z=z, x=x, y=y), headers=UA)
        with urllib.request.urlopen(req, timeout=60) as r:
            open(p, "wb").write(r.read())
    a = np.asarray(Image.open(p).convert("RGB"), dtype=np.float64)
    return a[:, :, 0] * 256 + a[:, :, 1] + a[:, :, 2] / 256 - 32768


def dem(lat, lon):
    """bilinear elevation at arrays of lat/lon, zoom-15 terrarium tiles"""
    n = 2 ** ZOOM
    px = (lon + 180) / 360 * n * 256
    lr = np.radians(lat)
    py = (1 - np.log(np.tan(lr) + 1 / np.cos(lr)) / math.pi) / 2 * n * 256
    tx0, tx1 = int(px.min() // 256), int(px.max() // 256) + 1
    ty0, ty1 = int(py.min() // 256), int(py.max() // 256) + 1
    big = np.zeros(((ty1 - ty0 + 1) * 256, (tx1 - tx0 + 1) * 256))
    for ty in range(ty0, ty1 + 1):
        for tx in range(tx0, tx1 + 1):
            big[(ty - ty0) * 256:(ty - ty0 + 1) * 256, (tx - tx0) * 256:(tx - tx0 + 1) * 256] = tile(ZOOM, tx, ty)
    fx, fy = px - tx0 * 256 - 0.5, py - ty0 * 256 - 0.5
    i, j = np.floor(fx).astype(int), np.floor(fy).astype(int)
    u, v = fx - i, fy - j
    return ((big[j, i] * (1 - u) + big[j, i + 1] * u) * (1 - v) + (big[j + 1, i] * (1 - u) + big[j + 1, i + 1] * u) * v)


def utm(lat, lon, zone=34):
    """ETRS89 latitude/longitude -> UTM easting, northing in metres (Krüger series, mm-accurate)"""
    a, f = 6378137.0, 1 / 298.257222101
    n = f / (2 - f)
    A = a / (1 + n) * (1 + n ** 2 / 4 + n ** 4 / 64)
    al = [n / 2 - 2 * n ** 2 / 3 + 5 * n ** 3 / 16, 13 * n ** 2 / 48 - 3 * n ** 3 / 5, 61 * n ** 3 / 240]
    la, lo = np.radians(lat), np.radians(lon) - math.radians(zone * 6 - 183)
    e = 2 * math.sqrt(n) / (1 + n)
    t = np.sinh(np.arctanh(np.sin(la)) - e * np.arctanh(e * np.sin(la)))
    xi, eta = np.arctan2(t, np.cos(lo)), np.arctanh(np.sin(lo) / np.sqrt(1 + t ** 2))
    E = eta + sum(al[j] * np.cos(2 * (j + 1) * xi) * np.sinh(2 * (j + 1) * eta) for j in range(3))
    N = xi + sum(al[j] * np.sin(2 * (j + 1) * xi) * np.cosh(2 * (j + 1) * eta) for j in range(3))
    return 500000 + 0.9996 * A * E, 0.9996 * A * N


SK_TILE = 2000   # metres per downloaded tile


def sk_tile(e0, n0):
    """one 2 km square of DMR 5.0 at FINE metres (rows from north to south), cached; NaN where there's no data"""
    os.makedirs(LIDAR_CACHE, exist_ok=True)
    fn = os.path.join(LIDAR_CACHE, f"dmr5_{e0}_{n0}_{FINE}.npy")
    if os.path.exists(fn):
        return np.load(fn)
    url = (f"{SK_WCS}?service=WCS&version=2.0.1&request=GetCoverage&coverageId=el__EL.GridCoverage&format=image/tiff"
           f"&subset=E({e0},{e0 + SK_TILE})&subset=N({n0},{n0 + SK_TILE})&scalefactor={1 / FINE}")
    for attempt in range(5):
        try:
            data = urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=300).read()
            a = np.array(Image.open(io.BytesIO(data)), dtype=np.float32)
            break
        except Exception as ex:  # busy server: wait and try again
            print(f"   lidar tile {e0},{n0} failed ({ex}), retrying", flush=True)
            time.sleep(5 * (attempt + 1))
    else:
        raise RuntimeError("DMR 5.0 download failed")
    a[(a < -100) | (a > 3000)] = np.nan
    np.save(fn, a)
    return a


def lidar_sk(lat, lon):
    """DMR 5.0 ground height at arrays of latitude/longitude (bilinear between the 2.5 m samples)"""
    E, N = utm(lat, lon)
    e0, e1 = int(E.min() // SK_TILE) * SK_TILE, int(E.max() // SK_TILE + 1) * SK_TILE
    n0, n1 = int(N.min() // SK_TILE) * SK_TILE, int(N.max() // SK_TILE + 1) * SK_TILE
    k = int(SK_TILE / FINE)
    big = np.full(((n1 - n0) // SK_TILE * k, (e1 - e0) // SK_TILE * k), np.nan, dtype=np.float32)
    tiles = [(te, tn) for tn in range(n0, n1, SK_TILE) for te in range(e0, e1, SK_TILE)]
    for c, (te, tn) in enumerate(tiles):
        if c % 10 == 0:
            print(f"  laser terrain {c}/{len(tiles)} tiles", flush=True)
        t = sk_tile(te, tn)
        r = (n1 - tn - SK_TILE) // SK_TILE * k, (te - e0) // SK_TILE * k
        big[r[0]:r[0] + t.shape[0], r[1]:r[1] + t.shape[1]] = t[:k, :k]
    # pixel centres: E = e0 + FINE * (i + 0.5), N = n1 - FINE * (j + 0.5)
    fx, fy = (E - e0) / FINE - 0.5, (n1 - N) / FINE - 0.5
    i = np.clip(np.floor(fx).astype(int), 0, big.shape[1] - 2); j = np.clip(np.floor(fy).astype(int), 0, big.shape[0] - 2)
    u, v = fx - i, fy - j
    return ((big[j, i] * (1 - u) + big[j, i + 1] * u) * (1 - v) + (big[j + 1, i] * (1 - u) + big[j + 1, i + 1] * u) * v)


def lv95(lat, lon):
    """WGS84 latitude/longitude -> Swiss LV95 easting, northing in metres (swisstopo's approximate formulas, ~1 m)"""
    p = (np.asarray(lat) * 3600 - 169028.66) / 10000
    l = (np.asarray(lon) * 3600 - 26782.5) / 10000
    E = 2600072.37 + 211455.93 * l - 10938.51 * l * p - 0.36 * l * p ** 2 - 44.54 * l ** 3
    N = 1200147.07 + 308807.95 * p + 3745.25 * l ** 2 + 76.63 * p ** 2 - 194.56 * l ** 2 * p + 119.79 * p ** 3
    return E, N


CH_RES = 2.0     # metres per sample of the swissALTI3D tiles used
_ch_index = {}


def ch_index(lat, lon):
    """the newest swissALTI3D tile over each 1 km square around these points: {(E km, N km): url}"""
    s, w, n, e = float(np.min(lat)) - 0.01, float(np.min(lon)) - 0.01, float(np.max(lat)) + 0.01, float(np.max(lon)) + 0.01
    key = f"{s:.3f},{w:.3f},{n:.3f},{e:.3f}"
    if key in _ch_index:
        return _ch_index[key]
    os.makedirs(LIDAR_CACHE, exist_ok=True)
    fn = os.path.join(LIDAR_CACHE, "alti3d-index-" + hashlib.sha1(key.encode()).hexdigest()[:10] + ".json")
    if os.path.exists(fn):
        with open(fn) as f:
            items = json.load(f)
    else:
        items, url = [], f"{CH_STAC}?bbox={w},{s},{e},{n}&limit=100"
        while url:
            j = json.loads(urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=120).read())
            for f in j["features"]:
                for k, a in f["assets"].items():
                    if k.endswith(f"_{CH_RES:g}_2056_5728.tif"):
                        items.append([f["id"], a["href"]])
            url = next((l["href"] for l in j.get("links", []) if l.get("rel") == "next"), None)
        with open(fn, "w") as f:
            json.dump(items, f)
    best = {}
    for iid, href in items:   # swissalti3d_<year>_<E km>-<N km>
        _, year, en = iid.split("_")
        E, N = (int(v) for v in en.split("-"))
        if (E, N) not in best or year > best[(E, N)][0]:
            best[(E, N)] = (year, href)
    _ch_index[key] = {k: v[1] for k, v in best.items()}
    return _ch_index[key]


def ch_tile(url):
    """one 1 km swissALTI3D tile (rows from north to south), cached; NaN where there's no data"""
    os.makedirs(LIDAR_CACHE, exist_ok=True)
    fn = os.path.join(LIDAR_CACHE, url.rsplit("/", 1)[1].replace(".tif", ".npy"))
    if os.path.exists(fn):
        return np.load(fn)
    for attempt in range(5):
        try:
            data = urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=300).read()
            a = np.array(Image.open(io.BytesIO(data)), dtype=np.float32)
            break
        except Exception as ex:  # busy server: wait and try again
            print(f"   swissALTI3D tile failed ({ex}), retrying", flush=True)
            time.sleep(5 * (attempt + 1))
    else:
        raise RuntimeError("swissALTI3D download failed")
    a[(a < -100) | (a > 5000)] = np.nan
    np.save(fn, a)
    return a


def lidar_ch(lat, lon):
    """swissALTI3D ground height at arrays of latitude/longitude (bilinear between the 2 m samples)"""
    E, N = lv95(lat, lon)
    idx = ch_index(lat, lon)
    e0, e1 = int(E.min() // 1000) * 1000, int(E.max() // 1000 + 1) * 1000
    n0, n1 = int(N.min() // 1000) * 1000, int(N.max() // 1000 + 1) * 1000
    k = int(1000 / CH_RES)
    big = np.full(((n1 - n0) // 1000 * k, (e1 - e0) // 1000 * k), np.nan, dtype=np.float32)
    tiles = [(te, tn) for tn in range(n0, n1, 1000) for te in range(e0, e1, 1000)]
    for c, (te, tn) in enumerate(tiles):
        url = idx.get((te // 1000, tn // 1000))
        if not url:
            continue
        if c % 10 == 0:
            print(f"  laser terrain {c}/{len(tiles)} tiles", flush=True)
        t = ch_tile(url)
        r = (n1 - tn - 1000) // 1000 * k, (te - e0) // 1000 * k
        big[r[0]:r[0] + k, r[1]:r[1] + k] = t[:k, :k]
    # pixel centres: E = e0 + RES * (i + 0.5), N = n1 - RES * (j + 0.5)
    fx, fy = (E - e0) / CH_RES - 0.5, (n1 - N) / CH_RES - 0.5
    i = np.clip(np.floor(fx).astype(int), 0, big.shape[1] - 2); j = np.clip(np.floor(fy).astype(int), 0, big.shape[0] - 2)
    u, v = fx - i, fy - j
    return ((big[j, i] * (1 - u) + big[j, i + 1] * u) * (1 - v) + (big[j + 1, i] * (1 - u) + big[j + 1, i + 1] * u) * v)


def fine_layer(Hf, H):
    """the 10 m cells whose plain surface (two triangles, as the game draws it) misses the 2.5 m ground by more
    than FINE_TOL, plus a cell round them; returns (bitmask of refined cells, int16 cm offsets of their points from
    the plain surface, in the order the game reads them)"""
    F = int(CELL / FINE)
    nz, nx = H.shape
    cz, cx = nz - 1, nx - 1
    err = np.zeros((cz, cx), dtype=np.float32)
    h00, h10, h01, h11 = H[:-1, :-1], H[:-1, 1:], H[1:, :-1], H[1:, 1:]
    plain = {}
    for b in range(F + 1):
        for a in range(F + 1):
            tx, tz = a / F, b / F
            if tx + tz <= 1:
                p = h00 + (h10 - h00) * tx + (h01 - h00) * tz
            else:
                p = h11 + (h01 - h11) * (1 - tx) + (h10 - h11) * (1 - tz)
            plain[a, b] = p
            f = Hf[b:b + cz * F:F, a:a + cx * F:F]
            err = np.maximum(err, np.abs(f - p))
    R = err > FINE_TOL
    # a cell round each, so where refined ground meets plain ground it is close to the plain surface anyway
    Rd = R.copy()
    Rd[1:, :] |= R[:-1, :]; Rd[:-1, :] |= R[1:, :]; Rd[:, 1:] |= R[:, :-1]; Rd[:, :-1] |= R[:, 1:]
    # each fine point once: cells in order, each cell's points row by row, skipping points already given
    seen = np.zeros(((cz * F) + 1, (cx * F) + 1), dtype=bool)
    out = []
    cells = np.nonzero(Rd.ravel())[0]
    for k in cells:
        j, i = divmod(int(k), cx)
        for b in range(F + 1):
            for a in range(F + 1):
                fj, fi = j * F + b, i * F + a
                if seen[fj, fi]:
                    continue
                seen[fj, fi] = True
                out.append(Hf[fj, fi] - plain[a, b][j, i])
    off = np.clip(np.round(np.array(out, dtype=np.float64) * 100), -32767, 32767).astype("<i2")
    return np.packbits(Rd.ravel(), bitorder="little"), off, int(R.sum()), int(Rd.sum())


class Proj:
    def __init__(self, bbox):
        s, w, n, e = bbox
        self.s, self.w, self.n, self.e = bbox
        self.kx = 111320.0 * math.cos(math.radians((s + n) / 2))
        self.kz = 110574.0
        self.W = (e - w) * self.kx
        self.D = (n - s) * self.kz

    def xy(self, lat, lon):
        return ((lon - self.w) * self.kx, (self.n - lat) * self.kz)

    def ll(self, x, z):
        return (self.n - z / self.kz, self.w + x / self.kx)


def dp(pts, eps):
    """Douglas-Peucker"""
    if len(pts) < 3:
        return pts
    a, b = np.array(pts[0]), np.array(pts[-1])
    ab = b - a
    L = math.hypot(*ab)
    best, idx = -1, 0
    for k in range(1, len(pts) - 1):
        p = np.array(pts[k])
        d = abs(ab[0] * (a[1] - p[1]) - ab[1] * (a[0] - p[0])) / L if L > 1e-9 else math.hypot(*(p - a))
        if d > best:
            best, idx = d, k
    if best <= eps:
        return [pts[0], pts[-1]]
    return dp(pts[:idx + 1], eps)[:-1] + dp(pts[idx:], eps)


def clip(poly, W, D):
    """Sutherland-Hodgman clip of a ring to the map rectangle"""
    def cut(pts, inside, inter):
        out = []
        for i in range(len(pts)):
            p, q = pts[i - 1], pts[i]
            if inside(q):
                if not inside(p):
                    out.append(inter(p, q))
                out.append(q)
            elif inside(p):
                out.append(inter(p, q))
        return out

    def ix(p, q, X):
        t = (X - p[0]) / (q[0] - p[0])
        return (X, p[1] + t * (q[1] - p[1]))

    def iz(p, q, Z):
        t = (Z - p[1]) / (q[1] - p[1])
        return (p[0] + t * (q[0] - p[0]), Z)
    pts = poly
    for inside, inter in ((lambda p: p[0] >= 0, lambda p, q: ix(p, q, 0)), (lambda p: p[0] <= W, lambda p, q: ix(p, q, W)),
                          (lambda p: p[1] >= 0, lambda p, q: iz(p, q, 0)), (lambda p: p[1] <= D, lambda p, q: iz(p, q, D))):
        if not pts:
            break
        pts = cut(pts, inside, inter)
    return pts


def area(r):
    a = 0
    for i in range(len(r)):
        x1, z1 = r[i - 1]
        x2, z2 = r[i]
        a += x1 * z2 - x2 * z1
    return a / 2


def rings_of(el, P):
    """outer and inner rings (local metres) of a closed way or multipolygon relation"""
    if el["type"] == "way":
        g = el.get("geometry") or []
        if len(g) < 4:
            return [], []
        return [[P.xy(p["lat"], p["lon"]) for p in g]], []
    outer, inner = [], []
    for role, dst in (("outer", outer), ("inner", inner)):
        segs = [[(p["lat"], p["lon"]) for p in m["geometry"]] for m in el.get("members", [])
                if m.get("type") == "way" and m.get("role", "outer") in ((role, "") if role == "outer" else (role,)) and m.get("geometry")]
        # stitch the member ways into rings by matching end points
        while segs:
            ring = segs.pop(0)
            changed = True
            while ring[0] != ring[-1] and changed:
                changed = False
                for k, s in enumerate(segs):
                    if s[0] == ring[-1]:
                        ring += s[1:]
                    elif s[-1] == ring[-1]:
                        ring += s[::-1][1:]
                    elif s[-1] == ring[0]:
                        ring = s[:-1] + ring
                    elif s[0] == ring[0]:
                        ring = s[::-1][:-1] + ring
                    else:
                        continue
                    segs.pop(k)
                    changed = True
                    break
            if len(ring) >= 4:
                dst.append([P.xy(a, b) for a, b in ring])
    return outer, inner


def dm(v):
    return int(round(v * 10))


def flat(pts):
    out = []
    for x, z in pts:
        out += [dm(x), dm(z)]
    return out


def parse_height(t):
    for k in ("height", "building:height"):
        v = t.get(k)
        if v:
            try:
                return float(v.replace("m", "").replace(",", ".").split(";")[0].strip())
            except ValueError:
                pass
    v = t.get("building:levels")
    if v:
        try:
            lv = float(v.replace(",", ".").split(";")[0])
            roof = t.get("roof:levels")
            try:
                lv += 0.5 * float(roof) if roof else 0
            except ValueError:
                pass
            return lv * 3.2 + 1.5
        except ValueError:
            pass
    return None


RAIL_RE = "^(rail|light_rail|narrow_gauge|funicular)$"


def rail_entry(t, g):
    """a railway line as the data file has it: [flags, points]; flags 1 a siding or yard track, 2 in a tunnel (not
    drawn, but trains go through), 4 on a bridge"""
    bridge = t.get("bridge") not in (None, "no", "abandoned")
    tunnel = t.get("tunnel") in ("yes", "building_passage")
    return [(1 if t.get("service") else 0) | (2 if tunnel else 0) | (4 if bridge and not tunnel else 0), flat(dp(g, 0.8 if not bridge else 0.3))]


def refresh_rails(key):
    """only the railways of a city already baked: fetched again and put in place of the old list"""
    C = CITIES[key]
    P = Proj(C["bbox"])
    path = os.path.join(ROOT, "data", key + ".js")
    with open(path) as f:
        head, body = f.read().split("] = ", 1)
    out = json.loads(body.rstrip().rstrip(";"))
    s, w, n, e = C["bbox"]
    q = f'[out:json][timeout:120][bbox:{s},{w},{n},{e}];way[railway~"{RAIL_RE}"];out geom;'
    cache = os.path.join(OSM_CACHE, key + "-rails-" + hashlib.sha1(q.encode()).hexdigest()[:10] + ".json")
    os.makedirs(OSM_CACHE, exist_ok=True)
    if os.path.exists(cache):
        j = json.load(open(cache))
    else:
        data = urllib.parse.urlencode({"data": q}).encode()
        for attempt in range(6):
            url = OVERPASS[attempt % len(OVERPASS)]
            try:
                print(f"  overpass ({url.split('/')[2]})…", flush=True)
                with urllib.request.urlopen(urllib.request.Request(url, data=data, headers=UA), timeout=200) as r:
                    raw = r.read()
                j = json.loads(raw)
                open(cache, "wb").write(raw)
                break
            except Exception as ex:
                print("   failed:", ex, flush=True)
                time.sleep(10 + 10 * attempt)
        else:
            raise SystemExit("Overpass failed")
    rails = []
    for el in j["elements"]:
        t = el.get("tags", {})
        g = [P.xy(p["lat"], p["lon"]) for p in el.get("geometry", [])]
        if len(g) >= 2:
            rails.append(rail_entry(t, g))
    out["rails"] = rails
    with open(path, "w") as f:
        f.write(head + "] = ")
        json.dump(out, f, separators=(",", ":"), ensure_ascii=False)
        f.write(";\n")
    print(f"  {key}: {len(rails)} railway lines, {sum(1 for r in rails if r[0] & 4)} of them bridges, {sum(1 for r in rails if r[0] & 2)} tunnels", flush=True)


# a bridge's build, from OSM's bridge:structure (on the bridge's outline, man_made=bridge, or on the way itself):
# what the game builds under the deck (6: a humpback, an old stone bridge of a few arches)
BRIDGE_KINDS = {"beam": 1, "girder": 1, "humpback": 6, "simple-suspension": 1, "arch": 2, "truss": 3, "cable-stayed": 4,
                "suspension": 5, "floating": 1, "cantilever": 1}
# and from OSM's bridge=*: a viaduct (a row of spans across a valley) or a covered bridge (a roofed timber one)
BRIDGE_TYPES = ("viaduct", "covered")
# what the map doesn't say about a few landmark bridges, by OSM element: their material
BRIDGE_FACTS = {
    331291933: {"material": "steel"},     # Bern, Kirchenfeldbrücke (1883): two steel lattice arches
    368816167: {"material": "steel"},     # Bern, Kornhausbrücke (1898): a steel lattice arch
}


def refresh_bridges(key):
    """the bridges' outlines and how each is built (arch, truss, beam ...), for a city already baked:
    bridges: [[kind, name, ring or line (flat), material, type]] (kind 0: not known; type: viaduct, covered or "")"""
    C = CITIES[key]
    P = Proj(C["bbox"])
    path = os.path.join(ROOT, "data", key + ".js")
    with open(path) as f:
        head, body = f.read().split("] = ", 1)
    out = json.loads(body.rstrip().rstrip(";"))
    s, w, n, e = C["bbox"]
    q = (f'[out:json][timeout:120][bbox:{s},{w},{n},{e}];'
         '(way[man_made=bridge];relation[man_made=bridge];way[bridge]["bridge:structure"];);out tags geom;')
    cache = os.path.join(OSM_CACHE, key + "-bridges-" + hashlib.sha1(q.encode()).hexdigest()[:10] + ".json")
    os.makedirs(OSM_CACHE, exist_ok=True)
    if os.path.exists(cache):
        j = json.load(open(cache))
    else:
        data = urllib.parse.urlencode({"data": q}).encode()
        servers = ([OVERPASS_CH] if C.get("lidar") == "ch" else []) + OVERPASS
        for attempt in range(6):
            url = servers[attempt % len(servers)]
            try:
                print(f"  overpass ({url.split('/')[2]})…", flush=True)
                with urllib.request.urlopen(urllib.request.Request(url, data=data, headers=UA), timeout=200) as r:
                    raw = r.read()
                j = json.loads(raw)
                open(cache, "wb").write(raw)
                break
            except Exception as ex:
                print("   failed:", ex, flush=True)
                time.sleep(10 + 10 * attempt)
        else:
            raise SystemExit("Overpass failed")
    bridges, shapes = [], []
    for el in j["elements"]:
        t = el.get("tags", {})
        kind = BRIDGE_KINDS.get(t.get("bridge:structure", ""), 0)
        name = t.get("name") or t.get("bridge:name") or ""
        mat = t.get("material") or t.get("bridge:material") or BRIDGE_FACTS.get(el["id"], {}).get("material", "")
        typ = t.get("bridge") if t.get("bridge") in BRIDGE_TYPES else ""
        if el["type"] == "way":
            rings = [el.get("geometry", [])]
        else:          # (a multipolygon: its outer ways)
            rings = [m.get("geometry", []) for m in el.get("members", []) if m.get("role") == "outer"]
        for r in rings:
            g = [P.xy(p["lat"], p["lon"]) for p in r]
            if len(g) >= 2:
                bridges.append([kind, name, flat(dp(g, 0.5)), mat, typ])
                shapes.append(g)
    # (a bridge's type is often on the street across it rather than on its outline: an outline the street's middle
    # lies in is that type too)
    def inside(g, x, y):
        c = False
        for i in range(len(g)):
            (x1, y1), (x2, y2) = g[i - 1], g[i]
            if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
                c = not c
        return c
    for b, g in zip(bridges, shapes):
        closed = len(g) >= 4 and math.hypot(g[0][0] - g[-1][0], g[0][1] - g[-1][1]) < 0.5
        if not b[4] or closed:
            continue
        mx, my = g[len(g) // 2] if len(g) % 2 else ((g[len(g) // 2 - 1][0] + g[len(g) // 2][0]) / 2, (g[len(g) // 2 - 1][1] + g[len(g) // 2][1]) / 2)
        for o, h in zip(bridges, shapes):
            if not o[4] and len(h) >= 4 and inside(h, mx, my):
                o[4] = b[4]
    out["bridges"] = bridges
    with open(path, "w") as f:
        f.write(head + "] = ")
        json.dump(out, f, separators=(",", ":"), ensure_ascii=False)
        f.write(";\n")
    known = collections.Counter(b[0] for b in bridges)
    print(f"  {key}: {len(bridges)} bridges, by kind {dict(known)}, {sum(1 for b in bridges if b[4])} viaducts or covered", flush=True)


def refresh_traffic(key):
    """how traffic is ruled, for a city already baked (its streets stay as they are, found again by their points):
    traffic: {signals, yield, stop, cross: [x, z, ...], ring: [edge ...] (in a roundabout),
              turns: [[from edge, node, to edge, 1 the only way allowed or 0 not allowed, 1 buses may]],
              lanes: [[edge, arrows its way, arrows the other way]], cover: [edge ...] (under a building or a roof),
              roofs: [[x, z, ...] ...] (roofs on posts)}"""
    C = CITIES[key]
    P = Proj(C["bbox"])
    path = os.path.join(ROOT, "data", key + ".js")
    with open(path) as f:
        head, body = f.read().split("] = ", 1)
    out = json.loads(body.rstrip().rstrip(";"))
    s, w, n, e = C["bbox"]
    q = (f'[out:json][timeout:180][bbox:{s},{w},{n},{e}];'
         '(node[highway~"^(traffic_signals|give_way|stop|crossing|mini_roundabout)$"];way[highway][junction~"^(roundabout|circular)$"];'
         'way[highway]["turn:lanes"];way[highway]["turn:lanes:forward"];way[highway]["turn:lanes:backward"];'
         'way[highway][tunnel=building_passage];way[highway][covered][covered!=no];way[building=roof];relation[type=restriction];);out geom;')
    cache = os.path.join(OSM_CACHE, key + "-traffic-" + hashlib.sha1(q.encode()).hexdigest()[:10] + ".json")
    os.makedirs(OSM_CACHE, exist_ok=True)
    if os.path.exists(cache):
        j = json.load(open(cache))
    else:
        data = urllib.parse.urlencode({"data": q}).encode()
        servers = ([OVERPASS_CH] if C.get("lidar") == "ch" else []) + OVERPASS
        for attempt in range(6):
            url = servers[attempt % len(servers)]
            try:
                print(f"  overpass ({url.split('/')[2]})…", flush=True)
                with urllib.request.urlopen(urllib.request.Request(url, data=data, headers=UA), timeout=200) as r:
                    raw = r.read()
                j = json.loads(raw)
                if not j["elements"]:
                    raise ValueError("nothing in the answer")
                open(cache, "wb").write(raw)
                break
            except Exception as ex:
                print("   failed:", ex, flush=True)
                time.sleep(10 + 10 * attempt)
        else:
            raise SystemExit("Overpass failed")
    N, E = out["nodes"], out["edges"]
    at = lambda p: (dm(P.xy(p["lat"], p["lon"])[0]), dm(P.xy(p["lat"], p["lon"])[1]))
    pts = []                                 # each street's points, its ends first and last
    ends = collections.defaultdict(list)
    for i, d in enumerate(E):
        a, b, inner = d[0], d[1], d[6]
        pts.append([(N[2 * a], N[2 * a + 1]), *zip(inner[::2], inner[1::2]), (N[2 * b], N[2 * b + 1])])
        ends[pts[i][0]].append(i)
        ends[pts[i][-1]].append(i)
    def streets(geom):
        """the streets that lie on a way: [edge, whether it runs the way's direction]"""
        order, res = {}, []
        for k, p in enumerate(geom or []):
            if p:
                order.setdefault(at(p), []).append(k)
        for p in order:
            for i in ends.get(p, ()):
                if pts[i][0] == p and all(x in order for x in pts[i]) and not E[i][3] & 32:
                    ks = [order[x][0] for x in pts[i]]
                    res.append((i, ks[-1] > ks[0]))
        return res
    T = {"signals": [], "yield": [], "stop": [], "cross": [], "ring": [], "turns": [], "lanes": [], "cover": [], "roofs": []}
    kinds = {"traffic_signals": "signals", "give_way": "yield", "stop": "stop", "crossing": "cross"}
    skipped = 0
    for el in j["elements"]:
        t = el.get("tags", {})
        if el["type"] == "node":
            x, z = at(el)
            hw = t.get("highway")
            if hw == "crossing" and t.get("crossing") in ("unmarked", "no") or t.get("crossing:markings") == "no":
                continue
            if hw in kinds:
                T[kinds[hw]] += [x, z]
            if hw == "crossing" and t.get("crossing") == "traffic_signals":
                T["signals"] += [x, z]
        elif el["type"] == "way" and t.get("building") == "roof":
            g = [P.xy(p["lat"], p["lon"]) for p in el["geometry"] if p]
            if len(g) >= 4:
                T["roofs"].append(flat(g[:-1]))
        elif el["type"] == "way":
            own = streets(el.get("geometry"))
            if t.get("junction") in ("roundabout", "circular"):
                T["ring"] += [i for i, _ in own]
            if t.get("tunnel") == "building_passage" or t.get("covered") not in (None, "no"):
                T["cover"] += [i for i, _ in own]
            fw, bw = t.get("turn:lanes:forward") or t.get("turn:lanes") or "", t.get("turn:lanes:backward") or ""
            if t.get("oneway") == "-1":
                fw, bw = bw, fw
            if fw or bw:
                T["lanes"] += [[i, *((fw, bw) if same else (bw, fw))] for i, same in own if not (E[i][3] & 1 and not same)]
        elif el["type"] == "relation":
            kind = t.get("restriction") or t.get("restriction:motor_vehicle") or ""
            m = el.get("members", [])
            via = [x for x in m if x["role"] == "via"]
            if not kind.startswith(("no_", "only_")) or len(via) != 1 or via[0]["type"] != "node" or "lat" not in via[0]:
                skipped += bool(kind)
                continue
            v = at(via[0])
            side = lambda role: [i for x in m if x["role"] == role for i, _ in streets(x.get("geometry")) if v in (pts[i][0], pts[i][-1])]
            bus = 1 if set((t.get("except") or "").replace(" ", "").split(";")) & {"bus", "psv"} else 0
            for a in side("from"):
                for b in side("to"):
                    nd = E[a][0] if pts[a][0] == v else E[a][1]
                    T["turns"].append([a, nd, b, 1 if kind.startswith("only_") else 0, bus])
    for k in ("ring", "cover"):
        T[k] = sorted(set(T[k]))
    out["traffic"] = T
    with open(path, "w") as f:
        f.write(head + "] = ")
        json.dump(out, f, separators=(",", ":"), ensure_ascii=False)
        f.write(";\n")
    print(f"  {key}: {len(T['signals']) // 2} signals, {len(T['yield']) // 2} give way, {len(T['stop']) // 2} stop, {len(T['cross']) // 2} crossings, "
          f"{len(T['ring'])} streets in roundabouts, {len(T['turns'])} turn rules ({skipped} over a way, left out), {len(T['lanes'])} with arrows, "
          f"{len(T['cover'])} covered, {len(T['roofs'])} roofs", flush=True)


def catalog_entry(m):
    """What the menu shows about a city, without loading its map."""
    hs = np.frombuffer(base64.b64decode(m["heights"]), dtype="<u2")
    edges = m["edges"]
    return {"key": m["key"], "name": m["name"], "region": m["region"], "level": m.get("level"), "about": m.get("about", ""),
            "w": m["w"], "h": m["h"], "cell": m["cell"], "minH": round(m["minH"]), "maxH": round(m["minH"] + float(hs.max()) * m["scale"]),
            "buildings": len(m["buildings"]), "tracks": sum(1 for e in edges if e[3] & 8), "wires": sum(1 for e in edges if e[3] & 16),
            "stations": sum(1 for s in m["stations"] if s.get("major")), "bytes": 0}


def write_catalog():
    """data/cities.js: the list of cities for the menu, so the page loads a city's (large) map only when it's played."""
    d = os.path.join(ROOT, "data")
    cat = {}
    known = list(CITIES)
    files = [f for f in os.listdir(d) if f.endswith(".js") and f != "cities.js"]
    for fn in sorted(files, key=lambda f: (known.index(f[:-3]) if f[:-3] in known else len(known), f)):
        path = os.path.join(d, fn)
        with open(path, encoding="utf-8") as f:
            t = f.read()
        m = json.loads(t[t.index("] = ", t.index("CITY_MAPS[")) + 4:].rstrip().rstrip(";"))
        e = catalog_entry(m)
        e["bytes"] = os.path.getsize(path)
        cat[m["key"]] = e
    with open(os.path.join(d, "cities.js"), "w", encoding="utf-8") as f:
        f.write("// written by tools/fetch_city.py: the cities in data/, for the menu (each city's map loads when it's played)\n")
        f.write("window.CITIES = ")
        json.dump(cat, f, ensure_ascii=False, indent=1)
        f.write(";\n")
    print(f"data/cities.js: {', '.join(cat)}", flush=True)


def bake(key):
    C = CITIES[key]
    print(f"{key}: {C['name']}", flush=True)
    P = Proj(C["bbox"])
    W, D = P.W, P.D

    # ---- elevation grid ----
    nx, nz = int(W // CELL) + 1, int(D // CELL) + 1
    xs, zs = np.meshgrid(np.arange(nx) * CELL, np.arange(nz) * CELL)
    lat, lon = P.ll(xs, zs)
    fine = None
    if C.get("lidar") in ("sk", "ch"):
        laser = lidar_sk if C["lidar"] == "sk" else lidar_ch
        # the measured ground every 2.5 m, row by row; the 10 m grid is every fourth point of it
        F = int(CELL / FINE)
        fnx, fnz = (nx - 1) * F + 1, (nz - 1) * F + 1
        fx = np.arange(fnx) * FINE
        Hf = np.zeros((fnz, fnx), dtype=np.float32)
        for r0 in range(0, fnz, 400):
            zz = np.arange(r0, min(fnz, r0 + 400)) * FINE
            gx, gz = np.meshgrid(fx, zz)
            la, lo = P.ll(gx, gz)
            Hf[r0:r0 + len(zz)] = laser(la, lo)
        miss = np.isnan(Hf)
        if miss.any():  # outside the survey (abroad): the coarse tiles
            print(f"  {miss.mean() * 100:.2f}% of the ground has no laser data: filled from the terrain tiles", flush=True)
            jj, ii = np.nonzero(miss)
            la, lo = P.ll(ii * FINE, jj * FINE)
            Hf[jj, ii] = dem(la, lo)
        # the Slovak service gives heights above the GRS80 ellipsoid (the geoid lies ~40 m above it there), the Swiss
        # one above Swiss sea level: take off the offset to the sea-level heights of the terrain tiles (one number:
        # it changes by well under a metre across a city)
        sj, si = np.meshgrid(np.arange(0, fnz, 40), np.arange(0, fnx, 40), indexing="ij")
        la, lo = P.ll(si * FINE, sj * FINE)
        geoid = float(np.nanmedian(Hf[sj, si] - dem(la, lo)))
        Hf -= geoid
        print(f"  geoid offset {geoid:.1f} m", flush=True)
        # even out the laser ground over 7.5 m: kerbs, garden walls and survey noise are below what the game shows
        Hs = Hf.copy()
        Hs[1:-1, 1:-1] = sum(Hf[1 + dj:fnz - 1 + dj, 1 + di:fnx - 1 + di] for dj in (-1, 0, 1) for di in (-1, 0, 1)) / 9
        Hf = Hs
        H = Hf[::F, ::F].astype(np.float64)
        bits, off, n_err, n_ref = fine_layer(Hf, H)
        print(f"  2.5 m detail in {n_ref} of {(nx - 1) * (nz - 1)} cells ({n_err} off by more than {FINE_TOL} m), {len(off)} points", flush=True)
        fine = {"tol": FINE_TOL, "cells": base64.b64encode(bits.tobytes()).decode(), "cm": base64.b64encode(off.tobytes()).decode()}
        source = "DMR 5.0 laser terrain (ÚGKK SR, CC BY 4.0)" if C["lidar"] == "sk" else "swissALTI3D laser terrain (swisstopo)"
    else:
        H = np.zeros_like(xs)
        for dx, dz in ((-2.5, -2.5), (2.5, -2.5), (-2.5, 2.5), (2.5, 2.5)):
            la, lo = P.ll(xs + dx, zs + dz)
            H += dem(la, lo) / 4
        # the tiles carry some building and bridge noise; a light smoothing keeps streets drivable
        Hs = H.copy()
        Hs[1:-1, 1:-1] = (H[1:-1, 1:-1] * 4 + H[:-2, 1:-1] + H[2:, 1:-1] + H[1:-1, :-2] + H[1:-1, 2:]) / 8
        H = Hs
        source = "AWS Terrain Tiles"
    minH = float(np.floor(H.min()))
    scale = 0.05
    q = np.clip(np.round((H - minH) / scale), 0, 65535).astype("<u2")
    heights = base64.b64encode(q.tobytes()).decode()

    els, seen_el = [], {}
    for part in C.get("parts", [C["bbox"]]):
        for el in overpass(key, part)["elements"]:
            k = (el["type"], el["id"])
            if k not in seen_el:
                seen_el[k] = el; els.append(el)
            elif el.get("geometry") and seen_el[k].get("geometry") and len(el["geometry"]) == len(seen_el[k]["geometry"]):
                # (a way in two parts: points one part left out, the other may have)
                seen_el[k]["geometry"] = [a or b for a, b in zip(seen_el[k]["geometry"], el["geometry"])]
    # some servers leave out a way's points that they don't hold (null): keep the longest unbroken run of it
    for el in els:
        g = el.get("geometry")
        if el["type"] != "way" or not g or all(g):
            continue
        best, i = (0, 0), 0
        while i < len(g):
            if g[i] is None:
                i += 1; continue
            j = i
            while j < len(g) and g[j] is not None:
                j += 1
            if j - i > best[1] - best[0]:
                best = (i, j)
            i = j
        el["geometry"] = g[best[0]:best[1]]
        if "nodes" in el:
            el["nodes"] = el["nodes"][best[0]:best[1]]
    els = [el for el in els if el["type"] != "way" or len(el.get("geometry") or []) >= 2]
    print(f"  {len(els)} OSM elements", flush=True)

    # ---- landuse raster (5 m) for classifying buildings without a clear tag ----
    LR = 5.0
    lw, lh = int(W / LR) + 1, int(D / LR) + 1
    lu_img = Image.new("L", (lw, lh), 0)
    lu_draw = ImageDraw.Draw(lu_img)
    green, landuse, water, wlines, rails, places, stations = [], [], [], [], [], [], []
    for el in els:
        t = el.get("tags", {})
        if el["type"] not in ("way", "relation"):
            continue
        lu = t.get("landuse")
        if lu in LANDUSE_CODE and "building" not in t:
            outer, _ = rings_of(el, P)
            for r in outer:
                lu_draw.polygon([(x / LR, z / LR) for x, z in r], fill=LANDUSE_CODE[lu])
    lu_arr = np.asarray(lu_img)

    def lu_at(x, z):
        i, j = int(x / LR), int(z / LR)
        if 0 <= i < lw and 0 <= j < lh:
            return int(lu_arr[j, i])
        return 0

    trolley_ways = set()
    for el in els:
        if el["type"] == "relation" and el.get("tags", {}).get("route") == "trolleybus":
            for m in el.get("members", []):
                if m.get("type") == "way":
                    trolley_ways.add(m["ref"])

    def add_poly(dst, el, kind, eps):
        outer, inner = rings_of(el, P)
        for r in outer:
            c = clip(dp(r, eps), W, D)
            if len(c) < 3 or abs(area(c)) < 30:
                continue
            holes = []
            for h in inner:
                hc = clip(dp(h, eps), W, D)
                if len(hc) >= 3 and abs(area(hc)) > 30:
                    # keep a hole only if it lies inside this outer ring's box
                    hx = [p[0] for p in hc]; cx = [p[0] for p in c]
                    if min(hx) >= min(cx) - 1 and max(hx) <= max(cx) + 1:
                        holes.append(flat(hc))
            dst.append([kind, flat(c)] + holes)

    # ---- buildings, ground, water ----
    blds = []
    tram_lines = []
    trams = []
    road_ways = []
    for el in els:
        t = el.get("tags", {})
        typ = el["type"]
        if typ == "node":
            if t.get("place") and t.get("name"):
                x, z = P.xy(el["lat"], el["lon"])
                if 0 <= x <= W and 0 <= z <= D:
                    places.append({"name": t["name"], "kind": t["place"], "x": round(x, 1), "z": round(z, 1)})
            elif t.get("railway") in ("station", "halt") and t.get("name") and t.get("station") not in ("subway", "light_rail", "funicular", "tram") \
                    and t.get("subway") != "yes":
                x, z = P.xy(el["lat"], el["lon"])
                if 0 <= x <= W and 0 <= z <= D:
                    stations.append({"name": t["name"], "x": round(x, 1), "z": round(z, 1), "major": t.get("railway") == "station"})
            continue
        if "building" in t and t.get("building") not in ("no",):
            outer, _ = rings_of(el, P)
            for r in outer:
                r = dp(r[:-1] if r[0] == r[-1] else r, 0.4)
                if len(r) < 3:
                    continue
                a = abs(area(r))
                if a < 15:
                    continue
                cx = sum(p[0] for p in r) / len(r)
                cz = sum(p[1] for p in r) / len(r)
                if not (0 <= cx <= W and 0 <= cz <= D):
                    continue
                b = t.get("building", "yes")
                am = t.get("amenity", "")
                if b in HOME:
                    cls = "home"
                elif b in SCHOOL or am in SCHOOL:
                    cls = "school"
                elif b in HEALTH or am in HEALTH:
                    cls = "health"
                elif b in STATION or t.get("railway") == "station" or t.get("public_transport") == "station":
                    cls = "station"
                elif b == "hotel" or t.get("tourism") in ("hotel", "hostel"):
                    cls = "hotel"
                elif b in SHOP or "shop" in t:
                    cls = "shop"
                elif b in WORK or "office" in t:
                    cls = "work"
                elif b in IND:
                    cls = "industry"
                elif b in CIVIC or am in ("place_of_worship", "theatre", "townhall"):
                    cls = "civic"
                elif b in NONE or a < 40:
                    cls = "none"
                else:
                    l = lu_at(cx, cz)
                    cls = {1: "home", 2: "work", 3: "shop", 4: "industry", 5: "school", 6: "civic"}.get(l, "mixed")
                h = parse_height(t)
                if h is None:
                    if b in ("house", "detached", "semidetached_house", "bungalow"):
                        h = 7.5
                    elif cls == "none":
                        h = 3.2
                    elif cls == "industry":
                        h = 9
                    elif b in ("church", "cathedral"):
                        h = 22
                    elif a < 90:
                        h = 6.5
                    else:
                        h = C["levels"] * 3.2 + 1.5
                h = max(2.5, min(h, 160))
                blds.append([BCLS.index(cls), dm(h)] + flat(r))
            continue
        nat, ww, lu, le, am = t.get("natural"), t.get("waterway"), t.get("landuse"), t.get("leisure"), t.get("amenity")
        if nat == "water" or ww == "riverbank" or lu in ("reservoir", "basin"):
            add_poly(water, el, "water", 1.0)
            continue
        if typ == "way" and ww in ("river", "canal", "stream"):
            g = [P.xy(p["lat"], p["lon"]) for p in el.get("geometry", [])]
            if len(g) >= 2:
                wlines.append([{"river": 30, "canal": 12, "stream": 4}[ww], flat(dp(g, 1.0))])
            continue
        gk = None
        if le in ("park", "garden", "playground"):
            gk = "park"
        elif le in ("pitch", "stadium", "track"):
            gk = "pitch"
        elif nat in ("wood", "scrub") or lu in ("forest",):
            gk = "forest"
        elif lu in ("grass", "meadow", "village_green", "recreation_ground", "allotments", "orchard", "vineyard", "farmland",
                    "flowerbed", "greenfield") or nat in ("grassland", "heath"):
            gk = "grass"
        elif lu == "cemetery" or am == "grave_yard":
            gk = "cemetery"
        if gk:
            add_poly(green, el, gk, 1.5)
            continue
        if lu in LANDUSE_CODE:
            add_poly(landuse, el, lu if lu in ("residential", "commercial", "retail", "industrial", "railway") else "industrial", 2.0)
            continue
        if typ == "way" and t.get("railway"):
            g = [P.xy(p["lat"], p["lon"]) for p in el.get("geometry", [])]
            if len(g) < 2:
                continue
            if t["railway"] == "tram":
                # the real track as it lies (one OSM way per track): drawn as it is, and trams run on it
                fl = (1 if t.get("service") else 0) | (2 if t.get("tunnel") in ("yes", "building_passage") else 0) | (4 if t.get("bridge") not in (None, "no") else 0)
                trams.append([fl, flat(dp(g, 0.3))])
                if not t.get("service"):
                    tram_lines.append(g)
            else:
                rails.append(rail_entry(t, g))
            continue
        if typ == "way" and t.get("highway"):
            road_ways.append(el)

    # ---- road graph ----
    node_use = {}
    for el in road_ways:
        for nid in el["nodes"]:
            node_use[nid] = node_use.get(nid, 0) + 1
    nodes, node_index, edges, names = [], {}, [], []
    name_index = {}

    def node(nid, lat, lon):
        if nid not in node_index:
            node_index[nid] = len(nodes)
            x, z = P.xy(lat, lon)
            nodes.append((x, z))
        return node_index[nid]

    for el in road_ways:
        t = el["tags"]
        hw = t["highway"].replace("_link", "")
        cls = ROAD_CLASSES.index(hw) if hw in ROAD_CLASSES else ROAD_CLASSES.index("unclassified")
        ow = t.get("oneway") in ("yes", "1", "true") or hw == "motorway" or t.get("junction") == "roundabout"
        rev = t.get("oneway") == "-1"
        # buses and trolleys may use a one-way street the other way if it has a bus lane both ways
        if t.get("oneway:bus") == "no" or t.get("oneway:psv") == "no" or t.get("busway") == "opposite_lane":
            ow = rev = False
        bridge = t.get("bridge") not in (None, "no")
        tunnel = t.get("tunnel") not in (None, "no", "building_passage")
        wire = el["id"] in trolley_ways or t.get("trolley_wire") in ("yes", "both", "forward", "backward")
        nm = t.get("name") or t.get("ref") or ""
        if nm not in name_index:
            name_index[nm] = len(names)
            names.append(nm)
        lanes = t.get("lanes")
        try:
            lanes = int(lanes.split(";")[0]) if lanes else 0
        except ValueError:
            lanes = 0
        g, ids = el["geometry"], el["nodes"]
        start = 0
        for k in range(1, len(ids)):
            if k == len(ids) - 1 or node_use.get(ids[k], 0) > 1:
                seg = g[start:k + 1]
                pts = [P.xy(p["lat"], p["lon"]) for p in seg]
                if rev:
                    pts = pts[::-1]
                    a = node(ids[k], g[k]["lat"], g[k]["lon"]); b = node(ids[start], g[start]["lat"], g[start]["lon"])
                else:
                    a = node(ids[start], g[start]["lat"], g[start]["lon"]); b = node(ids[k], g[k]["lat"], g[k]["lon"])
                inner = dp(pts, 0.5)[1:-1]
                L = sum(math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]) for i in range(len(pts) - 1))
                if a != b and L > 0.5:
                    flags = (1 if ow else 0) | (2 if bridge else 0) | (4 if tunnel else 0) | (16 if wire else 0)
                    edges.append([a, b, cls, flags, name_index[nm], lanes, flat(inner), pts])
                start = k

    # existing tram track: an edge whose length runs mostly within 7 m of a real tram line
    if tram_lines:
        cellsz = 25.0
        grid = {}
        for line in tram_lines:
            for i in range(len(line) - 1):
                (x1, z1), (x2, z2) = line[i], line[i + 1]
                n = max(1, int(math.hypot(x2 - x1, z2 - z1) / 5))
                for s in range(n + 1):
                    x, z = x1 + (x2 - x1) * s / n, z1 + (z2 - z1) * s / n
                    grid.setdefault((int(x // cellsz), int(z // cellsz)), []).append((x, z))

        def near(x, z, r=7.0):
            ci, cj = int(x // cellsz), int(z // cellsz)
            for di in (-1, 0, 1):
                for dj in (-1, 0, 1):
                    for (px, pz) in grid.get((ci + di, cj + dj), ()):
                        if (px - x) ** 2 + (pz - z) ** 2 < r * r:
                            return True
            return False
        for e in edges:
            pts = e[7]
            samples, hit = 0, 0
            for i in range(len(pts) - 1):
                (x1, z1), (x2, z2) = pts[i], pts[i + 1]
                n = max(1, int(math.hypot(x2 - x1, z2 - z1) / 4))
                for s in range(n):
                    samples += 1
                    hit += near(x1 + (x2 - x1) * (s + 0.5) / n, z1 + (z2 - z1) * (s + 0.5) / n)
            if samples and hit / samples > 0.7:
                e[3] |= 8
    # ---- tram track on a strip of its own (away from the streets): tram-only edges joined to the network ----
    # Each OSM tram way is one track. Stretches more than 9 m from every street centre line become edges of their
    # own (one per pair of parallel tracks: trams in both directions use it and keep to the right-hand rail),
    # their ends joined to the nearest node of the network, or to a new node where nothing is near.
    tram_only = 0
    if tram_lines:
        SG = 30.0
        seg_grid = {}
        for e in edges:
            pts = e[7]
            for i in range(len(pts) - 1):
                (x1, z1), (x2, z2) = pts[i], pts[i + 1]
                for gi in range(int(min(x1, x2) // SG), int(max(x1, x2) // SG) + 1):
                    for gj in range(int(min(z1, z2) // SG), int(max(z1, z2) // SG) + 1):
                        seg_grid.setdefault((gi, gj), []).append((x1, z1, x2, z2))

        def road_dist(x, z):
            best = 1e9
            for di in (-1, 0, 1):
                for dj in (-1, 0, 1):
                    for (x1, z1, x2, z2) in seg_grid.get((int(x // SG) + di, int(z // SG) + dj), ()):
                        ex, ez = x2 - x1, z2 - z1
                        L2 = ex * ex + ez * ez or 1e-9
                        u = max(0.0, min(1.0, ((x - x1) * ex + (z - z1) * ez) / L2))
                        best = min(best, math.hypot(x1 + ex * u - x, z1 + ez * u - z))
            return best

        node_grid = {}
        def add_node_grid(i):
            x, z = nodes[i]
            node_grid.setdefault((int(x // SG), int(z // SG)), []).append(i)
        for i in range(len(nodes)):
            add_node_grid(i)

        def join(x, z, r=40.0):
            best, bi = r, None
            for di in (-2, -1, 0, 1, 2):
                for dj in (-2, -1, 0, 1, 2):
                    for i in node_grid.get((int(x // SG) + di, int(z // SG) + dj), ()):
                        d = math.hypot(nodes[i][0] - x, nodes[i][1] - z)
                        if d < best:
                            best, bi = d, i
            if bi is None:
                bi = len(nodes); nodes.append((x, z)); add_node_grid(bi)
            return bi

        own = {}      # samples of the tram-only edges made so far, to skip the second track of a pair
        def taken(samples):
            hit = 0
            for (x, z) in samples:
                for di in (-1, 0, 1):
                    for dj in (-1, 0, 1):
                        if any(math.hypot(px - x, pz - z) < 7 for (px, pz) in own.get((int(x // SG) + di, int(z // SG) + dj), ())):
                            hit += 1
                            break
                    else:
                        continue
                    break
            return hit > 0.6 * len(samples)

        if "" not in name_index:
            name_index[""] = len(names); names.append("")
        for line in tram_lines:
            # sample every 4 m: on a street or not
            S = [line[0]]
            for i in range(len(line) - 1):
                (x1, z1), (x2, z2) = line[i], line[i + 1]
                n = max(1, int(math.hypot(x2 - x1, z2 - z1) / 4))
                for k in range(1, n + 1):
                    S.append((x1 + (x2 - x1) * k / n, z1 + (z2 - z1) * k / n))
            far = [road_dist(x, z) > 9 for (x, z) in S]
            i = 0
            while i < len(S):
                if not far[i]:
                    i += 1; continue
                j = i
                while j + 1 < len(S) and far[j + 1]:
                    j += 1
                a0, b0 = max(0, i - 1), min(len(S) - 1, j + 1)     # reach back onto the street at both ends
                piece = S[a0:b0 + 1]
                L = 4.0 * (len(piece) - 1)
                i = j + 1
                if L < 40 or taken(piece[::3]):
                    continue
                for (x, z) in piece:
                    own.setdefault((int(x // SG), int(z // SG)), []).append((x, z))
                # a loop (a terminus turning loop) is split in two at its far point
                halves = [piece]
                if math.hypot(piece[0][0] - piece[-1][0], piece[0][1] - piece[-1][1]) < 40:
                    m = len(piece) // 2
                    halves = [piece[:m + 1], piece[m:]]
                for h in halves:
                    a = join(*h[0]); b = join(*h[-1])
                    if a == b:
                        continue
                    edges.append([a, b, len(ROAD_CLASSES), 8 | 32, name_index[""], 0, flat(dp(h, 0.5)), h])
                    tram_only += 1

    for e in edges:
        e.pop()  # drop the full point list

    nodes_flat = flat(nodes)

    # ---- trim stations / places ----
    seen = set()
    st2 = []
    for s in sorted(stations, key=lambda s: not s["major"]):
        k = s["name"]
        if k in seen:
            continue
        seen.add(k)
        st2.append(s)
    pl2, seenp = [], set()
    for p in places:
        if p["name"] in seenp:
            continue
        seenp.add(p["name"])
        pl2.append(p)

    out = {
        "key": key, "name": C["name"], "region": C["region"], "level": C["level"], "about": C["about"],
        "carPain": C["carPain"], "bbox": C["bbox"],
        "w": nx, "h": nz, "cell": CELL, "minH": minH, "scale": scale, "heights": heights, "fine": fine, "elevation": source,
        "roadClasses": ROAD_CLASSES + ["tramway"],
        "nodes": nodes_flat, "edges": edges, "names": names,
        "bclasses": BCLS, "buildings": blds,
        "water": water, "waterLines": wlines, "green": green, "landuse": landuse, "rails": rails,
        "trams": trams, "places": pl2, "stations": st2,
    }
    os.makedirs(os.path.join(ROOT, "data"), exist_ok=True)
    path = os.path.join(ROOT, "data", key + ".js")
    with open(path, "w") as f:
        f.write("window.CITY_MAPS = window.CITY_MAPS || {};\n")
        f.write(f"window.CITY_MAPS[{json.dumps(key)}] = ")
        json.dump(out, f, separators=(",", ":"), ensure_ascii=False)
        f.write(";\n")
    tracks = sum(1 for e in edges if e[3] & 8)
    wires = sum(1 for e in edges if e[3] & 16)
    print(f"  {W/1000:.1f} × {D/1000:.1f} km, {minH:.0f}–{H.max():.0f} m, {len(nodes)} nodes, {len(edges)} edges "
          f"({tracks} with tram track, {tram_only} tram-only, {wires} with wires), {len(blds)} buildings, {len(water)} water, "
          f"{len(green)} green, {len(st2)} stations, {len(pl2)} places → {os.path.getsize(path)/1e6:.1f} MB", flush=True)


if __name__ == "__main__":
    args = sys.argv[1:]
    if args[:1] == ["--rails"]:          # python3 tools/fetch_city.py --rails [city ...]: only the railways again
        for k in (args[1:] or [c for c in CITIES if os.path.exists(os.path.join(ROOT, "data", c + ".js"))]):
            refresh_rails(k)
        write_catalog()
    elif args[:1] == ["--bridges"]:      # python3 tools/fetch_city.py --bridges [city ...]: how the bridges are built
        for k in (args[1:] or [c for c in CITIES if os.path.exists(os.path.join(ROOT, "data", c + ".js"))]):
            refresh_bridges(k)
        write_catalog()
    elif args[:1] == ["--traffic"]:      # python3 tools/fetch_city.py --traffic [city ...]: lights, signs, turn rules
        for k in (args[1:] or [c for c in CITIES if os.path.exists(os.path.join(ROOT, "data", c + ".js"))]):
            refresh_traffic(k)
        write_catalog()
    elif args[:1] == ["--catalog"]:      # only rewrite data/cities.js
        write_catalog()
    else:
        for k in (args or CITIES.keys()):
            bake(k)
            write_catalog()
