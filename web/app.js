import { renderDeckModal } from './components/deck-view.js';
import { renderCardGallery, renderCardDetail } from './components/card-view.js';
import { renderTournamentView, renderTournamentDeckModal } from './components/tournament-view.js';
import { renderGuidesView } from './components/guides-view.js';
import { renderRulesView } from './components/rules-view.js';
import { initI18n, setLang, getLang, applyStaticTranslations, t } from './i18n.js';
import { COLOR_HEX } from './utils/colors.js';

const TIER_LABEL = { '1': 'Tier 1', '2': 'Tier 2', '3': 'Tier 3', '4': 'Tier 4', 'official': 'Official' };
const TYPE_LABEL_KEY = { '主推': 'type_oshi', '成員': 'type_member', 'support': 'type_support', '吶喊': 'type_cheer' };
const GA_MEASUREMENT_ID = window.HOLOCARD_GA_ID || 'G-8WS4X0WWQQ';
const CONSENT_KEY = 'holo-consent';
const IOS_INSTALL_DISMISSED_KEY = 'holo-ios-install-dismissed-until';
const IOS_CHROME_INSTALL_DISMISSED_KEY = 'holo-ios-chrome-install-dismissed-until';
const ANDROID_INSTALL_DISMISSED_KEY = 'holo-android-install-dismissed-until';
const GA_PAGE_TITLES = {
  guides: 'HOLOCARD META - Deck Guides',
  tournament: 'HOLOCARD META - Tournament Decks',
  cards: 'HOLOCARD META - Card Search',
  rules: 'HOLOCARD META - Rules / Errata',
};

let cardsData = [];
let cardIndexData = [];
let tierData = null;
let decksData = [];
let decklogDecks = [];
let allGuides = [];
let officialDecks = [];
let rulesData = null;
let thumbMap = {};   // cover source URL → optimized same-origin copy (data/thumbs.json)
let currentView = 'guides';
const filters = {
  colors: new Set(),
  tiers: new Set(),
  types: new Set(),
  search: '',
};

const _loaded = { cards: false, decklog: false, tiers: false };
const _deckDetailLoaded = new Set();   // deck_ids whose detail file is merged into its list record
const _decklogChunks = new Map();      // chunk id → Promise<decks[] | null>
const _decklogDeckCache = new Map();   // deck_id → tournament deck with its card lists

function getGtag({ load = true } = {}) {
  window.dataLayer = window.dataLayer || [];
  if (typeof window.gtag !== 'function') {
    window.gtag = function(){ window.dataLayer.push(arguments); };
  }
  if (load && typeof window.holocardLoadGoogleTag === 'function') {
    window.holocardLoadGoogleTag();
  }
  return window.gtag;
}

function getGaPageLocation(viewName) {
  const url = new URL(window.location.href);
  url.searchParams.set('view', viewName);
  url.hash = '';
  return url.toString();
}

function trackGaEvent(eventName, params = {}, options = {}) {
  const gtag = getGtag(options);
  gtag('event', eventName, {
    view_name: currentView,
    site_language: getLang(),
    ...params,
  });
}

function trackGaPageView(viewName, options = {}) {
  trackGaEvent('page_view', {
    page_title: GA_PAGE_TITLES[viewName] || `HOLOCARD META - ${viewName}`,
    page_location: getGaPageLocation(viewName),
    view_name: viewName,
  }, options);
}

// ui_location = which control the visitor used ('sidebar' chips/buttons vs the
// 'active_filter_bar' pills under the topbar); filter_type = which filter set.
function trackFilterChange(filterType, filterValue, isActive, uiLocation) {
  trackGaEvent('filter_change', {
    filter_type: filterType,
    filter_value: filterValue,
    filter_state: isActive ? 'add' : 'remove',
    ui_location: uiLocation,
  });
}

function trackFilterClear(filterType, uiLocation) {
  trackGaEvent('filter_clear', {
    filter_type: filterType,
    ui_location: uiLocation,
  });
}

function trackContentOpen(openEventName, params) {
  trackGaEvent(openEventName, {
    event_role: 'key_event_candidate',
    ...params,
  });
}

function _fetchJSON(url, init) {
  return fetch(url, init).then(r => r.ok ? r.json() : null).catch(() => null);
}

// Everything the first paint of any view needs. The three deck lists are slim
// indexes (title, cover, colors, counts); a deck's cards and strategy text come
// from its detail file when its modal opens — see ensureDeckDetail. index.html
// preloads these URLs, so keep the two lists in step.
async function loadCoreData() {
  const [decksResp, guidesResp, officialResp, rulesResp, cardIndexResp, metaResp, thumbsResp] = await Promise.all([
    _fetchJSON('data/decks_index.json'),
    _fetchJSON('data/guides_index.json'),
    _fetchJSON('data/official_index.json'),
    _fetchJSON('data/rules.json'),
    _fetchJSON('data/card_index.json'),
    _fetchJSON('data/meta.json'),
    window.__holoThumbs || _fetchJSON('data/thumbs.json'),   // index.html starts this one itself
  ]);
  decksData = decksResp || [];
  allGuides = guidesResp || [];
  officialDecks = officialResp || [];
  rulesData = rulesResp;
  cardIndexData = cardIndexResp || [];
  thumbMap = thumbsResp || {};

  const footDate = document.getElementById('footMetaDate');
  if (footDate && metaResp?.generated_at) footDate.textContent = metaResp.generated_at;
}

async function ensureCardIndex() {
  if (cardIndexData.length) return;
  cardIndexData = (await _fetchJSON('data/card_index.json')) || [];
  updateNavCounts();
}

// Mark loaded only on success so a failed fetch retries on the next call;
// _inflight dedupes concurrent callers onto one request.
const _inflight = {};

// `background` marks a warm-up nobody is waiting on yet: the fetch is hinted
// low-priority so it doesn't crowd out the images of the view on screen.
function ensureCards({ background = false } = {}) {
  if (_loaded.cards) return Promise.resolve();
  if (!_inflight.cards) {
    _inflight.cards = _fetchJSON('data/cards.json', background ? { priority: 'low' } : undefined).then(data => {
      _inflight.cards = null;
      if (data) {
        _loaded.cards = true;
        cardsData = data;
        if (!cardIndexData.length) cardIndexData = cardsData;
        updateNavCounts();
      }
    });
  }
  return _inflight.cards;
}

// The tournament list: one slim record per deck (no card lists).
function ensureDecklog() {
  if (_loaded.decklog) return Promise.resolve();
  if (!_inflight.decklog) {
    _inflight.decklog = _fetchJSON('data/decklog_index.json').then(data => {
      _inflight.decklog = null;
      if (data) {
        _loaded.decklog = true;
        decklogDecks = data;
        updateNavCounts();
      }
    });
  }
  return _inflight.decklog;
}

// A tournament deck's card lists live in one small file per event
// (data/decklog/<chunk>.json); its index record names the chunk. Resolves null
// when the chunk can't be loaded — that fetch isn't cached, so reopening retries.
async function ensureDecklogDeck(deckId) {
  if (_decklogDeckCache.has(deckId)) return _decklogDeckCache.get(deckId);
  const entry = decklogDecks.find(d => d.deck_id === deckId);
  if (entry?.missing) return entry;   // unpublished-deck placeholder: no card lists exist
  if (!entry?.chunk) return null;
  if (!_decklogChunks.has(entry.chunk)) {
    _decklogChunks.set(entry.chunk, _fetchJSON(`data/decklog/${entry.chunk}.json`));
  }
  const decks = await _decklogChunks.get(entry.chunk);
  const deck = decks ? decks.find(d => d.deck_id === deckId) : null;
  if (!deck) {
    // The fetch failed, or the chunk is older than the index (the service
    // worker can answer with last week's copy while it revalidates). Either
    // way don't keep it: the retry must fetch again.
    _decklogChunks.delete(entry.chunk);
    return null;
  }
  for (const d of decks) _decklogDeckCache.set(d.deck_id, d);
  return deck;
}

// card_index.json reaches a returning visitor through the service worker
// stale-while-revalidate, so last visit's index can sit next to tournament data
// that already uses newer cards — and the slim tournament records carry no card
// names or images of their own to fall back on. When an id is unknown, fetch
// the index once more past the worker's cache (the query string is a cache
// miss there).
let _cardIndexRefetched = false;
async function ensureCardIndexKnows(cardIds) {
  if (_cardIndexRefetched || !cardIndexData.length) return;
  const known = new Set(cardIndexData.map(c => c.id));
  if (cardIds.every(id => !id || known.has(id))) return;
  _cardIndexRefetched = true;
  const fresh = await _fetchJSON(`data/card_index.json?fresh=${Date.now()}`);
  if (fresh?.length) {
    cardIndexData = fresh;
    updateNavCounts();
  }
}

// Tier ranking info is only shown inside a deck modal, so it loads with the
// first one rather than on every page view.
function ensureTierData() {
  if (_loaded.tiers) return Promise.resolve();
  if (!_inflight.tiers) {
    _inflight.tiers = _fetchJSON('data/tier_list.json').then(data => {
      _inflight.tiers = null;
      if (data) {
        _loaded.tiers = true;
        tierData = data;
      }
    });
  }
  return _inflight.tiers;
}

// Merge a deck's detail file (cards, strategy, key cards) into its list record,
// in whichever of the three lists holds it. Resolves false when the deck is
// known but its detail couldn't be loaded; nothing is cached then, so the
// modal's retry button fetches again.
async function ensureDeckDetail(deckId) {
  if (!deckId || _deckDetailLoaded.has(deckId)) return true;
  let ok = true;
  for (const list of [decksData, allGuides, officialDecks]) {
    const idx = list.findIndex(d => d.deck_id === deckId);
    if (idx < 0 || !list[idx].detail_path) continue;
    const detail = await _fetchJSON(list[idx].detail_path);
    if (detail) list[idx] = { ...list[idx], ...detail };
    else ok = false;
  }
  if (ok) _deckDetailLoaded.add(deckId);
  return ok;
}

// ── View / filter state coordination ─────────────────────────────────────
function _legacyFilters() {
  // Bridge multi-select Sets to the single-value shape existing components expect.
  return {
    color: filters.colors.size === 1 ? [...filters.colors][0] : 'all',
    colors: filters.colors,
    tier: filters.tiers.size === 1 ? [...filters.tiers][0] : 'all',
    tiers: filters.tiers,
    type: filters.types.size === 1 ? [...filters.types][0] : 'all',
    types: filters.types,
    search: filters.search,
  };
}

async function render() {
  const guidesView = document.getElementById('guidesView');
  const tournamentView = document.getElementById('tournamentView');
  const cardsView = document.getElementById('cardsView');
  const rulesView = document.getElementById('rulesView');

  guidesView.classList.toggle('active', currentView === 'guides');
  tournamentView.classList.toggle('active', currentView === 'tournament');
  cardsView.classList.toggle('active', currentView === 'cards');
  rulesView.classList.toggle('active', currentView === 'rules');

  // Show only relevant filter blocks per view.
  const filterSection = document.getElementById('filterSection');
  const tierBlock = document.getElementById('tierFilterBlock');
  const typeBlock = document.getElementById('typeFilterBlock');
  const colorHeader = document.querySelector('.filter-header[data-filter="color"]');
  const colorGrid = document.getElementById('colorDotGrid');

  const showColor = currentView === 'guides' || currentView === 'cards';
  const showTier = currentView === 'guides';
  const showType = currentView === 'cards';
  const showAnyFilter = showColor || showTier || showType;
  if (filterSection) filterSection.hidden = !showAnyFilter;
  if (colorHeader) colorHeader.hidden = !showColor;
  if (colorGrid) colorGrid.hidden = !showColor;
  if (tierBlock) tierBlock.hidden = !showTier;
  if (typeBlock) typeBlock.hidden = !showType;

  updateTopbar();
  updateActiveFilterBar();

  if (currentView === 'guides') {
    await ensureCardIndex();
    renderGuidesView(guidesView, allGuides, decksData, cardIndexData, _legacyFilters(), officialDecks, thumbMap);
    updateTopbarSubtitleFromGuides();
  } else if (currentView === 'tournament') {
    await Promise.all([ensureDecklog(), ensureCardIndex()]);
    if (!_loaded.decklog) {
      _renderLoadError(tournamentView);
    } else {
      await ensureCardIndexKnows(decklogDecks.map(d => d.oshi_card_id));
      renderTournamentView(tournamentView, decklogDecks, cardIndexData);
    }
  } else if (currentView === 'cards') {
    // Gallery cells and the color/type filters only read fields that
    // card_index.json (already loaded) carries, so the first paint doesn't wait
    // for the 5 MB card DB. That loads behind it: effect-text search and the
    // detail modal are what need it.
    const fromIndex = !_loaded.cards && !filters.search && cardIndexData.length > 0;
    if (!fromIndex) await ensureCards();
    if (!fromIndex && !_loaded.cards) {
      _renderLoadError(cardsView);
      document.getElementById('topbarSubtitle').textContent = '';
    } else {
      const cards = fromIndex ? cardIndexData : cardsData;
      renderCardGallery(cardsView, cards, _legacyFilters(), rulesData);
      document.getElementById('topbarSubtitle').textContent = t('topbar_subtitle_cards', { total: cards.length });
      if (fromIndex) _warmCardDb(cardsView);
    }
  } else if (currentView === 'rules') {
    await ensureCardIndex();
    renderRulesView(rulesView, rulesData, cardIndexData);
    document.getElementById('topbarSubtitle').textContent = t('topbar_subtitle_rules');
  }
}

// Start loading the card DB behind a gallery that was painted from the index.
// It is ~500 KB, so on a slow connection it waits for the first row of card
// images (or 3 s) instead of sharing the line with them. A card deep link is
// already waiting on the DB, and a tap or a search asks for it directly.
function _warmCardDb(galleryRoot) {
  if (parseRoute(window.location.hash).card) {
    ensureCards();
    return;
  }
  let started = false;
  const start = () => {
    if (started) return;
    started = true;
    ensureCards({ background: true });
  };
  const waiting = [...galleryRoot.querySelectorAll('.gallery-card-img')].slice(0, 4).filter(img => !img.complete);
  if (!waiting.length) {
    start();
    return;
  }
  let left = waiting.length;
  const settle = () => { if (--left <= 0) start(); };
  for (const img of waiting) {
    img.addEventListener('load', settle, { once: true });
    img.addEventListener('error', settle, { once: true });
  }
  window.setTimeout(start, 3000);
}

function _renderLoadError(container, onRetry = render) {
  container.innerHTML = `
    <div class="load-error">
      <div class="load-error-glyph" aria-hidden="true">⚠</div>
      <div class="load-error-title">${t('load_error_title')}</div>
      <div class="load-error-sub">${t('load_error_sub')}</div>
      <button class="empty-btn load-error-retry">${t('load_error_retry')}</button>
    </div>`;
  container.querySelector('.load-error-retry')?.addEventListener('click', () => onRetry());
}

function updateTopbar() {
  const titleKey = currentView === 'guides' ? 'nav_guides'
    : currentView === 'tournament' ? 'nav_tournament'
    : currentView === 'cards' ? 'nav_cards'
    : 'nav_rules';
  const label = t(titleKey);
  document.getElementById('topbarTitle').textContent = label;
  document.getElementById('crumbCur').textContent = label;
  document.getElementById('topbarSubtitle').textContent = '';
  if (currentView === 'tournament') {
    document.getElementById('topbarSubtitle').textContent = t('topbar_subtitle_tournament');
  }
}

function updateTopbarSubtitleFromGuides() {
  // Use the guides view's own count if it rendered one
  const cnt = document.getElementById('guidesCount');
  const sub = document.getElementById('topbarSubtitle');
  if (cnt && cnt.textContent.trim()) {
    sub.textContent = cnt.textContent.trim();
  }
}

// ── Routing ──────────────────────────────────────────────────────────────
// Hash grammar: #<view> · #deck/<id> · #tdeck/<code> · #card/<id> ·
// #<view>/card/<id> (card over any view) · #deck/<id>/card/<id> (nested).
// Clicks only set location.hash; the hashchange handler drives all view and
// modal state so deep links, back/forward, and in-app navigation share one path.
const VIEWS = ['guides', 'tournament', 'cards', 'rules'];
let _openDeck = null;   // { type: 'deck' | 'tdeck', id }
let _openCard = null;   // card id

function _decodeSeg(s) {
  try { return decodeURIComponent(s || ''); } catch { return s || ''; }
}

function parseRoute(hash) {
  const seg = String(hash || '').replace(/^#/, '').split('/');
  if (seg[0] === 'deck' && seg[1]) {
    return { view: 'guides', deck: { type: 'deck', id: _decodeSeg(seg[1]) }, card: seg[2] === 'card' && seg[3] ? _decodeSeg(seg[3]) : null };
  }
  if (seg[0] === 'tdeck' && seg[1]) {
    return { view: 'tournament', deck: { type: 'tdeck', id: _decodeSeg(seg[1]) }, card: seg[2] === 'card' && seg[3] ? _decodeSeg(seg[3]) : null };
  }
  if (seg[0] === 'card' && seg[1]) {
    return { view: 'cards', deck: null, card: _decodeSeg(seg[1]) };
  }
  if (VIEWS.includes(seg[0]) && seg[1] === 'card' && seg[2]) {
    return { view: seg[0], deck: null, card: _decodeSeg(seg[2]) };
  }
  return { view: VIEWS.includes(seg[0]) ? seg[0] : 'guides', deck: null, card: null };
}

function _hashFor(kind, id) {
  const enc = encodeURIComponent;
  if (kind === 'card') {
    if (_openDeck) return `#${_openDeck.type}/${enc(_openDeck.id)}/card/${enc(id)}`;
    if (currentView !== 'cards') return `#${currentView}/card/${enc(id)}`;
    return `#card/${enc(id)}`;
  }
  if (kind === 'tdeck') return `#tdeck/${enc(id)}`;
  if (kind === 'deck') return `#deck/${enc(id)}`;
  return '#' + currentView;
}

function navigateHash(target) {
  if (window.location.hash === target) {
    applyRoute(parseRoute(target));
    return;
  }
  window.location.hash = target;
}

async function applyRoute(route, { initial = false } = {}) {
  const viewChanged = route.view !== currentView;
  if (viewChanged || initial) {
    currentView = route.view;
    updateNavActive();
    if (viewChanged && !initial) trackGaPageView(currentView);
    // The four views share one scroller, so a view would otherwise open at the
    // offset the previous one was left at. Opening or closing a modal doesn't
    // change the view, so a list keeps its place under it.
    if (viewChanged && !initial) document.getElementById('mainContent').scrollTop = 0;
    await render();
  }
  if (_openCard && _openCard !== route.card) _closeCardModalEl();
  if (_openDeck && (!route.deck || route.deck.type !== _openDeck.type || route.deck.id !== _openDeck.id)) _closeDeckModalEl();
  if (route.deck && (!_openDeck || _openDeck.id !== route.deck.id || _openDeck.type !== route.deck.type)) {
    if (route.deck.type === 'tdeck') await openTournamentDeckById(route.deck.id);
    else await openDeckById(route.deck.id);
  }
  if (route.card && _openCard !== route.card) await openCardById(route.card);
}

// ── Nav (sidebar) ────────────────────────────────────────────────────────
function setupNav() {
  document.querySelectorAll('.nav-item[data-view]').forEach(btn => {
    const activate = () => {
      closeDrawer();
      navigateHash('#' + btn.dataset.view);
    };
    btn.addEventListener('click', activate);
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        activate();
      }
    });
  });
}

function updateNavActive() {
  document.querySelectorAll('.nav-item[data-view]').forEach(b =>
    b.classList.toggle('active', b.dataset.view === currentView));
}

function updateNavCounts() {
  const setText = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };
  // Guides count = unique tier-decks + guides + official
  const guidesCount = (decksData?.length || 0) +
    (officialDecks?.length || 0) +
    (allGuides?.filter(g => !decksData?.some(d => d.url === g.url)).length || 0);
  setText('navCountGuides', guidesCount || '·');
  setText('navCountTournament', decklogDecks?.length || (rulesData ? '·' : '·'));
  setText('navCountCards', cardIndexData?.length || cardsData?.length || '·');
  const rulesCount = ((rulesData?.restricted_cards?.length) || 0) +
    (Object.keys(rulesData?.errata || {}).length) +
    ((rulesData?.articles?.length) || 0);
  setText('navCountRules', rulesCount || '·');
}

// ── Filters: color dots + tier chips + type chips ────────────────────────
function setupFilters() {
  document.querySelectorAll('#colorDotGrid .color-dot').forEach(btn => {
    btn.addEventListener('click', () => {
      const v = btn.dataset.color;
      const nextActive = !filters.colors.has(v);
      if (nextActive) filters.colors.add(v);
      else filters.colors.delete(v);
      trackFilterChange('color', v, nextActive, 'sidebar');
      applyFilterUI();
      render();
    });
  });

  document.querySelectorAll('#tierChipRow .tier-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      const v = btn.dataset.tier;
      const nextActive = !filters.tiers.has(v);
      if (nextActive) filters.tiers.add(v);
      else filters.tiers.delete(v);
      trackFilterChange('tier', v, nextActive, 'sidebar');
      applyFilterUI();
      render();
    });
  });

  document.querySelectorAll('#typeChipRow .tier-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      const v = btn.dataset.type;
      const nextActive = !filters.types.has(v);
      if (nextActive) filters.types.add(v);
      else filters.types.delete(v);
      trackFilterChange('type', v, nextActive, 'sidebar');
      applyFilterUI();
      render();
    });
  });

  // Header "clear" buttons
  document.getElementById('colorFilterClear')?.addEventListener('click', (e) => {
    e.stopPropagation();
    filters.colors.clear();
    trackFilterClear('color', 'sidebar');
    applyFilterUI();
    render();
  });
  document.getElementById('tierFilterClear')?.addEventListener('click', (e) => {
    e.stopPropagation();
    filters.tiers.clear();
    trackFilterClear('tier', 'sidebar');
    applyFilterUI();
    render();
  });
  document.getElementById('typeFilterClear')?.addEventListener('click', (e) => {
    e.stopPropagation();
    filters.types.clear();
    trackFilterClear('type', 'sidebar');
    applyFilterUI();
    render();
  });

  document.getElementById('clearAllBtn')?.addEventListener('click', () => {
    filters.colors.clear();
    filters.tiers.clear();
    filters.types.clear();
    trackFilterClear('all', 'sidebar');
    applyFilterUI();
    render();
  });
}

function applyFilterUI() {
  // Update color dots
  document.querySelectorAll('#colorDotGrid .color-dot').forEach(btn => {
    const on = filters.colors.has(btn.dataset.color);
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', String(on));
  });
  document.querySelectorAll('#tierChipRow .tier-chip').forEach(btn => {
    const on = filters.tiers.has(btn.dataset.tier);
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', String(on));
  });
  document.querySelectorAll('#typeChipRow .tier-chip').forEach(btn => {
    const on = filters.types.has(btn.dataset.type);
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', String(on));
  });

  // Filter header counts + clear buttons
  const updHeader = (countId, clearId, n) => {
    const c = document.getElementById(countId);
    const x = document.getElementById(clearId);
    if (c) { c.hidden = n === 0; c.textContent = String(n); }
    if (x) x.hidden = n === 0;
  };
  updHeader('colorFilterCount', 'colorFilterClear', filters.colors.size);
  updHeader('tierFilterCount', 'tierFilterClear', filters.tiers.size);
  updHeader('typeFilterCount', 'typeFilterClear', filters.types.size);

  const totalFilters = filters.colors.size + filters.tiers.size + filters.types.size;
  const clearAll = document.getElementById('clearAllBtn');
  if (clearAll) clearAll.hidden = totalFilters === 0;
}

function updateActiveFilterBar() {
  const bar = document.getElementById('activeFilterBar');
  if (!bar) return;
  const totalFilters = filters.colors.size + filters.tiers.size + filters.types.size;
  if (totalFilters === 0) {
    bar.hidden = true;
    bar.innerHTML = '';
    return;
  }
  bar.hidden = false;

  const parts = [`<span class="active-filter-label">${t('active_filter_label')}</span>`];

  for (const v of filters.colors) {
    parts.push(`
      <button class="active-filter-pill" data-kind="color" data-value="${v}">
        <span class="active-filter-swatch" style="background:${COLOR_HEX[v] || '#888'}"></span>
        ${v}
        <span class="active-filter-x" aria-hidden="true">×</span>
      </button>`);
  }
  for (const v of filters.tiers) {
    const label = v === 'guide' ? t('guides_filter_guide') : (TIER_LABEL[v] || v);
    parts.push(`
      <button class="active-filter-pill" data-kind="tier" data-value="${v}">
        ${label}
        <span class="active-filter-x" aria-hidden="true">×</span>
      </button>`);
  }
  for (const v of filters.types) {
    parts.push(`
      <button class="active-filter-pill" data-kind="type" data-value="${v}">
        ${TYPE_LABEL_KEY[v] ? t(TYPE_LABEL_KEY[v]) : v}
        <span class="active-filter-x" aria-hidden="true">×</span>
      </button>`);
  }
  parts.push(`<button class="active-filter-clear" id="activeFilterClearAll">${t('active_filter_clear')}</button>`);
  bar.innerHTML = parts.join('');

  bar.querySelectorAll('.active-filter-pill').forEach(p => {
    p.addEventListener('click', () => {
      const kind = p.dataset.kind;
      const val = p.dataset.value;
      const set = kind === 'color' ? filters.colors : kind === 'tier' ? filters.tiers : filters.types;
      set.delete(val);
      trackFilterChange(kind, val, false, 'active_filter_bar');
      applyFilterUI();
      render();
    });
  });
  document.getElementById('activeFilterClearAll')?.addEventListener('click', () => {
    filters.colors.clear();
    filters.tiers.clear();
    filters.types.clear();
    trackFilterClear('all', 'active_filter_bar');
    applyFilterUI();
    render();
  });
}

// ── Topbar search ────────────────────────────────────────────────────────
function setupTopbarSearch() {
  const topSearch = document.getElementById('topbarSearch');
  if (!topSearch) return;
  let timeout;
  topSearch.addEventListener('input', () => {
    clearTimeout(timeout);
    timeout = setTimeout(() => {
      const v = topSearch.value.trim();
      filters.search = v;
      if (v.length >= 2) {
        trackGaEvent('search', { search_term: v });
      }

      if (currentView === 'guides') {
        const g = document.getElementById('guideSearch');
        if (g) {
          g.value = v;
          g.dispatchEvent(new Event('input'));
        }
      } else if (currentView === 'cards') {
        const c = document.getElementById('cardSearch');
        if (c) c.value = v;
        render();
      }
    }, 220);
  });
}

// ── Collapse / drawer ────────────────────────────────────────────────────
const appShell = () => document.getElementById('appShell');

function setupCollapse() {
  const btn = document.getElementById('collapseBtn');
  if (!btn) return;
  btn.addEventListener('click', () => {
    const app = appShell();
    const isCollapsed = app.dataset.collapsed === 'true';
    app.dataset.collapsed = isCollapsed ? 'false' : 'true';
  });
}

function openDrawer() {
  const app = appShell();
  if (app) app.dataset.drawer = 'open';
}
function closeDrawer() {
  const app = appShell();
  if (app) app.dataset.drawer = 'closed';
}

function setupDrawer() {
  document.getElementById('mobileHamburger')?.addEventListener('click', openDrawer);
  document.getElementById('mobileClose')?.addEventListener('click', closeDrawer);
  document.getElementById('mobileBackdrop')?.addEventListener('click', closeDrawer);
}

// ── Language (popover dropdown) ──────────────────────────────────────────
function renderLangSwitcher() {
  const current = getLang();
  const opts = document.querySelectorAll('#langPop .lang-opt');
  let activeOpt = null;
  opts.forEach(opt => {
    const on = opt.dataset.lang === current;
    opt.classList.toggle('is-active', on);
    opt.setAttribute('aria-selected', String(on));
    if (on) activeOpt = opt;
  });
  if (activeOpt) {
    const code = activeOpt.querySelector('.lang-opt-code')?.textContent;
    const name = activeOpt.querySelector('.lang-opt-name')?.textContent;
    const codeEl = document.getElementById('langTriggerCode');
    const nameEl = document.getElementById('langTriggerName');
    if (codeEl && code) codeEl.textContent = code;
    if (nameEl && name) nameEl.textContent = name;
  }
}

function setupLangSwitcher() {
  const trigger = document.getElementById('langTrigger');
  const pop = document.getElementById('langPop');
  const picker = document.getElementById('langPicker');
  if (!trigger || !pop || !picker) return;

  const openPop = () => {
    pop.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
  };
  const closePop = () => {
    pop.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
  };
  const togglePop = () => (pop.hidden ? openPop() : closePop());

  trigger.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePop();
  });

  document.addEventListener('click', (e) => {
    if (!pop.hidden && !picker.contains(e.target)) closePop();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !pop.hidden) {
      closePop();
      trigger.focus();
    }
  });

  pop.querySelectorAll('.lang-opt').forEach(opt => {
    const choose = () => {
      const previousLanguage = getLang();
      const selectedLanguage = opt.dataset.lang;
      setLang(selectedLanguage, { updateUrl: true });
      applyStaticTranslations();
      renderLangSwitcher();
      updateNavCounts();
      if (selectedLanguage !== previousLanguage) {
        // The common `site_language` param already carries the newly selected language.
        trackGaEvent('language_change', { previous_language: previousLanguage });
      }
      render();
      closePop();
      trigger.focus();
    };
    opt.addEventListener('click', choose);
    opt.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        choose();
      }
    });
  });
}

// ── Modals ───────────────────────────────────────────────────────────────
function _topOpenModal() {
  const cardModal = document.getElementById('cardModal');
  if (cardModal && !cardModal.hidden) return cardModal;
  const deckModal = document.getElementById('deckModal');
  if (deckModal && !deckModal.hidden) return deckModal;
  return null;
}

function _focusablesIn(root) {
  return [...root.querySelectorAll(
    "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])"
  )].filter(el => el.offsetParent !== null);
}

function _openModalEl(modal) {
  modal._restoreFocus = document.activeElement;
  modal.hidden = false;
  // One scroller per modal shows every deck or card in turn, and it keeps its
  // offset while hidden: without this the next one opens wherever the last
  // was left. A card closing over a deck doesn't come through here, so that
  // deck keeps its place. (After un-hiding: a hidden box can't be scrolled.)
  const scroller = modal.querySelector('#deckModalBody, #cardModalBody');
  if (scroller) scroller.scrollTop = 0;
  document.body.style.overflow = 'hidden';
  modal.querySelector('.modal-close')?.focus();
}

let _toastTimer;
function _showToast(msg) {
  let el = document.getElementById('appToast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'appToast';
    el.className = 'app-toast';
    el.setAttribute('role', 'status');
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add('is-visible');
  clearTimeout(_toastTimer);
  _toastTimer = window.setTimeout(() => el.classList.remove('is-visible'), 1800);
}

// Share the static, indexable /deck/<slug>/ URL when a guide/official deck
// modal is open (no card overlay) so links posted off-site point at pages
// search engines can crawl; every other route shares the hash URL as-is.
let _slugRegistry = null;
async function _staticShareUrl() {
  if (_openDeck?.type !== 'deck' || _openCard) return null;
  if (!_slugRegistry) _slugRegistry = await _fetchJSON('data/slug_registry.json');
  const slug = _slugRegistry?.[_openDeck.id];
  return slug ? new URL(`deck/${slug}/`, document.baseURI).href : null;
}

// What the share button refers to: the open card, else the open deck / guide /
// tournament deck, else the current view.
function _sharedContentParams() {
  if (_openCard) return { content_type: 'card', content_id: _openCard };
  if (_openDeck?.type === 'tdeck') {
    return { content_type: 'tournament_deck', content_id: _openDeck.id, content_source: 'decklog' };
  }
  if (_openDeck) {
    const { source, contentType } = _classifyDeck(_openDeck.id);
    return { content_type: contentType, content_id: _openDeck.id, content_source: source };
  }
  return { content_type: 'view', content_id: currentView };
}

async function shareCurrentRoute() {
  const url = (await _staticShareUrl()) || window.location.href;
  trackGaEvent('share', {
    method: navigator.share ? 'web_share' : 'clipboard',
    ..._sharedContentParams(),
  });
  if (navigator.share) {
    try { await navigator.share({ title: document.title, url }); } catch {}
    return;
  }
  try {
    await navigator.clipboard.writeText(url);
    _showToast(t('share_copied'));
  } catch {
    _showToast(url);
  }
}

// A deck id lives in exactly one dataset; that dataset decides both the GA
// content_source (official / tier / guide) and content_type (deck vs guide).
function _classifyDeck(deckId) {
  const source = officialDecks?.some(d => d.deck_id === deckId) ? 'official'
    : decksData?.some(d => d.deck_id === deckId) ? 'tier'
    : 'guide';
  return { source, contentType: source === 'guide' ? 'guide' : 'deck' };
}

// One open per item at a time: a second request for an item that is still
// loading (a double tap, a re-applied route) joins the first instead of
// fetching, rendering and reporting the open to GA a second time.
const _opening = new Map();
function _openOnce(key, open) {
  if (!_opening.has(key)) {
    _opening.set(key, open().finally(() => _opening.delete(key)));
  }
  return _opening.get(key);
}

// Opening a deck waits on a fetch, and the visitor can move on meanwhile (pick
// another deck, go back). The hash is the source of truth for what is open, so
// a body that finishes loading for a route that is no longer current is dropped.
function _routeStillOpens(type, id) {
  const deck = parseRoute(window.location.hash).deck;
  return !!deck && deck.type === type && deck.id === id;
}

// Fills the deck modal and resolves true, or false when the route moved on.
// On a failed detail fetch it shows the load error instead, whose retry button
// runs this again without reopening the modal.
async function _renderDeckModalBody(deckId) {
  const body = document.getElementById('deckModalBody');
  const [, , detailOk] = await Promise.all([ensureCardIndex(), ensureTierData(), ensureDeckDetail(deckId)]);
  if (!_routeStillOpens('deck', deckId)) return false;
  if (detailOk) {
    renderDeckModal(body, deckId, tierData, decksData, allGuides, officialDecks, cardIndexData);
  } else {
    _renderLoadError(body, () => _renderDeckModalBody(deckId));
  }
  return true;
}

function openDeckById(deckId) {
  return _openOnce(`deck/${deckId}`, async () => {
    if (!(await _renderDeckModalBody(deckId))) return;
    const { source, contentType } = _classifyDeck(deckId);
    const openEventName = contentType === 'guide' ? 'guide_open' : 'deck_open';
    trackGaEvent(openEventName, {
      event_role: 'key_event_candidate',
      content_type: contentType,
      content_id: deckId,
      content_source: source,
    });
    _openModalEl(document.getElementById('deckModal'));
    _openDeck = { type: 'deck', id: deckId };
  });
}

async function _renderTournamentDeckModalBody(decklogId) {
  const body = document.getElementById('deckModalBody');
  await Promise.all([ensureDecklog(), ensureCardIndex()]);
  const deck = await ensureDecklogDeck(decklogId);
  if (deck) {
    await ensureCardIndexKnows(
      [...(deck.oshi_cards || []), ...(deck.main_deck || []), ...(deck.cheer_deck || [])].map(c => c.card_id));
  }
  if (!_routeStillOpens('tdeck', decklogId)) return false;
  // A listed deck whose chunk didn't load is a network failure, not a bad id.
  const listed = decklogDecks.some(d => d.deck_id === decklogId && d.chunk);
  if (!deck && (listed || !_loaded.decklog)) {
    _renderLoadError(body, () => _renderTournamentDeckModalBody(decklogId));
  } else {
    renderTournamentDeckModal(body, decklogId, deck ? [deck] : [], cardIndexData);
  }
  return true;
}

function openTournamentDeckById(decklogId) {
  return _openOnce(`tdeck/${decklogId}`, async () => {
    if (!(await _renderTournamentDeckModalBody(decklogId))) return;
    trackContentOpen('deck_open', {
      content_type: 'tournament_deck',
      content_id: decklogId,
      content_source: 'decklog',
    });
    _openModalEl(document.getElementById('deckModal'));
    _openDeck = { type: 'tdeck', id: decklogId };
  });
}

// Fills the card modal and resolves true, or false when the route moved on
// while the card DB was loading. A failed load is shown as such, with a retry
// (which runs this again), rather than as "card not found".
async function _renderCardModalBody(cardId) {
  const body = document.getElementById('cardModalBody');
  await ensureCards();
  if (parseRoute(window.location.hash).card !== cardId) return false;
  if (!_loaded.cards) {
    _renderLoadError(body, () => _renderCardModalBody(cardId));
    return true;
  }
  const card = cardsData.find(c => c.id === cardId);
  if (card) trackGaEvent('card_open', { content_type: 'card', content_id: cardId });
  renderCardDetail(body, card, cardsData, rulesData);
  return true;
}

function openCardById(cardId) {
  return _openOnce(`card/${cardId}`, async () => {
    const modal = document.getElementById('cardModal');
    if (!_loaded.cards) {
      // The gallery paints from the index before the card DB is here, so a tap
      // may have to wait for it: open the modal on the loading line right
      // away rather than leave the tap without a response.
      document.getElementById('cardModalBody').innerHTML = `<div class="loading">${t('loading')}</div>`;
      _openModalEl(modal);
      _openCard = cardId;
    }
    if (!(await _renderCardModalBody(cardId))) return;
    if (_openCard !== cardId) {
      _openModalEl(modal);
      _openCard = cardId;
    }
  });
}

function _closeCardModalEl() {
  const modal = document.getElementById('cardModal');
  modal.hidden = true;
  _openCard = null;
  if (document.getElementById('deckModal').hidden) document.body.style.overflow = '';
  if (modal._restoreFocus?.focus && document.contains(modal._restoreFocus)) modal._restoreFocus.focus();
  modal._restoreFocus = null;
}

function _closeDeckModalEl() {
  const modal = document.getElementById('deckModal');
  modal.hidden = true;
  _openDeck = null;
  if (document.getElementById('cardModal').hidden) document.body.style.overflow = '';
  if (modal._restoreFocus?.focus && document.contains(modal._restoreFocus)) modal._restoreFocus.focus();
  modal._restoreFocus = null;
}

function setupModals() {
  const deckModal = document.getElementById('deckModal');
  const cardModal = document.getElementById('cardModal');

  document.addEventListener('click', async (e) => {
    const clickableCard = e.target.closest('.clickable-card');
    if (clickableCard && !e.target.closest('.gallery-card')) {
      const cardId = clickableCard.dataset.cardId;
      if (cardId) {
        await ensureCards();
        if (cardsData.some(c => c.id === cardId)) {
          trackGaEvent('select_content', {
            content_type: 'card',
            content_id: cardId,
            ui_location: 'inline_card',
          });
          navigateHash(_hashFor('card', cardId));
          return;
        }
      }
    }

    const tournamentDeckCard = e.target.closest('.tournament-deck-card');
    if (tournamentDeckCard) {
      const decklogId = tournamentDeckCard.dataset.decklogId;
      if (!decklogId) return;
      trackGaEvent('select_content', {
        content_type: 'tournament_deck',
        content_id: decklogId,
        content_source: 'decklog',
        ui_location: 'tournament_list',
      });
      navigateHash(_hashFor('tdeck', decklogId));
      return;
    }

    const deckCard = e.target.closest('.deck-card');
    if (deckCard) {
      const deckId = deckCard.dataset.deckId;
      const { source, contentType } = _classifyDeck(deckId);
      trackGaEvent('select_content', {
        content_type: contentType,
        content_id: deckId,
        content_source: source,
        ui_location: 'guide_list',
      });
      navigateHash(_hashFor('deck', deckId));
      return;
    }

    const galleryCard = e.target.closest('.gallery-card');
    if (galleryCard) {
      const cardId = galleryCard.dataset.cardId;
      trackGaEvent('select_content', {
        content_type: 'card',
        content_id: cardId,
        ui_location: 'card_gallery',
      });
      navigateHash(_hashFor('card', cardId));
      return;
    }
  });

  function closeModal(modal) {
    if (modal === cardModal && _openDeck) {
      navigateHash(`#${_openDeck.type}/${encodeURIComponent(_openDeck.id)}`);
    } else {
      navigateHash('#' + currentView);
    }
  }

  for (const modal of [deckModal, cardModal]) {
    modal.querySelector('.modal-backdrop')?.addEventListener('click', () => closeModal(modal));
    modal.querySelector('.modal-close')?.addEventListener('click', () => closeModal(modal));
    modal.querySelector('.modal-share')?.addEventListener('click', () => shareCurrentRoute());
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!cardModal.hidden) closeModal(cardModal);
      else if (!deckModal.hidden) closeModal(deckModal);
      else closeDrawer();
      return;
    }
    // Focus trap: keep Tab cycling inside the topmost open modal.
    if (e.key !== 'Tab') return;
    const modal = _topOpenModal();
    if (!modal) return;
    const focusables = _focusablesIn(modal);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const inside = modal.contains(document.activeElement);
    if (e.shiftKey && (!inside || document.activeElement === first)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (!inside || document.activeElement === last)) {
      e.preventDefault();
      first.focus();
    }
  });
}

function trackKeyOutboundLink(link, url) {
  const linkType = link.dataset.gaLink;
  if (linkType === 'decklog') {
    trackGaEvent('decklog_click', {
      event_role: 'key_event_candidate',
      content_id: link.dataset.gaItemId || '',
      link_domain: url.hostname,
      link_url: url.href,
    });
  } else if (linkType === 'source_guide') {
    trackGaEvent('source_guide_click', {
      event_role: 'key_event_candidate',
      content_id: link.dataset.gaItemId || '',
      link_domain: url.hostname,
      link_url: url.href,
    });
  }
}

function setupOutboundTracking() {
  document.addEventListener('click', (e) => {
    const link = e.target.closest('a[href]');
    if (!link) return;
    const href = link.getAttribute('href');
    if (!href) return;

    let url;
    try {
      url = new URL(href, window.location.href);
    } catch {
      return;
    }
    if (url.origin === window.location.origin) return;

    trackGaEvent('outbound_click', {
      link_domain: url.hostname,
      link_url: url.href,
    });
    trackKeyOutboundLink(link, url);
  });
}

// ── Cookie consent ───────────────────────────────────────────────────────
function getStoredConsent() {
  try { return localStorage.getItem(CONSENT_KEY); } catch { return null; }
}

// Runs fn once the visitor has made a consent choice (or immediately if already decided).
// Used to keep install prompts from stacking on top of the consent banner.
function afterConsentDecision(fn) {
  if (getStoredConsent()) { fn(); return; }
  document.addEventListener('holo-consent-decided', fn, { once: true });
}

function setupConsentBanner() {
  const banner = document.getElementById('consentBanner');
  const acceptBtn = document.getElementById('consentAccept');
  const declineBtn = document.getElementById('consentDecline');
  if (!banner || !acceptBtn || !declineBtn) return;

  const showBanner = (trigger) => {
    banner.hidden = false;
    requestAnimationFrame(() => banner.classList.add('is-visible'));
    trackGaEvent('consent_prompt', { prompt_action: 'show', prompt_trigger: trigger }, { load: false });
  };
  const hideBanner = () => {
    banner.classList.remove('is-visible');
    window.setTimeout(() => { banner.hidden = true; }, 180);
  };

  const choose = (value) => {
    try { localStorage.setItem(CONSENT_KEY, value); } catch {}
    hideBanner();
    document.dispatchEvent(new CustomEvent('holo-consent-decided'));
    if (value === 'granted' && typeof window.holocardConsentGranted === 'function') {
      window.holocardConsentGranted();
    }
    trackGaEvent('consent_update', { consent_state: value }, { load: false });
  };

  acceptBtn.addEventListener('click', () => choose('granted'));
  declineBtn.addEventListener('click', () => choose('denied'));
  document.getElementById('consentSettings')?.addEventListener('click', () => showBanner('settings'));

  if (!getStoredConsent()) showBanner('auto');
}

function setupIosInstallPrompt() {
  const prompt = document.getElementById('iosInstallPrompt');
  const body = document.getElementById('iosInstallBody');
  const laterBtn = document.getElementById('iosInstallLater');
  const dismissBtn = document.getElementById('iosInstallDismiss');
  if (!prompt || !laterBtn || !dismissBtn) return;

  const ua = navigator.userAgent || '';
  const isIos = /iPad|iPhone|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isSafari = /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo|Edg/i.test(ua);
  const isIosChrome = isIos && /CriOS/i.test(ua);
  const isIosSafari = isIos && isSafari;
  const isStandalone = window.navigator.standalone === true ||
    window.matchMedia('(display-mode: standalone)').matches;
  const platform = isIosChrome ? 'ios_chrome' : 'ios_safari';
  const storageKey = isIosChrome ? IOS_CHROME_INSTALL_DISMISSED_KEY : IOS_INSTALL_DISMISSED_KEY;

  let dismissedUntil = 0;
  try {
    dismissedUntil = Number(localStorage.getItem(storageKey) || 0);
  } catch {}

  if ((!isIosSafari && !isIosChrome) || isStandalone || Date.now() < dismissedUntil) return;

  if (isIosChrome && body) {
    body.textContent = t('install_prompt_ios_chrome_body');
  }

  const hidePrompt = (days, action) => {
    prompt.classList.remove('is-visible');
    window.setTimeout(() => { prompt.hidden = true; }, 180);
    try {
      localStorage.setItem(storageKey, String(Date.now() + days * 24 * 60 * 60 * 1000));
    } catch {}
    trackGaEvent('pwa_install_prompt', { platform, prompt_action: action });
  };

  afterConsentDecision(() => {
    window.setTimeout(() => {
      prompt.hidden = false;
      requestAnimationFrame(() => prompt.classList.add('is-visible'));
      trackGaEvent('pwa_install_prompt', { platform, prompt_action: 'show' });
    }, 2500);
  });

  laterBtn.addEventListener('click', () => hidePrompt(7, 'later'));
  dismissBtn.addEventListener('click', () => {
    trackGaEvent('pwa_install_accept', {
      event_role: 'key_event_candidate',
      platform,
      install_method: 'manual_instructions',
    });
    hidePrompt(30, 'acknowledged');
  });
}

function setupAndroidInstallPrompt() {
  const prompt = document.getElementById('androidInstallPrompt');
  const laterBtn = document.getElementById('androidInstallLater');
  const installBtn = document.getElementById('androidInstallNow');
  if (!prompt || !laterBtn || !installBtn) return;

  const ua = navigator.userAgent || '';
  const isAndroidChrome = /Android/i.test(ua) &&
    /Chrome/i.test(ua) &&
    !/EdgA|OPR|SamsungBrowser|DuckDuckGo|Firefox|CriOS|FxiOS/i.test(ua);
  const isStandalone = window.navigator.standalone === true ||
    window.matchMedia('(display-mode: standalone)').matches;

  if (!isAndroidChrome || isStandalone) return;

  let dismissedUntil = 0;
  try {
    dismissedUntil = Number(localStorage.getItem(ANDROID_INSTALL_DISMISSED_KEY) || 0);
  } catch {}
  if (Date.now() < dismissedUntil) return;

  let deferredPrompt = null;

  const setDismissedUntil = (days) => {
    try {
      localStorage.setItem(ANDROID_INSTALL_DISMISSED_KEY, String(Date.now() + days * 24 * 60 * 60 * 1000));
    } catch {}
  };

  const trackPromptAction = (action) => {
    trackGaEvent('pwa_install_prompt', { platform: 'android_chrome', prompt_action: action });
  };

  // action is omitted when the prompt closes for a reason already tracked by
  // its own event (pwa_installed).
  const hidePrompt = (days, action) => {
    prompt.classList.remove('is-visible');
    window.setTimeout(() => { prompt.hidden = true; }, 180);
    if (days > 0) setDismissedUntil(days);
    if (action) trackPromptAction(action);
  };

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredPrompt = event;
    afterConsentDecision(() => {
      window.setTimeout(() => {
        if (!deferredPrompt || window.matchMedia('(display-mode: standalone)').matches) return;
        prompt.hidden = false;
        requestAnimationFrame(() => prompt.classList.add('is-visible'));
        trackPromptAction('show');
      }, 1800);
    });
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    trackGaEvent('pwa_installed', {
      event_role: 'key_event_candidate',
      platform: 'android_chrome',
    });
    hidePrompt(365);
  });

  laterBtn.addEventListener('click', () => hidePrompt(7, 'later'));
  installBtn.addEventListener('click', async () => {
    if (!deferredPrompt) {
      hidePrompt(1, 'unavailable');
      return;
    }

    trackPromptAction('install_click');
    prompt.classList.remove('is-visible');

    const installPrompt = deferredPrompt;
    deferredPrompt = null;
    try {
      await installPrompt.prompt();
    } catch {
      hidePrompt(1, 'unavailable');
      return;
    }
    const choice = await installPrompt.userChoice;
    const outcome = choice && choice.outcome === 'accepted' ? 'accepted' : 'dismissed';
    setDismissedUntil(outcome === 'accepted' ? 365 : 14);
    window.setTimeout(() => { prompt.hidden = true; }, 180);
    if (outcome === 'accepted') {
      trackGaEvent('pwa_install_accept', {
        event_role: 'key_event_candidate',
        platform: 'android_chrome',
        install_method: 'browser_prompt',
      });
    }
    trackPromptAction(outcome === 'accepted' ? 'browser_prompt_accepted' : 'browser_prompt_dismissed');
  });
}

// ── Broken-image fallback ────────────────────────────────────────────────
// Deck/guide/card thumbnails are hotlinked to external hosts that can vanish
// (holocardstrategy.jp went dead 2026-07). The `error` event doesn't bubble,
// so we catch it in the capture phase and degrade gracefully: guide thumbnails
// and key-card images swap to their existing 🃏 placeholder; every other image
// (hero banner, emblem, oshi spotlight, card grids) hides instead of leaving a
// broken-image icon on screen.
function setupImageFallback() {
  document.addEventListener('error', (e) => {
    const el = e.target;
    if (!(el instanceof HTMLImageElement)) return;
    // A cover served from the optimized local copy (data/thumbs.json) falls
    // back to its original source once before degrading.
    if (el.dataset.fallbackSrc) {
      const original = el.dataset.fallbackSrc;
      delete el.dataset.fallbackSrc;
      el.src = original;
      return;
    }
    if (el.dataset.imgFallbackDone) return;
    el.dataset.imgFallbackDone = '1';
    if (el.classList.contains('guide-card-img')) {
      el.outerHTML = '<div class="guide-card-noimg">🃏</div>';
    } else if (el.classList.contains('keycard-img')) {
      el.outerHTML = '<div class="keycard-noimg">🃏</div>';
    } else {
      el.style.display = 'none';
    }
  }, true);
}

// ── Boot ─────────────────────────────────────────────────────────────────
async function init() {
  setupImageFallback();
  initI18n();
  applyStaticTranslations();
  renderLangSwitcher();
  setupNav();
  setupFilters();
  setupTopbarSearch();
  setupCollapse();
  setupDrawer();
  setupLangSwitcher();
  setupModals();
  setupOutboundTracking();
  setupConsentBanner();
  setupIosInstallPrompt();
  setupAndroidInstallPrompt();
  applyFilterUI();
  await loadCoreData();
  updateNavCounts();
  window.addEventListener('hashchange', () => {
    applyRoute(parseRoute(window.location.hash));
  });
  await applyRoute(parseRoute(window.location.hash), { initial: true });
  trackGaPageView(currentView, { load: false });
}

init();
