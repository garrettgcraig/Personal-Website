"""Checks that the gallery refresh never publishes private photos or links to originals."""
import importlib.util
import json
import os
import pathlib
import subprocess
import sys
import unittest
from unittest import mock

SCRIPTS = pathlib.Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))
SIGN_IN = {"FLICKR_API_SECRET": "s", "FLICKR_OAUTH_TOKEN": "t", "FLICKR_OAUTH_TOKEN_SECRET": "ts"}


def load(env):
    base = {k: "" for k in SIGN_IN}
    with mock.patch.dict(os.environ, {"FLICKR_API_KEY": "k", **base, **env}):
        spec = importlib.util.spec_from_file_location("flickr_to_json", SCRIPTS / "flickr_to_json.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
    return module


def reply(photos):
    r = mock.Mock()
    r.json.return_value = {"stat": "ok", "photoset": {"photo": photos}}
    return r


# What Flickr shows a stranger once downloads are restricted: 1024px at most.
ANON = {"id": "1", "url_l": "https://x/1_l.jpg", "width_l": 1024, "height_l": 683, "url_z": "https://x/1_z.jpg"}
OWNER = {**ANON, "url_h": "https://x/1_h.jpg", "width_h": 1600, "height_h": 1067,
         "url_o": "https://x/1_o.jpg", "width_o": 5472, "height_o": 3648}
PRIVATE = {**OWNER, "id": "2"}


class Refresh(unittest.TestCase):
    def test_signed_in_gets_sizes_but_only_for_public_photos(self):
        mod = load(SIGN_IN)
        with mock.patch.object(mod.requests, "get", return_value=reply([ANON])), \
             mock.patch.object(mod, "signed_get", return_value=reply([PRIVATE, OWNER])):
            photos = mod.get_album_photos("a")
        self.assertEqual([p["id"] for p in photos], ["1"])
        self.assertEqual(photos[0]["display_url"], "https://x/1_h.jpg")
        self.assertEqual((photos[0]["width"], photos[0]["print_px"]), (1600, 5472))
        self.assertNotIn("_o.jpg", json.dumps(photos))

    def test_anonymous_still_works(self):
        mod = load({})
        with mock.patch.object(mod.requests, "get", return_value=reply([ANON])), \
             mock.patch.object(mod, "signed_get", side_effect=AssertionError("must not sign")):
            photos = mod.get_album_photos("a")
        self.assertEqual(photos[0]["display_url"], "https://x/1_l.jpg")
        self.assertIsNone(photos[0]["print_px"])

    def test_half_finished_sign_in_stops(self):
        env = {**os.environ, "FLICKR_API_KEY": "k", **SIGN_IN, "FLICKR_API_SECRET": ""}
        run = subprocess.run([sys.executable, str(SCRIPTS / "flickr_to_json.py")],
                             env=env, capture_output=True, text=True)
        self.assertEqual(run.returncode, 1)
        self.assertIn("FLICKR_API_SECRET", run.stdout)


if __name__ == "__main__":
    unittest.main()
