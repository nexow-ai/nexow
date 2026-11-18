
export async function render(ctx) {
  const C = ctx.theme.colors;

  // ── Persistent state ────────────────────────────────────────────────────
  let pins       = ctx.state.pins       || [];
  let selCoin    = ctx.state.selCoin    || null;
  let selInterval= ctx.state.selInterval|| '1h';
  let sortCol    = ctx.state.sortCol    || 'oi';
  let sortDir    = ctx.state.sortDir    || -1;
  let searchQ    = '';
  let view       = ['table', 'heat', 'scatter'].includes(ctx.state.view) ? ctx.state.view : 'table';
  let filter     = ['all', 'pinned', 'gainers', 'losers', 'funding'].includes(ctx.state.filter) ? ctx.state.filter : 'all';
  let notional   = Number.isFinite(+ctx.state.notional) && +ctx.state.notional > 0 ? +ctx.state.notional : 10000;
  const oiHist   = {};       // coin -> OI (USD) per poll this session
  let lastOKAt   = 0, lastErr = '';
  const HL = 'https://api.hyperliquid.xyz/info';
  const esc = (x) => String(x == null ? '' : x).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const post = (body, cacheSeconds = 0) => ctx.data.http({ url: HL, method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' }, cacheSeconds });

  // ── Root layout ─────────────────────────────────────────────────────────
  const root = ctx.mount;
  root.style.cssText = `font-family:system-ui,sans-serif;display:flex;flex-direction:column;height:100%;overflow:hidden;background:${C.background};color:${C.text};font-size:12px;`;

  // Top bar
  const topBar = document.createElement('div');
  topBar.style.cssText = `display:flex;align-items:center;gap:8px;padding:6px 10px;border-bottom:1px solid ${C.grid};flex-shrink:0;flex-wrap:wrap;`;

  const titleEl = document.createElement('span');
  titleEl.textContent = 'Hyperliquid Perps';
  titleEl.style.cssText = `font-weight:700;font-size:13px;color:${C.accent};white-space:nowrap;`;

  const searchBox = document.createElement('input');
  searchBox.placeholder = '🔍 Search…';
  searchBox.style.cssText = `background:${C.grid};border:1px solid ${C.grid};color:${C.text};border-radius:4px;padding:3px 7px;font-size:12px;width:110px;outline:none;`;
  searchBox.value = searchQ;

  const refreshBtn = document.createElement('button');
  refreshBtn.textContent = '↻';
  refreshBtn.title = 'Refresh now';
  refreshBtn.style.cssText = `background:${C.grid};border:1px solid ${C.grid};color:${C.text};border-radius:4px;padding:3px 8px;cursor:pointer;font-size:14px;`;

  const stampEl = document.createElement('span');
  stampEl.style.cssText = `margin-left:auto;color:${C.text}99;font-size:11px;white-space:nowrap;`;

  topBar.append(titleEl, searchBox, refreshBtn, stampEl);
  root.appendChild(topBar);

  // Main split
  const split = document.createElement('div');
  split.style.cssText = `display:flex;flex:1;overflow:hidden;`;
  root.appendChild(split);

  // Left: table + movers
  const leftPane = document.createElement('div');
  leftPane.style.cssText = `display:flex;flex-direction:column;width:${selCoin ? '340px' : '100%'};min-width:260px;flex-shrink:0;overflow:hidden;border-right:1px solid ${C.grid};transition:width 0.15s;`;
  split.appendChild(leftPane);

  // Right: chart pane (hidden until coin selected)
  const rightPane = document.createElement('div');
  rightPane.style.cssText = `flex:1;display:${selCoin ? 'flex' : 'none'};flex-direction:column;overflow:hidden;`;
  split.appendChild(rightPane);

  const tabsEl = document.createElement('div');
  tabsEl.style.cssText = `flex-shrink:0;display:flex;gap:4px;align-items:center;padding:4px 8px;border-bottom:1px solid ${C.grid};flex-wrap:wrap;`;
  const vizWrap = document.createElement('div');
  vizWrap.style.cssText = 'flex:1;overflow:auto;padding:6px 8px;display:none;';
  function pill(label, on, fn) {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = `border:1px solid ${C.grid};border-radius:10px;padding:1px 8px;font-size:11px;cursor:pointer;background:${on ? C.accent : 'transparent'};color:${on ? C.background : C.text};`;
    b.addEventListener('click', fn);
    return b;
  }
  function renderTabs() {
    tabsEl.innerHTML = '';
    [['table', 'Markets'], ['heat', 'Funding heatmap'], ['scatter', 'Carry map']].forEach(([id, l]) => tabsEl.appendChild(pill(l, view === id, () => { view = id; ctx.setState({ view }); renderTabs(); renderView(); })));
    if (view === 'table') {
      const sp = document.createElement('span'); sp.style.cssText = 'width:6px'; tabsEl.appendChild(sp);
      [['all', 'All'], ['pinned', 'Pinned'], ['gainers', 'Gainers'], ['losers', 'Losers'], ['funding', 'Hot funding']].forEach(([id, l]) => tabsEl.appendChild(pill(l, filter === id, () => { filter = id; ctx.setState({ filter }); renderTabs(); renderTable(); })));
    }
  }
  // ── Movers strip ────────────────────────────────────────────────────────
  const moversEl = document.createElement('div');
  moversEl.style.cssText = `flex-shrink:0;padding:4px 8px;border-bottom:1px solid ${C.grid};display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;`;
  leftPane.appendChild(moversEl);
  leftPane.appendChild(tabsEl);

  // ── Table ───────────────────────────────────────────────────────────────
  const tableWrap = document.createElement('div');
  tableWrap.style.cssText = `flex:1;overflow-y:auto;`;
  leftPane.appendChild(tableWrap);
  leftPane.appendChild(vizWrap);

  const table = document.createElement('table');
  table.style.cssText = `width:100%;border-collapse:collapse;`;
  tableWrap.appendChild(table);

  // Header
  const thead = document.createElement('thead');
  const headers = [
    { key:'pin',    label:'',     tip:'Pin',                    w:'22px'  },
    { key:'coin',   label:'Coin', tip:'Symbol',                 w:'60px'  },
    { key:'mark',   label:'Mark', tip:'Mark price',             w:'72px'  },
    { key:'chg',    label:'24h%', tip:'24-hour price change',   w:'52px'  },
    { key:'fund',   label:'Fund', tip:'Funding rate (8h / annualised)', w:'88px'},
    { key:'oi',     label:'OI',   tip:'Open interest (USD)',    w:'72px'  },
    { key:'prem',   label:'Prem', tip:'(Mark−Oracle)/Oracle %', w:'52px'  },
  ];
  const hr = document.createElement('tr');
  hr.style.cssText = `position:sticky;top:0;background:${C.background};z-index:2;`;
  headers.forEach(h => {
    const th = document.createElement('th');
    th.textContent = h.label;
    th.title = h.tip;
    th.dataset.key = h.key;
    th.style.cssText = `padding:4px 5px;text-align:right;color:${C.text}aa;font-weight:600;font-size:11px;cursor:${h.key==='pin'?'default':'pointer'};white-space:nowrap;width:${h.w};border-bottom:1px solid ${C.grid};user-select:none;`;
    if (h.key === 'coin') th.style.textAlign = 'left';
    if (h.key !== 'pin') th.addEventListener('click', () => {
      if (sortCol === h.key) sortDir *= -1; else { sortCol = h.key; sortDir = -1; }
      ctx.setState({ sortCol, sortDir });
      renderTable();
    });
    hr.appendChild(th);
  });
  thead.appendChild(hr);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  table.appendChild(tbody);

  // ── Chart pane ─────────────────────────────────────────────────────────
  let chartHeader, intervalBar, candleDiv, fundDiv;
  let lcChart = null, lcSeries = null, lcVolSeries = null;
  let lcFundChart = null, lcFundSeries = null;
  let unsub = null;
  let sideDiv = null;

  function buildChartPane() {
    rightPane.innerHTML = '';
    chartHeader = document.createElement('div');
    chartHeader.style.cssText = `display:flex;align-items:center;gap:8px;padding:5px 10px;border-bottom:1px solid ${C.grid};flex-shrink:0;flex-wrap:wrap;`;

    const coinLabel = document.createElement('span');
    coinLabel.id = 'chartCoinLabel';
    coinLabel.style.cssText = `font-weight:700;font-size:14px;color:${C.accent};`;
    coinLabel.textContent = selCoin || '';

    const closeBtn = document.createElement('button');
    closeBtn.textContent = '✕';
    closeBtn.style.cssText = `margin-left:auto;background:none;border:none;color:${C.text}99;cursor:pointer;font-size:14px;padding:0 4px;`;
    closeBtn.addEventListener('click', () => {
      selCoin = null; ctx.setState({ selCoin: null });
      leftPane.style.width = '100%';
      rightPane.style.display = 'none';
      destroyCharts();
    });

    intervalBar = document.createElement('div');
    intervalBar.style.cssText = `display:flex;gap:4px;`;
    ['1m','5m','15m','30m','1h','4h','1d','1w'].forEach(iv => {
      const b = document.createElement('button');
      b.textContent = iv;
      b.dataset.iv = iv;
      b.style.cssText = `background:${iv===selInterval?C.accent:'transparent'};color:${iv===selInterval?C.background:C.text};border:1px solid ${C.grid};border-radius:3px;padding:2px 6px;font-size:11px;cursor:pointer;`;
      b.addEventListener('click', () => {
        selInterval = iv; ctx.setState({ selInterval });
        intervalBar.querySelectorAll('button').forEach(bb => {
          bb.style.background = bb.dataset.iv === iv ? C.accent : 'transparent';
          bb.style.color      = bb.dataset.iv === iv ? C.background : C.text;
        });
        loadCandles();
      });
      intervalBar.appendChild(b);
    });

    chartHeader.append(coinLabel, intervalBar, closeBtn);
    rightPane.appendChild(chartHeader);

    candleDiv = document.createElement('div');
    candleDiv.style.cssText = `flex:1;min-height:0;`;
    fundDiv = document.createElement('div');
    fundDiv.style.cssText = `height:110px;flex-shrink:0;`;

    candleDiv.style.position = 'relative';
    fundDiv.style.position = 'relative';
    sideDiv = document.createElement('div');
    sideDiv.style.cssText = `flex-shrink:0;max-height:42%;overflow:auto;border-top:1px solid ${C.grid};padding:6px 10px;`;
    rightPane.appendChild(candleDiv);
    rightPane.appendChild(fundDiv);
    rightPane.appendChild(sideDiv);
  }

  function destroyCharts() {
    if (unsub) { try { unsub(); } catch(e){} unsub = null; }
    if (lcChart) { try { lcChart.remove(); } catch(e){} lcChart = null; lcSeries = null; lcVolSeries = null; }
    if (lcFundChart) { try { lcFundChart.remove(); } catch(e){} lcFundChart = null; lcFundSeries = null; }
  }

  function overlay(host, msg) {
    if (!host) return;
    host.querySelectorAll('[data-overlay]').forEach(n => n.remove());
    if (!msg) return;
    const d = document.createElement('div');
    d.dataset.overlay = '1';
    d.textContent = msg;
    d.style.cssText = `position:absolute;inset:0;display:flex;align-items:center;justify-content:center;text-align:center;padding:10px;color:${C.down};font-size:12px;z-index:5;pointer-events:none;`;
    host.appendChild(d);
  }

  async function loadCandles() {
    if (!selCoin) return;
    destroyCharts();
    buildChartPane();
    document.getElementById('chartCoinLabel') && (document.getElementById('chartCoinLabel').textContent = selCoin);

    renderSide();
    loadDepth(selCoin);
    let createChart;
    try { ({ createChart } = await import('https://esm.sh/lightweight-charts@4')); }
    catch (e) { overlay(candleDiv, '⚠ The chart library could not be loaded — the numbers below still work.'); overlay(fundDiv, ''); return; }

    // Theme helpers
    const chartOpts = (height) => ({
      width: candleDiv.clientWidth || 400,
      height,
      layout:      { background: { color: C.background }, textColor: C.text },
      grid:        { vertLines: { color: C.grid+'66' }, horzLines: { color: C.grid+'66' } },
      crosshair:   { mode: 1 },
      rightPriceScale: { borderColor: C.grid },
      timeScale:   { borderColor: C.grid, timeVisible: true, secondsVisible: false },
    });

    const candleH = Math.max(180, candleDiv.clientHeight - 40);
    lcChart = createChart(candleDiv, chartOpts(candleH));
    lcSeries = lcChart.addCandlestickSeries({
      upColor: C.up, downColor: C.down,
      borderUpColor: C.up, borderDownColor: C.down,
      wickUpColor: C.up, wickDownColor: C.down,
    });
    lcVolSeries = lcChart.addHistogramSeries({
      priceFormat: { type: 'volume' },
      priceScaleId: 'vol',
      color: C.accent + '55',
    });
    lcChart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });

    lcFundChart = createChart(fundDiv, { ...chartOpts(110), crosshair: { mode: 0 } });
    lcFundSeries = lcFundChart.addHistogramSeries({
      color: C.up,
      priceFormat: { type: 'percent', precision: 4 },
    });
    lcFundSeries.priceFormatter = v => v.toFixed(4) + '%';

    // Sync crosshair / scroll between both charts
    lcChart.timeScale().subscribeVisibleTimeRangeChange(range => {
      if (range) lcFundChart.timeScale().setVisibleRange(range);
    });

    // Fetch candles
    const now = Date.now();
    const msMap = { '1m':60e3,'3m':180e3,'5m':300e3,'15m':900e3,'30m':1800e3,'1h':3600e3,'2h':7200e3,'4h':14400e3,'8h':28800e3,'12h':43200e3,'1d':86400e3,'1w':604800e3 };
    const ms = msMap[selInterval] || 3600e3;
    const limit = 300;
    const startTime = now - ms * limit;

    let candles = [];
    try {
      const r = await ctx.data.http({
        url: 'https://api.hyperliquid.xyz/info',
        method: 'POST',
        body: JSON.stringify({ type: 'candleSnapshot', req: { coin: selCoin, interval: selInterval, startTime, endTime: now } }),
        headers: { 'Content-Type': 'application/json' },
        cacheSeconds: 0,
      });
      if (r.status !== 200) throw new Error('HTTP ' + r.status);
      candles = safeArray(r.data);
    } catch(e) { overlay(candleDiv, '⚠ Candles unavailable: ' + (e.message || 'failed')); }

    const cData = candles.map(c => ({ time: Math.floor((+c.t||0)/1000), open: +c.o||0, high: +c.h||0, low: +c.l||0, close: +c.c||0 })).filter(c=>c.time>0);
    const vData = candles.map(c => ({ time: Math.floor((+c.t||0)/1000), value: +c.v||0, color: (+c.c||0)>=(+c.o||0)?C.up+'55':C.down+'55' })).filter(c=>c.time>0);

    if (!cData.length) overlay(candleDiv, '⚠ No candles returned for ' + selCoin + ' at ' + selInterval + '.');
    if (lcSeries) lcSeries.setData(dedup(cData));
    if (lcVolSeries) lcVolSeries.setData(dedup(vData));
    lcChart.timeScale().fitContent();

    // Funding history: use fundingHistory endpoint
    try {
      const fr = await ctx.data.http({
        url: 'https://api.hyperliquid.xyz/info',
        method: 'POST',
        body: JSON.stringify({ type: 'fundingHistory', coin: selCoin, startTime, endTime: now }),
        headers: { 'Content-Type': 'application/json' },
        cacheSeconds: 0,
      });
      const fArr = safeArray(fr.data);
      // Each entry: { coin, fundingRate, premium, time }
      const fData = fArr
        .map(f => ({ time: Math.floor((+f.time||0)/1000), value: +(f.fundingRate||0)*100 }))
        .filter(f => f.time > 0 && isFinite(f.value))
        .sort((a,b)=>a.time-b.time);
      const fDedup = dedup(fData);
      if (lcFundSeries && fDedup.length) {
        lcFundSeries.setData(fDedup.map(f => ({ ...f, color: f.value >= 0 ? C.up : C.down })));
      } else overlay(fundDiv, 'No funding history for ' + selCoin + '.');
    } catch(e) { overlay(fundDiv, '⚠ Funding history unavailable: ' + (e.message || 'failed')); }

    // Live subscription
    if (unsub) { try { unsub(); } catch(e){} unsub = null; }
    try {
      unsub = ctx.data.subscribe({ symbol: selCoin, interval: selInterval, provider: 'hyperliquid' }, candle => {
        if (!lcSeries || !candle) return;
        const bar = { time: candle.time, open: candle.open, high: candle.high, low: candle.low, close: candle.close };
        const vol = { time: candle.time, value: candle.volume, color: candle.close >= candle.open ? C.up+'55' : C.down+'55' };
        lcSeries.update(bar);
        lcVolSeries.update(vol);
      });
    } catch(e) {}
  }

  function selectCoin(coin) {
    selCoin = coin;
    ctx.setState({ selCoin });
    ctx.emit('symbol', coin);
    leftPane.style.width = '340px';
    rightPane.style.display = 'flex';
    renderView();
    loadCandles();
  }

  // ── Market data ─────────────────────────────────────────────────────────
  let markets = [];   // enriched rows
  let prevOI   = {};  // coin -> OI (previous fetch, for movers)

  // Safe accessor helpers
  function safeArray(x) { return Array.isArray(x) ? x : []; }
  function safeNum(x, fallback=0) { const n = parseFloat(x); return isFinite(n) ? n : fallback; }

  function fmtPrice(n) {
    if (!isFinite(n)) return '—';
    if (n >= 1000) return n.toLocaleString('en-US', { maximumFractionDigits: 1 });
    if (n >= 1)    return n.toFixed(4);
    return n.toPrecision(4);
  }
  function fmtPct(n, decimals=3) {
    if (!isFinite(n)) return '—';
    const s = (n >= 0 ? '+' : '') + n.toFixed(decimals) + '%';
    return s;
  }
  function fmtOI(n) {
    if (!isFinite(n)) return '—';
    if (n >= 1e9) return '$' + (n/1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n/1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + (n/1e3).toFixed(0) + 'K';
    return '$' + n.toFixed(0);
  }
  function fmtFund(rate8h) {
    // rate8h is the per-8h rate as a decimal (e.g. 0.0001 = 0.01%)
    if (!isFinite(rate8h)) return { raw: '—', ann: '—' };
    const pct8h  = rate8h * 100;                        // e.g. 0.01
    const annPct = rate8h * 3 * 365 * 100;              // 3 payments/day × 365
    return {
      raw: (pct8h >= 0 ? '+' : '') + pct8h.toFixed(4) + '%',
      ann: (annPct >= 0 ? '+' : '') + annPct.toFixed(1) + '% pa',
    };
  }
  function dedup(arr) {
    const seen = new Set(); const out = [];
    for (const x of arr) { if (!seen.has(x.time)) { seen.add(x.time); out.push(x); } }
    return out.sort((a,b)=>a.time-b.time);
  }

  async function fetchMarkets() {
    // Two parallel requests: metaAndAssetCtxs + allMids
    const [metaRes, midsRes] = await Promise.all([
      ctx.data.http({
        url: 'https://api.hyperliquid.xyz/info',
        method: 'POST',
        body: JSON.stringify({ type: 'metaAndAssetCtxs' }),
        headers: { 'Content-Type': 'application/json' },
        cacheSeconds: 10,
      }),
      ctx.data.http({
        url: 'https://api.hyperliquid.xyz/info',
        method: 'POST',
        body: JSON.stringify({ type: 'allMids' }),
        headers: { 'Content-Type': 'application/json' },
        cacheSeconds: 10,
      }),
    ]);

    if (metaRes.status !== 200) throw new Error(`metaAndAssetCtxs HTTP ${metaRes.status}`);
    if (midsRes.status  !== 200) throw new Error(`allMids HTTP ${midsRes.status}`);

    // metaAndAssetCtxs returns [meta, assetCtxs]
    const payload = metaRes.data;
    if (!Array.isArray(payload) || payload.length < 2) throw new Error('Unexpected metaAndAssetCtxs shape');
    const meta      = payload[0];
    const assetCtxs = payload[1];

    const universe = safeArray(meta?.universe);
    if (!universe.length) throw new Error('universe array missing');

    const mids = (midsRes.data && typeof midsRes.data === 'object') ? midsRes.data : {};

    const rows = universe.map((asset, i) => {
      const coin = (asset?.name) ? String(asset.name) : `#${i}`;
      const ctx_ = Array.isArray(assetCtxs) ? (assetCtxs[i] || {}) : {};

      const markPx   = safeNum(ctx_?.markPx);
      const oraclePx = safeNum(ctx_?.oraclePx);
      const midPx    = safeNum(mids?.[coin]);
      const displayPx= markPx || midPx;

      // funding: ctx_.funding is the 8h rate as a decimal string
      const funding8h = safeNum(ctx_?.funding);

      // open interest in coins, convert to USD
      const oiCoins = safeNum(ctx_?.openInterest);
      const oiUsd   = oiCoins * (markPx || oraclePx || 1);

      // 24h change via prevDayPx
      const prevDayPx = safeNum(ctx_?.prevDayPx);
      const chgPct    = prevDayPx > 0 && displayPx > 0 ? (displayPx - prevDayPx) / prevDayPx * 100 : null;

      // premium
      const prem = oraclePx > 0 ? (markPx - oraclePx) / oraclePx * 100 : null;

      const vol = safeNum(ctx_?.dayNtlVlm);
      return { coin, markPx: displayPx, oraclePx, funding8h, oiUsd, oiCoins, chgPct, prem, vol, maxLev: asset?.maxLeverage ?? null };
    }).filter(r => r.markPx > 0 || r.oiUsd > 0);

    return rows;
  }

  // ── Skeleton rows ───────────────────────────────────────────────────────
  let skeletonShown = false;
  function showSkeleton(n = 18) {
    if (skeletonShown) return;
    skeletonShown = true;
    tbody.innerHTML = '';
    for (let i = 0; i < n; i++) {
      const tr = document.createElement('tr');
      tr.style.cssText = `border-bottom:1px solid ${C.grid}22;`;
      for (let j = 0; j < 7; j++) {
        const td = document.createElement('td');
        td.style.cssText = `padding:5px 5px;`;
        const bar = document.createElement('div');
        const w = [16, 36, 56, 40, 68, 60, 40][j];
        bar.style.cssText = `width:${w}px;height:10px;background:${C.grid};border-radius:3px;opacity:${0.4+Math.random()*0.3};animation:hl-pulse 1.4s ease-in-out infinite;margin-left:auto;`;
        if (j === 1) bar.style.marginLeft = '0';
        td.appendChild(bar);
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    // Inject keyframe once
    if (!document.getElementById('hl-pulse-style')) {
      const s = document.createElement('style');
      s.id = 'hl-pulse-style';
      s.textContent = `@keyframes hl-pulse { 0%,100%{opacity:0.35} 50%{opacity:0.7} }`;
      document.head.appendChild(s);
    }
  }

  function renderTable() {
    skeletonShown = false;
    const q = searchQ.toLowerCase();
    let rows = markets.filter(r => !q || r.coin.toLowerCase().includes(q));
    if (filter === 'pinned') rows = rows.filter(r => pins.includes(r.coin));
    if (filter === 'gainers') rows = rows.filter(r => (r.chgPct ?? 0) > 0);
    if (filter === 'losers') rows = rows.filter(r => (r.chgPct ?? 0) < 0);
    if (filter === 'funding') rows = rows.filter(r => Math.abs(r.funding8h * 3 * 365 * 100) >= 30);

    // Sort: pins float to top
    rows.sort((a, b) => {
      const ap = pins.includes(a.coin) ? 1 : 0;
      const bp = pins.includes(b.coin) ? 1 : 0;
      if (ap !== bp) return bp - ap;
      const getVal = (r) => {
        if (sortCol === 'coin') return r.coin;
        if (sortCol === 'mark') return r.markPx;
        if (sortCol === 'chg')  return r.chgPct ?? -Infinity;
        if (sortCol === 'fund') return r.funding8h;
        if (sortCol === 'oi')   return r.oiUsd;
        if (sortCol === 'prem') return r.prem ?? -Infinity;
        return 0;
      };
      const av = getVal(a), bv = getVal(b);
      if (typeof av === 'string') return sortDir * av.localeCompare(bv);
      return sortDir * ((av||0) - (bv||0));
    });

    tbody.innerHTML = '';
    if (!rows.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 7;
      td.textContent = markets.length ? (filter === 'pinned' ? 'Nothing pinned yet — press the dot beside a coin.' : 'No markets match this filter.') : 'No markets found';
      td.style.cssText = `padding:16px;text-align:center;color:${C.text}66;`;
      tr.appendChild(td); tbody.appendChild(tr);
      return;
    }

    rows.forEach(r => {
      const pinned = pins.includes(r.coin);
      const tr = document.createElement('tr');
      const isSel = r.coin === selCoin;
      tr.style.cssText = `border-bottom:1px solid ${C.grid}22;cursor:pointer;background:${isSel ? C.accent+'22' : 'transparent'};transition:background 0.12s;`;
      tr.addEventListener('mouseover',  () => { if (!isSel) tr.style.background = C.grid + '33'; });
      tr.addEventListener('mouseleave', () => { tr.style.background = isSel ? C.accent+'22' : 'transparent'; });

      // Pin cell
      const tdPin = document.createElement('td');
      tdPin.style.cssText = `padding:5px 3px 5px 6px;text-align:center;`;
      const pinBtn = document.createElement('span');
      pinBtn.textContent = pinned ? '📌' : '·';
      pinBtn.title = pinned ? 'Unpin' : 'Pin';
      pinBtn.style.cssText = `cursor:pointer;font-size:${pinned?'12':'16'}px;line-height:1;`;
      pinBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (pinned) pins = pins.filter(p => p !== r.coin);
        else        pins = [...pins, r.coin];
        ctx.setState({ pins });
        renderTable();
      });
      tdPin.appendChild(pinBtn);

      const fund = fmtFund(r.funding8h);
      const cells = [
        { v: r.coin,                    align:'left',  color:C.text,                            bold:true },
        { v: fmtPrice(r.markPx),        align:'right', color:C.text                                      },
        { v: r.chgPct!=null?fmtPct(r.chgPct,2):'—', align:'right', color:r.chgPct!=null?(r.chgPct>=0?C.up:C.down):C.text+'66' },
        { v: fund.raw,                  align:'right', color:r.funding8h>=0?C.up:C.down, tip:`Annualised: ${fund.ann}` },
        { v: fmtOI(r.oiUsd),            align:'right', color:C.text                                      },
        { v: r.prem!=null?fmtPct(r.prem,3):'—', align:'right', color:r.prem!=null?(r.prem>=0?C.up+'cc':C.down+'cc'):C.text+'66' },
      ];

      tr.appendChild(tdPin);
      cells.forEach(c => {
        const td = document.createElement('td');
        td.textContent = c.v;
        if (c.tip) td.title = c.tip;
        td.style.cssText = `padding:5px 5px;text-align:${c.align};color:${c.color};${c.bold?'font-weight:600;':''}white-space:nowrap;font-size:11.5px;`;
        tr.appendChild(td);
      });

      tr.addEventListener('click', () => {
        selectCoin(r.coin);
      });

      tbody.appendChild(tr);
    });

    // Update header sort indicators
    thead.querySelectorAll('th').forEach(th => {
      const k = th.dataset.key;
      if (!k || k === 'pin') return;
      th.style.color = k === sortCol ? C.accent : C.text + 'aa';
      th.textContent = headers.find(h=>h.key===k)?.label + (k===sortCol ? (sortDir>0?' ▲':' ▼') : '');
    });
  }

  // ── Movers ──────────────────────────────────────────────────────────────
  function renderMovers() {
    moversEl.innerHTML = '';
    if (!markets.length) return;

    const top = (arr, label, fmtFn, colorFn) => {
      const col = document.createElement('div');
      col.style.cssText = `min-width:0;`;
      const h = document.createElement('div');
      h.textContent = label;
      h.style.cssText = `font-size:10px;font-weight:700;color:${C.text}88;margin-bottom:3px;`;
      col.appendChild(h);
      arr.slice(0, 3).forEach(r => {
        const row = document.createElement('div');
        row.style.cssText = `display:flex;justify-content:space-between;gap:4px;padding:1px 0;cursor:pointer;`;
        const name = document.createElement('span');
        name.textContent = r.coin;
        name.style.cssText = `color:${C.text};font-weight:600;font-size:11px;overflow:hidden;text-overflow:ellipsis;`;
        const val = document.createElement('span');
        val.textContent = fmtFn(r);
        val.style.cssText = `color:${colorFn(r)};font-size:11px;white-space:nowrap;`;
        row.append(name, val);
        row.addEventListener('click', () => {
          selectCoin(r.coin);
        });
        col.appendChild(row);
      });
      moversEl.appendChild(col);
    };

    const sorted_fund = [...markets].sort((a,b) => Math.abs(b.funding8h) - Math.abs(a.funding8h));

    // OI change: compare with prevOI
    const oiMoved = markets
      .filter(r => prevOI[r.coin] != null && prevOI[r.coin] > 0)
      .map(r => ({ ...r, oiChgPct: (r.oiUsd - prevOI[r.coin]) / prevOI[r.coin] * 100 }))
      .sort((a,b) => Math.abs(b.oiChgPct) - Math.abs(a.oiChgPct));

    const sorted_chg = [...markets]
      .filter(r => r.chgPct != null)
      .sort((a,b) => Math.abs(b.chgPct) - Math.abs(a.chgPct));

    top(sorted_fund, '⚡ Funding', r => {
      const f = fmtFund(r.funding8h);
      return `${f.raw} / ${f.ann}`;
    }, r => r.funding8h >= 0 ? C.up : C.down);

    top(oiMoved.length >= 2 ? oiMoved : markets.sort((a,b)=>b.oiUsd-a.oiUsd), '📊 OI Move',
      r => r.oiChgPct != null ? fmtPct(r.oiChgPct, 1) : fmtOI(r.oiUsd),
      r => r.oiChgPct != null ? (r.oiChgPct >= 0 ? C.up : C.down) : C.text);

    top(sorted_chg, '🔥 24h Move',
      r => fmtPct(r.chgPct, 2),
      r => (r.chgPct??0) >= 0 ? C.up : C.down);
  }

  function renderView() {
    tableWrap.style.display = view === 'table' ? 'block' : 'none';
    vizWrap.style.display = view === 'table' ? 'none' : 'block';
    if (view === 'table') renderTable();
    else if (view === 'scatter') renderScatter();
    else renderHeat();
    renderSide();
  }

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const annPct = (r8) => r8 * 3 * 365 * 100;

  function renderScatter() {
    vizWrap.innerHTML = '';
    if (!markets.length) { vizWrap.textContent = lastErr ? '⚠ ' + lastErr : 'Loading markets…'; return; }
    const rows = [...markets].filter(r => r.prem != null).sort((a, b) => b.oiUsd - a.oiUsd).slice(0, 45);
    if (!rows.length) { vizWrap.textContent = 'No markets with an oracle price to compare against.'; return; }
    const W = 320, H = 280, pl = 34, pb = 22, pt = 8, pr = 8;
    const xs = rows.map(r => annPct(r.funding8h)), ys = rows.map(r => r.prem);
    const xm = Math.max(10, ...xs.map(Math.abs)) , ym = Math.max(0.02, ...ys.map(Math.abs));
    const xC = Math.min(xm, 150);
    const X = v => pl + (clamp(v, -xC, xC) + xC) / (2 * xC) * (W - pl - pr);
    const Y = v => pt + (1 - (clamp(v, -ym, ym) + ym) / (2 * ym)) * (H - pt - pb);
    const mx = Math.max(...rows.map(r => r.oiUsd), 1);
    let g = `<line x1="${X(0)}" x2="${X(0)}" y1="${pt}" y2="${H - pb}" stroke="${C.grid}"/><line x1="${pl}" x2="${W - pr}" y1="${Y(0)}" y2="${Y(0)}" stroke="${C.grid}"/>`;
    g += `<text x="${W - pr}" y="${H - 6}" font-size="9" text-anchor="end" fill="${C.text}99">funding, annualised % →  (longs pay)</text>`;
    g += `<text x="4" y="${pt + 8}" font-size="9" fill="${C.text}99">premium %</text>`;
    g += `<text x="${X(0)}" y="${H - 6}" font-size="9" text-anchor="middle" fill="${C.text}99">0</text>`;
    g += `<text x="${pl}" y="${H - 6}" font-size="9" fill="${C.text}99">-${Math.round(xC)}</text>`;
    rows.forEach((r, i) => {
      const rad = 3 + 13 * Math.sqrt(r.oiUsd / mx);
      const sel = r.coin === selCoin;
      g += `<g data-c="${esc(r.coin)}" style="cursor:pointer"><circle cx="${X(xs[i])}" cy="${Y(ys[i])}" r="${rad.toFixed(1)}" fill="${(r.chgPct ?? 0) >= 0 ? C.up : C.down}" fill-opacity="0.55" stroke="${sel ? C.accent : C.text}" stroke-width="${sel ? 2.5 : 0.5}"><title>${esc(r.coin)} · funding ${xs[i].toFixed(1)}% pa · premium ${ys[i].toFixed(3)}% · OI ${fmtOI(r.oiUsd)}</title></circle>${i < 9 || sel ? `<text x="${X(xs[i])}" y="${Y(ys[i]) + 3}" font-size="9" text-anchor="middle" fill="${C.text}" style="pointer-events:none">${esc(r.coin)}</text>` : ''}</g>`;
    });
    vizWrap.innerHTML = `<svg viewBox="0 0 ${W} ${H}" style="width:100%;display:block">${g}</svg><div style="font-size:10px;color:${C.text}88;margin-top:4px">Bubble = open interest · green/red = 24h move. Top-right: crowded longs paying up and trading rich to oracle.</div>`;
    vizWrap.querySelectorAll('[data-c]').forEach(n => n.addEventListener('click', () => selectCoin(n.dataset.c)));
  }

  // funding heatmap: top coins x 6h buckets over 7 days, one isolated request per coin
  let heatCache = null, heatBusy = false;
  async function renderHeat(force) {
    vizWrap.innerHTML = '';
    if (!markets.length) { vizWrap.textContent = lastErr ? '⚠ ' + lastErr : 'Loading markets…'; return; }
    if (heatCache && !force && Date.now() - heatCache.at < 5 * 60e3) { paintHeat(); return; }
    if (heatBusy) { vizWrap.textContent = 'Loading funding history…'; return; }
    heatBusy = true;
    vizWrap.textContent = 'Loading 7 days of funding history…';
    const coins = [...new Set([...pins, ...[...markets].sort((a, b) => b.oiUsd - a.oiUsd).map(r => r.coin)])].slice(0, 14);
    const start = Date.now() - 7 * 86400e3;
    const out = {}; let failed = 0, next = 0;
    async function worker() {
      while (next < coins.length) {
        const c = coins[next++];
        try {
          const r = await post({ type: 'fundingHistory', coin: c, startTime: start }, 120);
          if (r.status !== 200 || !Array.isArray(r.data)) throw new Error('HTTP ' + r.status);
          out[c] = r.data.map(f => ({ t: +f.time, v: +f.fundingRate })).filter(f => isFinite(f.t) && isFinite(f.v));
        } catch (e) { failed++; out[c] = null; }
      }
    }
    await Promise.all([worker(), worker(), worker(), worker()]);
    heatBusy = false;
    heatCache = { at: Date.now(), coins, out, failed, start };
    if (view === 'heat') paintHeat();
  }
  function paintHeat() {
    const { coins, out, failed, start } = heatCache;
    const got = coins.filter(c => out[c] && out[c].length);
    if (!got.length) { vizWrap.innerHTML = `<div style="color:${C.down};font-size:12px">⚠ No funding history came back${failed ? ' (' + failed + ' requests failed)' : ''}. <button id="hl-retry">Retry</button></div>`; vizWrap.querySelector('#hl-retry')?.addEventListener('click', () => renderHeat(true)); return; }
    const BK = 6 * 3600e3, nb = 28, lw = 44, cw = 10, rh = 16;
    const grid = {};
    let mxAbs = 0.0001;
    got.forEach(c => {
      const acc = Array.from({ length: nb }, () => [0, 0]);
      out[c].forEach(p => { const i = Math.floor((p.t - start) / BK); if (i >= 0 && i < nb) { acc[i][0] += p.v; acc[i][1]++; } });
      grid[c] = acc.map(a => a[1] ? a[0] / a[1] : null);
      grid[c].forEach(v => { if (v != null) mxAbs = Math.max(mxAbs, Math.abs(v)); });
    });
    let g = '';
    got.forEach((c, i) => {
      const avg = out[c].reduce((a, p) => a + p.v, 0) / out[c].length;
      g += `<text x="0" y="${i * rh + 11}" font-size="10" font-weight="${c === selCoin ? 700 : 500}" fill="${c === selCoin ? C.accent : C.text}" data-c="${esc(c)}" style="cursor:pointer">${esc(c)}</text>`;
      grid[c].forEach((v, j) => {
        g += `<rect x="${lw + j * cw}" y="${i * rh + 1}" width="${cw - 1}" height="${rh - 2}" rx="1.5" fill="${v == null ? C.grid : v >= 0 ? C.up : C.down}" fill-opacity="${v == null ? 0.2 : (0.15 + 0.85 * Math.min(1, Math.abs(v) / mxAbs)).toFixed(2)}"><title>${esc(c)} · ${new Date(start + j * BK).toLocaleString()} · ${v == null ? 'no data' : (v * 100).toFixed(4) + '% / h (' + annPct(v * 8).toFixed(1) + '% pa)'}</title></rect>`;
      });
      g += `<text x="${lw + nb * cw + 4}" y="${i * rh + 11}" font-size="9" fill="${avg >= 0 ? C.up : C.down}">${annPct(avg * 8).toFixed(0)}%</text>`;
    });
    vizWrap.innerHTML = `<svg viewBox="0 0 ${lw + nb * cw + 34} ${got.length * rh + 2}" style="width:100%;display:block">${g}</svg><div style="font-size:10px;color:${C.text}88;margin-top:4px">7 days in 6h buckets, oldest left. Green = longs pay shorts. Right column = average, annualised${failed ? ' · ' + failed + ' coin(s) failed to load' : ''}.</div>`;
    vizWrap.querySelectorAll('[data-c]').forEach(n => n.addEventListener('click', () => selectCoin(n.dataset.c)));
  }

  // right-hand detail: stat tiles, OI sparkline, funding carry calculator, book depth
  let depth = { coin: null, state: 'idle', bids: [], asks: [], msg: '' };
  async function loadDepth(coin) {
    depth = { coin, state: 'loading', bids: [], asks: [], msg: '' };
    renderSide();
    try {
      const r = await post({ type: 'l2Book', coin }, 3);
      if (depth.coin !== coin) return;
      if (r.status !== 200 || !r.data?.levels) throw new Error('HTTP ' + r.status);
      const [b, a] = r.data.levels;
      depth = { coin, state: 'ok', bids: safeArray(b).map(x => ({ px: +x.px, sz: +x.sz })), asks: safeArray(a).map(x => ({ px: +x.px, sz: +x.sz })), msg: '' };
    } catch (e) { if (depth.coin !== coin) return; depth = { coin, state: 'err', bids: [], asks: [], msg: e.message || 'failed' }; }
    renderSide();
  }
  function depthSvg() {
    const { bids, asks } = depth;
    if (!bids.length || !asks.length) return '<div style="font-size:11px;opacity:.7">Order book is empty.</div>';
    const cum = (arr) => { let t = 0; return arr.map(l => ({ px: l.px, c: (t += l.sz * l.px) })); };
    const B = cum(bids), A = cum(asks);
    const mid = (bids[0].px + asks[0].px) / 2;
    const spreadBps = (asks[0].px - bids[0].px) / mid * 1e4;
    const lo = B[B.length - 1].px, hi = A[A.length - 1].px;
    const my = Math.max(B[B.length - 1].c, A[A.length - 1].c, 1);
    const W = 300, H = 90;
    const X = p => (p - lo) / ((hi - lo) || 1) * W, Y = c => H - 12 - c / my * (H - 18);
    const path = (pts, col) => `<polyline fill="${col}22" stroke="${col}" stroke-width="1.5" points="${X(pts[0].px)},${H - 12} ${pts.map(p => X(p.px) + ',' + Y(p.c)).join(' ')} ${X(pts[pts.length - 1].px)},${H - 12}"/>`;
    const bd = B[B.length - 1].c, ad = A[A.length - 1].c;
    return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;display:block">${path(B, C.up)}${path(A, C.down)}<line x1="${X(mid)}" x2="${X(mid)}" y1="0" y2="${H - 12}" stroke="${C.text}66" stroke-dasharray="3 3"/><text x="${X(mid)}" y="${H - 1}" font-size="9" text-anchor="middle" fill="${C.text}99">${fmtPrice(mid)}</text></svg>
      <div style="font-size:10px;color:${C.text}99">spread ${spreadBps.toFixed(2)} bps · bids ${fmtOI(bd)} vs asks ${fmtOI(ad)} (${((bd - ad) / (bd + ad) * 100).toFixed(0)}% skew)</div>`;
  }
  function spark(vals, col) {
    if (vals.length < 2) return '<span style="opacity:.5">collecting…</span>';
    const mn = Math.min(...vals), mx = Math.max(...vals), r = mx - mn || 1;
    return `<svg viewBox="0 0 100 18" preserveAspectRatio="none" style="width:90px;height:18px;vertical-align:middle"><polyline fill="none" stroke="${col}" stroke-width="1.5" points="${vals.map((v, i) => (i / (vals.length - 1) * 100).toFixed(1) + ',' + (17 - (v - mn) / r * 16).toFixed(1)).join(' ')}"/></svg>`;
  }
  function renderSide() {
    if (!sideDiv || !selCoin) return;
    const r = markets.find(m => m.coin === selCoin);
    if (!r) { sideDiv.textContent = lastErr ? '⚠ ' + lastErr : 'Loading ' + selCoin + '…'; return; }
    const f = fmtFund(r.funding8h);
    const day = notional * r.funding8h * 3;
    const tile = (k, v, col) => `<div style="min-width:70px"><div style="font-size:9px;color:${C.text}88">${k}</div><div style="font-size:12px;font-weight:600;color:${col || C.text}">${v}</div></div>`;
    const oh = oiHist[selCoin] || [];
    const keepFocus = document.activeElement && document.activeElement.id === 'hl-notional';
    sideDiv.innerHTML = `<div style="display:flex;flex-wrap:wrap;gap:10px 14px;margin-bottom:6px">
      ${tile('Mark', fmtPrice(r.markPx))}${tile('24h', r.chgPct != null ? fmtPct(r.chgPct, 2) : '—', (r.chgPct ?? 0) >= 0 ? C.up : C.down)}${tile('24h volume', fmtOI(r.vol || NaN))}${tile('Open interest', fmtOI(r.oiUsd))}${tile('Funding', f.ann, r.funding8h >= 0 ? C.up : C.down)}${tile('Premium', r.prem != null ? fmtPct(r.prem, 3) : '—')}${tile('Max leverage', r.maxLev ? r.maxLev + 'x' : '—')}
      <div style="min-width:70px"><div style="font-size:9px;color:${C.text}88">OI this session</div>${spark(oh, C.accent)}</div></div>
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11px;margin-bottom:6px">
        <span>Carry on $</span><input id="hl-notional" type="number" min="1" value="${notional}" style="width:80px;background:${C.grid};border:1px solid ${C.grid};color:${C.text};border-radius:4px;padding:2px 5px;font-size:11px"/>
        <span>→ longs ${day >= 0 ? 'pay' : 'receive'} <b style="color:${day >= 0 ? C.down : C.up}">$${Math.abs(day).toFixed(2)}</b>/day · <b>$${Math.abs(day * 365).toFixed(0)}</b>/yr, shorts the opposite</span></div>
      ${depth.coin === selCoin && depth.state === 'ok' ? depthSvg() : depth.state === 'err' && depth.coin === selCoin ? `<div style="font-size:11px;color:${C.down}">⚠ Order book unavailable: ${esc(depth.msg)}</div>` : '<div style="font-size:11px;opacity:.7">Loading order book…</div>'}`;
    const inp = sideDiv.querySelector('#hl-notional');
    inp.addEventListener('change', () => { const v = +inp.value; if (v > 0) { notional = v; ctx.setState({ notional }); renderSide(); } });
    if (keepFocus) inp.focus();
  }

  let lastFetchOK = false;
  function tickStamp() {
    const age = lastOKAt ? Math.round((Date.now() - lastOKAt) / 1000) : null;
    const stale = age != null && age > 45;
    stampEl.textContent = (lastErr ? '⚠ ' + lastErr + (age != null ? ' · ' : '') : '') + (age == null ? '' : age < 3 ? 'Live' : 'Updated ' + age + 's ago');
    stampEl.style.color = lastErr || stale ? '#f59e0b' : C.text + '99';
  }
  const stampTimer = setInterval(tickStamp, 1000);

  // ── Refresh ─────────────────────────────────────────────────────────────

  async function refresh() {
    if (!lastFetchOK) showSkeleton();
    try {
      const rows = await fetchMarkets();
      // Save prevOI before update
      markets.forEach(r => { prevOI[r.coin] = r.oiUsd; });
      markets = rows;
      rows.forEach(r => { const h = (oiHist[r.coin] = oiHist[r.coin] || []); h.push(r.oiUsd); if (h.length > 60) h.shift(); });
      lastFetchOK = true; lastOKAt = Date.now(); lastErr = '';
      tickStamp();
      renderMovers();
      if (view === 'heat') { if (!heatCache) renderHeat(); } else renderView();
    } catch(e) {
      lastErr = e.message || 'Fetch failed';
      tickStamp();
      if (!lastFetchOK) {
        tbody.innerHTML = '';
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 7;
        td.innerHTML = `<span style="color:${C.down}">Error loading markets: ${e.message}</span>`;
        td.style.cssText = `padding:16px;text-align:center;`;
        tr.appendChild(td); tbody.appendChild(tr);
      }
    }
  }

  // ── Wire up events ───────────────────────────────────────────────────────
  searchBox.addEventListener('input', () => { searchQ = searchBox.value; renderTable(); });
  refreshBtn.addEventListener('click', refresh);

  // ── Init ─────────────────────────────────────────────────────────────────
  renderTabs();
  tableWrap.style.display = view === 'table' ? 'block' : 'none';
  vizWrap.style.display = view === 'table' ? 'none' : 'block';
  showSkeleton();
  await refresh();
  if (view !== 'table') renderView();

  if (selCoin) {
    leftPane.style.width = '340px';
    rightPane.style.display = 'flex';
    await loadCandles();
  }

  const interval = setInterval(refresh, 15000);
  ctx.onResume(refresh);
  ctx.onCleanup(() => {
    clearInterval(interval);
    clearInterval(stampTimer);
    destroyCharts();
  });
}
