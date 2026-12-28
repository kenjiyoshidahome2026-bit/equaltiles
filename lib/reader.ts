// Read EqualTiles bundles over HTTP: the catalog (index.json), the PMTiles archives, elevation at a point,
// vector tiles as GeoJSON. Works in Node 22+ and in browsers (fetch, DecompressionStream). The only dependency is
// @maplibre/mlt, loaded only when features() reads an MLT bundle; MVT bundles are decoded by ./mvt.ts.
//
//   import { openBundle } from "equaltiles/reader";
//   const dem = await openBundle("dem");                    // a name from DATASETS, or the URL of a folder with index.json
//   const { height } = await dem.elevation(138.7274, 35.3606);   // Mount Fuji, metres
//
// Everything here follows SPEC.md (tiles, archives, catalog) and HPXD.md (elevation).

import { authalicLat, geodeticLat, locToXYF, xyfToLoc, nestOf, cellOf, HPX_ELLIPSOIDS } from "./healpix.ts";
import { decodeMVT } from "./mvt.ts";
import { decodeHpxDemDiff, hpxDemDiffV3, hpxDemDiffDiv, hpxDemDiffWidth, hpxUpsampleQuadrant, hpxUpsampleSub } from "./hpxd.ts";

const HF = "https://huggingface.co/datasets/KenjiYoshida/";
const hf = (name: string): string => `${HF}equaltiles-${name}/resolve/main/`;

/** The public bundles (DATA.md), by short name → folder URL on Hugging Face */
export const DATASETS: Readonly<Record<string, string>> = Object.freeze({
	"osm": hf("osm-mlt"),               // OpenStreetMap base map (MLT vector), orders 0, 2, 4 … 12
	"osm-buildings": hf("osm"),         // OpenStreetMap buildings with heights and ground (MLT vector), order 12
	"osm-places": hf("osm-mlt") + "places/",   // OpenStreetMap place names (MLT vector), orders 2, 6, 10
	"osm-mvt": hf("osm-mvt"),           // the base map and the buildings in one MVT bundle (buildings at order 12), orders 0, 2, 4 … 12
	"dem": hf("dem"),                   // Earth elevation (hpxd v4), orders 0, 1, 3, 5, 7, 9
	"sentinel2": hf("sentinel2"),       // Sentinel-2 true colour (WebP), orders 0–11
	"moon-dem": hf("moon-dem"), "moon-color": hf("moon-color"),
	"mars-dem": hf("mars-dem"), "mars-color": hf("mars-color"),
	"mercury-dem": hf("mercury-dem"), "mercury-color": hf("mercury-color"),
	"venus-dem": hf("venus-dem"), "venus-color": hf("venus-color"),
});

const D2R = Math.PI / 180, R2D = 180 / Math.PI;

// ───────────────────────── HTTP ─────────────────────────

export interface ReaderOptions {
	/** fetch to use (default: the global one) */
	fetch?: typeof fetch;
	/** extra request headers, such as an Authorization header */
	headers?: Record<string, string>;
	/** how many times to retry a failed or rate-limited request (default 4) */
	retries?: number;
}

const isLocal = (u: string) => u.startsWith("file:") || !/^[a-z][a-z0-9+.-]*:/i.test(u);
const localPath = async (u: string) => (u.startsWith("file:") ? (await import("node:url")).fileURLToPath(u) : u);

async function getRange(url: string, start: number, end: number, o: ReaderOptions): Promise<Uint8Array> {
	if (isLocal(url)) {   // a file on disk (Node only)
		const fs = await import("node:fs/promises"), fh = await fs.open(await localPath(url));
		try { const b = new Uint8Array(end - start), { bytesRead } = await fh.read(b, 0, end - start, start); return b.subarray(0, bytesRead); }
		finally { await fh.close(); }
	}
	const f = o.fetch ?? fetch, tries = o.retries ?? 4;
	for (let t = 0; ; t++) {
		let res: Response;
		try { res = await f(url, { headers: { ...o.headers, Range: `bytes=${start}-${end - 1}` } }); }
		catch (e) { if (t >= tries) throw e; await sleep(500 * 2 ** t); continue; }
		if (res.status === 206 || res.status === 200) {
			const b = new Uint8Array(await res.arrayBuffer());
			return res.status === 200 ? b.subarray(start, end) : b;   // a server that ignores Range sends the whole file
		}
		if ((res.status === 429 || res.status >= 500) && t < tries) { await sleep(Number(res.headers.get("retry-after")) * 1000 || 1000 * 2 ** t); continue; }
		throw new Error(`HTTP ${res.status} for ${url} bytes ${start}-${end - 1}`);
	}
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function inflate(b: Uint8Array, kind: "gzip" | "deflate-raw"): Promise<Uint8Array> {
	const s = new Blob([b as BlobPart]).stream().pipeThrough(new DecompressionStream(kind));
	return new Uint8Array(await new Response(s).arrayBuffer());
}

// ───────────────────────── PMTiles v3 ─────────────────────────

/** PMTiles tile id of z/x/y (Hilbert curve per zoom, as in the PMTiles specification) */
export function zxyToTileId(z: number, x: number, y: number): number {
	let acc = (4 ** z - 1) / 3, a = x, b = y;
	for (let s = 2 ** (z - 1); s >= 1; s /= 2) {
		const rx = a & s ? 1 : 0, ry = b & s ? 1 : 0;
		acc += ((3 * rx) ^ ry) * s * s;
		if (ry === 0) { if (rx === 1) { a = 2 * s - 1 - a; b = 2 * s - 1 - b; } const t = a; a = b; b = t; }
		a &= s - 1; b &= s - 1;
	}
	return acc;
}
interface Entry { tileId: number; offset: number; length: number; runLength: number }
function parseDirectory(buf: Uint8Array): Entry[] {
	let pos = 0;
	const rv = () => { let v = 0, mul = 1, b: number; do { b = buf[pos++]; v += (b & 127) * mul; mul *= 128; } while (b & 128); return v; };
	const n = rv(), e: Entry[] = new Array(n);
	let id = 0;
	for (let i = 0; i < n; i++) { id += rv(); e[i] = { tileId: id, offset: 0, length: 0, runLength: 1 }; }
	for (let i = 0; i < n; i++) e[i].runLength = rv();
	for (let i = 0; i < n; i++) e[i].length = rv();
	for (let i = 0; i < n; i++) { const o = rv(); e[i].offset = o === 0 && i > 0 ? e[i - 1].offset + e[i - 1].length : o - 1; }
	return e;
}
function findEntry(entries: Entry[], id: number): Entry | null {
	let lo = 0, hi = entries.length - 1;
	while (lo <= hi) { const m = (lo + hi) >> 1, d = id - entries[m].tileId; if (d > 0) lo = m + 1; else if (d < 0) hi = m - 1; else return entries[m]; }
	if (hi >= 0 && (entries[hi].runLength === 0 || id - entries[hi].tileId < entries[hi].runLength)) return entries[hi];
	return null;
}
const COMPRESSION: Record<number, "none" | "gzip"> = { 0: "none", 1: "none", 2: "gzip" };
const u64 = (dv: DataView, o: number) => dv.getUint32(o + 4, true) * 2 ** 32 + dv.getUint32(o, true);

/** One PMTiles v3 archive read by HTTP range requests */
export class PMTiles {
	readonly url: string;
	private o: ReaderOptions;
	private head: Promise<any> | null = null;
	private dirs = new Map<number, Promise<Entry[]>>();
	constructor(url: string, o: ReaderOptions = {}) { this.url = url; this.o = o; }
	header(): Promise<any> {
		return this.head ??= (async () => {
			const b = await getRange(this.url, 0, 16384, this.o), dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
			if (dv.getUint16(0, true) !== 0x4d50 || b[7] !== 3) throw new Error(`not a PMTiles v3 archive: ${this.url}`);
			const h = { rootOffset: u64(dv, 8), rootLength: u64(dv, 16), metaOffset: u64(dv, 24), metaLength: u64(dv, 32), leafOffset: u64(dv, 40), dataOffset: u64(dv, 56),
				internal: COMPRESSION[b[97]], tile: COMPRESSION[b[98]], minZoom: b[100], maxZoom: b[101] };
			if (!h.internal || !h.tile) throw new Error(`unsupported compression in ${this.url} (gzip or none only)`);
			const root = h.rootOffset + h.rootLength <= b.length ? b.slice(h.rootOffset, h.rootOffset + h.rootLength) : await getRange(this.url, h.rootOffset, h.rootOffset + h.rootLength, this.o);
			this.dirs.set(h.rootOffset, this.un(root, h.internal).then(parseDirectory));
			return h;
		})();
	}
	private un(b: Uint8Array, kind: "none" | "gzip") { return kind === "gzip" ? inflate(b, "gzip") : Promise.resolve(b); }
	private dir(offset: number, length: number, h: any): Promise<Entry[]> {
		let d = this.dirs.get(offset);
		if (!d) { d = getRange(this.url, offset, offset + length, this.o).then((b) => this.un(b, h.internal)).then(parseDirectory); d.catch(() => this.dirs.delete(offset)); this.dirs.set(offset, d); }
		return d;
	}
	/** The archive's JSON metadata */
	async metadata(): Promise<any> {
		const h = await this.header();
		if (!h.metaLength) return {};
		return JSON.parse(new TextDecoder().decode(await this.un(await getRange(this.url, h.metaOffset, h.metaOffset + h.metaLength, this.o), h.internal)));
	}
	/** The bytes of tile z/x/y (after the archive's own compression is undone), or null */
	async tile(z: number, x: number, y: number): Promise<Uint8Array | null> {
		const h = await this.header();
		if (z < h.minZoom || z > h.maxZoom) return null;
		const id = zxyToTileId(z, x, y);
		let off = h.rootOffset, len = h.rootLength;
		for (let depth = 0; depth < 4; depth++) {
			const e = findEntry(await this.dir(off, len, h), id);
			if (!e) return null;
			if (e.runLength > 0) return this.un(await getRange(this.url, h.dataOffset + e.offset, h.dataOffset + e.offset + e.length, this.o), h.tile);
			off = h.leafOffset + e.offset; len = e.length;
		}
		throw new Error("PMTiles: directories too deep");
	}
}

// ───────────────────────── bundles ─────────────────────────

/** Where a point falls: the tile and the pixel inside it */
export interface TileRef { order: number; npix: number; face: number; ix: number; iy: number; x: number; y: number }

export interface Elevation {
	/** metres (bilinear between the 4 nearest pixels of the tile), or null where the bundle has no data */
	height: number | null;
	/** the value of the pixel that contains the point (no interpolation) */
	pixel: number | null;
	/** the order of the tile it came from (the finest the bundle holds there, at or above the requested one) */
	order: number;
	npix: number;
	/** the size of a pixel there, in metres (square root of the cell area) */
	resolution: number;
}

/** Open a bundle: a short name from DATASETS ("dem", "osm", "moon-dem" …), the URL of a folder holding index.json,
 *  or (in Node) the path of such a folder on disk */
export async function openBundle(src: string, options: ReaderOptions = {}): Promise<Bundle> {
	let base = DATASETS[src] ?? src;
	if (!base.endsWith("/")) base += "/";
	return new Bundle(base, await readCatalog(base, options), options);
}

async function readCatalog(base: string, o: ReaderOptions): Promise<any> {
	const f = o.fetch ?? fetch, get = async (u: string): Promise<Response> => {
		if (!isLocal(u)) return f(u, { headers: o.headers });
		const fs = await import("node:fs/promises");
		try { return new Response(await fs.readFile(await localPath(u))); }
		catch (e: any) { return new Response(null, { status: e.code === "ENOENT" ? 404 : 500 }); }
	};
	const res = await get(base + "index.json");
	if (res.ok) return JSON.parse(await textOf(res));
	if (res.status !== 404) throw new Error(`${base}index.json: HTTP ${res.status}`);
	// some bundles have one catalog per face (index-face0.json … index-face11.json)
	const parts = (await Promise.all(Array.from({ length: 12 }, (_, i) => get(`${base}index-face${i}.json`).then(async (r) => (r.ok ? JSON.parse(await textOf(r)) : null), () => null)))).filter(Boolean);
	if (!parts.length) throw new Error(`no index.json in ${base} (or use a data set name: ${Object.keys(DATASETS).join(", ")})`);
	const cat = { ...parts[0], faces: parts.flatMap((p: any) => p.faces ?? []) };
	cat.minOrder = Math.min(...parts.map((p: any) => p.minOrder)); cat.maxOrder = Math.max(...parts.map((p: any) => p.maxOrder));
	return cat;
}
/** index.json as text, also when a host stores it gzipped without saying so */
async function textOf(res: Response): Promise<string> {
	const b = new Uint8Array(await res.arrayBuffer());
	return new TextDecoder().decode(b[0] === 0x1f && b[1] === 0x8b ? await inflate(b, "gzip") : b);
}

export class Bundle {
	/** "raster-dem", "raster", "vector" or "surfels" */
	readonly kind: string;
	readonly ellipsoid: string;
	readonly minOrder: number;
	readonly maxOrder: number;
	/** the orders the bundle holds, coarsest first */
	readonly orders: number[];
	private root: number;
	private archives = new Map<string, PMTiles>();
	private fileOf: Map<number, string>;
	private dems = new Map<string, Promise<{ W: number; h: Float32Array } | null>>();

	readonly base: string;
	readonly catalog: any;
	private o: ReaderOptions;
	constructor(base: string, catalog: any, o: ReaderOptions = {}) {
		this.base = base; this.catalog = catalog; this.o = o;
		if (catalog.lat !== "authalic") throw new Error(`${base}: not an EqualTiles bundle (index.json lat is ${JSON.stringify(catalog.lat ?? null)}, must be "authalic")`);
		const ell = String(catalog.ellipsoid ?? "WGS84").toUpperCase();
		if (!(ell in HPX_ELLIPSOIDS)) throw new Error(`${base}: unknown ellipsoid ${ell}`);
		this.ellipsoid = ell;
		this.kind = catalog.kind ?? "vector";
		this.minOrder = catalog.minOrder ?? 0; this.maxOrder = catalog.maxOrder;
		const faces = (catalog.faces ?? []).map((f: any) => (typeof f === "number" ? { face: f, file: `face${f}.pmtiles` } : f));
		this.fileOf = new Map(faces.map((f: any) => [f.face, f.file]));
		const all: number[] = [];
		for (let k = this.minOrder; k <= this.maxOrder; k++) all.push(k);
		this.root = Number.isInteger(catalog.rootOrder) ? catalog.rootOrder : this.minOrder;
		if (this.kind === "raster-dem") { const st = catalog.orderStep ?? 1; this.orders = all.filter((k) => k <= this.root || (k - this.root) % st === 0); }
		else if (this.kind === "vector" && catalog.levels?.step > 1) this.orders = all.filter((k) => (k - this.minOrder) % catalog.levels.step === 0);
		else this.orders = all;
	}

	/** Attribution text to show with the data */
	get attribution(): string { return this.catalog.attribution ?? this.catalog.source ?? ""; }

	/** The tile of `order` that holds the point (longitude, geodetic latitude in degrees on the bundle's ellipsoid);
	 *  x, y are the point's position inside the tile, 0..1 (x along ix, y along iy) */
	tileAt(lon: number, lat: number, order: number): TileRef {
		checkPoint(lon, lat); checkOrder(order);
		let phi = (lon * D2R) % (2 * Math.PI); if (phi < 0) phi += 2 * Math.PI;
		const f = locToXYF(Math.sin(authalicLat(Math.max(-90, Math.min(90, lat)), this.ellipsoid) * D2R), phi), n = 2 ** order;
		const ix = Math.min(n - 1, Math.floor(f.x * n)), iy = Math.min(n - 1, Math.floor(f.y * n));
		return { order, npix: nestOf(order, f.face, ix, iy), face: f.face, ix, iy, x: f.x * n - ix, y: f.y * n - iy };
	}
	/** Face coordinates (x, y in 0..1 of face `face`) → [longitude, geodetic latitude] in degrees on the bundle's ellipsoid */
	faceToLonLat(face: number, x: number, y: number): [number, number] {
		const l = xyfToLoc(face, x, y), lon = l[1] * R2D;
		return [lon >= 180 ? lon - 360 : lon, geodeticLat(Math.asin(Math.max(-1, Math.min(1, l[0]))) * R2D, this.ellipsoid)];
	}

	private archive(file: string): PMTiles {
		let a = this.archives.get(file);
		if (!a) this.archives.set(file, (a = new PMTiles(this.base + file, this.o)));
		return a;
	}
	/** The stored bytes of a tile (MLT, WebP, hpxd …; the archive's compression undone), or null where the bundle has none */
	async tile(order: number, npix: number): Promise<Uint8Array | null> {
		checkOrder(order);
		if (!Number.isSafeInteger(npix) || npix < 0 || npix >= 12 * 4 ** order) throw new RangeError(`npix ${npix} is not a tile of order ${order} (0 … ${12 * 4 ** order - 1})`);
		const { face, ix, iy } = cellOf(order, npix);
		let file = this.fileOf.get(face);
		const parts = this.catalog.parts;
		if (parts && order >= parts.minOrder) {
			const s = order - parts.order;
			file = parts.files.find((f: any) => f.face === face && f.ix === ix >> s && f.iy === iy >> s)?.file;
		}
		return file ? this.archive(file).tile(order, ix, iy) : null;
	}

	/** Decoded heights of an elevation tile the bundle holds ({ W, h }: W×W metres, row-major, row 0 south, NaN = no data), or null */
	dem(order: number, npix: number): Promise<{ W: number; h: Float32Array } | null> {
		if (this.kind !== "raster-dem" || this.catalog.format !== "hpxd") return Promise.reject(new Error(`${this.base}: not an hpxd elevation bundle`));
		const key = order + "/" + npix;
		let p = this.dems.get(key);
		if (!p) {
			p = (async () => {
				let b = await this.tile(order, npix);
				if (!b) return null;
				if (b[0] !== 72 || b[1] !== 68) b = await inflate(b, "deflate-raw");
				const W = hpxDemDiffWidth(b);
				if (order <= this.root) return { W, h: decodeHpxDemDiff(b, null) };
				const v3 = hpxDemDiffV3(b), gap = v3 ? v3.gap : 1;
				const anc = order - gap >= this.minOrder ? await this.dem(order - gap, Math.floor(npix / 4 ** gap)) : null;
				const pred = v3 ? hpxUpsampleSub(anc?.h, npix % 4 ** gap, gap, W, v3.unit) : hpxUpsampleQuadrant(anc?.h, npix % 4, W, hpxDemDiffDiv(b));
				return { W, h: decodeHpxDemDiff(b, pred) };
			})();
			p.catch(() => this.dems.delete(key));
			this.dems.set(key, p);
			if (this.dems.size > 200) this.dems.delete(this.dems.keys().next().value!);
		}
		return p;
	}

	/** The finest held order at or above `order` where the bundle has a tile for the point, with that tile */
	private async finest<T>(lon: number, lat: number, order: number, get: (k: number, npix: number) => Promise<T | null>): Promise<{ ref: TileRef; t: T } | null> {
		for (const k of this.orders.filter((k) => k <= order).reverse()) {
			const ref = this.tileAt(lon, lat, k), t = await get(k, ref.npix);
			if (t) return { ref, t };
		}
		return null;
	}

	/** Height at a point (longitude, geodetic latitude in degrees), from the finest tile at or above `order` (default: the finest the bundle has) */
	async elevation(lon: number, lat: number, opts: { order?: number } = {}): Promise<Elevation> {
		const want = Math.min(opts.order ?? this.maxOrder, this.maxOrder);
		const hit = await this.finest(lon, lat, want, (k, n) => this.dem(k, n));
		if (!hit) return { height: null, pixel: null, order: want, npix: this.tileAt(lon, lat, want).npix, resolution: this.resolution(want) };
		const { ref, t: { W, h } } = hit;
		const cx = ref.x * W - 0.5, cy = ref.y * W - 0.5, M = W - 1;
		const px = Math.min(M, Math.max(0, cx)), py = Math.min(M, Math.max(0, cy));
		const x0 = Math.min(M - 1, Math.floor(px)), y0 = Math.min(M - 1, Math.floor(py)), fx = px - x0, fy = py - y0;
		let s = 0, w = 0;
		for (const [dx, dy, k] of [[0, 0, (1 - fx) * (1 - fy)], [1, 0, fx * (1 - fy)], [0, 1, (1 - fx) * fy], [1, 1, fx * fy]]) {
			const v = h[(y0 + dy) * W + x0 + dx];
			if (v === v && k > 0) { s += v * k; w += k; }
		}
		const pv = h[Math.min(M, Math.floor(ref.y * W)) * W + Math.min(M, Math.floor(ref.x * W))];
		return { height: w > 1e-9 ? s / w : null, pixel: pv === pv ? pv : null, order: ref.order, npix: ref.npix, resolution: this.resolution(ref.order, W) };
	}

	/** The side of a pixel (or of a whole tile when W = 1) at `order`, in metres: the square root of its area on the ellipsoid */
	resolution(order: number, W: number = this.catalog.width ?? 1): number {
		const e = (HPX_ELLIPSOIDS as any)[this.ellipsoid], a = e.a, b = e.b, ec = Math.sqrt(1 - (b * b) / (a * a));
		const area = ec === 0 ? 4 * Math.PI * a * a : 2 * Math.PI * a * a * (1 + ((1 - ec * ec) / ec) * Math.atanh(ec));
		return Math.sqrt(area / (12 * 4 ** order * W * W));
	}

	/** A vector tile as GeoJSON (longitude, latitude in degrees), layer by layer: { layer: FeatureCollection }.
	 *  MLT is decoded with @maplibre/mlt (a dependency of this package), MVT by ./mvt.ts. With a point instead of npix, reads the finest held tile at or above `order` that has one. */
	async features(order: number, npix: number): Promise<Record<string, GeoJSONCollection> | null>;
	async features(order: number, lon: number, lat: number): Promise<Record<string, GeoJSONCollection> | null>;
	async features(order: number, a: number, lat?: number): Promise<Record<string, GeoJSONCollection> | null> {
		const format = this.catalog.format ?? "mvt";
		if (this.kind !== "vector" || (format !== "mlt" && format !== "mvt")) throw new Error(`${this.base}: not a vector bundle (MLT or MVT)`);
		let k = order, npix = a, bytes: Uint8Array | null;
		if (lat === undefined) bytes = await this.tile(order, npix);
		else {
			const hit = await this.finest(a, lat, Math.min(order, this.maxOrder), (kk, n) => this.tile(kk, n));
			if (!hit) return null;
			k = hit.ref.order; npix = hit.ref.npix; bytes = hit.t;
		}
		if (!bytes) return null;
		let tables: { name: string; extent: number; getFeatures(): any[] }[];
		if (format === "mvt") tables = decodeMVT(bytes).map((l) => ({ name: l.name, extent: l.extent, getFeatures: () => l.features }));
		else {
			const { decodeTile } = await import("@maplibre/mlt" as string).catch((e) => { throw new Error(`features() needs the npm package @maplibre/mlt 1.6 or newer (npm install @maplibre/mlt@^1.6): ${e.message}`); });
			if (typeof decodeTile !== "function") throw new Error("features() needs @maplibre/mlt 1.6 or newer (decodeTile not found): npm install @maplibre/mlt@^1.6");
			tables = decodeTile(bytes, undefined, true, true);
		}
		const { face, ix, iy } = cellOf(k, npix), n = 2 ** k, out: Record<string, GeoJSONCollection> = {};
		for (const table of tables) {
			const ext = table.extent || this.catalog.extent || 4096;
			const ll = (p: { x: number; y: number }) => { const q = this.faceToLonLat(face, (ix + p.x / ext) / n, (iy + p.y / ext) / n); return [round7(q[0]), round7(q[1])]; };
			const features: any[] = [];
			for (const f of table.getFeatures()) features.push({ type: "Feature", id: f.id, properties: f.properties, geometry: toGeoJSON(f.geometry, ll) });
			out[table.name] = { type: "FeatureCollection", features, order: k, npix } as GeoJSONCollection;
		}
		return out;
	}
}

function checkPoint(lon: number, lat: number): void {
	// any finite longitude (it wraps around), latitude −90 … 90
	if (!Number.isFinite(lon) || !Number.isFinite(lat) || lat < -90 || lat > 90) throw new RangeError(`not a point: lon ${lon}, lat ${lat} (degrees; latitude −90 … 90, longitude any, it wraps)`);
}
function checkOrder(order: number): void {
	if (!Number.isInteger(order) || order < 0 || order > 24) throw new RangeError(`order must be an integer 0 … 24, got ${order}`);
}

export interface GeoJSONCollection { type: "FeatureCollection"; features: any[]; order: number; npix: number }
const round7 = (v: number) => Math.round(v * 1e7) / 1e7;
// MLT geometry types: 0 Point, 1 LineString, 2 Polygon, 3 MultiPoint, 4 MultiLineString, 5 MultiPolygon; coordinates are rings/lines of {x, y}
function toGeoJSON(g: any, ll: (p: any) => number[]): any {
	const c = g.coordinates as any[][];
	switch (g.type) {
		case 0: return { type: "Point", coordinates: ll(c[0][0]) };
		case 3: return { type: "MultiPoint", coordinates: c.map((r) => ll(r[0])) };
		case 1: return { type: "LineString", coordinates: c[0].map(ll) };
		case 4: return { type: "MultiLineString", coordinates: c.map((r) => r.map(ll)) };
		case 2: case 5: {
			// rings: outer counter-clockwise (y up, SPEC 5), holes clockwise; a new counter-clockwise ring starts a new polygon
			const polys: number[][][][] = [];
			for (const r of c) { const ring = r.map(ll); if (!polys.length || signedArea(r) > 0) polys.push([ring]); else polys[polys.length - 1].push(ring); }
			return polys.length === 1 ? { type: "Polygon", coordinates: polys[0] } : { type: "MultiPolygon", coordinates: polys };
		}
		default: return null;
	}
}
const signedArea = (r: any[]) => { let s = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += (r[j].x - r[i].x) * (r[j].y + r[i].y); return s / 2; };
