# EqualTiles

**Equal-area map tiles for the whole globe.** <https://equaltiles.org>

EqualTiles is an open tiling scheme and an open data set for globe maps.
Instead of Web Mercator it cuts the Earth with the [HEALPix](https://healpix.sourceforge.io/) grid:
12 base faces, each split into four again and again.

- Every tile at a level covers the same area on the sphere.
- The poles are tiled as cleanly as the equator. No Mercator, no polar gap.
- Tiles are plain files: one [PMTiles](https://docs.protomaps.com/pmtiles/) archive per base face.
  Any static host or object store can serve them. There is no tile server.

This repository holds the specification, the index math and its tests.

| | |
|---|---|
| [`SPEC.md`](SPEC.md) | The tiling rules: faces, numbering, in-tile coordinates, archives, catalog |
| [`DATA.md`](DATA.md) | The public data sets, where they are, sources and licenses |
| [`lib/healpix.ts`](lib/healpix.ts) | Index math: lon/lat ⇄ face (x, y) ⇄ NESTED number, parents, children, neighbours. No dependencies |
| [`lib/healpix-near.ts`](lib/healpix-near.ts) | Nearest-point search on the grid: 32-bit keys, disc cover, k nearest |
| [`tests/`](tests) | Checks against healpy 1.20 reference values |

## Quick look

```js
import { lonLatToNest, cellOf, hpxNeighbors } from "./lib/healpix.ts";

const order = 12;
const npix = lonLatToNest(139.767, 35.681, order);   // Tokyo Station
const { face, ix, iy } = cellOf(order, npix);        // which archive, which tile
// tile = face{face}.pmtiles at z = order, x = ix, y = iy
const around = hpxNeighbors(order, npix);            // the 8 neighbours, across faces too
```

Run the tests (Node 22.6 or newer, which runs TypeScript directly):

```
npm test
```

## Status

The numbering and the archive layout are in use and stable. The baking tools
(OpenStreetMap, Overture, elevation) are being moved here from the first
implementation and are not in this repository yet.

## Viewer

The reference viewer is [Ortho Earth](https://github.com/kenjiyoshidahome2026-bit/ortho-earth),
a WebGPU globe engine by the same author. It is a separate project with its own license (GPL-3.0).
EqualTiles itself does not depend on it: any renderer can read the tiles.

Live: <https://www.ortho-earth.com/unmap-equaltiles/>

## License

Code: [MIT](LICENSE). Specification text (`SPEC.md`, `DATA.md`): CC BY 4.0.
The data sets carry the licenses of their sources; see [`DATA.md`](DATA.md).

Maintained by Kenji Yoshida. EqualTiles is an independent, unfunded open project.
