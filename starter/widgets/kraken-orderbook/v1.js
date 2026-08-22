export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Layout ────────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    font-family: 'Inter', 'Segoe UI', sans-serif;
    background: ${colors.background};
    color: ${colors.text};
    display: flex; flex-direction: column;
    height: 100%; overflow: hidden;
    box-sizing: border-box;
  `;

  const header = document.createElement('div');
  header.style.cssText = `
    display: flex; align-items: center; justify-content: space-between;
    padding: 8px 12px 4px;
    flex-shrink: 0;
  `;
  header.innerHTML = `
    <span style="font-weight:700;font-size:14px;letter-spacing:.5px">
      XBT/USD — Order Book
    </span>
    <span id="ob-spread" style="font-size:12px;color:${colors.text}88"></span>
  `;

  const body = document.createElement('div');
  body.style.cssText = `
    display: flex; flex: 1; min-height: 0; gap: 0;
  `;

  // Left: depth chart
  const chartWrap = document.createElement('div');
  chartWrap.style.cssText = `
    flex: 1.3; display: flex; flex-direction: column; padding: 4px 6px 6px 6px;
    min-width: 0;
  `;
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'width:100%;flex:1;display:block;';
  chartWrap.appendChild(canvas);

  // Right: ladder
  const ladder = document.createElement('div');
  ladder.style.cssText = `
    flex: 1; display: flex; flex-direction: column; min-width: 0;
    border-left: 1px solid ${colors.grid}44;
    overflow: hidden;
  `;

  const ladderHeader = document.createElement('div');
  ladderHeader.style.cssText = `
    display: grid;
    grid-template-columns: 1fr 1fr 1fr;
    padding: 4px 8px;
    font-size: 10px; font-weight: 600;
    color: ${colors.text}88;
    border-bottom: 1px solid ${colors.grid}44;
    flex-shrink: 0;
  `;
  ladderHeader.innerHTML = `
    <span>Price</span>
    <span style="text-align:right">Size</span>
    <span style="text-align:right">Cumul.</span>
  `;

  const ladderBody = document.createElement('div');
  ladderBody.id = 'ob-ladder';
  ladderBody.style.cssText = `
    flex: 1; overflow: hidden; font-size: 11px; font-variant-numeric: tabular-nums;
  `;

  ladder.append(ladderHeader, ladderBody);
  body.append(chartWrap, ladder);
  ctx.mount.append(header, body);

  // ── Loading state ─────────────────────────────────────────────────────────
  ladderBody.innerHTML = `<div style="padding:16px;color:${colors.text}88;text-align:center">Loading…</div>`;

  // ── State ─────────────────────────────────────────────────────────────────
  let bids = [], asks = [];
  let animRunning = true;
  let raf = 0;

  // ── Fetch order book via ctx.data.http ────────────────────────────────────
  async function fetchBook() {
    try {
      const res = await ctx.data.http({
        url: 'https://api.kraken.com/0/public/Depth?pair=XBTUSD&count=30',
        cacheSeconds: 2,
      });
      if (res.status !== 200) {
        ladderBody.innerHTML = `<div style="padding:16px;color:${colors.down}">Error ${res.status}</div>`;
        return;
      }
      const result = res.data?.result;
      if (!result) return;
      const key = Object.keys(result)[0];
      const raw = result[key];
      bids = raw.bids.map(([p, s]) => [parseFloat(p), parseFloat(s)]);
      asks = raw.asks.map(([p, s]) => [parseFloat(p), parseFloat(s)]);
    } catch (e) {
      ladderBody.innerHTML = `<div style="padding:16px;color:${colors.down}">${e.message}</div>`;
    }
  }

  // ── Draw depth chart ──────────────────────────────────────────────────────
  function drawChart() {
    const dpr = window.devicePixelRatio || 1;
    const W = chartWrap.clientWidth;
    const H = chartWrap.clientHeight;
    if (W === 0 || H === 0) return;
    if (canvas.width !== W * dpr || canvas.height !== H * dpr) {
      canvas.width = W * dpr;
      canvas.height = H * dpr;
    }
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);

    if (!bids.length || !asks.length) {
      g.fillStyle = colors.text + '66';
      g.font = '12px sans-serif';
      g.textAlign = 'center';
      g.fillText('Waiting for data…', W / 2, H / 2);
      return;
    }

    const bestBid = bids[0][0];
    const bestAsk = asks[0][0];
    const mid = (bestBid + bestAsk) / 2;

    // Build cumulative depth arrays
    let bidCum = [], askCum = [];
    let cum = 0;
    for (const [p, s] of bids) { cum += s; bidCum.push([p, cum]); }
    cum = 0;
    for (const [p, s] of asks) { cum += s; askCum.push([p, cum]); }

    const maxCum = Math.max(
      bidCum.length ? bidCum[bidCum.length - 1][1] : 0,
      askCum.length ? askCum[askCum.length - 1][1] : 0,
    );
    const priceRange = Math.max(
      bestBid - bids[bids.length - 1][0],
      asks[asks.length - 1][0] - bestAsk,
    ) * 1.05;

    const pMin = mid - priceRange;
    const pMax = mid + priceRange;
    const pad = { l: 6, r: 6, t: 10, b: 30 };
    const cW = W - pad.l - pad.r;
    const cH = H - pad.t - pad.b;

    const xp = p => pad.l + ((p - pMin) / (pMax - pMin)) * cW;
    const yq = q => pad.t + cH - (q / maxCum) * cH;

    const bidColor = colors.up;   // green
    const askColor = colors.down; // red

    // Bid polygon
    g.beginPath();
    g.moveTo(xp(bestBid), yq(0));
    for (const [p, c] of bidCum) {
      g.lineTo(xp(p), yq(c));
    }
    g.lineTo(xp(pMin), yq(bidCum[bidCum.length - 1][1]));
    g.lineTo(xp(pMin), yq(0));
    g.closePath();
    g.fillStyle = bidColor + '2a';
    g.fill();
    g.strokeStyle = bidColor;
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(xp(bestBid), yq(0));
    for (const [p, c] of bidCum) g.lineTo(xp(p), yq(c));
    g.stroke();

    // Ask polygon
    g.beginPath();
    g.moveTo(xp(bestAsk), yq(0));
    for (const [p, c] of askCum) {
      g.lineTo(xp(p), yq(c));
    }
    g.lineTo(xp(pMax), yq(askCum[askCum.length - 1][1]));
    g.lineTo(xp(pMax), yq(0));
    g.closePath();
    g.fillStyle = askColor + '2a';
    g.fill();
    g.strokeStyle = askColor;
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(xp(bestAsk), yq(0));
    for (const [p, c] of askCum) g.lineTo(xp(p), yq(c));
    g.stroke();

    // Mid line
    const mx = xp(mid);
    g.strokeStyle = colors.text + '44';
    g.lineWidth = 1;
    g.setLineDash([4, 3]);
    g.beginPath(); g.moveTo(mx, pad.t); g.lineTo(mx, pad.t + cH); g.stroke();
    g.setLineDash([]);

    // X-axis tick labels
    g.fillStyle = colors.text + '99';
    g.font = `9px 'Inter', sans-serif`;
    g.textAlign = 'center';
    const ticks = 6;
    for (let i = 0; i <= ticks; i++) {
      const p = pMin + (pMax - pMin) * (i / ticks);
      const x = xp(p);
      g.fillText(p >= 1000 ? p.toFixed(0) : p.toFixed(2), x, pad.t + cH + 14);
    }

    // Y-axis tick labels (right side)
    g.textAlign = 'right';
    const yTicks = 3;
    for (let i = 1; i <= yTicks; i++) {
      const q = (maxCum * i) / yTicks;
      const y = yq(q);
      g.fillText(q.toFixed(2), W - 2, y + 3);
    }

    // Spread annotation at mid
    const spread = bestAsk - bestBid;
    const bps = (spread / mid * 10000).toFixed(1);
    document.getElementById('ob-spread').textContent =
      `Spread: $${spread.toFixed(2)} · ${bps} bps · Mid: $${mid.toFixed(2)}`;
  }

  // ── Render ladder ─────────────────────────────────────────────────────────
  function drawLadder() {
    if (!bids.length || !asks.length) return;

    const LEVELS = 12; // per side
    const bestBid = bids[0][0];
    const bestAsk = asks[0][0];

    let html = '';

    // Asks (reverse so closest to mid is at bottom of ask section)
    const askSlice = asks.slice(0, LEVELS).reverse();
    let askCum = 0;
    for (let i = askSlice.length - 1; i >= 0; i--) askCum += askSlice[i][1];
    let running = askCum;
    for (const [p, s] of askSlice) {
      const barW = Math.min(100, (running / askCum) * 100);
      html += `
        <div style="position:relative;display:grid;grid-template-columns:1fr 1fr 1fr;
          padding:1px 8px;line-height:1.6;cursor:default;" data-p="${p}">
          <div style="position:absolute;right:0;top:0;bottom:0;
            width:${barW}%;background:${colors.down}18;z-index:0;pointer-events:none"></div>
          <span style="position:relative;color:${colors.down};font-weight:500">${p.toFixed(2)}</span>
          <span style="position:relative;text-align:right;color:${colors.text}cc">${s.toFixed(4)}</span>
          <span style="position:relative;text-align:right;color:${colors.text}88">${running.toFixed(4)}</span>
        </div>`;
      running -= s;
    }

    // Mid row
    const mid = (bestBid + bestAsk) / 2;
    html += `
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;
        padding:3px 8px;background:${colors.grid}33;border-top:1px solid ${colors.grid}44;
        border-bottom:1px solid ${colors.grid}44;">
        <span style="font-weight:700;font-size:12px;color:${colors.accent}">${mid.toFixed(2)}</span>
        <span style="text-align:right;font-size:10px;color:${colors.text}66;align-self:center">MID</span>
        <span></span>
      </div>`;

    // Bids
    const bidSlice = bids.slice(0, LEVELS);
    let bidCumTotal = 0;
    for (const [, s] of bidSlice) bidCumTotal += s;
    let bidRunning = 0;
    for (const [p, s] of bidSlice) {
      bidRunning += s;
      const barW = Math.min(100, (bidRunning / bidCumTotal) * 100);
      html += `
        <div style="position:relative;display:grid;grid-template-columns:1fr 1fr 1fr;
          padding:1px 8px;line-height:1.6;cursor:default;" data-p="${p}">
          <div style="position:absolute;left:0;top:0;bottom:0;
            width:${barW}%;background:${colors.up}18;z-index:0;pointer-events:none"></div>
          <span style="position:relative;color:${colors.up};font-weight:500">${p.toFixed(2)}</span>
          <span style="position:relative;text-align:right;color:${colors.text}cc">${s.toFixed(4)}</span>
          <span style="position:relative;text-align:right;color:${colors.text}88">${bidRunning.toFixed(4)}</span>
        </div>`;
    }

    ladderBody.innerHTML = html;
  }

  // ── Animation loop ─────────────────────────────────────────────────────────
  function loop() {
    drawChart();
    if (animRunning) raf = requestAnimationFrame(loop);
  }

  // ── Polling ────────────────────────────────────────────────────────────────
  let pollTimer = null;
  async function poll() {
    await fetchBook();
    drawLadder();
    pollTimer = setTimeout(poll, 1500);
  }

  await fetchBook();
  drawLadder();
  raf = requestAnimationFrame(loop);
  pollTimer = setTimeout(poll, 1500);

  // ── Resize ─────────────────────────────────────────────────────────────────
  const ro = new ResizeObserver(() => drawChart());
  ro.observe(chartWrap);

  // ── Theme changes ──────────────────────────────────────────────────────────
  ctx.onThemeChange(() => {
    ctx.mount.style.background = ctx.theme.colors.background;
    ctx.mount.style.color = ctx.theme.colors.text;
    drawChart();
    drawLadder();
  });

  // ── Cleanup ────────────────────────────────────────────────────────────────
  ctx.onCleanup(() => {
    animRunning = false;
    cancelAnimationFrame(raf);
    clearTimeout(pollTimer);
    ro.disconnect();
  });
}
