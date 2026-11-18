export async function render(ctx) {
  const C = ctx.theme.colors;
  const INTERVALS = ['1m', '5m', '15m', '1h', '4h', '1d'];
  const IV_SEC = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 };
  const DEFAULT_WATCH = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT'];
  const S = ctx.state || {};
  let symbol = S.symbol || 'BTCUSDT';
  let interval = INTERVALS.includes(S.interval) ? S.interval : '15m';
  let chartType = S.chartType === 'line' ? 'line' : 'candles';
  let ind = Object.assign({ sma: true, ema: false, bb: false, vol: true }, S.ind || {});
  let watch = Array.isArray(S.watch) && S.watch.length ? S.watch.slice(0, 8) : DEFAULT_WATCH.slice();
  let view = Math.min(300, Math.max(30, S.view || 120)); // visible candles

  const save = () => ctx.setState({ symbol, interval, chartType, ind, watch, view });
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fmtPrice = p => !isFinite(p) ? '-' : p < 1 ? p.toFixed(6) : p < 100 ? p.toFixed(4) : p.toLocaleString(undefined, { maximumFractionDigits: 2 });
  const fmtVol = v => v >= 1e9 ? (v / 1e9).toFixed(2) + 'B' : v >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(2) + 'K' : v.toFixed(2);
  const fmtT = (t, iv) => {
    const d = new Date(t * 1000);
    return iv === '1d' ? d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
      : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  };

  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;display:flex;flex-direction:column;height:100%;background:${C.background};color:${C.text};overflow:hidden;`;
  ctx.mount.innerHTML = `
    <style>
      .cc-b{border:1px solid ${C.grid};background:transparent;color:${C.text};border-radius:6px;padding:3px 8px;font-size:12px;cursor:pointer}
      .cc-b.on{background:${C.accent};color:#fff;border-color:${C.accent}}
      .cc-chip{display:flex;flex-direction:column;gap:1px;border:1px solid ${C.grid};border-radius:8px;padding:4px 8px;font-size:11px;cursor:pointer;background:transparent;color:${C.text};text-align:left;min-width:78px}
      .cc-chip.on{border-color:${C.accent}}
      .cc-in{background:transparent;border:1px solid ${C.grid};color:${C.text};border-radius:6px;padding:4px 8px;font-size:13px;width:100px;font-weight:700;text-transform:uppercase}
    </style>
    <div id="cc-head" style="display:flex;align-items:center;gap:8px;padding:8px 12px;flex-wrap:wrap;border-bottom:1px solid ${C.grid};flex-shrink:0">
      <input id="cc-sym" class="cc-in" value="${esc(symbol)}" aria-label="Symbol" />
      <button id="cc-pin" class="cc-b" title="Pin to watchlist"></button>
      <div id="cc-tf" style="display:flex;gap:4px;flex-wrap:wrap"></div>
      <span id="cc-price" style="font-size:16px;font-weight:700;margin-left:auto"></span>
      <span id="cc-badge" style="font-size:12px;padding:2px 7px;border-radius:10px;font-weight:600"></span>
    </div>
    <div id="cc-tools" style="display:flex;gap:6px;padding:6px 12px;flex-wrap:wrap;align-items:center;flex-shrink:0;font-size:12px"></div>
    <div id="cc-watch" style="display:flex;gap:6px;padding:0 12px 6px;overflow-x:auto;flex-shrink:0"></div>
    <div id="cc-wrap" style="flex:1;position:relative;min-height:120px;overflow:hidden">
      <svg id="cc-svg" style="position:absolute;inset:0;width:100%;height:100%" role="img" aria-label="Price chart"></svg>
      <div id="cc-status" style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;text-align:center;padding:16px;font-size:14px;pointer-events:none">Loading...</div>
    </div>
    <div id="cc-foot" style="display:flex;justify-content:space-between;gap:8px;padding:3px 12px;font-size:10px;opacity:.65;flex-shrink:0"><span id="cc-stats"></span><span id="cc-stale"></span></div>`;
  const $ = id => ctx.mount.querySelector('#' + id);
  const el = { sym: $('cc-sym'), pin: $('cc-pin'), tf: $('cc-tf'), price: $('cc-price'), badge: $('cc-badge'), tools: $('cc-tools'), watch: $('cc-watch'), wrap: $('cc-wrap'), svg: $('cc-svg'), status: $('cc-status'), stats: $('cc-stats'), stale: $('cc-stale') };

  let candles = [];
  let hover = -1;
  let lastOk = 0; // ms of last successful data
  let unsub = null;
  let tickers = {}; // sym -> { price, pct } | null (failed)
  let gen = 0; // reload generation guards stale responses

  // ── controls ──
  function renderTf() {
    el.tf.innerHTML = INTERVALS.map(i => `<button class="cc-b${i === interval ? ' on' : ''}" data-iv="${i}">${i}</button>`).join('');
  }
  function renderTools() {
    const t = (k, label) => `<button class="cc-b${ind[k] ? ' on' : ''}" data-ind="${k}">${label}</button>`;
    el.tools.innerHTML = `
      <button class="cc-b${chartType === 'candles' ? ' on' : ''}" data-ct="candles">Candles</button>
      <button class="cc-b${chartType === 'line' ? ' on' : ''}" data-ct="line">Line</button>
      <span style="opacity:.4">|</span>${t('sma', 'SMA 20')}${t('ema', 'EMA 50')}${t('bb', 'Bollinger')}${t('vol', 'Volume')}
      <span style="margin-left:auto;display:flex;gap:4px;align-items:center">Zoom
        <button class="cc-b" data-z="-1" aria-label="Zoom in">+</button><button class="cc-b" data-z="1" aria-label="Zoom out">-</button></span>`;
  }
  function renderPin() {
    const pinned = watch.includes(symbol);
    el.pin.textContent = pinned ? '★ Pinned' : '☆ Pin';
    el.pin.classList.toggle('on', pinned);
  }
  function renderWatch() {
    el.watch.innerHTML = watch.map(s => {
      const t = tickers[s];
      const pct = t ? t.pct : null;
      const col = pct == null ? C.text : pct >= 0 ? C.up : C.down;
      return `<button class="cc-chip${s === symbol ? ' on' : ''}" data-w="${esc(s)}"><b>${esc(s.replace(/USDT$/, ''))}</b>
        <span>${t ? fmtPrice(t.price) : (s in tickers ? 'n/a' : '...')}</span>
        <span style="color:${col}">${pct == null ? '' : (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%'}</span></button>`;
    }).join('') || `<span style="font-size:11px;opacity:.6">Pin a symbol to watch it here.</span>`;
  }

  // ── indicators ──
  const sma = (a, n) => a.map((_, i) => i < n - 1 ? null : a.slice(i - n + 1, i + 1).reduce((s, v) => s + v, 0) / n);
  function ema(a, n) {
    const k = 2 / (n + 1); let p = null;
    return a.map((v, i) => (p = i === 0 ? v : v * k + p * (1 - k), i < n - 1 ? null : p));
  }
  function boll(a, n, m) {
    const mid = sma(a, n);
    return mid.map((mu, i) => {
      if (mu == null) return null;
      const sd = Math.sqrt(a.slice(i - n + 1, i + 1).reduce((s, v) => s + (v - mu) ** 2, 0) / n);
      return [mu - m * sd, mu + m * sd];
    });
  }

  // ── chart ──
  const geom = () => {
    const W = el.wrap.clientWidth || 600, H = el.wrap.clientHeight || 320;
    const pad = { t: 10, r: 8, b: 20, l: 64 };
    const inner = H - pad.t - pad.b;
    const vh = ind.vol ? inner * 0.2 : 0;
    return { W, H, pad, ph: inner - vh - (vh ? 4 : 0), vh, pw: W - pad.l - pad.r };
  };
  const visible = () => candles.slice(-view);

  function draw() {
    const g = geom();
    const vis = visible();
    el.svg.setAttribute('viewBox', `0 0 ${g.W} ${g.H}`);
    if (!vis.length) { el.svg.innerHTML = ''; return; }
    const n = vis.length, cw = g.pw / n, bw = Math.max(1, cw * 0.65);
    const all = candles.map(c => c.close), off = candles.length - n;
    const s20 = ind.sma ? sma(all, 20).slice(off) : null;
    const e50 = ind.ema ? ema(all, 50).slice(off) : null;
    const bb = ind.bb ? boll(all, 20, 2).slice(off) : null;
    let lo = Math.min(...vis.map(c => c.low)), hi = Math.max(...vis.map(c => c.high));
    if (bb) bb.forEach(b => { if (b) { lo = Math.min(lo, b[0]); hi = Math.max(hi, b[1]); } });
    const padP = (hi - lo) * 0.05 || 1; lo -= padP; hi += padP;
    const x = i => g.pad.l + (i + 0.5) * cw;
    const y = p => g.pad.t + g.ph - (p - lo) / (hi - lo) * g.ph;
    const vmax = Math.max(...vis.map(c => c.volume), 1);
    let o = '';
    for (let i = 0; i <= 5; i++) {
      const p = lo + (hi - lo) * i / 5, yy = y(p);
      o += `<line x1="${g.pad.l}" x2="${g.W - g.pad.r}" y1="${yy}" y2="${yy}" stroke="${C.grid}" stroke-width=".5"/><text x="${g.pad.l - 4}" y="${yy + 3}" text-anchor="end" font-size="10" fill="${C.text}">${fmtPrice(p)}</text>`;
    }
    const every = Math.max(1, Math.round(n / 6));
    vis.forEach((c, i) => { if (i % every === 0) o += `<text x="${x(i)}" y="${g.H - 5}" text-anchor="middle" font-size="10" fill="${C.text}">${fmtT(c.time, interval)}</text>`; });
    if (bb) {
      const up = [], dn = [];
      bb.forEach((b, i) => { if (b) { up.push(`${x(i)},${y(b[1])}`); dn.push(`${x(i)},${y(b[0])}`); } });
      if (up.length) o += `<polygon points="${up.join(' ')} ${dn.reverse().join(' ')}" fill="${C.accent}" fill-opacity=".1" stroke="${C.accent}" stroke-opacity=".5" stroke-width=".8"/>`;
    }
    if (chartType === 'line') {
      const pts = vis.map((c, i) => `${x(i)},${y(c.close)}`).join(' ');
      o += `<polygon points="${x(0)},${g.pad.t + g.ph} ${pts} ${x(n - 1)},${g.pad.t + g.ph}" fill="${C.accent}" fill-opacity=".12"/><polyline points="${pts}" fill="none" stroke="${C.accent}" stroke-width="1.6"/>`;
    }
    vis.forEach((c, i) => {
      const col = c.close >= c.open ? C.up : C.down;
      if (chartType === 'candles') {
        const y1 = y(Math.max(c.open, c.close)), y2 = y(Math.min(c.open, c.close));
        o += `<line x1="${x(i)}" x2="${x(i)}" y1="${y(c.high)}" y2="${y(c.low)}" stroke="${col}"/><rect x="${x(i) - bw / 2}" y="${y1}" width="${bw}" height="${Math.max(1, y2 - y1)}" fill="${col}"/>`;
      }
      if (g.vh) {
        const h = c.volume / vmax * g.vh;
        o += `<rect x="${x(i) - bw / 2}" y="${g.pad.t + g.ph + 4 + g.vh - h}" width="${bw}" height="${h}" fill="${col}" fill-opacity=".45"/>`;
      }
    });
    const line = (arr, col) => {
      const p = arr.map((v, i) => v == null ? null : `${x(i)},${y(v)}`).filter(Boolean).join(' ');
      return p ? `<polyline points="${p}" fill="none" stroke="${col}" stroke-width="1.3"/>` : '';
    };
    if (s20) o += line(s20, '#f59e0b');
    if (e50) o += line(e50, '#a855f7');
    // last price marker
    const last = vis[n - 1];
    o += `<line x1="${g.pad.l}" x2="${g.W - g.pad.r}" y1="${y(last.close)}" y2="${y(last.close)}" stroke="${last.close >= last.open ? C.up : C.down}" stroke-dasharray="3 3" stroke-width=".7"/>`;
    // hover overlay
    if (hover >= 0 && hover < n) {
      const c = vis[hover];
      o += `<line x1="${x(hover)}" x2="${x(hover)}" y1="${g.pad.t}" y2="${g.pad.t + g.ph}" stroke="${C.text}" stroke-opacity=".4" stroke-dasharray="4 3"/>
        <rect x="${g.pad.l}" y="0" width="${g.pw}" height="14" fill="${C.background}" fill-opacity=".85"/>
        <text x="${g.pad.l + 4}" y="10" font-size="10" fill="${C.text}">${fmtT(c.time, interval)}  O ${fmtPrice(c.open)}  H ${fmtPrice(c.high)}  L ${fmtPrice(c.low)}  C ${fmtPrice(c.close)}  V ${fmtVol(c.volume)}</text>`;
    }
    el.svg.innerHTML = o;
    // summary
    const hiV = Math.max(...vis.map(c => c.high)), loV = Math.min(...vis.map(c => c.low));
    el.stats.textContent = `${n} candles · range ${fmtPrice(loV)} - ${fmtPrice(hiV)} · vol ${fmtVol(vis.reduce((s, c) => s + c.volume, 0))}`;
  }

  // ── staleness ──
  function renderStale() {
    if (!lastOk) { el.stale.textContent = ''; return; }
    const s = Math.round((Date.now() - lastOk) / 1000);
    const late = s > Math.max(90, IV_SEC[interval] * 1.5);
    el.stale.textContent = (late ? 'STALE - ' : 'updated ') + (s < 60 ? s + 's' : Math.round(s / 60) + 'm') + ' ago';
    el.stale.style.color = late ? C.down : C.text;
  }
  const staleTimer = setInterval(renderStale, 5000);
  ctx.onCleanup(() => clearInterval(staleTimer));

  const setStatus = msg => { el.status.style.display = msg ? 'flex' : 'none'; el.status.textContent = msg || ''; };

  // ── data (each source isolated) ──
  async function fetchTicker(sym) {
    try {
      const r = await ctx.data.http({ url: `https://api.binance.com/api/v3/ticker/24hr?symbol=${encodeURIComponent(sym)}`, cacheSeconds: 30 });
      if (r.status !== 200 || !r.data) return null;
      const price = parseFloat(r.data.lastPrice), pct = parseFloat(r.data.priceChangePercent);
      return isFinite(price) ? { price, pct } : null;
    } catch { return null; }
  }
  function showHeadline() {
    const t = tickers[symbol];
    if (t) {
      el.price.textContent = fmtPrice(t.price);
      el.badge.textContent = (t.pct >= 0 ? '+' : '') + t.pct.toFixed(2) + '%';
      el.badge.style.background = (t.pct >= 0 ? C.up : C.down) + 'cc';
      el.badge.style.color = '#fff';
    } else {
      el.badge.textContent = '';
      el.price.textContent = candles.length ? fmtPrice(candles[candles.length - 1].close) : '';
    }
  }
  async function loadTickers() {
    const syms = [...new Set([symbol, ...watch])];
    const res = await Promise.all(syms.map(fetchTicker));
    syms.forEach((s, i) => { tickers[s] = res[i]; });
    renderWatch(); showHeadline();
  }
  async function loadHistory(g) {
    setStatus('Loading...');
    try {
      const data = await ctx.data.history({ symbol, interval, limit: 300, provider: 'binance' });
      if (g !== gen) return;
      if (!Array.isArray(data) || !data.length) { candles = []; draw(); setStatus(`No candles for ${symbol} (${interval}). Check the symbol, e.g. BTCUSDT.`); return; }
      candles = data.map(c => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume }));
      lastOk = Date.now(); setStatus(''); draw(); renderStale(); showHeadline();
    } catch (e) {
      if (g !== gen) return;
      candles = []; draw(); setStatus(`Could not load ${symbol}: ${e && e.message || 'data source unavailable'}. Retrying on the next refresh.`);
    }
  }
  function subscribe() {
    if (unsub) { try { unsub(); } catch {} unsub = null; }
    try {
      unsub = ctx.data.subscribe({ symbol, interval, provider: 'binance' }, k => {
        if (!k || !candles.length) return;
        const c = { time: k.time, open: k.open, high: k.high, low: k.low, close: k.close, volume: k.volume };
        const last = candles[candles.length - 1];
        if (last.time === c.time) candles[candles.length - 1] = c;
        else if (c.time > last.time) { candles.push(c); if (candles.length > 350) candles.shift(); }
        lastOk = Date.now();
        if (tickers[symbol]) tickers[symbol].price = c.close;
        el.price.textContent = fmtPrice(c.close);
        draw(); renderStale();
      });
    } catch { unsub = null; }
  }
  async function reload() {
    const g = ++gen;
    if (unsub) { try { unsub(); } catch {} unsub = null; }
    candles = []; hover = -1; renderPin(); renderWatch();
    await Promise.all([loadHistory(g), loadTickers()]);
    if (g === gen) subscribe();
  }
  function setSymbol(s, fromWire) {
    s = String(s || '').trim().toUpperCase();
    if (!s || s === symbol) return;
    symbol = s; el.sym.value = s; save();
    if (!fromWire) ctx.emit('symbol', s);
    reload();
  }

  // ── events ──
  el.tf.addEventListener('click', e => {
    const iv = e.target.closest('[data-iv]')?.dataset.iv;
    if (!iv || iv === interval) return;
    interval = iv; save(); ctx.emit('timeframe', iv); renderTf(); reload();
  });
  el.tools.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.ct) chartType = b.dataset.ct;
    else if (b.dataset.ind) ind[b.dataset.ind] = !ind[b.dataset.ind];
    else if (b.dataset.z) view = Math.min(300, Math.max(30, Math.round(view * (b.dataset.z === '1' ? 1.4 : 0.7))));
    save(); renderTools(); draw();
  });
  el.pin.addEventListener('click', () => {
    watch = watch.includes(symbol) ? watch.filter(s => s !== symbol) : [symbol, ...watch].slice(0, 8);
    save(); renderPin(); renderWatch(); if (!(symbol in tickers)) loadTickers();
  });
  el.watch.addEventListener('click', e => { const s = e.target.closest('[data-w]')?.dataset.w; if (s) setSymbol(s); });
  el.sym.addEventListener('keydown', e => { if (e.key === 'Enter') setSymbol(el.sym.value); });
  el.sym.addEventListener('change', () => setSymbol(el.sym.value));
  el.svg.addEventListener('mousemove', e => {
    const n = visible().length; if (!n) return;
    const g = geom(), r = el.svg.getBoundingClientRect();
    hover = Math.max(0, Math.min(n - 1, Math.floor((e.clientX - r.left - g.pad.l) / (g.pw / n))));
    draw();
  });
  el.svg.addEventListener('mouseleave', () => { hover = -1; draw(); });
  el.svg.addEventListener('wheel', e => {
    e.preventDefault();
    view = Math.min(300, Math.max(30, Math.round(view * (e.deltaY > 0 ? 1.15 : 0.87)))); save(); draw();
  }, { passive: false });

  ctx.onCleanup(ctx.on('symbol', s => setSymbol(s, true)));
  ctx.onCleanup(ctx.on('timeframe', tf => { if (INTERVALS.includes(tf) && tf !== interval) { interval = tf; save(); renderTf(); reload(); } }));
  ctx.onCleanup(ctx.onResume(() => { reload(); }));
  ctx.onCleanup(ctx.onThemeChange(() => draw()));
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => draw()); ro.observe(el.wrap); ctx.onCleanup(() => ro.disconnect());
  }
  // slow auto-refresh of tickers (history is kept live by subscribe)
  const tickTimer = setInterval(loadTickers, 60000);
  ctx.onCleanup(tickTimer && (() => clearInterval(tickTimer)));
  ctx.onCleanup(() => { if (unsub) { try { unsub(); } catch {} } });

  renderTf(); renderTools(); renderPin(); renderWatch();
  await reload();
}
