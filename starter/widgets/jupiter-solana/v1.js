export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Token definitions ─────────────────────────────────────────────────────
  const TOKENS = [
    { symbol: 'SOL',  name: 'Solana',    mint: 'So11111111111111111111111111111111111111112' },
    { symbol: 'JUP',  name: 'Jupiter',   mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN' },
    { symbol: 'BONK', name: 'Bonk',      mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263' },
    { symbol: 'USDC', name: 'USD Coin',  mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' },
    { symbol: 'USDT', name: 'Tether',    mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB' },
  ];

  const DATAPI_INTERVALS = { '1h': '1_HOUR', '4h': '4_HOUR', '1D': '1_DAY', '1W': '1_WEEK' };

  // ── Persistent state ──────────────────────────────────────────────────────
  let selectedMint = ctx.state.selectedMint || TOKENS[0].mint;
  let selectedInterval = ctx.state.selectedInterval || '1D';

  // ── Styles ────────────────────────────────────────────────────────────────
  const bg   = colors.background;
  const text = colors.text;
  const up   = colors.up   || '#22c55e';
  const down = colors.down || '#ef4444';
  const acc  = colors.accent;
  const grid = colors.grid;

  // ── DOM skeleton ──────────────────────────────────────────────────────────
  ctx.mount.innerHTML = '';
  Object.assign(ctx.mount.style, { fontFamily: 'system-ui,sans-serif', background: bg, color: text, display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden', boxSizing: 'border-box' });

  // Header
  const header = el('div', { style: `display:flex;align-items:center;gap:8px;padding:10px 12px 6px;flex-shrink:0` });
  const logo = el('span', { style: `font-size:18px;font-weight:800;color:${acc};letter-spacing:-0.5px` }, '◎ Jupiter Desk');
  const spacer = el('div', { style: 'flex:1' });
  const statusDot = el('span', { style: `width:7px;height:7px;border-radius:50%;background:${acc};display:inline-block;margin-right:4px` });
  const statusTxt = el('span', { style: `font-size:11px;opacity:0.5` }, 'live');
  header.append(logo, spacer, statusDot, statusTxt);
  ctx.mount.appendChild(header);

  // Token row
  const tokenRow = el('div', { style: `display:flex;gap:6px;padding:0 10px 8px;flex-shrink:0;overflow-x:auto` });
  ctx.mount.appendChild(tokenRow);

  // Chart area
  const chartSection = el('div', { style: `flex:1;display:flex;flex-direction:column;min-height:0;padding:0 12px 10px` });
  ctx.mount.appendChild(chartSection);

  const chartHeader = el('div', { style: `display:flex;align-items:center;gap:8px;margin-bottom:6px;flex-shrink:0` });
  const chartTitle  = el('span', { style: `font-size:13px;font-weight:700` }, '');
  const ifSpacer    = el('div', { style: 'flex:1' });
  const ifRow       = el('div', { style: `display:flex;gap:4px` });
  chartHeader.append(chartTitle, ifSpacer, ifRow);
  chartSection.appendChild(chartHeader);

  Object.keys(DATAPI_INTERVALS).forEach(iv => {
    const btn = el('button', {
      'data-iv': iv,
      style: `border:none;border-radius:4px;padding:2px 7px;font-size:11px;cursor:pointer;` +
        `background:${iv === selectedInterval ? acc : grid};color:${iv === selectedInterval ? '#fff' : text};font-weight:600`
    }, iv);
    btn.onclick = () => { selectedInterval = iv; ctx.setState({ selectedInterval }); renderIfButtons(); loadChart(); };
    ifRow.appendChild(btn);
  });

  const chartWrap = el('div', { style: `flex:1;min-height:0;border-radius:10px;overflow:hidden;background:${dark ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.03)'}` });
  chartSection.appendChild(chartWrap);

  const canvas = el('canvas', { style: 'width:100%;height:100%;display:block' });
  chartWrap.appendChild(canvas);

  const chartMsg = el('div', { style: `position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:13px;opacity:0.5;pointer-events:none` });
  chartWrap.style.position = 'relative';
  chartWrap.appendChild(chartMsg);

  // ── Helpers ───────────────────────────────────────────────────────────────
  function el(tag, attrs = {}, text) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function fmt(v, sym) {
    if (v == null) return '—';
    if (sym === 'BONK' || v < 0.0001) return '$' + v.toExponential(3);
    if (v < 1) return '$' + v.toFixed(4);
    if (v < 100) return '$' + v.toFixed(3);
    return '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function fmtChange(v) {
    if (v == null) return '—';
    const s = (v >= 0 ? '+' : '') + v.toFixed(2) + '%';
    return s;
  }

  function renderIfButtons() {
    ifRow.querySelectorAll('button').forEach(btn => {
      const iv = btn.getAttribute('data-iv');
      btn.style.background = iv === selectedInterval ? acc : grid;
      btn.style.color       = iv === selectedInterval ? '#fff' : text;
    });
  }

  // ── Price cards ───────────────────────────────────────────────────────────
  let prices = {};

  function renderCards() {
    tokenRow.innerHTML = '';
    TOKENS.forEach(tok => {
      const p = prices[tok.mint];
      const usd    = p?.usdPrice;
      const change = p?.priceChange24h;
      const pos    = change == null ? null : change >= 0;
      const isActive = tok.mint === selectedMint;

      const card = el('div', {
        style: `flex-shrink:0;border-radius:10px;padding:8px 12px;cursor:pointer;min-width:90px;` +
          `background:${isActive ? acc + '22' : (dark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.05)')};` +
          `border:1.5px solid ${isActive ? acc : 'transparent'};transition:border 0.15s`
      });

      const symLine = el('div', { style: `font-size:12px;font-weight:700;opacity:${isActive?1:0.85}` }, tok.symbol);
      const priceLine = el('div', { style: `font-size:13px;font-weight:600;margin-top:2px;` }, usd != null ? fmt(usd, tok.symbol) : '…');
      const changeLine = el('div', {
        style: `font-size:11px;font-weight:600;margin-top:2px;color:${pos==null?text:pos?up:down}`
      }, change != null ? fmtChange(change) : '—');

      card.append(symLine, priceLine, changeLine);
      card.onclick = () => {
        selectedMint = tok.mint;
        ctx.setState({ selectedMint });
        renderCards();
        const t = TOKENS.find(t => t.mint === selectedMint);
        chartTitle.textContent = `${t.symbol} / USD`;
        ctx.emit('symbol', t.symbol);
        loadChart();
      };
      tokenRow.appendChild(card);
    });
  }

  // ── Fetch prices ──────────────────────────────────────────────────────────
  async function fetchPrices() {
    const ids = TOKENS.map(t => t.mint).join(',');
    const res = await ctx.data.http({ url: `https://lite-api.jup.ag/price/v3?ids=${ids}`, cacheSeconds: 20 });
    if (res.status !== 200) return;
    prices = res.data || {};
    renderCards();
  }

  // ── Chart drawing ─────────────────────────────────────────────────────────
  let candles = [];
  let chartLoading = false;

  async function loadChart() {
    const tok = TOKENS.find(t => t.mint === selectedMint) || TOKENS[0];
    chartTitle.textContent = `${tok.symbol} / USD`;
    chartMsg.textContent = 'Loading chart…';
    chartMsg.style.display = 'flex';
    candles = [];

    const iv = DATAPI_INTERVALS[selectedInterval] || '1_DAY';
    const to = Date.now();
    const limit = selectedInterval === '1h' ? 120 : selectedInterval === '4h' ? 120 : 90;
    const url = `https://datapi.jup.ag/v2/charts/${selectedMint}?interval=${iv}&to=${to}&candles=${limit}&type=price`;

    const res = await ctx.data.http({ url, cacheSeconds: 30 });
    if (res.status !== 200) { chartMsg.textContent = `Chart unavailable (${res.status})`; return; }
    candles = (res.data?.candles || []).filter(c => c.time && c.close);
    if (!candles.length) { chartMsg.textContent = 'No chart data'; return; }
    chartMsg.style.display = 'none';
    drawChart();
  }

  function drawChart() {
    if (!candles.length) return;

    const dpr = window.devicePixelRatio || 1;
    const W = chartWrap.clientWidth;
    const H = chartWrap.clientHeight;
    canvas.width  = W * dpr;
    canvas.height = H * dpr;
    canvas.style.width  = W + 'px';
    canvas.style.height = H + 'px';

    const ctx2 = canvas.getContext('2d');
    ctx2.scale(dpr, dpr);
    ctx2.clearRect(0, 0, W, H);

    const PAD = { top: 18, right: 60, bottom: 28, left: 10 };
    const cw = W - PAD.left - PAD.right;
    const ch = H - PAD.top  - PAD.bottom;

    const highs  = candles.map(c => c.high);
    const lows   = candles.map(c => c.low);
    let minP = Math.min(...lows);
    let maxP = Math.max(...highs);
    const pad = (maxP - minP) * 0.06 || maxP * 0.02;
    minP -= pad; maxP += pad;
    const range = maxP - minP || 1;

    const n = candles.length;
    const barW = Math.max(2, Math.floor(cw / n) - 1);
    const step = cw / n;

    function toX(i) { return PAD.left + i * step + step / 2; }
    function toY(v) { return PAD.top + ch * (1 - (v - minP) / range); }

    // Grid lines + Y labels
    ctx2.strokeStyle = grid;
    ctx2.lineWidth = 0.5;
    const ticks = 5;
    for (let i = 0; i <= ticks; i++) {
      const v = minP + (range * i) / ticks;
      const y = toY(v);
      ctx2.beginPath(); ctx2.moveTo(PAD.left, y); ctx2.lineTo(W - PAD.right, y); ctx2.stroke();
      ctx2.fillStyle = text;
      ctx2.globalAlpha = 0.45;
      ctx2.font = '10px system-ui';
      ctx2.textAlign = 'left';
      const tok = TOKENS.find(t => t.mint === selectedMint);
      const label = v < 0.0001 ? v.toExponential(2) : v < 1 ? v.toFixed(4) : v < 100 ? v.toFixed(2) : v.toFixed(1);
      ctx2.fillText(label, W - PAD.right + 4, y + 3);
      ctx2.globalAlpha = 1;
    }

    // X-axis labels (sparse)
    const xLabelStep = Math.max(1, Math.floor(n / 6));
    ctx2.textAlign = 'center';
    ctx2.font = '10px system-ui';
    ctx2.fillStyle = text;
    ctx2.globalAlpha = 0.45;
    for (let i = 0; i < n; i += xLabelStep) {
      const d = new Date(candles[i].time * 1000);
      const lbl = selectedInterval === '1h' || selectedInterval === '4h'
        ? d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
        : d.toLocaleString('en-US', { month: 'short', day: 'numeric' });
      ctx2.fillText(lbl, toX(i), H - PAD.bottom + 12);
    }
    ctx2.globalAlpha = 1;

    // Candlesticks
    for (let i = 0; i < n; i++) {
      const c = candles[i];
      const bull = c.close >= c.open;
      const color = bull ? up : down;
      const x = toX(i);
      const oY = toY(c.open);
      const cY = toY(c.close);
      const hY = toY(c.high);
      const lY = toY(c.low);

      // Wick
      ctx2.strokeStyle = color;
      ctx2.lineWidth = 1;
      ctx2.beginPath(); ctx2.moveTo(x, hY); ctx2.lineTo(x, lY); ctx2.stroke();

      // Body
      const bodyTop    = Math.min(oY, cY);
      const bodyHeight = Math.max(1, Math.abs(cY - oY));
      ctx2.fillStyle = color;
      ctx2.fillRect(x - barW / 2, bodyTop, barW, bodyHeight);
    }

    // Last close line
    const last = candles[candles.length - 1].close;
    const ly = toY(last);
    ctx2.setLineDash([4, 3]);
    ctx2.strokeStyle = acc;
    ctx2.lineWidth = 1;
    ctx2.beginPath(); ctx2.moveTo(PAD.left, ly); ctx2.lineTo(W - PAD.right, ly); ctx2.stroke();
    ctx2.setLineDash([]);

    // Last price label on right axis
    ctx2.fillStyle = acc;
    ctx2.globalAlpha = 1;
    ctx2.font = 'bold 10px system-ui';
    ctx2.textAlign = 'left';
    const tokSym = TOKENS.find(t => t.mint === selectedMint)?.symbol;
    const lastLabel = last < 0.0001 ? last.toExponential(2) : last < 1 ? last.toFixed(4) : last < 100 ? last.toFixed(2) : last.toFixed(1);
    ctx2.fillText(lastLabel, W - PAD.right + 4, ly + 3);
  }

  // ── Resize observer ───────────────────────────────────────────────────────
  const ro = new ResizeObserver(() => { if (candles.length) drawChart(); });
  ro.observe(chartWrap);
  ctx.onCleanup(() => ro.disconnect());

  // ── Polling ───────────────────────────────────────────────────────────────
  await fetchPrices();
  await loadChart();

  const pollInterval = setInterval(fetchPrices, 20000);
  ctx.onCleanup(() => clearInterval(pollInterval));

  // ── Theme change ──────────────────────────────────────────────────────────
  ctx.onThemeChange(() => { if (candles.length) drawChart(); });
}
