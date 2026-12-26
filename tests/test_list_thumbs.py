"""Tests for the optimized list-cover step."""

import io
import json
import os

from PIL import Image

from scraper.list_thumbs import build_list_thumbs, cover_url, list_order


def _write(dir_path, name, data):
    dir_path.mkdir(parents=True, exist_ok=True)
    (dir_path / name).write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")


def _png(width=800, height=1000) -> bytes:
    # Noise: large as PNG, so the WebP copy is always the smaller one.
    img = Image.frombytes("RGB", (width, height), os.urandom(width * height * 3))
    out = io.BytesIO()
    img.save(out, "PNG")
    return out.getvalue()


def test_list_order_mirrors_the_guides_view():
    official = [
        {"deck_id": "o-new", "date": "2026-12-01"},
        {"deck_id": "o-old", "date": "2026-01-01"},
    ]
    tier = [
        {"deck_id": "t2", "date": "2026-06-01", "tier": 2, "url": "https://g/a/"},
        {"deck_id": "t1", "date": "2026-06-01", "tier": 1, "url": "https://g/b/"},
    ]
    guides = [
        {"deck_id": "g-dup", "date": "2026-11-01", "url": "https://g/a/"},  # already listed as a tier deck
        {"deck_id": "g-same-day", "date": "2026-12-01", "url": "https://g/c/"},
        {"deck_id": "g-undated", "url": "https://g/d/"},
    ]

    order = [d["deck_id"] for d in list_order(tier, guides, official)]

    # Newest first; same date -> lower tier first, then officials before guides.
    assert order == ["o-new", "g-same-day", "t1", "t2", "o-old", "g-undated"]


def test_cover_url_skips_dead_hosts():
    assert cover_url({"thumb": "https://x/t.png", "oshi_image": "https://x/o.png"}) == "https://x/t.png"
    assert cover_url({"deck_image": "https://www.holocardstrategy.jp/d.png", "oshi_image": "https://x/o.png"}) == "https://x/o.png"
    assert cover_url({"deck_image": "https://www.holocardstrategy.jp/d.png"}) is None


def test_builds_webp_copies_for_the_first_covers_only(tmp_path):
    official = [
        {"deck_id": f"o{i}", "date": f"2026-12-0{9 - i}", "oshi_image": f"https://img.example/{i}.png"}
        for i in range(4)
    ]
    _write(tmp_path, "official_index.json", official)
    _write(tmp_path, "decks_index.json", [])
    _write(tmp_path, "guides_index.json", [])
    stale = tmp_path / "thumbs" / "0123456789abcdef.webp"
    stale.parent.mkdir(parents=True, exist_ok=True)
    stale.write_bytes(b"old")
    fetched = []

    def fetch(url):
        fetched.append(url)
        return _png()

    mapping = build_list_thumbs(tmp_path, fetch=fetch, count=2)

    assert list(mapping) == ["https://img.example/0.png", "https://img.example/1.png"]
    assert fetched == list(mapping)
    assert json.loads((tmp_path / "thumbs.json").read_text(encoding="utf-8")) == mapping
    for local in mapping.values():
        assert local.startswith("data/thumbs/") and local.endswith(".webp")
        with Image.open(tmp_path / "thumbs" / local.split("/")[-1]) as img:
            assert img.format == "WEBP"
            assert img.size == (640, 800)  # downscaled to THUMB_WIDTH, aspect kept
    assert not stale.exists()

    # A second run reuses the files (same URL -> same name) without downloading.
    fetched.clear()
    assert build_list_thumbs(tmp_path, fetch=fetch, count=2) == mapping
    assert fetched == []


def test_a_cover_that_cannot_be_fetched_is_left_out(tmp_path):
    official = [
        {"deck_id": "ok", "date": "2026-12-02", "oshi_image": "https://img.example/ok.png"},
        {"deck_id": "down", "date": "2026-12-01", "oshi_image": "https://img.example/down.png"},
        {"deck_id": "junk", "date": "2026-11-30", "oshi_image": "https://img.example/junk.png"},
    ]
    _write(tmp_path, "official_index.json", official)

    def fetch(url):
        if url.endswith("down.png"):
            return None
        return b"not an image" if url.endswith("junk.png") else _png(700, 700)

    mapping = build_list_thumbs(tmp_path, fetch=fetch, count=4)

    assert list(mapping) == ["https://img.example/ok.png"]
    assert len(list((tmp_path / "thumbs").glob("*.webp"))) == 1


def test_transparent_corners_survive_the_re_encode(tmp_path):
    # Card art is a rounded rectangle on a transparent background.
    img = Image.frombytes("RGB", (700, 900), os.urandom(700 * 900 * 3)).convert("RGBA")
    img.paste((0, 0, 0, 0), (0, 0, 60, 60))  # a transparent corner
    out = io.BytesIO()
    img.save(out, "PNG")
    _write(tmp_path, "official_index.json", [
        {"deck_id": "o", "date": "2026-12-01", "oshi_image": "https://img.example/alpha.png"},
    ])

    mapping = build_list_thumbs(tmp_path, fetch=lambda url: out.getvalue(), count=1)

    with Image.open(tmp_path / "thumbs" / mapping["https://img.example/alpha.png"].split("/")[-1]) as thumb:
        assert thumb.mode == "RGBA"
        assert thumb.getpixel((0, 0))[3] == 0  # still transparent
        assert thumb.getpixel((320, 400))[3] == 255  # the art stays opaque
    assert not list((tmp_path / "thumbs").glob("*.part"))
