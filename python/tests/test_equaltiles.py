"""Checks the Python package against the JavaScript reference (tests/fixtures, made by tools/make-reader-fixture.mjs).
Run from the repository root:  python -m unittest discover -s python/tests
"""
import base64
import http.server
import json
import math
import os
import sys
import threading
import unittest
from array import array

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, ".."))
from equaltiles import hpxd, lonlat_to_nest, nest_to_lonlat, open_bundle  # noqa: E402
from equaltiles.reader import zxy_to_tile_id  # noqa: E402

FIX = os.path.join(HERE, "..", "..", "tests", "fixtures")
DEM = os.path.join(FIX, "dem") + os.sep
def _json(path):
    with open(path) as fh:
        return json.load(fh)


CROSS = _json(os.path.join(FIX, "crosscheck.json"))
WANT = _json(os.path.join(DEM, "expected.json"))


def f32(v):
    return None if v is None else array("f", [v])[0]


def same(a, b):
    return len(a) == len(b) and all((x is None and y != y) or (x is not None and x == y) for x, y in zip(a, b))


class Index(unittest.TestCase):
    def test_numbers_match_javascript(self):
        for c in CROSS["index"]:
            self.assertEqual(lonlat_to_nest(c["lon"], c["lat"], c["order"], c["ell"]), c["npix"], c)
            lon, lat = nest_to_lonlat(c["order"], c["npix"], c["ell"])
            self.assertAlmostEqual(lon, c["centre"][0], places=9)
            self.assertAlmostEqual(lat, c["centre"][1], places=9)

    def test_healpy(self):
        """On a sphere (MOON) the numbers are plain HEALPix: the same healpy 1.20 values as tests/healpix.mjs."""
        with open(os.path.join(FIX, "healpix-healpy.json")) as fh:
            ref = json.load(fh)
        n = 0
        for lon, lat, *pix in ref["points"]:
            for k, want in zip(ref["orders"], pix):
                self.assertEqual(lonlat_to_nest(lon, lat, k, "MOON"), want, (lon, lat, k))
                n += 1
        for k, npix, lon, lat in ref["centers"]:
            clon, clat = nest_to_lonlat(k, npix, "MOON")
            self.assertLess(abs(((clon - lon + 180) % 360) - 180), 1e-9)
            self.assertLess(abs(clat - lat), 1e-9)
        self.assertGreater(n, 100)

    def test_tile_ids(self):
        for z, x, y, i in [(0, 0, 0, 0), (1, 1, 0, 4), (3, 5, 2, 76), (12, 3000, 1234, 20220825), (20, 1000000, 777777, 1123692672086)]:
            self.assertEqual(zxy_to_tile_id(z, x, y), i)


class Hpxd(unittest.TestCase):
    def test_decoder_matches_javascript_bit_for_bit(self):
        for c in CROSS["hpxd"]:
            W = c["W"]
            root = hpxd.decode(base64.b64decode(c["root"]), None)
            self.assertTrue(same(c["rootHeights"], root), f"v{c['version']} root")
            if c["version"] >= 3:
                pred = hpxd.upsample_sub(root, c["sub"], c["gap"], W, c["unit"])
            else:
                pred = hpxd.upsample_quadrant(root, c["sub"], W, c["div"])
            self.assertTrue(same(c["pred"], pred), f"v{c['version']} prediction")
            child = hpxd.decode(base64.b64decode(c["child"]), pred)
            self.assertTrue(same(c["childHeights"], child), f"v{c['version']}{' mask' if c['mask'] else ''} child")


class Reader(unittest.TestCase):
    def check(self, src):
        b = open_bundle(src)
        self.assertEqual(b.orders, [0, 1, 3, 5])
        for p in WANT["probes"]:
            e = b.elevation(p["lon"], p["lat"], p["order"])
            self.assertEqual(e.order, p["from"], p)
            self.assertEqual(e.npix, p["npix"])
            self.assertEqual(e.pixel, p["pixel"], p)
        self.assertIsNone(b.elevation(-60, -30).height)

    def test_folder(self):
        self.check(DEM)

    def test_http(self):
        class H(http.server.SimpleHTTPRequestHandler):
            def __init__(s, *a, **k):
                super().__init__(*a, directory=DEM, **k)

            def log_message(s, *a):
                pass

            def send_head(s):  # Range support (SimpleHTTPRequestHandler has none)
                rng = s.headers.get("Range")
                path = s.translate_path(s.path)
                if not rng or not os.path.isfile(path):
                    return super().send_head()
                a, b = (int(v) for v in rng.split("=")[1].split("-"))
                with open(path, "rb") as fh:
                    data = fh.read()
                b = min(b, len(data) - 1)
                s.send_response(206)
                s.send_header("Content-Range", f"bytes {a}-{b}/{len(data)}")
                s.send_header("Content-Length", str(b - a + 1))
                s.end_headers()
                import io
                return io.BytesIO(data[a:b + 1])

        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            os.environ["NO_PROXY"] = os.environ["no_proxy"] = "127.0.0.1,localhost"
            self.check(f"http://127.0.0.1:{srv.server_address[1]}/")
        finally:
            srv.shutdown()
            srv.server_close()

    def test_bad_input(self):
        b = open_bundle(DEM)
        with self.assertRaises(ValueError):
            b.elevation(20, 95)
        self.assertEqual(b.elevation(138.7274 + 360, 35.3606).pixel, WANT["probes"][0]["pixel"])
        with self.assertRaises(ValueError):
            b.tile(8, 12 * 4**8)
        from equaltiles.__main__ import main
        import contextlib, io
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(main(["elevation", "20", "95", "--src", DEM]), 1)
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(main(["tile", DEM, "5", "0"]), 3)

    def test_refuses_geodetic(self):
        from equaltiles.reader import Bundle
        with self.assertRaises(ValueError):
            Bundle("x/", {"lat": "geodetic", "maxOrder": 1})


if __name__ == "__main__":
    unittest.main()
