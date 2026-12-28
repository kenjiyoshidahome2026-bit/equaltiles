"""Read EqualTiles bundles over HTTP or from disk: catalog (index.json), PMTiles archives, elevation at a point.
A port of lib/reader.ts. Standard library only.

    from equaltiles import open_bundle
    dem = open_bundle("dem")                       # a name from DATASETS, a URL, or a folder on disk
    print(dem.elevation(138.7274, 35.3606))        # Mount Fuji: lon, lat in degrees -> metres
"""
from __future__ import annotations

import gzip
import json
import math
import os
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Optional

from . import hpxd
from .mvt import decode_mvt, ring_area
from .healpix import D2R, ELLIPSOIDS, cell_of, geodetic_lat, authalic_lat, loc_to_xyf, nest_of, xyf_to_loc, R2D

_HF = "https://huggingface.co/datasets/KenjiYoshida/equaltiles-{}/resolve/main/"
DATASETS = {
    "osm": _HF.format("osm-mlt"),            # OpenStreetMap base map (MLT vector), orders 0, 2, 4 ... 12
    "osm-buildings": _HF.format("osm"),      # OpenStreetMap buildings with heights and ground (MLT vector), order 12
    "osm-places": _HF.format("osm-mlt") + "places/",  # OpenStreetMap place names (MLT vector), orders 2, 6, 10
    "osm-mvt": _HF.format("osm-mvt"),        # the base map and the buildings in one MVT bundle (buildings at order 12), orders 0, 2, 4 ... 12
    "dem": _HF.format("dem"),                # Earth elevation (hpxd v4), orders 0, 1, 3, 5, 7, 9
    "sentinel2": _HF.format("sentinel2"),    # Sentinel-2 true colour (WebP), orders 0-11
    **{f"{b}-{k}": _HF.format(f"{b}-{k}") for b in ("moon", "mars", "mercury", "venus") for k in ("dem", "color")},
}
"""The public bundles (DATA.md), by short name -> folder URL on Hugging Face."""

USER_AGENT = "equaltiles-python/0.2"


def _is_local(u: str) -> bool:
    return u.startswith("file:") or "://" not in u


def _path(u: str) -> str:
    if u.startswith("file:"):
        from urllib.parse import unquote, urlparse
        return unquote(urlparse(u).path)
    return u


def get_range(url: str, start: int, end: int, retries: int = 4, headers: Optional[dict] = None) -> bytes:
    """Bytes [start, end) of a URL (HTTP Range) or of a file on disk."""
    if _is_local(url):
        with open(_path(url), "rb") as fh:
            fh.seek(start)
            return fh.read(end - start)
    for t in range(retries + 1):
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, **(headers or {}), "Range": f"bytes={start}-{end - 1}"})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                b = r.read()
                return b[start:end] if r.status == 200 else b
        except urllib.error.HTTPError as e:
            if (e.code == 429 or e.code >= 500) and t < retries:
                time.sleep(float(e.headers.get("Retry-After") or 2**t))
                continue
            raise
        except urllib.error.URLError:
            if t < retries:
                time.sleep(0.5 * 2**t)
                continue
            raise
    raise RuntimeError("unreachable")


def _read_text(url: str, headers: Optional[dict] = None) -> Optional[str]:
    """A small file as text (None when it does not exist); index.json may be stored gzipped without saying so."""
    try:
        if _is_local(url):
            with open(_path(url), "rb") as fh:
                b = fh.read()
        else:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, **(headers or {})})
            with urllib.request.urlopen(req, timeout=60) as r:
                b = r.read()
    except FileNotFoundError:
        return None
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise
    return (gzip.decompress(b) if b[:2] == b"\x1f\x8b" else b).decode("utf-8")


# ───────────── PMTiles v3 ─────────────

def zxy_to_tile_id(z: int, x: int, y: int) -> int:
    """PMTiles tile id of z/x/y (Hilbert curve per zoom)."""
    acc = (4**z - 1) // 3
    a, b = x, y
    s = 2 ** (z - 1) if z > 0 else 0
    while s >= 1:
        rx, ry = (1 if a & s else 0), (1 if b & s else 0)
        acc += ((3 * rx) ^ ry) * s * s
        if ry == 0:
            if rx == 1:
                a, b = 2 * s - 1 - a, 2 * s - 1 - b
            a, b = b, a
        a &= s - 1
        b &= s - 1
        s //= 2
    return acc


def _directory(buf: bytes) -> list:
    pos = 0

    def rv():
        nonlocal pos
        v = mul = 0
        mul = 1
        while True:
            c = buf[pos]; pos += 1
            v += (c & 127) * mul
            mul *= 128
            if not c & 128:
                return v

    n = rv()
    ids, tid = [], 0
    for _ in range(n):
        tid += rv(); ids.append(tid)
    runs = [rv() for _ in range(n)]
    lens = [rv() for _ in range(n)]
    offs = []
    for i in range(n):
        o = rv()
        offs.append(offs[i - 1] + lens[i - 1] if o == 0 and i > 0 else o - 1)
    return list(zip(ids, offs, lens, runs))


def _find(entries: list, tid: int):
    lo, hi = 0, len(entries) - 1
    while lo <= hi:
        m = (lo + hi) // 2
        d = tid - entries[m][0]
        if d > 0:
            lo = m + 1
        elif d < 0:
            hi = m - 1
        else:
            return entries[m]
    if hi >= 0 and (entries[hi][3] == 0 or tid - entries[hi][0] < entries[hi][3]):
        return entries[hi]
    return None


class PMTiles:
    """One PMTiles v3 archive, read by range requests (or from a file)."""

    def __init__(self, url: str, headers: Optional[dict] = None):
        self.url, self.headers = url, headers
        self._h = None
        self._dirs: dict = {}

    def _un(self, b: bytes, comp: int) -> bytes:
        if comp in (0, 1):
            return b
        if comp == 2:
            return gzip.decompress(b)
        raise ValueError(f"unsupported compression {comp} in {self.url} (gzip or none only)")

    def header(self) -> dict:
        if self._h is None:
            b = get_range(self.url, 0, 16384, headers=self.headers)
            if b[:7] != b"PMTiles" or b[7] != 3:
                raise ValueError(f"not a PMTiles v3 archive: {self.url}")
            u = lambda o: int.from_bytes(b[o:o + 8], "little")
            h = dict(root=u(8), root_len=u(16), meta=u(24), meta_len=u(32), leaf=u(40), data=u(56), internal=b[97], tile=b[98], minz=b[100], maxz=b[101])
            root = b[h["root"]:h["root"] + h["root_len"]] if h["root"] + h["root_len"] <= len(b) else get_range(self.url, h["root"], h["root"] + h["root_len"], headers=self.headers)
            self._dirs[h["root"]] = _directory(self._un(root, h["internal"]))
            self._h = h
        return self._h

    def _dir(self, off: int, length: int) -> list:
        if off not in self._dirs:
            self._dirs[off] = _directory(self._un(get_range(self.url, off, off + length, headers=self.headers), self.header()["internal"]))
        return self._dirs[off]

    def metadata(self) -> dict:
        h = self.header()
        if not h["meta_len"]:
            return {}
        return json.loads(self._un(get_range(self.url, h["meta"], h["meta"] + h["meta_len"], headers=self.headers), h["internal"]))

    def tile(self, z: int, x: int, y: int) -> Optional[bytes]:
        """The bytes of tile z/x/y (the archive's compression undone), or None."""
        h = self.header()
        if z < h["minz"] or z > h["maxz"]:
            return None
        tid = zxy_to_tile_id(z, x, y)
        off, length = h["root"], h["root_len"]
        for _ in range(4):
            e = _find(self._dir(off, length), tid)
            if e is None:
                return None
            if e[3] > 0:
                return self._un(get_range(self.url, h["data"] + e[1], h["data"] + e[1] + e[2], headers=self.headers), h["tile"])
            off, length = h["leaf"] + e[1], e[2]
        raise ValueError("PMTiles: directories too deep")


# ───────────── bundles ─────────────

@dataclass
class TileRef:
    order: int
    npix: int
    face: int
    ix: int
    iy: int
    x: float  # position of the point inside the tile, 0..1 along ix
    y: float  # ... along iy


@dataclass
class Elevation:
    height: Optional[float]  # metres, bilinear between the 4 nearest pixels of the tile; None = no data
    pixel: Optional[float]   # the value of the pixel holding the point
    order: int               # the order it came from (the finest the bundle has there, at or above the one asked)
    npix: int
    resolution: float        # pixel size there in metres (square root of its area)


def _check_point(lon: float, lat: float) -> None:
    if not (math.isfinite(lon) and math.isfinite(lat)) or not -90 <= lat <= 90:
        raise ValueError(f"not a point: lon {lon}, lat {lat} (degrees; latitude -90 ... 90, longitude any, it wraps)")


def _check_order(order: int) -> None:
    if not isinstance(order, int) or not 0 <= order <= 24:
        raise ValueError(f"order must be an integer 0 ... 24, got {order}")


def open_bundle(src: str, headers: Optional[dict] = None) -> "Bundle":
    """A short name from DATASETS ('dem', 'osm', 'moon-dem' ...), the URL of a folder holding index.json, or such a folder on disk."""
    base = DATASETS.get(src, src)
    if not base.endswith("/"):
        base += "/"
    text = _read_text(base + "index.json", headers)
    if text is not None:
        cat = json.loads(text)
    else:
        parts = [json.loads(t) for t in (_read_text(f"{base}index-face{f}.json", headers) for f in range(12)) if t]
        if not parts:
            raise FileNotFoundError(f"no index.json in {base} (or use a data set name: {', '.join(DATASETS)})")
        cat = {**parts[0], "faces": [f for p in parts for f in p.get("faces", [])]}
        cat["minOrder"] = min(p["minOrder"] for p in parts)
        cat["maxOrder"] = max(p["maxOrder"] for p in parts)
    return Bundle(base, cat, headers)


class Bundle:
    def __init__(self, base: str, catalog: dict, headers: Optional[dict] = None):
        if catalog.get("lat") != "authalic":
            raise ValueError(f'{base}: not an EqualTiles bundle (index.json lat is {catalog.get("lat")!r}, must be "authalic")')
        self.base, self.catalog, self.headers = base, catalog, headers
        self.ellipsoid = str(catalog.get("ellipsoid", "WGS84")).upper()
        if self.ellipsoid not in ELLIPSOIDS:
            raise ValueError(f"{base}: unknown ellipsoid {self.ellipsoid}")
        self.kind = catalog.get("kind", "vector")
        self.min_order, self.max_order = catalog.get("minOrder", 0), catalog["maxOrder"]
        faces = [{"face": f, "file": f"face{f}.pmtiles"} if isinstance(f, int) else f for f in catalog.get("faces", [])]
        self._file_of = {f["face"]: f["file"] for f in faces}
        ks = range(self.min_order, self.max_order + 1)
        self._root = catalog["rootOrder"] if isinstance(catalog.get("rootOrder"), int) else self.min_order
        if self.kind == "raster-dem":
            st = catalog.get("orderStep", 1)
            self.orders = [k for k in ks if k <= self._root or (k - self._root) % st == 0]
        elif self.kind == "vector" and (catalog.get("levels") or {}).get("step", 1) > 1:
            self.orders = [k for k in ks if (k - self.min_order) % catalog["levels"]["step"] == 0]
        else:
            self.orders = list(ks)
        self._archives: dict = {}
        self._dems: dict = {}

    @property
    def attribution(self) -> str:
        return self.catalog.get("attribution") or self.catalog.get("source") or ""

    def tile_at(self, lon: float, lat: float, order: int) -> TileRef:
        """The tile of `order` holding the point (longitude, geodetic latitude in degrees on the bundle's ellipsoid)."""
        _check_point(lon, lat)
        _check_order(order)
        phi = (lon * D2R) % (2 * math.pi)
        face, x, y = loc_to_xyf(math.sin(authalic_lat(max(-90.0, min(90.0, lat)), self.ellipsoid) * D2R), phi)
        n = 2**order
        ix, iy = min(n - 1, math.floor(x * n)), min(n - 1, math.floor(y * n))
        return TileRef(order, nest_of(order, face, ix, iy), face, ix, iy, x * n - ix, y * n - iy)

    def face_to_lonlat(self, face: int, x: float, y: float) -> tuple[float, float]:
        z, phi = xyf_to_loc(face, x, y)
        lon = phi * R2D
        return (lon - 360 if lon >= 180 else lon), geodetic_lat(math.asin(max(-1.0, min(1.0, z))) * R2D, self.ellipsoid)

    def tile(self, order: int, npix: int) -> Optional[bytes]:
        """The stored bytes of a tile (MLT, WebP, hpxd ...), or None where the bundle has none."""
        _check_order(order)
        if not isinstance(npix, int) or npix < 0 or npix >= 12 * 4**order:
            raise ValueError(f"npix {npix} is not a tile of order {order} (0 ... {12 * 4**order - 1})")
        c = cell_of(order, npix)
        file = self._file_of.get(c.face)
        parts = self.catalog.get("parts")
        if parts and order >= parts["minOrder"]:
            s = order - parts["order"]
            file = next((f["file"] for f in parts["files"] if f["face"] == c.face and f["ix"] == c.ix >> s and f["iy"] == c.iy >> s), None)
        if not file:
            return None
        if file not in self._archives:
            self._archives[file] = PMTiles(self.base + file, self.headers)
        return self._archives[file].tile(order, c.ix, c.iy)

    def dem(self, order: int, npix: int):
        """Decoded heights of an elevation tile the bundle holds: (W, heights as array('f'), row-major, row 0 south), or None."""
        if self.kind != "raster-dem" or self.catalog.get("format") != "hpxd":
            raise ValueError(f"{self.base}: not an hpxd elevation bundle")
        key = (order, npix)
        if key not in self._dems:
            b = self.tile(order, npix)
            if b is None:
                self._dems[key] = None
            else:
                b = hpxd.inflate(b)
                h = hpxd.header(b)
                W = h["W"]
                if order <= self._root:
                    self._dems[key] = (W, hpxd.decode(b, None))
                else:
                    gap = h["gap"]
                    anc = self.dem(order - gap, npix // 4**gap) if order - gap >= self.min_order else None
                    P = anc[1] if anc else None
                    pred = hpxd.upsample_sub(P, npix % 4**gap, gap, W, h["unit"]) if h["version"] >= 3 else hpxd.upsample_quadrant(P, npix % 4, W, h.get("div", 1))
                    self._dems[key] = (W, hpxd.decode(b, pred))
            if len(self._dems) > 64:
                self._dems.pop(next(iter(self._dems)))
        return self._dems[key]

    def _finest(self, lon: float, lat: float, order: int, get):
        for k in reversed([k for k in self.orders if k <= order]):
            ref = self.tile_at(lon, lat, k)
            t = get(k, ref.npix)
            if t is not None:
                return ref, t
        return None

    def elevation(self, lon: float, lat: float, order: Optional[int] = None) -> Elevation:
        """Height at a point (longitude, geodetic latitude in degrees), from the finest tile at or above `order` (default: the finest)."""
        want = min(self.max_order if order is None else order, self.max_order)
        hit = self._finest(lon, lat, want, self.dem)
        if hit is None:
            return Elevation(None, None, want, self.tile_at(lon, lat, want).npix, self.resolution(want))
        ref, (W, h) = hit
        M = W - 1
        px, py = min(M, max(0.0, ref.x * W - 0.5)), min(M, max(0.0, ref.y * W - 0.5))
        x0, y0 = min(M - 1, math.floor(px)), min(M - 1, math.floor(py))
        fx, fy = px - x0, py - y0
        s = w = 0.0
        for dx, dy, k in ((0, 0, (1 - fx) * (1 - fy)), (1, 0, fx * (1 - fy)), (0, 1, (1 - fx) * fy), (1, 1, fx * fy)):
            v = h[(y0 + dy) * W + x0 + dx]
            if v == v and k > 0:
                s += v * k; w += k
        pv = h[min(M, math.floor(ref.y * W)) * W + min(M, math.floor(ref.x * W))]
        return Elevation(s / w if w > 1e-9 else None, pv if pv == pv else None, ref.order, ref.npix, self.resolution(ref.order, W))

    def resolution(self, order: int, W: Optional[int] = None) -> float:
        """Side of a pixel (or of a tile when W = 1) at `order`, metres: the square root of its area on the ellipsoid."""
        W = W or self.catalog.get("width", 1)
        a, b = ELLIPSOIDS[self.ellipsoid]
        e = math.sqrt(1 - (b * b) / (a * a))
        area = 4 * math.pi * a * a if e == 0 else 2 * math.pi * a * a * (1 + ((1 - e * e) / e) * math.atanh(e))
        return math.sqrt(area / (12 * 4**order * W * W))

    def features(self, order: int, a, lat: Optional[float] = None) -> Optional[dict]:
        """A vector tile as GeoJSON (longitude, latitude in degrees), layer by layer: {layer: FeatureCollection}.
        features(order, npix) reads that tile; features(order, lon, lat) the finest held tile at or above `order` there.
        MVT bundles only (such as "osm-mvt"): Python has no MLT decoder yet; for MLT use
        npx equaltiles geojson <src> <lon> <lat>, or the raw bytes from Bundle.tile(order, npix)."""
        fmt = self.catalog.get("format", "mvt")
        if self.kind != "vector":
            raise ValueError(f"{self.base}: not a vector bundle")
        if fmt != "mvt":
            raise NotImplementedError(
                "Python has no MLT decoder yet. Use the MVT bundle \"osm-mvt\" (the same base map and buildings), "
                "or the command-line tool of the npm package: npx equaltiles geojson <src> <lon> <lat> [--order N] [--layer name], "
                "or read the raw MLT bytes with Bundle.tile(order, npix).")
        k, npix = order, a
        if lat is None:
            b = self.tile(order, npix)
        else:
            hit = self._finest(a, lat, min(order, self.max_order), self.tile)
            if hit is None:
                return None
            ref, b = hit
            k, npix = ref.order, ref.npix
        if b is None:
            return None
        c = cell_of(k, npix)
        face, ix, iy = c.face, c.ix, c.iy
        n, out = 2**k, {}
        for layer in decode_mvt(b):
            ext = layer["extent"] or self.catalog.get("extent", 4096)
            ll = lambda p: [round(v, 7) for v in self.face_to_lonlat(face, (ix + p[0] / ext) / n, (iy + p[1] / ext) / n)]
            feats = []
            for f in layer["features"]:
                feats.append({"type": "Feature", "id": f["id"], "properties": f["properties"], "geometry": _to_geojson(f["geometry"], ll)})
            out[layer["name"]] = {"type": "FeatureCollection", "features": feats, "order": k, "npix": npix}
        return out


def _to_geojson(g: dict, ll):
    c, t = g["coordinates"], g["type"]
    if t == 0:
        return {"type": "Point", "coordinates": ll(c[0][0])}
    if t == 3:
        return {"type": "MultiPoint", "coordinates": [ll(r[0]) for r in c]}
    if t == 1:
        return {"type": "LineString", "coordinates": [ll(p) for p in c[0]]}
    if t == 4:
        return {"type": "MultiLineString", "coordinates": [[ll(p) for p in r] for r in c]}
    if t in (2, 5):
        # outer rings counter-clockwise (y up, SPEC 5), holes clockwise; a new counter-clockwise ring starts a new polygon
        polys = []
        for r in c:
            ring = [ll(p) for p in r]
            if not polys or ring_area(r) > 0:
                polys.append([ring])
            else:
                polys[-1].append(ring)
        return {"type": "Polygon", "coordinates": polys[0]} if len(polys) == 1 else {"type": "MultiPolygon", "coordinates": polys}
    return None
