# Project conventions (holo-card / HOLOCARD META)

Static hOCG meta site: Python scraper → committed JSON → vanilla-JS SPA →
GitHub Pages. No build step, no backend. See README.md for architecture.

## Commands

- Python runs through uv: `uv run python …` (bare `python` may be blocked).
- Tests: `uv run pytest` · Lint: `uv run ruff check scraper scripts tests`
- Frontend guards: `node scripts/check_*.mjs` (all four run in pre-commit and
  CI; pre-commit additionally rebuilds SEO pages first).
- Full pipeline: `uv run python -m scraper.run` (needs `GEMINI_API_KEY`).

## Invariants — break these and CI goes red

- `scripts/check_google_tags.mjs` greps `web/index.html` for **exact literal
  snippets**: `window.HOLOCARD_GA_ID = 'G-8WS4X0WWQQ'`,
  `window.gtag('config', window.HOLOCARD_GA_ID, { send_page_view: false })`,
  `https://www.googletagmanager.com/gtag/js?id=' + window.HOLOCARD_GA_ID`,
  `window.holocardLoadGoogleTag = load`. Refactor the GA snippet around them.
- `scripts/check_key_ga_events.mjs` requires the markers
  `trackGaEvent(openEventName`, `trackKeyOutboundLink(link, url)`,
  `trackGaEvent('pwa_install_accept'`, `trackGaEvent('pwa_installed'`, and the
  `data-ga-link="source_guide"` / `data-ga-link="decklog"` attributes.
- Every new UI string needs a key in **all five** languages in `web/i18n.js`
  (zh-TW, en, ja, fr, es) — there is no fallback translation pipeline for UI.
- Card color hex/aliases live only in `web/utils/colors.js`; never redefine
  per-component color maps.
- Bump `CACHE_NAME` in `web/sw.js` whenever any precached asset changes,
  and add new always-needed modules to `PRECACHE_URLS`.
- `web/data/slug_registry.json` is append-only: a deck_id's slug is permanent.
  Never re-derive or rewrite existing entries; to deliberately rename a page,
  edit that one entry by hand.
- Root `web/index.html` is the template for the five language pages —
  `scripts/build_seo_pages.mjs` copies it with swapped meta, so edit the root
  and regenerate rather than editing `web/<lang>/index.html`.

## Generated / never commit

- `web/deck/` (entity pages + the `/deck/` index — rebuilt in CI before every deploy)
- `translation_cache.json` (GitHub Actions cache; durable copy at
  `refs/translation-cache/latest`; git-history seed as last resort)
- `data/` (scraper staging dir; `web/data/` is the published copy)

## Pipeline behavior

- `scraper/run.py` step order matters; `scraper/data_guard.py` aborts the
  publish if any dataset shrinks below 80% of the `web/data/` baseline
  (`DATA_GUARD_BYPASS=1` to override intentionally).
- `scrape_x` discovers @hololive_OCG result tweets via official news pages and
  aggregator blogs (not the timeline), appends new deck codes to root
  `deck_codes.json` and tweet URLs to `x_posts.json`, and deploy.yml commits
  both back — these two root files are CI-written as well as hand-curated.
  Tweet IDs already ingested (`scraped_ids`) or classified irrelevant
  (`ignored_ids`) are recorded in `x_posts.json` and never re-fetched; failed
  fetches are unrecorded so they retry next run.
- `scrape_event_reports` re-reads the official /cat_news/event/ report posts
  each run and appends their winners' Deck Log codes (event/placement shaped
  like the curated WGP entries) to `deck_codes.json`, skipping codes already
  there. Reports carry no oshi, so `scrape_decklog` falls back to the deck's
  oshi card.
- `scrape_x` and `scrape_hocg_logs` write `data/source_health.json`; a stale
  source (discovery/listing returns nothing, or its newest item is older than
  `X_STALE_DAYS` / `HOCG_STALE_DAYS`) becomes a run warning and one
  `source-stale` issue, edited in place each run, commented on when another
  source goes stale, closed when all are fresh.
- `scrape_hocg_logs` walks hocg-logs.holotune.jp/tournaments (HTML pages only
  — robots.txt disallows /api/ and /mcp — 1s delay), appends new deck codes
  to `deck_codes.json`, and records scraped tournament ids in root
  `hocg_logs_state.json` (CI-committed; date floor `BACKFILL_START`
  2026-06-27). Events are prefixed `ショップ大会 YYYY-MM - ` so the
  tournament view folds each month's shop events into one parent group.
- `scrape_decklog` reuses card lists from the published
  `web/data/decklog_decks.json` (codes are immutable snapshots) and fetches
  only codes absent from it; metadata is refreshed from `deck_codes.json`.
- Scrapers fail soft (skip + log) except `fetch_cards`, which crashes the run.
  The three holocardstrategy.jp scrapers (`scrape_tiers`, `scrape_all_decks`,
  `scrape_all_guides`) also fail soft: on a source-loss error `run.py` leaves the
  staging file absent and `_carry_forward_frozen` restores the last-good
  `web/data/` copy before the guard — a dead source freezes those datasets
  instead of crashing or emptying them (that domain went dead 2026-07); `scrape_rules` leaves `rules.json` absent
  when the official news listing is unreachable (5xx), so it carries forward
  the same way. Deploy
  failures auto-file a `pipeline-failure` issue.
- `web/data/meta.json` `generated_at` = data freshness shown in the footer;
  it comes from `build_indexes.py`, not deploy time. Running `build_indexes`
  by hand (to regenerate the derived files below) restamps it — restore
  `meta.json` afterwards unless the data really was re-scraped.
- `build_indexes.py` derives every list file the SPA fetches from the full
  datasets: `card_index.json`; `guides_index.json` + `guides/`;
  `decks_index.json` + `decks/`; `official_index.json` + `official/`;
  `decklog_index.json` + `decklog/<chunk>.json` (one chunk per event, per-card
  name/color/imageUrl dropped wherever `cards.json` has them). The SPA never
  fetches `all_guides.json`, `decks.json`, `official_decks.json` or
  `decklog_decks.json` (~40 MB) — those stay the scraper cache, the data-guard
  baseline and the SEO build's input. A list card that needs a new field gets
  it in the index builder, not by loading the full file; modals read the
  detail file named by the record's `detail_path` / `chunk`.
- `list_thumbs.py` (runs after the indexes) re-encodes the covers of the first
  12 cards (`LIST_THUMB_COUNT`) of the unfiltered guides list into
  `web/data/thumbs/*.webp` and writes `thumbs.json`, a source-URL → local-path
  map the list looks covers up in. Fails soft per cover; a cover missing from
  the map loads its original URL.
- `web/index.html` preloads the JSON that `app.js` `loadCoreData()` fetches
  (`<link rel="preload" as="fetch" crossorigin>`). Change the two lists
  together — a preload nothing fetches is a wasted download on every visit.
- `translate.py` runs under a wall-clock budget (`TRANSLATE_BUDGET_SECONDS`,
  1500 s in CI; job timeout 60 min): past it, strings fall back to source
  text uncached and the next run continues. The cache is written after every
  batch, the strongest model sees at most `MAX_STRONGEST_ITEMS` per pair per
  run, escalation batches are `ESCALATION_BATCH_SIZE` items, a 504 splits the
  batch instead of retrying, and 429 waits are capped — keep those when
  touching the ladder. Card zh-TW→ja/en entries not yet under
  `VERIFIED_KEY_PREFIX` are retranslated `MAX_REFRESH_ITEMS` per pair per run
  (old text shows until a new one passes) and re-keyed; once none are left the
  refresh is a no-op. Bump the prefix to redo them after a prompt change.
- Wrong card translation? Add it to root `translation_overrides.json`
  (hand-curated, `{source_lang: {source_text: {lang: text, "cards": [ids]}}}`),
  never to `web/data/` — the weekly run rebuilds that. Overrides beat the cache
  and Gemini and are never cached; a test checks every zh-TW key is current
  card text in `web/data/cards.json`.

## Analytics / consent

GA4 advanced consent mode: gtag.js always loads lazily; analytics_storage is
denied (cookieless pings only) until the visitor accepts the banner. Stored in
`localStorage('holo-consent')`. Privacy copy lives in `web/privacy.html` (5
languages) — keep it truthful when changing consent behavior.
