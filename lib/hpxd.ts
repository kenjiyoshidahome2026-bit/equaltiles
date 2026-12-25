// hpxd: EqualTiles elevation tiles stored as the difference from a coarser tile (format: HPXD.md).
// Encoders and decoder for versions 1 to 4. No dependencies. tests/hpxd.mjs checks the round trip and the error bound,
// and that the viewer's decoder (site/viewer/hpxd.js) reads the same values.
// A tile is stored compressed with raw DEFLATE; these functions work on the payload before compression.

/** Prediction for versions 1 and 2 (HPXD.md section 5, gap 1): quadrant i of the decoded parent (W×W, NaN = invalid) stretched ×2, rounded to 1/div m.
 *  extend = true continues the edge slope half a pixel outwards (for display only; encoding always uses false). */
export function hpxUpsampleQuadrant(parent: ArrayLike<number> | null | undefined, i: number, W: number, div = 1, extend = false): Float32Array {
	const out = new Float32Array(W * W);
	if (!parent) return out.fill(NaN);
	const ox = (i & 1) * (W >> 1), oy = (i >> 1) * (W >> 1), M = W - 1;
	const lo = extend ? -1 : 0, hi = extend ? M + 1 : M;
	const X0 = new Int32Array(W), X1 = new Int32Array(W), FX = new Float64Array(W);
	for (let x = 0; x < W; x++) {
		const px = Math.min(hi, Math.max(lo, ox + (x + 0.5) / 2 - 0.5)), x0 = extend ? Math.min(M - 1, Math.max(0, Math.floor(px))) : Math.floor(px);
		X0[x] = x0; X1[x] = Math.min(M, x0 + 1); FX[x] = px - x0;
	}
	for (let y = 0; y < W; y++) {
		const py = Math.min(hi, Math.max(lo, oy + (y + 0.5) / 2 - 0.5)), y0 = extend ? Math.min(M - 1, Math.max(0, Math.floor(py))) : Math.floor(py), y1 = Math.min(M, y0 + 1), fy = py - y0;
		const r0 = y0 * W, r1 = y1 * W, row = y * W;
		for (let x = 0; x < W; x++) {
			const x0 = X0[x], x1 = X1[x], fx = FX[x];
			const a = parent[r0 + x0], b = parent[r0 + x1], c = parent[r1 + x0], d = parent[r1 + x1];
			let v: number;
			if (a === a && b === b && c === c && d === d) { const t = a + (b - a) * fx, u = c + (d - c) * fx; v = t + (u - t) * fy; }
			else if (extend && (fx < 0 || fx > 1 || fy < 0 || fy > 1)) {
				const cx = Math.min(1, Math.max(0, fx)), cy = Math.min(1, Math.max(0, fy));
				let s = 0, w = 0, k: number;
				k = (1 - cx) * (1 - cy); if (a === a) { s += a * k; w += k; }
				k = cx * (1 - cy); if (b === b) { s += b * k; w += k; }
				k = (1 - cx) * cy; if (c === c) { s += c * k; w += k; }
				k = cx * cy; if (d === d) { s += d * k; w += k; }
				v = w > 1e-9 ? s / w : NaN;
			}
			else {
				let s = 0, w = 0;
				if (a === a) { const k = (1 - fx) * (1 - fy); s += a * k; w += k; }
				if (b === b) { const k = fx * (1 - fy); s += b * k; w += k; }
				if (c === c) { const k = (1 - fx) * fy; s += c * k; w += k; }
				if (d === d) { const k = fx * fy; s += d * k; w += k; }
				v = w > 1e-9 ? s / w : NaN;
			}
			out[row + x] = v === v ? (div === 1 ? Math.round(v) : Math.round(v * div) / div) : NaN;
		}
	}
	return out;
}

/** Prediction for versions 3 and 4 (HPXD.md section 5): sub-square sub of the ancestor gap orders up, stretched ×2^gap, rounded to a multiple of unit m. */
export function hpxUpsampleSub(parent: ArrayLike<number> | null | undefined, sub: number, gap: number, W: number, unit = 1): Float32Array {
	const out = new Float32Array(W * W);
	if (!parent) return out.fill(NaN);
	const S = 2 ** gap, M = W - 1; let ox = 0, oy = 0;
	for (let j = 0; j < gap; j++) { const i = (sub >> (2 * (gap - 1 - j))) & 3, w = W / 2 ** (j + 1); ox += (i & 1) * w; oy += (i >> 1) * w; }
	const X0 = new Int32Array(W), X1 = new Int32Array(W), FX = new Float64Array(W);
	for (let x = 0; x < W; x++) { const px = Math.min(M, Math.max(0, ox + (x + 0.5) / S - 0.5)), x0 = Math.floor(px); X0[x] = x0; X1[x] = Math.min(M, x0 + 1); FX[x] = px - x0; }
	for (let y = 0; y < W; y++) {
		const py = Math.min(M, Math.max(0, oy + (y + 0.5) / S - 0.5)), y0 = Math.floor(py), y1 = Math.min(M, y0 + 1), fy = py - y0, r0 = y0 * W, r1 = y1 * W;
		for (let x = 0; x < W; x++) {
			const x0 = X0[x], x1 = X1[x], fx = FX[x];
			const a = parent[r0 + x0], b = parent[r0 + x1], c = parent[r1 + x0], d = parent[r1 + x1];
			let v: number;
			if (a === a && b === b && c === c && d === d) { const t = a + (b - a) * fx, u = c + (d - c) * fx; v = t + (u - t) * fy; }
			else {
				let s = 0, w = 0;
				if (a === a) { const k = (1 - fx) * (1 - fy); s += a * k; w += k; }
				if (b === b) { const k = fx * (1 - fy); s += b * k; w += k; }
				if (c === c) { const k = (1 - fx) * fy; s += c * k; w += k; }
				if (d === d) { const k = fx * fy; s += d * k; w += k; }
				v = w > 1e-9 ? s / w : NaN;
			}
			out[y * W + x] = v === v ? Math.round(v / unit) * unit : NaN;
		}
	}
	return out;
}

/** Encode one tile as version 3: height step 2^e m (−4..6), predicted from the ancestor gap orders up (pred from hpxUpsampleSub, or null), error tol steps.
 *  Returns the payload (before DEFLATE) and the decoded heights (to predict the children), or null if every pixel is invalid. */
export function encodeHpxDemDiff3(h: ArrayLike<number>, pred: ArrayLike<number> | null, W: number, e: number, gap: number, tol = 0): { bytes: Uint8Array; recon: Float32Array } | null {
	if (!(Number.isInteger(e) && e >= -4 && e <= 6 && Number.isInteger(gap) && gap >= 1 && gap <= 4 && Number.isInteger(tol) && tol >= 0 && tol <= 255)) throw new Error("encodeHpxDemDiff3: bad e / gap / tol");
	const n = W * W, unit = 2 ** e, step = 2 * tol + 1, recon = new Float32Array(n).fill(NaN);
	let valid = 0;
	for (let i = 0; i < n; i++) if (h[i] === h[i]) valid++;
	if (!valid) return null;
	const M = 9, hasMask = valid < n, H = M + (hasMask ? n >> 3 : 0), buf = new Uint8Array(H + valid * 5);
	buf[0] = 72; buf[1] = 68; buf[2] = 3; buf[3] = hasMask ? 1 : 0; buf[4] = tol; buf[5] = W & 255; buf[6] = W >>> 8; buf[7] = e & 255; buf[8] = gap;
	let p = H;
	for (let i = 0; i < n; i++) {
		const v = h[i]; if (v !== v) continue;
		if (hasMask) buf[M + (i >> 3)] |= 1 << (i & 7);
		const pr = pred ? pred[i] : NaN, bu = pr === pr ? Math.round(pr / unit) : 0;
		const q = Math.round((Math.round(v / unit) - bu) / step);
		recon[i] = (bu + q * step) * unit;
		let z = q >= 0 ? q * 2 : -q * 2 - 1;
		while (z >= 128) { buf[p++] = (z & 127) | 128; z = Math.floor(z / 128); }
		buf[p++] = z;
	}
	return { bytes: buf.subarray(0, p), recon };
}

// Version 4 model: 12 contexts × 32 symbols (31 = escape), increment 24, rescale above 65536; context thresholds
const V4K = 12, V4S = 32, V4ESC = V4S - 1, V4INC = 24, V4MAX = 1 << 16;
const V4T = [4, 10, 18, 30, 47, 70, 103, 150, 216, 310];
function v4ctx(g: number, step: number): number { if (g === 0) return 0; let k = 1; const g10 = 10 * g; for (let j = 0; j < V4T.length && g10 >= step * V4T[j]; j++) k++; return k; }
function v4gap(A: number, B: number, C: number, D: number, AA: number, BB: number, BD: number): number {
	const dh = Math.abs(A - AA) + Math.abs(B - C) + Math.abs(B - D), dv = Math.abs(A - C) + Math.abs(B - BB) + Math.abs(D - BD);
	if (dv - dh > 80) return A;
	if (dh - dv > 80) return B;
	let p = (A + B) / 2 + (D - C) / 4;
	if (dv - dh > 32) p = (p + A) / 2; else if (dv - dh > 8) p = (3 * p + A) / 4; else if (dh - dv > 32) p = (p + B) / 2; else if (dh - dv > 8) p = (3 * p + B) / 4;
	return Math.round(p);
}
class V4Model { f = new Uint32Array(V4K * V4S).fill(1); t = new Uint32Array(V4K).fill(V4S);
	bump(c: number, s: number): void { const o = c * V4S; this.f[o + s] += V4INC; this.t[c] += V4INC; if (this.t[c] > V4MAX) { let t = 0; for (let i = 0; i < V4S; i++) { const v = (this.f[o + i] + 1) >>> 1; this.f[o + i] = v; t += v; } this.t[c] = t; } } }
const RC_TOP = 1 << 24, RC_BOT = 1 << 16;
// Carry-less range coder (Subbotin), 32-bit
class RcEnc { low = 0; range = 0xffffffff; out: number[] = [];
	enc(cum: number, freq: number, tot: number): void { this.range = Math.floor(this.range / tot); this.low = (this.low + cum * this.range) >>> 0; this.range = (this.range * freq) >>> 0; this.norm(); }
	norm(): void { for (;;) { if (((this.low ^ ((this.low + this.range) >>> 0)) >>> 0) >= RC_TOP) { if (this.range >= RC_BOT) break; this.range = (-this.low) & (RC_BOT - 1); } this.out.push(this.low >>> 24); this.low = (this.low << 8) >>> 0; this.range = (this.range << 8) >>> 0; } }
	finish(): void { for (let i = 0; i < 4; i++) { this.out.push(this.low >>> 24); this.low = (this.low << 8) >>> 0; } } }
function v4encSym(rc: RcEnc, m: V4Model, c: number, z: number): void {
	const s = z < V4ESC ? z : V4ESC, o = c * V4S; let cum = 0; for (let i = 0; i < s; i++) cum += m.f[o + i];
	rc.enc(cum, m.f[o + s], m.t[c]); m.bump(c, s);
	if (s === V4ESC) { const v = z - V4ESC + 1; let nb = 0; while ((v >>> (nb + 1)) > 0) nb++; for (let i = 0; i < nb; i++) rc.enc(0, 1, 2); rc.enc(1, 1, 2); for (let i = nb - 1; i >= 0; i--) rc.enc((v >>> i) & 1, 1, 2); }
}
function v4at(rr: Float64Array, x: number, y: number, W: number): [number, number] {
	const i = y * W + x, nan = NaN;
	const a = x > 0 ? rr[i - 1] : nan, b = y > 0 ? rr[i - W] : nan, c = x > 0 && y > 0 ? rr[i - W - 1] : nan, d = y > 0 && x < W - 1 ? rr[i - W + 1] : nan;
	const aa = x > 1 ? rr[i - 2] : nan, bb = y > 1 ? rr[i - 2 * W] : nan, bd = y > 1 && x < W - 1 ? rr[i - 2 * W + 1] : nan;
	const A = a === a ? a : b === b ? b : 0, B = b === b ? b : A, C = c === c ? c : A, D = d === d ? d : B, AA = aa === aa ? aa : A, BB = bb === bb ? bb : B, BD = bd === bd ? bd : D;
	return [v4gap(A, B, C, D, AA, BB, BD), Math.abs(D - B) + Math.abs(B - C) + Math.abs(C - A)];
}

/** Encode one tile as version 4 (HPXD.md section 7): arguments as encodeHpxDemDiff3. */
export function encodeHpxDemDiff4(h: ArrayLike<number>, pred: ArrayLike<number> | null, W: number, e: number, gap: number, tol = 1): { bytes: Uint8Array; recon: Float32Array } | null {
	if (!(Number.isInteger(e) && e >= -4 && e <= 6 && Number.isInteger(gap) && gap >= 1 && gap <= 4 && Number.isInteger(tol) && tol >= 0 && tol <= 255)) throw new Error("encodeHpxDemDiff4: bad e / gap / tol");
	const n = W * W, unit = 2 ** e, step = 2 * tol + 1, recon = new Float32Array(n).fill(NaN), rr = new Float64Array(n).fill(NaN);
	let valid = 0;
	for (let i = 0; i < n; i++) if (h[i] === h[i]) valid++;
	if (!valid) return null;
	const M = 9, hasMask = valid < n, head = new Uint8Array(M + (hasMask ? n >> 3 : 0));
	head[0] = 72; head[1] = 68; head[2] = 4; head[3] = hasMask ? 1 : 0; head[4] = tol; head[5] = W & 255; head[6] = W >>> 8; head[7] = e & 255; head[8] = gap;
	const rc = new RcEnc(), m = new V4Model();
	for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
		const i = y * W + x, v = h[i]; if (v !== v) continue;
		if (hasMask) head[M + (i >> 3)] |= 1 << (i & 7);
		const pr = pred ? pred[i] : NaN, bu = pr === pr ? Math.round(pr / unit) : 0, r = Math.round(v / unit) - bu;
		const [p, g] = v4at(rr, x, y, W), q = Math.round((r - p) / step);
		v4encSym(rc, m, v4ctx(g, step), q >= 0 ? q * 2 : -q * 2 - 1);
		rr[i] = p + q * step; recon[i] = (bu + rr[i]) * unit;
	}
	rc.finish();
	const bytes = new Uint8Array(head.length + rc.out.length); bytes.set(head); bytes.set(rc.out, head.length);
	return { bytes, recon };
}

// Version 4 decoder: the encoder's integer arithmetic written out in one loop (bit-identical to v4at / v4gap / v4ctx)
function decodeV4(bytes: Uint8Array, pred: ArrayLike<number> | null): Float32Array {
	const M = 9, unit = 2 ** ((bytes[7] << 24) >> 24), hasMask = (bytes[3] & 1) === 1, step = 2 * bytes[4] + 1, W = bytes[5] | (bytes[6] << 8), n = W * W;
	const out = new Float32Array(n).fill(NaN), rr = new Float64Array(n).fill(NaN), H = M + (hasMask ? n >> 3 : 0), L = bytes.length;
	if (H + 4 > L) throw new Error("decodeHpxDemDiff: truncated payload");
	const NT = V4T.length, GL = Math.ceil(step * V4T[NT - 1] / 10) + 1, ctxT = new Uint8Array(GL);
	for (let g = 1; g < GL; g++) { let k = 1; for (let j = 0; j < NT && 10 * g >= step * V4T[j]; j++) k++; ctxT[g] = k; }
	const f = new Uint32Array(V4K * V4S).fill(1), tt = new Uint32Array(V4K).fill(V4S);
	let low = 0, range = 0xffffffff, code = 0, p = H;
	for (let k = 0; k < 4; k++) code = ((code << 8) | (p < L ? bytes[p++] : (p++, 0))) >>> 0;
	for (let y = 0; y < W; y++) {
		const row = y * W, inner = !hasMask && y > 1;
		for (let x = 0; x < W; x++) {
			const i = row + x;
			if (hasMask && !(bytes[M + (i >> 3)] & (1 << (i & 7)))) continue;
			let A: number, B: number, C: number, D: number, AA: number, BB: number, BD: number;
			if (inner && x > 1 && x < W - 1) { A = rr[i - 1]; B = rr[i - W]; C = rr[i - W - 1]; D = rr[i - W + 1]; AA = rr[i - 2]; BB = rr[i - 2 * W]; BD = rr[i - 2 * W + 1]; }
			else {
				const a = x > 0 ? rr[i - 1] : NaN, b = y > 0 ? rr[i - W] : NaN, c = x > 0 && y > 0 ? rr[i - W - 1] : NaN, d = y > 0 && x < W - 1 ? rr[i - W + 1] : NaN;
				const aa = x > 1 ? rr[i - 2] : NaN, bb = y > 1 ? rr[i - 2 * W] : NaN, bd = y > 1 && x < W - 1 ? rr[i - 2 * W + 1] : NaN;
				A = a === a ? a : b === b ? b : 0; B = b === b ? b : A; C = c === c ? c : A; D = d === d ? d : B; AA = aa === aa ? aa : A; BB = bb === bb ? bb : B; BD = bd === bd ? bd : D;
			}
			const dh = Math.abs(A - AA) + Math.abs(B - C) + Math.abs(B - D), dv = Math.abs(A - C) + Math.abs(B - BB) + Math.abs(D - BD);
			let pr: number;
			if (dv - dh > 80) pr = A;
			else if (dh - dv > 80) pr = B;
			else {
				let q = (A + B) / 2 + (D - C) / 4;
				if (dv - dh > 32) q = (q + A) / 2; else if (dv - dh > 8) q = (3 * q + A) / 4; else if (dh - dv > 32) q = (q + B) / 2; else if (dh - dv > 8) q = (3 * q + B) / 4;
				pr = Math.round(q);
			}
			const g = Math.abs(D - B) + Math.abs(B - C) + Math.abs(C - A);
			let cx = 0;
			if (g !== 0) cx = g < GL ? ctxT[g] : NT + 1;
			const o = cx * V4S, tot = tt[cx];
			range = Math.floor(range / tot);
			let fv = Math.floor(((code - low) >>> 0) / range); if (fv >= tot) fv = tot - 1;
			let s = 0, cum = 0;
			while (s < V4ESC && cum + f[o + s] <= fv) { cum += f[o + s]; s++; }
			low = (low + cum * range) >>> 0; range = (range * f[o + s]) >>> 0;
			for (;;) { if (((low ^ ((low + range) >>> 0)) >>> 0) >= RC_TOP) { if (range >= RC_BOT) break; range = (-low) & (RC_BOT - 1); } code = ((code << 8) | (p < L ? bytes[p++] : (p++, 0))) >>> 0; low = (low << 8) >>> 0; range = (range << 8) >>> 0; }
			f[o + s] += V4INC; tt[cx] += V4INC;
			if (tt[cx] > V4MAX) { let t = 0; for (let k = 0; k < V4S; k++) { const v = (f[o + k] + 1) >>> 1; f[o + k] = v; t += v; } tt[cx] = t; }
			let z = s;
			if (s === V4ESC) {
				let nb = 0, v = 1;
				for (let phase = 0; ; ) {
					range >>>= 1;
					const bit = ((code - low) >>> 0) >= range ? 1 : 0;
					if (bit) low = (low + range) >>> 0;
					for (;;) { if (((low ^ ((low + range) >>> 0)) >>> 0) >= RC_TOP) { if (range >= RC_BOT) break; range = (-low) & (RC_BOT - 1); } code = ((code << 8) | (p < L ? bytes[p++] : (p++, 0))) >>> 0; low = (low << 8) >>> 0; range = (range << 8) >>> 0; }
					if (phase === 0) { if (bit) { phase = 1; if (nb === 0) break; continue; } if (++nb > 30) throw new Error("decodeHpxDemDiff: bad escape"); }
					else { v = v * 2 + bit; if (++phase > nb) break; }
				}
				z = v - 1 + V4ESC;
			}
			const q = z & 1 ? -(z + 1) / 2 : z / 2, pv = pred ? pred[i] : NaN, bu = pv === pv ? Math.round(pv / unit) : 0;
			rr[i] = pr + q * step; out[i] = (bu + rr[i]) * unit;
		}
	}
	if (p > L + 4) throw new Error("decodeHpxDemDiff: truncated payload");
	return out;
}

/** Encode one tile as version 1 (div = 1) or 2: heights h (m, NaN = invalid), prediction pred (hpxUpsampleQuadrant with the same div, or null), error tol (1/div m). */
export function encodeHpxDemDiff(h: ArrayLike<number>, pred: ArrayLike<number> | null, W: number, tol = 1, div = 1): { bytes: Uint8Array; recon: Float32Array } | null {
	if (!(tol >= 0 && tol <= 255 && Number.isInteger(tol))) throw new Error("encodeHpxDemDiff: tol must be an integer 0..255");
	if (!(div >= 1 && div <= 255 && Number.isInteger(div))) throw new Error("encodeHpxDemDiff: div must be an integer 1..255");
	const n = W * W, step = 2 * tol + 1, recon = new Float32Array(n).fill(NaN);
	let valid = 0;
	for (let i = 0; i < n; i++) if (h[i] === h[i]) valid++;
	if (!valid) return null;
	const v2 = div !== 1, M = v2 ? 8 : 7, hasMask = valid < n, H = M + (hasMask ? n >> 3 : 0), buf = new Uint8Array(H + valid * 5);
	buf[0] = 72; buf[1] = 68; buf[2] = v2 ? 2 : 1; buf[3] = hasMask ? 1 : 0; buf[4] = tol; buf[5] = W & 255; buf[6] = W >>> 8;
	if (v2) buf[7] = div;
	let p = H;
	for (let i = 0; i < n; i++) {
		const v = h[i]; if (v !== v) continue;
		if (hasMask) buf[M + (i >> 3)] |= 1 << (i & 7);
		const pr = pred ? pred[i] : NaN, bu = pr === pr ? Math.round(pr * div) : 0;
		const q = Math.round((Math.round(v * div) - bu) / step);
		recon[i] = (bu + q * step) / div;
		let z = q >= 0 ? q * 2 : -q * 2 - 1;
		while (z >= 128) { buf[p++] = (z & 127) | 128; z = Math.floor(z / 128); }
		buf[p++] = z;
	}
	return { bytes: buf.subarray(0, p), recon };
}

/** Decode one payload (after inflating) of any version to heights (m, NaN = invalid); pred is the same prediction the encoder used. */
export function decodeHpxDemDiff(bytes: Uint8Array, pred: ArrayLike<number> | null): Float32Array {
	const ver = bytes[2];
	if (bytes[0] !== 72 || bytes[1] !== 68 || (ver !== 1 && ver !== 2 && ver !== 3 && ver !== 4)) throw new Error("decodeHpxDemDiff: not hpxd version 1 to 4");
	if (ver === 3) return decodeV3(bytes, pred);
	if (ver === 4) return decodeV4(bytes, pred);
	const M = ver === 2 ? 8 : 7, div = ver === 2 ? bytes[7] : 1;
	if (!div) throw new Error("decodeHpxDemDiff: div is 0");
	const hasMask = (bytes[3] & 1) === 1, step = 2 * bytes[4] + 1, W = bytes[5] | (bytes[6] << 8), n = W * W;
	const out = new Float32Array(n).fill(NaN);
	let p = M + (hasMask ? n >> 3 : 0);
	for (let i = 0; i < n; i++) {
		if (hasMask && !(bytes[M + (i >> 3)] & (1 << (i & 7)))) continue;
		let z = 0, mul = 1, b: number;
		do { b = bytes[p++]; z += (b & 127) * mul; mul *= 128; } while (b & 128);
		const q = z & 1 ? -(z + 1) / 2 : z / 2, pr = pred ? pred[i] : NaN;
		out[i] = ((pr === pr ? Math.round(pr * div) : 0) + q * step) / div;
	}
	if (p > bytes.length) throw new Error("decodeHpxDemDiff: truncated payload");
	return out;
}

function decodeV3(bytes: Uint8Array, pred: ArrayLike<number> | null): Float32Array {
	const M = 9, unit = 2 ** ((bytes[7] << 24) >> 24), hasMask = (bytes[3] & 1) === 1, step = 2 * bytes[4] + 1, W = bytes[5] | (bytes[6] << 8), n = W * W;
	const out = new Float32Array(n).fill(NaN);
	let p = M + (hasMask ? n >> 3 : 0);
	for (let i = 0; i < n; i++) {
		if (hasMask && !(bytes[M + (i >> 3)] & (1 << (i & 7)))) continue;
		let z = 0, mul = 1, b: number;
		do { b = bytes[p++]; z += (b & 127) * mul; mul *= 128; } while (b & 128);
		const q = z & 1 ? -(z + 1) / 2 : z / 2, pr = pred ? pred[i] : NaN;
		out[i] = ((pr === pr ? Math.round(pr / unit) : 0) + q * step) * unit;
	}
	if (p > bytes.length) throw new Error("decodeHpxDemDiff: truncated payload");
	return out;
}
/** Versions 3 and 4: the height step (m) and the ancestor distance; versions 1 and 2: null */
export const hpxDemDiffV3 = (bytes: Uint8Array): { unit: number; gap: number } | null => bytes[2] === 3 || bytes[2] === 4 ? { unit: 2 ** ((bytes[7] << 24) >> 24), gap: bytes[8] } : null;
/** The tile width W from the header */
export const hpxDemDiffWidth = (bytes: Uint8Array): number => bytes[5] | (bytes[6] << 8);
/** Version 2: div (height step 1/div m); otherwise 1 */
export const hpxDemDiffDiv = (bytes: Uint8Array): number => (bytes[2] === 2 ? bytes[7] : 1);
