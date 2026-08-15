export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Persisted state ──────────────────────────────────────────────────────
  let {
    search: savedSearch = '',
    categories: savedCats = [],
    sort: savedSort = 'volume',
    openTicker: savedTicker = null,
    openSeriesTicker: savedSeriesTicker = null,
    collapsed: savedCollapsed = {},
  } = ctx.state;

  let currentSearch = savedSearch;
  let currentCats = new Set(savedCats);
  let currentSort = savedSort;
  let openTicker = savedTicker;
  let openSeriesTicker = savedSeriesTicker;
  let collapsed = { ...savedCollapsed };

  // ── State ─────────────────────────────────────────────────────────────────
  let events = [];
  let lastUpdated = null;
  let refreshTimer = null;
  let chartCleanup = null;

  // ── Root layout ───────────────────────────────────────────────────────────
  ctx.mount.innerHTML = '';
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};display:flex;flex-direction:column;height:100%;overflow:hidden;`;

  // Header
  const header = document.createElement('div');
  header.style.cssText = `padding:10px 14px 6px;flex-shrink:0;border-bottom:1px solid ${colors.grid};`;
  header.innerHTML = `
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
      <span style="font-weight:700;font-size:15px;color:${colors.text}">Kalshi Markets</span>
      <input id="ksearch" type="text" placeholder="Search markets…" value="${currentSearch.replace(/"/g,'&quot;')}"
        style="flex:1;min-width:120px;padding:4px 8px;border-radius:6px;border:1px solid ${colors.grid};background:${dark?'#1e1e2e':'#f4f4f8'};color:${colors.text};font-size:13px;outline:none;">
      <span id="last-updated" style="font-size:11px;color:${colors.text}88;margin-left:auto;white-space:nowrap;"></span>
    </div>
    <div style="display:flex;gap:6px;margin-top:7px;flex-wrap:wrap;align-items:center;">
      <span style="font-size:11px;color:${colors.text}88;margin-right:2px;">Category:</span>
      ${['Politics','Economics','Weather','Crypto'].map(c=>`
        <button class="cat-btn" data-cat="${c}" style="padding:3px 10px;border-radius:12px;border:1px solid ${colors.grid};cursor:pointer;font-size:12px;background:${currentCats.has(c)?colors.accent:(dark?'#1e1e2e':'#f0f0f5')};color:${currentCats.has(c)?'#fff':colors.text};transition:all .15s;">${c}</button>
      `).join('')}
      <span style="font-size:11px;color:${colors.text}88;margin-left:10px;margin-right:2px;">Sort:</span>
      <button class="sort-btn" data-sort="volume" style="padding:3px 10px;border-radius:12px;border:1px solid ${colors.grid};cursor:pointer;font-size:12px;background:${currentSort==='volume'?colors.accent:(dark?'#1e1e2e':'#f0f0f5')};color:${currentSort==='volume'?'#fff':colors.text};">Vol ↓</button>
      <button class="sort-btn" data-sort="move" style="padding:3px 10px;border-radius:12px;border:1px solid ${colors.grid};cursor:pointer;font-size:12px;background:${currentSort==='move'?colors.accent:(dark?'#1e1e2e':'#f0f0f5')};color:${currentSort==='move'?'#fff':colors.text};">Move ↓</button>
    </div>
  `;
  ctx.mount.appendChild(header);

  // Body
  const body = document.createElement('div');
  body.style.cssText = `flex:1;overflow-y:auto;padding:0 0 8px;`;
  ctx.mount.appendChild(body);

  // Chart panel (slides in below header)
  const chartPanel = document.createElement('div');
  chartPanel.style.cssText = `display:none;flex-shrink:0;border-bottom:1px solid ${colors.grid};background:${dark?'#0e0e18':'#fafafa'};`;
  header.after(chartPanel);

  // ── Helpers ───────────────────────────────────────────────────────────────
  const fmt = n => n == null ? '—' : (n >= 1e6 ? (n/1e6).toFixed(1)+'M' : n >= 1e3 ? (n/1e3).toFixed(0)+'K' : n.toFixed(0));
  const moveColor = d => d == null ? colors.text : d > 0 ? colors.up : d < 0 ? colors.down : colors.text;
  const moveStr  = d => d == null ? '—' : (d > 0 ? '+' : '') + d.toFixed(1) + ' pp';

  // Parse a Kalshi dollar string (e.g. "0.6300") → percent (63)
  const pd = v => v != null ? parseFloat(v) * 100 : null;

  function catOf(e) {
    const t = ((e.category||'') + ' ' + (e.series_ticker||'')).toLowerCase();
    if (/btc|eth|crypto|doge|sol|xrp|coin|token/.test(t)) return 'Crypto';
    if (/weather|rain|snow|temp|hurric|tornado|storm|flood|drought/.test(t)) return 'Weather';
    if (/gdp|cpi|fed|rate|inflation|employ|unemp|job|econ|fomc|treasury|yield|sp500|nasdaq|dow/.test(t)) return 'Economics';
    if (/election|congress|senate|house|president|gov|dem|rep|prim|vote|politics|approvalrating|impeach|cabinet|nato|world/.test(t)) return 'Politics';
    return 'Other';
  }

  function matchesCats(cat) {
    if (currentCats.size === 0) return true;
    return currentCats.has(cat);
  }

  function matchesSearch(markets) {
    if (!currentSearch) return markets;
    const q = currentSearch.toLowerCase();
    return markets.filter(m =>
      (m.title||'').toLowerCase().includes(q) ||
      (m.ticker||'').toLowerCase().includes(q)
    );
  }

  // ── Fetch events ──────────────────────────────────────────────────────────
  async function fetchEvents() {
    const pages = await Promise.all([
      ctx.data.http({ url:'https://api.elections.kalshi.com/trade-api/v2/events?with_nested_markets=true&limit=200&status=open&page_number=0', cacheSeconds:45 }),
      ctx.data.http({ url:'https://api.elections.kalshi.com/trade-api/v2/events?with_nested_markets=true&limit=200&status=open&page_number=1', cacheSeconds:45 }),
      ctx.data.http({ url:'https://api.elections.kalshi.com/trade-api/v2/events?with_nested_markets=true&limit=200&status=open&page_number=2', cacheSeconds:45 }),
    ]);
    const all = [];
    for (const p of pages) {
      if (p.status === 200 && p.data?.events) all.push(...p.data.events);
    }
    return all;
  }

  // ── Chart ─────────────────────────────────────────────────────────────────
  async function showChart(market, seriesTicker) {
    if (chartCleanup) { chartCleanup(); chartCleanup = null; }

    chartPanel.style.display = 'block';
    chartPanel.innerHTML = `<div style="padding:8px 14px 4px;display:flex;align-items:center;gap:8px;">
      <span style="font-size:13px;font-weight:600;flex:1;color:${colors.text};overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${(market.title||market.ticker).replace(/</g,'&lt;')}</span>
      <span id="chart-prob" style="font-size:18px;font-weight:700;color:${colors.accent};flex-shrink:0;"></span>
      <span style="font-size:11px;color:${colors.text}88;flex-shrink:0;" id="chart-resdate"></span>
      <button id="chart-close" style="background:none;border:none;cursor:pointer;color:${colors.text}88;font-size:16px;padding:0 4px;flex-shrink:0;">✕</button>
    </div>
    <div id="chart-area" style="height:160px;padding:0 4px 6px;"></div>
    <div id="chart-status" style="text-align:center;padding:8px;font-size:12px;color:${colors.text}88;display:none;"></div>`;

    document.getElementById('chart-close').onclick = () => {
      chartPanel.style.display = 'none';
      if (chartCleanup) { chartCleanup(); chartCleanup = null; }
      openTicker = null;
      openSeriesTicker = null;
      ctx.setState({ openTicker: null, openSeriesTicker: null });
      renderBoard();
    };

    // Resolution date
    const rd = market.close_time || market.expiration_time;
    const resEl = document.getElementById('chart-resdate');
    if (rd) resEl.textContent = 'Resolves ' + new Date(rd).toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'});

    // Current prob from market row
    const probEl = document.getElementById('chart-prob');
    const curBid = pd(market.yes_bid_dollars) ?? pd(market.yes_bid);
    const curAsk = pd(market.yes_ask_dollars) ?? pd(market.yes_ask) ?? curBid;
    const curMid = curBid != null ? (curBid + (curAsk ?? curBid)) / 2 : null;
    if (curMid != null) probEl.textContent = curMid.toFixed(0) + '%';

    const chartArea = document.getElementById('chart-area');
    const statusEl  = document.getElementById('chart-status');
    statusEl.style.display = 'block';
    statusEl.textContent = 'Loading chart…';

    try {
      const { createChart, LineSeries } = await import('https://esm.sh/lightweight-charts@4');

      const nowTs  = Math.floor(Date.now() / 1000);
      const startTs = nowTs - 7 * 24 * 3600;
      const ticker  = market.ticker;
      const candleUrl = `https://api.elections.kalshi.com/trade-api/v2/series/${encodeURIComponent(seriesTicker)}/markets/${encodeURIComponent(ticker)}/candlesticks?start_ts=${startTs}&end_ts=${nowTs}&period_interval=60`;

      const res = await ctx.data.http({ url: candleUrl, cacheSeconds: 60 });

      let candles = [];
      if (res.status === 200 && res.data?.candlesticks) {
        candles = res.data.candlesticks;
      } else if (res.status !== 200) {
        statusEl.style.display = 'block';
        statusEl.textContent = `No chart data (${res.status}).`;
        return;
      }

      // Parse dollar strings → percent; fall back to midpoint of bid/ask dollars
      const pts = candles.map(c => {
        let val = null;
        if (c.price?.close_dollars != null) {
          val = parseFloat(c.price.close_dollars) * 100;
        } else if (c.price?.close != null) {
          val = c.price.close; // already cents
        } else if (c.yes_bid?.close_dollars != null && c.yes_ask?.close_dollars != null) {
          val = (parseFloat(c.yes_bid.close_dollars) + parseFloat(c.yes_ask.close_dollars)) / 2 * 100;
        }
        return val != null ? { time: c.end_period_ts, value: val } : null;
      }).filter(Boolean);

      statusEl.style.display = 'none';
      if (pts.length === 0) {
        statusEl.style.display = 'block';
        statusEl.textContent = 'No chart data available for this market.';
        return;
      }

      // Update current prob from last candle
      probEl.textContent = pts[pts.length - 1].value.toFixed(1) + '%';

      const chart = createChart(chartArea, {
        width: chartArea.clientWidth,
        height: 154,
        layout: { background: { color: 'transparent' }, textColor: colors.text },
        grid: { vertLines: { color: colors.grid + '44' }, horzLines: { color: colors.grid + '44' } },
        timeScale: { borderColor: colors.grid, timeVisible: true },
        rightPriceScale: { borderColor: colors.grid },
        crosshair: { mode: 1 },
      });
      const line = chart.addSeries(LineSeries, {
        color: colors.accent,
        lineWidth: 2,
        priceFormat: { type: 'custom', formatter: v => `${v.toFixed(1)}%` },
      });
      line.setData(pts);
      chart.timeScale().fitContent();

      chart.subscribeCrosshairMove(p => {
        if (p.seriesData?.size) {
          const v = p.seriesData.get(line);
          if (v) probEl.textContent = v.value.toFixed(1) + '%';
        }
      });

      const ro = new ResizeObserver(() => { chart.applyOptions({ width: chartArea.clientWidth }); });
      ro.observe(chartArea);
      chartCleanup = () => { ro.disconnect(); chart.remove(); };

    } catch(e) {
      statusEl.style.display = 'block';
      statusEl.textContent = 'Chart error: ' + e.message;
    }
  }

  // ── Render board ──────────────────────────────────────────────────────────
  function renderBoard() {
    if (!events.length) return;

    // Group by series
    const seriesMap = new Map();
    for (const ev of events) {
      const sk = ev.series_ticker || ev.event_ticker || 'Other';
      const cat = catOf({ category: ev.category || '', series_ticker: sk });
      if (!seriesMap.has(sk)) seriesMap.set(sk, { sk, title: sk, category: cat, markets: [] });
      const grp = seriesMap.get(sk);
      if (ev.markets) {
        for (const m of ev.markets) {
          const bid = pd(m.yes_bid_dollars) ?? pd(m.yes_bid) ?? 0;
          const ask = pd(m.yes_ask_dollars) ?? pd(m.yes_ask) ?? bid;
          const mid = (bid + ask) / 2;
          const prevBid = pd(m.previous_yes_bid_dollars) ?? pd(m.previous_yes_bid);
          const prevAsk = pd(m.previous_yes_ask_dollars) ?? pd(m.previous_yes_ask) ?? prevBid;
          const prev = prevBid != null ? (prevBid + (prevAsk ?? prevBid)) / 2 : null;
          const move = prev != null ? (mid - prev) : null;
          const vol  = parseFloat(m.volume_24h_fp ?? m.volume ?? 0);
          grp.markets.push({ ...m, _mid: mid, _move: move, _vol: vol });
        }
      }
    }

    // Filter by category
    const filteredSeries = [];
    for (const [, grp] of seriesMap) {
      if (!matchesCats(grp.category)) continue;
      const visMarkets = matchesSearch(grp.markets);
      if (visMarkets.length === 0) continue;
      filteredSeries.push({ ...grp, markets: visMarkets });
    }

    // Sort series
    filteredSeries.sort((a, b) => {
      if (currentSort === 'move') {
        return Math.max(...b.markets.map(m => Math.abs(m._move ?? 0))) -
               Math.max(...a.markets.map(m => Math.abs(m._move ?? 0)));
      }
      return b.markets.reduce((s,m) => s + m._vol, 0) -
             a.markets.reduce((s,m) => s + m._vol, 0);
    });

    // Sort markets within each series
    for (const s of filteredSeries) {
      s.markets.sort((a, b) => currentSort === 'move'
        ? Math.abs(b._move ?? 0) - Math.abs(a._move ?? 0)
        : b._vol - a._vol
      );
    }

    body.innerHTML = '';

    if (filteredSeries.length === 0) {
      body.innerHTML = `<div style="padding:32px;text-align:center;color:${colors.text}88;font-size:14px;">No markets match your filters.</div>`;
      return;
    }

    for (const s of filteredSeries) {
      const isCollapsed = collapsed[s.sk];
      const totalVol = s.markets.reduce((a, m) => a + m._vol, 0);

      // Series header
      const sh = document.createElement('div');
      sh.style.cssText = `display:flex;align-items:center;padding:7px 14px;cursor:pointer;background:${dark?'#13131f':'#f0f0f6'};border-bottom:1px solid ${colors.grid};gap:8px;user-select:none;`;
      sh.innerHTML = `
        <span style="font-size:13px;font-weight:600;flex:1;color:${colors.text}">${s.sk}</span>
        <span style="font-size:11px;color:${colors.text}66;">${s.markets.length} market${s.markets.length!==1?'s':''}</span>
        <span style="font-size:11px;color:${colors.text}88;">Vol $${fmt(totalVol)}</span>
        <span style="font-size:13px;color:${colors.text}66;transition:transform .2s;transform:rotate(${isCollapsed?'-90':'0'}deg)">▾</span>
      `;
      sh.onclick = () => {
        collapsed[s.sk] = !collapsed[s.sk];
        ctx.setState({ collapsed });
        renderBoard();
      };
      body.appendChild(sh);

      if (isCollapsed) continue;

      // Column headers
      const colH = document.createElement('div');
      colH.style.cssText = `display:grid;grid-template-columns:1fr 64px 72px 72px;padding:3px 14px;font-size:11px;color:${colors.text}55;border-bottom:1px solid ${colors.grid}22;`;
      colH.innerHTML = `<span>Market</span><span style="text-align:right">YES%</span><span style="text-align:right">Move</span><span style="text-align:right">Vol 24h</span>`;
      body.appendChild(colH);

      for (const m of s.markets) {
        const row = document.createElement('div');
        const isOpen = m.ticker === openTicker;
        row.style.cssText = `display:grid;grid-template-columns:1fr 64px 72px 72px;padding:6px 14px;border-bottom:1px solid ${colors.grid}22;cursor:pointer;align-items:center;background:${isOpen?(dark?'#1a1a2e':'#e8e8ff'):'transparent'};transition:background .12s;`;
        row.onmouseenter = () => { if (m.ticker !== openTicker) row.style.background = dark?'#1a1a2a':'#f4f4f8'; };
        row.onmouseleave = () => { row.style.background = isOpen?(dark?'#1a1a2e':'#e8e8ff'):'transparent'; };

        const pct = m._mid;
        const barW = Math.min(100, Math.max(0, Math.round(pct)));

        row.innerHTML = `
          <div style="overflow:hidden;">
            <div style="font-size:12px;color:${colors.text};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-bottom:3px;">${(m.title||m.ticker).replace(/</g,'&lt;')}</div>
            <div style="height:3px;border-radius:2px;background:${colors.grid}44;width:100%;"><div style="height:3px;border-radius:2px;background:${colors.accent};width:${barW}%;"></div></div>
          </div>
          <div style="text-align:right;font-size:13px;font-weight:600;color:${colors.accent}">${pct.toFixed(0)}%</div>
          <div style="text-align:right;font-size:12px;color:${moveColor(m._move)}">${moveStr(m._move)}</div>
          <div style="text-align:right;font-size:12px;color:${colors.text}99;">$${fmt(m._vol)}</div>
        `;

        row.onclick = () => {
          if (openTicker === m.ticker) {
            openTicker = null; openSeriesTicker = null;
            if (chartCleanup) { chartCleanup(); chartCleanup = null; }
            chartPanel.style.display = 'none';
            ctx.setState({ openTicker: null, openSeriesTicker: null });
            renderBoard();
          } else {
            openTicker = m.ticker;
            openSeriesTicker = s.sk;
            ctx.setState({ openTicker, openSeriesTicker });
            showChart(m, s.sk);
            renderBoard();
          }
        };
        body.appendChild(row);
      }
    }
  }

  // ── Load & refresh ────────────────────────────────────────────────────────
  function setLastUpdated() {
    lastUpdated = new Date();
    const el = document.getElementById('last-updated');
    if (el) el.textContent = 'Updated ' + lastUpdated.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'});
  }

  async function load(showLoading = false) {
    if (showLoading) {
      body.innerHTML = `<div style="padding:32px;text-align:center;color:${colors.text}88;font-size:14px;">Loading markets…</div>`;
    }
    try {
      events = await fetchEvents();
      setLastUpdated();
      renderBoard();
      // Restore open chart after refresh
      if (openTicker && openSeriesTicker) {
        for (const ev of events) {
          if (!ev.markets) continue;
          const m = ev.markets.find(mk => mk.ticker === openTicker);
          if (m) { showChart(m, openSeriesTicker); break; }
        }
      }
    } catch(e) {
      body.innerHTML = `<div style="padding:32px;text-align:center;color:${colors.down};font-size:14px;">Error loading: ${e.message}</div>`;
    }
  }

  // ── Wire controls ─────────────────────────────────────────────────────────
  const searchEl = header.querySelector('#ksearch');
  searchEl.addEventListener('input', () => {
    currentSearch = searchEl.value;
    ctx.setState({ search: currentSearch });
    renderBoard();
  });

  header.querySelectorAll('.cat-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const c = btn.dataset.cat;
      if (currentCats.has(c)) currentCats.delete(c); else currentCats.add(c);
      ctx.setState({ categories: [...currentCats] });
      header.querySelectorAll('.cat-btn').forEach(b => {
        const active = currentCats.has(b.dataset.cat);
        b.style.background = active ? colors.accent : (dark?'#1e1e2e':'#f0f0f5');
        b.style.color = active ? '#fff' : colors.text;
      });
      renderBoard();
    });
  });

  header.querySelectorAll('.sort-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      currentSort = btn.dataset.sort;
      ctx.setState({ sort: currentSort });
      header.querySelectorAll('.sort-btn').forEach(b => {
        const active = b.dataset.sort === currentSort;
        b.style.background = active ? colors.accent : (dark?'#1e1e2e':'#f0f0f5');
        b.style.color = active ? '#fff' : colors.text;
      });
      renderBoard();
    });
  });

  // ── Initial load ──────────────────────────────────────────────────────────
  await load(true);

  // ── Auto-refresh every 75 seconds ────────────────────────────────────────
  refreshTimer = setInterval(() => load(false), 75_000);
  ctx.onCleanup(() => {
    clearInterval(refreshTimer);
    if (chartCleanup) chartCleanup();
  });

  const offResume = ctx.onResume(() => load(false));
  ctx.onCleanup(offResume);
}
