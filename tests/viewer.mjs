// Checks for the viewer's own math (site/viewer): PMTiles tile ids, HEALPix numbering, authalic round trip.
import assert from "node:assert/strict";
import { zxyToTileId } from "../site/viewer/pmtiles.js";
import { interleave, deinterleave, lonLatToFace, faceToLonLat, authalic, geodetic, setBody } from "../site/viewer/hpx.js";
import * as ref from "../lib/healpix.ts";

// tile ids from the pmtiles npm package 4.x (zxyToTileId)
for (const [z, x, y, id] of [[0, 0, 0, 0], [1, 1, 0, 4], [3, 5, 2, 76], [8, 200, 17, 84160], [12, 3000, 1234, 20220825], [16, 40000, 12345, 5262800152], [20, 1000000, 777777, 1123692672086]])
	assert.equal(zxyToTileId(z, x, y), id, `tile id ${z}/${x}/${y}`);

// numbering agrees with lib/healpix.ts
for (const [ix, iy] of [[0, 0], [1, 0], [5, 9], [8191, 8192], [123456, 654321], [2 ** 24 - 1, 2 ** 24 - 2]]) {
	assert.equal(interleave(ix, iy), ref.interleave(ix, iy));
	assert.deepEqual(deinterleave(ref.interleave(ix, iy)), [ix, iy]);
}

// authalic latitude: the formula and its inverse undo each other; the face mapping matches lib/healpix.ts (authalic WGS84, its default)
const D = Math.PI / 180;
for (let lat = -90; lat <= 90; lat += 7.5) assert.ok(Math.abs(geodetic(authalic(lat * D)) - lat * D) < 1e-12);
for (const [lon, lat] of [[139.767, 35.681], [0, 0], [-73.98, 40.75], [12.5, 89.9], [-60, -75], [179.9, -10]]) {
	const f = lonLatToFace(lon, lat), [lo, la] = faceToLonLat(f.face, f.x, f.y);
	assert.ok(Math.abs(((lo / D - lon + 540) % 360) - 180) < 1e-9 && Math.abs(la / D - lat) < 1e-9, `round trip ${lon},${lat}`);
	const g = ref.lonLatToXYF(lon, lat);
	assert.equal(g.face, f.face); assert.ok(Math.abs(g.x - f.x) < 1e-12 && Math.abs(g.y - f.y) < 1e-12);
}
// and on Mars (an ellipsoid) and the Moon (a sphere)
for (const body of ["MARS", "MOON"]) {
	setBody(body); ref.setHpxEllipsoid(body);
	for (const [lon, lat] of [[137.4, -4.6], [-60, 75], [10, -89]]) {
		const f = lonLatToFace(lon, lat), g = ref.lonLatToXYF(lon, lat);
		assert.equal(g.face, f.face, `${body} ${lon},${lat}`); assert.ok(Math.abs(g.x - f.x) < 1e-12 && Math.abs(g.y - f.y) < 1e-12, `${body} ${lon},${lat}`);
	}
}
setBody("WGS84"); ref.setHpxEllipsoid();
console.log("viewer: ok");
