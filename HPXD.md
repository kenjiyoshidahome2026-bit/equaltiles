# hpxd: elevation tiles

Version 0.1 (draft), part of the [EqualTiles specification](SPEC.md). This text is licensed CC BY 4.0.

`hpxd` stores a grid of heights per tile as the difference from a coarser tile of the same bundle.
Flat ground costs almost nothing, and the error stays within a fixed bound at every order, because
each tile is predicted from the *decoded* values of its ancestor (closed loop): errors do not add up down the levels.

There are four versions. A bundle may mix them tile by tile; the version byte of each tile decides how it is read.

| Version | Height step | Predicted from | Residuals | Used by |
|---|---|---|---|---|
| 1 | 1 m | parent (1 order up) | varint | early Earth bundles |
| 2 | 1/div m | parent (1 order up) | varint | early Earth bundles (fine Japanese levels) |
| 3 | 2^e m | ancestor `gap` orders up | varint | Moon, Mars, Mercury, Venus |
| 4 | 2^e m | ancestor `gap` orders up | context-modelled range coder | Earth (`equaltiles-dem`) |

## 1. The grid

A tile of width W holds W × W heights, laid out as in section 5 of the specification:
index `i = row · W + col`, column along ix, row along iy, row 0 on the south side.
A height is in metres, in the vertical reference of the bundle's source (DATA.md names it for each bundle).
A pixel may be invalid (no data); invalid pixels are listed in a mask and carry no residual.

All arithmetic below is in IEEE double precision. `round(v)` is `floor(v + 0.5)` (halves go up, as JavaScript's `Math.round`).
Decoded heights are multiples of the height step, so they fit a 32-bit float exactly.

## 2. Storage

Each tile is one PMTiles tile, compressed with raw DEFLATE (RFC 1951, no zlib or gzip header).
After inflating, the payload starts with the two bytes `H` `D` (72, 68).
A reader that finds `H` `D` at the start of the stored bytes uses them as they are.

A tile in which every pixel is invalid is not stored.

## 3. Header

| Offset | Size | Field |
|---|---|---|
| 0 | 2 | magic `H` `D` |
| 2 | 1 | version: 1, 2, 3 or 4 |
| 3 | 1 | flags: bit 0 = a mask follows (some pixels are invalid) |
| 4 | 1 | `tol`, unsigned; the quantiser step is `step = 2 · tol + 1` height steps |
| 5 | 2 | W, unsigned 16-bit little endian |
| 7 | 1 | version 2: `div`, unsigned (height step = 1/div m, 1..255) · versions 3, 4: `e`, signed 8-bit (height step `unit = 2^e` m, −4..6) |
| 8 | 1 | versions 3, 4: `gap`, unsigned (the ancestor is `gap` orders up, 1..4) |

The header is 7 bytes long in version 1, 8 in version 2 and 9 in versions 3 and 4.
For version 1, `div = 1` and `gap = 1`; for version 2, `gap = 1`.

If flag bit 0 is set, the mask follows: W² / 8 bytes, pixel i is valid when bit `i mod 8` of byte `⌊i / 8⌋` is 1.
Without the mask every pixel is valid. The residuals follow.

Error bound: a decoded height is within `tol` height steps of the source, after the source is rounded to the height step.
For versions 1 and 2 the source is rounded to 1/div m; for versions 3 and 4 to 2^e m.

## 4. Which tiles are predicted

The catalog (section 7 of the specification) says which orders are held:

| Field | Meaning |
|---|---|
| `kind` | `"raster-dem"` |
| `format` | `"hpxd"` |
| `encoding` | `"hpxd-v1"` … `"hpxd-v4"`: the version the baker wrote; the version byte of each tile still decides |
| `width` | W |
| `minOrder`, `maxOrder` | the coarsest and finest orders held |
| `rootOrder` | the order where prediction starts (missing: `minOrder`) |
| `orderStep` | the distance between held orders finer than `rootOrder` (missing: 1) |
| `units` | for versions 3 and 4, the height step of each held order in metres (for information) |

Orders held: every order from `minOrder` to `rootOrder`, then `rootOrder + j · orderStep` up to `maxOrder`.
Orders from `minOrder` to `rootOrder` are not predicted: they hold the heights themselves (prediction 0).
A tile of a finer order k is predicted from its ancestor at order `k − gap` (`gap = 1` for versions 1 and 2;
in versions 3 and 4 `gap` equals `orderStep`), the tile `⌊npix / 4^gap⌋`, after that ancestor is itself decoded.

The ancestor of every stored tile is stored.
A tile that is not stored, at a held order inside a face that has data, means "the ancestor stretched is good enough":
a baker may leave out a tile when the prediction alone is within `tol` and no finer tile below it is stored.
A reader shows a missing tile, and any order that is not held, by stretching the nearest held coarser tile.

## 5. The prediction

`sub = npix mod 4^gap` says which of the ancestor's `4^gap` sub-squares the tile covers; its base-4 digits, most significant
first, choose a quadrant at each order: quadrant `q` has column `q mod 2` (along ix) and row `⌊q / 2⌋` (along iy). So

```
ox = oy = 0
for j = 0 .. gap − 1:
    q  = (sub >> 2·(gap − 1 − j)) & 3
    w  = W / 2^(j + 1)
    ox += (q & 1) · w
    oy += (q >> 1) · w
S = 2^gap
```

For pixel (x, y) of the tile, with P the ancestor's decoded heights (NaN = invalid):

```
px = clamp(ox + (x + 0.5) / S − 0.5, 0, W − 1);   x0 = floor(px);  x1 = min(W − 1, x0 + 1);  fx = px − x0
py = clamp(oy + (y + 0.5) / S − 0.5, 0, W − 1);   y0 = floor(py);  y1 = min(W − 1, y0 + 1);  fy = py − y0
a = P[y0][x0]   b = P[y0][x1]   c = P[y1][x0]   d = P[y1][x1]
```

If a, b, c and d are all valid: `t = a + (b − a)·fx`, `u = c + (d − c)·fx`, `v = t + (u − t)·fy`.
Otherwise `v` is the mean of the valid ones with weights `(1−fx)(1−fy)`, `fx(1−fy)`, `(1−fx)fy`, `fx·fy`;
if the valid weights add up to no more than 10⁻⁹, `v` is invalid.

The prediction is `v` rounded to the height step: `round(v · div) / div` in versions 1 and 2, `round(v / unit) · unit` in versions 3 and 4.
Where the prediction is invalid, and for every pixel of a tile that is not predicted, the prediction counts as 0.

In what follows, `base` is the prediction in height steps: `round(pred · div)` (versions 1, 2) or `round(pred / unit)` (versions 3, 4), or 0.

## 6. Residuals, versions 1 to 3

For each valid pixel in index order there is one unsigned LEB128 varint z (7 bits per byte, low bits first,
bit 7 set on every byte but the last). It is a zigzag code of the quantised residual
`q = z / 2` for even z, `q = −(z + 1) / 2` for odd z. The height is

```
versions 1, 2:  h = (base + q · step) / div
version 3:      h = (base + q · step) · unit
```

## 7. Residuals, version 4

Version 4 predicts each residual again from its decoded neighbours inside the tile and writes the
quantised difference with an adaptive range coder. Everything is integer arithmetic on the residual field
`rr` (in height steps), so encoder and decoder agree bit for bit.

### 7.1 Neighbours and context

Pixels are visited in index order; invalid pixels are skipped and stay invalid in `rr`.
For a valid pixel (x, y), take from `rr` the already decoded neighbours; a neighbour that lies outside the tile
or is invalid is missing:

```
a = (x−1, y)    b = (x, y−1)    c = (x−1, y−1)    d = (x+1, y−1)
aa = (x−2, y)   bb = (x, y−2)   bd = (x+1, y−2)
```

(y − 1 is the row decoded before; "up" here means the previous row.) Missing values are replaced in this order:

```
A = a, else b, else 0          B = b, else A          C = c, else A          D = d, else B
AA = aa, else A                BB = bb, else B        BD = bd, else D
```

The prediction p (gradient-adjusted prediction, as in CALIC):

```
dh = |A − AA| + |B − C| + |B − D|
dv = |A − C| + |B − BB| + |D − BD|
if dv − dh > 80:  p = A
elif dh − dv > 80: p = B
else:
    p = (A + B) / 2 + (D − C) / 4
    if   dv − dh > 32: p = (p + A) / 2
    elif dv − dh > 8:  p = (3p + A) / 4
    elif dh − dv > 32: p = (p + B) / 2
    elif dh − dv > 8:  p = (3p + B) / 4
    p = round(p)
```

The context `ctx` (0..11) comes from `g = |D − B| + |B − C| + |C − A|`: `ctx = 0` when g = 0, otherwise
1 plus the number of thresholds T with `10 · g ≥ step · T`, for T in 4, 10, 18, 30, 47, 70, 103, 150, 216, 310.

### 7.2 The symbol

Each valid pixel codes the zigzag value z of `q` (as in section 6) in the model of its context, then

```
rr[i] = p + q · step
h     = (base + rr[i]) · unit
```

The model has 12 contexts of 32 symbols. Every frequency starts at 1 and every total at 32.
Symbols 0..30 are z itself. Symbol 31 is an escape: then `v = z − 30` follows as an Elias-gamma code of binary decisions
of probability ½: `n = ⌊log₂ v⌋` zeros, a one, then the low n bits of v, most significant first.
After a symbol s is coded in context c, its frequency and the total grow by 24; when the total passes 65536,
every frequency f of that context becomes `⌊(f + 1) / 2⌋` and the total is their new sum.

### 7.3 The range coder

A carry-less range coder (Subbotin) on 32-bit unsigned integers, all operations modulo 2³².
State: `low = 0`, `range = 0xFFFFFFFF`; constants `TOP = 2²⁴`, `BOT = 2¹⁶`.

Encode a symbol with cumulative frequency `cum`, frequency `freq` and total `tot`
(a binary decision of probability ½ is `cum = bit, freq = 1, tot = 2`):

```
range = floor(range / tot)
low   = low + cum · range
range = range · freq
normalise:
    loop:
        if (low xor (low + range)) ≥ TOP:
            if range ≥ BOT: break
            range = (−low) and (BOT − 1)
        output low >> 24;  low = low << 8;  range = range << 8
```

At the end the encoder outputs the 4 bytes of low, high byte first.

The decoder reads `code` from the first 4 bytes after the header and mask (big endian). For each symbol:

```
range = floor(range / tot)
f = min(tot − 1, floor((code − low) / range))
find s with cum(s) ≤ f < cum(s) + freq(s)
low = low + cum(s) · range;   range = range · freq(s)
normalise as above, shifting one more byte into code (code = code << 8 | next byte) each time low shifts;
bytes past the end read as 0
```

## 8. Reference implementation

`lib/hpxd.ts` (MIT) encodes and decodes all four versions and builds the predictions; `tests/hpxd.mjs` checks the round trip
and the error bound. `site/viewer/hpxd.js` is the viewer's copy of the decoder, and `site/viewer/sources.js` (`dem()`)
walks the ancestors, as does `lib/reader.ts` (`Bundle.dem()`, `Bundle.elevation()`). `python/equaltiles/hpxd.py` is a decoder in Python
that gives the same heights bit for bit (`python/tests`).
