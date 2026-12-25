"""Decoder of hpxd elevation tiles, versions 1 to 4 (HPXD.md). A port of lib/hpxd.ts (decoder and predictions only).

Heights are returned as array('f') (32-bit floats, as the JavaScript decoder keeps them), row-major,
row 0 on the south side, NaN = no data. Pure Python: a 512 x 512 version-4 tile takes about a second.
"""
from __future__ import annotations

import math
import zlib
from array import array

NAN = float("nan")


def _round(v: float) -> int:
    return math.floor(v + 0.5)  # as JavaScript's Math.round


def inflate(b: bytes) -> bytes:
    """The stored tile (raw DEFLATE) -> the payload starting with b'HD'. Payloads already starting with b'HD' are returned as they are."""
    return b if b[:2] == b"HD" else zlib.decompress(b, -15)


def header(b: bytes) -> dict:
    """version, W, tol, step, mask flag, and (versions 3, 4) unit and gap, or (version 2) div."""
    if b[:2] != b"HD" or b[2] not in (1, 2, 3, 4):
        raise ValueError("not an hpxd payload (versions 1 to 4)")
    v = b[2]
    h = {"version": v, "mask": bool(b[3] & 1), "tol": b[4], "step": 2 * b[4] + 1, "W": b[5] | (b[6] << 8)}
    if v == 2:
        h["div"] = b[7]
    if v >= 3:
        e = b[7] - 256 if b[7] > 127 else b[7]
        h["unit"], h["gap"] = 2.0**e, b[8]
    h["gap"] = h.get("gap", 1)
    return h


def _bilinear(parent, W: int, X0, X1, FX, Y0, Y1, FY, out, rnd) -> None:
    for y in range(W):
        r0, r1, fy, row = Y0[y] * W, Y1[y] * W, FY[y], y * W
        for x in range(W):
            x0, x1, fx = X0[x], X1[x], FX[x]
            a, b, c, d = parent[r0 + x0], parent[r0 + x1], parent[r1 + x0], parent[r1 + x1]
            if a == a and b == b and c == c and d == d:
                t = a + (b - a) * fx
                u = c + (d - c) * fx
                v = t + (u - t) * fy
            else:
                s = w = 0.0
                if a == a:
                    k = (1 - fx) * (1 - fy); s += a * k; w += k
                if b == b:
                    k = fx * (1 - fy); s += b * k; w += k
                if c == c:
                    k = (1 - fx) * fy; s += c * k; w += k
                if d == d:
                    k = fx * fy; s += d * k; w += k
                v = s / w if w > 1e-9 else NAN
            out[row + x] = rnd(v) if v == v else NAN


def _axis(W: int, o: float, S: int):
    M = W - 1
    X0, X1, FX = [0] * W, [0] * W, [0.0] * W
    for x in range(W):
        px = min(M, max(0.0, o + (x + 0.5) / S - 0.5))
        x0 = math.floor(px)
        X0[x], X1[x], FX[x] = x0, min(M, x0 + 1), px - x0
    return X0, X1, FX


def upsample_quadrant(parent, i: int, W: int, div: int = 1) -> array:
    """Prediction for versions 1 and 2: quadrant i of the decoded parent stretched x2, rounded to 1/div m."""
    out = array("f", [NAN]) * (W * W)
    if parent is None:
        return out
    X = _axis(W, (i & 1) * (W >> 1), 2)
    Y = _axis(W, (i >> 1) * (W >> 1), 2)
    _bilinear(parent, W, *X, *Y, out, (lambda v: float(_round(v))) if div == 1 else (lambda v: _round(v * div) / div))
    return out


def upsample_sub(parent, sub: int, gap: int, W: int, unit: float = 1.0) -> array:
    """Prediction for versions 3 and 4: sub-square `sub` of the ancestor `gap` orders up, stretched x2^gap, rounded to `unit` m."""
    out = array("f", [NAN]) * (W * W)
    if parent is None:
        return out
    ox = oy = 0.0
    for j in range(gap):
        q = (sub >> (2 * (gap - 1 - j))) & 3
        w = W / 2 ** (j + 1)
        ox += (q & 1) * w
        oy += (q >> 1) * w
    S = 2**gap
    _bilinear(parent, W, *_axis(W, ox, S), *_axis(W, oy, S), out, lambda v: _round(v / unit) * unit)
    return out


def _varints(b: bytes, p: int):
    n = len(b)
    while True:
        z = mul = 0
        mul = 1
        while True:
            if p >= n:
                raise ValueError("hpxd: truncated payload")
            c = b[p]; p += 1
            z += (c & 127) * mul
            mul *= 128
            if not c & 128:
                break
        yield z


_V4T = (4, 10, 18, 30, 47, 70, 103, 150, 216, 310)
_V4K, _V4S, _V4ESC, _V4INC, _V4MAX = 12, 32, 31, 24, 1 << 16
_TOP, _BOT, _M32 = 1 << 24, 1 << 16, 0xFFFFFFFF


def decode(b: bytes, pred=None) -> array:
    """Decode one payload (after inflate) to heights in metres; `pred` is the prediction the encoder used (None for unpredicted tiles)."""
    h = header(b)
    v, W, step, has_mask = h["version"], h["W"], h["step"], h["mask"]
    n = W * W
    M = 7 if v == 1 else 8 if v == 2 else 9
    out = array("f", [NAN]) * n
    valid = (lambda i: b[M + (i >> 3)] & (1 << (i & 7))) if has_mask else (lambda i: True)
    p0 = M + (n >> 3 if has_mask else 0)
    if v == 4:
        return _decode4(b, pred, W, step, h["unit"], has_mask, M, p0, out)
    if v == 2 and not h["div"]:
        raise ValueError("hpxd: div is 0")
    div, unit = h.get("div", 1), h.get("unit")
    zs = _varints(b, p0)
    for i in range(n):
        if not valid(i):
            continue
        z = next(zs)
        q = -(z + 1) // 2 if z & 1 else z // 2
        pr = pred[i] if pred is not None else NAN
        if v == 3:
            out[i] = ((_round(pr / unit) if pr == pr else 0) + q * step) * unit
        else:
            out[i] = ((_round(pr * div) if pr == pr else 0) + q * step) / div
    return out


def _decode4(b: bytes, pred, W: int, step: int, unit: float, has_mask: bool, M: int, p: int, out: array) -> array:
    n, L = W * W, len(b)
    if p + 4 > L:
        raise ValueError("hpxd: truncated payload")
    NT = len(_V4T)
    GL = math.ceil(step * _V4T[-1] / 10) + 1
    ctxT = [0] * GL
    for g in range(1, GL):
        k = 1
        for t in _V4T:
            if 10 * g >= step * t:
                k += 1
            else:
                break
        ctxT[g] = k
    f = [1] * (_V4K * _V4S)
    tt = [_V4S] * _V4K
    rr = [NAN] * n
    low, rng, code = 0, _M32, 0
    for _ in range(4):
        code = ((code << 8) | (b[p] if p < L else 0)) & _M32; p += 1

    for y in range(W):
        for x in range(W):
            i = y * W + x
            if has_mask and not b[M + (i >> 3)] & (1 << (i & 7)):
                continue
            a = rr[i - 1] if x > 0 else NAN
            bb_ = rr[i - W] if y > 0 else NAN
            c = rr[i - W - 1] if x > 0 and y > 0 else NAN
            d = rr[i - W + 1] if y > 0 and x < W - 1 else NAN
            aa = rr[i - 2] if x > 1 else NAN
            bb = rr[i - 2 * W] if y > 1 else NAN
            bd = rr[i - 2 * W + 1] if y > 1 and x < W - 1 else NAN
            A = a if a == a else bb_ if bb_ == bb_ else 0.0
            B = bb_ if bb_ == bb_ else A
            C = c if c == c else A
            D = d if d == d else B
            AA = aa if aa == aa else A
            BB = bb if bb == bb else B
            BD = bd if bd == bd else D
            dh = abs(A - AA) + abs(B - C) + abs(B - D)
            dv = abs(A - C) + abs(B - BB) + abs(D - BD)
            if dv - dh > 80:
                pr = A
            elif dh - dv > 80:
                pr = B
            else:
                q = (A + B) / 2 + (D - C) / 4
                if dv - dh > 32:
                    q = (q + A) / 2
                elif dv - dh > 8:
                    q = (3 * q + A) / 4
                elif dh - dv > 32:
                    q = (q + B) / 2
                elif dh - dv > 8:
                    q = (3 * q + B) / 4
                pr = float(_round(q))
            g = int(abs(D - B) + abs(B - C) + abs(C - A))
            cx = 0 if g == 0 else (ctxT[g] if g < GL else NT + 1)
            o, tot = cx * _V4S, tt[cx]
            rng //= tot
            fv = ((code - low) & _M32) // rng
            if fv >= tot:
                fv = tot - 1
            s = cum = 0
            while s < _V4ESC and cum + f[o + s] <= fv:
                cum += f[o + s]; s += 1
            low = (low + cum * rng) & _M32
            rng = (rng * f[o + s]) & _M32
            while True:
                if (low ^ ((low + rng) & _M32)) >= _TOP:
                    if rng >= _BOT:
                        break
                    rng = (-low) & (_BOT - 1)
                code = ((code << 8) | (b[p] if p < L else 0)) & _M32; p += 1
                low = (low << 8) & _M32
                rng = (rng << 8) & _M32
            f[o + s] += _V4INC
            tt[cx] += _V4INC
            if tt[cx] > _V4MAX:
                t = 0
                for k in range(_V4S):
                    vv = (f[o + k] + 1) >> 1
                    f[o + k] = vv; t += vv
                tt[cx] = t
            z = s
            if s == _V4ESC:
                nb, val, phase = 0, 1, 0
                while True:
                    rng >>= 1
                    bit = 1 if ((code - low) & _M32) >= rng else 0
                    if bit:
                        low = (low + rng) & _M32
                    while True:
                        if (low ^ ((low + rng) & _M32)) >= _TOP:
                            if rng >= _BOT:
                                break
                            rng = (-low) & (_BOT - 1)
                        code = ((code << 8) | (b[p] if p < L else 0)) & _M32; p += 1
                        low = (low << 8) & _M32
                        rng = (rng << 8) & _M32
                    if phase == 0:
                        if bit:
                            phase = 1
                            if nb == 0:
                                break
                            continue
                        nb += 1
                        if nb > 30:
                            raise ValueError("hpxd: bad escape")
                    else:
                        val = val * 2 + bit
                        phase += 1
                        if phase > nb:
                            break
                z = val - 1 + _V4ESC
            q = -(z + 1) // 2 if z & 1 else z // 2
            pv = pred[i] if pred is not None else NAN
            bu = _round(pv / unit) if pv == pv else 0
            rr[i] = pr + q * step
            out[i] = (bu + rr[i]) * unit
    if p > L + 4:
        raise ValueError("hpxd: truncated payload")
    return out
