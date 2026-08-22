
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Constants ──────────────────────────────────────────────────────────────
  const LITE = 'https://lite-api.jup.ag';
  const DATAPI = 'https://datapi.jup.ag';
  const QUOTE_API = 'https://quote-api.jup.ag/v6/quote';
  const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const SOL_MINT  = 'So11111111111111111111111111111111111111112';

  const DEFAULT_TOKENS = [
    { mint: SOL_MINT,                                          symbol: 'SOL',  icon: 'https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/So11111111111111111111111111111111111111112/logo.png' },
    { mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',   symbol: 'JUP',  icon: 'https://static.jup.ag/jup/icon.png' },
    { mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',  symbol: 'BONK', icon: 'https://arweave.net/hQiPZOsRZXGXBJd_82PhVdlM_hACsT_q6wqwf5cSY7I' },
    { mint: USDC_MINT,                                         symbol: 'USDC', icon: 'https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v/logo.png' },
    { mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',   symbol: 'USDT', icon: 'https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB/logo.png' },
  ];

  const INTERVALS = [
    { label: '1h', token: '1_HOUR' },
    { label: '4h', token: '4_HOUR' },
    { label: '1D', token: '1_DAY'  },
    { label: '1W', token: '1_WEEK' },
  ];

  const IMPACT_SIZES = [100,200,500,1000,2000,5000,10000,20000,50000,100000];
  const SOL_DECIMALS = 9;

  // ── State ──────────────────────────────────────────────────────────────────
  const saved = ctx.state;
  let tokens     = [...DEFAULT_TOKENS];
  let prices     = {};          // mint -> { usdPrice, priceChange24h }
  let selMint    = saved.selMint  || SOL_MINT;
  let interval   = saved.interval || '1_HOUR';
  let candles    = [];
  let impactData = [];          // { size, impact } sorted by size
  let impactError = null;       // string | null
  let chartError  = null;
  let priceTimer  = null;
  let impactAbort = false;

  // ── Persisted custom tokens ────────────────────────────────────────────────
  const stored = await ctx.store.list();
  stored.forEach(({ key, value }) => {
    if (key.startsWith('token:') && value?.mint) {
      if (!tokens.find(t => t.mint === value.mint)) tokens.push(value);
    }
  });

  // ── Helpers ────────────────────────────────────────────────────────────────
  const fmt = (n) => n == null ? '—' :
    n >= 1e9 ? (n/1e9).toFixed(2)+'B' :
    n >= 1e6 ? (n/1e6).toFixed(2)+'M' :
    n >= 1e3 ? (n/1e3).toFixed(2)+'K' :
    n >= 1   ? n.toFixed(2) :
    n >= 0.001 ? n.toFixed(5) : n.toExponential(3);

  const fmtUsd = (n) => n == null ? '—' : '$' + fmt(n);

  const fmtPct = (n) => n == null ? '—' : (n >= 0 ? '+' : '') + n.toFixed(2) + '%';

  const pctColor = (n) => n == null ? colors.text :
    n >= 0 ? (dark ? '#34d399' : '#059669') : (dark ? '#f87171' : '#dc2626');

  const IMPACT_BADGE = (pct) => {
    if (pct == null) return { bg: colors.grid, fg: colors.text };
    if (pct < 0.1)  return { bg: dark ? '#14532d' : '#dcfce7', fg: dark ? '#86efac' : '#166534' };
    if (pct < 1)    return { bg: dark ? '#713f12' : '#fef9c3', fg: dark ? '#fcd34d' : '#854d0e' };
    return             { bg: dark ? '#450a0a' : '#fee2e2', fg: dark ? '#fca5a5' : '#991b1b' };
  };

  const selToken = () => tokens.find(t => t.mint === selMint) || tokens[0];

  // ── Root layout ────────────────────────────────────────────────────────────
  ctx.mount.innerHTML = '';
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};display:flex;flex-direction:column;height:100%;overflow:hidden;box-sizing:border-box;`;

  // Header
  const header = document.createElement('div');
  header.style.cssText = `display:flex;align-items:center;gap:8px;padding:10px 14px 6px;flex-shrink:0;border-bottom:1px solid ${colors.grid};`;

  const title = document.createElement('span');
  title.style.cssText = `font-size:15px;font-weight:700;flex:1;`;
  title.textContent = '⚡ Jupiter Token Desk';

  const addInput = document.createElement('input');
  addInput.placeholder = 'Paste mint address…';
  addInput.style.cssText = `flex:0 1 220px;padding:4px 8px;border-radius:6px;border:1px solid ${colors.grid};background:${dark?'#1e2533':colors.background};color:${colors.text};font-size:12px;outline:none;`;

  const addBtn = document.createElement('button');
  addBtn.textContent = 'Add';
  addBtn.style.cssText = `padding:4px 10px;border-radius:6px;border:none;background:${colors.accent};color:#fff;font-size:12px;cursor:pointer;`;

  const addStatus = document.createElement('span');
  addStatus.style.cssText = `font-size:11px;opacity:0.7;min-width:120px;white-space:nowrap;`;

  header.append(title, addInput, addBtn, addStatus);
  ctx.mount.appendChild(header);

  // Cards row
  const cardsRow = document.createElement('div');
  cardsRow.style.cssText = `display:flex;gap:6px;padding:8px 14px;flex-shrink:0;overflow-x:auto;`;
  ctx.mount.appendChild(cardsRow);

  // Body (chart + impact side by side)
  const body = document.createElement('div');
  body.style.cssText = `display:flex;flex:1;gap:0;overflow:hidden;min-height:0;`;
  ctx.mount.appendChild(body);

  // Chart panel
  const chartPanel = document.createElement('div');
  chartPanel.style.cssText = `flex:1;display:flex;flex-direction:column;min-width:0;border-right:1px solid ${colors.grid};`;
  body.appendChild(chartPanel);

  const chartHeader = document.createElement('div');
  chartHeader.style.cssText = `display:flex;align-items:center;gap:6px;padding:6px 10px;flex-shrink:0;border-bottom:1px solid ${colors.grid};`;

  const chartTitle = document.createElement('span');
  chartTitle.style.cssText = `font-size:13px;font-weight:600;flex:1;`;

  const ivBtns = INTERVALS.map(iv => {
    const b = document.createElement('button');
    b.textContent = iv.label;
    b.dataset.token = iv.token;
    b.style.cssText = `padding:3px 8px;border-radius:4px;border:1px solid ${colors.grid};background:${interval===iv.token?colors.accent:'transparent'};color:${interval===iv.token?'#fff':colors.text};font-size:11px;cursor:pointer;`;
    b.onclick = () => {
      if (interval === iv.token) return;
      interval = iv.token;
      ctx.setState({ interval });
      ivBtns.forEach(x => { x.style.background = x.dataset.token===interval?colors.accent:'transparent'; x.style.color = x.dataset.token===interval?'#fff':colors.text; });
      loadChart();
    };
    return b;
  });

  chartHeader.append(chartTitle, ...ivBtns);
  chartPanel.appendChild(chartHeader);

  const chartWrap = document.createElement('div');
  chartWrap.style.cssText = `flex:1;position:relative;min-height:0;`;
  chartPanel.appendChild(chartWrap);

  const chartCanvas = document.createElement('canvas');
  chartCanvas.style.cssText = `position:absolute;inset:0;width:100%;height:100%;`;
  chartWrap.appendChild(chartCanvas);

  const chartMsg = document.createElement('div');
  chartMsg.style.cssText = `position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;font-size:13px;opacity:0.6;pointer-events:none;`;
  chartWrap.appendChild(chartMsg);

  // Impact panel
  const impactPanel = document.createElement('div');
  impactPanel.style.cssText = `width:240px;flex-shrink:0;display:flex;flex-direction:column;min-height:0;`;
  body.appendChild(impactPanel);

  const impactHeader = document.createElement('div');
  impactHeader.style.cssText = `padding:6px 10px;font-size:12px;font-weight:600;border-bottom:1px solid ${colors.grid};flex-shrink:0;`;
  impactHeader.textContent = 'Liquidity depth vs USDC';
  impactPanel.appendChild(impactHeader);

  const impactCanvas = document.createElement('canvas');
  impactCanvas.style.cssText = `width:100%;flex:1;min-height:0;display:block;`;
  impactPanel.appendChild(impactCanvas);

  const impactMsg = document.createElement('div');
  impactMsg.style.cssText = `position:absolute;display:none;`;
  impactPanel.appendChild(impactMsg);

  // ── Render token cards ─────────────────────────────────────────────────────
  function renderCards() {
    cardsRow.innerHTML = '';
    tokens.forEach(tok => {
      const p = prices[tok.mint];
      const isSel = tok.mint === selMint;
      const card = document.createElement('div');
      card.style.cssText = `flex-shrink:0;width:120px;border-radius:8px;padding:8px 10px;cursor:pointer;border:1.5px solid ${isSel?colors.accent:colors.grid};background:${isSel?(dark?'#1a2540':'#f0f4ff'):colors.background};transition:border-color .15s;`;
      card.onclick = () => selectToken(tok.mint);

      const top = document.createElement('div');
      top.style.cssText = `display:flex;align-items:center;gap:6px;margin-bottom:5px;`;
      const icon = document.createElement('img');
      icon.style.cssText = `width:22px;height:22px;border-radius:50%;object-fit:cover;`;
      icon.src = tok.icon ? ctx.image(tok.icon) : '';
      icon.onerror = () => { icon.style.display='none'; };
      const sym = document.createElement('span');
      sym.style.cssText = `font-size:13px;font-weight:700;`;
      sym.textContent = tok.symbol || tok.mint.slice(0,6)+'…';
      top.append(icon, sym);

      const priceEl = document.createElement('div');
      priceEl.style.cssText = `font-size:13px;font-weight:600;margin-bottom:2px;`;
      priceEl.textContent = p ? fmtUsd(p.usdPrice) : (tok.error ? '—' : '…');

      const chgEl = document.createElement('div');
      chgEl.style.cssText = `font-size:11px;`;
      if (tok.error) {
        chgEl.style.color = dark ? '#f87171' : '#dc2626';
        chgEl.textContent = tok.error;
      } else if (p) {
        chgEl.style.color = pctColor(p.priceChange24h);
        chgEl.textContent = fmtPct(p.priceChange24h);
      } else {
        chgEl.textContent = '';
      }

      card.append(top, priceEl, chgEl);
      cardsRow.appendChild(card);
    });
  }

  // ── Fetch prices ───────────────────────────────────────────────────────────
  async function loadPrices() {
    const mints = tokens.map(t => t.mint).join(',');
    const res = await ctx.data.http({ url: `${LITE}/price/v3?ids=${mints}`, cacheSeconds: 20 });
    if (res.status !== 200) return;
    const d = res.data;
    if (!d) return;
    tokens.forEach(t => {
      if (d[t.mint]) {
        prices[t.mint] = {
          usdPrice: d[t.mint].usdPrice,
          priceChange24h: d[t.mint].priceChange24h ?? null,
        };
      }
    });
    renderCards();
  }

  // ── Chart drawing ──────────────────────────────────────────────────────────
  function drawChart() {
    const wrap = chartWrap;
    const dpr = window.devicePixelRatio || 1;
    const W = wrap.clientWidth, H = wrap.clientHeight;
    if (!W || !H) return;
    chartCanvas.width  = W * dpr;
    chartCanvas.height = H * dpr;
    const cx = chartCanvas.getContext('2d');
    cx.scale(dpr, dpr);
    cx.clearRect(0, 0, W, H);

    if (chartError || candles.length === 0) {
      chartMsg.innerHTML = '';
      if (chartError) {
        const icon = document.createElement('div');
        icon.textContent = '⚠️';
        icon.style.fontSize = '24px';
        const msg = document.createElement('div');
        msg.style.cssText = `color:${dark?'#fca5a5':'#991b1b'};font-size:12px;text-align:center;max-width:180px;`;
        msg.textContent = chartError;
        chartMsg.style.opacity = '1';
        chartMsg.append(icon, msg);
      } else {
        chartMsg.textContent = 'Loading chart…';
        chartMsg.style.opacity = '0.5';
      }
      return;
    }
    chartMsg.innerHTML = '';

    const PAD = { t: 16, r: 54, b: 28, l: 10 };
    const cw = W - PAD.l - PAD.r;
    const ch = H - PAD.t - PAD.b;

    const closes = candles.map(c => c.close);
    const highs  = candles.map(c => c.high);
    const lows   = candles.map(c => c.low);
    const minP = Math.min(...lows);
    const maxP = Math.max(...highs);
    const rng  = maxP - minP || 1;

    const toX = i => PAD.l + (i / (candles.length - 1)) * cw;
    const toY = v => PAD.t + ch - ((v - minP) / rng) * ch;

    // Grid lines
    const gridN = 4;
    cx.strokeStyle = colors.grid + '60';
    cx.lineWidth = 0.5;
    for (let i = 0; i <= gridN; i++) {
      const v = minP + (rng * i / gridN);
      const y = toY(v);
      cx.beginPath(); cx.moveTo(PAD.l, y); cx.lineTo(PAD.l + cw, y); cx.stroke();
      cx.fillStyle = colors.text + 'aa';
      cx.font = '9px system-ui';
      cx.textAlign = 'left';
      cx.fillText(fmtUsd(v), PAD.l + cw + 4, y + 3);
    }

    // Candlestick body color based on first-last
    const firstClose = closes[0];
    const lastClose  = closes[closes.length - 1];
    const upColor   = dark ? '#34d399' : '#059669';
    const downColor = dark ? '#f87171' : '#dc2626';
    const bodyW = Math.max(1, cw / candles.length * 0.6);

    candles.forEach((c, i) => {
      const x  = toX(i);
      const yO = toY(c.open);
      const yC = toY(c.close);
      const yH = toY(c.high);
      const yL = toY(c.low);
      const bull = c.close >= c.open;
      const col  = bull ? upColor : downColor;
      cx.strokeStyle = col;
      cx.lineWidth = 1;
      cx.beginPath(); cx.moveTo(x, yH); cx.lineTo(x, yL); cx.stroke();
      cx.fillStyle = bull ? col : col;
      const top    = Math.min(yO, yC);
      const height = Math.max(1, Math.abs(yC - yO));
      cx.fillRect(x - bodyW/2, top, bodyW, height);
    });

    // Last-close dashed line
    const lastY = toY(lastClose);
    cx.setLineDash([4, 3]);
    cx.strokeStyle = colors.accent + 'cc';
    cx.lineWidth = 1;
    cx.beginPath(); cx.moveTo(PAD.l, lastY); cx.lineTo(PAD.l + cw, lastY); cx.stroke();
    cx.setLineDash([]);

    // Time axis labels (4 evenly spaced)
    const timeLabelN = 4;
    cx.fillStyle = colors.text + '88';
    cx.font = '9px system-ui';
    cx.textAlign = 'center';
    for (let i = 0; i <= timeLabelN; i++) {
      const idx = Math.round(i * (candles.length - 1) / timeLabelN);
      const x   = toX(idx);
      const d   = new Date(candles[idx].time * 1000);
      const lbl = (interval === '1_DAY' || interval === '1_WEEK')
        ? d.toLocaleDateString([], { month: 'short', day: 'numeric' })
        : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      cx.fillText(lbl, x, H - 6);
    }
  }

  async function loadChart() {
    chartError = null;
    candles = [];
    chartMsg.textContent = 'Loading chart…';
    chartMsg.style.opacity = '0.5';
    const tok = selToken();
    chartTitle.textContent = `${tok.symbol || tok.mint.slice(0,8)+'…'} / USD`;

    const limit = 120;
    const url = `${DATAPI}/v2/charts/${tok.mint}?interval=${interval}&to=${Date.now()}&candles=${limit}&type=price`;
    const res = await ctx.data.http({ url, cacheSeconds: 60 });

    if (res.status === 429) {
      chartError = 'Rate-limited by Jupiter — try again in a moment.';
      drawChart(); return;
    }
    if (res.status === 400) {
      chartError = 'Jupiter returned "bad request" for this interval or mint. Try a different timeframe.';
      drawChart(); return;
    }
    if (res.status !== 200) {
      chartError = `Chart data unavailable (HTTP ${res.status}).`;
      drawChart(); return;
    }
    if (!res.data?.candles?.length) {
      chartError = 'No chart history found for this token.';
      drawChart(); return;
    }

    candles = res.data.candles;
    drawChart();
  }

  // ── Impact curve ───────────────────────────────────────────────────────────
  function drawImpact() {
    const dpr = window.devicePixelRatio || 1;
    const W = impactCanvas.clientWidth || impactPanel.clientWidth || 240;
    const H = impactCanvas.clientHeight || (impactPanel.clientHeight - 30);
    if (!W || !H || H < 10) return;
    impactCanvas.width  = W * dpr;
    impactCanvas.height = H * dpr;
    const cx = impactCanvas.getContext('2d');
    cx.scale(dpr, dpr);
    cx.clearRect(0, 0, W, H);

    if (impactError) {
      cx.fillStyle = colors.text + '55';
      cx.font = '11px system-ui';
      cx.textAlign = 'center';
      const words = impactError.split(' ');
      let line = '', lines = [];
      words.forEach(w => {
        const test = line ? line + ' ' + w : w;
        if (test.length > 24) { lines.push(line); line = w; }
        else line = test;
      });
      if (line) lines.push(line);

      // Error icon
      cx.fillStyle = dark ? '#f87171' : '#dc2626';
      cx.font = 'bold 18px system-ui';
      cx.fillText('⚠', W/2, H/2 - lines.length * 7 - 10);

      cx.fillStyle = dark ? '#fca5a5aa' : '#991b1baa';
      cx.font = '11px system-ui';
      lines.forEach((l, i) => cx.fillText(l, W/2, H/2 - lines.length * 7 + i * 15));
      return;
    }

    if (impactData.length < 2) {
      cx.fillStyle = colors.text + '55';
      cx.font = '11px system-ui';
      cx.textAlign = 'center';
      cx.fillText(impactData.length === 0 ? 'Fetching quotes…' : 'Insufficient data', W/2, H/2);
      return;
    }

    const PAD = { t: 12, r: 12, b: 36, l: 44 };
    const cw = W - PAD.l - PAD.r;
    const ch = H - PAD.t - PAD.b;

    const sizes   = impactData.map(d => d.size);
    const impacts = impactData.map(d => d.impact);
    const minS = Math.log10(sizes[0]);
    const maxS = Math.log10(sizes[sizes.length - 1]);
    const maxI = Math.max(...impacts, 1.5);

    const toX = s => PAD.l + ((Math.log10(s) - minS) / (maxS - minS)) * cw;
    const toY = v => PAD.t + ch - (v / maxI) * ch;

    // Grid
    cx.strokeStyle = colors.grid + '60';
    cx.lineWidth = 0.5;
    const gridY = 4;
    for (let i = 0; i <= gridY; i++) {
      const v = maxI * i / gridY;
      const y = toY(v);
      cx.beginPath(); cx.moveTo(PAD.l, y); cx.lineTo(PAD.l + cw, y); cx.stroke();
      cx.fillStyle = colors.text + 'aa';
      cx.font = '9px system-ui';
      cx.textAlign = 'right';
      cx.fillText(v.toFixed(1) + '%', PAD.l - 3, y + 3);
    }
    // x-axis labels
    [100, 1000, 10000, 100000].forEach(s => {
      if (s < sizes[0] || s > sizes[sizes.length - 1]) return;
      const x = toX(s);
      cx.fillStyle = colors.text + 'aa';
      cx.font = '9px system-ui';
      cx.textAlign = 'center';
      cx.fillText('$' + (s >= 1000 ? s/1000 + 'k' : s), x, H - 6);
    });

    // Fill under curve
    const grad = cx.createLinearGradient(0, PAD.t, 0, PAD.t + ch);
    grad.addColorStop(0, (dark ? '#f87171' : '#dc2626') + '55');
    grad.addColorStop(1, (dark ? '#f87171' : '#dc2626') + '05');
    cx.beginPath();
    cx.moveTo(toX(sizes[0]), PAD.t + ch);
    impactData.forEach(d => cx.lineTo(toX(d.size), toY(d.impact)));
    cx.lineTo(toX(sizes[sizes.length - 1]), PAD.t + ch);
    cx.closePath();
    cx.fillStyle = grad;
    cx.fill();

    // Curve line
    cx.beginPath();
    impactData.forEach((d, i) => i === 0 ? cx.moveTo(toX(d.size), toY(d.impact)) : cx.lineTo(toX(d.size), toY(d.impact)));
    cx.strokeStyle = dark ? '#f87171' : '#dc2626';
    cx.lineWidth = 2;
    cx.lineJoin = 'round';
    cx.stroke();

    // Dots
    impactData.forEach(d => {
      const badge = IMPACT_BADGE(d.impact);
      cx.beginPath();
      cx.arc(toX(d.size), toY(d.impact), 3, 0, Math.PI * 2);
      cx.fillStyle = dark ? '#f87171' : '#dc2626';
      cx.fill();
    });

    // 1% threshold line
    if (maxI >= 1) {
      const y1 = toY(1);
      cx.setLineDash([5, 3]);
      cx.strokeStyle = dark ? '#fcd34d' : '#d97706';
      cx.lineWidth = 1.2;
      cx.beginPath(); cx.moveTo(PAD.l, y1); cx.lineTo(PAD.l + cw, y1); cx.stroke();
      cx.setLineDash([]);
      cx.fillStyle = dark ? '#fcd34d' : '#d97706';
      cx.font = 'bold 9px system-ui';
      cx.textAlign = 'right';
      cx.fillText('1%', PAD.l - 3, y1 + 3);

      // Find crossing
      let crossX = null;
      for (let i = 1; i < impactData.length; i++) {
        const a = impactData[i-1], b = impactData[i];
        if (a.impact < 1 && b.impact >= 1) {
          const t = (1 - a.impact) / (b.impact - a.impact);
          const crossS = Math.pow(10, Math.log10(a.size) + t * (Math.log10(b.size) - Math.log10(a.size)));
          crossX = toX(crossS);
          const label = crossS >= 1000 ? '$' + (crossS/1000).toFixed(1) + 'k' : '$' + Math.round(crossS);

          // Vertical marker
          cx.setLineDash([4, 3]);
          cx.strokeStyle = dark ? '#fcd34daa' : '#d97706aa';
          cx.lineWidth = 1;
          cx.beginPath(); cx.moveTo(crossX, y1); cx.lineTo(crossX, PAD.t + ch); cx.stroke();
          cx.setLineDash([]);

          // Label
          cx.fillStyle = dark ? '#fcd34d' : '#92400e';
          cx.font = 'bold 9px system-ui';
          cx.textAlign = crossX > W * 0.6 ? 'right' : 'left';
          cx.fillText('1% @ ' + label, crossX + (crossX > W * 0.6 ? -4 : 4), y1 - 4);
          break;
        }
      }
      if (!crossX) {
        // Never crosses 1% — annotate the last point
        const last = impactData[impactData.length - 1];
        if (last.impact < 1) {
          cx.fillStyle = dark ? '#86efac' : '#166534';
          cx.font = 'bold 9px system-ui';
          cx.textAlign = 'right';
          cx.fillText('< 1% at $100k', PAD.l + cw, y1 - 4);
        }
      }
    }
  }

  async function loadImpact() {
    const tok = selToken();
    impactError = null;
    impactData  = [];
    drawImpact();

    // USDC has 6 decimals; SOL has 9. Other tokens need lookup — we estimate via price.
    const tokPrice = prices[tok.mint]?.usdPrice;
    const usdcDecimals = 6;

    // If the selected token IS USDC, show a message
    if (tok.mint === USDC_MINT) {
      impactError = 'Select a non-USDC token\nto see liquidity depth.';
      drawImpact(); return;
    }

    // Determine input decimals for the token we're selling
    // We quote selling TOK → USDC, so inputMint = tok.mint
    // We need decimals of tok to build amount. Use a safe default of 6 unless we know better.
    // For SOL = 9, USDT = 6, JUP = 6, BONK = 5. We'll look up from price if available.
    const KNOWN_DECIMALS = {
      [SOL_MINT]: 9,
      'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263': 5, // BONK
      'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN': 6,
      'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB': 6,
      [USDC_MINT]: 6,
    };
    // For custom tokens, use 6 as a safe guess (can later improve with token metadata)
    const tokDecimals = tok.decimals ?? KNOWN_DECIMALS[tok.mint] ?? 6;

    if (!tokPrice) {
      impactError = 'Price not available — cannot\ncalculate trade sizes.';
      drawImpact(); return;
    }

    // Quote each size in parallel, but BUYING via USDC→TOK
    // inputMint = USDC, outputMint = tok.mint, amount = size in USDC lamports
    const results = await Promise.allSettled(
      IMPACT_SIZES.map(async (usdSize) => {
        const amount = Math.round(usdSize * Math.pow(10, usdcDecimals));
        const url = `${QUOTE_API}?inputMint=${USDC_MINT}&outputMint=${tok.mint}&amount=${amount}&slippageBps=5000`;
        const res = await ctx.data.http({ url, cacheSeconds: 30 });

        if (res.status === 429) {
          throw { type: 'rate_limit', size: usdSize };
        }
        if (res.status === 400) {
          // Often "No routes found"
          const msg = res.data?.error || res.text || 'No route';
          throw { type: 'no_route', size: usdSize, msg };
        }
        if (res.status !== 200) {
          throw { type: 'http_error', size: usdSize, status: res.status };
        }

        const d = res.data;
        if (!d || d.error) {
          throw { type: 'no_route', size: usdSize, msg: d?.error || 'No route found' };
        }

        const raw = d.priceImpactPct;
        const impact = raw != null ? parseFloat(raw) * 100 : null;
        if (impact == null) throw { type: 'parse_error', size: usdSize };

        return { size: usdSize, impact };
      })
    );

    // Tally errors
    let rateLimitCount = 0, noRouteCount = 0, otherCount = 0;
    const successes = [];

    results.forEach(r => {
      if (r.status === 'fulfilled') {
        successes.push(r.value);
      } else {
        const e = r.reason;
        if (e?.type === 'rate_limit') rateLimitCount++;
        else if (e?.type === 'no_route') noRouteCount++;
        else otherCount++;
      }
    });

    // Decide what to show
    if (successes.length === 0) {
      if (rateLimitCount > 0) {
        impactError = 'Jupiter rate-limited all requests.\nWait a moment then switch tokens.';
      } else if (noRouteCount > 0) {
        impactError = `No swap routes found for ${tok.symbol || tok.mint.slice(0,8)}↔USDC.\nThis token may have very low liquidity.`;
      } else {
        impactError = `Could not fetch liquidity quotes\n(HTTP errors). Try again soon.`;
      }
      drawImpact(); return;
    }

    // Partial data — show what we have, with a note
    impactData = successes.sort((a, b) => a.size - b.size);

    // Append a note into the panel header if partial
    const failCount = results.length - successes.length;
    if (failCount > 0) {
      let note = '';
      if (rateLimitCount) note += `⚠ ${rateLimitCount} size(s) rate-limited. `;
      if (noRouteCount)   note += `⚠ ${noRouteCount} size(s) have no route. `;
      impactHeader.title = note.trim();
      impactHeader.style.cursor = 'help';
      impactHeader.innerHTML = `Liquidity depth vs USDC <span style="color:${dark?'#fcd34d':'#d97706'};font-size:10px;font-weight:400;">⚠ partial</span>`;
    } else {
      impactHeader.title = '';
      impactHeader.style.cursor = '';
      impactHeader.textContent = 'Liquidity depth vs USDC';
    }

    drawImpact();
  }

  // ── Token selection ────────────────────────────────────────────────────────
  function selectToken(mint) {
    selMint = mint;
    ctx.setState({ selMint });
    ctx.emit('symbol', mint);
    renderCards();
    const tok = selToken();
    chartTitle.textContent = `${tok.symbol || mint.slice(0,8)+'…'} / USD`;
    loadChart();
    loadImpact();
  }

  // ── Add custom token ───────────────────────────────────────────────────────
  async function addToken(mintRaw) {
    const mint = mintRaw.trim();

    // Basic validation: base58, 32–44 chars
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) {
      addStatus.style.color = dark ? '#f87171' : '#dc2626';
      addStatus.textContent = '✗ Not a valid Solana mint address.';
      return;
    }
    if (tokens.find(t => t.mint === mint)) {
      addStatus.style.color = dark ? '#fcd34d' : '#d97706';
      addStatus.textContent = '⚠ Already in list.';
      return;
    }

    addStatus.style.color = colors.text;
    addStatus.textContent = 'Resolving…';

    // 1. Check price endpoint
    const priceRes = await ctx.data.http({ url: `${LITE}/price/v3?ids=${mint}` });
    if (priceRes.status === 429) {
      addStatus.style.color = dark ? '#f87171' : '#dc2626';
      addStatus.textContent = '✗ Rate-limited. Try again shortly.';
      return;
    }
    if (priceRes.status !== 200 || !priceRes.data?.[mint]) {
      addStatus.style.color = dark ? '#f87171' : '#dc2626';
      addStatus.textContent = '✗ Unknown mint — no price data found.';
      return;
    }
    prices[mint] = { usdPrice: priceRes.data[mint].usdPrice, priceChange24h: priceRes.data[mint].priceChange24h ?? null };

    // 2. Fetch metadata (symbol + icon)
    let symbol = mint.slice(0, 6) + '…';
    let icon = '';
    let decimals = 6;

    const metaRes = await ctx.data.http({ url: `${LITE}/tokens/v2/search?query=${mint}` });
    if (metaRes.status === 200 && Array.isArray(metaRes.data)) {
      const match = metaRes.data.find(t => t.address === mint || t.id === mint || t.mint === mint);
      if (match) {
        symbol   = match.symbol || symbol;
        icon     = match.logoURI || match.icon || match.image || '';
        decimals = match.decimals ?? decimals;
      } else if (metaRes.data.length > 0) {
        // first result may still be the token
        const m = metaRes.data[0];
        symbol   = m.symbol || symbol;
        icon     = m.logoURI || m.icon || m.image || '';
        decimals = m.decimals ?? decimals;
      }
    }

    const tok = { mint, symbol, icon, decimals };
    tokens.push(tok);
    await ctx.store.put('token:' + mint, tok);

    addInput.value = '';
    addStatus.style.color = dark ? '#34d399' : '#059669';
    addStatus.textContent = `✓ Added ${symbol}`;
    setTimeout(() => { addStatus.textContent = ''; }, 3000);

    renderCards();
    selectToken(mint);
  }

  addBtn.onclick = () => addToken(addInput.value);
  addInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addToken(addInput.value); } });

  // ── Redraw on resize ───────────────────────────────────────────────────────
  const ro = new ResizeObserver(() => { drawChart(); drawImpact(); });
  ro.observe(chartWrap);
  ro.observe(impactPanel);
  ctx.onCleanup(() => ro.disconnect());

  // ── Boot ───────────────────────────────────────────────────────────────────
  renderCards();
  await loadPrices();
  renderCards();

  // Ensure selected token is valid
  if (!tokens.find(t => t.mint === selMint)) selMint = tokens[0].mint;
  const t0 = selToken();
  chartTitle.textContent = `${t0.symbol || selMint.slice(0,8)+'…'} / USD`;

  loadChart();
  loadImpact();

  priceTimer = setInterval(loadPrices, 20000);
  ctx.onCleanup(() => clearInterval(priceTimer));
}
