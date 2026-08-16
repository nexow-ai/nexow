
export async function render(ctx) {
  const { background, text, grid, up, down, accent } = ctx.theme.colors;
  const dark = ctx.theme.dark;

  const INSTRUMENTS = [
    { id: 'eur-usd', label: 'EUR/USD', pipMul: 10000 },
    { id: 'usd-jpy', label: 'USD/JPY', pipMul: 100 },
    { id: 'xau-usd', label: 'XAU/USD', pipMul: 10 },
    { id: 'xti-usd', label: 'XTI/USD', pipMul: 100 },
  ];

  const INTERVAL_MS = 60_000;

  // ── persisted state ──────────────────────────────────────────────────────────
  let selectedId = ctx.state.symbol || 'eur-usd';

  // ── candle store (per instrument) ───────────────────────────────────────────
  const candleMap = {};
  INSTRUMENTS.forEach(i => { candleMap[i.id] = []; });

  // ── live ticker map ──────────────────────────────────────────────────────────
  const tickerMap = {};   // id -> { bid, ask, last, open, high, low }
  INSTRUMENTS.forEach(i => { tickerMap[i.id] = null; });

  // ── DOM ──────────────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `display:flex;flex-direction:column;height:100%;background:${background};color:${text};font-family:system-ui,sans-serif;overflow:hidden;`;

  // header
  const header = document.createElement('div');
  header.style.cssText = `display:flex;align-items:center;gap:8px;padding:10px 14px 6px;flex-shrink:0;`;

  const titleEl = document.createElement('span');
  titleEl.style.cssText = `font-weight:700;font-size:15px;color:${accent};margin-right:6px;`;
  titleEl.textContent = 'LMAX Live';

  const tabs = document.createElement('div');
  tabs.style.cssText = `display:flex;gap:4px;flex:1;`;

  const notice = document.createElement('div');
  notice.style.cssText = `font-size:10px;color:${text}55;margin-left:auto;white-space:nowrap;`;
  notice.textContent = '1-min candles · live from open';

  header.appendChild(titleEl);
  header.appendChild(tabs);
  header.appendChild(notice);

  // instrument buttons
  INSTRUMENTS.forEach(inst => {
    const btn = document.createElement('button');
    btn.dataset.id = inst.id;
    btn.textContent = inst.label;
    btn.style.cssText = `border:none;border-radius:6px;padding:4px 10px;font-size:12px;font-weight:600;cursor:pointer;transition:background .15s,color .15s;`;
    btn.addEventListener('click', () => {
      selectedId = inst.id;
      ctx.setState({ symbol: selectedId });
      ctx.emit('symbol', selectedId);
      updateTabs();
      drawChart();
      updateInfoBar();
    });
    tabs.appendChild(btn);
  });

  function updateTabs() {
    tabs.querySelectorAll('button').forEach(btn => {
      const active = btn.dataset.id === selectedId;
      btn.style.background = active ? accent : (dark ? '#ffffff18' : '#00000010');
      btn.style.color = active ? '#fff' : text;
    });
  }
  updateTabs();

  // info bar
  const infoBar = document.createElement('div');
  infoBar.style.cssText = `display:flex;gap:20px;align-items:baseline;padding:4px 14px 8px;flex-shrink:0;`;

  const priceEl = document.createElement('span');
  priceEl.style.cssText = `font-size:26px;font-weight:700;font-variant-numeric:tabular-nums;transition:color .3s;`;

  const dirEl = document.createElement('span');
  dirEl.style.cssText = `font-size:18px;font-weight:700;`;

  const spreadEl = document.createElement('span');
  spreadEl.style.cssText = `font-size:12px;color:${text}99;`;

  const changeEl = document.createElement('span');
  changeEl.style.cssText = `font-size:12px;font-weight:600;`;

  const sessionEl = document.createElement('span');
  sessionEl.style.cssText = `font-size:11px;color:${text}66;margin-left:auto;`;

  infoBar.append(priceEl, dirEl, spreadEl, changeEl, sessionEl);

  // chart container
  const chartWrap = document.createElement('div');
  chartWrap.style.cssText = `flex:1;min-height:0;position:relative;padding:0 14px 10px;`;

  const canvas = document.createElement('canvas');
  canvas.style.cssText = `width:100%;height:100%;display:block;`;
  chartWrap.appendChild(canvas);

  // empty state
  const emptyMsg = document.createElement('div');
  emptyMsg.style.cssText = `position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;pointer-events:none;`;
  emptyMsg.innerHTML = `
    <div style="font-size:28px;opacity:.3">📈</div>
    <div style="font-size:13px;color:${text}88;text-align:center;">Waiting for ticks…<br><span style="font-size:11px;opacity:.7">Candles build live from the stream.<br>No historical data — chart starts when widget opens.</span></div>
  `;
  chartWrap.appendChild(emptyMsg);

  ctx.mount.append(header, infoBar, chartWrap);

  // status bar
  const statusBar = document.createElement('div');
  statusBar.style.cssText = `font-size:10px;color:${text}55;padding:4px 14px;flex-shrink:0;text-align:right;`;
  statusBar.textContent = 'Connecting…';
  ctx.mount.appendChild(statusBar);

  // ── helpers ──────────────────────────────────────────────────────────────────
  function instrOf(id) { return INSTRUMENTS.find(i => i.id === id); }

  function fmtPrice(p, id) {
    if (isNaN(p)) return '—';
    if (id === 'xau-usd' || id === 'xti-usd') return p.toFixed(2);
    if (id === 'usd-jpy') return p.toFixed(3);
    return p.toFixed(5);
  }

  function calcSpreadPips(bid, ask, id) {
    const inst = instrOf(id);
    if (!inst || isNaN(bid) || isNaN(ask)) return '—';
    return ((ask - bid) * inst.pipMul).toFixed(1);
  }

  // ── candle engine ────────────────────────────────────────────────────────────
  const currentBar = {};

  function floorMinute(ms) { return Math.floor(ms / INTERVAL_MS) * INTERVAL_MS; }

  function processTick(id, price, ts) {
    if (!isFinite(price) || price <= 0) return;
    const t = floorMinute(ts);
    const bars = candleMap[id];

    if (!currentBar[id] || currentBar[id].time !== t) {
      if (currentBar[id]) {
        bars.push({ ...currentBar[id] });
        while (bars.length > 120) bars.shift();
      }
      currentBar[id] = { time: t, open: price, high: price, low: price, close: price };
    } else {
      const b = currentBar[id];
      b.high = Math.max(b.high, price);
      b.low = Math.min(b.low, price);
      b.close = price;
    }
  }

  // ── chart drawing ────────────────────────────────────────────────────────────
  function drawChart() {
    const id = selectedId;
    const bars = [...candleMap[id]];
    if (currentBar[id]) bars.push({ ...currentBar[id] });

    const W = canvas.width;
    const H = canvas.height;
    const g = canvas.getContext('2d');
    g.clearRect(0, 0, W, H);

    if (bars.length < 2) {
      emptyMsg.style.display = 'flex';
      return;
    }
    emptyMsg.style.display = 'none';

    const PAD = { top: 12, right: 60, bottom: 28, left: 8 };
    const CW = W - PAD.left - PAD.right;
    const CH = H - PAD.top - PAD.bottom;
    if (CW <= 0 || CH <= 0) return;

    const n = bars.length;
    const barW = Math.max(2, Math.min(16, Math.floor(CW / n) - 1));
    const gap = Math.floor(CW / n);

    const prices = bars.flatMap(b => [b.high, b.low]);
    let minP = Math.min(...prices), maxP = Math.max(...prices);
    const pad = (maxP - minP) * 0.08 || 0.001;
    minP -= pad; maxP += pad;
    const priceRange = maxP - minP;

    function px(price) { return PAD.top + CH - ((price - minP) / priceRange) * CH; }
    function bx(i) { return PAD.left + i * gap + gap / 2; }

    // grid lines
    const gridCount = 4;
    g.strokeStyle = grid + '55';
    g.lineWidth = 1;
    g.setLineDash([3, 4]);
    for (let i = 0; i <= gridCount; i++) {
      const price = minP + (priceRange * i) / gridCount;
      const y = px(price);
      g.beginPath(); g.moveTo(PAD.left, y); g.lineTo(W - PAD.right, y); g.stroke();
      g.fillStyle = text + '88';
      g.font = '10px system-ui';
      g.textAlign = 'left';
      g.fillText(fmtPrice(price, id), W - PAD.right + 4, y + 3);
    }
    g.setLineDash([]);

    // candles
    bars.forEach((b, i) => {
      const x = bx(i);
      const isUp = b.close >= b.open;
      const color = isUp ? up : down;
      const candleTop = px(Math.max(b.open, b.close));
      const candleBot = px(Math.min(b.open, b.close));
      const bodyH = Math.max(1, candleBot - candleTop);

      g.strokeStyle = color;
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(x, px(b.high));
      g.lineTo(x, px(b.low));
      g.stroke();

      g.fillStyle = color;
      g.fillRect(x - barW / 2, candleTop, barW, bodyH);
    });

    // time labels
    g.fillStyle = text + '66';
    g.font = '9px system-ui';
    g.textAlign = 'center';
    const step = Math.max(1, Math.floor(n / 6));
    bars.forEach((b, i) => {
      if (i % step !== 0) return;
      const d = new Date(b.time);
      const label = d.getUTCHours().toString().padStart(2, '0') + ':' + d.getUTCMinutes().toString().padStart(2, '0');
      g.fillText(label, bx(i), H - PAD.bottom + 12);
    });

    // current price line
    const cur = currentBar[id] || bars[bars.length - 1];
    const lineY = px(cur.close);
    g.strokeStyle = accent + 'aa';
    g.lineWidth = 1;
    g.setLineDash([4, 3]);
    g.beginPath(); g.moveTo(PAD.left, lineY); g.lineTo(W - PAD.right, lineY); g.stroke();
    g.setLineDash([]);
  }

  // ── canvas resize ────────────────────────────────────────────────────────────
  function resizeCanvas() {
    const rect = chartWrap.getBoundingClientRect();
    canvas.width = rect.width;
    canvas.height = rect.height;
    drawChart();
  }
  const ro = new ResizeObserver(resizeCanvas);
  ro.observe(chartWrap);
  ctx.onCleanup(() => ro.disconnect());

  // ── info bar update ──────────────────────────────────────────────────────────
  const lastPrice = {};

  function updateInfoBar() {
    const id = selectedId;
    const tick = tickerMap[id];
    if (!tick) {
      priceEl.textContent = '—';
      dirEl.textContent = '';
      spreadEl.textContent = '';
      changeEl.textContent = '';
      sessionEl.textContent = 'awaiting data';
      return;
    }

    const { bid, ask, last, open, high, low } = tick;
    const prev = lastPrice[id];
    const dir = prev == null ? '' : last > prev ? '▲' : last < prev ? '▼' : '';
    const dirColor = prev == null ? text : last > prev ? up : last < prev ? down : text;
    lastPrice[id] = last;

    const chg = open ? ((last - open) / open) * 100 : 0;
    const spread = calcSpreadPips(bid, ask, id);

    priceEl.textContent = fmtPrice(last, id);
    priceEl.style.color = dirColor;
    dirEl.textContent = dir;
    dirEl.style.color = dirColor;
    spreadEl.textContent = `  Spread ${spread} pips`;
    changeEl.textContent = (chg >= 0 ? '+' : '') + chg.toFixed(3) + '%';
    changeEl.style.color = chg >= 0 ? up : down;
    sessionEl.textContent = `Hi ${fmtPrice(high, id)}  Lo ${fmtPrice(low, id)}`;

    setTimeout(() => { priceEl.style.color = text; dirEl.style.color = text; }, 800);
  }

  // ── subscribe to all instruments via ctx.data.subscribe ─────────────────────
  // ctx.data.subscribe uses the LMAX connector which synthesises ticks from the
  // TICKER WebSocket internally — we never open a WebSocket directly.
  const unsubs = [];

  function subscribeInstrument(inst) {
    const unsub = ctx.data.subscribe(
      { symbol: inst.id, interval: '1m', provider: 'lmax' },
      (candle) => {
        // The connector delivers the live/updating candle for the current minute.
        // Use it to update our ticker map and candle engine.
        const last = candle.close;
        const ts = candle.time * 1000; // candle.time is unix seconds

        // Update ticker display data
        tickerMap[inst.id] = {
          bid: candle.low,   // best approximation from candle fields
          ask: candle.high,
          last,
          open: tickerMap[inst.id]?.open ?? candle.open,
          high: Math.max(tickerMap[inst.id]?.high ?? candle.high, candle.high),
          low: tickerMap[inst.id]?.low == null ? candle.low : Math.min(tickerMap[inst.id].low, candle.low),
        };

        processTick(inst.id, last, ts);

        if (inst.id === selectedId) {
          updateInfoBar();
          drawChart();
        }
      }
    );
    unsubs.push(unsub);
  }

  ctx.onCleanup(() => unsubs.forEach(u => { try { u(); } catch(_) {} }));

  // ── seed with history (single seed bar from connector) ───────────────────────
  priceEl.textContent = '…';
  statusBar.textContent = 'Seeding…';

  let seeded = 0;
  for (const inst of INSTRUMENTS) {
    try {
      const candles = await ctx.data.history({ symbol: inst.id, interval: '1m', limit: 1, provider: 'lmax' });
      if (candles && candles.length > 0) {
        const c = candles[candles.length - 1];
        const mid = (c.open + c.close) / 2;
        tickerMap[inst.id] = {
          bid: c.low,
          ask: c.high,
          last: c.close,
          open: c.open,
          high: c.high,
          low: c.low,
        };
        processTick(inst.id, c.close, c.time * 1000);
        seeded++;
      }
    } catch (e) {
      // session closed or unknown instrument — proceed gracefully
      if (String(e).toLowerCase().includes('session')) {
        statusBar.textContent = '⚠ Market session closed — prices will appear when markets open';
      }
    }
  }

  // Start subscriptions for all instruments
  INSTRUMENTS.forEach(subscribeInstrument);

  updateTabs();
  updateInfoBar();
  drawChart();

  if (seeded > 0) {
    statusBar.textContent = `Live · ${new Date().toLocaleTimeString()} · candles from stream only`;
  } else {
    statusBar.textContent = `Subscribed · waiting for first ticks…`;
  }

  // listen for symbol changes from wired widgets
  const offSym = ctx.on('symbol', s => {
    const found = INSTRUMENTS.find(i => i.id === s || i.label === s);
    if (found && found.id !== selectedId) {
      selectedId = found.id;
      ctx.setState({ symbol: selectedId });
      updateTabs();
      drawChart();
      updateInfoBar();
    }
  });
  ctx.onCleanup(offSym);

  // periodic chart refresh for live current-bar animation
  const refreshTimer = setInterval(() => {
    drawChart();
    updateInfoBar();
  }, 5000);
  ctx.onCleanup(() => clearInterval(refreshTimer));

  const offTheme = ctx.onThemeChange(() => { drawChart(); });
  ctx.onCleanup(offTheme);

  const offResume = ctx.onResume(() => {
    updateInfoBar();
    drawChart();
  });
  ctx.onCleanup(offResume);
}
