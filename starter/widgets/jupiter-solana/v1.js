export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── token registry ──────────────────────────────────────────────────────────
  const TOKENS = [
    { symbol: 'SOL',  name: 'Solana',       mint: 'So11111111111111111111111111111111111111112',  decimals: 2 },
    { symbol: 'JUP',  name: 'Jupiter',      mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', decimals: 4 },
    { symbol: 'BONK', name: 'Bonk',         mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', decimals: 8 },
    { symbol: 'USDC', name: 'USD Coin',     mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', decimals: 4 },
    { symbol: 'USDT', name: 'Tether',       mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', decimals: 4 },
  ];

  const INTERVALS = [
    { label: '1H', value: '1_HOUR',  candles: 48 },
    { label: '4H', value: '4_HOUR',  candles: 60 },
    { label: '1D', value: '1_DAY',   candles: 60 },
    { label: '1W', value: '1_WEEK',  candles: 52 },
  ];

  const LITE_API  = 'https://lite-api.jup.ag';
  const CHART_API = 'https://datapi.jup.ag';

  // ── state ───────────────────────────────────────────────────────────────────
  let activeToken    = ctx.state.activeToken    || 'SOL';
  let activeInterval = ctx.state.activeInterval || '1_DAY';
  let prices         = {};
  let candles        = [];
  let chartLoading   = true;
  let chartError     = '';

  // ── root layout ─────────────────────────────────────────────────────────────
  ctx.mount.innerHTML = '';
  ctx.mount.style.cssText = `background:${colors.background};color:${colors.text};font-family:system-ui,sans-serif;display:flex;flex-direction:column;height:100%;overflow:hidden;box-sizing:border-box;`;

  // header
  const header = document.createElement('div');
  header.style.cssText = `display:flex;align-items:center;gap:8px;padding:12px 14px 8px;flex-shrink:0;`;
  header.innerHTML = `
    <svg width="22" height="22" viewBox="0 0 32 32" fill="none" style="flex-shrink:0">
      <circle cx="16" cy="16" r="16" fill="#16A34A"/>
      <path d="M8 20h12l4-4H12l-4 4zM8 12h12l4 4H12l-4-4z" fill="white"/>
    </svg>
    <span style="font-size:15px;font-weight:700;letter-spacing:-.2px">Jupiter Desk</span>
    <span style="font-size:11px;color:${colors.text}88;margin-left:auto" id="jup-updated"></span>
  `;
  ctx.mount.appendChild(header);

  // token ticker row (cards)
  const tickerRow = document.createElement('div');
  tickerRow.style.cssText = `display:flex;gap:6px;padding:0 12px 8px;flex-shrink:0;overflow-x:auto;scrollbar-width:none;`;
  tickerRow.id = 'jup-ticker';
  ctx.mount.appendChild(tickerRow);

  // chart section
  const chartSection = document.createElement('div');
  chartSection.style.cssText = `flex:1;display:flex;flex-direction:column;min-height:0;padding:0 12px 12px;`;
  ctx.mount.appendChild(chartSection);

  // chart header (token name + interval buttons)
  const chartHeader = document.createElement('div');
  chartHeader.style.cssText = `display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;flex-shrink:0;`;
  chartSection.appendChild(chartHeader);

  const chartTitle = document.createElement('div');
  chartTitle.style.cssText = `font-size:13px;font-weight:600;`;
  chartHeader.appendChild(chartTitle);

  const intervalBtns = document.createElement('div');
  intervalBtns.style.cssText = `display:flex;gap:4px;`;
  INTERVALS.forEach(iv => {
    const btn = document.createElement('button');
    btn.textContent = iv.label;
    btn.dataset.iv = iv.value;
    btn.style.cssText = `padding:3px 9px;border-radius:6px;border:none;cursor:pointer;font-size:11px;font-weight:600;transition:background .15s;background:${iv.value===activeInterval ? colors.accent : (dark?'#ffffff18':'#00000012')};color:${iv.value===activeInterval ? '#fff' : colors.text};`;
    btn.onclick = () => setInterval(iv.value);
    intervalBtns.appendChild(btn);
  });
  chartHeader.appendChild(intervalBtns);

  // canvas
  const canvasWrap = document.createElement('div');
  canvasWrap.style.cssText = `flex:1;position:relative;min-height:0;border-radius:10px;overflow:hidden;background:${dark?'#ffffff08':'#00000006'};`;
  chartSection.appendChild(canvasWrap);

  const canvas = document.createElement('canvas');
  canvas.style.cssText = `width:100%;height:100%;display:block;`;
  canvasWrap.appendChild(canvas);

  const chartMsg = document.createElement('div');
  chartMsg.style.cssText = `position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:13px;color:${colors.text}88;pointer-events:none;`;
  canvasWrap.appendChild(chartMsg);

  // ── helpers ─────────────────────────────────────────────────────────────────
  function fmtPrice(p, dec) {
    if (p === undefined || p === null) return '—';
    if (p < 0.0001) return p.toExponential(2);
    return p.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }
  function fmtChange(c) {
    if (c === undefined || c === null) return { txt: '—', col: colors.text };
    const pct = (c).toFixed(2);
    return { txt: (c >= 0 ? '+' : '') + pct + '%', col: c >= 0 ? colors.up : colors.down };
  }
  function tokenBySymbol(s) { return TOKENS.find(t => t.symbol === s); }
  function tokenByMint(m)   { return TOKENS.find(t => t.mint === m); }

  function buildTickerCards() {
    tickerRow.innerHTML = '';
    TOKENS.forEach(tok => {
      const p  = prices[tok.mint];
      const pr = p?.usdPrice;
      const ch = fmtChange(p?.priceChange24h);
      const active = tok.symbol === activeToken;
      const card = document.createElement('div');
      card.style.cssText = `flex-shrink:0;cursor:pointer;padding:8px 12px;border-radius:10px;border:2px solid ${active ? colors.accent : 'transparent'};background:${active?(dark?'#ffffff14':'#00000009'):(dark?'#ffffff0a':'#0000000a')};transition:border .15s;min-width:90px;`;
      card.innerHTML = `
        <div style="font-size:11px;font-weight:700;color:${active?colors.accent:colors.text}88;letter-spacing:.5px">${tok.symbol}</div>
        <div style="font-size:14px;font-weight:700;margin-top:2px">$${fmtPrice(pr, tok.decimals)}</div>
        <div style="font-size:11px;font-weight:600;margin-top:1px;color:${ch.col}">${ch.txt}</div>
      `;
      card.onclick = () => setActiveToken(tok.symbol);
      tickerRow.appendChild(card);
    });
  }

  // ── draw chart ───────────────────────────────────────────────────────────────
  function drawChart() {
    const W = canvasWrap.clientWidth;
    const H = canvasWrap.clientHeight;
    canvas.width  = W * devicePixelRatio;
    canvas.height = H * devicePixelRatio;
    const g = canvas.getContext('2d');
    g.scale(devicePixelRatio, devicePixelRatio);

    if (chartLoading) {
      chartMsg.textContent = 'Loading chart…';
      return;
    }
    if (chartError) {
      chartMsg.textContent = chartError;
      return;
    }
    if (!candles.length) {
      chartMsg.textContent = 'No chart data';
      return;
    }
    chartMsg.textContent = '';

    const tok = tokenBySymbol(activeToken);
    const dec = tok?.decimals ?? 4;

    const PAD = { top: 20, right: 12, bottom: 32, left: 64 };
    const cw = W - PAD.left - PAD.right;
    const ch = H - PAD.top  - PAD.bottom;

    // price range
    const closes = candles.map(c => c.close);
    let lo = Math.min(...candles.map(c => c.low));
    let hi = Math.max(...candles.map(c => c.high));
    const range = hi - lo || hi * 0.01 || 0.01;
    lo -= range * 0.05;
    hi += range * 0.05;

    // gradient fill
    const firstClose = candles[0]?.close ?? 0;
    const lastClose  = candles[candles.length - 1]?.close ?? 0;
    const lineColor  = lastClose >= firstClose ? colors.up : colors.down;

    const xOf = i => PAD.left + (i / (candles.length - 1)) * cw;
    const yOf = v => PAD.top  + (1 - (v - lo) / (hi - lo)) * ch;

    // grid
    g.strokeStyle = dark ? '#ffffff14' : '#00000010';
    g.lineWidth = 1;
    const nGridY = 4;
    for (let i = 0; i <= nGridY; i++) {
      const yy = PAD.top + (i / nGridY) * ch;
      g.beginPath(); g.moveTo(PAD.left, yy); g.lineTo(PAD.left + cw, yy); g.stroke();
      const val = hi - (i / nGridY) * (hi - lo);
      g.fillStyle = dark ? '#ffffff55' : '#00000055';
      g.font = '10px system-ui,sans-serif';
      g.textAlign = 'right';
      g.fillText('$' + fmtPrice(val, dec), PAD.left - 4, yy + 4);
    }

    // area fill
    const grad = g.createLinearGradient(0, PAD.top, 0, PAD.top + ch);
    grad.addColorStop(0, lineColor + '44');
    grad.addColorStop(1, lineColor + '00');
    g.beginPath();
    candles.forEach((c, i) => {
      const x = xOf(i), y = yOf(c.close);
      i === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
    });
    g.lineTo(xOf(candles.length - 1), PAD.top + ch);
    g.lineTo(xOf(0), PAD.top + ch);
    g.closePath();
    g.fillStyle = grad;
    g.fill();

    // line
    g.beginPath();
    candles.forEach((c, i) => {
      const x = xOf(i), y = yOf(c.close);
      i === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
    });
    g.strokeStyle = lineColor;
    g.lineWidth = 2;
    g.lineJoin = 'round';
    g.stroke();

    // x-axis labels (sparse)
    const ivInfo = INTERVALS.find(iv => iv.value === activeInterval);
    const step = Math.max(1, Math.floor(candles.length / 6));
    g.fillStyle = dark ? '#ffffff55' : '#00000055';
    g.font = '10px system-ui,sans-serif';
    g.textAlign = 'center';
    candles.forEach((c, i) => {
      if (i % step !== 0 && i !== candles.length - 1) return;
      const d = new Date(c.time * 1000);
      let lbl;
      if (activeInterval === '1_HOUR' || activeInterval === '4_HOUR') {
        lbl = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
      } else {
        lbl = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      }
      g.fillText(lbl, xOf(i), H - 8);
    });

    // current price tag
    const curY = yOf(lastClose);
    g.strokeStyle = lineColor + '88';
    g.lineWidth = 1;
    g.setLineDash([4, 3]);
    g.beginPath(); g.moveTo(PAD.left, curY); g.lineTo(PAD.left + cw, curY); g.stroke();
    g.setLineDash([]);
    g.fillStyle = lineColor;
    g.roundRect(PAD.left + cw + 2, curY - 9, 0, 18, 3);

    // pill for price
    const pillTxt = '$' + fmtPrice(lastClose, dec);
    g.font = 'bold 10px system-ui,sans-serif';
    const tw = g.measureText(pillTxt).width;
    g.fillStyle = lineColor;
    const rx = PAD.left - 4 - tw - 8;
    g.beginPath();
    g.roundRect(rx, curY - 9, tw + 8, 18, 4);
    g.fill();
    g.fillStyle = '#fff';
    g.textAlign = 'left';
    g.fillText(pillTxt, rx + 4, curY + 4);
  }

  // ── data loading ─────────────────────────────────────────────────────────────
  async function fetchPrices() {
    const mints = TOKENS.map(t => t.mint).join(',');
    const r = await ctx.data.http({ url: `${LITE_API}/price/v3?ids=${mints}`, cacheSeconds: 15 });
    if (r.status !== 200) throw new Error(`Price API ${r.status}`);
    prices = r.data;
    const ts = new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
    const el = document.getElementById('jup-updated');
    if (el) el.textContent = `Updated ${ts}`;
  }

  async function fetchCandles() {
    chartLoading = true;
    chartError   = '';
    chartMsg.textContent = 'Loading chart…';
    const tok = tokenBySymbol(activeToken);
    if (!tok) return;
    const iv  = INTERVALS.find(i => i.value === activeInterval) || INTERVALS[2];
    const url = `${CHART_API}/v2/charts/${tok.mint}?interval=${iv.value}&to=${Date.now()}&candles=${iv.candles}&type=price`;
    const r   = await ctx.data.http({ url, cacheSeconds: 60 });
    if (r.status !== 200) {
      chartLoading = false;
      chartError   = `Chart API error (${r.status})`;
      drawChart();
      return;
    }
    candles     = (r.data?.candles ?? []).sort((a, b) => a.time - b.time);
    chartLoading = false;
    drawChart();
  }

  function updateChartTitle() {
    const tok = tokenBySymbol(activeToken);
    const p   = prices[tok?.mint];
    const ch  = fmtChange(p?.priceChange24h);
    const ivLbl = INTERVALS.find(i => i.value === activeInterval)?.label ?? '';
    chartTitle.innerHTML = `<span style="font-weight:700">${tok?.name ?? activeToken}</span> <span style="color:${colors.text}88;font-weight:400;font-size:11px">(${ivLbl})</span> <span style="margin-left:6px;font-size:12px;font-weight:600;color:${ch.col}">${ch.txt}</span>`;
  }

  function setActiveToken(sym) {
    activeToken = sym;
    ctx.setState({ activeToken, activeInterval });
    ctx.emit('symbol', sym);
    buildTickerCards();
    updateChartTitle();
    fetchCandles();
    // update interval buttons — no need, just rerender title
    updateIntervalBtnStyles();
  }

  function setInterval(iv) {
    activeInterval = iv;
    ctx.setState({ activeToken, activeInterval });
    updateIntervalBtnStyles();
    updateChartTitle();
    fetchCandles();
  }

  function updateIntervalBtnStyles() {
    intervalBtns.querySelectorAll('button').forEach(btn => {
      const active = btn.dataset.iv === activeInterval;
      btn.style.background = active ? colors.accent : (dark ? '#ffffff18' : '#00000012');
      btn.style.color = active ? '#fff' : colors.text;
    });
  }

  // ── init ─────────────────────────────────────────────────────────────────────
  // Render loading state immediately
  buildTickerCards();
  updateChartTitle();
  chartMsg.textContent = 'Loading…';

  try { await fetchPrices(); } catch(e) { /* non-fatal, cards show — */ }
  buildTickerCards();
  updateChartTitle();

  try { await fetchCandles(); } catch(e) {
    chartLoading = false;
    chartError = e.message;
    drawChart();
  }

  // resize observer
  const ro = new ResizeObserver(() => drawChart());
  ro.observe(canvasWrap);
  ctx.onCleanup(() => ro.disconnect());

  // theme change
  ctx.onThemeChange(() => {
    ctx.mount.style.background = ctx.theme.colors.background;
    ctx.mount.style.color = ctx.theme.colors.text;
    buildTickerCards();
    updateChartTitle();
    updateIntervalBtnStyles();
    drawChart();
  });

  // poll prices every 20s
  const priceTimer = setInterval(async () => {
    try {
      await fetchPrices();
      buildTickerCards();
      updateChartTitle();
      drawChart(); // redraws price tag with latest
    } catch (_) {}
  }, 20_000);
  ctx.onCleanup(() => clearInterval(priceTimer));

  // incoming wire: react to symbol events
  const offSym = ctx.on('symbol', sym => {
    const tok = TOKENS.find(t => t.symbol === sym || t.mint === sym);
    if (tok && tok.symbol !== activeToken) setActiveToken(tok.symbol);
  });
  ctx.onCleanup(offSym);
}
