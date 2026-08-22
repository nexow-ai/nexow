export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  /* ── layout ── */
  ctx.mount.style.cssText = `display:flex;flex-direction:column;height:100%;background:${colors.background};color:${colors.text};font-family:monospace;font-size:12px;overflow:hidden;box-sizing:border-box;`;

  const css = document.createElement('style');
  css.textContent = `
    .ob-root *{box-sizing:border-box;}
    .ob-header{display:flex;align-items:center;gap:12px;padding:6px 10px;border-bottom:1px solid ${colors.grid};flex-shrink:0;flex-wrap:wrap;}
    .ob-mid{font-size:15px;font-weight:700;color:${colors.text};}
    .ob-chip{padding:2px 7px;border-radius:4px;font-size:11px;background:${dark?'#1e1e2e':'#f0f0f7'};}
    .ob-spread{color:${colors.text};opacity:.8;}
    .ob-body{display:flex;flex:1;min-height:0;gap:0;}
    .ob-left{display:flex;flex-direction:column;flex:1;min-width:0;border-right:1px solid ${colors.grid};}
    .ob-chart-wrap{flex:1;min-height:0;position:relative;}
    .ob-imbalance-wrap{padding:6px 10px;border-top:1px solid ${colors.grid};flex-shrink:0;}
    .ob-imbalance-label{font-size:10px;opacity:.6;margin-bottom:3px;display:flex;justify-content:space-between;}
    .ob-imbalance-track{height:14px;border-radius:7px;background:${dark?'#1e1e2e':'#e8e8f0'};overflow:hidden;display:flex;}
    .ob-imbalance-bid{background:${colors.up};transition:width .3s;}
    .ob-imbalance-ask{background:${colors.down};transition:width .3s;}
    .ob-band-row{display:flex;align-items:center;gap:6px;margin-top:4px;font-size:10px;opacity:.7;}
    .ob-band-input{width:70px;background:${dark?'#2a2a3e':'#e4e4f0'};border:1px solid ${colors.grid};border-radius:3px;color:${colors.text};padding:1px 4px;font-size:10px;font-family:monospace;}
    .ob-right{display:flex;min-width:0;flex-shrink:0;}
    .ob-ladder-wrap{width:170px;display:flex;flex-direction:column;border-right:1px solid ${colors.grid};}
    .ob-ladder-head{display:grid;grid-template-columns:1fr 1fr 1fr;padding:3px 6px;font-size:10px;opacity:.5;border-bottom:1px solid ${colors.grid};flex-shrink:0;}
    .ob-ladder-scroll{flex:1;overflow:hidden;position:relative;}
    .ob-row{display:grid;grid-template-columns:1fr 1fr 1fr;padding:1px 6px;position:relative;cursor:default;}
    .ob-row:hover{filter:brightness(1.15);}
    .ob-row-bg{position:absolute;top:0;height:100%;opacity:.18;pointer-events:none;}
    .ob-cell{position:relative;z-index:1;text-align:right;white-space:nowrap;}
    .ob-cell-price{text-align:left;}
    .ob-mid-row{background:${dark?'#2a2a1e':'#f8f8e8'};text-align:center;padding:2px 6px;font-size:10px;font-weight:700;border-top:1px solid ${colors.grid};border-bottom:1px solid ${colors.grid};flex-shrink:0;}
    .ob-tape-wrap{width:148px;display:flex;flex-direction:column;}
    .ob-tape-head{padding:3px 6px;font-size:10px;opacity:.5;border-bottom:1px solid ${colors.grid};flex-shrink:0;}
    .ob-tape-scroll{flex:1;overflow:hidden;position:relative;}
    .ob-trade{display:grid;grid-template-columns:1fr 1fr 1fr;padding:1px 6px;}
    .ob-trade-buy{color:${colors.up};}
    .ob-trade-sell{color:${colors.down};}
    .ob-time{opacity:.5;}
  `;
  document.head.appendChild(css);

  /* ── skeleton ── */
  ctx.mount.innerHTML = '';
  ctx.mount.classList.add('ob-root');

  const header = document.createElement('div');
  header.className = 'ob-header';
  header.innerHTML = `
    <span class="ob-mid" id="ob-mid">—</span>
    <span class="ob-chip ob-spread" id="ob-spread">spread —</span>
    <span class="ob-chip ob-spread" id="ob-bp">— bp</span>
    <span style="margin-left:auto;font-size:10px;opacity:.5;">XBT/USD · Kraken</span>
  `;
  ctx.mount.appendChild(header);

  const body = document.createElement('div');
  body.className = 'ob-body';
  ctx.mount.appendChild(body);

  /* left: depth chart + imbalance */
  const left = document.createElement('div');
  left.className = 'ob-left';
  body.appendChild(left);

  const chartWrap = document.createElement('div');
  chartWrap.className = 'ob-chart-wrap';
  left.appendChild(chartWrap);

  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'width:100%;height:100%;display:block;';
  chartWrap.appendChild(canvas);

  /* imbalance */
  const imbalWrap = document.createElement('div');
  imbalWrap.className = 'ob-imbalance-wrap';
  imbalWrap.innerHTML = `
    <div class="ob-imbalance-label">
      <span>Book imbalance within band</span>
      <span id="ob-imb-pct">—</span>
    </div>
    <div class="ob-imbalance-track">
      <div class="ob-imbalance-bid" id="ob-imb-bid" style="width:50%"></div>
      <div class="ob-imbalance-ask" id="ob-imb-ask" style="width:50%"></div>
    </div>
    <div class="ob-band-row">
      Band ±<input class="ob-band-input" id="ob-band-input" type="number" min="1" max="5000" value="100"> USD from mid
      <span id="ob-band-sizes" style="margin-left:4px;"></span>
    </div>
  `;
  left.appendChild(imbalWrap);

  /* right: ladder + tape */
  const right = document.createElement('div');
  right.className = 'ob-right';
  body.appendChild(right);

  const ladderWrap = document.createElement('div');
  ladderWrap.className = 'ob-ladder-wrap';
  right.appendChild(ladderWrap);

  const ladderHead = document.createElement('div');
  ladderHead.className = 'ob-ladder-head';
  ladderHead.innerHTML = '<span>Price</span><span style="text-align:right">Size</span><span style="text-align:right">Cumul</span>';
  ladderWrap.appendChild(ladderHead);

  const askScroll = document.createElement('div');
  askScroll.className = 'ob-ladder-scroll';
  askScroll.id = 'ob-asks';
  ladderWrap.appendChild(askScroll);

  const midRow = document.createElement('div');
  midRow.className = 'ob-mid-row';
  midRow.id = 'ob-mid-row';
  midRow.textContent = '—';
  ladderWrap.appendChild(midRow);

  const bidScroll = document.createElement('div');
  bidScroll.className = 'ob-ladder-scroll';
  bidScroll.id = 'ob-bids';
  ladderWrap.appendChild(bidScroll);

  /* tape */
  const tapeWrap = document.createElement('div');
  tapeWrap.className = 'ob-tape-wrap';
  right.appendChild(tapeWrap);

  const tapeHead = document.createElement('div');
  tapeHead.className = 'ob-tape-head';
  tapeHead.innerHTML = '<span>Trades</span>';
  tapeHead.style.display = 'grid';
  tapeHead.style.gridTemplateColumns = '1fr 1fr 1fr';
  tapeHead.innerHTML = '<span>Price</span><span style="text-align:right">Size</span><span style="text-align:right">Time</span>';
  tapeWrap.appendChild(tapeHead);

  const tapeScroll = document.createElement('div');
  tapeScroll.className = 'ob-tape-scroll';
  tapeWrap.appendChild(tapeScroll);

  /* ── state ── */
  let lastTradeId = '';
  let trades = [];
  let bandBps = ctx.state.band ?? 100;
  const bandInput = document.getElementById('ob-band-input');
  bandInput.value = bandBps;
  bandInput.addEventListener('input', e => {
    bandBps = Math.max(1, parseFloat(e.target.value) || 100);
    ctx.setState({ band: bandBps });
  });

  /* ── helpers ── */
  const $ = id => document.getElementById(id);
  const fmt = (n, d=2) => n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  const fmtSz = n => n >= 10 ? fmt(n, 2) : fmt(n, 4);
  const fmtTime = ts => {
    const d = new Date(ts * 1000);
    return d.toTimeString().slice(0, 8);
  };

  /* ── depth chart ── */
  function drawDepth(bids, asks) {
    const dpr = window.devicePixelRatio || 1;
    const W = chartWrap.clientWidth, H = chartWrap.clientHeight;
    if (W < 4 || H < 4) return;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);

    if (!bids.length || !asks.length) {
      g.fillStyle = colors.text;
      g.globalAlpha = .3;
      g.font = '12px monospace';
      g.fillText('loading…', W/2-25, H/2);
      g.globalAlpha = 1;
      return;
    }

    const pad = { top: 10, right: 8, bottom: 28, left: 56 };
    const cW = W - pad.left - pad.right;
    const cH = H - pad.top - pad.bottom;

    const bestBid = bids[0][0], bestAsk = asks[0][0];
    const mid = (bestBid + bestAsk) / 2;
    const spread = bestAsk - bestBid;
    const view = Math.max(spread * 20, mid * 0.002);

    const priceMin = mid - view, priceMax = mid + view;

    /* build cumulative curves */
    const bidCurve = [], askCurve = [];
    let cum = 0;
    for (const [p, s] of bids) {
      if (p < priceMin) break;
      cum += s;
      bidCurve.unshift([p, cum]);
    }
    cum = 0;
    for (const [p, s] of asks) {
      if (p > priceMax) break;
      cum += s;
      askCurve.push([p, cum]);
    }

    const maxCum = Math.max(
      bidCurve.length ? bidCurve[bidCurve.length-1][1] : 0,
      askCurve.length ? askCurve[askCurve.length-1][1] : 0,
      0.001
    );

    const px = p => pad.left + ((p - priceMin) / (priceMax - priceMin)) * cW;
    const py = v => pad.top + cH - (v / maxCum) * cH;

    g.clearRect(0, 0, W, H);

    /* grid */
    g.strokeStyle = colors.grid;
    g.lineWidth = .5;
    g.globalAlpha = .4;
    for (let i = 0; i <= 4; i++) {
      const y = pad.top + (cH / 4) * i;
      g.beginPath(); g.moveTo(pad.left, y); g.lineTo(pad.left + cW, y); g.stroke();
    }
    g.globalAlpha = 1;

    /* bid area */
    function drawArea(curve, clr) {
      if (!curve.length) return;
      g.beginPath();
      g.moveTo(px(curve[0][0]), py(0));
      for (let i = 0; i < curve.length; i++) {
        const nx = px(curve[i][0]);
        const ny = py(curve[i][1]);
        if (i > 0) g.lineTo(nx, py(curve[i-1][1]));
        g.lineTo(nx, ny);
      }
      g.lineTo(px(curve[curve.length-1][0]), py(0));
      g.closePath();
      g.fillStyle = clr;
      g.globalAlpha = .25;
      g.fill();
      g.globalAlpha = 1;
      g.strokeStyle = clr;
      g.lineWidth = 1.5;
      g.stroke();
    }

    /* step lines */
    function drawStep(curve, clr) {
      if (!curve.length) return;
      g.beginPath();
      g.moveTo(px(curve[0][0]), py(0));
      for (let i = 0; i < curve.length; i++) {
        const nx = px(curve[i][0]);
        const ny = py(curve[i][1]);
        if (i > 0) g.lineTo(nx, py(curve[i-1][1]));
        g.lineTo(nx, ny);
      }
      g.lineTo(px(curve[curve.length-1][0]), py(0));
      g.closePath();
      g.fillStyle = clr;
      g.globalAlpha = .2;
      g.fill();
      g.globalAlpha = 1;
      g.strokeStyle = clr;
      g.lineWidth = 1.5;
      g.beginPath();
      g.moveTo(px(curve[0][0]), py(0));
      for (let i = 0; i < curve.length; i++) {
        const nx = px(curve[i][0]);
        const ny = py(curve[i][1]);
        if (i > 0) g.lineTo(nx, py(curve[i-1][1]));
        g.lineTo(nx, ny);
      }
      g.stroke();
    }

    drawStep(bidCurve, colors.up);
    drawStep(askCurve, colors.down);

    /* mid line */
    const mx = px(mid);
    g.setLineDash([4, 3]);
    g.strokeStyle = colors.text;
    g.lineWidth = 1;
    g.globalAlpha = .4;
    g.beginPath(); g.moveTo(mx, pad.top); g.lineTo(mx, pad.top + cH); g.stroke();
    g.setLineDash([]);
    g.globalAlpha = 1;

    /* band shading */
    const bandPx1 = px(mid - bandBps), bandPx2 = px(mid + bandBps);
    g.fillStyle = dark ? 'rgba(255,255,180,.04)' : 'rgba(200,200,0,.07)';
    g.fillRect(Math.max(pad.left, bandPx1), pad.top, Math.min(bandPx2, pad.left+cW) - Math.max(pad.left, bandPx1), cH);

    /* axes */
    g.fillStyle = colors.text;
    g.globalAlpha = .6;
    g.font = '10px monospace';

    /* price axis */
    const priceTicks = 5;
    for (let i = 0; i <= priceTicks; i++) {
      const p = priceMin + (priceMax - priceMin) * i / priceTicks;
      const x = px(p);
      g.fillText(fmt(p, 0), x - 16, H - 6);
    }

    /* size axis */
    for (let i = 1; i <= 4; i++) {
      const v = (maxCum * i / 4);
      const y = py(v);
      g.fillText(fmtSz(v), 2, y + 4);
    }
    g.globalAlpha = 1;
  }

  /* ── ladder ── */
  const LEVELS = 12;
  function renderLadder(bids, asks, mid) {
    const asksEl = $('ob-asks'), bidsEl = $('ob-bids');
    const midEl = $('ob-mid-row');
    if (!bids.length || !asks.length) return;

    midEl.textContent = `mid ${fmt(mid)}`;

    const maxAskCum = asks.slice(0, LEVELS).reduce((s,[,v])=>s+v,0)||1;
    const maxBidCum = bids.slice(0, LEVELS).reduce((s,[,v])=>s+v,0)||1;

    // asks: show closest at bottom, so reverse
    let askCum = 0;
    const askRows = asks.slice(0, LEVELS).map(([p,s]) => { askCum += s; return [p,s,askCum]; });

    asksEl.innerHTML = '';
    for (let i = askRows.length - 1; i >= 0; i--) {
      const [p, s, cum] = askRows[i];
      const row = document.createElement('div');
      row.className = 'ob-row';
      const bgW = (cum / maxAskCum * 100).toFixed(1);
      row.innerHTML = `
        <div class="ob-row-bg" style="right:0;width:${bgW}%;background:${colors.down};"></div>
        <span class="ob-cell ob-cell-price" style="color:${colors.down}">${fmt(p)}</span>
        <span class="ob-cell">${fmtSz(s)}</span>
        <span class="ob-cell">${fmtSz(cum)}</span>
      `;
      asksEl.appendChild(row);
    }

    let bidCum = 0;
    bidsEl.innerHTML = '';
    for (const [p, s] of bids.slice(0, LEVELS)) {
      bidCum += s;
      const row = document.createElement('div');
      row.className = 'ob-row';
      const bgW = (bidCum / maxBidCum * 100).toFixed(1);
      row.innerHTML = `
        <div class="ob-row-bg" style="right:0;width:${bgW}%;background:${colors.up};"></div>
        <span class="ob-cell ob-cell-price" style="color:${colors.up}">${fmt(p)}</span>
        <span class="ob-cell">${fmtSz(s)}</span>
        <span class="ob-cell">${fmtSz(bidCum)}</span>
      `;
      bidsEl.appendChild(row);
    }
  }

  /* ── imbalance ── */
  function renderImbalance(bids, asks, mid) {
    const lo = mid - bandBps, hi = mid + bandBps;
    let bidSz = 0, askSz = 0;
    for (const [p, s] of bids) { if (p >= lo) bidSz += s; }
    for (const [p, s] of asks) { if (p <= hi) askSz += s; }
    const total = bidSz + askSz || 1;
    const bidPct = bidSz / total * 100;
    const askPct = askSz / total * 100;
    $('ob-imb-bid').style.width = bidPct.toFixed(1) + '%';
    $('ob-imb-ask').style.width = askPct.toFixed(1) + '%';
    const dominant = bidPct > 55 ? '▲ BID heavy' : askPct > 55 ? '▼ ASK heavy' : '≈ balanced';
    $('ob-imb-pct').textContent = `${bidPct.toFixed(0)}% bid / ${askPct.toFixed(0)}% ask · ${dominant}`;
    $('ob-band-sizes').textContent = `bid ${fmtSz(bidSz)} / ask ${fmtSz(askSz)} BTC`;
  }

  /* ── tape ── */
  function renderTape() {
    const el = tapeScroll;
    const H = el.clientHeight;
    const rowH = 16;
    const maxRows = Math.max(10, Math.floor(H / rowH));
    const slice = trades.slice(0, maxRows);
    el.innerHTML = '';
    for (const t of slice) {
      const div = document.createElement('div');
      div.className = 'ob-trade ' + (t.side === 'b' ? 'ob-trade-buy' : 'ob-trade-sell');
      div.innerHTML = `
        <span class="ob-cell ob-cell-price">${fmt(t.price)}</span>
        <span class="ob-cell" style="text-align:right">${fmtSz(t.size)}</span>
        <span class="ob-cell ob-time" style="text-align:right">${fmtTime(t.time)}</span>
      `;
      el.appendChild(div);
    }
  }

  /* ── fetch book ── */
  async function fetchBook() {
    const res = await ctx.data.http({ url: 'https://api.kraken.com/0/public/Depth?pair=XBTUSD&count=25', cacheSeconds: 0 });
    if (res.status !== 200 || !res.data?.result) return null;
    const key = Object.keys(res.data.result)[0];
    const raw = res.data.result[key];
    const bids = raw.bids.map(([p,s]) => [parseFloat(p), parseFloat(s)]);
    const asks = raw.asks.map(([p,s]) => [parseFloat(p), parseFloat(s)]);
    bids.sort((a,b) => b[0]-a[0]);
    asks.sort((a,b) => a[0]-b[0]);
    return { bids, asks };
  }

  /* ── fetch trades ── */
  async function fetchTrades() {
    const url = lastTradeId
      ? `https://api.kraken.com/0/public/Trades?pair=XBTUSD&count=50&since=${lastTradeId}`
      : `https://api.kraken.com/0/public/Trades?pair=XBTUSD&count=50`;
    const res = await ctx.data.http({ url, cacheSeconds: 0 });
    if (res.status !== 200 || !res.data?.result) return;
    const key = Object.keys(res.data.result).find(k => k !== 'last');
    const raw = res.data.result[key] || [];
    lastTradeId = res.data.result.last;
    const newTrades = raw.map(([price, size, time, side]) => ({
      price: parseFloat(price), size: parseFloat(size), time, side
    }));
    // prepend newest first
    trades = [...newTrades.reverse(), ...trades].slice(0, 200);
  }

  /* ── header ── */
  function updateHeader(bids, asks) {
    const bestBid = bids[0]?.[0] ?? 0;
    const bestAsk = asks[0]?.[0] ?? 0;
    const mid = (bestBid + bestAsk) / 2;
    const spread = bestAsk - bestBid;
    const bp = mid > 0 ? (spread / mid * 10000).toFixed(1) : '—';
    $('ob-mid').textContent = fmt(mid, 2);
    $('ob-spread').textContent = `spread $${fmt(spread, 2)}`;
    $('ob-bp').textContent = `${bp} bp`;
    return mid;
  }

  /* ── poll loop ── */
  let bookData = null;
  let error = false;

  // initial loading state on canvas
  drawDepth([], []);

  async function tick() {
    try {
      const [book] = await Promise.all([fetchBook(), fetchTrades()]);
      if (book) {
        bookData = book;
        error = false;
      }
    } catch(e) {
      error = true;
    }

    if (error) {
      $('ob-mid').textContent = 'Error fetching data';
      return;
    }

    if (bookData) {
      const { bids, asks } = bookData;
      const mid = updateHeader(bids, asks);
      drawDepth(bids, asks);
      renderLadder(bids, asks, mid);
      renderImbalance(bids, asks, mid);
    }
    renderTape();
  }

  await tick();
  const timer = setInterval(tick, 1500);
  ctx.onCleanup(() => clearInterval(timer));

  /* resize → redraw chart */
  const ro = new ResizeObserver(() => { if (bookData) drawDepth(bookData.bids, bookData.asks); });
  ro.observe(chartWrap);
  ctx.onCleanup(() => ro.disconnect());

  ctx.onCleanup(() => { css.remove(); });
}
