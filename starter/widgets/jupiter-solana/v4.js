
import { createChart, CrosshairMode, LineStyle } from 'https://esm.sh/lightweight-charts@4';

// ── Token registry ─────────────────────────────────────────────────────────
const DEFAULT_TOKENS = [
  { symbol: 'SOL',  mint: 'So11111111111111111111111111111111111111112',  logoURI: 'https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/So11111111111111111111111111111111111111112/logo.png' },
  { symbol: 'JUP',  mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', logoURI: 'https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN/logo.png' },
  { symbol: 'BONK', mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', logoURI: 'https://arweave.net/hQiPZOsRZXGXBJd_82PhVdlM_hACsT_q6wqwf5cSY7I' },
  { symbol: 'USDC', mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', logoURI: 'https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v/logo.png' },
  { symbol: 'USDT', mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', logoURI: 'https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB/logo.png' },
];
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const PRICE_API = 'https://lite-api.jup.ag/price/v3';
const CHART_API = 'https://datapi.jup.ag/v2/charts';
const TOKEN_SEARCH = 'https://lite-api.jup.ag/tokens/v2/search';
const QUOTE_API = 'https://lite-api.jup.ag/ultra/v1/order';

const INTERVALS = [
  { label: '1h', token: '1_HOUR' },
  { label: '4h', token: '4_HOUR' },
  { label: '1D', token: '1_DAY' },
  { label: '1W', token: '1_WEEK' },
];

// Swap sizes in USD for the impact curve
const QUOTE_SIZES_USD = [100, 500, 1000, 2500, 5000, 10000, 25000, 50000, 100000];

export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Restore persisted state ───────────────────────────────────────────────
  const saved = ctx.state || {};
  let tokens = [...DEFAULT_TOKENS];
  if (Array.isArray(saved.customTokens)) {
    for (const t of saved.customTokens) {
      if (!tokens.find(x => x.mint === t.mint)) tokens.push(t);
    }
  }
  let selectedMint = saved.selectedMint || tokens[0].mint;
  let selectedInterval = saved.selectedInterval || '1h';
  if (!tokens.find(t => t.mint === selectedMint)) selectedMint = tokens[0].mint;

  // ── Root layout ───────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};display:flex;flex-direction:column;height:100%;overflow:hidden;box-sizing:border-box;`;

  ctx.mount.innerHTML = `
    <style>
      .jd-cards { display:flex;gap:8px;padding:10px 12px 6px;overflow-x:auto;flex-shrink:0; }
      .jd-cards::-webkit-scrollbar { height:4px; }
      .jd-cards::-webkit-scrollbar-thumb { background:${colors.grid};border-radius:2px; }
      .jd-card {
        min-width:120px;flex:1 0 120px;border-radius:10px;padding:10px 12px;cursor:pointer;
        background:${dark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.04)'};
        border:1.5px solid transparent;transition:border-color .15s;user-select:none;
      }
      .jd-card.active { border-color:${colors.accent}; }
      .jd-card:hover:not(.active) { border-color:${colors.grid}; }
      .jd-card-header { display:flex;align-items:center;gap:6px;margin-bottom:6px; }
      .jd-card-icon { width:22px;height:22px;border-radius:50%;object-fit:cover; }
      .jd-card-sym { font-weight:700;font-size:13px; }
      .jd-card-price { font-size:14px;font-weight:600;margin-bottom:2px; }
      .jd-card-chg { font-size:11px;font-weight:600; }
      .jd-chart-area { flex:1;display:flex;flex-direction:column;min-height:0;padding:0 12px 6px; }
      .jd-chart-header { display:flex;align-items:center;justify-content:space-between;margin-bottom:6px; }
      .jd-chart-title { font-size:14px;font-weight:700; }
      .jd-interval-btns { display:flex;gap:4px; }
      .jd-ibtn {
        padding:3px 10px;border-radius:6px;border:none;cursor:pointer;font-size:12px;font-weight:600;
        background:${dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.07)'};
        color:${colors.text};transition:background .15s,color .15s;
      }
      .jd-ibtn.active { background:${colors.accent};color:#fff; }
      .jd-chart-wrap { flex:1;min-height:0;border-radius:10px;overflow:hidden; }
      .jd-impact-area { flex-shrink:0;padding:4px 12px 10px; }
      .jd-impact-title { font-size:12px;font-weight:700;color:${colors.text};opacity:.7;margin-bottom:6px; }
      .jd-impact-chart { position:relative;background:${dark ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.03)'};border-radius:10px;overflow:hidden; }
      .jd-impact-msg { font-size:11px;opacity:.5;padding:6px 0; }
      .jd-add-area { display:flex;gap:6px;padding:4px 12px 8px;flex-shrink:0; }
      .jd-add-input {
        flex:1;padding:6px 10px;border-radius:8px;border:1px solid ${colors.grid};
        background:${dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.04)'};
        color:${colors.text};font-size:12px;outline:none;
      }
      .jd-add-btn {
        padding:6px 14px;border-radius:8px;border:none;cursor:pointer;font-size:12px;font-weight:700;
        background:${colors.accent};color:#fff;
      }
      .jd-add-err { font-size:11px;color:#f87171;padding:2px 12px;flex-shrink:0; }
    </style>
    <div class="jd-cards" id="jd-cards"></div>
    <div class="jd-chart-area">
      <div class="jd-chart-header">
        <span class="jd-chart-title" id="jd-chart-title">SOL/USD</span>
        <div class="jd-interval-btns" id="jd-ibtns"></div>
      </div>
      <div class="jd-chart-wrap" id="jd-chart-wrap"></div>
    </div>
    <div class="jd-impact-area">
      <div class="jd-impact-title">SWAP DEPTH — price impact vs. size (vs USDC)</div>
      <div class="jd-impact-chart" id="jd-impact-chart"><canvas id="jd-impact-canvas"></canvas></div>
      <div class="jd-impact-msg" id="jd-impact-msg"></div>
    </div>
    <div class="jd-add-area">
      <input class="jd-add-input" id="jd-add-input" placeholder="Paste token mint address…" autocomplete="off" spellcheck="false"/>
      <button class="jd-add-btn" id="jd-add-btn">Add</button>
    </div>
    <div class="jd-add-err" id="jd-add-err"></div>
  `;

  const cardsEl   = ctx.mount.querySelector('#jd-cards');
  const chartWrap = ctx.mount.querySelector('#jd-chart-wrap');
  const chartTitle= ctx.mount.querySelector('#jd-chart-title');
  const ibtnsCont = ctx.mount.querySelector('#jd-ibtns');
  const impactChart= ctx.mount.querySelector('#jd-impact-chart');
  const impactCanvas= ctx.mount.querySelector('#jd-impact-canvas');
  const impactMsg = ctx.mount.querySelector('#jd-impact-msg');
  const addInput  = ctx.mount.querySelector('#jd-add-input');
  const addBtn    = ctx.mount.querySelector('#jd-add-btn');
  const addErr    = ctx.mount.querySelector('#jd-add-err');

  // ── Price state ───────────────────────────────────────────────────────────
  let prices = {};  // mint -> { usdPrice, priceChange24h }

  // ── Build interval buttons ─────────────────────────────────────────────────
  INTERVALS.forEach(iv => {
    const b = document.createElement('button');
    b.className = 'jd-ibtn' + (iv.label === selectedInterval ? ' active' : '');
    b.textContent = iv.label;
    b.onclick = () => {
      selectedInterval = iv.label;
      ctx.setState({ selectedInterval });
      ibtnsCont.querySelectorAll('.jd-ibtn').forEach(x => x.classList.toggle('active', x.textContent === iv.label));
      loadChart();
    };
    ibtnsCont.appendChild(b);
  });

  // ── Price cards ────────────────────────────────────────────────────────────
  function renderCards() {
    cardsEl.innerHTML = '';
    tokens.forEach(tok => {
      const p = prices[tok.mint];
      const price = p?.usdPrice;
      const chg   = p?.priceChange24h;
      const card  = document.createElement('div');
      card.className = 'jd-card' + (tok.mint === selectedMint ? ' active' : '');
      card.innerHTML = `
        <div class="jd-card-header">
          <img class="jd-card-icon" src="${ctx.image(tok.logoURI || '')}" onerror="this.style.display='none'"/>
          <span class="jd-card-sym">${tok.symbol}</span>
        </div>
        <div class="jd-card-price">${price != null ? formatPrice(price) : '—'}</div>
        <div class="jd-card-chg" style="color:${chg == null ? colors.text : chg >= 0 ? colors.up : colors.down}">
          ${chg != null ? (chg >= 0 ? '+' : '') + chg.toFixed(2) + '%' : '—'}
        </div>`;
      card.onclick = () => {
        selectedMint = tok.mint;
        ctx.setState({ selectedMint });
        ctx.emit('symbol', tok.symbol);
        renderCards();
        updateChartTitle();
        loadChart();
        loadImpactCurve();
      };
      cardsEl.appendChild(card);
    });
  }

  function formatPrice(p) {
    if (p >= 1000) return '$' + p.toLocaleString(undefined, { maximumFractionDigits: 2 });
    if (p >= 1)    return '$' + p.toFixed(4);
    if (p >= 0.01) return '$' + p.toFixed(6);
    return '$' + p.toExponential(3);
  }

  function updateChartTitle() {
    const tok = tokens.find(t => t.mint === selectedMint);
    chartTitle.textContent = tok ? `${tok.symbol} / USD` : 'Chart';
  }
  updateChartTitle();

  // ── Lightweight chart ──────────────────────────────────────────────────────
  chartWrap.innerHTML = '<div style="color:' + colors.text + ';opacity:.4;padding:20px;font-size:13px">Loading chart…</div>';
  let lwChart = null;
  let candleSeries = null;
  let priceLine = null;

  function buildLWChart() {
    if (lwChart) { lwChart.remove(); lwChart = null; }
    const w = chartWrap.clientWidth  || 400;
    const h = chartWrap.clientHeight || 260;
    lwChart = createChart(chartWrap, {
      width: w, height: h,
      layout: { background: { color: 'transparent' }, textColor: colors.text },
      grid: { vertLines: { color: colors.grid + '44' }, horzLines: { color: colors.grid + '44' } },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: colors.grid },
      timeScale: { borderColor: colors.grid, timeVisible: true },
      handleScroll: true, handleScale: true,
    });
    candleSeries = lwChart.addCandlestickSeries({
      upColor: colors.up, downColor: colors.down,
      borderUpColor: colors.up, borderDownColor: colors.down,
      wickUpColor: colors.up, wickDownColor: colors.down,
    });
    return lwChart;
  }

  async function loadChart() {
    const tok = tokens.find(t => t.mint === selectedMint);
    if (!tok) return;
    updateChartTitle();
    chartWrap.innerHTML = '<div style="color:' + colors.text + ';opacity:.4;padding:20px;font-size:13px">Loading…</div>';
    lwChart = null;

    const ivToken = INTERVALS.find(x => x.label === selectedInterval)?.token || '1_HOUR';
    const limit = 200;
    const url = `${CHART_API}/${tok.mint}?interval=${ivToken}&to=${Date.now()}&candles=${limit}&type=price`;
    const res = await ctx.data.http({ url, cacheSeconds: 60 });
    if (res.status !== 200) {
      chartWrap.innerHTML = `<div style="color:${colors.down};padding:16px;font-size:13px">Chart error ${res.status}</div>`;
      return;
    }
    const candles = res.data?.candles;
    if (!candles || candles.length === 0) {
      chartWrap.innerHTML = `<div style="color:${colors.text};opacity:.4;padding:16px;font-size:13px">No chart data</div>`;
      return;
    }
    chartWrap.innerHTML = '';
    buildLWChart();
    const data = candles.map(c => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close }))
      .sort((a, b) => a.time - b.time);
    candleSeries.setData(data);

    // Mark latest close
    const last = data[data.length - 1];
    if (priceLine) { try { candleSeries.removePriceLine(priceLine); } catch(_){} }
    priceLine = candleSeries.createPriceLine({
      price: last.close,
      color: colors.accent,
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      axisLabelVisible: true,
      title: '',
    });
    lwChart.timeScale().fitContent();
  }

  // ── Resize ─────────────────────────────────────────────────────────────────
  const ro = new ResizeObserver(() => {
    if (lwChart) lwChart.applyOptions({ width: chartWrap.clientWidth, height: chartWrap.clientHeight });
    if (impactData.length) drawImpactCurve(impactData);
  });
  ro.observe(chartWrap);
  ro.observe(impactChart);
  ctx.onCleanup(() => ro.disconnect());

  // ── Price impact curve ─────────────────────────────────────────────────────
  let impactData = [];
  let impactLoading = false;

  async function getQuoteImpact(inputMint, outputMint, amountUsd, tokenPrice) {
    // Convert USD → lamports/atomic units. For USDC (6 decimals) input:
    // We always swap FROM USDC to the selected token.
    const usdcDecimals = 6;
    const amountAtomic = Math.round(amountUsd * Math.pow(10, usdcDecimals));
    const url = `${QUOTE_API}?inputMint=${outputMint}&outputMint=${inputMint}&amount=${amountAtomic}&swapMode=ExactIn`;
    const res = await ctx.data.http({ url, cacheSeconds: 30, timeoutMs: 15000 });
    if (res.status !== 200) return null;
    // Jupiter Ultra order endpoint returns priceImpactPct as string decimal
    const pct = res.data?.priceImpactPct;
    if (pct == null) return null;
    return Math.abs(parseFloat(pct)) * 100; // convert to percentage
  }

  async function loadImpactCurve() {
    const tok = tokens.find(t => t.mint === selectedMint);
    if (!tok) return;
    // USDC vs USDC makes no sense
    if (tok.mint === USDC_MINT) {
      impactData = [];
      impactMsg.textContent = 'Select a non-USDC token for swap depth.';
      drawImpactCurve([]);
      return;
    }
    if (impactLoading) return;
    impactLoading = true;
    impactMsg.textContent = 'Fetching liquidity quotes…';
    impactChart.style.minHeight = '90px';

    const currentPrice = prices[tok.mint]?.usdPrice;

    // Fetch all sizes in parallel
    const results = await Promise.all(
      QUOTE_SIZES_USD.map(async size => {
        const impact = await getQuoteImpact(USDC_MINT, tok.mint, size, currentPrice);
        return { size, impact };
      })
    );

    impactData = results.filter(r => r.impact != null);
    impactLoading = false;

    if (impactData.length === 0) {
      impactMsg.textContent = 'Could not fetch swap quotes. Jupiter Ultra may require a connected wallet.';
      drawImpactCurve([]);
      return;
    }
    impactMsg.textContent = '';
    drawImpactCurve(impactData);
  }

  function drawImpactCurve(data) {
    const W = impactChart.clientWidth  || 400;
    const H = 130;
    impactChart.style.height = H + 'px';
    impactCanvas.width  = W;
    impactCanvas.height = H;
    const ctx2 = impactCanvas.getContext('2d');
    ctx2.clearRect(0, 0, W, H);

    if (!data || data.length < 2) {
      ctx2.fillStyle = colors.text + '44';
      ctx2.font = '12px system-ui,sans-serif';
      ctx2.textAlign = 'center';
      ctx2.fillText(data && data.length === 0 ? '' : 'Loading swap depth…', W / 2, H / 2);
      return;
    }

    const PAD = { l: 56, r: 18, t: 16, b: 34 };
    const gW = W - PAD.l - PAD.r;
    const gH = H - PAD.t - PAD.b;

    const maxImpact = Math.max(...data.map(d => d.impact), 1);
    const maxSize   = data[data.length - 1].size;

    const xScale = s => PAD.l + (Math.log10(s) - Math.log10(data[0].size)) / (Math.log10(maxSize) - Math.log10(data[0].size)) * gW;
    const yScale = i => PAD.t + gH - (i / maxImpact) * gH;

    // Grid lines
    ctx2.strokeStyle = colors.grid + '55';
    ctx2.lineWidth = 1;
    [0.25, 0.5, 0.75, 1].forEach(f => {
      const y = PAD.t + gH * (1 - f);
      ctx2.beginPath(); ctx2.moveTo(PAD.l, y); ctx2.lineTo(PAD.l + gW, y); ctx2.stroke();
    });

    // Axes
    ctx2.strokeStyle = colors.grid;
    ctx2.lineWidth = 1;
    ctx2.beginPath(); ctx2.moveTo(PAD.l, PAD.t); ctx2.lineTo(PAD.l, PAD.t + gH); ctx2.stroke();
    ctx2.beginPath(); ctx2.moveTo(PAD.l, PAD.t + gH); ctx2.lineTo(PAD.l + gW, PAD.t + gH); ctx2.stroke();

    // Fill under curve
    const grad = ctx2.createLinearGradient(0, PAD.t, 0, PAD.t + gH);
    grad.addColorStop(0, colors.down + 'cc');
    grad.addColorStop(1, colors.down + '11');
    ctx2.beginPath();
    ctx2.moveTo(xScale(data[0].size), PAD.t + gH);
    data.forEach(d => ctx2.lineTo(xScale(d.size), yScale(d.impact)));
    ctx2.lineTo(xScale(data[data.length - 1].size), PAD.t + gH);
    ctx2.closePath();
    ctx2.fillStyle = grad;
    ctx2.fill();

    // Curve line
    ctx2.beginPath();
    ctx2.strokeStyle = colors.down;
    ctx2.lineWidth = 2;
    data.forEach((d, i) => i === 0 ? ctx2.moveTo(xScale(d.size), yScale(d.impact)) : ctx2.lineTo(xScale(d.size), yScale(d.impact)));
    ctx2.stroke();

    // Dots
    data.forEach(d => {
      ctx2.beginPath();
      ctx2.arc(xScale(d.size), yScale(d.impact), 3, 0, Math.PI * 2);
      ctx2.fillStyle = colors.down;
      ctx2.fill();
    });

    // ── 1% crosshair ─────────────────────────────────────────────────────────
    if (maxImpact >= 1) {
      const y1 = yScale(1);
      ctx2.beginPath();
      ctx2.setLineDash([4, 4]);
      ctx2.strokeStyle = colors.accent;
      ctx2.lineWidth = 1.5;
      ctx2.moveTo(PAD.l, y1); ctx2.lineTo(PAD.l + gW, y1);
      ctx2.stroke();
      ctx2.setLineDash([]);

      // Find where curve crosses 1%
      let crossX = null;
      for (let i = 1; i < data.length; i++) {
        if (data[i - 1].impact <= 1 && data[i].impact >= 1) {
          const t = (1 - data[i - 1].impact) / (data[i].impact - data[i - 1].impact);
          const sz = data[i - 1].size + t * (data[i].size - data[i - 1].size);
          crossX = xScale(sz);
          // Vertical dashed line at crossing
          ctx2.beginPath();
          ctx2.setLineDash([3, 3]);
          ctx2.strokeStyle = colors.accent;
          ctx2.lineWidth = 1;
          ctx2.moveTo(crossX, PAD.t); ctx2.lineTo(crossX, PAD.t + gH);
          ctx2.stroke();
          ctx2.setLineDash([]);
          // Label the size
          ctx2.fillStyle = colors.accent;
          ctx2.font = 'bold 10px system-ui,sans-serif';
          ctx2.textAlign = 'center';
          const szFmt = sz >= 1000 ? '$' + (sz / 1000).toFixed(0) + 'k' : '$' + sz.toFixed(0);
          ctx2.fillText('1% @ ' + szFmt, crossX, PAD.t - 3);
          break;
        }
      }
      // 1% label on y-axis
      ctx2.fillStyle = colors.accent;
      ctx2.font = 'bold 10px system-ui,sans-serif';
      ctx2.textAlign = 'right';
      ctx2.fillText('1%', PAD.l - 4, y1 + 4);
    }

    // Y-axis labels (impact %)
    ctx2.fillStyle = colors.text + 'aa';
    ctx2.font = '10px system-ui,sans-serif';
    ctx2.textAlign = 'right';
    [0, 0.5, 1].forEach(f => {
      const impact = maxImpact * f;
      const y = yScale(impact);
      ctx2.fillText(impact.toFixed(1) + '%', PAD.l - 4, y + 4);
    });

    // X-axis labels (sizes)
    ctx2.textAlign = 'center';
    data.filter((_, i) => i % 2 === 0 || i === data.length - 1).forEach(d => {
      const x = xScale(d.size);
      const lbl = d.size >= 1000 ? '$' + (d.size / 1000).toFixed(0) + 'k' : '$' + d.size;
      ctx2.fillText(lbl, x, PAD.t + gH + 14);
    });
  }

  // ── Fetch prices ───────────────────────────────────────────────────────────
  async function fetchPrices() {
    const mints = tokens.map(t => t.mint).join(',');
    const res = await ctx.data.http({ url: `${PRICE_API}?ids=${mints}`, cacheSeconds: 20 });
    if (res.status === 200 && res.data) {
      prices = {};
      for (const [mint, d] of Object.entries(res.data)) {
        prices[mint] = { usdPrice: d.usdPrice, priceChange24h: d.priceChange24h ?? null };
      }
      renderCards();
    }
  }

  // ── Add custom token ───────────────────────────────────────────────────────
  async function addToken() {
    const raw = addInput.value.trim();
    if (!raw) return;
    addErr.textContent = '';
    if (tokens.find(t => t.mint === raw)) {
      addErr.textContent = 'Token already in list.'; return;
    }
    addBtn.disabled = true; addBtn.textContent = '…';
    try {
      // Resolve metadata
      const res = await ctx.data.http({ url: `${TOKEN_SEARCH}?query=${raw}`, timeoutMs: 10000 });
      let meta = null;
      if (res.status === 200 && Array.isArray(res.data)) {
        meta = res.data.find(t => t.address === raw || t.id === raw);
      }
      const symbol = meta?.symbol || raw.slice(0, 6) + '…';
      const logoURI = meta?.logoURI || meta?.icon || '';
      const tok = { symbol, mint: raw, logoURI };
      tokens.push(tok);
      const customTokens = tokens.slice(DEFAULT_TOKENS.length).map(({ symbol, mint, logoURI }) => ({ symbol, mint, logoURI }));
      ctx.setState({ customTokens });
      addInput.value = '';
      await fetchPrices();
      renderCards();
    } catch (e) {
      addErr.textContent = 'Could not resolve token: ' + e.message;
    } finally {
      addBtn.disabled = false; addBtn.textContent = 'Add';
    }
  }

  addBtn.onclick = addToken;
  addInput.addEventListener('keydown', e => { if (e.key === 'Enter') addToken(); });

  // ── Initial load ───────────────────────────────────────────────────────────
  renderCards();
  await fetchPrices();
  renderCards();
  await loadChart();
  loadImpactCurve();

  // ── Poll prices every 20s ──────────────────────────────────────────────────
  const priceTimer = setInterval(fetchPrices, 20000);
  ctx.onCleanup(() => clearInterval(priceTimer));

  ctx.onResume(() => { fetchPrices(); loadChart(); });
}
