
export async function render(ctx) {
  const C = ctx.theme.colors;

  // ── Persistent state ────────────────────────────────────────────────────
  let pins       = ctx.state.pins       || [];
  let selCoin    = ctx.state.selCoin    || null;
  let selInterval= ctx.state.selInterval|| '1h';
  let sortCol    = ctx.state.sortCol    || 'oi';
  let sortDir    = ctx.state.sortDir    || -1;
  let searchQ    = '';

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

  // ── Movers strip ────────────────────────────────────────────────────────
  const moversEl = document.createElement('div');
  moversEl.style.cssText = `flex-shrink:0;padding:4px 8px;border-bottom:1px solid ${C.grid};display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;`;
  leftPane.appendChild(moversEl);

  // ── Table ───────────────────────────────────────────────────────────────
  const tableWrap = document.createElement('div');
  tableWrap.style.cssText = `flex:1;overflow-y:auto;`;
  leftPane.appendChild(tableWrap);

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

    rightPane.appendChild(candleDiv);
    rightPane.appendChild(fundDiv);
  }

  function destroyCharts() {
    if (unsub) { try { unsub(); } catch(e){} unsub = null; }
    if (lcChart) { try { lcChart.remove(); } catch(e){} lcChart = null; lcSeries = null; lcVolSeries = null; }
    if (lcFundChart) { try { lcFundChart.remove(); } catch(e){} lcFundChart = null; lcFundSeries = null; }
  }

  async function loadCandles() {
    if (!selCoin) return;
    destroyCharts();
    buildChartPane();
    document.getElementById('chartCoinLabel') && (document.getElementById('chartCoinLabel').textContent = selCoin);

    const { createChart } = await import('https://esm.sh/lightweight-charts@4');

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
      candles = safeArray(r.data);
    } catch(e) {}

    const cData = candles.map(c => ({ time: Math.floor((+c.t||0)/1000), open: +c.o||0, high: +c.h||0, low: +c.l||0, close: +c.c||0 })).filter(c=>c.time>0);
    const vData = candles.map(c => ({ time: Math.floor((+c.t||0)/1000), value: +c.v||0, color: (+c.c||0)>=(+c.o||0)?C.up+'55':C.down+'55' })).filter(c=>c.time>0);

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
      }
    } catch(e) {}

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

      return { coin, markPx: displayPx, oraclePx, funding8h, oiUsd, oiCoins, chgPct, prem };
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
      td.textContent = 'No markets found';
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
        selCoin = r.coin;
        ctx.setState({ selCoin });
        leftPane.style.width = '340px';
        rightPane.style.display = 'flex';
        renderTable();
        loadCandles();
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
          selCoin = r.coin;
          ctx.setState({ selCoin });
          leftPane.style.width = '340px';
          rightPane.style.display = 'flex';
          renderTable();
          loadCandles();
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

  // ── Refresh ─────────────────────────────────────────────────────────────
  let lastFetchOK = false;

  async function refresh() {
    if (!lastFetchOK) showSkeleton();
    try {
      const rows = await fetchMarkets();
      // Save prevOI before update
      markets.forEach(r => { prevOI[r.coin] = r.oiUsd; });
      markets = rows;
      lastFetchOK = true;
      stampEl.textContent = 'Updated ' + new Date().toLocaleTimeString();
      renderMovers();
      renderTable();
    } catch(e) {
      stampEl.textContent = '⚠ ' + (e.message || 'Fetch failed');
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
  showSkeleton();
  await refresh();

  if (selCoin) {
    leftPane.style.width = '340px';
    rightPane.style.display = 'flex';
    await loadCandles();
  }

  const interval = setInterval(refresh, 15000);
  ctx.onResume(refresh);
  ctx.onCleanup(() => {
    clearInterval(interval);
    destroyCharts();
  });
}
