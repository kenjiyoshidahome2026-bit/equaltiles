// A WebGL2 globe that looks straight down (no tilt) and pastes one image per HEALPix tile.
// Each tile is a 16×16 grid in face coordinates, lifted onto the WGS84 ellipsoid. Positions are
// kept relative to the tile's centre and the camera (float64 on the CPU), so nothing shakes when close.

import { A, BODY, F, cellOf, ecef, faceToLonLat, lonLatToFace, nestOf, setBody, tileSide, R_AUTH } from "./hpx.js";
const BODY_NOW = () => BODY;

const SEG = 16, FOV = 40 * Math.PI / 180, TARGET = 420;   // tile size on screen (device px) above which we split
const D2R = Math.PI / 180;

const VS = `#version 300 es
in vec3 a_pos; in vec2 a_uv;
uniform mat3 u_rot; uniform vec3 u_off; uniform mat4 u_proj;
out vec2 v_uv;
void main() { v_uv = a_uv; gl_Position = u_proj * vec4(u_rot * a_pos + u_off, 1.0); }`;
const FS = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex; uniform vec4 u_uvr; uniform float u_has; uniform vec3 u_base;
uniform float u_grid; uniform vec3 u_rect;
out vec4 o;
void main() {
	vec3 c = u_base;
	if (u_has > 0.5) { vec4 t = texture(u_tex, u_uvr.xy + v_uv * u_uvr.zw); c = mix(c, t.rgb, t.a); }
	if (u_grid > 0.5) {
		vec2 d = min(v_uv, 1.0 - v_uv) / fwidth(v_uv);
		float tl = 1.0 - smoothstep(0.4, 1.4, min(d.x, d.y));
		vec2 g = u_rect.xy + v_uv * u_rect.z, fd = min(g, 1.0 - g) / fwidth(g);
		float fl = 1.0 - smoothstep(1.0, 2.6, min(fd.x, fd.y));
		c = mix(c, vec3(1.0), tl * 0.55);
		c = mix(c, vec3(1.0, 0.45, 0.1), fl);
	}
	o = vec4(c, 1.0);
}`;

export class Globe {
	constructor(canvas, onStatus) {
		this.canvas = canvas; this.onStatus = onStatus;
		const gl = (this.gl = canvas.getContext("webgl2", { antialias: true }));
		if (!gl) throw new Error("WebGL2 is not available in this browser");
		this.prog = program(gl, VS, FS);
		this.loc = {};
		for (const n of ["u_rot", "u_off", "u_proj", "u_tex", "u_uvr", "u_has", "u_base", "u_grid", "u_rect"]) this.loc[n] = gl.getUniformLocation(this.prog, n);
		const idx = [];
		for (let r = 0; r < SEG; r++) for (let q = 0; q < SEG; q++) { const a = r * (SEG + 1) + q; idx.push(a, a + 1, a + SEG + 1, a + 1, a + SEG + 2, a + SEG + 1); }
		this.ibo = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
		this.meshes = new Map(); this.texs = new Map(); this.jobs = new Map(); this.frame = 0;
		this.view = { lon: 139.7, lat: 35.7, h: 2.0e7 };
		this.grid = false; this.bundle = null; this.tiles = []; this.dirty = true;
		this.loop = () => { if (this.dirty) this.draw(); requestAnimationFrame(this.loop); };
		requestAnimationFrame(this.loop);
		new ResizeObserver(() => this.redraw()).observe(canvas);
	}
	setBundle(b) {
		if (b.body !== BODY_NOW()) {   // another body: its ellipsoid changes every tile's shape
			setBody(b.body);
			for (const m of this.meshes.values()) { this.gl.deleteBuffer(m.buf); this.gl.deleteVertexArray(m.vao); }
			this.meshes.clear();
		}
		this.bundle = b;
		for (const t of this.texs.values()) if (t.tex) this.gl.deleteTexture(t.tex);
		this.texs.clear(); this.jobs.clear(); this.redraw();
	}
	setGrid(on) { this.grid = on; this.redraw(); }
	redraw() { this.dirty = true; }
	maxViewOrder() { return this.bundle ? Math.min(20, this.bundle.maxOrder + (this.bundle.kind === "raster" ? 2 : 4)) : 8; }
	minHeight() { return Math.max(30, tileSide(this.maxViewOrder()) * 0.6); }
	/** camera height at which tiles of this order are about the size they are drawn at */
	heightForOrder(order) { return tileSide(order) * (Math.round(this.canvas.clientHeight * devicePixelRatio) || this.canvas.height || 900) / (TARGET * 2 * Math.tan(FOV / 2)) * 0.95; }

	// ---------- camera ----------
	camera() {
		const { lon, lat, h } = this.view, lo = lon * D2R, la = lat * D2R;
		const C = ecef(lo, la, h);
		const up = [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)];
		const east = [-Math.sin(lo), Math.cos(lo), 0];
		const north = [-Math.sin(la) * Math.cos(lo), -Math.sin(la) * Math.sin(lo), Math.cos(la)];
		const W = this.canvas.width, H = this.canvas.height;
		const near = Math.max(1, h * 0.05), far = h + 2.2 * A, f = 1 / Math.tan(FOV / 2), asp = W / H;
		// view space: x = east, y = north, z = up (camera looks down -z)
		const proj = new Float32Array([f / asp, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0]);
		return { C, up, east, north, proj, W, H, f, asp, h };
	}
	toView(cam, P) {
		const d0 = P[0] - cam.C[0], d1 = P[1] - cam.C[1], d2 = P[2] - cam.C[2];
		return [d0 * cam.east[0] + d1 * cam.east[1] + d2 * cam.east[2], d0 * cam.north[0] + d1 * cam.north[1] + d2 * cam.north[2], d0 * cam.up[0] + d1 * cam.up[1] + d2 * cam.up[2]];
	}
	/** screen px of a view-space point, or null when behind the camera */
	toScreen(cam, v) {
		if (v[2] >= -1e-6) return null;
		return [(v[0] * cam.f / cam.asp / -v[2] * 0.5 + 0.5) * cam.W, (0.5 - v[1] * cam.f / -v[2] * 0.5) * cam.H];
	}
	/** [lon, lat] under a canvas pixel (CSS px), or null in the sky */
	pick(cx, cy) {
		const cam = this.camera(), dpr = cam.W / this.canvas.clientWidth;
		const nx = ((cx * dpr) / cam.W - 0.5) * 2, ny = (0.5 - (cy * dpr) / cam.H) * 2;
		const dv = [nx * cam.asp / cam.f, ny / cam.f, -1];
		const d = [0, 1, 2].map((i) => dv[0] * cam.east[i] + dv[1] * cam.north[i] + dv[2] * cam.up[i]);
		// ray against the current body's ellipsoid (scale z by a/b)
		const k = 1 / (1 - F), o = [cam.C[0], cam.C[1], cam.C[2] * k], dd = [d[0], d[1], d[2] * k];
		const a = dd[0] ** 2 + dd[1] ** 2 + dd[2] ** 2, b = 2 * (o[0] * dd[0] + o[1] * dd[1] + o[2] * dd[2]), c = o[0] ** 2 + o[1] ** 2 + o[2] ** 2 - A * A;
		const disc = b * b - 4 * a * c;
		if (disc < 0) return null;
		const t = (-b - Math.sqrt(disc)) / (2 * a), P = [cam.C[0] + d[0] * t, cam.C[1] + d[1] * t, cam.C[2] + d[2] * t];
		const p = Math.hypot(P[0], P[1]);
		const lat = Math.atan2(P[2], p * (1 - 6.69437999014e-3));
		return [Math.atan2(P[1], P[0]) / D2R, lat / D2R];
	}

	// ---------- tiles ----------
	mesh(order, npix) {
		const key = order + "/" + npix;
		let m = this.meshes.get(key);
		if (m) { m.frame = this.frame; return m; }
		const { face, ix, iy } = cellOf(order, npix), s = 2 ** order, gl = this.gl;
		const pts = [];
		for (let r = 0; r <= SEG; r++) for (let q = 0; q <= SEG; q++) {
			const [lo, la] = faceToLonLat(face, (ix + q / SEG) / s, (iy + r / SEG) / s);
			pts.push(ecef(lo, la, 0));
		}
		const ctr = pts[(SEG / 2) * (SEG + 1) + SEG / 2];
		const data = new Float32Array(pts.length * 5);
		pts.forEach((p, i) => { data.set([p[0] - ctr[0], p[1] - ctr[1], p[2] - ctr[2], (i % (SEG + 1)) / SEG, Math.floor(i / (SEG + 1)) / SEG], i * 5); });
		const vao = gl.createVertexArray(), buf = gl.createBuffer();
		gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
		const ap = gl.getAttribLocation(this.prog, "a_pos"), au = gl.getAttribLocation(this.prog, "a_uv");
		gl.enableVertexAttribArray(ap); gl.vertexAttribPointer(ap, 3, gl.FLOAT, false, 20, 0);
		gl.enableVertexAttribArray(au); gl.vertexAttribPointer(au, 2, gl.FLOAT, false, 20, 12);
		gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo); gl.bindVertexArray(null);
		const samples = [0, SEG / 2, SEG].flatMap((r) => [0, SEG / 2, SEG].map((q) => pts[r * (SEG + 1) + q]));
		m = { vao, buf, ctr, samples, frame: this.frame, rect: [ix / s, iy / s, 1 / s] };
		this.meshes.set(key, m);
		if (this.meshes.size > 1500) this.evict(this.meshes, 1200, (v) => { gl.deleteBuffer(v.buf); gl.deleteVertexArray(v.vao); });
		return m;
	}
	evict(map, keep, drop) {
		const old = [...map.entries()].filter(([, v]) => v.frame < this.frame).sort((a, b) => a[1].frame - b[1].frame);
		for (let i = 0; i < old.length && map.size > keep; i++) { drop(old[i][1]); map.delete(old[i][0]); }
	}
	select(cam) {
		const out = [], maxO = this.maxViewOrder(), hor = Math.acos(Math.min(1, R_AUTH / (R_AUTH + cam.h)));
		const nadir = cam.up, here = lonLatToFace(this.view.lon, this.view.lat);
		const visit = (order, npix) => {
			const m = this.mesh(order, npix), c = cellOf(order, npix), s = 2 ** order;
			const inside = c.face === here.face && c.ix === Math.floor(here.x * s) && c.iy === Math.floor(here.y * s);
			if (!inside) {
				// near enough to the visible cap?
				const L = Math.hypot(...m.ctr), ang = Math.acos(Math.max(-1, Math.min(1, (m.ctr[0] * nadir[0] + m.ctr[1] * nadir[1] + m.ctr[2] * nadir[2]) / L)));
				if (ang > hor + 1.6 * tileSide(order) / R_AUTH) return;
				// all samples off the same side of the screen?
				const vs = m.samples.map((p) => this.toView(cam, p));
				const sx = vs.map((v) => v[0] * cam.f / cam.asp / -Math.min(v[2], -1e-3)), sy = vs.map((v) => v[1] * cam.f / -Math.min(v[2], -1e-3));
				if (vs.every((v) => v[2] < 0) && (sx.every((x) => x < -1) || sx.every((x) => x > 1) || sy.every((y) => y < -1) || sy.every((y) => y > 1))) return;
			}
			let split = order < 2;
			if (!split && order < maxO) {
				const sc = [0, 2, 6, 8].map((i) => this.toScreen(cam, this.toView(cam, m.samples[i])));
				if (inside && sc.some((p) => !p)) split = true;
				else if (sc.every((p) => p)) {
					const size = Math.max(Math.hypot(sc[0][0] - sc[3][0], sc[0][1] - sc[3][1]), Math.hypot(sc[1][0] - sc[2][0], sc[1][1] - sc[2][1])) / Math.SQRT2;
					split = size > TARGET;
				}
			}
			if (split) for (let i = 0; i < 4; i++) visit(order + 1, npix * 4 + i);
			else out.push({ order, npix, m });
		};
		for (let f = 0; f < 12; f++) visit(0, f);
		return out;
	}

	// ---------- textures ----------
	upload(img) {
		const gl = this.gl, tex = gl.createTexture();
		gl.bindTexture(gl.TEXTURE_2D, tex);
		gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
		gl.generateMipmap(gl.TEXTURE_2D);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		return tex;
	}
	request(list) {
		const b = this.bundle;
		if (!b) return;
		const want = list.filter((t) => !this.texs.has(t.order + "/" + t.npix) && !this.jobs.has(t.order + "/" + t.npix));
		for (const t of want.slice(0, Math.max(0, 12 - this.jobs.size))) {
			const key = t.order + "/" + t.npix;
			const job = b.paint(t.order, t.npix).then((img) => {
				if (this.bundle !== b) return;
				this.texs.set(key, { tex: img ? this.upload(img) : null, frame: this.frame });
				if (img?.close) img.close();
			}, (e) => { console.warn(key, e); if (this.bundle === b) this.texs.set(key, { tex: null, frame: this.frame, failed: true }); })
				.finally(() => { this.jobs.delete(key); this.redraw(); });
			this.jobs.set(key, job);
		}
	}

	draw() {
		this.dirty = false; this.frame++;
		const gl = this.gl, cv = this.canvas, dpr = Math.min(window.devicePixelRatio || 1, 2);
		const W = Math.round(cv.clientWidth * dpr), H = Math.round(cv.clientHeight * dpr);
		if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
		const cam = this.camera();
		const tiles = this.select(cam);
		this.tiles = tiles;
		gl.viewport(0, 0, W, H);
		gl.clearColor(0.04, 0.05, 0.08, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
		gl.enable(gl.DEPTH_TEST); gl.useProgram(this.prog);
		gl.uniformMatrix4fv(this.loc.u_proj, false, cam.proj);
		gl.uniformMatrix3fv(this.loc.u_rot, false, new Float32Array([cam.east[0], cam.north[0], cam.up[0], cam.east[1], cam.north[1], cam.up[1], cam.east[2], cam.north[2], cam.up[2]]));
		gl.uniform1f(this.loc.u_grid, this.grid ? 1 : 0); gl.uniform1i(this.loc.u_tex, 0);
		const base = this.bundle?.kind === "raster" ? [0.10, 0.20, 0.33] : this.bundle?.kind === "vector" && !this.bundle.cat.layers?.includes("earth") ? [0.86, 0.86, 0.84] : [0.66, 0.79, 0.88];
		gl.uniform3fv(this.loc.u_base, base);
		let pending = 0;
		// load the tiles nearest the middle of the screen first
		const mid = [W / 2, H / 2];
		const order = tiles.map((t) => { const p = this.toScreen(cam, this.toView(cam, t.m.ctr)); return { t, d: p ? Math.hypot(p[0] - mid[0], p[1] - mid[1]) : 1e9 }; }).sort((a, b) => a.d - b.d).map((e) => e.t);
		this.request(order);
		for (const t of tiles) {
			let k = t.order, n = t.npix, tx = this.texs.get(k + "/" + n);
			if (!tx) pending++;
			while (!tx && k > 0) { k--; n = Math.floor(n / 4); tx = this.texs.get(k + "/" + n); }
			if (tx) tx.frame = this.frame;
			if (tx?.tex) {
				const d = t.order - k, s = 2 ** d, c = cellOf(t.order, t.npix);
				gl.uniform4f(this.loc.u_uvr, (c.ix % s) / s, (c.iy % s) / s, 1 / s, 1 / s);
				gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tx.tex);
				gl.uniform1f(this.loc.u_has, 1);
			} else gl.uniform1f(this.loc.u_has, 0);
			const v = this.toView(cam, t.m.ctr);
			gl.uniform3f(this.loc.u_off, v[0], v[1], v[2]);
			gl.uniform3f(this.loc.u_rect, ...t.m.rect);
			gl.bindVertexArray(t.m.vao);
			gl.drawElements(gl.TRIANGLES, SEG * SEG * 6, gl.UNSIGNED_SHORT, 0);
		}
		gl.bindVertexArray(null);
		if (this.texs.size > 700) this.evict(this.texs, 500, (v) => v.tex && gl.deleteTexture(v.tex));
		this.onStatus?.({ tiles: tiles.length, pending, order: tiles.reduce((a, t) => Math.max(a, t.order), 0) });
	}

	/** where the faces' centres are on screen (for labels) */
	faceLabels() {
		const cam = this.camera(), dpr = cam.W / this.canvas.clientWidth, out = [];
		for (let f = 0; f < 12; f++) {
			const [lo, la] = faceToLonLat(f, 0.5, 0.5), P = ecef(lo, la, 0);
			if (P[0] * cam.C[0] + P[1] * cam.C[1] + P[2] * cam.C[2] < A * A * 0.98) continue;
			const p = this.toScreen(cam, this.toView(cam, P));
			if (p) out.push({ face: f, x: p[0] / dpr, y: p[1] / dpr });
		}
		return out;
	}
	tileAt(cx, cy) {
		const ll = this.pick(cx, cy);
		if (!ll) return null;
		const f = lonLatToFace(ll[0], ll[1]);
		const t = this.tiles.find((t) => { const c = cellOf(t.order, t.npix), s = 2 ** t.order; return c.face === f.face && c.ix === Math.floor(f.x * s) && c.iy === Math.floor(f.y * s); });
		return { lon: ll[0], lat: ll[1], face: f.face, tile: t && { order: t.order, npix: t.npix } };
	}
}

function program(gl, vs, fs) {
	const p = gl.createProgram();
	for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
		const s = gl.createShader(type);
		gl.shaderSource(s, src); gl.compileShader(s);
		if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
		gl.attachShader(p, s);
	}
	gl.linkProgram(p);
	if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
	return p;
}

export { nestOf };
