// Decoder for EqualTiles elevation tiles ("hpxd", versions 1 to 4; format in HPXD.md): the viewer's copy of the decoder
// in lib/hpxd.ts, as plain JavaScript. tests/hpxd.mjs checks that both read the same values.
//
// A tile stores heights as the difference from a prediction. The prediction is an ancestor tile
// (1 level up for versions 1 and 2, `gap` levels up for versions 3 and 4) stretched bilinearly to
// this tile's size and rounded to the height step. Tiles at or above the catalog's rootOrder have
// no prediction. Version 4 codes the residuals with an adaptive range coder (contexts from the
// local gradient); versions 1 to 3 use zigzag varints. Tiles are deflate-raw compressed.
// Header: "HD", version, flags (bit 0: a validity mask follows), tol, width (u16 LE),
// [v2: div | v3/v4: exponent e (i8, step 2^e m), gap], [mask: width²/8 bytes].

function hpxUpsampleQuadrant(parent, i, W, div = 1, extend = false) {
  const out = new Float32Array(W * W);
  if (!parent) return out.fill(NaN);
  const ox = (i & 1) * (W >> 1), oy = (i >> 1) * (W >> 1), M = W - 1;
  const lo = extend ? -1 : 0, hi = extend ? M + 1 : M;
  const X0 = new Int32Array(W), X1 = new Int32Array(W), FX = new Float64Array(W);
  for (let x = 0; x < W; x++) {
    const px = Math.min(hi, Math.max(lo, ox + (x + 0.5) / 2 - 0.5)), x0 = extend ? Math.min(M - 1, Math.max(0, Math.floor(px))) : Math.floor(px);
    X0[x] = x0;
    X1[x] = Math.min(M, x0 + 1);
    FX[x] = px - x0;
  }
  for (let y = 0; y < W; y++) {
    const py = Math.min(hi, Math.max(lo, oy + (y + 0.5) / 2 - 0.5)), y0 = extend ? Math.min(M - 1, Math.max(0, Math.floor(py))) : Math.floor(py), y1 = Math.min(M, y0 + 1), fy = py - y0;
    const r0 = y0 * W, r1 = y1 * W, row = y * W;
    for (let x = 0; x < W; x++) {
      const x0 = X0[x], x1 = X1[x], fx = FX[x];
      const a = parent[r0 + x0], b = parent[r0 + x1], c = parent[r1 + x0], d = parent[r1 + x1];
      let v;
      if (a === a && b === b && c === c && d === d) {
        const t = a + (b - a) * fx, u = c + (d - c) * fx;
        v = t + (u - t) * fy;
      } else if (extend && (fx < 0 || fx > 1 || fy < 0 || fy > 1)) {
        const cx = Math.min(1, Math.max(0, fx)), cy = Math.min(1, Math.max(0, fy));
        let s = 0, w = 0, k;
        k = (1 - cx) * (1 - cy);
        if (a === a) {
          s += a * k;
          w += k;
        }
        k = cx * (1 - cy);
        if (b === b) {
          s += b * k;
          w += k;
        }
        k = (1 - cx) * cy;
        if (c === c) {
          s += c * k;
          w += k;
        }
        k = cx * cy;
        if (d === d) {
          s += d * k;
          w += k;
        }
        v = w > 1e-9 ? s / w : NaN;
      } else {
        let s = 0, w = 0;
        if (a === a) {
          const k = (1 - fx) * (1 - fy);
          s += a * k;
          w += k;
        }
        if (b === b) {
          const k = fx * (1 - fy);
          s += b * k;
          w += k;
        }
        if (c === c) {
          const k = (1 - fx) * fy;
          s += c * k;
          w += k;
        }
        if (d === d) {
          const k = fx * fy;
          s += d * k;
          w += k;
        }
        v = w > 1e-9 ? s / w : NaN;
      }
      out[row + x] = v === v ? div === 1 ? Math.round(v) : Math.round(v * div) / div : NaN;
    }
  }
  return out;
}
function hpxUpsampleSub(parent, sub, gap, W, unit = 1) {
  const out = new Float32Array(W * W);
  if (!parent) return out.fill(NaN);
  const S = 2 ** gap, M = W - 1;
  let ox = 0, oy = 0;
  for (let j = 0; j < gap; j++) {
    const i = sub >> 2 * (gap - 1 - j) & 3, w = W / 2 ** (j + 1);
    ox += (i & 1) * w;
    oy += (i >> 1) * w;
  }
  const X0 = new Int32Array(W), X1 = new Int32Array(W), FX = new Float64Array(W);
  for (let x = 0; x < W; x++) {
    const px = Math.min(M, Math.max(0, ox + (x + 0.5) / S - 0.5)), x0 = Math.floor(px);
    X0[x] = x0;
    X1[x] = Math.min(M, x0 + 1);
    FX[x] = px - x0;
  }
  for (let y = 0; y < W; y++) {
    const py = Math.min(M, Math.max(0, oy + (y + 0.5) / S - 0.5)), y0 = Math.floor(py), y1 = Math.min(M, y0 + 1), fy = py - y0, r0 = y0 * W, r1 = y1 * W;
    for (let x = 0; x < W; x++) {
      const x0 = X0[x], x1 = X1[x], fx = FX[x];
      const a = parent[r0 + x0], b = parent[r0 + x1], c = parent[r1 + x0], d = parent[r1 + x1];
      let v;
      if (a === a && b === b && c === c && d === d) {
        const t = a + (b - a) * fx, u = c + (d - c) * fx;
        v = t + (u - t) * fy;
      } else {
        let s = 0, w = 0;
        if (a === a) {
          const k = (1 - fx) * (1 - fy);
          s += a * k;
          w += k;
        }
        if (b === b) {
          const k = fx * (1 - fy);
          s += b * k;
          w += k;
        }
        if (c === c) {
          const k = (1 - fx) * fy;
          s += c * k;
          w += k;
        }
        if (d === d) {
          const k = fx * fy;
          s += d * k;
          w += k;
        }
        v = w > 1e-9 ? s / w : NaN;
      }
      out[y * W + x] = v === v ? Math.round(v / unit) * unit : NaN;
    }
  }
  return out;
}
const V4K = 12, V4S = 32, V4ESC = V4S - 1, V4INC = 24, V4MAX = 1 << 16;
const V4T = [4, 10, 18, 30, 47, 70, 103, 150, 216, 310];
const RC_TOP = 1 << 24, RC_BOT = 1 << 16;
function decodeV4(bytes, pred) {
  const M = 9, unit = 2 ** (bytes[7] << 24 >> 24), hasMask = (bytes[3] & 1) === 1, step = 2 * bytes[4] + 1, W = bytes[5] | bytes[6] << 8, n = W * W;
  const out = new Float32Array(n).fill(NaN), rr = new Float64Array(n).fill(NaN), H = M + (hasMask ? n >> 3 : 0), L = bytes.length;
  if (H + 4 > L) throw new Error("decodeHpxDemDiff: truncated payload");
  const NT = V4T.length, GL = Math.ceil(step * V4T[NT - 1] / 10) + 1, ctxT = new Uint8Array(GL);
  for (let g = 1; g < GL; g++) {
    let k = 1;
    for (let j = 0; j < NT && 10 * g >= step * V4T[j]; j++) k++;
    ctxT[g] = k;
  }
  const f = new Uint32Array(V4K * V4S).fill(1), tt = new Uint32Array(V4K).fill(V4S);
  let low = 0, range = 4294967295, code = 0, p = H;
  for (let k = 0; k < 4; k++) code = (code << 8 | (p < L ? bytes[p++] : (p++, 0))) >>> 0;
  for (let y = 0; y < W; y++) {
    const row = y * W, inner = !hasMask && y > 1;
    for (let x = 0; x < W; x++) {
      const i = row + x;
      if (hasMask && !(bytes[M + (i >> 3)] & 1 << (i & 7))) continue;
      let A, B, C, D, AA, BB, BD;
      if (inner && x > 1 && x < W - 1) {
        A = rr[i - 1];
        B = rr[i - W];
        C = rr[i - W - 1];
        D = rr[i - W + 1];
        AA = rr[i - 2];
        BB = rr[i - 2 * W];
        BD = rr[i - 2 * W + 1];
      } else {
        const a = x > 0 ? rr[i - 1] : NaN, b = y > 0 ? rr[i - W] : NaN, c = x > 0 && y > 0 ? rr[i - W - 1] : NaN, d = y > 0 && x < W - 1 ? rr[i - W + 1] : NaN;
        const aa = x > 1 ? rr[i - 2] : NaN, bb = y > 1 ? rr[i - 2 * W] : NaN, bd = y > 1 && x < W - 1 ? rr[i - 2 * W + 1] : NaN;
        A = a === a ? a : b === b ? b : 0;
        B = b === b ? b : A;
        C = c === c ? c : A;
        D = d === d ? d : B;
        AA = aa === aa ? aa : A;
        BB = bb === bb ? bb : B;
        BD = bd === bd ? bd : D;
      }
      const dh = Math.abs(A - AA) + Math.abs(B - C) + Math.abs(B - D), dv = Math.abs(A - C) + Math.abs(B - BB) + Math.abs(D - BD);
      let pr;
      if (dv - dh > 80) pr = A;
      else if (dh - dv > 80) pr = B;
      else {
        let q2 = (A + B) / 2 + (D - C) / 4;
        if (dv - dh > 32) q2 = (q2 + A) / 2;
        else if (dv - dh > 8) q2 = (3 * q2 + A) / 4;
        else if (dh - dv > 32) q2 = (q2 + B) / 2;
        else if (dh - dv > 8) q2 = (3 * q2 + B) / 4;
        pr = Math.round(q2);
      }
      const g = Math.abs(D - B) + Math.abs(B - C) + Math.abs(C - A);
      let cx = 0;
      if (g !== 0) cx = g < GL ? ctxT[g] : NT + 1;
      const o = cx * V4S, tot = tt[cx];
      range = Math.floor(range / tot);
      let fv = Math.floor((code - low >>> 0) / range);
      if (fv >= tot) fv = tot - 1;
      let s = 0, cum = 0;
      while (s < V4ESC && cum + f[o + s] <= fv) {
        cum += f[o + s];
        s++;
      }
      low = low + cum * range >>> 0;
      range = range * f[o + s] >>> 0;
      for (; ; ) {
        if ((low ^ low + range >>> 0) >>> 0 >= RC_TOP) {
          if (range >= RC_BOT) break;
          range = -low & RC_BOT - 1;
        }
        code = (code << 8 | (p < L ? bytes[p++] : (p++, 0))) >>> 0;
        low = low << 8 >>> 0;
        range = range << 8 >>> 0;
      }
      f[o + s] += V4INC;
      tt[cx] += V4INC;
      if (tt[cx] > V4MAX) {
        let t = 0;
        for (let k = 0; k < V4S; k++) {
          const v = f[o + k] + 1 >>> 1;
          f[o + k] = v;
          t += v;
        }
        tt[cx] = t;
      }
      let z = s;
      if (s === V4ESC) {
        let nb = 0, v = 1;
        for (let phase = 0; ; ) {
          range >>>= 1;
          const bit = code - low >>> 0 >= range ? 1 : 0;
          if (bit) low = low + range >>> 0;
          for (; ; ) {
            if ((low ^ low + range >>> 0) >>> 0 >= RC_TOP) {
              if (range >= RC_BOT) break;
              range = -low & RC_BOT - 1;
            }
            code = (code << 8 | (p < L ? bytes[p++] : (p++, 0))) >>> 0;
            low = low << 8 >>> 0;
            range = range << 8 >>> 0;
          }
          if (phase === 0) {
            if (bit) {
              phase = 1;
              if (nb === 0) break;
              continue;
            }
            if (++nb > 30) throw new Error("decodeHpxDemDiff: bad escape");
          } else {
            v = v * 2 + bit;
            if (++phase > nb) break;
          }
        }
        z = v - 1 + V4ESC;
      }
      const q = z & 1 ? -(z + 1) / 2 : z / 2, pv = pred ? pred[i] : NaN, bu = pv === pv ? Math.round(pv / unit) : 0;
      rr[i] = pr + q * step;
      out[i] = (bu + rr[i]) * unit;
    }
  }
  if (p > L + 4) throw new Error("decodeHpxDemDiff: truncated payload");
  return out;
}
function decodeHpxDemDiff(bytes, pred) {
  const ver = bytes[2];
  if (bytes[0] !== 72 || bytes[1] !== 68 || ver !== 1 && ver !== 2 && ver !== 3 && ver !== 4) throw new Error("decodeHpxDemDiff: not hpxd version 1 to 4");
  if (ver === 3) return decodeV3(bytes, pred);
  if (ver === 4) return decodeV4(bytes, pred);
  const M = ver === 2 ? 8 : 7, div = ver === 2 ? bytes[7] : 1;
  if (!div) throw new Error("decodeHpxDemDiff: div is 0");
  const hasMask = (bytes[3] & 1) === 1, step = 2 * bytes[4] + 1, W = bytes[5] | bytes[6] << 8, n = W * W;
  const out = new Float32Array(n).fill(NaN);
  let p = M + (hasMask ? n >> 3 : 0);
  for (let i = 0; i < n; i++) {
    if (hasMask && !(bytes[M + (i >> 3)] & 1 << (i & 7))) continue;
    let z = 0, mul = 1, b;
    do {
      b = bytes[p++];
      z += (b & 127) * mul;
      mul *= 128;
    } while (b & 128);
    const q = z & 1 ? -(z + 1) / 2 : z / 2, pr = pred ? pred[i] : NaN;
    out[i] = ((pr === pr ? Math.round(pr * div) : 0) + q * step) / div;
  }
  if (p > bytes.length) throw new Error("decodeHpxDemDiff: truncated payload");
  return out;
}
function decodeV3(bytes, pred) {
  const M = 9, unit = 2 ** (bytes[7] << 24 >> 24), hasMask = (bytes[3] & 1) === 1, step = 2 * bytes[4] + 1, W = bytes[5] | bytes[6] << 8, n = W * W;
  const out = new Float32Array(n).fill(NaN);
  let p = M + (hasMask ? n >> 3 : 0);
  for (let i = 0; i < n; i++) {
    if (hasMask && !(bytes[M + (i >> 3)] & 1 << (i & 7))) continue;
    let z = 0, mul = 1, b;
    do {
      b = bytes[p++];
      z += (b & 127) * mul;
      mul *= 128;
    } while (b & 128);
    const q = z & 1 ? -(z + 1) / 2 : z / 2, pr = pred ? pred[i] : NaN;
    out[i] = ((pr === pr ? Math.round(pr / unit) : 0) + q * step) * unit;
  }
  if (p > bytes.length) throw new Error("decodeHpxDemDiff: truncated payload");
  return out;
}
const hpxDemDiffV3 = (bytes) => bytes[2] === 3 || bytes[2] === 4 ? { unit: 2 ** (bytes[7] << 24 >> 24), gap: bytes[8] } : null;
const hpxDemDiffWidth = (bytes) => bytes[5] | bytes[6] << 8;
const hpxDemDiffDiv = (bytes) => bytes[2] === 2 ? bytes[7] : 1;
export { hpxUpsampleQuadrant, hpxUpsampleSub, decodeHpxDemDiff, hpxDemDiffV3, hpxDemDiffWidth, hpxDemDiffDiv };
