export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Token registry per chain ──────────────────────────────────────────────
  // address + protocol for each token on each chain; null = not indexed
  const CHAINS = [
    { id: 'bsc',      label: 'BNB Chain', flag: '🟡' },
    { id: 'ethereum', label: 'Ethereum',  flag: '🔷' },
    { id: 'base',     label: 'Base',      flag: '🔵' },
  ];

  const TOKENS = [
    {
      symbol: 'CAKE', name: 'PancakeSwap',
      addresses: {
        bsc:      { addr: '0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82', proto: 'v3' },
        ethereum: { addr: '0x152649eA73beAb28c5b49B26eb48f7EAD6d4c898', proto: 'v3' },
        base:     null,
      },
    },
    {
      symbol: 'WBNB', name: 'Wrapped BNB',
      addresses: {
        bsc:      { addr: '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c', proto: 'v3' },
        ethereum: null,
        base:     null,
      },
    },
    {
      symbol: 'ETH', name: 'Ethereum',
      addresses: {
        bsc:      { addr: '0x2170Ed0880ac9A755fd29B2688956BD959F933F8', proto: 'v3' },
        ethereum: { addr: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', proto: 'v3' },
        base:     { addr: '0x4200000000000000000000000000000000000006', proto: 'v3' },
      },
    },
    {
      symbol: 'BTCB', name: 'Bitcoin BEP-20',
      addresses: {
        bsc:      { addr: '0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c', proto: 'v3' },
        ethereum: null,
        base:     null,
      },
    },
    {
      symbol: 'USDT', name: 'Tether USD',
      addresses: {
        bsc:      { addr: '0x55d398326f99059fF775485246999027B3197955', proto: 'v3' },
        ethereum: { addr: '0xdAC17F958D2ee523a2206206994597C13D831ec7', proto: 'v3' },
        base:     null,
      },
    },
    {
      symbol: 'USDC', name: 'USD Coin',
      addresses: {
        bsc:      { addr: '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', proto: 'v3' },
        ethereum: { addr: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', proto: 'v3' },
        base:     { addr: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', proto: 'v3' },
      },
    },
    {
      symbol: 'WBTC', name: 'Wrapped Bitcoin',
      addresses: {
        bsc:      null,
        ethereum: { addr: '0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599', proto: 'v3' },
        base:     { addr: '0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf', proto: 'v3' },
      },
    },
    {
      symbol: 'DAI', name: 'Dai Stablecoin',
      addresses: {
        bsc:      null,
        ethereum: { addr: '0x6B175474E89094C44Da98b954EedeAC495271d0F', proto: 'v3' },
        base:     { addr: '0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb', proto: 'v3' },
      },
    },
  ];

  const PERIODS = [
    { label: '1D', api: '1D' },
    { label: '1W', api: '1W' },
    { label: '1M', api: '1M' },
    { label: '1Y', api: '1Y' },
  ];

  // ── State ──────────────────────────────────────────────────────────────────
  let activeChain  = ctx.state.chain  || 'bsc';
  let activePeriod = ctx.state.period || '1D';
  let activeToken  = ctx.state.token  || 'CAKE';
  let tokenData    = {};   // symbol -> { price, open24h, candles, error }
  let chartToken   = null;
  let refreshTimer = null;
  let chart        = null;
  let lineSeries   = null;
  let LCLib        = null;

  // ── Root layout ───────────────────────────────────────────────────────────
  ctx.mount.innerHTML = '';
  ctx.mount.style.cssText = 'display:flex;flex-direction:column;height:100%;overflow:hidden;font-family:system-ui,sans-serif;background:' + colors.background + ';color:' + colors.text;

  // Header bar
  const header = document.createElement('div');
  header.style.cssText = 'display:flex;align-items:center;gap:8px;padding:10px 12px 6px;flex-shrink:0;flex-wrap:wrap;';

  const title = document.createElement('span');
  title.textContent = '🥞 PancakeSwap Explorer';
  title.style.cssText = 'font-weight:700;font-size:14px;margin-right:4px;white-space:nowrap;';

  const chainGroup = document.createElement('div');
  chainGroup.style.cssText = 'display:flex;gap:4px;flex-wrap:wrap;';

  CHAINS.forEach(ch => {
    const btn = document.createElement('button');
    btn.dataset.chainId = ch.id;
    btn.textContent = ch.flag + ' ' + ch.label;
    btn.style.cssText = chainBtnStyle(ch.id === activeChain);
    btn.onclick = () => switchChain(ch.id);
    chainGroup.appendChild(btn);
  });

  header.appendChild(title);
  header.appendChild(chainGroup);
  ctx.mount.appendChild(header);

  // Grid of token cards
  const grid = document.createElement('div');
  grid.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:8px;padding:0 12px;flex-shrink:0;';
  ctx.mount.appendChild(grid);

  // Chart panel
  const chartPanel = document.createElement('div');
  chartPanel.style.cssText = 'flex:1;display:flex;flex-direction:column;min-height:0;padding:0 12px 10px;';

  const chartHeader = document.createElement('div');
  chartHeader.style.cssText = 'display:flex;align-items:center;justify-content:space-between;padding:6px 0 4px;flex-shrink:0;';

  const chartTitle = document.createElement('span');
  chartTitle.style.cssText = 'font-weight:600;font-size:13px;';

  const periodGroup = document.createElement('div');
  periodGroup.style.cssText = 'display:flex;gap:3px;';
  PERIODS.forEach(p => {
    const btn = document.createElement('button');
    btn.textContent = p.label;
    btn.dataset.period = p.api;
    btn.style.cssText = periodBtnStyle(p.api === activePeriod);
    btn.onclick = () => switchPeriod(p.api);
    periodGroup.appendChild(btn);
  });

  chartHeader.appendChild(chartTitle);
  chartHeader.appendChild(periodGroup);

  const chartBox = document.createElement('div');
  chartBox.style.cssText = 'flex:1;min-height:0;border-radius:8px;overflow:hidden;background:' + (dark ? '#1a1f2e' : '#f7f8fa') + ';position:relative;';

  chartPanel.appendChild(chartHeader);
  chartPanel.appendChild(chartBox);
  ctx.mount.appendChild(chartPanel);

  // ── Style helpers ─────────────────────────────────────────────────────────
  function chainBtnStyle(active) {
    return `padding:4px 10px;border-radius:20px;border:1.5px solid ${active ? colors.accent : (dark?'#444':'#ddd')};
      background:${active ? colors.accent : 'transparent'};color:${active ? '#fff' : colors.text};
      font-size:11px;font-weight:${active?'700':'500'};cursor:pointer;white-space:nowrap;transition:all .15s;`;
  }

  function periodBtnStyle(active) {
    return `padding:3px 8px;border-radius:6px;border:none;
      background:${active ? colors.accent : (dark?'#2a2f3e':'#e8eaf0')};
      color:${active ? '#fff' : colors.text};font-size:11px;font-weight:${active?'700':'500'};cursor:pointer;`;
  }

  // ── Load lightweight-charts ───────────────────────────────────────────────
  LCLib = await import('https://esm.sh/lightweight-charts@4');

  // ── Fetch a single token's data ───────────────────────────────────────────
  async function fetchToken(token, chain) {
    const info = token.addresses[chain];
    if (!info) return { price: null, open24h: null, candles: [], error: 'not_indexed' };

    const url = `https://explorer.pancakeswap.com/api/cached/tokens/chart/${chain}/${info.addr}/${info.proto}/price?period=1D`;
    try {
      const res = await ctx.data.http({ url, cacheSeconds: 60 });
      if (res.status !== 200) return { price: null, open24h: null, candles: [], error: 'HTTP ' + res.status };
      const rows = res.data;
      if (!Array.isArray(rows) || rows.length === 0) return { price: null, open24h: null, candles: [], error: 'no_data' };
      const last  = parseFloat(rows[rows.length - 1].close);
      const first = parseFloat(rows[0].open);
      return { price: last, open24h: first, candles: rows, error: null };
    } catch (e) {
      return { price: null, open24h: null, candles: [], error: String(e.message || e) };
    }
  }

  // ── Fetch chart candles for a period ─────────────────────────────────────
  async function fetchChart(token, chain, period) {
    const info = token.addresses[chain];
    if (!info) return null;
    const url = `https://explorer.pancakeswap.com/api/cached/tokens/chart/${chain}/${info.addr}/${info.proto}/price?period=${period}`;
    try {
      const res = await ctx.data.http({ url, cacheSeconds: 60 });
      if (res.status !== 200) return null;
      return res.data;
    } catch { return null; }
  }

  // ── Render token grid ─────────────────────────────────────────────────────
  function renderGrid() {
    grid.innerHTML = '';
    TOKENS.forEach(tok => {
      const info = tok.addresses[activeChain];
      const d    = tokenData[tok.symbol];
      const card = document.createElement('div');
      const isActive = tok.symbol === activeToken;

      card.style.cssText = `border-radius:10px;padding:10px;cursor:pointer;transition:all .15s;
        border:1.5px solid ${isActive ? colors.accent : (dark?'#2a3042':'#e2e5ef')};
        background:${isActive ? (dark?'#1e2538':'#eef1fb') : (dark?'#161b2b':'#fff')};`;

      card.onclick = () => selectToken(tok.symbol);

      const row1 = document.createElement('div');
      row1.style.cssText = 'display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:4px;';

      const sym = document.createElement('span');
      sym.textContent = tok.symbol;
      sym.style.cssText = 'font-weight:700;font-size:13px;';

      const badge = makeBadge(info, d);
      row1.appendChild(sym);
      row1.appendChild(badge);

      const nameEl = document.createElement('div');
      nameEl.textContent = tok.name;
      nameEl.style.cssText = 'font-size:10px;opacity:.6;margin-bottom:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';

      card.appendChild(row1);
      card.appendChild(nameEl);

      if (!info) {
        // Not on this chain
        const na = document.createElement('div');
        na.textContent = '— not on chain';
        na.style.cssText = `font-size:11px;color:${dark?'#666':'#aaa'};font-style:italic;`;
        card.appendChild(na);
      } else if (!d || d.price == null) {
        const loading = document.createElement('div');
        loading.textContent = d?.error ? '⚠ ' + (d.error === 'no_data' ? 'no data' : d.error) : '…';
        loading.style.cssText = `font-size:11px;color:${dark?'#888':'#999'};`;
        card.appendChild(loading);
      } else {
        const price = document.createElement('div');
        price.textContent = formatPrice(d.price);
        price.style.cssText = 'font-weight:700;font-size:14px;margin-bottom:2px;';

        const change = d.open24h && d.open24h > 0 ? (d.price - d.open24h) / d.open24h * 100 : null;
        const pct = document.createElement('div');
        if (change !== null) {
          const up = change >= 0;
          pct.textContent = (up ? '▲ +' : '▼ ') + change.toFixed(2) + '%';
          pct.style.cssText = `font-size:11px;font-weight:600;color:${up ? colors.up : colors.down};`;
        } else {
          pct.textContent = '— %';
          pct.style.cssText = 'font-size:11px;opacity:.5;';
        }

        // Mini sparkline
        const spark = drawSparkline(d.candles, change);

        card.appendChild(price);
        card.appendChild(pct);
        if (spark) card.appendChild(spark);
      }

      grid.appendChild(card);
    });
  }

  function makeBadge(info, d) {
    const el = document.createElement('span');
    if (!info) {
      el.textContent = 'N/A';
      el.style.cssText = `font-size:9px;padding:2px 5px;border-radius:4px;background:${dark?'#2a2a2a':'#eee'};color:${dark?'#666':'#aaa'};font-weight:600;`;
    } else if (!d || d.price == null) {
      el.textContent = d?.error === 'not_indexed' ? 'N/A' : '…';
      el.style.cssText = `font-size:9px;padding:2px 5px;border-radius:4px;background:${dark?'#2a2a2a':'#eee'};color:${dark?'#888':'#999'};`;
    } else {
      const change = d.open24h && d.open24h > 0 ? (d.price - d.open24h) / d.open24h * 100 : null;
      if (change === null) { el.textContent = ''; return el; }
      const up = change >= 0;
      el.textContent = (up ? '+' : '') + change.toFixed(2) + '%';
      el.style.cssText = `font-size:9px;padding:2px 5px;border-radius:4px;background:${up ? (dark?'#1a3a2a':'#e8f8f0') : (dark?'#3a1a1a':'#fdecea')};color:${up ? colors.up : colors.down};font-weight:600;`;
    }
    return el;
  }

  function drawSparkline(candles, change) {
    if (!candles || candles.length < 2) return null;
    const cvs = document.createElement('canvas');
    cvs.width  = 120;
    cvs.height = 32;
    cvs.style.cssText = 'width:100%;height:32px;display:block;margin-top:4px;';
    const g = cvs.getContext('2d');
    const closes = candles.map(c => parseFloat(c.close)).filter(v => !isNaN(v));
    const min = Math.min(...closes), max = Math.max(...closes);
    const range = max - min || 1;
    const pts = closes.map((v, i) => [i / (closes.length - 1) * 120, 30 - (v - min) / range * 28]);
    const color = change === null ? colors.accent : (change >= 0 ? colors.up : colors.down);
    g.beginPath();
    g.moveTo(pts[0][0], pts[0][1]);
    pts.slice(1).forEach(([x, y]) => g.lineTo(x, y));
    g.strokeStyle = color;
    g.lineWidth   = 1.5;
    g.stroke();
    // fill
    g.lineTo(120, 32); g.lineTo(0, 32); g.closePath();
    g.fillStyle = color + (dark ? '22' : '18');
    g.fill();
    return cvs;
  }

  // ── Render the detail chart ───────────────────────────────────────────────
  async function renderChart(symbol, period) {
    const tok = TOKENS.find(t => t.symbol === symbol);
    if (!tok) { chartTitle.textContent = ''; chartBox.innerHTML = ''; return; }

    const info = tok.addresses[activeChain];
    const chainLabel = CHAINS.find(c => c.id === activeChain)?.label || activeChain;
    chartTitle.textContent = `${tok.symbol} / USD — ${chainLabel}`;

    if (!info) {
      chartBox.innerHTML = '';
      const msg = document.createElement('div');
      msg.style.cssText = `height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;color:${dark?'#666':'#aaa'};`;
      msg.innerHTML = `<span style="font-size:28px">🚫</span>
        <span style="font-size:13px;font-weight:600">${tok.symbol} is not indexed on ${chainLabel}</span>
        <span style="font-size:11px;opacity:.7">No liquidity pool found on this chain</span>`;
      chartBox.appendChild(msg);
      if (chart) { chart.remove(); chart = null; lineSeries = null; }
      return;
    }

    // Loading state
    if (!chart) {
      chartBox.innerHTML = '';
      chart = LCLib.createChart(chartBox, chartOptions());
      lineSeries = chart.addAreaSeries({
        lineColor: colors.accent,
        topColor: colors.accent + '55',
        bottomColor: colors.accent + '00',
        lineWidth: 2,
        priceLineVisible: false,
        crosshairMarkerVisible: true,
      });
      const ro = new ResizeObserver(() => {
        if (chart) chart.applyOptions({ width: chartBox.clientWidth, height: chartBox.clientHeight });
      });
      ro.observe(chartBox);
      ctx.onCleanup(() => { ro.disconnect(); if (chart) { chart.remove(); chart = null; } });
    } else {
      chart.applyOptions(chartOptions());
    }

    // Show loading overlay
    let overlay = chartBox.querySelector('.chart-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.className = 'chart-overlay';
      overlay.style.cssText = `position:absolute;inset:0;display:flex;align-items:center;justify-content:center;
        background:${dark?'rgba(20,24,40,.6)':'rgba(247,248,250,.7)'};z-index:10;font-size:12px;color:${colors.text};`;
      chartBox.appendChild(overlay);
    }
    overlay.textContent = 'Loading…';
    overlay.style.display = 'flex';

    const candles = await fetchChart(tok, activeChain, period);
    overlay.style.display = 'none';

    if (!candles || candles.length === 0) {
      const msg = document.createElement('div');
      msg.style.cssText = `position:absolute;inset:0;display:flex;align-items:center;justify-content:center;
        font-size:12px;color:${dark?'#888':'#aaa'};z-index:5;`;
      msg.textContent = 'No data available for this period';
      chartBox.appendChild(msg);
      return;
    }

    const pts = candles
      .map(c => ({ time: Math.floor(new Date(c.bucket).getTime() / 1000), value: parseFloat(c.close) }))
      .filter(p => !isNaN(p.value))
      .sort((a, b) => a.time - b.time);

    lineSeries.setData(pts);
    chart.timeScale().fitContent();
  }

  function chartOptions() {
    return {
      width:  chartBox.clientWidth  || 400,
      height: chartBox.clientHeight || 180,
      layout:  { background: { color: 'transparent' }, textColor: colors.text },
      grid:    { vertLines: { color: dark?'#1e2538':'#edf0f7' }, horzLines: { color: dark?'#1e2538':'#edf0f7' } },
      crosshair: { mode: 1 },
      timeScale: { borderColor: dark?'#2a3042':'#e0e3ef', timeVisible: true },
      rightPriceScale: { borderColor: dark?'#2a3042':'#e0e3ef' },
      handleScale: true,
      handleScroll: true,
    };
  }

  // ── Price formatter ───────────────────────────────────────────────────────
  function formatPrice(v) {
    if (v == null) return '—';
    if (v >= 1000) return '$' + v.toLocaleString('en-US', { maximumFractionDigits: 2 });
    if (v >= 1)    return '$' + v.toFixed(4);
    if (v >= 0.01) return '$' + v.toFixed(6);
    return '$' + v.toExponential(3);
  }

  // ── Switch handlers ───────────────────────────────────────────────────────
  async function switchChain(chainId) {
    if (chainId === activeChain) return;
    activeChain = chainId;
    ctx.setState({ chain: chainId });

    // Update chain button styles
    chainGroup.querySelectorAll('button').forEach(b => {
      b.style.cssText = chainBtnStyle(b.dataset.chainId === activeChain);
    });

    // Reset chart
    if (chart) { chart.remove(); chart = null; lineSeries = null; chartBox.innerHTML = ''; }

    tokenData = {};
    renderGrid();
    await loadAllTokens();
    renderGrid();
    await renderChart(activeToken, activePeriod);
  }

  async function selectToken(symbol) {
    activeToken = symbol;
    ctx.setState({ token: symbol });
    renderGrid(); // re-highlight active card
    await renderChart(symbol, activePeriod);
    ctx.emit('symbol', symbol);
  }

  async function switchPeriod(period) {
    if (period === activePeriod) return;
    activePeriod = period;
    ctx.setState({ period });
    periodGroup.querySelectorAll('button').forEach(b => {
      b.style.cssText = periodBtnStyle(b.dataset.period === activePeriod);
    });
    await renderChart(activeToken, activePeriod);
  }

  // ── Load all tokens for active chain ─────────────────────────────────────
  async function loadAllTokens() {
    const promises = TOKENS.map(async tok => {
      const d = await fetchToken(tok, activeChain);
      tokenData[tok.symbol] = d;
    });
    await Promise.all(promises);
  }

  // ── Initial load ──────────────────────────────────────────────────────────
  renderGrid(); // show skeletons immediately
  await renderChart(activeToken, activePeriod); // chart loads in parallel-ish

  await loadAllTokens();
  renderGrid();

  // ── Auto-refresh every 30s ────────────────────────────────────────────────
  refreshTimer = setInterval(async () => {
    await loadAllTokens();
    renderGrid();
  }, 30_000);

  ctx.onCleanup(() => clearInterval(refreshTimer));

  // ── Theme reactivity ──────────────────────────────────────────────────────
  ctx.onThemeChange(theme => {
    ctx.mount.style.background = theme.colors.background;
    ctx.mount.style.color      = theme.colors.text;
    if (chart) chart.applyOptions({ layout: { background: { color: 'transparent' }, textColor: theme.colors.text } });
  });
}
