# equaltiles (Python)

Read [EqualTiles](https://equaltiles.org) data from Python: equal-area map tiles for the whole globe on the HEALPix grid
(EqualTiles = HEALPix × ellipsoid). Standard library only, Python 3.9+.

```
pip install equaltiles
```

```python
from equaltiles import open_bundle

dem = open_bundle("dem")                    # Earth elevation on Hugging Face (or a URL, or a folder on disk)
e = dem.elevation(138.7274, 35.3606)        # lon, lat in degrees (geodetic, WGS84): Mount Fuji
print(e.height, e.order, e.resolution)      # metres; the order it came from; pixel size in metres

moon = open_bundle("moon-dem")              # the Moon, Mars, Mercury and Venus work the same way
print(moon.elevation(-3.6, 26.1).height)    # metres above the 1737.4 km sphere
```

The first point reads the chain of tiles from order 0 down (each elevation tile is stored as the difference from a coarser one),
which is a few megabytes and a few seconds; later points nearby reuse the decoded tiles.

Index math, the same numbers as the JavaScript reference and healpy:

```python
from equaltiles import lonlat_to_nest, cell_of, nest_to_lonlat, boundary
n = lonlat_to_nest(139.767, 35.681, 12)     # the tile of order 12 holding Tokyo Station
c = cell_of(12, n)                          # face, ix, iy: archive face{face}.pmtiles, z = 12, x = ix, y = iy
```

Any tile's raw bytes (WebP images, MLT or MVT vector tiles, hpxd elevation): `open_bundle("sentinel2").tile(order, npix)`.

Vector tiles as GeoJSON from the MVT bundle (the OpenStreetMap base map and buildings in one, the same content as the MLT bundles):

```python
osm = open_bundle("osm-mvt")
layers = osm.features(12, 139.767, 35.681)     # {"buildings": {...FeatureCollection}, "roads": ..., "earth": ..., ...}
```

Python has no MLT decoder yet; for the MLT bundles use the npm tool: `npx equaltiles geojson osm-buildings 139.767 35.681`.

Command line: `python -m equaltiles elevation 138.7274 35.3606`, `python -m equaltiles datasets`, `python -m equaltiles cell 139.767 35.681 --order 12`.

Data sets, sources and licenses: [DATA.md](https://github.com/kenjiyoshidahome2026-bit/equaltiles/blob/main/DATA.md).
Specification: [SPEC.md](https://github.com/kenjiyoshidahome2026-bit/equaltiles/blob/main/SPEC.md), [HPXD.md](https://github.com/kenjiyoshidahome2026-bit/equaltiles/blob/main/HPXD.md). MIT license.
