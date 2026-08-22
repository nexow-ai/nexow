export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Layout ────────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    background:${colors.background};color:${colors.text};
    font-family:system-ui,sans-serif;overflow-y:auto;
    padding:12px;box-sizing:border-box;height:100%;
  `;

  const title = document.createElement('div');
  title.style.cssText = `font-size:13px;font-weight:700;letter-spacing:.05em;
    text-transform:uppercase;opacity:.55;margin-bottom:10px;`;
  title.textContent = 'Stablecoin Peg Watch — ranked by worst 30-day deviation';
  ctx.mount.appendChild(title);

  const grid = document.createElement('div');
  grid.style.cssText = `display:flex;flex-direction:column;gap:8px;`;
  ctx.mount.appendChild(grid);

  const loadMsg = document.createElement('div');
  loadMsg.style.cssText = `color:${colors.text};opacity:.5;font-size:13px;padding:20px 0;`;
  loadMsg.textContent = 'Loading price data…';
  grid.appendChild(loadMsg);

  // ── Stablecoins ───────────────────────────────────────────────────────────
  const COINS = [
    { name:'USDT',  address:'0xdac17f958d2ee523a2206206994597c13d831ec7' },
    { name:'USDC',  address:'0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' },
    { name:'DAI',   address:'0x6b175474e89094c44da98b954eedeac495271d0f' },
    { name:'crvUSD',address:'0xf939e0a03fb07f59a73314e73794be0e57ac1b4e' },
    { name:'FRAX',  address:'0x853d955acef822db058eb8505911ed77f175b99e' },
    { name:'TUSD',  address:'0x0000000000085d4780b73119b644ae5ecd22b376' },
  ];

  const now   = Math.floor(Date.now() / 1000);
  const start = now - 30 * 86400;

  // Fetch all coins in parallel
  let results;
  try {
    results = await Promise.all(COINS.map(async coin => {
      const url = `https://prices.curve.finance/v1/usd_price/ethereum/${coin.address}/history?interval=day&start=${start}&end=${now}`;
      const r = await ctx.data.http({ url, cacheSeconds: 3600 });
      if (r.status !== 200) throw new Error(`${coin.name}: HTTP ${r.status}`);
      const points = (r.data?.data ?? []).map(p => ({
        ts:    new Date(p.timestamp.endsWith('Z') ? p.timestamp : p.timestamp + 'Z').getTime(),
        price: p.price,
        dev:   Math.round((p.price - 1) * 10000), // basis points
      }));
      return { ...coin, points };
    }));
  } catch (e) {
    loadMsg.textContent = `Error: ${e.message}`;
    return;
  }

  // ── Rank by worst (max |dev|) over the window ─────────────────────────────
  results.forEach(coin => {
    coin.worstDev = coin.points.reduce((m, p) => Math.max(m, Math.abs(p.dev)), 0);
    const worstIdx = coin.points.reduce((mi, p, i, arr) =>
      Math.abs(p.dev) > Math.abs(arr[mi].dev) ? i : mi, 0);
    coin.worstPoint = coin.points[worstIdx] ?? null;
    coin.currentDev = coin.points.length ? coin.points[coin.points.length - 1].dev : 0;
    coin.avg30 = coin.points.length
      ? Math.round(coin.points.reduce((s, p) => s + Math.abs(p.dev), 0) / coin.points.length)
      : 0;
    coin.min30 = coin.points.reduce((m, p) => Math.min(m, p.dev), Infinity);
    coin.max30 = coin.points.reduce((m, p) => Math.max(m, p.dev), -Infinity);
  });
  results.sort((a, b) => b.worstDev - a.worstDev);

  // ── Render cards ──────────────────────────────────────────────────────────
  grid.innerHTML = '';

  results.forEach(coin => {
    const absDev = Math.abs(coin.currentDev);
    const devColor = absDev < 5 ? colors.up
                   : absDev < 20 ? '#f59e0b'
                   : colors.down;

    const card = document.createElement('div');
    card.style.cssText = `
      background:${dark ? 'rgba(255,255,255,.04)' : 'rgba(0,0,0,.03)'};
      border:1px solid ${dark ? 'rgba(255,255,255,.09)' : 'rgba(0,0,0,.09)'};
      border-radius:10px;padding:12px 14px 10px;
    `;

    // Header row
    const hdr = document.createElement('div');
    hdr.style.cssText = `display:flex;align-items:baseline;gap:10px;margin-bottom:6px;flex-wrap:wrap;`;

    const nameEl = document.createElement('span');
    nameEl.style.cssText = `font-size:15px;font-weight:700;`;
    nameEl.textContent = coin.name;

    const priceEl = document.createElement('span');
    priceEl.style.cssText = `font-size:13px;opacity:.7;`;
    const lastPrice = coin.points.length ? coin.points[coin.points.length - 1].price : 1;
    priceEl.textContent = `$${lastPrice.toFixed(5)}`;

    const devEl = document.createElement('span');
    devEl.style.cssText = `font-size:13px;font-weight:600;color:${devColor};margin-left:auto;`;
    const sign = coin.currentDev >= 0 ? '+' : '';
    devEl.textContent = `${sign}${coin.currentDev} bp today`;

    hdr.append(nameEl, priceEl, devEl);

    // Stats row
    const stats = document.createElement('div');
    stats.style.cssText = `font-size:11px;opacity:.5;margin-bottom:6px;display:flex;gap:14px;flex-wrap:wrap;`;
    const worstAbsSign = coin.worstDev ? (coin.worstPoint.dev < 0 ? '−' : '+') : '';
    stats.innerHTML = `
      <span>30d worst <b style="color:${colors.text};opacity:1">${worstAbsSign}${coin.worstDev} bp</b></span>
      <span>avg |dev| <b style="color:${colors.text};opacity:1">${coin.avg30} bp</b></span>
      <span>range <b style="color:${colors.text};opacity:1">${coin.min30 >= 0 ? '+' : ''}${coin.min30} / ${coin.max30 >= 0 ? '+' : ''}${coin.max30} bp</b></span>
    `;

    // Sparkline canvas
    const canvas = document.createElement('canvas');
    const H = 56, W = 600;
    canvas.height = H;
    canvas.style.cssText = `width:100%;height:${H}px;display:block;margin-top:2px;`;

    card.append(hdr, stats, canvas);
    grid.appendChild(card);

    // Draw after layout so clientWidth is set
    requestAnimationFrame(() => {
      canvas.width = canvas.clientWidth || W;
      drawSparkline(canvas, coin, colors, dark);
    });
  });

  // ── Sparkline renderer ────────────────────────────────────────────────────
  function drawSparkline(canvas, coin, colors, dark) {
    const cw = canvas.width, ch = canvas.height;
    const g = canvas.getContext('2d');
    g.clearRect(0, 0, cw, ch);

    const pts = coin.points;
    if (!pts.length) return;

    const PAD_L = 6, PAD_R = 6, PAD_T = 10, PAD_B = 14;
    const iw = cw - PAD_L - PAD_R;
    const ih = ch - PAD_T - PAD_B;

    // Y range: centre on 0 with symmetric padding
    const allDevs = pts.map(p => p.dev);
    const rawMax = Math.max(Math.abs(Math.min(...allDevs)), Math.abs(Math.max(...allDevs)));
    const yRange = Math.max(rawMax * 1.3, 5); // at least ±5 bp visible

    const xOf = i => PAD_L + (i / (pts.length - 1 || 1)) * iw;
    const yOf = v => PAD_T + ih * 0.5 - (v / yRange) * ih * 0.5;

    // Zero line (peg)
    const yZero = yOf(0);
    g.beginPath();
    g.setLineDash([3, 3]);
    g.strokeStyle = dark ? 'rgba(255,255,255,.2)' : 'rgba(0,0,0,.15)';
    g.lineWidth = 1;
    g.moveTo(PAD_L, yZero);
    g.lineTo(cw - PAD_R, yZero);
    g.stroke();
    g.setLineDash([]);

    // Fill area under/over zero
    const accentColor = colors.accent || '#6366f1';
    g.beginPath();
    g.moveTo(xOf(0), yZero);
    pts.forEach((p, i) => g.lineTo(xOf(i), yOf(p.dev)));
    g.lineTo(xOf(pts.length - 1), yZero);
    g.closePath();
    g.fillStyle = dark ? 'rgba(99,102,241,.15)' : 'rgba(99,102,241,.10)';
    g.fill();

    // Line
    g.beginPath();
    pts.forEach((p, i) => {
      i === 0 ? g.moveTo(xOf(i), yOf(p.dev)) : g.lineTo(xOf(i), yOf(p.dev));
    });
    g.strokeStyle = accentColor;
    g.lineWidth = 1.5;
    g.stroke();

    // ── Worst depeg marker ────────────────────────────────────────────────
    const wp = coin.worstPoint;
    if (wp) {
      const wi = pts.indexOf(wp);
      const wx = xOf(wi), wy = yOf(wp.dev);

      // Vertical guide
      g.beginPath();
      g.setLineDash([2, 2]);
      g.strokeStyle = colors.down;
      g.lineWidth = 1;
      g.moveTo(wx, PAD_T);
      g.lineTo(wx, ch - PAD_B);
      g.stroke();
      g.setLineDash([]);

      // Dot
      g.beginPath();
      g.arc(wx, wy, 4, 0, Math.PI * 2);
      g.fillStyle = colors.down;
      g.fill();
      g.beginPath();
      g.arc(wx, wy, 2, 0, Math.PI * 2);
      g.fillStyle = canvas.style.backgroundColor || (dark ? '#0d0d0d' : '#fff');
      g.fill();

      // Label: date + bp value
      const dateStr = new Date(wp.ts).toLocaleDateString('en-US', { month:'short', day:'numeric' });
      const bpStr   = `${wp.dev >= 0 ? '+' : ''}${wp.dev} bp`;
      const label   = `${dateStr}  ${bpStr}`;
      g.font = `bold 9.5px system-ui,sans-serif`;
      const lw = g.measureText(label).width + 8;

      // Position label: prefer above the dot, flip sides if near right edge
      let lx = wx + 6;
      if (lx + lw > cw - PAD_R) lx = wx - lw - 4;
      const ly = wy < PAD_T + 14 ? wy + 14 : wy - 5;

      // Background pill
      g.fillStyle = dark ? 'rgba(20,20,20,.85)' : 'rgba(255,255,255,.90)';
      g.beginPath();
      const rr = 3;
      g.roundRect(lx - 2, ly - 10, lw, 14, rr);
      g.fill();

      // Text
      g.fillStyle = colors.down;
      g.fillText(label, lx + 2, ly);
    }

    // Current price dot
    const li = pts.length - 1;
    const lx = xOf(li), ly2 = yOf(pts[li].dev);
    const absDev = Math.abs(pts[li].dev);
    const dotColor = absDev < 5 ? colors.up : absDev < 20 ? '#f59e0b' : colors.down;
    g.beginPath();
    g.arc(lx, ly2, 3.5, 0, Math.PI * 2);
    g.fillStyle = dotColor;
    g.fill();
  }
}
