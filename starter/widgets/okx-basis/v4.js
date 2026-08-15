
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── persisted state ──────────────────────────────────────────────────────
  let underlying = ctx.state.underlying || 'BTC';
  let selectedContract = ctx.state.selectedContract || null;

  // ── DOM scaffold ─────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};display:flex;flex-direction:column;height:100%;box-sizing:border-box;overflow:hidden`;

  ctx.mount.innerHTML = `
    <style>
      .btn{padding:4px 12px;border-radius:6px;border:1px solid ${colors.grid};background:transparent;color:${colors.text};cursor:pointer;font-size:13px}
      .btn.active{background:${colors.accent};color:#fff;border-color:${colors.accent}}
      .tag{display:inline-block;padding:2px 8px;border-radius:4px;font-size:12px;font-weight:600}
      .panel-title{font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:${colors.grid};margin-bottom:4px}
      .price-box{flex:1;text-align:center;padding:8px 4px}
      .price-label{font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:${colors.grid}}
      .price-val{font-size:22px;font-weight:700;margin-top:2px}
      canvas{display:block}
      #history-panel{display:none;flex-direction:column}
    </style>
    <div id="top-bar" style="display:flex;align-items:center;gap:8px;padding:8px 10px;border-bottom:1px solid ${colors.grid};flex-shrink:0">
      <span style="font-size:13px;font-weight:600">Futures Basis</span>
      <div id="asset-btns" style="display:flex;gap:4px;margin-left:4px">
        ${['BTC','ETH','SOL'].map(a=>`<button class="btn${a===underlying?' active':''}" data-a="${a}">${a}</button>`).join('')}
      </div>
      <div style="margin-left:auto;display:flex;align-items:center;gap:10px">
        <span id="funding-badge" style="font-size:12px"></span>
        <span id="timestamp" style="font-size:11px;color:${colors.grid}"></span>
      </div>
    </div>

    <div id="prices-row" style="display:flex;border-bottom:1px solid ${colors.grid};flex-shrink:0">
      <div class="price-box" style="border-right:1px solid ${colors.grid}">
        <div class="price-label">Spot</div>
        <div class="price-val" id="spot-price">–</div>
      </div>
      <div class="price-box" style="border-right:1px solid ${colors.grid}">
        <div class="price-label">Perp Mark</div>
        <div class="price-val" id="perp-price">–</div>
      </div>
      <div class="price-box">
        <div class="price-label">Perp Basis (ann.)</div>
        <div class="price-val" id="perp-basis">–</div>
      </div>
    </div>

    <div id="main-area" style="display:flex;flex:1;min-height:0">
      <div id="curve-pane" style="flex:1;min-width:0;display:flex;flex-direction:column;padding:8px 10px">
        <div class="panel-title" id="curve-title">Term Structure</div>
        <canvas id="curve-canvas" style="flex:1;min-height:0;width:100%"></canvas>
        <div id="no-futures-msg" style="display:none;font-size:12px;color:${colors.grid};margin-top:4px"></div>
      </div>
      <div id="history-panel" style="width:44%;min-width:200px;border-left:1px solid ${colors.grid};flex-direction:column;padding:8px 10px">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:4px">
          <div class="panel-title" id="history-title">History</div>
          <button class="btn" id="close-history" style="font-size:11px;padding:2px 7px">✕</button>
        </div>
        <canvas id="history-canvas" style="flex:1;min-height:0;width:100%"></canvas>
        <div id="history-msg" style="display:none;font-size:12px;color:${colors.grid};margin-top:4px"></div>
      </div>
    </div>
    <div style="font-size:10px;color:${colors.grid};padding:2px 10px;flex-shrink:0">Click a dot on the curve to show 30-day history</div>
  `;

  // ── element refs ──────────────────────────────────────────────────────────
  const spotEl = ctx.mount.querySelector('#spot-price');
  const perpEl = ctx.mount.querySelector('#perp-price');
  const perpBasisEl = ctx.mount.querySelector('#perp-basis');
  const fundingBadgeEl = ctx.mount.querySelector('#funding-badge');
  const timestampEl = ctx.mount.querySelector('#timestamp');
  const curveCanvas = ctx.mount.querySelector('#curve-canvas');
  const historyCanvas = ctx.mount.querySelector('#history-canvas');
  const historyPanel = ctx.mount.querySelector('#history-panel');
  const historyTitle = ctx.mount.querySelector('#history-title');
  const historyMsg = ctx.mount.querySelector('#history-msg');
  const noFuturesMsg = ctx.mount.querySelector('#no-futures-msg');
  const curveTitle = ctx.mount.querySelector('#curve-title');

  // ── asset switcher ────────────────────────────────────────────────────────
  ctx.mount.querySelector('#asset-btns').addEventListener('click', e => {
    const btn = e.target.closest('[data-a]');
    if (!btn) return;
    underlying = btn.dataset.a;
    selectedContract = null;
    ctx.setState({ underlying, selectedContract });
    ctx.mount.querySelectorAll('[data-a]').forEach(b => b.classList.toggle('active', b.dataset.a === underlying));
    historyPanel.style.display = 'none';
    refresh();
  });

  ctx.mount.querySelector('#close-history').addEventListener('click', () => {
    historyPanel.style.display = 'none';
    selectedContract = null;
    ctx.setState({ selectedContract });
  });

  // ── helpers ───────────────────────────────────────────────────────────────
  function fmt(n, dec=2) { return n == null ? '–' : n.toLocaleString(undefined,{minimumFractionDigits:dec,maximumFractionDigits:dec}); }
  function fmtPct(n) { if (n == null) return '–'; const s = (n>=0?'+':'')+n.toFixed(2)+'%'; return s; }
  function basisColor(v) { return v == null ? colors.text : v >= 0 ? colors.up : colors.down; }

  function dpr() { return window.devicePixelRatio || 1; }
  function resizeCanvas(c) {
    const r = c.parentElement.getBoundingClientRect();
    const w = Math.floor(r.width); const h = Math.floor(r.height);
    const d = dpr();
    if (c.width !== w*d || c.height !== h*d) { c.width=w*d; c.height=h*d; c.style.width=w+'px'; c.style.height=h+'px'; }
    return { w, h, d };
  }

  function daysToExpiry(expStr) {
    // expStr from OKX: YYMMDD e.g. 250620
    const y = 2000+parseInt(expStr.slice(0,2));
    const m = parseInt(expStr.slice(2,4))-1;
    const d = parseInt(expStr.slice(4,6));
    const exp = Date.UTC(y,m,d,8,0,0); // OKX settles at 08:00 UTC
    return Math.max(0, (exp - Date.now()) / 86400000);
  }

  function annBasis(futPrice, spotPrice, days) {
    if (!futPrice || !spotPrice || days <= 0) return null;
    return ((futPrice / spotPrice - 1) / days * 365) * 100;
  }

  // ── data ──────────────────────────────────────────────────────────────────
  let lastDots = []; // [{days, basis, instId, label}]

  async function fetchAll() {
    const uly = `${underlying}-USD`;
    const spotInst = `${underlying}-USDT`;
    const perpInst = `${underlying}-USDT-SWAP`;

    const [spotR, perpMarkR, perpTickR, futsR] = await Promise.all([
      ctx.data.http({ url: `https://www.okx.com/api/v5/market/ticker?instId=${spotInst}`, cacheSeconds: 10 }),
      ctx.data.http({ url: `https://www.okx.com/api/v5/public/mark-price?instType=SWAP&instId=${perpInst}`, cacheSeconds: 10 }),
      ctx.data.http({ url: `https://www.okx.com/api/v5/public/funding-rate?instId=${perpInst}`, cacheSeconds: 30 }),
      ctx.data.http({ url: `https://www.okx.com/api/v5/public/instruments?instType=FUTURES&uly=${uly}`, cacheSeconds: 60 }),
    ]);

    const spot = parseFloat(spotR.data?.data?.[0]?.last);
    const perpMark = parseFloat(perpMarkR.data?.data?.[0]?.markPx);
    const fundingRate = parseFloat(perpTickR.data?.data?.[0]?.fundingRate);
    const nextFunding = parseFloat(perpTickR.data?.data?.[0]?.nextFundingTime);

    const instruments = futsR.data?.data || [];
    // fetch tickers for all futures in one call
    let futTickers = [];
    if (instruments.length > 0) {
      const tickR = await ctx.data.http({ url: `https://www.okx.com/api/v5/market/tickers?instType=FUTURES&uly=${uly}`, cacheSeconds: 10 });
      futTickers = tickR.data?.data || [];
    }

    return { spot, perpMark, fundingRate, nextFunding, instruments, futTickers };
  }

  // ── curve drawing ─────────────────────────────────────────────────────────
  function drawCurve(dots, spot) {
    const { w, h, d } = resizeCanvas(curveCanvas);
    const ctx2 = curveCanvas.getContext('2d');
    ctx2.clearRect(0, 0, w*d, h*d);
    ctx2.scale(d, d);

    const PAD = { l:44, r:16, t:16, b:32 };
    const cw = w - PAD.l - PAD.r;
    const ch = h - PAD.t - PAD.b;

    if (!dots.length || !spot) {
      ctx2.fillStyle = colors.grid;
      ctx2.font = '13px system-ui';
      ctx2.textAlign = 'center';
      ctx2.fillText('No data', w/2, h/2);
      ctx2.setTransform(1,0,0,1,0,0);
      return;
    }

    const allBasis = dots.map(d=>d.basis).filter(v=>v!=null);
    const allDays = dots.map(d=>d.days);
    let minB = Math.min(...allBasis, 0);
    let maxB = Math.max(...allBasis, 0);
    const pad = Math.max(0.5, (maxB-minB)*0.15) || 0.5;
    minB -= pad; maxB += pad;
    const maxD = Math.max(...allDays, 1);

    function xOf(days) { return PAD.l + (days/maxD)*cw; }
    function yOf(basis) { return PAD.t + (1-(basis-minB)/(maxB-minB))*ch; }

    // zero line
    const y0 = yOf(0);
    ctx2.strokeStyle = colors.grid;
    ctx2.lineWidth = 1;
    ctx2.setLineDash([3,3]);
    ctx2.beginPath(); ctx2.moveTo(PAD.l, y0); ctx2.lineTo(PAD.l+cw, y0); ctx2.stroke();
    ctx2.setLineDash([]);

    // axes
    ctx2.strokeStyle = colors.grid;
    ctx2.lineWidth = 1;
    ctx2.beginPath(); ctx2.moveTo(PAD.l,PAD.t); ctx2.lineTo(PAD.l,PAD.t+ch); ctx2.lineTo(PAD.l+cw,PAD.t+ch); ctx2.stroke();

    // y labels
    ctx2.fillStyle = colors.grid; ctx2.font = '10px system-ui'; ctx2.textAlign = 'right';
    const yTicks = 5;
    for (let i=0;i<=yTicks;i++) {
      const v = minB + (maxB-minB)*i/yTicks;
      const y = yOf(v);
      ctx2.fillText((v>=0?'+':'')+v.toFixed(1)+'%', PAD.l-4, y+3);
    }

    // connect dots with line (sorted by days)
    const sorted = [...dots].sort((a,b)=>a.days-b.days);
    ctx2.strokeStyle = colors.accent;
    ctx2.lineWidth = 1.5;
    ctx2.beginPath();
    sorted.forEach((dot,i) => {
      const x=xOf(dot.days), y=yOf(dot.basis);
      i===0?ctx2.moveTo(x,y):ctx2.lineTo(x,y);
    });
    ctx2.stroke();

    // dots
    lastDots = [];
    sorted.forEach(dot => {
      const x = xOf(dot.days), y = yOf(dot.basis);
      const isSelected = dot.instId === selectedContract;
      const isPerp = dot.instId === 'PERP';
      ctx2.beginPath();
      ctx2.arc(x, y, isSelected?7:5, 0, Math.PI*2);
      ctx2.fillStyle = isPerp ? colors.accent : (dot.basis >= 0 ? colors.up : colors.down);
      ctx2.fill();
      if (isSelected) { ctx2.strokeStyle = colors.text; ctx2.lineWidth=1.5; ctx2.stroke(); }
      lastDots.push({ x, y, dot });

      // x label
      ctx2.fillStyle = colors.grid; ctx2.font='9px system-ui'; ctx2.textAlign='center';
      const lbl = isPerp ? 'Perp' : (dot.days <= 3 ? dot.label : Math.round(dot.days)+'d');
      ctx2.fillText(lbl, x, PAD.t+ch+14);
    });

    ctx2.setTransform(1,0,0,1,0,0);
  }

  // ── history drawing ───────────────────────────────────────────────────────
  async function fetchHistory(instId) {
    const isPerp = instId === 'PERP';
    const uly = `${underlying}-USD`;
    const spotInst = `${underlying}-USDT`;
    const perpInst = `${underlying}-USDT-SWAP`;
    const nowMs = Date.now();
    const after = nowMs;
    const before = nowMs - 30*24*3600*1000;

    // spot daily candles (index candles for reference)
    const spotR = await ctx.data.http({
      url: `https://www.okx.com/api/v5/market/history-index-candles?instId=${spotInst}&bar=1D&limit=30`,
      cacheSeconds: 300
    });
    const spotCandles = (spotR.data?.data || []).reverse(); // oldest first

    let futCandles = [];
    if (isPerp) {
      const fr = await ctx.data.http({
        url: `https://www.okx.com/api/v5/market/history-candles?instId=${perpInst}&bar=1D&limit=30`,
        cacheSeconds: 300
      });
      futCandles = (fr.data?.data || []).reverse();
    } else {
      const fr = await ctx.data.http({
        url: `https://www.okx.com/api/v5/market/history-candles?instId=${instId}&bar=1D&limit=30`,
        cacheSeconds: 300
      });
      futCandles = (fr.data?.data || []).reverse();
    }

    // align by date
    const rows = [];
    const spotMap = new Map(spotCandles.map(c=>[c[0].slice(0,10), parseFloat(c[4])]));
    for (const fc of futCandles) {
      const date = fc[0].slice(0,10);
      const futClose = parseFloat(fc[4]);
      const spotClose = spotMap.get(date);
      if (!spotClose || !futClose) continue;
      // for perp, candle close is mark price; use as proxy
      const basis = isPerp ? null : annBasis(futClose, spotClose, 1); // rough 1-day proxy not ideal
      rows.push({ date, futClose, spotClose, basis });
    }

    // for perp: no days-to-expiry, use funding-rate history instead (mark vs spot)
    // just show mark/spot ratio annualised
    for (const row of rows) {
      if (isPerp) {
        // annualise mark-vs-spot on that day: (markClose/spotClose - 1) * 365 * 100
        row.basis = ((row.futClose / row.spotClose) - 1) * 365 * 100;
      }
    }
    return rows;
  }

  function drawHistory(rows, instId) {
    const { w, h, d } = resizeCanvas(historyCanvas);
    const ctx2 = historyCanvas.getContext('2d');
    ctx2.clearRect(0,0,w*d,h*d);
    ctx2.scale(d,d);

    const PAD = { l:44, r:44, t:16, b:32 };
    const cw = w - PAD.l - PAD.r;
    const ch = h - PAD.t - PAD.b;

    if (!rows.length) {
      ctx2.fillStyle = colors.grid;
      ctx2.font='13px system-ui'; ctx2.textAlign='center';
      ctx2.fillText('No history data', w/2, h/2);
      ctx2.setTransform(1,0,0,1,0,0);
      return;
    }

    const prices = rows.map(r=>r.futClose);
    const bases = rows.map(r=>r.basis).filter(v=>v!=null);
    const minP=Math.min(...prices), maxP=Math.max(...prices);
    const minB=Math.min(...bases,0)-0.5, maxB=Math.max(...bases,0)+0.5;
    const n = rows.length;

    function xOf(i) { return PAD.l + (i/(n-1))*cw; }
    function yOfP(p) { return PAD.t + (1-(p-minP)/(maxP-minP||1))*ch; }
    function yOfB(b) { return PAD.t + (1-(b-minB)/(maxB-minB||1))*ch; }

    // zero basis line
    ctx2.strokeStyle = colors.grid; ctx2.lineWidth=1; ctx2.setLineDash([3,3]);
    const y0 = yOfB(0);
    ctx2.beginPath(); ctx2.moveTo(PAD.l,y0); ctx2.lineTo(PAD.l+cw,y0); ctx2.stroke();
    ctx2.setLineDash([]);

    // price line (right axis, secondary)
    ctx2.strokeStyle = dark ? '#888' : '#bbb'; ctx2.lineWidth=1.2;
    ctx2.beginPath();
    rows.forEach((r,i)=>{ const x=xOf(i),y=yOfP(r.futClose); i===0?ctx2.moveTo(x,y):ctx2.lineTo(x,y); });
    ctx2.stroke();

    // basis line
    ctx2.strokeStyle = colors.accent; ctx2.lineWidth=2;
    ctx2.beginPath();
    rows.forEach((r,i)=>{ if(r.basis==null)return; const x=xOf(i),y=yOfB(r.basis); i===0?ctx2.moveTo(x,y):ctx2.lineTo(x,y); });
    ctx2.stroke();

    // area under basis
    ctx2.globalAlpha=0.12;
    ctx2.fillStyle=colors.accent;
    ctx2.beginPath();
    rows.forEach((r,i)=>{ if(r.basis==null)return; const x=xOf(i),y=yOfB(r.basis); i===0?ctx2.moveTo(x,y):ctx2.lineTo(x,y); });
    const lastIdx = rows.length-1;
    ctx2.lineTo(xOf(lastIdx),PAD.t+ch);
    ctx2.lineTo(xOf(0),PAD.t+ch);
    ctx2.closePath(); ctx2.fill();
    ctx2.globalAlpha=1;

    // left axis (basis)
    ctx2.fillStyle=colors.grid; ctx2.font='10px system-ui'; ctx2.textAlign='right';
    for(let i=0;i<=4;i++){
      const v=minB+(maxB-minB)*i/4;
      ctx2.fillText((v>=0?'+':'')+v.toFixed(1)+'%', PAD.l-4, yOfB(v)+3);
    }
    // right axis (price)
    ctx2.textAlign='left';
    for(let i=0;i<=4;i++){
      const v=minP+(maxP-minP)*i/4;
      ctx2.fillText('$'+Math.round(v).toLocaleString(), PAD.l+cw+4, yOfP(v)+3);
    }

    // x labels: first, middle, last
    ctx2.fillStyle=colors.grid; ctx2.font='9px system-ui'; ctx2.textAlign='center';
    [0, Math.floor(n/2), n-1].forEach(i=>{
      if(rows[i]) ctx2.fillText(rows[i].date.slice(5), xOf(i), PAD.t+ch+14);
    });

    ctx2.setTransform(1,0,0,1,0,0);
  }

  // ── click on curve ────────────────────────────────────────────────────────
  curveCanvas.addEventListener('click', async e => {
    const rect = curveCanvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    let best = null, bestDist = Infinity;
    for (const { x, y, dot } of lastDots) {
      const dist = Math.hypot(x-mx, y-my);
      if (dist < bestDist) { bestDist=dist; best=dot; }
    }
    if (!best || bestDist > 20) return;
    selectedContract = best.instId;
    ctx.setState({ selectedContract });

    historyPanel.style.display = 'flex';
    historyTitle.textContent = `History – ${best.label || best.instId}`;
    historyMsg.style.display='none';

    const rows = await fetchHistory(best.instId);
    if (!rows.length) {
      historyMsg.style.display='block';
      historyMsg.textContent='No daily history available for this contract.';
      return;
    }
    // redraw curve with selection
    drawCurve(lastDots.map(d=>d.dot), null); // will re-run on next refresh
    drawHistory(rows, best.instId);
  });

  // ── main refresh ──────────────────────────────────────────────────────────
  async function refresh() {
    try {
      const { spot, perpMark, fundingRate, instruments, futTickers } = await fetchAll();

      // spot price
      spotEl.textContent = spot ? '$'+fmt(spot) : '–';

      // perp mark
      perpEl.textContent = perpMark ? '$'+fmt(perpMark) : '–';

      // perp basis (mark vs spot, annualised — approximate using 1 day)
      const perpBasis = (spot && perpMark) ? ((perpMark/spot-1)*365*100) : null;
      perpBasisEl.textContent = fmtPct(perpBasis);
      perpBasisEl.style.color = basisColor(perpBasis);

      // funding rate badge
      if (!isNaN(fundingRate)) {
        const fr8h = (fundingRate*100);
        const frAnn = (fundingRate*3*365*100);
        fundingBadgeEl.innerHTML = `<span class="tag" style="background:${basisColor(fr8h)};color:#fff">
          FR ${(fr8h>=0?'+':'')+fr8h.toFixed(4)}% 8h &nbsp;(${(frAnn>=0?'+':'')+frAnn.toFixed(1)}% ann.)
        </span>`;
      }

      // build dots: perp at day 0
      const dots = [];
      if (spot && perpMark) {
        dots.push({ days:0, basis: perpBasis, instId:'PERP', label:`${underlying} Perp` });
      }

      // futures
      const tickerMap = new Map((futTickers||[]).map(t=>[t.instId, t]));
      const uly = `${underlying}-USD`;
      const active = instruments.filter(i=>i.state==='live'||i.state==='Live'||!i.state);

      if (!active.length) {
        noFuturesMsg.style.display='block';
        noFuturesMsg.textContent=`No dated ${underlying} futures listed on OKX.`;
        curveTitle.textContent=`Term Structure – ${underlying} (perp only)`;
      } else {
        noFuturesMsg.style.display='none';
        curveTitle.textContent=`Term Structure – ${underlying}`;
        for (const inst of active) {
          const ticker = tickerMap.get(inst.instId);
          if (!ticker) continue;
          const last = parseFloat(ticker.last||ticker.markPx);
          if (!last || !spot) continue;
          // expiry from instId e.g. BTC-USD-250620
          const parts = inst.instId.split('-');
          const expStr = parts[parts.length-1];
          const days = daysToExpiry(expStr);
          if (days < 0) continue;
          const basis = annBasis(last, spot, days);
          dots.push({ days, basis, instId:inst.instId, label:inst.instId.split('-').slice(-1)[0] });
        }
      }

      drawCurve(dots, spot);

      // if a contract is selected and panel is open, refresh history
      if (selectedContract && historyPanel.style.display !== 'none') {
        const selDot = dots.find(d=>d.instId===selectedContract) || { instId:selectedContract, label:selectedContract };
        const rows = await fetchHistory(selectedContract);
        drawHistory(rows, selectedContract);
      }

      // timestamp
      const now = new Date();
      timestampEl.textContent = `Updated ${now.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'})}`;

    } catch(err) {
      timestampEl.textContent = `Error: ${err.message}`;
    }
  }

  // initial load
  spotEl.textContent='Loading…';
  await refresh();

  // if a selectedContract was persisted, re-open history panel
  if (selectedContract) {
    historyPanel.style.display='flex';
    const rows = await fetchHistory(selectedContract);
    if (rows.length) {
      historyTitle.textContent=`History – ${selectedContract.split('-').slice(-1)[0]}`;
      drawHistory(rows, selectedContract);
    } else {
      historyPanel.style.display='none';
      selectedContract=null;
      ctx.setState({ selectedContract });
    }
  }

  // refresh every 60 seconds
  const timer = setInterval(refresh, 60_000);
  ctx.onCleanup(() => clearInterval(timer));

  // resize observer
  const ro = new ResizeObserver(() => {
    drawCurve(lastDots.map(d=>d.dot), null);
    if (historyPanel.style.display !== 'none' && selectedContract) {
      // lazy: just invalidate — next refresh will redraw
    }
  });
  ro.observe(ctx.mount);
  ctx.onCleanup(() => ro.disconnect());
}
