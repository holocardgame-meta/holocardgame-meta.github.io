"""Build lightweight frontend indexes from the full scraper JSON files."""

from __future__ import annotations

import hashlib
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

COLOR_ALIAS = {
    "白": "白",
    "綠": "綠",
    "緑": "綠",
    "紅": "紅",
    "赤": "紅",
    "藍": "藍",
    "青": "藍",
    "紫": "紫",
    "黃": "黃",
    "黄": "黃",
}


def _load_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    return json.loads(path.read_text(encoding="utf-8"))


def _write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(data, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )


def _norm_color(value: str | None) -> str:
    return COLOR_ALIAS.get(str(value or "").strip(), "")


def _colors_from_value(value: str | None) -> list[str]:
    colors: list[str] = []
    for part in str(value or "").split("/"):
        color = _norm_color(part)
        if color and color not in colors:
            colors.append(color)
    return colors


def _deck_colors(
    deck: dict[str, Any],
    cards_by_id: dict[str, dict[str, Any]],
    *,
    weighted: bool = True,
) -> list[str]:
    """Deck colors, most common first.

    weighted=False counts each card entry once instead of by copies. That is
    what guides-view.js computes when a list record carries no `colors`, and
    what official decks showed before they had an index — weighting them now
    would reorder the color dots on their cards.
    """
    counts: dict[str, int] = {}
    for card in deck.get("cards") or []:
        card_id = card.get("card_id")
        db_card = cards_by_id.get(card_id) if card_id else None
        colors = _colors_from_value((db_card or {}).get("color") or card.get("color"))
        for color in colors:
            counts[color] = counts.get(color, 0) + (int(card.get("count") or 1) if weighted else 1)
    return sorted(counts, key=lambda color: counts[color], reverse=True)


DEAD_IMAGE_HOSTS = ("holocardstrategy.jp",)


def _is_live_image(url: str | None) -> bool:
    """True when the URL is present and not hosted on a known-dead domain."""
    return bool(url) and not any(host in url for host in DEAD_IMAGE_HOSTS)


def _is_oshi_card(db_card: dict[str, Any]) -> bool:
    """True for 推し (oshi) holomen cards — the only ones with an oshi skill."""
    return bool(db_card.get("oshiSkill")) or "主推" in str(db_card.get("type", ""))


def _guide_thumb(guide: dict[str, Any], cards_by_id: dict[str, dict[str, Any]]) -> str | None:
    """Pick a thumbnail for a guide card that will actually load.

    Deck screenshots are hotlinked to holocardstrategy.jp (dead), so use the
    guide's own image only when it's on a live host; otherwise show the deck's
    推し (oshi / main character) card art — the "大頭" — resolved to the official
    card DB (github.io), falling back to the first other live card. Returns None
    when nothing live is available (frontend then shows the 🃏 placeholder).
    """
    for key in ("deck_image", "oshi_image"):
        if _is_live_image(guide.get(key)):
            return guide[key]
    fallback = None
    for card in guide.get("cards") or []:
        card_id = card.get("card_id")
        db_card = cards_by_id.get(card_id) if card_id else None
        resolved = (db_card or {}).get("imageUrl")
        img = resolved if _is_live_image(resolved) else (card["image"] if _is_live_image(card.get("image")) else None)
        if not img:
            continue
        if db_card and _is_oshi_card(db_card):
            return img
        if fallback is None:
            fallback = img
    return fallback


def _detail_filename(index: int, guide: dict[str, Any]) -> str:
    # No ordering prefix: filenames stay stable when the guide list reorders,
    # so unchanged guides stop churning as renames in git history.
    source = guide.get("deck_id") or guide.get("url") or f"guide-{index}"
    slug = re.sub(r"[^A-Za-z0-9_-]+", "-", str(source)).strip("-").lower()[:48]
    digest = hashlib.sha1(str(source).encode("utf-8")).hexdigest()[:8]
    return f"{slug or 'guide'}-{digest}.json"


def _reset_json_dir(path: Path) -> None:
    """Empty a generated-JSON directory so files for removed records don't linger."""
    path.mkdir(parents=True, exist_ok=True)
    for old_file in path.glob("*.json"):
        old_file.unlink()


def _build_tier_deck_index(
    data_path: Path, decks: list[dict[str, Any]], cards_by_id: dict[str, dict[str, Any]]
) -> list[dict[str, Any]]:
    """decks.json -> decks_index.json (list cards) + decks/<deck>.json (modal detail)."""
    detail_dir = data_path / "decks"
    _reset_json_dir(detail_dir)
    index: list[dict[str, Any]] = []
    for idx, deck in enumerate(decks, start=1):
        filename = _detail_filename(idx, deck)
        _write_json(detail_dir / filename, deck)
        index.append(
            {
                "url": deck.get("url"),
                "title": deck.get("title"),
                "deck_image": deck.get("deck_image"),
                "thumb": _guide_thumb(deck, cards_by_id),
                "description": deck.get("description"),
                "deck_id": deck.get("deck_id"),
                "date": deck.get("date"),
                "tier": deck.get("tier"),
                "colors": _deck_colors(deck, cards_by_id),
                "cards_count": len(deck.get("cards") or []),
                "strategy_count": len(deck.get("strategy") or []),
                "detail_path": f"data/decks/{filename}",
            }
        )
    _write_json(data_path / "decks_index.json", index)
    return index


def _build_official_index(
    data_path: Path, decks: list[dict[str, Any]], cards_by_id: dict[str, dict[str, Any]]
) -> list[dict[str, Any]]:
    """official_decks.json -> official_index.json + official/<deck>.json.

    The guides list treats an official deck's main_deck as its card list, so
    thumbnail, colors and card count are derived from it here the same way.
    """
    detail_dir = data_path / "official"
    _reset_json_dir(detail_dir)
    index: list[dict[str, Any]] = []
    for idx, deck in enumerate(decks, start=1):
        filename = _detail_filename(idx, deck)
        _write_json(detail_dir / filename, deck)
        as_list_deck = {**deck, "cards": deck.get("main_deck") or []}
        index.append(
            {
                "url": deck.get("url"),
                "title": deck.get("title"),
                "oshi_image": deck.get("oshi_image"),
                "thumb": _guide_thumb(as_list_deck, cards_by_id),
                "description": deck.get("description"),
                "deck_id": deck.get("deck_id"),
                "date": deck.get("date"),
                "source": deck.get("source"),
                "colors": _deck_colors(as_list_deck, cards_by_id, weighted=False),
                "cards_count": len(as_list_deck["cards"]),
                "strategy_count": len(deck.get("strategy") or []),
                "detail_path": f"data/official/{filename}",
            }
        )
    _write_json(data_path / "official_index.json", index)
    return index


DECKLOG_INDEX_KEYS = (
    "deck_id",
    "title",
    "oshi",
    "event",
    "event_date",
    "placement",
    "main_deck_count",
    "cheer_deck_count",
)
DECKLOG_CARD_LISTS = ("oshi_cards", "main_deck", "cheer_deck")


def _decklog_chunk(event: Any) -> str:
    """File stem of the chunk holding one event's decks.

    Hashed because event names are free-form Japanese with slashes and spaces.
    Decks are grouped by this value, not by event, so a hash collision would
    only make two events share a file.
    """
    return hashlib.sha1(str(event or "").encode("utf-8")).hexdigest()[:10]


def _slim_deck_card(card: dict[str, Any], cards_by_id: dict[str, dict[str, Any]]) -> dict[str, Any]:
    """Drop what the deck modal looks up in card_index.json anyway.

    The modal renders name, color and image from the card DB and only falls
    back to the copy cached on the deck entry, so that copy is kept just where
    the DB has no value — the slim entry then renders exactly like the full one.
    """
    card_id = card.get("card_id")
    slim: dict[str, Any] = {"card_id": card_id, "count": card.get("count")}
    db_card = cards_by_id.get(card_id) or {}
    for key in ("name", "color", "imageUrl"):
        if card.get(key) and not db_card.get(key):
            slim[key] = card[key]
    return slim


def _build_decklog_index(
    data_path: Path, decks: list[dict[str, Any]], cards_by_id: dict[str, dict[str, Any]]
) -> tuple[int, int]:
    """decklog_decks.json -> decklog_index.json + decklog/<chunk>.json.

    decklog_decks.json is ~40 MB, most of it per-card name/type/color/imageUrl
    repeated in every deck. The tournament list needs one small record per
    deck (the index); a deck's card list is read only when its modal opens, so
    those go in one small file per event with the per-card repeats dropped.
    The full file stays the scraper's cache and the data guard's baseline.
    """
    chunk_dir = data_path / "decklog"
    _reset_json_dir(chunk_dir)
    chunks: dict[str, list[dict[str, Any]]] = {}
    index: list[dict[str, Any]] = []
    for deck in decks:
        entry: dict[str, Any] = {key: deck.get(key) for key in DECKLOG_INDEX_KEYS}
        oshi_cards = deck.get("oshi_cards") or []
        if oshi_cards and oshi_cards[0].get("card_id"):
            entry["oshi_card_id"] = oshi_cards[0]["card_id"]
        if not deck.get("event") and deck.get("source"):
            entry["source"] = deck["source"]  # the list groups event-less decks by source
        if deck.get("missing"):
            entry["missing"] = True  # placeholder row: no card list, never opened
        else:
            chunk = _decklog_chunk(deck.get("event"))
            entry["chunk"] = chunk
            slim = {key: value for key, value in deck.items() if key not in DECKLOG_CARD_LISTS}
            for key in DECKLOG_CARD_LISTS:
                slim[key] = [_slim_deck_card(card, cards_by_id) for card in deck.get(key) or []]
            chunks.setdefault(chunk, []).append(slim)
        index.append(entry)
    for chunk, chunk_decks in chunks.items():
        _write_json(chunk_dir / f"{chunk}.json", chunk_decks)
    _write_json(data_path / "decklog_index.json", index)
    return len(index), len(chunks)


def build_frontend_indexes(data_dir: Path | str) -> None:
    data_path = Path(data_dir)
    cards = _load_json(data_path / "cards.json", [])
    guides = _load_json(data_path / "all_guides.json", [])
    cards_by_id = {card.get("id"): card for card in cards if card.get("id")}

    card_index = [
        {
            "id": card.get("id"),
            "name": card.get("name"),
            "type": card.get("type"),
            "color": card.get("color"),
            "imageUrl": card.get("imageUrl"),
            "bloom": card.get("bloom"),
        }
        for card in cards
        if card.get("id")
    ]
    _write_json(data_path / "card_index.json", card_index)

    detail_dir = data_path / "guides"
    _reset_json_dir(detail_dir)

    guide_index: list[dict[str, Any]] = []
    for idx, guide in enumerate(guides, start=1):
        filename = _detail_filename(idx, guide)
        _write_json(detail_dir / filename, guide)
        guide_index.append(
            {
                "url": guide.get("url"),
                "title": guide.get("title"),
                "deck_image": guide.get("deck_image"),
                "oshi_image": guide.get("oshi_image"),
                "thumb": _guide_thumb(guide, cards_by_id),
                "description": guide.get("description"),
                "deck_id": guide.get("deck_id"),
                "date": guide.get("date"),
                "tier": guide.get("tier"),
                "source": guide.get("source"),
                "colors": _deck_colors(guide, cards_by_id),
                "cards_count": len(guide.get("cards") or []),
                "strategy_count": len(guide.get("strategy") or []),
                "detail_path": f"data/guides/{filename}",
            }
        )
    _write_json(data_path / "guides_index.json", guide_index)

    decks_index = _build_tier_deck_index(data_path, _load_json(data_path / "decks.json", []), cards_by_id)
    official_index = _build_official_index(data_path, _load_json(data_path / "official_decks.json", []), cards_by_id)
    decklog_count, decklog_chunks = _build_decklog_index(
        data_path, _load_json(data_path / "decklog_decks.json", []), cards_by_id
    )

    generated_at = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    _write_json(data_path / "meta.json", {"generated_at": generated_at})

    print(f"  Built card_index.json ({len(card_index)} cards)")
    print(f"  Built guides_index.json + {len(guide_index)} guide detail files")
    print(f"  Built decks_index.json + {len(decks_index)} tier deck detail files")
    print(f"  Built official_index.json + {len(official_index)} official deck detail files")
    print(f"  Built decklog_index.json ({decklog_count} decks) + {decklog_chunks} event chunk files")
    print(f"  Built meta.json (generated_at={generated_at})")


def main() -> None:
    if len(sys.argv) > 1:
        data_dir = Path(sys.argv[1])
    else:
        data_dir = Path(__file__).resolve().parent.parent / "web" / "data"
    build_frontend_indexes(data_dir)


if __name__ == "__main__":
    main()
