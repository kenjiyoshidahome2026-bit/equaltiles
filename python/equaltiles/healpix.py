"""EqualTiles index math: longitude/latitude <-> face (x, y) <-> NESTED tile number (SPEC.md sections 1-4).

EqualTiles = HEALPix x ellipsoid: z = sin(authalic latitude) on the bundle's ellipsoid, so every tile
of a level has the same area on the ellipsoid. Latitudes in and out are geodetic, in degrees.
A port of lib/healpix.ts; tests/ check both against the same numbers.
"""
from __future__ import annotations

import math
from typing import NamedTuple

ELLIPSOIDS = {
    "WGS84": (6378137.0, 6378137.0 * (1 - 1 / 298.257223563)),
    "GRS80": (6378137.0, 6378137.0 * (1 - 1 / 298.257222101)),
    "MOON": (1737400.0, 1737400.0),
    "MARS": (3396190.0, 3376200.0),
    "MERCURY": (2439400.0, 2439400.0),
    "VENUS": (6051800.0, 6051800.0),
}
"""Equatorial radius a and polar radius b in metres (SPEC section 2)."""

D2R, R2D = math.pi / 180, 180 / math.pi
_JRLL = (2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4)
_JPLL = (1, 3, 5, 7, 0, 2, 4, 6, 1, 3, 5, 7)


class _Ell(NamedTuple):
    name: str
    a: float
    b: float
    e2: float
    e: float
    qp: float


def _q(e2: float, e: float, s: float) -> float:
    return 2 * s if e == 0 else (1 - e2) * (s / (1 - e2 * s * s) + math.atanh(e * s) / e)


_cache: dict[str, _Ell] = {}


def ellipsoid(name: str = "WGS84") -> _Ell:
    """The constants of an ellipsoid by name (WGS84, GRS80, MOON, MARS, MERCURY, VENUS)."""
    key = "".join(ch for ch in str(name).upper() if ch.isalnum())
    if key not in _cache:
        if key not in ELLIPSOIDS:
            raise ValueError(f"unknown ellipsoid {name} (use {', '.join(ELLIPSOIDS)})")
        a, b = ELLIPSOIDS[key]
        f = 1 - b / a
        e2 = f * (2 - f)
        e = math.sqrt(e2)
        _cache[key] = _Ell(key, a, b, e2, e, _q(e2, e, 1.0))
    return _cache[key]


def authalic_lat(lat: float, ell: str = "WGS84") -> float:
    """Geodetic latitude (degrees) -> authalic latitude (degrees) (Snyder 1987, eq. 3-11, 3-12)."""
    E = ellipsoid(ell)
    if E.e == 0:
        return lat
    return math.asin(max(-1.0, min(1.0, _q(E.e2, E.e, math.sin(lat * D2R)) / E.qp))) * R2D


def geodetic_lat(xi: float, ell: str = "WGS84") -> float:
    """Authalic latitude (degrees) -> geodetic latitude (degrees), by Newton's method (Snyder 1987, eq. 3-16)."""
    E = ellipsoid(ell)
    if E.e == 0 or abs(xi) >= 90:
        return xi
    t = E.qp * math.sin(xi * D2R)
    phi = xi * D2R
    for _ in range(10):
        s, c = math.sin(phi), math.cos(phi)
        w = 1 - E.e2 * s * s
        d = (w * w / (2 * c)) * (t / (1 - E.e2) - s / w - math.atanh(E.e * s) / E.e)
        phi += d
        if abs(d) < 1e-15:
            break
    return phi * R2D


def loc_to_xyf(z: float, phi: float) -> tuple[int, float, float]:
    """(z = sin authalic latitude, phi = east longitude in radians) -> (face, x, y), x and y in [0, 1)."""
    za = abs(z)
    tt = (phi * 2 / math.pi) % 4
    if tt < 0:
        tt += 4
    if tt >= 4:
        tt = 0.0
    if za <= 2 / 3:
        jp, jm = 0.5 + tt - 0.75 * z, 0.5 + tt + 0.75 * z
        ifp, ifm = math.floor(jp), math.floor(jm)
        face = (ifp | 4) if ifp == ifm else ifp if ifp < ifm else ifm + 8
        x, y = jm - ifm, 1 - (jp - ifp)
    else:
        ntt = min(3, math.floor(tt))
        tp = tt - ntt
        tmp = math.sqrt(3 * (1 - za))
        jp, jm = tp * tmp, (1 - tp) * tmp
        if z > 0:
            face, x, y = ntt, 1 - jm, 1 - jp
        else:
            face, x, y = ntt + 8, jp, jm
    top = 1 - 2.0 ** -53
    x = 0.0 if x < 0 else top if x >= 1 else x
    y = 0.0 if y < 0 else top if y >= 1 else y
    return int(face), x, y


def xyf_to_loc(face: int, x: float, y: float) -> tuple[float, float]:
    """(face, x, y) -> (z, phi), phi in [0, 2 pi)."""
    jr = _JRLL[face] - x - y
    eq = 4 <= face < 8
    if jr < 1 and not eq:
        nr = jr
        z = 1 - nr * nr / 3
    elif jr > 3 and not eq:
        nr = 4 - jr
        z = nr * nr / 3 - 1
    else:
        nr = 1.0
        z = (2 - jr) * 2 / 3
    tmp = _JPLL[face] * nr + x - y
    if tmp < 0:
        tmp += 8 * nr
    if tmp >= 8 * nr:
        tmp -= 8 * nr
    return z, (0.0 if nr < 1e-15 else (math.pi / 4) * tmp / nr)


def lonlat_to_xyf(lon: float, lat: float, ell: str = "WGS84") -> tuple[int, float, float]:
    """Longitude, geodetic latitude (degrees) -> (face, x, y) on the ellipsoid."""
    phi = (lon * D2R) % (2 * math.pi)
    return loc_to_xyf(math.sin(authalic_lat(max(-90.0, min(90.0, lat)), ell) * D2R), phi)


def xyf_to_lonlat(face: int, x: float, y: float, ell: str = "WGS84") -> tuple[float, float]:
    """(face, x, y) -> (longitude in [-180, 180), geodetic latitude), degrees."""
    z, phi = xyf_to_loc(face, x, y)
    lon = phi * R2D
    return (lon - 360 if lon >= 180 else lon), geodetic_lat(math.asin(max(-1.0, min(1.0, z))) * R2D, ell)


def interleave(ix: int, iy: int) -> int:
    """(ix, iy) -> NESTED number inside a face (ix bits in even positions, iy bits in odd)."""
    n = 0
    for i in range(max(ix.bit_length(), iy.bit_length())):
        n |= ((ix >> i) & 1) << (2 * i) | ((iy >> i) & 1) << (2 * i + 1)
    return n


def deinterleave(n: int) -> tuple[int, int]:
    ix = iy = 0
    for i in range((n.bit_length() + 1) // 2):
        ix |= ((n >> (2 * i)) & 1) << i
        iy |= ((n >> (2 * i + 1)) & 1) << i
    return ix, iy


class Cell(NamedTuple):
    face: int
    ix: int
    iy: int


def nest_of(order: int, face: int, ix: int, iy: int) -> int:
    return face * 4**order + interleave(ix, iy)


def cell_of(order: int, npix: int) -> Cell:
    """NESTED number -> (face, ix, iy). The face's archive holds the tile at z = order, x = ix, y = iy."""
    per = 4**order
    face = npix // per
    ix, iy = deinterleave(npix - face * per)
    return Cell(face, ix, iy)


def lonlat_to_nest(lon: float, lat: float, order: int, ell: str = "WGS84") -> int:
    """The NESTED number of the tile of `order` holding the point (as healpy.ang2pix(nest=True, lonlat=True) on a sphere)."""
    face, x, y = lonlat_to_xyf(lon, lat, ell)
    n = 2**order
    return nest_of(order, face, min(n - 1, math.floor(x * n)), min(n - 1, math.floor(y * n)))


def nest_to_lonlat(order: int, npix: int, ell: str = "WGS84") -> tuple[float, float]:
    """The centre of a tile, (longitude, latitude) in degrees."""
    c = cell_of(order, npix)
    n = 2**order
    return xyf_to_lonlat(c.face, (c.ix + 0.5) / n, (c.iy + 0.5) / n, ell)


def boundary(order: int, npix: int, step: int = 1, ell: str = "WGS84") -> list[tuple[float, float]]:
    """The tile's outline: south -> east -> north -> west, `step` points per side."""
    c = cell_of(order, npix)
    n = 2**order
    x0, y0, d = c.ix / n, c.iy / n, 1 / n
    pts = [(x0 + d * i / step, y0) for i in range(step)] + [(x0 + d, y0 + d * i / step) for i in range(step)]
    pts += [(x0 + d - d * i / step, y0 + d) for i in range(step)] + [(x0, y0 + d - d * i / step) for i in range(step)]
    return [xyf_to_lonlat(c.face, x, y, ell) for x, y in pts]


def tile_count(order: int) -> int:
    return 12 * 4**order


def parent(npix: int) -> int:
    return npix // 4


def children(npix: int) -> list[int]:
    return [4 * npix + i for i in range(4)]
