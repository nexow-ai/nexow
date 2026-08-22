export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Pair config ──────────────────────────────────────────────────────────
  const PAIRS = [
    { label: 'XBT/USD', rest: 'XBTUSD', internal: 'XXBTZUSD' },
    { label: 'ETH/USD', rest: 'ETHUSD', internal: 'XETHZUSD' },
    { label: 'SOL/USD', rest: 'SOLUSD', internal: 'SOLUSD' },
    { label: 'XRP/USD', rest: 'XRPUSD', internal: 'XXRPZUSD' },
    { label: 'LTC/USD', rest: 'LTCUSD', internal: 'XLTCZUSD' },
    { label: 'ADA/USD', rest: 'ADAUSD', internal: 'ADAUSD' },
    { label: 'DOT/USD', rest: 'DOTUSD', internal: 'DOTUSD' },
    { label: 'MATIC/USD', rest: 'MATICUSD', internal: 'MATICUSD' },
    { label: 'LINK/USD', rest: 'LINKUSD', internal: 'LINKUSD' },
    { label: 'AVAX/USD', rest: 'AVAXUSD', internal: 'AVAXUSD' },
  ];

  const savedPair = ctx.state.pairLabel || 'XBT/USD';
  const savedBand = ctx.state.band ?? 100;

  let currentPairIdx = PAIRS.findIndex(p => p.label === savedPair) || 0;
  if (currentPairIdx < 0) currentPairIdx = 0;
  let band = savedBand;

  // ── State ─────────────────────────────────────────────────────────────────
  let bids = [], asks = [];
  let trades = [];
  let lastTradeId = '0';
  let priceHistory = []; // {time, price}
  let pollTimer = null;

  // ── Root layout ───────────────────────────────────────────────────────────
  ctx.mount.innerHTML = '';
  ctx.mount.style.cssText = `
    display:flex; flex-direction:column; height:100%; overflow:hidden;
    background:${colors.background}; color:${colors.text};
    font-family:system-ui,sans-serif; font-size:12px; box-sizing:border-box;
  `;

  // ── Top bar ───────────────────────────────────────────────────────────────
  const topBar = document.createElement('div');
  topBar.style.cssText = `
    display:flex; align-items:center; gap:10px; padding:6px 10px;
    border-bottom:1px solid ${dark ? '#2a2a2a' : '#e0e0e0'};
    flex-shrink:0; flex-wrap:wrap;
  `;

  const pairSel = document.createElement('select');
  pairSel.style.cssText = `background:${dark ? '#1e1e1e' : '#f4f4f4'};
    color:${colors.text}; border:1px solid ${dark ? '#333' : '#ccc'};
    border-radius:4px; padding:3px 6px; font-size:12px; cursor:pointer;`;
  PAIRS.forEach((p, i) => {
    const o = document.createElement('option');
    o.value = i; o.textContent = p.label;
    if (i === currentPairIdx) o.selected = true;
    pairSel.appendChild(o);
  });

  const spreadEl = document.createElement('div');
  spreadEl.style.cssText = `font-size:11px; opacity:0.7; margin-left:4px;`;

  const midEl = document.createElement('div');
  midEl.style.cssText = `font-weight:700; font-size:14px; margin-left:4px;`;

  const bandLabel = document.createElement('label');
  bandLabel.style.cssText = `display:flex;align-items:center;gap:5px;margin-left:auto;font-size:11px;`;
  bandLabel.textContent = '±Band $';
  const bandInput = document.createElement('input');
  bandInput.type = 'number'; bandInput.value = band; bandInput.min = 1; bandInput.step = 10;
  bandInput.style.cssText = `width:70px; background:${dark ? '#1e1e1e' : '#f4f4f4'};
    color:${colors.text}; border:1px solid ${dark ? '#333' : '#ccc'};
    border-radius:4px; padding:2px 5px; font-size:12px;`;
  bandLabel.appendChild(bandInput);

  topBar.append(pairSel, midEl, spreadEl, bandLabel);
  ctx.mount.appendChild(topBar);

  // ── Imbalance row ─────────────────────────────────────────────────────────
  const imbalRow = document.createElement('div');
  imbalRow.style.cssText = `display:flex;align-items:center;gap:8px;padding:4px 10px;
    flex-shrink:0; border-bottom:1px solid ${dark ? '#2a2a2a' : '#e0e0e0'};`;
  const imbalLabel = document.createElement('div');
  imbalLabel.style.cssText = `font-size:10px;opacity:0.6;white-space:nowrap;`;
  imbalLabel.textContent = 'Book imbalance (band):';
  const imbalBar = document.createElement('div');
  imbalBar.style.cssText = `flex:1;height:12px;border-radius:6px;overflow:hidden;
    background:${dark ? '#222' : '#e8e8e8'};position:relative;`;
  const imbalFill = document.createElement('div');
  imbalFill.style.cssText = `position:absolute;top:0;left:0;height:100%;width:50%;
    background:${colors.up};transition:width 0.3s,background 0.3s;`;
  imbalBar.appendChild(imbalFill);
  const imbalStats = document.createElement('div');
  imbalStats.style.cssText = `font-size:10px;white-space:nowrap;`;
  imbalRow.append(imbalLabel, imbalBar, imbalStats);
  ctx.mount.appendChild(imbalRow);

  // ── Main body ─────────────────────────────────────────────────────────────
  const body = document.createElement('div');
  body.style.cssText = `display:flex;flex:1;overflow:hidden;min-height:0;`;
  ctx.mount.appendChild(body);

  // Left: depth chart
  const leftPanel = document.createElement('div');
  leftPanel.style.cssText = `display:flex;flex-direction:column;flex:1.2;min-width:0;
    border-right:1px solid ${dark ? '#2a2a2a' : '#e0e0e0'};`;
  body.appendChild(leftPanel);

  // Price line canvas
  const priceCanvas = document.createElement('canvas');
  priceCanvas.style.cssText = `width:100%;flex:0 0 60px;display:block;`;
  leftPanel.appendChild(priceCanvas);

  const depthCanvas = document.createElement('canvas');
  depthCanvas.style.cssText = `width:100%;flex:1;display:block;min-height:0;`;
  leftPanel.appendChild(depthCanvas);

  // Right: ladder + tape
  const rightPanel = document.createElement('div');
  rightPanel.style.cssText = `display:flex;flex:1;min-width:0;overflow:hidden;`;
  body.appendChild(rightPanel);

  // Ladder
  const ladderPanel = document.createElement('div');
  ladderPanel.style.cssText = `flex:1.1;overflow:hidden;display:flex;flex-direction:column;
    border-right:1px solid ${dark ? '#2a2a2a' : '#e0e0e0'};min-width:0;`;
  rightPanel.appendChild(ladderPanel);

  const ladderHeader = document.createElement('div');
  ladderHeader.style.cssText = `display:grid;grid-template-columns:1fr 1fr 1fr;
    padding:4px 6px;font-size:10px;opacity:0.55;border-bottom:1px solid ${dark ? '#2a2a2a' : '#e0e0e0'};
    flex-shrink:0;`;
  ladderHeader.innerHTML = '<span>Price</span><span style="text-align:right">Size</span><span style="text-align:right">Cumul</span>';
  ladderPanel.appendChild(ladderHeader);

  const ladderBody = document.createElement('div');
  ladderBody.style.cssText = `flex:1;overflow:hidden;`;
  ladderPanel.appendChild(ladderBody);

  // Tape
  const tapePanel = document.createElement('div');
  tapePanel.style.cssText = `flex:1;overflow:hidden;display:flex;flex-direction:column;min-width:0;`;
  rightPanel.appendChild(tapePanel);

  const tapeHeader = document.createElement('div');
  tapeHeader.style.cssText = `padding:4px 6px;font-size:10px;opacity:0.55;
    border-bottom:1px solid ${dark ? '#2a2a2a' : '#e0e0e0'};flex-shrink:0;
    display:grid;grid-template-columns:1fr 1fr 1fr;`;
  tapeHeader.innerHTML = '<span>Price</span><span style="text-align:right">Size</span><span style="text-align:right">Time</span>';
  tapePanel.appendChild(tapeHeader);

  const tapeBody = document.createElement('div');
  tapeBody.style.cssText = `flex:1;overflow:hidden;`;
  tapePanel.appendChild(tapeBody);

  // ── Canvas DPI helper ─────────────────────────────────────────────────────
  function sizeCanvas(canvas) {
    const r = canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.floor(r.width));
    const h = Math.max(1, canvas.offsetHeight || parseInt(canvas.style.flex === '0 0 60px' ? 60 : 200));
    canvas.width = w * dpr; canvas.height = h * dpr;
    canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
    const ctx2 = canvas.getContext('2d');
    ctx2.scale(dpr, dpr);
    return { ctx2, w, h };
  }

  // ── Draw depth chart ──────────────────────────────────────────────────────
  function drawDepth() {
    if (!bids.length || !asks.length) return;
    const { ctx2, w, h } = sizeCanvas(depthCanvas);
    ctx2.clearRect(0, 0, w, h);
    ctx2.fillStyle = colors.background;
    ctx2.fillRect(0, 0, w, h);

    const mid = (parseFloat(bids[0][0]) + parseFloat(asks[0][0])) / 2;
    const half = band;
    const lo = mid - half, hi = mid + half;

    // filter to band
    const B = bids.filter(b => parseFloat(b[0]) >= lo).map(b => [parseFloat(b[0]), parseFloat(b[1])]);
    const A = asks.filter(a => parseFloat(a[0]) <= hi).map(a => [parseFloat(a[0]), parseFloat(a[1])]);

    // cumulative
    let cumB = [], cumA = [];
    let sum = 0;
    for (let i = 0; i < B.length; i++) { sum += B[i][1]; cumB.push([B[i][0], sum]); }
    let maxCum = sum; sum = 0;
    for (let i = 0; i < A.length; i++) { sum += A[i][1]; cumA.push([A[i][0], sum]); }
    maxCum = Math.max(maxCum, sum);
    if (maxCum === 0) return;

    function toX(price) { return ((price - lo) / (hi - lo)) * w; }
    function toY(cum) { return h - 4 - (cum / maxCum) * (h - 20); }

    // largest resting orders
    let maxBidSize = 0, maxBidPrice = 0, maxAskSize = 0, maxAskPrice = 0;
    for (const b of B) { if (b[1] > maxBidSize) { maxBidSize = b[1]; maxBidPrice = b[0]; } }
    for (const a of A) { if (a[1] > maxAskSize) { maxAskSize = a[1]; maxAskPrice = a[0]; } }

    // draw bid area
    if (cumB.length) {
      ctx2.beginPath();
      ctx2.moveTo(toX(cumB[0][0]), h);
      for (const [p, c] of cumB) { ctx2.lineTo(toX(p), toY(c)); }
      ctx2.lineTo(toX(cumB[cumB.length - 1][0]), h);
      ctx2.closePath();
      ctx2.fillStyle = colors.up + '33';
      ctx2.fill();
      ctx2.beginPath();
      ctx2.moveTo(toX(cumB[0][0]), toY(cumB[0][1]));
      for (const [p, c] of cumB) ctx2.lineTo(toX(p), toY(c));
      ctx2.strokeStyle = colors.up; ctx2.lineWidth = 1.5; ctx2.stroke();
    }

    // draw ask area
    if (cumA.length) {
      ctx2.beginPath();
      ctx2.moveTo(toX(cumA[0][0]), h);
      for (const [p, c] of cumA) { ctx2.lineTo(toX(p), toY(c)); }
      ctx2.lineTo(toX(cumA[cumA.length - 1][0]), h);
      ctx2.closePath();
      ctx2.fillStyle = colors.down + '33';
      ctx2.fill();
      ctx2.beginPath();
      ctx2.moveTo(toX(cumA[0][0]), toY(cumA[0][1]));
      for (const [p, c] of cumA) ctx2.lineTo(toX(p), toY(c));
      ctx2.strokeStyle = colors.down; ctx2.lineWidth = 1.5; ctx2.stroke();
    }

    // mid line
    const mx = toX(mid);
    ctx2.setLineDash([4, 3]);
    ctx2.beginPath(); ctx2.moveTo(mx, 0); ctx2.lineTo(mx, h);
    ctx2.strokeStyle = colors.text + '44'; ctx2.lineWidth = 1; ctx2.stroke();
    ctx2.setLineDash([]);

    // largest bid marker (diamond)
    if (maxBidPrice && cumB.length) {
      const px = toX(maxBidPrice);
      const cumAtBid = cumB.find(([p]) => p === maxBidPrice)?.[1] ?? 0;
      const py = toY(cumAtBid);
      ctx2.beginPath();
      ctx2.moveTo(px, py - 7); ctx2.lineTo(px + 5, py); ctx2.lineTo(px, py + 7); ctx2.lineTo(px - 5, py);
      ctx2.closePath();
      ctx2.fillStyle = colors.up; ctx2.fill();
      ctx2.fillStyle = colors.text;
      ctx2.font = '9px system-ui'; ctx2.textAlign = 'center';
      ctx2.fillText(maxBidSize.toFixed(2), px, py - 10);
    }

    // largest ask marker (diamond)
    if (maxAskPrice && cumA.length) {
      const px = toX(maxAskPrice);
      const cumAtAsk = cumA.find(([p]) => p === maxAskPrice)?.[1] ?? 0;
      const py = toY(cumAtAsk);
      ctx2.beginPath();
      ctx2.moveTo(px, py - 7); ctx2.lineTo(px + 5, py); ctx2.lineTo(px, py + 7); ctx2.lineTo(px - 5, py);
      ctx2.closePath();
      ctx2.fillStyle = colors.down; ctx2.fill();
      ctx2.fillStyle = colors.text;
      ctx2.font = '9px system-ui'; ctx2.textAlign = 'center';
      ctx2.fillText(maxAskSize.toFixed(2), px, py - 10);
    }

    // x-axis price labels
    ctx2.fillStyle = colors.text + '88'; ctx2.font = '9px system-ui';
    ctx2.textAlign = 'left'; ctx2.fillText('$' + lo.toFixed(0), 2, h - 2);
    ctx2.textAlign = 'right'; ctx2.fillText('$' + hi.toFixed(0), w - 2, h - 2);
    ctx2.textAlign = 'center'; ctx2.fillText('$' + mid.toFixed(1), mx, h - 2);
  }

  // ── Draw price line ────────────────────────────────────────────────────────
  function drawPriceLine() {
    const dpr = window.devicePixelRatio || 1;
    const cw = leftPanel.clientWidth || 200;
    const ch = 60;
    priceCanvas.width = cw * dpr; priceCanvas.height = ch * dpr;
    priceCanvas.style.width = cw + 'px'; priceCanvas.style.height = ch + 'px';
    const ctx2 = priceCanvas.getContext('2d');
    ctx2.scale(dpr, dpr);
    ctx2.clearRect(0, 0, cw, ch);
    ctx2.fillStyle = colors.background;
    ctx2.fillRect(0, 0, cw, ch);

    if (priceHistory.length < 2) {
      ctx2.fillStyle = colors.text + '44';
      ctx2.font = '10px system-ui'; ctx2.textAlign = 'center';
      ctx2.fillText('Collecting price data…', cw / 2, ch / 2 + 4);
      return;
    }

    const prices = priceHistory.map(p => p.price);
    const minP = Math.min(...prices), maxP = Math.max(...prices);
    const range = maxP - minP || 1;
    const N = priceHistory.length;
    const pad = 6;

    function px(i) { return pad + (i / (N - 1)) * (cw - pad * 2); }
    function py(p) { return ch - pad - ((p - minP) / range) * (ch - pad * 2); }

    // gradient fill
    const grad = ctx2.createLinearGradient(0, 0, 0, ch);
    grad.addColorStop(0, colors.accent + '55');
    grad.addColorStop(1, colors.accent + '00');
    ctx2.beginPath();
    ctx2.moveTo(px(0), py(prices[0]));
    for (let i = 1; i < N; i++) ctx2.lineTo(px(i), py(prices[i]));
    ctx2.lineTo(px(N - 1), ch); ctx2.lineTo(px(0), ch); ctx2.closePath();
    ctx2.fillStyle = grad; ctx2.fill();

    // line
    ctx2.beginPath();
    ctx2.moveTo(px(0), py(prices[0]));
    for (let i = 1; i < N; i++) ctx2.lineTo(px(i), py(prices[i]));
    ctx2.strokeStyle = colors.accent; ctx2.lineWidth = 1.5; ctx2.stroke();

    // last price dot
    const lx = px(N - 1), ly = py(prices[N - 1]);
    ctx2.beginPath(); ctx2.arc(lx, ly, 3, 0, Math.PI * 2);
    ctx2.fillStyle = colors.accent; ctx2.fill();

    // price labels
    ctx2.font = '9px system-ui';
    ctx2.fillStyle = colors.text + '88';
    ctx2.textAlign = 'left'; ctx2.fillText('$' + minP.toFixed(1), 2, ch - 2);
    ctx2.textAlign = 'right'; ctx2.fillText('$' + maxP.toFixed(1), cw - 2, 10);
    ctx2.textAlign = 'right'; ctx2.fillStyle = colors.accent;
    ctx2.fillText('$' + prices[N - 1].toFixed(1), cw - 2, ly - 4);

    // label
    ctx2.fillStyle = colors.text + '55'; ctx2.textAlign = 'left';
    ctx2.fillText('Price (trades)', 4, 10);
  }

  // ── Render ladder ─────────────────────────────────────────────────────────
  function renderLadder() {
    if (!bids.length || !asks.length) return;
    const LEVELS = 12;
    const topAsks = asks.slice(0, LEVELS).reverse(); // near → far, reversed so near is at bottom
    const topBids = bids.slice(0, LEVELS);
    const mid = (parseFloat(bids[0][0]) + parseFloat(asks[0][0])) / 2;

    // find largest on each side for highlighting
    let maxBidSz = 0, maxAskSz = 0;
    for (const b of topBids) { const s = parseFloat(b[1]); if (s > maxBidSz) maxBidSz = s; }
    for (const a of asks.slice(0, LEVELS)) { const s = parseFloat(a[1]); if (s > maxAskSz) maxAskSz = s; }

    let html = '';
    const rowStyle = (bg, opacity) =>
      `position:relative;display:grid;grid-template-columns:1fr 1fr 1fr;padding:1px 6px;`;

    // asks (reversed, far to near, near at bottom before mid)
    let cumA = 0;
    const askRows = asks.slice(0, LEVELS);
    const askCums = [];
    for (const a of askRows) { cumA += parseFloat(a[1]); askCums.push(cumA); }

    for (let i = topAsks.length - 1; i >= 0; i--) {
      const origIdx = topAsks.length - 1 - i;
      // topAsks is reversed asks, so origIdx from askRows
      const a = topAsks[i]; // near ask at i=0 after reverse
      const sz = parseFloat(a[1]);
      const cumIdx = topAsks.length - 1 - i; // index in askRows
      const cum = askCums[cumIdx];
      const barW = (sz / (maxAskSz || 1)) * 100;
      const isMax = sz === maxAskSz;
      html += `<div style="${rowStyle()}">
        <div style="position:absolute;top:0;right:0;bottom:0;width:${barW}%;background:${colors.down}22;pointer-events:none;"></div>
        <span style="color:${colors.down};font-weight:${isMax ? '700' : '400'};position:relative;">${isMax ? '◆ ' : ''}${parseFloat(a[0]).toFixed(1)}</span>
        <span style="text-align:right;position:relative;">${sz.toFixed(4)}</span>
        <span style="text-align:right;opacity:0.6;position:relative;">${cum.toFixed(3)}</span>
      </div>`;
    }

    // mid row
    html += `<div style="display:grid;grid-template-columns:1fr 1fr 1fr;padding:2px 6px;
      background:${dark ? '#2a2a2a' : '#e8e8e8'};font-weight:700;font-size:11px;">
      <span colspan="3" style="text-align:center;grid-column:1/-1;color:${colors.accent};">
        MID ${mid.toFixed(1)}
      </span>
    </div>`;

    // bids
    let cumB = 0;
    for (let i = 0; i < topBids.length; i++) {
      const b = topBids[i];
      const sz = parseFloat(b[1]);
      cumB += sz;
      const barW = (sz / (maxBidSz || 1)) * 100;
      const isMax = sz === maxBidSz;
      html += `<div style="${rowStyle()}">
        <div style="position:absolute;top:0;left:0;bottom:0;width:${barW}%;background:${colors.up}22;pointer-events:none;"></div>
        <span style="color:${colors.up};font-weight:${isMax ? '700' : '400'};position:relative;">${isMax ? '◆ ' : ''}${parseFloat(b[0]).toFixed(1)}</span>
        <span style="text-align:right;position:relative;">${sz.toFixed(4)}</span>
        <span style="text-align:right;opacity:0.6;position:relative;">${cumB.toFixed(3)}</span>
      </div>`;
    }

    ladderBody.innerHTML = html;
  }

  // ── Render tape ────────────────────────────────────────────────────────────
  function renderTape() {
    const MAX = 60;
    const shown = trades.slice(0, MAX);
    let html = '';
    for (const t of shown) {
      const isBuy = t.side === 'b';
      const col = isBuy ? colors.up : colors.down;
      const ts = new Date(t.time * 1000);
      const timeStr = ts.toTimeString().slice(0, 8);
      html += `<div style="display:grid;grid-template-columns:1fr 1fr 1fr;
        padding:1px 6px;border-bottom:1px solid ${dark ? '#1a1a1a' : '#f0f0f0'};">
        <span style="color:${col};font-size:11px;">${isBuy ? '▲' : '▼'} ${parseFloat(t.price).toFixed(1)}</span>
        <span style="text-align:right;font-size:11px;">${parseFloat(t.size).toFixed(4)}</span>
        <span style="text-align:right;opacity:0.55;font-size:10px;">${timeStr}</span>
      </div>`;
    }
    tapeBody.innerHTML = html;
  }

  // ── Update imbalance ──────────────────────────────────────────────────────
  function updateImbalance() {
    if (!bids.length || !asks.length) return;
    const mid = (parseFloat(bids[0][0]) + parseFloat(asks[0][0])) / 2;
    let bidSz = 0, askSz = 0;
    for (const b of bids) { if (parseFloat(b[0]) >= mid - band) bidSz += parseFloat(b[1]); }
    for (const a of asks) { if (parseFloat(a[0]) <= mid + band) askSz += parseFloat(a[1]); }
    const total = bidSz + askSz;
    if (total === 0) return;
    const bidPct = (bidSz / total) * 100;
    const askPct = 100 - bidPct;
    imbalFill.style.width = bidPct + '%';
    imbalFill.style.background = bidPct > 55 ? colors.up : bidPct < 45 ? colors.down : colors.text + '88';
    const label = bidPct > 55 ? '⬆ BID heavy' : bidPct < 45 ? '⬇ ASK heavy' : '⇔ Balanced';
    imbalStats.innerHTML = `<span style="color:${colors.up}">${bidSz.toFixed(2)}</span>
      <span style="opacity:0.5"> vs </span>
      <span style="color:${colors.down}">${askSz.toFixed(2)}</span>
      <span style="opacity:0.6"> ${label}</span>`;
  }

  // ── Update spread bar ─────────────────────────────────────────────────────
  function updateSpread() {
    if (!bids.length || !asks.length) return;
    const bid = parseFloat(bids[0][0]), ask = parseFloat(asks[0][0]);
    const mid = (bid + ask) / 2;
    const spread = ask - bid;
    const bps = (spread / mid) * 10000;
    midEl.textContent = `$${mid.toFixed(2)}`;
    spreadEl.textContent = `Spread: $${spread.toFixed(2)} · ${bps.toFixed(1)} bps`;
  }

  // ── Fetch book ────────────────────────────────────────────────────────────
  async function fetchBook() {
    const pair = PAIRS[currentPairIdx];
    const res = await ctx.data.http({
      url: `https://api.kraken.com/0/public/Depth?pair=${pair.rest}&count=50`,
      cacheSeconds: 0,
    });
    if (res.status !== 200 || !res.data?.result) return;
    const result = res.data.result;
    const key = Object.keys(result)[0];
    bids = result[key].bids;
    asks = result[key].asks;
  }

  // ── Fetch trades ──────────────────────────────────────────────────────────
  async function fetchTrades() {
    const pair = PAIRS[currentPairIdx];
    const url = lastTradeId && lastTradeId !== '0'
      ? `https://api.kraken.com/0/public/Trades?pair=${pair.rest}&since=${lastTradeId}&count=100`
      : `https://api.kraken.com/0/public/Trades?pair=${pair.rest}&count=50`;
    const res = await ctx.data.http({ url, cacheSeconds: 0 });
    if (res.status !== 200 || !res.data?.result) return;
    const result = res.data.result;
    const key = Object.keys(result).find(k => k !== 'last');
    if (!key) return;
    const newTrades = (result[key] || []).map(t => ({
      price: t[0], size: t[1], time: t[2], side: t[3],
    }));
    if (newTrades.length) {
      trades = [...newTrades.reverse(), ...trades].slice(0, 200);
      // update price history: keep last 120 points
      for (const t of newTrades) {
        priceHistory.push({ time: t.time, price: parseFloat(t.price) });
      }
      priceHistory = priceHistory.slice(-120);
    }
    if (res.data.result.last) lastTradeId = res.data.result.last;
  }

  // ── Full refresh cycle ────────────────────────────────────────────────────
  async function refresh() {
    await Promise.all([fetchBook(), fetchTrades()]);
    updateSpread();
    updateImbalance();
    drawDepth();
    drawPriceLine();
    renderLadder();
    renderTape();
  }

  // ── Reset on pair change ──────────────────────────────────────────────────
  function resetPair() {
    bids = []; asks = []; trades = []; lastTradeId = '0'; priceHistory = [];
    ladderBody.innerHTML = ''; tapeBody.innerHTML = '';
    midEl.textContent = ''; spreadEl.textContent = '';
  }

  // ── Events ────────────────────────────────────────────────────────────────
  pairSel.addEventListener('change', () => {
    currentPairIdx = parseInt(pairSel.value);
    ctx.setState({ pairLabel: PAIRS[currentPairIdx].label });
    ctx.emit('symbol', PAIRS[currentPairIdx].label);
    resetPair();
    refresh();
  });

  const applyBand = () => {
    const v = parseFloat(bandInput.value);
    if (!isNaN(v) && v > 0) {
      band = v;
      ctx.setState({ band });
      updateImbalance();
      drawDepth();
    }
  };
  bandInput.addEventListener('change', applyBand);
  bandInput.addEventListener('keydown', e => { if (e.key === 'Enter') applyBand(); });

  // ── Resize observer ───────────────────────────────────────────────────────
  const ro = new ResizeObserver(() => { drawDepth(); drawPriceLine(); });
  ro.observe(leftPanel);
  ctx.onCleanup(() => ro.disconnect());

  // ── Loading state ─────────────────────────────────────────────────────────
  ladderBody.innerHTML = `<div style="padding:16px;opacity:0.5;text-align:center;">Loading…</div>`;
  tapeBody.innerHTML = `<div style="padding:16px;opacity:0.5;text-align:center;">Loading…</div>`;

  // ── Initial fetch + polling ───────────────────────────────────────────────
  await refresh();
  pollTimer = setInterval(refresh, 1500);
  ctx.onCleanup(() => clearInterval(pollTimer));

  // ── Resume handler ────────────────────────────────────────────────────────
  const offResume = ctx.onResume(() => refresh());
  ctx.onCleanup(offResume);
}
