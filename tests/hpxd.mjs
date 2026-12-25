// Checks for lib/hpxd.ts (HPXD.md): every version encodes and decodes to the encoder's own values within the error bound,
// a whole chain (root → predicted tile) works, and the viewer's decoder (site/viewer/hpxd.js) reads exactly the same heights.
import assert from "node:assert/strict";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import * as L from "../lib/hpxd.ts";
import * as V from "../site/viewer/hpxd.js";

const W = 64;
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
function field(sc, holes) {
	const h = new Float64Array(W * W);
	for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
		let v = sc * (Math.sin(x / 7 + sc) * 300 + Math.cos(y / 5) * 200 + 40 * rnd());
		if (x > 40 && y < 20) v += 5000 * rnd();   // cliffs: large residuals, escapes in version 4
		if (x < 10 && y > 50) v = 12;               // flat ground
		h[y * W + x] = Math.round(v * 16) / 16;
	}
	if (holes) for (let i = 0; i < W * W; i++) if ((i * 7919) % 13 === 0 || (i % W < 6 && ((i / W) | 0) < 6)) h[i] = NaN;
	return h;
}
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i] || (v !== v && b[i] !== b[i]));
let n = 0;
for (const ver of [1, 2, 3, 4]) for (const holes of [false, true]) {
	const gap = ver >= 3 ? 2 : 1, e = ver >= 3 ? 2 : 0, unit = ver >= 3 ? 2 ** e : ver === 2 ? 1 / 4 : 1, div = ver === 2 ? 4 : 1, tol = ver === 3 ? 0 : 1, sub = ver >= 3 ? 11 : 2;
	const enc = (h, pred) => ver === 3 ? L.encodeHpxDemDiff3(h, pred, W, e, gap, tol) : ver === 4 ? L.encodeHpxDemDiff4(h, pred, W, e, gap, tol) : L.encodeHpxDemDiff(h, pred, W, tol, div);
	const up = (P, lib) => ver >= 3 ? lib.hpxUpsampleSub(P, sub, gap, W, unit) : lib.hpxUpsampleQuadrant(P, sub, W, div);
	const rootH = field(1, holes), root = enc(rootH, null);
	const pred = up(root.recon, L), childH = field(1.3, holes), child = enc(childH, pred);
	for (const [src, t] of [[rootH, root], [childH, child]]) {
		assert.equal(t.bytes[2], ver, `version byte ${ver}`);
		let worst = 0;
		for (let i = 0; i < W * W; i++) if (src[i] === src[i]) worst = Math.max(worst, Math.abs(Math.round(src[i] / unit) * unit - t.recon[i])); else assert.ok(t.recon[i] !== t.recon[i]);
		assert.ok(worst <= tol * unit + 1e-9, `v${ver}${holes ? " mask" : ""}: error ${worst} ≤ ${tol * unit}`);
	}
	// stored form: raw DEFLATE, starting with "HD" once inflated
	const stored = deflateRawSync(child.bytes), back = new Uint8Array(inflateRawSync(stored));
	assert.ok(back[0] === 72 && back[1] === 68);
	// lib and viewer decode to the encoder's values, with predictions built by each
	assert.ok(same(L.decodeHpxDemDiff(root.bytes, null), root.recon) && same(L.decodeHpxDemDiff(back, pred), child.recon), `lib decodes v${ver}`);
	const vRoot = V.decodeHpxDemDiff(root.bytes, null), vPred = up(vRoot, V);
	assert.ok(same(vPred, pred) && same(V.decodeHpxDemDiff(back, vPred), child.recon), `viewer decodes v${ver}`);
	assert.equal(L.hpxDemDiffWidth(back), W);
	n++;
}
assert.equal(L.encodeHpxDemDiff4(new Float64Array(W * W).fill(NaN), null, W, 0, 2, 1), null, "an all-invalid tile is not stored");
console.log(`hpxd: ok (${n} cases, versions 1–4, with and without masks)`);
