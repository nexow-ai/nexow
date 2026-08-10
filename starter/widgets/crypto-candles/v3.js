export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Persisted state ──────────────────────────────────────────────────
  const INTERVALS = ['1m', '5m', '15m', '1h', '4h', '1d'];
  let symbol   = ctx.state.symbol   || 'BTCUSDT';
  let interval = ctx.state.interval || '15m';

  // ── Root layout ──────────────────────────────────────────────────────
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;display:flex;flex-direction:column;height:100%;background:${colors.background};color:${colors.text};overflow:hidden;`;

  // Header
  const header = document.createElement('div');
  header.style.cssText = `display:flex;align-items:center;gap:8px;padding:8px 12px;flex-wrap:wrap;border-bottom:1px solid ${colors.grid};flex-shrink:0;`;

  // Symbol input
  const symInput = document.createElement('input');
  symInput.value = symbol;
  symInput.style.cssText = `background:${dark?'#1e2130':'#f0f0f0'};border:1px solid ${colors.grid};color:${colors.text};border-radius:6px;padding:4px 8px;font-size:13px;width:110px;font-weight:700;text-transform:uppercase;`;

  // Interval buttons
  const tfBar = document.createElement('div');
  tfBar.style.cssText = `display:flex;gap:4px;`;
  const tfBtns = {};
  INTERVALS.forEach(iv => {
    const b = document.createElement('button');
    b.textContent = iv;
    b.style.cssText = `border:1px solid ${colors.grid};border-radius:5px;padding:3px 8px;font-size:12px;cursor:pointer;transition:background .15s;`;
    b.onclick = () => { interval = iv; ctx.setState({ interval }); ctx.emit('timeframe', iv); highlightTf(); reload(); };
    tfBtns[iv] = b;
    tfBar.appendChild(b);
  });

  function highlightTf() {
    INTERVALS.forEach(iv => {
      const b = tfBtns[iv];
      b.style.background = iv === interval ? colors.accent : 'transparent';
      b.style.color      = iv === interval ? '#fff' : colors.text;
    });
  }
  highlightTf();

  // Price + badge
  const priceEl = document.createElement('span');
  priceEl.style.cssText = `font-size:16px;font-weight:700;margin-left:auto;`;
  const badgeEl = document.createElement('span');
  badgeEl.style.cssText = `font-size:12px;padding:2px 7px;border-radius:10px;font-weight:600;`;

  header.appendChild(symInput);
  header.appendChild(tfBar);
  header.appendChild(priceEl);
  header.appendChild(badgeEl);
  ctx.mount.appendChild(header);

  // Canvas container
  const canvasWrap = document.createElement('div');
  canvasWrap.style.cssText = `flex:1;position:relative;overflow:hidden;`;
  ctx.mount.appendChild(canvasWrap);

  const canvas = document.createElement('canvas');
  canvas.style.cssText = `position:absolute;inset:0;`;
  canvasWrap.appendChild(canvas);

  // Status overlay
  const statusEl = document.createElement('div');
  statusEl.style.cssText = `position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:14px;color:${colors.text};pointer-events:none;`;
  statusEl.textContent = 'Loading…';
  canvasWrap.appendChild(statusEl);

  const dpr = window.devicePixelRatio || 1;
  let W = 0, H = 0;

  function resizeCanvas() {
    W = canvasWrap.clientWidth;
    H = canvasWrap.clientHeight;
    canvas.width  = W * dpr;
    canvas.height = H * dpr;
    canvas.style.width  = W + 'px';
    canvas.style.height = H + 'px';
    drawChart();
  }

  // ── Chart state ──────────────────────────────────────────────────────
  let candles   = [];
  let hoverIdx  = -1;
  let unsub     = null;
  const PAD = { top: 12, right: 10, bottom: 24, left: 72 };
  const VOL_RATIO = 0.22;

  function priceArea() {
    return { x: PAD.left, y: PAD.top, w: W - PAD.left - PAD.right, h: (H - PAD.top - PAD.bottom) * (1 - VOL_RATIO) };
  }
  function volArea() {
    const pa = priceArea();
    return { x: PAD.left, y: pa.y + pa.h + 4, w: pa.w, h: (H - PAD.top - PAD.bottom) * VOL_RATIO - 4 };
  }

  // ── Draw ─────────────────────────────────────────────────────────────
  function drawChart() {
    const ctx2 = canvas.getContext('2d');
    ctx2.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx2.clearRect(0, 0, W, H);

    if (!candles.length) return;
    statusEl.style.display = 'none';

    const pa = priceArea();
    const va = volArea();
    const n  = candles.length;

    const candleW = Math.max(1, pa.w / n);
    const bodyW   = Math.max(1, candleW * 0.6);

    // Price range
    let pMin = Infinity, pMax = -Infinity;
    candles.forEach(c => { pMin = Math.min(pMin, c.low); pMax = Math.max(pMax, c.high); });
    const pPad = (pMax - pMin) * 0.05 || 1;
    pMin -= pPad; pMax += pPad;

    // Volume range
    let vMax = 0;
    candles.forEach(c => { vMax = Math.max(vMax, c.volume); });

    const px = i => pa.x + (i + 0.5) * candleW;
    const py = p => pa.y + pa.h - ((p - pMin) / (pMax - pMin)) * pa.h;
    const vy = v => va.y + va.h - (v / (vMax || 1)) * va.h;

    // Grid
    ctx2.strokeStyle = colors.grid;
    ctx2.lineWidth   = 0.5;
    const pSteps = 5;
    for (let i = 0; i <= pSteps; i++) {
      const price = pMin + (pMax - pMin) * (i / pSteps);
      const y     = py(price);
      ctx2.beginPath(); ctx2.moveTo(pa.x, y); ctx2.lineTo(pa.x + pa.w, y); ctx2.stroke();
      ctx2.fillStyle = colors.text;
      ctx2.font = '10px system-ui';
      ctx2.textAlign = 'right';
      ctx2.fillText(fmtPrice(price), pa.x - 4, y + 3);
    }

    // X-axis time labels
    const labelEvery = Math.max(1, Math.round(n / 6));
    ctx2.fillStyle   = colors.text;
    ctx2.font        = '10px system-ui';
    ctx2.textAlign   = 'center';
    candles.forEach((c, i) => {
      if (i % labelEvery !== 0) return;
      const x = px(i);
      const d = new Date(c.time * 1000);
      const label = interval === '1d'
        ? d.toLocaleDateString(undefined, { month:'short', day:'numeric' })
        : d.toLocaleTimeString(undefined, { hour:'2-digit', minute:'2-digit' });
      ctx2.fillText(label, x, pa.y + pa.h + va.h + 18);
    });

    // Candles + volume
    candles.forEach((c, i) => {
      const isUp   = c.close >= c.open;
      const col    = isUp ? colors.up : colors.down;
      const x      = px(i);
      const bodyY1 = py(Math.max(c.open, c.close));
      const bodyY2 = py(Math.min(c.open, c.close));
      const bh     = Math.max(1, bodyY2 - bodyY1);

      // Wick
      ctx2.strokeStyle = col;
      ctx2.lineWidth   = 1;
      ctx2.beginPath();
      ctx2.moveTo(x, py(c.high));
      ctx2.lineTo(x, py(c.low));
      ctx2.stroke();

      // Body
      ctx2.fillStyle = col;
      ctx2.fillRect(x - bodyW / 2, bodyY1, bodyW, bh);

      // Volume bar
      ctx2.fillStyle = col + '88';
      ctx2.fillRect(x - bodyW / 2, vy(c.volume), bodyW, va.y + va.h - vy(c.volume));
    });

    // Hover crosshair
    if (hoverIdx >= 0 && hoverIdx < n) {
      const c = candles[hoverIdx];
      const x = px(hoverIdx);
      ctx2.strokeStyle = colors.text + '66';
      ctx2.lineWidth   = 0.5;
      ctx2.setLineDash([4, 3]);
      ctx2.beginPath(); ctx2.moveTo(x, pa.y); ctx2.lineTo(x, pa.y + pa.h); ctx2.stroke();
      ctx2.setLineDash([]);

      // Tooltip
      const tt = [
        `O ${fmtPrice(c.open)}`,
        `H ${fmtPrice(c.high)}`,
        `L ${fmtPrice(c.low)}`,
        `C ${fmtPrice(c.close)}`,
        `V ${fmtVol(c.volume)}`,
      ].join('   ');
      ctx2.fillStyle = dark ? '#1e2130dd' : '#ffffffdd';
      ctx2.fillRect(pa.x, pa.y - 1, pa.w, 16);
      ctx2.fillStyle = colors.text;
      ctx2.font      = '10px system-ui';
      ctx2.textAlign = 'left';
      ctx2.fillText(tt, pa.x + 4, pa.y + 11);
    }
  }

  // ── Formatting ───────────────────────────────────────────────────────
  function fmtPrice(p) {
    return p < 1 ? p.toFixed(6) : p < 100 ? p.toFixed(4) : p.toFixed(2);
  }
  function fmtVol(v) {
    if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M';
    if (v >= 1e3) return (v / 1e3).toFixed(2) + 'K';
    return v.toFixed(2);
  }

  // ── 24h stats ────────────────────────────────────────────────────────
  async function fetch24h() {
    const sym = symbol;
    const r = await ctx.data.http({ url: `https://api.binance.com/api/v3/ticker/24hr?symbol=${sym}`, cacheSeconds: 30 });
    if (r.status !== 200) return;
    const d = r.data;
    const price  = parseFloat(d.lastPrice);
    const change = parseFloat(d.priceChangePercent);
    priceEl.textContent = fmtPrice(price);
    badgeEl.textContent = (change >= 0 ? '+' : '') + change.toFixed(2) + '%';
    badgeEl.style.background = change >= 0 ? colors.up + 'cc' : colors.down + 'cc';
    badgeEl.style.color = '#fff';
  }

  // ── Load history ─────────────────────────────────────────────────────
  async function loadHistory() {
    statusEl.style.display = 'flex';
    statusEl.textContent   = 'Loading…';
    try {
      const data = await ctx.data.history({ symbol, interval, limit: 300, provider: 'binance' });
      if (!data || !data.length) {
        statusEl.textContent = `No data for ${symbol}`;
        candles = [];
        return;
      }
      candles = data.map(c => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume }));
      statusEl.style.display = 'none';
      drawChart();
    } catch (e) {
      statusEl.textContent = `Error: ${e.message}`;
      candles = [];
    }
  }

  // ── Live subscription ─────────────────────────────────────────────────
  function subscribe() {
    if (unsub) { unsub(); unsub = null; }
    unsub = ctx.data.subscribe({ symbol, interval, provider: 'binance' }, liveCandle => {
      if (!liveCandle) return;
      const c = { time: liveCandle.time, open: liveCandle.open, high: liveCandle.high, low: liveCandle.low, close: liveCandle.close, volume: liveCandle.volume };
      if (candles.length && candles[candles.length - 1].time === c.time) {
        candles[candles.length - 1] = c;
      } else if (c.time > (candles[candles.length - 1]?.time ?? 0)) {
        candles.push(c);
        if (candles.length > 350) candles.shift();
      }
      priceEl.textContent = fmtPrice(c.close);
      drawChart();
    });
  }

  // ── Full reload ───────────────────────────────────────────────────────
  async function reload() {
    if (unsub) { unsub(); unsub = null; }
    candles = [];
    await loadHistory();
    await fetch24h();
    subscribe();
  }

  // ── Symbol input handler ──────────────────────────────────────────────
  symInput.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    const s = symInput.value.trim().toUpperCase();
    if (!s) return;
    symbol = s;
    ctx.setState({ symbol });
    ctx.emit('symbol', symbol);
    reload();
  });
  symInput.addEventListener('blur', () => {
    const s = symInput.value.trim().toUpperCase();
    if (s && s !== symbol) { symbol = s; ctx.setState({ symbol }); ctx.emit('symbol', symbol); reload(); }
  });

  // ── Wire in ───────────────────────────────────────────────────────────
  const offSym = ctx.on('symbol', s => { if (s && s !== symbol) { symbol = s; symInput.value = s; ctx.setState({ symbol }); reload(); } });
  const offTf  = ctx.on('timeframe', tf => { if (tf && INTERVALS.includes(tf) && tf !== interval) { interval = tf; ctx.setState({ interval }); highlightTf(); reload(); } });
  ctx.onCleanup(offSym);
  ctx.onCleanup(offTf);

  // ── Hover ─────────────────────────────────────────────────────────────
  canvas.addEventListener('mousemove', e => {
    const rect = canvas.getBoundingClientRect();
    const mx   = e.clientX - rect.left;
    const pa   = priceArea();
    const n    = candles.length;
    if (!n) return;
    const candleW = pa.w / n;
    hoverIdx = Math.max(0, Math.min(n - 1, Math.floor((mx - pa.x) / candleW)));
    drawChart();
  });
  canvas.addEventListener('mouseleave', () => { hoverIdx = -1; drawChart(); });

  // ── Resize ────────────────────────────────────────────────────────────
  const ro = new ResizeObserver(() => resizeCanvas());
  ro.observe(canvasWrap);
  ctx.onCleanup(() => ro.disconnect());

  // ── Resume: refetch history to fill any gap ───────────────────────────
  const offResume = ctx.onResume(async () => {
    await loadHistory();
    await fetch24h();
  });
  ctx.onCleanup(offResume);

  // ── Theme change ──────────────────────────────────────────────────────
  const offTheme = ctx.onThemeChange(() => drawChart());
  ctx.onCleanup(offTheme);

  // ── Cleanup ───────────────────────────────────────────────────────────
  ctx.onCleanup(() => { if (unsub) unsub(); });

  // ── Initial load ──────────────────────────────────────────────────────
  resizeCanvas();
  await reload();
}
