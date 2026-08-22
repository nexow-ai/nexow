
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  /* ── Styles ── */
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { background: ${colors.background}; }
    #pi-root {
      font-family: system-ui, sans-serif;
      background: ${colors.background};
      color: ${colors.text};
      height: 100%;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    #pi-toolbar {
      padding: 8px 10px;
      display: flex;
      gap: 8px;
      align-items: center;
      border-bottom: 1px solid ${colors.grid};
      flex-shrink: 0;
    }
    #pi-search {
      flex: 1;
      background: ${dark ? '#1e1e2e' : '#f0f0f5'};
      border: 1px solid ${colors.grid};
      border-radius: 6px;
      color: ${colors.text};
      padding: 5px 10px;
      font-size: 13px;
      outline: none;
    }
    #pi-search::placeholder { color: ${dark ? '#666' : '#aaa'}; }
    #pi-meta {
      font-size: 11px;
      color: ${dark ? '#888' : '#999'};
      white-space: nowrap;
    }
    #pi-scroll {
      flex: 1;
      overflow-y: auto;
      padding: 8px 10px 16px;
    }
    .section-label {
      font-size: 10px;
      font-weight: 700;
      letter-spacing: .08em;
      text-transform: uppercase;
      color: ${dark ? '#666' : '#bbb'};
      margin: 10px 0 4px;
      padding-left: 2px;
    }
    .market-card {
      background: ${dark ? '#16182a' : '#fff'};
      border: 1px solid ${colors.grid};
      border-radius: 8px;
      margin-bottom: 7px;
      overflow: hidden;
    }
    .market-card.pinned {
      border-color: ${colors.accent};
    }
    .card-header {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 8px 10px;
      cursor: pointer;
      user-select: none;
    }
    .card-header:hover { background: ${dark ? '#1e2038' : '#f5f5fb'}; }
    .pin-btn {
      background: none;
      border: none;
      cursor: pointer;
      font-size: 14px;
      padding: 0 2px;
      line-height: 1;
      opacity: .45;
      transition: opacity .15s, transform .15s;
      flex-shrink: 0;
    }
    .pin-btn.active { opacity: 1; transform: rotate(-45deg); }
    .pin-btn:hover { opacity: .85; }
    .card-title {
      flex: 1;
      font-size: 12.5px;
      font-weight: 600;
      line-height: 1.3;
    }
    .card-badges {
      display: flex;
      align-items: center;
      gap: 5px;
      flex-shrink: 0;
    }
    .badge {
      font-size: 10px;
      font-weight: 700;
      padding: 2px 5px;
      border-radius: 4px;
      background: ${dark ? '#2a2d45' : '#eef'};
      color: ${colors.text};
    }
    .badge.over { background: #c0392b22; color: #e74c3c; border: 1px solid #e74c3c66; }
    .chevron {
      font-size: 10px;
      color: ${dark ? '#666' : '#bbb'};
      transition: transform .2s;
      flex-shrink: 0;
    }
    .chevron.open { transform: rotate(90deg); }
    .card-body { padding: 0 10px 10px; display: none; }
    .card-body.open { display: block; }

    /* stacked bar */
    .stacked-wrap { margin-top: 4px; }
    .stacked-bar {
      display: flex;
      height: 18px;
      border-radius: 4px;
      overflow: hidden;
      gap: 1px;
    }
    .seg {
      transition: width .4s ease;
      min-width: 0;
    }
    .stacked-legend {
      margin-top: 6px;
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .legend-row {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
    }
    .legend-dot {
      width: 9px; height: 9px;
      border-radius: 50%;
      flex-shrink: 0;
    }
    .legend-name {
      flex: 1;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: ${colors.text};
    }
    .legend-price { font-weight: 700; font-size: 11px; }
    .legend-chg { font-size: 10px; margin-left: 2px; }
    .over-warn {
      font-size: 10px;
      color: #e74c3c;
      margin-top: 5px;
    }

    /* simple bar (1-2 contracts) */
    .contract-row {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      margin-top: 5px;
    }
    .contract-name {
      flex: 0 0 auto;
      max-width: 120px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: ${colors.text};
    }
    .bar-track {
      flex: 1;
      background: ${dark ? '#2a2d45' : '#e8e8f0'};
      border-radius: 3px;
      height: 8px;
      overflow: hidden;
    }
    .bar-fill {
      height: 100%;
      border-radius: 3px;
      background: ${colors.accent};
      transition: width .4s;
    }
    .bar-fill.yes { background: ${colors.up}; }
    .bar-fill.no  { background: ${colors.down}; }
    .contract-price { font-weight: 700; font-size: 11px; min-width: 26px; text-align: right; }
    .contract-chg   { font-size: 10px; min-width: 38px; text-align: right; }

    .up   { color: ${colors.up}; }
    .down { color: ${colors.down}; }
    .flat { color: ${dark ? '#888' : '#aaa'}; }

    #pi-empty {
      text-align: center;
      padding: 40px 20px;
      color: ${dark ? '#666' : '#bbb'};
      font-size: 13px;
    }
  `;
  document.head.appendChild(style);

  /* ── DOM ── */
  const root = document.createElement('div');
  root.id = 'pi-root';
  ctx.mount.appendChild(root);

  root.innerHTML = `
    <div id="pi-toolbar">
      <input id="pi-search" type="text" placeholder="🔍  Search markets…">
      <span id="pi-meta">Loading…</span>
    </div>
    <div id="pi-scroll"><div id="pi-empty">Loading markets…</div></div>
  `;

  const searchEl = root.querySelector('#pi-search');
  const metaEl   = root.querySelector('#pi-meta');
  const scrollEl = root.querySelector('#pi-scroll');

  /* ── State ── */
  let markets = [];
  let query   = '';
  let pins    = new Set();

  // Restore pins from storage
  const stored = await ctx.store.get('pi-pins');
  if (stored?.value) {
    try { pins = new Set(stored.value); } catch {}
  } else if (Array.isArray(stored)) {
    pins = new Set(stored);
  }

  // expanded state (per card, transient)
  const expanded = new Map();

  /* ── Palette for stacked bars ── */
  const PALETTE = [
    '#4e79a7','#f28e2b','#e15759','#76b7b2','#59a14f',
    '#edc948','#b07aa1','#ff9da7','#9c755f','#bab0ac',
    '#1f77b4','#ff7f0e','#2ca02c','#d62728','#9467bd',
  ];

  /* ── Helpers ── */
  function chgClass(v) {
    if (v > 0) return 'up';
    if (v < 0) return 'down';
    return 'flat';
  }
  function chgStr(v) {
    if (v == null) return '—';
    const s = (v > 0 ? '+' : '') + v + '¢';
    return s;
  }
  function fmtPrice(p) { return p != null ? p + '¢' : '—'; }

  /* ── Render ── */
  function renderAll() {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? markets.filter(m =>
          m.Name.toLowerCase().includes(q) ||
          (m.Contracts || []).some(c => c.Name.toLowerCase().includes(q))
        )
      : markets;

    const pinned   = filtered.filter(m => pins.has(String(m.ID)));
    const unpinned = filtered.filter(m => !pins.has(String(m.ID)));

    scrollEl.innerHTML = '';

    if (filtered.length === 0) {
      scrollEl.innerHTML = '<div id="pi-empty">No markets match your search.</div>';
      return;
    }

    if (pinned.length) {
      const lbl = document.createElement('div');
      lbl.className = 'section-label';
      lbl.textContent = '📌 Pinned';
      scrollEl.appendChild(lbl);
      pinned.forEach(m => scrollEl.appendChild(buildCard(m)));
    }

    if (unpinned.length) {
      if (pinned.length) {
        const lbl = document.createElement('div');
        lbl.className = 'section-label';
        lbl.textContent = 'All Markets';
        scrollEl.appendChild(lbl);
      }
      unpinned.forEach(m => scrollEl.appendChild(buildCard(m)));
    }
  }

  function buildCard(market) {
    const id = String(market.ID);
    const contracts = (market.Contracts || []).filter(c => c.Status === 'Open');
    const isPinned  = pins.has(id);

    // Book sum
    const prices = contracts.map(c => c.LastTradePrice ?? 0);
    const book   = prices.reduce((a, b) => a + b, 0);
    const bookRounded = Math.round(book * 100);
    const over   = bookRounded > 105;

    const isOpen = expanded.has(id) ? expanded.get(id) : (contracts.length <= 4);

    const card = document.createElement('div');
    card.className = 'market-card' + (isPinned ? ' pinned' : '');
    card.dataset.id = id;

    /* header */
    const hdr = document.createElement('div');
    hdr.className = 'card-header';

    const pinBtn = document.createElement('button');
    pinBtn.className = 'pin-btn' + (isPinned ? ' active' : '');
    pinBtn.title     = isPinned ? 'Unpin' : 'Pin to top';
    pinBtn.textContent = '📌';
    pinBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      togglePin(id);
    });

    const title = document.createElement('div');
    title.className   = 'card-title';
    title.textContent = market.Name;

    const badges = document.createElement('div');
    badges.className  = 'card-badges';

    const bookBadge = document.createElement('span');
    bookBadge.className = 'badge' + (over ? ' over' : '');
    bookBadge.textContent = 'Σ ' + bookRounded + '¢';
    badges.appendChild(bookBadge);

    const chev = document.createElement('span');
    chev.className = 'chevron' + (isOpen ? ' open' : '');
    chev.textContent = '▶';

    hdr.appendChild(pinBtn);
    hdr.appendChild(title);
    hdr.appendChild(badges);
    hdr.appendChild(chev);

    /* body */
    const body = document.createElement('div');
    body.className = 'card-body' + (isOpen ? ' open' : '');

    if (contracts.length >= 3) {
      buildStackedBody(body, contracts, book, over);
    } else {
      buildSimpleBody(body, contracts);
    }

    hdr.addEventListener('click', () => {
      const nowOpen = body.classList.toggle('open');
      chev.classList.toggle('open', nowOpen);
      expanded.set(id, nowOpen);
    });

    card.appendChild(hdr);
    card.appendChild(body);
    return card;
  }

  function buildStackedBody(body, contracts, book, over) {
    const total = contracts.reduce((s, c) => s + (c.LastTradePrice ?? 0), 0) || 1;

    const wrap = document.createElement('div');
    wrap.className = 'stacked-wrap';

    const bar = document.createElement('div');
    bar.className = 'stacked-bar';

    contracts.forEach((c, i) => {
      const pct = ((c.LastTradePrice ?? 0) / total) * 100;
      const seg = document.createElement('div');
      seg.className = 'seg';
      seg.style.width      = pct.toFixed(2) + '%';
      seg.style.background = PALETTE[i % PALETTE.length];
      seg.title = `${c.Name}: ${fmtPrice(c.LastTradePrice != null ? Math.round(c.LastTradePrice * 100) : null)}`;
      bar.appendChild(seg);
    });

    const legend = document.createElement('div');
    legend.className = 'stacked-legend';

    contracts.forEach((c, i) => {
      const raw    = c.LastTradePrice ?? null;
      const price  = raw != null ? Math.round(raw * 100) : null;
      const prevR  = c.PreviousClosePrice ?? null;
      const prev   = prevR != null ? Math.round(prevR * 100) : null;
      const chg    = (price != null && prev != null) ? price - prev : null;

      const row = document.createElement('div');
      row.className = 'legend-row';

      const dot = document.createElement('div');
      dot.className  = 'legend-dot';
      dot.style.background = PALETTE[i % PALETTE.length];

      const name = document.createElement('span');
      name.className   = 'legend-name';
      name.textContent = c.Name;

      const pr = document.createElement('span');
      pr.className   = 'legend-price';
      pr.textContent = fmtPrice(price);

      const ch = document.createElement('span');
      ch.className   = 'legend-chg ' + chgClass(chg);
      ch.textContent = chgStr(chg);

      row.appendChild(dot);
      row.appendChild(name);
      row.appendChild(pr);
      row.appendChild(ch);
      legend.appendChild(row);
    });

    wrap.appendChild(bar);
    wrap.appendChild(legend);

    if (over) {
      const warn = document.createElement('div');
      warn.className   = 'over-warn';
      const excess = Math.round(book * 100) - 100;
      warn.textContent = `⚠ Book is ${excess}¢ over par — implied vig`;
      wrap.appendChild(warn);
    }

    body.appendChild(wrap);
  }

  function buildSimpleBody(body, contracts) {
    contracts.forEach(c => {
      const raw   = c.LastTradePrice ?? null;
      const price = raw != null ? Math.round(raw * 100) : null;
      const prevR = c.PreviousClosePrice ?? null;
      const prev  = prevR != null ? Math.round(prevR * 100) : null;
      const chg   = (price != null && prev != null) ? price - prev : null;
      const pct   = price ?? 0;

      const isYes = c.Name === 'Yes';
      const isNo  = c.Name === 'No';

      const row = document.createElement('div');
      row.className = 'contract-row';

      const nm = document.createElement('span');
      nm.className   = 'contract-name';
      nm.textContent = c.Name;
      nm.title       = c.Name;

      const track = document.createElement('div');
      track.className = 'bar-track';
      const fill = document.createElement('div');
      fill.className = 'bar-fill' + (isYes ? ' yes' : isNo ? ' no' : '');
      fill.style.width = pct + '%';
      track.appendChild(fill);

      const pr = document.createElement('span');
      pr.className   = 'contract-price';
      pr.textContent = fmtPrice(price);

      const ch = document.createElement('span');
      ch.className   = 'contract-chg ' + chgClass(chg);
      ch.textContent = chgStr(chg);

      row.appendChild(nm);
      row.appendChild(track);
      row.appendChild(pr);
      row.appendChild(ch);
      body.appendChild(row);
    });
  }

  /* ── Pin logic ── */
  function togglePin(id) {
    if (pins.has(id)) {
      pins.delete(id);
    } else {
      pins.add(id);
    }
    savePins();
    renderAll();
  }

  async function savePins() {
    await ctx.store.put('pi-pins', Array.from(pins));
  }

  /* ── Search ── */
  searchEl.addEventListener('input', () => {
    query = searchEl.value;
    renderAll();
  });

  /* ── Fetch ── */
  async function fetchMarkets() {
    const res = await ctx.data.http({
      url: 'https://www.predictit.org/api/marketdata/all/',
      cacheSeconds: 60,
    });
    if (res.status !== 200) throw new Error('HTTP ' + res.status);
    const raw = res.data ?? JSON.parse(res.text);
    markets = (raw.markets || []).filter(m => m.Status === 'Open');
    markets.sort((a, b) => a.Name.localeCompare(b.Name));
    metaEl.textContent = `${markets.length} markets · ${new Date().toLocaleTimeString()}`;
    renderAll();
  }

  /* ── Boot & poll ── */
  try {
    await fetchMarkets();
  } catch (e) {
    scrollEl.innerHTML = `<div id="pi-empty">Failed to load: ${e.message}</div>`;
    metaEl.textContent = 'Error';
  }

  const timer = setInterval(async () => {
    try { await fetchMarkets(); } catch {}
  }, 60_000);
  ctx.onCleanup(() => clearInterval(timer));
}
