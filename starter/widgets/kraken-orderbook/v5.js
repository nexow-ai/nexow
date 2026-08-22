export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── persisted state ──────────────────────────────────────────────────────
  const PAIRS = ['XBTUSD','ETHUSD','SOLUSD','XRPUSD','LTCUSD','ADAUSD','DOTUSD','LINKUSD','MATICUSD','AVAXUSD'];
  let currentPair = ctx.state.pair || 'XBTUSD';
  let bandWidth   = ctx.state.band ?? 100;

  // ── runtime state ────────────────────────────────────────────────────────
  let bids = [], asks = [];
  let trades = [];
  let tradeHistory = [];   // {price, ts} for price-line
  let lastTradeId = '';
  let stale = false;
  let lastPollOk = 0;
  let paused = false;
  let pollTimer = null;

  // ── stable DOM skeleton ──────────────────────────────────────────────────
  ctx.mount.style.cssText = `font-family:monospace;background:${colors.background};color:${colors.text};display:flex;flex-direction:column;height:100%;overflow:hidden;box-sizing:border-box;padding:6px;gap:4px;`;

  // Row 0: controls
  const ctrlRow = document.createElement('div');
  ctrlRow.style.cssText = 'display:flex;align-items:center;gap:8px;flex-shrink:0;flex-wrap:wrap;';

  const pairSel = document.createElement('select');
  pairSel.style.cssText = `background:${dark?'#1e2230':colors.background};color:${colors.text};border:1px solid ${colors.grid};border-radius:4px;padding:2px 6px;font:inherit;font-size:12px;`;
  PAIRS.forEach(p => { const o = document.createElement('option'); o.value = p; o.textContent = p.replace('USD','/USD'); pairSel.appendChild(o); });
  pairSel.value = currentPair;

  const bandLabel = document.createElement('span');
  bandLabel.style.cssText = `font-size:11px;color:${colors.text};opacity:.7;`;
  bandLabel.textContent = 'Band ±$';

  const bandInput = document.createElement('input');
  bandInput.type = 'number'; bandInput.min = '1'; bandInput.value = bandWidth;
  bandInput.style.cssText = `width:70px;background:${dark?'#1e2230':colors.background};color:${colors.text};border:1px solid ${colors.grid};border-radius:4px;padding:2px 6px;font:inherit;font-size:12px;`;

  const staleTag = document.createElement('span');
  staleTag.style.cssText = 'margin-left:auto;font-size:10px;background:#c0392b;color:#fff;border-radius:3px;padding:1px 6px;display:none;';
  staleTag.textContent = '⚠ STALE';

  ctrlRow.append(pairSel, bandLabel, bandInput, staleTag);

  // Row 1: spread bar
  const spreadBar = document.createElement('div');
  spreadBar.style.cssText = `font-size:11px;flex-shrink:0;display:flex;gap:16px;padding:2px 4px;background:${dark?'#141720':colors.grid};border-radius:4px;align-items:center;`;

  const midEl   = document.createElement('span');
  const spreadAbsEl = document.createElement('span');
  const spreadBpEl  = document.createElement('span');
  spreadBar.append(midEl, spreadAbsEl, spreadBpEl);

  // Row 2: price-line canvas
  const priceCanvas = document.createElement('canvas');
  priceCanvas.style.cssText = 'flex-shrink:0;width:100%;height:52px;border-radius:4px;display:block;';

  // Row 3: imbalance
  const imbalRow = document.createElement('div');
  imbalRow.style.cssText = 'flex-shrink:0;display:flex;flex-direction:column;gap:2px;';
  const imbalBar = document.createElement('div');
  imbalBar.style.cssText = 'height:14px;border-radius:3px;overflow:hidden;display:flex;';
  const imbalBid = document.createElement('div'); imbalBid.style.background = colors.up;
  const imbalAsk = document.createElement('div'); imbalAsk.style.background = colors.down;
  imbalBar.append(imbalBid, imbalAsk);
  const imbalLabel = document.createElement('div');
  imbalLabel.style.cssText = `font-size:10px;display:flex;justify-content:space-between;color:${colors.text};`;
  imbalRow.append(imbalBar, imbalLabel);

  // Row 4: main lower section
  const mainRow = document.createElement('div');
  mainRow.style.cssText = 'flex:1;display:flex;gap:4px;min-height:0;overflow:hidden;';

  // Depth chart
  const depthCanvas = document.createElement('canvas');
  depthCanvas.style.cssText = 'flex:1;min-width:0;height:100%;display:block;border-radius:4px;';

  // Ladder + trades wrapper
  const rightPanel = document.createElement('div');
  rightPanel.style.cssText = 'width:340px;flex-shrink:0;display:flex;gap:4px;min-height:0;overflow:hidden;';

  // Ladder
  const ladderWrap = document.createElement('div');
  ladderWrap.style.cssText = `width:160px;flex-shrink:0;overflow:hidden;font-size:10.5px;background:${dark?'#141720':'#f5f5f5'};border-radius:4px;display:flex;flex-direction:column;`;

  const ladderHdr = document.createElement('div');
  ladderHdr.style.cssText = `display:grid;grid-template-columns:1fr 1fr 1fr;padding:2px 4px;border-bottom:1px solid ${colors.grid};font-size:9px;opacity:.6;flex-shrink:0;`;
  ladderHdr.innerHTML = '<span>Price</span><span style="text-align:right">Size</span><span style="text-align:right">Cum</span>';

  const ladderBody = document.createElement('div');
  ladderBody.style.cssText = 'flex:1;overflow:hidden;display:flex;flex-direction:column;';

  ladderWrap.append(ladderHdr, ladderBody);

  // Trades tape
  const tapeWrap = document.createElement('div');
  tapeWrap.style.cssText = `flex:1;overflow:hidden;font-size:10.5px;background:${dark?'#141720':'#f5f5f5'};border-radius:4px;display:flex;flex-direction:column;`;
  const tapeHdr = document.createElement('div');
  tapeHdr.style.cssText = `display:grid;grid-template-columns:1fr 1fr 1fr;padding:2px 4px;border-bottom:1px solid ${colors.grid};font-size:9px;opacity:.6;flex-shrink:0;`;
  tapeHdr.innerHTML = '<span>Price</span><span style="text-align:right">Size</span><span style="text-align:right">Time</span>';
  const tapeBody = document.createElement('div');
  tapeBody.style.cssText = 'flex:1;overflow:hidden;display:flex;flex-direction:column;';
  tapeWrap.append(tapeHdr, tapeBody);

  rightPanel.append(ladderWrap, tapeWrap);
  mainRow.append(depthCanvas, rightPanel);
  ctx.mount.append(ctrlRow, spreadBar, priceCanvas, imbalRow, mainRow);

  // ── pre-build row pools so the ladder/tape never reflow ──────────────────
  const LADDER_ROWS = 25;
  const TAPE_ROWS   = 30;

  const ladderRows = [];
  for (let i = 0; i < LADDER_ROWS; i++) {
    const row = document.createElement('div');
    row.style.cssText = 'position:relative;display:grid;grid-template-columns:1fr 1fr 1fr;padding:1px 4px;flex-shrink:0;overflow:hidden;';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:absolute;top:0;left:0;height:100%;opacity:.18;pointer-events:none;';
    const p = document.createElement('span');
    const s = document.createElement('span'); s.style.textAlign = 'right';
    const c = document.createElement('span'); c.style.textAlign = 'right';
    row.append(bar, p, s, c);
    ladderRows.push({ row, bar, p, s, c });
    ladderBody.appendChild(row);
  }

  const tapeRows = [];
  for (let i = 0; i < TAPE_ROWS; i++) {
    const row = document.createElement('div');
    row.style.cssText = 'display:grid;grid-template-columns:1fr 1fr 1fr;padding:1px 4px;flex-shrink:0;';
    const p = document.createElement('span');
    const s = document.createElement('span'); s.style.textAlign = 'right';
    const t = document.createElement('span'); t.style.textAlign = 'right'; t.style.opacity = '.6';
    row.append(p, s, t);
    tapeRows.push({ row, p, s, t });
    tapeBody.appendChild(row);
  }

  // ── helpers ───────────────────────────────────────────────────────────────
  function fmtPrice(p, pair) {
    if (pair.startsWith('XRP') || pair.startsWith('ADA') || pair.startsWith('MATIC')) return p.toFixed(4);
    if (pair.startsWith('XBT') || pair.startsWith('ETH')) return p.toFixed(1);
    return p.toFixed(2);
  }
  function fmtSize(s) {
    return s < 0.001 ? s.toFixed(6) : s < 1 ? s.toFixed(4) : s < 100 ? s.toFixed(3) : s.toFixed(1);
  }
  function fmtTime(ts) {
    const d = new Date(ts * 1000);
    return d.toTimeString().slice(0,8);
  }
  function pairKey(pair) {
    const map = { XBTUSD:'XXBTZUSD', ETHUSD:'XETHZUSD', SOLUSD:'SOLUSDT', XRPUSD:'XXRPZUSD',
                  LTCUSD:'XLTCZUSD', ADAUSD:'ADAUSD', DOTUSD:'DOTUSD', LINKUSD:'LINKUSD',
                  MATICUSD:'MATICUSD', AVAXUSD:'AVAXUSD' };
    return map[pair] || null;
  }

  // ── data fetch ────────────────────────────────────────────────────────────
  async function fetchBook() {
    const r = await ctx.data.http({ url: `https://api.kraken.com/0/public/Depth?pair=${currentPair}&count=50`, cacheSeconds: 0 });
    if (r.status !== 200 || !r.data || r.data.error?.length) throw new Error(r.data?.error?.[0] || 'Book fetch failed');
    const key = Object.keys(r.data.result).find(k => k !== 'last');
    const raw = r.data.result[key];
    bids = raw.bids.map(([p,s]) => [parseFloat(p), parseFloat(s)]);
    asks = raw.asks.map(([p,s]) => [parseFloat(p), parseFloat(s)]);
    stale = false; lastPollOk = Date.now();
  }

  async function fetchTrades() {
    const url = lastTradeId
      ? `https://api.kraken.com/0/public/Trades?pair=${currentPair}&since=${lastTradeId}&count=50`
      : `https://api.kraken.com/0/public/Trades?pair=${currentPair}&count=50`;
    const r = await ctx.data.http({ url, cacheSeconds: 0 });
    if (r.status !== 200 || !r.data || r.data.error?.length) return;
    const key = Object.keys(r.data.result).find(k => k !== 'last');
    const raw = r.data.result[key] || [];
    if (r.data.result.last) lastTradeId = r.data.result.last;
    const newTrades = raw.map(([price, size, ts, side]) => ({
      price: parseFloat(price), size: parseFloat(size), ts, side
    }));
    if (newTrades.length) {
      trades = [...newTrades.reverse(), ...trades].slice(0, 200);
      // append to price history
      newTrades.forEach(t => tradeHistory.push({ price: t.price, ts: t.ts }));
      if (tradeHistory.length > 180) tradeHistory = tradeHistory.slice(-180);
    }
  }

  async function poll() {
    if (paused) return;
    try {
      await Promise.all([fetchBook(), fetchTrades()]);
      stale = false;
    } catch(e) {
      stale = true;
    }
    staleTag.style.display = stale ? '' : 'none';
    draw();
  }

  function resetPair() {
    bids = []; asks = []; trades = []; tradeHistory = [];
    lastTradeId = '';
    stale = false;
    staleTag.style.display = 'none';
  }

  // ── draw ─────────────────────────────────────────────────────────────────
  function drawPriceLine() {
    const dpr = window.devicePixelRatio || 1;
    const W = priceCanvas.clientWidth, H = priceCanvas.clientHeight;
    if (!W || !H) return;
    priceCanvas.width = W * dpr; priceCanvas.height = H * dpr;
    const g = priceCanvas.getContext('2d');
    g.scale(dpr, dpr);
    g.clearRect(0, 0, W, H);
    if (tradeHistory.length < 2) {
      g.fillStyle = colors.text; g.globalAlpha = .3; g.font = `10px monospace`;
      g.fillText('Waiting for trades…', 8, H/2 + 4);
      g.globalAlpha = 1; return;
    }
    const prices = tradeHistory.map(t => t.price);
    const lo = Math.min(...prices), hi = Math.max(...prices);
    const range = hi - lo || 1;
    const pad = { l: 4, r: 44, t: 4, b: 14 };
    const iW = W - pad.l - pad.r, iH = H - pad.t - pad.b;
    const xs = tradeHistory.map((_, i) => pad.l + (i / (tradeHistory.length - 1)) * iW);
    const ys = tradeHistory.map(t => pad.t + (1 - (t.price - lo) / range) * iH);

    // gradient fill
    const grd = g.createLinearGradient(0, pad.t, 0, pad.t + iH);
    grd.addColorStop(0, colors.accent + '55');
    grd.addColorStop(1, colors.accent + '00');
    g.beginPath(); g.moveTo(xs[0], pad.t + iH);
    xs.forEach((x, i) => g.lineTo(x, ys[i]));
    g.lineTo(xs[xs.length-1], pad.t + iH);
    g.closePath(); g.fillStyle = grd; g.fill();

    // line
    g.beginPath(); g.moveTo(xs[0], ys[0]);
    xs.forEach((x, i) => g.lineTo(x, ys[i]));
    g.strokeStyle = colors.accent; g.lineWidth = 1.5; g.stroke();

    // last dot
    const lx = xs[xs.length-1], ly = ys[ys.length-1];
    g.beginPath(); g.arc(lx, ly, 3, 0, Math.PI*2);
    g.fillStyle = colors.accent; g.fill();

    // price labels
    g.fillStyle = colors.text; g.font = `9px monospace`; g.globalAlpha = .8;
    g.fillText(hi.toFixed(1), W - pad.r + 4, pad.t + 8);
    g.fillText(lo.toFixed(1), W - pad.r + 4, pad.t + iH + 2);
    const last = prices[prices.length-1];
    g.fillStyle = colors.accent;
    const ly2 = Math.max(pad.t + 10, Math.min(pad.t + iH - 2, ly));
    g.fillText(last.toFixed(1), W - pad.r + 4, ly2 + 4);
    g.globalAlpha = 1;
  }

  function drawDepth() {
    const dpr = window.devicePixelRatio || 1;
    const W = depthCanvas.clientWidth, H = depthCanvas.clientHeight;
    if (!W || !H || !bids.length || !asks.length) {
      depthCanvas.width = Math.max(1, W) * dpr; depthCanvas.height = Math.max(1, H) * dpr;
      const g = depthCanvas.getContext('2d'); g.scale(dpr, dpr);
      g.clearRect(0,0,W,H);
      g.fillStyle = colors.text; g.globalAlpha = .3; g.font = '12px monospace';
      g.fillText(bids.length ? 'Loading…' : 'Waiting…', 12, 24);
      g.globalAlpha = 1; return;
    }
    const mid = (bids[0][0] + asks[0][0]) / 2;
    const span = bandWidth * 3 || 300;

    // filter to view
    const visB = bids.filter(([p]) => p >= mid - span);
    const visA = asks.filter(([p]) => p <= mid + span);

    // cumulative
    let cumB = 0, cumA = 0;
    const cumBids = visB.map(([p,s]) => { cumB += s; return { p, s, cum: cumB }; });
    const cumAsks = visA.map(([p,s]) => { cumA += s; return { p, s, cum: cumA }; });
    const maxCum = Math.max(cumBids[cumBids.length-1]?.cum || 1, cumAsks[cumAsks.length-1]?.cum || 1);

    // biggest resting
    let maxBidLevel = null, maxAskLevel = null;
    if (bids.length) maxBidLevel = bids.reduce((a,b) => b[1]>a[1]?b:a);
    if (asks.length) maxAskLevel = asks.reduce((a,b) => b[1]>a[1]?b:a);

    depthCanvas.width = W * dpr; depthCanvas.height = H * dpr;
    const g = depthCanvas.getContext('2d'); g.scale(dpr, dpr);
    g.clearRect(0, 0, W, H);

    const pad = { l: 50, r: 10, t: 8, b: 22 };
    const iW = W - pad.l - pad.r, iH = H - pad.t - pad.b;
    const pLo = mid - span, pHi = mid + span;
    const px = p => pad.l + ((p - pLo) / (pHi - pLo)) * iW;
    const py = c => pad.t + iH - (c / maxCum) * iH;

    // grid
    g.strokeStyle = colors.grid; g.lineWidth = .5; g.globalAlpha = .4;
    for (let i = 0; i <= 4; i++) {
      const y = pad.t + (i/4)*iH;
      g.beginPath(); g.moveTo(pad.l, y); g.lineTo(pad.l+iW, y); g.stroke();
    }
    g.globalAlpha = 1;

    // bid fill
    if (cumBids.length) {
      g.beginPath();
      g.moveTo(px(cumBids[0].p), pad.t + iH);
      cumBids.forEach(d => { g.lineTo(px(d.p), py(d.cum)); });
      g.lineTo(px(cumBids[cumBids.length-1].p), pad.t+iH);
      g.closePath();
      const gb = g.createLinearGradient(0,0,0,iH);
      gb.addColorStop(0, colors.up+'99'); gb.addColorStop(1, colors.up+'22');
      g.fillStyle = gb; g.fill();
      g.beginPath();
      cumBids.forEach((d,i) => i===0 ? g.moveTo(px(d.p),py(d.cum)) : g.lineTo(px(d.p),py(d.cum)));
      g.strokeStyle = colors.up; g.lineWidth = 1.5; g.stroke();
    }

    // ask fill
    if (cumAsks.length) {
      g.beginPath();
      g.moveTo(px(cumAsks[0].p), pad.t + iH);
      cumAsks.forEach(d => { g.lineTo(px(d.p), py(d.cum)); });
      g.lineTo(px(cumAsks[cumAsks.length-1].p), pad.t+iH);
      g.closePath();
      const ga = g.createLinearGradient(0,0,0,iH);
      ga.addColorStop(0, colors.down+'99'); ga.addColorStop(1, colors.down+'22');
      g.fillStyle = ga; g.fill();
      g.beginPath();
      cumAsks.forEach((d,i) => i===0 ? g.moveTo(px(d.p),py(d.cum)) : g.lineTo(px(d.p),py(d.cum)));
      g.strokeStyle = colors.down; g.lineWidth = 1.5; g.stroke();
    }

    // mid line
    const mx = px(mid);
    g.beginPath(); g.moveTo(mx, pad.t); g.lineTo(mx, pad.t+iH);
    g.strokeStyle = colors.text; g.lineWidth = 1; g.globalAlpha = .4;
    g.setLineDash([4,4]); g.stroke(); g.setLineDash([]); g.globalAlpha = 1;

    // biggest bid marker
    if (maxBidLevel && maxBidLevel[0] >= pLo) {
      const bx = px(maxBidLevel[0]);
      const cumAtBid = cumBids.find(d => d.p <= maxBidLevel[0])?.cum || 0;
      const by = py(cumAtBid);
      g.fillStyle = colors.up;
      g.beginPath();
      g.moveTo(bx, by-6); g.lineTo(bx+5, by-1); g.lineTo(bx, by+4); g.lineTo(bx-5, by-1);
      g.closePath(); g.fill();
      g.fillStyle = colors.up; g.font = 'bold 9px monospace';
      g.fillText('◆'+fmtSize(maxBidLevel[1]), bx-16, by-9);
    }

    // biggest ask marker
    if (maxAskLevel && maxAskLevel[0] <= pHi) {
      const ax = px(maxAskLevel[0]);
      const cumAtAsk = cumAsks.find(d => d.p >= maxAskLevel[0])?.cum || 0;
      const ay = py(cumAtAsk);
      g.fillStyle = colors.down;
      g.beginPath();
      g.moveTo(ax, ay-6); g.lineTo(ax+5, ay-1); g.lineTo(ax, ay+4); g.lineTo(ax-5, ay-1);
      g.closePath(); g.fill();
      g.fillStyle = colors.down; g.font = 'bold 9px monospace';
      g.fillText('◆'+fmtSize(maxAskLevel[1]), ax-16, ay-9);
    }

    // x-axis labels
    g.fillStyle = colors.text; g.font = '9px monospace'; g.globalAlpha = .7;
    const steps = 5;
    for (let i = 0; i <= steps; i++) {
      const price = pLo + (i/steps)*(pHi-pLo);
      const x = px(price);
      g.fillText(price.toFixed(0), x-14, pad.t+iH+14);
    }

    // y-axis labels
    g.globalAlpha = .6;
    for (let i = 0; i <= 4; i++) {
      const cum = (i/4)*maxCum;
      g.fillText(fmtSize(cum), 0, py(cum)+4);
    }
    g.globalAlpha = 1;
  }

  function draw() {
    if (!bids.length || !asks.length) return;
    const mid = (bids[0][0] + asks[0][0]) / 2;
    const spread = asks[0][0] - bids[0][0];
    const spreadBp = (spread / mid * 10000).toFixed(1);

    // spread bar
    midEl.textContent   = `Mid: $${fmtPrice(mid, currentPair)}`;
    midEl.style.color   = colors.text;
    spreadAbsEl.textContent = `Spread: $${spread.toFixed(2)}`;
    spreadAbsEl.style.color = colors.text;
    spreadBpEl.textContent  = `${spreadBp} bp`;
    spreadBpEl.style.color  = parseFloat(spreadBp) < 5 ? colors.up : colors.text;

    // imbalance
    const lo = mid - bandWidth, hi = mid + bandWidth;
    let bidSz = 0, askSz = 0;
    bids.forEach(([p,s]) => { if (p >= lo) bidSz += s; });
    asks.forEach(([p,s]) => { if (p <= hi) askSz += s; });
    const total = bidSz + askSz || 1;
    imbalBid.style.width = (bidSz/total*100).toFixed(1)+'%';
    imbalAsk.style.width = (askSz/total*100).toFixed(1)+'%';
    const imbalPct = ((bidSz - askSz) / total * 100).toFixed(1);
    let label = 'Balanced';
    if (parseFloat(imbalPct) > 10) label = '▲ BID heavy';
    else if (parseFloat(imbalPct) < -10) label = '▼ ASK heavy';
    imbalLabel.innerHTML =
      `<span style="color:${colors.up}">${fmtSize(bidSz)} BTC bid</span>` +
      `<span style="color:${colors.text};opacity:.7">${label} (${imbalPct}%)</span>` +
      `<span style="color:${colors.down}">${fmtSize(askSz)} BTC ask</span>`;

    // price line
    drawPriceLine();

    // depth chart
    drawDepth();

    // ── ladder (fixed pool, no DOM reflow) ────────────────────────────────
    const N = 12;
    const askSlice = asks.slice(0, N).reverse(); // top asks → mid
    const bidSlice = bids.slice(0, N);           // best bids first

    // find max bid size for bar scaling
    let maxBidSz = 0, maxAskSz = 0;
    bidSlice.forEach(([,s]) => { if (s > maxBidSz) maxBidSz = s; });
    askSlice.forEach(([,s]) => { if (s > maxAskSz) maxAskSz = s; });
    const maxBid = bids.length ? bids.reduce((a,b)=>b[1]>a[1]?b:a) : null;
    const maxAsk = asks.length ? asks.reduce((a,b)=>b[1]>a[1]?b:a) : null;

    let row = 0;
    // asks (top of ladder, reversed so mid is at bottom of ask block)
    let cumA = 0;
    askSlice.forEach(([p,s]) => {
      cumA += s;
      if (row >= LADDER_ROWS) return;
      const { bar, p: pEl, s: sEl, c: cEl, row: rowEl } = ladderRows[row++];
      const isBiggest = maxAsk && p === maxAsk[0];
      rowEl.style.background = 'transparent';
      bar.style.background = colors.down;
      bar.style.width = (s / (maxAskSz || 1) * 100).toFixed(1)+'%';
      pEl.textContent = (isBiggest ? '◆' : '') + fmtPrice(p, currentPair);
      pEl.style.color = colors.down;
      pEl.style.fontWeight = isBiggest ? 'bold' : 'normal';
      sEl.textContent = fmtSize(s);
      sEl.style.color = colors.down;
      sEl.style.fontWeight = isBiggest ? 'bold' : 'normal';
      cEl.textContent = fmtSize(cumA);
      cEl.style.color = colors.text; cEl.style.opacity = '.6';
      rowEl.style.display = 'grid';
    });

    // mid divider row
    if (row < LADDER_ROWS) {
      const { bar, p: pEl, s: sEl, c: cEl, row: rowEl } = ladderRows[row++];
      bar.style.width = '0%';
      pEl.textContent = '── mid ──'; pEl.style.color = colors.text; pEl.style.opacity = '.5'; pEl.style.fontWeight = 'normal';
      sEl.textContent = ''; cEl.textContent = '';
      rowEl.style.background = dark ? '#1e2230' : '#e8e8e8';
      rowEl.style.display = 'grid';
    }

    // bids
    let cumB = 0;
    bidSlice.forEach(([p,s]) => {
      cumB += s;
      if (row >= LADDER_ROWS) return;
      const { bar, p: pEl, s: sEl, c: cEl, row: rowEl } = ladderRows[row++];
      const isBiggest = maxBid && p === maxBid[0];
      rowEl.style.background = 'transparent';
      bar.style.background = colors.up;
      bar.style.width = (s / (maxBidSz || 1) * 100).toFixed(1)+'%';
      pEl.textContent = (isBiggest ? '◆' : '') + fmtPrice(p, currentPair);
      pEl.style.color = colors.up;
      pEl.style.fontWeight = isBiggest ? 'bold' : 'normal';
      sEl.textContent = fmtSize(s);
      sEl.style.color = colors.up;
      sEl.style.fontWeight = isBiggest ? 'bold' : 'normal';
      cEl.textContent = fmtSize(cumB);
      cEl.style.color = colors.text; cEl.style.opacity = '.6';
      rowEl.style.display = 'grid';
    });

    // hide unused ladder rows
    for (; row < LADDER_ROWS; row++) {
      ladderRows[row].row.style.display = 'none';
    }

    // ── tape (fixed pool) ─────────────────────────────────────────────────
    const tapeSlice = trades.slice(0, TAPE_ROWS);
    tapeSlice.forEach((tr, i) => {
      const { p: pEl, s: sEl, t: tEl, row: rowEl } = tapeRows[i];
      const isBuy = tr.side === 'b';
      pEl.textContent = fmtPrice(tr.price, currentPair);
      pEl.style.color = isBuy ? colors.up : colors.down;
      sEl.textContent = fmtSize(tr.size);
      sEl.style.color = isBuy ? colors.up : colors.down;
      tEl.textContent = fmtTime(tr.ts);
      rowEl.style.display = 'grid';
    });
    for (let i = tapeSlice.length; i < TAPE_ROWS; i++) {
      tapeRows[i].row.style.display = 'none';
    }
  }

  // ── controls ──────────────────────────────────────────────────────────────
  pairSel.addEventListener('change', () => {
    currentPair = pairSel.value;
    ctx.setState({ pair: currentPair });
    ctx.emit('symbol', currentPair);
    resetPair();
    poll();
  });

  function applyBand() {
    const v = parseFloat(bandInput.value);
    if (!isNaN(v) && v > 0) {
      bandWidth = v;
      ctx.setState({ band: bandWidth });
      draw();
    }
  }
  bandInput.addEventListener('change', applyBand);
  bandInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); applyBand(); } });

  // ── visibility / resume handling ──────────────────────────────────────────
  function startPolling() {
    if (pollTimer) clearInterval(pollTimer);
    poll();
    pollTimer = setInterval(poll, 1500);
  }

  function handleVisibility() {
    if (document.hidden) {
      paused = true;
    } else {
      paused = false;
      poll(); // immediate refresh on resume
    }
  }
  document.addEventListener('visibilitychange', handleVisibility);

  const offResume = ctx.onResume(() => {
    paused = false;
    poll();
  });

  // ── resize ────────────────────────────────────────────────────────────────
  const ro = new ResizeObserver(() => { draw(); });
  ro.observe(ctx.mount);

  // ── theme changes ─────────────────────────────────────────────────────────
  const offTheme = ctx.onThemeChange(() => { draw(); });

  // ── cleanup ───────────────────────────────────────────────────────────────
  ctx.onCleanup(() => {
    clearInterval(pollTimer);
    ro.disconnect();
    document.removeEventListener('visibilitychange', handleVisibility);
    offResume();
    offTheme();
  });

  // ── initial render ────────────────────────────────────────────────────────
  // Show loading state immediately
  midEl.textContent = 'Loading…'; midEl.style.color = colors.text;
  spreadAbsEl.textContent = ''; spreadBpEl.textContent = '';

  startPolling();
}
