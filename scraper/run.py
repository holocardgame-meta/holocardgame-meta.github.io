"""Main entry point: run all scrapers and output JSON to data/."""

import json
import shutil
from pathlib import Path

from scraper.build_indexes import build_frontend_indexes
from scraper.data_guard import enforce as enforce_data_guard
from scraper.fetch_cards import fetch_cards
from scraper.list_thumbs import build_list_thumbs
from scraper.scrape_decklog import scrape_decklog
from scraper.scrape_decks import scrape_all_decks, scrape_all_guides
from scraper.scrape_event_reports import scrape_event_reports
from scraper.scrape_hocg_logs import scrape_hocg_logs
from scraper.scrape_official import scrape_official
from scraper.scrape_rules import scrape_rules
from scraper.scrape_tiers import scrape_tiers
from scraper.scrape_x import _write_source_health, scrape_x_posts
from scraper.translate import translate_all

# Datasets whose only upstream source is holocardstrategy.jp. That domain went
# dead (DNS NXDOMAIN) around 2026-07-06, so these three scrapers now fail soft:
# on a fetch failure we leave the staging file absent and carry the last
# published copy forward from web/data/ (see _carry_forward_frozen). That keeps
# the data guard green and the last-good tier/guide data live instead of
# crashing the whole run at step [2/10].
SOURCE_LOSS_DATASETS = ["tier_list.json", "decks.json", "all_guides.json", "rules.json"]


def _carry_forward_frozen(data_dir: Path, web_data_dir: Path):
    """Restore datasets whose upstream was unreachable this run.

    Runs after translation and before the data guard: any SOURCE_LOSS_DATASETS
    file missing from staging (because its scraper failed soft) is copied back
    from the published web/data/ baseline, so the guard sees no shrink and the
    frozen, already-translated data republishes unchanged.
    """
    for name in SOURCE_LOSS_DATASETS:
        staging = data_dir / name
        if staging.exists():
            continue
        baseline = web_data_dir / name
        if baseline.exists():
            shutil.copy2(baseline, staging)
            print(f"  [carry-forward] {name}: source unreachable, restored last-good copy from web/data/")
        else:
            print(f"  [carry-forward] {name}: source unreachable and no baseline to restore")


def _assign_tier_to_guides(data_dir: Path):
    """Cross-reference guide titles against tier list to assign tier levels."""
    tier_path = data_dir / "tier_list.json"
    guides_path = data_dir / "all_guides.json"
    if not tier_path.exists() or not guides_path.exists():
        return

    tiers = json.loads(tier_path.read_text(encoding="utf-8"))
    guides = json.loads(guides_path.read_text(encoding="utf-8"))

    lookup: list[tuple[str, int]] = []
    for tier in tiers.get("tiers", []):
        tier_num = tier["tier"]
        for d in tier.get("decks", []):
            if d.get("vtuber"):
                lookup.append((d["vtuber"], tier_num))
            name = d.get("name", "")
            if name:
                core = name.replace("単", "").replace("推し", "").strip()
                if core:
                    lookup.append((core, tier_num))

    lookup.sort(key=lambda x: len(x[0]), reverse=True)

    assigned = 0
    for g in guides:
        if g.get("tier"):
            continue
        title = g.get("title", "")
        if isinstance(title, dict):
            title = title.get("ja", "")
        for keyword, tier_num in lookup:
            if keyword in title:
                g["tier"] = tier_num
                assigned += 1
                break

    guides_path.write_text(json.dumps(guides, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"  Assigned tier to {assigned}/{len(guides)} guides")


def main():
    base = Path(__file__).resolve().parent.parent
    data_dir = base / "data"
    web_data_dir = base / "web" / "data"

    print("=" * 50)
    print("Holo Card Meta Scraper")
    print("=" * 50)

    print("\n[1/12] Fetching cards database...")
    fetch_cards(data_dir)

    print("\n[2/12] Scraping tier list...")
    try:
        scrape_tiers(data_dir)
    except Exception as exc:
        print(f"  [warn] tier scrape failed ({exc}); carrying forward last-good tier_list.json")
        (data_dir / "tier_list.json").unlink(missing_ok=True)

    cards_path = data_dir / "cards.json"

    print("\n[3/12] Scraping tier-linked deck recipes...")
    tier_decks: list[dict] = []
    if (data_dir / "tier_list.json").exists():
        try:
            tier_decks = scrape_all_decks(data_dir / "tier_list.json", data_dir, cards_path)
        except Exception as exc:
            print(f"  [warn] deck-recipe scrape failed ({exc}); carrying forward last-good decks.json")
            (data_dir / "decks.json").unlink(missing_ok=True)
    else:
        print("  tier_list.json absent (source unreachable); skipping deck-recipe scrape")

    print("\n[4/12] Scraping ALL deck guides from holocardstrategy...")
    existing_urls = {d["url"] for d in tier_decks if d.get("url")}
    try:
        guides = scrape_all_guides(data_dir, existing_urls, cards_path)
        if not guides:
            # Dead source: _discover_all_deck_urls swallows the connection error and
            # returns nothing, so scrape_all_guides writes an empty list. Drop it so
            # the guard doesn't flag an "emptied" dataset — carry-forward restores the
            # last-good guides after translation instead.
            print("  guide discovery returned nothing (source unreachable); dropping empty all_guides.json")
            (data_dir / "all_guides.json").unlink(missing_ok=True)
    except Exception as exc:
        print(f"  [warn] guide scrape failed ({exc}); carrying forward last-good all_guides.json")
        (data_dir / "all_guides.json").unlink(missing_ok=True)

    print("\n[5/12] Assigning tier levels to guides...")
    _assign_tier_to_guides(data_dir)

    print("\n[6/12] Discovering & scraping X posts for tournament results...")
    scrape_x_posts(base / "x_posts.json", base / "deck_codes.json", data_dir)

    print("\n[7/12] Scraping official event reports for winning decks...")
    try:
        scrape_event_reports(base / "deck_codes.json", data_dir)
    except Exception as exc:
        print(f"  [warn] event-report scrape failed ({exc}); registry keeps existing entries")

    print("\n[8/12] Scraping hOCG Logs shop-tournament results...")
    try:
        scrape_hocg_logs(base / "hocg_logs_state.json", base / "deck_codes.json", data_dir)
    except Exception as exc:
        print(f"  [warn] hOCG Logs scrape failed ({exc}); registry keeps existing entries")
        _write_source_health(data_dir, "hocg_logs", {"stale": True, "problems": [f"scrape crashed: {exc}"]})

    print("\n[9/12] Fetching Deck Log decks...")
    scrape_decklog(
        base / "deck_codes.json",
        data_dir / "cards.json",
        data_dir,
        cache_path=web_data_dir / "decklog_decks.json",
    )

    print("\n[10/12] Scraping official recommended decks...")
    scrape_official(data_dir)

    print("\n[11/12] Scraping official rule updates...")
    scrape_rules(data_dir, web_data_dir)

    print("\n[12/12] Translating scraped data (ja -> zh-TW, en, fr)...")
    translate_all(data_dir)

    print("\n[Carry-forward] Restoring datasets whose source was unreachable this run...")
    _carry_forward_frozen(data_dir, web_data_dir)

    print("\n[Guard] Comparing fresh data against published web/data/ baseline...")
    enforce_data_guard(data_dir, web_data_dir)

    print("\n[Copy] Copying data to web/data/ for frontend...")
    web_data_dir.mkdir(parents=True, exist_ok=True)
    for f in ["cards.json", "tier_list.json", "decks.json", "decklog_decks.json", "all_guides.json", "official_decks.json", "rules.json"]:
        src = data_dir / f
        if src.exists():
            shutil.copy2(src, web_data_dir / f)
            print(f"  Copied {f}")

    print("\n[Index] Building lightweight frontend indexes...")
    build_frontend_indexes(web_data_dir)

    print("\n[Thumbs] Optimizing the first list covers...")
    try:
        build_list_thumbs(web_data_dir)
    except Exception as exc:
        # The map is keyed by cover URL, so a stale one is harmless: covers it
        # doesn't list just load from their original URL.
        print(f"  [warn] list-thumb step failed ({exc}); keeping the previous thumbs.json")

    print("\n" + "=" * 50)
    print("Done! Open web/index.html to view the app.")
    print("=" * 50)


if __name__ == "__main__":
    main()
