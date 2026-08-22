
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  /* ── constants ─────────────────────────────────────────── */
  const INFO = 'https://api.hyperliquid.xyz/info';
  const INTERVALS = ['1m','5m','15m','30m','1h','4h','8h','12h','1d','1w'];
  const REFRESH_MS = 15_000;

  /* ── state ──────────────────────────────────────────────── */
  let markets     = [];
  let sortKey     = ctx.state.sortKey   || 'oi';
  let sortAsc     = ctx.state.sortAsc   ?? false;
  let selectedCoin = ctx.state.coin     || null;
  let interval    = ctx.state.interval  || '1h';
  let candles     = [];
  let fundingHistory = [];
  let chartLoading = false;
  let refreshTimer = null;
  let chart        = null;   // lightweight-charts instance
  let candleSeries = null;
  let fundPanel    = null;
  let wsUnsub      = null;

  /* ── root layout ─────────────────────────────────────────── */
  ctx.mount.style.cssText = `
    font-family: system-ui, sans-serif;
    background: ${colors.background};
    color: ${colors.text};
    display: flex; flex-direction: column;
    height: 100%; overflow: hidden;
    font-size: 12px;
  `;

  const topBar = document.createElement('div');
  topBar.style.cssText = `
    display:flex; align-items:center; gap:8px; padding:8px 10px;
    border-bottom: 1px solid ${colors.grid}; flex-shrink:0;
  `;

  const title = document.createElement('span');
  title.style.cssText = `font-weight:700; font-size:13px; letter-spacing:.03em;`;
  title.textContent = 'Hyperliquid Perpetuals';

  const refreshBtn = document.createElement('button');
  refreshBtn.textContent = '↻';
  refreshBtn.style.cssText = `
    margin-left:auto; background:transparent; border:1px solid ${colors.grid};
    color:${colors.text}; border-radius:4px; cursor:pointer; padding:2px 8px; font-size:13px;
  `;
  refreshBtn.onclick = () => fetchMarkets();

  const lastUpdate = document.createElement('span');
  lastUpdate.style.cssText = `color:${colors.grid}; font-size:10px;`;

  topBar.append(title, lastUpdate, refreshBtn);

  /* ── split pane ─────────────────────────────────────────── */
  const body = document.createElement('div');
  body.style.cssText = `display:flex; flex:1; overflow:hidden;`;

  /* left: table */
  const tableWrap = document.createElement('div');
  tableWrap.style.cssText = `
    width:420px; min-width:280px; flex-shrink:0;
    overflow-y:auto; border-right:1px solid ${colors.grid};
    display:flex; flex-direction:column;
  `;

  /* right: chart pane */
  const chartPane = document.createElement('div');
  chartPane.style.cssText = `flex:1; display:flex; flex-direction:column; overflow:hidden; min-width:0;`;

  const chartTopBar = document.createElement('div');
  chartTopBar.style.cssText = `
    display:flex; align-items:center; gap:6px; padding:6px 10px;
    border-bottom:1px solid ${colors.grid}; flex-shrink:0;
  `;

  const coinLabel = document.createElement('span');
  coinLabel.style.cssText = `font-weight:700; font-size:14px; min-width:60px;`;
  coinLabel.textContent = selectedCoin ? `${selectedCoin}-PERP` : '—';

  const intervalBtns = document.createElement('div');
  intervalBtns.style.cssText = `display:flex; gap:3px; flex-wrap:wrap;`;

  INTERVALS.forEach(iv => {
    const b = document.createElement('button');
    b.textContent = iv;
    b.dataset.iv = iv;
    b.style.cssText = `
      padding:2px 7px; font-size:11px; cursor:pointer; border-radius:3px;
      border:1px solid ${colors.grid};
      background:${iv === interval ? colors.accent : 'transparent'};
      color:${iv === interval ? '#fff' : colors.text};
      transition: background .15s;
    `;
    b.onclick = () => {
      if (iv === interval) return;
      interval = iv;
      ctx.setState({ interval });
      ctx.emit('timeframe', interval);
      renderIntervalBtns();
      if (selectedCoin) loadChart(selectedCoin);
    };
    intervalBtns.appendChild(b);
  });

  function renderIntervalBtns() {
    intervalBtns.querySelectorAll('button').forEach(b => {
      const active = b.dataset.iv === interval;
      b.style.background = active ? colors.accent : 'transparent';
      b.style.color       = active ? '#fff' : colors.text;
    });
  }

  const chartPlaceholder = document.createElement('div');
  chartPlaceholder.style.cssText = `
    flex:1; display:flex; align-items:center; justify-content:center;
    color:${colors.grid}; font-size:13px;
  `;
  chartPlaceholder.textContent = 'Click a coin to chart it';

  const chartContainer = document.createElement('div');
  chartContainer.style.cssText = `flex:1; display:flex; flex-direction:column; overflow:hidden;`;

  const candleDiv = document.createElement('div');
  candleDiv.style.cssText = `flex:3; min-height:0;`;

  const fundDiv = document.createElement('div');
  fundDiv.style.cssText = `flex:1; min-height:0; border-top:1px solid ${colors.grid};`;

  chartContainer.append(candleDiv, fundDiv);

  chartTopBar.append(coinLabel, intervalBtns);
  chartPane.append(chartTopBar, chartPlaceholder);

  body.append(tableWrap, chartPane);
  ctx.mount.append(topBar, body);

  /* ── table header ────────────────────────────────────────── */
  const COLS = [
    { key:'coin',    label:'Coin',     align:'left'  },
    { key:'mark',    label:'Mark',     align:'right' },
    { key:'change',  label:'24h%',     align:'right' },
    { key:'funding', label:'Fund(8h)', align:'right' },
    { key:'oi',      label:'OI (M)',   align:'right' },
    { key:'premium', label:'Prem%',    align:'right' },
  ];

  const table = document.createElement('table');
  table.style.cssText = `width:100%; border-collapse:collapse;`;

  const thead = document.createElement('thead');
  thead.style.cssText = `position:sticky; top:0; z-index:2; background:${colors.background};`;

  const headerRow = document.createElement('tr');
  COLS.forEach(col => {
    const th = document.createElement('th');
    th.textContent = (col.key === sortKey ? (sortAsc ? '▲ ' : '▼ ') : '') + col.label;
    th.style.cssText = `
      padding:6px 8px; text-align:${col.align}; cursor:pointer;
      color:${colors.grid}; font-weight:600; font-size:11px;
      border-bottom:1px solid ${colors.grid}; white-space:nowrap;
      user-select:none;
    `;
    th.onclick = () => {
      if (sortKey === col.key) sortAsc = !sortAsc;
      else { sortKey = col.key; sortAsc = col.key === 'coin'; }
      ctx.setState({ sortKey, sortAsc });
      renderTable();
      updateHeaderRow();
    };
    th.dataset.key = col.key;
    headerRow.appendChild(th);
  });
  thead.appendChild(headerRow);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  table.appendChild(tbody);
  tableWrap.appendChild(table);

  function updateHeaderRow() {
    headerRow.querySelectorAll('th').forEach(th => {
      const col = COLS.find(c => c.key === th.dataset.key);
      th.textContent = (th.dataset.key === sortKey ? (sortAsc ? '▲ ' : '▼ ') : '') + col.label;
    });
  }

  /* ── fetch markets ──────────────────────────────────────── */
  async function fetchMarkets() {
    try {
      const [metaRes, assetCtxRes] = await Promise.all([
        ctx.data.http({ url: INFO, method: 'POST', body: { type: 'meta' }, cacheSeconds: 30 }),
        ctx.data.http({ url: INFO, method: 'POST', body: { type: 'metaAndAssetCtxs' }, cacheSeconds: 10 }),
      ]);

      if (metaRes.status !== 200 || assetCtxRes.status !== 200) {
        showError('API error: ' + (metaRes.status || assetCtxRes.status)); return;
      }

      // metaAndAssetCtxs returns [meta, assetCtxs]
      const [meta2, assetCtxs] = assetCtxRes.data;
      const universeCoins = meta2.universe.map(u => u.name);

      markets = universeCoins.map((coin, i) => {
        const ctx2 = assetCtxs[i] || {};
        const mark    = parseFloat(ctx2.markPx    || 0);
        const oracle  = parseFloat(ctx2.oraclePx  || 0);
        const funding = parseFloat(ctx2.funding   || 0);
        const oi      = parseFloat(ctx2.openInterest || 0) * mark; // in USD
        const prevDay = parseFloat(ctx2.prevDayPx || mark || 1);
        const change  = prevDay ? (mark - prevDay) / prevDay * 100 : 0;
        const premium = oracle  ? (mark - oracle)  / oracle   * 100 : 0;
        return { coin, mark, funding, oi, change, premium, oracle };
      }).filter(m => m.mark > 0);

      lastUpdate.textContent = '  ' + new Date().toLocaleTimeString();
      renderTable();
    } catch(e) {
      showError(e.message);
    }
  }

  function showError(msg) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:20px;color:${colors.down}">${msg}</td></tr>`;
  }

  function renderTable() {
    const sorted = [...markets].sort((a, b) => {
      let va = a[sortKey], vb = b[sortKey];
      if (sortKey === 'coin') { va = va.toLowerCase(); vb = vb.toLowerCase(); }
      if (va < vb) return sortAsc ? -1 : 1;
      if (va > vb) return sortAsc ?  1 : -1;
      return 0;
    });

    tbody.innerHTML = '';
    sorted.forEach(m => {
      const tr = document.createElement('tr');
      const isSelected = m.coin === selectedCoin;
      tr.style.cssText = `
        cursor:pointer;
        background:${isSelected ? (dark ? 'rgba(255,255,255,.07)' : 'rgba(0,0,0,.06)') : 'transparent'};
        transition: background .1s;
      `;
      tr.onmouseenter = () => { if (!isSelected) tr.style.background = dark ? 'rgba(255,255,255,.04)' : 'rgba(0,0,0,.03)'; };
      tr.onmouseleave = () => { if (!isSelected) tr.style.background = 'transparent'; };
      tr.onclick = () => selectCoin(m.coin);

      const fmtPrice = v => v >= 1000 ? v.toLocaleString('en', { maximumFractionDigits: 1 })
                          : v >= 1    ? v.toFixed(3)
                          : v.toFixed(5);
      const fmtOI    = v => (v / 1e6).toFixed(1);
      const fmtPct   = v => (v >= 0 ? '+' : '') + v.toFixed(4) + '%';
      const fmtChg   = v => (v >= 0 ? '+' : '') + v.toFixed(2) + '%';

      const cells = [
        { val: m.coin,    style: `font-weight:600; color:${colors.text};` },
        { val: fmtPrice(m.mark),    align:'right' },
        { val: fmtChg(m.change),    align:'right', color: m.change >= 0 ? colors.up : colors.down },
        { val: fmtPct(m.funding * 100), align:'right', color: m.funding >= 0 ? colors.up : colors.down },
        { val: fmtOI(m.oi),         align:'right' },
        { val: fmtPct(m.premium),   align:'right', color: Math.abs(m.premium) > 0.1 ? (m.premium > 0 ? colors.up : colors.down) : colors.text },
      ];

      cells.forEach(c => {
        const td = document.createElement('td');
        td.textContent = c.val;
        td.style.cssText = `
          padding:5px 8px; text-align:${c.align || 'left'};
          color:${c.color || colors.text}; ${c.style || ''}
          border-bottom:1px solid ${colors.grid}22; white-space:nowrap;
        `;
        tr.appendChild(td);
      });

      tbody.appendChild(tr);
    });
  }

  /* ── chart ──────────────────────────────────────────────── */
  async function selectCoin(coin) {
    selectedCoin = coin;
    ctx.setState({ coin });
    ctx.emit('symbol', coin);
    coinLabel.textContent = `${coin}-PERP`;

    // highlight row
    renderTable();

    // swap placeholder → chart panels
    if (chartPane.contains(chartPlaceholder)) {
      chartPane.removeChild(chartPlaceholder);
      chartPane.appendChild(chartContainer);
    }

    await loadChart(coin);
  }

  async function loadChart(coin) {
    if (chartLoading) return;
    chartLoading = true;

    // clean old chart
    if (chart) { chart.remove(); chart = null; candleSeries = null; fundPanel = null; }
    if (wsUnsub) { wsUnsub(); wsUnsub = null; }

    candleDiv.innerHTML = `<div style="height:100%;display:flex;align-items:center;justify-content:center;color:${colors.grid}">Loading…</div>`;
    fundDiv.innerHTML   = '';

    try {
      const { createChart } = await import('https://esm.sh/lightweight-charts@4');

      // fetch candles
      const now   = Date.now();
      const msMap = { '1m':60e3,'3m':180e3,'5m':300e3,'15m':900e3,'30m':1800e3,
                      '1h':3600e3,'2h':7200e3,'4h':14400e3,'8h':28800e3,'12h':43200e3,
                      '1d':86400e3,'1w':604800e3 };
      const barMs = msMap[interval] || 3600e3;
      const startTime = now - barMs * 300;

      const res = await ctx.data.http({
        url: INFO, method: 'POST',
        body: { type: 'candleSnapshot', req: { coin, interval, startTime, endTime: now } },
        cacheSeconds: 10,
      });

      if (res.status !== 200) throw new Error('Candle fetch failed: ' + res.status);
      const raw = res.data || [];

      const cdata = raw.map(c => ({
        time:  Math.floor(c.t / 1000),
        open:  parseFloat(c.o),
        high:  parseFloat(c.h),
        low:   parseFloat(c.l),
        close: parseFloat(c.c),
        volume: parseFloat(c.v),
      })).filter(c => c.open > 0);

      candleDiv.innerHTML = '';

      // build chart (candles)
      chart = createChart(candleDiv, {
        layout:      { background: { color: colors.background }, textColor: colors.text },
        grid:        { vertLines: { color: colors.grid + '33' }, horzLines: { color: colors.grid + '33' } },
        crosshair:   { mode: 1 },
        rightPriceScale: { borderColor: colors.grid },
        timeScale:   { borderColor: colors.grid, timeVisible: true, secondsVisible: false },
        width:  candleDiv.clientWidth,
        height: candleDiv.clientHeight,
        handleScroll: true, handleScale: true,
      });

      candleSeries = chart.addCandlestickSeries({
        upColor: colors.up, downColor: colors.down,
        borderUpColor: colors.up, borderDownColor: colors.down,
        wickUpColor: colors.up, wickDownColor: colors.down,
      });
      candleSeries.setData(cdata);

      // volume series
      const volSeries = chart.addHistogramSeries({
        priceFormat: { type: 'volume' },
        priceScaleId: 'vol',
        color: colors.accent + '55',
        lastValueVisible: false,
        priceLineVisible: false,
      });
      chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.85, bottom: 0 } });
      volSeries.setData(cdata.map(c => ({
        time: c.time, value: c.volume,
        color: c.close >= c.open ? colors.up + '55' : colors.down + '55',
      })));

      // ── funding rate strip ──────────────────────────────────
      const fundChart = createChart(fundDiv, {
        layout:      { background: { color: colors.background }, textColor: colors.text },
        grid:        { vertLines: { color: colors.grid + '22' }, horzLines: { color: colors.grid + '22' } },
        rightPriceScale: { borderColor: colors.grid },
        timeScale:   { borderColor: colors.grid, timeVisible: true, secondsVisible: false, visible: false },
        width:  fundDiv.clientWidth,
        height: fundDiv.clientHeight,
        handleScroll: true, handleScale: true,
        crosshair: { mode: 1 },
      });

      fundPanel = fundChart;

      // fetch funding history via candleSnapshot of a funding-rate proxy
      // Hyperliquid funding is emitted every 8h; we approximate from mark-oracle spread
      // but for a proper strip we fetch 8h candles as a fallback dataset
      const fundRes = await ctx.data.http({
        url: INFO, method: 'POST',
        body: { type: 'fundingHistory', req: { coin, startTime, endTime: now } },
        cacheSeconds: 30,
      });

      let fundData = [];
      if (fundRes.status === 200 && Array.isArray(fundRes.data)) {
        fundData = fundRes.data.map(f => ({
          time:  Math.floor(f.time / 1000),
          value: parseFloat(f.fundingRate) * 100,
        }));
      }

      // fallback: use current funding rate repeated at candle times
      if (fundData.length === 0) {
        const mkt = markets.find(m => m.coin === coin);
        const fr  = mkt ? mkt.funding * 100 : 0;
        fundData   = cdata.map(c => ({ time: c.time, value: fr }));
      }

      // de-dup times (keep last)
      const seenTimes = new Map();
      fundData.forEach(f => seenTimes.set(f.time, f));
      fundData = [...seenTimes.values()].sort((a,b) => a.time - b.time);

      const fundSeries = fundChart.addHistogramSeries({
        priceFormat: { type: 'percent', precision: 4 },
        color: colors.accent,
        lastValueVisible: true,
        priceLineVisible: false,
        title: 'Funding %',
      });
      fundSeries.setData(fundData.map(f => ({
        time:  f.time,
        value: f.value,
        color: f.value >= 0 ? colors.up + 'cc' : colors.down + 'cc',
      })));

      // add a zero baseline
      fundSeries.createPriceLine({ price: 0, color: colors.grid, lineWidth: 1, lineStyle: 2, axisLabelVisible: false });

      // label
      const fundLabel = document.createElement('div');
      fundLabel.style.cssText = `
        position:absolute; top:4px; left:8px;
        font-size:10px; color:${colors.grid}; pointer-events:none;
      `;
      fundLabel.textContent = 'Funding Rate (8h %)';
      fundDiv.style.position = 'relative';
      fundDiv.appendChild(fundLabel);

      // sync crosshair time between charts
      chart.timeScale().subscribeVisibleLogicalRangeChange(range => {
        if (range) fundChart.timeScale().setVisibleLogicalRange(range);
      });
      fundChart.timeScale().subscribeVisibleLogicalRangeChange(range => {
        if (range) chart.timeScale().setVisibleLogicalRange(range);
      });

      // resize observer
      const ro = new ResizeObserver(() => {
        chart.applyOptions({ width: candleDiv.clientWidth, height: candleDiv.clientHeight });
        fundChart.applyOptions({ width: fundDiv.clientWidth, height: fundDiv.clientHeight });
      });
      ro.observe(candleDiv);
      ro.observe(fundDiv);
      ctx.onCleanup(() => ro.disconnect());

      // live WS candle subscription
      wsUnsub = ctx.data.subscribe({ symbol: coin, interval, provider: 'hyperliquid' }, liveCandle => {
        if (!candleSeries) return;
        const c = {
          time:  liveCandle.time,
          open:  liveCandle.open,
          high:  liveCandle.high,
          low:   liveCandle.low,
          close: liveCandle.close,
        };
        candleSeries.update(c);
      });

      chart.timeScale().fitContent();

    } catch(e) {
      candleDiv.innerHTML = `<div style="height:100%;display:flex;align-items:center;justify-content:center;color:${colors.down};padding:20px">${e.message}</div>`;
    } finally {
      chartLoading = false;
    }
  }

  /* ── listen for wired symbol changes ─────────────────────── */
  const offSymbol = ctx.on('symbol', s => {
    if (s && s !== selectedCoin) selectCoin(s);
  });
  ctx.onCleanup(offSymbol);

  /* ── init ─────────────────────────────────────────────────── */
  // show loading skeleton
  tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:20px;color:${colors.grid}">Loading markets…</td></tr>`;

  await fetchMarkets();

  // auto-open last coin
  if (selectedCoin) selectCoin(selectedCoin);

  refreshTimer = setInterval(fetchMarkets, REFRESH_MS);
  ctx.onCleanup(() => {
    clearInterval(refreshTimer);
    if (wsUnsub) wsUnsub();
    if (chart) chart.remove();
    if (fundPanel) fundPanel.remove();
  });

  // theme changes
  ctx.onThemeChange(t => {
    ctx.mount.style.background = t.colors.background;
    ctx.mount.style.color      = t.colors.text;
    if (chart) chart.applyOptions({ layout: { background: { color: t.colors.background }, textColor: t.colors.text } });
    if (fundPanel) fundPanel.applyOptions({ layout: { background: { color: t.colors.background }, textColor: t.colors.text } });
  });

  ctx.onResume(() => { fetchMarkets(); });
}
