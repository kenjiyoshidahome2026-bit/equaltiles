import { Globe } from "./globe.js";
import { demLegend, openBundle } from "./sources.js";
import { stats } from "./pmtiles.js";
import { FACE_NAMES, R_AUTH, tileSide } from "./hpx.js";

const HF = "https://huggingface.co/datasets/KenjiYoshida/";
const body = (name, label) => ({ label, url: HF + `equaltiles-${name}/resolve/main/`, group: "Moon and planets" });
export const PRESETS = {
	sentinel2: { label: "Sentinel-2 imagery", url: HF + "equaltiles-sentinel2/resolve/main/", group: "Earth" },
	osm: { label: "OpenStreetMap base map (+ buildings from Norder 12)", url: HF + "equaltiles-osm-mlt/resolve/main/", overlays: [HF + "equaltiles-osm/resolve/main/"], group: "Earth" },
	"osm-mvt": { label: "OpenStreetMap base map and buildings (MVT)", url: HF + "equaltiles-osm-mvt/resolve/main/", group: "Earth" },
	dem: { label: "Elevation", url: HF + "equaltiles-dem/resolve/main/", group: "Earth" },
	moon: body("moon-color", "Moon"),
	"moon-dem": body("moon-dem", "Moon elevation"),
	mars: body("mars-color", "Mars"),
	"mars-dem": body("mars-dem", "Mars elevation"),
	mercury: body("mercury-color", "Mercury"),
	"mercury-dem": body("mercury-dem", "Mercury elevation"),
	venus: body("venus-color", "Venus (radar)"),
	"venus-dem": body("venus-dem", "Venus elevation"),
};

const $ = (id) => document.getElementById(id);
const canvas = $("map"), status = $("status"), info = $("info"), labels = $("labels"), sel = $("bundle"), custom = $("custom");
let last = { tiles: 0, pending: 0, order: 0 };
const globe = new Globe(canvas, (s) => { last = s; showStatus(); placeLabels(); showHint(); });
function showHint() {
	const b = globe.bundle, hint = $("hint");
	hint.hidden = !b || last.order >= b.minOrder;
	if (!hint.hidden) hint.textContent = `This bundle starts at Norder ${b.minOrder}: zoom in to see it.`;
}

{
	const groups = new Map();
	for (const [id, p] of Object.entries(PRESETS)) {
		let g = groups.get(p.group);
		if (!g) { g = document.createElement("optgroup"); g.label = p.group; groups.set(p.group, g); sel.append(g); }
		g.append(new Option(p.label, id));
	}
}
sel.add(new Option("Other bundle (URL)…", "custom"));

// ---------- URL state: ?src=<preset or URL>&grid=1#lon/lat/height
const q = new URLSearchParams(location.search);
const h0 = location.hash.slice(1).split("/").map(Number);
if (h0.length === 3 && h0.every(Number.isFinite)) Object.assign(globe.view, { lon: h0[0], lat: h0[1], h: h0[2] });
globe.setGrid(q.get("grid") === "1");
$("grid").checked = globe.grid;
let src = q.get("src") || "osm";
if (src === "buildings") src = "osm";   // the buildings-only choice was folded into the base map (2026-12-25)
if (PRESETS[src]) sel.value = src; else { sel.value = "custom"; custom.value = src; custom.hidden = false; }

window.addEventListener("hashchange", () => {   // #lon/lat/height typed into the address bar
	const h = location.hash.slice(1).split("/").map(Number);
	if (h.length === 3 && h.every(Number.isFinite)) { Object.assign(globe.view, { lon: h[0], lat: h[1], h: Math.max(globe.minHeight(), h[2]) }); globe.redraw(); }
});

function saveUrl() {
	const u = new URL(location.href);
	u.search = ""; u.searchParams.set("src", sel.value === "custom" ? custom.value : sel.value);
	if (globe.grid) u.searchParams.set("grid", "1");
	const v = globe.view;
	u.hash = `${v.lon.toFixed(5)}/${v.lat.toFixed(5)}/${Math.round(v.h)}`;
	history.replaceState(null, "", u);
}

// ---------- height legend (elevation bundles only)
// Earth: the stops are spaced evenly along the bar (the ramp is not linear); other bodies: one linear ramp
function showLegend(b) {
	const box = $("legend");
	box.hidden = b.kind !== "raster-dem";
	if (box.hidden) return;
	const L = demLegend(b.body), lo = L.stops[0][0], hi = L.stops[L.stops.length - 1][0];
	const at = (h) => {
		if (!L.even) return (h - lo) / (hi - lo);
		const s = L.stops, n = s.length - 1;
		for (let i = 1; i <= n; i++) if (h <= s[i][0]) return (i - 1 + (h - s[i - 1][0]) / (s[i][0] - s[i - 1][0])) / n;
		return 1;
	};
	box.innerHTML = "";
	const title = document.createElement("div"); title.className = "lt"; title.textContent = `Elevation (m above ${L.ref})`;
	const bar = document.createElement("div"); bar.className = "bar";
	bar.style.background = `linear-gradient(to right, ${L.stops.map(([h, c]) => `${c} ${(at(h) * 100).toFixed(2)}%`).join(", ")})`;
	const ticks = document.createElement("div"); ticks.className = "ticks";
	for (const h of L.ticks) {
		const t = document.createElement("span"); t.textContent = h.toLocaleString("en-US").replace("-", "\u2212"); t.style.left = (at(h) * 100).toFixed(2) + "%"; ticks.append(t);
	}
	box.append(title, bar, ticks);
}

async function load() {
	const url = sel.value === "custom" ? custom.value.trim() : PRESETS[sel.value].url;
	if (!url) return;
	info.textContent = "Loading index.json…";
	try {
		const b = await openBundle(url);
		const ov = sel.value === "custom" ? [] : PRESETS[sel.value].overlays ?? [];
		b.overlays = await Promise.all(ov.map((u) => openBundle(u)));
		globe.setBundle(b);
		const c = b.cat;
		info.innerHTML = "";
		const line = (t) => { const d = document.createElement("div"); d.textContent = t; info.append(d); };
		line(`${b.kind === "vector" ? "Vector (" + (c.format ?? "mvt").toUpperCase() + "): " + (c.layers ?? []).join(", ") : b.kind === "raster" ? "Images (" + (c.format ?? "") + ")" : "Elevation (" + (c.format ?? "") + ")"}`);
		line(`Norder ${b.orders.join(", ")} · ${c.tiles ? fmtCount(c.tiles) + " tiles · " : ""}${c.bytes ? fmtBytes(c.bytes) : ""}`);
		for (const o of b.overlays) line(`+ ${(o.cat.layers ?? []).join(", ")} from Norder ${o.minOrder}`);
		showLegend(b);
		if (b.attribution) { const a = document.createElement("div"); a.className = "attr"; a.textContent = b.attribution; info.append(a); }
		// a bundle that starts below Norder 2 shows on the whole globe (the view always splits to Norder 2); one that starts finer is brought into view
		globe.view.h = Math.max(b.minOrder > 2 ? Math.min(globe.view.h, globe.heightForOrder(b.minOrder)) : globe.view.h, globe.minHeight());
		saveUrl();
	} catch (e) {
		info.textContent = "Could not open the bundle: " + e.message;
		console.error(e);
	}
}

sel.addEventListener("change", () => { custom.hidden = sel.value !== "custom"; if (sel.value !== "custom") load(); else custom.focus(); });
custom.addEventListener("change", load);
$("grid").addEventListener("change", (e) => { globe.setGrid(e.target.checked); saveUrl(); placeLabels(); });

// ---------- status line
let cursor = null;
function showStatus() {
	const v = globe.view;
	const parts = [`${v.lat.toFixed(4)}°, ${v.lon.toFixed(4)}°`, `height ${fmtM(v.h)}`, `Norder ≤ ${last.order}`, `${last.tiles} tiles${last.pending ? ` (${last.pending} loading)` : ""}`, `${stats.requests} requests · ${(stats.bytes / 1e6).toFixed(1)} MB`];
	if (cursor?.tile) parts.push(`under cursor: ${FACE_NAMES[cursor.face]} · Norder ${cursor.tile.order} · npix ${cursor.tile.npix} · ${fmtM(tileSide(cursor.tile.order))} tile`);
	status.textContent = parts.join("  |  ");
}
// 1,234 / 56.7 K / 1.23 M tiles; 850 KB / 12.3 MB / 4.5 GB, so a small bundle never reads as 0
const fmtCount = (n) => (n >= 1e6 ? (n / 1e6).toFixed(2) + " M" : n >= 1e5 ? (n / 1e3).toFixed(0) + " K" : n.toLocaleString("en-US"));
const fmtBytes = (b) => (b >= 1e9 ? (b / 1e9).toFixed(1) + " GB" : b >= 1e6 ? (b / 1e6).toFixed(1) + " MB" : Math.max(1, Math.round(b / 1e3)) + " KB");
const fmtM = (m) => (m >= 10000 ? (m / 1000).toFixed(0) + " km" : m >= 1000 ? (m / 1000).toFixed(1) + " km" : m.toFixed(0) + " m");
setInterval(showStatus, 500);

function placeLabels() {
	labels.innerHTML = "";
	if (!globe.grid) return;
	for (const l of globe.faceLabels()) {
		const d = document.createElement("div");
		d.className = "face"; d.textContent = FACE_NAMES[l.face];
		d.style.left = l.x + "px"; d.style.top = l.y + "px";
		labels.append(d);
	}
}

// ---------- moving: drag to pan, wheel / pinch / double-click to zoom (always looking straight down)
const ptr = new Map();
let saveTimer = 0;
const moved = () => { globe.redraw(); clearTimeout(saveTimer); saveTimer = setTimeout(saveUrl, 300); };
function pan(dx, dy) {
	const v = globe.view, mpp = (2 * v.h * Math.tan(20 * Math.PI / 180)) / canvas.clientHeight, R = R_AUTH;
	const k = Math.min(mpp / R, 0.02);   // radians per pixel
	v.lat = Math.max(-89.9, Math.min(89.9, v.lat + (dy * k * 180) / Math.PI));
	v.lon = ((v.lon - (dx * k * 180) / Math.PI / Math.max(0.05, Math.cos((v.lat * Math.PI) / 180)) + 540) % 360) - 180;
	moved();
}
function zoom(f, cx, cy) {
	const v = globe.view, before = cx != null ? globe.pick(cx, cy) : null;
	v.h = Math.max(globe.minHeight(), Math.min(6.3 * R_AUTH, v.h * f));
	const after = cx != null ? globe.pick(cx, cy) : null;
	if (before && after && v.h < 5e6) {
		v.lat = Math.max(-89.9, Math.min(89.9, v.lat + before[1] - after[1]));
		let d = before[0] - after[0]; if (d > 180) d -= 360; if (d < -180) d += 360;
		v.lon = ((v.lon + d + 540) % 360) - 180;
	}
	moved();
}
canvas.addEventListener("pointerdown", (e) => { canvas.setPointerCapture(e.pointerId); ptr.set(e.pointerId, [e.offsetX, e.offsetY]); });
canvas.addEventListener("pointermove", (e) => {
	const p = ptr.get(e.pointerId);
	if (!p) { cursor = globe.tileAt(e.offsetX, e.offsetY); return; }
	if (ptr.size === 1) pan(e.offsetX - p[0], e.offsetY - p[1]);
	else if (ptr.size === 2) {
		const [a, b] = [...ptr.values()], other = a === p ? b : a;
		const d0 = Math.hypot(p[0] - other[0], p[1] - other[1]), d1 = Math.hypot(e.offsetX - other[0], e.offsetY - other[1]);
		if (d0 > 0 && d1 > 0) zoom(d0 / d1, (e.offsetX + other[0]) / 2, (e.offsetY + other[1]) / 2);
	}
	ptr.set(e.pointerId, [e.offsetX, e.offsetY]);
});
const up = (e) => ptr.delete(e.pointerId);
canvas.addEventListener("pointerup", up); canvas.addEventListener("pointercancel", up);
canvas.addEventListener("wheel", (e) => { e.preventDefault(); zoom(Math.exp(e.deltaY * (e.deltaMode ? 0.05 : 0.002)), e.offsetX, e.offsetY); }, { passive: false });
canvas.addEventListener("dblclick", (e) => zoom(e.shiftKey ? 2 : 0.5, e.offsetX, e.offsetY));
addEventListener("keydown", (e) => {
	if (e.target instanceof HTMLInputElement) return;
	const s = 60;
	if (e.key === "+" || e.key === "=") zoom(0.7); else if (e.key === "-") zoom(1 / 0.7);
	else if (e.key === "ArrowLeft") pan(s, 0); else if (e.key === "ArrowRight") pan(-s, 0);
	else if (e.key === "ArrowUp") pan(0, s); else if (e.key === "ArrowDown") pan(0, -s);
	else if (e.key === "g") { $("grid").checked = !globe.grid; globe.setGrid(!globe.grid); saveUrl(); placeLabels(); }
});

window.viewer = { globe, stats, load };   // for the console
load();
