# EqualTiles

**Equal-area map tiles for the whole globe.** <https://equaltiles.org>

EqualTiles is an open tiling scheme and an open data set for globe maps.
Instead of Web Mercator it cuts the Earth with the [HEALPix](https://healpix.sourceforge.io/) grid:
12 base faces, each split into four again and again.

- Every tile at a level covers the same area on the Earth's ellipsoid, not only on a sphere: EqualTiles = HEALPix × ellipsoid.
- The poles are tiled as cleanly as the equator. No Mercator, no polar gap.
- Tiles are plain files: one [PMTiles](https://docs.protomaps.com/pmtiles/) archive per base face.
  Any static host or object store can serve them. There is no tile server.

This repository holds the specification, the index math, readers for JavaScript and Python, and their tests.

| | |
|---|---|
| [`SPEC.md`](SPEC.md) | The tiling rules: faces, numbering, in-tile coordinates, archives, catalog |
| [`DATA.md`](DATA.md) | The public data sets, where they are, sources and licenses |
| [`EQUALPARQUET.md`](EQUALPARQUET.md) | EqualParquet: GeoParquet with a cell number per row, sorted by it (draft) |
| [`lib/healpix.ts`](lib/healpix.ts) | Index math: lon/lat ⇄ face (x, y) ⇄ NESTED number, parents, children, neighbours, with the authalic latitude on the ellipsoid (WGS84 by default). No dependencies |
| [`lib/healpix-near.ts`](lib/healpix-near.ts) | Nearest-point search on the grid: 32-bit keys, disc cover, k nearest |
| [`lib/hpxd.ts`](lib/hpxd.ts) | Encoder and decoder of the `hpxd` elevation tiles ([`HPXD.md`](HPXD.md)) |
| [`lib/reader.ts`](lib/reader.ts) | Reader for bundles over HTTP or on disk: catalog, PMTiles, elevation at a point, vector tiles as GeoJSON |
| [`lib/cli.ts`](lib/cli.ts) | Command-line tool `equaltiles` (JSON output) |
| [`python/`](python) | The same reader in Python (standard library only), with its own tests against the JavaScript answers |
| [`tests/`](tests) | Checks against healpy 1.20 reference values, equal area on the ellipsoid, and the bakers' tile numbers |

## Use it from code (or from an AI agent)

Everything below reads the public data on Hugging Face directly: no key, no sign-up, no tile server.
Longitude and latitude are in degrees (east longitude, geodetic latitude). A machine-readable summary is at
<https://equaltiles.org/llms.txt>.

**Command line** (Node 22.6+), prints JSON:

```
npx equaltiles elevation 138.7274 35.3606                      # height of Mount Fuji in metres
npx equaltiles elevation -3.6 26.1 --src moon-dem              # the Moon (also mars-dem, mercury-dem, venus-dem)
npx equaltiles geojson osm-buildings 139.7671 35.6812 --layer buildings   # buildings around Tokyo Station as GeoJSON
npx equaltiles cell 139.767 35.681 --order 12                  # which tile holds a point
npx equaltiles datasets                                        # all data sets and their URLs
```

**JavaScript** (Node 22.6+ or a browser):

```js
import { openBundle } from "equaltiles/reader";

const dem = await openBundle("dem");                   // a data set name, a bundle URL, or (Node) a folder on disk
const e = await dem.elevation(138.7274, 35.3606);      // { height, pixel, order, npix, resolution }
console.log(e.height, "m, from order", e.order, "pixels of", Math.round(e.resolution), "m");

const osm = await openBundle("osm-buildings");         // MLT is decoded with @maplibre/mlt (installed with the package), MVT ("osm-mvt") by lib/mvt.ts
const layers = await osm.features(12, 139.7671, 35.6812);   // { buildings: FeatureCollection, … } in lon/lat
console.log(layers.buildings.features.length, "buildings");
```

**Python** (3.9+, standard library only):

```python
from equaltiles import open_bundle

dem = open_bundle("dem")
e = dem.elevation(138.7274, 35.3606)        # Elevation(height=…, pixel=…, order=…, npix=…, resolution=…)
print(e.height)

s2 = open_bundle("sentinel2")
t = s2.tile_at(139.767, 35.681, 8)          # the order-8 tile over Tokyo: t.npix, t.face, t.ix, t.iy
webp = s2.tile(8, t.npix)                   # its image, as stored (WebP bytes)

osm = open_bundle("osm-mvt")                # the base map and the buildings as MVT, which Python decodes
layers = osm.features(12, 139.7671, 35.6812)   # {"buildings": FeatureCollection, "roads": ..., ...} in lon/lat
print(len(layers["buildings"]["features"]), "buildings")
```

`python -m equaltiles elevation 138.7274 35.3606` works too. Python reads elevation, images, raw tiles and the MVT
bundle `osm-mvt` as GeoJSON; for the MLT bundles call the `npx equaltiles geojson` tool.

How the steps go, if you write your own reader: point → face and tile (`lib/healpix.ts`, SPEC sections 2–4) →
`face{f}.pmtiles` at z = order, x = ix, y = iy (SPEC section 6) → decode the tile (MLT, MVT, WebP, or `hpxd`, which needs the
coarser tiles above it: HPXD.md section 4) → the pixel (SPEC section 5).

## Quick look

```js
import { lonLatToNest, cellOf, hpxNeighbors } from "./lib/healpix.ts";

const order = 12;
const npix = lonLatToNest(139.767, 35.681, order);   // Tokyo Station (geodetic latitude on WGS84)
const { face, ix, iy } = cellOf(order, npix);        // which archive, which tile
// tile = face{face}.pmtiles at z = order, x = ix, y = iy
const around = hpxNeighbors(order, npix);            // the 8 neighbours, across faces too
// another body: setHpxEllipsoid(cat.ellipsoid)  ("GRS80", "MOON", "MARS", "MERCURY", "VENUS")
```

Run the tests (Node 22.6 or newer, which runs TypeScript directly), and those of the Python package:

```
npm test
python3 -m unittest discover -s python/tests
```

`npm run build` writes the npm package to `dist/`. `node tools/make-reader-fixture.mjs` remakes the small test bundle
and the cross-check answers in `tests/fixtures/` that both readers are checked against.

## Status

The numbering and the archive layout are in use and stable. The baking tools
(OpenStreetMap, Overture, elevation) are being moved here from the first
implementation and are not in this repository yet.

## Viewer

[`site/viewer/`](site/viewer) is a simple viewer under the same MIT license: it opens one bundle
straight from Hugging Face (or any folder with an `index.json`) and pastes its tiles flat on a WebGL2 globe,
looking straight down. On the Earth it reads the Sentinel-2 images, the OpenStreetMap base map (MLT, with the buildings
drawn on it from Norder 12, or the same in one MVT bundle) and the elevation (`hpxd`, drawn as height colours with hill shading); it also opens the
Moon, Mars, Mercury and Venus (colour and elevation), each on its own ellipsoid from the bundle's `index.json`.
It can show the tile edges and the 12 base faces, and a height legend for elevation bundles.
Plain JavaScript with no build step: serve the `site/` folder and open `viewer/`. Options in the URL:
`?src=sentinel2|osm|osm-mvt|dem|moon|moon-dem|mars|mars-dem|mercury|mercury-dem|venus|venus-dem|<URL of a bundle folder>`,
`&grid=1`, `#lon/lat/height_in_m`.
Live: <https://equaltiles.org/viewer/>

## License

Code: [MIT](LICENSE). Specification text (`SPEC.md`, `DATA.md`): CC BY 4.0.
The data sets carry the licenses of their sources; see [`DATA.md`](DATA.md).

Maintained by Kenji Yoshida. EqualTiles is an independent, unfunded open project.
