
const MAX_CANDLES = 500;
const RECONNECT_BASE_MS = 1500;
const RECONNECT_MAX_MS = 30000;

const LMAX_FX = ['eur-usd', 'usd-jpy', 'xau-usd', 'xti-usd', 'uk100'];
const BASE_FX     = 'https://public-data-api.london-demo.lmax.com';
const BASE_CRYPTO = 'https://public-data-api.lmaxdigital.com';

const PIP_DIVISOR = {
  'eur-usd': 1e4, 'gbp-usd': 1e4, 'usd-jpy': 1e2,
  'xau-usd': 1e1, 'xti-usd': 1e2, 'uk100': 1e1,
};

function pipDiv(id) { return PIP_DIVISOR[id] ?? 1e4; }

function fmtPrice(p, id) {
  if (id === 'usd-jpy') return p.toFixed(3);
  if (id === 'xau-usd') return p.toFixed(2);
  if (id === 'xti-usd') return p.toFixed(3);
  if (id === 'uk100')   return p.toFixed(2);
  return p.toFixed(5);
}

function spreadPips(bid, ask, id) {
  return ((ask - bid) * pipDiv(id)).toFixed(1);
}

function nowSec()  { return Math.floor(Date.now() / 1000); }
function barTime(ts, iv) { return Math.floor(ts / iv) * iv; }

function btnStyle(colors) {
  return `background:${colors.accent}22;color:${colors.accent};border:1px solid ${colors.accent}55;
    border-radius:6px;padding:3px 10px;font-size:12px;cursor:pointer;white-space:nowrap;`;
}

export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── persisted state ────────────────────────────────────────────────────────
  const saved = ctx.state;
  let selectedInstruments = saved.selectedInstruments || ['eur-usd', 'usd-jpy', 'xau-usd', 'xti-usd'];
  let activeId = saved.activeId && selectedInstruments.includes(saved.activeId)
    ? saved.activeId : selectedInstruments[0];

  // ── runtime state ──────────────────────────────────────────────────────────
  const candleStore  = new Map(); // id -> Candle[]
  const spreadStore  = new Map(); // id -> {sum,count,current}
  const tickers      = new Map(); // id -> last ticker payload
  const unsubs       = new Map(); // id -> unsubscribe fn
  let   chart        = null;
  let   candleSeries = null;
  let   chartInst    = null;
  let   destroyed    = false;
  let   allInstruments = [];

  // reconnect tracking per id
  const reconnDelay  = new Map(); // id -> ms
  const reconnTimers = new Map(); // id -> timer id
  let   anyReconning = false;

  // ── DOM ────────────────────────────────────────────────────────────────────
  ctx.mount.innerHTML = '';
  ctx.mount.style.cssText = `
    display:flex;flex-direction:column;height:100%;
    background:${colors.background};color:${colors.text};
    font-family:system-ui,sans-serif;overflow:hidden;position:relative;
  `;

  // toolbar
  const toolbar = document.createElement('div');
  toolbar.style.cssText = `
    display:flex;align-items:center;gap:8px;padding:6px 10px;
    border-bottom:1px solid ${colors.grid};flex-shrink:0;flex-wrap:wrap;
  `;
  const titleEl = document.createElement('span');
  titleEl.textContent = 'LMAX Live Tape';
  titleEl.style.cssText = `font-weight:700;font-size:13px;color:${colors.accent};margin-right:4px;`;

  const manageBtn = document.createElement('button');
  manageBtn.textContent = '⚙ Instruments';
  manageBtn.style.cssText = btnStyle(colors);

  const reconnBadge = document.createElement('span');
  reconnBadge.style.cssText = `
    font-size:11px;padding:2px 7px;border-radius:10px;
    background:#f59e0b22;color:#f59e0b;display:none;margin-left:auto;
  `;
  reconnBadge.textContent = '⟳ Reconnecting…';

  const sessionNote = document.createElement('span');
  sessionNote.style.cssText = `font-size:10px;color:${colors.text};opacity:0.5;`;
  sessionNote.textContent = 'Chart builds from widget open — no historical candles from LMAX.';

  toolbar.append(titleEl, manageBtn, reconnBadge, sessionNote);
  ctx.mount.appendChild(toolbar);

  // tape
  const tape = document.createElement('div');
  tape.style.cssText = `
    display:flex;flex-shrink:0;border-bottom:1px solid ${colors.grid};
    overflow-x:auto;background:${dark ? '#111' : '#f9f9f9'};
  `;
  ctx.mount.appendChild(tape);

  // spread bar
  const spreadBar = document.createElement('div');
  spreadBar.style.cssText = `
    display:flex;align-items:center;gap:0;padding:0;
    border-bottom:1px solid ${colors.grid};flex-shrink:0;
    font-size:11px;min-height:30px;overflow-x:auto;
  `;
  ctx.mount.appendChild(spreadBar);

  // chart wrap
  const chartWrap = document.createElement('div');
  chartWrap.style.cssText = `flex:1;position:relative;min-height:0;`;
  const chartDiv = document.createElement('div');
  chartDiv.style.cssText = `width:100%;height:100%;`;
  const chartLabel = document.createElement('div');
  chartLabel.style.cssText = `
    position:absolute;top:8px;left:12px;font-size:12px;font-weight:600;
    color:${colors.text};opacity:0.7;pointer-events:none;z-index:2;
  `;
  chartWrap.append(chartDiv, chartLabel);
  ctx.mount.appendChild(chartWrap);

  // modal
  const modal = document.createElement('div');
  modal.style.cssText = `
    display:none;position:absolute;inset:0;background:${colors.background}cc;
    z-index:99;align-items:center;justify-content:center;
  `;
  ctx.mount.appendChild(modal);
  const modalBox = document.createElement('div');
  modalBox.style.cssText = `
    background:${colors.background};border:1px solid ${colors.grid};
    border-radius:10px;padding:18px 22px;width:320px;max-height:80vh;
    overflow-y:auto;box-shadow:0 8px 32px #0006;
  `;
  modal.appendChild(modalBox);
  modal.addEventListener('click', e => { if (e.target === modal) modal.style.display = 'none'; });

  manageBtn.onclick = async () => {
    modal.style.display = 'flex';
    if (!allInstruments.length) await fetchAllInstruments();
    renderModal();
  };

  // ── fetch instrument list ──────────────────────────────────────────────────
  async function fetchAllInstruments() {
    try {
      const [fxRes, crRes] = await Promise.all([
        ctx.data.http({ url: `${BASE_FX}/v1/instruments`,     cacheSeconds: 3600 }),
        ctx.data.http({ url: `${BASE_CRYPTO}/v1/instruments`, cacheSeconds: 3600 }),
      ]);
      const parse = (res, venue) => {
        const arr = res.data?.instruments || res.data || [];
        return Array.isArray(arr) ? arr.map(i => ({
          id:    i.instrument_id || i.id,
          label: i.symbol || i.name || i.instrument_id || i.id,
          venue,
        })) : [];
      };
      allInstruments = [...parse(fxRes, 'fx'), ...parse(crRes, 'crypto')];
    } catch (_) {
      allInstruments = LMAX_FX.map(id => ({ id, label: id.toUpperCase(), venue: 'fx' }));
    }
  }

  // ── modal render ───────────────────────────────────────────────────────────
  function renderModal() {
    modalBox.innerHTML = `
      <div style="font-weight:700;font-size:14px;margin-bottom:8px;color:${colors.accent}">Choose Instruments</div>
      <div style="font-size:11px;color:${colors.text};opacity:0.6;margin-bottom:10px">
        Select up to 6. Chart builds from open only.</div>`;

    const groups = [['fx','FX / Metals / Index'],['crypto','Crypto (24/7)']];
    for (const [venue, label] of groups) {
      const list = allInstruments.filter(i => i.venue === venue);
      if (!list.length) continue;
      const hdr = document.createElement('div');
      hdr.style.cssText = `font-size:11px;font-weight:600;color:${colors.accent};
        margin:10px 0 4px;text-transform:uppercase;letter-spacing:.05em;`;
      hdr.textContent = label;
      modalBox.appendChild(hdr);
      list.forEach(inst => {
        const row = document.createElement('label');
        row.style.cssText = `display:flex;align-items:center;gap:8px;padding:4px 2px;
          cursor:pointer;font-size:13px;user-select:none;`;
        const chk = document.createElement('input');
        chk.type = 'checkbox';
        chk.checked = selectedInstruments.includes(inst.id);
        chk.style.accentColor = colors.accent;
        chk.onchange = () => {
          if (chk.checked) {
            if (selectedInstruments.length < 6) selectedInstruments.push(inst.id);
            else chk.checked = false;
          } else {
            selectedInstruments = selectedInstruments.filter(x => x !== inst.id);
          }
        };
        const lbl = document.createElement('span');
        lbl.textContent = inst.label;
        row.append(chk, lbl);
        modalBox.appendChild(row);
      });
    }
    const applyBtn = document.createElement('button');
    applyBtn.textContent = 'Apply';
    applyBtn.style.cssText = `${btnStyle(colors)} margin-top:14px;width:100%;padding:8px;font-size:13px;`;
    applyBtn.onclick = () => {
      if (!selectedInstruments.length) return;
      if (!selectedInstruments.includes(activeId)) activeId = selectedInstruments[0];
      ctx.setState({ selectedInstruments, activeId });
      modal.style.display = 'none';
      applyInstrumentSelection();
    };
    modalBox.appendChild(applyBtn);
  }

  // ── chart ──────────────────────────────────────────────────────────────────
  async function initChart() {
    if (chart) { try { chart.remove(); } catch(_){} chart = null; candleSeries = null; }
    const { createChart } = await import('https://esm.sh/lightweight-charts@4');
    chart = createChart(chartDiv, {
      layout: { background: { color: colors.background }, textColor: colors.text },
      grid:   { vertLines: { color: colors.grid }, horzLines: { color: colors.grid } },
      crosshair: { mode: 1 },
      rightPriceScale: { borderColor: colors.grid },
      timeScale: { borderColor: colors.grid, timeVisible: true, secondsVisible: false },
      width:  chartDiv.clientWidth,
      height: chartDiv.clientHeight,
    });
    candleSeries = chart.addCandlestickSeries({
      upColor: colors.up,   downColor: colors.down,
      borderUpColor: colors.up, borderDownColor: colors.down,
      wickUpColor: colors.up,   wickDownColor: colors.down,
    });
    chartInst = activeId;
    chartLabel.textContent = activeId.toUpperCase() + '  ·  1m';
    const candles = candleStore.get(activeId) || [];
    if (candles.length) candleSeries.setData([...candles]);

    const ro = new ResizeObserver(() => {
      if (chart) chart.applyOptions({ width: chartDiv.clientWidth, height: chartDiv.clientHeight });
    });
    ro.observe(chartDiv);
    ctx.onCleanup(() => ro.disconnect());
  }

  // ── candle ingestion ───────────────────────────────────────────────────────
  const IV = 60;
  function ingestTick(id, price, ts) {
    if (!candleStore.has(id)) candleStore.set(id, []);
    const bars = candleStore.get(id);
    const bt   = barTime(ts, IV);
    if (!bars.length || bars[bars.length - 1].time < bt) {
      bars.push({ time: bt, open: price, high: price, low: price, close: price });
    } else {
      const b = bars[bars.length - 1];
      b.high  = Math.max(b.high, price);
      b.low   = Math.min(b.low,  price);
      b.close = price;
    }
    if (bars.length > MAX_CANDLES) bars.splice(0, bars.length - MAX_CANDLES);
    if (id === activeId && candleSeries) candleSeries.update(bars[bars.length - 1]);
  }

  function ingestSpread(id, bid, ask) {
    if (!spreadStore.has(id)) spreadStore.set(id, { sum: 0, count: 0, current: 0 });
    const sp  = spreadStore.get(id);
    const pip = parseFloat(spreadPips(bid, ask, id));
    sp.current = pip;
    sp.sum    += pip;
    sp.count  += 1;
  }

  // ── spread bar ─────────────────────────────────────────────────────────────
  function updateSpreadBar() {
    spreadBar.innerHTML = '';
    for (const id of selectedInstruments) {
      const sp = spreadStore.get(id);
      if (!sp) continue;
      const cur = sp.current;
      const avg = sp.count ? sp.sum / sp.count : cur;
      const ratio = avg > 0 ? cur / avg : 1;
      const col = ratio > 1.5 ? '#ef4444' : ratio > 1.15 ? '#f59e0b' : colors.up;
      const pill = document.createElement('div');
      pill.style.cssText = `
        display:flex;flex-direction:column;align-items:center;gap:1px;
        padding:3px 10px;border-right:1px solid ${colors.grid};cursor:pointer;min-width:70px;
      `;
      const activeCol = id === activeId ? colors.accent : colors.text;
      pill.innerHTML = `
        <span style="font-size:10px;font-weight:600;color:${activeCol};opacity:0.85">${id.toUpperCase()}</span>
        <span style="font-size:12px;font-weight:700;color:${col}">${cur.toFixed(1)}p</span>
        <span style="font-size:9px;color:${colors.text};opacity:0.5">avg ${avg.toFixed(1)}p</span>
      `;
      pill.onclick = () => switchActive(id);
      spreadBar.appendChild(pill);
    }
  }

  // ── tape cards ─────────────────────────────────────────────────────────────
  const tapeCards = new Map();

  function rebuildTape() {
    tape.innerHTML = '';
    tapeCards.clear();
    for (const id of selectedInstruments) {
      const card = makeTapeCard(id);
      tape.appendChild(card.el);
      tapeCards.set(id, card);
    }
  }

  function makeTapeCard(id) {
    const el = document.createElement('div');
    el.style.cssText = `
      display:flex;flex-direction:column;align-items:center;min-width:110px;
      padding:6px 10px;cursor:pointer;border-right:1px solid ${colors.grid};transition:background .15s;
    `;
    const idEl     = document.createElement('div');
    idEl.style.cssText = `font-size:10px;font-weight:700;letter-spacing:.04em;opacity:0.7;`;
    idEl.textContent = id.toUpperCase();
    const priceEl  = document.createElement('div');
    priceEl.style.cssText = `font-size:15px;font-weight:700;letter-spacing:.02em;font-variant-numeric:tabular-nums;`;
    priceEl.textContent = '—';
    const spreadEl = document.createElement('div');
    spreadEl.style.cssText = `font-size:10px;opacity:0.6;font-variant-numeric:tabular-nums;`;
    const dirEl    = document.createElement('div');
    dirEl.style.cssText = `font-size:13px;`;
    el.append(idEl, priceEl, spreadEl, dirEl);
    el.onclick = () => switchActive(id);

    function update(bid, ask, last, dir) {
      priceEl.textContent = fmtPrice(last, id);
      spreadEl.textContent = spreadPips(bid, ask, id) + 'p';
      dirEl.textContent  = dir === 'up' ? '▲' : dir === 'down' ? '▼' : '─';
      const dc = dir === 'up' ? colors.up : dir === 'down' ? colors.down : colors.text;
      priceEl.style.color = dc;
      dirEl.style.color   = dc;
      const activeBg = dark ? '#ffffff11' : '#00000011';
      el.style.background = dir === 'up'
        ? colors.up + '22' : dir === 'down' ? colors.down + '22' : activeBg;
      setTimeout(() => {
        el.style.background = id === activeId ? activeBg : 'transparent';
      }, 300);
    }
    return { el, update };
  }

  function highlightActive() {
    const activeBg = dark ? '#ffffff11' : '#00000011';
    for (const [cid, card] of tapeCards) {
      card.el.style.background = cid === activeId ? activeBg : 'transparent';
    }
  }

  function switchActive(id) {
    if (!selectedInstruments.includes(id)) return;
    activeId = id;
    ctx.setState({ selectedInstruments, activeId });
    ctx.emit('symbol', id);
    highlightActive();
    if (chartInst !== activeId) {
      chartInst = activeId;
      chartLabel.textContent = activeId.toUpperCase() + '  ·  1m';
      if (candleSeries) {
        const candles = candleStore.get(activeId) || [];
        candleSeries.setData([...candles]);
      }
    }
    updateSpreadBar();
  }

  // ── subscribe to one instrument ────────────────────────────────────────────
  function subscribeOne(id) {
    if (unsubs.has(id)) return; // already live

    clearTimeout(reconnTimers.get(id));
    reconnTimers.delete(id);

    // ctx.data.subscribe uses LMAX provider; pass provider to route to LMAX Digital for crypto
    const provider = LMAX_FX.includes(id) ? 'lmax' : 'lmax-digital';

    let prevMid = null;

    try {
      const unsub = ctx.data.subscribe(
        { symbol: id, interval: '1m', provider },
        (candle) => {
          if (destroyed) return;
          // candle.close is the latest price synthesised from ticks
          const price = candle.close;
          if (!price || isNaN(price)) return;

          // mark reconnected
          if (reconnDelay.has(id)) {
            reconnDelay.delete(id);
            updateReconnBadge();
          }

          ingestTick(id, price, nowSec());

          // derive bid/ask from spread store or approximate as ±0.5pip
          const sp     = spreadStore.get(id);
          const halfPip = 0.5 / pipDiv(id);
          const bid    = sp ? price - (sp.current / pipDiv(id)) / 2 : price - halfPip;
          const ask    = sp ? price + (sp.current / pipDiv(id)) / 2 : price + halfPip;

          ingestSpread(id, bid, ask);

          const dir = prevMid == null ? 'flat'
            : price > prevMid ? 'up'
            : price < prevMid ? 'down' : 'flat';
          prevMid = price;

          const card = tapeCards.get(id);
          if (card) card.update(bid, ask, price, dir);
          updateSpreadBar();
        }
      );
      unsubs.set(id, unsub);
    } catch (e) {
      scheduleResubscribe(id);
    }
  }

  function unsubscribeOne(id) {
    const u = unsubs.get(id);
    if (u) { try { u(); } catch(_){} unsubs.delete(id); }
    clearTimeout(reconnTimers.get(id));
    reconnTimers.delete(id);
  }

  function scheduleResubscribe(id) {
    if (destroyed) return;
    const delay = Math.min(
      (reconnDelay.get(id) ?? RECONNECT_BASE_MS) * 1.5,
      RECONNECT_MAX_MS
    );
    reconnDelay.set(id, delay);
    updateReconnBadge();
    const t = setTimeout(() => {
      reconnTimers.delete(id);
      if (!destroyed && selectedInstruments.includes(id)) subscribeOne(id);
    }, delay);
    reconnTimers.set(id, t);
  }

  function updateReconnBadge() {
    anyReconning = reconnDelay.size > 0;
    reconnBadge.style.display = anyReconning ? 'inline-block' : 'none';
  }

  // ── apply instrument selection changes ─────────────────────────────────────
  function applyInstrumentSelection() {
    // unsub removed
    for (const id of [...unsubs.keys()]) {
      if (!selectedInstruments.includes(id)) unsubscribeOne(id);
    }
    rebuildTape();
    highlightActive();
    // sub new
    for (const id of selectedInstruments) subscribeOne(id);
    updateSpreadBar();
  }

  // ── resume after screen hidden ─────────────────────────────────────────────
  ctx.onResume(() => {
    if (destroyed) return;
    // re-subscribe any that may have gone stale
    for (const id of selectedInstruments) {
      unsubscribeOne(id);
      subscribeOne(id);
    }
  });

  // ── cleanup ────────────────────────────────────────────────────────────────
  ctx.onCleanup(() => {
    destroyed = true;
    for (const id of [...unsubs.keys()]) unsubscribeOne(id);
    if (chart) { try { chart.remove(); } catch(_){} }
  });

  // ── theme ──────────────────────────────────────────────────────────────────
  ctx.onThemeChange(() => {
    if (!chart) return;
    const c = ctx.theme.colors;
    chart.applyOptions({
      layout: { background: { color: c.background }, textColor: c.text },
      grid:   { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
    });
  });

  // ── boot ───────────────────────────────────────────────────────────────────
  fetchAllInstruments(); // background — for picker
  rebuildTape();
  await initChart();
  for (const id of selectedInstruments) subscribeOne(id);
}
