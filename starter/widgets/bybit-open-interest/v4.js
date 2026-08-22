
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Persist state ──────────────────────────────────────────────────────────
  let currentSymbol = ctx.state.symbol || 'BTCUSDT';
  let currentWindow = ctx.state.window || '1d';

  // ── Helpers ────────────────────────────────────────────────────────────────
  function humanOI(v) {
    if (v == null || isNaN(v)) return '–';
    const a = Math.abs(v);
    if (a >= 1e9) return (v / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return (v / 1e6).toFixed(2) + 'M';
    if (a >= 1e3) return (v / 1e3).toFixed(2) + 'K';
    return v.toFixed(0);
  }
  function humanVol(v) { return humanOI(v); }
  function fmtPrice(v) {
    if (v == null || isNaN(v)) return '–';
    if (v >= 1000) return v.toLocaleString(undefined, { maximumFractionDigits: 1 });
    if (v >= 1) return v.toFixed(2);
    return v.toPrecision(4);
  }
  function fmtPct(v) {
    if (v == null || isNaN(v)) return '–';
    const s = (v >= 0 ? '+' : '') + (v * 100).toFixed(3) + '%';
    return s;
  }
  function fmtDate(ts) {
    const d = new Date(ts * 1000);
    return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  // ── Window config ──────────────────────────────────────────────────────────
  const windowCfg = {
    '4h': { interval: '15', oiPeriod: '15min', lsPeriod: '5min', bars: 16, label: '4h' },
    '1d': { interval: '60', oiPeriod: '1h',    lsPeriod: '1h',   bars: 24, label: '1d' },
    '7d': { interval: '240', oiPeriod: '4h',   lsPeriod: '4h',   bars: 42, label: '7d' },
    '30d':{ interval: 'D',   oiPeriod: '1d',   lsPeriod: '1d',   bars: 30, label: '30d' },
  };

  // ── Root layout ────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `background:${colors.background};color:${colors.text};font-family:system-ui,sans-serif;display:flex;flex-direction:column;height:100%;overflow:hidden;box-sizing:border-box;`;

  ctx.mount.innerHTML = `
    <style>
      .oi-widget * { box-sizing: border-box; }
      .oi-btn { background:transparent;border:1px solid ${colors.grid};color:${colors.text};border-radius:4px;padding:2px 8px;cursor:pointer;font-size:11px; }
      .oi-btn.active { background:${colors.accent};border-color:${colors.accent};color:#fff; }
      .oi-btn:hover:not(.active) { border-color:${colors.accent}; }
      .oi-search { background:${dark?'#1a1a2e':'#f5f5f5'};border:1px solid ${colors.grid};color:${colors.text};border-radius:4px;padding:3px 8px;font-size:12px;width:140px;outline:none; }
      .oi-search:focus { border-color:${colors.accent}; }
      .oi-dropdown { position:absolute;top:100%;left:0;z-index:999;background:${dark?'#1a1a2e':'#fff'};border:1px solid ${colors.grid};border-radius:4px;max-height:220px;overflow-y:auto;width:180px; }
      .oi-drop-item { padding:5px 10px;cursor:pointer;font-size:12px; }
      .oi-drop-item:hover { background:${colors.accent}33; }
      .oi-stat { display:flex;flex-direction:column;align-items:center;min-width:80px; }
      .oi-stat-label { font-size:10px;opacity:.55;text-transform:uppercase;letter-spacing:.04em; }
      .oi-stat-val { font-size:13px;font-weight:600;margin-top:1px; }
      .badge { display:inline-block;padding:1px 6px;border-radius:3px;font-size:12px;font-weight:700; }
      .badge.up { background:#0d9e5520;color:#0d9e55; }
      .badge.dn { background:#e5350020;color:#e53500; }
      .badge.nt { background:${colors.grid}44;color:${colors.text}; }
      .strip-label { font-size:10px;opacity:.5;position:absolute;top:4px;left:8px;pointer-events:none; }
      .crosshair-tip { position:absolute;pointer-events:none;background:${dark?'rgba(20,20,30,.95)':'rgba(255,255,255,.95)'};border:1px solid ${colors.grid};border-radius:5px;padding:7px 10px;font-size:11px;line-height:1.7;z-index:100;min-width:150px;display:none; }
      .ct-row { display:flex;justify-content:space-between;gap:14px; }
      .ct-label { opacity:.6; }
      .ct-val { font-weight:600; }
    </style>
    <div class="oi-widget" style="display:flex;flex-direction:column;height:100%;padding:8px;">

      <!-- Top bar -->
      <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;flex-wrap:wrap;margin-bottom:6px;">
        <div style="position:relative;">
          <input class="oi-search" id="oi-sym-input" placeholder="Search symbol…" autocomplete="off" value="${currentSymbol}" />
          <div class="oi-dropdown" id="oi-dropdown" style="display:none;"></div>
        </div>
        <div style="display:flex;gap:4px;" id="oi-win-btns">
          ${Object.keys(windowCfg).map(w=>`<button class="oi-btn${w===currentWindow?' active':''}" data-w="${w}">${windowCfg[w].label}</button>`).join('')}
        </div>
        <div style="display:flex;gap:12px;margin-left:auto;flex-wrap:wrap;" id="oi-stats">
          <div class="oi-stat"><span class="oi-stat-label">Funding</span><span class="oi-stat-val" id="st-funding">–</span></div>
          <div class="oi-stat"><span class="oi-stat-label">24h Vol</span><span class="oi-stat-val" id="st-vol">–</span></div>
          <div class="oi-stat"><span class="oi-stat-label">OI</span><span class="oi-stat-val" id="st-oi">–</span></div>
          <div class="oi-stat"><span class="oi-stat-label">OI Δ</span><span class="oi-stat-val" id="st-oidelta">–</span></div>
        </div>
      </div>

      <!-- Legend -->
      <div style="display:flex;gap:14px;font-size:10px;opacity:.7;flex-shrink:0;margin-bottom:4px;flex-wrap:wrap;">
        <span style="display:flex;align-items:center;gap:4px;"><span style="width:10px;height:10px;border-radius:50%;background:#f59e0b;display:inline-block;"></span>OI↑ Price↓ (shorts building)</span>
        <span style="display:flex;align-items:center;gap:4px;"><span style="width:10px;height:10px;border-radius:50%;background:#06b6d4;display:inline-block;"></span>OI↑ Price↑ (longs building)</span>
      </div>

      <!-- Charts -->
      <div style="flex:1;display:flex;flex-direction:column;gap:2px;min-height:0;position:relative;">
        <div style="flex:2.2;position:relative;min-height:0;">
          <span class="strip-label">Price</span>
          <canvas id="cv-price"></canvas>
        </div>
        <div style="flex:1.2;position:relative;min-height:0;">
          <span class="strip-label">Open Interest</span>
          <canvas id="cv-oi"></canvas>
        </div>
        <div style="flex:1;position:relative;min-height:0;">
          <span class="strip-label">L/S Ratio</span>
          <canvas id="cv-ls"></canvas>
        </div>
        <div class="crosshair-tip" id="oi-tip"></div>
      </div>

    </div>`;

  // ── Canvas refs ────────────────────────────────────────────────────────────
  const cvPrice = document.getElementById('cv-price');
  const cvOI    = document.getElementById('cv-oi');
  const cvLS    = document.getElementById('cv-ls');
  const tip     = document.getElementById('oi-tip');

  function sizeCanvas(cv) {
    const r = cv.parentElement.getBoundingClientRect();
    cv.width  = r.width  * devicePixelRatio;
    cv.height = r.height * devicePixelRatio;
    cv.style.width  = r.width  + 'px';
    cv.style.height = r.height + 'px';
    return cv.getContext('2d');
  }

  // ── Symbol search ──────────────────────────────────────────────────────────
  let allSymbols = [];
  const symInput  = document.getElementById('oi-sym-input');
  const dropdown  = document.getElementById('oi-dropdown');

  async function loadSymbols() {
    const r = await ctx.data.http({ url: 'https://api.bybit.com/v5/market/instruments-info?category=linear&limit=1000', cacheSeconds: 3600 });
    if (r.status === 200 && r.data?.result?.list) {
      allSymbols = r.data.result.list
        .filter(s => s.quoteCoin === 'USDT' && s.contractType === 'LinearPerpetual' && s.status === 'Trading')
        .map(s => s.symbol).sort();
    }
  }

  function showDropdown(q) {
    const matches = (q ? allSymbols.filter(s => s.includes(q.toUpperCase())) : allSymbols).slice(0, 80);
    dropdown.style.display = matches.length ? 'block' : 'none';
    dropdown.innerHTML = matches.map(s =>
      `<div class="oi-drop-item" data-s="${s}">${s}</div>`).join('');
  }

  symInput.addEventListener('input', () => showDropdown(symInput.value));
  symInput.addEventListener('focus', () => showDropdown(symInput.value));
  dropdown.addEventListener('mousedown', e => {
    const item = e.target.closest('[data-s]');
    if (!item) return;
    e.preventDefault();
    currentSymbol = item.dataset.s;
    symInput.value = currentSymbol;
    dropdown.style.display = 'none';
    ctx.setState({ symbol: currentSymbol });
    ctx.emit('symbol', currentSymbol);
    loadData();
  });
  document.addEventListener('click', e => {
    if (!e.target.closest('#oi-sym-input') && !e.target.closest('#oi-dropdown')) dropdown.style.display = 'none';
  }, true);

  // ── Window buttons ─────────────────────────────────────────────────────────
  document.getElementById('oi-win-btns').addEventListener('click', e => {
    const btn = e.target.closest('[data-w]');
    if (!btn) return;
    currentWindow = btn.dataset.w;
    ctx.setState({ window: currentWindow });
    document.querySelectorAll('.oi-btn').forEach(b => b.classList.toggle('active', b.dataset.w === currentWindow));
    loadData();
  });

  // ── Data ───────────────────────────────────────────────────────────────────
  let priceData = [], oiData = [], lsData = [], fundingHistory = [];

  async function loadData() {
    const cfg = windowCfg[currentWindow];
    const base = 'https://api.bybit.com/v5/market';

    // loading state
    document.getElementById('st-funding').textContent = '…';
    document.getElementById('st-vol').textContent = '…';
    document.getElementById('st-oi').textContent = '…';
    document.getElementById('st-oidelta').textContent = '…';

    try {
      const [kRes, oiRes, lsRes, tkRes, frRes, frHistRes] = await Promise.all([
        ctx.data.http({ url: `${base}/kline?category=linear&symbol=${currentSymbol}&interval=${cfg.interval}&limit=${cfg.bars + 1}`, cacheSeconds: 30 }),
        ctx.data.http({ url: `${base}/open-interest?category=linear&symbol=${currentSymbol}&intervalTime=${cfg.oiPeriod}&limit=${cfg.bars + 1}`, cacheSeconds: 30 }),
        ctx.data.http({ url: `${base}/account-ratio?category=linear&symbol=${currentSymbol}&period=${cfg.lsPeriod}&limit=${cfg.bars + 1}`, cacheSeconds: 30 }),
        ctx.data.http({ url: `${base}/tickers?category=linear&symbol=${currentSymbol}`, cacheSeconds: 15 }),
        ctx.data.http({ url: `${base}/funding/history?category=linear&symbol=${currentSymbol}&limit=${cfg.bars + 1}`, cacheSeconds: 60 }),
        ctx.data.http({ url: `${base}/funding/history?category=linear&symbol=${currentSymbol}&limit=${Math.min(cfg.bars + 1, 200)}`, cacheSeconds: 60 }),
      ]);

      // Price candles (newest first → reverse)
      priceData = [];
      if (kRes.data?.result?.list) {
        priceData = kRes.data.result.list.map(r => ({
          ts: parseInt(r[0]) / 1000,
          open: parseFloat(r[1]),
          high: parseFloat(r[2]),
          low: parseFloat(r[3]),
          close: parseFloat(r[4]),
          vol: parseFloat(r[5]),
        })).reverse();
      }

      // OI (newest first → reverse)
      oiData = [];
      if (oiRes.data?.result?.list) {
        oiData = oiRes.data.result.list.map(r => ({
          ts: parseInt(r.timestamp) / 1000,
          oi: parseFloat(r.openInterest),
        })).reverse();
      }

      // L/S ratio (newest first → reverse)
      lsData = [];
      if (lsRes.data?.result?.list) {
        lsData = lsRes.data.result.list.map(r => ({
          ts: parseInt(r.timestamp) / 1000,
          buyRatio: parseFloat(r.buyRatio),
          sellRatio: parseFloat(r.sellRatio),
        })).reverse();
      }

      // Funding history for crosshair
      fundingHistory = [];
      if (frHistRes.data?.result?.list) {
        fundingHistory = frHistRes.data.result.list.map(r => ({
          ts: parseInt(r.fundingRateTimestamp) / 1000,
          rate: parseFloat(r.fundingRate),
        })).reverse();
      }

      // Stats
      if (tkRes.data?.result?.list?.[0]) {
        const tk = tkRes.data.result.list[0];
        const fr = parseFloat(tk.fundingRate);
        const frEl = document.getElementById('st-funding');
        frEl.innerHTML = `<span style="color:${fr >= 0 ? '#0d9e55' : '#e53500'}">${fmtPct(fr)}</span>`;

        const vol24 = parseFloat(tk.turnover24h);
        document.getElementById('st-vol').textContent = '$' + humanVol(vol24);

        const oiNow = parseFloat(tk.openInterestValue);
        document.getElementById('st-oi').textContent = '$' + humanOI(oiNow);
      }

      // OI delta badge
      if (oiData.length >= 2) {
        const oiFirst = oiData[0].oi;
        const oiLast  = oiData[oiData.length - 1].oi;
        const delta   = (oiLast - oiFirst) / oiFirst;
        const sign    = delta >= 0 ? '+' : '';
        const cls     = Math.abs(delta) < 0.0005 ? 'nt' : delta > 0 ? 'up' : 'dn';
        const arrow   = delta >= 0 ? '▲' : '▼';
        document.getElementById('st-oidelta').innerHTML =
          `<span class="badge ${cls}">${arrow} ${sign}${(delta * 100).toFixed(2)}%</span>`;
      } else {
        document.getElementById('st-oidelta').textContent = '–';
      }

      drawAll();

    } catch (err) {
      ctx.mount.innerHTML += `<div style="color:red;padding:8px">Error: ${err.message}</div>`;
    }
  }

  // ── Drawing ────────────────────────────────────────────────────────────────
  const PAD = { top: 14, right: 14, bottom: 22, left: 62 };

  function mapX(i, n, w) { return PAD.left + (i / (n - 1)) * (w - PAD.left - PAD.right); }
  function mapY(v, min, max, h) {
    return PAD.top + (1 - (v - min) / (max - min)) * (h - PAD.top - PAD.bottom);
  }

  function drawGrid(ctx2, w, h, yMin, yMax, nY, fmtY) {
    ctx2.strokeStyle = colors.grid + '44';
    ctx2.lineWidth = 1;
    ctx2.fillStyle = colors.text + 'aa';
    ctx2.font = `10px system-ui`;
    ctx2.textAlign = 'right';
    for (let i = 0; i <= nY; i++) {
      const v = yMin + (yMax - yMin) * (i / nY);
      const y = mapY(v, yMin, yMax, h);
      ctx2.beginPath(); ctx2.moveTo(PAD.left, y); ctx2.lineTo(w - PAD.right, y); ctx2.stroke();
      ctx2.fillText(fmtY(v), PAD.left - 4, y + 3);
    }
  }

  // Compute divergence markers on aligned data
  function computeDivergence() {
    const n = Math.min(priceData.length, oiData.length);
    const markers = [];
    for (let i = 1; i < n; i++) {
      const dPrice = priceData[i].close - priceData[i - 1].close;
      const dOI    = oiData[i].oi    - oiData[i - 1].oi;
      const oiChg  = Math.abs(dOI / oiData[i - 1].oi);
      if (oiChg < 0.001) continue;
      if (dOI > 0 && dPrice < 0) markers.push({ i, type: 'short' });
      else if (dOI > 0 && dPrice > 0) markers.push({ i, type: 'long' });
    }
    return markers;
  }

  function drawPrice() {
    const ctx2 = sizeCanvas(cvPrice);
    const w = cvPrice.width / devicePixelRatio;
    const h = cvPrice.height / devicePixelRatio;
    ctx2.scale(devicePixelRatio, devicePixelRatio);
    ctx2.clearRect(0, 0, w, h);

    if (!priceData.length) {
      ctx2.fillStyle = colors.text + '66';
      ctx2.font = '12px system-ui';
      ctx2.textAlign = 'center';
      ctx2.fillText('No price data', w / 2, h / 2);
      return;
    }

    const prices = priceData.map(d => d.close);
    const yMin = Math.min(...prices) * 0.9995;
    const yMax = Math.max(...prices) * 1.0005;
    const n = priceData.length;

    drawGrid(ctx2, w, h, yMin, yMax, 4, v => '$' + fmtPrice(v));

    // X-axis labels
    ctx2.fillStyle = colors.text + '88';
    ctx2.font = '9px system-ui';
    ctx2.textAlign = 'center';
    const step = Math.max(1, Math.floor(n / 5));
    for (let i = 0; i < n; i += step) {
      const x = mapX(i, n, w);
      const d = new Date(priceData[i].ts * 1000);
      const label = d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit' });
      ctx2.fillText(label, x, h - 4);
    }

    // Area fill
    ctx2.beginPath();
    for (let i = 0; i < n; i++) {
      const x = mapX(i, n, w);
      const y = mapY(priceData[i].close, yMin, yMax, h);
      i === 0 ? ctx2.moveTo(x, y) : ctx2.lineTo(x, y);
    }
    const grad = ctx2.createLinearGradient(0, PAD.top, 0, h - PAD.bottom);
    grad.addColorStop(0, colors.accent + 'cc');
    grad.addColorStop(1, colors.accent + '00');
    ctx2.lineTo(mapX(n - 1, n, w), h - PAD.bottom);
    ctx2.lineTo(mapX(0, n, w), h - PAD.bottom);
    ctx2.closePath();
    ctx2.fillStyle = grad;
    ctx2.fill();

    // Line
    ctx2.beginPath();
    for (let i = 0; i < n; i++) {
      const x = mapX(i, n, w);
      const y = mapY(priceData[i].close, yMin, yMax, h);
      i === 0 ? ctx2.moveTo(x, y) : ctx2.lineTo(x, y);
    }
    ctx2.strokeStyle = colors.accent;
    ctx2.lineWidth = 1.5;
    ctx2.stroke();

    // Divergence markers
    const markers = computeDivergence();
    const oiN = oiData.length;
    for (const { i, type } of markers) {
      const oiIdx = Math.round(i * (oiN - 1) / (n - 1));
      const x = mapX(oiIdx, n, w);
      const y = mapY(priceData[i].close, yMin, yMax, h);
      ctx2.beginPath();
      ctx2.fillStyle = type === 'short' ? '#f59e0b' : '#06b6d4';
      if (type === 'short') {
        ctx2.moveTo(x, y + 8); ctx2.lineTo(x - 5, y + 16); ctx2.lineTo(x + 5, y + 16);
      } else {
        ctx2.moveTo(x, y - 8); ctx2.lineTo(x - 5, y - 16); ctx2.lineTo(x + 5, y - 16);
      }
      ctx2.closePath();
      ctx2.fill();
    }

    // Crosshair vertical line
    if (xhairIdx >= 0 && xhairIdx < n) {
      const x = mapX(xhairIdx, n, w);
      ctx2.beginPath();
      ctx2.strokeStyle = colors.text + '44';
      ctx2.lineWidth = 1;
      ctx2.setLineDash([4, 3]);
      ctx2.moveTo(x, PAD.top);
      ctx2.lineTo(x, h - PAD.bottom);
      ctx2.stroke();
      ctx2.setLineDash([]);

      // dot on line
      const y = mapY(priceData[xhairIdx].close, yMin, yMax, h);
      ctx2.beginPath();
      ctx2.arc(x, y, 3.5, 0, Math.PI * 2);
      ctx2.fillStyle = colors.accent;
      ctx2.fill();
    }
  }

  function drawOI() {
    const ctx2 = sizeCanvas(cvOI);
    const w = cvOI.width / devicePixelRatio;
    const h = cvOI.height / devicePixelRatio;
    ctx2.scale(devicePixelRatio, devicePixelRatio);
    ctx2.clearRect(0, 0, w, h);

    if (!oiData.length) {
      ctx2.fillStyle = colors.text + '66';
      ctx2.font = '12px system-ui';
      ctx2.textAlign = 'center';
      ctx2.fillText('No OI data', w / 2, h / 2);
      return;
    }

    const oiVals = oiData.map(d => d.oi);
    const yMin = Math.min(...oiVals) * 0.999;
    const yMax = Math.max(...oiVals) * 1.001;
    const n = oiData.length;

    drawGrid(ctx2, w, h, yMin, yMax, 3, v => humanOI(v));

    // Bars with divergence colouring
    const markers = computeDivergence();
    const markerSet = new Map(markers.map(m => [m.i, m.type]));
    const barW = Math.max(2, (w - PAD.left - PAD.right) / n - 1);

    for (let i = 0; i < n; i++) {
      const x = mapX(i, n, w);
      const y = mapY(oiData[i].oi, yMin, yMax, h);
      const barH = h - PAD.bottom - y;
      const mtype = markerSet.get(i);
      let fill = '#a78bfa55';
      if (mtype === 'short') fill = '#f59e0b88';
      else if (mtype === 'long') fill = '#06b6d488';
      ctx2.fillStyle = fill;
      ctx2.fillRect(x - barW / 2, y, barW, barH);
      if (mtype) {
        ctx2.strokeStyle = mtype === 'short' ? '#f59e0b' : '#06b6d4';
        ctx2.lineWidth = 1.5;
        ctx2.strokeRect(x - barW / 2, y, barW, barH);
      }
    }

    // OI line
    ctx2.beginPath();
    for (let i = 0; i < n; i++) {
      const x = mapX(i, n, w);
      const y = mapY(oiData[i].oi, yMin, yMax, h);
      i === 0 ? ctx2.moveTo(x, y) : ctx2.lineTo(x, y);
    }
    ctx2.strokeStyle = '#a78bfa';
    ctx2.lineWidth = 1.5;
    ctx2.stroke();

    // Crosshair
    if (xhairIdx >= 0 && xhairIdx < n) {
      const x = mapX(xhairIdx, n, w);
      ctx2.beginPath();
      ctx2.strokeStyle = colors.text + '44';
      ctx2.lineWidth = 1;
      ctx2.setLineDash([4, 3]);
      ctx2.moveTo(x, PAD.top);
      ctx2.lineTo(x, h - PAD.bottom);
      ctx2.stroke();
      ctx2.setLineDash([]);

      const y = mapY(oiData[xhairIdx].oi, yMin, yMax, h);
      ctx2.beginPath();
      ctx2.arc(x, y, 3.5, 0, Math.PI * 2);
      ctx2.fillStyle = '#a78bfa';
      ctx2.fill();
    }
  }

  function drawLS() {
    const ctx2 = sizeCanvas(cvLS);
    const w = cvLS.width / devicePixelRatio;
    const h = cvLS.height / devicePixelRatio;
    ctx2.scale(devicePixelRatio, devicePixelRatio);
    ctx2.clearRect(0, 0, w, h);

    if (!lsData.length) {
      ctx2.fillStyle = colors.text + '66';
      ctx2.font = '12px system-ui';
      ctx2.textAlign = 'center';
      ctx2.fillText('No L/S data', w / 2, h / 2);
      return;
    }

    const n = lsData.length;
    const barW = Math.max(2, (w - PAD.left - PAD.right) / n - 1);
    const innerH = h - PAD.top - PAD.bottom;

    // Y-axis labels
    ctx2.fillStyle = colors.text + 'aa';
    ctx2.font = '10px system-ui';
    ctx2.textAlign = 'right';
    for (const v of [0.3, 0.5, 0.7]) {
      const y = PAD.top + (1 - v) * innerH;
      ctx2.beginPath();
      ctx2.strokeStyle = colors.grid + '44';
      ctx2.lineWidth = 1;
      ctx2.moveTo(PAD.left, y); ctx2.lineTo(w - PAD.right, y); ctx2.stroke();
      ctx2.fillText((v * 100).toFixed(0) + '%', PAD.left - 4, y + 3);
    }

    for (let i = 0; i < n; i++) {
      const x = mapX(i, n, w);
      const d = lsData[i];
      const longH = d.buyRatio * innerH;
      const shortH = d.sellRatio * innerH;
      ctx2.fillStyle = colors.up + '99';
      ctx2.fillRect(x - barW / 2, PAD.top + innerH - longH, barW, longH);
      ctx2.fillStyle = colors.down + '99';
      ctx2.fillRect(x - barW / 2, PAD.top, barW, shortH);
    }

    // Buy ratio line
    ctx2.beginPath();
    for (let i = 0; i < n; i++) {
      const x = mapX(i, n, w);
      const y = PAD.top + (1 - lsData[i].buyRatio) * innerH;
      i === 0 ? ctx2.moveTo(x, y) : ctx2.lineTo(x, y);
    }
    ctx2.strokeStyle = '#22d3ee';
    ctx2.lineWidth = 1.5;
    ctx2.stroke();

    // L/S corner label
    if (lsData.length) {
      const last = lsData[lsData.length - 1];
      ctx2.fillStyle = colors.text + 'cc';
      ctx2.font = 'bold 10px system-ui';
      ctx2.textAlign = 'right';
      ctx2.fillText(`L ${(last.buyRatio * 100).toFixed(1)}%  S ${(last.sellRatio * 100).toFixed(1)}%`, w - PAD.right - 2, PAD.top + 12);
    }

    // Crosshair
    if (xhairIdx >= 0 && xhairIdx < n) {
      const x = mapX(xhairIdx, n, w);
      ctx2.beginPath();
      ctx2.strokeStyle = colors.text + '44';
      ctx2.lineWidth = 1;
      ctx2.setLineDash([4, 3]);
      ctx2.moveTo(x, PAD.top);
      ctx2.lineTo(x, h - PAD.bottom);
      ctx2.stroke();
      ctx2.setLineDash([]);
    }
  }

  function drawAll() {
    drawPrice();
    drawOI();
    drawLS();
  }

  // ── Crosshair ──────────────────────────────────────────────────────────────
  let xhairIdx = -1;

  function findNearestFunding(ts) {
    if (!fundingHistory.length) return null;
    let best = fundingHistory[0], bestDiff = Math.abs(fundingHistory[0].ts - ts);
    for (const f of fundingHistory) {
      const diff = Math.abs(f.ts - ts);
      if (diff < bestDiff) { best = f; bestDiff = diff; }
    }
    return bestDiff < 8 * 3600 ? best : null; // within 8h
  }

  function handleMouseMove(e) {
    const rect = cvPrice.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const w = rect.width;
    const n = priceData.length;
    if (!n) return;
    // Find closest bar
    let best = 0, bestDist = Infinity;
    for (let i = 0; i < n; i++) {
      const x = PAD.left + (i / (n - 1)) * (w - PAD.left - PAD.right);
      const d = Math.abs(mx - x);
      if (d < bestDist) { bestDist = d; best = i; }
    }
    xhairIdx = best;
    drawAll();

    // Tooltip
    const pd = priceData[best];
    const oiEntry = oiData[Math.round(best * (oiData.length - 1) / Math.max(n - 1, 1))];
    const lsEntry = lsData[Math.round(best * (lsData.length - 1) / Math.max(n - 1, 1))];
    const fr = findNearestFunding(pd.ts);

    const tipW = 180, tipH = 130;
    let tx = e.clientX - rect.left + 16;
    let ty = e.clientY - rect.top - 10;
    if (tx + tipW > w) tx = mx - tipW - 16;
    if (ty < 0) ty = 0;

    tip.style.left = tx + 'px';
    tip.style.top  = ty + 'px';
    tip.style.display = 'block';
    tip.innerHTML = `
      <div style="font-size:10px;opacity:.6;margin-bottom:4px;">${fmtDate(pd.ts)}</div>
      <div class="ct-row"><span class="ct-label">Price</span><span class="ct-val">$${fmtPrice(pd.close)}</span></div>
      ${oiEntry ? `<div class="ct-row"><span class="ct-label">OI</span><span class="ct-val">$${humanOI(oiEntry.oi)}</span></div>` : ''}
      ${lsEntry ? `<div class="ct-row"><span class="ct-label">Long%</span><span class="ct-val" style="color:#0d9e55">${(lsEntry.buyRatio*100).toFixed(1)}%</span></div>
      <div class="ct-row"><span class="ct-label">Short%</span><span class="ct-val" style="color:#e53500">${(lsEntry.sellRatio*100).toFixed(1)}%</span></div>` : ''}
      ${fr ? `<div class="ct-row"><span class="ct-label">Funding</span><span class="ct-val" style="color:${fr.rate>=0?'#0d9e55':'#e53500'}">${fmtPct(fr.rate)}</span></div>` : ''}
    `;
  }

  function handleMouseLeave() {
    xhairIdx = -1;
    tip.style.display = 'none';
    drawAll();
  }

  // Attach crosshair to all three canvases
  [cvPrice, cvOI, cvLS].forEach(cv => {
    cv.addEventListener('mousemove', e => {
      // Normalise event to cvPrice space for index calculation
      const pRect = cvPrice.getBoundingClientRect();
      const cvRect = cv.getBoundingClientRect();
      handleMouseMove({
        clientX: e.clientX,
        clientY: e.clientY,
        ...e,
        _fromRect: cvRect,
        // translate X so it maps correctly using the price canvas width
        clientX: pRect.left + (e.clientX - cvRect.left) * (pRect.width / cvRect.width),
        clientY: pRect.top  + (e.clientY - cvRect.top),
      });
    });
    cv.addEventListener('mouseleave', handleMouseLeave);
  });

  // ── Resize ─────────────────────────────────────────────────────────────────
  const ro = new ResizeObserver(() => drawAll());
  ro.observe(ctx.mount);
  ctx.onCleanup(() => ro.disconnect());

  // ── Wire ───────────────────────────────────────────────────────────────────
  const offSym = ctx.on('symbol', s => {
    if (s && s !== currentSymbol) {
      currentSymbol = s;
      symInput.value = s;
      ctx.setState({ symbol: s });
      loadData();
    }
  });
  ctx.onCleanup(offSym);

  // ── Init ───────────────────────────────────────────────────────────────────
  await loadSymbols();
  await loadData();
}
