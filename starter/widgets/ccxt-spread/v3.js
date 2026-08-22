export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Symbol mapping ──────────────────────────────────────────────────────────
  // Each venue has its own wire format; we make these explicit and editable.
  // CCXT (okx/bybit via browser-side ccxt) uses BASE/QUOTE unified form.
  // Kraken: strips separators → BTCUSDT (adapter resolves to XXBTZUSDT)
  // OKX:    dash-separated   → BTC-USDT
  // KuCoin: dash-separated   → BTC-USDT
  // Bybit:  no separator     → BTCUSDT

  const DEFAULT_BASE  = 'BTC';
  const DEFAULT_QUOTE = 'USDT';

  // Restore last-used pair from state
  let base  = ctx.state.base  || DEFAULT_BASE;
  let quote = ctx.state.quote || DEFAULT_QUOTE;

  // Derive each venue's native symbol from base+quote
  function venueSymbols(b, q) {
    return {
      kraken: `${b}${q}`,           // e.g. BTCUSDT  (adapter handles XBT internally)
      okx:    `${b}-${q}`,           // e.g. BTC-USDT
      kucoin: `${b}-${q}`,           // e.g. BTC-USDT
      bybit:  `${b}${q}`,            // e.g. BTCUSDT
      ccxtOkx:   `${b}/${q}`,        // e.g. BTC/USDT  (CCXT unified)
      ccxtBybit: `${b}/${q}`,        // e.g. BTC/USDT  (CCXT unified)
    };
  }

  const INTERVAL = '1m';
  const LIMIT    = 1440; // 24h of 1-min candles

  const VENUES = [
    { id: 'kraken',    label: 'Kraken',       provider: 'kraken', color: '#5b6af0' },
    { id: 'okx',       label: 'OKX',          provider: 'okx',    color: '#0ecb81' },
    { id: 'kucoin',    label: 'KuCoin',       provider: 'kucoin', color: '#23af91' },
    { id: 'bybit',     label: 'Bybit',        provider: 'bybit',  color: '#f7a600' },
    { id: 'ccxtOkx',   label: 'OKX (CCXT)',   provider: 'ccxt',   color: '#a78bfa', ccxtExchange: 'okx'   },
    { id: 'ccxtBybit', label: 'Bybit (CCXT)', provider: 'ccxt',   color: '#fb923c', ccxtExchange: 'bybit' },
  ];

  // ── DOM ─────────────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    display:flex; flex-direction:column; height:100%; background:${colors.background};
    color:${colors.text}; font-family:system-ui,sans-serif; overflow:hidden;
  `;

  // Header
  const header = document.createElement('div');
  header.style.cssText = `
    display:flex; align-items:center; gap:10px; padding:10px 14px 6px;
    flex-shrink:0; flex-wrap:wrap;
  `;
  header.innerHTML = `
    <span style="font-weight:700;font-size:15px;letter-spacing:.3px">Cross-Exchange Spread</span>
    <span style="font-size:12px;opacity:.5;margin-right:auto">24h dispersion · max−min (bps)</span>
  `;

  // Pair selector
  const pairRow = document.createElement('div');
  pairRow.style.cssText = `display:flex;align-items:center;gap:6px;`;
  pairRow.innerHTML = `
    <span style="font-size:12px;opacity:.6">Pair:</span>
    <input id="baseIn"  value="${base}"  maxlength="10"
      style="width:52px;background:${dark?'#1e1e2e':'#f0f0f5'};border:1px solid ${dark?'#333':'#ccc'};
      border-radius:5px;padding:3px 6px;color:${colors.text};font-size:13px;text-transform:uppercase">
    <span style="opacity:.5">/</span>
    <input id="quoteIn" value="${quote}" maxlength="10"
      style="width:52px;background:${dark?'#1e1e2e':'#f0f0f5'};border:1px solid ${dark?'#333':'#ccc'};
      border-radius:5px;padding:3px 6px;color:${colors.text};font-size:13px;text-transform:uppercase">
    <button id="applyBtn"
      style="padding:3px 10px;border-radius:5px;border:none;background:${colors.accent};
      color:#fff;font-size:12px;cursor:pointer;font-weight:600">Go</button>
  `;
  header.appendChild(pairRow);
  ctx.mount.appendChild(header);

  // Symbol legend row
  const legendRow = document.createElement('div');
  legendRow.style.cssText = `
    display:flex; flex-wrap:wrap; gap:6px 14px; padding:0 14px 6px;
    flex-shrink:0;
  `;
  ctx.mount.appendChild(legendRow);

  // Stats bar
  const statsBar = document.createElement('div');
  statsBar.style.cssText = `
    display:flex; gap:16px; padding:4px 14px 6px; flex-shrink:0; flex-wrap:wrap;
  `;
  ctx.mount.appendChild(statsBar);

  // Chart container
  const chartWrap = document.createElement('div');
  chartWrap.style.cssText = `flex:1;min-height:0;position:relative;padding:0 14px 10px;`;
  ctx.mount.appendChild(chartWrap);

  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'width:100%;height:100%;display:block;';
  chartWrap.appendChild(canvas);

  // Loading
  const loadMsg = document.createElement('div');
  loadMsg.style.cssText = `
    position:absolute;inset:0;display:flex;align-items:center;justify-content:center;
    font-size:14px;opacity:.5;
  `;
  loadMsg.textContent = 'Loading…';
  chartWrap.appendChild(loadMsg);

  // ── Chart draw ───────────────────────────────────────────────────────────────
  let dispersionData = []; // [{time, bps}]
  let chartReady = false;

  function drawChart() {
    const dpr = window.devicePixelRatio || 1;
    const W = chartWrap.clientWidth;
    const H = chartWrap.clientHeight;
    canvas.width  = W * dpr;
    canvas.height = H * dpr;
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);

    if (!dispersionData.length) return;

    const pad = { top: 18, right: 14, bottom: 32, left: 48 };
    const cW = W - pad.left - pad.right;
    const cH = H - pad.top  - pad.bottom;

    const bpsVals = dispersionData.map(d => d.bps);
    const maxBps  = Math.max(...bpsVals, 1);
    const avgBps  = bpsVals.reduce((a,b)=>a+b,0) / bpsVals.length;
    const n       = dispersionData.length;

    const xScale = i => pad.left + (i / (n - 1)) * cW;
    const yScale = v => pad.top  + cH - (v / maxBps) * cH;

    // Grid
    g.strokeStyle = colors.grid;
    g.lineWidth   = 0.5;
    const gridLines = 4;
    for (let i = 0; i <= gridLines; i++) {
      const y = pad.top + (i / gridLines) * cH;
      const v = maxBps * (1 - i / gridLines);
      g.beginPath(); g.moveTo(pad.left, y); g.lineTo(pad.left + cW, y); g.stroke();
      g.fillStyle = colors.text; g.font = '10px system-ui'; g.textAlign = 'right';
      g.globalAlpha = 0.55;
      g.fillText(v.toFixed(1), pad.left - 5, y + 3);
      g.globalAlpha = 1;
    }

    // X axis time labels (every 4h)
    const every4h = Math.floor(240 / 1);
    g.fillStyle = colors.text; g.font = '10px system-ui'; g.textAlign = 'center'; g.globalAlpha = 0.45;
    for (let i = 0; i < n; i += every4h) {
      const d = dispersionData[i];
      const x = xScale(i);
      const t = new Date(d.time * 1000);
      const lbl = t.getUTCHours().toString().padStart(2,'0') + ':00';
      g.fillText(lbl, x, H - pad.bottom + 14);
    }
    g.globalAlpha = 1;

    // Axes
    g.strokeStyle = colors.grid; g.lineWidth = 1;
    g.beginPath(); g.moveTo(pad.left, pad.top); g.lineTo(pad.left, pad.top + cH); g.stroke();
    g.beginPath(); g.moveTo(pad.left, pad.top + cH); g.lineTo(pad.left + cW, pad.top + cH); g.stroke();

    // Area fill
    const grad = g.createLinearGradient(0, pad.top, 0, pad.top + cH);
    grad.addColorStop(0, colors.accent + 'cc');
    grad.addColorStop(1, colors.accent + '11');
    g.beginPath();
    g.moveTo(xScale(0), yScale(dispersionData[0].bps));
    for (let i = 1; i < n; i++) g.lineTo(xScale(i), yScale(dispersionData[i].bps));
    g.lineTo(xScale(n-1), pad.top + cH);
    g.lineTo(xScale(0),   pad.top + cH);
    g.closePath();
    g.fillStyle = grad;
    g.fill();

    // Line
    g.beginPath();
    g.strokeStyle = colors.accent;
    g.lineWidth = 1.5;
    g.moveTo(xScale(0), yScale(dispersionData[0].bps));
    for (let i = 1; i < n; i++) g.lineTo(xScale(i), yScale(dispersionData[i].bps));
    g.stroke();

    // Avg line
    const avgY = yScale(avgBps);
    g.beginPath();
    g.setLineDash([4, 3]);
    g.strokeStyle = dark ? 'rgba(255,255,255,0.35)' : 'rgba(0,0,0,0.28)';
    g.lineWidth = 1;
    g.moveTo(pad.left, avgY); g.lineTo(pad.left + cW, avgY);
    g.stroke();
    g.setLineDash([]);
    g.fillStyle = dark ? 'rgba(255,255,255,0.45)' : 'rgba(0,0,0,0.4)';
    g.font = '10px system-ui'; g.textAlign = 'left'; g.globalAlpha = 0.7;
    g.fillText('avg ' + avgBps.toFixed(1), pad.left + 4, avgY - 3);
    g.globalAlpha = 1;

    // Y axis label
    g.save(); g.translate(11, pad.top + cH/2); g.rotate(-Math.PI/2);
    g.fillStyle = colors.text; g.font = '10px system-ui'; g.textAlign = 'center'; g.globalAlpha = 0.45;
    g.fillText('bps', 0, 0);
    g.restore(); g.globalAlpha = 1;

    chartReady = true;
  }

  // ── Legend update ────────────────────────────────────────────────────────────
  function updateLegend(syms) {
    legendRow.innerHTML = '';
    VENUES.forEach(v => {
      const sym = syms[v.id] || '—';
      const chip = document.createElement('span');
      chip.style.cssText = `
        display:inline-flex;align-items:center;gap:4px;font-size:11px;
        background:${v.color}22;border-radius:4px;padding:2px 7px;
        border:1px solid ${v.color}55;
      `;
      chip.innerHTML = `
        <span style="width:8px;height:8px;border-radius:50%;background:${v.color};display:inline-block"></span>
        <strong style="color:${v.color}">${v.label}</strong>
        <span style="opacity:.65;font-family:monospace">${sym}</span>
      `;
      legendRow.appendChild(chip);
    });
  }

  // ── Stats bar update ─────────────────────────────────────────────────────────
  function updateStats(data) {
    if (!data.length) return;
    const bpsVals = data.map(d => d.bps);
    const cur  = bpsVals[bpsVals.length - 1];
    const avg  = bpsVals.reduce((a,b)=>a+b,0) / bpsVals.length;
    const max  = Math.max(...bpsVals);
    const min  = Math.min(...bpsVals);
    const fmt  = v => v.toFixed(1) + ' bps';
    statsBar.innerHTML = `
      ${[
        ['Current', fmt(cur), colors.accent],
        ['24h Avg', fmt(avg), colors.text],
        ['24h Max', fmt(max), colors.down],
        ['24h Min', fmt(min), colors.up],
      ].map(([lbl, val, col]) => `
        <div style="display:flex;flex-direction:column;gap:1px">
          <span style="font-size:10px;opacity:.5">${lbl}</span>
          <span style="font-size:14px;font-weight:700;color:${col}">${val}</span>
        </div>
      `).join('<div style="width:1px;background:'+colors.grid+';align-self:stretch;margin:0 2px"></div>')}
    `;
  }

  // ── Data fetch ───────────────────────────────────────────────────────────────
  async function fetchAll(b, q) {
    loadMsg.style.display = 'flex';
    loadMsg.textContent   = `Fetching ${b}/${q} candles…`;
    dispersionData = [];

    const syms = venueSymbols(b, q);
    updateLegend(syms);

    const requests = VENUES.map(v => {
      const sym = syms[v.id];
      const params = { symbol: sym, interval: INTERVAL, limit: LIMIT, provider: v.provider };
      if (v.ccxtExchange) params.account = v.ccxtExchange; // CCXT uses account param for exchangeId
      return ctx.data.history(params)
        .then(candles => ({ id: v.id, candles }))
        .catch(() => ({ id: v.id, candles: [] }));
    });

    const results = await Promise.all(requests);

    // Build map: venueId -> Map<time -> close>
    const maps = {};
    let anyData = false;
    results.forEach(({ id, candles }) => {
      maps[id] = new Map();
      candles.forEach(c => { maps[id].set(c.time, c.close); });
      if (candles.length) anyData = true;
    });

    if (!anyData) {
      loadMsg.textContent = `No data for ${b}/${q} — check the pair`;
      return;
    }

    // Collect all timestamps present in at least 3 venues
    const timeCount = new Map();
    VENUES.forEach(v => {
      maps[v.id].forEach((_, t) => {
        timeCount.set(t, (timeCount.get(t) || 0) + 1);
      });
    });
    const times = [...timeCount.keys()]
      .filter(t => timeCount.get(t) >= 3)
      .sort((a, b) => a - b);

    if (!times.length) {
      loadMsg.textContent = `Not enough overlapping data for ${b}/${q}`;
      return;
    }

    // Compute dispersion at each shared timestamp
    dispersionData = times.map(t => {
      const prices = VENUES
        .map(v => maps[v.id].get(t))
        .filter(p => p != null && p > 0);
      if (prices.length < 2) return null;
      const mn  = Math.min(...prices);
      const mx  = Math.max(...prices);
      const mid = (mn + mx) / 2;
      const bps = mid > 0 ? ((mx - mn) / mid) * 10000 : 0;
      return { time: t, bps };
    }).filter(Boolean);

    loadMsg.style.display = 'none';
    updateStats(dispersionData);
    drawChart();
  }

  // ── Resize ────────────────────────────────────────────────────────────────────
  const ro = new ResizeObserver(() => { if (chartReady) drawChart(); });
  ro.observe(chartWrap);
  ctx.onCleanup(() => ro.disconnect());

  // ── Theme change ──────────────────────────────────────────────────────────────
  ctx.onThemeChange(() => { if (chartReady) drawChart(); });

  // ── Pair input wiring ─────────────────────────────────────────────────────────
  const baseIn  = () => pairRow.querySelector('#baseIn');
  const quoteIn = () => pairRow.querySelector('#quoteIn');
  const applyBtn = () => pairRow.querySelector('#applyBtn');

  function applyPair() {
    const b = (baseIn().value  || '').trim().toUpperCase() || DEFAULT_BASE;
    const q = (quoteIn().value || '').trim().toUpperCase() || DEFAULT_QUOTE;
    baseIn().value  = b;
    quoteIn().value = q;
    if (b === base && q === quote) return;
    base = b; quote = q;
    ctx.setState({ base, quote });
    ctx.emit('symbol', `${b}/${q}`);
    fetchAll(b, q);
  }

  pairRow.querySelector('#applyBtn').addEventListener('click', applyPair);
  pairRow.querySelector('#baseIn') .addEventListener('keydown', e => { if (e.key === 'Enter') applyPair(); });
  pairRow.querySelector('#quoteIn').addEventListener('keydown', e => { if (e.key === 'Enter') applyPair(); });

  // React to wired symbol events from other widgets
  const offSymbol = ctx.on('symbol', s => {
    if (!s) return;
    const parts = s.replace(/[-_]/g, '/').toUpperCase().split('/');
    if (parts.length !== 2) return;
    const [b, q] = parts;
    if (b === base && q === quote) return;
    base = b; quote = q;
    baseIn().value  = b;
    quoteIn().value = q;
    ctx.setState({ base, quote });
    fetchAll(b, q);
  });
  ctx.onCleanup(offSymbol);

  // Resume after screen wakes
  ctx.onResume(() => fetchAll(base, quote));

  // Initial load
  fetchAll(base, quote);
}
