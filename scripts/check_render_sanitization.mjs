const TEXT_PAYLOAD = '<svg/onload=alert(1)>';
const ATTR_PAYLOAD = 'x" onmouseover="alert(1)';
const BAD_URL = 'javascript:alert(1)';

function makeElement(id = '') {
  return {
    id,
    innerHTML: '',
    textContent: '',
    placeholder: '',
    value: '',
    hidden: false,
    style: {},
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener() {},
    removeEventListener() {},
    click() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    setAttribute() {},
    insertAdjacentHTML(_pos, html) { this.innerHTML += html; },
  };
}

let elements;

function resetDom() {
  elements = new Map();
  globalThis.window = {
    location: { search: '' },
  };
  Object.defineProperty(globalThis, 'navigator', {
    value: { languages: ['en'], language: 'en' },
    configurable: true,
  });
  globalThis.localStorage = {
    getItem() { return null; },
    setItem() {},
  };
  globalThis.document = {
    title: '',
    documentElement: makeElement('html'),
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, makeElement(id));
      return elements.get(id);
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
}

function assertSanitized(label, html) {
  const forbidden = [
    TEXT_PAYLOAD,
    '<svg/onload',
    ' onmouseover="',
    BAD_URL,
  ];
  const found = forbidden.filter(token => html.includes(token));
  if (found.length) {
    throw new Error(`${label} leaked unsafe token(s): ${found.join(', ')}`);
  }
}

function emptyFilters() {
  return { colors: new Set(), tiers: new Set(), types: new Set(), search: '' };
}

resetDom();
const [
  { renderCardGallery, renderCardDetail },
  { renderRulesView },
  { renderGuidesView },
  { renderTournamentView, renderTournamentDeckModal, pendingTournamentGroupHtml },
  { renderDeckModal },
] = await Promise.all([
  import('../web/components/card-view.js'),
  import('../web/components/rules-view.js'),
  import('../web/components/guides-view.js'),
  import('../web/components/tournament-view.js'),
  import('../web/components/deck-view.js'),
]);

resetDom();
{
  const container = makeElement('cards');
  renderCardGallery(container, [{
    id: `card-${ATTR_PAYLOAD}`,
    name: TEXT_PAYLOAD,
    imageUrl: BAD_URL,
    type: TEXT_PAYLOAD,
    bloom: TEXT_PAYLOAD,
    color: '白',
  }], emptyFilters(), {});
  assertSanitized('card gallery', container.innerHTML);
}

resetDom();
{
  const cardId = `rule-${ATTR_PAYLOAD}`;
  const container = makeElement('rules');
  renderRulesView(container, {
    scraped_at: TEXT_PAYLOAD,
    restricted_cards: [cardId],
    errata: {
      [cardId]: { title: { en: TEXT_PAYLOAD }, date: TEXT_PAYLOAD },
    },
    articles: [{
      title: { en: TEXT_PAYLOAD },
      url: BAD_URL,
      date: TEXT_PAYLOAD,
      type: ATTR_PAYLOAD,
      card_ids: [ATTR_PAYLOAD],
    }],
  }, [{
    id: cardId,
    name: TEXT_PAYLOAD,
    imageUrl: BAD_URL,
  }]);
  assertSanitized('rules view', container.innerHTML);
}

resetDom();
{
  renderGuidesView(makeElement('guides'), [{
    deck_id: `guide-${ATTR_PAYLOAD}`,
    title: { en: TEXT_PAYLOAD, ja: TEXT_PAYLOAD },
    description: { en: TEXT_PAYLOAD },
    deck_image: BAD_URL,
    date: TEXT_PAYLOAD,
    cards: [],
    strategy: [],
  }], [], [], emptyFilters(), []);
  assertSanitized('guides view', document.getElementById('guidesGrid').innerHTML);
}

resetDom();
{
  // A cover with a local optimized copy: both the mapped path and the
  // original URL kept as the fallback are scraped-data positions.
  const cover = `https://covers.example/${ATTR_PAYLOAD}.png`;
  renderGuidesView(makeElement('guides'), [{
    deck_id: 'guide-thumb',
    title: { en: 'thumb' },
    thumb: cover,
  }, {
    deck_id: 'guide-thumb-bad-target',
    title: { en: 'thumb' },
    thumb: 'https://covers.example/ok.png',
  }], [], [], emptyFilters(), [], {
    [cover]: `data/thumbs/${ATTR_PAYLOAD}.webp`,
    'https://covers.example/ok.png': BAD_URL,
  });
  const html = document.getElementById('guidesGrid').innerHTML;
  if (!html.includes('data-fallback-src=')) {
    throw new Error('guides view: the local-cover path was not rendered');
  }
  assertSanitized('guides view (local covers)', html);
}

resetDom();
{
  const container = makeElement('tournament');
  const oshiCardId = `oshi-${ATTR_PAYLOAD}`;
  renderTournamentView(container, [{
    deck_id: `decklog-${ATTR_PAYLOAD}`,
    title: TEXT_PAYLOAD,
    oshi: TEXT_PAYLOAD,
    event: TEXT_PAYLOAD,
    event_date: '9999-01-01',
    placement: TEXT_PAYLOAD,
    oshi_cards: [{ card_id: oshiCardId, count: 1 }],
    main_deck: [],
    cheer_deck: [],
    main_deck_count: 0,
    cheer_deck_count: 0,
  }], [{
    id: oshiCardId,
    imageUrl: BAD_URL,
  }]);
  // Deck cards are only put in the DOM when their group is opened, so check
  // the group bodies the view would insert, not just the headers.
  const groupBodies = pendingTournamentGroupHtml();
  if (!groupBodies.includes('tournament-deck-card')) {
    throw new Error('tournament view: no deck card markup was produced to check');
  }
  assertSanitized('tournament view', container.innerHTML + groupBodies);
}

resetDom();
{
  // The same list rendered from an index record (decklog_index.json shape).
  const container = makeElement('tournamentIndex');
  const oshiCardId = `oshi-${ATTR_PAYLOAD}`;
  renderTournamentView(container, [{
    deck_id: `decklog-${ATTR_PAYLOAD}`,
    title: TEXT_PAYLOAD,
    oshi: TEXT_PAYLOAD,
    event: TEXT_PAYLOAD,
    event_date: '9999-01-01',
    placement: TEXT_PAYLOAD,
    oshi_card_id: oshiCardId,
    chunk: ATTR_PAYLOAD,
    main_deck_count: ATTR_PAYLOAD,
    cheer_deck_count: ATTR_PAYLOAD,
  }], [{
    id: oshiCardId,
    imageUrl: BAD_URL,
  }]);
  assertSanitized('tournament view (index record)', container.innerHTML + pendingTournamentGroupHtml());
}

// Modal renderers — these display the richest scraped content (guide strategy
// text, official deck blurbs, tournament metadata), so every scraped string
// position gets a payload.

resetDom();
{
  const container = makeElement('deckModalGuide');
  const deckId = `deck-${ATTR_PAYLOAD}`;
  renderDeckModal(container, deckId, {
    tiers: [{
      tier: 1,
      decks: [{
        id: deckId,
        name: TEXT_PAYLOAD,
        vtuber: TEXT_PAYLOAD,
        image: BAD_URL,
        colors: TEXT_PAYLOAD,
        features: { en: [TEXT_PAYLOAD] },
      }],
    }],
  }, [{
    deck_id: deckId,
    title: { ja: TEXT_PAYLOAD, en: TEXT_PAYLOAD },
    description: { en: TEXT_PAYLOAD },
    date: TEXT_PAYLOAD,
    url: BAD_URL,
    deck_image: BAD_URL,
    cards: [{ name: TEXT_PAYLOAD, card_id: ATTR_PAYLOAD, image: BAD_URL, role: { en: TEXT_PAYLOAD }, count: ATTR_PAYLOAD }],
    strategy: [{ title: { en: TEXT_PAYLOAD }, text: { en: TEXT_PAYLOAD } }],
  }], [], [], []);
  assertSanitized('deck modal (guide)', container.innerHTML);
}

resetDom();
{
  const container = makeElement('deckModalOfficial');
  const deckId = `official-${ATTR_PAYLOAD}`;
  renderDeckModal(container, deckId, null, [], [], [{
    deck_id: deckId,
    title: TEXT_PAYLOAD,
    description: { en: TEXT_PAYLOAD },
    date: TEXT_PAYLOAD,
    source: TEXT_PAYLOAD,
    url: BAD_URL,
    oshi: TEXT_PAYLOAD,
    oshi_image: BAD_URL,
    oshi_card_id: ATTR_PAYLOAD,
    key_cards: [{ name: TEXT_PAYLOAD, card_id: ATTR_PAYLOAD, imageUrl: BAD_URL, text: { en: TEXT_PAYLOAD } }],
    main_deck: [{ card_id: ATTR_PAYLOAD, imageUrl: BAD_URL, count: ATTR_PAYLOAD }],
    cheer_deck: [{ card_id: ATTR_PAYLOAD, imageUrl: BAD_URL, count: 4 }],
    strategy: [{ text: { en: TEXT_PAYLOAD } }],
  }], []);
  assertSanitized('deck modal (official)', container.innerHTML);
}

resetDom();
{
  // Scraper-stamped phases: the data-driven render path. `phase` is scraped
  // data flowing into a class attribute, so a payload there must be
  // neutralized (deck-view whitelists it), and stamped/unstamped chunk text
  // must still be escaped.
  const container = makeElement('deckModalOfficialPhased');
  const deckId = `official-phased-${ATTR_PAYLOAD}`;
  renderDeckModal(container, deckId, null, [], [], [{
    deck_id: deckId,
    title: TEXT_PAYLOAD,
    strategy: [
      { text: { en: TEXT_PAYLOAD } },
      { text: { en: TEXT_PAYLOAD }, phase: 'early' },
      { text: { en: TEXT_PAYLOAD }, phase: ATTR_PAYLOAD },
      { text: { en: TEXT_PAYLOAD }, phase: 'late' },
    ],
  }], []);
  assertSanitized('deck modal (official, stamped phases)', container.innerHTML);
}

resetDom();
{
  const container = makeElement('cardDetail');
  const card = {
    id: `card-${ATTR_PAYLOAD}`,
    name: TEXT_PAYLOAD,
    imageUrl: BAD_URL,
    type: '主推',
    color: TEXT_PAYLOAD,
    life: TEXT_PAYLOAD,
    product: TEXT_PAYLOAD,
    tag: `${TEXT_PAYLOAD}/#${TEXT_PAYLOAD}`,
    oshiSkill: { name: TEXT_PAYLOAD, holoPower: TEXT_PAYLOAD, effect: { en: TEXT_PAYLOAD } },
    spSkill: { name: TEXT_PAYLOAD, holoPower: TEXT_PAYLOAD, effect: { en: TEXT_PAYLOAD } },
  };
  renderCardDetail(container, card, [card], {
    restricted_cards: [card.id],
    errata: { [card.id]: { title: { en: TEXT_PAYLOAD } } },
    articles: [{ title: { en: TEXT_PAYLOAD }, url: BAD_URL, date: TEXT_PAYLOAD, card_ids: [card.id] }],
  });
  assertSanitized('card detail modal', container.innerHTML);
}

resetDom();
{
  const container = makeElement('tournamentModal');
  const decklogId = `decklog-${ATTR_PAYLOAD}`;
  const cardId = `tcard-${ATTR_PAYLOAD}`;
  renderTournamentDeckModal(container, decklogId, [{
    deck_id: decklogId,
    title: TEXT_PAYLOAD,
    oshi: TEXT_PAYLOAD,
    event: TEXT_PAYLOAD,
    placement: TEXT_PAYLOAD,
    url: BAD_URL,
    oshi_cards: [{ card_id: cardId, count: ATTR_PAYLOAD }],
    main_deck: [{ card_id: cardId, count: 1, name: TEXT_PAYLOAD, image: BAD_URL }],
    cheer_deck: [{ card_id: cardId, count: 1 }],
  }], [{ id: cardId, name: TEXT_PAYLOAD, imageUrl: BAD_URL, color: TEXT_PAYLOAD }]);
  assertSanitized('tournament deck modal', container.innerHTML);
}

console.log('render sanitization checks passed');
