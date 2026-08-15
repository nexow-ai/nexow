
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── persistence ──────────────────────────────────────────────────────────
  let currentSymbol = ctx.state.symbol || 'BTCUSDT';
  let currentWindow = ctx.state.window || '1d';

  // ── state flags ──────────────────────────────────────────────────────────
  let paused = false;
  let pollTimer = null;
  let allSymbols = [];
  let charts = { price: null, oi: null, ls: null };
  let tooltipData = { klines: [], ois: [], fundings: [], ls: [] };
  let lastFetchAborted = false;

  // ── humanise ─────────────────────────────────────────────────────────────
  function fmt(n) {
    if (n == null || isNaN(n)) return '—';
    const a = Math.abs(n);
    if (a >= 1e9) return (n / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return (n / 1e6).toFixed(2) + 'M';
    if (a >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return n.toFixed(2);
  }
  function fmtPrice(n) {
    if (n == null || isNaN(n)) return '—';
    if (n >= 10000) return n.toLocaleString('en-US', { maximumFractionDigits: 0 });
    if (n >= 100) return n.toFixed(2);
    if (n >= 1) return n.toFixed(4);
    return n.toFixed(6);
  }
  function fmtTime(ts) {
    const d = new Date(ts);
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) +
      ' ' + d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
  }
  function fmtFunding(r) {
    if (r == null) return '—';
    const pct = (r * 100).toFixed(4) + '%';
    return (r >= 0 ? '+' : '') + pct;
  }

  // ── window → interval mapping ────────────────────────────────────────────
  const WINDOWS = {
    '4h': { interval: '15', limit: 16, oiPeriod: '15min', lsPeriod: '15min', label: '4h' },
    '1d': { interval: '60', limit: 24, oiPeriod: '1h',   lsPeriod: '1h',   label: '1d' },
    '7d': { interval: '240', limit: 42, oiPeriod: '4h',   lsPeriod: '4h',   label: '7d' },
    '30d':{ interval: 'D',   limit: 30, oiPeriod: '1d',   lsPeriod: '1d',   label: '30d' },
  };

  // ── rate-limit-aware http ────────────────────────────────────────────────
  async function bybitGet(path, params, attempt = 0) {
    if (paused) { lastFetchAborted = true; return null; }
    const qs = new URLSearchParams(params).toString();
    const url = `https://api.bybit.com${path}?${qs}`;
    const res = await ctx.data.http({ url, cacheSeconds: 30 });
    if (res.status === 429 || (res.data && res.data.retCode === 10006)) {
      const wait = Math.min(2000 * Math.pow(2, attempt), 16000);
      showRateLimit(wait);
      await sleep(wait);
      hideRateLimit();
      return bybitGet(path, params, attempt + 1);
    }
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
    if (res.data?.retCode && res.data.retCode !== 0) {
      throw new Error(res.data.retMsg || `retCode ${res.data.retCode}`);
    }
    return res.data;
  }

  function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

  // ── DOM scaffold ─────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};display:flex;flex-direction:column;height:100%;overflow:hidden;box-sizing:border-box;padding:8px;gap:6px`;

  // header row
  const headerRow = document.createElement('div');
  headerRow.style.cssText = 'display:flex;align-items:center;gap:8px;flex-shrink:0;flex-wrap:wrap;';

  // symbol search
  const searchWrap = document.createElement('div');
  searchWrap.style.cssText = 'position:relative;flex-shrink:0;';
  const searchInput = document.createElement('input');
  searchInput.value = currentSymbol;
  searchInput.style.cssText = `background:${dark?'#1e2130':'#f0f2f5'};border:1px solid ${colors.grid};border-radius:6px;color:${colors.text};padding:4px 8px;font-size:13px;font-weight:600;width:130px;outline:none;`;
  const dropdown = document.createElement('div');
  dropdown.style.cssText = `position:absolute;top:100%;left:0;z-index:100;background:${dark?'#1e2130':'#fff'};border:1px solid ${colors.grid};border-radius:6px;max-height:220px;overflow-y:auto;width:170px;display:none;box-shadow:0 4px 16px rgba(0,0,0,0.3);`;
  searchWrap.appendChild(searchInput);
  searchWrap.appendChild(dropdown);

  // window buttons
  const winRow = document.createElement('div');
  winRow.style.cssText = 'display:flex;gap:4px;flex-shrink:0;';
  const winBtns = {};
  ['4h','1d','7d','30d'].forEach(w => {
    const b = document.createElement('button');
    b.textContent = w;
    b.style.cssText = `padding:3px 10px;border-radius:5px;border:1px solid ${colors.grid};background:${w===currentWindow?colors.accent:'transparent'};color:${w===currentWindow?'#fff':colors.text};cursor:pointer;font-size:12px;font-weight:600;`;
    b.onclick = () => { if (w === currentWindow) return; currentWindow = w; ctx.setState({ window: w }); updateWinBtns(); loadData(); };
    winBtns[w] = b;
    winRow.appendChild(b);
  });
  function updateWinBtns() {
    Object.entries(winBtns).forEach(([w, b]) => {
      b.style.background = w === currentWindow ? colors.accent : 'transparent';
      b.style.color = w === currentWindow ? '#fff' : colors.text;
    });
  }

  // stats strip
  const statsRow = document.createElement('div');
  statsRow.style.cssText = 'display:flex;gap:14px;flex-shrink:0;flex-wrap:wrap;align-items:center;font-size:12px;';

  // rate-limit banner
  const rlBanner = document.createElement('div');
  rlBanner.style.cssText = `display:none;background:#7c3aed22;border:1px solid #7c3aed;border-radius:5px;color:#a78bfa;padding:3px 10px;font-size:12px;flex-shrink:0;`;
  rlBanner.textContent = '⏳ Rate limited — retrying…';
  function showRateLimit(ms) { rlBanner.textContent = `⏳ Rate limited — retrying in ${(ms/1000).toFixed(1)}s…`; rlBanner.style.display = ''; }
  function hideRateLimit() { rlBanner.style.display = 'none'; }

  headerRow.appendChild(searchWrap);
  headerRow.appendChild(winRow);
  headerRow.appendChild(statsRow);
  headerRow.appendChild(rlBanner);
  ctx.mount.appendChild(headerRow);

  // chart area
  const chartArea = document.createElement('div');
  chartArea.style.cssText = 'flex:1;display:flex;flex-direction:column;gap:4px;min-height:0;';
  ctx.mount.appendChild(chartArea);

  function makePanelEl(flexRatio) {
    const wrap = document.createElement('div');
    wrap.style.cssText = `flex:${flexRatio};min-height:0;position:relative;`;
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'width:100%;height:100%;display:block;';
    wrap.appendChild(canvas);
    chartArea.appendChild(wrap);
    return { wrap, canvas };
  }

  const pricePanel = makePanelEl(5);
  const oiPanel    = makePanelEl(3);
  const lsPanel    = makePanelEl(2);

  // tooltip
  const tooltip = document.createElement('div');
  tooltip.style.cssText = `position:fixed;display:none;background:${dark?'#1a1d2e':'#fff'};border:1px solid ${colors.grid};border-radius:8px;padding:8px 12px;font-size:12px;line-height:1.7;pointer-events:none;z-index:200;min-width:160px;box-shadow:0 4px 20px rgba(0,0,0,0.4);`;
  document.body.appendChild(tooltip);
  ctx.onCleanup(() => { if (tooltip.parentNode) tooltip.parentNode.removeChild(tooltip); });

  // loading / error / empty overlay
  const overlay = document.createElement('div');
  overlay.style.cssText = `position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:14px;color:${colors.text};opacity:0.7;pointer-events:none;z-index:50;`;
  chartArea.style.position = 'relative';
  chartArea.appendChild(overlay);

  function showOverlay(msg) { overlay.textContent = msg; overlay.style.display = 'flex'; }
  function hideOverlay()    { overlay.style.display = 'none'; }
  showOverlay('Loading…');

  // legend
  const legend = document.createElement('div');
  legend.style.cssText = 'font-size:11px;color:' + colors.text + ';opacity:0.6;flex-shrink:0;display:flex;gap:14px;padding:0 4px;';
  legend.innerHTML = `<span style="color:#f59e0b">▲ OI↑ Price↓ shorts building</span><span style="color:#06b6d4">▲ OI↑ Price↑ longs building</span>`;
  ctx.mount.appendChild(legend);

  // ── symbol search logic ──────────────────────────────────────────────────
  async function loadSymbols() {
    try {
      const data = await bybitGet('/v5/market/instruments-info', { category: 'linear', limit: 1000 });
      if (!data) return;
      allSymbols = (data.result?.list || [])
        .filter(s => s.quoteCoin === 'USDT' && s.contractType === 'LinearPerpetual' && s.status === 'Trading')
        .map(s => s.symbol)
        .sort();
    } catch(e) { allSymbols = ['BTCUSDT','ETHUSDT','SOLUSDT']; }
  }

  function renderDropdown(q) {
    const matches = allSymbols.filter(s => s.includes(q.toUpperCase())).slice(0, 80);
    dropdown.innerHTML = '';
    if (!matches.length) { dropdown.style.display = 'none'; return; }
    matches.forEach(sym => {
      const item = document.createElement('div');
      item.textContent = sym;
      item.style.cssText = `padding:5px 10px;cursor:pointer;font-size:13px;font-weight:${sym===currentSymbol?'700':'400'};color:${colors.text};`;
      item.onmouseenter = () => item.style.background = dark?'#2a2d3e':'#f0f2f5';
      item.onmouseleave = () => item.style.background = '';
      item.onmousedown = () => {
        currentSymbol = sym; searchInput.value = sym;
        ctx.setState({ symbol: sym }); ctx.emit('symbol', sym);
        dropdown.style.display = 'none'; loadData();
      };
      dropdown.appendChild(item);
    });
    dropdown.style.display = 'block';
  }

  searchInput.oninput = () => renderDropdown(searchInput.value);
  searchInput.onfocus = () => renderDropdown(searchInput.value);
  searchInput.onblur  = () => setTimeout(() => { dropdown.style.display = 'none'; }, 200);
  searchInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      const q = searchInput.value.trim().toUpperCase();
      if (allSymbols.includes(q)) {
        currentSymbol = q; ctx.setState({ symbol: q }); ctx.emit('symbol', q);
        dropdown.style.display = 'none'; loadData();
      }
    }
  });

  const offSymbol = ctx.on('symbol', s => {
    if (s && s !== currentSymbol && allSymbols.includes(s)) {
      currentSymbol = s; searchInput.value = s;
      ctx.setState({ symbol: s }); loadData();
    }
  });
  ctx.onCleanup(offSymbol);

  // ── draw helpers ─────────────────────────────────────────────────────────
  function setupCanvas(canvas) {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.offsetWidth, h = canvas.offsetHeight;
    canvas.width = w * dpr; canvas.height = h * dpr;
    const ctx2 = canvas.getContext('2d');
    ctx2.scale(dpr, dpr);
    return { ctx2, w, h };
  }

  function yScale(val, min, max, h, padT=10, padB=24) {
    if (max === min) return h / 2;
    return padT + (1 - (val - min) / (max - min)) * (h - padT - padB);
  }

  function drawPriceChart(klines, ois, divergences) {
    const { canvas } = pricePanel;
    const { ctx2, w, h } = setupCanvas(canvas);
    if (!klines.length) return;

    const prices = klines.map(k => k.close);
    const minP = Math.min(...prices), maxP = Math.max(...prices);
    const padL = 64, padR = 12, padT = 14, padB = 28;
    const cw = w - padL - padR;

    // area fill
    const grad = ctx2.createLinearGradient(0, padT, 0, h - padB);
    grad.addColorStop(0, colors.accent + '55');
    grad.addColorStop(1, colors.accent + '00');
    ctx2.beginPath();
    klines.forEach((k, i) => {
      const x = padL + (i / (klines.length - 1)) * cw;
      const y = yScale(k.close, minP, maxP, h, padT, padB);
      i === 0 ? ctx2.moveTo(x, y) : ctx2.lineTo(x, y);
    });
    ctx2.lineTo(padL + cw, h - padB);
    ctx2.lineTo(padL, h - padB);
    ctx2.closePath();
    ctx2.fillStyle = grad;
    ctx2.fill();

    // line
    ctx2.beginPath();
    ctx2.strokeStyle = colors.accent;
    ctx2.lineWidth = 1.5;
    klines.forEach((k, i) => {
      const x = padL + (i / (klines.length - 1)) * cw;
      const y = yScale(k.close, minP, maxP, h, padT, padB);
      i === 0 ? ctx2.moveTo(x, y) : ctx2.lineTo(x, y);
    });
    ctx2.stroke();

    // divergence markers
    divergences.forEach(d => {
      if (d.index < 0 || d.index >= klines.length) return;
      const x = padL + (d.index / (klines.length - 1)) * cw;
      const y = yScale(klines[d.index].close, minP, maxP, h, padT, padB);
      ctx2.beginPath();
      ctx2.moveTo(x, y - 6);
      ctx2.lineTo(x - 5, y - 14);
      ctx2.lineTo(x + 5, y - 14);
      ctx2.closePath();
      ctx2.fillStyle = d.type === 'shorts' ? '#f59e0b' : '#06b6d4';
      ctx2.fill();
    });

    // y-axis labels
    ctx2.fillStyle = colors.text; ctx2.globalAlpha = 0.5; ctx2.font = '10px system-ui';
    ctx2.textAlign = 'right';
    [0, 0.25, 0.5, 0.75, 1].forEach(t => {
      const val = minP + t * (maxP - minP);
      const y = yScale(val, minP, maxP, h, padT, padB);
      ctx2.fillText(fmtPrice(val), padL - 4, y + 3);
      ctx2.globalAlpha = 0.08;
      ctx2.beginPath(); ctx2.moveTo(padL, y); ctx2.lineTo(w - padR, y);
      ctx2.strokeStyle = colors.grid; ctx2.lineWidth = 1; ctx2.stroke();
      ctx2.globalAlpha = 0.5;
    });

    // x-axis labels
    ctx2.textAlign = 'center'; ctx2.font = '9px system-ui';
    const step = Math.max(1, Math.floor(klines.length / 6));
    for (let i = 0; i < klines.length; i += step) {
      const x = padL + (i / (klines.length - 1)) * cw;
      const d = new Date(klines[i].ts);
      ctx2.fillText(d.toLocaleDateString('en-US',{month:'short',day:'numeric'}), x, h - padB + 14);
    }

    ctx2.globalAlpha = 1;

    // label
    ctx2.fillStyle = colors.text; ctx2.globalAlpha = 0.4; ctx2.font = 'bold 10px system-ui'; ctx2.textAlign = 'left';
    ctx2.fillText('PRICE', padL + 4, padT + 10);
    ctx2.globalAlpha = 1;

    return { minP, maxP, padL, padR, padT, padB, cw };
  }

  function drawOIChart(ois, divergences) {
    const { canvas } = oiPanel;
    const { ctx2, w, h } = setupCanvas(canvas);
    if (!ois.length) return;

    const vals = ois.map(o => o.oi);
    const minV = Math.min(...vals) * 0.998, maxV = Math.max(...vals) * 1.002;
    const padL = 64, padR = 12, padT = 10, padB = 8;
    const cw = w - padL - padR;

    // highlight divergence bars first
    ois.forEach((o, i) => {
      const d = divergences.find(d => d.index === i);
      if (!d) return;
      const x = padL + (i / (ois.length - 1)) * cw;
      const barW = Math.max(2, cw / ois.length - 2);
      ctx2.fillStyle = d.type === 'shorts' ? '#f59e0b22' : '#06b6d422';
      ctx2.fillRect(x - barW / 2, padT, barW, h - padT - padB);
    });

    // OI line
    const grad = ctx2.createLinearGradient(0, padT, 0, h - padB);
    grad.addColorStop(0, '#8b5cf655');
    grad.addColorStop(1, '#8b5cf600');
    ctx2.beginPath();
    ois.forEach((o, i) => {
      const x = padL + (i / (ois.length - 1)) * cw;
      const y = yScale(o.oi, minV, maxV, h, padT, padB);
      i === 0 ? ctx2.moveTo(x, y) : ctx2.lineTo(x, y);
    });
    ctx2.lineTo(padL + cw, h - padB);
    ctx2.lineTo(padL, h - padB);
    ctx2.closePath();
    ctx2.fillStyle = grad; ctx2.fill();

    ctx2.beginPath();
    ctx2.strokeStyle = '#8b5cf6'; ctx2.lineWidth = 1.5;
    ois.forEach((o, i) => {
      const x = padL + (i / (ois.length - 1)) * cw;
      const y = yScale(o.oi, minV, maxV, h, padT, padB);
      i === 0 ? ctx2.moveTo(x, y) : ctx2.lineTo(x, y);
    });
    ctx2.stroke();

    // divergence border markers
    divergences.forEach(d => {
      if (d.index < 0 || d.index >= ois.length) return;
      const x = padL + (d.index / (ois.length - 1)) * cw;
      const y = yScale(ois[d.index].oi, minV, maxV, h, padT, padB);
      ctx2.beginPath();
      ctx2.arc(x, y, 4, 0, Math.PI * 2);
      ctx2.strokeStyle = d.type === 'shorts' ? '#f59e0b' : '#06b6d4';
      ctx2.lineWidth = 2; ctx2.stroke();
    });

    // y-axis
    ctx2.fillStyle = colors.text; ctx2.globalAlpha = 0.5; ctx2.font = '10px system-ui'; ctx2.textAlign = 'right';
    [0, 0.5, 1].forEach(t => {
      const val = minV + t * (maxV - minV);
      const y = yScale(val, minV, maxV, h, padT, padB);
      ctx2.fillText(fmt(val), padL - 4, y + 3);
      ctx2.globalAlpha = 0.08;
      ctx2.beginPath(); ctx2.moveTo(padL, y); ctx2.lineTo(w - padR, y);
      ctx2.strokeStyle = colors.grid; ctx2.lineWidth = 1; ctx2.stroke();
      ctx2.globalAlpha = 0.5;
    });

    ctx2.globalAlpha = 1;
    ctx2.fillStyle = colors.text; ctx2.globalAlpha = 0.4; ctx2.font = 'bold 10px system-ui'; ctx2.textAlign = 'left';
    ctx2.fillText('OPEN INTEREST', padL + 4, padT + 10);
    ctx2.globalAlpha = 1;

    return { minV, maxV, padL, padR, padT, padB, cw };
  }

  function drawLSChart(lsData) {
    const { canvas } = lsPanel;
    const { ctx2, w, h } = setupCanvas(canvas);
    if (!lsData.length) return;

    const padL = 64, padR = 12, padT = 10, padB = 8;
    const cw = w - padL - padR;
    const barW = Math.max(1, cw / lsData.length - 1);

    lsData.forEach((d, i) => {
      const x = padL + (i / (lsData.length - 1)) * cw - barW / 2;
      const buyRatio = d.buyRatio;
      const sellRatio = 1 - buyRatio;
      const midY = h - padB;
      const availH = h - padT - padB;
      // green (long) bar up
      ctx2.fillStyle = '#22c55e99';
      ctx2.fillRect(x, padT + availH * (1 - buyRatio), barW, availH * buyRatio);
      // red (short) bar from mid down
      ctx2.fillStyle = '#ef444499';
      ctx2.fillRect(x, padT, barW, availH * sellRatio);
    });

    // buy ratio line
    ctx2.beginPath();
    ctx2.strokeStyle = '#22c55e'; ctx2.lineWidth = 1.5;
    lsData.forEach((d, i) => {
      const x = padL + (i / (lsData.length - 1)) * cw;
      const y = padT + (1 - d.buyRatio) * (h - padT - padB);
      i === 0 ? ctx2.moveTo(x, y) : ctx2.lineTo(x, y);
    });
    ctx2.stroke();

    // midline
    const midY = padT + (h - padT - padB) * 0.5;
    ctx2.beginPath(); ctx2.moveTo(padL, midY); ctx2.lineTo(w - padR, midY);
    ctx2.strokeStyle = colors.grid; ctx2.lineWidth = 1; ctx2.globalAlpha = 0.3; ctx2.stroke();
    ctx2.globalAlpha = 1;

    // y labels
    ctx2.fillStyle = colors.text; ctx2.globalAlpha = 0.5; ctx2.font = '10px system-ui'; ctx2.textAlign = 'right';
    ctx2.fillText('75%', padL - 4, padT + (h - padT - padB) * 0.25 + 3);
    ctx2.fillText('50%', padL - 4, midY + 3);
    ctx2.fillText('25%', padL - 4, padT + (h - padT - padB) * 0.75 + 3);

    // latest L/S
    if (lsData.length) {
      const last = lsData[lsData.length - 1];
      ctx2.textAlign = 'right'; ctx2.font = 'bold 10px system-ui'; ctx2.globalAlpha = 1;
      ctx2.fillStyle = '#22c55e';
      ctx2.fillText(`L ${(last.buyRatio * 100).toFixed(1)}%`, w - padR, padT + 12);
      ctx2.fillStyle = '#ef4444';
      ctx2.fillText(`S ${((1 - last.buyRatio) * 100).toFixed(1)}%`, w - padR, padT + 24);
    }

    ctx2.globalAlpha = 1;
    ctx2.fillStyle = colors.text; ctx2.globalAlpha = 0.4; ctx2.font = 'bold 10px system-ui'; ctx2.textAlign = 'left';
    ctx2.fillText('LONG / SHORT RATIO', padL + 4, padT + 10);
    ctx2.globalAlpha = 1;
  }

  // ── stats strip ──────────────────────────────────────────────────────────
  function renderStats(funding, vol24h, oiFirst, oiLast) {
    statsRow.innerHTML = '';

    const makeLabel = (label, val, extra = '') => {
      const span = document.createElement('span');
      span.style.cssText = 'display:flex;flex-direction:column;gap:1px;';
      span.innerHTML = `<span style="opacity:0.5;font-size:10px">${label}</span><span style="font-weight:700;font-size:13px">${val}</span>${extra}`;
      return span;
    };

    // funding
    const fr = funding != null ? +funding : null;
    const frStr = fmtFunding(fr);
    const frColor = fr == null ? colors.text : fr >= 0 ? '#22c55e' : '#ef4444';
    const frEl = makeLabel('Funding', `<span style="color:${frColor}">${frStr}</span>`);
    statsRow.appendChild(frEl);

    // volume
    statsRow.appendChild(makeLabel('24h Vol', fmt(vol24h)));

    // OI delta
    if (oiFirst != null && oiLast != null && oiFirst !== 0) {
      const delta = (oiLast - oiFirst) / oiFirst * 100;
      const sign = delta >= 0 ? '+' : '';
      const arrow = delta >= 0 ? '▲' : '▼';
      const col = delta >= 0 ? '#22c55e' : '#ef4444';
      const badge = `<span style="background:${col}22;color:${col};border:1px solid ${col}55;border-radius:4px;padding:1px 6px;font-size:11px;font-weight:700">${arrow} ${sign}${delta.toFixed(2)}%</span>`;
      statsRow.appendChild(makeLabel('OI Δ', fmt(oiLast), badge));
    }
  }

  // ── tooltip logic ────────────────────────────────────────────────────────
  function bindTooltip() {
    const panels = [pricePanel.canvas, oiPanel.canvas, lsPanel.canvas];
    panels.forEach(canvas => {
      canvas.onmousemove = e => showTooltip(e, canvas);
      canvas.onmouseleave = () => { tooltip.style.display = 'none'; };
    });
  }

  function showTooltip(e, canvas) {
    const { klines, ois, fundings, ls } = tooltipData;
    if (!klines.length) return;

    const rect = canvas.getBoundingClientRect();
    const padL = 64, padR = 12;
    const cw = rect.width - padL - padR;
    const mx = e.clientX - rect.left - padL;
    const idx = Math.round((mx / cw) * (klines.length - 1));
    const ci = Math.max(0, Math.min(klines.length - 1, idx));

    const k = klines[ci];
    const o = ois[Math.min(ci, ois.length - 1)];
    const lsD = ls[Math.min(ci, ls.length - 1)];

    // find nearest funding
    let nearFunding = null;
    if (fundings.length && k) {
      let best = Infinity, bestF = null;
      fundings.forEach(f => {
        const diff = Math.abs(f.ts - k.ts);
        if (diff < best) { best = diff; bestF = f; }
      });
      if (best < 8 * 3600 * 1000) nearFunding = bestF;
    }

    const fr = nearFunding ? nearFunding.rate : null;
    const frColor = fr == null ? colors.text : fr >= 0 ? '#22c55e' : '#ef4444';

    tooltip.innerHTML = `
      <div style="font-weight:700;margin-bottom:4px;color:${colors.text}">${k ? fmtTime(k.ts) : ''}</div>
      <div style="color:${colors.accent}">Price&nbsp;&nbsp;<b>${k ? fmtPrice(k.close) : '—'}</b></div>
      <div style="color:#8b5cf6">OI&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;<b>${o ? fmt(o.oi) : '—'}</b></div>
      <div style="color:#22c55e">Long&nbsp;&nbsp;&nbsp;<b>${lsD ? (lsD.buyRatio * 100).toFixed(1) + '%' : '—'}</b></div>
      <div style="color:#ef4444">Short&nbsp;&nbsp;<b>${lsD ? ((1 - lsD.buyRatio) * 100).toFixed(1) + '%' : '—'}</b></div>
      <div style="color:${frColor}">Funding&nbsp;<b>${fmtFunding(fr)}</b></div>
    `;
    tooltip.style.display = 'block';

    const tx = e.clientX + 14;
    const ty = e.clientY - 20;
    const tw = 180;
    tooltip.style.left = (tx + tw > window.innerWidth ? e.clientX - tw - 14 : tx) + 'px';
    tooltip.style.top = Math.max(0, ty) + 'px';
  }

  // ── compute divergences ──────────────────────────────────────────────────
  function computeDivergences(klines, ois) {
    const divergences = [];
    const minLen = Math.min(klines.length, ois.length);
    for (let i = 1; i < minLen; i++) {
      const dOI = ois[i].oi - ois[i - 1].oi;
      const dPrice = klines[i].close - klines[i - 1].close;
      const relOI = Math.abs(dOI) / (ois[i - 1].oi || 1);
      if (relOI < 0.001) continue;
      if (dOI > 0 && dPrice < 0) divergences.push({ index: i, type: 'shorts' });
      else if (dOI > 0 && dPrice > 0) divergences.push({ index: i, type: 'longs' });
    }
    return divergences;
  }

  // ── main data load ───────────────────────────────────────────────────────
  async function loadData() {
    if (paused) return;
    lastFetchAborted = false;
    showOverlay('Loading…');

    const win = WINDOWS[currentWindow];

    try {
      // klines
      const klRes = await bybitGet('/v5/market/kline', {
        category: 'linear', symbol: currentSymbol,
        interval: win.interval, limit: win.limit
      });
      if (!klRes) return;

      const rawKlines = (klRes.result?.list || []).reverse();
      if (!rawKlines.length) {
        showOverlay(`No kline data for ${currentSymbol}`);
        return;
      }
      const klines = rawKlines.map(r => ({
        ts: +r[0], open: +r[1], high: +r[2], low: +r[3], close: +r[4], vol: +r[5]
      }));

      // OI
      const oiRes = await bybitGet('/v5/market/open-interest', {
        category: 'linear', symbol: currentSymbol,
        intervalTime: win.oiPeriod, limit: win.limit
      });
      if (!oiRes) return;

      const rawOI = (oiRes.result?.list || []).reverse();
      let ois = rawOI.map(r => ({ ts: +r.timestamp, oi: +r.openInterest }));

      // ── no OI history guard ──────────────────────────────────────────────
      if (!ois.length) {
        // Price may still load fine — show price but flag OI missing
        showOverlay('');
        hideOverlay();
        tooltipData = { klines, ois: [], fundings: [], ls: [] };
        drawPriceChart(klines, [], []);
        drawLSChartEmpty();
        drawOIEmpty();
        renderStats(null, klines.reduce((s, k) => s + k.vol * k.close, 0), null, null);
        showNoOIBanner();
        return;
      }
      hideNoOIBanner();

      // funding history
      let fundings = [];
      try {
        const fRes = await bybitGet('/v5/market/funding/history', {
          category: 'linear', symbol: currentSymbol, limit: 200
        });
        if (fRes) {
          fundings = (fRes.result?.list || []).reverse().map(r => ({
            ts: +r.fundingRateTimestamp, rate: +r.fundingRate
          }));
        }
      } catch(e) { /* non-fatal */ }

      // current funding (ticker)
      let currentFunding = null;
      try {
        const tkRes = await bybitGet('/v5/market/tickers', {
          category: 'linear', symbol: currentSymbol
        });
        if (tkRes) {
          const t = tkRes.result?.list?.[0];
          if (t) currentFunding = +t.fundingRate;
        }
      } catch(e) { /* non-fatal */ }

      // L/S ratio
      let lsData = [];
      try {
        const lsRes = await bybitGet('/v5/market/account-ratio', {
          category: 'linear', symbol: currentSymbol,
          period: win.lsPeriod, limit: win.limit
        });
        if (lsRes) {
          lsData = (lsRes.result?.list || []).reverse().map(r => ({
            ts: +r.timestamp, buyRatio: +r.buyRatio, sellRatio: +r.sellRatio
          }));
        }
      } catch(e) { /* L/S non-fatal */ }

      if (lastFetchAborted) return;

      // 24h vol from tickers (already fetched above if possible)
      let vol24h = 0;
      try {
        const tkRes2 = await bybitGet('/v5/market/tickers', { category: 'linear', symbol: currentSymbol });
        if (tkRes2) {
          const t = tkRes2.result?.list?.[0];
          if (t) { vol24h = +t.turnover24h; currentFunding = +t.fundingRate; }
        }
      } catch(e) {}

      tooltipData = { klines, ois, fundings, ls: lsData };
      const divergences = computeDivergences(klines, ois);

      drawPriceChart(klines, ois, divergences);
      drawOIChart(ois, divergences);
      drawLSChart(lsData);
      bindTooltip();

      renderStats(currentFunding, vol24h, ois[0]?.oi, ois[ois.length - 1]?.oi);
      hideOverlay();

    } catch(err) {
      if (!paused) showOverlay(`Error: ${err.message}`);
    }
  }

  // ── no-OI helpers ────────────────────────────────────────────────────────
  let noOIBanner = null;
  function showNoOIBanner() {
    if (!noOIBanner) {
      noOIBanner = document.createElement('div');
      noOIBanner.style.cssText = `position:absolute;left:64px;right:12px;top:10px;background:#f59e0b22;border:1px solid #f59e0b66;border-radius:5px;color:#f59e0b;font-size:11px;padding:3px 8px;z-index:10;pointer-events:none;`;
      noOIBanner.textContent = `No OI history available for ${currentSymbol} in this window`;
      oiPanel.wrap.style.position = 'relative';
      oiPanel.wrap.appendChild(noOIBanner);
    } else {
      noOIBanner.textContent = `No OI history available for ${currentSymbol} in this window`;
      noOIBanner.style.display = '';
    }
  }
  function hideNoOIBanner() {
    if (noOIBanner) noOIBanner.style.display = 'none';
  }
  function drawOIEmpty() {
    const { canvas } = oiPanel;
    const { ctx2, w, h } = setupCanvas(canvas);
    ctx2.fillStyle = colors.text; ctx2.globalAlpha = 0.3;
    ctx2.font = '12px system-ui'; ctx2.textAlign = 'center';
    ctx2.fillText('No OI data', w / 2, h / 2);
    ctx2.globalAlpha = 1;
  }
  function drawLSChartEmpty() {
    const { canvas } = lsPanel;
    const { ctx2, w, h } = setupCanvas(canvas);
    ctx2.fillStyle = colors.text; ctx2.globalAlpha = 0.3;
    ctx2.font = '12px system-ui'; ctx2.textAlign = 'center';
    ctx2.fillText('No L/S data', w / 2, h / 2);
    ctx2.globalAlpha = 1;
  }

  // ── polling ──────────────────────────────────────────────────────────────
  function startPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(() => { if (!paused) loadData(); }, 60000);
  }

  ctx.onCleanup(() => {
    if (pollTimer) clearInterval(pollTimer);
    tooltip.style.display = 'none';
  });

  // ── pause / resume ───────────────────────────────────────────────────────
  const offResume = ctx.onResume(() => {
    paused = false;
    loadData();
  });
  ctx.onCleanup(offResume);

  // ── resize ───────────────────────────────────────────────────────────────
  const ro = new ResizeObserver(() => {
    if (tooltipData.klines.length) {
      const { klines, ois, ls } = tooltipData;
      const divergences = computeDivergences(klines, ois);
      drawPriceChart(klines, ois, divergences);
      if (ois.length) drawOIChart(ois, divergences); else drawOIEmpty();
      if (ls.length) drawLSChart(ls); else drawLSChartEmpty();
    }
  });
  ro.observe(ctx.mount);
  ctx.onCleanup(() => ro.disconnect());

  // ── theme ─────────────────────────────────────────────────────────────────
  ctx.onThemeChange(() => {
    if (tooltipData.klines.length) {
      const { klines, ois, ls } = tooltipData;
      const divergences = computeDivergences(klines, ois);
      drawPriceChart(klines, ois, divergences);
      if (ois.length) drawOIChart(ois, divergences); else drawOIEmpty();
      if (ls.length) drawLSChart(ls); else drawLSChartEmpty();
    }
  });

  // ── boot ──────────────────────────────────────────────────────────────────
  await loadSymbols();
  await loadData();
  startPolling();
}
