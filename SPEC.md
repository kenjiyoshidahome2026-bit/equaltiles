# EqualTiles specification

Version 0.1 (draft). This text is licensed CC BY 4.0.

EqualTiles is a tile matrix for the whole globe built on HEALPix in NESTED order, laid on an ellipsoid:

**EqualTiles = HEALPix × ellipsoid.** HEALPix is equal-area on the sphere; EqualTiles feeds it the authalic latitude
of the ellipsoid (section 2), so every tile of a level has the same area on the ellipsoid itself.
It keeps HEALPix's hierarchy and numbering unchanged and adds three things:
an in-tile coordinate system, a way to pack tiles into PMTiles archives, and a catalog file.

## 1. Faces

HEALPix divides the sphere into 12 base faces of equal area. EqualTiles names them by position:

| Faces | Name | Where |
|---|---|---|
| 0–3 | N0–N3 | north cap, 90° of longitude each, up to the north pole |
| 4–7 | E0–E3 | around the equator, centred on longitude 0°, 90°, 180°, 270° |
| 8–11 | S0–S3 | south cap, down to the south pole |

## 2. Angles

- φ = east longitude, z = sin(ξ), where ξ is the **authalic latitude** of the geodetic latitude φ_g on the ellipsoid:
  sin ξ = q(φ_g) / q_p, q(φ) = (1 − e²) [sin φ / (1 − e² sin² φ) + atanh(e sin φ) / e] (Snyder 1987, eq. 3-11, 3-12).
  With this, every cell of a level has the same area on the ellipsoid, not only on the sphere.
- The ellipsoid is **WGS84** by default; **GRS80** may be used instead (it is the ellipsoid of Japan's legal
  geodetic datum, JGD2011, and of ETRS89 and NAD83). Both have a = 6378137 m and differ only in the flattening
  (1/298.257223563 and 1/298.257222101). The authalic latitudes on the two differ by at most 1.1×10⁻¹¹ rad
  (0.07 mm on the ground), so a bundle reads the same under either. The catalog names the one it was made with (section 7).
- Bundles of the **Moon** use `"ellipsoid": "MOON"`: a sphere of radius 1737.4 km (the IAU mean radius, also the
  reference sphere of LRO LOLA and SELENE/Kaguya elevation data). On a sphere e = 0, so ξ = φ_g and z = sin(φ_g);
  such a catalog says `"lat": "authalic"` like every other. Longitude is east-positive in
  the IAU Moon body-fixed frame (mean Earth / polar axis). Elevations are heights above that sphere.
- Bundles of the **planets** work the same way. `"MERCURY"` is a sphere of radius 2439.4 km and `"VENUS"` a sphere of
  radius 6051.8 km; elevations are heights above that sphere. `"MARS"` is the IAU 2015 ellipsoid (a = 3396.19 km,
  b = 3376.20 km) with ξ computed from the geodetic latitude as on the Earth; its elevations are heights above the
  areoid, not above the ellipsoid. Longitude is east-positive in the IAU body-fixed frame.
- A reader must not read a bundle of one body as that of another. WGS84 and GRS80 bundles may be mixed.
- The authalic latitude is part of EqualTiles, not an option. Tiles made before 2026-12-08 with z = sin(geodetic latitude)
  (their catalog has no `lat`, or `"lat": "geodetic"`) are not EqualTiles; on the Earth they lie up to 0.128° (about 14 km)
  away. A reader must not show them as EqualTiles.
- The mapping between (z, φ) and a face is the HEALPix projection
  (Górski et al. 2005; Calabretta & Roukema 2007), as in `healpix_base` and healpy.

## 3. Face coordinates

Each face is a unit square with coordinates (x, y) in [0, 1).

- x runs along HEALPix's `ix` axis (towards north-east), y along `iy` (towards north-west).
- Corners of a face or cell: south (0,0), east (1,0), west (0,1), north (1,1).

This is the HEALPix plane turned by 45° so that faces and all their descendants are axis-aligned squares.

## 4. Tiles

- Level `k` is called `Norder k`. A face holds 2^k × 2^k tiles; the globe holds 12·4^k.
- Tile (ix, iy) of a face covers x in [ix, ix+1)/2^k and y in [iy, iy+1)/2^k.
- NESTED number: `npix = face·4^k + interleave(ix, iy)`, with the bits of `ix` in even positions and `iy` in odd positions.
- Parent: `floor(npix / 4)`. Children: `4·npix + i`, i = 0..3; child i sits at column `i & 1`, row `i >> 1`.
- A key unique across levels: `4·4^k + npix` (HEALPix UNIQ).
- Numbers stay below 2^53 up to Norder 24.

For orientation: with 512-pixel tiles, Norder k is about Web Mercator zoom k + 2.6 at the equator.

## 5. Inside a tile

### Raster and elevation

A tile of width W (a power of two) is stored row-major with **column = ix direction, row = iy direction**; row 0 is on the south side.
Pixel (col, row) has its centre at

```
x = (ix + (col + 0.5) / W) / 2^k
y = (iy + (row + 0.5) / W) / 2^k
```

so each pixel is exactly one HEALPix cell of Norder k + log2(W). Tiles do not overlap;
a reader that needs a border takes it from the neighbouring tile.

Note: this pixel orientation is not the one used by HiPS tools.

Elevation tiles with `format: "hpxd"` store heights as differences from a coarser tile; [HPXD.md](HPXD.md) defines them.

### Vector

Vector tiles use the MVT or MLT container unchanged. Only the meaning of the coordinates differs:

- (x, y) inside a tile are face coordinates scaled to integers 0..extent (default 4096).
- **y points up** (the opposite of the MVT convention). Outer rings are counter-clockwise, holes clockwise.
- Edges are straight in longitude/latitude, as in GeoJSON. Where such an edge bends in face coordinates, the baker adds points.
- Geometry is cut exactly at the tile edge, with no buffer. A cut line ends at the same point in both neighbours.
- A point feature belongs to the one tile that contains it. A building is never cut: it belongs whole to the one tile that holds its representative point (the area-weighted centroid of the footprint, or the mean of its vertices for bundles baked from OpenStreetMap and for meshes), so it may reach past the tile edge.

### 3D meshes (MLT)

Buildings with roof shapes (LoD2) are stored as triangle meshes inside MLT, using the
tessellated-polygon streams (TRIANGLES, INDEX, VERTEX) that MLT already has:

- One feature = one building = a Polygon with one ring. The ring is the mesh's vertex list, not an outline.
- INDEX holds the triangle corners, counted from the feature's first vertex. TRIANGLES holds the triangle count per feature.
- VERTEX holds all (x, y) first, then one z per vertex in the same order (one extra 0 if the count is odd).
- z is the height above the building's foot in units of `zUnit` metres (in `index.json`, default 0.01).
- Triangles face outwards (counter-clockwise seen from outside). The layer is `buildings3d`, with extent 16384.

Every building, footprint or mesh, carries `ground`: the height of the ground at its foot, in metres
(0.5 m steps), taken at bake time from the finest level of the elevation bundle at the building's
centroid. Footprints in the layer `buildings` (extent 4096) stack `min_height` and `height` (metres)
on `ground`; meshes stack z on `ground`. A viewer that uses `ground` places buildings at the same
height whether or not it reads the elevation bundle.

A buildings tile may hold both layers, each with its own extent; a building is in only one of them.
- A standard MLT decoder reads these tiles; one that ignores z sees the footprint of the triangles.

### Trees

Trees ride in the buildings bundle as a further layer `trees` (extent 4096), at the same order as the buildings:

- Points (MultiPoint allowed). Trees with the same `kind`, `h` and `d` are grouped into one feature.
- `kind`: 0 = conifer (drawn as a cone), 1 = broadleaf.
- `h`: tree height in metres, in 0.25 m steps; 0 = unknown (the viewer picks a typical height).
- `d`: crown diameter in metres, in 0.5 m steps; absent or 0 = unknown (the crown follows from `h`).
- `ground`: the height of the ground at each trunk, in metres (0.5 m steps), taken at bake time from the finest level of the elevation bundle, as for buildings. It is a string with one value per point, in the order of the feature's points, separated by commas (an empty value = unknown for that tree). It is not part of the grouping key, so trees on different ground still share a feature. A viewer that uses it stands each tree there whether or not it reads the elevation bundle.
- A viewer may hide the layer (an option) and need not draw it from far away (for example only when close and tilted).

## 6. Archives

Tiles are packed into PMTiles v3, one archive per base face, by reading a face's quadtree as z/x/y:

```
z = Norder      x = ix      y = iy      (y is not flipped)
```

- Files: `face{f}.pmtiles`, f = 0..11; only faces that have tiles.
- A face too large for one file (some hosts cap a file at 50 GB) may move its fine orders into parts: one archive per
  tile of a chosen order `P`, named `face{f}-{P}-{ix}-{iy}.pmtiles`, holding every tile from order `M` down that lies
  inside that tile. `face{f}.pmtiles` keeps the orders above `M`. The catalog lists the parts (section 7).
- The archive metadata carries a `healpix` section: `{ "scheme": "healpix-face", "face": f, "z": "Norder", "x": "ix", "y": "iy", "extent": 4096, "tileY": "up" }`.
- These archives are **not** Web Mercator. A Mercator viewer will open them but place everything wrongly.

## 7. Catalog

Next to the archives sits `index.json`:

```json
{
  "made": "2026-12-07T00:00:00.000Z",
  "lat": "authalic",
  "ellipsoid": "WGS84",
  "source": "…",
  "attribution": "…",
  "layers": ["roads", "water", "…"],
  "format": "mlt",
  "minOrder": 0,
  "maxOrder": 12,
  "extent": 4096,
  "faces": [{ "face": 0, "file": "face0.pmtiles", "tiles": 123, "bytes": 456 }],
  "tiles": 123,
  "bytes": 456
}
```

`lat` is always `"authalic"` (section 2); a catalog without it, or with another value, is not an EqualTiles bundle. `ellipsoid` is `"WGS84"`, `"GRS80"`, `"MOON"`, `"MERCURY"`, `"VENUS"` or `"MARS"`
(missing means WGS84).

`kind` says what the tiles hold. A catalog without `kind` describes vector tiles (MVT or MLT, 3D meshes included).

| `kind` | Tiles | Other fields |
|---|---|---|
| (missing) | vector tiles (section 5) | `format`: `"mvt"` (default) or `"mlt"`; `layers`; `extent` |
| `"raster-dem"` | elevation | `format`, `encoding`, `width`; for `"hpxd"` also `rootOrder`, `orderStep` ([HPXD.md](HPXD.md)) |
| `"raster"` | images | `format`, `width` |
| `"surfels"` | point-cloud splats (oriented discs) | `format`: `"mlt"`; `encoding`: the payload and its version, such as `"surfel-block-v6"` |

- `overview: { "orders": [0, 2], "from": 4 }` (vector bundles): the listed coarse orders were made later from order `from`
  and hold only land and water polygons. A reader that mixes them with full tiles in one view may draw only those
  layers until it reaches order `from + 1`.
- A reader must skip a bundle whose `kind` it does not know. It must not guess from `format`: a surfel bundle is
  `"mlt"` too, and a vector reader would open it and show nothing.
- `extent` is only for MVT and MLT geometry. Where another payload has its own integer grid, `encoding` implies it.
- The surfel payload is defined outside this specification, by the
  [Dorayaki](https://github.com/dwg7/dorayaki/blob/main/documents/format.md) project, and is experimental.

Bundles meant to sit on top of another one say how:

- `replaces: ["layer", …]`: where this bundle has a tile, the reader drops these layers of the bundles below and uses its own.
- `covers: ["buildings"]`: per tile, the reader drops only those features of the named layers below whose
  representative point lies under this bundle's mesh triangles (seen from above). Neighbours across
  the edge of the overlay stay. Such a bundle uses the same order as the buildings bundle below.

A bundle split into parts (section 6) adds:

```json
"parts": { "order": 10, "minOrder": 13, "files": [{ "face": 1, "ix": 477, "iy": 400, "file": "face1-10-477-400.pmtiles", "tiles": 9, "bytes": 789 }] }
```

A tile of order `z ≥ minOrder` is read from the part whose `ix`, `iy` equal the tile's own shifted right by `z − order`;
no such part means no tile. Tiles of order `z < minOrder` stay in `faces`. `tiles` and `bytes` at the top count both.

A reader starts from `index.json`, picks faces from the view, and reads tiles by HTTP range requests.

## 8. Reference implementation

`lib/healpix.ts` implements sections 1–4 and the pixel rule of section 5, with the authalic latitude on the ellipsoid
of section 2 (exact formula and its inverse by Newton's method; `setHpxEllipsoid` chooses the ellipsoid, WGS84 by default).
`tests/healpix.mjs` checks it against healpy 1.20 on a sphere (where the authalic latitude is the latitude itself),
checks by numerical integration that the area south of a latitude is the share (1 + z) / 2 of the ellipsoid on WGS84 and Mars,
and checks the tile numbers against the bakers of the published bundles.

`lib/reader.ts` reads bundles as sections 6 and 7 describe (catalog, faces and parts, PMTiles by range requests), and
`lib/cli.ts` is its command-line tool. `python/equaltiles` is a second implementation of sections 1–7 and of the hpxd
decoder in Python; `python/tests` checks it against answers written by the JavaScript code (`tests/fixtures/crosscheck.json`)
and both readers against the same small bundle (`tests/fixtures/dem/`).
