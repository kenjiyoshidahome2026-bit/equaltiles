// Checks for lib/reader.ts and lib/cli.ts against tests/fixtures/dem (made by tools/make-reader-fixture.mjs):
// over HTTP with range requests, from a server that ignores Range, and from a folder on disk.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync, statSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { openBundle, zxyToTileId, Bundle } from "../lib/reader.ts";
import { lonLatToNest, xyfToLonLat } from "../lib/healpix.ts";

const DIR = fileURLToPath(new URL("fixtures/dem/", import.meta.url));
const want = JSON.parse(readFileSync(DIR + "expected.json", "utf8"));

let requests = 0;
const server = (ranges) => createServer((req, res) => {
	requests++;
	const path = DIR + decodeURIComponent(new URL(req.url, "http://x").pathname.split("/").pop());
	let size; try { size = statSync(path).size; } catch { res.writeHead(404).end(); return; }
	const body = readFileSync(path), m = ranges && /bytes=(\d+)-(\d+)/.exec(req.headers.range ?? "");
	if (m) { const a = +m[1], b = Math.min(size - 1, +m[2]); res.writeHead(206, { "content-range": `bytes ${a}-${b}/${size}` }).end(body.subarray(a, b + 1)); }
	else res.writeHead(200).end(body);
});
const listen = (s) => new Promise((r) => s.listen(0, "127.0.0.1", () => r(s)));

async function check(src, label) {
	const b = await openBundle(src);
	assert.equal(b.kind, "raster-dem"); assert.equal(b.ellipsoid, "WGS84");
	assert.deepEqual(b.orders, [0, 1, 3, 5], `${label}: held orders`);
	for (const p of want.probes) {
		const e = await b.elevation(p.lon, p.lat, { order: p.order });
		assert.equal(e.order, p.from, `${label}: order for ${p.lon},${p.lat} at ${p.order}`);
		assert.equal(e.npix, p.npix);
		assert.equal(e.pixel, p.pixel, `${label}: pixel value at ${p.lon},${p.lat}`);
		assert.ok(e.height !== null && Math.abs(e.height - p.pixel) < 3000, `${label}: interpolated height is near the pixel`);
	}
	// outside the face: no tile, no height
	const none = await b.elevation(-60, -30);
	assert.equal(none.height, null);
	return b;
}

// over HTTP with Range, and from a server that ignores Range
for (const ranges of [true, false]) {
	const s = await listen(server(ranges)), url = `http://127.0.0.1:${s.address().port}/`;
	requests = 0;
	const b = await check(url, ranges ? "http" : "http without Range");
	assert.ok(requests < 40, `few requests (${requests})`);
	// the CLI (run as a separate process; async because the server is in this one) prints the same as the library
	const out = JSON.parse((await promisify(execFile)(process.execPath, [fileURLToPath(new URL("../lib/cli.ts", import.meta.url)), "elevation", "138.7274", "35.3606", "--src", url])).stdout);   // async: the server runs in this process
	assert.equal(out.pixel, want.probes[0].pixel); assert.equal(out.order, 5);
	assert.ok(b.resolution(5) > 12000 && b.resolution(5) < 13500, `pixel size at order 5, W 16: ${b.resolution(5)} m`);
	s.close();
}
// from a folder on disk
await check(DIR, "folder");

// the point's tile agrees with lib/healpix.ts, and face coordinates go back to the same place
const b = await openBundle(DIR);
for (const [lon, lat] of [[138.7274, 35.3606], [0, 0], [-73.98, 40.75], [12.5, 89.9], [-60, -75], [179.9, -10]]) for (const k of [0, 5, 12, 20]) {
	const t = b.tileAt(lon, lat, k);
	assert.equal(t.npix, lonLatToNest(lon, lat, k));
	const back = b.faceToLonLat(t.face, (t.ix + t.x) / 2 ** k, (t.iy + t.y) / 2 ** k), ref = xyfToLonLat(t.face, (t.ix + t.x) / 2 ** k, (t.iy + t.y) / 2 ** k);
	assert.ok(Math.abs(back[1] - lat) < 1e-9 && (Math.abs(back[0] - lon) < 1e-9 || Math.abs(lat) > 89.99), `round trip ${lon},${lat}`);
	assert.ok(Math.abs(back[0] - ref[0]) < 1e-12 && Math.abs(back[1] - ref[1]) < 1e-12);
}
// bad input is refused, not answered
await assert.rejects(b.elevation(20, 95), /not a point/);
assert.equal((await b.elevation(138.7274 + 360, 35.3606)).pixel, want.probes[0].pixel, "longitude wraps");
await assert.rejects(b.tile(8, 12 * 4 ** 8), /not a tile of order 8/);
await assert.rejects(b.tile(25, 0), /order must be/);
// a catalog that is not on the authalic latitude is refused
assert.throws(() => new Bundle("x/", { lat: "geodetic", maxOrder: 1 }), /not an EqualTiles bundle/);
// PMTiles tile ids (from the pmtiles npm package)
for (const [z, x, y, id] of [[0, 0, 0, 0], [1, 1, 0, 4], [3, 5, 2, 76], [12, 3000, 1234, 20220825], [20, 1000000, 777777, 1123692672086]]) assert.equal(zxyToTileId(z, x, y), id);

console.log(`reader: ${want.probes.length} points × 3 ways, CLI, round trips — ok`);
