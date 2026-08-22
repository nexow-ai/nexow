export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Styles ──────────────────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { background: ${colors.background}; }
    #wrap {
      display: flex; flex-direction: column; height: 100%;
      font-family: system-ui, -apple-system, sans-serif;
      background: ${colors.background}; color: ${colors.text};
      overflow: hidden;
    }
    #header {
      padding: 10px 14px 6px;
      display: flex; align-items: center; justify-content: space-between;
      border-bottom: 1px solid ${dark ? 'rgba(255,255,255,.08)' : 'rgba(0,0,0,.08)'};
      flex-shrink: 0;
    }
    #header h1 { font-size: 13px; font-weight: 600; letter-spacing: .3px; }
    #header .meta { font-size: 11px; opacity: .5; }
    #refresh-btn {
      background: none; border: 1px solid ${dark ? 'rgba(255,255,255,.15)' : 'rgba(0,0,0,.15)'};
      color: ${colors.text}; border-radius: 5px; padding: 3px 9px;
      font-size: 11px; cursor: pointer; transition: opacity .15s;
    }
    #refresh-btn:hover { opacity: .7; }
    #filter-row {
      padding: 6px 14px;
      display: flex; gap: 8px; align-items: center; flex-shrink: 0;
      border-bottom: 1px solid ${dark ? 'rgba(255,255,255,.06)' : 'rgba(0,0,0,.06)'};
    }
    #search {
      flex: 1; background: ${dark ? 'rgba(255,255,255,.07)' : 'rgba(0,0,0,.05)'};
      border: 1px solid ${dark ? 'rgba(255,255,255,.1)' : 'rgba(0,0,0,.1)'};
      border-radius: 5px; color: ${colors.text}; padding: 4px 8px; font-size: 12px;
      outline: none;
    }
    #search::placeholder { opacity: .4; }
    .filter-chip {
      font-size: 11px; padding: 3px 8px; border-radius: 12px; cursor: pointer;
      border: 1px solid ${dark ? 'rgba(255,255,255,.15)' : 'rgba(0,0,0,.15)'};
      background: none; color: ${colors.text}; transition: all .15s; white-space: nowrap;
    }
    .filter-chip.active {
      background: ${colors.accent}22; border-color: ${colors.accent};
      color: ${colors.accent};
    }
    #table-wrap { flex: 1; overflow-y: auto; overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; min-width: 560px; }
    thead th {
      position: sticky; top: 0; z-index: 2;
      background: ${dark ? '#1a1a2e' : '#f0f0f5'};
      padding: 7px 10px; text-align: right; font-weight: 600; font-size: 11px;
      opacity: .7; cursor: pointer; user-select: none; white-space: nowrap;
      border-bottom: 1px solid ${dark ? 'rgba(255,255,255,.08)' : 'rgba(0,0,0,.1)'};
    }
    thead th:first-child { text-align: left; }
    thead th.sort-asc::after { content: ' ↑'; opacity: 1; color: ${colors.accent}; }
    thead th.sort-desc::after { content: ' ↓'; opacity: 1; color: ${colors.accent}; }
    tbody tr {
      border-bottom: 1px solid ${dark ? 'rgba(255,255,255,.04)' : 'rgba(0,0,0,.05)'};
      transition: background .12s;
    }
    tbody tr:hover { background: ${dark ? 'rgba(255,255,255,.04)' : 'rgba(0,0,0,.03)'}; }
    td { padding: 7px 10px; text-align: right; font-variant-numeric: tabular-nums; }
    td:first-child { text-align: left; }
    .sym { font-weight: 700; font-size: 12px; letter-spacing: .3px; }
    .badge {
      display: inline-block; font-size: 9px; padding: 1px 5px; border-radius: 3px;
      margin-left: 5px; font-weight: 600; vertical-align: middle;
      opacity: .85;
    }
    .badge-inv { background: ${dark ? '#2a1a4a' : '#e8d5ff'}; color: #a855f7; }
    .badge-lin { background: ${dark ? '#0a2a2a' : '#d0f5f5'}; color: #0d9488; }
    .pos { color: ${colors.up}; }
    .neg { color: ${colors.down}; }
    .neutral { opacity: .55; }
    .funding-bar {
      display: inline-block; height: 3px; border-radius: 2px;
      vertical-align: middle; margin-left: 6px;
    }
    #status { font-size: 11px; padding: 5px 14px; opacity: .45; flex-shrink: 0; }
    #loading-msg, #error-msg {
      display: flex; align-items: center; justify-content: center;
      height: 100%; font-size: 13px; opacity: .6; padding: 20px;
    }
    #error-msg { color: ${colors.down}; }
    .ann-cell { display: flex; align-items: center; justify-content: flex-end; gap: 4px; }
  `;
  document.head.appendChild(style);

  const wrap = document.createElement('div');
  wrap.id = 'wrap';
  wrap.innerHTML = `
    <div id="header">
      <div>
        <h1>⚡ BitMEX Funding Radar</h1>
      </div>
      <div style="display:flex;gap:8px;align-items:center">
        <span class="meta" id="update-time"></span>
        <button id="refresh-btn">↻ Refresh</button>
      </div>
    </div>
    <div id="filter-row">
      <input id="search" placeholder="Search symbol…" />
      <button class="filter-chip active" data-filter="all">All</button>
      <button class="filter-chip" data-filter="usd">USD</button>
      <button class="filter-chip" data-filter="usdt">USDT</button>
      <button class="filter-chip" data-filter="extreme">🔥 Extreme</button>
    </div>
    <div id="table-wrap">
      <div id="loading-msg">Loading funding data…</div>
    </div>
    <div id="status" id="status-bar"></div>
  `;
  ctx.mount.appendChild(wrap);

  const tableWrap = wrap.querySelector('#table-wrap');
  const updateTime = wrap.querySelector('#update-time');
  const statusBar = wrap.querySelector('#status');

  // ── State ───────────────────────────────────────────────────────────────────
  let allData = [];
  let sortKey = 'annFunding';
  let sortDir = -1; // -1 = desc, 1 = asc
  let filterMode = ctx.state.filter || 'all';
  let searchStr = '';
  let tableEl = null;

  // Restore filter chip
  wrap.querySelectorAll('.filter-chip').forEach(btn => {
    if (btn.dataset.filter === filterMode) btn.classList.add('active');
    else btn.classList.remove('active');
    btn.addEventListener('click', () => {
      filterMode = btn.dataset.filter;
      ctx.setState({ filter: filterMode });
      wrap.querySelectorAll('.filter-chip').forEach(b => b.classList.toggle('active', b === btn));
      renderTable();
    });
  });

  wrap.querySelector('#search').addEventListener('input', e => {
    searchStr = e.target.value.trim().toUpperCase();
    renderTable();
  });

  wrap.querySelector('#refresh-btn').addEventListener('click', () => loadData());

  // ── Data loading ─────────────────────────────────────────────────────────────
  async function loadData() {
    wrap.querySelector('#refresh-btn').textContent = '…';
    const url = 'https://www.bitmex.com/api/v1/instrument/active?columns=symbol,fundingRate,indicativeFundingRate,markPrice,prevPrice24h,lastPrice,lastChangePcnt,volume24h,typ,state,quoteCurrency,rootSymbol,fundingTimestamp,fundingInterval,isInverse&count=200';
    const res = await ctx.data.http({ url, cacheSeconds: 30 });
    wrap.querySelector('#refresh-btn').textContent = '↻ Refresh';

    if (res.status !== 200) {
      tableWrap.innerHTML = `<div id="error-msg">BitMEX API error ${res.status}: ${res.text?.slice(0, 120) || 'unknown'}</div>`;
      return;
    }

    const raw = res.data;
    if (!Array.isArray(raw) || raw.length === 0) {
      tableWrap.innerHTML = `<div id="loading-msg">No active instruments returned.</div>`;
      return;
    }

    // Filter to perpetual swaps only (FFWCSX = perp swap type on BitMEX)
    const perps = raw.filter(d => d.typ === 'FFWCSX' && d.state === 'Open');

    // Determine funding interval multiplier → payments per day
    // fundingInterval is like "2000-01-01T08:00:00.000Z" → 8h → 3/day
    function paymentsPerDay(interval) {
      if (!interval) return 3;
      const t = new Date(interval);
      const hours = t.getUTCHours() + t.getUTCMinutes() / 60;
      return hours > 0 ? 24 / hours : 3;
    }

    allData = perps.map(d => {
      const ppd = paymentsPerDay(d.fundingInterval);
      const fr = d.fundingRate ?? 0;
      const annFunding = fr * ppd * 365;
      const chg24 = d.lastChangePcnt ?? ((d.prevPrice24h && d.lastPrice)
        ? (d.lastPrice - d.prevPrice24h) / d.prevPrice24h
        : null);
      return {
        symbol: d.symbol,
        rootSymbol: d.rootSymbol || d.symbol.replace(/USD.*/, ''),
        quoteCurrency: d.quoteCurrency || '',
        isInverse: d.isInverse,
        fundingRate: fr,
        indicativeFunding: d.indicativeFundingRate ?? fr,
        annFunding,
        markPrice: d.markPrice ?? d.lastPrice,
        lastPrice: d.lastPrice,
        prevPrice24h: d.prevPrice24h,
        chg24,
        volume24h: d.volume24h ?? 0,
        fundingTimestamp: d.fundingTimestamp,
        ppd,
      };
    });

    const now = new Date();
    updateTime.textContent = `Updated ${now.toLocaleTimeString()}`;
    statusBar.textContent = `${allData.length} perpetual swaps`;
    renderTable();
  }

  // ── Table rendering ───────────────────────────────────────────────────────────
  function getFiltered() {
    let data = allData.slice();
    if (searchStr) data = data.filter(d => d.symbol.includes(searchStr) || d.rootSymbol.includes(searchStr));
    if (filterMode === 'usd') data = data.filter(d => d.quoteCurrency === 'USD');
    else if (filterMode === 'usdt') data = data.filter(d => d.quoteCurrency === 'USDT' || d.quoteCurrency === 'USDt');
    else if (filterMode === 'extreme') data = data.filter(d => Math.abs(d.annFunding) > 0.5); // >50% annualised
    // sort
    data.sort((a, b) => {
      let av = a[sortKey] ?? 0, bv = b[sortKey] ?? 0;
      if (sortKey === 'symbol') { av = a.symbol; bv = b.symbol; }
      if (av < bv) return sortDir;
      if (av > bv) return -sortDir;
      return 0;
    });
    return data;
  }

  function fmt(n, dp = 2) {
    if (n == null || isNaN(n)) return '—';
    return n.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
  }

  function fmtPrice(p) {
    if (p == null || isNaN(p)) return '—';
    if (p >= 10000) return p.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
    if (p >= 100) return p.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (p >= 1) return p.toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 });
    return p.toLocaleString('en-US', { minimumFractionDigits: 6, maximumFractionDigits: 6 });
  }

  function fmtFr(fr) {
    // Show as % with 4 dp: 0.0001 → 0.0100%
    return (fr * 100).toFixed(4) + '%';
  }

  function fmtAnn(ann) {
    const pct = ann * 100;
    const sign = pct >= 0 ? '+' : '';
    if (Math.abs(pct) >= 1000) return sign + (pct / 100).toFixed(1) + 'x';
    return sign + pct.toFixed(1) + '%';
  }

  function fmtChg(c) {
    if (c == null) return '—';
    const sign = c >= 0 ? '+' : '';
    return sign + (c * 100).toFixed(2) + '%';
  }

  function timeToFunding(ts) {
    if (!ts) return '';
    const diff = new Date(ts) - Date.now();
    if (diff <= 0) return 'now';
    const h = Math.floor(diff / 3600000);
    const m = Math.floor((diff % 3600000) / 60000);
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m`;
  }

  function maxAnnFunding() {
    return allData.reduce((mx, d) => Math.max(mx, Math.abs(d.annFunding)), 0.001);
  }

  const COLS = [
    { key: 'symbol', label: 'Symbol', align: 'left' },
    { key: 'markPrice', label: 'Mark Price' },
    { key: 'chg24', label: '24h Change' },
    { key: 'fundingRate', label: 'Funding (8h)' },
    { key: 'annFunding', label: 'Ann. Funding' },
    { key: 'volume24h', label: 'Vol 24h' },
  ];

  function renderTable() {
    const rows = getFiltered();
    const maxAnn = maxAnnFunding();

    let html = `<table>
      <thead><tr>`;
    COLS.forEach(col => {
      let cls = 'sort-' + (sortKey === col.key ? (sortDir === -1 ? 'desc' : 'asc') : 'none');
      html += `<th class="${cls}" data-key="${col.key}" style="text-align:${col.align || 'right'}">${col.label}</th>`;
    });
    html += `<th style="text-align:right">Next Fund.</th></tr></thead><tbody>`;

    if (rows.length === 0) {
      html += `<tr><td colspan="7" style="text-align:center;opacity:.5;padding:20px">No instruments match</td></tr>`;
    }

    rows.forEach(d => {
      const frCls = d.fundingRate > 0 ? 'pos' : d.fundingRate < 0 ? 'neg' : 'neutral';
      const annCls = d.annFunding > 0 ? 'pos' : d.annFunding < 0 ? 'neg' : 'neutral';
      const chgCls = (d.chg24 ?? 0) > 0 ? 'pos' : (d.chg24 ?? 0) < 0 ? 'neg' : 'neutral';
      const badge = d.isInverse
        ? `<span class="badge badge-inv">INV</span>`
        : `<span class="badge badge-lin">${d.quoteCurrency === 'USD' ? 'QTO' : 'LIN'}</span>`;

      // Bar for ann funding
      const barPct = Math.min(Math.abs(d.annFunding) / maxAnn, 1) * 48;
      const barColor = d.annFunding > 0.5 ? colors.up : d.annFunding < -0.5 ? colors.down : colors.accent;
      const bar = `<span class="funding-bar" style="width:${barPct}px;background:${barColor}"></span>`;

      const vol = d.volume24h >= 1e9 ? (d.volume24h / 1e9).toFixed(2) + 'B'
        : d.volume24h >= 1e6 ? (d.volume24h / 1e6).toFixed(2) + 'M'
        : d.volume24h >= 1e3 ? (d.volume24h / 1e3).toFixed(1) + 'K'
        : d.volume24h.toFixed(0);

      html += `<tr>
        <td><span class="sym">${d.symbol}</span>${badge}</td>
        <td>${fmtPrice(d.markPrice)}</td>
        <td class="${chgCls}">${fmtChg(d.chg24)}</td>
        <td class="${frCls}">${fmtFr(d.fundingRate)}</td>
        <td class="${annCls}"><div class="ann-cell">${fmtAnn(d.annFunding)}${bar}</div></td>
        <td class="neutral">${vol}</td>
        <td class="neutral">${timeToFunding(d.fundingTimestamp)}</td>
      </tr>`;
    });

    html += `</tbody></table>`;

    if (!tableEl) {
      tableWrap.innerHTML = '';
      const container = document.createElement('div');
      container.innerHTML = html;
      tableEl = container.querySelector('table');
      tableWrap.appendChild(tableEl);
    } else {
      tableEl.outerHTML = html; // fallback
      tableEl = tableWrap.querySelector('table');
    }

    // Attach sort handlers
    tableWrap.querySelectorAll('thead th[data-key]').forEach(th => {
      const key = th.dataset.key;
      th.addEventListener('click', () => {
        if (sortKey === key) sortDir *= -1;
        else { sortKey = key; sortDir = key === 'symbol' ? 1 : -1; }
        renderTable();
      });
    });
  }

  // ── Load + auto-refresh ───────────────────────────────────────────────────────
  await loadData();

  const interval = setInterval(loadData, 30000);
  ctx.onCleanup(() => clearInterval(interval));

  // Theme change
  ctx.onThemeChange(() => {
    // Rebuild styles
    style.textContent = style.textContent
      .replace(/background:[^;]+;/g, '')
      .replace(/color:[^;]+;/g, '');
    // Simple: just reload
    renderTable();
  });
}
