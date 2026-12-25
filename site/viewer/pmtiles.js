// A small PMTiles v3 reader over HTTP range requests (https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md).
//
// Hosts such as Hugging Face limit the number of requests per IP, so reads go through one queue:
//  - ranges asked for in the same moment are merged when they lie close together in the same file,
//  - at most MAX_INFLIGHT requests run at a time,
//  - a 429 / 503 answer waits (Retry-After, else a growing pause) and tries again,
//  - the URL a redirect lands on (Hugging Face sends files to its CDN) is remembered and used directly,
//    which saves one round trip and one request to the host per read; if it stops working, the original URL is used again.

const MAX_INFLIGHT = 6, MERGE_GAP = 64 * 1024, MERGE_MAX = 4 * 1024 * 1024;

export const stats = { requests: 0, bytes: 0, retries: 0 };

const queue = [];   // { url, start, end, resolve, reject }
let inflight = 0, scheduled = false;
const landed = new Map();   // url -> CDN url after redirect

function schedule() {
	if (scheduled) return;
	scheduled = true;
	setTimeout(() => { scheduled = false; pump(); }, 0);
}

function pump() {
	while (inflight < MAX_INFLIGHT && queue.length) {
		// take the oldest request and every queued one in the same file close to it
		const first = queue[0], same = queue.filter((q) => q.url === first.url).sort((a, b) => a.start - b.start);
		let i = same.indexOf(first), lo = i, hi = i;
		while (lo > 0 && first.start - same[lo - 1].end <= MERGE_GAP && Math.max(...same.slice(lo - 1, hi + 1).map((q) => q.end)) - same[lo - 1].start <= MERGE_MAX) lo--;
		let end = Math.max(...same.slice(lo, hi + 1).map((q) => q.end));
		while (hi + 1 < same.length && same[hi + 1].start - end <= MERGE_GAP && Math.max(end, same[hi + 1].end) - same[lo].start <= MERGE_MAX) { hi++; end = Math.max(end, same[hi].end); }
		const group = same.slice(lo, hi + 1);
		for (const g of group) queue.splice(queue.indexOf(g), 1);
		inflight++;
		read(first.url, group[0].start, end).then((buf) => {
			for (const g of group) { const o = Math.min(g.start - group[0].start, buf.byteLength); g.resolve(new Uint8Array(buf, o, Math.min(g.end - g.start, buf.byteLength - o))); }   // the last read of a short file ends early
		}).catch((e) => { for (const g of group) g.reject(e); }).finally(() => { inflight--; pump(); });
	}
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function read(url, start, end, tries = 0) {
	const target = landed.get(url) ?? url;
	stats.requests++;
	let res;
	try {
		res = await fetch(target, { headers: { range: `bytes=${start}-${end - 1}` } });
	} catch (e) {
		if (target !== url) { landed.delete(url); return read(url, start, end, tries); }
		if (tries < 3) { stats.retries++; await sleep(500 * 2 ** tries); return read(url, start, end, tries + 1); }
		throw e;
	}
	if (res.status === 429 || res.status === 503) {
		if (tries >= 6) throw new Error(`HTTP ${res.status}: ${url}`);
		stats.retries++;
		const ra = +res.headers.get("retry-after");
		await sleep(ra > 0 ? ra * 1000 : 1000 * 2 ** tries);
		return read(url, start, end, tries + 1);
	}
	if (!res.ok) {
		if (target !== url) { landed.delete(url); return read(url, start, end, tries); }   // a CDN link that expired
		throw new Error(`HTTP ${res.status}: ${url}`);
	}
	if (res.url && res.url !== target && res.redirected) landed.set(url, res.url);
	const buf = await res.arrayBuffer();
	stats.bytes += buf.byteLength;
	if (res.status === 200) {   // the server ignored the range
		return buf.slice(start, end);   // a file shorter than the asked range ends early (the header read asks for 16 KB)
	}
	if (buf.byteLength !== end - start) {
		if (buf.byteLength > end - start) return buf.slice(0, end - start);
		const total = +(/\/(\d+)$/.exec(res.headers.get("content-range") || "") || [])[1];
		if (!(start + buf.byteLength >= total)) throw new Error(`short read: ${url}`);   // short only at the end of the file
	}
	return buf;
}

/** Read bytes [start, end) of url through the shared queue */
export function getRange(url, start, end) {
	return new Promise((resolve, reject) => { queue.push({ url, start, end, resolve, reject }); schedule(); });
}

export async function decompress(bytes, kind) {
	if (kind === "none") return bytes;
	const out = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream(kind))).arrayBuffer();
	return new Uint8Array(out);
}
const COMPRESSION = { 0: "none", 1: "none", 2: "gzip" };   // brotli / zstd are not in browsers' DecompressionStream

// ---- tile ids (Hilbert curve per zoom, as in the PMTiles spec)
export function zxyToTileId(z, x, y) {
	let acc = ((1 << z) * (1 << z) - 1) / 3;
	if (z > 15) { acc = (4 ** z - 1) / 3; }
	let a = x, b = y;
	for (let s = 2 ** (z - 1); s >= 1; s /= 2) {
		const rx = a & s ? 1 : 0, ry = b & s ? 1 : 0;
		acc += ((3 * rx) ^ ry) * s * s;
		if (ry === 0) { if (rx === 1) { a = 2 * s - 1 - a; b = 2 * s - 1 - b; } const t = a; a = b; b = t; }
		a &= s - 1; b &= s - 1;
	}
	return acc;
}

function readVarint(p) {
	let v = 0, mul = 1, b;
	do { b = p.buf[p.pos++]; v += (b & 0x7f) * mul; mul *= 128; } while (b & 0x80);
	return v;
}
function parseDirectory(buf) {
	const p = { buf, pos: 0 }, n = readVarint(p), e = new Array(n);
	let id = 0;
	for (let i = 0; i < n; i++) { id += readVarint(p); e[i] = { tileId: id, offset: 0, length: 0, runLength: 1 }; }
	for (let i = 0; i < n; i++) e[i].runLength = readVarint(p);
	for (let i = 0; i < n; i++) e[i].length = readVarint(p);
	for (let i = 0; i < n; i++) { const o = readVarint(p); e[i].offset = o === 0 && i > 0 ? e[i - 1].offset + e[i - 1].length : o - 1; }
	return e;
}
function findEntry(entries, id) {
	let lo = 0, hi = entries.length - 1;
	while (lo <= hi) {
		const m = (lo + hi) >> 1, d = id - entries[m].tileId;
		if (d > 0) lo = m + 1; else if (d < 0) hi = m - 1; else return entries[m];
	}
	if (hi >= 0 && (entries[hi].runLength === 0 || id - entries[hi].tileId < entries[hi].runLength)) return entries[hi];
	return null;
}
const u64 = (dv, o) => dv.getUint32(o + 4, true) * 2 ** 32 + dv.getUint32(o, true);

export class PMTiles {
	constructor(url) { this.url = url; this.dirs = new Map(); this.head = null; }
	header() {
		return this.head ??= (async () => {
			const b = await getRange(this.url, 0, 16384).catch(async (e) => { throw e; });
			const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
			if (dv.getUint16(0, true) !== 0x4d50 || b[7] !== 3) throw new Error(`not a PMTiles v3 archive: ${this.url}`);
			const h = {
				rootOffset: u64(dv, 8), rootLength: u64(dv, 16), leafOffset: u64(dv, 40), dataOffset: u64(dv, 56),
				internal: COMPRESSION[b[97]], tile: COMPRESSION[b[98]], tileType: b[99], minZoom: b[100], maxZoom: b[101],
			};
			if (!h.internal || !h.tile) throw new Error(`unsupported compression in ${this.url}`);
			const root = h.rootOffset + h.rootLength <= b.length ? b.slice(h.rootOffset, h.rootOffset + h.rootLength) : await getRange(this.url, h.rootOffset, h.rootOffset + h.rootLength);
			this.dirs.set(h.rootOffset, Promise.resolve(parseDirectory(await decompress(root, h.internal))));
			return h;
		})();
	}
	dir(offset, length, h) {
		let d = this.dirs.get(offset);
		if (!d) {
			d = getRange(this.url, offset, offset + length).then((b) => decompress(b, h.internal)).then(parseDirectory);
			d.catch(() => this.dirs.delete(offset));
			this.dirs.set(offset, d);
		}
		return d;
	}
	/** The tile's bytes (decompressed), or null when the archive has no such tile */
	async tile(z, x, y) {
		const h = await this.header();
		if (z < h.minZoom || z > h.maxZoom) return null;
		const id = zxyToTileId(z, x, y);
		let off = h.rootOffset, len = 0;
		for (let depth = 0; depth < 4; depth++) {
			const e = findEntry(await this.dir(off, len, h), id);
			if (!e) return null;
			if (e.runLength > 0) {
				const b = await getRange(this.url, h.dataOffset + e.offset, h.dataOffset + e.offset + e.length);
				return decompress(b, h.tile);
			}
			off = h.leafOffset + e.offset; len = e.length;
		}
		throw new Error("PMTiles: directories too deep");
	}
}
