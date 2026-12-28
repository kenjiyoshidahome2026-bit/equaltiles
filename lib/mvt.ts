// A small Mapbox Vector Tile (MVT 2.1) decoder with no dependencies, for the MVT bundles of EqualTiles.
// It returns layers in the same shape as @maplibre/mlt's decodeTile(...).getFeatures(), so a reader can treat both alike:
//   [{ name, extent, features: [{ id, properties, geometry: { type, coordinates } }] }]
// geometry.type follows MLT: 0 Point, 1 LineString, 2 Polygon, 3 MultiPoint, 4 MultiLineString, 5 MultiPolygon;
// coordinates are rings / lines of { x, y } in tile units, exactly as stored (EqualTiles tiles have y up, SPEC 5:
// outer rings counter-clockwise, holes clockwise; nothing is flipped here).

export interface MvtPoint { x: number; y: number }
export interface MvtFeature { id: number | undefined; properties: Record<string, string | number | boolean>; geometry: { type: number; coordinates: MvtPoint[][] } }
export interface MvtLayer { name: string; extent: number; features: MvtFeature[] }

class Pbf {
	pos = 0;
	buf: Uint8Array;
	constructor(buf: Uint8Array) { this.buf = buf; }
	varint(): number {
		let v = 0, mul = 1, b: number;
		do { b = this.buf[this.pos++]; v += (b & 0x7f) * mul; mul *= 128; } while (b & 0x80);
		return v;
	}
	svarint(): number { const v = this.varint(); return v % 2 === 1 ? (v + 1) / -2 : v / 2; }
	bytes(): Uint8Array { const n = this.varint(), s = this.buf.subarray(this.pos, this.pos + n); this.pos += n; return s; }
	skip(wire: number): void {
		if (wire === 0) this.varint();
		else if (wire === 1) this.pos += 8;
		else if (wire === 2) this.pos += this.varint();
		else if (wire === 5) this.pos += 4;
		else throw new Error(`MVT: unknown wire type ${wire}`);
	}
}

const utf8 = new TextDecoder();

function readValue(p: Pbf): string | number | boolean | null {
	const len = p.varint(), end = p.pos + len; let v: string | number | boolean | null = null;
	while (p.pos < end) {
		const tag = p.varint(), f = tag >> 3, w = tag & 7;
		if (f === 1) v = utf8.decode(p.bytes());
		else if (f === 2) { v = new DataView(p.buf.buffer, p.buf.byteOffset + p.pos, 4).getFloat32(0, true); p.pos += 4; }
		else if (f === 3) { v = new DataView(p.buf.buffer, p.buf.byteOffset + p.pos, 8).getFloat64(0, true); p.pos += 8; }
		else if (f === 4) { const u = p.varint(); v = u >= 2 ** 63 ? u - 2 ** 64 : u; }   // int64
		else if (f === 5) v = p.varint();
		else if (f === 6) v = p.svarint();
		else if (f === 7) v = p.varint() !== 0;
		else p.skip(w);
	}
	return v;
}

function packed(p: Pbf): number[] { const len = p.varint(), end = p.pos + len, out: number[] = []; while (p.pos < end) out.push(p.varint()); return out; }

function geometry(cmds: number[], type: number): { type: number; coordinates: MvtPoint[][] } {
	const parts: MvtPoint[][] = []; let x = 0, y = 0, cur: MvtPoint[] | null = null;
	for (let i = 0; i < cmds.length;) {
		const c = cmds[i++], id = c & 7, n = c >> 3;
		if (id === 1 || id === 2) {
			for (let k = 0; k < n; k++) {
				const dx = cmds[i++], dy = cmds[i++];
				x += (dx >>> 1) ^ -(dx & 1); y += (dy >>> 1) ^ -(dy & 1);
				if (id === 1) { if (type === 1) parts.push([{ x, y }]); else { cur = [{ x, y }]; parts.push(cur); } }
				else cur!.push({ x, y });
			}
		} else if (id === 7) { if (cur && cur.length) cur.push({ x: cur[0].x, y: cur[0].y }); }
		else throw new Error(`MVT: unknown geometry command ${id}`);
	}
	if (type === 1) return { type: parts.length > 1 ? 3 : 0, coordinates: parts };
	if (type === 2) return { type: parts.length > 1 ? 4 : 1, coordinates: parts };
	if (type === 3) { let outers = 0; for (const r of parts) if (ringArea(r) > 0) outers++; return { type: outers > 1 ? 5 : 2, coordinates: parts }; }
	return { type: -1, coordinates: parts };
}

/** signed area, positive for counter-clockwise with y up (the outer rings of EqualTiles) */
export function ringArea(r: MvtPoint[]): number { let s = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += (r[j].x - r[i].x) * (r[j].y + r[i].y); return s / 2; }

/** Decode one MVT tile (already un-gzipped). */
export function decodeMVT(buf: Uint8Array): MvtLayer[] {
	const p = new Pbf(buf), layers: MvtLayer[] = [];
	while (p.pos < buf.length) {
		const tag = p.varint();
		if (tag >> 3 !== 3) { p.skip(tag & 7); continue; }
		const len = p.varint(), end = p.pos + len;
		let name = "", extent = 4096; const keys: string[] = [], values: (string | number | boolean | null)[] = [], raw: { id?: number; tags: number[]; type: number; cmds: number[] }[] = [];
		while (p.pos < end) {
			const t = p.varint(), f = t >> 3;
			if (f === 1) name = utf8.decode(p.bytes());
			else if (f === 2) {
				const flen = p.varint(), fe = p.pos + flen, feat: { id?: number; tags: number[]; type: number; cmds: number[] } = { tags: [], type: 0, cmds: [] };
				while (p.pos < fe) {
					const ft = p.varint(), ff = ft >> 3;
					if (ff === 1) feat.id = p.varint();
					else if (ff === 2) feat.tags = packed(p);
					else if (ff === 3) feat.type = p.varint();
					else if (ff === 4) feat.cmds = packed(p);
					else p.skip(ft & 7);
				}
				raw.push(feat);
			} else if (f === 3) keys.push(utf8.decode(p.bytes()));
			else if (f === 4) values.push(readValue(p));
			else if (f === 5) extent = p.varint();
			else p.skip(t & 7);
		}
		p.pos = end;
		const features: MvtFeature[] = raw.map((r) => {
			const properties: Record<string, string | number | boolean> = {};
			for (let i = 0; i + 1 < r.tags.length; i += 2) { const v = values[r.tags[i + 1]]; if (v !== null && v !== undefined) properties[keys[r.tags[i]]] = v; }
			return { id: r.id, properties, geometry: geometry(r.cmds, r.type) };
		});
		layers.push({ name, extent, features });
	}
	return layers;
}
