export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Persisted state ───────────────────────────────────────────────────────
  let symbol   = ctx.state.symbol   || 'BTCUSDT';
  let interval = ctx.state.interval || '15m';

  const INTERVALS = ['1m','5m','15m','1h','4h','1d'];
  const LIMIT = 300;

  // ── Root layout ───────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `display:flex;flex-direction:column;height:100%;background:${colors.background};color:${colors.text};font-family:system-ui,sans-serif;overflow:hidden;box-sizing:border-box;`;

  // ── Header bar ────────────────────────────────────────────────────────────
  const header = document.createElement('div');
  header.style.cssText = `display:flex;align-items:center;gap:8px;padding:8px 12px;flex-shrink:0;flex-wrap:wrap;border-bottom:1px solid ${colors.grid};`;
  ctx.mount.appendChild(header);

  // Symbol input
  const symInput = document.createElement('input');
  symInput.value = symbol;
  symInput.style.cssText = `background:${dark?'#1e2230':'#f0f2f5'};color:${colors.text};border:1px solid ${colors.grid};border-radius:6px;padding:4px 8px;font-size:13px;font-weight:700;width:110px;text-transform:uppercase;`;
  symInput.title = 'Symbol (e.g. ETHUSDT)';
  header.appendChild(symInput);

  // Interval pills
  const pillBox = document.createElement('div');
  pillBox.style.cssText = `display:flex;gap:4px;`;
  header.appendChild(pillBox);

  const pills = {};
  INTERVALS.forEach(iv => {
    const btn = document.createElement('button');
    btn.textContent = iv;
    btn.style.cssText = `border:none;border-radius:5px;padding:4px 9px;font-size:12px;cursor:pointer;transition:background .15s;`;
    btn.onclick = () => { if (interval !== iv) { interval = iv; ctx.setState({ interval }); applyPills(); reload(); } };
    pills[iv] = btn;
    pillBox.appendChild(btn);
  });

  // Price + badge
  const priceLbl = document.createElement('span');
  priceLbl.style.cssText = `font-size:16px;font-weight:700;margin-left:auto;`;
  header.appendChild(priceLbl);

  const badge = document.createElement('span');
  badge.style.cssText = `font-size:12px;font-weight:600;padding:3px 7px;border-radius:5px;`;
  header.appendChild(badge);

  function applyPills() {
    INTERVALS.forEach(iv => {
      const active = iv === interval;
      pills[iv].style.background = active ? colors.accent : (dark ? '#2a2e3e' : '#e4e6ed');
      pills[iv].style.color      = active ? '#fff' : colors.text;
      pills[iv].style.fontWeight = active ? '700' : '400';
    });
  }
  applyPills();

  function updatePriceBadge(price, chg) {
    priceLbl.textContent = price != null
      ? Number(price).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      : '—';
    if (chg != null) {
      const positive = chg >= 0;
      badge.textContent = (positive ? '+' : '') + chg.toFixed(2) + '%';
      badge.style.background = positive ? (dark?'#1a3a2a':'#d4f4e0') : (dark?'#3a1a1a':'#fde8e8');
      badge.style.color      = positive ? colors.up : colors.down;
    }
  }

  // ── Canvas area ───────────────────────────────────────────────────────────
  const canvasWrap = document.createElement('div');
  canvasWrap.style.cssText = `position:relative;flex:1;min-height:0;`;
  ctx.mount.appendChild(canvasWrap);

  const loadMsg = document.createElement('div');
  loadMsg.style.cssText = `position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);font-size:14px;color:${colors.text};opacity:.5;z-index:2;`;
  loadMsg.textContent = 'Loading…';
  canvasWrap.appendChild(loadMsg);

  const canvas = document.createElement('canvas');
  canvas.style.cssText = `position:absolute;inset:0;width:100%;height:100%;`;
  canvasWrap.appendChild(canvas);
  const dpr = window.devicePixelRatio || 1;

  let W = 0, H = 0;
  const ro = new ResizeObserver(() => {
    const r = canvasWrap.getBoundingClientRect();
    W = r.width; H = r.height;
    canvas.width  = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    draw();
  });
  ro.observe(canvasWrap);
  ctx.onCleanup(() => ro.disconnect());

  // ── Data state ────────────────────────────────────────────────────────────
  let candles   = [];
  let hoverIdx  = null;
  let change24h = null;
  let unsubLive = null;

  // ── 24h ticker ────────────────────────────────────────────────────────────
  async function fetch24h(sym) {
    const r = await ctx.data.http({
      url: `https://api.binance.com/api/v3/ticker/24hr?symbol=${sym}`,
      cacheSeconds: 30
    });
    if (r.status === 200 && r.data) {
      change24h = parseFloat(r.data.priceChangePercent);
    }
  }

  // ── Klines fetch ──────────────────────────────────────────────────────────
  async function fetchCandles(sym, iv) {
    const r = await ctx.data.http({
      url: `https://api.binance.com/api/v3/klines?symbol=${sym}&interval=${iv}&limit=${LIMIT}`,
      cacheSeconds: 5
    });
    if (r.status !== 200 || !Array.isArray(r.data)) return null;
    return r.data.map(k => ({
      time:   k[0] / 1000,
      open:   parseFloat(k[1]),
      high:   parseFloat(k[2]),
      low:    parseFloat(k[3]),
      close:  parseFloat(k[4]),
      volume: parseFloat(k[5]),
    }));
  }

  // ── Live subscription via ctx.data.subscribe ──────────────────────────────
  function startLive(sym, iv) {
    stopLive();
    unsubLive = ctx.data.subscribe({ symbol: sym, interval: iv, provider: 'binance' }, (candle) => {
      if (!candle || !candles.length) return;
      const updated = {
        time:   candle.time,
        open:   candle.open,
        high:   candle.high,
        low:    candle.low,
        close:  candle.close,
        volume: candle.volume,
      };
      const last = candles[candles.length - 1];
      if (last.time === updated.time) {
        candles[candles.length - 1] = updated;
      } else if (updated.time > last.time) {
        candles.push(updated);
        if (candles.length > LIMIT + 10) candles.shift();
      }
      if (hoverIdx === null) updatePriceBadge(updated.close, change24h);
      draw();
    });
  }

  function stopLive() {
    if (unsubLive) { try { unsubLive(); } catch(_){} unsubLive = null; }
  }
  ctx.onCleanup(stopLive);

  // ── Main reload ───────────────────────────────────────────────────────────
  async function reload() {
    stopLive();
    candles = [];
    loadMsg.style.display = 'block';
    loadMsg.textContent = 'Loading…';
    draw();

    const sym = symbol.toUpperCase().trim();
    const [data] = await Promise.all([fetchCandles(sym, interval), fetch24h(sym)]);

    if (!data) {
      loadMsg.textContent = `No data for ${sym}`;
      return;
    }
    loadMsg.style.display = 'none';
    candles = data;
    updatePriceBadge(candles[candles.length - 1]?.close, change24h);
    draw();
    startLive(sym, interval);
  }

  // ── Drawing ───────────────────────────────────────────────────────────────
  const PAD = { top: 12, right: 60, bottom: 6, left: 8 };
  const VOL_FRAC = 0.20;
  const PRICE_VOL_GAP = 4;

  function draw() {
    if (!W || !H) return;
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);

    if (!candles.length) return;

    const totalH = H;
    const volH   = totalH * VOL_FRAC - PRICE_VOL_GAP;
    const priceH = totalH * (1 - VOL_FRAC) - PAD.top;
    const plotW  = W - PAD.left - PAD.right;

    const n    = candles.length;
    const cw   = Math.max(1, plotW / n);
    const body = Math.max(1, cw * 0.6);

    let pmin = Infinity, pmax = -Infinity, vmax = 0;
    candles.forEach(c => {
      if (c.low  < pmin) pmin = c.low;
      if (c.high > pmax) pmax = c.high;
      if (c.volume > vmax) vmax = c.volume;
    });
    const pRange = pmax - pmin || 1;

    const priceY = (p) => PAD.top + priceH * (1 - (p - pmin) / pRange);
    const volY   = (v) => totalH - (volH * v / vmax);

    // Grid lines
    g.strokeStyle = colors.grid;
    g.lineWidth = 0.5;
    const levels = 5;
    for (let i = 0; i <= levels; i++) {
      const p = pmin + pRange * (i / levels);
      const y = priceY(p);
      g.beginPath();
      g.moveTo(PAD.left, y);
      g.lineTo(W - PAD.right, y);
      g.stroke();
      g.fillStyle = colors.text;
      g.globalAlpha = 0.55;
      g.font = '10px system-ui';
      g.textAlign = 'left';
      g.fillText(
        p.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 }),
        W - PAD.right + 4, y + 3
      );
      g.globalAlpha = 1;
    }

    // Candles + volume
    candles.forEach((c, i) => {
      const x  = PAD.left + i * cw;
      const cx = x + cw / 2;
      const up  = c.close >= c.open;
      const col = up ? colors.up : colors.down;

      g.strokeStyle = col;
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(cx, priceY(c.high));
      g.lineTo(cx, priceY(c.low));
      g.stroke();

      const y1 = priceY(Math.max(c.open, c.close));
      const y2 = priceY(Math.min(c.open, c.close));
      const bh = Math.max(1, y2 - y1);
      g.fillStyle = col;
      g.fillRect(cx - body / 2, y1, body, bh);

      g.globalAlpha = 0.45;
      g.fillStyle = col;
      const vy = volY(c.volume);
      g.fillRect(cx - body / 2, vy, body, totalH - vy);
      g.globalAlpha = 1;
    });

    // Hover crosshair + tooltip
    if (hoverIdx !== null && hoverIdx >= 0 && hoverIdx < n) {
      const c  = candles[hoverIdx];
      const cx = PAD.left + hoverIdx * cw + cw / 2;
      g.strokeStyle = colors.text;
      g.globalAlpha = 0.3;
      g.lineWidth = 1;
      g.setLineDash([4, 4]);
      g.beginPath(); g.moveTo(cx, 0); g.lineTo(cx, totalH); g.stroke();
      g.setLineDash([]);
      g.globalAlpha = 1;

      const lines = [
        `O: ${c.open.toFixed(2)}`,
        `H: ${c.high.toFixed(2)}`,
        `L: ${c.low.toFixed(2)}`,
        `C: ${c.close.toFixed(2)}`,
        `V: ${(c.volume / 1000).toFixed(1)}K`,
      ];
      const tw = 110, th = lines.length * 16 + 10;
      const tx = cx + 10 + tw > W - PAD.right ? cx - tw - 10 : cx + 10;
      const by = PAD.top + 10;
      g.fillStyle = dark ? 'rgba(20,22,35,0.88)' : 'rgba(240,242,248,0.92)';
      g.beginPath();
      if (g.roundRect) g.roundRect(tx, by, tw, th, 6); else g.rect(tx, by, tw, th);
      g.fill();
      g.font = '11px system-ui';
      g.textAlign = 'left';
      lines.forEach((l, i) => {
        g.fillStyle = i === 1 ? colors.up : i === 2 ? colors.down : colors.text;
        g.fillText(l, tx + 8, by + 16 + i * 16);
      });
    }
  }

  // ── Mouse hover ───────────────────────────────────────────────────────────
  canvas.addEventListener('mousemove', (e) => {
    const rect = canvas.getBoundingClientRect();
    const mx   = e.clientX - rect.left;
    const cw   = Math.max(1, (W - PAD.left - PAD.right) / candles.length);
    hoverIdx   = Math.floor((mx - PAD.left) / cw);
    if (hoverIdx < 0 || hoverIdx >= candles.length) hoverIdx = null;
    draw();
    if (hoverIdx !== null) updatePriceBadge(candles[hoverIdx].close, change24h);
  });
  canvas.addEventListener('mouseleave', () => {
    hoverIdx = null;
    draw();
    if (candles.length) updatePriceBadge(candles[candles.length - 1].close, change24h);
  });

  // ── Symbol input ──────────────────────────────────────────────────────────
  function commitSymbol() {
    const v = symInput.value.toUpperCase().trim();
    if (v && v !== symbol) {
      symbol = v;
      ctx.setState({ symbol });
      ctx.emit('symbol', symbol);
      reload();
    }
  }
  symInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') commitSymbol(); });
  symInput.addEventListener('blur', commitSymbol);

  // ── Wire: incoming symbol / timeframe ────────────────────────────────────
  const offSym = ctx.on('symbol', (s) => {
    if (s && s !== symbol) { symbol = s; symInput.value = s; ctx.setState({ symbol }); reload(); }
  });
  ctx.onCleanup(offSym);

  const offTf = ctx.on('timeframe', (tf) => {
    if (tf && INTERVALS.includes(tf) && tf !== interval) {
      interval = tf; ctx.setState({ interval }); applyPills(); reload();
    }
  });
  ctx.onCleanup(offTf);

  // ── Theme + resume ────────────────────────────────────────────────────────
  ctx.onThemeChange(() => {
    ctx.mount.style.background = ctx.theme.colors.background;
    ctx.mount.style.color      = ctx.theme.colors.text;
    header.style.borderBottomColor = ctx.theme.colors.grid;
    applyPills();
    draw();
  });

  const offResume = ctx.onResume(() => reload());
  ctx.onCleanup(offResume);

  // ── Go ────────────────────────────────────────────────────────────────────
  reload();
}
