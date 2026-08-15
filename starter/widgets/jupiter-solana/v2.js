
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Token definitions ────────────────────────────────────────────────────
  const TOKENS = [
    { symbol: 'SOL',  mint: 'So11111111111111111111111111111111111111112',  decimals: 9  },
    { symbol: 'JUP',  mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', decimals: 6  },
    { symbol: 'BONK', mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', decimals: 5  },
    { symbol: 'BTC',  mint: '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh', decimals: 8  },
    { symbol: 'ETH',  mint: '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs', decimals: 8  },
  ];
  const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

  const INTERVALS = [
    { label: '1H', token: '1_HOUR',  candles: 48  },
    { label: '4H', token: '4_HOUR',  candles: 60  },
    { label: '1D', token: '1_DAY',   candles: 60  },
    { label: '1W', token: '1_WEEK',  candles: 52  },
  ];

  const SWAP_AMOUNTS_USD = [100, 1_000, 10_000, 100_000];

  // ── State ────────────────────────────────────────────────────────────────
  let selectedIdx  = ctx.state.selectedIdx  ?? 0;
  let intervalIdx  = ctx.state.intervalIdx  ?? 0;
  let prices       = {};   // mint -> { usdPrice, change24h }
  let chartData    = [];
  let swapQuotes   = [];   // { amountUsd, outAmount, priceImpact, routes }
  let swapLoading  = false;

  // ── Root layout ──────────────────────────────────────────────────────────
  ctx.mount.innerHTML = '';
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};display:flex;flex-direction:column;height:100%;overflow:hidden;box-sizing:border-box;`;

  const root = document.createElement('div');
  root.style.cssText = `display:flex;flex-direction:column;height:100%;overflow:hidden;padding:12px;gap:10px;box-sizing:border-box;`;
  ctx.mount.appendChild(root);

  // Title
  const titleRow = document.createElement('div');
  titleRow.style.cssText = `font-size:13px;font-weight:700;letter-spacing:.05em;color:${colors.accent};text-transform:uppercase;flex-shrink:0;`;
  titleRow.textContent = '⚡ Jupiter Token Desk';
  root.appendChild(titleRow);

  // Token cards
  const cardsRow = document.createElement('div');
  cardsRow.style.cssText = `display:flex;gap:8px;flex-shrink:0;overflow-x:auto;padding-bottom:2px;`;
  root.appendChild(cardsRow);

  function renderCards() {
    cardsRow.innerHTML = '';
    TOKENS.forEach((t, i) => {
      const p = prices[t.mint] || {};
      const card = document.createElement('div');
      const sel = i === selectedIdx;
      card.style.cssText = `flex:1;min-width:88px;border-radius:10px;padding:10px 10px 8px;cursor:pointer;border:1.5px solid ${sel ? colors.accent : (dark ? '#333' : '#ddd')};background:${sel ? (dark ? '#1a2233' : '#eef4ff') : (dark ? '#141414' : '#f9f9f9')};transition:border .15s,background .15s;`;
      const chg = p.change24h ?? null;
      const chgColor = chg === null ? colors.text : chg >= 0 ? colors.up : colors.down;
      card.innerHTML = `
        <div style="font-size:11px;font-weight:700;color:${colors.accent}">${t.symbol}</div>
        <div style="font-size:13px;font-weight:700;margin-top:2px;">${p.usdPrice != null ? '$' + fmtPrice(p.usdPrice) : '…'}</div>
        <div style="font-size:10px;color:${chgColor};margin-top:2px;">${chg !== null ? (chg >= 0 ? '▲' : '▼') + ' ' + Math.abs(chg).toFixed(2) + '%' : '—'}</div>
      `;
      card.onclick = () => {
        selectedIdx = i;
        ctx.setState({ selectedIdx });
        ctx.emit('symbol', t.symbol);
        renderCards();
        refreshChart();
        refreshSwapQuotes();
      };
      cardsRow.appendChild(card);
    });
  }

  // Chart area
  const chartWrap = document.createElement('div');
  chartWrap.style.cssText = `flex:1;min-height:0;border-radius:10px;border:1px solid ${dark ? '#2a2a2a' : '#e5e5e5'};background:${dark ? '#111' : '#fff'};padding:10px 12px 8px;display:flex;flex-direction:column;gap:6px;overflow:hidden;`;
  root.appendChild(chartWrap);

  const chartHeader = document.createElement('div');
  chartHeader.style.cssText = `display:flex;align-items:center;justify-content:space-between;flex-shrink:0;`;
  chartWrap.appendChild(chartHeader);

  const chartTitle = document.createElement('div');
  chartTitle.style.cssText = `font-size:13px;font-weight:700;`;
  chartHeader.appendChild(chartTitle);

  const ivBtns = document.createElement('div');
  ivBtns.style.cssText = `display:flex;gap:4px;`;
  chartHeader.appendChild(ivBtns);
  INTERVALS.forEach((iv, i) => {
    const b = document.createElement('button');
    b.textContent = iv.label;
    b.dataset.idx = i;
    b.style.cssText = `padding:2px 8px;border-radius:6px;border:1px solid ${dark ? '#333' : '#ddd'};cursor:pointer;font-size:11px;font-weight:600;background:${i === intervalIdx ? colors.accent : 'transparent'};color:${i === intervalIdx ? '#fff' : colors.text};`;
    b.onclick = () => {
      intervalIdx = i;
      ctx.setState({ intervalIdx });
      ivBtns.querySelectorAll('button').forEach((bb, j) => {
        bb.style.background = j === intervalIdx ? colors.accent : 'transparent';
        bb.style.color = j === intervalIdx ? '#fff' : colors.text;
      });
      refreshChart();
    };
    ivBtns.appendChild(b);
  });

  const canvas = document.createElement('canvas');
  canvas.style.cssText = `flex:1;min-height:0;width:100%;`;
  chartWrap.appendChild(canvas);

  // ── Swap quote section ───────────────────────────────────────────────────
  const swapSection = document.createElement('div');
  swapSection.style.cssText = `flex-shrink:0;border-radius:10px;border:1px solid ${dark ? '#2a2a2a' : '#e5e5e5'};background:${dark ? '#111' : '#fff'};padding:10px 12px;`;
  root.appendChild(swapSection);

  const swapHeader = document.createElement('div');
  swapHeader.style.cssText = `display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;`;
  swapSection.appendChild(swapHeader);

  const swapTitle = document.createElement('div');
  swapTitle.style.cssText = `font-size:12px;font-weight:700;color:${colors.accent};text-transform:uppercase;letter-spacing:.04em;`;
  swapHeader.appendChild(swapTitle);

  const swapNote = document.createElement('div');
  swapNote.style.cssText = `font-size:10px;color:${dark ? '#666' : '#aaa'};`;
  swapNote.textContent = 'sell token → USDC via Jupiter';
  swapHeader.appendChild(swapNote);

  const swapGrid = document.createElement('div');
  swapGrid.style.cssText = `display:grid;grid-template-columns:repeat(4,1fr);gap:6px;`;
  swapSection.appendChild(swapGrid);

  function renderSwapGrid() {
    const tok = TOKENS[selectedIdx];
    swapTitle.textContent = `Liquidity depth — ${tok.symbol}/USDC`;

    swapGrid.innerHTML = '';
    if (swapLoading) {
      const msg = document.createElement('div');
      msg.style.cssText = `grid-column:1/-1;text-align:center;font-size:12px;color:${dark ? '#555' : '#bbb'};padding:10px 0;`;
      msg.textContent = 'Fetching quotes…';
      swapGrid.appendChild(msg);
      return;
    }
    if (!swapQuotes.length) {
      const msg = document.createElement('div');
      msg.style.cssText = `grid-column:1/-1;text-align:center;font-size:12px;color:${dark ? '#555' : '#bbb'};padding:10px 0;`;
      msg.textContent = 'No quotes available for this token.';
      swapGrid.appendChild(msg);
      return;
    }

    swapQuotes.forEach(q => {
      const card = document.createElement('div');
      const impactPct = q.priceImpact;
      const impactColor = impactPct < 0.1 ? colors.up
                        : impactPct < 0.5 ? colors.accent
                        : impactPct < 2   ? '#f5a623'
                        : colors.down;
      const received = q.outAmount != null ? '$' + fmtCompact(q.outAmount) : 'N/A';
      const label = q.error ? 'No route' : received;
      card.style.cssText = `border-radius:8px;border:1px solid ${dark ? '#2a2a2a' : '#e5e5e5'};padding:8px 10px;background:${dark ? '#181818' : '#f7f7f7'};`;
      card.innerHTML = `
        <div style="font-size:11px;color:${dark ? '#888' : '#999'};margin-bottom:4px;">$${fmtCompact(q.amountUsd)}</div>
        <div style="font-size:13px;font-weight:700;color:${q.error ? (dark ? '#555' : '#bbb') : colors.text};">${label}</div>
        ${q.error
          ? `<div style="font-size:10px;color:${dark ? '#555' : '#bbb'};margin-top:2px;">—</div>`
          : `<div style="font-size:10px;color:${impactColor};margin-top:2px;font-weight:600;">impact ${impactPct < 0.01 ? '<0.01' : impactPct.toFixed(2)}%</div>`
        }
        ${q.routes ? `<div style="font-size:9px;color:${dark ? '#555' : '#bbb'};margin-top:2px;">${q.routes} route${q.routes !== 1 ? 's' : ''}</div>` : ''}
      `;
      swapGrid.appendChild(card);
    });
  }

  // ── Data fetching ────────────────────────────────────────────────────────
  async function fetchPrices() {
    const mints = TOKENS.map(t => t.mint).join(',');
    const res = await ctx.data.http({ url: `https://lite-api.jup.ag/price/v3?ids=${mints}`, cacheSeconds: 20 });
    if (res.status !== 200) return;
    const data = res.data || {};
    // Build change24h from 24h ago price if available
    TOKENS.forEach(t => {
      const entry = data[t.mint];
      if (!entry) return;
      const prev = prices[t.mint];
      prices[t.mint] = {
        usdPrice: entry.usdPrice,
        change24h: prev?.change24h ?? null,
      };
    });
    // Fetch 24h change via daily chart for each token
    await fetchAllChanges();
  }

  async function fetchAllChanges() {
    await Promise.allSettled(TOKENS.map(async t => {
      try {
        const res = await ctx.data.http({
          url: `https://datapi.jup.ag/v2/charts/${t.mint}?interval=1_DAY&candles=2&to=${Date.now()}`,
          cacheSeconds: 300,
        });
        if (res.status !== 200) return;
        const candles = res.data?.candles;
        if (!candles || candles.length < 2) return;
        const prev = candles[candles.length - 2].close;
        const curr = candles[candles.length - 1].close;
        if (prev && curr) {
          prices[t.mint] = { ...prices[t.mint], change24h: ((curr - prev) / prev) * 100 };
        }
      } catch (_) {}
    }));
    renderCards();
  }

  async function refreshChart() {
    const tok = TOKENS[selectedIdx];
    const iv  = INTERVALS[intervalIdx];
    chartTitle.textContent = `${tok.symbol} / USD`;
    chartData = [];
    drawChart();

    const res = await ctx.data.http({
      url: `https://datapi.jup.ag/v2/charts/${tok.mint}?interval=${iv.token}&candles=${iv.candles}&to=${Date.now()}`,
      cacheSeconds: 60,
    });
    if (res.status !== 200) { chartData = []; drawChart(); return; }
    chartData = (res.data?.candles || []).map(c => ({ time: c.time, price: c.close }));
    drawChart();
  }

  async function refreshSwapQuotes() {
    const tok = TOKENS[selectedIdx];
    if (tok.mint === USDC_MINT) { swapQuotes = []; renderSwapGrid(); return; }

    swapLoading = true;
    swapQuotes = [];
    renderSwapGrid();

    const spot = prices[tok.mint]?.usdPrice;
    if (!spot || spot <= 0) { swapLoading = false; renderSwapGrid(); return; }

    const results = await Promise.allSettled(
      SWAP_AMOUNTS_USD.map(async (usdAmt) => {
        const rawAmt = Math.round((usdAmt / spot) * Math.pow(10, tok.decimals));
        const url = `https://lite-api.jup.ag/swap/v1/quote?inputMint=${tok.mint}&outputMint=${USDC_MINT}&amount=${rawAmt}&slippageBps=50`;
        const res = await ctx.data.http({ url, cacheSeconds: 15 });
        if (res.status !== 200) return { amountUsd: usdAmt, error: true };
        const q = res.data;
        const outUsdc = parseInt(q.outAmount) / 1e6;
        const impact = parseFloat(q.priceImpactPct) || 0;
        const routes = q.routePlan?.length ?? null;
        return { amountUsd: usdAmt, outAmount: outUsdc, priceImpact: impact, routes };
      })
    );

    swapQuotes = results.map((r, i) =>
      r.status === 'fulfilled' ? r.value : { amountUsd: SWAP_AMOUNTS_USD[i], error: true }
    );
    swapLoading = false;
    renderSwapGrid();
  }

  // ── Chart rendering ──────────────────────────────────────────────────────
  function drawChart() {
    const dpr = window.devicePixelRatio || 1;
    const W = canvas.offsetWidth, H = canvas.offsetHeight;
    canvas.width  = W * dpr;
    canvas.height = H * dpr;
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);

    if (!chartData.length) {
      g.fillStyle = dark ? '#333' : '#ddd';
      g.font = '12px system-ui';
      g.textAlign = 'center';
      g.fillText('Loading chart…', W / 2, H / 2);
      return;
    }

    const prices2 = chartData.map(d => d.price);
    const minP = Math.min(...prices2), maxP = Math.max(...prices2);
    const padT = 20, padB = 28, padL = 10, padR = 12;
    const cW = W - padL - padR, cH = H - padT - padB;
    const toX = i => padL + (i / (chartData.length - 1)) * cW;
    const toY = p => padT + (1 - (p - minP) / (maxP - minP || 1)) * cH;

    // Gradient fill
    const grad = g.createLinearGradient(0, padT, 0, padT + cH);
    const isUp = prices2[prices2.length - 1] >= prices2[0];
    const lineColor = isUp ? colors.up : colors.down;
    grad.addColorStop(0, lineColor + '44');
    grad.addColorStop(1, lineColor + '00');

    g.beginPath();
    chartData.forEach((d, i) => {
      const x = toX(i), y = toY(d.price);
      i === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
    });
    g.lineTo(toX(chartData.length - 1), padT + cH);
    g.lineTo(toX(0), padT + cH);
    g.closePath();
    g.fillStyle = grad;
    g.fill();

    // Line
    g.beginPath();
    chartData.forEach((d, i) => {
      const x = toX(i), y = toY(d.price);
      i === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
    });
    g.strokeStyle = lineColor;
    g.lineWidth = 1.5;
    g.stroke();

    // Price pill
    const lastP = prices2[prices2.length - 1];
    const pillTxt = '$' + fmtPrice(lastP);
    g.font = 'bold 11px system-ui';
    const tw = g.measureText(pillTxt).width;
    const px = Math.min(W - padR - tw - 10, toX(chartData.length - 1) - tw / 2 - 6);
    const py = Math.max(padT + 4, toY(lastP) - 16);
    g.fillStyle = lineColor;
    g.beginPath();
    g.roundRect(px, py, tw + 12, 18, 4);
    g.fill();
    g.fillStyle = '#fff';
    g.fillText(pillTxt, px + 6, py + 13);

    // X-axis labels
    const nLabels = Math.min(6, chartData.length);
    const step = Math.floor((chartData.length - 1) / (nLabels - 1));
    g.fillStyle = dark ? '#555' : '#bbb';
    g.font = '9px system-ui';
    g.textAlign = 'center';
    for (let i = 0; i < nLabels; i++) {
      const idx = Math.min(i * step, chartData.length - 1);
      const d = chartData[idx];
      g.fillText(fmtTime(d.time, INTERVALS[intervalIdx].token), toX(idx), H - 6);
    }
  }

  // ── Helpers ──────────────────────────────────────────────────────────────
  function fmtPrice(p) {
    if (p >= 1000) return p.toLocaleString('en-US', { maximumFractionDigits: 2 });
    if (p >= 1)    return p.toFixed(4);
    if (p >= 0.01) return p.toFixed(5);
    return p.toExponential(3);
  }

  function fmtCompact(n) {
    if (n >= 1_000_000) return (n / 1_000_000).toFixed(2) + 'M';
    if (n >= 1_000)     return (n / 1_000).toFixed(1) + 'K';
    return n.toFixed(2);
  }

  function fmtTime(unix, ivToken) {
    const d = new Date(unix * 1000);
    if (ivToken.includes('MINUTE') || ivToken.includes('HOUR')) {
      return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
    }
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }

  // ── Resize observer ──────────────────────────────────────────────────────
  const ro = new ResizeObserver(() => drawChart());
  ro.observe(canvas);
  ctx.onCleanup(() => ro.disconnect());

  // ── Init ─────────────────────────────────────────────────────────────────
  renderCards();
  renderSwapGrid();

  await fetchPrices();
  renderCards();
  refreshChart();
  refreshSwapQuotes();

  // ── Polling ──────────────────────────────────────────────────────────────
  const priceTimer = setInterval(async () => {
    await fetchPrices();
    renderCards();
  }, 20_000);
  ctx.onCleanup(() => clearInterval(priceTimer));
}
