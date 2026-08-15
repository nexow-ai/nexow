
export async function render(ctx) {
  // ── Constants ────────────────────────────────────────────────────────────────
  const BASE = 'https://public-data-api.london-demo.lmax.com';
  const POLL_MS = 2000;
  const MAX_CANDLES = 500;          // memory cap: ~8 hrs of 1-min bars
  const MAX_SPREAD_SAMPLES = 1800;  // ~1 hr of samples per instrument

  // ── Persisted state ──────────────────────────────────────────────────────────
  const DEFAULT_IDS = ['eur-usd', 'gbp-usd', 'usd-jpy', 'xau-usd'];
  const savedIds   = ctx.state.selectedIds   || DEFAULT_IDS;
  const savedChart = ctx.state.chartInstrId  || savedIds[0];

  // ── Runtime state ────────────────────────────────────────────────────────────
  let allInstruments   = [];
  let selectedIds      = [...savedIds];
  let chartInstrId     = savedChart;

  const ticks      = {};
  const spreads    = {};
  const candles    = {};
  const openCandle = {};

  let pollTimer    = null;
  let destroyed    = false;
  let consecutiveErrors = 0;

  // ── Lightweight-charts ───────────────────────────────────────────────────────
  const { createChart } = await import('https://esm.sh/lightweight-charts@4');

  // ── Theme helpers ────────────────────────────────────────────────────────────
  const C = () => ctx.theme.colors;
  const isDark = () => ctx.theme.dark;

  // ── Root layout ──────────────────────────────────────────────────────────────
  ctx.mount.innerHTML = '';
  Object.assign(ctx.mount.style, { display:'flex', flexDirection:'column',
    height:'100%', overflow:'hidden', background: C().background,
    color: C().text, fontFamily:'system-ui,sans-serif', fontSize:'13px' });

  // ── Top bar ──────────────────────────────────────────────────────────────────
  const topBar = document.createElement('div');
  Object.assign(topBar.style, { display:'flex', alignItems:'center', gap:'8px',
    padding:'6px 10px', borderBottom:`1px solid ${C().grid}`,
    flexShrink:'0', flexWrap:'wrap' });

  const title = document.createElement('span');
  title.textContent = 'LMAX Live Tape';
  Object.assign(title.style, { fontWeight:'700', fontSize:'14px', marginRight:'4px' });

  const connDot = document.createElement('span');
  Object.assign(connDot.style, { width:'8px', height:'8px', borderRadius:'50%',
    display:'inline-block', background:'#888', flexShrink:'0' });

  const connLabel = document.createElement('span');
  Object.assign(connLabel.style, { fontSize:'11px', color:'#888', marginRight:'8px' });
  connLabel.textContent = 'Connecting…';

  const editBtn = document.createElement('button');
  editBtn.textContent = '⚙ Instruments';
  Object.assign(editBtn.style, { marginLeft:'auto', padding:'3px 9px',
    background:'transparent', border:`1px solid ${C().grid}`,
    borderRadius:'4px', color: C().text, cursor:'pointer', fontSize:'12px' });

  topBar.append(title, connDot, connLabel, editBtn);
  ctx.mount.appendChild(topBar);

  // ── Tape grid ────────────────────────────────────────────────────────────────
  const tape = document.createElement('div');
  Object.assign(tape.style, { display:'grid',
    gridTemplateColumns:'repeat(auto-fill,minmax(210px,1fr))',
    gap:'6px', padding:'8px 10px', flexShrink:'0' });
  ctx.mount.appendChild(tape);

  // ── Chart section ────────────────────────────────────────────────────────────
  const chartWrap = document.createElement('div');
  Object.assign(chartWrap.style, { flex:'1', minHeight:'0', display:'flex',
    flexDirection:'column', padding:'0 10px 8px' });

  const chartHeader = document.createElement('div');
  Object.assign(chartHeader.style, { display:'flex', alignItems:'center',
    gap:'8px', padding:'4px 0 6px', flexShrink:'0', flexWrap:'wrap' });

  const chartTitle = document.createElement('span');
  Object.assign(chartTitle.style, { fontWeight:'600', fontSize:'13px' });

  const chartNote = document.createElement('span');
  chartNote.textContent = '★ Chart builds from live ticks — no historical data from LMAX';
  Object.assign(chartNote.style, { fontSize:'11px', color:'#888', marginLeft:'auto' });

  chartHeader.append(chartTitle, chartNote);

  const chartDiv = document.createElement('div');
  Object.assign(chartDiv.style, { flex:'1', minHeight:'0' });

  chartWrap.append(chartHeader, chartDiv);
  ctx.mount.appendChild(chartWrap);

  // ── Build chart ──────────────────────────────────────────────────────────────
  let chart = null, candleSeries = null;

  function makeChart() {
    if (chart) { try { chart.remove(); } catch(_){} chart = null; }
    const bg = C().background;
    chart = createChart(chartDiv, {
      layout: { background:{ color: bg }, textColor: C().text },
      grid: { vertLines:{ color: C().grid }, horzLines:{ color: C().grid } },
      crosshair: { mode: 1 },
      timeScale: { timeVisible:true, secondsVisible:false, borderColor: C().grid },
      rightPriceScale: { borderColor: C().grid },
      handleScroll: true, handleScale: true,
      width: chartDiv.clientWidth, height: chartDiv.clientHeight || 260,
    });
    candleSeries = chart.addCandlestickSeries({
      upColor: C().up, downColor: C().down,
      borderUpColor: C().up, borderDownColor: C().down,
      wickUpColor: C().up, wickDownColor: C().down,
    });
    redrawChart();
  }

  function redrawChart() {
    if (!candleSeries) return;
    const arr = (candles[chartInstrId] || []).slice();
    const oc  = openCandle[chartInstrId];
    if (oc) {
      const last = arr[arr.length - 1];
      if (last && last.time === oc.time) arr[arr.length - 1] = { ...oc };
      else arr.push({ ...oc });
    }
    candleSeries.setData(arr);
    if (arr.length) chart.timeScale().scrollToRealTime();
  }

  function resizeChart() {
    if (!chart) return;
    chart.resize(chartDiv.clientWidth, chartDiv.clientHeight || 260);
  }

  const ro = new ResizeObserver(resizeChart);
  ro.observe(chartDiv);
  ctx.onCleanup(() => ro.disconnect());

  // ── Pip size helper ──────────────────────────────────────────────────────────
  function pipSize(id) {
    const inst = allInstruments.find(i => i.id === id);
    if (!inst) return id.includes('jpy') ? 0.01 : id.includes('xau') || id.includes('xti') || id.includes('uk100') ? 0.1 : 0.0001;
    const inc = parseFloat(inst.priceIncrement);
    if (isNaN(inc) || inc === 0) return 0.0001;
    return id.includes('jpy') ? 0.01 : id.includes('xau') || id.includes('xti') || id.includes('uk100') ? inc : Math.max(inc * 10, 0.0001);
  }

  function spreadPips(id, bid, ask) {
    if (bid == null || ask == null) return null;
    const ps = pipSize(id);
    return (ask - bid) / ps;
  }

  // ── Spread tracking ──────────────────────────────────────────────────────────
  function recordSpread(id, bid, ask) {
    const sp = spreadPips(id, bid, ask);
    if (sp == null || isNaN(sp)) return;
    if (!spreads[id]) spreads[id] = { samples:[], sum:0 };
    const s = spreads[id];
    s.samples.push(sp);
    s.sum += sp;
    if (s.samples.length > MAX_SPREAD_SAMPLES) s.sum -= s.samples.shift();
  }

  function avgSpread(id) {
    const s = spreads[id];
    if (!s || !s.samples.length) return null;
    return s.sum / s.samples.length;
  }

  // ── Candle aggregation ───────────────────────────────────────────────────────
  function bucketTime(unixSec) {
    return Math.floor(unixSec / 60) * 60;
  }

  function ingestTick(id, price, tsMs) {
    const tSec  = Math.floor((tsMs || Date.now()) / 1000);
    const bucket = bucketTime(tSec);

    if (!openCandle[id] || openCandle[id].time !== bucket) {
      if (openCandle[id]) {
        if (!candles[id]) candles[id] = [];
        const arr = candles[id];
        const oc  = openCandle[id];
        if (arr.length && arr[arr.length-1].time === oc.time) arr[arr.length-1] = { ...oc };
        else arr.push({ ...oc });
        if (arr.length > MAX_CANDLES) arr.splice(0, arr.length - MAX_CANDLES);
      }
      openCandle[id] = { time: bucket, open: price, high: price, low: price, close: price };
    } else {
      const oc = openCandle[id];
      oc.close = price;
      if (price > oc.high) oc.high = price;
      if (price < oc.low)  oc.low  = price;
    }

    if (id === chartInstrId && candleSeries) {
      candleSeries.update({ ...openCandle[id] });
      if (candles[id] && candles[id].length) {
        candleSeries.update(candles[id][candles[id].length-1]);
        candleSeries.update({ ...openCandle[id] });
      }
    }
  }

  // ── Tape cards ───────────────────────────────────────────────────────────────
  const cards = {};

  function buildCards() {
    tape.innerHTML = '';
    Object.keys(cards).forEach(k => delete cards[k]);
    selectedIds.forEach(id => {
      const inst = allInstruments.find(i => i.id === id);
      const sym  = inst ? inst.symbol : id.toUpperCase();

      const card = document.createElement('div');
      Object.assign(card.style, { background: isDark() ? '#1a1a2e' : '#f4f4f8',
        borderRadius:'8px', padding:'9px 12px', cursor:'pointer',
        border: id === chartInstrId ? `2px solid ${C().accent}` : `2px solid transparent`,
        transition:'border 0.15s' });
      card.addEventListener('click', () => selectChart(id));

      const row1 = document.createElement('div');
      Object.assign(row1.style, { display:'flex', justifyContent:'space-between',
        alignItems:'center', marginBottom:'4px' });

      const symEl = document.createElement('span');
      symEl.textContent = sym;
      Object.assign(symEl.style, { fontWeight:'700', fontSize:'13px' });

      const dirEl = document.createElement('span');
      dirEl.textContent = '–';
      Object.assign(dirEl.style, { fontSize:'18px', lineHeight:'1' });

      row1.append(symEl, dirEl);

      const row2 = document.createElement('div');
      Object.assign(row2.style, { display:'flex', justifyContent:'space-between',
        alignItems:'baseline', marginBottom:'3px' });

      const priceEl = document.createElement('span');
      priceEl.textContent = '—';
      Object.assign(priceEl.style, { fontWeight:'700', fontSize:'20px', letterSpacing:'-0.5px' });

      const bidAskEl = document.createElement('span');
      bidAskEl.textContent = '';
      Object.assign(bidAskEl.style, { fontSize:'11px', color:'#888' });

      row2.append(priceEl, bidAskEl);

      const row3 = document.createElement('div');
      Object.assign(row3.style, { display:'flex', alignItems:'center', gap:'6px', marginTop:'2px' });

      const spreadLabel = document.createElement('span');
      spreadLabel.textContent = 'Spread';
      Object.assign(spreadLabel.style, { fontSize:'11px', color:'#888' });

      const spreadVal = document.createElement('span');
      Object.assign(spreadVal.style, { fontSize:'12px', fontWeight:'600' });

      const spreadBar = document.createElement('div');
      Object.assign(spreadBar.style, { flex:'1', height:'4px', borderRadius:'2px',
        background: isDark() ? '#333' : '#ddd', overflow:'hidden' });
      const spreadFill = document.createElement('div');
      Object.assign(spreadFill.style, { height:'100%', borderRadius:'2px',
        background: C().accent, width:'0%', transition:'width 0.3s' });
      spreadBar.appendChild(spreadFill);

      const avgLabel = document.createElement('span');
      Object.assign(avgLabel.style, { fontSize:'11px', color:'#888' });

      row3.append(spreadLabel, spreadVal, spreadBar, avgLabel);
      card.append(row1, row2, row3);
      tape.appendChild(card);

      cards[id] = { card, dirEl, priceEl, bidAskEl, spreadVal, spreadFill, avgLabel };
    });
  }

  function updateCard(id) {
    const el = cards[id];
    if (!el) return;
    const t = ticks[id];
    if (!t) return;

    const { bid, ask, last, prevLast } = t;
    const inst = allInstruments.find(i => i.id === id);
    const dec  = inst ? Math.max(0, -Math.floor(Math.log10(parseFloat(inst.priceIncrement)||0.00001))) : 5;

    if (last != null) {
      el.priceEl.textContent = last.toFixed(dec);
      const dir = prevLast == null ? '–' : last > prevLast ? '▲' : last < prevLast ? '▼' : '–';
      el.dirEl.textContent = dir;
      el.dirEl.style.color  = dir === '▲' ? C().up : dir === '▼' ? C().down : C().text;
      el.priceEl.style.color = dir === '▲' ? C().up : dir === '▼' ? C().down : C().text;
    }

    if (bid != null && ask != null) {
      el.bidAskEl.textContent = `${bid.toFixed(dec)} / ${ask.toFixed(dec)}`;
      const sp  = spreadPips(id, bid, ask);
      const avg = avgSpread(id);
      if (sp != null && !isNaN(sp)) {
        el.spreadVal.textContent = sp.toFixed(1) + ' pip' + (sp !== 1 ? 's' : '');
        const ratio = avg ? Math.min(sp / (avg * 2), 1) : 0.5;
        el.spreadFill.style.width = (ratio * 100) + '%';
        const thinning = avg && sp > avg * 1.5;
        el.spreadFill.style.background = thinning ? C().down : C().accent;
        el.spreadVal.style.color = thinning ? C().down : C().text;
        el.avgLabel.textContent  = avg ? `avg ${avg.toFixed(1)}` : '';
      }
    }

    el.card.style.border = id === chartInstrId
      ? `2px solid ${C().accent}` : `2px solid transparent`;
  }

  // ── Select chart instrument ───────────────────────────────────────────────────
  function selectChart(id) {
    chartInstrId = id;
    ctx.setState({ chartInstrId });
    const inst = allInstruments.find(i => i.id === id);
    chartTitle.textContent = (inst ? inst.symbol : id.toUpperCase()) + ' — 1-min live';
    selectedIds.forEach(sid => {
      if (cards[sid]) cards[sid].card.style.border =
        sid === id ? `2px solid ${C().accent}` : `2px solid transparent`;
    });
    redrawChart();
    ctx.emit('symbol', id);
  }

  // ── Connection status ─────────────────────────────────────────────────────────
  function setConnStatus(state) {
    const map = {
      connecting:   { color:'#f5a623', text:'Connecting…' },
      live:         { color:'#27ae60', text:'Live' },
      reconnecting: { color:'#e74c3c', text:'Reconnecting…' },
      polling:      { color:'#27ae60', text:'Polling' },
      closed:       { color:'#888',    text:'Session Closed' },
      error:        { color:'#e74c3c', text:'Error — retrying…' },
    };
    const s = map[state] || map.connecting;
    connDot.style.background = s.color;
    connLabel.textContent    = s.text;
    connLabel.style.color    = s.color;
  }

  // ── Process a ticker payload ──────────────────────────────────────────────────
  function applyTicker(id, d) {
    const bid  = parseFloat(d.best_bid);
    const ask  = parseFloat(d.best_ask);
    const last = parseFloat(d.last_price) || ((bid + ask) / 2);
    const ts   = d.timestamp ? parseInt(d.timestamp) : Date.now();

    const prev = ticks[id] ? ticks[id].last : null;
    ticks[id]  = { bid, ask, last, prevLast: prev, ts };

    recordSpread(id, bid, ask);
    ingestTick(id, last, ts);
    updateCard(id);
  }

  // ── REST polling ──────────────────────────────────────────────────────────────
  let sessionClosed = false;

  async function pollOnce() {
    if (destroyed) return;
    let anyOk = false, allClosed = true;

    await Promise.allSettled(selectedIds.map(async id => {
      try {
        const r = await ctx.data.http({ url:`${BASE}/v1/ticker/${id}`, cacheSeconds:0, timeoutMs:5000 });
        if (r.status === 200 && r.data) {
          applyTicker(id, r.data);
          anyOk = true;
          allClosed = false;
        } else if (r.status === 204) {
          // session closed for this instrument — leave allClosed true
        } else {
          allClosed = false; // some other error, not a session close
        }
      } catch(_) {
        allClosed = false;
      }
    }));

    if (destroyed) return;

    if (anyOk) {
      consecutiveErrors = 0;
      sessionClosed = false;
      setConnStatus('polling');
    } else if (allClosed) {
      sessionClosed = true;
      setConnStatus('closed');
    } else {
      consecutiveErrors++;
      if (consecutiveErrors >= 3) setConnStatus('error');
    }
  }

  function startPolling() {
    if (pollTimer) return;
    setConnStatus('connecting');
    pollOnce();
    pollTimer = setInterval(pollOnce, POLL_MS);
  }

  function stopPolling() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  }

  // ── Instrument picker modal ───────────────────────────────────────────────────
  function openPicker() {
    const overlay = document.createElement('div');
    Object.assign(overlay.style, { position:'fixed', inset:'0',
      background:'rgba(0,0,0,0.55)', zIndex:'1000',
      display:'flex', alignItems:'center', justifyContent:'center' });

    const modal = document.createElement('div');
    Object.assign(modal.style, { background: C().background,
      border:`1px solid ${C().grid}`, borderRadius:'10px',
      padding:'18px 20px', width:'340px', maxHeight:'80vh',
      overflowY:'auto', color: C().text, fontSize:'13px' });

    const mTitle = document.createElement('div');
    mTitle.textContent = 'Choose instruments';
    Object.assign(mTitle.style, { fontWeight:'700', fontSize:'15px', marginBottom:'12px' });

    const listEl = document.createElement('div');
    Object.assign(listEl.style, { display:'flex', flexDirection:'column', gap:'6px' });

    allInstruments.forEach(inst => {
      const row = document.createElement('label');
      Object.assign(row.style, { display:'flex', alignItems:'center', gap:'10px',
        padding:'7px 10px', borderRadius:'6px', cursor:'pointer',
        background: isDark() ? '#1a1a2e' : '#f4f4f8' });

      const cb = document.createElement('input');
      cb.type = 'checkbox'; cb.value = inst.id;
      cb.checked = selectedIds.includes(inst.id);
      Object.assign(cb.style, { width:'15px', height:'15px', cursor:'pointer' });

      const lbl = document.createElement('span');
      lbl.textContent = inst.symbol;
      Object.assign(lbl.style, { fontWeight:'600' });

      const cls = document.createElement('span');
      cls.textContent = inst.assetClass || '';
      Object.assign(cls.style, { fontSize:'11px', color:'#888', marginLeft:'auto' });

      row.append(cb, lbl, cls);
      listEl.appendChild(row);
    });

    const btnRow = document.createElement('div');
    Object.assign(btnRow.style, { display:'flex', gap:'8px', marginTop:'14px', justifyContent:'flex-end' });

    const cancelBtn = document.createElement('button');
    cancelBtn.textContent = 'Cancel';
    styleBtn(cancelBtn, false);

    const applyBtn = document.createElement('button');
    applyBtn.textContent = 'Apply';
    styleBtn(applyBtn, true);

    cancelBtn.addEventListener('click', () => overlay.remove());
    applyBtn.addEventListener('click', () => {
      const checked = [...listEl.querySelectorAll('input:checked')].map(cb => cb.value);
      if (!checked.length) return;
      selectedIds = checked;
      if (!selectedIds.includes(chartInstrId)) chartInstrId = selectedIds[0];
      ctx.setState({ selectedIds, chartInstrId });
      overlay.remove();
      buildCards();
      selectChart(chartInstrId);
      // restart polling so new instruments are included immediately
      stopPolling();
      consecutiveErrors = 0;
      startPolling();
    });

    btnRow.append(cancelBtn, applyBtn);
    modal.append(mTitle, listEl, btnRow);
    overlay.appendChild(modal);
    overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
    ctx.mount.appendChild(overlay);
  }

  function styleBtn(btn, primary) {
    Object.assign(btn.style, { padding:'6px 14px', borderRadius:'5px', cursor:'pointer',
      fontSize:'13px', fontWeight:'600', border:'none',
      background: primary ? C().accent : (isDark() ? '#333' : '#ddd'),
      color: primary ? '#fff' : C().text });
  }

  editBtn.addEventListener('click', openPicker);

  // ── Load instruments ──────────────────────────────────────────────────────────
  setConnStatus('connecting');

  try {
    const r = await ctx.data.http({ url:`${BASE}/v1/instruments`, cacheSeconds:300 });
    if (r.status === 200 && r.data) {
      const raw = Array.isArray(r.data) ? r.data : (r.data.instruments || []);
      allInstruments = raw.map(i => ({
        id:             i.instrument_id || i.id,
        symbol:         i.symbol || (i.instrument_id||'').toUpperCase(),
        assetClass:     i.asset_class || '',
        priceIncrement: String(i.price_increment || i.priceIncrement || '0.00001'),
      }));
    }
  } catch(_) {}

  if (!allInstruments.length) {
    allInstruments = [
      { id:'eur-usd', symbol:'EUR/USD', assetClass:'FX',    priceIncrement:'0.00001' },
      { id:'usd-jpy', symbol:'USD/JPY', assetClass:'FX',    priceIncrement:'0.001'   },
      { id:'xau-usd', symbol:'XAU/USD', assetClass:'Metal', priceIncrement:'0.01'    },
      { id:'xti-usd', symbol:'XTI/USD', assetClass:'Oil',   priceIncrement:'0.001'   },
      { id:'uk100',   symbol:'UK100',   assetClass:'Index',  priceIncrement:'0.1'     },
    ];
  }

  // Sanitise saved ids
  selectedIds = selectedIds.filter(id => allInstruments.some(i => i.id === id));
  if (!selectedIds.length) selectedIds = allInstruments.slice(0,4).map(i=>i.id);
  if (!selectedIds.includes(chartInstrId)) chartInstrId = selectedIds[0];

  buildCards();
  makeChart();
  selectChart(chartInstrId);
  startPolling();

  // ── Theme change ──────────────────────────────────────────────────────────────
  ctx.onThemeChange(() => {
    ctx.mount.style.background = C().background;
    ctx.mount.style.color      = C().text;
    topBar.style.borderBottomColor = C().grid;
    makeChart();
    buildCards();
    selectedIds.forEach(id => updateCard(id));
  });

  // ── Resume after off-screen pause ─────────────────────────────────────────────
  const offResume = ctx.onResume(() => {
    consecutiveErrors = 0;
    if (!pollTimer) startPolling();
    else pollOnce(); // immediate refresh to fill the gap
  });
  ctx.onCleanup(offResume);

  // ── Cleanup ────────────────────────────────────────────────────────────────────
  ctx.onCleanup(() => {
    destroyed = true;
    stopPolling();
    if (chart) { try { chart.remove(); } catch(_){} chart = null; }
  });
}
