
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Constants ────────────────────────────────────────────────────────────
  const COINS = [
    { id: 'USDT',   label: 'USDT',   addr: '0xdac17f958d2ee523a2206206994597c13d831ec7' },
    { id: 'USDC',   label: 'USDC',   addr: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' },
    { id: 'DAI',    label: 'DAI',    addr: '0x6b175474e89094c44da98b954eedeac495271d0f' },
    { id: 'crvUSD', label: 'crvUSD', addr: '0xf939e0a03fb07f59a73314e73794be0e57ac1b4e' },
    { id: 'FRAX',   label: 'FRAX',   addr: '0x853d955acef822db058eb8505911ed77f175b99e' },
    { id: 'TUSD',   label: 'TUSD',   addr: '0x0000000000085d4780b73119b644ae5ecd22b376' },
  ];

  const PAIRS = [
    { label: 'USDT / USDC', pool: '0x3041cbd36888becc7bbcbc0045e3b1f144466f5f', main: '0xdac17f958d2ee523a2206206994597c13d831ec7', ref: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' },
    { label: 'USDC / DAI',  pool: '0xbebc44782c7db0a1a60cb6fe97d0b483032ff1c7', main: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', ref: '0x6b175474e89094c44da98b954eedeac495271d0f' },
    { label: 'crvUSD / USDT', pool: '0x390f3595bca2df7d23783dfd126427cceb997bf4', main: '0xf939e0a03fb07f59a73314e73794be0e57ac1b4e', ref: '0xdac17f958d2ee523a2206206994597c13d831ec7' },
    { label: 'crvUSD / USDC', pool: '0x4dece678ceceb27446b35c672dc7d61f30bad69e', main: '0xf939e0a03fb07f59a73314e73794be0e57ac1b4e', ref: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' },
    { label: 'FRAX / USDC', pool: '0xdcef968d416a41cdac0ed8702fac8128a64241a2', main: '0x853d955acef822db058eb8505911ed77f175b99e', ref: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' },
  ];

  const WINDOWS = [
    { label: '7d',  days: 7  },
    { label: '30d', days: 30 },
    { label: '90d', days: 90 },
    { label: '1y',  days: 365 },
  ];

  // ── Persisted state ──────────────────────────────────────────────────────
  let windowDays  = ctx.state.windowDays  ?? 30;
  let thresholdBp = ctx.state.thresholdBp ?? 10;
  let activeTab   = ctx.state.activeTab   ?? 'peg';
  let pairIdx     = ctx.state.pairIdx     ?? 0;
  let pairInterval= ctx.state.pairInterval ?? '1h';

  // ── Root layout ──────────────────────────────────────────────────────────
  const root = ctx.mount;
  root.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};display:flex;flex-direction:column;height:100%;overflow:hidden;box-sizing:border-box;`;

  root.innerHTML = `
    <style>
      .pw-toolbar{display:flex;align-items:center;gap:6px;padding:8px 10px;border-bottom:1px solid ${colors.grid};flex-wrap:wrap;flex-shrink:0;}
      .pw-tabs{display:flex;gap:4px;}
      .pw-tab{padding:4px 12px;border-radius:20px;border:1px solid ${colors.grid};cursor:pointer;font-size:12px;font-weight:600;transition:all .15s;}
      .pw-tab.active{background:${colors.accent};color:#fff;border-color:${colors.accent};}
      .pw-win-btn{padding:3px 9px;border-radius:14px;border:1px solid ${colors.grid};cursor:pointer;font-size:11px;background:transparent;color:${colors.text};transition:all .15s;}
      .pw-win-btn.active{background:${colors.accent};color:#fff;border-color:${colors.accent};}
      .pw-thresh-wrap{display:flex;align-items:center;gap:4px;margin-left:auto;font-size:11px;}
      .pw-thresh-input{width:48px;padding:3px 5px;border-radius:6px;border:1px solid ${colors.grid};background:${colors.background};color:${colors.text};font-size:11px;text-align:right;}
      .pw-body{flex:1;overflow-y:auto;padding:8px 10px;display:flex;flex-direction:column;gap:0;}
      .pw-refresh{font-size:10px;color:${colors.grid};padding:3px 10px 5px;flex-shrink:0;text-align:right;}
      /* Peg cards */
      .pw-card{border:1px solid ${colors.grid};border-radius:8px;margin-bottom:7px;padding:7px 10px 5px;display:grid;grid-template-columns:70px 1fr;gap:4px 10px;align-items:start;transition:border-color .2s;}
      .pw-card.flagged{border-color:#ef4444;background:${dark?'#2a1010':'#fff5f5'};}
      .pw-card-left{display:flex;flex-direction:column;gap:2px;}
      .pw-coin-label{font-size:13px;font-weight:700;}
      .pw-price{font-size:12px;opacity:.75;}
      .pw-dev{font-size:15px;font-weight:700;}
      .pw-stats{font-size:10px;opacity:.6;margin-top:1px;}
      .pw-flag{font-size:10px;color:#ef4444;font-weight:700;margin-top:2px;}
      .pw-dropped{font-size:11px;opacity:.5;font-style:italic;padding:2px 0;}
      /* Pair view */
      .pw-pair-controls{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;}
      .pw-select{padding:4px 8px;border-radius:6px;border:1px solid ${colors.grid};background:${colors.background};color:${colors.text};font-size:12px;}
      .pw-iv-btn{padding:3px 9px;border-radius:14px;border:1px solid ${colors.grid};cursor:pointer;font-size:11px;background:transparent;color:${colors.text};transition:all .15s;}
      .pw-iv-btn.active{background:${colors.accent};color:#fff;border-color:${colors.accent};}
      .pw-pair-info{display:flex;gap:16px;flex-wrap:wrap;font-size:11px;opacity:.75;margin-top:6px;}
      .pw-pair-info span b{color:${colors.text};opacity:1;}
      canvas{display:block;}
    </style>
    <div class="pw-toolbar">
      <div class="pw-tabs">
        <button class="pw-tab${activeTab==='peg'?' active':''}" data-tab="peg">Peg Watch</button>
        <button class="pw-tab${activeTab==='pair'?' active':''}" data-tab="pair">Pair View</button>
      </div>
      <div style="display:flex;gap:4px;">${WINDOWS.map(w=>`<button class="pw-win-btn${windowDays===w.days?' active':''}" data-days="${w.days}">${w.label}</button>`).join('')}</div>
      <div class="pw-thresh-wrap">
        <span>Flag ≥</span>
        <input class="pw-thresh-input" type="number" min="1" max="500" value="${thresholdBp}" id="pw-thresh">
        <span>bp</span>
      </div>
    </div>
    <div class="pw-body" id="pw-body">
      <div style="color:${colors.grid};font-size:12px;padding:20px;text-align:center;">Loading…</div>
    </div>
    <div class="pw-refresh" id="pw-refresh">—</div>
  `;

  // ── Toolbar wiring ────────────────────────────────────────────────────────
  root.querySelectorAll('.pw-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      activeTab = btn.dataset.tab;
      ctx.setState({ activeTab });
      root.querySelectorAll('.pw-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === activeTab));
      rebuild();
    });
  });

  root.querySelectorAll('.pw-win-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      windowDays = +btn.dataset.days;
      ctx.setState({ windowDays });
      root.querySelectorAll('.pw-win-btn').forEach(b => b.classList.toggle('active', +b.dataset.days === windowDays));
      rebuild();
    });
  });

  const threshInput = root.querySelector('#pw-thresh');
  threshInput.addEventListener('change', () => {
    thresholdBp = Math.max(1, +threshInput.value || 10);
    ctx.setState({ thresholdBp });
    rebuild();
  });

  // ── Helpers ───────────────────────────────────────────────────────────────
  const bp = v => Math.round((v - 1) * 10000);
  const absBp = v => Math.abs(bp(v));
  const fmtBp = v => { const d = bp(v); return (d >= 0 ? '+' : '') + d + ' bp'; };
  const fmtDate = ts => { const d = new Date(ts * 1000); return (d.getMonth()+1) + '/' + d.getDate(); };

  function nowTs() { return Math.floor(Date.now() / 1000); }
  function startTs(days) { return nowTs() - days * 86400; }

  // ── Fetch coin history ────────────────────────────────────────────────────
  async function fetchCoin(coin, days) {
    const url = `https://prices.curve.finance/v1/usd_price/ethereum/${coin.addr}/history?interval=day&start=${startTs(days)}&end=${nowTs()}`;
    const res = await ctx.data.http({ url, cacheSeconds: 300 });
    if (res.status !== 200) return null;
    const pts = (res.data?.data || []).map(p => ({
      ts: typeof p.timestamp === 'string' ? Math.floor(new Date(p.timestamp.endsWith('Z') ? p.timestamp : p.timestamp + 'Z').getTime() / 1000) : p.timestamp,
      price: p.price,
    })).filter(p => p.price > 0);
    if (pts.length < 2) return null;
    return pts;
  }

  // ── Fetch pair OHLC ───────────────────────────────────────────────────────
  async function fetchPair(pair, days, interval) {
    const aggMap = { '1h': [1, 'hour'], '4h': [4, 'hour'], '1d': [1, 'day'] };
    const [num, unit] = aggMap[interval] || [1, 'hour'];
    const url = `https://prices.curve.finance/v1/ohlc/ethereum/${pair.pool}?main_token=${pair.main}&reference_token=${pair.ref}&agg_number=${num}&agg_units=${unit}&start=${startTs(days)}&end=${nowTs()}`;
    const res = await ctx.data.http({ url, cacheSeconds: 300 });
    if (res.status !== 200) return null;
    return (res.data?.data || []).filter(c => c.close > 0);
  }

  // ── Draw sparkline ────────────────────────────────────────────────────────
  function drawSparkline(canvas, pts, threshold) {
    const W = canvas.width, H = canvas.height;
    const dpr = window.devicePixelRatio || 1;
    canvas.style.width  = (W / dpr) + 'px';
    canvas.style.height = (H / dpr) + 'px';
    const ctx2 = canvas.getContext('2d');
    ctx2.clearRect(0, 0, W, H);

    const devs = pts.map(p => bp(p.price));
    const minD = Math.min(...devs, -threshold - 2);
    const maxD = Math.max(...devs,  threshold + 2);
    const pad = { t: 12, b: 18, l: 2, r: 2 };
    const gW = W - pad.l - pad.r, gH = H - pad.t - pad.b;

    const toX = i => pad.l + (i / (pts.length - 1)) * gW;
    const toY = v => pad.t + (1 - (v - minD) / (maxD - minD)) * gH;

    // threshold band
    const thY1 = toY( threshold);
    const thY2 = toY(-threshold);
    ctx2.fillStyle = dark ? 'rgba(239,68,68,.10)' : 'rgba(239,68,68,.07)';
    ctx2.fillRect(pad.l, 0, gW, Math.min(thY1, H));
    ctx2.fillRect(pad.l, Math.max(thY2, 0), gW, H - Math.max(thY2, 0));

    // zero line
    const zY = toY(0);
    ctx2.strokeStyle = colors.grid;
    ctx2.setLineDash([3, 3]);
    ctx2.lineWidth = 1;
    ctx2.beginPath(); ctx2.moveTo(pad.l, zY); ctx2.lineTo(pad.l + gW, zY); ctx2.stroke();
    ctx2.setLineDash([]);

    // worst point
    let worstIdx = 0;
    devs.forEach((d, i) => { if (Math.abs(d) > Math.abs(devs[worstIdx])) worstIdx = i; });
    const worstBp = devs[worstIdx];
    const wx = toX(worstIdx), wy = toY(worstBp);

    // vertical guide at worst
    ctx2.strokeStyle = 'rgba(239,68,68,0.5)';
    ctx2.lineWidth = 1;
    ctx2.setLineDash([2, 2]);
    ctx2.beginPath(); ctx2.moveTo(wx, pad.t); ctx2.lineTo(wx, pad.t + gH); ctx2.stroke();
    ctx2.setLineDash([]);

    // line
    ctx2.strokeStyle = colors.accent;
    ctx2.lineWidth = 1.5 * dpr;
    ctx2.beginPath();
    pts.forEach((p, i) => {
      const x = toX(i), y = toY(devs[i]);
      i === 0 ? ctx2.moveTo(x, y) : ctx2.lineTo(x, y);
    });
    ctx2.stroke();

    // worst dot (hollow red)
    ctx2.strokeStyle = '#ef4444';
    ctx2.fillStyle   = dark ? colors.background : '#fff';
    ctx2.lineWidth   = 1.5 * dpr;
    ctx2.beginPath(); ctx2.arc(wx, wy, 3 * dpr, 0, Math.PI * 2); ctx2.fill(); ctx2.stroke();

    // worst label — pick side with more space
    const worstDate = fmtDate(pts[worstIdx].ts);
    const worstLbl  = `${worstDate} ${worstBp >= 0 ? '+' : ''}${worstBp}bp`;
    const fs = Math.max(8, Math.min(10, W / 30)) * dpr;
    ctx2.font = `bold ${fs}px system-ui,sans-serif`;
    const tw = ctx2.measureText(worstLbl).width;
    const labelRight = wx + 4 + tw < W - pad.r;
    const lx = labelRight ? wx + 4 : wx - 4 - tw;
    const ly = Math.max(pad.t + fs, Math.min(pad.t + gH - 2, wy - 3));
    ctx2.fillStyle = dark ? 'rgba(239,68,68,0.85)' : 'rgba(180,0,0,0.85)';
    ctx2.fillText(worstLbl, lx, ly);

    // current dot
    const curDev = devs[devs.length - 1];
    const cx2 = toX(pts.length - 1), cy2 = toY(curDev);
    const dotCol = Math.abs(curDev) >= thresholdBp ? '#ef4444' : Math.abs(curDev) >= 5 ? '#f59e0b' : '#22c55e';
    ctx2.fillStyle = dotCol;
    ctx2.beginPath(); ctx2.arc(cx2, cy2, 3 * dpr, 0, Math.PI * 2); ctx2.fill();
  }

  // ── Draw pair chart ───────────────────────────────────────────────────────
  function drawPairChart(canvas, candles, threshold) {
    const W = canvas.width, H = canvas.height;
    const dpr = window.devicePixelRatio || 1;
    canvas.style.width  = (W / dpr) + 'px';
    canvas.style.height = (H / dpr) + 'px';
    const ctx2 = canvas.getContext('2d');
    ctx2.clearRect(0, 0, W, H);

    const closes = candles.map(c => c.close);
    const highs   = candles.map(c => c.high);
    const lows    = candles.map(c => c.low);
    const devsBp  = closes.map(v => bp(v));
    const allY    = [...highs, ...lows];
    const minP = Math.min(...allY), maxP = Math.max(...allY);
    const pad2  = (maxP - minP) * 0.05 || 0.001;
    const lo = minP - pad2, hi = maxP + pad2;
    const pad = { t: 20, b: 30, l: 4, r: 4 };
    const gW = W - pad.l - pad.r, gH = H - pad.t - pad.b;
    const toX = i => pad.l + (i / (candles.length - 1)) * gW;
    const toY = v => pad.t + (1 - (v - lo) / (hi - lo)) * gH;

    // threshold bands
    const thP = 1 + threshold / 10000;
    const thN = 1 - threshold / 10000;
    if (thP < hi) {
      ctx2.fillStyle = dark ? 'rgba(239,68,68,.10)' : 'rgba(239,68,68,.07)';
      ctx2.fillRect(pad.l, pad.t, gW, Math.max(0, toY(thP) - pad.t));
    }
    if (thN > lo) {
      ctx2.fillStyle = dark ? 'rgba(239,68,68,.10)' : 'rgba(239,68,68,.07)';
      ctx2.fillRect(pad.l, toY(thN), gW, pad.t + gH - toY(thN));
    }

    // peg line
    ctx2.strokeStyle = colors.grid;
    ctx2.setLineDash([4, 4]);
    ctx2.lineWidth = 1;
    const pegY = toY(1);
    ctx2.beginPath(); ctx2.moveTo(pad.l, pegY); ctx2.lineTo(pad.l + gW, pegY); ctx2.stroke();
    ctx2.setLineDash([]);

    // hi/lo band
    ctx2.fillStyle = dark ? 'rgba(99,179,237,0.12)' : 'rgba(59,130,246,0.10)';
    ctx2.beginPath();
    candles.forEach((c, i) => {
      const x = toX(i), y = toY(c.high);
      i === 0 ? ctx2.moveTo(x, y) : ctx2.lineTo(x, y);
    });
    for (let i = candles.length - 1; i >= 0; i--) {
      ctx2.lineTo(toX(i), toY(candles[i].low));
    }
    ctx2.closePath(); ctx2.fill();

    // worst depeg
    let worstIdx = 0;
    devsBp.forEach((d, i) => { if (Math.abs(d) > Math.abs(devsBp[worstIdx])) worstIdx = i; });
    const wbp = devsBp[worstIdx];
    const wx = toX(worstIdx), wy = toY(closes[worstIdx]);
    ctx2.strokeStyle = 'rgba(239,68,68,0.5)';
    ctx2.setLineDash([2, 2]); ctx2.lineWidth = 1;
    ctx2.beginPath(); ctx2.moveTo(wx, pad.t); ctx2.lineTo(wx, pad.t + gH); ctx2.stroke();
    ctx2.setLineDash([]);

    // close line
    ctx2.strokeStyle = colors.accent;
    ctx2.lineWidth   = 2 * dpr;
    ctx2.beginPath();
    candles.forEach((c, i) => {
      const x = toX(i), y = toY(c.close);
      i === 0 ? ctx2.moveTo(x, y) : ctx2.lineTo(x, y);
    });
    ctx2.stroke();

    // worst dot
    ctx2.strokeStyle = '#ef4444';
    ctx2.fillStyle   = dark ? colors.background : '#fff';
    ctx2.lineWidth   = 2 * dpr;
    ctx2.beginPath(); ctx2.arc(wx, wy, 4 * dpr, 0, Math.PI * 2); ctx2.fill(); ctx2.stroke();

    // worst label
    const wts = candles[worstIdx].time;
    const wDate = fmtDate(wts);
    const wLbl  = `${wDate} ${wbp >= 0 ? '+' : ''}${wbp}bp`;
    const fs2 = 10 * dpr;
    ctx2.font = `bold ${fs2}px system-ui,sans-serif`;
    const tw2 = ctx2.measureText(wLbl).width;
    const lx2 = wx + 6 + tw2 < W - pad.r ? wx + 6 : wx - 6 - tw2;
    const ly2  = Math.max(pad.t + fs2, Math.min(pad.t + gH - 4, wy - 6));
    ctx2.fillStyle = dark ? 'rgba(239,68,68,0.9)' : 'rgba(180,0,0,0.9)';
    ctx2.fillText(wLbl, lx2, ly2);

    // x-axis labels (3 evenly spaced)
    const fsA = 9 * dpr;
    ctx2.font = `${fsA}px system-ui,sans-serif`;
    ctx2.fillStyle = colors.grid;
    [0, Math.floor(candles.length / 2), candles.length - 1].forEach(i => {
      const lbl = fmtDate(candles[i].time);
      const tx  = toX(i);
      ctx2.fillText(lbl, tx - ctx2.measureText(lbl).width / 2, H - 4 * dpr);
    });
  }

  // ── Main rebuild ──────────────────────────────────────────────────────────
  async function rebuild() {
    const body = root.querySelector('#pw-body');
    const refreshEl = root.querySelector('#pw-refresh');
    body.innerHTML = `<div style="color:${colors.grid};font-size:12px;padding:20px;text-align:center;">Loading…</div>`;

    if (activeTab === 'peg') {
      // Fetch all coins
      const results = await Promise.all(COINS.map(c => fetchCoin(c, windowDays).catch(() => null)));

      // Separate loaded vs dropped
      const loaded = COINS.map((c, i) => ({ coin: c, pts: results[i] })).filter(x => x.pts !== null);
      const dropped = COINS.map((c, i) => ({ coin: c, pts: results[i] })).filter(x => x.pts === null);

      // Rank by worst absolute deviation
      loaded.sort((a, b) => {
        const wA = Math.max(...a.pts.map(p => absBp(p.price)));
        const wB = Math.max(...b.pts.map(p => absBp(p.price)));
        return wB - wA;
      });

      body.innerHTML = '';

      loaded.forEach(({ coin, pts }) => {
        const curPrice  = pts[pts.length - 1].price;
        const curBp     = bp(curPrice);
        const absCurBp  = Math.abs(curBp);
        const worstBp2  = Math.max(...pts.map(p => absBp(p.price)));
        const avgBp     = Math.round(pts.reduce((s, p) => s + absBp(p.price), 0) / pts.length);
        const bestBp    = Math.min(...pts.map(p => absBp(p.price)));
        const flagged   = absCurBp >= thresholdBp;
        const devColour = absCurBp >= thresholdBp ? '#ef4444' : absCurBp >= 5 ? '#f59e0b' : '#22c55e';

        const card = document.createElement('div');
        card.className = 'pw-card' + (flagged ? ' flagged' : '');

        // Canvas — sized relative to container, DPR-aware
        const dpr = window.devicePixelRatio || 1;
        const cW  = Math.max(80, (root.offsetWidth - 130) * dpr);
        const cH  = 52 * dpr;

        card.innerHTML = `
          <div class="pw-card-left">
            <div class="pw-coin-label">${coin.label}</div>
            <div class="pw-price">$${curPrice.toFixed(5)}</div>
            <div class="pw-dev" style="color:${devColour}">${fmtBp(curPrice)}</div>
            <div class="pw-stats">worst ${worstBp2}bp · avg ${avgBp}bp · best ${bestBp}bp</div>
            ${flagged ? `<div class="pw-flag">⚑ FLAGGED</div>` : ''}
          </div>
          <canvas width="${cW}" height="${cH}" style="width:100%;height:52px;align-self:center;"></canvas>
        `;
        body.appendChild(card);

        const canvas = card.querySelector('canvas');
        drawSparkline(canvas, pts, thresholdBp);
      });

      if (dropped.length > 0) {
        const note = document.createElement('div');
        note.style.cssText = `border:1px dashed ${colors.grid};border-radius:8px;padding:6px 10px;margin-top:2px;`;
        note.innerHTML = `<div style="font-size:11px;opacity:.6;">Not tracked by Curve: ${dropped.map(d => d.coin.label).join(', ')}</div>`;
        body.appendChild(note);
      }

    } else {
      // Pair view
      body.innerHTML = `
        <div class="pw-pair-controls">
          <select class="pw-select" id="pw-pair-sel">
            ${PAIRS.map((p, i) => `<option value="${i}"${pairIdx === i ? ' selected' : ''}>${p.label}</option>`).join('')}
          </select>
          <div style="display:flex;gap:4px;">
            ${['1h','4h','1d'].map(iv => `<button class="pw-iv-btn${pairInterval===iv?' active':''}" data-iv="${iv}">${iv}</button>`).join('')}
          </div>
        </div>
        <canvas id="pw-pair-canvas" style="width:100%;flex:1;min-height:120px;"></canvas>
        <div class="pw-pair-info" id="pw-pair-info">Loading pair data…</div>
      `;

      root.querySelector('#pw-pair-sel').addEventListener('change', e => {
        pairIdx = +e.target.value;
        ctx.setState({ pairIdx });
        rebuild();
      });
      root.querySelectorAll('.pw-iv-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          pairInterval = btn.dataset.iv;
          ctx.setState({ pairInterval });
          root.querySelectorAll('.pw-iv-btn').forEach(b => b.classList.toggle('active', b.dataset.iv === pairInterval));
          rebuild();
        });
      });

      const candles = await fetchPair(PAIRS[pairIdx], windowDays, pairInterval).catch(() => null);
      const infoEl  = root.querySelector('#pw-pair-info');
      const cv      = root.querySelector('#pw-pair-canvas');

      if (!candles || candles.length < 2) {
        infoEl.innerHTML = `<span style="color:#ef4444">No data returned for this pair / pool.</span>`;
        cv.style.display = 'none';
      } else {
        const dpr = window.devicePixelRatio || 1;
        const W = Math.max(200, root.offsetWidth - 20);
        const H = Math.max(140, root.offsetHeight - 160);
        cv.width  = W * dpr;
        cv.height = H * dpr;
        cv.style.width  = W + 'px';
        cv.style.height = H + 'px';
        drawPairChart(cv, candles, thresholdBp);

        const closes  = candles.map(c => c.close);
        const curRate = closes[closes.length - 1];
        const curDev  = bp(curRate);
        const maxRate = Math.max(...candles.map(c => c.high));
        const minRate = Math.min(...candles.map(c => c.low));
        const devsBp2 = closes.map(v => bp(v));
        let wIdx2 = 0; devsBp2.forEach((d, i) => { if (Math.abs(d) > Math.abs(devsBp2[wIdx2])) wIdx2 = i; });
        const wBp2  = devsBp2[wIdx2];
        const wDate2 = fmtDate(candles[wIdx2].time);
        const devC   = Math.abs(curDev) >= thresholdBp ? '#ef4444' : Math.abs(curDev) >= 5 ? '#f59e0b' : '#22c55e';
        infoEl.innerHTML = `
          <span>Rate <b>${curRate.toFixed(6)}</b></span>
          <span>Dev <b style="color:${devC}">${curDev >= 0 ? '+' : ''}${curDev} bp</b></span>
          <span>Range <b>${minRate.toFixed(5)} – ${maxRate.toFixed(5)}</b></span>
          <span>Worst <b style="color:#ef4444">${wDate2} ${wBp2 >= 0 ? '+' : ''}${wBp2}bp</b></span>
        `;
      }
    }

    refreshEl.textContent = 'Last refreshed ' + new Date().toLocaleTimeString();
  }

  // Initial load
  await rebuild();

  // Auto-refresh every 5 min
  const timer = setInterval(rebuild, 300_000);
  ctx.onCleanup(() => clearInterval(timer));
}
