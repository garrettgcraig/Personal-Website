"""Checks which photos scripts/flickr_titles.py may rename, and that file names are kept."""
import json
import pathlib
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "scripts"))
import flickr_titles as ft


def photo(title="", description=""):
    return {"title": title, "description": description}


class Titles(unittest.TestCase):
    def test_what_counts_as_unnamed(self):
        for t in ["", " ", "IMG_5345", "_MG_0123", "img_5345.jpg", "DSC01234", "20170312_101112"]:
            self.assertTrue(ft.is_unnamed(t), t)
        for t in ["Felix Pie", "Cubs Win!", "img_2776pano", "Pier 39", "P. Smith"]:
            self.assertFalse(ft.is_unnamed(t), t)

    def test_own_titles_are_left_alone(self):
        self.assertIsNone(ft.new_text(photo("Felix Pie"), {"title": "Baseball player"}))

    def test_file_name_and_old_caption_are_kept(self):
        self.assertEqual(ft.new_text(photo("IMG_5345", "At the lake"), {"title": "Loon", "caption": "A loon."}),
                         ("Loon", "A loon.\n\nAt the lake\n\nOriginal file: IMG_5345"))

    def test_no_file_name_is_invented(self):
        self.assertEqual(ft.new_text(photo(), {"title": "Loon"}), ("Loon", ""))

    def run_apply(self, titles_now):
        folder = pathlib.Path(tempfile.mkdtemp())
        (folder / "b.json").write_text(json.dumps({"1": photo("IMG_1"), "2": photo("IMG_2")}))
        (folder / "t.json").write_text(json.dumps({"1": {"title": "One"}, "2": {"title": "Two"}}))
        sent = []

        def fake(env, method, post=False, **extra):
            if method == "flickr.photos.getInfo":
                return {"photo": {"title": {"_content": titles_now[extra["photo_id"]]}}}
            sent.append((extra["photo_id"], extra["title"], extra["description"]))

        with mock.patch.object(ft, "call", fake), mock.patch.object(ft.time, "sleep"):
            for _ in range(2):  # the second run must not repeat the first
                ft.cmd_apply({}, folder / "b.json", folder / "t.json", True)
            titles_now.update({"1": "One"})
            ft.cmd_undo({}, folder / "b.json", True)
        return sent

    def test_apply_resume_and_undo(self):
        sent = self.run_apply({"1": "IMG_1", "2": "Renamed by hand"})
        self.assertEqual(sent, [("1", "One", "Original file: IMG_1"), ("1", "IMG_1", "")])


if __name__ == "__main__":
    unittest.main()
