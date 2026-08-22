
import { createChart, CrosshairMode, LineStyle } from 'https://esm.sh/lightweight-charts@4';

export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Token registry ──────────────────────────────────────────────────────────
  const TOKENS = [
    { symbol: 'SOL',  mint: 'So11111111111111111111111111111111111111112',  decimals: 9,  usdcIn: true  },
    { symbol: 'JUP',  mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', decimals: 6,  usdcIn: true  },
    { symbol: 'BONK', mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', decimals: 5,  usdcIn: false },
    { symbol: 'USDC', mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', decimals: 6,  usdcIn: false },
    { symbol: 'USDT', mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', decimals: 6,  usdcIn: false },
  ];
  const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

  const INTERVALS = [
    { label: '1h',  token: '1_HOUR'  },
    { label: '4h',  token: '4_HOUR'  },
    { label: '1D',  token: '1_DAY'   },
    { label: '1W',  token: '1_WEEK'  },
  ];

  const QUOTE_SIZES = [
    { label: '$100',   usd: 100 },
    { label: '$1k',    usd: 1_000 },
    { label: '$10k',   usd: 10_000 },
    { label: '$100k',  usd: 100_000 },
  ];

  let selectedIdx  = +(ctx.state.selectedIdx  ?? 0);
  let intervalIdx  = +(ctx.state.intervalIdx  ?? 0);
  let prices       = {};
  let priceChanges = {};
  let chartInst    = null;
  let candleSeries = null;
  let refLine      = null;
  let pollTimer    = null;
  let quoteTimer   = null;

  // ── Root layout ─────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    background:${colors.background};color:${colors.text};
    font-family:system-ui,sans-serif;display:flex;flex-direction:column;
    height:100%;overflow:hidden;box-sizing:border-box;`;

  ctx.mount.innerHTML = `
    <style>
      .jd-cards { display:flex;gap:8px;padding:10px 12px 6px;overflow-x:auto;flex-shrink:0; }
      .jd-card  { flex:0 0 auto;min-width:88px;padding:8px 10px;border-radius:8px;
                  cursor:pointer;border:2px solid transparent;transition:border-color .15s,background .15s;
                  background:${dark?'#ffffff0f':'#0000000a'}; }
      .jd-card:hover { background:${dark?'#ffffff1a':'#00000015'}; }
      .jd-card.active{ border-color:${colors.accent}; }
      .jd-sym   { font-size:12px;font-weight:700;opacity:.7;letter-spacing:.05em; }
      .jd-price { font-size:14px;font-weight:600;margin-top:2px; }
      .jd-chg   { font-size:11px;margin-top:1px; }
      .jd-chg.up   { color:${colors.up}; }
      .jd-chg.down { color:${colors.down}; }

      .jd-chart-wrap { flex:1;min-height:0;display:flex;flex-direction:column;padding:0 12px 4px; }
      .jd-chart-hdr  { display:flex;align-items:center;gap:8px;margin-bottom:4px;flex-shrink:0; }
      .jd-chart-title{ font-size:13px;font-weight:600;flex:1; }
      .jd-iv-btn { padding:3px 9px;border-radius:5px;font-size:11px;cursor:pointer;
                   border:1px solid ${dark?'#fff3':'#0003'};background:transparent;color:${colors.text};
                   transition:background .12s; }
      .jd-iv-btn:hover  { background:${dark?'#fff2':'#0001'}; }
      .jd-iv-btn.active { background:${colors.accent};border-color:${colors.accent};color:#fff; }
      #jd-chart { flex:1;min-height:0;border-radius:8px;overflow:hidden; }

      /* ── Swap quotes panel ─────────────────────────────────────────── */
      .jd-swap-wrap { flex-shrink:0;padding:0 12px 10px; }
      .jd-swap-hdr  { font-size:11px;font-weight:600;opacity:.55;letter-spacing:.06em;
                      text-transform:uppercase;margin-bottom:6px; }
      .jd-swap-grid { display:grid;grid-template-columns:repeat(4,1fr);gap:6px; }
      .jd-sq-card   { border-radius:7px;padding:7px 8px;
                      background:${dark?'#ffffff0c':'#00000009'};
                      border:1px solid ${dark?'#fff1':'#0001'}; }
      .jd-sq-size   { font-size:11px;font-weight:700;opacity:.6; }
      .jd-sq-impact { font-size:13px;font-weight:600;margin-top:2px; }
      .jd-sq-route  { font-size:10px;opacity:.45;margin-top:2px;white-space:nowrap;
                      overflow:hidden;text-overflow:ellipsis; }
      .jd-sq-na     { font-size:12px;opacity:.35; }
      .impact-tiny   { color:${colors.up}; }
      .impact-small  { color:${colors.up}; }
      .impact-medium { color:#f0a500; }
      .impact-large  { color:${colors.down}; }
      .impact-huge   { color:${colors.down}; }
    </style>

    <div class="jd-cards" id="jd-cards"></div>

    <div class="jd-chart-wrap">
      <div class="jd-chart-hdr">
        <div class="jd-chart-title" id="jd-chart-title">SOL / USD</div>
        <div id="jd-iv-btns" style="display:flex;gap:4px;"></div>
      </div>
      <div id="jd-chart"></div>
    </div>

    <div class="jd-swap-wrap">
      <div class="jd-swap-hdr">Swap simulation: token → USDC  (price impact)</div>
      <div class="jd-swap-grid" id="jd-swap-grid">
        ${QUOTE_SIZES.map(q => `
          <div class="jd-sq-card" id="sq-${q.usd}">
            <div class="jd-sq-size">${q.label}</div>
            <div class="jd-sq-impact jd-sq-na">—</div>
          </div>`).join('')}
      </div>
    </div>`;

  // ── Build card elements ──────────────────────────────────────────────────────
  const cardsEl = ctx.mount.querySelector('#jd-cards');
  TOKENS.forEach((t, i) => {
    const c = document.createElement('div');
    c.className = 'jd-card' + (i === selectedIdx ? ' active' : '');
    c.dataset.idx = i;
    c.innerHTML = `
      <div class="jd-sym">${t.symbol}</div>
      <div class="jd-price" id="price-${i}">…</div>
      <div class="jd-chg"  id="chg-${i}">—</div>`;
    c.addEventListener('click', () => selectToken(i));
    cardsEl.appendChild(c);
  });

  // ── Build interval buttons ───────────────────────────────────────────────────
  const ivBtnsEl = ctx.mount.querySelector('#jd-iv-btns');
  INTERVALS.forEach((iv, i) => {
    const b = document.createElement('button');
    b.className = 'jd-iv-btn' + (i === intervalIdx ? ' active' : '');
    b.textContent = iv.label;
    b.addEventListener('click', () => selectInterval(i));
    ivBtnsEl.appendChild(b);
  });

  // ── Build chart ─────────────────────────────────────────────────────────────
  const chartDiv = ctx.mount.querySelector('#jd-chart');
  chartInst = createChart(chartDiv, chartOptions());
  candleSeries = chartInst.addCandlestickSeries({
    upColor: colors.up, downColor: colors.down,
    borderUpColor: colors.up, borderDownColor: colors.down,
    wickUpColor: colors.up, wickDownColor: colors.down,
  });
  refLine = chartInst.addLineSeries({
    color: colors.accent + '88', lineWidth: 1, lineStyle: LineStyle.Dashed,
    lastValueVisible: true, priceLineVisible: false, crosshairMarkerVisible: false,
  });

  const ro = new ResizeObserver(() => {
    chartInst && chartInst.applyOptions({ width: chartDiv.clientWidth, height: chartDiv.clientHeight });
  });
  ro.observe(chartDiv);
  ctx.onCleanup(() => { ro.disconnect(); chartInst?.remove(); clearInterval(pollTimer); clearTimeout(quoteTimer); });

  // ── Fetch prices ─────────────────────────────────────────────────────────────
  async function fetchPrices() {
    const mints = TOKENS.map(t => t.mint).join(',');
    const r = await ctx.data.http({ url: `https://lite-api.jup.ag/price/v3?ids=${mints}`, cacheSeconds: 15 });
    if (r.status !== 200) return;
    const data = r.data;
    TOKENS.forEach((t, i) => {
      const info = data[t.mint];
      if (!info) return;
      const p  = info.usdPrice ?? 0;
      const c24 = info.priceChange24h ?? null;
      prices[t.mint]       = p;
      priceChanges[t.mint] = c24;
      const pEl = ctx.mount.querySelector(`#price-${i}`);
      const cEl = ctx.mount.querySelector(`#chg-${i}`);
      if (!pEl) return;
      pEl.textContent = fmtPrice(p);
      if (c24 !== null) {
        const up = c24 >= 0;
        cEl.textContent = (up ? '+' : '') + c24.toFixed(2) + '%';
        cEl.className   = 'jd-chg ' + (up ? 'up' : 'down');
      } else {
        cEl.textContent = '—';
        cEl.className   = 'jd-chg';
      }
    });
  }

  // ── Fetch candles ─────────────────────────────────────────────────────────────
  async function fetchCandles() {
    const tok = TOKENS[selectedIdx];
    const iv  = INTERVALS[intervalIdx];
    const url = `https://datapi.jup.ag/v2/charts/${tok.mint}?interval=${iv.token}&to=${Date.now()}&candles=200&type=price`;
    const r   = await ctx.data.http({ url });
    if (r.status !== 200 || !r.data?.candles?.length) return;
    const candles = r.data.candles.map(c => ({
      time:  c.time,
      open:  c.open,
      high:  c.high,
      low:   c.low,
      close: c.close,
    }));
    candleSeries.setData(candles);
    const last = candles[candles.length - 1].close;
    refLine.setData(candles.map(c => ({ time: c.time, value: last })));
    chartInst.timeScale().fitContent();
    ctx.mount.querySelector('#jd-chart-title').textContent = `${tok.symbol} / USD`;
  }

  // ── Fetch swap quotes ─────────────────────────────────────────────────────────
  async function fetchQuotes() {
    const tok = TOKENS[selectedIdx];
    const hdr = ctx.mount.querySelector('.jd-swap-hdr');
    // Reset grid
    QUOTE_SIZES.forEach(q => {
      const card = ctx.mount.querySelector(`#sq-${q.usd}`);
      if (!card) return;
      const imp = card.querySelector('.jd-sq-impact');
      imp.textContent = '…';
      imp.className   = 'jd-sq-impact';
      const rt = card.querySelector('.jd-sq-route');
      if (rt) rt.remove();
    });

    // If selected token is USDC or USDT, swap the direction (they ARE USDC/USDT)
    const isStable = (tok.mint === USDC_MINT || tok.symbol === 'USDT');
    if (isStable) {
      hdr.textContent = `Swap simulation: USDC → ${tok.symbol}  (price impact)`;
    } else {
      hdr.textContent = `Swap simulation: ${tok.symbol} → USDC  (price impact)`;
    }

    const tokenPrice = prices[tok.mint] ?? 0;

    await Promise.allSettled(QUOTE_SIZES.map(async q => {
      const card = ctx.mount.querySelector(`#sq-${q.usd}`);
      if (!card) return;
      const impEl = card.querySelector('.jd-sq-impact');

      let inputMint, outputMint, amount;
      if (isStable) {
        // USDC→token: input USDC, amount in USDC decimals (6)
        inputMint  = USDC_MINT;
        outputMint = tok.mint;
        amount     = Math.round(q.usd * 1e6);
      } else {
        // token→USDC: convert USD amount to token units
        if (!tokenPrice) { impEl.textContent = 'n/a'; return; }
        inputMint  = tok.mint;
        outputMint = USDC_MINT;
        const tokenAmt = q.usd / tokenPrice;
        amount = Math.round(tokenAmt * Math.pow(10, tok.decimals));
      }

      const url = `https://lite-api.jup.ag/swap/v1/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amount}&slippageBps=50`;
      const r   = await ctx.data.http({ url });
      if (r.status !== 200 || !r.data) {
        impEl.textContent = 'err';
        return;
      }
      const impact = parseFloat(r.data.priceImpactPct ?? '0') * 100; // convert fraction→%
      const route  = (r.data.routePlan?.[0]?.swapInfo?.label) ?? '';

      impEl.textContent = impact < 0.0001 ? '<0.001%' : impact.toFixed(3) + '%';
      impEl.className   = 'jd-sq-impact ' + impactClass(impact);

      // Route label
      if (route) {
        let rt = card.querySelector('.jd-sq-route');
        if (!rt) { rt = document.createElement('div'); rt.className = 'jd-sq-route'; card.appendChild(rt); }
        rt.textContent = route;
      }
    }));
  }

  // ── Helpers ──────────────────────────────────────────────────────────────────
  function impactClass(pct) {
    if (pct < 0.01)  return 'impact-tiny';
    if (pct < 0.1)   return 'impact-small';
    if (pct < 0.5)   return 'impact-medium';
    if (pct < 1)     return 'impact-large';
    return 'impact-huge';
  }

  function fmtPrice(p) {
    if (!p) return '—';
    if (p >= 1)     return '$' + p.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
    if (p >= 0.001) return '$' + p.toFixed(6);
    return '$' + p.toExponential(3);
  }

  function chartOptions() {
    return {
      width: chartDiv.clientWidth, height: chartDiv.clientHeight || 200,
      layout: { background: { color: 'transparent' }, textColor: colors.text },
      grid:   { vertLines: { color: colors.grid }, horzLines: { color: colors.grid } },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: colors.grid },
      timeScale: { borderColor: colors.grid, timeVisible: true },
      handleScroll: true, handleScale: true,
    };
  }

  // ── Token selection ──────────────────────────────────────────────────────────
  function selectToken(i) {
    ctx.mount.querySelectorAll('.jd-card').forEach((c, j) =>
      c.classList.toggle('active', j === i));
    selectedIdx = i;
    ctx.setState({ selectedIdx });
    ctx.emit('symbol', TOKENS[i].symbol);
    fetchCandles();
    scheduleQuotes();
  }

  function selectInterval(i) {
    ctx.mount.querySelectorAll('.jd-iv-btn').forEach((b, j) =>
      b.classList.toggle('active', j === i));
    intervalIdx = i;
    ctx.setState({ intervalIdx });
    fetchCandles();
  }

  let quoteDebounce = null;
  function scheduleQuotes() {
    clearTimeout(quoteDebounce);
    quoteDebounce = setTimeout(fetchQuotes, 80);
  }

  // ── Initial load ──────────────────────────────────────────────────────────────
  ctx.mount.querySelector('#jd-chart-title').textContent = `${TOKENS[selectedIdx].symbol} / USD`;
  await Promise.all([fetchPrices(), fetchCandles()]);
  fetchQuotes();

  // ── Polling ────────────────────────────────────────────────────────────────────
  pollTimer = setInterval(async () => {
    await fetchPrices();
    fetchQuotes();
  }, 20_000);

  ctx.onResume(() => { fetchPrices(); fetchCandles(); fetchQuotes(); });
}
