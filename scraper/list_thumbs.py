"""Optimized, self-hosted copies of the guides list's first cover images.

The landing page's LCP element is the first deck card's cover: a hotlinked
400-530 KB PNG the browser can only discover once the scripts and the list
indexes have loaded. This step re-encodes the covers of the first
LIST_THUMB_COUNT cards — in the order guides-view.js shows the unfiltered
list — as small WebP files in web/data/thumbs/ and writes web/data/thumbs.json,
a {source URL: local path} map the frontend looks each cover up in.

Everything is keyed by the cover's source URL and lives under web/data/, which
the deploy workflow commits as one unit. A map that lags the data can therefore
only miss (the card shows its original URL), never show another deck's cover —
which is what the lcp-hero-N.webp preloads this replaces got wrong: they were
keyed by list position and injected into index.html, which CI never commits.
"""

from __future__ import annotations

import functools
import hashlib
import io
import json
import sys
from pathlib import Path
from typing import Any, Callable

from scraper.build_indexes import _is_live_image

# How many of the list's first covers get a local copy. guides-view.js loads
# the first four eagerly (index < 4); the ones after them are lazy, but a first
# visit fetches the nearest of those too, at 400-530 KB each from the source.
LIST_THUMB_COUNT = 12
# Covers are shown ~260-420 CSS px wide; 640 keeps them sharp on 2x screens.
THUMB_WIDTH = 640
THUMB_QUALITY = 80


def _load_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    return json.loads(path.read_text(encoding="utf-8"))


def list_order(
    decks_index: list[dict[str, Any]],
    guides_index: list[dict[str, Any]],
    official_index: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """The unfiltered guides list in display order (mirrors renderGuidesView)."""
    tier_urls = {deck.get("url") for deck in decks_index}
    combined = [*official_index, *decks_index]
    combined += [guide for guide in guides_index if guide.get("url") not in tier_urls]

    def _cmp(a: dict[str, Any], b: dict[str, Any]) -> int:
        date_a, date_b = a.get("date") or "", b.get("date") or ""
        if date_b > date_a:
            return 1
        if date_a > date_b:
            return -1
        return (a.get("tier") or 99) - (b.get("tier") or 99)

    return sorted(combined, key=functools.cmp_to_key(_cmp))


def cover_url(record: dict[str, Any]) -> str | None:
    """The image guides-view.js `_liveThumb` shows for a list record."""
    for key in ("thumb", "deck_image", "oshi_image"):
        url = record.get(key)
        if _is_live_image(url):
            return url
    return None


def _thumb_name(url: str) -> str:
    return hashlib.sha1(url.encode("utf-8")).hexdigest()[:16] + ".webp"


def _fetch(url: str) -> bytes | None:
    import httpx

    try:
        resp = httpx.get(url, timeout=20, follow_redirects=True)
        resp.raise_for_status()
        return resp.content
    except Exception as exc:
        print(f"  [thumbs] download failed, keeping the original URL: {url} ({exc})")
        return None


def _encode(raw: bytes) -> bytes | None:
    """Downscale to THUMB_WIDTH and re-encode as WebP, keeping transparency.

    Card art has transparent rounded corners; flattening them would paint the
    corners a solid color over the card's background.
    """
    from PIL import Image

    try:
        img = Image.open(io.BytesIO(raw))
        img.load()
        if img.mode not in ("RGB", "RGBA"):
            img = img.convert("RGBA")
        if img.width > THUMB_WIDTH:
            height = round(img.height * THUMB_WIDTH / img.width)
            img = img.resize((THUMB_WIDTH, height), Image.LANCZOS)
        out = io.BytesIO()
        img.save(out, "WEBP", quality=THUMB_QUALITY, method=6)
        return out.getvalue()
    except Exception as exc:
        print(f"  [thumbs] could not re-encode image ({exc})")
        return None


def build_list_thumbs(
    data_dir: Path | str,
    *,
    fetch: Callable[[str], bytes | None] = _fetch,
    count: int = LIST_THUMB_COUNT,
) -> dict[str, str]:
    """Write thumbs/<hash>.webp + thumbs.json for the first `count` list covers.

    Fails soft per cover: one that can't be downloaded or re-encoded is left
    out of the map, and the frontend then uses its original URL.
    """
    data_path = Path(data_dir)
    order = list_order(
        _load_json(data_path / "decks_index.json", []),
        _load_json(data_path / "guides_index.json", []),
        _load_json(data_path / "official_index.json", []),
    )
    thumbs_dir = data_path / "thumbs"
    thumbs_dir.mkdir(parents=True, exist_ok=True)

    mapping: dict[str, str] = {}
    for record in order[:count]:
        url = cover_url(record)
        if not url or url in mapping:
            continue
        name = _thumb_name(url)
        target = thumbs_dir / name
        if not target.exists():  # the name is derived from the URL: an existing file is this cover
            raw = fetch(url)
            encoded = _encode(raw) if raw else None
            if not encoded or len(encoded) >= len(raw):
                continue  # failed, or the source is already smaller than our copy
            # Via a temp name, so an interrupted run can't leave a truncated
            # file that every later run would trust (see the exists() check).
            partial = target.with_suffix(".part")
            partial.write_bytes(encoded)
            partial.replace(target)
            print(f"  [thumbs] {name}: {len(raw) / 1024:.0f} KiB -> {len(encoded) / 1024:.0f} KiB")
        mapping[url] = f"data/thumbs/{name}"

    keep = {Path(local).name for local in mapping.values()}
    for old_file in [*thumbs_dir.glob("*.webp"), *thumbs_dir.glob("*.part")]:
        if old_file.name not in keep:
            old_file.unlink()

    (data_path / "thumbs.json").write_text(
        json.dumps(mapping, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    print(f"  Built thumbs.json ({len(mapping)} optimized list covers)")
    return mapping


def main() -> None:
    if len(sys.argv) > 1:
        data_dir = Path(sys.argv[1])
    else:
        data_dir = Path(__file__).resolve().parent.parent / "web" / "data"
    build_list_thumbs(data_dir)


if __name__ == "__main__":
    main()
