
export async function render(ctx) {
  const C = ctx.theme.colors;
  const BASE = 'https://api.bybit.com';

  // ── persisted state ──────────────────────────────────────────────────
  let symbol  = ctx.state.symbol  || 'BTCUSDT';
  let window_ = ctx.state.window  || '4h';   // '4h' | '1d' | '7d' | '30d'

  // window → { interval, limit, label }
  const WINDOWS = {
    '4h':  { interval: '60',  limit: 96,  label: '4 h',  intLabel: '1h'  },
    '1d':  { interval: '60',  limit: 168, label: '1 d',  intLabel: '1h'  },
    '7d':  { interval: '240', limit: 168, label: '7 d',  intLabel: '4h'  },
    '30d': { interval: '240', limit: 720, label: '30 d', intLabel: '4h'  },
  };

  // ── root layout ───────────────────────────────────────────────────────
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${C.background};color:${C.text};display:flex;flex-direction:column;height:100%;overflow:hidden;box-sizing:border-box;`;

  ctx.mount.innerHTML = `
    <style>
      .byb-btn{background:none;border:1px solid ${C.grid};border-radius:4px;color:${C.text};padding:2px 8px;cursor:pointer;font-size:11px;transition:background .15s}
      .byb-btn:hover,.byb-btn.active{background:${C.accent};color:#fff;border-color:${C.accent}}
      .byb-search{background:${C.background};color:${C.text};border:1px solid ${C.grid};border-radius:4px;padding:4px 8px;font-size:12px;width:140px;outline:none}
      .byb-dropdown{position:absolute;z-index:100;background:${C.background};border:1px solid ${C.grid};border-radius:6px;max-height:220px;overflow-y:auto;width:180px;box-shadow:0 4px 16px rgba(0,0,0,.4)}
      .byb-item{padding:6px 10px;font-size:12px;cursor:pointer;white-space:nowrap}
      .byb-item:hover{background:${C.accent}22}
      .byb-item.sel{color:${C.accent};font-weight:600}
      .stat-val{font-size:13px;font-weight:600}
      .stat-lbl{font-size:10px;opacity:.55;margin-bottom:1px}
    </style>

    <!-- header -->
    <div id="hdr" style="display:flex;align-items:center;gap:8px;padding:8px 10px 4px;flex-shrink:0;flex-wrap:wrap">
      <div style="position:relative">
        <input id="sym-search" class="byb-search" placeholder="Search symbol…" autocomplete="off" spellcheck="false"/>
        <div id="sym-drop" class="byb-dropdown" style="display:none;top:28px;left:0"></div>
      </div>
      <div style="display:flex;gap:4px;margin-left:2px">
        ${Object.keys(WINDOWS).map(w=>`<button class="byb-btn${w===window_?' active':''}" data-w="${w}">${WINDOWS[w].label}</button>`).join('')}
      </div>
      <div style="flex:1"></div>
      <!-- stats -->
      <div style="display:flex;gap:14px;align-items:center">
        <div><div class="stat-lbl">Funding</div><div class="stat-val" id="st-fund">—</div></div>
        <div><div class="stat-lbl">24h Vol</div><div class="stat-val" id="st-vol">—</div></div>
        <div><div class="stat-lbl">OI Δ</div><div class="stat-val" id="st-oi">—</div></div>
      </div>
    </div>

    <!-- legend -->
    <div style="display:flex;gap:12px;padding:0 10px 4px;font-size:10px;flex-shrink:0">
      <span style="color:#f59e0b">▲ OI↑ Price↓ (shorts)</span>
      <span style="color:#22d3ee">▲ OI↑ Price↑ (longs)</span>
      <span style="margin-left:auto;opacity:.5" id="sym-lbl">${symbol}</span>
    </div>

    <!-- charts area -->
    <div id="charts" style="flex:1;display:flex;flex-direction:column;min-height:0;padding:0 6px 6px">
      <canvas id="cv-price" style="flex:3;width:100%;min-height:0"></canvas>
      <canvas id="cv-oi"    style="flex:2;width:100%;min-height:0;margin-top:4px"></canvas>
      <canvas id="cv-ls"    style="flex:2;width:100%;min-height:0;margin-top:4px"></canvas>
      <div id="tooltip" style="position:fixed;pointer-events:none;display:none;background:${C.background}ee;border:1px solid ${C.grid};border-radius:5px;padding:5px 9px;font-size:11px;z-index:200;line-height:1.6"></div>
    </div>
    <div id="loading" style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:${C.background}cc;font-size:14px;opacity:.7">Loading…</div>
  `;

  // ── element refs ─────────────────────────────────────────────────────
  const searchEl = ctx.mount.querySelector('#sym-search');
  const dropEl   = ctx.mount.querySelector('#sym-drop');
  const loadEl   = ctx.mount.querySelector('#loading');
  const symLbl   = ctx.mount.querySelector('#sym-lbl');
  const tooltip  = ctx.mount.querySelector('#tooltip');
  const cvPrice  = ctx.mount.querySelector('#cv-price');
  const cvOI     = ctx.mount.querySelector('#cv-oi');
  const cvLS     = ctx.mount.querySelector('#cv-ls');

  // ── instruments list (USDT perps only) ───────────────────────────────
  let allSymbols = [];
  (async () => {
    const r = await ctx.data.http({ url: `${BASE}/v5/market/instruments-info?category=linear&limit=1000&status=Trading`, cacheSeconds: 300 });
    if (r.status === 200 && r.data?.result?.list) {
      allSymbols = r.data.result.list
        .filter(x => x.quoteCoin === 'USDT' && x.contractType === 'LinearPerpetual')
        .map(x => x.symbol)
        .sort();
    }
    renderDropdown('');
  })();

  // ── dropdown ─────────────────────────────────────────────────────────
  function renderDropdown(q) {
    const hits = q ? allSymbols.filter(s => s.toLowerCase().includes(q.toLowerCase())) : allSymbols;
    const show = hits.slice(0, 80);
    dropEl.innerHTML = show.map(s =>
      `<div class="byb-item${s===symbol?' sel':''}" data-s="${s}">${s}</div>`
    ).join('');
  }

  searchEl.addEventListener('focus', () => {
    renderDropdown(searchEl.value);
    dropEl.style.display = 'block';
  });
  searchEl.addEventListener('input', () => {
    renderDropdown(searchEl.value);
    dropEl.style.display = 'block';
  });
  searchEl.addEventListener('keydown', e => {
    if (e.key === 'Escape') { dropEl.style.display = 'none'; searchEl.blur(); }
    if (e.key === 'Enter') {
      const first = dropEl.querySelector('.byb-item');
      if (first) selectSymbol(first.dataset.s);
    }
  });
  dropEl.addEventListener('mousedown', e => {
    const item = e.target.closest('.byb-item');
    if (item) selectSymbol(item.dataset.s);
  });
  document.addEventListener('mousedown', e => {
    if (!searchEl.contains(e.target) && !dropEl.contains(e.target)) dropEl.style.display = 'none';
  });

  function selectSymbol(s) {
    symbol = s;
    ctx.setState({ symbol });
    ctx.emit('symbol', symbol);
    searchEl.value = '';
    dropEl.style.display = 'none';
    symLbl.textContent = symbol;
    loadData();
  }

  // ── window buttons ────────────────────────────────────────────────────
  ctx.mount.querySelectorAll('[data-w]').forEach(btn => {
    btn.addEventListener('click', () => {
      window_ = btn.dataset.w;
      ctx.setState({ window: window_ });
      ctx.mount.querySelectorAll('[data-w]').forEach(b => b.classList.toggle('active', b.dataset.w === window_));
      loadData();
    });
  });

  // ── wire: react to incoming symbol ───────────────────────────────────
  const offSym = ctx.on('symbol', s => {
    if (s && s !== symbol && allSymbols.includes(s)) {
      symbol = s; ctx.setState({ symbol });
      symLbl.textContent = symbol;
      loadData();
    }
  });
  ctx.onCleanup(offSym);

  // ── formatting helpers ────────────────────────────────────────────────
  const fmt  = (v, d=2) => v == null ? '—' : Number(v).toLocaleString(undefined,{maximumFractionDigits:d});
  const fmtB = v => {
    const n = Number(v);
    if (n >= 1e9) return (n/1e9).toFixed(2)+'B';
    if (n >= 1e6) return (n/1e6).toFixed(2)+'M';
    if (n >= 1e3) return (n/1e3).toFixed(2)+'K';
    return n.toFixed(2);
  };
  const fmtT = ts => {
    const d = new Date(ts*1000);
    return d.toLocaleDateString(undefined,{month:'short',day:'numeric'})+' '+d.toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'});
  };

  // ── data ──────────────────────────────────────────────────────────────
  let priceData=[], oiData=[], lsData=[];

  async function loadData() {
    loadEl.style.display = 'flex';
    const w = WINDOWS[window_];
    try {
      const [kRes, oiRes, lsRes, frRes, tkRes] = await Promise.all([
        ctx.data.http({ url:`${BASE}/v5/market/kline?category=linear&symbol=${symbol}&interval=${w.interval}&limit=${w.limit}` }),
        ctx.data.http({ url:`${BASE}/v5/market/open-interest?category=linear&symbol=${symbol}&intervalTime=${w.intLabel}&limit=${w.limit}` }),
        ctx.data.http({ url:`${BASE}/v5/market/account-ratio?category=linear&symbol=${symbol}&period=${w.intLabel}&limit=${w.limit}` }),
        ctx.data.http({ url:`${BASE}/v5/market/funding/history?category=linear&symbol=${symbol}&limit=1` }),
        ctx.data.http({ url:`${BASE}/v5/market/tickers?category=linear&symbol=${symbol}` }),
      ]);

      // price: newest-first → reverse
      priceData = (kRes.data?.result?.list || []).reverse().map(r => ({
        t: Number(r[0])/1000, o:+r[1], h:+r[2], l:+r[3], c:+r[4], v:+r[5]
      }));

      // OI: newest-first → reverse
      oiData = (oiRes.data?.result?.list || []).reverse().map(r => ({
        t: Number(r.timestamp)/1000, oi: +r.openInterest
      }));

      // L/S ratio: newest-first → reverse
      lsData = (lsRes.data?.result?.list || []).reverse().map(r => ({
        t: Number(r.timestamp)/1000, buyRatio: +r.buyRatio, sellRatio: +r.sellRatio
      }));

      // funding
      const fr = frRes.data?.result?.list?.[0];
      const frVal = fr ? (+fr.fundingRate*100) : null;
      const frEl = ctx.mount.querySelector('#st-fund');
      frEl.textContent = frVal != null ? (frVal>=0?'+':'')+frVal.toFixed(4)+'%' : '—';
      frEl.style.color = frVal == null ? C.text : frVal >= 0 ? C.up : C.down;

      // 24h vol
      const tk = tkRes.data?.result?.list?.[0];
      ctx.mount.querySelector('#st-vol').textContent = tk ? '$'+fmtB(tk.turnover24h) : '—';

      // OI change
      if (oiData.length >= 2) {
        const oiFirst = oiData[0].oi, oiLast = oiData[oiData.length-1].oi;
        const oiPct = ((oiLast-oiFirst)/oiFirst*100);
        const oiEl = ctx.mount.querySelector('#st-oi');
        oiEl.textContent = (oiPct>=0?'+':'')+oiPct.toFixed(2)+'%';
        oiEl.style.color = oiPct >= 0 ? C.up : C.down;
      }

      draw();
    } catch(e) {
      loadEl.textContent = 'Error: '+e.message;
      loadEl.style.display='flex';
      return;
    }
    loadEl.style.display = 'none';
  }

  // ── canvas sizing ─────────────────────────────────────────────────────
  function sizeCanvas(cv) {
    const r = cv.getBoundingClientRect();
    const dpr = devicePixelRatio || 1;
    cv.width  = r.width  * dpr;
    cv.height = r.height * dpr;
    const ctx2 = cv.getContext('2d');
    ctx2.scale(dpr, dpr);
    return { ctx2, w: r.width, h: r.height };
  }

  // ── divergence markers ────────────────────────────────────────────────
  function buildDivergence() {
    if (!priceData.length || !oiData.length) return [];
    const markers = [];
    const oiMap = new Map(oiData.map(d=>[d.t, d.oi]));
    for (let i=1; i<priceData.length; i++) {
      const p = priceData[i], pp = priceData[i-1];
      const oi = oiMap.get(p.t), oiPrev = oiMap.get(pp.t);
      if (oi == null || oiPrev == null) continue;
      const dOI = (oi - oiPrev) / oiPrev;
      if (Math.abs(dOI) < 0.001) continue;
      if (dOI > 0) {
        const dP = p.c - pp.c;
        markers.push({ t: p.t, type: dP < 0 ? 'short' : 'long', price: p.c, oi });
      }
    }
    return markers;
  }

  // ── draw ──────────────────────────────────────────────────────────────
  function draw() {
    if (!priceData.length) return;
    const markers = buildDivergence();
    drawPrice(markers);
    drawOI(markers);
    drawLS();
  }

  function xScale(data, w, padL=40, padR=12) {
    const t0 = data[0].t, t1 = data[data.length-1].t;
    return t => padL + (t - t0) / (t1 - t0) * (w - padL - padR);
  }

  function yScale(min, max, h, padT=10, padB=24) {
    return v => padT + (1 - (v - min) / (max - min)) * (h - padT - padB);
  }

  function drawGrid(ctx2, w, h, xFn, data, yFn, minV, maxV, padB=24, padL=40) {
    // horiz grid lines
    ctx2.strokeStyle = C.grid+'55';
    ctx2.lineWidth = 0.5;
    const steps = 4;
    for (let i=0; i<=steps; i++) {
      const v = minV + (maxV - minV) * i / steps;
      const y = yFn(v);
      ctx2.beginPath(); ctx2.moveTo(padL, y); ctx2.lineTo(w-12, y); ctx2.stroke();
    }
    // x ticks
    const skip = Math.max(1, Math.floor(data.length / 8));
    ctx2.fillStyle = C.text+'66';
    ctx2.font = '9px system-ui';
    ctx2.textAlign = 'center';
    data.forEach((d,i) => {
      if (i % skip !== 0) return;
      const x = xFn(d.t);
      const dt = new Date(d.t*1000);
      const lbl = dt.getMonth()+'/'+(dt.getDate())+'  '+dt.toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'});
      ctx2.fillText(lbl, x, h - padB + 14);
    });
  }

  function drawPrice(markers) {
    const { ctx2, w, h } = sizeCanvas(cvPrice);
    ctx2.clearRect(0, 0, w, h);
    if (!priceData.length) return;
    const padL=48, padR=12, padT=10, padB=24;
    const prices = priceData.map(d=>d.c);
    const minP = Math.min(...prices)*0.9995, maxP = Math.max(...prices)*1.0005;
    const xFn = xScale(priceData, w, padL, padR);
    const yFn = yScale(minP, maxP, h, padT, padB);

    drawGrid(ctx2, w, h, xFn, priceData, yFn, minP, maxP, padB, padL);

    // y-axis labels
    ctx2.fillStyle = C.text+'88';
    ctx2.font = '9px system-ui';
    ctx2.textAlign = 'right';
    [0,.25,.5,.75,1].forEach(f => {
      const v = minP + (maxP-minP)*f;
      ctx2.fillText(fmt(v,2), padL-4, yFn(v)+3);
    });

    // area fill
    const grad = ctx2.createLinearGradient(0, padT, 0, h-padB);
    grad.addColorStop(0, C.accent+'55');
    grad.addColorStop(1, C.accent+'00');
    ctx2.beginPath();
    priceData.forEach((d,i) => {
      const x=xFn(d.t), y=yFn(d.c);
      i===0 ? ctx2.moveTo(x,y) : ctx2.lineTo(x,y);
    });
    ctx2.lineTo(xFn(priceData[priceData.length-1].t), h-padB);
    ctx2.lineTo(xFn(priceData[0].t), h-padB);
    ctx2.closePath();
    ctx2.fillStyle = grad;
    ctx2.fill();

    // price line
    ctx2.beginPath();
    priceData.forEach((d,i) => {
      const x=xFn(d.t), y=yFn(d.c);
      i===0 ? ctx2.moveTo(x,y) : ctx2.lineTo(x,y);
    });
    ctx2.strokeStyle = C.accent;
    ctx2.lineWidth = 1.5;
    ctx2.stroke();

    // divergence triangles
    markers.forEach(m => {
      const x = xFn(m.t), y = yFn(m.price);
      const col = m.type==='short' ? '#f59e0b' : '#22d3ee';
      ctx2.beginPath();
      ctx2.moveTo(x, y-14);
      ctx2.lineTo(x-5, y-7);
      ctx2.lineTo(x+5, y-7);
      ctx2.closePath();
      ctx2.fillStyle = col;
      ctx2.fill();
    });

    // chart label
    ctx2.fillStyle = C.text+'66';
    ctx2.font = '10px system-ui';
    ctx2.textAlign = 'left';
    ctx2.fillText('Price', padL+4, padT+11);
  }

  function drawOI(markers) {
    const { ctx2, w, h } = sizeCanvas(cvOI);
    ctx2.clearRect(0, 0, w, h);
    if (!oiData.length) return;
    const padL=48, padR=12, padT=10, padB=24;
    const vals = oiData.map(d=>d.oi);
    const minV = Math.min(...vals)*0.998, maxV = Math.max(...vals)*1.002;
    const xFn = xScale(oiData, w, padL, padR);
    const yFn = yScale(minV, maxV, h, padT, padB);
    const markerSet = new Set(markers.map(m=>m.t));
    const markerTypes = new Map(markers.map(m=>[m.t, m.type]));

    drawGrid(ctx2, w, h, xFn, oiData, yFn, minV, maxV, padB, padL);

    ctx2.fillStyle = C.text+'88';
    ctx2.font = '9px system-ui';
    ctx2.textAlign = 'right';
    [0,.5,1].forEach(f => {
      const v = minV + (maxV-minV)*f;
      ctx2.fillText(fmtB(v), padL-4, yFn(v)+3);
    });

    // bar width
    const bw = oiData.length > 1 ? Math.max(2, (xFn(oiData[1].t)-xFn(oiData[0].t))*0.7) : 6;

    oiData.forEach(d => {
      const x = xFn(d.t), y = yFn(d.oi), bh = Math.max(1, h-padB-y);
      const isDivShort = markerTypes.get(d.t)==='short';
      const isDivLong  = markerTypes.get(d.t)==='long';
      ctx2.fillStyle = isDivShort ? '#f59e0b44' : isDivLong ? '#22d3ee44' : C.accent+'33';
      ctx2.fillRect(x-bw/2, y, bw, bh);
      if (isDivShort || isDivLong) {
        ctx2.strokeStyle = isDivShort ? '#f59e0b' : '#22d3ee';
        ctx2.lineWidth = 1.5;
        ctx2.strokeRect(x-bw/2, y, bw, bh);
      }
    });

    // OI line
    ctx2.beginPath();
    oiData.forEach((d,i) => {
      const x=xFn(d.t), y=yFn(d.oi);
      i===0 ? ctx2.moveTo(x,y) : ctx2.lineTo(x,y);
    });
    ctx2.strokeStyle = '#a78bfa';
    ctx2.lineWidth = 1.5;
    ctx2.stroke();

    ctx2.fillStyle = C.text+'66';
    ctx2.font = '10px system-ui';
    ctx2.textAlign = 'left';
    ctx2.fillText('Open Interest', padL+4, padT+11);
  }

  function drawLS() {
    const { ctx2, w, h } = sizeCanvas(cvLS);
    ctx2.clearRect(0, 0, w, h);
    if (!lsData.length) return;
    const padL=48, padR=12, padT=10, padB=24;
    const xFn = xScale(lsData, w, padL, padR);
    const bw = lsData.length > 1 ? Math.max(2, (xFn(lsData[1].t)-xFn(lsData[0].t))*0.8) : 6;

    drawGrid(ctx2, w, h, xFn, lsData, v=>padT+(1-v)*(h-padT-padB), 0, 1, padB, padL);

    ctx2.fillStyle = C.text+'88';
    ctx2.font = '9px system-ui';
    ctx2.textAlign = 'right';
    ['100%','50%','0%'].forEach((lbl,i)=>{
      const y = i===0 ? padT+3 : i===1 ? h/2 : h-padB;
      ctx2.fillText(lbl, padL-4, y);
    });

    lsData.forEach(d => {
      const x = xFn(d.t);
      const sellH = (h-padT-padB)*d.sellRatio;
      const buyH  = (h-padT-padB)*d.buyRatio;
      // short bar (top)
      ctx2.fillStyle = C.down+'88';
      ctx2.fillRect(x-bw/2, padT, bw, sellH);
      // long bar (bottom)
      ctx2.fillStyle = C.up+'88';
      ctx2.fillRect(x-bw/2, h-padB-buyH, bw, buyH);
    });

    // buy ratio line
    const yBuy = v => padT + (1-v)*(h-padT-padB);
    ctx2.beginPath();
    lsData.forEach((d,i)=>{
      const x=xFn(d.t), y=yBuy(d.buyRatio);
      i===0?ctx2.moveTo(x,y):ctx2.lineTo(x,y);
    });
    ctx2.strokeStyle = C.up;
    ctx2.lineWidth = 1.5;
    ctx2.stroke();

    // current L/S label
    if (lsData.length) {
      const last = lsData[lsData.length-1];
      ctx2.font = '10px system-ui';
      ctx2.textAlign = 'right';
      ctx2.fillStyle = C.up;
      ctx2.fillText(`L ${(last.buyRatio*100).toFixed(1)}%`, w-padR, padT+11);
      ctx2.fillStyle = C.down;
      ctx2.fillText(`S ${(last.sellRatio*100).toFixed(1)}%`, w-padR, padT+22);
    }

    ctx2.fillStyle = C.text+'66';
    ctx2.font = '10px system-ui';
    ctx2.textAlign = 'left';
    ctx2.fillText('L/S Ratio', padL+4, padT+11);
  }

  // ── tooltip crosshair ─────────────────────────────────────────────────
  function attachCrosshair(cv, getData, getLabel) {
    cv.addEventListener('mousemove', e => {
      const rect = cv.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const data = getData();
      if (!data.length) return;
      const padL=48, padR=12;
      const xFn = xScale(data, rect.width, padL, padR);
      let best = data[0], bestDx = Infinity;
      data.forEach(d => {
        const dx = Math.abs(xFn(d.t) - mx);
        if (dx < bestDx) { bestDx = dx; best = d; }
      });
      tooltip.innerHTML = getLabel(best);
      tooltip.style.display = 'block';
      tooltip.style.left = (e.clientX+12)+'px';
      tooltip.style.top  = (e.clientY-10)+'px';
    });
    cv.addEventListener('mouseleave', () => { tooltip.style.display='none'; });
  }

  attachCrosshair(cvPrice, ()=>priceData, d =>
    `<b>${fmtT(d.t)}</b><br>Close: <b>$${fmt(d.c,2)}</b><br>Vol: ${fmtB(d.v)}`);
  attachCrosshair(cvOI, ()=>oiData, d =>
    `<b>${fmtT(d.t)}</b><br>OI: <b>${fmtB(d.oi)}</b>`);
  attachCrosshair(cvLS, ()=>lsData, d =>
    `<b>${fmtT(d.t)}</b><br>Long: <b>${(d.buyRatio*100).toFixed(2)}%</b><br>Short: <b>${(d.sellRatio*100).toFixed(2)}%</b>`);

  // ── resize ────────────────────────────────────────────────────────────
  const ro = new ResizeObserver(() => draw());
  ro.observe(ctx.mount);
  ctx.onCleanup(() => ro.disconnect());

  // ── theme change ──────────────────────────────────────────────────────
  ctx.onThemeChange(() => draw());

  // ── initial load ──────────────────────────────────────────────────────
  await loadData();
}
