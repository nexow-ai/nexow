
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  /* ── constants ─────────────────────────────────────────────── */
  const LITE = 'https://lite-api.jup.ag';
  const QUOTE = 'https://quote-api.jup.ag/v6/quote';
  const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const SOL_MINT  = 'So11111111111111111111111111111111111111112';
  const DATAPI = 'https://datapi.jup.ag';

  const INTERVAL_MAP = {
    '1h':'1_HOUR','4h':'4_HOUR','1D':'1_DAY','1W':'1_WEEK'
  };

  const DEFAULT_TOKENS = [
    { mint: SOL_MINT,                                          symbol:'SOL',  decimals:9  },
    { mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',   symbol:'JUP',  decimals:6  },
    { mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',   symbol:'BONK', decimals:5  },
    { mint: USDC_MINT,                                         symbol:'USDC', decimals:6  },
    { mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',   symbol:'USDT', decimals:6  },
  ];

  /* ── sizes for impact curve ──────────────────────────────────── */
  const SIZES = [100,250,500,1000,2500,5000,10000,25000,50000,100000,250000,500000];

  /* ── persisted state ─────────────────────────────────────────── */
  const saved = ctx.state;
  let tokens    = saved.tokens    ? [...DEFAULT_TOKENS, ...saved.tokens.filter(
    t => !DEFAULT_TOKENS.find(d => d.mint === t.mint))] : [...DEFAULT_TOKENS];
  let selected  = saved.selected  || SOL_MINT;
  let interval  = saved.interval  || '1h';
  let side      = saved.side === 'buy' ? 'buy' : 'sell';
  let panelTab  = saved.panelTab === 'heat' ? 'heat' : 'curve';
  let sortBy    = ['manual', 'change', 'price'].includes(saved.sortBy) ? saved.sortBy : 'manual';
  let sizeIdx   = Number.isInteger(saved.sizeIdx) && saved.sizeIdx >= 0 && saved.sizeIdx < SIZES.length ? saved.sizeIdx : 4;
  let lastPriceAt = 0, priceFailed = '';
  const hist = {};          // mint -> last prices seen this session (sparklines)
  const HEAT_SIZES = [1000, 10000, 100000, 500000];

  /* ── root layout ─────────────────────────────────────────────── */
  ctx.mount.style.cssText = `background:${colors.background};color:${colors.text};font-family:system-ui,sans-serif;display:flex;flex-direction:column;height:100%;overflow:hidden;box-sizing:border-box;padding:10px;gap:10px;`;

  // ── header row ──
  const header = document.createElement('div');
  header.style.cssText = 'display:flex;align-items:center;gap:8px;flex-shrink:0;flex-wrap:wrap;';

  const title = document.createElement('span');
  title.textContent = '⚡ Jupiter Token Desk';
  title.style.cssText = `font-weight:700;font-size:15px;color:${colors.accent};margin-right:4px;`;

  // add-token input
  const addInput = document.createElement('input');
  addInput.placeholder = 'Paste mint address…';
  addInput.style.cssText = `flex:1;min-width:160px;max-width:340px;background:${dark?'#1a1a2e':'#f0f0f5'};border:1px solid ${colors.grid};border-radius:6px;padding:5px 9px;font-size:12px;color:${colors.text};outline:none;`;

  const addBtn = document.createElement('button');
  addBtn.textContent = 'Add';
  addBtn.style.cssText = `background:${colors.accent};color:#fff;border:none;border-radius:6px;padding:5px 12px;font-size:12px;cursor:pointer;`;

  const addStatus = document.createElement('span');
  addStatus.style.cssText = 'font-size:11px;max-width:260px;';

  const sortSel = document.createElement('select');
  sortSel.title = 'Sort cards';
  sortSel.style.cssText = `background:${dark?'#1a1a2e':'#f0f0f5'};border:1px solid ${colors.grid};border-radius:6px;padding:4px 6px;font-size:11px;color:${colors.text};`;
  [['manual', 'Sort: added'], ['change', 'Sort: 24h %'], ['price', 'Sort: price']].forEach(([v, l]) => {
    const o = document.createElement('option'); o.value = v; o.textContent = l; if (v === sortBy) o.selected = true; sortSel.appendChild(o);
  });
  const ageEl = document.createElement('span');
  ageEl.style.cssText = 'font-size:11px;margin-left:auto;white-space:nowrap;';
  header.append(title, addInput, addBtn, addStatus, sortSel, ageEl);

  // ── price cards row ──
  const cardsRow = document.createElement('div');
  cardsRow.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;flex-shrink:0;';

  // ── main area (chart + impact) ──
  const mainArea = document.createElement('div');
  mainArea.style.cssText = 'display:flex;gap:10px;flex:1;min-height:0;';

  // chart panel
  const chartPanel = document.createElement('div');
  chartPanel.style.cssText = `flex:1;min-width:0;background:${dark?'#0d1117':'#f8f9fc'};border:1px solid ${colors.grid};border-radius:10px;display:flex;flex-direction:column;overflow:hidden;`;

  const chartHeader = document.createElement('div');
  chartHeader.style.cssText = 'display:flex;align-items:center;padding:8px 12px;gap:8px;flex-shrink:0;border-bottom:1px solid '+colors.grid+';';

  const chartTitle = document.createElement('span');
  chartTitle.style.cssText = 'font-weight:600;font-size:13px;flex:1;';

  const intervalBtns = document.createElement('div');
  intervalBtns.style.cssText = 'display:flex;gap:4px;';
  ['1h','4h','1D','1W'].forEach(iv => {
    const b = document.createElement('button');
    b.textContent = iv;
    b.dataset.iv = iv;
    b.style.cssText = `border:1px solid ${colors.grid};border-radius:4px;padding:3px 8px;font-size:11px;cursor:pointer;background:${iv===interval?colors.accent:'transparent'};color:${iv===interval?'#fff':colors.text};`;
    b.onclick = () => {
      interval = iv;
      ctx.setState({ interval });
      document.querySelectorAll('[data-iv]').forEach(x => {
        x.style.background = x.dataset.iv===iv ? colors.accent : 'transparent';
        x.style.color      = x.dataset.iv===iv ? '#fff' : colors.text;
      });
      loadChart();
    };
    intervalBtns.appendChild(b);
  });

  chartHeader.append(chartTitle, intervalBtns);

  const chartCanvas = document.createElement('canvas');
  chartCanvas.style.cssText = 'flex:1;width:100%;display:block;';
  chartPanel.append(chartHeader, chartCanvas);

  // impact panel
  const impactPanel = document.createElement('div');
  impactPanel.style.cssText = `width:300px;flex-shrink:0;background:${dark?'#0d1117':'#f8f9fc'};border:1px solid ${colors.grid};border-radius:10px;display:flex;flex-direction:column;overflow:hidden;`;

  const impactHeader = document.createElement('div');
  impactHeader.style.cssText = `padding:8px 12px;font-weight:600;font-size:12px;border-bottom:1px solid ${colors.grid};flex-shrink:0;`;
  impactHeader.textContent = 'Liquidity Impact vs USDC';

  const impactCanvas = document.createElement('canvas');
  impactCanvas.style.cssText = 'flex:1;width:100%;display:block;';

  const impactStatus = document.createElement('div');
  impactStatus.style.cssText = `font-size:11px;padding:6px 12px;color:${dark?'#888':'#666'};flex-shrink:0;min-height:32px;`;

  const panelBar = document.createElement('div');
  panelBar.style.cssText = `display:flex;gap:4px;padding:5px 8px;flex-shrink:0;align-items:center;border-bottom:1px solid ${colors.grid};`;
  const mkBtn = (label, on) => {
    const b = document.createElement('button'); b.textContent = label;
    b.style.cssText = `border:1px solid ${colors.grid};border-radius:4px;padding:2px 8px;font-size:11px;cursor:pointer;`;
    b.onclick = on; return b;
  };
  const sellBtn = mkBtn('Sell', () => setSide('sell'));
  const buyBtn  = mkBtn('Buy', () => setSide('buy'));
  const curveBtn = mkBtn('Curve', () => setPanelTab('curve'));
  const heatBtn  = mkBtn('Heatmap', () => setPanelTab('heat'));
  const sp = document.createElement('span'); sp.style.flex = '1';
  panelBar.append(sellBtn, buyBtn, sp, curveBtn, heatBtn);

  const heatDiv = document.createElement('div');
  heatDiv.style.cssText = 'flex:1;min-height:0;overflow:auto;padding:6px 8px;display:none;';

  const quoteBox = document.createElement('div');
  quoteBox.style.cssText = `flex-shrink:0;padding:6px 10px;border-top:1px solid ${colors.grid};font-size:11px;`;
  const sizeLabel = document.createElement('div');
  sizeLabel.style.cssText = 'display:flex;justify-content:space-between;margin-bottom:2px;';
  const sizeSlider = document.createElement('input');
  sizeSlider.type = 'range'; sizeSlider.min = 0; sizeSlider.max = SIZES.length - 1; sizeSlider.step = 1; sizeSlider.value = sizeIdx;
  sizeSlider.style.cssText = 'width:100%;margin:0;';
  const quoteOut = document.createElement('div');
  quoteOut.style.cssText = 'min-height:44px;line-height:1.45;';
  quoteBox.append(sizeLabel, sizeSlider, quoteOut);

  impactPanel.append(impactHeader, panelBar, impactCanvas, heatDiv, quoteBox, impactStatus);

  mainArea.append(chartPanel, impactPanel);
  ctx.mount.append(header, cardsRow, mainArea);

  /* ── helpers ─────────────────────────────────────────────────── */
  const fmt = (n, dec=2) => n == null ? '—' : (n !== 0 && Math.abs(n) < 0.0001) ? n.toExponential(3) : n.toLocaleString(undefined,{minimumFractionDigits:dec,maximumFractionDigits:dec});
  const fmtSize = n => n>=1000 ? `$${n/1000}k` : `$${n}`;

  /* ── price cards ─────────────────────────────────────────────── */
  let priceData = {};

  function buildCards() {
    cardsRow.innerHTML = '';
    sortedTokens().forEach(tok => {
      const card = document.createElement('div');
      const isSelected = tok.mint === selected;
      card.dataset.mint = tok.mint;
      card.style.cssText = `cursor:pointer;padding:8px 12px;border-radius:8px;border:2px solid ${isSelected?colors.accent:colors.grid};background:${dark?'#161b22':'#fff'};min-width:110px;transition:border-color .15s;`;
      card.onclick = () => selectToken(tok.mint);

      const row1 = document.createElement('div');
      row1.style.cssText = 'display:flex;align-items:center;gap:6px;margin-bottom:4px;';

      const iconEl = document.createElement('img');
      iconEl.style.cssText = 'width:20px;height:20px;border-radius:50%;';
      if (tok.icon) iconEl.src = ctx.image(tok.icon); else iconEl.style.display='none';

      const sym = document.createElement('span');
      sym.style.cssText = 'font-weight:700;font-size:13px;';
      sym.textContent = tok.symbol;

      row1.append(iconEl, sym);
      if (tok.custom) {
        const x = document.createElement('span');
        x.textContent = '✕'; x.title = 'Remove token';
        x.style.cssText = 'margin-left:auto;cursor:pointer;font-size:10px;opacity:.6;';
        x.onclick = (e) => { e.stopPropagation(); removeToken(tok.mint); };
        row1.appendChild(x);
      }

      const price = document.createElement('div');
      price.style.cssText = 'font-size:13px;font-weight:600;';
      price.dataset.field = 'price';

      const chg = document.createElement('div');
      chg.style.cssText = 'font-size:11px;';
      chg.dataset.field = 'change';

      card.append(row1, price, chg);
      cardsRow.appendChild(card);

      updateCard(tok.mint);
    });
  }

  function sortedTokens() {
    const arr = [...tokens];
    if (sortBy === 'change') arr.sort((a, b) => (priceData[b.mint]?.priceChange24h ?? -1e9) - (priceData[a.mint]?.priceChange24h ?? -1e9));
    if (sortBy === 'price') arr.sort((a, b) => (priceData[b.mint]?.usdPrice ?? -1) - (priceData[a.mint]?.usdPrice ?? -1));
    return arr;
  }
  function spark(vals, up) {
    if (vals.length < 2) return '';
    const mn = Math.min(...vals), mx = Math.max(...vals), r = mx - mn || 1;
    const pts = vals.map((v, i) => (i / (vals.length - 1) * 100).toFixed(1) + ',' + (14 - (v - mn) / r * 13).toFixed(1)).join(' ');
    return `<svg viewBox="0 0 100 15" preserveAspectRatio="none" style="width:100%;height:14px;display:block"><polyline fill="none" stroke="${up ? colors.up : colors.down}" stroke-width="1.5" points="${pts}"/></svg>`;
  }
  function removeToken(mint) {
    tokens = tokens.filter(t => t.mint !== mint);
    ctx.setState({ tokens: tokens.filter(t => t.custom) });
    if (selected === mint) { selectToken(SOL_MINT); }
    buildCards();
  }
  function updateCard(mint) {
    const card = cardsRow.querySelector(`[data-mint="${mint}"]`);
    if (!card) return;
    const d = priceData[mint];
    const priceEl = card.querySelector('[data-field="price"]');
    const chgEl   = card.querySelector('[data-field="change"]');
    if (d) {
      priceEl.textContent = '$'+fmt(d.usdPrice, d.usdPrice<0.001?6:d.usdPrice<1?4:2);
      const c = d.priceChange24h ?? 0;
      chgEl.textContent = (c>=0?'+':'')+fmt(c,2)+'%';
      chgEl.style.color = c>=0 ? colors.up : colors.down;
      let spEl = card.querySelector('[data-field="spark"]');
      if (!spEl) { spEl = document.createElement('div'); spEl.dataset.field = 'spark'; spEl.style.marginTop = '3px'; card.appendChild(spEl); }
      const h = hist[mint] || [];
      spEl.innerHTML = spark(h, h.length < 2 || h[h.length - 1] >= h[0]);
      spEl.title = 'Price this session';
    } else {
      priceEl.textContent = '—';
      chgEl.textContent = '';
    }
  }

  /* ── select token ─────────────────────────────────────────────── */
  function selectToken(mint) {
    selected = mint;
    ctx.setState({ selected });
    document.querySelectorAll('[data-mint]').forEach(c => {
      c.style.borderColor = c.dataset.mint===mint ? colors.accent : colors.grid;
    });
    const tok = tokens.find(t=>t.mint===mint);
    ctx.emit('symbol', tok?.symbol || mint);
    loadChart();
    loadImpact();
    loadQuote();
    if (panelTab === 'heat') loadHeat();
  }

  /* ── fetch prices ─────────────────────────────────────────────── */
  async function fetchPrices() {
    const mints = tokens.map(t=>t.mint).join(',');
    try {
      const r = await ctx.data.http({ url:`${LITE}/price/v3?ids=${mints}`, cacheSeconds:20 });
      if (r.status!==200 || !r.data || typeof r.data !== 'object') throw new Error(r.status===429 ? 'rate-limited' : 'HTTP '+r.status);
      const d = r.data;
      let got = 0;
      tokens.forEach(t => {
        if (d[t.mint] && d[t.mint].usdPrice != null) {
          priceData[t.mint] = d[t.mint]; got++;
          const h = (hist[t.mint] = hist[t.mint] || []);
          h.push(d[t.mint].usdPrice); if (h.length > 40) h.shift();
        }
      });
      if (!got) throw new Error('no prices returned');
      lastPriceAt = Date.now(); priceFailed = '';
    } catch (e) {
      priceFailed = e.message || 'failed';   // keep the last good prices on screen
    }
    tokens.forEach(t => updateCard(t.mint));
    updateAge();
  }
  function updateAge() {
    if (!lastPriceAt) { ageEl.textContent = priceFailed ? '⚠ Prices unavailable: ' + priceFailed : 'Loading prices…'; ageEl.style.color = colors.down; return; }
    const s = Math.round((Date.now() - lastPriceAt) / 1000);
    ageEl.textContent = (priceFailed ? '⚠ ' + priceFailed + ' — ' : '') + 'prices ' + (s < 5 ? 'live' : s + 's ago');
    ageEl.style.color = priceFailed || s > 60 ? '#f59e0b' : (dark ? '#888' : '#666');
  }

  /* ── chart ────────────────────────────────────────────────────── */
  let chartData = [];
  let chartError = '';
  let chartLoading = true;

  async function loadChart() {
    chartLoading = true; chartError = ''; chartData = []; chartGeo = null; hoverIdx = null;
    drawChart();
    const tok = tokens.find(t=>t.mint===selected);
    chartTitle.textContent = (tok?.symbol||'Token')+' / USD — '+interval;

    const ivToken = INTERVAL_MAP[interval]||'1_HOUR';
    const limit = interval==='1W' ? 52 : interval==='1D' ? 90 : 120;
    const url = `${DATAPI}/v2/charts/${selected}?interval=${ivToken}&to=${Date.now()}&candles=${limit}&type=price`;
    const r = await ctx.data.http({ url, cacheSeconds:60 });
    chartLoading = false;
    if (r.status===429) { chartError='⚠ Rate-limited by Jupiter — try again shortly'; drawChart(); return; }
    if (r.status===400) { chartError='⚠ No chart data for this token / interval'; drawChart(); return; }
    if (r.status!==200) { chartError=`⚠ Chart fetch failed (HTTP ${r.status})`; drawChart(); return; }
    const candles = r.data?.candles;
    if (!candles?.length) { chartError='⚠ No candles returned'; drawChart(); return; }
    chartData = candles;
    drawChart();
  }

  let chartGeo = null, hoverIdx = null;
  function drawChart() { drawChartBase(); drawHover(); }
  function drawHover() {
    if (hoverIdx == null || !chartGeo || !chartData[hoverIdx]) return;
    const g = chartCanvas.getContext('2d'), { pad, W, H, xOf, yOf } = chartGeo, c = chartData[hoverIdx];
    const x = xOf(hoverIdx);
    g.strokeStyle = colors.text; g.globalAlpha = 0.4; g.lineWidth = 1;
    g.beginPath(); g.moveTo(x, pad.t); g.lineTo(x, H - pad.b); g.stroke(); g.globalAlpha = 1;
    g.fillStyle = colors.accent; g.beginPath(); g.arc(x, yOf(c.close), 3.5, 0, Math.PI * 2); g.fill();
    const d = new Date(c.time * 1000);
    const label = '$' + fmt(c.close, c.close < 0.001 ? 6 : c.close < 1 ? 4 : 2) + '  ' + d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    g.font = '11px system-ui'; g.textAlign = x > W / 2 ? 'right' : 'left';
    g.fillStyle = dark ? 'rgba(0,0,0,.7)' : 'rgba(255,255,255,.85)';
    const tw = g.measureText(label).width + 8, tx = x > W / 2 ? x - 6 - tw : x + 6;
    g.fillRect(tx, pad.t, tw, 18);
    g.fillStyle = colors.text; g.fillText(label, x > W / 2 ? x - 10 : x + 10, pad.t + 13);
  }
  chartCanvas.addEventListener('mousemove', e => {
    if (!chartGeo || !chartData.length) return;
    const rect = chartCanvas.getBoundingClientRect();
    const f = (e.clientX - rect.left - chartGeo.pad.l) / chartGeo.cw;
    const i = Math.max(0, Math.min(chartData.length - 1, Math.round(f * (chartData.length - 1))));
    if (i !== hoverIdx) { hoverIdx = i; drawChart(); }
  });
  chartCanvas.addEventListener('mouseleave', () => { hoverIdx = null; drawChart(); });
  function drawChartBase() {
    const canvas = chartCanvas;
    const dpr = window.devicePixelRatio||1;
    const W = canvas.clientWidth||300, H = canvas.clientHeight||200;
    canvas.width = W*dpr; canvas.height = H*dpr;
    const g = canvas.getContext('2d'); g.scale(dpr,dpr);

    g.clearRect(0,0,W,H);
    g.fillStyle = dark?'#0d1117':'#f8f9fc';
    g.fillRect(0,0,W,H);

    if (chartLoading) {
      g.fillStyle = colors.text; g.font='13px system-ui'; g.textAlign='center';
      g.fillText('Loading chart…', W/2, H/2); return;
    }
    if (chartError) {
      g.fillStyle = colors.down; g.font='12px system-ui'; g.textAlign='center';
      g.fillText(chartError, W/2, H/2); return;
    }
    if (!chartData.length) {
      g.fillStyle = colors.text; g.font='12px system-ui'; g.textAlign='center';
      g.fillText('No data', W/2, H/2); return;
    }

    const pad = { t:12, r:64, b:32, l:12 };
    const cw = W-pad.l-pad.r, ch = H-pad.t-pad.b;
    const n = chartData.length;
    const closes = chartData.map(c=>c.close);
    const highs  = chartData.map(c=>c.high);
    const lows   = chartData.map(c=>c.low);
    const yMin = Math.min(...lows), yMax = Math.max(...highs);
    const yRange = yMax-yMin||1;

    const xOf = i => pad.l + (i/(n-1))*cw;
    const yOf = v => pad.t + ch*(1-(v-yMin)/yRange);
    chartGeo = { pad, cw, W, H, xOf, yOf };

    // grid lines
    const yTicks = 5;
    g.strokeStyle = colors.grid; g.lineWidth=0.5;
    for (let i=0;i<=yTicks;i++) {
      const v = yMin + (yRange*i/yTicks);
      const y = yOf(v);
      g.beginPath(); g.moveTo(pad.l,y); g.lineTo(W-pad.r,y); g.stroke();
      const dec = v<0.001?6:v<1?4:v<100?2:0;
      g.fillStyle=dark?'#666':'#999'; g.font='9px system-ui'; g.textAlign='left';
      g.fillText('$'+fmt(v,dec), W-pad.r+4, y+3);
    }

    // candle line (line chart for space)
    g.beginPath(); g.strokeStyle=colors.accent; g.lineWidth=1.5;
    chartData.forEach((c,i)=>{ i===0?g.moveTo(xOf(i),yOf(c.close)):g.lineTo(xOf(i),yOf(c.close)); });
    g.stroke();

    // fill under
    g.beginPath();
    chartData.forEach((c,i)=>{ i===0?g.moveTo(xOf(i),yOf(c.close)):g.lineTo(xOf(i),yOf(c.close)); });
    g.lineTo(xOf(n-1),pad.t+ch); g.lineTo(xOf(0),pad.t+ch); g.closePath();
    g.fillStyle = dark?'rgba(99,102,241,0.12)':'rgba(99,102,241,0.08)'; g.fill();

    // last-close dashed line
    const lastClose = closes[n-1];
    const ly = yOf(lastClose);
    g.setLineDash([4,4]); g.strokeStyle=colors.accent; g.lineWidth=1;
    g.beginPath(); g.moveTo(pad.l,ly); g.lineTo(W-pad.r,ly); g.stroke();
    g.setLineDash([]);

    // x-axis labels (skip some to avoid collision)
    const maxLabels = Math.floor(cw/55);
    const step = Math.max(1,Math.floor(n/maxLabels));
    g.fillStyle=dark?'#666':'#999'; g.font='9px system-ui'; g.textAlign='center';
    for (let i=0;i<n;i+=step) {
      const d = new Date(chartData[i].time*1000);
      const label = interval==='1W'||interval==='1D' ? d.toLocaleDateString(undefined,{month:'short',day:'numeric'})
                                                      : d.toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'});
      g.fillText(label, xOf(i), H-pad.b+12);
    }
  }

  /* ── impact curve ────────────────────────────────────────────── */
  let impactPoints = [];   // [{size, impact}]
  let impactError  = '';
  let impactLoading = true;
  let impactPartial = false;

  // One quote, either direction. Tries the current lite endpoint first, then the v6 one.
  async function quoteFor(mint, sizeUsd) {
    const tok = tokens.find(t=>t.mint===mint);
    const dec = tok?.decimals ?? 9;
    const px = priceData[mint]?.usdPrice || 1;
    const buy = side === 'buy';
    const amount = buy ? Math.round(sizeUsd * 1e6) : Math.round((sizeUsd / px) * Math.pow(10, dec));
    if (amount < 1) throw new Error('amount too small');
    const q0 = `inputMint=${buy ? USDC_MINT : mint}&outputMint=${buy ? mint : USDC_MINT}&amount=${amount}&slippageBps=5000`;
    let r = await ctx.data.http({ url:`${LITE}/swap/v1/quote?${q0}`, cacheSeconds:15 });
    if (r.status !== 200 && r.status !== 429) r = await ctx.data.http({ url:`${QUOTE}?${q0}`, cacheSeconds:15 });
    if (r.status===429) throw Object.assign(new Error('rate-limited'), {code:'RATE_LIMITED'});
    if (r.status===400) throw Object.assign(new Error('bad request'), {code:'BAD_REQUEST'});
    if (r.status!==200) throw new Error(`HTTP ${r.status}`);
    const q = r.data;
    if (!q || q.error) {
      const msg = String(q?.error || 'no route');
      throw Object.assign(new Error(msg), msg.toLowerCase().includes('route') ? {code:'NO_ROUTE'} : {});
    }
    const out = parseInt(q.outAmount);
    let impact;
    if (q.priceImpactPct != null && q.priceImpactPct !== '') impact = Math.abs(parseFloat(q.priceImpactPct)) * 100;
    else if (buy) impact = Math.max(0, (1 - (out / Math.pow(10, dec) * px) / sizeUsd) * 100);
    else impact = Math.max(0, (1 - (out / 1e6) / sizeUsd) * 100);
    const outAmt = out / Math.pow(10, buy ? dec : 6);
    const inAmt = amount / Math.pow(10, buy ? 6 : dec);
    const routes = (q.routePlan || []).map(p => ({ label: p.swapInfo?.label || 'AMM', pct: p.percent ?? 100 }));
    return { impact: isFinite(impact) ? impact : 0, outAmt, inAmt, routes };
  }

  /* ── panel tabs, size slider, heatmap ── */
  function paintPanelBar() {
    [[sellBtn, side==='sell'], [buyBtn, side==='buy'], [curveBtn, panelTab==='curve'], [heatBtn, panelTab==='heat']].forEach(([b, on]) => {
      b.style.background = on ? colors.accent : 'transparent'; b.style.color = on ? '#fff' : colors.text;
    });
    impactCanvas.style.display = panelTab === 'curve' ? 'block' : 'none';
    heatDiv.style.display = panelTab === 'heat' ? 'block' : 'none';
    const tok = tokens.find(t=>t.mint===selected);
    impactHeader.textContent = panelTab === 'heat' ? 'Price impact: all tokens × size' : (side === 'buy' ? `Liquidity Impact: USDC → ${tok?.symbol||'Token'}` : `Liquidity Impact: ${tok?.symbol||'Token'} → USDC`);
  }
  function setSide(v) { side = v; ctx.setState({ side }); paintPanelBar(); loadImpact(); loadQuote(); if (panelTab==='heat') loadHeat(); }
  function setPanelTab(v) { panelTab = v; ctx.setState({ panelTab }); paintPanelBar(); if (v==='heat') loadHeat(); else drawImpact(); }

  let quoteSeq = 0, quoteTimer = null;
  function paintSizeLabel() {
    sizeLabel.innerHTML = `<span>Trade size</span><b>${fmtSize(SIZES[sizeIdx])}</b>`;
  }
  function loadQuote() {
    paintSizeLabel();
    const my = ++quoteSeq;
    const tok = tokens.find(t=>t.mint===selected);
    if (selected === USDC_MINT) { quoteOut.textContent = 'Pick a non-USDC token to quote against USDC.'; return; }
    quoteOut.textContent = 'Quoting…'; quoteOut.style.color = colors.text;
    quoteFor(selected, SIZES[sizeIdx]).then(q => {
      if (my !== quoteSeq) return;
      const buy = side === 'buy', sym = tok?.symbol || 'token';
      const eff = buy ? q.inAmt / q.outAmt : q.outAmt / q.inAmt;
      const ic = q.impact < 0.3 ? colors.up : q.impact < 1 ? '#f59e0b' : colors.down;
      const stack = q.routes.length ? q.routes.map((r, i) => `<rect x="${q.routes.slice(0,i).reduce((a,b)=>a+b.pct,0)}" width="${r.pct}" height="8" fill="${colors.accent}" fill-opacity="${0.35 + 0.65 / (i + 1)}"><title>${r.label} ${r.pct}%</title></rect>`).join('') : '';
      quoteOut.innerHTML = `${buy ? 'Pay' : 'Sell'} <b>${fmt(q.inAmt, q.inAmt<1?4:2)}</b> ${buy?'USDC':sym} → <b>${fmt(q.outAmt, q.outAmt<1?4:2)}</b> ${buy?sym:'USDC'}<br>
        Effective ${fmt(eff, eff<1?5:2)} · impact <b style="color:${ic}">${fmt(q.impact,3)}%</b><br>
        ${stack ? `<svg viewBox="0 0 100 8" preserveAspectRatio="none" style="width:100%;height:8px;margin-top:3px;display:block">${stack}</svg><span style="opacity:.7">${q.routes.map(r=>r.label+' '+r.pct+'%').join(' · ')}</span>` : '<span style="opacity:.7">single route</span>'}`;
    }).catch(e => {
      if (my !== quoteSeq) return;
      quoteOut.textContent = e.code === 'NO_ROUTE' ? '⚠ No route at this size.' : e.code === 'RATE_LIMITED' ? '⚠ Jupiter rate-limited — move the slider again shortly.' : '⚠ Quote failed: ' + e.message;
      quoteOut.style.color = colors.down;
    });
  }
  sizeSlider.addEventListener('input', () => {
    sizeIdx = +sizeSlider.value; paintSizeLabel();
    ctx.setState({ sizeIdx });
    ctx.emit('size', SIZES[sizeIdx]);
    clearTimeout(quoteTimer); quoteTimer = setTimeout(loadQuote, 300);
  });
  ctx.onCleanup(() => clearTimeout(quoteTimer));

  let heatSeq = 0;
  async function loadHeat() {
    const my = ++heatSeq;
    const list = tokens.filter(t => t.mint !== USDC_MINT && t.mint !== 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB');
    heatDiv.innerHTML = `<div style="font-size:11px;opacity:.7">Quoting ${list.length * HEAT_SIZES.length} routes…</div>`;
    const grid = {};
    let ok = 0, bad = 0;
    const jobs = [];
    list.forEach(t => HEAT_SIZES.forEach(sz => jobs.push([t, sz])));
    let next = 0;
    async function worker() {   // 4 at a time so Jupiter is not hammered
      while (next < jobs.length) {
        const [t, sz] = jobs[next++];
        try { const q = await quoteFor(t.mint, sz); grid[t.mint + '|' + sz] = q.impact; ok++; }
        catch (e) { grid[t.mint + '|' + sz] = e.code === 'NO_ROUTE' ? 'none' : 'err'; bad++; }
        if (my !== heatSeq) return;
      }
    }
    await Promise.all([worker(), worker(), worker(), worker()]);
    if (my !== heatSeq || panelTab !== 'heat') return;
    if (!ok) { heatDiv.innerHTML = `<div style="color:${colors.down};font-size:12px">⚠ No quotes came back — Jupiter may be rate-limiting. Switch tabs and back to retry.</div>`; return; }
    const lw = 56, cw = 54, rh = 26;
    const col = v => v === 'none' || v === 'err' ? colors.grid : v < 0.3 ? colors.up : v < 1 ? '#f59e0b' : colors.down;
    let svg = HEAT_SIZES.map((sz, j) => `<text x="${lw + j * cw + cw / 2}" y="12" font-size="10" text-anchor="middle" fill="${colors.text}">${fmtSize(sz)}</text>`).join('');
    list.forEach((t, i) => {
      svg += `<text x="0" y="${24 + i * rh + 15}" font-size="11" font-weight="${t.mint===selected?700:400}" fill="${t.mint===selected?colors.accent:colors.text}">${esc(t.symbol)}</text>`;
      HEAT_SIZES.forEach((sz, j) => {
        const v = grid[t.mint + '|' + sz];
        const txt = typeof v === 'number' ? fmt(v, v < 10 ? 2 : 0) + '%' : v === 'none' ? 'no route' : '—';
        svg += `<g data-m="${t.mint}" style="cursor:pointer"><rect x="${lw + j * cw}" y="${24 + i * rh}" width="${cw - 3}" height="${rh - 3}" rx="3" fill="${col(v)}" fill-opacity="${typeof v === 'number' ? 0.8 : 0.3}"/><text x="${lw + j * cw + (cw - 3) / 2}" y="${24 + i * rh + 15}" font-size="10" text-anchor="middle" fill="${typeof v === 'number' ? '#fff' : colors.text}">${txt}</text></g>`;
      });
    });
    heatDiv.innerHTML = `<svg viewBox="0 0 ${lw + HEAT_SIZES.length * cw} ${24 + list.length * rh}" style="width:100%;display:block">${svg}</svg><div style="font-size:10px;opacity:.7;margin-top:4px">${side==='buy'?'Buying with USDC':'Selling to USDC'} · green &lt;0.3% · amber &lt;1% · red ≥1%${bad ? ' · ' + bad + ' failed' : ''}</div>`;
    heatDiv.querySelectorAll('[data-m]').forEach(g => g.addEventListener('click', () => selectToken(g.dataset.m)));
  }
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

  async function loadImpact() {
    const tok = tokens.find(t=>t.mint===selected);
    impactLoading = true; impactError = ''; impactPartial = false; impactPoints = [];
    paintPanelBar();
    impactStatus.textContent = 'Fetching quotes…';
    drawImpact();

    // USDC has 6 decimals; input token decimals known per tok.decimals
    const inDec = tok?.decimals ?? 9;
    const inPrice = priceData[selected]?.usdPrice || 1;

    const results = await Promise.allSettled(SIZES.map(sizeUsd => quoteFor(selected, sizeUsd).then(q => ({ size: sizeUsd, impact: q.impact }))));

    let rateLimited = false, noRoute = false, badReq = false;
    let goodCount = 0, failCount = 0;

    results.forEach((r, i) => {
      if (r.status==='fulfilled') {
        impactPoints.push(r.value);
        goodCount++;
      } else {
        failCount++;
        const code = r.reason?.code;
        if (code==='RATE_LIMITED') rateLimited = true;
        else if (code==='NO_ROUTE') noRoute = true;
        else if (code==='BAD_REQUEST') badReq = true;
      }
    });

    impactLoading = false;
    impactStatus.textContent = '';

    if (goodCount===0) {
      if (rateLimited)  impactError = '⚠ Jupiter rate-limited all requests — wait a moment';
      else if (noRoute) impactError = `⚠ No swap routes found for ${tok?.symbol||'token'} ↔ USDC — very low liquidity`;
      else              impactError = '⚠ All quote requests failed';
    } else {
      impactPartial = failCount > 0;
      impactPoints.sort((a,b)=>a.size-b.size);
      const tok2 = tok;
      if (impactPartial) {
        let why = rateLimited?'rate-limited':noRoute?'no route at larger sizes':'failed';
        impactStatus.textContent = `⚠ ${failCount} sizes ${why} — showing ${goodCount} points`;
        impactStatus.style.color = colors.down;
      } else {
        impactStatus.textContent = '';
      }
    }
    drawImpact();
  }

  function drawImpact() {
    const canvas = impactCanvas;
    const dpr = window.devicePixelRatio||1;
    const W = canvas.clientWidth||280, H = canvas.clientHeight||160;
    canvas.width = W*dpr; canvas.height = H*dpr;
    const g = canvas.getContext('2d'); g.scale(dpr,dpr);

    g.clearRect(0,0,W,H);
    g.fillStyle = dark?'#0d1117':'#f8f9fc';
    g.fillRect(0,0,W,H);

    if (impactLoading) {
      g.fillStyle=colors.text; g.font='12px system-ui'; g.textAlign='center';
      g.fillText('Loading…',W/2,H/2); return;
    }
    if (impactError) {
      // wrap text
      g.fillStyle=colors.down; g.font='11px system-ui'; g.textAlign='center';
      const words = impactError.split(' '); let line='', lines=[], maxW=W-20;
      words.forEach(w => {
        const test = line?line+' '+w:w;
        if (g.measureText(test).width > maxW && line) { lines.push(line); line=w; } else line=test;
      });
      lines.push(line);
      const startY = H/2 - (lines.length-1)*8;
      lines.forEach((l,i)=>g.fillText(l,W/2,startY+i*16));
      return;
    }
    if (!impactPoints.length) {
      g.fillStyle=colors.text; g.font='12px system-ui'; g.textAlign='center';
      g.fillText('No data',W/2,H/2); return;
    }

    const pad = { t:12, r:10, b:42, l:44 };
    const cw = W-pad.l-pad.r, ch = H-pad.t-pad.b;

    // x: log scale of size
    const sMin = Math.log10(impactPoints[0].size);
    const sMax = Math.log10(impactPoints[impactPoints.length-1].size);
    const sRange = sMax-sMin||1;
    const xOf = s => pad.l + ((Math.log10(s)-sMin)/sRange)*cw;

    // y: 0..maxImpact
    const rawMax = Math.max(...impactPoints.map(p=>p.impact));
    const yMax = Math.max(rawMax*1.2, 2);
    const yOf = v => pad.t + ch*(1-v/yMax);

    // grid
    const yTicks = 4;
    g.strokeStyle=colors.grid; g.lineWidth=0.5;
    for (let i=0;i<=yTicks;i++) {
      const v = yMax*i/yTicks;
      const y = yOf(v);
      g.beginPath(); g.moveTo(pad.l,y); g.lineTo(pad.l+cw,y); g.stroke();
      g.fillStyle=dark?'#666':'#999'; g.font='9px system-ui'; g.textAlign='right';
      g.fillText(fmt(v,2)+'%', pad.l-3, y+3);
    }

    // 1% threshold line
    if (yMax > 1) {
      const y1 = yOf(1);
      g.setLineDash([4,3]); g.strokeStyle='#f59e0b'; g.lineWidth=1.2;
      g.beginPath(); g.moveTo(pad.l,y1); g.lineTo(pad.l+cw,y1); g.stroke();
      g.setLineDash([]);
      g.fillStyle='#f59e0b'; g.font='9px system-ui'; g.textAlign='left';
      g.fillText('1%', pad.l+2, y1-3);

      // find crossing point
      let crossSize = null;
      for (let i=1;i<impactPoints.length;i++) {
        const a=impactPoints[i-1], b=impactPoints[i];
        if (a.impact<=1 && b.impact>=1) {
          const t=(1-a.impact)/(b.impact-a.impact);
          crossSize = a.size + t*(b.size-a.size);
          break;
        }
      }
      if (crossSize!=null) {
        const xc = xOf(crossSize);
        g.setLineDash([4,3]); g.strokeStyle='#f59e0b'; g.lineWidth=1;
        g.beginPath(); g.moveTo(xc,y1); g.lineTo(xc,pad.t+ch); g.stroke();
        g.setLineDash([]);
        g.fillStyle='#f59e0b'; g.font='bold 9px system-ui'; g.textAlign='center';
        g.fillText('1%@'+fmtSize(Math.round(crossSize/100)*100), xc, pad.t+ch+12);
      }
    }

    // fill under curve
    g.beginPath();
    impactPoints.forEach((p,i)=>{ i===0?g.moveTo(xOf(p.size),yOf(p.impact)):g.lineTo(xOf(p.size),yOf(p.impact)); });
    g.lineTo(xOf(impactPoints[impactPoints.length-1].size), pad.t+ch);
    g.lineTo(xOf(impactPoints[0].size), pad.t+ch); g.closePath();
    g.fillStyle='rgba(239,68,68,0.15)'; g.fill();

    // curve line
    g.beginPath(); g.strokeStyle=colors.down; g.lineWidth=2;
    impactPoints.forEach((p,i)=>{ i===0?g.moveTo(xOf(p.size),yOf(p.impact)):g.lineTo(xOf(p.size),yOf(p.impact)); });
    g.stroke();

    // dots
    impactPoints.forEach(p=>{
      g.beginPath(); g.arc(xOf(p.size),yOf(p.impact),3,0,Math.PI*2);
      g.fillStyle=colors.down; g.fill();
    });

    // x-axis labels — only a few to avoid collision
    // Pick labels with minimum spacing
    const labelSizes = [100,1000,10000,100000,500000].filter(s=>s>=impactPoints[0].size&&s<=impactPoints[impactPoints.length-1].size);
    g.fillStyle=dark?'#666':'#999'; g.font='9px system-ui'; g.textAlign='center';
    let lastLabelX = -999;
    labelSizes.forEach(s=>{
      const x = xOf(s);
      if (x-lastLabelX >= 30) {
        g.fillText(fmtSize(s), x, pad.t+ch+22);
        lastLabelX = x;
      }
    });
  }

  /* ── add token ───────────────────────────────────────────────── */
  async function addToken() {
    const raw = addInput.value.trim();
    if (!raw) return;
    if (tokens.find(t=>t.mint===raw)) { addStatus.textContent='Already in list'; addStatus.style.color=colors.text; return; }
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(raw)) {
      addStatus.textContent='✗ Invalid mint address format';
      addStatus.style.color=colors.down; return;
    }
    addStatus.textContent='Resolving…'; addStatus.style.color=colors.text;

    // fetch price to verify it exists
    const pr = await ctx.data.http({ url:`${LITE}/price/v3?ids=${raw}` });
    if (pr.status!==200 || !pr.data?.[raw]) {
      addStatus.textContent='✗ Unknown mint — no price data found';
      addStatus.style.color=colors.down; return;
    }

    // fetch metadata
    const mr = await ctx.data.http({ url:`${LITE}/tokens/v2/search?query=${raw}&limit=1` });
    let symbol=raw.slice(0,6)+'…', icon=null, decimals=9;
    if (mr.status===200 && mr.data?.length) {
      const m = mr.data[0];
      symbol   = m.symbol || symbol;
      icon     = m.logoURI || m.icon || null;
      decimals = m.decimals ?? 9;
    }

    const tok = { mint:raw, symbol, decimals, icon, custom:true };
    tokens.push(tok);
    priceData[raw] = pr.data[raw];

    // persist custom tokens
    const customTokens = tokens.filter(t=>t.custom);
    ctx.setState({ tokens: customTokens, selected, interval });
    (hist[raw] = hist[raw] || []).push(pr.data[raw].usdPrice);

    addInput.value='';
    addStatus.textContent=`✓ Added ${symbol}`;
    addStatus.style.color=colors.up;
    setTimeout(()=>{ addStatus.textContent=''; }, 3000);

    buildCards();
    selectToken(raw);
  }

  addBtn.onclick = addToken;
  addInput.addEventListener('keydown', e=>{ if(e.key==='Enter'){ e.preventDefault(); addToken(); } });

  /* ── resize observer ─────────────────────────────────────────── */
  const ro = new ResizeObserver(()=>{
    const narrow = ctx.mount.clientWidth < 640;
    mainArea.style.flexDirection = narrow ? 'column' : 'row';
    mainArea.style.overflowY = narrow ? 'auto' : 'hidden';
    impactPanel.style.width = narrow ? 'auto' : '300px';
    chartPanel.style.minHeight = narrow ? '240px' : '0';
    impactPanel.style.minHeight = narrow ? '380px' : '0';
    drawChart(); drawImpact();
  });
  ro.observe(chartCanvas); ro.observe(impactCanvas);
  ctx.onCleanup(()=>ro.disconnect());

  /* ── polling ─────────────────────────────────────────────────── */
  sortSel.addEventListener('change', () => { sortBy = sortSel.value; ctx.setState({ sortBy }); buildCards(); });
  paintPanelBar(); paintSizeLabel();
  await fetchPrices();
  buildCards();
  loadChart();
  loadImpact();
  loadQuote();
  ctx.emit('symbol', tokens.find(t=>t.mint===selected)?.symbol || selected);

  const poller = setInterval(async () => { await fetchPrices(); if (sortBy !== 'manual') buildCards(); }, 20000);
  const ager = setInterval(updateAge, 1000);
  ctx.onCleanup(()=>{ clearInterval(poller); clearInterval(ager); });
}
