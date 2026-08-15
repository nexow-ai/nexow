
export async function render(ctx) {
  const { colors, dark } = ctx.theme;
  const c = colors;

  // ── constants ──────────────────────────────────────────────────────────────
  const WSOL  = 'So11111111111111111111111111111111111111112';
  const USDC  = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const JUP   = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
  const BONK  = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
  const USDT  = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';

  const DEFAULT_TOKENS = [
    { mint: WSOL, symbol: 'SOL',  name: 'Solana' },
    { mint: JUP,  symbol: 'JUP',  name: 'Jupiter' },
    { mint: BONK, symbol: 'BONK', name: 'Bonk' },
    { mint: USDC, symbol: 'USDC', name: 'USD Coin' },
    { mint: USDT, symbol: 'USDT', name: 'Tether' },
  ];

  const DATAPI_INTERVALS = {
    '1H': '1_HOUR', '4H': '4_HOUR', '1D': '1_DAY', '1W': '1_WEEK'
  };

  const SWAP_SIZES_USD = [100, 1_000, 10_000, 100_000];
  const IMPACT_SIZES   = [500, 1000, 2500, 5000, 10000, 25000, 50000, 100000, 250000, 500000];

  // ── state ──────────────────────────────────────────────────────────────────
  let tokens       = [...DEFAULT_TOKENS];
  let prices       = {};           // mint → { usdPrice, change24h }
  let selectedMint = ctx.state.selectedMint || WSOL;
  let interval     = ctx.state.interval     || '1H';
  let chartData    = [];
  let impactData   = [];           // [{size, impact, raw}]
  let impactError  = null;
  let addError     = null;
  let addPending   = false;
  let priceTimer   = null;

  // ── load persisted custom tokens ───────────────────────────────────────────
  const stored = await ctx.store.list();
  for (const item of stored) {
    if (item.key.startsWith('token:')) {
      const t = item.value;
      if (t && t.mint && !tokens.find(x => x.mint === t.mint)) tokens.push(t);
    }
  }

  // ── root layout ────────────────────────────────────────────────────────────
  ctx.mount.innerHTML = '';
  ctx.mount.style.cssText = `background:${c.background};color:${c.text};font-family:system-ui,sans-serif;display:flex;flex-direction:column;height:100%;overflow:hidden;box-sizing:border-box`;

  // token bar
  const tokenBar = document.createElement('div');
  tokenBar.style.cssText = `display:flex;gap:6px;padding:8px 10px;overflow-x:auto;flex-shrink:0;border-bottom:1px solid ${c.grid};scrollbar-width:none`;
  ctx.mount.appendChild(tokenBar);

  // main area (chart + impact side by side at wider widths)
  const mainArea = document.createElement('div');
  mainArea.style.cssText = `display:flex;flex:1;gap:0;overflow:hidden;min-height:0`;
  ctx.mount.appendChild(mainArea);

  // left: chart panel
  const leftPanel = document.createElement('div');
  leftPanel.style.cssText = `display:flex;flex-direction:column;flex:1 1 60%;min-width:0;overflow:hidden`;
  mainArea.appendChild(leftPanel);

  // chart header
  const chartHeader = document.createElement('div');
  chartHeader.style.cssText = `display:flex;align-items:center;gap:8px;padding:6px 10px;flex-shrink:0`;
  leftPanel.appendChild(chartHeader);

  const chartTitle = document.createElement('div');
  chartTitle.style.cssText = `font-size:15px;font-weight:700;flex:1`;
  chartHeader.appendChild(chartTitle);

  const intervalBtns = document.createElement('div');
  intervalBtns.style.cssText = `display:flex;gap:4px`;
  chartHeader.appendChild(intervalBtns);

  for (const iv of Object.keys(DATAPI_INTERVALS)) {
    const b = document.createElement('button');
    b.textContent = iv;
    b.dataset.iv = iv;
    b.style.cssText = `padding:3px 9px;border-radius:5px;border:1px solid ${c.grid};background:${iv===interval?c.accent:'transparent'};color:${iv===interval?'#fff':c.text};cursor:pointer;font-size:12px;font-weight:600`;
    b.onclick = () => { interval = iv; ctx.setState({ interval }); renderIntervalBtns(); loadChart(); };
    intervalBtns.appendChild(b);
  }

  function renderIntervalBtns() {
    for (const b of intervalBtns.querySelectorAll('button')) {
      const on = b.dataset.iv === interval;
      b.style.background = on ? c.accent : 'transparent';
      b.style.color      = on ? '#fff' : c.text;
    }
  }

  // chart canvas
  const canvasWrap = document.createElement('div');
  canvasWrap.style.cssText = `position:relative;flex:1;min-height:0`;
  leftPanel.appendChild(canvasWrap);

  const canvas = document.createElement('canvas');
  canvas.style.cssText = `width:100%;height:100%;display:block`;
  canvasWrap.appendChild(canvas);

  const chartMsg = document.createElement('div');
  chartMsg.style.cssText = `position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:13px;color:${c.text};opacity:.6;pointer-events:none;text-align:center;padding:16px`;
  canvasWrap.appendChild(chartMsg);

  // right: impact panel
  const rightPanel = document.createElement('div');
  rightPanel.style.cssText = `display:flex;flex-direction:column;flex:0 0 280px;border-left:1px solid ${c.grid};overflow:hidden`;
  mainArea.appendChild(rightPanel);

  const impactHeader = document.createElement('div');
  impactHeader.style.cssText = `padding:8px 12px 4px;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;opacity:.6;flex-shrink:0`;
  impactHeader.textContent = 'Liquidity Impact';
  rightPanel.appendChild(impactHeader);

  const impactCanvas = document.createElement('canvas');
  impactCanvas.style.cssText = `width:100%;flex:1;min-height:0;display:block`;
  rightPanel.appendChild(impactCanvas);

  const impactMsgEl = document.createElement('div');
  impactMsgEl.style.cssText = `padding:8px 12px;font-size:12px;text-align:center;flex-shrink:0;min-height:20px`;
  rightPanel.appendChild(impactMsgEl);

  // add-token bar
  const addBar = document.createElement('div');
  addBar.style.cssText = `display:flex;gap:6px;padding:7px 10px;border-top:1px solid ${c.grid};flex-shrink:0;align-items:center`;
  ctx.mount.appendChild(addBar);

  const mintInput = document.createElement('input');
  mintInput.placeholder = 'Paste token mint address to add…';
  mintInput.style.cssText = `flex:1;background:${dark?'#ffffff18':'#00000010'};border:1px solid ${c.grid};border-radius:6px;padding:6px 10px;color:${c.text};font-size:12px;outline:none`;
  addBar.appendChild(mintInput);

  const addBtn = document.createElement('button');
  addBtn.textContent = 'Add';
  addBtn.style.cssText = `padding:6px 14px;border-radius:6px;border:none;background:${c.accent};color:#fff;font-size:12px;font-weight:700;cursor:pointer`;
  addBar.appendChild(addBtn);

  const addErrEl = document.createElement('span');
  addErrEl.style.cssText = `font-size:11px;color:#f87171;margin-left:4px;flex-shrink:0`;
  addBar.appendChild(addErrEl);

  // ── helpers ────────────────────────────────────────────────────────────────
  function fmt(n, digits = 4) {
    if (n == null || isNaN(n)) return '—';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(2) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(2) + 'K';
    if (n >= 1)   return '$' + n.toFixed(2);
    return '$' + n.toFixed(digits);
  }

  function fmtImpact(pct) {
    if (pct == null) return '—';
    return (pct >= 0 ? '+' : '') + pct.toFixed(3) + '%';
  }

  function selectedToken() { return tokens.find(t => t.mint === selectedMint) || tokens[0]; }

  // ── fetch prices ───────────────────────────────────────────────────────────
  async function fetchPrices() {
    const mints = tokens.map(t => t.mint).join(',');
    const r = await ctx.data.http({ url: `https://lite-api.jup.ag/price/v3?ids=${mints}`, cacheSeconds: 20 });
    if (r.status !== 200) return;
    const d = r.data;
    for (const t of tokens) {
      const p = d[t.mint];
      if (!p) continue;
      const prev = prices[t.mint];
      prices[t.mint] = {
        usdPrice:   p.usdPrice  ?? prev?.usdPrice,
        change24h:  p.priceChange24h ?? prev?.change24h ?? null,
      };
    }
    renderTokenBar();
    renderChartTitle();
  }

  // ── token bar ──────────────────────────────────────────────────────────────
  function renderTokenBar() {
    tokenBar.innerHTML = '';
    for (const t of tokens) {
      const p = prices[t.mint];
      const card = document.createElement('div');
      const sel  = t.mint === selectedMint;
      card.style.cssText = `flex-shrink:0;cursor:pointer;padding:6px 10px;border-radius:8px;border:1.5px solid ${sel ? c.accent : c.grid};background:${sel ? (dark?'#ffffff12':'#00000008') : 'transparent'};min-width:90px;max-width:130px`;
      const sym  = document.createElement('div');
      sym.style.cssText = `font-size:12px;font-weight:700;display:flex;align-items:center;gap:4px`;
      if (t.logo) {
        const img = document.createElement('img');
        img.src = ctx.image(t.logo);
        img.style.cssText = `width:14px;height:14px;border-radius:50%;flex-shrink:0`;
        img.onerror = () => img.remove();
        sym.appendChild(img);
      }
      sym.appendChild(document.createTextNode(t.symbol));
      card.appendChild(sym);

      const priceEl = document.createElement('div');
      priceEl.style.cssText = `font-size:11px;margin-top:2px;font-variant-numeric:tabular-nums`;
      priceEl.textContent = p ? fmt(p.usdPrice) : '…';
      card.appendChild(priceEl);

      if (p?.change24h != null) {
        const ch = document.createElement('div');
        const up = p.change24h >= 0;
        ch.style.cssText = `font-size:10px;color:${up ? c.up : c.down};font-weight:600`;
        ch.textContent = (up ? '+' : '') + p.change24h.toFixed(2) + '%';
        card.appendChild(ch);
      }

      card.onclick = () => {
        selectedMint = t.mint;
        ctx.setState({ selectedMint });
        ctx.emit('symbol', t.mint);
        renderTokenBar();
        renderChartTitle();
        loadChart();
        loadImpact();
      };
      tokenBar.appendChild(card);
    }
  }

  // ── chart title ────────────────────────────────────────────────────────────
  function renderChartTitle() {
    const t = selectedToken();
    const p = prices[t.mint];
    chartTitle.innerHTML = '';
    if (t.logo) {
      const img = document.createElement('img');
      img.src = ctx.image(t.logo);
      img.style.cssText = `width:18px;height:18px;border-radius:50%;vertical-align:middle;margin-right:4px`;
      img.onerror = () => img.remove();
      chartTitle.appendChild(img);
    }
    const label = document.createElement('span');
    label.textContent = t.symbol + ' / USD';
    chartTitle.appendChild(label);
    if (p?.usdPrice != null) {
      const price = document.createElement('span');
      price.style.cssText = `font-size:13px;font-weight:400;margin-left:8px;opacity:.7`;
      price.textContent = fmt(p.usdPrice);
      chartTitle.appendChild(price);
    }
    if (p?.change24h != null) {
      const ch = document.createElement('span');
      const up = p.change24h >= 0;
      ch.style.cssText = `font-size:12px;margin-left:6px;color:${up ? c.up : c.down};font-weight:600`;
      ch.textContent = (up ? '+' : '') + p.change24h.toFixed(2) + '%';
      chartTitle.appendChild(ch);
    }
  }

  // ── draw chart ─────────────────────────────────────────────────────────────
  function drawChart() {
    const dpr = window.devicePixelRatio || 1;
    const W = canvasWrap.clientWidth, H = canvasWrap.clientHeight;
    if (!W || !H) return;
    canvas.width  = W * dpr;
    canvas.height = H * dpr;
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);

    if (!chartData.length) { chartMsg.textContent = ''; return; }
    chartMsg.textContent = '';

    const pad = { t: 16, r: 16, b: 32, l: 58 };
    const cw = W - pad.l - pad.r;
    const ch = H - pad.t - pad.b;

    const closes = chartData.map(d => d.close);
    const minP = Math.min(...closes), maxP = Math.max(...closes);
    const range = maxP - minP || maxP * 0.01 || 1;
    const times = chartData.map(d => d.time);
    const minT = times[0], maxT = times[times.length - 1];

    const px = t => pad.l + ((t - minT) / (maxT - minT || 1)) * cw;
    const py = v => pad.t + ch - ((v - minP) / range) * ch;

    // gradient fill
    const first = chartData[0].close;
    const last  = chartData[chartData.length - 1].close;
    const grad = g.createLinearGradient(0, pad.t, 0, pad.t + ch);
    const upColor = last >= first ? c.up : c.down;
    grad.addColorStop(0, upColor + '55');
    grad.addColorStop(1, upColor + '00');

    g.beginPath();
    g.moveTo(px(times[0]), py(closes[0]));
    for (let i = 1; i < chartData.length; i++) g.lineTo(px(times[i]), py(closes[i]));
    g.lineTo(px(times[times.length - 1]), pad.t + ch);
    g.lineTo(px(times[0]), pad.t + ch);
    g.closePath();
    g.fillStyle = grad;
    g.fill();

    g.beginPath();
    g.moveTo(px(times[0]), py(closes[0]));
    for (let i = 1; i < chartData.length; i++) g.lineTo(px(times[i]), py(closes[i]));
    g.strokeStyle = upColor;
    g.lineWidth = 1.8;
    g.stroke();

    // y gridlines + labels
    const ticks = 5;
    g.textBaseline = 'middle';
    g.textAlign = 'right';
    g.font = `11px system-ui,sans-serif`;
    g.fillStyle = c.text;
    for (let i = 0; i <= ticks; i++) {
      const v = minP + (range * i) / ticks;
      const y = py(v);
      g.strokeStyle = c.grid + '66';
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(pad.l, y); g.lineTo(W - pad.r, y); g.stroke();
      g.globalAlpha = .65;
      g.fillText(v >= 1 ? '$' + v.toFixed(2) : '$' + v.toFixed(5), pad.l - 4, y);
      g.globalAlpha = 1;
    }

    // x labels
    const xTicks = Math.min(6, chartData.length);
    g.textAlign = 'center';
    g.textBaseline = 'top';
    for (let i = 0; i < xTicks; i++) {
      const idx = Math.round((chartData.length - 1) * i / (xTicks - 1));
      const t   = chartData[idx].time;
      const x   = px(t);
      const d   = new Date(t * 1000);
      const label = interval === '1D' || interval === '1W'
        ? d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
        : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
      g.globalAlpha = .55;
      g.fillStyle = c.text;
      g.fillText(label, x, pad.t + ch + 6);
      g.globalAlpha = 1;
    }

    // current price pill
    const curY = py(closes[closes.length - 1]);
    const priceLabel = closes[closes.length - 1] >= 1
      ? '$' + closes[closes.length - 1].toFixed(2)
      : '$' + closes[closes.length - 1].toFixed(5);
    g.font = `bold 11px system-ui,sans-serif`;
    const tw = g.measureText(priceLabel).width + 12;
    const px2 = W - pad.r - tw - 4;
    g.fillStyle = upColor;
    g.beginPath();
    g.roundRect(px2, curY - 9, tw, 18, 4);
    g.fill();
    g.fillStyle = '#fff';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(priceLabel, px2 + tw / 2, curY);
  }

  // ── load chart ─────────────────────────────────────────────────────────────
  async function loadChart() {
    const mint = selectedMint;
    const tok  = selectedToken();
    chartMsg.textContent = 'Loading chart…';
    chartData = [];
    drawChart();
    const ivStr = DATAPI_INTERVALS[interval] || '1_HOUR';
    const limit = interval === '1W' ? 52 : interval === '1D' ? 90 : 168;
    const url = `https://datapi.jup.ag/v2/charts/${mint}?interval=${ivStr}&to=${Date.now()}&candles=${limit}&type=price`;
    const r = await ctx.data.http({ url, cacheSeconds: 60 });
    if (selectedMint !== mint) return; // stale
    if (r.status === 400) {
      chartMsg.textContent = `No chart data for ${tok.symbol} (unsupported interval or token).`;
      return;
    }
    if (r.status === 429) {
      chartMsg.textContent = 'Rate limited — chart will reload shortly.';
      return;
    }
    if (r.status !== 200) {
      chartMsg.textContent = `Chart unavailable (HTTP ${r.status}).`;
      return;
    }
    const candles = r.data?.candles;
    if (!candles?.length) {
      chartMsg.textContent = `No price history found for ${tok.symbol}.`;
      return;
    }
    chartData = candles.map(d => ({ time: d.time, close: d.close }));
    chartMsg.textContent = '';
    drawChart();
  }

  // ── impact curve ───────────────────────────────────────────────────────────
  async function loadImpact() {
    const tok = selectedToken();
    const mint = tok.mint;
    if (mint === USDC) {
      impactError = null;
      impactData  = [];
      drawImpact('Select a non-USDC token to see impact.');
      return;
    }

    impactData  = [];
    impactError = null;
    drawImpact('Loading liquidity data…');

    // fetch a spot price first (may already be cached)
    let spotPrice = prices[mint]?.usdPrice;
    if (!spotPrice) {
      const pr = await ctx.data.http({ url: `https://lite-api.jup.ag/price/v3?ids=${mint}`, cacheSeconds: 20 });
      spotPrice = pr.data?.[mint]?.usdPrice;
    }
    if (!spotPrice) {
      impactError = `No price found for ${tok.symbol} — cannot compute impact.`;
      drawImpact(impactError);
      return;
    }

    const USDC_DECIMALS = 6;
    const tokDecimals   = tok.decimals ?? 6;

    // fetch quotes for each size, sequentially to avoid rate limits
    const results = [];
    for (const sizeUsd of IMPACT_SIZES) {
      if (selectedMint !== mint) return; // user switched token
      const inAmount = Math.round((sizeUsd / spotPrice) * 10 ** tokDecimals);
      const url = `https://lite-api.jup.ag/swap/v1/quote?inputMint=${mint}&outputMint=${USDC}&amount=${inAmount}&slippageBps=5000`;
      const r = await ctx.data.http({ url, cacheSeconds: 30 });

      if (r.status === 429) {
        impactError = 'Rate limited by Jupiter — try again in a moment.';
        drawImpact(impactError);
        return;
      }
      if (r.status === 400) {
        const msg = r.data?.error || r.text || '';
        if (msg.toLowerCase().includes('no route') || msg.toLowerCase().includes('could not find')) {
          impactError = `No swap route found for ${tok.symbol} → USDC. This token may have no liquidity pool.`;
        } else {
          impactError = `Quote failed for ${tok.symbol}: ${msg || 'HTTP 400'}.`;
        }
        drawImpact(impactError);
        return;
      }
      if (r.status !== 200) {
        impactError = `Quote unavailable (HTTP ${r.status}) for $${sizeUsd.toLocaleString()}.`;
        drawImpact(impactError);
        return;
      }

      const q = r.data;
      if (!q?.outAmount) {
        impactError = `Unexpected response for ${tok.symbol} at $${sizeUsd.toLocaleString()} — no outAmount.`;
        drawImpact(impactError);
        return;
      }

      const outUsdc    = Number(q.outAmount) / 10 ** USDC_DECIMALS;
      const effectiveP = outUsdc / (inAmount / 10 ** tokDecimals);
      const impact     = ((spotPrice - effectiveP) / spotPrice) * 100;
      results.push({ size: sizeUsd, impact, effectiveP });

      // draw partial results while loading
      impactData = [...results];
      drawImpact(null);
    }

    impactData = results;
    drawImpact(null);
  }

  // ── draw impact curve ──────────────────────────────────────────────────────
  function drawImpact(msg) {
    const dpr = window.devicePixelRatio || 1;
    const W   = impactCanvas.clientWidth;
    const H   = impactCanvas.clientHeight;
    if (!W || !H) return;
    impactCanvas.width  = W * dpr;
    impactCanvas.height = H * dpr;
    const g = impactCanvas.getContext('2d');
    g.scale(dpr, dpr);
    g.clearRect(0, 0, W, H);

    // status message
    impactMsgEl.textContent = '';
    impactMsgEl.style.color = msg ? '#f87171' : (c.text + '99');

    if (msg || !impactData.length) {
      // friendly multi-line display inside the canvas area
      g.font = `12px system-ui,sans-serif`;
      g.fillStyle = c.text;
      g.globalAlpha = .55;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      const lines = (msg || 'Loading…').split(' — ');
      const lineH = 18;
      const startY = H / 2 - ((lines.length - 1) * lineH) / 2;
      for (let i = 0; i < lines.length; i++) {
        g.fillText(lines[i], W / 2, startY + i * lineH, W - 20);
      }
      g.globalAlpha = 1;
      return;
    }

    const pad = { t: 20, r: 16, b: 42, l: 50 };
    const cw  = W - pad.l - pad.r;
    const ch  = H - pad.t - pad.b;

    const impacts = impactData.map(d => d.impact);
    const maxImpact = Math.max(...impacts, 0.1);
    const sizes     = impactData.map(d => d.size);
    const logMin    = Math.log10(sizes[0]);
    const logMax    = Math.log10(sizes[sizes.length - 1]);

    const px = size  => pad.l + ((Math.log10(size) - logMin) / (logMax - logMin)) * cw;
    const py = imp   => pad.t + ch - (imp / (maxImpact * 1.1)) * ch;

    // grid
    g.strokeStyle = c.grid + '55';
    g.lineWidth   = 1;
    const yTicks = 5;
    g.font        = `10px system-ui,sans-serif`;
    g.textAlign   = 'right';
    g.textBaseline = 'middle';
    for (let i = 0; i <= yTicks; i++) {
      const v = (maxImpact * 1.1 * i) / yTicks;
      const y = py(v);
      g.beginPath(); g.moveTo(pad.l, y); g.lineTo(W - pad.r, y); g.stroke();
      g.globalAlpha = .6;
      g.fillStyle   = c.text;
      g.fillText(v.toFixed(2) + '%', pad.l - 4, y);
      g.globalAlpha = 1;
    }

    // 1% threshold line
    if (maxImpact >= 0.95) {
      const y1 = py(1);
      g.save();
      g.strokeStyle = '#f59e0b';
      g.lineWidth   = 1.5;
      g.setLineDash([5, 4]);
      g.beginPath(); g.moveTo(pad.l, y1); g.lineTo(W - pad.r, y1); g.stroke();
      g.setLineDash([]);
      g.font = `bold 10px system-ui,sans-serif`;
      g.fillStyle = '#f59e0b';
      g.textAlign = 'left';
      g.textBaseline = 'bottom';
      g.fillText('1% impact', pad.l + 4, y1 - 2);
      g.restore();

      // find crossing point
      let crossSize = null;
      for (let i = 1; i < impactData.length; i++) {
        const a = impactData[i - 1], b = impactData[i];
        if (a.impact < 1 && b.impact >= 1) {
          const t = (1 - a.impact) / (b.impact - a.impact);
          crossSize = a.size + t * (b.size - a.size);
          break;
        }
      }
      if (crossSize) {
        impactMsgEl.textContent = `1% impact at ~$${crossSize >= 1000 ? (crossSize/1000).toFixed(0)+'K' : crossSize.toFixed(0)}`;
        impactMsgEl.style.color = '#f59e0b';
      }
    } else {
      impactMsgEl.textContent = `Impact < 1% across all sizes tested`;
      impactMsgEl.style.color = c.up;
    }

    // x labels (log scale)
    const xLabels = sizes.filter((_, i) => i % 2 === 0 || i === sizes.length - 1);
    g.textAlign     = 'center';
    g.textBaseline  = 'top';
    g.font          = `10px system-ui,sans-serif`;
    for (const s of xLabels) {
      const x = px(s);
      g.globalAlpha = .55;
      g.fillStyle   = c.text;
      g.fillText(s >= 1000 ? '$' + (s/1000).toFixed(0) + 'K' : '$' + s, x, pad.t + ch + 6);
      g.globalAlpha = 1;
    }

    // x axis label
    g.globalAlpha = .45;
    g.fillStyle   = c.text;
    g.textAlign   = 'center';
    g.textBaseline = 'bottom';
    g.font        = `10px system-ui,sans-serif`;
    g.fillText('Swap size (USD)', W / 2, H - 2);
    g.globalAlpha = 1;

    // gradient fill under curve
    const grad = g.createLinearGradient(0, pad.t, 0, pad.t + ch);
    grad.addColorStop(0, c.accent + 'aa');
    grad.addColorStop(1, c.accent + '00');
    g.beginPath();
    g.moveTo(px(impactData[0].size), py(impactData[0].impact));
    for (let i = 1; i < impactData.length; i++) g.lineTo(px(impactData[i].size), py(impactData[i].impact));
    g.lineTo(px(impactData[impactData.length - 1].size), pad.t + ch);
    g.lineTo(px(impactData[0].size), pad.t + ch);
    g.closePath();
    g.fillStyle = grad;
    g.fill();

    // curve line
    g.beginPath();
    g.moveTo(px(impactData[0].size), py(impactData[0].impact));
    for (let i = 1; i < impactData.length; i++) g.lineTo(px(impactData[i].size), py(impactData[i].impact));
    g.strokeStyle = c.accent;
    g.lineWidth   = 2;
    g.stroke();

    // dots
    for (const d of impactData) {
      g.beginPath();
      g.arc(px(d.size), py(d.impact), 3.5, 0, Math.PI * 2);
      g.fillStyle = c.accent;
      g.fill();
      g.strokeStyle = c.background;
      g.lineWidth   = 1.5;
      g.stroke();
    }
  }

  // ── add token ───────────────────────────────────────────────────────────────
  async function addToken() {
    const raw = mintInput.value.trim();
    addErrEl.textContent = '';

    if (!raw) return;

    // validate: base58, 32–44 chars
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(raw)) {
      addErrEl.textContent = 'Invalid mint address — must be 32–44 base58 chars.';
      return;
    }

    if (tokens.find(t => t.mint === raw)) {
      addErrEl.textContent = 'Token already in list.';
      return;
    }

    addBtn.disabled = true;
    addBtn.textContent = '…';
    addErrEl.textContent = '';

    // resolve metadata
    const r = await ctx.data.http({ url: `https://lite-api.jup.ag/tokens/v2/search?query=${raw}` });

    addBtn.disabled = false;
    addBtn.textContent = 'Add';

    if (r.status === 429) {
      addErrEl.textContent = 'Rate limited — wait a moment and try again.';
      return;
    }
    if (r.status !== 200) {
      addErrEl.textContent = `Token lookup failed (HTTP ${r.status}).`;
      return;
    }

    const list = Array.isArray(r.data) ? r.data : r.data?.tokens ?? [];
    const match = list.find(t => t.address === raw || t.mint === raw);

    if (!match) {
      addErrEl.textContent = 'Unknown mint — not found in Jupiter token list.';
      return;
    }

    const newTok = {
      mint:     raw,
      symbol:   match.symbol || raw.slice(0, 6),
      name:     match.name   || match.symbol || raw.slice(0, 8),
      logo:     match.logoURI || match.logo || null,
      decimals: match.decimals ?? 6,
    };

    tokens.push(newTok);
    await ctx.store.put('token:' + raw, newTok);
    mintInput.value = '';

    // fetch its price
    const pr = await ctx.data.http({ url: `https://lite-api.jup.ag/price/v3?ids=${raw}`, cacheSeconds: 20 });
    if (pr.status === 200 && pr.data?.[raw]) {
      prices[raw] = { usdPrice: pr.data[raw].usdPrice, change24h: pr.data[raw].priceChange24h ?? null };
    }

    renderTokenBar();
  }

  addBtn.onclick  = addToken;
  mintInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addToken(); } });

  // ── resize handling ────────────────────────────────────────────────────────
  const ro = new ResizeObserver(() => { drawChart(); drawImpact(impactError); });
  ro.observe(canvasWrap);
  ro.observe(impactCanvas);
  ctx.onCleanup(() => ro.disconnect());

  // ── price polling ──────────────────────────────────────────────────────────
  priceTimer = setInterval(fetchPrices, 20_000);
  ctx.onCleanup(() => clearInterval(priceTimer));

  // ── initial load ───────────────────────────────────────────────────────────
  renderTokenBar();
  renderChartTitle();
  chartMsg.textContent = 'Loading prices…';
  await fetchPrices();
  renderChartTitle();
  await Promise.all([loadChart(), loadImpact()]);
}
