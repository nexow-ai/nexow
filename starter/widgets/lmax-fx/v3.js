
export async function render(ctx) {
  const BASE = 'https://public-data-api.london-demo.lmax.com';

  const INSTRUMENTS = [
    { id: 'eur-usd', label: 'EUR/USD', pip: 0.0001 },
    { id: 'gbp-usd', label: 'GBP/USD', pip: 0.0001 },
    { id: 'usd-jpy', label: 'USD/JPY', pip: 0.01 },
    { id: 'xau-usd', label: 'XAU/USD', pip: 0.01 },
  ];

  // ── state ──────────────────────────────────────────────────────────────────
  let selectedId = ctx.state.selectedId || 'eur-usd';
  let ticks = {};
  let prevPrice = {};
  let candles = [];
  let currentCandle = null;
  let chart = null, candleSeries = null;
  let pollTimer = null;
  let resizeObs = null;
  let sessionClosed = false;

  // spread history per instrument
  const spreadHistory = {};
  INSTRUMENTS.forEach(i => { spreadHistory[i.id] = { sum: 0, count: 0, current: 0 }; });

  const C = ctx.theme.colors;

  // ── DOM skeleton ──────────────────────────────────────────────────────────
  ctx.mount.innerHTML = '';
  ctx.mount.style.cssText = `display:flex;flex-direction:column;height:100%;background:${C.background};color:${C.text};font-family:sans-serif;overflow:hidden;box-sizing:border-box;`;

  // loading state
  const loading = document.createElement('div');
  loading.style.cssText = `padding:16px;color:${C.grid};font-size:13px;`;
  loading.textContent = 'Connecting to LMAX…';
  ctx.mount.appendChild(loading);

  // tape row
  const tape = document.createElement('div');
  tape.style.cssText = `display:flex;gap:6px;padding:8px 8px 0;flex-shrink:0;flex-wrap:wrap;`;

  // chart section
  const chartSection = document.createElement('div');
  chartSection.style.cssText = `flex:1;display:flex;flex-direction:column;min-height:0;padding:6px 8px 8px;`;

  // chart toolbar
  const toolbar = document.createElement('div');
  toolbar.style.cssText = `display:flex;align-items:center;gap:8px;flex-shrink:0;margin-bottom:4px;flex-wrap:wrap;`;
  chartSection.appendChild(toolbar);

  const chartTitle = document.createElement('span');
  chartTitle.style.cssText = `font-size:12px;font-weight:700;color:${C.accent};`;
  toolbar.appendChild(chartTitle);

  const chartNote = document.createElement('span');
  chartNote.style.cssText = `font-size:10px;color:${C.grid};margin-left:4px;`;
  chartNote.textContent = '★ Chart builds from live ticks — no historical data from LMAX';
  toolbar.appendChild(chartNote);

  const sessionBadge = document.createElement('span');
  sessionBadge.style.cssText = `font-size:10px;font-weight:700;color:#f59e0b;margin-left:auto;display:none;`;
  sessionBadge.textContent = 'SESSION CLOSED';
  toolbar.appendChild(sessionBadge);

  // chart wrapper
  const chartWrap = document.createElement('div');
  chartWrap.style.cssText = `flex:1;min-height:0;position:relative;`;
  chartSection.appendChild(chartWrap);

  // session overlay
  const overlay = document.createElement('div');
  overlay.style.cssText = `position:absolute;inset:0;display:none;align-items:center;justify-content:center;background:${C.background}cc;z-index:10;`;
  overlay.innerHTML = `<div style="text-align:center;"><div style="font-size:22px;font-weight:800;color:#f59e0b;">SESSION CLOSED</div><div style="font-size:12px;color:${C.grid};margin-top:4px;">LMAX FX market is outside trading hours</div></div>`;
  chartWrap.appendChild(overlay);

  // ── lightweight-charts ─────────────────────────────────────────────────────
  const { createChart } = await import('https://esm.sh/lightweight-charts@4');

  function mountChart() {
    if (chart) { chart.remove(); chart = null; candleSeries = null; }
    const h = chartWrap.clientHeight || 240;
    const w = chartWrap.clientWidth || 400;
    chart = createChart(chartWrap, {
      width: w, height: h,
      layout: { background: { color: C.background }, textColor: C.text },
      grid: { vertLines: { color: C.grid + '44' }, horzLines: { color: C.grid + '44' } },
      crosshair: { mode: 1 },
      rightPriceScale: { borderColor: C.grid },
      timeScale: { borderColor: C.grid, timeVisible: true, secondsVisible: false },
    });
    candleSeries = chart.addCandlestickSeries({
      upColor: C.up, downColor: C.down,
      borderUpColor: C.up, borderDownColor: C.down,
      wickUpColor: C.up, wickDownColor: C.down,
    });
    if (candles.length) candleSeries.setData(candles);
  }

  // ── pip helpers ────────────────────────────────────────────────────────────
  function getPip(id) {
    return INSTRUMENTS.find(i => i.id === id)?.pip ?? 0.0001;
  }
  function spreadPips(id, bid, ask) {
    return (ask - bid) / getPip(id);
  }

  // ── spread meter HTML ──────────────────────────────────────────────────────
  function renderMeter(id, spreadStr) {
    const sh = spreadHistory[id];
    const cur = parseFloat(spreadStr);
    const avg = sh.count > 0 ? sh.sum / sh.count : null;
    if (avg == null || isNaN(cur)) {
      return `<div style="height:5px;background:${C.grid}33;border-radius:3px;overflow:hidden;">
        <div style="height:100%;width:0%;background:${C.grid};border-radius:3px;"></div></div>`;
    }
    const maxVal = avg * 2;
    const pct = Math.min(100, (cur / maxVal) * 100);
    const isWide = cur > avg * 1.5;
    const barColor = isWide ? '#f59e0b' : C.up;
    return `
      <div style="height:5px;background:${C.grid}33;border-radius:3px;overflow:hidden;position:relative;">
        <div style="height:100%;width:${pct}%;background:${barColor};border-radius:3px;transition:width .3s;"></div>
        <div style="position:absolute;top:0;bottom:0;left:50%;width:2px;background:${C.grid};opacity:.8;"></div>
      </div>`;
  }

  // ── card renderer ──────────────────────────────────────────────────────────
  function cardHtml(inst, tick, prev) {
    const { id, label } = inst;
    const bid = tick ? parseFloat(tick.best_bid) : null;
    const ask = tick ? parseFloat(tick.best_ask) : null;
    const last = tick ? parseFloat(tick.last_price || tick.best_bid) : null;
    const prevLast = prev ?? null;

    const dir = last == null || prevLast == null ? '—'
      : last > prevLast ? '▲' : last < prevLast ? '▼' : '—';
    const dirColor = dir === '▲' ? C.up : dir === '▼' ? C.down : C.grid;

    const dec = id === 'usd-jpy' ? 3 : id === 'xau-usd' ? 2 : 5;
    const fmtPrice = v => v == null ? '—' : v.toFixed(dec);

    const spread = bid != null && ask != null ? spreadPips(id, bid, ask).toFixed(1) : '—';
    const sh = spreadHistory[id];
    const avg = sh.count > 0 ? (sh.sum / sh.count).toFixed(1) : '—';
    const cur = parseFloat(spread);
    const isWide = sh.count > 3 && !isNaN(cur) && cur > sh.sum / sh.count * 1.5;
    const spreadColor = isWide ? '#f59e0b' : C.text;
    const isSel = id === selectedId;

    return `
      <div data-id="${id}" style="
        flex:1;min-width:130px;max-width:220px;
        background:${isSel ? C.accent + '22' : C.grid + '18'};
        border:1.5px solid ${isSel ? C.accent : C.grid + '44'};
        border-radius:8px;padding:7px 10px;cursor:pointer;
        transition:border-color .15s;
      ">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:2px;">
          <span style="font-size:11px;font-weight:700;color:${isSel ? C.accent : C.text};">${label}</span>
          <span style="font-size:16px;font-weight:900;color:${dirColor};line-height:1;">${dir}</span>
        </div>
        <div style="font-size:13px;font-weight:700;color:${C.text};letter-spacing:.3px;">${fmtPrice(last)}</div>
        <div style="display:flex;gap:6px;font-size:10px;color:${C.grid};margin-top:2px;">
          <span>B: ${fmtPrice(bid)}</span><span>A: ${fmtPrice(ask)}</span>
        </div>
        <div style="margin-top:5px;border-top:1px solid ${C.grid}33;padding-top:4px;">
          <div style="display:flex;align-items:center;justify-content:space-between;font-size:10px;margin-bottom:3px;">
            <span style="color:${C.grid};">SPREAD</span>
            <span style="font-weight:700;color:${spreadColor};">${spread} <span style="font-weight:400;color:${C.grid};">pips</span></span>
          </div>
          ${renderMeter(id, spread)}
          <div style="display:flex;align-items:center;justify-content:space-between;font-size:9px;margin-top:2px;">
            <span style="color:${C.grid};">avg (session)</span>
            <span style="color:${C.grid};">${avg} pips</span>
          </div>
        </div>
      </div>`;
  }

  function renderTape() {
    tape.innerHTML = INSTRUMENTS.map(inst =>
      cardHtml(inst, ticks[inst.id], prevPrice[inst.id])
    ).join('');
    tape.querySelectorAll('[data-id]').forEach(el => {
      el.addEventListener('click', () => selectInstrument(el.dataset.id));
    });
  }

  function updateSessionUI(closed) {
    sessionClosed = closed;
    overlay.style.display = closed ? 'flex' : 'none';
    sessionBadge.style.display = closed ? 'inline' : 'none';
  }

  function selectInstrument(id) {
    if (id === selectedId) return;
    selectedId = id;
    ctx.setState({ selectedId });
    candles = [];
    currentCandle = null;
    chartTitle.textContent = INSTRUMENTS.find(i => i.id === id)?.label ?? id;
    if (candleSeries) candleSeries.setData([]);
    renderTape();
    ctx.emit('symbol', id);
  }

  chartTitle.textContent = INSTRUMENTS.find(i => i.id === selectedId)?.label ?? selectedId;

  // ── candle builder ─────────────────────────────────────────────────────────
  function bucketTime(ts) {
    return Math.floor(ts / 60) * 60;
  }

  function pushTick(id, price, ts) {
    if (id !== selectedId) return;
    const t = bucketTime(ts);
    if (!currentCandle || currentCandle.time !== t) {
      if (currentCandle) {
        candles.push({ ...currentCandle });
      }
      currentCandle = { time: t, open: price, high: price, low: price, close: price };
    } else {
      currentCandle.high = Math.max(currentCandle.high, price);
      currentCandle.low = Math.min(currentCandle.low, price);
      currentCandle.close = price;
    }
    const live = [...candles, { ...currentCandle }];
    if (candleSeries) candleSeries.setData(live);
  }

  // ── spread tracking ────────────────────────────────────────────────────────
  function recordSpread(id, bid, ask) {
    if (isNaN(bid) || isNaN(ask) || ask <= bid) return;
    const pips = spreadPips(id, bid, ask);
    if (pips <= 0 || pips > 1000) return;
    const sh = spreadHistory[id];
    sh.sum += pips;
    sh.count += 1;
    sh.current = pips;
  }

  // ── tick handler ───────────────────────────────────────────────────────────
  function handleTicker(id, data) {
    const bid = parseFloat(data.best_bid);
    const ask = parseFloat(data.best_ask);
    const last = parseFloat(data.last_price || data.best_bid);
    const ts = data.timestamp ? Math.floor(data.timestamp / 1000) : Math.floor(Date.now() / 1000);

    prevPrice[id] = ticks[id] ? parseFloat(ticks[id].last_price || ticks[id].best_bid) : null;
    ticks[id] = data;
    recordSpread(id, bid, ask);
    pushTick(id, last, ts);
  }

  // ── REST poll ─────────────────────────────────────────────────────────────
  let allClosed = false;

  async function pollAll() {
    let closedCount = 0;
    const fetches = INSTRUMENTS.map(inst =>
      ctx.data.http({ url: `${BASE}/v1/ticker/${inst.id}`, cacheSeconds: 0 })
        .then(r => ({ inst, r }))
        .catch(() => null)
    );
    const results = await Promise.all(fetches);
    for (const res of results) {
      if (!res) continue;
      const { inst, r } = res;
      if (r.status === 204) { closedCount++; continue; }
      if (r.status === 200 && r.data) handleTicker(inst.id, r.data);
    }
    allClosed = closedCount === INSTRUMENTS.length;
    updateSessionUI(allClosed);
    renderTape();
  }

  // ── bootstrap ─────────────────────────────────────────────────────────────
  await pollAll();

  // swap loading → real UI
  ctx.mount.removeChild(loading);
  ctx.mount.appendChild(tape);
  ctx.mount.appendChild(chartSection);

  mountChart();

  resizeObs = new ResizeObserver(() => {
    if (chart) chart.applyOptions({ width: chartWrap.clientWidth, height: chartWrap.clientHeight });
  });
  resizeObs.observe(chartWrap);
  ctx.onCleanup(() => resizeObs.disconnect());

  // poll every 2s
  pollTimer = setInterval(pollAll, 2000);
  ctx.onCleanup(() => clearInterval(pollTimer));

  ctx.onThemeChange(() => {
    const nc = ctx.theme.colors;
    if (chart) chart.applyOptions({
      layout: { background: { color: nc.background }, textColor: nc.text },
      grid: { vertLines: { color: nc.grid + '44' }, horzLines: { color: nc.grid + '44' } },
    });
  });

  ctx.on('symbol', s => {
    const found = INSTRUMENTS.find(i => i.id === s || i.label === s);
    if (found && found.id !== selectedId) selectInstrument(found.id);
  });
}
