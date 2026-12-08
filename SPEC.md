# EqualTiles specification

Version 0.1 (draft). This text is licensed CC BY 4.0.

EqualTiles is a tile matrix for the whole globe built on HEALPix in NESTED order.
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

- φ = east longitude, z = sin(latitude). Latitude is geodetic latitude on WGS84.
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

### Vector

Vector tiles use the MVT or MLT container unchanged. Only the meaning of the coordinates differs:

- (x, y) inside a tile are face coordinates scaled to integers 0..extent (default 4096).
- **y points up** (the opposite of the MVT convention). Outer rings are counter-clockwise, holes clockwise.
- Edges are straight in longitude/latitude, as in GeoJSON. Where such an edge bends in face coordinates, the baker adds points.
- Geometry is cut exactly at the tile edge, with no buffer. A cut line ends at the same point in both neighbours.
- A point feature belongs to the one tile that contains it. A building belongs whole to the tile that holds its area-weighted centroid.

## 6. Archives

Tiles are packed into PMTiles v3, one archive per base face, by reading a face's quadtree as z/x/y:

```
z = Norder      x = ix      y = iy      (y is not flipped)
```

- Files: `face{f}.pmtiles`, f = 0..11; only faces that have tiles.
- The archive metadata carries a `healpix` section: `{ "scheme": "healpix-face", "face": f, "z": "Norder", "x": "ix", "y": "iy", "extent": 4096, "tileY": "up" }`.
- These archives are **not** Web Mercator. A Mercator viewer will open them but place everything wrongly.

## 7. Catalog

Next to the archives sits `index.json`:

```json
{
  "made": "2026-12-07T00:00:00.000Z",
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

Elevation and raster bundles add `kind`, `format`, `encoding` and `width`.
A reader starts from `index.json`, picks faces from the view, and reads tiles by HTTP range requests.

## 8. Reference implementation

`lib/healpix.ts` implements sections 1–4 and the pixel rule of section 5.
`tests/healpix.mjs` checks it against healpy 1.20.
