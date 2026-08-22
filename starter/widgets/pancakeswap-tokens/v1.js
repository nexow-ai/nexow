export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Token catalogue ──────────────────────────────────────────────────────
  const TOKENS = [
    { symbol: 'CAKE',  name: 'PancakeSwap',   chain: 'bsc',      address: '0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82', protocol: 'v3' },
    { symbol: 'WBNB',  name: 'Wrapped BNB',   chain: 'bsc',      address: '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c', protocol: 'v3' },
    { symbol: 'USDT',  name: 'Tether USD',    chain: 'bsc',      address: '0x55d398326f99059fF775485246999027B3197955', protocol: 'v3' },
    { symbol: 'USDC',  name: 'USD Coin',      chain: 'bsc',      address: '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', protocol: 'v3' },
    { symbol: 'ETH',   name: 'Ethereum (BSC)' ,chain: 'bsc',     address: '0x2170Ed0880ac9A755fd29B2688956BD959F933F8', protocol: 'v3' },
    { symbol: 'BTCB',  name: 'Bitcoin (BSC)',  chain: 'bsc',      address: '0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c', protocol: 'v3' },
    { symbol: 'XRP',   name: 'XRP Token',     chain: 'bsc',      address: '0x1D2F0da169ceB9fC7B3144628dB156f3F6c60dBe', protocol: 'v3' },
    { symbol: 'ADA',   name: 'Cardano Token', chain: 'bsc',      address: '0x3EE2200Efb3400fAbB9AacF31297cBdD1d435D47', protocol: 'v3' },
  ];

  // ── Styles ────────────────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { background: transparent; }
    #root {
      display: flex; flex-direction: column; height: 100%;
      background: ${colors.background}; color: ${colors.text};
      font-family: system-ui, -apple-system, sans-serif;
      overflow: hidden;
    }
    #header {
      display: flex; align-items: center; justify-content: space-between;
      padding: 10px 14px 6px;
      border-bottom: 1px solid ${dark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.08)'};
      flex-shrink: 0;
    }
    #header h1 { font-size: 14px; font-weight: 700; color: ${colors.accent}; letter-spacing: 0.3px; }
    #header span { font-size: 11px; opacity: 0.5; }
    #list {
      flex: 0 0 auto; overflow-y: auto;
      display: grid; grid-template-columns: 1fr 1fr;
      gap: 1px; background: ${dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.07)'};
    }
    .token-card {
      background: ${colors.background}; padding: 9px 12px;
      cursor: pointer; transition: background 0.15s;
      display: flex; flex-direction: column; gap: 2px;
    }
    .token-card:hover { background: ${dark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.03)'}; }
    .token-card.active { background: ${dark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.05)'}; border-left: 3px solid ${colors.accent}; }
    .token-row1 { display: flex; align-items: baseline; justify-content: space-between; }
    .sym { font-size: 13px; font-weight: 700; }
    .price { font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums; }
    .token-row2 { display: flex; align-items: center; justify-content: space-between; }
    .name { font-size: 10px; opacity: 0.5; }
    .chg { font-size: 11px; font-weight: 600; font-variant-numeric: tabular-nums; padding: 1px 5px; border-radius: 4px; }
    .chg.up   { color: ${colors.up};   background: ${colors.up}22;   }
    .chg.down { color: ${colors.down}; background: ${colors.down}22; }
    .chg.flat { opacity: 0.5; }
    .loading-card { opacity: 0.35; font-size: 11px; padding: 10px 12px; }
    #chart-panel {
      flex: 1; display: flex; flex-direction: column;
      border-top: 1px solid ${dark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.08)'};
      overflow: hidden;
    }
    #chart-header {
      display: flex; align-items: center; justify-content: space-between;
      padding: 6px 12px 4px; flex-shrink: 0;
    }
    #chart-title { font-size: 12px; font-weight: 700; }
    #period-btns { display: flex; gap: 4px; }
    .p-btn {
      font-size: 10px; font-weight: 600; padding: 2px 7px; border-radius: 4px;
      border: 1px solid ${dark ? 'rgba(255,255,255,0.15)' : 'rgba(0,0,0,0.15)'};
      background: transparent; color: ${colors.text}; cursor: pointer; transition: all 0.15s;
    }
    .p-btn.active { background: ${colors.accent}; color: #fff; border-color: ${colors.accent}; }
    #chart-wrap { flex: 1; position: relative; overflow: hidden; }
    canvas { display: block; }
    #chart-msg { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-size: 12px; opacity: 0.5; }
    .pancake-label { font-size: 9px; opacity: 0.35; padding: 2px 12px 4px; text-align: right; }
  `;
  document.head.appendChild(style);

  const root = document.createElement('div');
  root.id = 'root';
  ctx.mount.appendChild(root);

  // Header
  const header = document.createElement('div');
  header.id = 'header';
  header.innerHTML = `<h1>🥞 PancakeSwap Explorer</h1><span>BNB Chain • live</span>`;
  root.appendChild(header);

  // Token list
  const list = document.createElement('div');
  list.id = 'list';
  root.appendChild(list);

  // Chart panel
  const chartPanel = document.createElement('div');
  chartPanel.id = 'chart-panel';
  chartPanel.innerHTML = `
    <div id="chart-header">
      <div id="chart-title">Select a token</div>
      <div id="period-btns">
        ${['1D','1W','1M','1Y'].map(p => `<button class="p-btn${p==='1W'?' active':''}" data-p="${p}">${p}</button>`).join('')}
      </div>
    </div>
    <div id="chart-wrap">
      <canvas id="chart-canvas"></canvas>
      <div id="chart-msg">Select a token above</div>
    </div>
    <div class="pancake-label">Powered by PancakeSwap Explorer API</div>
  `;
  root.appendChild(chartPanel);

  const chartTitle = chartPanel.querySelector('#chart-title');
  const chartMsg   = chartPanel.querySelector('#chart-msg');
  const canvas     = chartPanel.querySelector('#chart-canvas');
  const chartWrap  = chartPanel.querySelector('#chart-wrap');
  const periodBtns = chartPanel.querySelectorAll('.p-btn');

  let selectedIdx = ctx.state.selectedIdx ?? 0;
  let selectedPeriod = ctx.state.period ?? '1W';
  let chartData = [];
  let chartLoading = false;

  // ── Price formatter ───────────────────────────────────────────────────────
  function fmtPrice(v) {
    if (v === null || v === undefined || isNaN(v)) return '—';
    if (v >= 1000) return '$' + v.toLocaleString('en', { maximumFractionDigits: 2 });
    if (v >= 1)    return '$' + v.toFixed(4);
    if (v >= 0.01) return '$' + v.toFixed(5);
    return '$' + v.toPrecision(4);
  }

  // ── Fetch latest price & 24h change ──────────────────────────────────────
  const tokenPrices = new Array(TOKENS.length).fill(null); // {price, open24h}

  async function fetchPrice(i) {
    const t = TOKENS[i];
    const url = `https://explorer.pancakeswap.com/api/cached/tokens/chart/${t.chain}/${t.address}/${t.protocol}/price?period=1D`;
    const res = await ctx.data.http({ url, cacheSeconds: 60 });
    if (res.status !== 200 || !Array.isArray(res.data) || res.data.length < 2) return;
    const candles = res.data;
    const last  = parseFloat(candles[candles.length - 1].close);
    const first = parseFloat(candles[0].open);
    tokenPrices[i] = { price: last, open24h: first };
    renderCard(i);
  }

  // ── Render token card ─────────────────────────────────────────────────────
  function renderCard(i) {
    const card = list.children[i];
    if (!card) return;
    const t = TOKENS[i];
    const pd = tokenPrices[i];
    if (!pd) return;
    const chgPct = pd.open24h ? ((pd.price - pd.open24h) / pd.open24h) * 100 : 0;
    const chgClass = chgPct > 0.05 ? 'up' : chgPct < -0.05 ? 'down' : 'flat';
    const chgStr = (chgPct >= 0 ? '+' : '') + chgPct.toFixed(2) + '%';
    card.innerHTML = `
      <div class="token-row1">
        <span class="sym">${t.symbol}</span>
        <span class="price">${fmtPrice(pd.price)}</span>
      </div>
      <div class="token-row2">
        <span class="name">${t.name}</span>
        <span class="chg ${chgClass}">${chgStr}</span>
      </div>
    `;
    if (i === selectedIdx) card.classList.add('active');
  }

  // Build skeleton cards
  TOKENS.forEach((t, i) => {
    const card = document.createElement('div');
    card.className = 'token-card' + (i === selectedIdx ? ' active' : '');
    card.innerHTML = `
      <div class="token-row1"><span class="sym">${t.symbol}</span><span class="price loading-card">Loading…</span></div>
      <div class="token-row2"><span class="name">${t.name}</span><span class="chg flat"></span></div>
    `;
    card.addEventListener('click', () => selectToken(i));
    list.appendChild(card);
  });

  // Fetch all prices in parallel
  TOKENS.forEach((_, i) => fetchPrice(i).catch(() => {}));

  // ── Period buttons ────────────────────────────────────────────────────────
  periodBtns.forEach(btn => {
    if (btn.dataset.p === selectedPeriod) btn.classList.add('active');
    else btn.classList.remove('active');
    btn.addEventListener('click', () => {
      selectedPeriod = btn.dataset.p;
      ctx.setState({ period: selectedPeriod });
      periodBtns.forEach(b => b.classList.toggle('active', b.dataset.p === selectedPeriod));
      loadChart(selectedIdx, selectedPeriod);
    });
  });

  // ── Select token ──────────────────────────────────────────────────────────
  function selectToken(i) {
    list.querySelectorAll('.token-card').forEach((c, j) => {
      c.classList.toggle('active', j === i);
    });
    selectedIdx = i;
    ctx.setState({ selectedIdx });
    ctx.emit('symbol', TOKENS[i].symbol);
    loadChart(i, selectedPeriod);
  }

  // ── Draw chart ────────────────────────────────────────────────────────────
  function drawChart() {
    const wrap = chartWrap;
    const w = wrap.clientWidth;
    const h = wrap.clientHeight;
    canvas.width  = w * devicePixelRatio;
    canvas.height = h * devicePixelRatio;
    canvas.style.width  = w + 'px';
    canvas.style.height = h + 'px';

    const g = canvas.getContext('2d');
    g.scale(devicePixelRatio, devicePixelRatio);
    g.clearRect(0, 0, w, h);

    if (!chartData.length || chartLoading) return;

    const prices = chartData.map(d => parseFloat(d.close));
    const times  = chartData.map(d => new Date(d.bucket).getTime() / 1000);

    const minP = Math.min(...prices);
    const maxP = Math.max(...prices);
    const rangeP = maxP - minP || 1;
    const pad = { top: 16, bottom: 28, left: 4, right: 56 };
    const cw = w - pad.left - pad.right;
    const ch = h - pad.top - pad.bottom;

    const xOf = (i) => pad.left + (i / (prices.length - 1)) * cw;
    const yOf = (p) => pad.top + (1 - (p - minP) / rangeP) * ch;

    // Grid lines
    const nGridY = 4;
    g.strokeStyle = dark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.07)';
    g.lineWidth = 1;
    for (let k = 0; k <= nGridY; k++) {
      const y = pad.top + (k / nGridY) * ch;
      g.beginPath(); g.moveTo(pad.left, y); g.lineTo(w - pad.right, y); g.stroke();
    }

    // Price labels
    g.fillStyle = colors.text;
    g.globalAlpha = 0.5;
    g.font = '9px system-ui, sans-serif';
    g.textAlign = 'left';
    for (let k = 0; k <= nGridY; k++) {
      const p = minP + (1 - k / nGridY) * rangeP;
      const y = pad.top + (k / nGridY) * ch;
      g.fillText(fmtPrice(p), w - pad.right + 4, y + 3);
    }
    g.globalAlpha = 1;

    // Time labels
    const nLabels = Math.min(5, prices.length);
    g.textAlign = 'center';
    g.font = '9px system-ui, sans-serif';
    g.fillStyle = colors.text;
    g.globalAlpha = 0.45;
    for (let k = 0; k < nLabels; k++) {
      const idx = Math.round((k / (nLabels - 1)) * (prices.length - 1));
      const x = xOf(idx);
      const d = new Date(times[idx] * 1000);
      let label;
      if (selectedPeriod === '1D') label = d.getHours() + ':' + String(d.getMinutes()).padStart(2,'0');
      else if (selectedPeriod === '1Y') label = d.toLocaleDateString('en', { month: 'short', day: 'numeric' });
      else label = d.toLocaleDateString('en', { month: 'short', day: 'numeric' });
      g.fillText(label, x, h - 8);
    }
    g.globalAlpha = 1;

    // Line colour based on direction
    const up = parseFloat(chartData[chartData.length - 1].close) >= parseFloat(chartData[0].open);
    const lineColor = up ? colors.up : colors.down;

    // Fill gradient
    const grad = g.createLinearGradient(0, pad.top, 0, pad.top + ch);
    grad.addColorStop(0, lineColor + '44');
    grad.addColorStop(1, lineColor + '00');
    g.beginPath();
    prices.forEach((p, i) => {
      const x = xOf(i), y = yOf(p);
      i === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
    });
    g.lineTo(xOf(prices.length - 1), pad.top + ch);
    g.lineTo(xOf(0), pad.top + ch);
    g.closePath();
    g.fillStyle = grad;
    g.fill();

    // Line
    g.beginPath();
    prices.forEach((p, i) => {
      const x = xOf(i), y = yOf(p);
      i === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
    });
    g.strokeStyle = lineColor;
    g.lineWidth = 1.5;
    g.lineJoin = 'round';
    g.stroke();

    // Last-price dot
    const lx = xOf(prices.length - 1);
    const ly = yOf(prices[prices.length - 1]);
    g.beginPath();
    g.arc(lx, ly, 3.5, 0, Math.PI * 2);
    g.fillStyle = lineColor;
    g.fill();
  }

  // ── Load chart data ───────────────────────────────────────────────────────
  async function loadChart(i, period) {
    const t = TOKENS[i];
    chartLoading = true;
    chartData = [];
    chartMsg.style.display = 'flex';
    chartMsg.textContent = 'Loading chart…';
    chartTitle.textContent = `${t.symbol} / USD  (${t.name})`;
    drawChart();

    const url = `https://explorer.pancakeswap.com/api/cached/tokens/chart/${t.chain}/${t.address}/${t.protocol}/price?period=${period}`;
    const res = await ctx.data.http({ url, cacheSeconds: 60 });
    chartLoading = false;

    if (res.status !== 200 || !Array.isArray(res.data) || res.data.length === 0) {
      chartMsg.textContent = res.data?.message ?? `No data (${res.status})`;
      return;
    }

    chartData = res.data;
    chartMsg.style.display = 'none';

    // Update title with current price + change
    const pd = tokenPrices[i];
    if (pd) {
      const chgPct = pd.open24h ? ((pd.price - pd.open24h) / pd.open24h) * 100 : 0;
      const arrow = chgPct >= 0 ? '▲' : '▼';
      chartTitle.textContent = `${t.symbol}  ${fmtPrice(pd.price)}  ${arrow} ${Math.abs(chgPct).toFixed(2)}%`;
    }

    drawChart();
  }

  // ── Resize observer ───────────────────────────────────────────────────────
  const ro = new ResizeObserver(() => drawChart());
  ro.observe(chartWrap);
  ctx.onCleanup(() => ro.disconnect());

  // ── Theme changes ─────────────────────────────────────────────────────────
  ctx.onThemeChange(() => drawChart());

  // ── Initial load ──────────────────────────────────────────────────────────
  selectToken(selectedIdx);

  // ── Refresh prices every 30s ──────────────────────────────────────────────
  const interval = setInterval(() => {
    TOKENS.forEach((_, i) => fetchPrice(i).catch(() => {}));
  }, 30000);
  ctx.onCleanup(() => clearInterval(interval));
}
