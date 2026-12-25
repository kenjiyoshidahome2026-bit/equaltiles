// Makes tests/fixtures/dem/: a tiny hpxd elevation bundle (index.json + one PMTiles archive) and expected.json,
// used by tests/reader.mjs (JavaScript) and python/tests (Python) to check the readers against the same answers.
// Orders 0, 1 (not predicted), 3 (version 3, predicted from 1) and 5 (version 4, predicted from 3), around Mount Fuji.
// One order-5 tile is left out, so a point there must come from order 3. Run: node tools/make-reader-fixture.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { lonLatToNest, cellOf, hpxPixelLonLat, lonLatToXYF } from "../lib/healpix.ts";
import { encodeHpxDemDiff4, encodeHpxDemDiff3, hpxUpsampleSub } from "../lib/hpxd.ts";

const W = 16, OUT = new URL("../tests/fixtures/dem/", import.meta.url);
const height = (lon, lat) => {
	const d2 = (lon - 138.7274) ** 2 + (lat - 35.3606) ** 2;
	if (lat < 35.0 && lon > 139.2) return NaN;   // "sea": no data
	return 400 * Math.sin(lon * 0.7) + 300 * Math.cos(lat * 1.3) + 3000 * Math.exp(-d2 / 0.02);
};
const fuji = lonLatToNest(138.7274, 35.3606, 5), face = Math.floor(fuji / 4 ** 5);
const field = (order, npix) => {
	const c = cellOf(order, npix), h = new Float64Array(W * W);
	for (let r = 0; r < W; r++) for (let col = 0; col < W; col++) { const [lon, lat] = hpxPixelLonLat(order, c, W, col, r); h[r * W + col] = height(lon, lat); }
	return h;
};
const tiles = new Map(), recon = new Map(), key = (k, n) => k + "/" + n;
function put(order, npix, enc) { if (!enc) return; tiles.set(key(order, npix), { order, npix, bytes: deflateRawSync(enc.bytes) }); recon.set(key(order, npix), enc.recon); }
// orders 0 and 1: heights themselves (version 4 with no prediction)
put(0, face, encodeHpxDemDiff4(field(0, face), null, W, 0, 2, 0));
for (let i = 0; i < 4; i++) put(1, face * 4 + i, encodeHpxDemDiff4(field(1, face * 4 + i), null, W, 0, 2, 0));
// order 3: the tile over Fuji, version 3 (step 2 m, tol 0)
const t3 = Math.floor(fuji / 16), a1 = Math.floor(t3 / 16);
put(3, t3, encodeHpxDemDiff3(field(3, t3), hpxUpsampleSub(recon.get(key(1, a1)), t3 % 16, 2, W, 2), W, 1, 2, 0));
// order 5: its 16 children two orders down, version 4 (step 1 m, tol 1), all but one
const skip = t3 * 16 + 15;
for (let s = 0; s < 16; s++) {
	const n5 = t3 * 16 + s;
	if (n5 === skip) continue;
	put(5, n5, encodeHpxDemDiff4(field(5, n5), hpxUpsampleSub(recon.get(key(3, t3)), s, 2, W, 1), W, 0, 2, 1));
}

// ---- PMTiles v3 writer (one root directory, no compression)
function zxyToTileId(z, x, y) {
	let acc = (4 ** z - 1) / 3, a = x, b = y;
	for (let s = 2 ** (z - 1); s >= 1; s /= 2) {
		const rx = a & s ? 1 : 0, ry = b & s ? 1 : 0;
		acc += ((3 * rx) ^ ry) * s * s;
		if (ry === 0) { if (rx === 1) { a = 2 * s - 1 - a; b = 2 * s - 1 - b; } const t = a; a = b; b = t; }
		a &= s - 1; b &= s - 1;
	}
	return acc;
}
const varint = (out, v) => { while (v >= 128) { out.push((v % 128) | 128); v = Math.floor(v / 128); } out.push(v); };
const list = [...tiles.values()].map((t) => { const c = cellOf(t.order, t.npix); return { ...t, id: zxyToTileId(t.order, c.ix, c.iy) }; }).sort((p, q) => p.id - q.id);
let off = 0; for (const t of list) { t.offset = off; off += t.bytes.length; }
const dir = []; varint(dir, list.length);
let last = 0; for (const t of list) { varint(dir, t.id - last); last = t.id; }
for (const t of list) varint(dir, 1);
for (const t of list) varint(dir, t.bytes.length);
list.forEach((t, i) => varint(dir, i > 0 && t.offset === list[i - 1].offset + list[i - 1].bytes.length ? 0 : t.offset + 1));
const meta = new TextEncoder().encode(JSON.stringify({ healpix: { scheme: "healpix-face", face, z: "Norder", x: "ix", y: "iy", tileY: "up" } }));
const H = 127, rootOff = H, metaOff = rootOff + dir.length, dataOff = metaOff + meta.length;
const head = new Uint8Array(H), dv = new DataView(head.buffer);
head.set([0x50, 0x4d, 0x54, 0x69, 0x6c, 0x65, 0x73, 3]);
const u64 = (o, v) => { dv.setUint32(o, v % 2 ** 32, true); dv.setUint32(o + 4, Math.floor(v / 2 ** 32), true); };
u64(8, rootOff); u64(16, dir.length); u64(24, metaOff); u64(32, meta.length); u64(40, 0); u64(48, 0); u64(56, dataOff); u64(64, off);
u64(72, list.length); u64(80, list.length); u64(88, list.length);
head[96] = 1; head[97] = 1; head[98] = 1; head[99] = 0; head[100] = 0; head[101] = 5;
mkdirSync(OUT, { recursive: true });
writeFileSync(new URL(`face${face}.pmtiles`, OUT), Buffer.concat([head, Uint8Array.from(dir), meta, ...list.map((t) => t.bytes)]));
writeFileSync(new URL("index.json", OUT), JSON.stringify({
	made: "2026-12-25T00:00:00.000Z", lat: "authalic", ellipsoid: "WGS84", kind: "raster-dem", format: "hpxd", encoding: "hpxd-v4",
	width: W, minOrder: 0, maxOrder: 5, rootOrder: 1, orderStep: 2, source: "test fixture (made-up heights)", attribution: "none",
	faces: [{ face, file: `face${face}.pmtiles`, tiles: list.length, bytes: off }], tiles: list.length, bytes: off,
}, null, 1) + "\n");

// ---- expected answers: the decoded pixel that holds each point, at the finest order the bundle has there
const probes = [[138.7274, 35.3606, 5], [138.7274, 35.3606, 3], [138.7274, 35.3606, 1], [138.7274, 35.3606, 4]];
const c3 = cellOf(3, t3);
for (const [fx, fy] of [[0.1, 0.1], [0.5, 0.3], [0.9, 0.9], [0.62, 0.77], [0.3, 0.95]]) { const [lon, lat] = hpxPixelLonLat(3, c3, 1, fx - 0.5, fy - 0.5); probes.push([lon, lat, 5]); }
const expected = probes.map(([lon, lat, want]) => {
	for (const k of [5, 3, 1, 0].filter((k) => k <= want)) {
		const n = lonLatToNest(lon, lat, k), r = recon.get(key(k, n));
		if (!r) continue;
		const f = lonLatToXYF(lon, lat), c = cellOf(k, n), m = 2 ** k;
		const col = Math.min(W - 1, Math.floor((f.x * m - c.ix) * W)), row = Math.min(W - 1, Math.floor((f.y * m - c.iy) * W)), v = r[row * W + col];
		return { lon, lat, order: want, from: k, npix: n, pixel: v === v ? v : null };
	}
	return { lon, lat, order: want, from: null, pixel: null };
});
writeFileSync(new URL("expected.json", OUT), JSON.stringify({ face, skipped: skip, probes: expected }, null, 1) + "\n");
console.log(`face ${face}, ${list.length} tiles, ${off} bytes; ${expected.filter((e) => e.from === 3 && e.order === 5).length} probes fall back to order 3`);

// ---- cross-checks for other implementations (python/tests): hpxd payloads with the JavaScript decoder's answers, and index numbers
import * as HX from "../lib/hpxd.ts";
import { setHpxEllipsoid, nestToLonLat } from "../lib/healpix.ts";
{
	const W2 = 32; let seed = 11; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
	const f = (sc, holes) => { const h = new Float64Array(W2 * W2); for (let y = 0; y < W2; y++) for (let x = 0; x < W2; x++) { let v = sc * (Math.sin(x / 5 + sc) * 300 + Math.cos(y / 4) * 200 + 40 * rnd()); if (x > 20 && y < 10) v += 6000 * rnd(); if (x < 6 && y > 25) v = 12; h[y * W2 + x] = holes && (x * 7 + y * 3) % 11 === 0 ? NaN : Math.round(v * 16) / 16; } return h; };
	const b64 = (u) => Buffer.from(u).toString("base64"), arr = (a) => Array.from(a, (v) => (v === v ? v : null));
	const cases = [];
	for (const ver of [1, 2, 3, 4]) for (const holes of [false, true]) {
		const gap = ver >= 3 ? 2 : 1, e = ver >= 3 ? 1 : 0, unit = 2 ** e, div = ver === 2 ? 3 : 1, tol = ver === 3 ? 0 : 1, sub = ver >= 3 ? 9 : 3;
		const enc = (h, p) => ver === 3 ? HX.encodeHpxDemDiff3(h, p, W2, e, gap, tol) : ver === 4 ? HX.encodeHpxDemDiff4(h, p, W2, e, gap, tol) : HX.encodeHpxDemDiff(h, p, W2, tol, div);
		const root = enc(f(1, holes), null), rootDec = HX.decodeHpxDemDiff(root.bytes, null);
		const pred = ver >= 3 ? HX.hpxUpsampleSub(rootDec, sub, gap, W2, unit) : HX.hpxUpsampleQuadrant(rootDec, sub, W2, div);
		const child = enc(f(1.4, holes), pred);
		cases.push({ version: ver, mask: holes, W: W2, sub, gap, unit, div, root: b64(root.bytes), child: b64(child.bytes), rootHeights: arr(rootDec), pred: arr(pred), childHeights: arr(HX.decodeHpxDemDiff(child.bytes, pred)) });
	}
	const pts = [[139.767, 35.681], [0, 0], [-73.98, 40.75], [12.5, 89.9], [-60, -75], [179.9, -10], [45, 41.8], [-135, -41.8], [90, 66.6]];
	const index = [];
	for (const ell of ["WGS84", "GRS80", "MOON", "MARS"]) {
		setHpxEllipsoid(ell);
		for (const [lon, lat] of pts) for (const k of [0, 3, 9, 15, 24]) { const n = lonLatToNest(lon, lat, k), c = nestToLonLat(k, n); index.push({ ell, lon, lat, order: k, npix: n, centre: [c[0], c[1]] }); }
	}
	setHpxEllipsoid("WGS84");
	writeFileSync(new URL("../tests/fixtures/crosscheck.json", import.meta.url), JSON.stringify({ hpxd: cases, index }) + "\n");
}
