
export async function render(ctx) {
  // ── Tokens per chain ──────────────────────────────────────────────────────
  const CHAIN_TOKENS = {
    bsc: [
      { symbol: 'CAKE',  address: '0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82', protocol: 'v3' },
      { symbol: 'WBNB',  address: '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c', protocol: 'v3' },
      { symbol: 'USDT',  address: '0x55d398326f99059ff775485246999027b3197955', protocol: 'v3' },
      { symbol: 'USDC',  address: '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d', protocol: 'v3' },
      { symbol: 'ETH',   address: '0x2170ed0880ac9a755fd29b2688956bd959f933f8', protocol: 'v3' },
      { symbol: 'BTCB',  address: '0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c', protocol: 'v3' },
      { symbol: 'XRP',   address: '0x1d2f0da169ceb9fc7b3144628db156f3f6c60dbe', protocol: 'v3' },
      { symbol: 'ADA',   address: '0x3ee2200efb3400fabb9aacf31297cbdd1d435d47', protocol: 'v3' },
    ],
    ethereum: [
      { symbol: 'CAKE',  address: '0x152649eA73beAb28c5b49B26eb48f7EAD6d4c898', protocol: 'v3' },
      { symbol: 'WETH',  address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', protocol: 'v3' },
      { symbol: 'USDT',  address: '0xdAC17F958D2ee523a2206206994597C13D831ec7', protocol: 'v3' },
      { symbol: 'USDC',  address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', protocol: 'v3' },
      { symbol: 'ETH',   address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', protocol: 'v3' },
      { symbol: 'WBTC',  address: '0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599', protocol: 'v3' },
      { symbol: 'UNI',   address: '0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984', protocol: 'v3' },
      { symbol: 'LINK',  address: '0x514910771AF9Ca656af840dff83E8264EcF986CA', protocol: 'v3' },
    ],
    base: [
      { symbol: 'CAKE',  address: '0x3055913c90Fcc1A6CE9a358911721eEb942013A1', protocol: 'v3' },
      { symbol: 'WETH',  address: '0x4200000000000000000000000000000000000006', protocol: 'v3' },
      { symbol: 'USDC',  address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', protocol: 'v3' },
      { symbol: 'ETH',   address: '0x4200000000000000000000000000000000000006', protocol: 'v3' },
      { symbol: 'CBBTC', address: '0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf', protocol: 'v3' },
      { symbol: 'AERO',  address: '0x940181a94A35A4569E4529A3CDfB74e38FD98631', protocol: 'v3' },
      { symbol: 'DAI',   address: '0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb', protocol: 'v3' },
      { symbol: 'DEGEN', address: '0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed', protocol: 'v3' },
    ],
  };

  const CHAIN_LABELS = { bsc: 'BNB Chain', ethereum: 'Ethereum', base: 'Base' };
  const PERIODS = [
    { label: '1D', api: '1D', desc: '24 h' },
    { label: '7D', api: '1W', desc: '7 d' },
    { label: '30D', api: '1M', desc: '30 d' },
    { label: '1Y', api: '1Y', desc: '1 y' },
  ];

  // ── Restore persisted state ───────────────────────────────────────────────
  let currentChain  = ctx.state.chain  || 'bsc';
  let selectedToken = ctx.state.token  || 'CAKE';
  let compareToken  = ctx.state.compare || 'NONE';
  let currentPeriod = ctx.state.period || '1D';

  const c = ctx.theme.colors;

  // ── Helpers ───────────────────────────────────────────────────────────────
  // Safely extract a number from unknown API data
  function safeNum(v) {
    const n = parseFloat(v);
    return isFinite(n) ? n : null;
  }

  // Validate a single candle object returned by the API
  function validCandle(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const time = raw.bucket ? Math.floor(new Date(raw.bucket).getTime() / 1000) : null;
    if (!time || !isFinite(time)) return null;
    const close = safeNum(raw.close);
    if (close === null || close <= 0) return null;
    const open  = safeNum(raw.open)  ?? close;
    const high  = safeNum(raw.high)  ?? close;
    const low   = safeNum(raw.low)   ?? close;
    return { time, open, high, low, close };
  }

  // Validate the full API response; returns { candles } or { error }
  function validateResponse(res, label) {
    const { status, data, text } = res;
    if (status !== 200) {
      // Try to surface the upstream message
      let msg = `HTTP ${status}`;
      if (data && typeof data === 'object') {
        msg = data.message || data.error || data.type || JSON.stringify(data).slice(0, 120);
      } else if (text) {
        msg = text.slice(0, 120);
      }
      return { error: `${label}: ${msg}` };
    }
    if (!Array.isArray(data)) {
      let shape = typeof data;
      if (data && typeof data === 'object') shape = JSON.stringify(data).slice(0, 80);
      else if (typeof text === 'string') shape = text.slice(0, 80);
      return { error: `${label}: unexpected response shape (${shape})` };
    }
    if (data.length === 0) return { candles: [] };
    const candles = data.map(validCandle).filter(Boolean);
    if (candles.length === 0)
      return { error: `${label}: all ${data.length} rows failed validation` };
    return { candles };
  }

  // Fetch chart data for one token
  async function fetchChart(chain, token, period) {
    const apiPeriod = PERIODS.find(p => p.label === period)?.api || '1D';
    const url = `https://explorer.pancakeswap.com/api/cached/tokens/chart/${chain}/${token.address}/${token.protocol}/price?period=${apiPeriod}`;
    try {
      const res = await ctx.data.http({ url, cacheSeconds: 60 });
      return validateResponse(res, token.symbol);
    } catch (e) {
      return { error: `${token.symbol}: fetch failed — ${e?.message || e}` };
    }
  }

  // Fetch latest price (last close of 1D series)
  async function fetchPrice(chain, token) {
    const url = `https://explorer.pancakeswap.com/api/cached/tokens/chart/${chain}/${token.address}/${token.protocol}/price?period=1D`;
    try {
      const res = await ctx.data.http({ url, cacheSeconds: 30 });
      const v = validateResponse(res, token.symbol);
      if (v.error || !v.candles || v.candles.length < 2) return null;
      const last = v.candles[v.candles.length - 1];
      const prev = v.candles[0];
      return { price: last.close, change: ((last.close - prev.close) / prev.close) * 100 };
    } catch {
      return null;
    }
  }

  // Rebase series to 100
  function rebase(candles) {
    if (!candles.length) return [];
    const base = candles[0].close;
    if (!base || base <= 0) return candles.map(c => ({ ...c, close: 100 }));
    return candles.map(c => ({ ...c, close: (c.close / base) * 100 }));
  }

  // ── DOM ───────────────────────────────────────────────────────────────────
  ctx.mount.innerHTML = '';
  ctx.mount.style.cssText = `
    background:${c.background}; color:${c.text}; font-family:sans-serif;
    display:flex; flex-direction:column; height:100%; overflow:hidden; box-sizing:border-box;
  `;

  // Top bar
  const topBar = document.createElement('div');
  topBar.style.cssText = `
    display:flex; align-items:center; gap:8px; padding:10px 12px 6px;
    flex-shrink:0; flex-wrap:wrap;
  `;

  // Chain tabs
  const chainWrap = document.createElement('div');
  chainWrap.style.cssText = 'display:flex; gap:4px; flex-shrink:0;';
  const chainBtns = {};
  for (const [id, label] of Object.entries(CHAIN_LABELS)) {
    const btn = document.createElement('button');
    btn.textContent = label;
    btn.style.cssText = `
      border:none; border-radius:6px; padding:4px 10px; cursor:pointer; font-size:12px; font-weight:600;
      transition:background .15s,color .15s;
    `;
    chainBtns[id] = btn;
    chainWrap.appendChild(btn);
    btn.addEventListener('click', () => { currentChain = id; ctx.setState({ chain: id }); rebuild(); });
  }

  // Period tabs
  const periodWrap = document.createElement('div');
  periodWrap.style.cssText = 'display:flex; gap:4px; flex-shrink:0; margin-left:auto;';
  const periodBtns = {};
  for (const p of PERIODS) {
    const btn = document.createElement('button');
    btn.textContent = p.label;
    btn.style.cssText = `
      border:none; border-radius:6px; padding:4px 9px; cursor:pointer; font-size:12px; font-weight:600;
      transition:background .15s,color .15s;
    `;
    periodBtns[p.label] = btn;
    periodWrap.appendChild(btn);
    btn.addEventListener('click', () => { currentPeriod = p.label; ctx.setState({ period: p.label }); updateChart(); });
  }

  topBar.appendChild(chainWrap);
  topBar.appendChild(periodWrap);

  // Token grid
  const grid = document.createElement('div');
  grid.style.cssText = `
    display:grid; grid-template-columns:1fr 1fr; gap:6px; padding:0 12px 6px;
    flex-shrink:0; overflow-y:auto;
  `;

  // Chart section
  const chartSection = document.createElement('div');
  chartSection.style.cssText = `
    flex:1; display:flex; flex-direction:column; padding:0 12px 10px; min-height:0;
  `;

  const chartHeader = document.createElement('div');
  chartHeader.style.cssText = `
    display:flex; align-items:center; gap:8px; margin-bottom:6px; flex-shrink:0; flex-wrap:wrap;
  `;

  const chartTitle = document.createElement('span');
  chartTitle.style.cssText = 'font-size:13px; font-weight:700;';

  // Compare dropdown
  const cmpLabel = document.createElement('span');
  cmpLabel.textContent = 'vs';
  cmpLabel.style.cssText = 'font-size:12px; color:' + c.grid + '; margin-left:auto;';
  const cmpSelect = document.createElement('select');
  cmpSelect.style.cssText = `
    background:${c.background}; color:${c.text}; border:1px solid ${c.grid};
    border-radius:5px; padding:2px 6px; font-size:12px; cursor:pointer;
  `;

  chartHeader.appendChild(chartTitle);
  chartHeader.appendChild(cmpLabel);
  chartHeader.appendChild(cmpSelect);

  const chartLegend = document.createElement('div');
  chartLegend.style.cssText = 'display:flex; gap:14px; font-size:11px; margin-bottom:4px; flex-shrink:0;';

  const chartWrap = document.createElement('div');
  chartWrap.style.cssText = 'flex:1; min-height:0; position:relative;';

  const chartMsg = document.createElement('div');
  chartMsg.style.cssText = `
    position:absolute; inset:0; display:flex; align-items:center; justify-content:center;
    font-size:13px; color:${c.grid}; text-align:center; padding:12px;
  `;

  chartSection.appendChild(chartHeader);
  chartSection.appendChild(chartLegend);
  chartSection.appendChild(chartWrap);
  chartWrap.appendChild(chartMsg);

  ctx.mount.appendChild(topBar);
  ctx.mount.appendChild(grid);
  ctx.mount.appendChild(chartSection);

  // ── Chart library ─────────────────────────────────────────────────────────
  const { createChart, LineStyle } = await import('https://esm.sh/lightweight-charts@4');
  let chart = null;
  let series1 = null, series2 = null;

  function ensureChart() {
    if (chart) return;
    chartMsg.style.display = 'none';
    chart = createChart(chartWrap, {
      layout: { background: { color: 'transparent' }, textColor: c.text },
      grid: { vertLines: { color: c.grid + '40' }, horzLines: { color: c.grid + '40' } },
      rightPriceScale: { borderColor: c.grid + '60' },
      timeScale: { borderColor: c.grid + '60', timeVisible: true },
      handleScroll: true, handleScale: true,
      width: chartWrap.clientWidth, height: chartWrap.clientHeight || 200,
    });
    const ro = new ResizeObserver(() => {
      chart?.applyOptions({ width: chartWrap.clientWidth, height: chartWrap.clientHeight });
    });
    ro.observe(chartWrap);
    ctx.onCleanup(() => { ro.disconnect(); chart?.remove(); chart = null; series1 = null; series2 = null; });
  }

  function showChartMsg(msg) {
    if (chart) { chart.remove(); chart = null; series1 = null; series2 = null; }
    chartMsg.style.display = 'flex';
    chartMsg.textContent = msg;
  }

  // ── Comparison dropdown population ───────────────────────────────────────
  function populateCmpSelect() {
    cmpSelect.innerHTML = '';
    const none = document.createElement('option');
    none.value = 'NONE'; none.textContent = '— none —';
    cmpSelect.appendChild(none);
    for (const t of CHAIN_TOKENS[currentChain]) {
      if (t.symbol === selectedToken) continue;
      const opt = document.createElement('option');
      opt.value = t.symbol; opt.textContent = t.symbol;
      cmpSelect.appendChild(opt);
    }
    // Restore compare if still valid on this chain
    const valid = CHAIN_TOKENS[currentChain].some(t => t.symbol === compareToken);
    cmpSelect.value = (valid && compareToken !== selectedToken) ? compareToken : 'NONE';
    if (cmpSelect.value !== compareToken) { compareToken = 'NONE'; ctx.setState({ compare: 'NONE' }); }
  }

  cmpSelect.addEventListener('change', () => {
    compareToken = cmpSelect.value;
    ctx.setState({ compare: compareToken });
    updateChart();
  });

  // ── Token tile rendering ──────────────────────────────────────────────────
  function makeTile(token, priceData) {
    const tile = document.createElement('div');
    const isSelected = token.symbol === selectedToken;
    tile.style.cssText = `
      border-radius:10px; padding:10px 12px; cursor:pointer;
      border:2px solid ${isSelected ? c.accent : 'transparent'};
      background:${c.grid}18; transition:border-color .15s, background .15s;
      display:flex; flex-direction:column; gap:4px; min-height:64px;
    `;
    tile.addEventListener('mouseenter', () => {
      if (token.symbol !== selectedToken) tile.style.background = c.grid + '30';
    });
    tile.addEventListener('mouseleave', () => {
      tile.style.background = c.grid + '18';
    });

    const row1 = document.createElement('div');
    row1.style.cssText = 'display:flex; justify-content:space-between; align-items:center;';

    const sym = document.createElement('span');
    sym.textContent = token.symbol;
    sym.style.cssText = 'font-weight:700; font-size:13px;';

    const chg = document.createElement('span');
    if (!priceData) {
      chg.textContent = '—';
      chg.style.cssText = 'font-size:11px; color:' + c.grid + ';';
    } else if (priceData.error) {
      chg.textContent = 'N/A';
      chg.title = priceData.error;
      chg.style.cssText = 'font-size:11px; color:' + c.grid + '; cursor:help;';
    } else {
      const sign = priceData.change >= 0 ? '+' : '';
      chg.textContent = `${sign}${priceData.change.toFixed(2)}%`;
      chg.style.cssText = `font-size:11px; font-weight:600; color:${priceData.change >= 0 ? c.up : c.down};`;
    }

    row1.appendChild(sym); row1.appendChild(chg);

    const price = document.createElement('div');
    if (!priceData) {
      price.textContent = 'Loading…';
      price.style.cssText = 'font-size:14px; color:' + c.grid + ';';
    } else if (priceData.error) {
      price.textContent = 'Not indexed';
      price.title = priceData.error;
      price.style.cssText = `
        font-size:12px; color:${c.grid}; font-style:italic;
        border:1px dashed ${c.grid}60; border-radius:4px; padding:2px 5px;
        display:inline-block; cursor:help;
      `;
    } else {
      const p = priceData.price;
      price.textContent = p >= 1000 ? `$${p.toLocaleString(undefined,{maximumFractionDigits:2})}`
        : p >= 1 ? `$${p.toFixed(4)}`
        : `$${p.toFixed(6)}`;
      price.style.cssText = 'font-size:14px; font-weight:600;';
    }

    tile.appendChild(row1);
    tile.appendChild(price);

    tile.addEventListener('click', () => {
      selectedToken = token.symbol;
      ctx.setState({ token: token.symbol });
      // Reset compare if same as new primary
      if (compareToken === token.symbol) { compareToken = 'NONE'; ctx.setState({ compare: 'NONE' }); }
      rebuild();
    });
    return tile;
  }

  // ── Button styling helpers ────────────────────────────────────────────────
  function styleChainBtn(id) {
    const active = id === currentChain;
    const btn = chainBtns[id];
    btn.style.background = active ? c.accent : c.grid + '30';
    btn.style.color       = active ? '#fff'   : c.text;
  }
  function stylePeriodBtn(label) {
    const active = label === currentPeriod;
    const btn = periodBtns[label];
    btn.style.background = active ? c.accent : c.grid + '30';
    btn.style.color       = active ? '#fff'   : c.text;
  }

  // ── Main chart update ─────────────────────────────────────────────────────
  async function updateChart() {
    for (const p of PERIODS) stylePeriodBtn(p.label);

    const tokens = CHAIN_TOKENS[currentChain];
    const tok1 = tokens.find(t => t.symbol === selectedToken);
    if (!tok1) { showChartMsg(`${selectedToken} not available on ${CHAIN_LABELS[currentChain]}`); chartLegend.innerHTML = ''; return; }

    const tok2 = compareToken !== 'NONE' ? tokens.find(t => t.symbol === compareToken) : null;
    const descStr = PERIODS.find(p => p.label === currentPeriod)?.desc || currentPeriod;
    const isComp = !!tok2;

    chartTitle.textContent = isComp
      ? `${tok1.symbol} vs ${tok2.symbol} — ${descStr} (rebased to 100)`
      : `${tok1.symbol} — ${descStr}`;

    // Fetch primary
    chartMsg.style.display = 'flex';
    chartMsg.textContent = 'Loading chart…';
    if (chart) { chart.remove(); chart = null; series1 = null; series2 = null; }
    chartLegend.innerHTML = '';

    const [r1, r2] = await Promise.all([
      fetchChart(currentChain, tok1, currentPeriod),
      tok2 ? fetchChart(currentChain, tok2, currentPeriod) : Promise.resolve(null),
    ]);

    // Handle primary error
    if (r1.error) { showChartMsg(`⚠ ${r1.error}`); return; }
    if (!r1.candles || r1.candles.length === 0) { showChartMsg(`No chart data for ${tok1.symbol} on ${CHAIN_LABELS[currentChain]}`); return; }

    ensureChart();
    chartMsg.style.display = 'none';

    const data1 = isComp ? rebase(r1.candles) : r1.candles;
    series1 = chart.addLineSeries({
      color: c.accent, lineWidth: 2,
      priceFormat: isComp ? { type: 'price', precision: 2, minMove: 0.01 } : { type: 'price' },
    });
    series1.setData(data1.map(d => ({ time: d.time, value: d.close })));

    // Legend entry for token1
    const l1 = document.createElement('div');
    l1.style.cssText = 'display:flex; align-items:center; gap:5px;';
    const dot1 = document.createElement('span');
    dot1.style.cssText = `display:inline-block; width:10px; height:3px; background:${c.accent}; border-radius:2px;`;
    const last1 = data1[data1.length - 1]?.close;
    l1.appendChild(dot1);
    l1.innerHTML += `<span style="color:${c.text}">${tok1.symbol}</span>` +
      (last1 != null ? `<span style="color:${c.accent}; font-weight:600">${isComp ? last1.toFixed(2) : ''}</span>` : '');
    chartLegend.appendChild(l1);

    if (tok2) {
      if (r2 && r2.error) {
        // Show warning but still display primary series
        const warn = document.createElement('div');
        warn.style.cssText = `font-size:11px; color:${c.down}; margin-left:8px;`;
        warn.textContent = `⚠ ${tok2.symbol}: ${r2.error}`;
        chartLegend.appendChild(warn);
      } else if (!r2 || !r2.candles || r2.candles.length === 0) {
        const warn = document.createElement('div');
        warn.style.cssText = `font-size:11px; color:${c.grid}; margin-left:8px; font-style:italic;`;
        warn.textContent = `${tok2.symbol}: no data on this chain`;
        chartLegend.appendChild(warn);
      } else {
        const data2 = rebase(r2.candles);
        series2 = chart.addLineSeries({
          color: '#f59e0b', lineWidth: 2, lineStyle: LineStyle.Dashed,
          priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
        });
        series2.setData(data2.map(d => ({ time: d.time, value: d.close })));
        const last2 = data2[data2.length - 1]?.close;
        const l2 = document.createElement('div');
        l2.style.cssText = 'display:flex; align-items:center; gap:5px;';
        const dot2 = document.createElement('span');
        dot2.style.cssText = `display:inline-block; width:10px; height:3px; background:#f59e0b; border-radius:2px; border-top:2px dashed #f59e0b;`;
        l2.appendChild(dot2);
        l2.innerHTML += `<span style="color:${c.text}">${tok2.symbol}</span>` +
          (last2 != null ? `<span style="color:#f59e0b; font-weight:600">${last2.toFixed(2)}</span>` : '');
        chartLegend.appendChild(l2);
      }
    }

    chart.timeScale().fitContent();
  }

  // ── Full rebuild (chain/token change) ────────────────────────────────────
  async function rebuild() {
    // Style chain buttons
    for (const id of Object.keys(CHAIN_LABELS)) styleChainBtn(id);

    const tokens = CHAIN_TOKENS[currentChain];

    // Validate selectedToken exists on this chain; fall back to first
    if (!tokens.find(t => t.symbol === selectedToken)) {
      selectedToken = tokens[0].symbol;
      ctx.setState({ token: selectedToken });
    }

    // Populate compare dropdown
    populateCmpSelect();

    // Render tiles with loading state first
    grid.innerHTML = '';
    const tileMap = {};
    for (const tok of tokens) {
      const tile = makeTile(tok, null);
      grid.appendChild(tile);
      tileMap[tok.symbol] = tile;
    }

    // Fetch all prices in parallel
    const results = await Promise.all(tokens.map(t => fetchPrice(currentChain, t)));

    // Replace tiles with priced versions
    grid.innerHTML = '';
    for (let i = 0; i < tokens.length; i++) {
      grid.appendChild(makeTile(tokens[i], results[i]));
    }

    // Update chart
    await updateChart();
  }

  // ── Refresh prices on interval ────────────────────────────────────────────
  const refreshInterval = setInterval(async () => {
    const tokens = CHAIN_TOKENS[currentChain];
    const results = await Promise.all(tokens.map(t => fetchPrice(currentChain, t)));
    grid.innerHTML = '';
    for (let i = 0; i < tokens.length; i++) {
      grid.appendChild(makeTile(tokens[i], results[i]));
    }
  }, 30000);
  ctx.onCleanup(() => clearInterval(refreshInterval));

  // ── Initial render ────────────────────────────────────────────────────────
  await rebuild();
}
