"""EqualTiles: equal-area map tiles for the whole globe (HEALPix x ellipsoid). https://equaltiles.org

    from equaltiles import open_bundle
    dem = open_bundle("dem")
    dem.elevation(138.7274, 35.3606)      # Mount Fuji (lon, lat in degrees) -> Elevation(height=..., ...)

Specification: SPEC.md and HPXD.md in https://github.com/kenjiyoshidahome2026-bit/equaltiles
"""
from .healpix import (ELLIPSOIDS, authalic_lat, boundary, cell_of, children, geodetic_lat, lonlat_to_nest, lonlat_to_xyf,
                      nest_of, nest_to_lonlat, parent, tile_count, xyf_to_lonlat)
from .reader import DATASETS, Bundle, Elevation, PMTiles, TileRef, open_bundle

__version__ = "0.1.0"
__all__ = ["open_bundle", "Bundle", "Elevation", "TileRef", "PMTiles", "DATASETS", "ELLIPSOIDS", "lonlat_to_nest", "nest_to_lonlat",
           "cell_of", "nest_of", "lonlat_to_xyf", "xyf_to_lonlat", "authalic_lat", "geodetic_lat", "boundary", "parent", "children", "tile_count"]
