export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── DOM skeleton ──────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;display:flex;flex-direction:column;height:100%;overflow:hidden;background:${colors.background};color:${colors.text};`;

  ctx.mount.innerHTML = `
    <style>
      .kb-toolbar{display:flex;flex-wrap:wrap;gap:8px;padding:10px 12px;border-bottom:1px solid ${colors.grid};flex-shrink:0;align-items:center;}
      .kb-search{flex:1;min-width:140px;max-width:260px;padding:5px 9px;border-radius:6px;border:1px solid ${colors.grid};background:${dark?'#1e1e2e':colors.background};color:${colors.text};font-size:13px;outline:none;}
      .kb-search:focus{border-color:${colors.accent};}
      .kb-cats{display:flex;gap:4px;flex-wrap:wrap;}
      .kb-cat{padding:4px 9px;border-radius:12px;font-size:11px;font-weight:600;cursor:pointer;border:1px solid ${colors.grid};background:transparent;color:${colors.text};transition:all .15s;white-space:nowrap;}
      .kb-cat.active{background:${colors.accent};color:#fff;border-color:${colors.accent};}
      .kb-sorts{display:flex;gap:4px;margin-left:auto;}
      .kb-sort{padding:4px 9px;border-radius:12px;font-size:11px;font-weight:600;cursor:pointer;border:1px solid ${colors.grid};background:transparent;color:${colors.text};transition:all .15s;white-space:nowrap;}
      .kb-sort.active{background:${dark?'#2a2a3e':'#e8e8f4'};border-color:${colors.accent};color:${colors.accent};}
      .kb-body{flex:1;overflow-y:auto;padding:8px 10px 12px;}
      .kb-series{margin-bottom:12px;border-radius:8px;overflow:hidden;border:1px solid ${colors.grid};}
      .kb-series-hdr{display:flex;align-items:center;gap:8px;padding:7px 12px;cursor:pointer;background:${dark?'#14142a':'#f0f0fa'};user-select:none;}
      .kb-series-hdr:hover{background:${dark?'#1c1c36':'#e8e8f8'};}
      .kb-series-name{font-weight:700;font-size:12px;letter-spacing:.04em;text-transform:uppercase;flex:1;}
      .kb-series-meta{font-size:11px;opacity:.6;}
      .kb-series-chevron{font-size:10px;opacity:.5;transition:transform .2s;}
      .kb-series-chevron.open{transform:rotate(90deg);}
      .kb-table{width:100%;border-collapse:collapse;}
      .kb-table th{font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.04em;opacity:.55;padding:5px 10px;text-align:left;border-bottom:1px solid ${colors.grid};}
      .kb-table th.r{text-align:right;}
      .kb-table td{padding:6px 10px;font-size:13px;border-bottom:1px solid ${colors.grid};vertical-align:middle;}
      .kb-table tr:last-child td{border-bottom:none;}
      .kb-table tr:hover td{background:${dark?'rgba(255,255,255,.03)':'rgba(0,0,0,.025)'};}
      .kb-title{max-width:340px;line-height:1.3;}
      .kb-bar-bg{height:4px;border-radius:2px;background:${colors.grid};margin-top:3px;width:120px;}
      .kb-bar-fill{height:4px;border-radius:2px;}
      .kb-yes{font-weight:700;font-variant-numeric:tabular-nums;}
      .kb-move{font-weight:600;font-variant-numeric:tabular-nums;}
      .kb-vol{font-variant-numeric:tabular-nums;opacity:.85;}
      .kb-up{color:${colors.up};}
      .kb-dn{color:${colors.down};}
      .kb-nc{opacity:.5;}
      .kb-empty{text-align:center;padding:48px 20px;opacity:.45;font-size:14px;}
      .kb-status{font-size:11px;opacity:.5;margin-left:auto;padding:10px 12px 2px;text-align:right;flex-shrink:0;}
      .kb-loading{text-align:center;padding:60px 20px;opacity:.45;font-size:14px;}
    </style>
    <div class="kb-toolbar">
      <input class="kb-search" placeholder="Search markets…" id="kb-search" autocomplete="off"/>
      <div class="kb-cats" id="kb-cats"></div>
      <div class="kb-sorts" id="kb-sorts"></div>
    </div>
    <div class="kb-body" id="kb-body"><div class="kb-loading">Loading Kalshi markets…</div></div>
    <div class="kb-status" id="kb-status"></div>
  `;

  // ── State ─────────────────────────────────────────────────────────────────
  let allMarkets = [];
  let collapsed = {};
  let searchQ = (ctx.state.searchQ || '').toLowerCase();
  let activeCategories = ctx.state.activeCategories || [];
  let sortBy = ctx.state.sortBy || 'volume'; // 'volume' | 'move'

  // ── Category config ───────────────────────────────────────────────────────
  const CAT_MAP = {
    economics: ['Economics','Financials','Financial Markets'],
    weather:   ['Weather'],
    politics:  ['Politics','Elections','Government and Politics'],
    crypto:    ['Crypto','Cryptocurrency'],
  };
  const CAT_LABELS = { economics:'📊 Economics', weather:'🌦 Weather', politics:'🗳 Politics', crypto:'₿ Crypto' };

  // ── Toolbar wiring ────────────────────────────────────────────────────────
  const searchEl = ctx.mount.querySelector('#kb-search');
  const catsEl   = ctx.mount.querySelector('#kb-cats');
  const sortsEl  = ctx.mount.querySelector('#kb-sorts');
  const bodyEl   = ctx.mount.querySelector('#kb-body');
  const statusEl = ctx.mount.querySelector('#kb-status');

  searchEl.value = ctx.state.searchQ || '';

  // Category filter buttons
  Object.keys(CAT_LABELS).forEach(key => {
    const btn = document.createElement('button');
    btn.className = 'kb-cat' + (activeCategories.includes(key) ? ' active' : '');
    btn.textContent = CAT_LABELS[key];
    btn.dataset.key = key;
    btn.onclick = () => {
      if (activeCategories.includes(key)) activeCategories = activeCategories.filter(c => c !== key);
      else activeCategories = [...activeCategories, key];
      ctx.setState({ activeCategories });
      btn.classList.toggle('active', activeCategories.includes(key));
      render_board();
    };
    catsEl.appendChild(btn);
  });

  // Sort buttons
  [['volume','Vol ↓'],['move','Move ↓']].forEach(([key, label]) => {
    const btn = document.createElement('button');
    btn.className = 'kb-sort' + (sortBy === key ? ' active' : '');
    btn.textContent = label;
    btn.dataset.key = key;
    btn.onclick = () => {
      sortBy = key;
      ctx.setState({ sortBy });
      sortsEl.querySelectorAll('.kb-sort').forEach(b => b.classList.toggle('active', b.dataset.key === key));
      render_board();
    };
    sortsEl.appendChild(btn);
  });

  searchEl.addEventListener('input', () => {
    searchQ = searchEl.value.toLowerCase();
    ctx.setState({ searchQ: searchEl.value });
    render_board();
  });

  // ── Fetch ─────────────────────────────────────────────────────────────────
  async function fetchAll() {
    const pages = [];
    const cursors = ['', '', ''];
    let cursor = '';
    for (let i = 0; i < 3; i++) {
      const url = `https://api.elections.kalshi.com/trade-api/v2/events?with_nested_markets=true&limit=200&status=open${cursor ? '&cursor=' + cursor : ''}`;
      const res = await ctx.data.http({ url, cacheSeconds: 90 });
      if (res.status !== 200) break;
      const events = res.data?.events || [];
      pages.push(...events);
      cursor = res.data?.cursor || '';
      if (!cursor || events.length < 200) break;
    }
    return pages;
  }

  function parseMarkets(events) {
    const rows = [];
    for (const ev of events) {
      const category = ev.category || 'Other';
      const series = ev.series_ticker || ev.event_ticker;
      const seriesTitle = ev.title || series;
      for (const m of (ev.markets || [])) {
        if (m.status !== 'active') continue;
        const yesPrice = parseFloat(m.last_price_dollars || 0) * 100;
        const prevPrice = parseFloat(m.previous_price_dollars || m.last_price_dollars || 0) * 100;
        const move = yesPrice - prevPrice;
        const vol24h = parseFloat(m.volume_24h_fp || 0);
        rows.push({
          series, seriesTitle, category,
          ticker: m.ticker,
          title: m.title || m.yes_sub_title || seriesTitle,
          yesPrice, move, vol24h,
        });
      }
    }
    return rows;
  }

  // ── Render ────────────────────────────────────────────────────────────────
  function matchesCategory(cat) {
    if (!activeCategories.length) return true;
    const norm = cat.toLowerCase();
    return activeCategories.some(key =>
      CAT_MAP[key].some(c => c.toLowerCase() === norm || norm.includes(c.toLowerCase()) || c.toLowerCase().includes(norm))
    );
  }

  function fmtVol(v) {
    if (v >= 1e6) return '$' + (v/1e6).toFixed(2) + 'M';
    if (v >= 1e3) return '$' + (v/1e3).toFixed(1) + 'K';
    if (v > 0)    return '$' + v.toFixed(0);
    return '—';
  }

  function barColor(p) {
    if (p >= 60) return colors.up;
    if (p <= 40) return colors.down;
    return colors.accent;
  }

  function render_board() {
    if (!allMarkets.length) { bodyEl.innerHTML = '<div class="kb-loading">Loading Kalshi markets…</div>'; return; }

    // filter
    let filtered = allMarkets.filter(m => {
      if (!matchesCategory(m.category)) return false;
      if (searchQ && !m.title.toLowerCase().includes(searchQ) && !m.series.toLowerCase().includes(searchQ) && !m.seriesTitle.toLowerCase().includes(searchQ) && !m.category.toLowerCase().includes(searchQ)) return false;
      return true;
    });

    if (!filtered.length) {
      bodyEl.innerHTML = '<div class="kb-empty">No markets match your filters.</div>';
      return;
    }

    // group by series
    const bySeriesMap = new Map();
    for (const m of filtered) {
      if (!bySeriesMap.has(m.series)) bySeriesMap.set(m.series, { series: m.series, seriesTitle: m.seriesTitle, category: m.category, markets: [] });
      bySeriesMap.get(m.series).markets.push(m);
    }

    // sort markets within each series
    for (const s of bySeriesMap.values()) {
      if (sortBy === 'volume') s.markets.sort((a, b) => b.vol24h - a.vol24h);
      else s.markets.sort((a, b) => Math.abs(b.move) - Math.abs(a.move));
    }

    // sort series by aggregate
    const seriesArr = [...bySeriesMap.values()];
    if (sortBy === 'volume') seriesArr.sort((a, b) => b.markets.reduce((s,m)=>s+m.vol24h,0) - a.markets.reduce((s,m)=>s+m.vol24h,0));
    else seriesArr.sort((a, b) => Math.max(...b.markets.map(m=>Math.abs(m.move))) - Math.max(...a.markets.map(m=>Math.abs(m.move))));

    bodyEl.innerHTML = '';

    for (const sg of seriesArr) {
      const isOpen = !collapsed[sg.series];
      const totalVol = sg.markets.reduce((s,m)=>s+m.vol24h,0);

      const wrap = document.createElement('div');
      wrap.className = 'kb-series';

      const hdr = document.createElement('div');
      hdr.className = 'kb-series-hdr';
      hdr.innerHTML = `
        <span class="kb-series-chevron ${isOpen?'open':''}">▶</span>
        <span class="kb-series-name">${esc(sg.seriesTitle)}</span>
        <span class="kb-series-meta">${esc(sg.category)} · ${sg.markets.length} market${sg.markets.length!==1?'s':''} · ${fmtVol(totalVol)}</span>
      `;
      hdr.onclick = () => {
        collapsed[sg.series] = !collapsed[sg.series];
        hdr.querySelector('.kb-series-chevron').classList.toggle('open', !collapsed[sg.series]);
        tbl.style.display = collapsed[sg.series] ? 'none' : '';
      };

      const tbl = document.createElement('table');
      tbl.className = 'kb-table';
      tbl.style.display = isOpen ? '' : 'none';
      tbl.innerHTML = `<thead><tr>
        <th>Question</th>
        <th class="r">YES %</th>
        <th class="r">Today</th>
        <th class="r">Vol 24h</th>
      </tr></thead>`;

      const tbody = document.createElement('tbody');
      for (const m of sg.markets) {
        const pct = m.yesPrice.toFixed(0);
        const moveSign = m.move > 0 ? '+' : '';
        const moveCls = m.move > 0 ? 'kb-up' : m.move < 0 ? 'kb-dn' : 'kb-nc';
        const moveStr = m.move === 0 ? '—' : moveSign + m.move.toFixed(0) + ' pp';
        const bColor = barColor(m.yesPrice);

        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td class="kb-title">
            ${esc(m.title)}
            <div class="kb-bar-bg"><div class="kb-bar-fill" style="width:${Math.min(100,Math.max(0,m.yesPrice))}%;background:${bColor};"></div></div>
          </td>
          <td class="r kb-yes" style="color:${bColor}">${pct}%</td>
          <td class="r kb-move ${moveCls}">${moveStr}</td>
          <td class="r kb-vol">${fmtVol(m.vol24h)}</td>
        `;
        tbody.appendChild(tr);
      }
      tbl.appendChild(tbody);
      wrap.appendChild(hdr);
      wrap.appendChild(tbl);
      bodyEl.appendChild(wrap);
    }

    statusEl.textContent = `${filtered.length} markets · refreshes every 90s`;
  }

  function esc(s) {
    return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  // ── Load & poll ───────────────────────────────────────────────────────────
  async function load() {
    try {
      const events = await fetchAll();
      allMarkets = parseMarkets(events);
      render_board();
    } catch(e) {
      bodyEl.innerHTML = `<div class="kb-empty">Failed to load: ${e.message}</div>`;
    }
  }

  await load();
  const timer = setInterval(load, 90_000);
  ctx.onCleanup(() => clearInterval(timer));
  ctx.onResume(() => load());

  ctx.onThemeChange(t => {
    ctx.mount.style.background = t.colors.background;
    ctx.mount.style.color = t.colors.text;
  });
}
