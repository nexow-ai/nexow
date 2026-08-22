
import { createChart, CrosshairMode, LineStyle } from 'https://esm.sh/lightweight-charts@4';

const HL_INFO = 'https://api.hyperliquid.xyz/info';

async function post(ctx, body) {
  const r = await ctx.data.http({ url: HL_INFO, method: 'POST', body, cacheSeconds: 0 });
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
  return r.data;
}

async function fetchMarkets(ctx) {
  const [meta, assetCtxs] = await post(ctx, { type: 'metaAndAssetCtxs' });
  return meta.universe.map((u, i) => {
    const c = assetCtxs[i];
    const mark = parseFloat(c.markPx);
    const oracle = parseFloat(c.oraclePx);
    const prevDay = parseFloat(c.prevDayPx);
    const oi = parseFloat(c.openInterest) * mark;
    const funding = parseFloat(c.funding);
    const change24h = prevDay > 0 ? (mark - prevDay) / prevDay : 0;
    const premium = oracle > 0 ? (mark - oracle) / oracle : 0;
    return { coin: u.name, mark, oracle, prevDay, oi, funding, change24h, premium, szDecimals: u.szDecimals };
  });
}

async function fetchCandles(ctx, coin, interval) {
  const now = Date.now();
  const intervalMs = { '1m': 60e3, '5m': 300e3, '15m': 900e3, '1h': 3600e3, '4h': 14400e3, '1d': 86400e3, '1w': 604800e3 };
  const ms = intervalMs[interval] || 3600e3;
  const startTime = now - ms * 500;
  const data = await post(ctx, { type: 'candleSnapshot', req: { coin, interval, startTime, endTime: now } });
  return (data || []).map(c => ({
    time: Math.floor(c.t / 1000),
    open: parseFloat(c.o), high: parseFloat(c.h),
    low: parseFloat(c.l), close: parseFloat(c.c),
    volume: parseFloat(c.v)
  }));
}

async function fetchFundingHistory(ctx, coin) {
  const now = Date.now();
  const startTime = now - 7 * 86400e3;
  const data = await post(ctx, { type: 'fundingHistory', req: { coin, startTime } });
  return (data || []).map(d => ({
    time: Math.floor(d.time / 1000),
    value: parseFloat(d.fundingRate)
  }));
}

const INTERVALS = ['1m', '5m', '15m', '1h', '4h', '1d', '1w'];

export async function render(ctx) {
  const T = ctx.theme.colors;
  const dark = ctx.theme.dark;

  // --- Restore state ---
  let pinnedCoins = ctx.state.pinnedCoins || [];
  let selectedCoin = ctx.state.selectedCoin || null;
  let selectedInterval = ctx.state.selectedInterval || '1h';
  let sortCol = ctx.state.sortCol || 'oi';
  let sortAsc = ctx.state.sortAsc || false;
  let searchQuery = '';

  // --- Root layout ---
  ctx.mount.innerHTML = '';
  ctx.mount.style.cssText = 'display:flex;flex-direction:column;height:100%;overflow:hidden;background:' + T.background + ';color:' + T.text + ';font-family:system-ui,sans-serif;font-size:13px;';

  // TOP BAR
  const topBar = document.createElement('div');
  topBar.style.cssText = 'display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid ' + T.grid + ';flex-shrink:0;';

  const title = document.createElement('span');
  title.textContent = 'Hyperliquid Perps';
  title.style.cssText = 'font-weight:700;font-size:14px;flex-shrink:0;color:' + T.accent + ';';

  const searchWrap = document.createElement('div');
  searchWrap.style.cssText = 'position:relative;flex:1;max-width:220px;';
  const searchInput = document.createElement('input');
  searchInput.placeholder = '🔍 Search coin…';
  searchInput.style.cssText = `width:100%;box-sizing:border-box;padding:5px 10px;border-radius:6px;border:1px solid ${T.grid};background:${dark ? '#1a1a2e' : '#f0f0f5'};color:${T.text};font-size:12px;outline:none;`;
  searchWrap.appendChild(searchInput);

  const stamp = document.createElement('span');
  stamp.style.cssText = 'font-size:11px;color:' + T.grid + ';margin-left:auto;flex-shrink:0;';

  const refreshBtn = document.createElement('button');
  refreshBtn.textContent = '↻';
  refreshBtn.title = 'Refresh now';
  refreshBtn.style.cssText = `padding:4px 10px;border-radius:6px;border:1px solid ${T.grid};background:transparent;color:${T.text};cursor:pointer;font-size:15px;`;

  topBar.appendChild(title);
  topBar.appendChild(searchWrap);
  topBar.appendChild(stamp);
  topBar.appendChild(refreshBtn);

  // WHAT CHANGED STRIP
  const moversBar = document.createElement('div');
  moversBar.style.cssText = `display:flex;gap:0;border-bottom:1px solid ${T.grid};flex-shrink:0;overflow:hidden;`;

  // MAIN AREA
  const mainArea = document.createElement('div');
  mainArea.style.cssText = 'display:flex;flex:1;overflow:hidden;';

  // LEFT: table
  const leftPane = document.createElement('div');
  leftPane.style.cssText = 'display:flex;flex-direction:column;flex:0 0 520px;min-width:260px;border-right:1px solid ' + T.grid + ';overflow:hidden;';

  const tableWrap = document.createElement('div');
  tableWrap.style.cssText = 'flex:1;overflow-y:auto;overflow-x:hidden;';

  leftPane.appendChild(tableWrap);

  // RIGHT: chart pane
  const rightPane = document.createElement('div');
  rightPane.style.cssText = 'display:flex;flex-direction:column;flex:1;overflow:hidden;';

  const chartTopBar = document.createElement('div');
  chartTopBar.style.cssText = `display:flex;align-items:center;gap:6px;padding:6px 12px;border-bottom:1px solid ${T.grid};flex-shrink:0;`;

  const coinLabel = document.createElement('span');
  coinLabel.style.cssText = 'font-weight:700;font-size:15px;';

  const intervalBtns = document.createElement('div');
  intervalBtns.style.cssText = 'display:flex;gap:4px;margin-left:8px;';

  INTERVALS.forEach(iv => {
    const btn = document.createElement('button');
    btn.textContent = iv;
    btn.dataset.iv = iv;
    btn.style.cssText = `padding:3px 8px;border-radius:5px;border:1px solid ${T.grid};background:${iv === selectedInterval ? T.accent : 'transparent'};color:${iv === selectedInterval ? '#fff' : T.text};cursor:pointer;font-size:11px;transition:all 0.15s;`;
    btn.onclick = () => {
      selectedInterval = iv;
      ctx.setState({ selectedInterval });
      intervalBtns.querySelectorAll('button').forEach(b => {
        b.style.background = b.dataset.iv === iv ? T.accent : 'transparent';
        b.style.color = b.dataset.iv === iv ? '#fff' : T.text;
      });
      if (selectedCoin) loadChart(selectedCoin);
    };
    intervalBtns.appendChild(btn);
  });

  chartTopBar.appendChild(coinLabel);
  chartTopBar.appendChild(intervalBtns);

  const chartsContainer = document.createElement('div');
  chartsContainer.style.cssText = 'flex:1;display:flex;flex-direction:column;overflow:hidden;';

  const candleDiv = document.createElement('div');
  candleDiv.style.cssText = 'flex:3;overflow:hidden;min-height:0;';
  const fundingDiv = document.createElement('div');
  fundingDiv.style.cssText = 'flex:1;overflow:hidden;min-height:0;border-top:1px solid ' + T.grid + ';';

  chartsContainer.appendChild(candleDiv);
  chartsContainer.appendChild(fundingDiv);
  rightPane.appendChild(chartTopBar);
  rightPane.appendChild(chartsContainer);

  mainArea.appendChild(leftPane);
  mainArea.appendChild(rightPane);

  ctx.mount.appendChild(topBar);
  ctx.mount.appendChild(moversBar);
  ctx.mount.appendChild(mainArea);

  // Placeholder for right pane
  const placeholder = document.createElement('div');
  placeholder.style.cssText = `display:flex;align-items:center;justify-content:center;flex:1;color:${T.grid};font-size:15px;`;
  placeholder.textContent = 'Select a coin to chart';
  if (!selectedCoin) {
    chartsContainer.innerHTML = '';
    chartsContainer.appendChild(placeholder);
  }

  // --- Chart state ---
  let candleChart = null, candleSeries = null, volumeSeries = null;
  let fundingChart = null, fundingHistSeries = null;
  let unsubChart = null;
  let syncLocked = false;

  function destroyCharts() {
    if (unsubChart) { try { unsubChart(); } catch(e){} unsubChart = null; }
    if (candleChart) { try { candleChart.remove(); } catch(e){} candleChart = null; }
    if (fundingChart) { try { fundingChart.remove(); } catch(e){} fundingChart = null; }
    candleSeries = null; volumeSeries = null; fundingHistSeries = null;
  }

  async function loadChart(coin) {
    destroyCharts();
    chartsContainer.innerHTML = '';
    chartsContainer.appendChild(candleDiv);
    chartsContainer.appendChild(fundingDiv);
    candleDiv.innerHTML = '';
    fundingDiv.innerHTML = '';
    coinLabel.textContent = coin + '-PERP';

    const chartOpts = {
      layout: { background: { color: T.background }, textColor: T.text },
      grid: { vertLines: { color: T.grid + '44' }, horzLines: { color: T.grid + '44' } },
      crosshair: { mode: CrosshairMode.Normal },
      timeScale: { borderColor: T.grid, timeVisible: true, secondsVisible: false },
      rightPriceScale: { borderColor: T.grid },
      handleScroll: true, handleScale: true,
    };

    candleChart = createChart(candleDiv, { ...chartOpts, height: candleDiv.clientHeight || 260 });
    candleSeries = candleChart.addCandlestickSeries({
      upColor: T.up, downColor: T.down,
      borderUpColor: T.up, borderDownColor: T.down,
      wickUpColor: T.up, wickDownColor: T.down,
    });
    volumeSeries = candleChart.addHistogramSeries({
      priceFormat: { type: 'volume' },
      priceScaleId: 'vol',
      color: T.accent + '88',
    });
    candleChart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });

    fundingChart = createChart(fundingDiv, { ...chartOpts, height: fundingDiv.clientHeight || 90 });
    fundingHistSeries = fundingChart.addHistogramSeries({
      color: T.up,
      priceFormat: { type: 'percent', precision: 4 },
    });

    // Sync crosshair
    candleChart.subscribeCrosshairMove(p => {
      if (syncLocked || !p.time) return;
      syncLocked = true;
      fundingChart.setCrosshairPosition(p.seriesData?.get(candleSeries)?.close ?? 0, p.time, fundingHistSeries);
      syncLocked = false;
    });
    fundingChart.subscribeCrosshairMove(p => {
      if (syncLocked || !p.time) return;
      syncLocked = true;
      candleChart.setCrosshairPosition(0, p.time, candleSeries);
      syncLocked = false;
    });

    // Sync time scale
    candleChart.timeScale().subscribeVisibleLogicalRangeChange(r => {
      if (syncLocked || !r) return;
      syncLocked = true;
      fundingChart.timeScale().setVisibleLogicalRange(r);
      syncLocked = false;
    });
    fundingChart.timeScale().subscribeVisibleLogicalRangeChange(r => {
      if (syncLocked || !r) return;
      syncLocked = true;
      candleChart.timeScale().setVisibleLogicalRange(r);
      syncLocked = false;
    });

    // Load data
    try {
      const [candles, funding] = await Promise.all([
        fetchCandles(ctx, coin, selectedInterval),
        fetchFundingHistory(ctx, coin)
      ]);
      candleSeries.setData(candles);
      volumeSeries.setData(candles.map(c => ({ time: c.time, value: c.volume, color: c.close >= c.open ? T.up + '88' : T.down + '88' })));
      fundingHistSeries.setData(funding.map(d => ({ time: d.time, value: d.value * 100, color: d.value >= 0 ? T.up + 'cc' : T.down + 'cc' })));
      candleChart.timeScale().fitContent();
      fundingChart.timeScale().fitContent();
    } catch (e) {
      console.error('Chart load error', e);
    }

    // Live subscription
    try {
      unsubChart = ctx.data.subscribe({ symbol: coin, interval: selectedInterval, provider: 'hyperliquid' }, candle => {
        if (!candleSeries) return;
        candleSeries.update(candle);
        volumeSeries.update({ time: candle.time, value: candle.volume, color: candle.close >= candle.open ? T.up + '88' : T.down + '88' });
      });
    } catch(e) {}

    // Resize observer
    const ro = new ResizeObserver(() => {
      if (candleChart) candleChart.applyOptions({ height: candleDiv.clientHeight });
      if (fundingChart) fundingChart.applyOptions({ height: fundingDiv.clientHeight });
    });
    ro.observe(candleDiv);
    ro.observe(fundingDiv);
    ctx.onCleanup(() => ro.disconnect());
  }

  // --- Table rendering ---
  let allMarkets = [];

  function fmt(n, dec=2) { return n == null ? '—' : n.toLocaleString(undefined, { minimumFractionDigits: dec, maximumFractionDigits: dec }); }
  function fmtPct(n) { const v = (n * 100).toFixed(4); return (n >= 0 ? '+' : '') + v + '%'; }
  function fmtOI(n) {
    if (n >= 1e9) return '$' + (n/1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n/1e6).toFixed(2) + 'M';
    if (n >= 1e3) return '$' + (n/1e3).toFixed(1) + 'K';
    return '$' + n.toFixed(0);
  }

  const COLS = [
    { key: 'coin', label: 'Coin', align: 'left' },
    { key: 'mark', label: 'Mark', align: 'right' },
    { key: 'change24h', label: '24h %', align: 'right' },
    { key: 'funding', label: 'Funding', align: 'right' },
    { key: 'oi', label: 'Open Interest', align: 'right' },
    { key: 'premium', label: 'Premium', align: 'right' },
  ];

  function renderTable() {
    const q = searchQuery.toLowerCase();
    let rows = allMarkets.filter(m => !q || m.coin.toLowerCase().includes(q));
    const pinned = rows.filter(r => pinnedCoins.includes(r.coin));
    const unpinned = rows.filter(r => !pinnedCoins.includes(r.coin));
    unpinned.sort((a, b) => {
      const va = a[sortCol], vb = b[sortCol];
      if (typeof va === 'string') return sortAsc ? va.localeCompare(vb) : vb.localeCompare(va);
      return sortAsc ? va - vb : vb - va;
    });
    const sorted = [...pinned, ...unpinned];

    tableWrap.innerHTML = '';
    const table = document.createElement('table');
    table.style.cssText = 'width:100%;border-collapse:collapse;table-layout:fixed;';

    // Header
    const thead = document.createElement('thead');
    const hrow = document.createElement('tr');
    hrow.style.cssText = `background:${dark ? '#111' : '#f5f5f5'};position:sticky;top:0;z-index:2;`;

    // Pin col
    const pinTh = document.createElement('th');
    pinTh.style.cssText = 'width:22px;padding:6px 2px;';
    hrow.appendChild(pinTh);

    COLS.forEach(col => {
      const th = document.createElement('th');
      th.style.cssText = `padding:6px 8px;text-align:${col.align};cursor:pointer;user-select:none;color:${T.grid};font-weight:600;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;`;
      const arrow = sortCol === col.key ? (sortAsc ? ' ▲' : ' ▼') : '';
      th.textContent = col.label + arrow;
      th.onclick = () => {
        if (sortCol === col.key) sortAsc = !sortAsc;
        else { sortCol = col.key; sortAsc = col.key === 'coin'; }
        ctx.setState({ sortCol, sortAsc });
        renderTable();
      };
      hrow.appendChild(th);
    });
    thead.appendChild(hrow);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    sorted.forEach(m => {
      const tr = document.createElement('tr');
      const isPinned = pinnedCoins.includes(m.coin);
      const isSelected = m.coin === selectedCoin;
      tr.style.cssText = `cursor:pointer;border-bottom:1px solid ${T.grid}22;background:${isSelected ? (dark ? '#1a2a3a' : '#e8f0fe') : 'transparent'};transition:background 0.1s;`;
      tr.onmouseover = () => { if (!isSelected) tr.style.background = dark ? '#1a1a2a' : '#f0f0f8'; };
      tr.onmouseout = () => { tr.style.background = isSelected ? (dark ? '#1a2a3a' : '#e8f0fe') : 'transparent'; };
      tr.onclick = (e) => {
        if (e.target.classList.contains('pin-btn')) return;
        selectedCoin = m.coin;
        ctx.setState({ selectedCoin });
        loadChart(m.coin);
        ctx.emit('symbol', m.coin);
        renderTable();
      };

      // Pin button
      const pinTd = document.createElement('td');
      pinTd.style.cssText = 'padding:4px 2px;text-align:center;';
      const pinBtn = document.createElement('button');
      pinBtn.className = 'pin-btn';
      pinBtn.textContent = isPinned ? '📌' : '·';
      pinBtn.title = isPinned ? 'Unpin' : 'Pin';
      pinBtn.style.cssText = `background:none;border:none;cursor:pointer;font-size:${isPinned ? '12' : '16'}px;padding:0;line-height:1;opacity:${isPinned ? '1' : '0.3'};`;
      pinBtn.onclick = (e) => {
        e.stopPropagation();
        if (isPinned) pinnedCoins = pinnedCoins.filter(c => c !== m.coin);
        else pinnedCoins = [...pinnedCoins, m.coin];
        ctx.setState({ pinnedCoins });
        renderTable();
      };
      pinTd.appendChild(pinBtn);
      tr.appendChild(pinTd);

      // Coin
      const coinTd = document.createElement('td');
      coinTd.style.cssText = 'padding:6px 8px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
      coinTd.textContent = m.coin;
      if (isPinned) coinTd.style.color = T.accent;
      tr.appendChild(coinTd);

      // Mark
      const markTd = document.createElement('td');
      markTd.style.cssText = 'padding:6px 8px;text-align:right;font-variant-numeric:tabular-nums;';
      markTd.textContent = fmt(m.mark, m.mark < 10 ? 4 : 2);
      tr.appendChild(markTd);

      // 24h change
      const chTd = document.createElement('td');
      chTd.style.cssText = `padding:6px 8px;text-align:right;color:${m.change24h >= 0 ? T.up : T.down};font-variant-numeric:tabular-nums;`;
      chTd.textContent = fmtPct(m.change24h).replace('+', '+');
      tr.appendChild(chTd);

      // Funding
      const fundTd = document.createElement('td');
      const annualised = m.funding * 3 * 365 * 100;
      fundTd.title = `Ann. ${annualised.toFixed(1)}%`;
      fundTd.style.cssText = `padding:6px 8px;text-align:right;color:${m.funding >= 0 ? T.up : T.down};font-variant-numeric:tabular-nums;`;
      fundTd.textContent = fmtPct(m.funding);
      tr.appendChild(fundTd);

      // OI
      const oiTd = document.createElement('td');
      oiTd.style.cssText = 'padding:6px 8px;text-align:right;font-variant-numeric:tabular-nums;';
      oiTd.textContent = fmtOI(m.oi);
      tr.appendChild(oiTd);

      // Premium
      const premTd = document.createElement('td');
      premTd.style.cssText = `padding:6px 8px;text-align:right;color:${Math.abs(m.premium) > 0.001 ? (m.premium >= 0 ? T.up : T.down) : T.text};font-variant-numeric:tabular-nums;`;
      premTd.textContent = fmtPct(m.premium);
      tr.appendChild(premTd);

      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    tableWrap.appendChild(table);
  }

  // --- Movers strip ---
  function renderMovers() {
    if (!allMarkets.length) return;
    moversBar.innerHTML = '';

    const sections = [
      {
        label: '🔥 Funding Movers',
        items: [...allMarkets].sort((a,b) => Math.abs(b.funding) - Math.abs(a.funding)).slice(0,5),
        val: m => fmtPct(m.funding),
        color: m => m.funding >= 0 ? T.up : T.down,
      },
      {
        label: '📊 OI Leaders',
        items: [...allMarkets].sort((a,b) => b.oi - a.oi).slice(0,5),
        val: m => fmtOI(m.oi),
        color: () => T.text,
      },
      {
        label: '🚀 24h Movers',
        items: [...allMarkets].sort((a,b) => Math.abs(b.change24h) - Math.abs(a.change24h)).slice(0,5),
        val: m => fmtPct(m.change24h),
        color: m => m.change24h >= 0 ? T.up : T.down,
      },
    ];

    sections.forEach((sec, si) => {
      const col = document.createElement('div');
      col.style.cssText = `flex:1;padding:6px 10px;border-right:${si < 2 ? '1px solid ' + T.grid : 'none'};min-width:0;`;

      const lbl = document.createElement('div');
      lbl.textContent = sec.label;
      lbl.style.cssText = `font-size:10px;font-weight:700;color:${T.grid};margin-bottom:4px;text-transform:uppercase;letter-spacing:.5px;`;
      col.appendChild(lbl);

      const list = document.createElement('div');
      list.style.cssText = 'display:flex;flex-direction:column;gap:2px;';
      sec.items.forEach(m => {
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:8px;cursor:pointer;';
        row.onclick = () => {
          selectedCoin = m.coin;
          ctx.setState({ selectedCoin });
          loadChart(m.coin);
          ctx.emit('symbol', m.coin);
          renderTable();
        };
        const name = document.createElement('span');
        name.textContent = m.coin;
        name.style.cssText = `font-size:11px;font-weight:600;color:${T.text};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;`;
        const val = document.createElement('span');
        val.textContent = sec.val(m);
        val.style.cssText = `font-size:11px;color:${sec.color(m)};flex-shrink:0;font-variant-numeric:tabular-nums;`;
        row.appendChild(name);
        row.appendChild(val);
        list.appendChild(row);
      });
      col.appendChild(list);
      moversBar.appendChild(col);
    });
  }

  // --- Search ---
  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value;
    renderTable();
  });

  // --- Refresh logic ---
  function updateStamp() {
    const now = new Date();
    stamp.textContent = 'Updated ' + now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  async function refresh() {
    try {
      allMarkets = await fetchMarkets(ctx);
      updateStamp();
      renderTable();
      renderMovers();
    } catch (e) {
      stamp.textContent = 'Error: ' + e.message;
    }
  }

  // Show loading state
  tableWrap.innerHTML = `<div style="padding:24px;text-align:center;color:${T.grid};">Loading markets…</div>`;

  await refresh();

  // Auto-refresh every 15s
  const timer = setInterval(refresh, 15000);
  ctx.onCleanup(() => clearInterval(timer));

  refreshBtn.onclick = refresh;

  // Resume after pause
  const offResume = ctx.onResume(refresh);
  ctx.onCleanup(offResume);

  // Cleanup charts
  ctx.onCleanup(() => destroyCharts());

  // Wire: react to external symbol changes
  const offSym = ctx.on('symbol', s => {
    if (s && s !== selectedCoin && allMarkets.find(m => m.coin === s)) {
      selectedCoin = s;
      ctx.setState({ selectedCoin });
      loadChart(s);
      renderTable();
    }
  });
  ctx.onCleanup(offSym);

  // Load chart for persisted coin
  if (selectedCoin && allMarkets.find(m => m.coin === selectedCoin)) {
    loadChart(selectedCoin);
  }
}
