export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    #pi-root {
      display: flex; flex-direction: column; height: 100%;
      background: ${colors.background}; color: ${colors.text};
      font-family: system-ui, sans-serif; overflow: hidden;
    }
    #pi-toolbar {
      display: flex; gap: 8px; align-items: center;
      padding: 10px 12px; border-bottom: 1px solid ${colors.grid};
      flex-shrink: 0; flex-wrap: wrap;
    }
    #pi-toolbar input {
      flex: 1; min-width: 140px; padding: 6px 10px; border-radius: 6px;
      border: 1px solid ${colors.grid}; background: ${dark ? '#1e1e2e' : '#f5f5f5'};
      color: ${colors.text}; font-size: 13px; outline: none;
    }
    #pi-toolbar input:focus { border-color: ${colors.accent}; }
    .tab-btn {
      padding: 5px 12px; border-radius: 6px; border: 1px solid ${colors.grid};
      background: transparent; color: ${colors.text}; font-size: 12px;
      cursor: pointer; white-space: nowrap; transition: background 0.15s;
    }
    .tab-btn.active { background: ${colors.accent}; color: #fff; border-color: ${colors.accent}; }
    #pi-body { flex: 1; overflow-y: auto; padding: 10px 12px; }
    /* ── Movers ── */
    .mover-section-title {
      font-size: 11px; font-weight: 700; letter-spacing: .06em;
      text-transform: uppercase; color: ${colors.text}; opacity: .5;
      padding: 8px 0 4px;
    }
    .mover-row {
      display: grid; grid-template-columns: 1fr auto auto;
      align-items: center; gap: 8px;
      padding: 8px 10px; border-radius: 8px; margin-bottom: 5px;
      background: ${dark ? 'rgba(255,255,255,.04)' : 'rgba(0,0,0,.03)'};
      border: 1px solid ${colors.grid};
    }
    .mover-contract { font-weight: 600; font-size: 13px; }
    .mover-market { font-size: 10px; opacity: .5; margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .mover-price { font-size: 14px; font-weight: 700; text-align: right; }
    .mover-delta { font-size: 12px; font-weight: 700; text-align: right; min-width: 38px; }
    .delta-up { color: ${colors.up}; }
    .delta-dn { color: ${colors.down}; }
    /* ── Markets ── */
    .section-title {
      font-size: 11px; font-weight: 700; letter-spacing: .06em;
      text-transform: uppercase; opacity: .45; padding: 8px 2px 4px;
    }
    .market-card { border: 1px solid ${colors.grid}; border-radius: 10px; margin-bottom: 8px; overflow: hidden; }
    .market-card.pinned { border-color: ${colors.accent}; }
    .card-header {
      display: flex; align-items: center; gap: 6px;
      padding: 9px 12px; cursor: pointer; user-select: none;
      background: ${dark ? 'rgba(255,255,255,.03)' : 'rgba(0,0,0,.02)'};
    }
    .card-header:hover { background: ${dark ? 'rgba(255,255,255,.07)' : 'rgba(0,0,0,.05)'}; }
    .pin-btn {
      background: none; border: none; cursor: pointer; font-size: 15px;
      padding: 0 2px; opacity: .35; transition: opacity .15s, transform .15s; flex-shrink: 0;
    }
    .pin-btn:hover { opacity: 1; }
    .pin-btn.pinned { opacity: 1; transform: rotate(-30deg); }
    .card-title { font-size: 13px; font-weight: 600; flex: 1; line-height: 1.3; }
    .book-badge {
      font-size: 11px; font-weight: 700; padding: 2px 7px; border-radius: 12px; flex-shrink: 0;
      background: ${dark ? 'rgba(255,255,255,.1)' : 'rgba(0,0,0,.08)'};
    }
    .book-badge.over { background: ${colors.down}22; color: ${colors.down}; }
    .chevron { font-size: 11px; opacity: .45; flex-shrink: 0; transition: transform .2s; }
    .chevron.open { transform: rotate(90deg); }
    .card-body { padding: 10px 12px; border-top: 1px solid ${colors.grid}; }
    .over-warning { font-size: 11px; color: ${colors.down}; margin-bottom: 8px; font-weight: 600; }
    /* stacked bar */
    .stack-bar {
      display: flex; height: 20px; border-radius: 6px; overflow: hidden;
      background: ${dark ? '#ffffff15' : '#00000012'}; gap: 1px; margin-bottom: 8px;
    }
    .stack-seg { height: 100%; transition: width .4s; }
    .stack-legend { display: flex; flex-direction: column; gap: 4px; }
    .legend-row {
      display: grid; grid-template-columns: 10px 1fr auto auto;
      align-items: center; gap: 7px; font-size: 12px;
    }
    .legend-dot { width: 10px; height: 10px; border-radius: 3px; flex-shrink: 0; }
    .legend-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .legend-price { font-weight: 700; text-align: right; min-width: 28px; }
    .legend-chg { font-size: 11px; text-align: right; min-width: 44px; }
    /* single/dual rows */
    .contract-row { display: grid; grid-template-columns: 1fr auto auto; align-items: center; gap: 8px; padding: 4px 0; }
    .mini-bar-wrap { background: ${dark ? '#ffffff15' : '#00000012'}; border-radius: 4px; height: 5px; overflow: hidden; margin-top: 3px; }
    .mini-bar { height: 100%; border-radius: 4px; background: ${colors.accent}; }
    .contract-name { font-size: 12px; }
    .price-val { font-weight: 700; font-size: 13px; min-width: 28px; text-align: right; }
    .chg-val { font-size: 11px; min-width: 48px; text-align: right; }
    #status-bar { font-size: 11px; opacity: .4; padding: 4px 12px 6px; flex-shrink: 0; text-align: right; }
    .empty-msg { text-align: center; opacity: .5; padding: 40px 0; font-size: 14px; }
  `;
  document.head.appendChild(style);

  const root = document.createElement('div');
  root.id = 'pi-root';
  root.innerHTML = `
    <div id="pi-toolbar">
      <input id="pi-search" type="text" placeholder="🔍 Search markets…" />
      <button class="tab-btn active" data-tab="markets">📋 Markets</button>
      <button class="tab-btn" data-tab="movers">📈 Movers</button>
    </div>
    <div id="pi-body"><div class="empty-msg">Loading…</div></div>
    <div id="status-bar">Loading…</div>
  `;
  ctx.mount.appendChild(root);

  const body = root.querySelector('#pi-body');
  const searchEl = root.querySelector('#pi-search');
  const statusBar = root.querySelector('#status-bar');
  const tabBtns = root.querySelectorAll('.tab-btn');

  let allMarkets = [];
  let pinnedIds = new Set();
  let expandedIds = new Set();
  let query = '';
  let activeTab = 'markets';

  // Restore pins
  const pinList = await ctx.store.list();
  pinList.forEach(({ key }) => {
    if (key.startsWith('pin:')) pinnedIds.add(parseInt(key.slice(4)));
  });

  // Tab switching
  tabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      activeTab = btn.dataset.tab;
      tabBtns.forEach(b => b.classList.toggle('active', b.dataset.tab === activeTab));
      draw();
    });
  });

  searchEl.addEventListener('input', () => { query = searchEl.value.toLowerCase(); draw(); });

  // Color palette for stacked bars
  const PALETTE = [
    '#4f9cf9','#f96c4f','#4fc98e','#f9c94f','#b44ff9',
    '#4ff9f0','#f94f9c','#9cf94f','#e96fa8','#6f9be9',
    '#c06fe9','#6fe9c0','#e9c06f','#f97a4f','#4f6ef9',
  ];

  // ── Fetch ──────────────────────────────────────────────────────────────────
  async function fetchData() {
    const res = await ctx.data.http({
      url: 'https://www.predictit.org/api/marketdata/all/',
      cacheSeconds: 55,
    });
    if (res.status !== 200) {
      body.innerHTML = `<div class="empty-msg">Error ${res.status} — could not load PredictIt data.</div>`;
      return;
    }
    allMarkets = (res.data?.markets ?? []).filter(m => m.status === 'Open');
    statusBar.textContent = `${allMarkets.length} open markets · updated ${new Date().toLocaleTimeString()}`;
    draw();
  }

  // ── Helpers ────────────────────────────────────────────────────────────────
  function esc(s) {
    return (s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  }
  function price(c)  { return c.lastTradePrice  != null ? Math.round(c.lastTradePrice  * 100) : null; }
  function close(c)  { return c.lastClosePrice   != null ? Math.round(c.lastClosePrice  * 100) : null; }
  function delta(c)  { const p = price(c), cl = close(c); return p != null && cl != null ? p - cl : null; }
  function fmtDelta(d) {
    if (d == null || isNaN(d)) return '—';
    return (d > 0 ? '+' : '') + d + '¢';
  }
  function dClass(d) { return d == null ? '' : d > 0 ? 'delta-up' : d < 0 ? 'delta-dn' : ''; }
  function bookTotal(contracts) { return contracts.reduce((s,c) => s + (c.lastTradePrice ?? 0) * 100, 0); }

  // ── Movers ─────────────────────────────────────────────────────────────────
  function renderMovers() {
    const rows = [];
    for (const m of allMarkets) {
      for (const c of (m.contracts ?? [])) {
        const p = price(c), cl = close(c);
        if (p == null || cl == null) continue;
        const d = p - cl;
        if (d === 0) continue;
        rows.push({ marketName: m.shortName || m.name, contractName: c.shortName || c.name, p, d });
      }
    }
    rows.sort((a,b) => Math.abs(b.d) - Math.abs(a.d));
    const gainers = rows.filter(r => r.d > 0).slice(0, 10);
    const losers  = rows.filter(r => r.d < 0).slice(0, 10);

    if (!gainers.length && !losers.length) {
      body.innerHTML = '<div class="empty-msg">No overnight changes found.</div>';
      return;
    }

    const mkSection = (title, list) => {
      if (!list.length) return '';
      return `<div class="mover-section-title">${title}</div>` +
        list.map(r => `
          <div class="mover-row">
            <div>
              <div class="mover-contract">${esc(r.contractName)}</div>
              <div class="mover-market">${esc(r.marketName)}</div>
            </div>
            <div class="mover-price">${r.p}¢</div>
            <div class="mover-delta ${dClass(r.d)}">${fmtDelta(r.d)}</div>
          </div>`).join('');
    };

    body.innerHTML = mkSection('⬆ Biggest Gainers', gainers) + mkSection('⬇ Biggest Losers', losers);
  }

  // ── Markets ────────────────────────────────────────────────────────────────
  function renderMarkets() {
    const q = query.trim();
    const filtered = allMarkets.filter(m =>
      !q ||
      (m.shortName || m.name || '').toLowerCase().includes(q) ||
      (m.contracts ?? []).some(c => (c.shortName || c.name || '').toLowerCase().includes(q))
    );

    const pinned = filtered.filter(m => pinnedIds.has(m.id));
    const rest   = filtered.filter(m => !pinnedIds.has(m.id));

    body.innerHTML = '';
    if (!filtered.length) {
      body.innerHTML = '<div class="empty-msg">No markets match your search.</div>';
      return;
    }

    if (pinned.length) {
      const t = document.createElement('div');
      t.className = 'section-title'; t.textContent = '📌 Pinned';
      body.appendChild(t);
      pinned.forEach(m => body.appendChild(buildCard(m)));
    }
    const t2 = document.createElement('div');
    t2.className = 'section-title';
    t2.textContent = pinned.length ? 'All Markets' : 'Markets';
    body.appendChild(t2);
    rest.forEach(m => body.appendChild(buildCard(m)));
  }

  // ── Build card ─────────────────────────────────────────────────────────────
  function buildCard(market) {
    const contracts = (market.contracts ?? []).filter(c => c.status === 'Open');
    const isPinned  = pinnedIds.has(market.id);
    const isOpen    = expandedIds.has(market.id);
    const book      = bookTotal(contracts);
    const bookOver  = book > 105;
    const multi     = contracts.length >= 3;

    const card = document.createElement('div');
    card.className = 'market-card' + (isPinned ? ' pinned' : '');

    // Header
    const hdr = document.createElement('div');
    hdr.className = 'card-header';
    hdr.innerHTML = `
      <button class="pin-btn ${isPinned ? 'pinned' : ''}" title="${isPinned ? 'Unpin' : 'Pin'}">📌</button>
      <span class="card-title">${esc(market.shortName || market.name)}</span>
      <span class="book-badge ${bookOver ? 'over' : ''}">Σ ${Math.round(book)}¢</span>
      <span class="chevron ${isOpen ? 'open' : ''}">▶</span>
    `;
    card.appendChild(hdr);

    // Body
    const bdy = document.createElement('div');
    bdy.className = 'card-body';
    bdy.style.display = isOpen ? 'block' : 'none';

    if (bookOver) {
      const warn = document.createElement('div');
      warn.className = 'over-warning';
      warn.textContent = `⚠ Book is ${Math.round(book - 100)}¢ over par — prices may be stale or illiquid.`;
      bdy.appendChild(warn);
    }

    if (multi) {
      // Sort by price descending for visual clarity
      const sorted = [...contracts].sort((a,b) => (b.lastTradePrice ?? 0) - (a.lastTradePrice ?? 0));
      const totalRaw = sorted.reduce((s,c) => s + (c.lastTradePrice ?? 0), 0) || 1;

      const bar = document.createElement('div');
      bar.className = 'stack-bar';
      const legend = document.createElement('div');
      legend.className = 'stack-legend';

      sorted.forEach((c, i) => {
        const pct   = ((c.lastTradePrice ?? 0) / totalRaw) * 100;
        const p     = price(c);
        const d     = delta(c);
        const color = PALETTE[i % PALETTE.length];

        const seg = document.createElement('div');
        seg.className = 'stack-seg';
        seg.style.cssText = `width:${pct.toFixed(1)}%;background:${color};`;
        bar.appendChild(seg);

        const row = document.createElement('div');
        row.className = 'legend-row';
        row.innerHTML = `
          <div class="legend-dot" style="background:${color}"></div>
          <div class="legend-name" title="${esc(c.shortName||c.name)}">${esc(c.shortName||c.name)}</div>
          <div class="legend-price">${p != null ? p+'¢' : '—'}</div>
          <div class="legend-chg ${dClass(d)}">${fmtDelta(d)}</div>
        `;
        legend.appendChild(row);
      });

      bdy.appendChild(bar);
      bdy.appendChild(legend);
    } else {
      contracts.forEach(c => {
        const p = price(c);
        const d = delta(c);
        const row = document.createElement('div');
        row.className = 'contract-row';
        row.innerHTML = `
          <div>
            <div class="contract-name">${esc(c.shortName || c.name)}</div>
            <div class="mini-bar-wrap"><div class="mini-bar" style="width:${p ?? 0}%"></div></div>
          </div>
          <div class="price-val">${p != null ? p+'¢' : '—'}</div>
          <div class="chg-val ${dClass(d)}">${fmtDelta(d)}</div>
        `;
        bdy.appendChild(row);
      });
    }

    card.appendChild(bdy);

    // Pin button
    hdr.querySelector('.pin-btn').addEventListener('click', async e => {
      e.stopPropagation();
      if (pinnedIds.has(market.id)) {
        pinnedIds.delete(market.id);
        await ctx.store.delete('pin:' + market.id);
      } else {
        pinnedIds.add(market.id);
        await ctx.store.put('pin:' + market.id, true);
      }
      draw();
    });

    // Expand/collapse
    hdr.addEventListener('click', () => {
      if (expandedIds.has(market.id)) expandedIds.delete(market.id);
      else expandedIds.add(market.id);
      draw();
    });

    return card;
  }

  // ── Draw dispatcher ────────────────────────────────────────────────────────
  function draw() {
    if (activeTab === 'movers') renderMovers();
    else renderMarkets();
  }

  // ── Boot ───────────────────────────────────────────────────────────────────
  await fetchData();
  const timer = setInterval(fetchData, 60_000);
  ctx.onCleanup(() => clearInterval(timer));
}
