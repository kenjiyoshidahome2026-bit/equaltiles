// HEALPix NESTED math for the viewer (SPEC.md sections 1-5), authalic latitude on WGS84.
// Plain JavaScript, no dependencies. The index math follows lib/healpix.ts.

const D2R = Math.PI / 180, R2D = 180 / Math.PI;
const JRLL = [2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4], JPLL = [1, 3, 5, 7, 0, 2, 4, 6, 1, 3, 5, 7];

// WGS84
export const A = 6378137, F = 1 / 298.257223563, E2 = F * (2 - F);
/** Radius of the sphere with the ellipsoid's area (m) */
export const R_AUTH = 6371007.181;

// Authalic latitude as a sine series (coefficients of the definition, Snyder 1987 eq. 3-11, 3-12; error below 1 µm).
const FWD = [-0.0022392098386785, 0.0000021308606512693746, -2.5592576170105476e-9, 3.3701305628530044e-12];
const INV = [0.0022392089963541137, 0.000002883197804937909, 5.086220665351937e-9, 1.0201876552175052e-11];
const ser = (c, a) => {
	const s2 = Math.sin(2 * a), c2 = Math.cos(2 * a), s4 = 2 * s2 * c2, c4 = 1 - 2 * s2 * s2, s6 = s4 * c2 + c4 * s2, s8 = 2 * s4 * c4;
	return a + c[0] * s2 + c[1] * s4 + c[2] * s6 + c[3] * s8;
};
/** geodetic latitude (rad) -> authalic latitude (rad) */
export const authalic = (phi) => ser(FWD, phi);
/** authalic latitude (rad) -> geodetic latitude (rad) */
export const geodetic = (xi) => ser(INV, xi);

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
