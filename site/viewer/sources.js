// One EqualTiles bundle: its catalog (index.json), its archives, and a painter that turns
// a tile of the view (order, npix) into an image to paste on the globe.
//
// Every painter works the same way: find the finest tile the bundle holds at or above the view's
// tile, and draw the view's part of it. Vector tiles are drawn again at each level (sharp lines),
// elevation is resampled and shaded at each level, images are cropped and enlarged.

import { PMTiles } from "./pmtiles.js";
import { bodyKey, BODIES, cellOf, faceToLonLat, tileSide } from "./hpx.js";
import { decodeHpxDemDiff, hpxDemDiffV3, hpxDemDiffDiv, hpxDemDiffWidth, hpxUpsampleQuadrant, hpxUpsampleSub } from "./hpxd.js";
import { decodeTile as decodeMLT } from "./vendor/mlt.js";
import { decodeMVT } from "./mvt.js";

export const TEX = 512;   // size of the image painted per vector tile of the view

export async function openBundle(base) {
	if (!base.endsWith("/")) base += "/";
	const cat = await readCatalog(base);
	if (cat.lat !== "authalic") throw new Error(`this viewer reads bundles on the authalic latitude only (index.json lat: ${JSON.stringify(cat.lat ?? "geodetic")})`);
	const body = bodyKey(cat.ellipsoid);
	if (!body) throw new Error(`unknown ellipsoid ${JSON.stringify(cat.ellipsoid)} (this viewer knows ${Object.keys(BODIES).join(", ")})`);
	cat.faces = (cat.faces ?? []).map((f) => (typeof f === "number" ? { face: f, file: `face${f}.pmtiles` } : f));   // some catalogs list the faces as numbers
	const kind = cat.kind ?? "vector";
	if (kind === "vector" && !["mlt", "mvt"].includes(cat.format ?? "mvt")) throw new Error(`vector format ${cat.format} is not supported (MLT or MVT)`);
	if (kind !== "vector" && kind !== "raster" && kind !== "raster-dem") throw new Error(`unknown kind ${kind}`);
	const b = new Bundle(base, cat, kind); b.body = body;
	return b;
}

/** index.json, or, for a bundle published as one catalog per face (index-face0.json … index-face11.json), those merged */
async function readCatalog(base) {
	const res = await fetch(base + "index.json");
	if (res.ok) return res.json();
	if (res.status !== 404) throw new Error(`index.json: HTTP ${res.status}`);
	const parts = (await Promise.all(Array.from({ length: 12 }, (_, f) => fetch(`${base}index-face${f}.json`).then((r) => (r.ok ? r.json() : null), () => null)))).filter(Boolean);
	if (!parts.length) throw new Error("no index.json in this folder");
	const cat = { ...parts[0], faces: parts.flatMap((p) => p.faces ?? []) };
	cat.tiles = cat.faces.reduce((a, f) => a + (f.tiles ?? 0), 0); cat.bytes = cat.faces.reduce((a, f) => a + (f.bytes ?? 0), 0);
	cat.minOrder = Math.min(...parts.map((p) => p.minOrder)); cat.maxOrder = Math.max(...parts.map((p) => p.maxOrder));
	return cat;
}

/** a lossless image whose colours are heights (Mapbox Terrain-RGB: −10000 + (R·65536 + G·256 + B)·0.1 m; Terrarium: R·256 + G + B/256 − 32768 m) */
async function decodeRgbDem(bytes, enc) {
	const img = await createImageBitmap(new Blob([bytes]), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
	const W = img.width, cv = new OffscreenCanvas(W, img.height), g = cv.getContext("2d", { willReadFrequently: true });
	g.drawImage(img, 0, 0); img.close();
	const px = g.getImageData(0, 0, W, img.height).data, h = new Float32Array(W * img.height);
	for (let i = 0, j = 0; i < h.length; i++, j += 4) h[i] = enc === "mapbox" ? -10000 + (px[j] * 65536 + px[j + 1] * 256 + px[j + 2]) * 0.1 : px[j] * 256 + px[j + 1] + px[j + 2] / 256 - 32768;
	return { W, h };
}

class Bundle {
	constructor(base, cat, kind) {
		this.base = base; this.cat = cat; this.kind = kind;
		this.minOrder = cat.minOrder ?? 0; this.maxOrder = cat.maxOrder;
		this.archives = new Map(); this.overlays = [];
		this.raw = new Map();      // "order/npix" -> Promise<Uint8Array|null>
		this.decoded = new Map();  // "order/npix" -> Promise<decoded|null>
		this.faces = new Set(cat.faces.map((f) => f.face));
		this.fileOf = new Map(cat.faces.map((f) => [f.face, f.file]));
		// orders held by the bundle
		const all = [];
		for (let k = this.minOrder; k <= this.maxOrder; k++) all.push(k);
		if (kind === "raster-dem") {
			const root = Number.isInteger(cat.rootOrder) ? cat.rootOrder : this.minOrder, step = cat.orderStep ?? 1;
			this.root = root;
			this.orders = all.filter((k) => k <= root || (k - root) % step === 0);
		} else if (kind === "vector" && cat.levels?.step > 1) {
			this.orders = all.filter((k) => (k - this.minOrder) % cat.levels.step === 0);
		} else this.orders = all;
		this.attribution = cat.attribution ?? cat.source ?? "";
	}
	archive(file) {
		let a = this.archives.get(file);
		if (!a) this.archives.set(file, (a = new PMTiles(this.base + file)));
		return a;
	}
	/** bytes of a tile the bundle holds, or null */
	tileBytes(order, npix) {
		const key = order + "/" + npix;
		let p = this.raw.get(key);
		if (!p) {
			const { face, ix, iy } = cellOf(order, npix);
			let file = this.fileOf.get(face);
			const parts = this.cat.parts;
			if (parts && order >= parts.minOrder) {
				const s = order - parts.order, part = parts.files.find((f) => f.face === face && f.ix === ix >> s && f.iy === iy >> s);
				file = part?.file;
			}
			p = file ? this.archive(file).tile(order, ix, iy) : Promise.resolve(null);
			p.catch(() => this.raw.delete(key));
			this.raw.set(key, p);
			if (this.raw.size > 4000) this.raw.delete(this.raw.keys().next().value);
		}
		return p;
	}
	/** the held orders at or above `order`, finest first */
	ordersAbove(order) { return this.orders.filter((k) => k <= order).reverse(); }

	/** Paint the view's tile. Returns an ImageBitmap / canvas / ImageData, or null (nothing there). */
	paint(order, npix) {
		if (!this.faces.has(Math.floor(npix / 4 ** order))) return Promise.resolve(null);
		if (this.kind === "raster") return this.paintRaster(order, npix);
		if (this.kind === "raster-dem") return this.paintDem(order, npix);
		return this.paintVector(order, npix);
	}

	// ---------- images ----------
	async image(order, npix) {
		const key = order + "/" + npix;
		let p = this.decoded.get(key);
		if (!p) {
			p = this.tileBytes(order, npix).then((b) => b && createImageBitmap(new Blob([b])));
			p.catch(() => this.decoded.delete(key));
			this.decoded.set(key, p);
			trim(this.decoded, 600, (v) => v.then((b) => b?.close?.()));
		}
		return p;
	}
	async paintRaster(order, npix) {
		for (const k of this.ordersAbove(order)) {
			const anc = Math.floor(npix / 4 ** (order - k)), img = await this.image(k, anc);
			if (!img) continue;
			if (k === order) return img;
			const d = order - k, n = 2 ** d, c = cellOf(order, npix), sx = (c.ix % n) * img.width / n, sy = (c.iy % n) * img.height / n;
			const S = Math.min(TEX, img.width), cv = new OffscreenCanvas(S, S), g = cv.getContext("2d");
			g.imageSmoothingQuality = "high";
			g.drawImage(img, sx, sy, img.width / n, img.height / n, 0, 0, S, S);
			return cv;
		}
		return null;
	}

	// ---------- elevation ----------
	/** heights (Float32Array W×W, NaN = no data) of a tile the bundle holds, or null */
	dem(order, npix) {
		const key = order + "/" + npix;
		let p = this.decoded.get(key);
		if (!p) {
			p = (async () => {
				let b = await this.tileBytes(order, npix);
				if (!b) return null;
				if (this.cat.encoding === "mapbox" || this.cat.encoding === "terrarium") return decodeRgbDem(b, this.cat.encoding);   // heights as colours in a lossless image
				if (b[0] !== 72 || b[1] !== 68) b = await inflateRaw(b);
				const W = hpxDemDiffWidth(b);
				if (order <= this.root) return { W, h: decodeHpxDemDiff(b, null) };
				const v3 = hpxDemDiffV3(b), gap = v3 ? v3.gap : 1;
				const anc = order - gap >= this.minOrder ? await this.dem(order - gap, Math.floor(npix / 4 ** gap)) : null;
				const pred = v3 ? hpxUpsampleSub(anc?.h, npix % 4 ** gap, gap, W, v3.unit) : hpxUpsampleQuadrant(anc?.h, npix % 4, W, hpxDemDiffDiv(b));
				return { W, h: decodeHpxDemDiff(b, pred) };
			})();
			p.catch(() => this.decoded.delete(key));
			this.decoded.set(key, p);
			trim(this.decoded, 300);
		}
		return p;
	}
	async paintDem(order, npix) {
		for (const k of this.ordersAbove(order)) {
			const t = await this.dem(k, Math.floor(npix / 4 ** (order - k)));
			if (t) return shadeDem(t, order, npix, k, this.body);
		}
		return null;
	}

	// ---------- vector ----------
	mlt(order, npix) {
		const key = order + "/" + npix;
		let p = this.decoded.get(key);
		if (!p) {
			p = this.tileBytes(order, npix).then((b) => b && ((this.cat.format ?? "mvt") === "mvt" ? readMVT(b) : readMLT(b)));
			p.catch(() => this.decoded.delete(key));
			this.decoded.set(key, p);
			trim(this.decoded, 400);
		}
		return p;
	}
	/** layer name -> { k, t, src } from the finest held tile that has it, this bundle first, then the overlays */
	async vectorLayers(order, npix) {
		const chain = this.ordersAbove(Math.min(order, this.maxOrder));
		const tiles = await Promise.all(chain.map((k) => this.mlt(k, Math.floor(npix / 4 ** (order - k))).then((t) => t && { k, t, src: this }, () => null)));
		const from = new Map();
		for (const e of tiles) if (e) for (const name of Object.keys(e.t)) if (!from.has(name) && e.t[name].features.length) from.set(name, e);
		return from;
	}
	async paintVector(order, npix) {
		// each layer comes from the finest held tile that has it (coarse levels carry land and green areas for the fine ones)
		const from = await this.vectorLayers(order, npix);
		// overlay bundles (the buildings on the base map) from their first level on
		for (const o of this.overlays) {
			if (order < o.minOrder || !o.faces.has(Math.floor(npix / 4 ** order))) continue;
			const more = await o.vectorLayers(order, npix).catch(() => new Map());
			for (const [name, e] of more) if (!from.has(name)) from.set(name, e);
		}
		if (!from.size) return null;
		const extra = [];
		const bk = from.get("buildings");
		if (bk) {
			const c = cellOf(bk.k, Math.floor(npix / 4 ** (order - bk.k))), n = 2 ** bk.k, face = Math.floor(npix / 4 ** order);
			const near = [];
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
				const x = c.ix + dx, y = c.iy + dy;
				if ((dx || dy) && x >= 0 && y >= 0 && x < n && y < n) near.push(bk.src.mlt(bk.k, face * n * n + interleave2(x, y)).then((t) => t?.buildings && extra.push({ dx, dy, layer: t.buildings }), () => null));
			}
			await Promise.all(near);
		}
		return drawVector(order, npix, from, extra, this.cat.overview ? this.cat.overview.from + 1 : 0);
	}
}

function trim(map, max, drop) {
	while (map.size > max) { const k = map.keys().next().value; drop?.(map.get(k)); map.delete(k); }
}
const interleave2 = (x, y) => { let r = 0; for (let b = 0; b < 26; b++) r += (((x >> b) & 1) + 2 * ((y >> b) & 1)) * 4 ** b; return r; };

async function inflateRaw(b) {
	return new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
}

// ---------- MVT -> the same shape as readMLT
function readMVT(bytes) {
	const out = {};
	for (const l of decodeMVT(bytes)) out[l.name] = { extent: l.extent || 4096, features: l.features.map((f) => ({ type: f.geometry.type % 3, props: f.properties, parts: f.geometry.coordinates })) };
	return out;
}

// ---------- MLT -> { layer: { extent, features: [{ type, props, rings }] } }
function readMLT(bytes) {
	const out = {};
	for (const table of decodeMLT(bytes, undefined, true, true)) {
		let feats;
		try { feats = table.getFeatures(); } catch (e) { console.warn(`MLT layer ${table.name} skipped:`, e.message); continue; }
		const list = [];
		for (const f of feats) {
			const g = f.geometry, t = g.type % 3;   // 0 point, 1 line, 2 polygon (multi types are 3..5)
			list.push({ type: t, props: f.properties, parts: g.coordinates });
		}
		out[table.name] = { extent: table.extent || 4096, features: list };
	}
	return out;
}

// ---------- style ----------
const SEA = "#a9cbe0", LAND = "#f3f0e8";
const GREEN = { park: "#cde8b5", forest: "#b5d69a", grass: "#d6ebbd", cemetery: "#d3dccb", golf_course: "#c9e6b0" };
const ROAD = {   // [colour, width in px at the level where the road first appears, casing]
	highway: ["#e8925a", 2.6, "#b8683c"], major_road: ["#f6d58a", 2.0, "#c9a25a"], minor_road: ["#ffffff", 1.4, "#c8c2b8"],
	path: ["#b9a68e", 0.8, null], rail: ["#8a8a8a", 1.2, null],
};
const BUILDING = (h) => (h >= 60 ? "#b49a86" : h >= 20 ? "#c9b4a2" : "#d9cbbd");

function drawVector(order, npix, from, extra, roadsFrom = 0) {
	const cv = new OffscreenCanvas(TEX, TEX), g = cv.getContext("2d");
	const c = cellOf(order, npix);
	// map a held tile's coordinates (y up) to this canvas: canvas row 0 is the tile's south edge (y = 0)
	const xf = (e) => {
		const d = order - e.k, n = 2 ** d, ext = e.layer.extent, s = (TEX * n) / ext;
		return { s, ox: -(c.ix % n) * TEX, oy: -(c.iy % n) * TEX };
	};
	const hasEarth = from.has("earth");
	if (hasEarth) { g.fillStyle = SEA; g.fillRect(0, 0, TEX, TEX); }
	const path = (f, m, dx = 0, dy = 0) => {
		const ext = m.ext;
		g.beginPath();
		for (const ring of f.parts) {
			for (let i = 0; i < ring.length; i++) {
				const x = (ring[i].x + dx * ext) * m.s + m.ox, y = (ring[i].y + dy * ext) * m.s + m.oy;
				if (i) g.lineTo(x, y); else g.moveTo(x, y);
			}
			if (f.type === 2) g.closePath();
		}
	};
	const layer = (name) => { const e = from.get(name); if (!e) return null; const m = xf({ k: e.k, layer: e.t[name] }); m.ext = e.t[name].extent; return { feats: e.t[name].features, m }; };
	const L = (name, fn) => { const l = layer(name); if (l) for (const f of l.feats) fn(f, l.m); };

	L("earth", (f, m) => { if (f.type !== 2) return; path(f, m); g.fillStyle = LAND; g.fill("evenodd"); });
	// a bundle with an overview (land and water polygons only, below its full levels): until one level finer than its full levels,
	// draw only what the overview holds, so a view mixing overview and full tiles does not show green, rivers or roads on some tiles only
	const lite = order < roadsFrom;
	if (!lite) L("landuse", (f, m) => { if (f.type !== 2) return; path(f, m); g.fillStyle = GREEN[f.props.kind] ?? GREEN.grass; g.fill("evenodd"); });
	L("water", (f, m) => {
		if (f.type === 2) { path(f, m); g.fillStyle = SEA; g.fill("evenodd"); return; }
		if (f.type !== 1 || lite) return;
		path(f, m); g.strokeStyle = SEA; g.lineCap = "round"; g.lineJoin = "round";
		g.lineWidth = f.props.kind === "river" ? 2.2 : f.props.kind === "canal" ? 1.6 : 1; g.stroke();
	});
	const roads = lite ? null : layer("roads");
	if (roads) {
		const zoomUp = Math.max(0, order - 8) * 0.25;   // roads get a little wider as you zoom in
		const ranked = roads.feats.filter((f) => f.type === 1 && !f.props.is_tunnel);
		const rank = (f) => ["path", "rail", "minor_road", "major_road", "highway"].indexOf(f.props.kind);
		ranked.sort((a, b) => rank(a) - rank(b));
		g.lineCap = "round"; g.lineJoin = "round";
		for (const pass of [0, 1]) for (const f of ranked) {
			const st = ROAD[f.props.kind] ?? ROAD.minor_road, w = st[1] * (1 + zoomUp);
			if (pass === 0 && !st[2]) continue;
			path(f, roads.m);
			g.setLineDash(f.props.kind === "path" ? [3, 3] : f.props.kind === "rail" ? [6, 3] : []);
			g.strokeStyle = pass === 0 ? st[2] : st[0]; g.lineWidth = pass === 0 ? w + 1.5 : w; g.stroke();
		}
		g.setLineDash([]);
	}
	const b = layer("buildings");
	if (b) {
		const one = (f, m, dx, dy) => {
			if (f.type !== 2) return;
			path(f, m, dx, dy);
			g.fillStyle = BUILDING(+f.props.height || 0); g.fill("evenodd");
			g.strokeStyle = "rgba(120,100,85,0.6)"; g.lineWidth = 0.6; g.stroke();
		};
		for (const f of b.feats) one(f, b.m, 0, 0);
		for (const e of extra) for (const f of e.layer.features) one(f, b.m, e.dx, e.dy);
	}
	L("places", (f, m) => {
		if (f.type !== 0) return;
		for (const ring of f.parts) for (const p of ring) {
			g.beginPath(); g.arc(p.x * m.s + m.ox, p.y * m.s + m.oy, 2.5, 0, 2 * Math.PI);
			g.fillStyle = "#c0392b"; g.fill();
		}
	});
	// anything else (layers this style does not know): thin grey
	for (const [name, e] of from) {
		if (["earth", "landuse", "water", "roads", "buildings", "places"].includes(name)) continue;
		const l = layer(name);
		for (const f of l.feats) { path(f, l.m); g.strokeStyle = "#777"; g.lineWidth = 1; if (f.type === 2) { g.fillStyle = "rgba(120,120,120,0.25)"; g.fill("evenodd"); } g.stroke(); }
	}
	return cv;
}

// ---------- elevation colours and shading ----------
const HYPSO = [   // height (m), colour
	[-8000, [18, 40, 92]], [-4000, [32, 74, 140]], [-1000, [70, 120, 180]], [-100, [130, 175, 215]], [-0.01, [170, 205, 230]],
	[0, [100, 150, 95]], [200, [140, 175, 110]], [600, [205, 200, 140]], [1200, [195, 160, 110]], [2200, [160, 125, 100]],
	[3500, [200, 190, 185]], [5000, [250, 250, 250]],
];
// other bodies have no sea: one ramp from the lowest to the highest ground of the body (m above its reference surface)
const RANGE = { MOON: [-9000, 10000], MARS: [-8000, 21000], MERCURY: [-6000, 5000], VENUS: [-2500, 11000] };
const RAMP = [[0, [40, 48, 70]], [0.25, [95, 110, 130]], [0.45, [150, 140, 120]], [0.65, [190, 165, 125]], [0.85, [220, 205, 180]], [1, [250, 250, 245]]];
const ramps = new Map();
const rampOf = (body) => { let r = ramps.get(body); if (!r) { const [lo, hi] = RANGE[body]; ramps.set(body, (r = RAMP.map(([t, c]) => [lo + t * (hi - lo), c]))); } return r; };
function hypso(h, out, ramp = HYPSO) {
	let i = 1;
	while (i < ramp.length - 1 && h > ramp[i][0]) i++;
	const [h0, c0] = ramp[i - 1], [h1, c1] = ramp[i], t = Math.max(0, Math.min(1, (h - h0) / (h1 - h0)));
	out[0] = c0[0] + (c1[0] - c0[0]) * t; out[1] = c0[1] + (c1[1] - c0[1]) * t; out[2] = c0[2] + (c1[2] - c0[2]) * t;
}

/** Legend of the height colours of a body: colour stops [m, "rgb()"], heights to label, and what the heights are measured from.
 *  The colours are shown as they look on level ground (the hill-shading factor of a flat surface). */
const REF = { WGS84: "sea level", GRS80: "sea level", MOON: "the 1737.4 km sphere", MARS: "the areoid", MERCURY: "the 2439.4 km sphere", VENUS: "the 6051.8 km sphere" };
export function demLegend(body = "WGS84") {
	const sea = !RANGE[body], ramp = sea ? HYPSO : rampOf(body), flat = 0.35 + 0.75 * Math.SQRT1_2, wet = 0.85 + 0.15 * Math.SQRT1_2;
	const rgb = (h, c) => `rgb(${c.map((x) => Math.round(Math.min(255, x * (sea && h < 0 ? wet : flat)))).join(",")})`;
	const stops = ramp.filter(([h]) => h !== -0.01).map(([h, c]) => [h, rgb(h, c)]);
	let ticks;
	if (sea) ticks = [-8000, -1000, 0, 600, 2200, 5000];
	else { const [lo, hi] = RANGE[body], st = hi - lo > 15000 ? 5000 : 2500; ticks = []; for (let v = Math.ceil(lo / st) * st; v <= hi; v += st) ticks.push(v); }
	return { stops, ticks, even: sea, ref: REF[body] ?? "the reference surface" };
}

/** Resample a held tile (order k) to the view's tile (order, npix) and paint height colours with hill shading */
export function shadeDem(t, order, npix, k, body = "WGS84") {
	const ramp = RANGE[body] ? rampOf(body) : HYPSO, sea = !RANGE[body];
	const { W, h } = t, O = Math.min(512, W), d = order - k, n = 2 ** d, c = cellOf(order, npix), ox = (c.ix % n) * W / n, oy = (c.iy % n) * W / n;
	// heights on an (O+2)² grid, one ring outside the tile; past the held tile's edge the edge slope is extended (no flat seam in the shading)
	const G = O + 2, H = new Float32Array(G * G), M = W - 1;
	for (let r = 0; r < G; r++) {
		const py = Math.min(M + 1, Math.max(-1, oy + (r - 0.5) * W / (n * O) - 0.5)), y0 = Math.max(0, Math.min(M - 1, Math.floor(py))), fy = py - y0;
		for (let q = 0; q < G; q++) {
			const px = Math.min(M + 1, Math.max(-1, ox + (q - 0.5) * W / (n * O) - 0.5)), x0 = Math.max(0, Math.min(M - 1, Math.floor(px))), fx = px - x0;
			const a = h[y0 * W + x0], b = h[y0 * W + x0 + 1], cc = h[(y0 + 1) * W + x0], dd = h[(y0 + 1) * W + x0 + 1];
			let v;
			if (a === a && b === b && cc === cc && dd === dd) v = (a * (1 - fx) + b * fx) * (1 - fy) + (cc * (1 - fx) + dd * fx) * fy;
			else { // nearest valid of the four
				const gx = Math.min(1, Math.max(0, fx)), gy = Math.min(1, Math.max(0, fy));
				v = gx < 0.5 ? (gy < 0.5 ? a : cc) : (gy < 0.5 ? b : dd);
				if (v !== v) v = [a, b, cc, dd].find((x) => x === x) ?? NaN;
			}
			H[r * G + q] = v;
		}
	}
	// light from the north-west: find north and east in this tile's (x, y) axes
	const s = 2 ** order, cx = (c.ix + 0.5) / s, cy = (c.iy + 0.5) / s, e = 0.25 / s;
	const p0 = faceToLonLat(c.face, cx, cy), px = faceToLonLat(c.face, cx + e, cy), py = faceToLonLat(c.face, cx, cy + e);
	const wrap = (a) => (a > Math.PI ? a - 2 * Math.PI : a < -Math.PI ? a + 2 * Math.PI : a);
	const cl = Math.cos(p0[1]);
	// local east/north displacement of a step along x and along y
	let ex = wrap(px[0] - p0[0]) * cl, nx = px[1] - p0[1], ey = wrap(py[0] - p0[0]) * cl, ny = py[1] - p0[1];
	const lx = Math.hypot(ex, nx), ly = Math.hypot(ey, ny); ex /= lx; nx /= lx; ey /= ly; ny /= ly;   // unit steps along x and y, in east/north
	// direction to the sun (azimuth 315°, altitude 45°) in east/north/up
	const sunE = -Math.SQRT1_2 * Math.SQRT1_2, sunN = Math.SQRT1_2 * Math.SQRT1_2, sunU = Math.SQRT1_2;
	const px_m = tileSide(order) / O, exag = order < 7 ? 2 + (7 - order) * 1.5 : 2;   // exaggerate relief on the far-out view
	const img = new ImageData(O, O), D = img.data, col = [0, 0, 0];
	const det = ex * ny - nx * ey;
	for (let r = 0; r < O; r++) for (let q = 0; q < O; q++) {
		const i = (r + 1) * G + q + 1, v = H[i], o = (r * O + q) * 4;
		if (v !== v) { D[o + 3] = 0; continue; }
		const hl = H[i - 1], hr = H[i + 1], hd = H[i - G], hu = H[i + G];
		const gx = ((hr === hr ? hr : v) - (hl === hl ? hl : v)) / (2 * px_m) * exag, gy = ((hu === hu ? hu : v) - (hd === hd ? hd : v)) / (2 * px_m) * exag;
		// gradient along (x, y) -> gradient in (east, north): [gx gy] = J^T [gE gN], J = [[ex ey],[nx ny]]
		const gE = (ny * gx - nx * gy) / det, gN = (-ey * gx + ex * gy) / det;
		let shade = (-gE * sunE - gN * sunN + sunU) / Math.sqrt(gE * gE + gN * gN + 1);
		hypso(v, col, ramp);
		if (sea && v < 0) shade = 0.85 + 0.15 * shade; else shade = 0.35 + 0.75 * shade;
		D[o] = Math.min(255, col[0] * shade); D[o + 1] = Math.min(255, col[1] * shade); D[o + 2] = Math.min(255, col[2] * shade); D[o + 3] = 255;
	}
	return img;
}
