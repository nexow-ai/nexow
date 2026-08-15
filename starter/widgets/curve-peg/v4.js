
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Persisted state ──────────────────────────────────────────────────────
  const saved = ctx.state;
  let window30 = saved.window || '30d';
  let threshold = saved.threshold != null ? saved.threshold : 10; // basis points
  let activeTab = saved.tab || 'peg';
  let selectedPair = saved.pair || 0;
  let pairInterval = saved.pairInterval || '1h';

  const WINDOWS = ['7d', '30d', '90d', '1y'];
  const WINDOW_DAYS = { '7d': 7, '30d': 30, '90d': 90, '1y': 365 };

  // ── Token registry ────────────────────────────────────────────────────────
  const TOKENS = [
    { symbol: 'USDT',   addr: '0xdac17f958d2ee523a2206206994597c13d831ec7', color: '#26a17b' },
    { symbol: 'USDC',   addr: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', color: '#2775ca' },
    { symbol: 'DAI',    addr: '0x6b175474e89094c44da98b954eedeac495271d0f', color: '#f5ac37' },
    { symbol: 'crvUSD', addr: '0xf939e0a03fb07f59a73314e73794be0e57ac1b4e', color: '#e84142' },
    { symbol: 'FRAX',   addr: '0x853d955acef822db058eb8505911ed77f175b99e', color: '#000000' },
    { symbol: 'TUSD',   addr: '0x0000000000085d4780b73119b644ae5ecd22b376', color: '#002868' },
  ];

  // ── Pair registry ─────────────────────────────────────────────────────────
  const PAIRS = [
    { label: 'USDT / USDC', pool: '0xbebc44782c7db0a1a60cb6fe97d0b483032ff1c7', main: '0xdac17f958d2ee523a2206206994597c13d831ec7', ref: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' },
    { label: 'USDC / DAI',  pool: '0xbebc44782c7db0a1a60cb6fe97d0b483032ff1c7', main: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', ref: '0x6b175474e89094c44da98b954eedeac495271d0f' },
    { label: 'crvUSD / USDT', pool: '0x390f3595bca2df7d23783dfd126427cceb997bf4', main: '0xf939e0a03fb07f59a73314e73794be0e57ac1b4e', ref: '0xdac17f958d2ee523a2206206994597c13d831ec7' },
    { label: 'crvUSD / USDC', pool: '0x4dece678ceceb27446b35c672dc7d61f30bad69e', main: '0xf939e0a03fb07f59a73314e73794be0e57ac1b4e', ref: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' },
    { label: 'FRAX / USDC', pool: '0xdcef968d416a41cdac0ed8702fac8128a64241a2', main: '0x853d955acef822db058eb8505911ed77f175b99e', ref: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' },
  ];

  const PAIR_INTERVALS = ['1h', '4h', '1d'];

  // ── Root layout ───────────────────────────────────────────────────────────
  const root = ctx.mount;
  root.innerHTML = '';
  root.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};height:100%;display:flex;flex-direction:column;overflow:hidden;box-sizing:border-box;`;

  // ── Toolbar ───────────────────────────────────────────────────────────────
  const toolbar = document.createElement('div');
  toolbar.style.cssText = `display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid ${colors.grid};flex-shrink:0;flex-wrap:wrap;`;
  root.appendChild(toolbar);

  // Tab buttons
  const tabBar = document.createElement('div');
  tabBar.style.cssText = `display:flex;gap:4px;margin-right:8px;`;
  toolbar.appendChild(tabBar);

  function makeTab(label, key) {
    const btn = document.createElement('button');
    btn.textContent = label;
    btn.dataset.key = key;
    btn.style.cssText = `padding:4px 10px;border-radius:6px;border:none;cursor:pointer;font-size:12px;font-weight:600;transition:background 0.15s;`;
    tabBar.appendChild(btn);
    return btn;
  }
  const tabPeg = makeTab('Peg Watch', 'peg');
  const tabPair = makeTab('Pair View', 'pair');

  // Separator
  const sep = document.createElement('div');
  sep.style.cssText = `width:1px;height:20px;background:${colors.grid};margin:0 4px;`;
  toolbar.appendChild(sep);

  // Window selector
  const winLabel = document.createElement('span');
  winLabel.textContent = 'Window:';
  winLabel.style.cssText = `font-size:11px;color:${colors.text}88;margin-right:2px;`;
  toolbar.appendChild(winLabel);

  const winBtns = {};
  WINDOWS.forEach(w => {
    const b = document.createElement('button');
    b.textContent = w;
    b.style.cssText = `padding:3px 8px;border-radius:5px;border:none;cursor:pointer;font-size:11px;font-weight:600;transition:background 0.15s;`;
    toolbar.appendChild(b);
    winBtns[w] = b;
  });

  // Threshold control
  const sep2 = document.createElement('div');
  sep2.style.cssText = `width:1px;height:20px;background:${colors.grid};margin:0 4px;`;
  toolbar.appendChild(sep2);

  const thrLabel = document.createElement('span');
  thrLabel.style.cssText = `font-size:11px;color:${colors.text}88;`;
  toolbar.appendChild(thrLabel);

  const thrInput = document.createElement('input');
  thrInput.type = 'number';
  thrInput.min = '1';
  thrInput.max = '500';
  thrInput.value = threshold;
  thrInput.style.cssText = `width:52px;padding:3px 6px;border-radius:5px;border:1px solid ${colors.grid};background:${colors.background};color:${colors.text};font-size:11px;font-weight:600;`;
  toolbar.appendChild(thrInput);

  const thrUnit = document.createElement('span');
  thrUnit.textContent = 'bp';
  thrUnit.style.cssText = `font-size:11px;color:${colors.text}88;`;
  toolbar.appendChild(thrUnit);

  // Pair-view controls (shown/hidden)
  const pairControls = document.createElement('div');
  pairControls.style.cssText = `display:flex;align-items:center;gap:6px;margin-left:auto;`;
  toolbar.appendChild(pairControls);

  const pairSelect = document.createElement('select');
  pairSelect.style.cssText = `padding:3px 6px;border-radius:5px;border:1px solid ${colors.grid};background:${colors.background};color:${colors.text};font-size:11px;cursor:pointer;`;
  PAIRS.forEach((p, i) => {
    const o = document.createElement('option');
    o.value = i;
    o.textContent = p.label;
    pairSelect.appendChild(o);
  });
  pairSelect.value = selectedPair;
  pairControls.appendChild(pairSelect);

  const intervalBtns = {};
  PAIR_INTERVALS.forEach(iv => {
    const b = document.createElement('button');
    b.textContent = iv;
    b.style.cssText = `padding:3px 8px;border-radius:5px;border:none;cursor:pointer;font-size:11px;font-weight:600;`;
    pairControls.appendChild(b);
    intervalBtns[iv] = b;
  });

  // ── Content area ──────────────────────────────────────────────────────────
  const content = document.createElement('div');
  content.style.cssText = `flex:1;overflow:auto;padding:10px 12px;`;
  root.appendChild(content);

  // ── Style helpers ─────────────────────────────────────────────────────────
  function updateTabStyles() {
    [tabPeg, tabPair].forEach(b => {
      const active = b.dataset.key === activeTab;
      b.style.background = active ? colors.accent : (dark ? '#ffffff18' : '#00000010');
      b.style.color = active ? '#fff' : colors.text;
    });
    pairControls.style.display = activeTab === 'pair' ? 'flex' : 'none';
  }

  function updateWinStyles() {
    WINDOWS.forEach(w => {
      const active = w === window30;
      winBtns[w].style.background = active ? colors.accent : (dark ? '#ffffff18' : '#00000010');
      winBtns[w].style.color = active ? '#fff' : colors.text;
    });
    thrLabel.textContent = `Flag >${threshold} bp:`;
  }

  function updateIntervalStyles() {
    PAIR_INTERVALS.forEach(iv => {
      const active = iv === pairInterval;
      intervalBtns[iv].style.background = active ? colors.accent : (dark ? '#ffffff18' : '#00000010');
      intervalBtns[iv].style.color = active ? '#fff' : colors.text;
    });
  }

  updateTabStyles();
  updateWinStyles();
  updateIntervalStyles();

  // ── Event wiring ──────────────────────────────────────────────────────────
  tabPeg.onclick = () => { activeTab = 'peg'; ctx.setState({ tab: activeTab }); updateTabStyles(); renderPegView(); };
  tabPair.onclick = () => { activeTab = 'pair'; ctx.setState({ tab: activeTab }); updateTabStyles(); renderPairView(); };

  WINDOWS.forEach(w => {
    winBtns[w].onclick = () => {
      window30 = w;
      ctx.setState({ window: w });
      updateWinStyles();
      if (activeTab === 'peg') renderPegView();
      else renderPairView();
    };
  });

  thrInput.addEventListener('change', () => {
    const v = parseInt(thrInput.value);
    if (!isNaN(v) && v >= 1) {
      threshold = v;
      ctx.setState({ threshold });
      updateWinStyles();
      if (activeTab === 'peg') renderPegView();
    }
  });
  thrInput.addEventListener('keydown', e => { if (e.key === 'Enter') thrInput.blur(); });

  pairSelect.onchange = () => {
    selectedPair = parseInt(pairSelect.value);
    ctx.setState({ pair: selectedPair });
    renderPairView();
  };

  PAIR_INTERVALS.forEach(iv => {
    intervalBtns[iv].onclick = () => {
      pairInterval = iv;
      ctx.setState({ pairInterval });
      updateIntervalStyles();
      renderPairView();
    };
  });

  // ── Utility ───────────────────────────────────────────────────────────────
  function bp(price) { return Math.round((price - 1) * 10000); }
  function absBp(price) { return Math.abs(bp(price)); }
  function fmtBp(v) { return (v >= 0 ? '+' : '') + v + ' bp'; }
  function fmtDate(ts) {
    const d = new Date(ts * 1000);
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }
  function bpColor(absDev) {
    if (absDev >= 20) return colors.down;
    if (absDev >= threshold) return '#f59e0b';
    return colors.up;
  }

  // ── Fetch helpers ─────────────────────────────────────────────────────────
  async function fetchTokenHistory(addr, days) {
    const now = Math.floor(Date.now() / 1000);
    const start = now - days * 86400;
    const url = `https://prices.curve.finance/v1/usd_price/ethereum/${addr}/history?interval=day&start=${start}&end=${now}`;
    const r = await ctx.data.http({ url, cacheSeconds: 3600 });
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    return (r.data?.data || []).map(d => ({
      price: d.price,
      time: Math.floor(new Date(d.timestamp.endsWith('Z') ? d.timestamp : d.timestamp + 'Z').getTime() / 1000)
    }));
  }

  async function fetchPoolHistory(pair, intervalStr, days) {
    const now = Math.floor(Date.now() / 1000);
    const start = now - days * 86400;
    const aggMap = { '1h': [1, 'hour'], '4h': [4, 'hour'], '1d': [1, 'day'] };
    const [num, unit] = aggMap[intervalStr] || [1, 'hour'];
    const url = `https://prices.curve.finance/v1/ohlc/ethereum/${pair.pool}?main_token=${pair.main}&reference_token=${pair.ref}&agg_number=${num}&agg_units=${unit}&start=${start}&end=${now}`;
    const r = await ctx.data.http({ url, cacheSeconds: 900 });
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    return r.data?.data || [];
  }

  // ── PEG VIEW ──────────────────────────────────────────────────────────────
  async function renderPegView() {
    content.innerHTML = `<div style="color:${colors.text}88;font-size:13px;padding:20px;text-align:center;">Loading ${window30} data…</div>`;
    const days = WINDOW_DAYS[window30];

    let rows;
    try {
      rows = await Promise.all(TOKENS.map(async tk => {
        const pts = await fetchTokenHistory(tk.addr, days);
        return { tk, pts };
      }));
    } catch (e) {
      content.innerHTML = `<div style="color:${colors.down};padding:20px;font-size:13px;">Error: ${e.message}</div>`;
      return;
    }

    // Compute stats and rank by worst absolute deviation
    const cards = rows.map(({ tk, pts }) => {
      if (!pts.length) return { tk, pts: [], current: 1, worstBp: 0, worstIdx: 0, avgBp: 0, minBp: 0, maxBp: 0 };
      const current = pts[pts.length - 1].price;
      let worstBp = 0, worstIdx = 0;
      let sumBp = 0, minBp = Infinity, maxBp = -Infinity;
      pts.forEach((p, i) => {
        const b = bp(p.price);
        const ab = Math.abs(b);
        if (ab > Math.abs(worstBp)) { worstBp = b; worstIdx = i; }
        sumBp += b;
        if (b < minBp) minBp = b;
        if (b > maxBp) maxBp = b;
      });
      return { tk, pts, current, worstBp, worstIdx, avgBp: Math.round(sumBp / pts.length), minBp, maxBp };
    });

    cards.sort((a, b) => Math.abs(b.worstBp) - Math.abs(a.worstBp));

    content.innerHTML = '';
    const grid = document.createElement('div');
    grid.style.cssText = `display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:12px;`;
    content.appendChild(grid);

    cards.forEach(card => drawPegCard(grid, card, days));
  }

  function drawPegCard(container, { tk, pts, current, worstBp, worstIdx, avgBp, minBp, maxBp }, days) {
    const currentBp = pts.length ? bp(current) : 0;
    const absCurrent = Math.abs(currentBp);
    const flagged = absCurrent >= threshold;

    const card = document.createElement('div');
    card.style.cssText = `background:${dark ? '#ffffff0a' : '#00000007'};border:1px solid ${flagged ? bpColor(absCurrent) : colors.grid};border-radius:10px;padding:12px;box-sizing:border-box;position:relative;`;

    // Flag badge
    if (flagged) {
      const badge = document.createElement('div');
      badge.textContent = '⚑ FLAGGED';
      badge.style.cssText = `position:absolute;top:10px;right:10px;background:${bpColor(absCurrent)};color:#fff;font-size:9px;font-weight:800;padding:2px 6px;border-radius:4px;letter-spacing:0.05em;`;
      card.appendChild(badge);
    }

    // Header
    const hdr = document.createElement('div');
    hdr.style.cssText = `display:flex;align-items:center;gap:8px;margin-bottom:8px;`;
    const dot = document.createElement('div');
    dot.style.cssText = `width:10px;height:10px;border-radius:50%;background:${tk.color === '#000000' ? (dark ? '#ccc' : '#555') : tk.color};flex-shrink:0;`;
    hdr.appendChild(dot);
    const sym = document.createElement('span');
    sym.textContent = tk.symbol;
    sym.style.cssText = `font-weight:700;font-size:14px;`;
    hdr.appendChild(sym);
    const price = document.createElement('span');
    price.textContent = `$${current.toFixed(5)}`;
    price.style.cssText = `font-size:13px;color:${colors.text}99;margin-left:4px;`;
    hdr.appendChild(price);
    card.appendChild(hdr);

    // Current deviation
    const devRow = document.createElement('div');
    devRow.style.cssText = `display:flex;gap:16px;margin-bottom:10px;flex-wrap:wrap;`;
    const devItems = [
      ['Now', fmtBp(currentBp), bpColor(absCurrent)],
      ['Worst', fmtBp(worstBp), bpColor(Math.abs(worstBp))],
      ['Avg', fmtBp(avgBp), colors.text + 'bb'],
      [`${window30} range`, `${fmtBp(minBp)} / ${fmtBp(maxBp)}`, colors.text + '88'],
    ];
    devItems.forEach(([label, val, col]) => {
      const item = document.createElement('div');
      item.innerHTML = `<div style="font-size:9px;color:${colors.text}66;text-transform:uppercase;letter-spacing:0.05em;">${label}</div><div style="font-size:12px;font-weight:700;color:${col};">${val}</div>`;
      devRow.appendChild(item);
    });
    card.appendChild(devRow);

    // Sparkline
    const cvs = document.createElement('canvas');
    cvs.width = 400; cvs.height = 64;
    cvs.style.cssText = `width:100%;height:64px;display:block;`;
    card.appendChild(cvs);
    container.appendChild(card);

    drawSparkline(cvs, pts, worstIdx, worstBp, tk.color);
  }

  function drawSparkline(cvs, pts, worstIdx, worstBp, tokenColor) {
    const W = cvs.width, H = cvs.height;
    const g = cvs.getContext('2d');
    g.clearRect(0, 0, W, H);
    if (!pts.length) { g.fillStyle = colors.text + '44'; g.font = '11px system-ui'; g.fillText('No data', W/2-20, H/2); return; }

    const bpVals = pts.map(p => bp(p.price));
    let lo = Math.min(...bpVals), hi = Math.max(...bpVals);
    const pad = Math.max(2, Math.abs(hi - lo) * 0.15);
    lo -= pad; hi += pad;
    if (hi === lo) { hi += 5; lo -= 5; }

    const PAD = { l: 6, r: 6, t: 8, b: 8 };
    const uw = W - PAD.l - PAD.r;
    const uh = H - PAD.t - PAD.b;

    function xOf(i) { return PAD.l + (i / (pts.length - 1 || 1)) * uw; }
    function yOf(v) { return PAD.t + (1 - (v - lo) / (hi - lo)) * uh; }

    // Zero line
    const y0 = yOf(0);
    g.setLineDash([3, 3]);
    g.strokeStyle = colors.text + '33';
    g.lineWidth = 1;
    g.beginPath(); g.moveTo(PAD.l, y0); g.lineTo(W - PAD.r, y0); g.stroke();
    g.setLineDash([]);

    // Threshold bands
    if (threshold > 0) {
      const yTh = yOf(threshold), yThN = yOf(-threshold);
      g.fillStyle = colors.down + '18';
      g.fillRect(PAD.l, PAD.t, uw, Math.max(0, yTh - PAD.t));
      g.fillRect(PAD.l, yThN, uw, Math.max(0, H - PAD.b - yThN));
    }

    // Area fill
    const baseCol = tokenColor === '#000000' ? (dark ? '#cccccc' : '#555555') : tokenColor;
    const grad = g.createLinearGradient(0, PAD.t, 0, H - PAD.b);
    grad.addColorStop(0, baseCol + '55');
    grad.addColorStop(1, baseCol + '00');
    g.beginPath();
    g.moveTo(xOf(0), yOf(bpVals[0]));
    pts.forEach((_, i) => { if (i > 0) g.lineTo(xOf(i), yOf(bpVals[i])); });
    g.lineTo(xOf(pts.length - 1), H - PAD.b);
    g.lineTo(xOf(0), H - PAD.b);
    g.closePath();
    g.fillStyle = grad;
    g.fill();

    // Line
    g.beginPath();
    g.strokeStyle = baseCol;
    g.lineWidth = 1.5;
    pts.forEach((_, i) => { i === 0 ? g.moveTo(xOf(i), yOf(bpVals[i])) : g.lineTo(xOf(i), yOf(bpVals[i])); });
    g.stroke();

    // Worst marker
    const wx = xOf(worstIdx), wy = yOf(worstBp);
    g.strokeStyle = colors.down;
    g.lineWidth = 1;
    g.setLineDash([2, 2]);
    g.beginPath(); g.moveTo(wx, PAD.t); g.lineTo(wx, H - PAD.b); g.stroke();
    g.setLineDash([]);
    g.beginPath();
    g.arc(wx, wy, 4, 0, Math.PI * 2);
    g.strokeStyle = colors.down;
    g.lineWidth = 1.5;
    g.fillStyle = colors.background;
    g.fill(); g.stroke();

    // Worst label
    const label = `${fmtDate(pts[worstIdx].time)} ${fmtBp(worstBp)}`;
    g.font = 'bold 8.5px system-ui';
    const tw = g.measureText(label).width;
    const lx = Math.min(wx + 4, W - PAD.r - tw - 4);
    const ly = wy < PAD.t + 14 ? wy + 14 : wy - 4;
    g.fillStyle = colors.down + 'ee';
    g.beginPath();
    const rx = lx - 3, ry = ly - 10, rw = tw + 6, rh = 13, rr = 3;
    g.moveTo(rx + rr, ry); g.lineTo(rx + rw - rr, ry); g.quadraticCurveTo(rx + rw, ry, rx + rw, ry + rr);
    g.lineTo(rx + rw, ry + rh - rr); g.quadraticCurveTo(rx + rw, ry + rh, rx + rw - rr, ry + rh);
    g.lineTo(rx + rr, ry + rh); g.quadraticCurveTo(rx, ry + rh, rx, ry + rh - rr);
    g.lineTo(rx, ry + rr); g.quadraticCurveTo(rx, ry, rx + rr, ry);
    g.closePath(); g.fill();
    g.fillStyle = '#fff';
    g.fillText(label, lx, ly);

    // Current dot
    const ci = pts.length - 1;
    const cx2 = xOf(ci), cy2 = yOf(bpVals[ci]);
    const cCol = bpColor(Math.abs(bpVals[ci]));
    g.beginPath(); g.arc(cx2, cy2, 3.5, 0, Math.PI * 2);
    g.fillStyle = cCol; g.fill();
  }

  // ── PAIR VIEW ─────────────────────────────────────────────────────────────
  async function renderPairView() {
    content.innerHTML = `<div style="color:${colors.text}88;font-size:13px;padding:20px;text-align:center;">Loading pair data…</div>`;
    const pair = PAIRS[selectedPair];
    const days = WINDOW_DAYS[window30];
    updateIntervalStyles();

    let candles;
    try {
      candles = await fetchPoolHistory(pair, pairInterval, days);
    } catch (e) {
      content.innerHTML = `<div style="color:${colors.down};padding:20px;font-size:13px;">Error: ${e.message}</div>`;
      return;
    }

    if (!candles.length) {
      content.innerHTML = `<div style="color:${colors.text}88;padding:20px;font-size:13px;">No data for ${pair.label} over ${window30}.</div>`;
      return;
    }

    content.innerHTML = '';

    // Chart container
    const chartWrap = document.createElement('div');
    chartWrap.style.cssText = `position:relative;width:100%;`;
    content.appendChild(chartWrap);

    const cvs = document.createElement('canvas');
    cvs.style.cssText = `width:100%;display:block;`;
    chartWrap.appendChild(cvs);

    // Info strip
    const infoStrip = document.createElement('div');
    infoStrip.style.cssText = `display:flex;flex-wrap:wrap;gap:16px;margin-top:12px;padding:10px 14px;background:${dark?'#ffffff0a':'#00000007'};border-radius:8px;border:1px solid ${colors.grid};`;
    content.appendChild(infoStrip);

    function drawPairChart() {
      const rect = cvs.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const W = Math.round(rect.width * dpr) || 600;
      const H = Math.round(Math.min(rect.width * 0.45, 340) * dpr);
      cvs.width = W; cvs.height = H;
      cvs.style.height = (H / dpr) + 'px';

      const g = cvs.getContext('2d');
      g.clearRect(0, 0, W, H);

      const bpVals = candles.map(c => bp(c.close));
      const bpHi = candles.map(c => bp(c.high));
      const bpLo = candles.map(c => bp(c.low));
      const allVals = [...bpHi, ...bpLo];
      let lo = Math.min(...allVals), hi = Math.max(...allVals);
      const spread = Math.max(Math.abs(hi - lo), 5);
      lo -= spread * 0.1; hi += spread * 0.1;

      const PAD = { l: 44 * dpr, r: 12 * dpr, t: 14 * dpr, b: 28 * dpr };
      const uw = W - PAD.l - PAD.r;
      const uh = H - PAD.t - PAD.b;
      const n = candles.length;

      function xOf(i) { return PAD.l + (i / (n - 1 || 1)) * uw; }
      function yOf(v) { return PAD.t + (1 - (v - lo) / (hi - lo)) * uh; }

      const fs = 9 * dpr;
      g.font = `${fs}px system-ui`;

      // Grid lines & Y labels
      const yticks = 5;
      for (let i = 0; i <= yticks; i++) {
        const v = lo + (hi - lo) * (i / yticks);
        const y = yOf(v);
        g.strokeStyle = colors.grid + '55';
        g.lineWidth = 0.5;
        g.setLineDash([3 * dpr, 3 * dpr]);
        g.beginPath(); g.moveTo(PAD.l, y); g.lineTo(W - PAD.r, y); g.stroke();
        g.setLineDash([]);
        g.fillStyle = colors.text + '77';
        g.textAlign = 'right';
        g.fillText(Math.round(v) + 'bp', PAD.l - 4 * dpr, y + fs * 0.35);
      }

      // Threshold band
      if (threshold > 0) {
        const yTh = yOf(threshold), yThN = yOf(-threshold);
        g.fillStyle = colors.down + '15';
        if (yTh > PAD.t) g.fillRect(PAD.l, PAD.t, uw, yTh - PAD.t);
        if (yThN < H - PAD.b) g.fillRect(PAD.l, yThN, uw, H - PAD.b - yThN);
      }

      // Peg line
      const y0 = yOf(0);
      g.setLineDash([4 * dpr, 4 * dpr]);
      g.strokeStyle = colors.text + '55';
      g.lineWidth = 1 * dpr;
      g.beginPath(); g.moveTo(PAD.l, y0); g.lineTo(W - PAD.r, y0); g.stroke();
      g.setLineDash([]);
      g.fillStyle = colors.text + '55'; g.textAlign = 'right';
      g.fillText('$1', PAD.l - 4 * dpr, y0 + fs * 0.35);

      // Hi/lo band
      g.beginPath();
      g.moveTo(xOf(0), yOf(bpHi[0]));
      for (let i = 1; i < n; i++) g.lineTo(xOf(i), yOf(bpHi[i]));
      for (let i = n - 1; i >= 0; i--) g.lineTo(xOf(i), yOf(bpLo[i]));
      g.closePath();
      g.fillStyle = colors.accent + '22';
      g.fill();

      // Close line
      g.beginPath();
      g.strokeStyle = colors.accent;
      g.lineWidth = 1.5 * dpr;
      candles.forEach((_, i) => { i === 0 ? g.moveTo(xOf(i), yOf(bpVals[i])) : g.lineTo(xOf(i), yOf(bpVals[i])); });
      g.stroke();

      // Worst marker
      let worstBp = 0, worstIdx = 0;
      bpVals.forEach((v, i) => { if (Math.abs(v) > Math.abs(worstBp)) { worstBp = v; worstIdx = i; } });

      const wx = xOf(worstIdx), wy = yOf(worstBp);
      g.setLineDash([2 * dpr, 2 * dpr]);
      g.strokeStyle = colors.down + 'cc';
      g.lineWidth = 1 * dpr;
      g.beginPath(); g.moveTo(wx, PAD.t); g.lineTo(wx, H - PAD.b); g.stroke();
      g.setLineDash([]);
      g.beginPath(); g.arc(wx, wy, 4 * dpr, 0, Math.PI * 2);
      g.fillStyle = colors.background; g.strokeStyle = colors.down; g.lineWidth = 1.5 * dpr;
      g.fill(); g.stroke();

      const wLabel = `${fmtDate(candles[worstIdx].time)} ${fmtBp(worstBp)}`;
      g.font = `bold ${fs}px system-ui`;
      const tw = g.measureText(wLabel).width;
      const lx = Math.min(wx + 5 * dpr, W - PAD.r - tw - 8 * dpr);
      const ly = wy < PAD.t + 16 * dpr ? wy + 16 * dpr : wy - 5 * dpr;
      g.fillStyle = colors.down + 'ee';
      const rx2 = lx - 3 * dpr, ry2 = ly - 11 * dpr, rw2 = tw + 6 * dpr, rh2 = 14 * dpr, rr2 = 3 * dpr;
      g.beginPath();
      g.moveTo(rx2 + rr2, ry2); g.lineTo(rx2 + rw2 - rr2, ry2); g.quadraticCurveTo(rx2 + rw2, ry2, rx2 + rw2, ry2 + rr2);
      g.lineTo(rx2 + rw2, ry2 + rh2 - rr2); g.quadraticCurveTo(rx2 + rw2, ry2 + rh2, rx2 + rw2 - rr2, ry2 + rh2);
      g.lineTo(rx2 + rr2, ry2 + rh2); g.quadraticCurveTo(rx2, ry2 + rh2, rx2, ry2 + rh2 - rr2);
      g.lineTo(rx2, ry2 + rr2); g.quadraticCurveTo(rx2, ry2, rx2 + rr2, ry2);
      g.closePath(); g.fill();
      g.fillStyle = '#fff';
      g.fillText(wLabel, lx, ly);

      // X axis tick labels
      const tickCount = Math.min(6, n);
      g.font = `${fs}px system-ui`; g.fillStyle = colors.text + '77'; g.textAlign = 'center';
      for (let t = 0; t < tickCount; t++) {
        const i = Math.round(t * (n - 1) / (tickCount - 1 || 1));
        g.fillText(fmtDate(candles[i].time), xOf(i), H - PAD.b + 12 * dpr);
      }

      // Info strip update
      const cur = candles[candles.length - 1];
      const curBp = bp(cur.close);
      const absCur = Math.abs(curBp);
      const flagged = absCur >= threshold;
      infoStrip.innerHTML = '';
      const infos = [
        ['Pair', pair.label, colors.text],
        ['Current rate', `${cur.close.toFixed(6)}`, colors.text],
        ['Now deviation', fmtBp(curBp), bpColor(absCur)],
        ['Window', window30, colors.text + '99'],
        [`${window30} range`, `${fmtBp(Math.min(...bpVals))} / ${fmtBp(Math.max(...bpVals))}`, colors.text + '99'],
        ['Worst moment', `${fmtDate(candles[worstIdx].time)}: ${fmtBp(worstBp)}`, bpColor(Math.abs(worstBp))],
        ...(flagged ? [['⚑ Status', 'FLAGGED', colors.down]] : [['Status', 'Within threshold', colors.up]]),
      ];
      infos.forEach(([lbl, val, col]) => {
        const el = document.createElement('div');
        el.innerHTML = `<div style="font-size:9px;color:${colors.text}55;text-transform:uppercase;letter-spacing:0.05em;">${lbl}</div><div style="font-size:12px;font-weight:700;color:${col};">${val}</div>`;
        infoStrip.appendChild(el);
      });
    }

    drawPairChart();
    const ro = new ResizeObserver(() => drawPairChart());
    ro.observe(cvs);
    ctx.onCleanup(() => ro.disconnect());
  }

  // ── Initial render ────────────────────────────────────────────────────────
  if (activeTab === 'peg') renderPegView();
  else renderPairView();
}
