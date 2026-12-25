"""Tests for frontend index generation."""

import json

from scraper.build_indexes import build_frontend_indexes


def _write(dir_path, name, data):
    dir_path.mkdir(parents=True, exist_ok=True)
    (dir_path / name).write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")


def _read(dir_path, name):
    return json.loads((dir_path / name).read_text(encoding="utf-8"))


def test_builds_card_index_guide_index_and_meta(tmp_path):
    cards = [
        {"id": "hBP01-001", "name": "星街すいせい", "type": "主推", "color": "藍",
         "imageUrl": "https://x/1.png", "bloom": None, "extra_field": "dropped"},
        {"id": "hBP01-002", "name": "兎田ぺこら", "type": "成員", "color": "綠",
         "imageUrl": "https://x/2.png", "bloom": "1st"},
        {"name": "no-id entry is skipped"},
    ]
    guides = [
        {
            "deck_id": "guide-suisei-deck",
            "url": "https://example.jp/suisei-deck/",
            "title": {"ja": "すいせいデッキ"},
            "date": "2026-05-01",
            "cards": [{"card_id": "hBP01-001", "count": 4}, {"card_id": "hBP01-002", "count": 2}],
            "strategy": [{"title": "t", "text": "x"}],
        },
    ]
    _write(tmp_path, "cards.json", cards)
    _write(tmp_path, "all_guides.json", guides)

    build_frontend_indexes(tmp_path)

    card_index = _read(tmp_path, "card_index.json")
    assert len(card_index) == 2
    assert card_index[0]["id"] == "hBP01-001"
    assert "extra_field" not in card_index[0]

    guide_index = _read(tmp_path, "guides_index.json")
    assert len(guide_index) == 1
    entry = guide_index[0]
    assert entry["deck_id"] == "guide-suisei-deck"
    assert entry["cards_count"] == 2
    assert entry["strategy_count"] == 1
    # Dominant color first: 4x blue beats 2x green.
    assert entry["colors"][0] == "藍"
    assert entry["detail_path"].startswith("data/guides/")

    detail_file = tmp_path / "guides" / entry["detail_path"].split("/")[-1]
    assert detail_file.exists()
    assert _read(tmp_path / "guides", detail_file.name)["deck_id"] == "guide-suisei-deck"

    meta = _read(tmp_path, "meta.json")
    assert len(meta["generated_at"]) == 10  # YYYY-MM-DD


def test_old_detail_files_are_replaced(tmp_path):
    _write(tmp_path, "cards.json", [])
    _write(tmp_path, "all_guides.json", [])
    stale = tmp_path / "guides" / "001-old-deadbeef.json"
    stale.parent.mkdir(parents=True, exist_ok=True)
    stale.write_text("{}", encoding="utf-8")

    build_frontend_indexes(tmp_path)

    assert not stale.exists()
    assert _read(tmp_path, "guides_index.json") == []


def test_tier_and_official_decks_get_list_index_and_detail_files(tmp_path):
    cards = [
        {"id": "hBP01-001", "name": "星街すいせい", "type": "主推", "color": "藍", "imageUrl": "https://x/1.png"},
        {"id": "hBP01-002", "name": "兎田ぺこら", "type": "成員", "color": "綠", "imageUrl": "https://x/2.png"},
        {"id": "hBP01-003", "name": "さくらみこ", "type": "成員", "color": "紅", "imageUrl": "https://x/3.png"},
    ]
    tier_decks = [
        {
            "deck_id": "すいせい-単",
            "url": "https://example.jp/suisei/",
            "title": {"ja": "すいせい単"},
            "deck_image": "https://www.holocardstrategy.jp/dead.png",
            "date": "2026-05-01",
            "tier": 1,
            "cards": [{"card_id": "hBP01-002", "name": "ぺこら"}, {"card_id": "hBP01-001", "name": "すいせい"}],
            "strategy": [{"title": "t", "text": "x"}, {"title": "t2", "text": "y"}],
        },
    ]
    official = [
        {
            "deck_id": "official-hbp01_001",
            "url": "https://official.example/deck/hbp01_001/",
            "title": "Recommended Deck",
            "description": "",
            "date": "2026-06-01",
            "source": "official",
            "oshi_image": "https://official.example/oshi.png",
            # One green entry with 4 copies, two red entries with 1 copy each:
            # by entries red leads, by copies green would.
            "main_deck": [
                {"card_id": "hBP01-002", "count": 4},
                {"card_id": "hBP01-003", "count": 1},
                {"card_id": "hBP01-003", "count": 1},
            ],
            "cheer_deck": [],
            "key_cards": [{"card_id": "hBP01-002"}],
            "strategy": [{"text": {"en": "x"}}],
        },
    ]
    _write(tmp_path, "cards.json", cards)
    _write(tmp_path, "all_guides.json", [])
    _write(tmp_path, "decks.json", tier_decks)
    _write(tmp_path, "official_decks.json", official)

    build_frontend_indexes(tmp_path)

    tier_entry = _read(tmp_path, "decks_index.json")[0]
    assert tier_entry["deck_id"] == "すいせい-単"
    assert tier_entry["tier"] == 1
    assert tier_entry["cards_count"] == 2
    assert tier_entry["colors"] == ["綠", "藍"]  # one entry each: card order decides
    assert tier_entry["strategy_count"] == 2
    # Dead-host deck image is skipped for the deck's oshi card art.
    assert tier_entry["thumb"] == "https://x/1.png"
    assert "cards" not in tier_entry and "strategy" not in tier_entry
    tier_detail = _read(tmp_path / "decks", tier_entry["detail_path"].split("/")[-1])
    assert tier_detail == tier_decks[0]

    official_entry = _read(tmp_path, "official_index.json")[0]
    assert official_entry["deck_id"] == "official-hbp01_001"
    assert official_entry["thumb"] == "https://official.example/oshi.png"
    assert official_entry["cards_count"] == 3  # main_deck entries, as the list shows
    assert official_entry["strategy_count"] == 1
    # Entry-counted, matching what the list rendered before the index existed.
    assert official_entry["colors"] == ["紅", "綠"]
    assert "main_deck" not in official_entry and "key_cards" not in official_entry
    assert official_entry["detail_path"].startswith("data/official/")
    official_detail = _read(tmp_path / "official", official_entry["detail_path"].split("/")[-1])
    assert official_detail == official[0]


def test_decklog_is_split_into_list_index_and_per_event_chunks(tmp_path):
    cards = [{"id": "hBP01-001", "name": "星街すいせい", "type": "主推", "color": "藍", "imageUrl": "https://x/1.png"}]

    def card(card_id, count, **extra):
        return {"card_id": card_id, "count": count, "name": "cached", "type": "成員",
                "color": "紅", "imageUrl": "https://cached/x.png", **extra}

    def deck(code, event, **extra):
        return {
            "deck_id": f"decklog-{code}", "deck_code": code, "title": f"deck {code}", "oshi": "星街すいせい",
            "source": "decklog", "event": event, "event_date": "2026-11-01", "placement": "1st (x)",
            "url": f"https://decklog/{code}",
            "oshi_cards": [card("hBP01-001", 1)],
            "main_deck": [card("hBP01-001", 4), card("hXX-999", 2)],
            "cheer_deck": [card("hY01-001", 20)],
            "main_deck_count": 6, "cheer_deck_count": 20, **extra,
        }

    decklog = [
        deck("AAAAA", "ショップ大会 2026-11 - 店A"),
        deck("BBBBB", "ショップ大会 2026-11 - 店B"),
        deck("CCCCC", "ショップ大会 2026-11 - 店A"),
        {
            "deck_id": "missing-3", "deck_code": "", "title": "未公開", "oshi": "", "source": "decklog",
            "event": "WGP", "event_date": "2026-01-01", "placement": "2nd", "missing": True, "url": "",
            "oshi_cards": [], "main_deck": [], "cheer_deck": [], "main_deck_count": 0, "cheer_deck_count": 0,
        },
    ]
    _write(tmp_path, "cards.json", cards)
    _write(tmp_path, "all_guides.json", [])
    _write(tmp_path, "decklog_decks.json", decklog)
    stale = tmp_path / "decklog" / "0000000000.json"
    stale.parent.mkdir(parents=True, exist_ok=True)
    stale.write_text("[]", encoding="utf-8")

    build_frontend_indexes(tmp_path)

    index = _read(tmp_path, "decklog_index.json")
    assert [e["deck_id"] for e in index] == ["decklog-AAAAA", "decklog-BBBBB", "decklog-CCCCC", "missing-3"]
    first = index[0]
    assert first["title"] == "deck AAAAA"
    assert first["event"] == "ショップ大会 2026-11 - 店A"
    assert first["oshi_card_id"] == "hBP01-001"
    assert first["main_deck_count"] == 6 and first["cheer_deck_count"] == 20
    assert not any(key in first for key in ("oshi_cards", "main_deck", "cheer_deck"))

    # Same event -> same chunk; another event -> another chunk; a placeholder has none.
    assert index[0]["chunk"] == index[2]["chunk"] != index[1]["chunk"]
    assert index[3]["missing"] is True and "chunk" not in index[3]

    chunk = _read(tmp_path / "decklog", f"{first['chunk']}.json")
    assert [d["deck_id"] for d in chunk] == ["decklog-AAAAA", "decklog-CCCCC"]
    full = chunk[0]
    assert full["url"] == "https://decklog/AAAAA" and full["placement"] == "1st (x)"
    # A card the DB knows keeps only id + count...
    assert full["main_deck"][0] == {"card_id": "hBP01-001", "count": 4}
    # ...one it doesn't keeps the cached copy the modal falls back to.
    assert full["main_deck"][1] == {
        "card_id": "hXX-999", "count": 2, "name": "cached", "color": "紅", "imageUrl": "https://cached/x.png",
    }
    assert sorted(p.name for p in (tmp_path / "decklog").glob("*.json")) == sorted(
        {f"{e['chunk']}.json" for e in index if "chunk" in e}
    )
    assert not stale.exists()
