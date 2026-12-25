// HEALPix NESTED math for the viewer (SPEC.md sections 1-5), authalic latitude on the body's ellipsoid (WGS84 by default).
// Plain JavaScript, no dependencies. The index math follows lib/healpix.ts.

const D2R = Math.PI / 180, R2D = 180 / Math.PI;
const JRLL = [2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4], JPLL = [1, 3, 5, 7, 0, 2, 4, 6, 1, 3, 5, 7];

// The body: WGS84 (GRS80 is the same Earth to 0.1 mm), the Moon, Mars, Mercury and Venus (the names a bundle's index.json uses).
// Spheres have authalic = geodetic latitude. Values as in ortho-earth's ellipsoid.ts (IAU 2015 for the other bodies).
export const BODIES = {
	WGS84: { a: 6378137, b: 6378137 * (1 - 1 / 298.257223563), name: "Earth" },
	GRS80: { a: 6378137, b: 6378137 * (1 - 1 / 298.257222101), name: "Earth" },
	MOON: { a: 1737400, b: 1737400, name: "Moon" },
	MARS: { a: 3396190, b: 3376200, name: "Mars" },
	MERCURY: { a: 2439400, b: 2439400, name: "Mercury" },
	VENUS: { a: 6051800, b: 6051800, name: "Venus" },
};
/** The body key of an index.json ellipsoid name ("WGS84" when it has none), or null */
export function bodyKey(name) {
	if (name == null) return "WGS84";
	const k = String(name).toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^IAU/, "").replace(/2015$/, "");
	return BODIES[k] ? k : null;
}
export let A = 0, F = 0, E2 = 0, R_AUTH = 0, BODY = "WGS84";
let E = 0, QP = 2;
const q = (s) => E === 0 ? 2 * s : (1 - E2) * (s / (1 - E2 * s * s) - Math.log((1 - E * s) / (1 + E * s)) / (2 * E));
/** Switch every function here to another body (a bundle's index.json ellipsoid) */
export function setBody(key) {
	const b = BODIES[key]; if (!b) throw new Error(`unknown body ${key}`);
	BODY = key; A = b.a; F = 1 - b.b / b.a; E2 = F * (2 - F); E = Math.sqrt(E2); QP = q(1);
	R_AUTH = A * Math.sqrt(QP / 2);
}
setBody("WGS84");

// Authalic latitude from its definition (Snyder 1987 eq. 3-11, 3-12); the inverse by Newton's method (converges to 1e-15 in 3-4 steps)
/** geodetic latitude (rad) -> authalic latitude (rad) */
export const authalic = (phi) => E === 0 ? phi : Math.asin(Math.max(-1, Math.min(1, q(Math.sin(phi)) / QP)));
/** authalic latitude (rad) -> geodetic latitude (rad) */
export function geodetic(xi) {
	if (E === 0 || Math.abs(xi) >= Math.PI / 2) return xi;
	const t = QP * Math.sin(xi); let phi = xi;
	for (let i = 0; i < 8; i++) {
		const s = Math.sin(phi), c = Math.cos(phi), w = 1 - E2 * s * s;
		const d = (w * w / (2 * c)) * (t / (1 - E2) - s / w + Math.log((1 - E * s) / (1 + E * s)) / (2 * E));
		phi += d; if (Math.abs(d) < 1e-15) break;
	}
	return phi;
}

// 13 bits spread to every other bit (numbers exceed 32 bits, so the high part is spread separately)
const spread13 = (v) => { v = (v | (v << 8)) & 0x00ff00ff; v = (v | (v << 4)) & 0x0f0f0f0f; v = (v | (v << 2)) & 0x33333333; return (v | (v << 1)) & 0x55555555; };
const squash26 = (v) => { v &= 0x55555555; v = (v | (v >> 1)) & 0x33333333; v = (v | (v >> 2)) & 0x0f0f0f0f; v = (v | (v >> 4)) & 0x00ff00ff; return (v | (v >> 8)) & 0x1fff; };
const P26 = 0x4000000;
export function interleave(ix, iy) {
	return (spread13(ix >>> 13) | (spread13(iy >>> 13) << 1)) * P26 + (spread13(ix & 0x1fff) | (spread13(iy & 0x1fff) << 1));
}
export function deinterleave(n) {
	const lo = n % P26, hi = Math.floor(n / P26);
	return [squash26(lo) | (squash26(hi) << 13), squash26(lo >>> 1) | (squash26(hi >>> 1) << 13)];
}
export const nestOf = (order, face, ix, iy) => face * 4 ** order + interleave(ix, iy);
export function cellOf(order, npix) {
	const per = 4 ** order, face = Math.floor(npix / per), [ix, iy] = deinterleave(npix - face * per);
	return { face, ix, iy };
}

/** face, (x, y) in [0,1) -> [z, phi] (healpix_base xyf2loc) */
function xyfToLoc(face, x, y) {
	const jr = JRLL[face] - x - y;
	let nr, z;
	if (jr < 1) { nr = jr; z = 1 - nr * nr / 3; } else if (jr > 3) { nr = 4 - jr; z = nr * nr / 3 - 1; } else { nr = 1; z = (2 - jr) * 2 / 3; }
	let t = JPLL[face] * nr + x - y;
	if (t < 0) t += 8 * nr; if (t >= 8 * nr) t -= 8 * nr;
	return [z, nr < 1e-15 ? 0 : (Math.PI / 4) * t / nr];
}
/** [z, phi] -> face, (x, y) (healpix_base loc2pix, continuous) */
function locToXYF(z, phi) {
	const za = Math.abs(z);
	let tt = (phi * 2 / Math.PI) % 4; if (tt < 0) tt += 4;
	let face, x, y;
	if (za <= 2 / 3) {
		const jP = 0.5 + tt - 0.75 * z, jM = 0.5 + tt + 0.75 * z, ifp = Math.floor(jP), ifm = Math.floor(jM);
		face = ifp === ifm ? (ifp | 4) : ifp < ifm ? ifp : ifm + 8;
		x = jM - ifm; y = 1 - (jP - ifp);
	} else {
		const ntt = Math.min(3, Math.floor(tt)), tp = tt - ntt, tmp = Math.sqrt(3 * (1 - za));
		const jP = tp * tmp, jM = (1 - tp) * tmp;
		if (z > 0) { face = ntt; x = 1 - jM; y = 1 - jP; } else { face = ntt + 8; x = jP; y = jM; }
	}
	return { face: face % 12, x: Math.min(Math.max(x, 0), 1 - 1e-15), y: Math.min(Math.max(y, 0), 1 - 1e-15) };
}

/** face coordinates -> [lon, lat] in radians (lat is geodetic) */
export function faceToLonLat(face, x, y) {
	const [z, phi] = xyfToLoc(face, x, y);
	const xi = Math.asin(Math.max(-1, Math.min(1, z)));
	return [phi > Math.PI ? phi - 2 * Math.PI : phi, geodetic(xi)];
}
/** [lon, lat] in degrees (geodetic) -> { face, x, y } */
export function lonLatToFace(lon, lat) {
	let phi = (lon * D2R) % (2 * Math.PI); if (phi < 0) phi += 2 * Math.PI;
	return locToXYF(Math.sin(authalic(Math.max(-90, Math.min(90, lat)) * D2R)), phi);
}

/** lon, lat in radians, height in m -> ECEF [x, y, z] (m) */
export function ecef(lon, lat, h = 0, out = [0, 0, 0]) {
	const s = Math.sin(lat), c = Math.cos(lat), n = A / Math.sqrt(1 - E2 * s * s);
	out[0] = (n + h) * c * Math.cos(lon); out[1] = (n + h) * c * Math.sin(lon); out[2] = (n * (1 - E2) + h) * s;
	return out;
}
/** ECEF -> [lon, lat] in degrees (Bowring, enough for picking) */
export function ecefToLonLat(x, y, z) {
	const p = Math.hypot(x, y), b = A * (1 - F), ep2 = (A * A - b * b) / (b * b), th = Math.atan2(z * A, p * b);
	const lat = Math.atan2(z + ep2 * b * Math.sin(th) ** 3, p - E2 * A * Math.cos(th) ** 3);
	return [Math.atan2(y, x) * R2D, lat * R2D];
}

/** side of a tile of this order as a square of the same area (m) */
export const tileSide = (order) => R_AUTH * Math.sqrt(Math.PI / 3) / 2 ** order;

export const FACE_NAMES = ["N0", "N1", "N2", "N3", "E0", "E1", "E2", "E3", "S0", "S1", "S2", "S3"];
