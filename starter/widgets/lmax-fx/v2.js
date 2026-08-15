
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── instruments ──────────────────────────────────────────────────────────
  const INSTRUMENTS = [
    { id: 'eur-usd', label: 'EUR/USD', pipScale: 4 },
    { id: 'gbp-usd', label: 'GBP/USD', pipScale: 4 },
    { id: 'usd-jpy', label: 'USD/JPY', pipScale: 2 },
    { id: 'xau-usd', label: 'XAU/USD', pipScale: 1 },
  ];
  const BASE = 'https://public-data-api.london-demo.lmax.com';
  const INTERVAL_MS = 60_000; // 1-minute candles

  // ── state ─────────────────────────────────────────────────────────────────
  let selectedId = ctx.state.selectedId || 'eur-usd';
  let candles = []; // { time, open, high, low, close }
  let currentCandle = null;
  let chart = null;
  let candleSeries = null;
  let tapeData = {}; // id -> { bid, ask, last, prevLast }

  // ── root layout ──────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    display:flex; flex-direction:column; height:100%; overflow:hidden;
    background:${colors.background}; color:${colors.text}; font-family:system-ui,sans-serif;
  `;

  // ── tape row ──────────────────────────────────────────────────────────────
  const tape = document.createElement('div');
  tape.style.cssText = `
    display:flex; gap:6px; padding:8px 10px; flex-shrink:0; flex-wrap:wrap;
    border-bottom:1px solid ${colors.grid};
  `;
  ctx.mount.appendChild(tape);

  // ── toolbar ───────────────────────────────────────────────────────────────
  const toolbar = document.createElement('div');
  toolbar.style.cssText = `
    display:flex; align-items:center; gap:10px; padding:6px 10px; flex-shrink:0;
    border-bottom:1px solid ${colors.grid};
  `;
  ctx.mount.appendChild(toolbar);

  const selLabel = document.createElement('span');
  selLabel.style.cssText = `font-size:11px; color:${colors.text}; opacity:0.6; text-transform:uppercase; letter-spacing:.05em;`;
  selLabel.textContent = 'Charting:';
  toolbar.appendChild(selLabel);

  const btnGroup = document.createElement('div');
  btnGroup.style.cssText = 'display:flex; gap:4px;';
  toolbar.appendChild(btnGroup);

  function makeInstrBtn(inst) {
    const b = document.createElement('button');
    b.textContent = inst.label;
    b.dataset.id = inst.id;
    b.style.cssText = `
      padding:3px 10px; border-radius:4px; border:1px solid ${colors.grid};
      background:transparent; color:${colors.text}; cursor:pointer; font-size:12px;
      transition:background .15s,color .15s;
    `;
    b.onclick = () => selectInstrument(inst.id);
    btnGroup.appendChild(b);
    return b;
  }

  const instBtns = {};
  INSTRUMENTS.forEach(i => { instBtns[i.id] = makeInstrBtn(i); });

  const notice = document.createElement('span');
  notice.style.cssText = `margin-left:auto; font-size:10px; color:${colors.text}; opacity:0.45;`;
  notice.textContent = '★ Chart builds from live ticks — no historical data from LMAX';
  toolbar.appendChild(notice);

  // ── chart container ────────────────────────────────────────────────────────
  const chartWrap = document.createElement('div');
  chartWrap.style.cssText = 'flex:1; min-height:0; position:relative;';
  ctx.mount.appendChild(chartWrap);

  const chartDiv = document.createElement('div');
  chartDiv.style.cssText = 'width:100%; height:100%;';
  chartWrap.appendChild(chartDiv);

  // overlay for closed-session / loading
  const overlay = document.createElement('div');
  overlay.style.cssText = `
    position:absolute; inset:0; display:flex; align-items:center; justify-content:center;
    font-size:13px; color:${colors.text}; opacity:0; pointer-events:none;
    transition:opacity .2s;
  `;
  chartWrap.appendChild(overlay);

  function showOverlay(msg) {
    overlay.textContent = msg;
    overlay.style.opacity = '1';
  }
  function hideOverlay() { overlay.style.opacity = '0'; }

  // ── lightweight-charts ────────────────────────────────────────────────────
  const { createChart } = await import('https://esm.sh/lightweight-charts@4');

  function buildChart() {
    if (chart) { chart.remove(); chart = null; candleSeries = null; }
    chart = createChart(chartDiv, {
      width: chartDiv.clientWidth,
      height: chartDiv.clientHeight,
      layout: { background: { color: colors.background }, textColor: colors.text },
      grid: { vertLines: { color: colors.grid }, horzLines: { color: colors.grid } },
      timeScale: { timeVisible: true, secondsVisible: false },
      rightPriceScale: { borderColor: colors.grid },
      crosshair: { mode: 1 },
    });
    candleSeries = chart.addCandlestickSeries({
      upColor: colors.up, downColor: colors.down,
      borderUpColor: colors.up, borderDownColor: colors.down,
      wickUpColor: colors.up, wickDownColor: colors.down,
    });
    // repaint any accumulated candles
    if (candles.length) candleSeries.setData(candles);
    if (currentCandle) candleSeries.update(currentCandle);
  }

  buildChart();

  const ro = new ResizeObserver(() => {
    if (chart) chart.applyOptions({ width: chartDiv.clientWidth, height: chartDiv.clientHeight });
  });
  ro.observe(chartDiv);
  ctx.onCleanup(() => ro.disconnect());

  // ── theme reactivity ──────────────────────────────────────────────────────
  ctx.onThemeChange(t => {
    if (chart) {
      chart.applyOptions({
        layout: { background: { color: t.colors.background }, textColor: t.colors.text },
        grid: { vertLines: { color: t.colors.grid }, horzLines: { color: t.colors.grid } },
      });
      candleSeries?.applyOptions({
        upColor: t.colors.up, downColor: t.colors.down,
        borderUpColor: t.colors.up, borderDownColor: t.colors.down,
        wickUpColor: t.colors.up, wickDownColor: t.colors.down,
      });
    }
  });

  // ── candle building ───────────────────────────────────────────────────────
  function bucketTime(ts) {
    return Math.floor(ts / INTERVAL_MS) * (INTERVAL_MS / 1000); // unix seconds, floored to minute
  }

  function processTick(price, ts) {
    const bucket = bucketTime(ts);
    if (!currentCandle || bucket !== currentCandle.time) {
      if (currentCandle) {
        candles.push({ ...currentCandle });
        if (candles.length > 500) candles.shift();
        if (candleSeries) candleSeries.setData(candles);
      }
      currentCandle = { time: bucket, open: price, high: price, low: price, close: price };
    } else {
      currentCandle.high = Math.max(currentCandle.high, price);
      currentCandle.low = Math.min(currentCandle.low, price);
      currentCandle.close = price;
    }
    if (candleSeries) candleSeries.update(currentCandle);
  }

  // ── tape helpers ──────────────────────────────────────────────────────────
  function pipFactor(id) {
    const inst = INSTRUMENTS.find(i => i.id === id);
    return Math.pow(10, inst?.pipScale ?? 4);
  }
  function fmtPrice(id, p) {
    const inst = INSTRUMENTS.find(i => i.id === id);
    return Number(p).toFixed(inst?.pipScale ?? 4);
  }

  function renderTape() {
    tape.innerHTML = '';
    INSTRUMENTS.forEach(inst => {
      const d = tapeData[inst.id] || {};
      const bid = d.bid ?? '—';
      const ask = d.ask ?? '—';
      const last = d.last ?? '—';
      const spread = (d.bid && d.ask)
        ? ((parseFloat(d.ask) - parseFloat(d.bid)) * pipFactor(inst.id)).toFixed(1) + ' pips'
        : '—';
      const dir = d.last && d.prevLast
        ? (d.last > d.prevLast ? '▲' : d.last < d.prevLast ? '▼' : '●')
        : '●';
      const dirColor = d.last && d.prevLast
        ? (d.last > d.prevLast ? colors.up : d.last < d.prevLast ? colors.down : colors.text)
        : colors.text;
      const isSelected = inst.id === selectedId;

      const card = document.createElement('div');
      card.style.cssText = `
        display:flex; flex-direction:column; gap:2px; padding:5px 10px;
        border-radius:6px; cursor:pointer; min-width:130px;
        border:1px solid ${isSelected ? colors.accent : colors.grid};
        background:${isSelected ? colors.accent + '18' : 'transparent'};
        transition:border .15s, background .15s;
      `;
      card.onclick = () => selectInstrument(inst.id);

      const row1 = document.createElement('div');
      row1.style.cssText = 'display:flex; align-items:center; gap:6px;';

      const labelEl = document.createElement('span');
      labelEl.style.cssText = `font-size:11px; font-weight:700; letter-spacing:.04em; color:${colors.text};`;
      labelEl.textContent = inst.label;

      const dirEl = document.createElement('span');
      dirEl.style.cssText = `font-size:13px; color:${dirColor}; margin-left:auto;`;
      dirEl.textContent = dir;

      row1.appendChild(labelEl); row1.appendChild(dirEl);

      const priceEl = document.createElement('div');
      priceEl.style.cssText = `font-size:14px; font-weight:600; color:${dirColor}; font-variant-numeric:tabular-nums;`;
      priceEl.textContent = last !== '—' ? fmtPrice(inst.id, last) : '—';

      const row3 = document.createElement('div');
      row3.style.cssText = 'display:flex; gap:8px; font-size:10px; opacity:0.65;';

      const bidEl = document.createElement('span');
      bidEl.textContent = 'B ' + (bid !== '—' ? fmtPrice(inst.id, bid) : '—');
      const askEl = document.createElement('span');
      askEl.textContent = 'A ' + (ask !== '—' ? fmtPrice(inst.id, ask) : '—');
      const spEl = document.createElement('span');
      spEl.style.marginLeft = 'auto';
      spEl.textContent = spread;

      row3.appendChild(bidEl); row3.appendChild(askEl); row3.appendChild(spEl);
      card.appendChild(row1); card.appendChild(priceEl); card.appendChild(row3);
      tape.appendChild(card);
    });
  }
  renderTape();

  // ── button highlight ──────────────────────────────────────────────────────
  function updateBtnStyles() {
    INSTRUMENTS.forEach(inst => {
      const b = instBtns[inst.id];
      if (b) {
        b.style.background = inst.id === selectedId ? colors.accent : 'transparent';
        b.style.color = inst.id === selectedId ? '#fff' : colors.text;
        b.style.borderColor = inst.id === selectedId ? colors.accent : colors.grid;
      }
    });
  }
  updateBtnStyles();

  // ── REST polling (replaces WebSocket — external WS is CSP-blocked) ────────
  async function pollTicker(id) {
    try {
      const r = await ctx.data.http({ url: `${BASE}/v1/ticker/${id}`, cacheSeconds: 2 });
      if (r.status === 204) {
        if (id === selectedId) showOverlay('SESSION CLOSED — market is outside trading hours');
        return;
      }
      if (r.status !== 200 || !r.data) return;
      const d = r.data;
      const prev = tapeData[id] || {};
      const last = parseFloat(d.last_price);
      tapeData[id] = {
        bid: d.best_bid,
        ask: d.best_ask,
        last: isNaN(last) ? prev.last : last,
        prevLast: prev.last ?? (isNaN(last) ? undefined : last),
      };
      renderTape();
      if (id === selectedId && !isNaN(last) && last > 0) {
        hideOverlay();
        processTick(last, Date.now());
      }
    } catch (_) {}
  }

  // seed immediately
  showOverlay('Connecting…');
  await Promise.all(INSTRUMENTS.map(inst => pollTicker(inst.id)));

  // poll all instruments every 2 s for the tape; every 1 s for the selected
  const tapeInterval = setInterval(() => {
    INSTRUMENTS.forEach(inst => { if (inst.id !== selectedId) pollTicker(inst.id); });
  }, 2_000);

  const chartInterval = setInterval(() => {
    pollTicker(selectedId);
  }, 1_000);

  ctx.onCleanup(() => {
    clearInterval(tapeInterval);
    clearInterval(chartInterval);
  });

  // ── select instrument ─────────────────────────────────────────────────────
  function selectInstrument(id) {
    if (id === selectedId) return;
    selectedId = id;
    ctx.setState({ selectedId });
    ctx.emit('symbol', id);

    // reset candles for new instrument
    candles = [];
    currentCandle = null;
    buildChart();
    updateBtnStyles();
    renderTape();
    showOverlay('Waiting for first tick…');

    // seed from tape if we already have a price
    const d = tapeData[id];
    if (d?.last) {
      hideOverlay();
      processTick(d.last, Date.now());
    }
  }

  // re-fetch tape after resume from off-screen pause
  ctx.onResume(() => {
    INSTRUMENTS.forEach(inst => pollTicker(inst.id));
  });
}
