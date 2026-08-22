
export async function render(ctx) {
  // ── Persisted state ────────────────────────────────────────────────────────
  const saved = ctx.state;
  let activeChain   = saved.chain    || 'bsc';
  let activeToken   = saved.token    || 'CAKE';
  let compareToken  = saved.compare  || 'none';
  let activePeriod  = saved.period   || '1D';

  // ── Token registry ─────────────────────────────────────────────────────────
  const CHAINS = [
    { id: 'bsc',      label: 'BNB Chain', flag: '🟡' },
    { id: 'ethereum', label: 'Ethereum',  flag: '🔵' },
    { id: 'base',     label: 'Base',      flag: '🔷' },
  ];

  const TOKENS = {
    CAKE:  {
      bsc:      { address: '0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82', protocol: 'v3' },
      ethereum: { address: '0x152649ea73beab28c5b49b26eb48f7ead6d4c898', protocol: 'v3' },
      base:     null,
    },
    WBNB:  {
      bsc:      { address: '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c', protocol: 'v3' },
      ethereum: null,
      base:     null,
    },
    USDT:  {
      bsc:      { address: '0x55d398326f99059ff775485246999027b3197955', protocol: 'v3' },
      ethereum: { address: '0xdac17f958d2ee523a2206206994597c13d831ec7', protocol: 'v3' },
      base:     null,
    },
    USDC:  {
      bsc:      { address: '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d', protocol: 'v3' },
      ethereum: { address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', protocol: 'v3' },
      base:     { address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', protocol: 'v3' },
    },
    ETH:   {
      bsc:      { address: '0x2170ed0880ac9a755fd29b2688956bd959f933f8', protocol: 'v3' },
      ethereum: { address: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2', protocol: 'v3' },
      base:     { address: '0x4200000000000000000000000000000000000006', protocol: 'v3' },
    },
    BTCB:  {
      bsc:      { address: '0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c', protocol: 'v3' },
      ethereum: null,
      base:     null,
    },
    XRP:   {
      bsc:      { address: '0x1d2f0da169ceb9fc7b3144628db156f3f6c60dbe', protocol: 'v3' },
      ethereum: null,
      base:     null,
    },
    ADA:   {
      bsc:      { address: '0x3ee2200efb3400fabb9aacf31297cbdd1d435d47', protocol: 'v3' },
      ethereum: null,
      base:     null,
    },
  };

  const TOKEN_NAMES = ['CAKE','WBNB','USDT','USDC','ETH','BTCB','XRP','ADA'];
  const PERIODS = ['1D','1W','1M','1Y'];
  const PERIOD_LABEL = { '1D':'1D','1W':'7D','1M':'30D','1Y':'1Y' };
  const PERIOD_DISPLAY = { '1D':'24 h','1W':'7 d','1M':'30 d','1Y':'1 y' };

  const c = ctx.theme.colors;
  const isDark = ctx.theme.dark;

  // ── DOM scaffold ───────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    font-family: system-ui, sans-serif;
    background: ${c.background};
    color: ${c.text};
    display: flex; flex-direction: column;
    height: 100%; overflow: hidden;
    box-sizing: border-box;
  `;

  ctx.mount.innerHTML = `
    <style>
      .ps-btn {
        background: none; border: 1px solid ${c.grid};
        color: ${c.text}; border-radius: 6px;
        padding: 4px 10px; cursor: pointer; font-size: 12px;
        transition: background .15s;
      }
      .ps-btn:hover  { background: ${c.grid}; }
      .ps-btn.active { background: ${c.accent}22; border-color: ${c.accent}; color: ${c.accent}; }
      .token-card {
        border: 1px solid ${c.grid}; border-radius: 8px;
        padding: 8px 10px; cursor: pointer;
        transition: border-color .15s, background .15s;
        background: ${isDark ? '#ffffff08' : '#00000005'};
      }
      .token-card:hover   { border-color: ${c.accent}88; }
      .token-card.active  { border-color: ${c.accent}; background: ${c.accent}14; }
      .token-card.missing { opacity: .45; cursor: default; }
      select.ps-sel {
        background: ${isDark ? '#ffffff12' : '#00000008'};
        color: ${c.text}; border: 1px solid ${c.grid};
        border-radius: 6px; padding: 4px 8px; font-size: 12px;
        cursor: pointer;
      }
      ::-webkit-scrollbar { width: 4px; }
      ::-webkit-scrollbar-thumb { background: ${c.grid}; border-radius: 4px; }
    </style>

    <!-- top bar -->
    <div id="topbar" style="display:flex;align-items:center;gap:8px;padding:10px 12px 6px;flex-shrink:0;flex-wrap:wrap;">
      <span style="font-weight:700;font-size:15px;margin-right:4px;">🥞 PancakeSwap</span>
      <div id="chain-btns" style="display:flex;gap:4px;"></div>
    </div>

    <!-- token grid -->
    <div id="grid" style="
      display:grid;grid-template-columns:repeat(4,1fr);gap:6px;
      padding:0 12px 8px;flex-shrink:0;
    "></div>

    <!-- chart panel -->
    <div style="flex:1;display:flex;flex-direction:column;min-height:0;padding:0 12px 10px;">
      <div id="chart-toolbar" style="display:flex;align-items:center;gap:6px;margin-bottom:6px;flex-wrap:wrap;">
        <span id="chart-title" style="font-weight:600;font-size:13px;flex:1;"></span>
        <label style="font-size:11px;color:${c.text}88;">vs</label>
        <select id="cmp-sel" class="ps-sel"></select>
        <div id="period-btns" style="display:flex;gap:4px;"></div>
      </div>
      <div id="chart-wrap" style="flex:1;min-height:0;position:relative;">
        <canvas id="chart-canvas" style="width:100%;height:100%;display:block;"></canvas>
        <div id="chart-msg" style="
          position:absolute;inset:0;display:none;
          align-items:center;justify-content:center;
          font-size:13px;color:${c.text}88;
        "></div>
        <div id="chart-legend" style="
          position:absolute;top:6px;left:8px;
          font-size:11px;line-height:1.6;pointer-events:none;
        "></div>
      </div>
    </div>
  `;

  const $  = id => document.getElementById(id);
  const chainBtns  = $('chain-btns');
  const grid       = $('grid');
  const chartTitle = $('chart-title');
  const cmpSel     = $('cmp-sel');
  const periodDiv  = $('period-btns');
  const canvas     = $('chart-canvas');
  const chartMsg   = $('chart-msg');
  const chartLegend= $('chart-legend');

  // ── Build chain buttons ────────────────────────────────────────────────────
  CHAINS.forEach(ch => {
    const b = document.createElement('button');
    b.className = 'ps-btn' + (ch.id === activeChain ? ' active' : '');
    b.textContent = ch.flag + ' ' + ch.label;
    b.onclick = () => {
      activeChain = ch.id;
      ctx.setState({ chain: activeChain });
      chainBtns.querySelectorAll('.ps-btn').forEach((x,i) => x.classList.toggle('active', CHAINS[i].id === activeChain));
      buildGrid();
      updateCompareSelect();
      drawChart();
    };
    chainBtns.appendChild(b);
  });

  // ── Build period buttons ───────────────────────────────────────────────────
  PERIODS.forEach(p => {
    const b = document.createElement('button');
    b.className = 'ps-btn' + (p === activePeriod ? ' active' : '');
    b.textContent = PERIOD_LABEL[p];
    b.onclick = () => {
      activePeriod = p;
      ctx.setState({ period: activePeriod });
      periodDiv.querySelectorAll('.ps-btn').forEach((x,i) => x.classList.toggle('active', PERIODS[i] === activePeriod));
      drawChart();
    };
    periodDiv.appendChild(b);
  });

  // ── Compare select ─────────────────────────────────────────────────────────
  function updateCompareSelect() {
    cmpSel.innerHTML = '';
    const none = document.createElement('option');
    none.value = 'none'; none.textContent = '—';
    cmpSel.appendChild(none);
    TOKEN_NAMES.forEach(sym => {
      if (sym === activeToken) return;
      const o = document.createElement('option');
      o.value = sym; o.textContent = sym;
      cmpSel.appendChild(o);
    });
    cmpSel.value = TOKEN_NAMES.includes(compareToken) && compareToken !== activeToken ? compareToken : 'none';
  }
  cmpSel.onchange = () => {
    compareToken = cmpSel.value;
    ctx.setState({ compare: compareToken });
    drawChart();
  };
  updateCompareSelect();

  // ── Price cache and fetch ──────────────────────────────────────────────────
  const priceCache = {};

  async function fetchCurrentPrice(sym) {
    const info = TOKENS[sym][activeChain];
    if (!info) return null;
    try {
      const url = `https://explorer.pancakeswap.com/api/cached/tokens/chart/${activeChain}/${info.address}/${info.protocol}/price?period=1D`;
      const r = await ctx.data.http({ url, cacheSeconds: 60 });
      if (r.status !== 200 || !Array.isArray(r.data) || !r.data.length) return null;
      const last = r.data[r.data.length - 1];
      const first = r.data[0];
      const price = parseFloat(last.close);
      const open  = parseFloat(first.open);
      const change = open ? ((price - open) / open) * 100 : 0;
      return { price, change };
    } catch { return null; }
  }

  async function fetchChart(sym, period) {
    const info = TOKENS[sym][activeChain];
    if (!info) return null;
    try {
      const url = `https://explorer.pancakeswap.com/api/cached/tokens/chart/${activeChain}/${info.address}/${info.protocol}/price?period=${period}`;
      const r = await ctx.data.http({ url, cacheSeconds: 30 });
      if (r.status !== 200 || !Array.isArray(r.data) || !r.data.length) return null;
      return r.data.map(d => ({
        t: new Date(d.bucket).getTime() / 1000,
        v: parseFloat(d.close),
      }));
    } catch { return null; }
  }

  // ── Token grid ─────────────────────────────────────────────────────────────
  function buildGrid() {
    grid.innerHTML = '';
    TOKEN_NAMES.forEach(sym => {
      const info = TOKENS[sym][activeChain];
      const missing = !info;
      const div = document.createElement('div');
      div.className = 'token-card' + (sym === activeToken ? ' active' : '') + (missing ? ' missing' : '');
      div.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <span style="font-weight:700;font-size:13px;">${sym}</span>
          ${missing ? '<span style="font-size:9px;background:#ff444422;color:#ff6666;border-radius:4px;padding:1px 5px;">N/A</span>' : ''}
        </div>
        <div id="price-${sym}" style="font-size:12px;color:${c.text}88;margin-top:2px;">—</div>
        <div id="chg-${sym}"   style="font-size:11px;margin-top:1px;">—</div>
      `;
      if (!missing) {
        div.onclick = () => {
          activeToken = sym;
          ctx.setState({ token: activeToken });
          grid.querySelectorAll('.token-card').forEach((el, i) =>
            el.classList.toggle('active', TOKEN_NAMES[i] === activeToken)
          );
          updateCompareSelect();
          drawChart();
        };
      }
      grid.appendChild(div);
    });
  }

  function fmt(price) {
    if (price === null) return '—';
    if (price >= 1000) return '$' + price.toLocaleString('en-US', { maximumFractionDigits: 0 });
    if (price >= 1)    return '$' + price.toFixed(4);
    return '$' + price.toPrecision(4);
  }

  async function refreshPrices() {
    await Promise.all(TOKEN_NAMES.map(async sym => {
      const el_p = document.getElementById('price-' + sym);
      const el_c = document.getElementById('chg-' + sym);
      if (!el_p) return;
      const info = TOKENS[sym][activeChain];
      if (!info) { el_p.textContent = 'Not indexed'; el_c.textContent = ''; return; }
      const d = await fetchCurrentPrice(sym);
      priceCache[sym] = d;
      if (!d) { el_p.textContent = 'N/A'; el_c.textContent = ''; return; }
      el_p.textContent = fmt(d.price);
      const up = d.change >= 0;
      el_c.style.color = up ? c.up : c.down;
      el_c.textContent = (up ? '▲ +' : '▼ ') + d.change.toFixed(2) + '%';
    }));
  }

  // ── Chart drawing ──────────────────────────────────────────────────────────
  function showMsg(txt) {
    chartMsg.style.display = 'flex';
    chartMsg.textContent = txt;
  }
  function hideMsg() { chartMsg.style.display = 'none'; }

  async function drawChart() {
    const sym  = activeToken;
    const cmp  = compareToken !== 'none' ? compareToken : null;
    const p    = activePeriod;

    chartTitle.textContent = cmp
      ? `${sym} vs ${cmp} — rebased to 100 (${PERIOD_DISPLAY[p]})`
      : `${sym} price — ${PERIOD_DISPLAY[p]}`;

    showMsg('Loading…');
    chartLegend.innerHTML = '';

    const [seriesA, seriesB] = await Promise.all([
      fetchChart(sym, p),
      cmp ? fetchChart(cmp, p) : Promise.resolve(null),
    ]);

    if (!seriesA) {
      showMsg(TOKENS[sym][activeChain] ? 'No chart data available' : `${sym} not indexed on ${activeChain}`);
      return;
    }
    hideMsg();

    const wrap = $('chart-wrap');
    const W = wrap.clientWidth  || 400;
    const H = wrap.clientHeight || 220;
    canvas.width  = W * devicePixelRatio;
    canvas.height = H * devicePixelRatio;
    canvas.style.width  = W + 'px';
    canvas.style.height = H + 'px';

    const ctx2 = canvas.getContext('2d');
    ctx2.scale(devicePixelRatio, devicePixelRatio);

    const PAD = { t: 12, r: 16, b: 28, l: 58 };
    const cw = W - PAD.l - PAD.r;
    const ch = H - PAD.t - PAD.b;

    ctx2.clearRect(0, 0, W, H);

    // Normalise to two parallel arrays
    let dataA, dataB;
    if (cmp && seriesB) {
      const base0A = seriesA[0].v;
      const base0B = seriesB[0].v;
      dataA = seriesA.map(d => ({ t: d.t, v: (d.v / base0A) * 100 }));
      dataB = seriesB.map(d => ({ t: d.t, v: (d.v / base0B) * 100 }));
    } else {
      dataA = seriesA;
      dataB = null;
    }

    const allVals = [...dataA.map(d => d.v), ...(dataB ? dataB.map(d => d.v) : [])];
    const minV = Math.min(...allVals);
    const maxV = Math.max(...allVals);
    const range = maxV - minV || 1;

    const xOf = t => PAD.l + ((t - dataA[0].t) / (dataA[dataA.length-1].t - dataA[0].t)) * cw;
    const yOf = v => PAD.t + (1 - (v - minV) / range) * ch;

    // Grid lines
    ctx2.strokeStyle = c.grid;
    ctx2.lineWidth = 0.5;
    const ticks = 4;
    for (let i = 0; i <= ticks; i++) {
      const y = PAD.t + (i / ticks) * ch;
      ctx2.beginPath(); ctx2.moveTo(PAD.l, y); ctx2.lineTo(PAD.l + cw, y); ctx2.stroke();
      const val = maxV - (i / ticks) * range;
      ctx2.fillStyle = c.text + '88';
      ctx2.font = '10px system-ui';
      ctx2.textAlign = 'right';
      const label = cmp && seriesB ? val.toFixed(1) : (val >= 1000 ? '$' + val.toFixed(0) : val < 1 ? '$' + val.toPrecision(3) : '$' + val.toFixed(3));
      ctx2.fillText(label, PAD.l - 4, y + 3);
    }

    // X axis labels
    const xLabelCount = Math.min(5, dataA.length);
    ctx2.fillStyle = c.text + '88';
    ctx2.font = '10px system-ui';
    ctx2.textAlign = 'center';
    for (let i = 0; i < xLabelCount; i++) {
      const idx = Math.round((i / (xLabelCount - 1)) * (dataA.length - 1));
      const d = dataA[idx];
      const x = xOf(d.t);
      const dt = new Date(d.t * 1000);
      const lbl = p === '1D'
        ? dt.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
        : dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      ctx2.fillText(lbl, x, H - 6);
    }

    // Draw line helper
    function drawLine(data, color, dashed) {
      if (!data || !data.length) return;
      ctx2.beginPath();
      ctx2.strokeStyle = color;
      ctx2.lineWidth = 2;
      if (dashed) ctx2.setLineDash([5, 4]);
      else        ctx2.setLineDash([]);
      data.forEach((d, i) => {
        const x = xOf(d.t), y = yOf(d.v);
        i === 0 ? ctx2.moveTo(x, y) : ctx2.lineTo(x, y);
      });
      ctx2.stroke();
      ctx2.setLineDash([]);
    }

    // Fill under primary
    ctx2.beginPath();
    dataA.forEach((d, i) => {
      const x = xOf(d.t), y = yOf(d.v);
      i === 0 ? ctx2.moveTo(x, y) : ctx2.lineTo(x, y);
    });
    ctx2.lineTo(xOf(dataA[dataA.length-1].t), PAD.t + ch);
    ctx2.lineTo(PAD.l, PAD.t + ch);
    ctx2.closePath();
    const grad = ctx2.createLinearGradient(0, PAD.t, 0, PAD.t + ch);
    grad.addColorStop(0, c.accent + '44');
    grad.addColorStop(1, c.accent + '00');
    ctx2.fillStyle = grad;
    ctx2.fill();

    drawLine(dataA, c.accent, false);
    if (dataB) drawLine(dataB, '#f59e0b', true);

    // Compare warning when cmp wanted but no data
    if (cmp && !seriesB) {
      chartMsg.style.display = 'flex';
      chartMsg.style.background = 'transparent';
      chartMsg.style.pointerEvents = 'none';
      chartMsg.style.alignItems = 'flex-end';
      chartMsg.style.justifyContent = 'flex-end';
      chartMsg.style.padding = '6px 10px';
      chartMsg.textContent = `⚠️ ${cmp} not indexed on ${activeChain} — showing ${sym} only`;
      chartMsg.style.fontSize = '11px';
      chartMsg.style.color = '#f59e0b';
      chartMsg.style.display = 'flex';
    }

    // Legend
    if (cmp && seriesB) {
      const lastA = dataA[dataA.length-1].v;
      const lastB = dataB[dataB.length-1].v;
      chartLegend.innerHTML = `
        <span style="color:${c.accent};font-weight:600;">— ${sym}</span>
        <span style="color:${c.text}88;"> ${lastA.toFixed(2)}</span><br>
        <span style="color:#f59e0b;font-weight:600;">╌ ${cmp}</span>
        <span style="color:${c.text}88;"> ${lastB.toFixed(2)}</span>
      `;
    }
  }

  // ── Initial render ─────────────────────────────────────────────────────────
  buildGrid();
  refreshPrices();
  drawChart();

  // ── Auto-refresh ───────────────────────────────────────────────────────────
  const timer = setInterval(() => {
    refreshPrices();
    drawChart();
  }, 30_000);

  // ── Resize ─────────────────────────────────────────────────────────────────
  const ro = new ResizeObserver(() => drawChart());
  ro.observe(ctx.mount);

  ctx.onCleanup(() => { clearInterval(timer); ro.disconnect(); });
}
