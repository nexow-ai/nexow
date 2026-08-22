
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Token registry ──────────────────────────────────────────────────────────
  const TOKENS = [
    { symbol: 'CAKE',  name: 'PancakeSwap',  addresses: { bsc: '0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82', ethereum: null, base: null } },
    { symbol: 'WBNB',  name: 'Wrapped BNB',  addresses: { bsc: '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c', ethereum: null, base: null } },
    { symbol: 'USDT',  name: 'Tether USD',   addresses: { bsc: '0x55d398326f99059ff775485246999027b3197955', ethereum: '0xdac17f958d2ee523a2206206994597c13d831ec7', base: null } },
    { symbol: 'USDC',  name: 'USD Coin',     addresses: { bsc: '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d', ethereum: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', base: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913' } },
    { symbol: 'ETH',   name: 'Ethereum',     addresses: { bsc: '0x2170ed0880ac9a755fd29b2688956bd959f933f8', ethereum: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2', base: '0x4200000000000000000000000000000000000006' } },
    { symbol: 'BTCB',  name: 'Bitcoin BEP20',addresses: { bsc: '0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c', ethereum: null, base: null } },
    { symbol: 'XRP',   name: 'XRP Token',    addresses: { bsc: '0x1d2f0da169ceb9fc7b3144628db156f3f6c60dbe', ethereum: null, base: null } },
    { symbol: 'ADA',   name: 'Cardano',      addresses: { bsc: '0x3ee2200efb3400fabb9aacf31297cbdd1d435d47', ethereum: null, base: null } },
  ];

  const CHAINS = [
    { id: 'bsc',      label: 'BNB Chain', flag: '🟡' },
    { id: 'ethereum', label: 'Ethereum',  flag: '🔵' },
    { id: 'base',     label: 'Base',      flag: '🔷' },
  ];

  const PERIODS = [
    { label: '1D', value: '1D' },
    { label: '1W', value: '1W' },
    { label: '1M', value: '1M' },
    { label: '1Y', value: '1Y' },
  ];

  // ── State ───────────────────────────────────────────────────────────────────
  let chain     = ctx.state.chain     || 'bsc';
  let period    = ctx.state.period    || '1W';
  let selected  = ctx.state.selected  || 'CAKE';
  let compareB  = ctx.state.compareB  || null;   // null = single mode
  let prices    = {};        // symbol → { usd, change24h }
  let refreshTimer = null;

  // ── Root layout ─────────────────────────────────────────────────────────────
  const root = ctx.mount;
  root.innerHTML = '';
  root.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};display:flex;flex-direction:column;height:100%;overflow:hidden;box-sizing:border-box;`;

  // ── Toolbar ─────────────────────────────────────────────────────────────────
  const toolbar = document.createElement('div');
  toolbar.style.cssText = `display:flex;align-items:center;gap:8px;padding:10px 12px 6px;flex-wrap:wrap;flex-shrink:0;`;
  root.appendChild(toolbar);

  // Title
  const title = document.createElement('span');
  title.textContent = '🥞 Token Explorer';
  title.style.cssText = `font-weight:700;font-size:15px;margin-right:4px;`;
  toolbar.appendChild(title);

  // Chain selector
  const chainSel = document.createElement('div');
  chainSel.style.cssText = `display:flex;gap:4px;margin-left:auto;`;
  CHAINS.forEach(c => {
    const btn = document.createElement('button');
    btn.dataset.chainId = c.id;
    btn.textContent = `${c.flag} ${c.label}`;
    btn.style.cssText = `border:none;border-radius:20px;padding:4px 10px;font-size:12px;cursor:pointer;font-weight:600;transition:all 0.15s;`;
    btn.onclick = () => { chain = c.id; ctx.setState({ chain }); renderAll(); };
    chainSel.appendChild(btn);
  });
  toolbar.appendChild(chainSel);

  // ── Body = token grid + chart panel ─────────────────────────────────────────
  const body = document.createElement('div');
  body.style.cssText = `display:flex;flex:1;overflow:hidden;gap:0;min-height:0;`;
  root.appendChild(body);

  // Token grid
  const gridWrap = document.createElement('div');
  gridWrap.style.cssText = `width:260px;flex-shrink:0;overflow-y:auto;padding:8px;display:flex;flex-direction:column;gap:6px;border-right:1px solid ${dark ? '#ffffff18' : '#00000012'};`;
  body.appendChild(gridWrap);

  // Chart panel
  const chartPanel = document.createElement('div');
  chartPanel.style.cssText = `flex:1;display:flex;flex-direction:column;min-width:0;padding:10px 14px 14px;`;
  body.appendChild(chartPanel);

  // Chart toolbar
  const chartBar = document.createElement('div');
  chartBar.style.cssText = `display:flex;align-items:center;gap:8px;margin-bottom:10px;flex-wrap:wrap;flex-shrink:0;`;
  chartPanel.appendChild(chartBar);

  const chartTitle = document.createElement('span');
  chartTitle.style.cssText = `font-weight:700;font-size:14px;`;
  chartBar.appendChild(chartTitle);

  // Compare B selector (dropdown)
  const compareLbl = document.createElement('span');
  compareLbl.textContent = 'vs';
  compareLbl.style.cssText = `font-size:12px;color:${colors.text}99;margin-left:4px;`;
  chartBar.appendChild(compareLbl);

  const compareSel = document.createElement('select');
  compareSel.style.cssText = `border:none;border-radius:16px;padding:3px 8px;font-size:12px;cursor:pointer;background:${dark ? '#ffffff14' : '#00000010'};color:${colors.text};`;
  chartBar.appendChild(compareSel);

  // Period buttons
  const periodRow = document.createElement('div');
  periodRow.style.cssText = `display:flex;gap:4px;margin-left:auto;`;
  PERIODS.forEach(p => {
    const btn = document.createElement('button');
    btn.dataset.period = p.value;
    btn.textContent = p.label;
    btn.style.cssText = `border:none;border-radius:16px;padding:3px 10px;font-size:12px;cursor:pointer;font-weight:600;transition:all 0.15s;`;
    btn.onclick = () => { period = p.value; ctx.setState({ period }); renderChart(); };
    periodRow.appendChild(btn);
  });
  chartBar.appendChild(periodRow);

  // Canvas
  const canvas = document.createElement('canvas');
  canvas.style.cssText = `flex:1;width:100%;min-height:0;display:block;`;
  chartPanel.appendChild(canvas);

  const chartMsg = document.createElement('div');
  chartMsg.style.cssText = `display:none;align-items:center;justify-content:center;flex:1;font-size:14px;color:${colors.text}88;text-align:center;padding:20px;`;
  chartPanel.appendChild(chartMsg);

  // ── Compare selector population ──────────────────────────────────────────────
  function buildCompareSel() {
    compareSel.innerHTML = '';
    const none = document.createElement('option');
    none.value = '';
    none.textContent = 'none (single)';
    compareSel.appendChild(none);
    TOKENS.forEach(t => {
      if (t.symbol === selected) return;
      const opt = document.createElement('option');
      opt.value = t.symbol;
      opt.textContent = t.symbol;
      compareSel.appendChild(opt);
    });
    compareSel.value = compareB || '';
  }

  compareSel.onchange = () => {
    compareB = compareSel.value || null;
    ctx.setState({ compareB });
    renderChart();
  };

  // ── Style helpers ────────────────────────────────────────────────────────────
  function styleChainBtns() {
    chainSel.querySelectorAll('button').forEach(b => {
      const active = b.dataset.chainId === chain;
      b.style.background = active ? colors.accent : (dark ? '#ffffff14' : '#00000010');
      b.style.color       = active ? '#fff' : colors.text;
    });
  }

  function stylePeriodBtns() {
    periodRow.querySelectorAll('button').forEach(b => {
      const active = b.dataset.period === period;
      b.style.background = active ? colors.accent : (dark ? '#ffffff14' : '#00000010');
      b.style.color       = active ? '#fff' : colors.text;
    });
  }

  // ── Fetch helpers ────────────────────────────────────────────────────────────
  const BASE = 'https://explorer.pancakeswap.com/api/cached/tokens/chart';

  async function fetchChart(address, chainId, per) {
    const url = `${BASE}/${chainId}/${address}/v3/price?period=${per}`;
    const res = await ctx.data.http({ url, cacheSeconds: 60 });
    if (res.status !== 200) throw new Error(res.text || `HTTP ${res.status}`);
    if (!Array.isArray(res.data) || res.data.length === 0) throw new Error('No chart data');
    return res.data.map(d => ({
      time: new Date(d.bucket).getTime() / 1000,
      close: parseFloat(d.close),
    })).filter(d => !isNaN(d.close));
  }

  async function fetchPrice(address, chainId) {
    // Latest candle from 1D period as price proxy
    const url = `${BASE}/${chainId}/${address}/v3/price?period=1D`;
    const res = await ctx.data.http({ url, cacheSeconds: 30 });
    if (res.status !== 200) return null;
    if (!Array.isArray(res.data) || res.data.length < 2) return null;
    const candles = res.data;
    const last  = parseFloat(candles[candles.length - 1].close);
    const first = parseFloat(candles[0].open || candles[0].close);
    if (isNaN(last) || isNaN(first)) return null;
    const change24h = first !== 0 ? ((last - first) / first) * 100 : 0;
    return { usd: last, change24h };
  }

  // ── Token card rendering ─────────────────────────────────────────────────────
  function buildGrid() {
    gridWrap.innerHTML = '';

    // Compare mode hint
    const hint = document.createElement('div');
    hint.textContent = 'Click to select · Use "vs" to compare';
    hint.style.cssText = `font-size:10px;color:${colors.text}66;padding:0 4px 4px;`;
    gridWrap.appendChild(hint);

    TOKENS.forEach(tok => {
      const hasAddr = !!tok.addresses[chain];
      const card = document.createElement('div');
      const isA = tok.symbol === selected;
      const isB = tok.symbol === compareB;
      let border = 'transparent';
      if (isA) border = colors.accent;
      if (isB) border = '#f4a500';
      card.style.cssText = `border-radius:10px;padding:10px 12px;cursor:${hasAddr ? 'pointer' : 'default'};
        background:${dark ? '#ffffff0d' : '#00000008'};border:2px solid ${border};
        opacity:${hasAddr ? 1 : 0.45};transition:all 0.15s;box-sizing:border-box;`;
      if (hasAddr) {
        card.onmouseenter = () => { if (!isA && !isB) card.style.background = dark ? '#ffffff18' : '#0000001a'; };
        card.onmouseleave = () => { card.style.background = dark ? '#ffffff0d' : '#00000008'; };
        card.onclick = () => {
          if (tok.symbol === selected) return;
          if (compareB && tok.symbol === compareB) { compareB = null; ctx.setState({ compareB }); }
          selected = tok.symbol;
          ctx.setState({ selected });
          buildCompareSel();
          buildGrid();
          renderChart();
          ctx.emit('symbol', tok.symbol);
        };
      }

      const row1 = document.createElement('div');
      row1.style.cssText = `display:flex;justify-content:space-between;align-items:center;`;
      const sym = document.createElement('span');
      sym.style.cssText = `font-weight:700;font-size:13px;`;
      sym.textContent = tok.symbol;
      if (isA) sym.style.color = colors.accent;
      if (isB) sym.style.color = '#f4a500';
      row1.appendChild(sym);

      const badge = document.createElement('span');
      if (!hasAddr) {
        badge.textContent = 'Not indexed';
        badge.style.cssText = `font-size:10px;background:${dark ? '#ffffff22' : '#00000018'};border-radius:8px;padding:2px 6px;color:${colors.text}88;`;
      } else {
        const p = prices[tok.symbol];
        if (p) {
          const sign = p.change24h >= 0 ? '+' : '';
          badge.textContent = `${sign}${p.change24h.toFixed(2)}%`;
          badge.style.cssText = `font-size:11px;font-weight:700;color:${p.change24h >= 0 ? colors.up : colors.down};`;
        } else {
          badge.textContent = '…';
          badge.style.cssText = `font-size:11px;color:${colors.text}66;`;
        }
      }
      row1.appendChild(badge);
      card.appendChild(row1);

      if (hasAddr) {
        const priceLine = document.createElement('div');
        const p = prices[tok.symbol];
        priceLine.textContent = p ? formatUSD(p.usd) : '—';
        priceLine.style.cssText = `font-size:12px;color:${colors.text}99;margin-top:3px;`;
        card.appendChild(priceLine);
      } else {
        const noteName = document.createElement('div');
        noteName.textContent = tok.name;
        noteName.style.cssText = `font-size:11px;color:${colors.text}55;margin-top:2px;`;
        card.appendChild(noteName);
      }
      gridWrap.appendChild(card);
    });
  }

  // ── Chart drawing ────────────────────────────────────────────────────────────
  function drawChart(seriesA, seriesB, labA, labB, isRebased) {
    canvas.style.display = 'block';
    chartMsg.style.display = 'none';

    const dpr = window.devicePixelRatio || 1;
    const W = canvas.offsetWidth;
    const H = canvas.offsetHeight;
    canvas.width  = W * dpr;
    canvas.height = H * dpr;
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);

    const PAD = { t: 14, r: 16, b: 36, l: 68 };
    const cW = W - PAD.l - PAD.r;
    const cH = H - PAD.t - PAD.b;
    if (cW < 20 || cH < 20) return;

    const allVals = [...seriesA.map(d => d.y), ...(seriesB ? seriesB.map(d => d.y) : [])];
    const minV = Math.min(...allVals);
    const maxV = Math.max(...allVals);
    const span = maxV - minV || 1;
    const minT = seriesA[0].x;
    const maxT = seriesA[seriesA.length - 1].x;
    const spanT = maxT - minT || 1;

    const toX = t  => PAD.l + ((t  - minT) / spanT) * cW;
    const toY = v  => PAD.t + (1 - (v - minV) / span) * cH;

    // Grid
    const gridColor = dark ? '#ffffff18' : '#00000012';
    g.strokeStyle = gridColor;
    g.lineWidth = 1;
    const yTicks = 5;
    g.fillStyle = colors.text + '88';
    g.font = '10px system-ui';
    g.textAlign = 'right';
    for (let i = 0; i <= yTicks; i++) {
      const v = minV + (span * i) / yTicks;
      const y = toY(v);
      g.beginPath(); g.moveTo(PAD.l, y); g.lineTo(W - PAD.r, y); g.stroke();
      g.fillText(isRebased ? v.toFixed(1) : formatUSD(v), PAD.l - 4, y + 3);
    }

    // X labels
    g.textAlign = 'center';
    const xTicks = Math.min(6, seriesA.length);
    for (let i = 0; i <= xTicks; i++) {
      const t = minT + (spanT * i) / xTicks;
      const x = toX(t);
      const d = new Date(t * 1000);
      const lbl = period === '1D'
        ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
      g.fillStyle = colors.text + '88';
      g.fillText(lbl, x, H - PAD.b + 14);
    }

    // Draw line helper
    function drawLine(series, color, label, dashed) {
      if (!series || series.length < 2) return;
      g.save();
      g.strokeStyle = color;
      g.lineWidth = 2;
      if (dashed) g.setLineDash([5, 4]);
      g.beginPath();
      series.forEach((d, i) => {
        const x = toX(d.x), y = toY(d.y);
        i === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
      });
      g.stroke();

      // Area fill
      g.globalAlpha = 0.08;
      g.fillStyle = color;
      g.lineTo(toX(series[series.length - 1].x), toY(minV));
      g.lineTo(toX(series[0].x), toY(minV));
      g.closePath();
      g.fill();
      g.restore();

      // Last price dot
      const last = series[series.length - 1];
      g.beginPath();
      g.arc(toX(last.x), toY(last.y), 4, 0, Math.PI * 2);
      g.fillStyle = color;
      g.fill();
    }

    drawLine(seriesA, colors.accent, labA, false);
    if (seriesB) drawLine(seriesB, '#f4a500', labB, true);

    // Legend
    let lx = PAD.l + 8;
    const ly = PAD.t + 16;
    [[labA, colors.accent, seriesA], seriesB ? [labB, '#f4a500', seriesB] : null].filter(Boolean).forEach(([lbl, col, ser]) => {
      const last = ser[ser.length - 1].y;
      const disp = isRebased ? `${last.toFixed(2)}` : formatUSD(last);
      g.fillStyle = col;
      g.font = 'bold 12px system-ui';
      g.textAlign = 'left';
      g.fillText(`${lbl}  ${disp}`, lx, ly);
      lx += g.measureText(`${lbl}  ${disp}`).width + 20;
    });
  }

  function showChartMsg(msg) {
    canvas.style.display = 'none';
    chartMsg.style.display = 'flex';
    chartMsg.textContent = msg;
  }

  // ── Rebase helper ────────────────────────────────────────────────────────────
  function rebase(closes) {
    if (!closes.length) return [];
    const base = closes[0].close;
    return closes.map(d => ({ x: d.time, y: base !== 0 ? (d.close / base) * 100 : 100 }));
  }

  function toXY(closes) {
    return closes.map(d => ({ x: d.time, y: d.close }));
  }

  // ── renderChart ──────────────────────────────────────────────────────────────
  async function renderChart() {
    stylePeriodBtns();
    const tokA = TOKENS.find(t => t.symbol === selected);
    if (!tokA) return;

    const isCompare = compareB && TOKENS.find(t => t.symbol === compareB)?.addresses[chain];
    const addrA = tokA.addresses[chain];

    if (!addrA) {
      const chainLabel = CHAINS.find(c => c.id === chain)?.label || chain;
      chartTitle.textContent = `${selected}`;
      showChartMsg(`⚠️ ${selected} is not indexed on ${chainLabel}`);
      return;
    }

    chartTitle.textContent = isCompare ? `${selected} vs ${compareB} — rebased to 100` : selected;
    showChartMsg('Loading chart…');

    try {
      const closesA = await fetchChart(addrA, chain, period);

      if (!isCompare) {
        // Single mode
        const serA = toXY(closesA);
        drawChart(serA, null, selected, null, false);
      } else {
        // Compare mode — fetch B
        const tokB = TOKENS.find(t => t.symbol === compareB);
        const addrB = tokB?.addresses[chain];
        let closesB;
        try { closesB = await fetchChart(addrB, chain, period); } catch { closesB = null; }

        // Align time ranges to the shorter one
        const minTime = Math.max(closesA[0].time, closesB ? closesB[0].time : closesA[0].time);
        const trimA = closesA.filter(d => d.time >= minTime);
        const trimB = closesB ? closesB.filter(d => d.time >= minTime) : null;

        const serA = rebase(trimA);
        const serB = trimB ? rebase(trimB) : null;
        drawChart(serA, serB, selected, compareB, true);

        if (!serB) {
          chartMsg.style.display = 'flex';
          chartMsg.style.position = 'absolute';
          chartMsg.textContent = `⚠️ ${compareB} chart unavailable on this chain — showing ${selected} only`;
          canvas.style.display = 'block';
        }
      }
    } catch (e) {
      showChartMsg(`⚠️ ${e.message}`);
    }
  }

  // ── Price refresh ────────────────────────────────────────────────────────────
  async function refreshPrices() {
    const visibleTokens = TOKENS.filter(t => t.addresses[chain]);
    await Promise.all(visibleTokens.map(async tok => {
      const p = await fetchPrice(tok.addresses[chain], chain);
      if (p) prices[tok.symbol] = p;
      else delete prices[tok.symbol];
    }));
    buildGrid();
  }

  // ── Full re-render on chain change ───────────────────────────────────────────
  async function renderAll() {
    prices = {};
    styleChainBtns();
    buildGrid();
    buildCompareSel();
    renderChart();
    await refreshPrices();
    buildGrid();
  }

  // ── Format helpers ───────────────────────────────────────────────────────────
  function formatUSD(n) {
    if (n === undefined || n === null || isNaN(n)) return '—';
    if (n >= 1000) return '$' + n.toLocaleString(undefined, { maximumFractionDigits: 2 });
    if (n >= 1)    return '$' + n.toFixed(4);
    if (n >= 0.01) return '$' + n.toFixed(6);
    return '$' + n.toExponential(3);
  }

  // ── Resize observer ──────────────────────────────────────────────────────────
  const ro = new ResizeObserver(() => renderChart());
  ro.observe(canvas);
  ctx.onCleanup(() => ro.disconnect());

  // ── Theme changes ────────────────────────────────────────────────────────────
  ctx.onThemeChange(() => renderAll());

  // ── Auto-refresh prices every 30s ───────────────────────────────────────────
  refreshTimer = setInterval(() => refreshPrices(), 30_000);
  ctx.onCleanup(() => clearInterval(refreshTimer));

  // ── Boot ─────────────────────────────────────────────────────────────────────
  buildCompareSel();
  await renderAll();
}
