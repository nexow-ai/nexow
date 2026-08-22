
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  const INSTRUMENTS = [
    { id: 'eur-usd', label: 'EUR/USD', pipScale: 4 },
    { id: 'usd-jpy', label: 'USD/JPY', pipScale: 2 },
    { id: 'xau-usd', label: 'XAU/USD', pipScale: 1 },
    { id: 'xti-usd', label: 'XTI/USD', pipScale: 2 },
  ];

  // ── per-instrument state ──────────────────────────────────────────────────
  const instState = {};
  for (const inst of INSTRUMENTS) {
    instState[inst.id] = {
      candles: [],          // [{time, open, high, low, close}]
      currentBar: null,     // bar being built
      spreadSamples: [],    // rolling spread history (pips)
      lastBid: null,
      lastAsk: null,
      lastDir: 0,           // 1 up, -1 down, 0 flat
      lastPrice: null,
      sessionOpen: null,
    };
  }

  let selectedId = ctx.state.instrument || INSTRUMENTS[0].id;
  let chart = null;
  let candleSeries = null;
  let unsub = null;
  let spreadChart = null;
  let spreadSeries = null;
  let currentSeries = null;

  // ── root layout ───────────────────────────────────────────────────────────
  ctx.mount.innerHTML = '';
  ctx.mount.style.cssText = 'display:flex;flex-direction:column;height:100%;overflow:hidden;background:' + colors.background + ';color:' + colors.text + ';font-family:system-ui,sans-serif;';

  // Header / tape bar
  const header = document.createElement('div');
  header.style.cssText = 'display:flex;align-items:center;gap:8px;padding:8px 12px;flex-shrink:0;border-bottom:1px solid ' + colors.grid + ';flex-wrap:wrap;';

  const title = document.createElement('span');
  title.style.cssText = 'font-weight:700;font-size:13px;margin-right:4px;';
  title.textContent = 'LMAX FX TAPE';
  header.appendChild(title);

  // Instrument selector tabs
  const tabs = {};
  for (const inst of INSTRUMENTS) {
    const tab = document.createElement('button');
    tab.textContent = inst.label;
    tab.style.cssText = `cursor:pointer;border:1px solid ${colors.grid};border-radius:4px;padding:3px 10px;font-size:12px;font-weight:600;background:transparent;color:${colors.text};transition:all .15s;`;
    tab.addEventListener('click', () => selectInstrument(inst.id));
    header.appendChild(tab);
    tabs[inst.id] = tab;
  }

  // Tape row (mini price displays for all 4)
  const tape = document.createElement('div');
  tape.style.cssText = 'display:flex;gap:6px;flex:1;justify-content:flex-end;flex-wrap:wrap;';
  header.appendChild(tape);
  const tapeCards = {};
  for (const inst of INSTRUMENTS) {
    const card = document.createElement('div');
    card.style.cssText = `display:flex;align-items:center;gap:4px;padding:2px 8px;border-radius:4px;border:1px solid ${colors.grid};font-size:11px;cursor:pointer;`;
    card.addEventListener('click', () => selectInstrument(inst.id));
    card.innerHTML = `<span style="color:${colors.text};opacity:.7;">${inst.label}</span><span class="tp" style="font-weight:700;">—</span><span class="td" style="font-size:13px;">·</span>`;
    tape.appendChild(card);
    tapeCards[inst.id] = card;
  }

  ctx.mount.appendChild(header);

  // Chart area
  const chartWrap = document.createElement('div');
  chartWrap.style.cssText = 'flex:1;min-height:0;position:relative;display:flex;flex-direction:column;';

  // Notice bar
  const notice = document.createElement('div');
  notice.style.cssText = `padding:4px 12px;font-size:11px;color:${colors.text};opacity:.6;flex-shrink:0;border-bottom:1px solid ${colors.grid};`;
  notice.textContent = '⏱ Candles build from stream data — no history from LMAX. Chart starts from when this widget opened.';
  chartWrap.appendChild(notice);

  // Price + spread info bar
  const infoBar = document.createElement('div');
  infoBar.style.cssText = `display:flex;align-items:center;gap:16px;padding:5px 12px;flex-shrink:0;font-size:12px;border-bottom:1px solid ${colors.grid};flex-wrap:wrap;`;
  infoBar.innerHTML = `
    <span id="ib-sym" style="font-weight:700;font-size:13px;"></span>
    <span id="ib-price" style="font-size:18px;font-weight:700;"></span>
    <span id="ib-dir" style="font-size:16px;"></span>
    <span style="opacity:.6;">Bid</span><span id="ib-bid"></span>
    <span style="opacity:.6;">Ask</span><span id="ib-ask"></span>
    <span style="opacity:.6;">Spread</span><span id="ib-spread" style="font-weight:600;"></span>
    <span style="opacity:.6;">Avg spread</span><span id="ib-avg"></span>
    <span id="ib-change" style="font-weight:600;"></span>
  `;
  chartWrap.appendChild(infoBar);

  // Spread meter
  const spreadMeter = document.createElement('div');
  spreadMeter.style.cssText = `display:flex;align-items:center;gap:8px;padding:4px 12px;flex-shrink:0;border-bottom:1px solid ${colors.grid};`;
  spreadMeter.innerHTML = `
    <span style="font-size:11px;opacity:.6;white-space:nowrap;">Spread vs avg:</span>
    <div id="sm-track" style="flex:1;height:10px;border-radius:5px;background:${colors.grid};position:relative;overflow:hidden;">
      <div id="sm-avg-line" style="position:absolute;top:0;width:2px;height:100%;background:${colors.text};opacity:.5;"></div>
      <div id="sm-bar" style="position:absolute;left:0;top:0;height:100%;border-radius:5px;background:${colors.accent};transition:width .3s;"></div>
    </div>
    <span id="sm-label" style="font-size:11px;white-space:nowrap;min-width:80px;text-align:right;"></span>
  `;
  chartWrap.appendChild(spreadMeter);

  // Candle chart container
  const candleContainer = document.createElement('div');
  candleContainer.style.cssText = 'flex:1;min-height:0;';
  chartWrap.appendChild(candleContainer);

  ctx.mount.appendChild(chartWrap);

  // ── Lightweight Charts ────────────────────────────────────────────────────
  const { createChart, CandlestickSeries, LineSeries } = await import('https://esm.sh/lightweight-charts@4');

  function buildChart() {
    if (chart) { chart.remove(); chart = null; }
    chart = createChart(candleContainer, {
      layout: { background: { color: colors.background }, textColor: colors.text },
      grid: { vertLines: { color: colors.grid }, horzLines: { color: colors.grid } },
      crosshair: { mode: 1 },
      rightPriceScale: { borderColor: colors.grid },
      timeScale: { borderColor: colors.grid, timeVisible: true, secondsVisible: false },
      width: candleContainer.clientWidth,
      height: candleContainer.clientHeight,
    });
    candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: colors.up, downColor: colors.down,
      borderUpColor: colors.up, borderDownColor: colors.down,
      wickUpColor: colors.up, wickDownColor: colors.down,
    });
  }

  buildChart();

  const ro = new ResizeObserver(() => {
    if (chart) chart.applyOptions({ width: candleContainer.clientWidth, height: candleContainer.clientHeight });
  });
  ro.observe(candleContainer);
  ctx.onCleanup(() => ro.disconnect());

  ctx.onThemeChange((t) => {
    if (chart) chart.applyOptions({
      layout: { background: { color: t.colors.background }, textColor: t.colors.text },
      grid: { vertLines: { color: t.colors.grid }, horzLines: { color: t.colors.grid } },
    });
  });

  // ── helpers ───────────────────────────────────────────────────────────────
  function pipSize(instId) {
    return INSTRUMENTS.find(i => i.id === instId)?.pipScale ?? 4;
  }

  function toPips(spread, instId) {
    const ps = pipSize(instId);
    // 1 pip = 10^-ps; spread in pips = spread * 10^ps
    return +(spread * Math.pow(10, ps)).toFixed(2);
  }

  function fmtPrice(v, instId) {
    const ps = pipSize(instId);
    const extra = instId === 'xau-usd' ? 2 : (ps === 2 ? 3 : 5);
    return parseFloat(v).toFixed(extra);
  }

  function floorToMinute(ts) {
    return Math.floor(ts / 60) * 60;
  }

  function updateInfoBar(instId) {
    const st = instState[instId];
    const inst = INSTRUMENTS.find(i => i.id === instId);
    document.getElementById('ib-sym').textContent = inst.label;

    const price = st.lastPrice;
    if (price == null) {
      document.getElementById('ib-price').textContent = '—';
      document.getElementById('ib-dir').textContent = '';
      document.getElementById('ib-bid').textContent = '—';
      document.getElementById('ib-ask').textContent = '—';
      document.getElementById('ib-spread').textContent = '—';
      document.getElementById('ib-avg').textContent = '—';
      document.getElementById('ib-change').textContent = '';
      return;
    }

    const priceEl = document.getElementById('ib-price');
    priceEl.textContent = fmtPrice(price, instId);
    priceEl.style.color = st.lastDir > 0 ? colors.up : st.lastDir < 0 ? colors.down : colors.text;

    document.getElementById('ib-dir').textContent = st.lastDir > 0 ? '▲' : st.lastDir < 0 ? '▼' : '·';
    document.getElementById('ib-dir').style.color = st.lastDir > 0 ? colors.up : st.lastDir < 0 ? colors.down : colors.text;

    document.getElementById('ib-bid').textContent = st.lastBid != null ? fmtPrice(st.lastBid, instId) : '—';
    document.getElementById('ib-ask').textContent = st.lastAsk != null ? fmtPrice(st.lastAsk, instId) : '—';

    // Spread
    if (st.lastBid != null && st.lastAsk != null) {
      const rawSpread = parseFloat(st.lastAsk) - parseFloat(st.lastBid);
      const pips = toPips(rawSpread, instId);
      const samples = st.spreadSamples;
      const avg = samples.length ? +(samples.reduce((a, b) => a + b, 0) / samples.length).toFixed(2) : pips;

      document.getElementById('ib-spread').textContent = pips.toFixed(2) + ' pips';
      document.getElementById('ib-avg').textContent = avg.toFixed(2) + ' pips';

      // Spread vs avg info
      const ratio = avg > 0 ? pips / avg : 1;
      const isWide = ratio > 1.15;
      document.getElementById('ib-spread').style.color = isWide ? colors.down : colors.up;

      // Spread meter bar
      const smBar = document.getElementById('sm-bar');
      const smLabel = document.getElementById('sm-label');
      const smAvgLine = document.getElementById('sm-avg-line');

      // The track represents 0 to 3× avg; avg sits at 33%
      const maxPips = avg * 3;
      const fillPct = Math.min((pips / maxPips) * 100, 100);
      const avgPct = Math.min((1 / 3) * 100, 100); // avg always at 33%
      smBar.style.width = fillPct + '%';
      smBar.style.background = isWide ? colors.down : colors.up;
      smAvgLine.style.left = avgPct + '%';
      smLabel.textContent = `${pips.toFixed(2)} / avg ${avg.toFixed(2)} pips`;
      smLabel.style.color = isWide ? colors.down : colors.up;
    } else {
      document.getElementById('ib-spread').textContent = '—';
      document.getElementById('ib-avg').textContent = '—';
    }

    // Session change
    if (st.sessionOpen != null) {
      const chg = ((parseFloat(price) - parseFloat(st.sessionOpen)) / parseFloat(st.sessionOpen)) * 100;
      const chgEl = document.getElementById('ib-change');
      chgEl.textContent = (chg >= 0 ? '+' : '') + chg.toFixed(3) + '%';
      chgEl.style.color = chg >= 0 ? colors.up : colors.down;
    }
  }

  function updateTapeCard(instId) {
    const st = instState[instId];
    const card = tapeCards[instId];
    const tp = card.querySelector('.tp');
    const td = card.querySelector('.td');
    if (st.lastPrice != null) {
      tp.textContent = fmtPrice(st.lastPrice, instId);
      tp.style.color = st.lastDir > 0 ? colors.up : st.lastDir < 0 ? colors.down : colors.text;
      td.textContent = st.lastDir > 0 ? '▲' : st.lastDir < 0 ? '▼' : '·';
      td.style.color = tp.style.color;
    }
  }

  function updateSelectedTab() {
    for (const inst of INSTRUMENTS) {
      const tab = tabs[inst.id];
      if (inst.id === selectedId) {
        tab.style.background = colors.accent;
        tab.style.color = '#fff';
        tab.style.borderColor = colors.accent;
      } else {
        tab.style.background = 'transparent';
        tab.style.color = colors.text;
        tab.style.borderColor = colors.grid;
      }
    }
  }

  function renderCandlesForSelected() {
    const st = instState[selectedId];
    const bars = [...st.candles];
    if (st.currentBar) bars.push({ ...st.currentBar });
    if (candleSeries) {
      candleSeries.setData(bars.length ? bars : []);
      if (bars.length) chart.timeScale().fitContent();
    }
  }

  function onTick(instId, bid, ask, price, ts) {
    const st = instState[instId];
    const prev = st.lastPrice;
    st.lastBid = bid;
    st.lastAsk = ask;
    st.lastPrice = price;
    st.lastDir = prev == null ? 0 : parseFloat(price) > parseFloat(prev) ? 1 : parseFloat(price) < parseFloat(prev) ? -1 : 0;

    // Record spread sample
    if (bid != null && ask != null) {
      const rawSpread = parseFloat(ask) - parseFloat(bid);
      const pips = toPips(rawSpread, instId);
      st.spreadSamples.push(pips);
      if (st.spreadSamples.length > 5000) st.spreadSamples.shift(); // cap memory
    }

    // Build 1m candle
    const barTime = floorToMinute(ts);
    if (!st.currentBar || st.currentBar.time < barTime) {
      if (st.currentBar) {
        st.candles.push({ ...st.currentBar });
        if (st.candles.length > 500) st.candles.shift();
      }
      st.currentBar = { time: barTime, open: price, high: price, low: price, close: price };
    } else {
      const cb = st.currentBar;
      cb.close = price;
      if (parseFloat(price) > parseFloat(cb.high)) cb.high = price;
      if (parseFloat(price) < parseFloat(cb.low)) cb.low = price;
    }

    updateTapeCard(instId);

    if (instId === selectedId) {
      updateInfoBar(instId);
      renderCandlesForSelected();
    }
  }

  // ── Subscribe to all instruments ──────────────────────────────────────────
  const unsubs = [];

  async function subscribeAll() {
    for (const inst of INSTRUMENTS) {
      // Seed price via history (single bar)
      try {
        const seed = await ctx.data.history({ symbol: inst.id, interval: '1m', limit: 1, provider: 'lmax' });
        if (seed && seed.length) {
          const s = seed[0];
          instState[inst.id].lastPrice = s.close;
          instState[inst.id].sessionOpen = s.open;
          instState[inst.id].currentBar = {
            time: floorToMinute(s.time),
            open: s.open, high: s.high, low: s.low, close: s.close,
          };
          updateTapeCard(inst.id);
          if (inst.id === selectedId) {
            updateInfoBar(inst.id);
            renderCandlesForSelected();
          }
        }
      } catch (e) {
        // Session closed or unknown — show placeholder
        if (inst.id === selectedId) {
          document.getElementById('ib-sym').textContent = inst.label;
          document.getElementById('ib-price').textContent = 'Session closed';
        }
      }

      // Live ticks
      const u = ctx.data.subscribe({ symbol: inst.id, interval: '1m', provider: 'lmax' }, (candle) => {
        const ts = candle.time; // unix seconds
        const price = candle.close;
        // bid/ask not directly in candle but LMAX synthesises from ticker
        // use open as approx bid, close as ask proxy (not perfect, but spread shown from ticker)
        onTick(inst.id, null, null, price, ts);
      });
      unsubs.push(u);
    }
  }

  // Also poll REST ticker for bid/ask/spread data (every 2s per instrument, staggered)
  const pollIntervals = [];

  async function pollTicker(instId) {
    try {
      const res = await ctx.data.http({
        url: `https://public-data-api.london-demo.lmax.com/v1/ticker/${instId}`,
        cacheSeconds: 0,
      });
      if (res.status === 200 && res.data) {
        const d = res.data;
        const bid = d.best_bid;
        const ask = d.best_ask;
        const price = d.last_price || ((parseFloat(bid) + parseFloat(ask)) / 2).toString();
        const ts = d.timestamp ? Math.floor(d.timestamp / 1000) : Math.floor(Date.now() / 1000);
        if (!instState[instId].sessionOpen && d.session_open) {
          instState[instId].sessionOpen = d.session_open;
        }
        onTick(instId, bid, ask, price, ts);
      }
    } catch (_) {}
  }

  // Stagger polls so we don't burst
  for (let i = 0; i < INSTRUMENTS.length; i++) {
    const instId = INSTRUMENTS[i].id;
    // Initial poll offset
    setTimeout(() => {
      pollTicker(instId);
      const iv = setInterval(() => pollTicker(instId), 2000);
      pollIntervals.push(iv);
    }, i * 500);
  }

  await subscribeAll();

  ctx.onCleanup(() => {
    unsubs.forEach(u => { try { u(); } catch (_) {} });
    pollIntervals.forEach(iv => clearInterval(iv));
    if (chart) { chart.remove(); chart = null; }
  });

  // ── Instrument selection ───────────────────────────────────────────────────
  function selectInstrument(id) {
    selectedId = id;
    ctx.setState({ instrument: id });
    updateSelectedTab();
    updateInfoBar(id);
    renderCandlesForSelected();
    ctx.emit('symbol', id);
  }

  updateSelectedTab();
  updateInfoBar(selectedId);
  renderCandlesForSelected();
}
