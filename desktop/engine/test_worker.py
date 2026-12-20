"""Offline integration tests. Only remote metadata and HTTP bytes are stubbed."""
import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import jmcomic as jm
from PIL import Image

import worker


def sample_photo(photo_id, *args, **kwargs):
    return jm.JmPhotoDetail(
        photo_id=photo_id, name="第一章" if photo_id == "111" else "第二章",
        series_id=123, sort=1 if photo_id == "111" else 2, scramble_id="500",
        page_arr=["00001.png", "00002.gif"] if photo_id == "111" else ["00001.png"],
        data_original_domain="fixture.invalid", author="作者",
    )


def sample_album(_):
    return jm.JmAlbumDetail(
        album_id="123", name="../示例 📚", authors=["作者"], scramble_id="500",
        episode_list=[("222", "2", "第二章"), ("111", "1", "第一章")],
        page_count=3, pub_date="", update_date="", likes=0, views=0,
        comment_count=0, works=[], actors=[], tags=[],
    )


def sample_response(url, **kwargs):
    stream = io.BytesIO()
    with Image.new("RGB", (24, 24), "green") as image:
        image.save(stream, "GIF" if url.endswith(".gif") else "JPEG" if url.endswith(".jpg") else "PNG")
    return SimpleNamespace(status_code=200, content=stream.getvalue(), url=url)


class WorkerTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / "测试目录 📚"
        self.task = dict(id="123", kind="album", threads=3,
                         directory=str(self.root), format="jpg", client="api")
        # Disable API initialization and make all requests in-memory.
        self.patch(jm.JmApiClient, "after_init")
        self.albums = self.patch(jm.JmApiClient, "get_album_detail", side_effect=sample_album)
        self.photos = self.patch(jm.JmApiClient, "get_photo_detail", side_effect=sample_photo)
        self.requests = self.patch(jm.CurlCffiPostman, "get", side_effect=sample_response)
        self.patch(jm.CurlCffiPostman, "post", side_effect=AssertionError)
        self.patch(jm.JmModuleConfig, "FLAG_ENABLE_JM_LOG", new=False)

    def patch(self, target, attribute, **kwargs):
        obj = patch.object(target, attribute, **kwargs)
        self.addCleanup(obj.stop)
        return obj.start()

    def run_task(self, expected=0, cover_only=False, **changes):
        raw = json.dumps(self.task | changes, ensure_ascii=False).encode("utf-8")
        output = io.BytesIO()
        status = worker.main(["--cover-only"] if cover_only else [], io.BytesIO(raw + b"\n"), output)
        events = [json.loads(line) for line in output.getvalue().splitlines()]
        self.assertEqual(status, expected, events)
        self.assertEqual(events[-1]["type"], "error" if expected else "cover" if cover_only else "done")
        if expected:
            self.assertNotIn("done", [event["type"] for event in events])
        return events

    def test_album_and_resume(self):
        events = self.run_task()
        self.assertEqual(events[0], dict(type="meta", title="../示例 📚", author="作者", chapters=2))
        self.assertIn({"type": "cover"}, events[1:-1])
        self.assertTrue(worker.valid_image(self.root / "cover.jpg"))
        self.assertEqual(events[-1], dict(type="done", done=3, total=3))
        progress = [e for e in events if e["type"] == "progress"]
        self.assertEqual([e["done"] for e in progress], [0, 1, 2, 2, 3])
        self.assertEqual([progress[0]["chapter"], progress[-1]["chapter"]], ["第一章", "第二章"])
        first_page = self.root / "00001/00001.jpg"
        for path, fmt in ((first_page, "JPEG"), (self.root / "00001/00002.gif", "GIF"),
                          (self.root / "00002/00001.jpg", "JPEG")):
            with Image.open(path) as image:
                self.assertEqual(image.format, fmt)
        self.assertEqual(self.requests.call_count, 4)
        self.run_task()
        self.assertEqual(self.requests.call_count, 4)
        first_page.write_bytes(b"truncated")
        self.run_task()
        self.assertEqual(self.requests.call_count, 5)
        self.assertTrue(worker.valid_image(first_page))

    def test_cover_only_skips_album_lookup_and_uses_cache(self):
        for _ in range(2):
            self.assertEqual(self.run_task(cover_only=True), [{"type": "cover"}])
        self.requests.assert_called_once()
        self.assertTrue(self.requests.call_args.args[0].endswith("/media/albums/123_3x4.jpg"))
        self.albums.assert_not_called()
        self.photos.assert_not_called()
        self.assertEqual(list(self.root.iterdir()), [self.root / "cover.jpg"])
        (self.root / "cover.jpg").write_bytes(b"incomplete")
        self.run_task(cover_only=True)
        self.assertEqual(self.requests.call_count, 2)
        with Image.open(self.root / "cover.jpg") as img:
            self.assertEqual(img.format, "JPEG")

    def test_chapter_cover_uses_parent_id(self):
        self.run_task(cover_only=True, kind="photo", id="222")
        self.photos.assert_called_once_with("222", fetch_album=False, fetch_scramble_id=False)
        self.assertTrue(self.requests.call_args.args[0].endswith("/media/albums/123_3x4.jpg"))
        self.albums.assert_not_called()

    def test_cover_failure_does_not_block_content(self):
        def fail_cover(url, **kwargs):
            if "/media/albums/" in url:
                return SimpleNamespace(status_code=200, content=b"invalid", url=url)
            return sample_response(url, **kwargs)

        self.requests.side_effect = fail_cover
        events = self.run_task(expected=1, cover_only=True)
        self.assertEqual(len(events), 1)
        self.assertFalse(list(self.root.iterdir()))
        self.assertNotIn({"type": "cover"}, self.run_task())
        self.assertFalse((self.root / "cover.jpg").exists())

    def test_cover_rejects_symlink(self):
        self.root.mkdir()
        outside = self.root.parent / "outside.jpg"
        outside.write_bytes(b"untouched")
        try:
            (self.root / "cover.jpg").symlink_to(outside)
        except OSError:
            self.skipTest("OS does not allow creating symlinks")
        self.run_task(expected=1, cover_only=True)
        self.requests.assert_not_called()
        self.assertEqual(outside.read_bytes(), b"untouched")

    def test_single_chapter_and_formats(self):
        self.patch(jm.JmApiClient, "get_album_detail", return_value=sample_album(None))
        for fmt, suffix in (("original", "png"), ("png", "png"), ("webp", "webp")):
            with self.subTest(fmt=fmt):
                path = self.root / fmt
                events = self.run_task(kind="photo", id="222", format=fmt, directory=str(path))
                self.assertEqual(events[0]["chapters"], 1)
                self.assertEqual(events[-1]["done"], 1)
                with Image.open(path / f"00001/00001.{suffix}") as image:
                    self.assertEqual(image.format, suffix.upper())

    def test_html_has_timeout_on_lookup_and_download(self):
        def lookup(requests):
            self.assertEqual(requests.transport.get_meta_data("timeout"), worker.TIMEOUT)
            return "fixture.invalid"

        self.patch(jm.JmModuleConfig, "get_html_domain", side_effect=lookup)
        self.patch(jm.JmHtmlClient, "get_album_detail", side_effect=sample_album)
        self.patch(jm.JmHtmlClient, "get_photo_detail", side_effect=sample_photo)
        self.assertEqual(worker.create_client("html").get_meta_data("timeout"), worker.TIMEOUT)
        self.run_task(client="html")

    def test_repeated_html_redirects_are_bounded(self):
        redirect = SimpleNamespace(status_code=301, headers={"Location": "https://fixture.invalid/"})
        self.requests.side_effect = [redirect] * 10
        self.run_task(expected=1, client="html")
        self.assertLessEqual(self.requests.call_count, 5)

    def test_transparent_image_to_jpg(self):
        self.patch(jm.JmApiClient, "get_album_detail", return_value=sample_album(None))
        stream = io.BytesIO()
        with Image.new("RGBA", (8, 8), (0, 0, 0, 0)) as image:
            image.save(stream, "PNG")
        self.requests.side_effect = None
        self.requests.return_value = SimpleNamespace(status_code=200, content=stream.getvalue())
        self.run_task(kind="photo", id="222")
        with Image.open(self.root / "00001/00001.jpg") as image:
            self.assertEqual(image.getpixel((0, 0)), (255, 255, 255))

    def test_failed_page_no_partial_file_and_resume(self):
        def fail_second(url, **kwargs):
            if url.endswith(".gif"):
                raise TimeoutError("private-url")
            return sample_response(url, **kwargs)

        self.requests.side_effect = fail_second
        error = self.run_task(expected=1, threads=1)[-1]["message"]
        self.assertNotIn("private-url", error)
        self.assertIn("网络", error)
        self.assertEqual(self.requests.call_count, 5)  # Cover, first page, second page + two retries.
        self.assertEqual([f.name for f in (self.root / "00001").iterdir()], ["00001.jpg"])
        self.requests.side_effect = sample_response
        self.run_task()
        self.assertEqual(self.requests.call_count, 7)

    def test_reject_invalid_bytes(self):
        self.requests.return_value = SimpleNamespace(status_code=200, content=b"not an image")
        self.requests.side_effect = None
        self.run_task(expected=1, format="original")
        self.assertEqual(list((self.root / "00001").iterdir()), [])

    def test_no_empty_chapter_success(self):
        photo = sample_photo("111")
        photo.page_arr = []
        self.photos.side_effect = None
        self.photos.return_value = photo
        self.run_task(expected=1)
        self.requests.assert_called_once()
        self.assertIn("/media/albums/", self.requests.call_args.args[0])

    def test_bad_input_never_starts_network(self):
        for params in (dict(id="../3"), dict(directory="relative"), dict(threads=True),
                       dict(threads=0), dict(threads=17), dict(client="other"),
                       dict(kind="invalid"), dict(format="exe")):
            with self.subTest(params=params):
                self.run_task(expected=1, **params)
        self.requests.assert_not_called()
        self.assertFalse(self.root.exists())

    def test_symlink_must_not_write_outside_task(self):
        self.root.mkdir()
        outside = self.root.parent / "outside"
        outside.mkdir()
        try:
            (self.root / "00001").symlink_to(outside, target_is_directory=True)
        except OSError:
            self.skipTest("OS does not allow creating symlinks")
        self.run_task(expected=1)
        self.assertFalse(list(outside.iterdir()))
        self.requests.assert_called_once()
        self.assertIn("/media/albums/", self.requests.call_args.args[0])


if __name__ == "__main__":
    unittest.main()
