#!/usr/bin/env node
// equaltiles: read the public EqualTiles data from the command line. Prints JSON.
//   npx equaltiles elevation 138.7274 35.3606
//   npx equaltiles geojson osm-buildings 139.7671 35.6812 --layer buildings
// Run with no arguments for the full list.

import { openBundle, DATASETS } from "./reader.ts";
import { lonLatToNest, cellOf, setHpxEllipsoid, nestToLonLat, hpxBoundary } from "./healpix.ts";
import { writeFileSync } from "node:fs";

const HELP = `equaltiles: read EqualTiles bundles (equal-area HEALPix map tiles, https://equaltiles.org). Output is JSON.

  equaltiles datasets                               the public data sets and their URLs
  equaltiles info <src>                             a bundle's catalog (index.json)
  equaltiles elevation <lon> <lat> [<lon> <lat> …]  height in metres  [--src dem|moon-dem|mars-dem|… ] [--order N]
  equaltiles cell <lon> <lat> --order N             the tile holding a point: npix, face, ix, iy, centre, corners  [--ellipsoid WGS84|MOON|…]
  equaltiles geojson <src> <lon> <lat> [--order N]  the vector tile holding a point, as GeoJSON  [--layer name]
  equaltiles tile <src> <order> <npix> -o <file>    save one tile's bytes (WebP, MLT, MVT, hpxd …)

<src> is a name from "equaltiles datasets" (dem, osm, osm-buildings, osm-mvt, sentinel2, moon-dem …) or the URL of a folder with index.json.
Longitude and latitude are in degrees (geodetic latitude, east longitude).`;

function parse(argv: string[]) {
	const pos: string[] = [], opt: Record<string, string> = {};
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === "-o") opt.out = argv[++i];
		else if (a.startsWith("--")) { const [k, v] = a.slice(2).split("="); opt[k] = v ?? argv[++i]; }
		else pos.push(a);
	}
	return { pos, opt };
}
const num = (s: string | undefined, what: string): number => { const v = Number(s); if (s === undefined || !Number.isFinite(v)) throw new Error(`${what}: expected a number, got ${JSON.stringify(s)}`); return v; };
const print = (v: unknown) => process.stdout.write(JSON.stringify(v, null, 2) + "\n");

async function main(argv: string[]) {
	const { pos: [cmd, ...a], opt } = parse(argv);
	switch (cmd) {
		case "datasets": return print(DATASETS);
		case "info": { const b = await openBundle(a[0]); return print({ url: b.base, orders: b.orders, ...b.catalog, faces: undefined, parts: undefined }); }
		case "elevation": {
			const b = await openBundle(opt.src ?? "dem"), pts: [number, number][] = [];
			if (!a.length || a.length % 2) throw new Error("elevation: give <lon> <lat> pairs");
			for (let i = 0; i < a.length; i += 2) pts.push([num(a[i], "lon"), num(a[i + 1], "lat")]);
			const order = opt.order ? num(opt.order, "--order") : undefined;
			const out = await Promise.all(pts.map(async ([lon, lat]) => ({ lon, lat, ...(await b.elevation(lon, lat, { order })) })));   // points in parallel
			return print(out.length === 1 ? out[0] : out);
		}
		case "cell": {
			setHpxEllipsoid(opt.ellipsoid ?? "WGS84");
			const lon = num(a[0], "lon"), lat = num(a[1], "lat"), order = num(opt.order, "--order"), npix = lonLatToNest(lon, lat, order);
			const c = cellOf(order, npix), ctr = nestToLonLat(order, npix);
			return print({ order, npix, ...c, file: `face${c.face}.pmtiles`, z: order, x: c.ix, y: c.iy, centre: [ctr[0], ctr[1]], boundary: hpxBoundary(order, npix, 1) });
		}
		case "geojson": {
			const b = await openBundle(a[0]), lon = num(a[1], "lon"), lat = num(a[2], "lat");
			const want = opt.order ? num(opt.order, "--order") : b.maxOrder, fc = await b.features(want, lon, lat);
			if (!fc) return print({ requested: want, order: null, layers: {} });
			const first = Object.values(fc)[0], order = first?.order ?? null, npix = first?.npix ?? null;
			if (opt.layer) {
				if (!fc[opt.layer]) throw new Error(`no layer ${opt.layer} in that tile (it has: ${Object.keys(fc).join(", ") || "none"})`);
				return print({ ...fc[opt.layer], requested: want });
			}
			return print({ requested: want, order, npix, layers: fc });
		}
		case "tile": {
			const b = await openBundle(a[0]), order = num(a[1], "order"), npix = num(a[2], "npix"), bytes = await b.tile(order, npix);
			if (!bytes) { print({ order, npix, found: false }); process.exitCode = 3; return; }
			if (opt.out) writeFileSync(opt.out, bytes);
			return print({ order, npix, found: true, bytes: bytes.length, file: opt.out ?? null });
		}
		default: process.stdout.write(HELP + "\n"); if (cmd && cmd !== "help" && cmd !== "--help") process.exitCode = 2;
	}
}

// a reader such as `| head` may stop reading early: end quietly
process.stdout.on("error", (e: NodeJS.ErrnoException) => { if (e.code === "EPIPE") process.exit(0); throw e; });
main(process.argv.slice(2)).catch((e) => { process.stderr.write(`equaltiles: ${e.message}\n`); process.exitCode = 1; });
