
import { createChart, CrosshairMode, LineStyle } from 'https://esm.sh/lightweight-charts@4';

// ── constants ────────────────────────────────────────────────────────────────
const BASE = 'https://public-data-api.london-demo.lmax.com';
const DEFAULT_INSTRUMENTS = ['eur-usd', 'usd-jpy', 'xau-usd', 'xti-usd', 'uk100'];
const CANDLE_LIMIT = 480; // 8 hours of 1-min bars max
const SPREAD_HISTORY = 300; // rolling spread window (samples)
const POLL_MS = 3000; // session-closed poll interval
const RECONNECT_DELAY = 4000;

// Next FX session open from a given UTC Date (Mon 21:00 UTC = Sydney open, effectively)
function nextSessionOpen(from) {
  const d = new Date(from);
  const day = d.getUTCDay(); // 0=Sun,6=Sat
  // Weekend: Sat after 21:00 UTC or all day Sun → next Mon 21:00 UTC
  // We aim for Mon 21:00 UTC as the conventional FX week open
  const msSinceMidnightUTC = (d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds()) * 1000 + d.getUTCMilliseconds();
  const monTarget = new Date(d);
  // Find next Monday 21:00 UTC
  let daysToMon = (1 - day + 7) % 7; // days until next Monday
  if (day === 1 && msSinceMidnightUTC < 21 * 3600000) {
    daysToMon = 0; // today is Monday and we're before 21:00
  } else if (day === 5 && msSinceMidnightUTC >= 21 * 3600000) {
    // Friday after 21:00 -> Mon
    daysToMon = 3;
  } else if (day === 6) {
    daysToMon = 2;
  } else if (day === 0) {
    daysToMon = 1;
  } else if (day === 1 && msSinceMidnightUTC >= 21 * 3600000) {
    daysToMon = 7; // next Monday
  } else {
    // Weekday but session closed (e.g. holiday) - just try 1 hour from now
    return new Date(d.getTime() + 3600000);
  }
  monTarget.setUTCDate(d.getUTCDate() + daysToMon);
  monTarget.setUTCHours(21, 0, 0, 0);
  return monTarget;
}

function fmtCountdown(ms) {
  if (ms <= 0) return 'any moment';
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function fmtTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  return d.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });
}

function pipSize(id) {
  if (id === 'usd-jpy') return 0.01;
  if (id === 'xau-usd') return 0.1;
  if (id === 'xti-usd') return 0.01;
  if (id === 'uk100') return 1;
  return 0.0001;
}

function fmtPrice(id, p) {
  if (!p || isNaN(p)) return '—';
  if (id === 'usd-jpy') return p.toFixed(3);
  if (id === 'xau-usd') return p.toFixed(2);
  if (id === 'xti-usd') return p.toFixed(3);
  if (id === 'uk100') return p.toFixed(1);
  return p.toFixed(5);
}

function fmtSpread(id, spread) {
  if (!spread || isNaN(spread)) return '—';
  const pip = pipSize(id);
  return (spread / pip).toFixed(1);
}

export async function render(ctx) {
  const { colors, dark } = ctx.theme;
  const mount = ctx.mount;

  // ── restore persisted state ────────────────────────────────────────────────
  const savedInstruments = await ctx.store.get('instruments');
  const savedSelected = await ctx.store.get('selected');
  const savedLastPrices = await ctx.store.get('lastPrices');
  const savedLastSpreads = await ctx.store.get('lastSpreads');
  const savedLastTs = await ctx.store.get('lastTimestamps');

  let chosenInstruments = savedInstruments?.value ?? ['eur-usd', 'usd-jpy', 'xau-usd', 'xti-usd'];
  let selectedId = savedSelected?.value ?? chosenInstruments[0];
  if (!chosenInstruments.includes(selectedId)) selectedId = chosenInstruments[0];

  // Last-seen prices/spreads (survive reload, shown during closed session)
  let lastPrices = savedLastPrices?.value ?? {};       // { instrId: price }
  let lastSpreads = savedLastSpreads?.value ?? {};      // { instrId: spread }
  let lastTimestamps = savedLastTs?.value ?? {};        // { instrId: isoString }

  // ── runtime state ──────────────────────────────────────────────────────────
  let allInstruments = [];   // from /v1/instruments
  let sessionClosed = false;
  let sessionClosedSince = null;
  let unsub = null;
  let pollTimer = null;
  let countdownTimer = null;
  let reconnectTimer = null;
  let chartInstance = null;
  let candleSeries = null;
  let candles = [];           // { time, open, high, low, close }[]
  let currentCandle = null;
  let tapeData = {};          // { instrId: { bid, ask, last, dir, sessionOpen } }
  let spreadHistory = {};     // { instrId: number[] }

  // ── styles ─────────────────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { background: ${colors.background}; }
    #root {
      display: flex; flex-direction: column; height: 100%; width: 100%;
      background: ${colors.background}; color: ${colors.text};
      font-family: system-ui, -apple-system, sans-serif; overflow: hidden;
    }
    #header {
      display: flex; align-items: center; gap: 8px; padding: 8px 10px;
      border-bottom: 1px solid ${colors.grid}; flex-shrink: 0; flex-wrap: wrap;
    }
    #header h2 { font-size: 13px; font-weight: 600; letter-spacing: .03em; flex: 1; white-space: nowrap; }
    #status-dot { width: 8px; height: 8px; border-radius: 50%; background: #888; flex-shrink: 0; }
    #status-dot.live { background: #22c55e; box-shadow: 0 0 6px #22c55e88; }
    #status-dot.closed { background: #f59e0b; }
    #status-dot.reconnecting { background: #3b82f6; animation: pulse 1s infinite; }
    @keyframes pulse { 0%,100% { opacity: 1 } 50% { opacity: .4 } }
    #status-label { font-size: 11px; color: ${colors.text}88; }
    #manage-btn {
      font-size: 11px; padding: 3px 8px; border-radius: 4px; cursor: pointer;
      background: ${colors.grid}; color: ${colors.text}; border: none;
    }
    #tape {
      display: flex; gap: 6px; padding: 8px 10px; flex-shrink: 0;
      overflow-x: auto; border-bottom: 1px solid ${colors.grid};
    }
    .tile {
      flex: 0 0 auto; min-width: 130px; padding: 8px 10px; border-radius: 6px;
      background: ${dark ? '#ffffff0d' : '#0000000a'}; cursor: pointer;
      border: 1.5px solid transparent; transition: border-color .15s;
      position: relative;
    }
    .tile.selected { border-color: ${colors.accent}; }
    .tile.flash-up { animation: flashUp .4s ease-out; }
    .tile.flash-dn { animation: flashDn .4s ease-out; }
    @keyframes flashUp { 0% { background: ${colors.up}33 } 100% { background: ${dark ? '#ffffff0d' : '#0000000a'} } }
    @keyframes flashDn { 0% { background: ${colors.down}33 } 100% { background: ${dark ? '#ffffff0d' : '#0000000a'} } }
    .tile-sym { font-size: 11px; font-weight: 600; color: ${colors.text}99; margin-bottom: 3px; }
    .tile-price { font-size: 17px; font-weight: 700; letter-spacing: .01em; line-height: 1; }
    .tile-price.up { color: ${colors.up}; }
    .tile-price.dn { color: ${colors.down}; }
    .tile-price.stale { color: ${colors.text}66; font-size: 14px; }
    .tile-meta { font-size: 10px; color: ${colors.text}66; margin-top: 3px; display: flex; gap: 6px; flex-wrap: wrap; }
    .tile-stale-ts { font-size: 9px; color: ${colors.text}44; margin-top: 2px; }
    #chart-area { flex: 1; display: flex; flex-direction: column; min-height: 0; }
    #chart-header {
      display: flex; align-items: center; gap: 10px; padding: 6px 10px;
      font-size: 12px; border-bottom: 1px solid ${colors.grid}; flex-shrink: 0;
      flex-wrap: wrap;
    }
    #chart-title { font-weight: 600; }
    #chart-notice { font-size: 10px; color: ${colors.text}55; font-style: italic; }
    #chart-spread {
      margin-left: auto; font-size: 11px; color: ${colors.text}88;
      display: flex; gap: 8px; align-items: center;
    }
    .spread-bar-wrap { display: flex; align-items: center; gap: 4px; }
    .spread-bar-bg { width: 60px; height: 5px; border-radius: 3px; background: ${colors.grid}; overflow: hidden; }
    .spread-bar-fill { height: 100%; border-radius: 3px; transition: width .3s; }
    #chart-div { flex: 1; min-height: 0; }
    #closed-panel {
      display: none; flex-direction: column; align-items: center; justify-content: center;
      flex: 1; gap: 14px; padding: 20px; text-align: center;
    }
    #closed-panel.visible { display: flex; }
    .closed-title { font-size: 15px; font-weight: 600; color: ${colors.text}; }
    .closed-reason { font-size: 12px; color: ${colors.text}77; max-width: 340px; line-height: 1.5; }
    .closed-countdown { font-size: 22px; font-weight: 700; color: ${colors.accent}; letter-spacing: .02em; }
    .closed-countdown-label { font-size: 11px; color: ${colors.text}55; }
    #last-prices-grid {
      display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr));
      gap: 8px; width: 100%; max-width: 560px;
    }
    .lp-card {
      background: ${dark ? '#ffffff0a' : '#00000008'}; border-radius: 6px; padding: 8px 10px;
      text-align: left;
    }
    .lp-sym { font-size: 10px; font-weight: 600; color: ${colors.text}77; margin-bottom: 2px; }
    .lp-price { font-size: 16px; font-weight: 700; color: ${colors.text}; }
    .lp-spread { font-size: 10px; color: ${colors.text}55; }
    .lp-ts { font-size: 9px; color: ${colors.text}33; margin-top: 2px; }
    #manage-modal {
      display: none; position: absolute; inset: 0; background: ${colors.background}ee;
      z-index: 99; flex-direction: column; align-items: center; justify-content: center; gap: 12px;
    }
    #manage-modal.open { display: flex; }
    .modal-box {
      background: ${dark ? '#1e1e2e' : '#fff'}; border: 1px solid ${colors.grid};
      border-radius: 10px; padding: 18px; width: 280px; max-width: 95%;
    }
    .modal-box h3 { font-size: 14px; font-weight: 600; margin-bottom: 12px; }
    .instr-check { display: flex; align-items: center; gap: 8px; padding: 6px 4px; cursor: pointer; font-size: 13px; }
    .instr-check input { cursor: pointer; accent-color: ${colors.accent}; }
    .modal-actions { display: flex; gap: 8px; margin-top: 14px; }
    .modal-btn {
      flex: 1; padding: 7px; border-radius: 6px; border: none; cursor: pointer; font-size: 13px;
      font-weight: 600;
    }
    .modal-btn.primary { background: ${colors.accent}; color: #fff; }
    .modal-btn.secondary { background: ${colors.grid}; color: ${colors.text}; }
  `;
  document.head.appendChild(style);

  // ── DOM ────────────────────────────────────────────────────────────────────
  mount.style.cssText = 'position:relative;height:100%;width:100%;overflow:hidden;';
  mount.innerHTML = `
    <div id="root">
      <div id="header">
        <span id="status-dot"></span>
        <h2>LMAX Live Tape</h2>
        <span id="status-label">Connecting…</span>
        <button id="manage-btn">⚙ Instruments</button>
      </div>
      <div id="tape"></div>
      <div id="chart-area">
        <div id="chart-header">
          <span id="chart-title">—</span>
          <span id="chart-notice">Chart builds from connection time — no historical candles</span>
          <div id="chart-spread"></div>
        </div>
        <div id="chart-div"></div>
        <div id="closed-panel">
          <div class="closed-title">FX Session Closed</div>
          <div class="closed-reason">LMAX FX, metals and indices pause every weekend (Fri ~21:00 UTC → Mon ~21:00 UTC). No live tape during this time.</div>
          <div>
            <div class="closed-countdown" id="countdown">—</div>
            <div class="closed-countdown-label">until next session open (approx.)</div>
          </div>
          <div id="last-prices-grid"></div>
        </div>
      </div>
      <div id="manage-modal">
        <div class="modal-box">
          <h3>Choose instruments</h3>
          <div id="instr-list"></div>
          <div class="modal-actions">
            <button class="modal-btn secondary" id="modal-cancel">Cancel</button>
            <button class="modal-btn primary" id="modal-save">Save</button>
          </div>
        </div>
      </div>
    </div>
  `;

  const root = mount.querySelector('#root');
  const dot = mount.querySelector('#status-dot');
  const statusLabel = mount.querySelector('#status-label');
  const tape = mount.querySelector('#tape');
  const chartDiv = mount.querySelector('#chart-div');
  const chartHeader = mount.querySelector('#chart-header');
  const chartTitleEl = mount.querySelector('#chart-title');
  const chartSpreadEl = mount.querySelector('#chart-spread');
  const chartNoticeEl = mount.querySelector('#chart-notice');
  const closedPanel = mount.querySelector('#closed-panel');
  const countdownEl = mount.querySelector('#countdown');
  const lastPricesGrid = mount.querySelector('#last-prices-grid');
  const manageBtn = mount.querySelector('#manage-btn');
  const manageModal = mount.querySelector('#manage-modal');
  const instrList = mount.querySelector('#instr-list');
  const modalCancel = mount.querySelector('#modal-cancel');
  const modalSave = mount.querySelector('#modal-save');

  // ── status helpers ─────────────────────────────────────────────────────────
  function setStatus(state, text) {
    dot.className = 'status-dot ' + state;
    dot.id = 'status-dot';
    dot.classList.add(state);
    statusLabel.textContent = text;
  }

  // ── chart setup ────────────────────────────────────────────────────────────
  function buildChart() {
    if (chartInstance) { chartInstance.remove(); chartInstance = null; candleSeries = null; }
    const h = chartDiv.clientHeight || 200;
    chartInstance = createChart(chartDiv, {
      width: chartDiv.clientWidth,
      height: h,
      layout: { background: { color: 'transparent' }, textColor: colors.text },
      grid: { vertLines: { color: colors.grid }, horzLines: { color: colors.grid } },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: colors.grid },
      timeScale: { borderColor: colors.grid, timeVisible: true, secondsVisible: false },
    });
    candleSeries = chartInstance.addCandlestickSeries({
      upColor: colors.up, downColor: colors.down,
      borderUpColor: colors.up, borderDownColor: colors.down,
      wickUpColor: colors.up, wickDownColor: colors.down,
    });
    if (candles.length) candleSeries.setData(candles);
    const ro = new ResizeObserver(() => {
      if (chartInstance) chartInstance.applyOptions({ width: chartDiv.clientWidth, height: chartDiv.clientHeight });
    });
    ro.observe(chartDiv);
    ctx.onCleanup(() => ro.disconnect());
  }

  // ── spread meter ───────────────────────────────────────────────────────────
  function updateSpreadMeter(id) {
    const hist = spreadHistory[id] || [];
    const cur = tapeData[id];
    if (!cur || !cur.spread || !hist.length) { chartSpreadEl.innerHTML = ''; return; }
    const avg = hist.reduce((a, b) => a + b, 0) / hist.length;
    const ratio = Math.min(cur.spread / (avg * 2.5), 1);
    const color = ratio < 0.5 ? colors.up : ratio < 0.8 ? '#f59e0b' : colors.down;
    const curPips = fmtSpread(id, cur.spread);
    const avgPips = fmtSpread(id, avg);
    chartSpreadEl.innerHTML = `
      <span>Spread</span>
      <span style="font-weight:600;color:${color}">${curPips} pip</span>
      <div class="spread-bar-wrap">
        <div class="spread-bar-bg"><div class="spread-bar-fill" style="width:${(ratio*100).toFixed(1)}%;background:${color}"></div></div>
      </div>
      <span style="color:${colors.text}44">avg ${avgPips}</span>
    `;
  }

  // ── tape tile render ───────────────────────────────────────────────────────
  function renderTape() {
    tape.innerHTML = '';
    for (const id of chosenInstruments) {
      const d = tapeData[id];
      const lp = lastPrices[id];
      const ls = lastSpreads[id];
      const lts = lastTimestamps[id];
      const tile = document.createElement('div');
      tile.className = 'tile' + (id === selectedId ? ' selected' : '');
      tile.dataset.id = id;
      const symLabel = id.toUpperCase().replace('-', '/');

      if (d && d.last) {
        const priceClass = d.dir === 'up' ? 'up' : d.dir === 'dn' ? 'dn' : '';
        const chgPct = d.sessionOpen ? ((d.last - d.sessionOpen) / d.sessionOpen * 100) : null;
        const chgStr = chgPct !== null ? `${chgPct >= 0 ? '+' : ''}${chgPct.toFixed(2)}%` : '';
        const spreadStr = d.spread ? `${fmtSpread(id, d.spread)} pip` : '';
        tile.innerHTML = `
          <div class="tile-sym">${symLabel}</div>
          <div class="tile-price ${priceClass}">${d.dir === 'up' ? '▲' : d.dir === 'dn' ? '▼' : ''}${fmtPrice(id, d.last)}</div>
          <div class="tile-meta"><span>${spreadStr}</span><span style="color:${chgPct >= 0 ? colors.up : colors.down}">${chgStr}</span></div>
        `;
      } else if (lp) {
        tile.innerHTML = `
          <div class="tile-sym">${symLabel}</div>
          <div class="tile-price stale">${fmtPrice(id, lp)}</div>
          <div class="tile-meta"><span>${ls ? fmtSpread(id, ls) + ' pip' : ''}</span></div>
          <div class="tile-stale-ts">Last seen ${fmtTime(lts)}</div>
        `;
      } else {
        tile.innerHTML = `
          <div class="tile-sym">${symLabel}</div>
          <div class="tile-price stale">—</div>
          <div class="tile-meta"><span>No data yet</span></div>
        `;
      }

      tile.addEventListener('click', () => selectInstrument(id));
      tape.appendChild(tile);
    }
  }

  // ── closed panel ──────────────────────────────────────────────────────────
  function renderClosedPanel() {
    lastPricesGrid.innerHTML = '';
    for (const id of chosenInstruments) {
      const lp = lastPrices[id];
      const ls = lastSpreads[id];
      const lts = lastTimestamps[id];
      const symLabel = id.toUpperCase().replace('-', '/');
      const card = document.createElement('div');
      card.className = 'lp-card';
      card.innerHTML = `
        <div class="lp-sym">${symLabel}</div>
        <div class="lp-price">${lp ? fmtPrice(id, lp) : '—'}</div>
        <div class="lp-spread">${ls ? fmtSpread(id, ls) + ' pip spread' : ''}</div>
        <div class="lp-ts">${lts ? fmtTime(lts) : 'No data stored yet'}</div>
      `;
      lastPricesGrid.appendChild(card);
    }
  }

  function showClosedState() {
    sessionClosed = true;
    closedPanel.classList.add('visible');
    chartDiv.style.display = 'none';
    chartNoticeEl.style.display = 'none';
    chartSpreadEl.innerHTML = '';
    chartTitleEl.textContent = 'Market Closed';
    setStatus('closed', 'Session closed');
    renderClosedPanel();
    startCountdown();
  }

  function hideClosedState() {
    sessionClosed = false;
    closedPanel.classList.remove('visible');
    chartDiv.style.display = '';
    chartNoticeEl.style.display = '';
    stopCountdown();
  }

  function startCountdown() {
    stopCountdown();
    function tick() {
      const now = new Date();
      const next = nextSessionOpen(now);
      const ms = next - now;
      countdownEl.textContent = fmtCountdown(ms);
      // If session has opened, trigger reconnect
      if (ms <= 0) {
        stopCountdown();
        hideClosedState();
        reconnectAll();
        return;
      }
    }
    tick();
    countdownTimer = setInterval(tick, 1000);
  }

  function stopCountdown() {
    if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
  }

  // ── candle helpers ─────────────────────────────────────────────────────────
  function bucketTime(ts) {
    return Math.floor(ts / 60) * 60; // 1-min buckets, unix seconds
  }

  function ingestPrice(id, price, ts) {
    if (id !== selectedId) return;
    const t = bucketTime(Math.floor(ts / 1000));
    if (!currentCandle || currentCandle.time !== t) {
      if (currentCandle) {
        // push completed candle
        candles.push({ ...currentCandle });
        if (candles.length > CANDLE_LIMIT) candles.shift();
      }
      currentCandle = { time: t, open: price, high: price, low: price, close: price };
    } else {
      currentCandle.high = Math.max(currentCandle.high, price);
      currentCandle.low = Math.min(currentCandle.low, price);
      currentCandle.close = price;
    }
    // update chart
    if (candleSeries) {
      const allBars = candles.concat([currentCandle]);
      candleSeries.setData(allBars);
    }
  }

  // ── instrument selection ───────────────────────────────────────────────────
  function selectInstrument(id) {
    if (id === selectedId) return;
    selectedId = id;
    candles = [];
    currentCandle = null;
    ctx.store.put('selected', id);
    ctx.setState({ selected: id });
    chartTitleEl.textContent = id.toUpperCase().replace('-', '/') + ' · 1m';
    if (candleSeries) candleSeries.setData([]);
    renderTape();
    updateSpreadMeter(id);
  }

  // ── subscribe to one instrument ───────────────────────────────────────────
  function subscribeInstrument(id) {
    const sub = ctx.data.subscribe({ symbol: id, interval: '1m', provider: 'lmax' }, (candle) => {
      if (!candle) return;
      // Treat the candle's close as the latest price tick
      const price = candle.close;
      const ts = candle.time * 1000;

      // Update tape
      const prev = tapeData[id];
      const dir = prev && prev.last ? (price > prev.last ? 'up' : price < prev.last ? 'dn' : prev.dir) : '';
      tapeData[id] = { ...( tapeData[id] || {}), last: price, dir, sessionOpen: tapeData[id]?.sessionOpen || price };

      // Fetch spread via REST (lightweight, cached)
      fetchSpread(id);

      // Store last known price durably
      lastPrices[id] = price;
      lastTimestamps[id] = new Date().toISOString();
      ctx.store.put('lastPrices', lastPrices);
      ctx.store.put('lastTimestamps', lastTimestamps);

      // If we were in closed state, come alive
      if (sessionClosed) hideClosedState();
      setStatus('live', 'Live');

      // Update candle for selected instrument
      ingestPrice(id, price, ts);
      renderTape();
      updateSpreadMeter(id);
    });
    return sub;
  }

  async function fetchSpread(id) {
    const r = await ctx.data.http({ url: `${BASE}/v1/ticker/${id}`, cacheSeconds: 2 });
    if (r.status === 204) {
      if (!sessionClosed) showClosedState();
      return;
    }
    if (r.status !== 200 || !r.data) return;
    const bid = parseFloat(r.data.best_bid);
    const ask = parseFloat(r.data.best_ask);
    if (!isNaN(bid) && !isNaN(ask)) {
      const spread = ask - bid;
      tapeData[id] = { ...(tapeData[id] || {}), bid, ask, spread, sessionOpen: parseFloat(r.data.session_open) || tapeData[id]?.sessionOpen };
      spreadHistory[id] = spreadHistory[id] || [];
      spreadHistory[id].push(spread);
      if (spreadHistory[id].length > SPREAD_HISTORY) spreadHistory[id].shift();
      lastSpreads[id] = spread;
      ctx.store.put('lastSpreads', lastSpreads);
      if (id === selectedId) updateSpreadMeter(id);
    }
  }

  // ── subscriptions for all chosen instruments ───────────────────────────────
  let subs = [];

  function reconnectAll() {
    subs.forEach(s => { try { s(); } catch (_) {} });
    subs = [];
    setStatus('reconnecting', 'Reconnecting…');
    for (const id of chosenInstruments) {
      const s = subscribeInstrument(id);
      if (s) subs.push(s);
    }
  }

  // ── load instruments from LMAX ─────────────────────────────────────────────
  async function loadInstruments() {
    const r = await ctx.data.http({ url: `${BASE}/v1/instruments`, cacheSeconds: 3600 });
    if (r.status === 200 && r.data) {
      allInstruments = r.data.instruments || r.data || [];
      if (!Array.isArray(allInstruments)) allInstruments = Object.values(allInstruments);
    } else {
      allInstruments = DEFAULT_INSTRUMENTS.map(id => ({ instrument_id: id, symbol: id.toUpperCase().replace('-', '/') }));
    }
  }

  // ── manage modal ───────────────────────────────────────────────────────────
  function openModal() {
    instrList.innerHTML = '';
    for (const instr of allInstruments) {
      const id = instr.instrument_id || instr.id || instr;
      const label = instr.symbol || id.toUpperCase().replace('-', '/');
      const checked = chosenInstruments.includes(id);
      const row = document.createElement('label');
      row.className = 'instr-check';
      row.innerHTML = `<input type="checkbox" value="${id}" ${checked ? 'checked' : ''}> ${label}`;
      instrList.appendChild(row);
    }
    manageModal.classList.add('open');
  }

  manageBtn.addEventListener('click', openModal);
  modalCancel.addEventListener('click', () => manageModal.classList.remove('open'));
  modalSave.addEventListener('click', () => {
    const checks = instrList.querySelectorAll('input[type=checkbox]:checked');
    const picked = Array.from(checks).map(c => c.value);
    if (picked.length === 0) return;
    manageModal.classList.remove('open');
    chosenInstruments = picked;
    if (!chosenInstruments.includes(selectedId)) {
      selectedId = chosenInstruments[0];
      candles = []; currentCandle = null;
    }
    ctx.store.put('instruments', chosenInstruments);
    ctx.store.put('selected', selectedId);
    ctx.setState({ instruments: chosenInstruments, selected: selectedId });
    // re-subscribe
    subs.forEach(s => { try { s(); } catch (_) {} });
    subs = [];
    for (const id of chosenInstruments) {
      const s = subscribeInstrument(id);
      if (s) subs.push(s);
    }
    chartTitleEl.textContent = selectedId.toUpperCase().replace('-', '/') + ' · 1m';
    renderTape();
    if (sessionClosed) renderClosedPanel();
  });

  // ── initial render ─────────────────────────────────────────────────────────
  setStatus('reconnecting', 'Connecting…');
  chartTitleEl.textContent = selectedId.toUpperCase().replace('-', '/') + ' · 1m';

  // Render tape immediately with stale data so panel isn't blank
  renderTape();

  // Check if session is open with a quick ticker probe
  async function checkSessionAndStart() {
    const probeId = chosenInstruments[0];
    const r = await ctx.data.http({ url: `${BASE}/v1/ticker/${probeId}`, cacheSeconds: 0 });
    if (r.status === 204) {
      showClosedState();
      // Poll every 30s to detect when session opens
      pollTimer = setInterval(async () => {
        const pr = await ctx.data.http({ url: `${BASE}/v1/ticker/${probeId}`, cacheSeconds: 0 });
        if (pr.status === 200) {
          stopCountdown();
          hideClosedState();
          reconnectAll();
          clearInterval(pollTimer); pollTimer = null;
        }
      }, 30000);
      return;
    }
    // Session is open — start live
    buildChart();
    reconnectAll();
  }

  await loadInstruments();
  await checkSessionAndStart();

  // Resume after background pause
  ctx.onResume(() => {
    checkSessionAndStart();
  });

  // Theme changes
  ctx.onThemeChange(() => {
    if (chartInstance) {
      chartInstance.applyOptions({
        layout: { background: { color: 'transparent' }, textColor: ctx.theme.colors.text },
        grid: { vertLines: { color: ctx.theme.colors.grid }, horzLines: { color: ctx.theme.colors.grid } },
      });
      if (candleSeries) {
        candleSeries.applyOptions({
          upColor: ctx.theme.colors.up, downColor: ctx.theme.colors.down,
          borderUpColor: ctx.theme.colors.up, borderDownColor: ctx.theme.colors.down,
          wickUpColor: ctx.theme.colors.up, wickDownColor: ctx.theme.colors.down,
        });
      }
    }
  });

  // Cleanup
  ctx.onCleanup(() => {
    subs.forEach(s => { try { s(); } catch (_) {} });
    if (pollTimer) clearInterval(pollTimer);
    stopCountdown();
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (chartInstance) chartInstance.remove();
    style.remove();
  });
}
