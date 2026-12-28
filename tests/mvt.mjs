// Checks for lib/mvt.ts (JavaScript) and python/equaltiles/mvt.py against tiles made by a small MVT encoder written here.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { decodeMVT, ringArea } from "../lib/mvt.ts";

// ---- a minimal MVT 2.1 encoder (independent of the decoder under test)
const varint = (out, v) => { while (v >= 128) { out.push((v % 128) | 128); v = Math.floor(v / 128); } out.push(v); };
const key = (out, f, w) => varint(out, f * 8 + w);
const zz = (v) => (v << 1) ^ (v >> 31);
const bytes = (out, f, b) => { key(out, f, 2); varint(out, b.length); out.push(...b); };
const str = (s) => [...new TextEncoder().encode(s)];
function value(v) {
	const o = [];
	if (typeof v === "string") bytes(o, 1, str(v));
	else if (typeof v === "boolean") { key(o, 7, 0); varint(o, v ? 1 : 0); }
	else if (Number.isInteger(v) && v >= 0) { key(o, 5, 0); varint(o, v); }
	else if (Number.isInteger(v)) { key(o, 6, 0); varint(o, -2 * v - 1); }
	else { key(o, 3, 1); const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, v, true); o.push(...b); }
	return o;
}
function geom(type, parts) {
	const c = []; let x = 0, y = 0;
	const cmd = (id, n) => c.push((n << 3) | id);
	for (const p of parts) {
		const ring = type === 3 ? p.slice(0, -1) : p;   // polygons: the closing point is implied by ClosePath
		cmd(1, 1); c.push(zz(ring[0][0] - x), zz(ring[0][1] - y)); x = ring[0][0]; y = ring[0][1];
		if (ring.length > 1) { cmd(2, ring.length - 1); for (const [px, py] of ring.slice(1)) { c.push(zz(px - x), zz(py - y)); x = px; y = py; } }
		if (type === 3) cmd(7, 1);
	}
	return c;
}
function encode(layers) {
	const tile = [];
	for (const L of layers) {
		const l = [], keys = [], vals = [], kix = new Map(), vix = new Map();
		bytes(l, 1, str(L.name));
		for (const f of L.features) {
			const fb = [], tags = [];
			if (f.id !== undefined) { key(fb, 1, 0); varint(fb, f.id); }
			for (const [k, v] of Object.entries(f.props)) {
				if (!kix.has(k)) { kix.set(k, keys.length); keys.push(k); }
				const vk = typeof v + ":" + v; if (!vix.has(vk)) { vix.set(vk, vals.length); vals.push(v); }
				tags.push(kix.get(k), vix.get(vk));
			}
			const tb = []; for (const t of tags) varint(tb, t); bytes(fb, 2, tb);
			key(fb, 3, 0); varint(fb, f.type);
			const gb = []; for (const g of geom(f.type, f.parts)) varint(gb, g); bytes(fb, 4, gb);
			bytes(l, 2, fb);
		}
		for (const k of keys) bytes(l, 3, str(k));
		for (const v of vals) bytes(l, 4, value(v));
		key(l, 5, 0); varint(l, L.extent); key(l, 15, 0); varint(l, 2);
		bytes(tile, 3, l);
	}
	return new Uint8Array(tile);
}

const sq = (x0, y0, s, ccw = true) => { const r = [[x0, y0], [x0 + s, y0], [x0 + s, y0 + s], [x0, y0 + s], [x0, y0]]; return ccw ? r : r.reverse(); };
const layers = [
	{ name: "earth", extent: 4096, features: [{ id: 7, type: 3, props: { kind: "earth" }, parts: [sq(0, 0, 4096)] }] },
	{ name: "roads", extent: 4096, features: [
		{ id: 1, type: 2, props: { kind: "highway", is_tunnel: true, layer: -1, tun: "139.1,35.2,12.5;139.2,35.3,40" }, parts: [[[10, 10], [200, 300], [4000, 50]]] },
		{ type: 2, props: { kind: "path" }, parts: [[[0, 0], [5, 5]], [[100, 100], [90, 80]]] },
	] },
	{ name: "buildings", extent: 4096, features: [
		{ id: 3_000_000_000, type: 3, props: { ground: 12.5, height: 31, min_height: 0 }, parts: [sq(100, 100, 50), sq(110, 110, 10, false), sq(300, 300, 20)] },
		{ type: 1, props: { name: "point", population: 123456789 }, parts: [[[5, 6]]] },
		{ type: 1, props: { kind: "tree" }, parts: [[[1, 2]], [[3, 4]]] },
	] },
];
const buf = encode(layers);

// ---- JavaScript
const got = decodeMVT(buf);
assert.deepEqual(got.map((l) => l.name), ["earth", "roads", "buildings"]);
for (const [i, L] of layers.entries()) {
	assert.equal(got[i].extent, L.extent);
	assert.equal(got[i].features.length, L.features.length);
	for (const [j, f] of L.features.entries()) {
		const g = got[i].features[j];
		assert.equal(g.id, f.id, `${L.name}[${j}] id`);
		assert.deepEqual(g.properties, f.props, `${L.name}[${j}] properties`);
		assert.deepEqual(g.geometry.coordinates.map((r) => r.map((p) => [p.x, p.y])), f.parts, `${L.name}[${j}] coordinates`);
	}
}
assert.deepEqual(got[0].features[0].geometry.type, 2);   // Polygon
assert.deepEqual(got[1].features.map((f) => f.geometry.type), [1, 4]);   // LineString, MultiLineString
assert.deepEqual(got[2].features.map((f) => f.geometry.type), [5, 0, 3]);   // MultiPolygon (two outer rings, one hole), Point, MultiPoint
assert.ok(ringArea(got[2].features[0].geometry.coordinates[0]) > 0 && ringArea(got[2].features[0].geometry.coordinates[1]) < 0);
console.log("mvt.ts: ok");

// ---- Python (same tile, same answers)
const py = fileURLToPath(new URL("../python/", import.meta.url));
const out = execFileSync("python3", ["-I", "-c", `
import sys, json; sys.path.insert(0, ${JSON.stringify(py)})
from equaltiles.mvt import decode_mvt
t = decode_mvt(bytes.fromhex(sys.stdin.read()))
print(json.dumps([{"name": l["name"], "extent": l["extent"], "features": [{"id": f["id"], "properties": f["properties"], "type": f["geometry"]["type"], "coordinates": f["geometry"]["coordinates"]} for f in l["features"]]} for l in t]))
`], { input: Buffer.from(buf).toString("hex") });
const pg = JSON.parse(out);
for (const [i, l] of got.entries()) {
	assert.equal(pg[i].name, l.name); assert.equal(pg[i].extent, l.extent);
	for (const [j, f] of l.features.entries()) {
		const p = pg[i].features[j];
		assert.equal(p.id ?? undefined, f.id); assert.deepEqual(p.properties, f.properties); assert.equal(p.type, f.geometry.type);
		assert.deepEqual(p.coordinates, f.geometry.coordinates.map((r) => r.map((q) => [q.x, q.y])));
	}
}
console.log("mvt.py: ok");

// ---- the viewer's copy (site/viewer/mvt.js) answers the same
const { decodeMVT: viewerMVT } = await import("../site/viewer/mvt.js");
assert.deepEqual(viewerMVT(buf), got);
console.log("site/viewer/mvt.js: ok");

// ---- features(): the readers turn an MVT tile into the same GeoJSON in JavaScript and in Python
{
	const { Bundle } = await import("../lib/reader.ts");
	const cat = { lat: "authalic", ellipsoid: "WGS84", kind: "vector", format: "mvt", minOrder: 0, maxOrder: 12, faces: [5] };
	const b = new Bundle("mem/", cat); b.tile = async () => buf;
	const npix = 5 * 4 ** 12 + 1234567;
	const js = await b.features(12, npix);
	assert.deepEqual(Object.keys(js), ["earth", "roads", "buildings"]);
	assert.equal(js.buildings.features[0].geometry.type, "MultiPolygon");
	assert.equal(js.buildings.features[0].geometry.coordinates[0].length, 2);   // outer ring and its hole
	const pyj = execFileSync("python3", ["-I", "-c", `
import sys, json; sys.path.insert(0, ${JSON.stringify(py)})
from equaltiles.reader import Bundle
b = Bundle("mem/", json.loads(sys.argv[1])); data = bytes.fromhex(sys.stdin.read())
b.tile = lambda order, npix: data
print(json.dumps(b.features(12, ${npix})))
`, JSON.stringify(cat)], { input: Buffer.from(buf).toString("hex") });
	const pf = JSON.parse(pyj);
	for (const name of Object.keys(js)) for (const [i, f] of js[name].features.entries()) {
		const p = pf[name].features[i];
		assert.deepEqual(p.properties, f.properties); assert.equal(p.id ?? undefined, f.id); assert.equal(p.geometry.type, f.geometry.type);
		const flat = (c) => (Array.isArray(c[0]) ? c.flatMap(flat) : [c]);
		const a = flat(f.geometry.coordinates), q = flat(p.geometry.coordinates);
		assert.equal(a.length, q.length);
		for (let k = 0; k < a.length; k++) assert.ok(Math.abs(a[k][0] - q[k][0]) < 2e-7 && Math.abs(a[k][1] - q[k][1]) < 2e-7, `${name}[${i}] point ${k}`);
	}
	console.log("features() on MVT, JavaScript and Python: ok");
}
