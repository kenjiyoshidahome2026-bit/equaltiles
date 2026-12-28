# EqualParquet: features in EqualTiles order

Version 1 (draft), part of the [EqualTiles specification](SPEC.md). This text is licensed CC BY 4.0.

EqualParquet is a [GeoParquet 1.1](https://geoparquet.org/releases/v1.1.0/) file whose rows carry an EqualTiles cell number
and are sorted by it. Every GeoParquet reader (DuckDB, pyarrow, GeoPandas, GDAL) opens it as it is.
A reader that knows the number finds the rows of a tile without looking at the geometry.

## 1. What it is for

EqualParquet is the **master copy**: the file to keep, query, aggregate and cut tiles from.
It is not a delivery format. Viewers read [GeoPBF](https://github.com/kenjiyoshidahome2026-bit/geopbf) made from it
(or MLT tiles, SPEC section 5), which is smaller and quicker to decode in a browser.

| | EqualParquet | GeoPBF |
|---|---|---|
| Role | keep, query, cut | deliver, draw, edit |
| Layout | columns, in row groups | one feature after another |
| Coordinates | WKB, 64-bit floats | integers, delta coded |
| Read by | DuckDB, pyarrow, GDAL, … | browsers, viewers |

The two convert both ways. Coordinates and attributes survive the trip from GeoPBF and back; the order of the features does not,
and neither do rings without area or binary attributes (blobs, images).

## 2. Columns

| Column | Type | Content |
|---|---|---|
| geometry | BYTE_ARRAY | WKB, as GeoParquet defines it. Longitude and geodetic latitude in degrees (OGC:CRS84) |
| `hpx` | INT64 | the **number**: the Norder 24 cell that holds the feature's representative point |
| `hpx_level` | INT64 | the **level**, 0..16, from the feature's size (section 4) |
| `bbox` | struct | optional: GeoParquet's bbox covering column, for readers that prune by it |
| others | any | the attributes |

The names of the two columns are in the metadata (section 6); these are the usual ones.
A row without a geometry has null in both, and comes after all others.
A reader that turns rows into features must not pass these two columns on as attributes.

## 3. The number

The number is the NESTED number `npix` of SPEC section 4 at Norder 24, with the authalic latitude of SPEC section 2 (WGS84).
It stays below 2^53. The tile that holds the point at a coarser Norder k is

```
npix_k = floor(hpx / 4^(24 − k))
```

so tile (k, n) is the range `n · 4^(24−k) ≤ hpx < (n + 1) · 4^(24−k)`.

The representative point is taken in longitude/latitude: for polygons the centroid of the outer rings weighted by area,
for lines the middle of the segments weighted by length, for points the mean.
A reader uses the stored number and does not compute it again: writers may differ in the last digits.

## 4. The level

A feature is never cut: it belongs whole to the tile of its representative point, and may reach past that tile's edge.
The level bounds how far. With the feature's bounding box and the latitude φ of its representative point,

```
extent = max((xmax − xmin) · cos φ, ymax − ymin)          in degrees
level  = clamp(floor(log2(58.632 / extent)), 0, 16)       58.632° = √(π/3) rad, the width of a Norder 0 cell
level  = 16 when extent = 0
```

so a feature is no wider than a cell of its level. The **home tile** of a feature at a finest order T is
the tile of order `min(level, T)` that holds its number. Each feature has exactly one, and the home tiles of a file add up to the file.

To find everything that may touch an area, look at each order up to T and take the home tiles that touch the area
widened on every side by the width of a cell of that order.

## 5. Order of the rows

Rows are sorted by level (coarse first), then by number.

- A row group never holds rows of two levels, and is cut only at cell borders.
- A row group holds about 8,192 rows at most. More are allowed only where a single Norder 16 cell holds more.
- Both columns carry min/max statistics in every row group. That is what a reader prunes by.

One tile is then one run of rows per level.

## 6. Metadata

The file's key-value metadata holds `geo` (GeoParquet) and `equaltiles:hpx`, a JSON text:

```json
{
  "version": 1,
  "key": "hpx",
  "level": "hpx_level",
  "keyOrder": 24,
  "lat": "authalic",
  "levels": [{ "level": 5, "rowGroups": [0, 1], "rows": 40 }, { "level": 16, "rowGroups": [1, 47], "rows": 299960 }]
}
```

`key` and `level` name the two columns. `levels` lists the levels present, coarse first, each with its row groups `[first, last + 1)`
and its number of rows. A reader must refuse another `version` or `keyOrder`, and a `lat` other than `"authalic"`.

## 7. Queries

In DuckDB, the features in tile (12, n), those of all sizes whose point lies in it:

```sql
SELECT * FROM 'buildings.parquet'
WHERE hpx >= n * (4::BIGINT ** 12)::BIGINT AND hpx < (n + 1) * (4::BIGINT ** 12)::BIGINT;
```

Counts in equal-area cells of Norder 9, with no spatial function at all:

```sql
SELECT hpx >> 30 AS cell, count(*) FROM 'buildings.parquet' GROUP BY cell;     -- 30 = 2 · (24 − 9)
```

## 8. Reference implementation

The [`geopbf`](https://github.com/kenjiyoshidahome2026-bit/geopbf) package writes and reads EqualParquet (`geopbf/equalparquet`):

```
npx geopbf equalparquet buildings.geopbf buildings.parquet        # GeoPBF → EqualParquet
npx geopbf equalsplit buildings.parquet tiles/ --order 12         # EqualParquet → one GeoPBF per home tile
npx geopbf parquet2pbf buildings.parquet buildings.geopbf         # EqualParquet → one GeoPBF
```
