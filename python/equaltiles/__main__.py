"""python -m equaltiles: read EqualTiles bundles from the command line. Prints JSON.

  python -m equaltiles datasets
  python -m equaltiles info <src>
  python -m equaltiles elevation <lon> <lat> [<lon> <lat> ...] [--src dem] [--order N]
  python -m equaltiles cell <lon> <lat> --order N [--ellipsoid WGS84]
  python -m equaltiles tile <src> <order> <npix> -o <file>

<src> is a data set name (dem, osm, osm-buildings, sentinel2, moon-dem ...), a URL, or a folder with index.json.
For vector tiles as GeoJSON use the npm tool: npx equaltiles geojson <src> <lon> <lat>
"""
from __future__ import annotations

import argparse
import dataclasses
import json
import sys

from . import DATASETS, cell_of, lonlat_to_nest, nest_to_lonlat, open_bundle
from .healpix import boundary


def _ints(v):
    """Whole-number floats as integers, so the JSON reads the same as the npm tool's."""
    if isinstance(v, float) and v.is_integer():
        return int(v)
    if isinstance(v, dict):
        return {k: _ints(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [_ints(x) for x in v]
    return v


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="python -m equaltiles", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("command", choices=["datasets", "info", "elevation", "cell", "tile"])
    ap.add_argument("args", nargs="*")
    ap.add_argument("--src", default="dem")
    ap.add_argument("--order", type=int)
    ap.add_argument("--ellipsoid", default="WGS84")
    ap.add_argument("-o", "--out")
    a = ap.parse_args(argv)
    try:
        return _run(ap, a)
    except (ValueError, FileNotFoundError) as e:
        print(f"equaltiles: {e}", file=sys.stderr)
        return 1


def _run(ap, a) -> int:
    out = lambda v: print(json.dumps(_ints(v), indent=2, ensure_ascii=False))
    if a.command == "datasets":
        out(DATASETS)
    elif a.command == "info":
        b = open_bundle(a.args[0])
        out({"url": b.base, "orders": b.orders, **{k: v for k, v in b.catalog.items() if k not in ("faces", "parts")}})
    elif a.command == "elevation":
        if not a.args or len(a.args) % 2:
            ap.error("elevation: give <lon> <lat> pairs")
        b = open_bundle(a.src)
        res = []
        for i in range(0, len(a.args), 2):
            lon, lat = float(a.args[i]), float(a.args[i + 1])
            res.append({"lon": lon, "lat": lat, **dataclasses.asdict(b.elevation(lon, lat, a.order))})
        out(res[0] if len(res) == 1 else res)
    elif a.command == "cell":
        if a.order is None:
            ap.error("cell: --order is required")
        lon, lat = float(a.args[0]), float(a.args[1])
        n = lonlat_to_nest(lon, lat, a.order, a.ellipsoid)
        c = cell_of(a.order, n)
        out({"order": a.order, "npix": n, "face": c.face, "ix": c.ix, "iy": c.iy, "file": f"face{c.face}.pmtiles", "z": a.order, "x": c.ix, "y": c.iy,
             "centre": nest_to_lonlat(a.order, n, a.ellipsoid), "boundary": boundary(a.order, n, 1, a.ellipsoid)})
    elif a.command == "tile":
        b = open_bundle(a.args[0])
        order, npix = int(a.args[1]), int(a.args[2])
        data = b.tile(order, npix)
        if data is not None and a.out:
            with open(a.out, "wb") as fh:
                fh.write(data)
        out({"order": order, "npix": npix, "found": data is not None, "bytes": len(data) if data else 0, "file": a.out})
        return 0 if data is not None else 3
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except BrokenPipeError:  # `| head` stopped reading
        sys.stderr.close()
        sys.exit(0)
