# HOLOCARD META

Fan-made meta database for the hololive OFFICIAL CARD GAME (hOCG / ホロカ):
auto-updated tier list, 100+ deck guides, WGP tournament results, and a
searchable card gallery in five languages (zh-TW / ja / en / fr / es).

**Live site:** https://holocardgame-meta.github.io/

## Architecture

```
weekly cron / manual dispatch
        │
        ▼
scraper/ (Python)
  fetch_cards → scrape_tiers → scrape_decks + scrape_all_guides → scrape_x
  → scrape_event_reports → scrape_hocg_logs → scrape_decklog → scrape_official → scrape_rules
  → translate (Gemini) → data guard → copy to web/data/ → build_indexes
  → list_thumbs
        │
        ▼
web/data/*.json + x_posts.json / deck_codes.json / hocg_logs_state.json
(committed weekly by CI)
        │
        ├── web/ — no-build vanilla-JS SPA (hash router, i18n, PWA + SW)
        └── scripts/build_seo_pages.mjs — language entry pages,
            /deck/<slug>/ entity pages, sitemap.xml
        │
        ▼
GitHub Pages
```

Key properties:

- **No backend, no build step.** The frontend is plain ES modules; data is
  static JSON fetched lazily per view.
- **Lists load indexes, modals load details.** `build_indexes.py` turns each
  full dataset into a slim list index plus small detail files (guides, tier
  decks, official decks; tournament decks get one file per event), so no deck
  list downloads a full dataset — `decklog_decks.json` alone is ~40 MB (the
  card gallery still loads `cards.json` whole, for effect-text search). The first
  twelve covers of the guides list are also served as optimized local WebP
  copies (`web/data/thumbs/`, built by `list_thumbs.py`).
- **Single source of truth for card colors** lives in `web/utils/colors.js`;
  romaji search aliases for talent names in `web/utils/aliases.js`.
- **Translations** (ja→zh-TW/en/fr/es, zh→…, en→…) run through Gemini with an
  hOCG terminology glossary. Output is checked for leaked source-language text
  (the ja→zh-TW shared-Han-script "echo") and under-translated strings are
  retried up a model ladder (flash-lite → flash → pro) rather than cached.
  Results are cached in `translation_cache.json`, written after every batch
  and persisted via GitHub Actions cache plus a durable copy at
  `refs/translation-cache/latest` (a non-branch ref); a cold cache seeds from
  that ref, then from git history. The step has a wall-clock budget
  (`TRANSLATE_BUDGET_SECONDS`, 25 min in CI): leftovers ship as source text
  and roll to the next run instead of the job timing out. Hand-verified
  corrections (e.g. official card text) go in `translation_overrides.json`
  and take precedence over the cache — `web/data/` is regenerated weekly, so
  edits there don't stick.
- **Data guard** (`scraper/data_guard.py`) refuses to publish any dataset that
  shrinks below 80% of the published baseline — a source-site redesign fails
  the run instead of silently shipping a gutted site. `rules.json` is checked
  per section (restricted_cards / errata / articles) so one volatile section
  can't veto the publish.

## URL structure

| URL | What it is |
|---|---|
| `/#guides` `/#tournament` `/#cards` `/#rules` | SPA views (hash-routed) |
| `/#deck/<id>` `/#tdeck/<code>` `/#card/<id>` | Deep links to modals; nested `/#deck/<id>/card/<id>` works. Guide/official deck modals share their static `/deck/<slug>/` URL instead |
| `/deck/` | Crawlable index of all deck pages (grouped by tier/guide/official), linked from the footer |
| `/deck/<slug>/` | Static, indexable per-deck pages (~144) with related-deck links, generated at build time |
| `/zh-TW/` `/ja/` `/en/` `/fr/` `/es/` | Language entry pages (full SPA copies with localized meta) |
| `/privacy.html` | Privacy policy (5 languages) |
| `/404.html` | Branded not-found page (noindex) |

Entity slugs are human-readable (derived from English titles, falling back to
talent romaji) and **permanently frozen** in `web/data/slug_registry.json` on
first assignment — source-title edits or later name collisions can never move
a published URL. To intentionally rename a page, edit its registry entry.

## CI/CD

`deploy.yml` has four paths:

| Trigger | Behavior |
|---|---|
| Push to `master` | Frontend checks → build SEO/entity pages from committed data → deploy |
| Weekly cron (Mon 06:00 UTC) or manual dispatch | Restore translation cache → scrape + translate → **data guard** → rebuild SEO pages with fresh data → commit `web/data/` + `sitemap.xml` → deploy |
| Any job failure | `alert-on-failure` opens or updates a `pipeline-failure` issue; a later successful scrape auto-closes it (`close-issue-on-success`) |
| A scraper source goes stale (per `data/source_health.json`) | `source-health` opens or updates a `source-stale` issue; it auto-closes once every source is fresh |

`ci.yml` runs ruff + pytest + frontend checks on every push/PR;
`guard-google-tags.yml` protects the GA / site-verification tags.

## Local development

```bash
uv sync                              # install dependencies
$env:GEMINI_API_KEY="your-key"       # PowerShell (Linux/Mac: export GEMINI_API_KEY=...)

uv run python -m scraper.run         # full scrape + translate + guard + indexes
uv run python -m http.server 8080 --directory web   # serve frontend

uv run pytest                        # 63 tests (parsers, data guard, translation, concurrency, indexes)
uv run ruff check scraper scripts tests

node scripts/build_seo_pages.mjs     # regenerate language/entity pages + sitemap
node scripts/check_seo_pages.mjs     # …and the other check_*.mjs guards
uv run python scripts/build_og_image.py   # re-render og-image.png (needs local Chrome)
```

Pre-commit hooks (`.githooks/`, enabled via `core.hooksPath`) rebuild the SEO
pages and run all four frontend check scripts on every commit.

## Operations runbook

- **Data guard tripped intentionally?** (e.g. a real content purge upstream)
  → re-run with `DATA_GUARD_BYPASS=1`.
- **Pipeline failing?** Check the auto-filed `pipeline-failure` issue for the
  run link; the stale-but-complete site stays live until a run succeeds.
- **Cold translation cache?** The deploy workflow self-seeds from
  `refs/translation-cache/latest` (published by every scrape run), falling
  back to git history; nothing to do.
- **Changed any precached asset?** Bump `CACHE_NAME` in `web/sw.js`.
- **Analytics/consent:** GA4 runs in *advanced consent mode* — gtag.js always
  loads lazily, but only cookieless anonymous pings are sent until the visitor
  accepts the banner. Choice is stored in `localStorage('holo-consent')`.
  Every event and parameter is listed in `docs/analytics-events.md` — update
  it when adding or renaming one (`scripts/check_key_ga_events.mjs` fails if
  an event is missing from the doc).

## Data sources

- Card data: [hololive-cardgame/cards](https://github.com/hololive-cardgame/cards) (1,700+ cards)
- Tier list & deck guides: [ホロカ攻略ギルド](https://www.holocardstrategy.jp/)
- Tournament decks: Bushiroad Deck Log (via @hololive_OCG result posts)
- Official recommended decks & rules: [hololive OFFICIAL CARD GAME](https://hololive-official-cardgame.com/)

## Disclaimer

Fan-made project, not affiliated with COVER Corp. or Bushiroad.
All card data and images © 2016 COVER Corp. / hololive OFFICIAL CARD GAME.
