
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Styles ──────────────────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: system-ui, sans-serif; }
    #pi-root {
      display: flex; flex-direction: column; height: 100%;
      background: ${colors.background}; color: ${colors.text};
      font-size: 13px; overflow: hidden;
    }
    #pi-toolbar {
      display: flex; align-items: center; gap: 8px;
      padding: 8px 10px; border-bottom: 1px solid ${colors.grid};
      flex-shrink: 0; flex-wrap: wrap;
    }
    #pi-search {
      flex: 1; min-width: 140px; padding: 5px 8px;
      border-radius: 6px; border: 1px solid ${colors.grid};
      background: ${dark ? '#1e1e2e' : '#f5f5f5'}; color: ${colors.text};
      font-size: 13px;
    }
    .tab-btn {
      padding: 5px 12px; border-radius: 6px; border: 1px solid ${colors.grid};
      background: transparent; color: ${colors.text}; cursor: pointer; font-size: 12px;
    }
    .tab-btn.active {
      background: ${colors.accent}; color: #fff; border-color: ${colors.accent};
    }
    #snapshot-bar {
      display: flex; align-items: center; gap: 8px; flex-shrink: 0;
      padding: 4px 10px; font-size: 11px;
      background: ${dark ? '#1a1a2a' : '#f0f0f8'};
      border-bottom: 1px solid ${colors.grid};
    }
    #snapshot-label { color: ${colors.text}; opacity: 0.7; }
    #stale-badge {
      display: none; background: #c0392b; color: #fff;
      padding: 1px 7px; border-radius: 9px; font-size: 10px; font-weight: 600;
    }
    #next-refresh { opacity: 0.55; margin-left: auto; }
    #pi-body { flex: 1; overflow-y: auto; padding: 8px 10px; }

    /* ── Market card ── */
    .mkt-card {
      border: 1px solid ${colors.grid}; border-radius: 8px;
      margin-bottom: 8px; overflow: hidden;
    }
    .mkt-card.pinned { border-color: ${colors.accent}; }
    .mkt-header {
      display: flex; align-items: center; gap: 6px; padding: 7px 10px;
      cursor: pointer; background: ${dark ? '#16162a' : '#fafafa'};
      user-select: none;
    }
    .mkt-card.pinned .mkt-header { background: ${dark ? '#1a1a35' : '#f0f0ff'}; }
    .mkt-pin { background: none; border: none; cursor: pointer; font-size: 14px;
      padding: 0 2px; line-height: 1; opacity: 0.5; transition: opacity .15s; }
    .mkt-pin:hover, .mkt-pin.active { opacity: 1; }
    .mkt-title { flex: 1; font-weight: 600; font-size: 12px; line-height: 1.3; }
    .book-badge {
      font-size: 10px; font-weight: 700; padding: 1px 6px;
      border-radius: 9px; white-space: nowrap;
      background: ${dark ? '#2a2a3e' : '#e8e8f0'}; color: ${colors.text};
    }
    .book-badge.over { background: #c0392b; color: #fff; }
    .mkt-chevron { font-size: 11px; opacity: 0.5; }
    .mkt-body { padding: 8px 10px 10px; }

    /* ── Stack bar ── */
    .stack-bar-wrap { margin-bottom: 8px; }
    .stack-bar {
      display: flex; height: 18px; border-radius: 4px; overflow: hidden;
      gap: 1px; background: ${colors.grid};
    }
    .stack-seg { height: 100%; transition: width .3s; min-width: 2px; }
    .stack-legend { display: flex; flex-wrap: wrap; gap: 4px 10px; margin-top: 6px; }
    .legend-item { display: flex; align-items: center; gap: 4px; font-size: 11px; }
    .legend-dot { width: 9px; height: 9px; border-radius: 50%; flex-shrink: 0; }
    .legend-name { opacity: 0.85; }
    .legend-price { font-weight: 700; }
    .legend-chg { font-size: 10px; }
    .over-warning {
      font-size: 10px; color: #e74c3c; margin-top: 5px; font-weight: 600;
    }

    /* ── Mini bar (1–2 contracts) ── */
    .contract-row { display: flex; align-items: center; gap: 6px; margin-bottom: 5px; }
    .contract-name { flex: 1; opacity: 0.85; }
    .contract-price { font-weight: 700; width: 30px; text-align: right; }
    .contract-chg { width: 52px; text-align: right; font-size: 11px; }
    .mini-bar-bg {
      flex: 2; height: 6px; border-radius: 3px;
      background: ${dark ? '#2a2a3e' : '#e0e0e8'}; overflow: hidden;
    }
    .mini-bar-fill { height: 100%; border-radius: 3px; }

    /* ── Section header ── */
    .section-hdr {
      font-size: 10px; font-weight: 700; text-transform: uppercase;
      letter-spacing: .07em; opacity: 0.5; margin: 10px 0 6px;
    }

    /* ── Movers ── */
    .movers-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    @media (max-width: 420px) { .movers-grid { grid-template-columns: 1fr; } }
    .movers-col-hdr {
      font-size: 11px; font-weight: 700; text-transform: uppercase;
      letter-spacing: .06em; margin-bottom: 6px; padding-bottom: 4px;
      border-bottom: 2px solid ${colors.grid};
    }
    .movers-col-hdr.up { color: ${colors.up}; }
    .movers-col-hdr.dn { color: ${colors.down}; }
    .mover-row {
      display: flex; flex-direction: column; gap: 1px;
      padding: 5px 0; border-bottom: 1px solid ${colors.grid};
    }
    .mover-row:last-child { border-bottom: none; }
    .mover-name { font-size: 11px; font-weight: 600; line-height: 1.3; }
    .mover-market { font-size: 10px; opacity: 0.55; line-height: 1.3; }
    .mover-nums { display: flex; gap: 6px; align-items: baseline; margin-top: 1px; }
    .mover-price { font-size: 12px; font-weight: 700; }
    .mover-chg { font-size: 11px; font-weight: 600; }
    .up { color: ${colors.up}; }
    .dn { color: ${colors.down}; }

    /* ── Empty ── */
    .empty { text-align: center; opacity: 0.45; padding: 40px 20px; font-size: 13px; }
  `;
  document.head.appendChild(style);

  // ── DOM skeleton ────────────────────────────────────────────────────────────
  const root = document.createElement('div');
  root.id = 'pi-root';
  root.innerHTML = `
    <div id="pi-toolbar">
      <input id="pi-search" placeholder="Search markets…" autocomplete="off">
      <button class="tab-btn active" data-tab="markets">Markets</button>
      <button class="tab-btn" data-tab="movers">📈 Movers</button>
    </div>
    <div id="snapshot-bar">
      <span id="snapshot-label">Snapshot: —</span>
      <span id="stale-badge">STALE</span>
      <span id="next-refresh"></span>
    </div>
    <div id="pi-body"></div>
  `;
  ctx.mount.appendChild(root);

  const searchEl  = root.querySelector('#pi-search');
  const body      = root.querySelector('#pi-body');
  const snapLabel = root.querySelector('#snapshot-label');
  const staleBadge= root.querySelector('#stale-badge');
  const nextEl    = root.querySelector('#next-refresh');
  const tabBtns   = root.querySelectorAll('.tab-btn');

  // ── State ───────────────────────────────────────────────────────────────────
  let markets     = [];           // last good fetch
  let snapshotAt  = null;         // Date of last good fetch
  let stale       = false;
  let query       = '';
  let activeTab   = 'markets';
  let expandedIds = new Set();
  let pinnedIds   = new Set();
  let nextSecs    = 60;
  let countdownId = null;

  // Load pins from store
  const pinStore = await ctx.store.list();
  pinStore.forEach(({ key, value }) => { if (key.startsWith('pin:') && value) pinnedIds.add(key.slice(4)); });

  // ── Colors for stacked bars ─────────────────────────────────────────────────
  const PALETTE = [
    '#4e79a7','#f28e2b','#e15759','#76b7b2','#59a14f',
    '#edc948','#b07aa1','#ff9da7','#9c755f','#bab0ac',
    '#d37295','#fabfd2','#8cd17d','#86bcb6','#499894',
  ];

  // ── Helpers ─────────────────────────────────────────────────────────────────
  function fmtTime(d) {
    if (!d) return '—';
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }
  function chgStr(chg) {
    if (chg == null || isNaN(chg)) return '—';
    const sign = chg > 0 ? '+' : '';
    return `${sign}${(chg * 100).toFixed(0)}¢`;
  }
  function chgClass(chg) {
    if (!chg) return '';
    return chg > 0 ? 'up' : chg < 0 ? 'dn' : '';
  }

  // ── Fetch ───────────────────────────────────────────────────────────────────
  async function fetchMarkets() {
    const res = await ctx.data.http({
      url: 'https://www.predictit.org/api/marketdata/all/',
      cacheSeconds: 55,
      timeoutMs: 12000,
    });
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
    const raw = res.data;
    if (!raw || !Array.isArray(raw.markets)) throw new Error('Unexpected response shape');
    return raw.markets;
  }

  // ── Polling ─────────────────────────────────────────────────────────────────
  async function refresh() {
    nextSecs = 60;
    try {
      const fresh = await fetchMarkets();
      markets    = fresh;
      snapshotAt = new Date();
      stale      = false;
      staleBadge.style.display = 'none';
      snapLabel.textContent = `Snapshot: ${fmtTime(snapshotAt)} (no history endpoint — point-in-time only)`;
    } catch (e) {
      stale = true;
      staleBadge.style.display = '';
      snapLabel.textContent = snapshotAt
        ? `Last snapshot: ${fmtTime(snapshotAt)} (unreachable — showing cached data)`
        : `Snapshot: unavailable`;
    }
    render();
  }

  function startCountdown() {
    if (countdownId) clearInterval(countdownId);
    countdownId = setInterval(() => {
      nextSecs = Math.max(0, nextSecs - 1);
      nextEl.textContent = nextSecs > 0 ? `Next refresh in ${nextSecs}s` : 'Refreshing…';
      if (nextSecs === 0) refresh();
    }, 1000);
  }
  ctx.onCleanup(() => { if (countdownId) clearInterval(countdownId); });

  // ── Tab switching ────────────────────────────────────────────────────────────
  tabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      activeTab = btn.dataset.tab;
      tabBtns.forEach(b => b.classList.toggle('active', b.dataset.tab === activeTab));
      render();
    });
  });

  // ── Search ───────────────────────────────────────────────────────────────────
  searchEl.addEventListener('input', () => { query = searchEl.value.toLowerCase(); render(); });

  // ── Pin toggle ───────────────────────────────────────────────────────────────
  async function togglePin(id) {
    const sid = String(id);
    if (pinnedIds.has(sid)) {
      pinnedIds.delete(sid);
      await ctx.store.delete('pin:' + sid);
    } else {
      pinnedIds.add(sid);
      await ctx.store.put('pin:' + sid, true);
    }
    render();
  }

  // ── Render movers ─────────────────────────────────────────────────────────────
  function renderMovers() {
    const rows = [];
    for (const mkt of markets) {
      for (const c of (mkt.contracts || [])) {
        const chg = (c.lastTradePrice ?? 0) - (c.lastClosePrice ?? 0);
        if (!isNaN(chg)) rows.push({ name: c.name, market: mkt.shortName || mkt.name, price: c.lastTradePrice, chg });
      }
    }
    rows.sort((a, b) => Math.abs(b.chg) - Math.abs(a.chg));
    const gainers = rows.filter(r => r.chg > 0).slice(0, 10);
    const losers  = rows.filter(r => r.chg < 0).sort((a, b) => a.chg - b.chg).slice(0, 10);

    if (!rows.length) return '<div class="empty">No contract data available.</div>';

    const col = (arr, cls, label) => `
      <div>
        <div class="movers-col-hdr ${cls}">${label}</div>
        ${arr.length ? arr.map(r => `
          <div class="mover-row">
            <div class="mover-name">${esc(r.name)}</div>
            <div class="mover-market">${esc(r.market)}</div>
            <div class="mover-nums">
              <span class="mover-price">${Math.round((r.price ?? 0) * 100)}¢</span>
              <span class="mover-chg ${cls}">${chgStr(r.chg)}</span>
            </div>
          </div>`).join('') : '<div class="empty" style="padding:20px 0">None</div>'}
      </div>`;

    return `<div class="movers-grid">
      ${col(gainers, 'up', '▲ Top Gainers')}
      ${col(losers,  'dn', '▼ Top Losers')}
    </div>`;
  }

  // ── Render single market card ─────────────────────────────────────────────────
  function renderCard(mkt) {
    const sid      = String(mkt.id);
    const pinned   = pinnedIds.has(sid);
    const expanded = expandedIds.has(sid);
    const contracts= (mkt.contracts || []).filter(c => c.status === 'Open');
    const bookSum  = contracts.reduce((s, c) => s + (c.lastTradePrice ?? 0), 0);
    const bookCents= Math.round(bookSum * 100);
    const over     = bookCents > 105;
    const multi    = contracts.length >= 3;

    const bookBadge = `<span class="book-badge ${over ? 'over' : ''}" title="Sum of all last trade prices">Σ ${bookCents}¢</span>`;

    // Stacked bar (3+ contracts)
    let bodyHtml = '';
    if (multi) {
      const total = bookSum || 1;
      const segs  = contracts.map((c, i) => {
        const pct = ((c.lastTradePrice ?? 0) / total) * 100;
        return `<div class="stack-seg" style="width:${pct.toFixed(2)}%;background:${PALETTE[i % PALETTE.length]}" title="${esc(c.name)}: ${Math.round((c.lastTradePrice??0)*100)}¢"></div>`;
      }).join('');

      const legend = contracts.map((c, i) => {
        const chg = (c.lastTradePrice ?? 0) - (c.lastClosePrice ?? 0);
        return `<div class="legend-item">
          <div class="legend-dot" style="background:${PALETTE[i % PALETTE.length]}"></div>
          <span class="legend-name">${esc(c.name)}</span>
          <span class="legend-price">${Math.round((c.lastTradePrice??0)*100)}¢</span>
          <span class="legend-chg ${chgClass(chg)}">${chgStr(chg)}</span>
        </div>`;
      }).join('');

      bodyHtml = `
        <div class="stack-bar-wrap">
          <div class="stack-bar">${segs}</div>
          <div class="stack-legend">${legend}</div>
          ${over ? `<div class="over-warning">⚠ Book is ${bookCents - 100}¢ over par — implied vig / pricing inconsistency</div>` : ''}
        </div>`;
    } else {
      // Mini-bar rows
      bodyHtml = contracts.map(c => {
        const price = c.lastTradePrice ?? 0;
        const chg   = price - (c.lastClosePrice ?? 0);
        const pct   = Math.min(100, price * 100);
        return `<div class="contract-row">
          <span class="contract-name">${esc(c.name)}</span>
          <span class="contract-price">${Math.round(price * 100)}¢</span>
          <div class="mini-bar-bg"><div class="mini-bar-fill" style="width:${pct}%;background:${colors.accent}"></div></div>
          <span class="contract-chg ${chgClass(chg)}">${chgStr(chg)}</span>
        </div>`;
      }).join('');
      if (over) bodyHtml += `<div class="over-warning">⚠ Book is ${bookCents - 100}¢ over par</div>`;
    }

    return `
      <div class="mkt-card ${pinned ? 'pinned' : ''}" data-id="${sid}">
        <div class="mkt-header" data-toggle="${sid}">
          <button class="mkt-pin ${pinned ? 'active' : ''}" data-pin="${sid}" title="${pinned ? 'Unpin' : 'Pin'}">📌</button>
          <span class="mkt-title">${esc(mkt.shortName || mkt.name)}</span>
          ${bookBadge}
          <span class="mkt-chevron">${expanded ? '▲' : '▼'}</span>
        </div>
        ${expanded ? `<div class="mkt-body">${bodyHtml}</div>` : ''}
      </div>`;
  }

  function esc(s) {
    return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  // ── Main render ───────────────────────────────────────────────────────────────
  function render() {
    if (activeTab === 'movers') {
      body.innerHTML = markets.length ? renderMovers() : '<div class="empty">Loading…</div>';
      return;
    }

    const q = query.trim();
    const filtered = markets.filter(m => {
      if (!q) return true;
      return (m.name || '').toLowerCase().includes(q) || (m.shortName || '').toLowerCase().includes(q);
    });

    const pinned   = filtered.filter(m => pinnedIds.has(String(m.id)));
    const unpinned = filtered.filter(m => !pinnedIds.has(String(m.id)));

    let html = '';
    if (!markets.length) {
      html = '<div class="empty">Loading market data…</div>';
    } else if (!filtered.length) {
      html = '<div class="empty">No markets match your search.</div>';
    } else {
      if (pinned.length)   html += `<div class="section-hdr">📌 Pinned</div>` + pinned.map(renderCard).join('');
      if (unpinned.length) html += `<div class="section-hdr">${pinned.length ? 'All Markets' : 'Markets'}</div>` + unpinned.map(renderCard).join('');
    }

    body.innerHTML = html;

    // Wire up toggles and pins
    body.querySelectorAll('[data-toggle]').forEach(el => {
      el.addEventListener('click', e => {
        if (e.target.closest('[data-pin]')) return;
        const id = el.dataset.toggle;
        if (expandedIds.has(id)) expandedIds.delete(id); else expandedIds.add(id);
        render();
      });
    });
    body.querySelectorAll('[data-pin]').forEach(btn => {
      btn.addEventListener('click', e => { e.stopPropagation(); togglePin(btn.dataset.pin); });
    });
  }

  // ── Boot ─────────────────────────────────────────────────────────────────────
  body.innerHTML = '<div class="empty">Fetching snapshot…</div>';
  await refresh();
  startCountdown();
}
