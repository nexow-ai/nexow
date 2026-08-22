
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── persisted state ──────────────────────────────────────────────────────
  let underlying = ctx.state.underlying || 'BTC';
  let selectedContract = ctx.state.selectedContract || null;
  let view = ctx.state.view || 'curve'; // 'curve' | 'history'

  // ── root layout ──────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};display:flex;flex-direction:column;height:100%;overflow:hidden;box-sizing:border-box`;

  ctx.mount.innerHTML = `
    <style>
      .okx-btn{cursor:pointer;border:1px solid ${colors.grid};border-radius:4px;padding:2px 8px;font-size:11px;background:transparent;color:${colors.text}}
      .okx-btn.active{background:${colors.accent};color:#fff;border-color:${colors.accent}}
      .okx-btn:hover:not(.active){background:${colors.grid}}
      .stat-label{font-size:10px;color:${colors.text};opacity:.55;text-transform:uppercase;letter-spacing:.04em}
      .stat-val{font-size:15px;font-weight:600;margin-top:1px}
      #okx-tooltip{position:absolute;pointer-events:none;background:${dark?'rgba(30,30,40,.95)':'rgba(255,255,255,.97)'};border:1px solid ${colors.grid};border-radius:5px;padding:5px 9px;font-size:11px;line-height:1.5;display:none;z-index:10}
    </style>
    <div id="okx-header" style="display:flex;align-items:center;gap:6px;padding:6px 8px 4px;flex-shrink:0;flex-wrap:wrap">
      <span style="font-size:12px;font-weight:700;letter-spacing:.04em;opacity:.7">OKX BASIS</span>
      <div id="okx-ul-btns" style="display:flex;gap:4px"></div>
      <div id="okx-nav" style="display:flex;align-items:center;gap:6px;margin-left:4px"></div>
      <span style="flex:1"></span>
      <span id="okx-ts" style="font-size:10px;opacity:.4"></span>
    </div>
    <div id="okx-stats" style="display:flex;gap:12px;padding:0 10px 4px;flex-shrink:0;flex-wrap:wrap"></div>
    <div style="position:relative;flex:1;min-height:0">
      <canvas id="okx-canvas" style="width:100%;height:100%;display:block"></canvas>
      <div id="okx-tooltip"></div>
    </div>
    <div id="okx-empty" style="display:none;padding:6px 10px;font-size:11px;opacity:.55"></div>
  `;

  const ulBtns  = ctx.mount.querySelector('#okx-ul-btns');
  const navDiv  = ctx.mount.querySelector('#okx-nav');
  const statsEl = ctx.mount.querySelector('#okx-stats');
  const canvas  = ctx.mount.querySelector('#okx-canvas');
  const tooltip = ctx.mount.querySelector('#okx-tooltip');
  const tsEl    = ctx.mount.querySelector('#okx-ts');
  const emptyEl = ctx.mount.querySelector('#okx-empty');
  const gc      = canvas.getContext('2d');

  // ── underlying selector ──────────────────────────────────────────────────
  const UNDERLYINGS = ['BTC','ETH','SOL'];
  function renderUlBtns() {
    ulBtns.innerHTML = '';
    UNDERLYINGS.forEach(u => {
      const b = document.createElement('button');
      b.className = 'okx-btn' + (u===underlying?' active':'');
      b.textContent = u;
      b.onclick = () => { underlying=u; selectedContract=null; view='curve'; ctx.setState({underlying,selectedContract,view}); refresh(); };
      ulBtns.appendChild(b);
    });
  }
  renderUlBtns();

  function renderNav() {
    navDiv.innerHTML = '';
    if (view==='history' && selectedContract) {
      const b = document.createElement('button');
      b.className = 'okx-btn';
      b.textContent = '← Curve';
      b.onclick = () => { view='curve'; ctx.setState({view}); refresh(); };
      navDiv.appendChild(b);
      const lbl = document.createElement('span');
      lbl.style.cssText = 'font-size:11px;font-weight:600;opacity:.8';
      // Short label: strip uly prefix for readability
      lbl.textContent = selectedContract;
      navDiv.appendChild(lbl);
    }
  }

  // ── data cache ───────────────────────────────────────────────────────────
  let cacheSpot = null, cachePerp = null, cacheFunding = null, cacheContracts = [];
  let histData = null; // { candles, basis }

  // ── fetch helpers ────────────────────────────────────────────────────────
  async function okxGet(url) {
    const r = await ctx.data.http({ url, cacheSeconds: 0 });
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    const d = r.data;
    if (!d || d.code !== '0') throw new Error(d?.msg || 'OKX error');
    return d.data;
  }

  function formatInstId(u) {
    // Dated futures use BTC-USD, perp uses BTC-USDT-SWAP (for mark price) but funding is also BTC-USDT-SWAP
    return { spot:`${u}-USDT`, perpSwap:`${u}-USDT-SWAP`, perpMark:`${u}-USD-SWAP`, uly:`${u}-USD` };
  }

  function parseExpiry(instId) {
    // e.g. BTC-USD-250627
    const m = instId.match(/(\d{6})$/);
    if (!m) return null;
    const s = m[1];
    const y = 2000 + parseInt(s.slice(0,2));
    const mo = parseInt(s.slice(2,4))-1;
    const d  = parseInt(s.slice(4,6));
    return new Date(Date.UTC(y,mo,d,8,0,0)); // OKX futures expire at 08:00 UTC
  }

  function daysTo(dt) {
    return (dt - Date.now()) / 86400000;
  }

  function annualised(price, spot, days) {
    if (!spot || !price || days <= 0) return null;
    return ((price / spot - 1) / days) * 365 * 100;
  }

  // short human label: strip the underlying prefix, e.g. BTC-USD-250627 -> 250627
  function shortLabel(instId) {
    const parts = instId.split('-');
    return parts[parts.length-1]; // e.g. 250627
  }

  // ── stat bar ─────────────────────────────────────────────────────────────
  function renderStats(spot, perpMark, funding, perpBasis) {
    const UP = colors.up || '#26a69a';
    const DN = colors.down || '#ef5350';
    function fmtNum(n, dec=2) { return n==null?'—':n.toLocaleString(undefined,{minimumFractionDigits:dec,maximumFractionDigits:dec}); }
    function basisColor(b) { return b==null?colors.text:b>=0?UP:DN; }

    const items = [
      { label:`${underlying} Spot`, val:`$${fmtNum(spot,spot>100?0:2)}` },
      { label:`${underlying} Perp Mark`, val:`$${fmtNum(perpMark,perpMark>100?0:2)}` },
      { label:'Perp Basis (ann.)', val:`${perpBasis==null?'—':(perpBasis>=0?'+':'')+fmtNum(perpBasis,2)+'%'}`, color:basisColor(perpBasis) },
      { label:'Funding Rate', val:funding==null?'—':(parseFloat(funding)>=0?'+':'')+parseFloat(funding||0).toFixed(4)+'%', color:basisColor(funding?parseFloat(funding):null) },
    ];
    statsEl.innerHTML = items.map(i=>`
      <div>
        <div class="stat-label">${i.label}</div>
        <div class="stat-val" style="${i.color?`color:${i.color}`:''}"> ${i.val}</div>
      </div>`).join('');
  }

  // ── CURVE DRAW ───────────────────────────────────────────────────────────
  function drawCurve(points) {
    // points: [{instId, days, basis, price, isPerp}] sorted by days
    const UP   = colors.up   || '#26a69a';
    const DN   = colors.down || '#ef5350';
    const GRID = colors.grid;
    const TEXT = colors.text;

    const W = canvas.width, H = canvas.height;
    gc.clearRect(0,0,W,H);
    if (!points.length) return;

    // Margins — extra top for labels, extra bottom
    const ml=48, mr=18, mt=32, mb=36;
    const pw = W-ml-mr, ph = H-mt-mb;
    if (pw<10||ph<10) return;

    const xs  = points.map(p=>p.days);
    const ys  = points.map(p=>p.basis);
    const minX = 0, maxX = Math.max(...xs, 1);
    const pad  = Math.max(Math.abs(Math.min(...ys)), Math.abs(Math.max(...ys))) * 0.25 || 1;
    const minY = Math.min(...ys) - pad;
    const maxY = Math.max(...ys) + pad;

    function cx(x) { return ml + (x-minX)/(maxX-minX||1)*pw; }
    function cy(y) { return mt + (maxY-y)/(maxY-minY||1)*ph; }

    // zero line
    const zy = cy(0);
    gc.beginPath(); gc.moveTo(ml,zy); gc.lineTo(ml+pw,zy);
    gc.strokeStyle = GRID; gc.lineWidth=1; gc.setLineDash([3,3]); gc.stroke(); gc.setLineDash([]);

    // axes
    gc.strokeStyle = GRID; gc.lineWidth=1;
    gc.beginPath(); gc.moveTo(ml,mt); gc.lineTo(ml,mt+ph); gc.lineTo(ml+pw,mt+ph); gc.stroke();

    // Y-axis ticks
    gc.fillStyle = TEXT; gc.font = `${Math.max(9,Math.min(11,H/28))}px system-ui`; gc.textAlign='right';
    const nTicks=4;
    for(let i=0;i<=nTicks;i++){
      const v = minY + (maxY-minY)*i/nTicks;
      const yy = cy(v);
      gc.globalAlpha=0.4; gc.beginPath(); gc.moveTo(ml,yy); gc.lineTo(ml+pw,yy); gc.stroke(); gc.globalAlpha=1;
      gc.fillText((v>=0?'+':'')+v.toFixed(1)+'%', ml-4, yy+3.5);
    }

    // X-axis ticks
    gc.textAlign='center';
    const xTickVals = [...new Set([0, ...xs])].filter(x=>x>=0&&x<=maxX).sort((a,b)=>a-b);
    xTickVals.forEach(x=>{
      const xx = cx(x);
      gc.globalAlpha=0.3; gc.beginPath(); gc.moveTo(xx,mt); gc.lineTo(xx,mt+ph); gc.stroke(); gc.globalAlpha=1;
      gc.fillStyle=TEXT; gc.fillText(x<=0?'Perp':Math.round(x)+'d', xx, mt+ph+13);
    });

    // shaded fill under curve: split into contango (above 0) and backwardation (below 0)
    if (points.length>=2) {
      gc.beginPath();
      points.forEach((p,i)=>{ const xx=cx(p.days),yy=cy(p.basis); i===0?gc.moveTo(xx,yy):gc.lineTo(xx,yy); });
      gc.lineTo(cx(points[points.length-1].days), zy);
      gc.lineTo(cx(points[0].days), zy);
      gc.closePath();
      // use a gradient from UP to DN based on whether net is positive
      const netBasis = points.reduce((s,p)=>s+p.basis,0)/points.length;
      gc.fillStyle = netBasis>=0
        ? (dark?'rgba(38,166,154,.13)':'rgba(38,166,154,.10)')
        : (dark?'rgba(239,83,80,.13)':'rgba(239,83,80,.10)');
      gc.fill();
    }

    // curve line
    if (points.length>=2) {
      gc.beginPath();
      points.forEach((p,i)=>{ const xx=cx(p.days),yy=cy(p.basis); i===0?gc.moveTo(xx,yy):gc.lineTo(xx,yy); });
      gc.strokeStyle = dark?'rgba(255,255,255,.2)':'rgba(0,0,0,.15)';
      gc.lineWidth=1.5; gc.stroke();
    }

    // Collision-aware label placement
    // For each point compute natural label position, then nudge vertically to avoid overlaps
    const DOT_R = 5.5;
    const FONT_SIZE = Math.max(8.5, Math.min(10.5, W/60));
    gc.font = `600 ${FONT_SIZE}px system-ui`;
    const LPAD = 3;

    // Build label slots
    const labels = points.map(p => {
      const x = cx(p.days), y = cy(p.basis);
      const lbl = p.isPerp ? 'PERP' : shortLabel(p.instId);
      const w = gc.measureText(lbl).width;
      // default: place label above the dot, centred
      return { p, x, y, lbl, w, ly: y - DOT_R - LPAD - FONT_SIZE, placed:false };
    });

    // Sort by x so we can do left-to-right collision resolution
    labels.sort((a,b)=>a.x-b.x);

    // Nudge labels: if two labels on adjacent points would overlap horizontally,
    // alternate above / below. Simple greedy pass.
    // First assign preferred: above
    const VGAP = 2; // min vertical gap between adjacent label bboxes
    const placed = []; // { lx, ly, lx2, ly2 } bounding boxes
    for (const lbl of labels) {
      const lx = lbl.x - lbl.w/2 - 2;
      const lx2 = lbl.x + lbl.w/2 + 2;
      // Try above first, then below
      const candidates = [
        lbl.y - DOT_R - LPAD - FONT_SIZE,    // above dot
        lbl.y + DOT_R + LPAD,                 // below dot
        lbl.y - DOT_R - LPAD - FONT_SIZE*2.2, // further above
        lbl.y + DOT_R + LPAD + FONT_SIZE*1.2, // further below
      ];
      let chosen = candidates[0];
      for (const cand of candidates) {
        const ly = cand, ly2 = cand + FONT_SIZE + 2;
        const overlap = placed.some(b =>
          lx2 > b.lx - 2 && lx < b.lx2 + 2 &&
          ly2 > b.ly - VGAP && ly < b.ly2 + VGAP
        );
        if (!overlap) { chosen = cand; break; }
      }
      lbl.ly = chosen;
      placed.push({ lx, ly: chosen, lx2, ly2: chosen+FONT_SIZE+2 });
    }

    // Draw dots + labels
    for (const { p, x, y, lbl, ly } of labels) {
      const col = p.basis >= 0 ? UP : DN;

      // dot
      gc.beginPath(); gc.arc(x, y, DOT_R, 0, Math.PI*2);
      gc.fillStyle = col;
      gc.fill();
      if (p.isPerp) {
        gc.strokeStyle = dark?'rgba(255,255,255,.5)':'rgba(0,0,0,.4)';
        gc.lineWidth = 1.5; gc.stroke();
      }

      // connector line from dot to label
      const labelMidY = ly + FONT_SIZE/2;
      gc.beginPath(); gc.moveTo(x, y+(labelMidY>y?DOT_R:-DOT_R));
      gc.lineTo(x, labelMidY);
      gc.strokeStyle = col; gc.lineWidth=0.8; gc.globalAlpha=0.5; gc.stroke(); gc.globalAlpha=1;

      // label background pill
      const lw = gc.measureText(lbl).width;
      const px2 = x-lw/2-3, py2 = ly-1, pw2 = lw+6, ph2 = FONT_SIZE+3;
      gc.fillStyle = dark?'rgba(20,20,30,.8)':'rgba(245,245,250,.88)';
      roundRect(gc, px2, py2, pw2, ph2, 3);
      gc.fill();
      // pill border coloured by side
      gc.strokeStyle = col; gc.lineWidth=0.8; gc.globalAlpha=0.6;
      roundRect(gc, px2, py2, pw2, ph2, 3);
      gc.stroke(); gc.globalAlpha=1;

      // label text
      gc.fillStyle = col;
      gc.textAlign = 'center';
      gc.fillText(lbl, x, ly + FONT_SIZE);
    }

    // axis labels
    gc.fillStyle = TEXT; gc.globalAlpha=0.45; gc.font=`9px system-ui`;
    gc.textAlign='left'; gc.fillText('Ann. Basis %', 2, mt-4);
    gc.textAlign='center'; gc.fillText('Days to Expiry', ml+pw/2, H-2);
    gc.globalAlpha=1;

    // clickable dots stored for hit-testing
    canvas._dots = points.map(p=>({ ...p, cx:cx(p.days), cy:cy(p.basis) }));
  }

  function roundRect(ctx2, x, y, w, h, r) {
    ctx2.beginPath();
    ctx2.moveTo(x+r,y); ctx2.lineTo(x+w-r,y);
    ctx2.arcTo(x+w,y,x+w,y+r,r); ctx2.lineTo(x+w,y+h-r);
    ctx2.arcTo(x+w,y+h,x+w-r,y+h,r); ctx2.lineTo(x+r,y+h);
    ctx2.arcTo(x,y+h,x,y+h-r,r); ctx2.lineTo(x,y+r);
    ctx2.arcTo(x,y,x+r,y,r); ctx2.closePath();
  }

  // ── HISTORY DRAW ─────────────────────────────────────────────────────────
  function drawHistory(candles, basisArr, contractLabel) {
    const UP   = colors.up   || '#26a69a';
    const DN   = colors.down || '#ef5350';
    const GRID = colors.grid;
    const TEXT = colors.text;

    const W = canvas.width, H = canvas.height;
    gc.clearRect(0,0,W,H);
    if (!candles||!candles.length) {
      gc.fillStyle=TEXT; gc.font='12px system-ui'; gc.textAlign='center';
      gc.fillText('No history data', W/2, H/2); return;
    }

    const ml=48, mr=56, mt=18, mb=32;
    const pw=W-ml-mr, ph=H-mt-mb;

    const prices  = candles.map(c=>c.close);
    const times   = candles.map(c=>c.time);
    const minP=Math.min(...prices), maxP=Math.max(...prices);
    const minT=Math.min(...times),  maxT=Math.max(...times);
    const bVals = basisArr.filter(b=>b!=null);
    const pad = (Math.max(...bVals.map(Math.abs))||1)*0.25;
    const minB=Math.min(...bVals)-pad, maxB=Math.max(...bVals)+pad;

    function cx(t){ return ml+(t-minT)/(maxT-minT||1)*pw; }
    function cyP(p){ return mt+(maxP-p)/(maxP-minP||1)*ph; }
    function cyB(b){ return mt+(maxB-b)/(maxB-minB||1)*ph; }

    // zero line for basis
    const zy=cyB(0);
    if (zy>=mt&&zy<=mt+ph){
      gc.beginPath(); gc.moveTo(ml,zy); gc.lineTo(ml+pw,zy);
      gc.strokeStyle=GRID; gc.lineWidth=1; gc.setLineDash([3,3]); gc.stroke(); gc.setLineDash([]);
    }

    // axes
    gc.strokeStyle=GRID; gc.lineWidth=1;
    gc.beginPath(); gc.moveTo(ml,mt); gc.lineTo(ml,mt+ph); gc.lineTo(ml+pw,mt+ph); gc.stroke();
    gc.beginPath(); gc.moveTo(ml+pw,mt); gc.lineTo(ml+pw,mt+ph); gc.stroke();

    // Y ticks — basis (left)
    gc.font=`${Math.max(8,Math.min(10,H/30))}px system-ui`; gc.fillStyle=TEXT; gc.textAlign='right';
    for(let i=0;i<=4;i++){
      const v=minB+(maxB-minB)*i/4; const yy=cyB(v);
      gc.globalAlpha=0.25; gc.beginPath(); gc.moveTo(ml,yy); gc.lineTo(ml+pw,yy); gc.stroke(); gc.globalAlpha=1;
      gc.fillText((v>=0?'+':'')+v.toFixed(1)+'%', ml-4, yy+3.5);
    }
    // Y ticks — price (right)
    gc.textAlign='left';
    for(let i=0;i<=4;i++){
      const v=minP+(maxP-minP)*i/4; const yy=cyP(v);
      const fmt = v>=1000?v.toFixed(0):v.toFixed(2);
      gc.fillText(fmt, ml+pw+4, yy+3.5);
    }

    // X ticks — dates
    gc.textAlign='center';
    const nxt=5;
    for(let i=0;i<=nxt;i++){
      const t=minT+(maxT-minT)*i/nxt; const xx=cx(t);
      const d=new Date(t*1000);
      const lbl=`${d.getMonth()+1}/${d.getDate()}`;
      gc.globalAlpha=0.2; gc.beginPath(); gc.moveTo(xx,mt); gc.lineTo(xx,mt+ph); gc.stroke(); gc.globalAlpha=1;
      gc.fillStyle=TEXT; gc.fillText(lbl, xx, mt+ph+13);
    }

    // price line
    gc.beginPath();
    candles.forEach((c,i)=>{ const xx=cx(c.time),yy=cyP(c.close); i===0?gc.moveTo(xx,yy):gc.lineTo(xx,yy); });
    gc.strokeStyle=dark?'rgba(255,255,255,.25)':'rgba(100,100,120,.3)';
    gc.lineWidth=1.5; gc.stroke();

    // basis dots
    const R=3.5;
    basisArr.forEach((b,i)=>{
      if(b==null) return;
      const xx=cx(candles[i].time), yy=cyB(b);
      gc.beginPath(); gc.arc(xx,yy,R,0,Math.PI*2);
      gc.fillStyle=b>=0?(UP):(DN); gc.fill();
    });

    // legend
    gc.font=`9px system-ui`; gc.textAlign='left';
    gc.fillStyle=dark?'rgba(255,255,255,.3)':'rgba(0,0,0,.3)';
    gc.fillText('Basis % (ann.)', ml+4, mt+11);
    gc.textAlign='right';
    gc.fillText('Price', ml+pw-2, mt+11);
  }

  // ── CANVAS SIZING ────────────────────────────────────────────────────────
  function sizeCanvas() {
    const rect = canvas.parentElement.getBoundingClientRect();
    canvas.width  = rect.width  * devicePixelRatio;
    canvas.height = rect.height * devicePixelRatio;
    canvas.style.width  = rect.width  + 'px';
    canvas.style.height = rect.height + 'px';
    gc.scale(devicePixelRatio, devicePixelRatio);
  }

  // ── TOOLTIP ──────────────────────────────────────────────────────────────
  canvas.addEventListener('mousemove', e => {
    if (view !== 'curve' || !canvas._dots) return;
    const rect = canvas.getBoundingClientRect();
    const mx = (e.clientX - rect.left), my = (e.clientY - rect.top);
    const hit = canvas._dots.find(d => Math.hypot(d.cx-mx, d.cy-my) < 12);
    if (hit) {
      tooltip.style.display = 'block';
      const sign = hit.basis>=0?'+':'';
      tooltip.innerHTML = `<strong>${hit.instId}</strong><br>
        ${hit.isPerp?'Mark':'Last'}: $${hit.price?.toLocaleString(undefined,{maximumFractionDigits:2})}<br>
        Basis: ${sign}${hit.basis.toFixed(2)}% ann.<br>
        ${hit.isPerp?'Perp (0d)':`${hit.days.toFixed(1)}d to expiry`}`;
      let lx = mx+14, ly = my-10;
      const cw = canvas.getBoundingClientRect().width;
      if (lx+140>cw) lx = mx-150;
      tooltip.style.left = lx+'px'; tooltip.style.top = ly+'px';
    } else { tooltip.style.display='none'; }
  });
  canvas.addEventListener('mouseleave', () => { tooltip.style.display='none'; });

  canvas.addEventListener('click', e => {
    if (view !== 'curve' || !canvas._dots) return;
    const rect = canvas.getBoundingClientRect();
    const mx = (e.clientX-rect.left), my = (e.clientY-rect.top);
    const hit = canvas._dots.find(d => Math.hypot(d.cx-mx, d.cy-my) < 12);
    if (hit) {
      selectedContract = hit.instId;
      view = 'history';
      ctx.setState({ selectedContract, view });
      tooltip.style.display = 'none';
      refresh();
    }
  });

  // ── MAIN REFRESH ─────────────────────────────────────────────────────────
  async function refresh() {
    renderUlBtns();
    renderNav();
    emptyEl.style.display='none';

    const ids = formatInstId(underlying);

    // loading state
    sizeCanvas();
    gc.fillStyle = colors.text; gc.globalAlpha=0.3;
    gc.font=`12px system-ui`; gc.textAlign='center';
    gc.fillText('Loading…', canvas.width/devicePixelRatio/2, canvas.height/devicePixelRatio/2);
    gc.globalAlpha=1;

    try {
      // 1. spot
      const spotData = await okxGet(`https://www.okx.com/api/v5/market/ticker?instId=${ids.spot}`);
      const spot = parseFloat(spotData[0]?.last);

      // 2. perp mark price
      const markData = await okxGet(`https://www.okx.com/api/v5/public/mark-price?instType=SWAP&instId=${ids.perpMark}`);
      const perpMark = parseFloat(markData[0]?.markPx);

      // 3. funding rate
      const fundingData = await okxGet(`https://www.okx.com/api/v5/public/funding-rate?instId=${ids.perpMark}`);
      const fundingRate = parseFloat(fundingData[0]?.fundingRate)*100; // as %

      // 4. dated futures instruments
      const instrData = await okxGet(`https://www.okx.com/api/v5/public/instruments?instType=FUTURES&uly=${ids.uly}`);
      const instruments = instrData || [];

      // 5. tickers for dated futures
      let contractPoints = [];
      if (instruments.length > 0) {
        // fetch all tickers for the uly
        const tickersData = await okxGet(`https://www.okx.com/api/v5/market/tickers?instType=FUTURES&uly=${ids.uly}`);
        const tickerMap = {};
        (tickersData||[]).forEach(t=>{ tickerMap[t.instId]=parseFloat(t.last); });

        contractPoints = instruments
          .map(inst => {
            const expDt = parseExpiry(inst.instId);
            if (!expDt) return null;
            const days = daysTo(expDt);
            if (days < -1) return null; // expired
            const price = tickerMap[inst.instId];
            if (!price) return null;
            const basis = annualised(price, spot, Math.max(days, 0.1));
            if (basis == null) return null;
            return { instId: inst.instId, days, basis, price, isPerp:false };
          })
          .filter(Boolean)
          .sort((a,b)=>a.days-b.days);
      }

      if (instruments.length===0) {
        emptyEl.style.display='block';
        emptyEl.textContent = `No dated ${underlying}-USD futures currently listed on OKX.`;
      }

      // perp point
      const perpBasis = ((perpMark/spot)-1)*365*100;
      const perpPoint = { instId:`${underlying}-USD-SWAP`, days:0, basis:perpBasis, price:perpMark, isPerp:true };

      cacheSpot=spot; cachePerp=perpMark; cacheFunding=fundingRate; cacheContracts=contractPoints;

      // update timestamp
      tsEl.textContent = 'Updated ' + new Date().toLocaleTimeString();

      // render stats
      renderStats(spot, perpMark, fundingRate, perpBasis);

      if (view === 'curve') {
        sizeCanvas();
        const allPoints = [perpPoint, ...contractPoints];
        drawCurve(allPoints);
      } else if (view === 'history' && selectedContract) {
        await loadAndDrawHistory(selectedContract, spot);
      }

    } catch(err) {
      sizeCanvas();
      gc.fillStyle=colors.text; gc.globalAlpha=0.5;
      gc.font='12px system-ui'; gc.textAlign='center';
      gc.fillText('Error: '+err.message, canvas.width/devicePixelRatio/2, canvas.height/devicePixelRatio/2);
      gc.globalAlpha=1;
      tsEl.textContent='';
    }
  }

  async function loadAndDrawHistory(instId, spot) {
    sizeCanvas();
    gc.fillStyle=colors.text; gc.globalAlpha=0.3;
    gc.font='12px system-ui'; gc.textAlign='center';
    gc.fillText('Loading history…', canvas.width/devicePixelRatio/2, canvas.height/devicePixelRatio/2);
    gc.globalAlpha=1;

    try {
      const isPerp = instId.includes('SWAP');
      const endpoint = isPerp
        ? `https://www.okx.com/api/v5/market/candles?instId=${instId}&bar=1D&limit=30`
        : `https://www.okx.com/api/v5/market/candles?instId=${instId}&bar=1D&limit=30`;

      const candleData = await okxGet(endpoint);
      if (!candleData || !candleData.length) {
        sizeCanvas();
        gc.fillStyle=colors.text; gc.globalAlpha=0.5;
        gc.font='12px system-ui'; gc.textAlign='center';
        gc.fillText('No candle data for '+instId, canvas.width/devicePixelRatio/2, canvas.height/devicePixelRatio/2);
        gc.globalAlpha=1;
        return;
      }

      // OKX candles: [ts, o, h, l, c, vol, volCcy, ...]
      const candles = candleData
        .map(row => ({ time: parseInt(row[0])/1000, close: parseFloat(row[4]) }))
        .sort((a,b)=>a.time-b.time);

      const expDt = parseExpiry(instId);
      const basisArr = candles.map(c => {
        if (!spot || !c.close) return null;
        const days = expDt ? (expDt.getTime()/1000 - c.time) / 86400 : 0;
        return annualised(c.close, spot, Math.max(days, 0.1));
      });

      sizeCanvas();
      drawHistory(candles, basisArr, shortLabel(instId));
    } catch(err) {
      sizeCanvas();
      gc.fillStyle=colors.text; gc.globalAlpha=0.5;
      gc.font='12px system-ui'; gc.textAlign='center';
      gc.fillText('History error: '+err.message, canvas.width/devicePixelRatio/2, canvas.height/devicePixelRatio/2);
      gc.globalAlpha=1;
    }
  }

  // ── AUTO-REFRESH ─────────────────────────────────────────────────────────
  await refresh();
  const interval = setInterval(refresh, 60000);
  ctx.onCleanup(() => clearInterval(interval));

  // ── RESIZE ───────────────────────────────────────────────────────────────
  const ro = new ResizeObserver(() => {
    if (view==='curve') {
      sizeCanvas();
      const ids = formatInstId(underlying);
      const perpBasis = cachePerp&&cacheSpot ? ((cachePerp/cacheSpot)-1)*365*100 : 0;
      const perpPoint = { instId:`${underlying}-USD-SWAP`, days:0, basis:perpBasis, price:cachePerp, isPerp:true };
      drawCurve([perpPoint, ...cacheContracts]);
    } else if (view==='history' && histData) {
      sizeCanvas();
      drawHistory(histData.candles, histData.basis, shortLabel(selectedContract));
    }
  });
  ro.observe(ctx.mount);
  ctx.onCleanup(() => ro.disconnect());

  // theme
  ctx.onThemeChange(() => refresh());
}
