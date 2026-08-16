export async function render(ctx) {
  const { colors, dark } = ctx.theme;
  const C = colors;

  // ── restore persisted state ──────────────────────────────────────────────
  const saved = ctx.state;
  let underlying = saved.underlying || 'BTC';
  let view = saved.view || 'curve';          // 'curve' | 'history'
  let selectedInst = saved.selectedInst || null;

  // ── root layout ───────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    display:flex; flex-direction:column; height:100%;
    background:${C.background}; color:${C.text};
    font-family:system-ui,sans-serif; overflow:hidden;`;

  // header
  const header = document.createElement('div');
  header.style.cssText = `
    display:flex; align-items:center; gap:8px;
    padding:6px 10px; border-bottom:1px solid ${C.grid};
    flex-shrink:0; flex-wrap:wrap;`;

  // coin buttons
  const coins = ['BTC','ETH','SOL'];
  const coinBtns = {};
  coins.forEach(c => {
    const b = document.createElement('button');
    b.textContent = c;
    b.style.cssText = `
      padding:3px 10px; border-radius:4px; border:1px solid ${C.grid};
      cursor:pointer; font-size:12px; font-weight:600;
      background:${c===underlying ? C.accent : 'transparent'};
      color:${c===underlying ? '#fff' : C.text};`;
    b.onclick = () => {
      underlying = c;
      selectedInst = null;
      view = 'curve';
      ctx.setState({ underlying, selectedInst, view });
      coins.forEach(x => {
        coinBtns[x].style.background = x===underlying ? C.accent : 'transparent';
        coinBtns[x].style.color      = x===underlying ? '#fff'    : C.text;
      });
      refresh();
    };
    coinBtns[c] = b;
    header.appendChild(b);
  });

  const tsLabel = document.createElement('span');
  tsLabel.style.cssText = `margin-left:auto; font-size:10px; color:${C.grid}; white-space:nowrap;`;
  header.appendChild(tsLabel);

  // back button (hidden in curve view)
  const backBtn = document.createElement('button');
  backBtn.textContent = '← Curve';
  backBtn.style.cssText = `
    padding:3px 9px; border-radius:4px; border:1px solid ${C.grid};
    cursor:pointer; font-size:12px; background:transparent; color:${C.text};
    display:none;`;
  backBtn.onclick = () => {
    view = 'curve'; selectedInst = null;
    ctx.setState({ view, selectedInst });
    backBtn.style.display = 'none';
    refresh();
  };
  header.appendChild(backBtn);

  // perp info strip (shown below header)
  const perpStrip = document.createElement('div');
  perpStrip.style.cssText = `
    display:flex; gap:16px; align-items:baseline;
    padding:5px 12px; border-bottom:1px solid ${C.grid};
    flex-shrink:0; flex-wrap:wrap; font-size:12px;`;

  // body
  const body = document.createElement('div');
  body.style.cssText = `flex:1; min-height:0; position:relative;`;

  const canvas = document.createElement('canvas');
  canvas.style.cssText = `position:absolute;inset:0;width:100%;height:100%;cursor:crosshair;`;
  body.appendChild(canvas);

  ctx.mount.appendChild(header);
  ctx.mount.appendChild(perpStrip);
  ctx.mount.appendChild(body);

  // loading overlay
  const overlay = document.createElement('div');
  overlay.style.cssText = `
    position:absolute;inset:0;display:flex;align-items:center;justify-content:center;
    font-size:13px;color:${C.text};background:${C.background};`;
  overlay.textContent = 'Loading…';
  body.appendChild(overlay);

  // ── data ──────────────────────────────────────────────────────────────────
  let dotMap = []; // [{x,y,inst,days,basis,price,label}]
  let refreshTimer = null;

  async function fetchAll() {
    const coin = underlying;
    const spotId   = `${coin}-USDT`;
    const swapId   = `${coin}-USD-SWAP`;
    const futUly   = `${coin}-USD`;

    const [spotRes, markRes, frRes, instrRes] = await Promise.all([
      ctx.data.http({ url:`https://www.okx.com/api/v5/market/ticker?instId=${spotId}`, cacheSeconds:30 }),
      ctx.data.http({ url:`https://www.okx.com/api/v5/public/mark-price?instType=SWAP&instId=${swapId}`, cacheSeconds:30 }),
      ctx.data.http({ url:`https://www.okx.com/api/v5/public/funding-rate?instId=${swapId}`, cacheSeconds:30 }),
      ctx.data.http({ url:`https://www.okx.com/api/v5/public/instruments?instType=FUTURES&uly=${futUly}`, cacheSeconds:60 }),
    ]);

    const spot   = parseFloat(spotRes.data?.data?.[0]?.last || 0);
    const mark   = parseFloat(markRes.data?.data?.[0]?.markPx || 0);
    const fr8h   = parseFloat(frRes.data?.data?.[0]?.fundingRate || 0);
    const frAnnual = fr8h * 3 * 365; // 3 payments/day × 365

    // perp premium in basis points vs spot
    const perpBps = spot > 0 ? ((mark - spot) / spot) * 10000 : 0;

    // instruments
    const instrs = (instrRes.data?.data || []).filter(d => d.state === 'live');
    const now = Date.now();

    // fetch tickers for all futures at once
    const futTickers = [];
    if (instrs.length > 0) {
      const tkRes = await ctx.data.http({
        url:`https://www.okx.com/api/v5/market/tickers?instType=FUTURES&uly=${futUly}`,
        cacheSeconds:30
      });
      const tkMap = {};
      (tkRes.data?.data || []).forEach(t => { tkMap[t.instId] = t; });

      instrs.forEach(ins => {
        const exp   = parseInt(ins.expTime, 10);
        const days  = (exp - now) / 86400000;
        if (days < 0) return;
        const tk    = tkMap[ins.instId];
        const last  = tk ? parseFloat(tk.last || 0) : 0;
        if (!last || !spot) return;
        const annBasis = ((last - spot) / spot) * (365 / days) * 100;
        // expiry date label  YYMMDD → parse
        const code = ins.instId.split('-').pop(); // e.g. "250627"
        const yr = 2000 + parseInt(code.slice(0,2),10);
        const mo = parseInt(code.slice(2,4),10) - 1;
        const dy = parseInt(code.slice(4,6),10);
        const expDate = new Date(Date.UTC(yr,mo,dy));
        const dateLabel = expDate.toLocaleDateString('en-GB',{month:'short',day:'numeric'});
        futTickers.push({ inst: ins.instId, days, basis: annBasis, price: last, label: dateLabel, exp });
      });
      futTickers.sort((a,b) => a.days - b.days);
    }

    return { spot, mark, fr8h, frAnnual, perpBps, futures: futTickers, coin };
  }

  async function fetchHistory(instId) {
    // ~30 days of daily candles: use 4h bars, 180 candles ≈ 30 days
    const [candlesRes, spotHistRes] = await Promise.all([
      ctx.data.http({ url:`https://www.okx.com/api/v5/market/candles?instId=${instId}&bar=4H&limit=180`, cacheSeconds:120 }),
      ctx.data.http({ url:`https://www.okx.com/api/v5/market/candles?instId=${underlying}-USDT&bar=4H&limit=180`, cacheSeconds:120 }),
    ]);
    const raw   = candlesRes.data?.data  || [];
    const sraw  = spotHistRes.data?.data || [];
    // OKX candles: [ts, o, h, l, c, vol, volCcy, volCcyQuote, confirm]
    const spotMap = {};
    sraw.forEach(r => { spotMap[r[0]] = parseFloat(r[4]); });

    const now = Date.now();
    const rows = raw.map(r => {
      const ts    = parseInt(r[0],10);
      const close = parseFloat(r[4]);
      const spot  = spotMap[r[0]] || 0;
      const days  = (parseInt(raw[0][0],10) - ts) / -86400000; // days from start
      const age   = (now - ts) / 86400000;
      // expiry days at the time: use current expiry days + age (rough)
      return { ts, close, spot, age };
    }).filter(r => r.close > 0 && r.spot > 0 && r.age <= 31);
    rows.reverse(); // oldest first

    // compute ann basis per bar using current expiry reference
    const instrRes = await ctx.data.http({
      url:`https://www.okx.com/api/v5/public/instruments?instType=FUTURES&uly=${underlying}-USD`,
      cacheSeconds:60
    });
    const ins = (instrRes.data?.data||[]).find(i => i.instId === instId);
    const expMs = ins ? parseInt(ins.expTime,10) : null;

    return rows.map(r => {
      const daysLeft = expMs ? Math.max(0.5, (expMs - r.ts) / 86400000) : 30;
      const annBasis = ((r.close - r.spot) / r.spot) * (365 / daysLeft) * 100;
      return { ts: r.ts, price: r.close, spot: r.spot, annBasis };
    });
  }

  // ── drawing ───────────────────────────────────────────────────────────────
  let lastData = null;

  function drawCurve(d) {
    const dpr = window.devicePixelRatio || 1;
    const W = body.clientWidth, H = body.clientHeight;
    canvas.width  = W * dpr; canvas.height = H * dpr;
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);
    g.clearRect(0,0,W,H);

    const { futures } = d;
    if (!futures.length) {
      g.fillStyle = C.text; g.font = '13px system-ui';
      g.textAlign = 'center';
      g.fillText(`No dated ${underlying}-USD futures currently listed on OKX`, W/2, H/2);
      dotMap = [];
      return;
    }

    const pad = { t: 36, r: 18, b: 48, l: 54 };
    const pw = W - pad.l - pad.r;
    const ph = H - pad.t - pad.b;

    const allBasis = futures.map(f => f.basis);
    const bMin = Math.min(...allBasis) - 1;
    const bMax = Math.max(...allBasis) + 1;
    const bRange = bMax - bMin || 2;
    const dMax = futures[futures.length-1].days * 1.05;

    const sx = d => pad.l + (d / dMax) * pw;
    const sy = b => pad.t + ph - ((b - bMin) / bRange) * ph;

    // zero line
    const zy = sy(0);
    g.strokeStyle = C.grid; g.lineWidth = 1; g.setLineDash([4,4]);
    g.beginPath(); g.moveTo(pad.l, zy); g.lineTo(pad.l+pw, zy); g.stroke();
    g.setLineDash([]);

    // axes
    g.strokeStyle = C.grid; g.lineWidth = 1;
    g.beginPath();
    g.moveTo(pad.l, pad.t); g.lineTo(pad.l, pad.t+ph);
    g.lineTo(pad.l+pw, pad.t+ph);
    g.stroke();

    // y-axis ticks
    g.fillStyle = C.text; g.font = `10px system-ui`; g.textAlign='right';
    const nTicks = 5;
    for (let i=0;i<=nTicks;i++) {
      const v = bMin + (bRange * i / nTicks);
      const y = sy(v);
      g.fillText(v.toFixed(1)+'%', pad.l-4, y+3);
      g.strokeStyle = C.grid; g.lineWidth=0.5;
      g.beginPath(); g.moveTo(pad.l, y); g.lineTo(pad.l+pw, y); g.stroke();
    }
    g.fillStyle = C.text; g.font='10px system-ui'; g.textAlign='center';
    g.fillText('Ann. Basis %', pad.l-34, pad.t + ph/2);

    // x-axis label
    g.fillText('Days to Expiry', pad.l + pw/2, H - 4);

    // shaded fill
    const pts = futures.map(f => ({ x: sx(f.days), y: sy(f.basis) }));
    if (pts.length >= 2) {
      g.beginPath();
      g.moveTo(pts[0].x, pad.t+ph);
      pts.forEach(p => g.lineTo(p.x, p.y));
      g.lineTo(pts[pts.length-1].x, pad.t+ph);
      g.closePath();
      g.fillStyle = dark ? 'rgba(100,180,255,0.07)' : 'rgba(60,120,200,0.07)';
      g.fill();

      // curve line
      g.strokeStyle = dark ? 'rgba(100,180,255,0.4)' : 'rgba(60,120,200,0.4)';
      g.lineWidth = 1.5; g.setLineDash([]);
      g.beginPath();
      pts.forEach((p,i) => i===0 ? g.moveTo(p.x,p.y) : g.lineTo(p.x,p.y));
      g.stroke();
    }

    // ── label layout: greedy non-overlap ────────────────────────────────────
    // We'll assign each label a slot; prefer above the dot, then try below,
    // then stagger vertically.  Sort by x so we sweep left→right.
    const LPAD = 4; // horizontal offset from dot centre
    const LH   = 14; // label height
    const fontSize = Math.max(9, Math.min(11, W / 55));
    g.font = `${fontSize}px system-ui`;

    // Measure labels
    const labelInfo = futures.map((f, i) => {
      const x = pts[i].x;
      const y = pts[i].y;
      const tw = g.measureText(f.label).width + 6;
      return { f, x, y, tw, lx: x - tw/2, ly: 0, placed: false };
    });

    // For each point left-to-right, try above / below / staggered
    const placed = []; // {x1,x2,y1,y2}
    const OFFSETS = [-LH - 6, 8, -LH*2 - 8, LH + 14]; // above, below, far above, far below

    labelInfo.forEach(li => {
      let chosen = null;
      for (const off of OFFSETS) {
        const ty = li.y + off;
        if (ty < 2 || ty > H - 4) continue;
        const x1 = li.lx - 1, x2 = li.lx + li.tw + 1;
        const y1 = ty - LH, y2 = ty + 2;
        const collides = placed.some(p =>
          x1 < p.x2 && x2 > p.x1 && y1 < p.y2 && y2 > p.y1);
        if (!collides) {
          chosen = { off, ty, x1, x2, y1, y2 };
          break;
        }
      }
      if (chosen) {
        li.ly = chosen.ty;
        li.placed = true;
        placed.push({ x1: chosen.x1, x2: chosen.x2, y1: chosen.y1, y2: chosen.y2 });
      }
      // if no slot found → skip label (dot still drawn)
    });

    dotMap = [];
    labelInfo.forEach((li, i) => {
      const { f } = li;
      const px = pts[i].x, py = pts[i].y;
      const col = f.basis >= 0 ? C.up : C.down;
      const isSel = f.inst === selectedInst;

      // connector line
      if (li.placed) {
        const dotAnchorY = f.basis >= 0 ? py - 5 : py + 5;
        const labelAnchorY = li.ly - LH/2;
        g.strokeStyle = col + '88'; g.lineWidth = 0.8;
        g.beginPath(); g.moveTo(px, dotAnchorY); g.lineTo(li.lx + li.tw/2, labelAnchorY); g.stroke();

        // pill background
        const pillX = li.lx - 1;
        const pillY = li.ly - LH - 1;
        const pillW = li.tw + 2;
        const pillH = LH + 2;
        g.fillStyle = col + (dark?'33':'22');
        roundRect(g, pillX, pillY, pillW, pillH, 3);
        g.fill();
        if (isSel) { g.strokeStyle = col; g.lineWidth=1.2; g.stroke(); }

        // label text
        g.fillStyle = col; g.font=`${fontSize}px system-ui`; g.textAlign='center';
        g.fillText(f.label, px, li.ly - 2);
      }

      // dot
      const r = isSel ? 6 : 4;
      g.beginPath(); g.arc(px, py, r, 0, Math.PI*2);
      g.fillStyle = col; g.fill();
      if (isSel) { g.strokeStyle='#fff'; g.lineWidth=1.5; g.stroke(); }

      dotMap.push({ x: px, y: py, r: r+6, inst: f.inst, days: f.days,
                    basis: f.basis, price: f.price, label: f.label });
    });

    // x-axis day labels (bottom)
    g.fillStyle = C.text; g.font='10px system-ui'; g.textAlign='center';
    futures.forEach((f,i) => {
      const x = pts[i].x;
      g.fillText(Math.round(f.days)+'d', x, pad.t+ph+14);
    });
  }

  function roundRect(g, x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x+r, y); g.lineTo(x+w-r, y);
    g.arcTo(x+w,y, x+w,y+r, r);
    g.lineTo(x+w, y+h-r);
    g.arcTo(x+w,y+h, x+w-r,y+h, r);
    g.lineTo(x+r, y+h);
    g.arcTo(x,y+h, x,y+h-r, r);
    g.lineTo(x, y+r);
    g.arcTo(x,y, x+r,y, r);
    g.closePath();
  }

  function drawHistory(rows, instId) {
    const dpr = window.devicePixelRatio || 1;
    const W = body.clientWidth, H = body.clientHeight;
    canvas.width  = W * dpr; canvas.height = H * dpr;
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);
    g.clearRect(0,0,W,H);

    if (!rows.length) {
      g.fillStyle=C.text; g.font='13px system-ui'; g.textAlign='center';
      g.fillText('No history available', W/2, H/2);
      return;
    }

    const pad = { t: 30, r: 60, b: 36, l: 54 };
    const pw = W - pad.l - pad.r;
    const ph = H - pad.t - pad.b;

    const bVals = rows.map(r => r.annBasis);
    const pVals = rows.map(r => r.price);
    const bMin = Math.min(...bVals) - 0.5, bMax = Math.max(...bVals) + 0.5;
    const pMin = Math.min(...pVals) * 0.998, pMax = Math.max(...pVals) * 1.002;
    const tsMin = rows[0].ts, tsMax = rows[rows.length-1].ts;
    const tRange = tsMax - tsMin || 1;

    const sx = t => pad.l + ((t - tsMin)/tRange)*pw;
    const sb = b => pad.t + ph - ((b-bMin)/(bMax-bMin))*ph;
    const sp = p => pad.t + ph - ((p-pMin)/(pMax-pMin))*ph;

    // price line
    g.strokeStyle = dark ? 'rgba(180,180,220,0.5)' : 'rgba(80,80,160,0.5)';
    g.lineWidth = 1.5; g.setLineDash([]);
    g.beginPath();
    rows.forEach((r,i) => { const x=sx(r.ts),y=sp(r.price); i===0?g.moveTo(x,y):g.lineTo(x,y); });
    g.stroke();

    // zero line
    const zy = sb(0);
    g.strokeStyle=C.grid; g.lineWidth=1; g.setLineDash([4,4]);
    g.beginPath(); g.moveTo(pad.l,zy); g.lineTo(pad.l+pw,zy); g.stroke();
    g.setLineDash([]);

    // axes
    g.strokeStyle=C.grid; g.lineWidth=1;
    g.beginPath();
    g.moveTo(pad.l,pad.t); g.lineTo(pad.l,pad.t+ph); g.lineTo(pad.l+pw,pad.t+ph); g.stroke();
    // right axis
    g.beginPath();
    g.moveTo(pad.l+pw,pad.t); g.lineTo(pad.l+pw,pad.t+ph); g.stroke();

    // basis dots
    rows.forEach(r => {
      const x=sx(r.ts), y=sb(r.annBasis);
      const col = r.annBasis >= 0 ? C.up : C.down;
      g.beginPath(); g.arc(x,y,3,0,Math.PI*2);
      g.fillStyle=col; g.fill();
    });

    // y-axis labels (basis)
    g.fillStyle=C.text; g.font='10px system-ui'; g.textAlign='right';
    for (let i=0;i<=4;i++) {
      const v = bMin + (bMax-bMin)*i/4;
      const y = sb(v);
      g.fillText(v.toFixed(1)+'%', pad.l-4, y+3);
    }
    // right axis labels (price)
    g.textAlign='left';
    for (let i=0;i<=4;i++) {
      const v = pMin + (pMax-pMin)*i/4;
      const y = sp(v);
      g.fillText(v>=1000?'$'+(v/1000).toFixed(1)+'k':'$'+v.toFixed(0), pad.l+pw+4, y+3);
    }

    // x labels
    g.textAlign='center'; g.fillStyle=C.text;
    const step = Math.ceil(rows.length / 5);
    rows.forEach((r,i) => {
      if (i % step === 0) {
        const d = new Date(r.ts);
        g.fillText(`${d.getMonth()+1}/${d.getDate()}`, sx(r.ts), pad.t+ph+14);
      }
    });

    // title
    const code = instId.split('-').pop();
    g.font='bold 11px system-ui'; g.textAlign='center'; g.fillStyle=C.text;
    g.fillText(`${underlying} ${code} — Ann. Basis % (dots) vs Price (line)`, W/2, 16);
  }

  // ── perp strip ────────────────────────────────────────────────────────────
  function renderPerpStrip(d) {
    perpStrip.innerHTML = '';

    const fmt = (v,dec=2) => (v>=0?'+':'')+v.toFixed(dec);
    const col  = v => v>=0 ? C.up : C.down;

    const mkSpan = (label, val, valColor, title) => {
      const wrap = document.createElement('span');
      wrap.title = title || '';
      wrap.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:0;';
      const lEl = document.createElement('span');
      lEl.style.cssText = `font-size:9px;color:${C.grid};letter-spacing:.04em;`;
      lEl.textContent = label;
      const vEl = document.createElement('span');
      vEl.style.cssText = `font-size:13px;font-weight:700;color:${valColor};`;
      vEl.textContent = val;
      wrap.appendChild(lEl); wrap.appendChild(vEl);
      return wrap;
    };

    perpStrip.appendChild(mkSpan('SPOT', '$'+d.spot.toLocaleString('en-US',{maximumFractionDigits:1}), C.text));
    perpStrip.appendChild(mkSpan('PERP MARK', '$'+d.mark.toLocaleString('en-US',{maximumFractionDigits:1}), C.text));

    const sep1 = document.createElement('span');
    sep1.style.cssText=`width:1px;height:28px;background:${C.grid};align-self:center;`;
    perpStrip.appendChild(sep1);

    // perp raw premium in bps
    perpStrip.appendChild(mkSpan(
      'PERP PREM',
      fmt(d.perpBps, 1)+' bps',
      col(d.perpBps),
      'Mark price vs spot in basis points — not annualised (perp has no expiry)'
    ));

    // funding-implied annual rate
    perpStrip.appendChild(mkSpan(
      'FUNDING/YR',
      fmt(d.frAnnual*100, 2)+'%',
      col(d.frAnnual),
      `8h rate ${fmt(d.fr8h*100,4)}% × 3 × 365`
    ));

    const sep2 = document.createElement('span');
    sep2.style.cssText=`width:1px;height:28px;background:${C.grid};align-self:center;`;
    perpStrip.appendChild(sep2);

    // note
    const note = document.createElement('span');
    note.style.cssText=`font-size:9px;color:${C.grid};max-width:160px;line-height:1.3;`;
    note.textContent = 'Perp kept off curve — funding rate is the perp equivalent of ann. basis';
    perpStrip.appendChild(note);
  }

  // ── tooltip ───────────────────────────────────────────────────────────────
  const tip = document.createElement('div');
  tip.style.cssText = `
    position:absolute; pointer-events:none; display:none;
    background:${dark?'#1e2030':'#fff'}; border:1px solid ${C.grid};
    border-radius:6px; padding:6px 10px; font-size:11px;
    color:${C.text}; line-height:1.6; z-index:10; max-width:180px;`;
  body.appendChild(tip);

  canvas.addEventListener('mousemove', e => {
    if (view !== 'curve') { tip.style.display='none'; return; }
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    const hit = dotMap.find(d => Math.hypot(mx-d.x, my-d.y) <= d.r);
    if (hit) {
      tip.style.display = 'block';
      tip.style.left = (mx + 12)+'px'; tip.style.top = (my - 10)+'px';
      const col = hit.basis >= 0 ? C.up : C.down;
      tip.innerHTML = `
        <b>${hit.label}</b><br>
        <span style="color:${C.grid}">Days:</span> ${hit.days.toFixed(1)}<br>
        <span style="color:${C.grid}">Price:</span> $${hit.price.toLocaleString('en-US',{maximumFractionDigits:1})}<br>
        <span style="color:${col}">Ann. basis: ${(hit.basis>=0?'+':'')+hit.basis.toFixed(2)}%</span>`;
      canvas.style.cursor = 'pointer';
    } else {
      tip.style.display = 'none';
      canvas.style.cursor = 'crosshair';
    }
  });
  canvas.addEventListener('mouseleave', () => { tip.style.display='none'; });
  canvas.addEventListener('click', e => {
    if (view !== 'curve') return;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    const hit = dotMap.find(d => Math.hypot(mx-d.x, my-d.y) <= d.r);
    if (hit) {
      selectedInst = hit.inst;
      view = 'history';
      ctx.setState({ view, selectedInst });
      backBtn.style.display = 'block';
      loadHistory(hit.inst);
    }
  });

  // ── history load ──────────────────────────────────────────────────────────
  async function loadHistory(instId) {
    overlay.textContent = `Loading history for ${instId}…`;
    overlay.style.display = 'flex';
    try {
      const rows = await fetchHistory(instId);
      overlay.style.display = 'none';
      drawHistory(rows, instId);
    } catch(err) {
      overlay.textContent = 'History error: ' + err.message;
    }
  }

  // ── main refresh ──────────────────────────────────────────────────────────
  async function refresh() {
    try {
      const d = await fetchAll();
      lastData = d;
      renderPerpStrip(d);
      if (view === 'curve') {
        overlay.style.display = 'none';
        drawCurve(d);
      } else if (view === 'history' && selectedInst) {
        // history auto-refreshes its own fetch
      }
      tsLabel.textContent = 'Updated ' + new Date().toLocaleTimeString();
    } catch(err) {
      overlay.textContent = 'Error: ' + err.message;
      overlay.style.display = 'flex';
    }
  }

  // ── resize ────────────────────────────────────────────────────────────────
  const ro = new ResizeObserver(() => {
    if (lastData && view === 'curve') drawCurve(lastData);
  });
  ro.observe(body);
  ctx.onCleanup(() => ro.disconnect());

  // ── theme changes ─────────────────────────────────────────────────────────
  ctx.onThemeChange(() => { if (lastData) { renderPerpStrip(lastData); if (view==='curve') drawCurve(lastData); } });

  // ── cleanup ───────────────────────────────────────────────────────────────
  ctx.onCleanup(() => { if (refreshTimer) clearInterval(refreshTimer); });

  // ── boot ──────────────────────────────────────────────────────────────────
  overlay.style.display = 'flex';
  if (view === 'history' && selectedInst) {
    backBtn.style.display = 'block';
    await refresh();          // get spot for strip
    await loadHistory(selectedInst);
  } else {
    view = 'curve';
    await refresh();
  }

  refreshTimer = setInterval(refresh, 60_000);
}
