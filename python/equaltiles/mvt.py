"""A small Mapbox Vector Tile (MVT 2.1) decoder, standard library only, for the MVT bundles of EqualTiles (a port of lib/mvt.ts).

decode_mvt(bytes) -> [{"name", "extent", "features": [{"id", "properties", "geometry": {"type", "coordinates"}}]}]
geometry type as in MLT: 0 Point, 1 LineString, 2 Polygon, 3 MultiPoint, 4 MultiLineString, 5 MultiPolygon;
coordinates are rings / lines of [x, y] in tile units, as stored (y up, SPEC section 5; nothing is flipped).
"""
from __future__ import annotations

import struct


def _varint(b: bytes, i: int):
    v = shift = 0
    while True:
        c = b[i]; i += 1
        v |= (c & 0x7F) << shift
        if c < 0x80:
            return v, i
        shift += 7


def _skip(b: bytes, i: int, wire: int) -> int:
    if wire == 0:
        return _varint(b, i)[1]
    if wire == 1:
        return i + 8
    if wire == 2:
        n, i = _varint(b, i)
        return i + n
    if wire == 5:
        return i + 4
    raise ValueError(f"MVT: unknown wire type {wire}")


def _packed(b: bytes, i: int):
    n, i = _varint(b, i)
    end, out = i + n, []
    while i < end:
        v, i = _varint(b, i)
        out.append(v)
    return out, end


def _value(b: bytes, i: int, end: int):
    v = None
    while i < end:
        tag, i = _varint(b, i)
        f, w = tag >> 3, tag & 7
        if f == 1:
            n, i = _varint(b, i); v = b[i:i + n].decode("utf-8"); i += n
        elif f == 2:
            v = struct.unpack_from("<f", b, i)[0]; i += 4
        elif f == 3:
            v = struct.unpack_from("<d", b, i)[0]; i += 8
        elif f == 4:
            u, i = _varint(b, i); v = u - (1 << 64) if u >= 1 << 63 else u
        elif f == 5:
            v, i = _varint(b, i)
        elif f == 6:
            u, i = _varint(b, i); v = (u >> 1) ^ -(u & 1)
        elif f == 7:
            u, i = _varint(b, i); v = u != 0
        else:
            i = _skip(b, i, w)
    return v


def ring_area(r) -> float:
    """Signed area, positive for counter-clockwise with y up (the outer rings of EqualTiles)."""
    s, j = 0.0, len(r) - 1
    for i in range(len(r)):
        s += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]); j = i
    return s / 2


def _geometry(cmds, gtype: int):
    parts, cur, x, y, i = [], None, 0, 0, 0
    while i < len(cmds):
        c = cmds[i]; i += 1
        cid, n = c & 7, c >> 3
        if cid in (1, 2):
            for _ in range(n):
                dx, dy = cmds[i], cmds[i + 1]; i += 2
                x += (dx >> 1) ^ -(dx & 1); y += (dy >> 1) ^ -(dy & 1)
                if cid == 1:
                    cur = [[x, y]]; parts.append(cur)
                else:
                    cur.append([x, y])
        elif cid == 7:
            if cur:
                cur.append(list(cur[0]))
        else:
            raise ValueError(f"MVT: unknown geometry command {cid}")
    if gtype == 1:
        return {"type": 3 if len(parts) > 1 else 0, "coordinates": parts}
    if gtype == 2:
        return {"type": 4 if len(parts) > 1 else 1, "coordinates": parts}
    if gtype == 3:
        outers = sum(1 for r in parts if ring_area(r) > 0)
        return {"type": 5 if outers > 1 else 2, "coordinates": parts}
    return {"type": -1, "coordinates": parts}


def decode_mvt(b: bytes):
    """Decode one MVT tile (already un-gzipped)."""
    layers, i = [], 0
    while i < len(b):
        tag, i = _varint(b, i)
        if tag >> 3 != 3:
            i = _skip(b, i, tag & 7); continue
        n, i = _varint(b, i)
        end = i + n
        name, extent, keys, vals, raw = "", 4096, [], [], []
        while i < end:
            t, i = _varint(b, i)
            f = t >> 3
            if f == 1:
                m, i = _varint(b, i); name = b[i:i + m].decode("utf-8"); i += m
            elif f == 2:
                m, i = _varint(b, i)
                fe, feat = i + m, {"id": None, "tags": [], "type": 0, "cmds": []}
                while i < fe:
                    ft, i = _varint(b, i)
                    ff = ft >> 3
                    if ff == 1:
                        feat["id"], i = _varint(b, i)
                    elif ff == 2:
                        feat["tags"], i = _packed(b, i)
                    elif ff == 3:
                        feat["type"], i = _varint(b, i)
                    elif ff == 4:
                        feat["cmds"], i = _packed(b, i)
                    else:
                        i = _skip(b, i, ft & 7)
                raw.append(feat)
            elif f == 3:
                m, i = _varint(b, i); keys.append(b[i:i + m].decode("utf-8")); i += m
            elif f == 4:
                m, i = _varint(b, i); vals.append(_value(b, i, i + m)); i += m
            elif f == 5:
                extent, i = _varint(b, i)
            else:
                i = _skip(b, i, t & 7)
        i = end
        feats = []
        for r in raw:
            props, tg = {}, r["tags"]
            for k in range(0, len(tg) - 1, 2):
                v = vals[tg[k + 1]]
                if v is not None:
                    props[keys[tg[k]]] = v
            feats.append({"id": r["id"], "properties": props, "geometry": _geometry(r["cmds"], r["type"])})
        layers.append({"name": name, "extent": extent, "features": feats})
    return layers
