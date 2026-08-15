
import { createChart } from 'https://esm.sh/lightweight-charts@4';

const API = 'https://api.hyperliquid.xyz/info';

const INTERVALS = ['1m','3m','5m','15m','30m','1h','2h','4h','8h','12h','1d','1w'];
const FMT_PRICE = v => v >= 1000 ? v.toLocaleString('en-US', { maximumFractionDigits: 2 })
  : v >= 1 ? v.toFixed(4) : v.toPrecision(5);
const FMT_PCT = v => (v >= 0 ? '+' : '') + (v * 100).toFixed(4) + '%';
const FMT_OI = v => {
  if (v >= 1e9) return (v / 1e9).toFixed(2) + 'B';
  if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M';
  if (v >= 1e3) return (v / 1e3).toFixed(1) + 'K';
  return v.toFixed(0);
};

async function postInfo(ctx, body) {
  const res = await ctx.data.http({
    url: API,
    method: 'POST',
    body,
    headers: { 'Content-Type': 'application/json' },
    cacheSeconds: 0,
  });
  if (res.status !== 200) throw new Error(`API error ${res.status}`);
  return res.data;
}

export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  /* ── STYLES ─────────────────────────────────────────────── */
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    #hl-root {
      display: flex; flex-direction: column; height: 100%;
      background: ${colors.background}; color: ${colors.text};
      font-family: system-ui, sans-serif; font-size: 13px; overflow: hidden;
    }
    #movers-strip {
      display: flex; gap: 8px; padding: 6px 8px;
      border-bottom: 1px solid ${colors.grid}; flex-shrink: 0; overflow: hidden;
    }
    .mover-panel {
      flex: 1; min-width: 0;
      background: ${dark ? 'rgba(255,255,255,.04)' : 'rgba(0,0,0,.03)'};
      border-radius: 6px; padding: 5px 8px;
    }
    .mover-title {
      font-size: 10px; font-weight: 700; letter-spacing: .04em;
      text-transform: uppercase; opacity: .5; margin-bottom: 4px;
    }
    .mover-row {
      display: flex; justify-content: space-between; align-items: center;
      padding: 2px 0; gap: 6px;
    }
    .mover-coin { font-weight: 600; font-size: 11px; }
    .mover-val { font-size: 11px; font-variant-numeric: tabular-nums; }
    .up { color: ${colors.up}; } .dn { color: ${colors.down}; }
    #main-area { display: flex; flex: 1; min-height: 0; }
    #table-pane { width: 420px; flex-shrink: 0; display: flex; flex-direction: column; border-right: 1px solid ${colors.grid}; }
    #table-header { display: flex; align-items: center; padding: 6px 8px; gap: 8px; border-bottom: 1px solid ${colors.grid}; flex-shrink: 0; }
    #table-header span { font-weight: 700; font-size: 13px; }
    #refresh-btn {
      margin-left: auto; background: none; border: 1px solid ${colors.grid};
      color: ${colors.text}; border-radius: 4px; padding: 2px 8px; cursor: pointer; font-size: 12px;
    }
    #refresh-btn:hover { background: ${colors.accent}22; }
    #last-update { font-size: 11px; opacity: .5; }
    #table-wrap { flex: 1; overflow-y: auto; }
    table { width: 100%; border-collapse: collapse; }
    thead th {
      position: sticky; top: 0; background: ${colors.background}; z-index: 1;
      padding: 5px 8px; text-align: right; font-size: 11px; font-weight: 600;
      opacity: .6; cursor: pointer; user-select: none; white-space: nowrap;
      border-bottom: 1px solid ${colors.grid};
    }
    thead th:first-child { text-align: left; }
    thead th:hover { opacity: 1; }
    thead th.sorted { opacity: 1; color: ${colors.accent}; }
    tbody tr { cursor: pointer; border-bottom: 1px solid ${colors.grid}22; }
    tbody tr:hover { background: ${colors.accent}11; }
    tbody tr.active { background: ${colors.accent}22; }
    td { padding: 5px 8px; text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
    td:first-child { text-align: left; font-weight: 700; }
    #chart-pane { flex: 1; min-width: 0; display: flex; flex-direction: column; }
    #chart-toolbar {
      display: flex; align-items: center; gap: 6px; padding: 5px 10px;
      border-bottom: 1px solid ${colors.grid}; flex-shrink: 0; flex-wrap: wrap;
    }
    #chart-coin-label { font-weight: 700; font-size: 14px; }
    #chart-toolbar .sep { opacity: .25; }
    .iv-btn {
      background: none; border: 1px solid ${colors.grid}; border-radius: 4px;
      padding: 2px 7px; font-size: 11px; cursor: pointer; color: ${colors.text};
    }
    .iv-btn:hover { border-color: ${colors.accent}; }
    .iv-btn.active { background: ${colors.accent}; border-color: ${colors.accent}; color: #fff; font-weight: 700; }
    #chart-area { flex: 1; min-height: 0; display: flex; flex-direction: column; }
    #candle-chart { flex: 3; min-height: 0; }
    #funding-chart { flex: 1; min-height: 0; border-top: 1px solid ${colors.grid}; }
    #no-coin {
      flex: 1; display: flex; align-items: center; justify-content: center;
      opacity: .4; font-size: 15px;
    }
  `;
  document.head.appendChild(style);

  /* ── ROOT ────────────────────────────────────────────────── */
  const root = document.createElement('div');
  root.id = 'hl-root';
  ctx.mount.appendChild(root);

  /* MOVERS STRIP */
  const moversStrip = document.createElement('div');
  moversStrip.id = 'movers-strip';
  root.appendChild(moversStrip);

  function buildMovers(coins) {
    const byFunding = [...coins].sort((a, b) => b.fundingRate - a.fundingRate);
    const topFund = byFunding.slice(0, 3);
    const btmFund = byFunding.slice(-3).reverse();

    const byOiChange = [...coins].sort((a, b) =>
      (Math.abs(b.change24h) * b.openInterest) - (Math.abs(a.change24h) * a.openInterest)
    ).slice(0, 5);

    const byPrice = [...coins].sort((a, b) => b.change24h - a.change24h);
    const topPrice = byPrice.slice(0, 3);
    const btmPrice = byPrice.slice(-3).reverse();

    moversStrip.innerHTML = '';

    function panel(title, rows) {
      const div = document.createElement('div');
      div.className = 'mover-panel';
      div.innerHTML = `<div class="mover-title">${title}</div>`;
      rows.forEach(r => {
        const row = document.createElement('div');
        row.className = 'mover-row';
        row.innerHTML = `<span class="mover-coin" style="cursor:pointer">${r.coin}</span><span class="mover-val ${r.valClass}">${r.val}</span>`;
        row.querySelector('.mover-coin').addEventListener('click', () => selectCoin(r.coin));
        div.appendChild(row);
      });
      return div;
    }

    const fundRows = [
      ...topFund.map(c => ({ coin: c.coin, val: FMT_PCT(c.fundingRate), valClass: c.fundingRate >= 0 ? 'up' : 'dn' })),
      ...btmFund.filter(c => !topFund.find(t => t.coin === c.coin))
        .map(c => ({ coin: c.coin, val: FMT_PCT(c.fundingRate), valClass: c.fundingRate >= 0 ? 'up' : 'dn' })),
    ].slice(0, 5);

    const oiRows = byOiChange.map(c => ({
      coin: c.coin,
      val: '$' + FMT_OI(c.openInterest),
      valClass: c.change24h >= 0 ? 'up' : 'dn',
    }));

    const priceRows = [
      ...topPrice.map(c => ({ coin: c.coin, val: FMT_PCT(c.change24h), valClass: 'up' })),
      ...btmPrice.filter(c => !topPrice.find(t => t.coin === c.coin))
        .map(c => ({ coin: c.coin, val: FMT_PCT(c.change24h), valClass: 'dn' })),
    ].slice(0, 5);

    moversStrip.appendChild(panel('🔥 Funding Movers', fundRows));
    moversStrip.appendChild(panel('📊 OI × Momentum', oiRows));
    moversStrip.appendChild(panel('📈 Price Movers 24h', priceRows));
  }

  /* MAIN AREA */
  const mainArea = document.createElement('div');
  mainArea.id = 'main-area';
  root.appendChild(mainArea);

  /* TABLE PANE */
  const tablePane = document.createElement('div');
  tablePane.id = 'table-pane';
  mainArea.appendChild(tablePane);

  const tableHeader = document.createElement('div');
  tableHeader.id = 'table-header';
  tableHeader.innerHTML = `<span>Perps</span><span id="last-update"></span><button id="refresh-btn">↻</button>`;
  tablePane.appendChild(tableHeader);

  const tableWrap = document.createElement('div');
  tableWrap.id = 'table-wrap';
  tablePane.appendChild(tableWrap);

  const table = document.createElement('table');
  tableWrap.appendChild(table);

  const thead = document.createElement('thead');
  const COLS = [
    { key: 'coin',         label: 'Coin',     dir: 1  },
    { key: 'markPrice',    label: 'Mark',     dir: -1 },
    { key: 'change24h',    label: '24h %',    dir: -1 },
    { key: 'fundingRate',  label: 'Fund 8h',  dir: -1 },
    { key: 'openInterest', label: 'OI (USD)', dir: -1 },
    { key: 'premium',      label: 'Premium',  dir: -1 },
  ];
  let sortKey = 'openInterest', sortDir = -1;
  thead.innerHTML = `<tr>${COLS.map(c =>
    `<th data-key="${c.key}" class="${c.key === sortKey ? 'sorted' : ''}">${c.label}${c.key === sortKey ? ' ↓' : ''}</th>`
  ).join('')}</tr>`;
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  table.appendChild(tbody);

  thead.querySelectorAll('th').forEach(th => {
    th.addEventListener('click', () => {
      const k = th.dataset.key;
      if (k === sortKey) sortDir *= -1;
      else { sortKey = k; sortDir = COLS.find(c => c.key === k).dir; }
      renderTable();
    });
  });

  /* CHART PANE */
  const chartPane = document.createElement('div');
  chartPane.id = 'chart-pane';
  mainArea.appendChild(chartPane);

  const toolbar = document.createElement('div');
  toolbar.id = 'chart-toolbar';
  toolbar.innerHTML = `<span id="chart-coin-label">—</span><span class="sep">|</span>${INTERVALS.map(iv =>
    `<button class="iv-btn${iv === '1h' ? ' active' : ''}" data-iv="${iv}">${iv}</button>`
  ).join('')}`;
  chartPane.appendChild(toolbar);

  const chartArea = document.createElement('div');
  chartArea.id = 'chart-area';
  chartPane.appendChild(chartArea);

  const noCoin = document.createElement('div');
  noCoin.id = 'no-coin';
  noCoin.textContent = '← Select a coin to chart';
  chartArea.appendChild(noCoin);

  /* ── STATE ───────────────────────────────────────────────── */
  let allCoins = [];
  let activeCoin = ctx.state.coin || null;
  let activeIv   = ctx.state.iv   || '1h';
  let candleChart = null, fundingChart = null;
  let candleSeries = null, volSeries = null, fundingSeries = null;
  let unsubscribeCandle = null;
  let chartRo = null;

  function syncIvBtns() {
    toolbar.querySelectorAll('.iv-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.iv === activeIv);
    });
  }
  syncIvBtns();

  toolbar.querySelectorAll('.iv-btn').forEach(b => {
    b.addEventListener('click', () => {
      activeIv = b.dataset.iv;
      ctx.setState({ coin: activeCoin, iv: activeIv });
      syncIvBtns();
      if (activeCoin) loadChart(activeCoin, activeIv);
    });
  });

  /* ── FETCH MARKET DATA ───────────────────────────────────── */
  async function fetchMeta() {
    const data = await postInfo(ctx, { type: 'metaAndAssetCtxs' });
    // returns [meta, assetCtxs]
    const coins = data[0].universe;
    const assetCtxs = data[1];
    return coins.map((coin, i) => {
      const ac = assetCtxs[i] || {};
      const markPx   = parseFloat(ac.markPx   || 0);
      const oraclePx = parseFloat(ac.oraclePx || 0);
      const prevDayPx = parseFloat(ac.prevDayPx || markPx);
      const funding   = parseFloat(ac.funding   || 0);
      const openInterestCoin = parseFloat(ac.openInterest || 0);
      const openInterest = openInterestCoin * markPx;
      const change24h = prevDayPx ? (markPx - prevDayPx) / prevDayPx : 0;
      const premium   = oraclePx  ? (markPx - oraclePx) / oraclePx : 0;
      return { coin: coin.name, markPrice: markPx, oraclePrice: oraclePx, change24h, fundingRate: funding, openInterest, premium };
    }).filter(c => c.markPrice > 0);
  }

  /* ── RENDER TABLE ────────────────────────────────────────── */
  function renderTable() {
    const sorted = [...allCoins].sort((a, b) => {
      const av = a[sortKey], bv = b[sortKey];
      if (typeof av === 'string') return sortDir * av.localeCompare(bv);
      return sortDir * (bv - av);
    });
    thead.querySelectorAll('th').forEach(th => {
      const k = th.dataset.key;
      th.className = k === sortKey ? 'sorted' : '';
      const col = COLS.find(c => c.key === k);
      th.textContent = col.label + (k === sortKey ? (sortDir === -1 ? ' ↓' : ' ↑') : '');
    });
    tbody.innerHTML = '';
    sorted.forEach(row => {
      const tr = document.createElement('tr');
      if (row.coin === activeCoin) tr.classList.add('active');
      tr.innerHTML = [
        `<td>${row.coin}</td>`,
        `<td>$${FMT_PRICE(row.markPrice)}</td>`,
        `<td class="${row.change24h >= 0 ? 'up' : 'dn'}">${FMT_PCT(row.change24h)}</td>`,
        `<td class="${row.fundingRate >= 0 ? 'up' : 'dn'}">${FMT_PCT(row.fundingRate)}</td>`,
        `<td>$${FMT_OI(row.openInterest)}</td>`,
        `<td class="${row.premium >= 0 ? 'up' : 'dn'}">${FMT_PCT(row.premium)}</td>`,
      ].join('');
      tr.addEventListener('click', () => selectCoin(row.coin));
      tbody.appendChild(tr);
    });
    const lu = document.getElementById('last-update');
    if (lu) lu.textContent = 'Updated ' + new Date().toLocaleTimeString();
  }

  /* ── SELECT COIN ─────────────────────────────────────────── */
  async function selectCoin(coin) {
    activeCoin = coin;
    ctx.setState({ coin, iv: activeIv });
    ctx.emit('symbol', coin);
    renderTable();
    await loadChart(coin, activeIv);
  }

  /* ── CHARTS ──────────────────────────────────────────────── */
  async function loadChart(coin, interval) {
    document.getElementById('chart-coin-label').textContent = coin + ' — ' + interval;
    noCoin.style.display = 'none';

    if (unsubscribeCandle) { unsubscribeCandle(); unsubscribeCandle = null; }
    if (candleChart) { candleChart.remove(); candleChart = null; }
    if (fundingChart) { fundingChart.remove(); fundingChart = null; }
    if (chartRo) { chartRo.disconnect(); chartRo = null; }

    const old1 = document.getElementById('candle-chart');
    const old2 = document.getElementById('funding-chart');
    if (old1) old1.remove();
    if (old2) old2.remove();

    const candleDiv = document.createElement('div');
    candleDiv.id = 'candle-chart';
    chartArea.appendChild(candleDiv);

    const fundingDiv = document.createElement('div');
    fundingDiv.id = 'funding-chart';
    chartArea.appendChild(fundingDiv);

    const areaH = chartArea.clientHeight || 500;
    const areaW = chartArea.clientWidth  || 800;
    const ch = Math.floor(areaH * 0.72);
    const fh = Math.floor(areaH * 0.28);
    candleDiv.style.height  = ch + 'px';
    fundingDiv.style.height = fh + 'px';

    const baseOpts = (height) => ({
      width: areaW, height,
      layout: { background: { color: colors.background }, textColor: colors.text },
      grid: { vertLines: { color: colors.grid + '44' }, horzLines: { color: colors.grid + '44' } },
      timeScale: { timeVisible: true, secondsVisible: false, borderColor: colors.grid },
      rightPriceScale: { borderColor: colors.grid },
      crosshair: { mode: 1 },
    });

    candleChart  = createChart(candleDiv,  baseOpts(ch));
    fundingChart = createChart(fundingDiv, baseOpts(fh));

    candleSeries = candleChart.addCandlestickSeries({
      upColor: colors.up, downColor: colors.down,
      borderUpColor: colors.up, borderDownColor: colors.down,
      wickUpColor: colors.up, wickDownColor: colors.down,
    });
    volSeries = candleChart.addHistogramSeries({
      priceFormat: { type: 'volume' },
      priceScaleId: 'vol',
      color: colors.accent + '88',
    });
    candleChart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.75, bottom: 0 } });

    fundingSeries = fundingChart.addHistogramSeries({
      priceFormat: { type: 'percent', precision: 6 },
      color: colors.up,
    });

    // sync timescales
    candleChart.timeScale().subscribeVisibleLogicalRangeChange(range => {
      if (range) fundingChart.timeScale().setVisibleLogicalRange(range);
    });
    fundingChart.timeScale().subscribeVisibleLogicalRangeChange(range => {
      if (range) candleChart.timeScale().setVisibleLogicalRange(range);
    });

    // fetch candle history via ctx.data.history
    let candles = [];
    try {
      candles = await ctx.data.history({ symbol: coin, interval, limit: 300, provider: 'hyperliquid' });
    } catch(e) { candles = []; }

    if (!candles || candles.length === 0) {
      candleDiv.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;opacity:.4">No candle data</div>';
      return;
    }

    const candleData = candles.map(c => ({
      time: c.time,
      open: c.open, high: c.high, low: c.low, close: c.close,
    }));
    const volData = candles.map(c => ({
      time: c.time,
      value: c.volume,
      color: c.close >= c.open ? colors.up + '88' : colors.down + '88',
    }));

    // fetch funding history via postInfo
    let fundingData = [];
    try {
      const now = Date.now();
      const msPerBar = intervalToMs(interval);
      const startTime = now - msPerBar * 300;
      const fr = await postInfo(ctx, { type: 'fundingHistory', coin, startTime, endTime: now });
      if (Array.isArray(fr)) {
        fundingData = fr.map(f => ({
          time: Math.floor(f.time / 1000),
          value: parseFloat(f.fundingRate) * 100,
          color: parseFloat(f.fundingRate) >= 0 ? colors.up + 'cc' : colors.down + 'cc',
        })).filter(f => f.time > 0);
      }
    } catch(e) { fundingData = []; }

    candleSeries.setData(candleData);
    volSeries.setData(volData);
    if (fundingData.length > 0) fundingSeries.setData(fundingData);

    candleChart.timeScale().fitContent();
    fundingChart.timeScale().fitContent();

    // live subscription via ctx.data.subscribe
    unsubscribeCandle = ctx.data.subscribe(
      { symbol: coin, interval, provider: 'hyperliquid' },
      (candle) => {
        if (!candleSeries || !volSeries) return;
        candleSeries.update({
          time: candle.time,
          open: candle.open, high: candle.high, low: candle.low, close: candle.close,
        });
        volSeries.update({
          time: candle.time, value: candle.volume,
          color: candle.close >= candle.open ? colors.up + '88' : colors.down + '88',
        });
      }
    );

    // resize
    chartRo = new ResizeObserver(() => {
      const w = chartArea.clientWidth  || 800;
      const h = chartArea.clientHeight || 500;
      const newCh = Math.floor(h * 0.72);
      const newFh = Math.floor(h * 0.28);
      candleDiv.style.height  = newCh + 'px';
      fundingDiv.style.height = newFh + 'px';
      if (candleChart)  candleChart.applyOptions({ width: w, height: newCh });
      if (fundingChart) fundingChart.applyOptions({ width: w, height: newFh });
    });
    chartRo.observe(chartArea);
  }

  function intervalToMs(iv) {
    const map = { '1m':60e3,'3m':3*60e3,'5m':5*60e3,'15m':15*60e3,'30m':30*60e3,
      '1h':3600e3,'2h':2*3600e3,'4h':4*3600e3,'8h':8*3600e3,'12h':12*3600e3,
      '1d':86400e3,'1w':7*86400e3 };
    return map[iv] || 3600e3;
  }

  /* ── INITIAL LOAD + POLLING ──────────────────────────────── */
  async function refresh() {
    try {
      allCoins = await fetchMeta();
      renderTable();
      buildMovers(allCoins);
    } catch(e) {
      tbody.innerHTML = `<tr><td colspan="6" style="padding:20px;opacity:.5;text-align:center">Error: ${e.message}</td></tr>`;
    }
  }

  tbody.innerHTML = `<tr><td colspan="6" style="padding:20px;opacity:.4;text-align:center">Loading markets…</td></tr>`;
  moversStrip.innerHTML = `<div style="opacity:.4;padding:6px">Loading movers…</div>`;

  document.getElementById('refresh-btn').addEventListener('click', refresh);

  await refresh();

  if (activeCoin && allCoins.find(c => c.coin === activeCoin)) {
    loadChart(activeCoin, activeIv);
  }

  const timer = setInterval(refresh, 15000);
  ctx.onCleanup(() => {
    clearInterval(timer);
    if (unsubscribeCandle) unsubscribeCandle();
    if (candleChart)  candleChart.remove();
    if (fundingChart) fundingChart.remove();
    if (chartRo) chartRo.disconnect();
    style.remove();
  });

  ctx.onResume(() => refresh());
}
