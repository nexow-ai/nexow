
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── persisted state ──────────────────────────────────────────────
  let underlying = ctx.state.underlying || 'BTC';
  let selectedContract = ctx.state.selectedContract || null;
  let showHistory = ctx.state.showHistory || false;

  // ── root layout ──────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    font-family: system-ui, sans-serif;
    background: ${colors.background};
    color: ${colors.text};
    height: 100%;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    font-size: 12px;
  `;

  ctx.mount.innerHTML = `
    <style>
      .hdr { display:flex; align-items:center; gap:6px; padding:6px 8px 4px; flex-shrink:0; }
      .coin-btn {
        padding:2px 8px; border-radius:4px; border:1px solid ${colors.grid};
        background:transparent; color:${colors.text}; cursor:pointer; font-size:11px;
      }
      .coin-btn.active { background:${colors.accent}; color:#fff; border-color:${colors.accent}; }
      .ts { margin-left:auto; color:${colors.grid}; font-size:10px; }
      .funding-badge {
        padding:2px 7px; border-radius:4px; font-size:11px; font-weight:600;
        background: ${dark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.06)'};
      }
      .top-prices {
        display:flex; gap:8px; padding:0 8px 4px; flex-shrink:0;
      }
      .price-card {
        flex:1; padding:5px 8px; border-radius:6px;
        background: ${dark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.04)'};
      }
      .price-label { font-size:10px; opacity:.6; margin-bottom:2px; }
      .price-val { font-size:16px; font-weight:700; }
      .premium-card {
        flex:1.2; padding:5px 8px; border-radius:6px; text-align:center;
        background: ${dark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.04)'};
      }
      .premium-label { font-size:10px; opacity:.6; margin-bottom:2px; }
      .premium-val { font-size:20px; font-weight:800; }
      .panels { flex:1; display:flex; min-height:0; }
      .curve-panel { flex:1; min-width:0; position:relative; }
      .hist-panel {
        width:0; overflow:hidden; transition:width .2s;
        border-left: 1px solid ${colors.grid};
        display:flex; flex-direction:column;
      }
      .hist-panel.open { width:45%; }
      .hist-title {
        padding:4px 8px; font-size:10px; font-weight:600; opacity:.6;
        flex-shrink:0; display:flex; align-items:center; gap:4px;
      }
      .close-btn {
        margin-left:auto; cursor:pointer; font-size:13px; opacity:.5;
        background:none; border:none; color:inherit; padding:0;
      }
      canvas { display:block; }
      .no-futures {
        padding:8px; font-size:11px; opacity:.6; text-align:center;
      }
    </style>

    <div class="hdr">
      <button class="coin-btn${underlying==='BTC'?' active':''}" data-coin="BTC">BTC</button>
      <button class="coin-btn${underlying==='ETH'?' active':''}" data-coin="ETH">ETH</button>
      <button class="coin-btn${underlying==='SOL'?' active':''}" data-coin="SOL">SOL</button>
      <span class="funding-badge" id="fund-badge">—</span>
      <span class="ts" id="ts">—</span>
    </div>

    <div class="top-prices">
      <div class="price-card">
        <div class="price-label">Spot</div>
        <div class="price-val" id="spot-val">—</div>
      </div>
      <div class="premium-card">
        <div class="premium-label">Perp premium (ann.)</div>
        <div class="premium-val" id="prem-val">—</div>
      </div>
      <div class="price-card">
        <div class="price-label">Perp mark</div>
        <div class="price-val" id="perp-val">—</div>
      </div>
    </div>

    <div class="panels">
      <div class="curve-panel">
        <canvas id="curve-canvas"></canvas>
      </div>
      <div class="hist-panel${showHistory?' open':''}" id="hist-panel">
        <div class="hist-title">
          <span id="hist-title-text">Basis history</span>
          <button class="close-btn" id="close-hist">✕</button>
        </div>
        <canvas id="hist-canvas"></canvas>
      </div>
    </div>
  `;

  // ── element refs ─────────────────────────────────────────────────
  const spotEl    = ctx.mount.querySelector('#spot-val');
  const perpEl    = ctx.mount.querySelector('#perp-val');
  const premEl    = ctx.mount.querySelector('#prem-val');
  const fundEl    = ctx.mount.querySelector('#fund-badge');
  const tsEl      = ctx.mount.querySelector('#ts');
  const curveCanvas = ctx.mount.querySelector('#curve-canvas');
  const histCanvas  = ctx.mount.querySelector('#hist-canvas');
  const histPanel   = ctx.mount.querySelector('#hist-panel');
  const histTitleEl = ctx.mount.querySelector('#hist-title-text');
  const closeBtn    = ctx.mount.querySelector('#close-hist');

  // ── coin-btn clicks ───────────────────────────────────────────────
  ctx.mount.querySelectorAll('.coin-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      underlying = btn.dataset.coin;
      selectedContract = null;
      showHistory = false;
      histPanel.classList.remove('open');
      ctx.setState({ underlying, selectedContract: null, showHistory: false });
      ctx.mount.querySelectorAll('.coin-btn').forEach(b =>
        b.classList.toggle('active', b.dataset.coin === underlying));
      refresh();
    });
  });

  closeBtn.addEventListener('click', () => {
    showHistory = false;
    histPanel.classList.remove('open');
    ctx.setState({ showHistory: false, selectedContract: null });
    selectedContract = null;
  });

  // ── helpers ───────────────────────────────────────────────────────
  const fmt = (n, dp=2) => n == null ? '—' : n.toLocaleString(undefined, { minimumFractionDigits:dp, maximumFractionDigits:dp });
  const fmtPct = (n, dp=2) => n == null ? '—' : (n>=0?'+':'')+n.toFixed(dp)+'%';

  function parseDateFromCode(code) {
    // e.g. BTC-USD-250627 → 2025-06-27
    const m = code.match(/(\d{6})$/);
    if (!m) return null;
    const s = m[1];
    const y = 2000 + parseInt(s.slice(0,2));
    const mo = parseInt(s.slice(2,4)) - 1;
    const d = parseInt(s.slice(4,6));
    return new Date(Date.UTC(y, mo, d, 8, 0, 0)); // OKX expires 08:00 UTC
  }

  function annPrem(px, ref, daysLeft) {
    if (!px || !ref || daysLeft <= 0) return null;
    return ((px/ref - 1) / daysLeft * 365) * 100;
  }

  // ── canvas sizing ─────────────────────────────────────────────────
  function sizeCurveCanvas() {
    const panel = curveCanvas.parentElement;
    curveCanvas.width  = panel.clientWidth  || 200;
    curveCanvas.height = panel.clientHeight || 200;
  }
  function sizeHistCanvas() {
    const panel = histCanvas.parentElement;
    histCanvas.width  = Math.max(panel.clientWidth  - 2, 10);
    histCanvas.height = Math.max(panel.clientHeight - 30, 10);
  }

  // ── CURVE DRAWING ─────────────────────────────────────────────────
  function drawCurve(points) {
    sizeCurveCanvas();
    const W = curveCanvas.width, H = curveCanvas.height;
    const cx = curveCanvas.getContext('2d');
    cx.clearRect(0,0,W,H);

    if (!points.length) {
      cx.fillStyle = colors.text;
      cx.globalAlpha = .4;
      cx.font = '11px system-ui';
      cx.textAlign = 'center';
      cx.fillText('No data', W/2, H/2);
      cx.globalAlpha = 1;
      return;
    }

    const PAD = { t:14, r:10, b:36, l:46 };
    const W2 = W - PAD.l - PAD.r;
    const H2 = H - PAD.t - PAD.b;

    // x: days to expiry  (perp = 0)
    // y: ann premium %
    const xs = points.map(p=>p.days);
    const ys = points.map(p=>p.ann);
    const minX = 0, maxX = Math.max(...xs, 1);
    const rawMinY = Math.min(...ys), rawMaxY = Math.max(...ys);
    const padY = Math.max((rawMaxY-rawMinY)*0.25, 0.5);
    const minY = rawMinY - padY, maxY = rawMaxY + padY;

    const px = d => PAD.l + (d - minX)/(maxX - minX || 1) * W2;
    const py = v => PAD.t + H2 - (v - minY)/(maxY - minY) * H2;

    // grid + axes
    cx.strokeStyle = colors.grid;
    cx.lineWidth = .5;
    cx.globalAlpha = .4;
    // horizontal grid lines
    const yTicks = 4;
    for (let i=0; i<=yTicks; i++) {
      const v = minY + i*(maxY-minY)/yTicks;
      const y = py(v);
      cx.beginPath(); cx.moveTo(PAD.l, y); cx.lineTo(W-PAD.r, y); cx.stroke();
      cx.fillStyle = colors.text;
      cx.font = '9px system-ui';
      cx.textAlign = 'right';
      cx.globalAlpha = .6;
      cx.fillText(fmtPct(v,1), PAD.l-3, y+3);
      cx.globalAlpha = .4;
    }
    // zero line
    if (minY < 0 && maxY > 0) {
      const y0 = py(0);
      cx.strokeStyle = colors.grid;
      cx.lineWidth = 1;
      cx.globalAlpha = .7;
      cx.setLineDash([3,3]);
      cx.beginPath(); cx.moveTo(PAD.l, y0); cx.lineTo(W-PAD.r, y0); cx.stroke();
      cx.setLineDash([]);
    }
    cx.globalAlpha = 1;

    // gradient fill under curve
    const sorted = [...points].sort((a,b)=>a.days-b.days);
    const grad = cx.createLinearGradient(0, PAD.t, 0, H-PAD.b);
    const topCol = sorted[sorted.length-1]?.ann >= 0 ? colors.up : colors.down;
    grad.addColorStop(0, topCol+'55');
    grad.addColorStop(1, topCol+'00');
    cx.beginPath();
    cx.moveTo(px(sorted[0].days), py(sorted[0].ann));
    for (let i=1; i<sorted.length; i++) cx.lineTo(px(sorted[i].days), py(sorted[i].ann));
    cx.lineTo(px(sorted[sorted.length-1].days), H-PAD.b);
    cx.lineTo(px(sorted[0].days), H-PAD.b);
    cx.closePath();
    cx.fillStyle = grad;
    cx.fill();

    // curve line — colour per segment (contango vs backwardation vs perp)
    for (let i=1; i<sorted.length; i++) {
      const a = sorted[i-1], b = sorted[i];
      // contango: ann > 0 → up color; backwardation: ann < 0 → down color
      const midAnn = (a.ann + b.ann)/2;
      cx.beginPath();
      cx.moveTo(px(a.days), py(a.ann));
      cx.lineTo(px(b.days), py(b.ann));
      cx.strokeStyle = midAnn >= 0 ? colors.up : colors.down;
      cx.lineWidth = 2;
      cx.globalAlpha = 1;
      cx.stroke();
    }

    // ── label layout: avoid collisions ───────────────────────────────
    // build label positions, then nudge vertically if they overlap
    const labelPoints = sorted.map(p => ({
      px: px(p.days),
      py: py(p.ann),
      label: p.label || String(p.days)+'d',
      ann: p.ann,
      days: p.days,
      isPerp: p.isPerp,
      orig: p,
    }));

    // assign each label a default position (above the dot)
    const LABEL_H = 11, DOT_R = 4, GAP = 3;
    let placements = labelPoints.map(lp => ({
      ...lp,
      ly: lp.py - DOT_R - GAP - LABEL_H,
    }));

    // nudge overlapping labels: sort by x, then push vertically
    placements.sort((a,b)=>a.px-b.px);
    // simple greedy collision resolution (1 pass)
    cx.font = '9px system-ui';
    for (let i=1; i<placements.length; i++) {
      const prev = placements[i-1];
      const cur  = placements[i];
      const prevW = cx.measureText(prev.label).width;
      const curW  = cx.measureText(cur.label).width;
      const xOverlap = cur.px - prev.px < (prevW/2 + curW/2 + 4);
      if (xOverlap) {
        // alternate above/below
        if (i%2===1) {
          cur.ly = cur.py + DOT_R + GAP;
        } else {
          cur.ly = cur.py - DOT_R - GAP - LABEL_H;
        }
      }
    }
    // clamp to canvas
    placements.forEach(lp => {
      lp.ly = Math.max(PAD.t, Math.min(H - PAD.b - LABEL_H, lp.ly));
    });

    // draw dots and labels
    placements.forEach(lp => {
      const col = lp.ann >= 0 ? colors.up : colors.down;
      const isSelected = !lp.isPerp && selectedContract === lp.orig.instId;

      // dot
      cx.beginPath();
      cx.arc(lp.px, lp.py, lp.isPerp ? 5 : isSelected ? 5 : 3.5, 0, Math.PI*2);
      cx.fillStyle = lp.isPerp ? colors.accent : col;
      cx.globalAlpha = 1;
      cx.fill();
      if (isSelected) {
        cx.strokeStyle = colors.text;
        cx.lineWidth = 1.5;
        cx.stroke();
      }

      // label
      const w = cx.measureText(lp.label).width;
      cx.fillStyle = dark ? 'rgba(0,0,0,0.65)' : 'rgba(255,255,255,0.75)';
      cx.fillRect(lp.px - w/2 - 2, lp.ly - 1, w + 4, LABEL_H + 2);
      cx.fillStyle = lp.isPerp ? colors.accent : col;
      cx.font = `${lp.isPerp?'bold ':''} 9px system-ui`;
      cx.textAlign = 'center';
      cx.fillText(lp.label, lp.px, lp.ly + LABEL_H - 2);
    });

    // x-axis label
    cx.fillStyle = colors.text;
    cx.globalAlpha = .5;
    cx.font = '9px system-ui';
    cx.textAlign = 'center';
    cx.fillText('Days to expiry', PAD.l + W2/2, H - 4);
    cx.globalAlpha = 1;

    // hit targets for clicking
    curveCanvas._hitTargets = sorted.map(p => ({
      x: px(p.days), y: py(p.ann),
      r: 8, instId: p.instId, isPerp: p.isPerp,
    }));
  }

  // ── canvas click handler ──────────────────────────────────────────
  curveCanvas.addEventListener('click', e => {
    const rect = curveCanvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const targets = curveCanvas._hitTargets || [];
    for (const t of targets) {
      const dx = mx-t.x, dy = my-t.y;
      if (Math.sqrt(dx*dx+dy*dy) <= t.r && !t.isPerp) {
        selectedContract = t.instId;
        showHistory = true;
        ctx.setState({ selectedContract, showHistory: true });
        histPanel.classList.add('open');
        sizeHistCanvas();
        loadHistory();
        return;
      }
    }
  });

  // ── HISTORY DRAWING ───────────────────────────────────────────────
  function drawHistory(rows, futLabel) {
    sizeHistCanvas();
    const W = histCanvas.width, H = histCanvas.height;
    const cx2 = histCanvas.getContext('2d');
    cx2.clearRect(0,0,W,H);

    if (!rows || !rows.length) {
      cx2.fillStyle = colors.text;
      cx2.globalAlpha = .4;
      cx2.font = '11px system-ui';
      cx2.textAlign = 'center';
      cx2.fillText('No history data', W/2, H/2);
      cx2.globalAlpha = 1;
      return;
    }

    histTitleEl.textContent = futLabel ? `Basis: ${futLabel}` : 'Basis history';

    const PAD = { t:8, r:10, b:28, l:42 };
    const W2 = W - PAD.l - PAD.r;
    const H2 = H - PAD.t - PAD.b;

    // rows: { ts, ann, price }
    const annVals = rows.map(r=>r.ann);
    const priceVals = rows.map(r=>r.price);
    const minAnn = Math.min(...annVals), maxAnn = Math.max(...annVals);
    const minP = Math.min(...priceVals), maxP = Math.max(...priceVals);
    const padA = Math.max((maxAnn-minAnn)*0.15, 0.3);
    const padP = (maxP-minP)*0.1 || 1;
    const yA0 = minAnn-padA, yA1 = maxAnn+padA;
    const yP0 = minP-padP, yP1 = maxP+padP;

    const n = rows.length;
    const px = i => PAD.l + (i/(n-1||1))*W2;
    const pyA = v => PAD.t + H2 - (v-yA0)/(yA1-yA0)*H2;
    const pyP = v => PAD.t + H2 - (v-yP0)/(yP1-yP0)*H2;

    // grid
    cx2.strokeStyle = colors.grid;
    cx2.lineWidth = .5;
    cx2.globalAlpha = .35;
    for (let i=0; i<=3; i++) {
      const y = PAD.t + i*(H2/3);
      cx2.beginPath(); cx2.moveTo(PAD.l,y); cx2.lineTo(W-PAD.r,y); cx2.stroke();
    }
    cx2.globalAlpha = 1;

    // price line (faint, secondary axis implied)
    cx2.beginPath();
    rows.forEach((r,i) => {
      if (i===0) cx2.moveTo(px(i), pyP(r.price));
      else cx2.lineTo(px(i), pyP(r.price));
    });
    cx2.strokeStyle = colors.text;
    cx2.lineWidth = 1;
    cx2.globalAlpha = .2;
    cx2.stroke();
    cx2.globalAlpha = 1;

    // ann basis fill
    const grad2 = cx2.createLinearGradient(0, PAD.t, 0, H-PAD.b);
    const baseCol = (annVals[annVals.length-1] || 0) >= 0 ? colors.up : colors.down;
    grad2.addColorStop(0, baseCol+'66');
    grad2.addColorStop(1, baseCol+'00');
    cx2.beginPath();
    rows.forEach((r,i) => {
      if (i===0) cx2.moveTo(px(i), pyA(r.ann));
      else cx2.lineTo(px(i), pyA(r.ann));
    });
    cx2.lineTo(px(n-1), H-PAD.b);
    cx2.lineTo(px(0), H-PAD.b);
    cx2.closePath();
    cx2.fillStyle = grad2;
    cx2.fill();

    // ann basis line — colour per segment
    for (let i=1; i<rows.length; i++) {
      const a = rows[i-1], b = rows[i];
      const midAnn = (a.ann + b.ann)/2;
      cx2.beginPath();
      cx2.moveTo(px(i-1), pyA(a.ann));
      cx2.lineTo(px(i), pyA(b.ann));
      cx2.strokeStyle = midAnn >= 0 ? colors.up : colors.down;
      cx2.lineWidth = 1.5;
      cx2.stroke();
    }

    // y-axis labels (ann)
    cx2.fillStyle = colors.text;
    cx2.font = '9px system-ui';
    cx2.textAlign = 'right';
    cx2.globalAlpha = .6;
    for (let i=0; i<=3; i++) {
      const v = yA0 + i*(yA1-yA0)/3;
      cx2.fillText(fmtPct(v,1), PAD.l-3, pyA(v)+3);
    }

    // x-axis: first/last date
    cx2.textAlign = 'left';
    cx2.fillText(rows[0].dateStr || '', PAD.l, H-4);
    cx2.textAlign = 'right';
    cx2.fillText(rows[n-1].dateStr || '', W-PAD.r, H-4);
    cx2.globalAlpha = 1;
  }

  // ── data fetching ─────────────────────────────────────────────────
  let curvePoints = [];
  let spotPrice = null;
  let historyLoaded = false;

  async function loadHistory() {
    if (!selectedContract) return;
    histTitleEl.textContent = 'Loading…';
    drawHistory([], null);

    const now = Date.now();
    const ago30 = now - 30*24*3600*1000;
    const spotInst = underlying + '-USDT';
    const futLabel = selectedContract;

    // fetch spot candles and futures candles in parallel
    const [spotRes, futRes] = await Promise.all([
      ctx.data.http({ url: `https://www.okx.com/api/v5/market/index-candles?instId=${underlying}-USDT&bar=1D&limit=30` }),
      ctx.data.http({ url: `https://www.okx.com/api/v5/market/candles?instId=${selectedContract}&bar=1D&limit=30` }),
    ]);

    if (spotRes.status !== 200 || futRes.status !== 200) {
      histTitleEl.textContent = 'History error';
      return;
    }

    const spotCandles = spotRes.data?.data || [];
    const futCandles  = futRes.data?.data  || [];

    // build a map ts→spotClose
    const spotMap = {};
    spotCandles.forEach(c => {
      const day = new Date(parseInt(c[0])).toISOString().slice(0,10);
      spotMap[day] = parseFloat(c[4]);
    });

    const rows = [];
    futCandles.forEach(c => {
      const ts = parseInt(c[0]);
      const day = new Date(ts).toISOString().slice(0,10);
      const futClose = parseFloat(c[4]);
      const sp = spotMap[day];
      if (!sp || !futClose) return;
      const expiry = parseDateFromCode(selectedContract);
      const daysLeft = expiry ? Math.max((expiry - new Date(ts))/(1000*3600*24), 0.5) : null;
      const ann = daysLeft ? annPrem(futClose, sp, daysLeft) : null;
      if (ann === null) return;
      const dateStr = day.slice(5); // MM-DD
      rows.push({ ts, ann, price: sp, dateStr });
    });
    rows.sort((a,b)=>a.ts-b.ts);

    historyLoaded = true;
    drawHistory(rows, futLabel.split('-').slice(-1)[0]);
  }

  async function refresh() {
    const spotInst = underlying + '-USDT';
    const perpInst  = underlying + '-USDT-SWAP';

    try {
      const [spotRes, perpMarkRes, perpTickRes, instrRes] = await Promise.all([
        ctx.data.http({ url: `https://www.okx.com/api/v5/market/ticker?instId=${spotInst}` }),
        ctx.data.http({ url: `https://www.okx.com/api/v5/public/mark-price?instType=SWAP&instId=${perpInst}` }),
        ctx.data.http({ url: `https://www.okx.com/api/v5/market/ticker?instId=${perpInst}` }),
        ctx.data.http({ url: `https://www.okx.com/api/v5/public/instruments?instType=FUTURES&uly=${underlying}-USD` }),
      ]);

      // spot
      spotPrice = parseFloat(spotRes.data?.data?.[0]?.last) || null;
      if (spotPrice) spotEl.textContent = '$' + fmt(spotPrice, spotPrice > 100 ? 0 : 2);
      else spotEl.textContent = '—';

      // perp mark
      const perpMark = parseFloat(perpMarkRes.data?.data?.[0]?.markPx) || null;
      if (perpMark) perpEl.textContent = '$' + fmt(perpMark, perpMark > 100 ? 0 : 2);
      else perpEl.textContent = '—';

      // perp premium
      const perpAnn = annPrem(perpMark, spotPrice, 1/24); // ~1hr
      // perp premium over spot annualised — use simple ratio
      const perpAnnSimple = spotPrice && perpMark ? ((perpMark/spotPrice - 1) * 365 * 100) : null;
      if (perpAnnSimple !== null) {
        premEl.textContent = fmtPct(perpAnnSimple, 2);
        premEl.style.color = perpAnnSimple >= 0 ? colors.up : colors.down;
      }

      // funding rate
      const fundingRes = await ctx.data.http({ url: `https://www.okx.com/api/v5/public/funding-rate?instId=${perpInst}` });
      const fr8h = parseFloat(fundingRes.data?.data?.[0]?.fundingRate);
      if (!isNaN(fr8h)) {
        const frAnn = fr8h * 3 * 365 * 100;
        fundEl.textContent = `Funding ${fmtPct(fr8h*100,4)}/8h (${fmtPct(frAnn,1)}/yr)`;
        fundEl.style.color = fr8h >= 0 ? colors.up : colors.down;
      }

      // timestamp
      tsEl.textContent = 'Updated ' + new Date().toLocaleTimeString();

      // futures instruments
      const instrs = instrRes.data?.data || [];
      const now = Date.now();

      const futPoints = instrs
        .filter(i => i.state === 'live')
        .map(i => {
          const expiry = parseInt(i.expTime);
          const daysLeft = (expiry - now) / (1000*3600*24);
          if (daysLeft < 0) return null;
          return {
            instId: i.instId,
            expiry,
            daysLeft,
            label: i.alias?.toUpperCase() || i.instId.split('-').slice(-1)[0],
          };
        })
        .filter(Boolean);

      // fetch mark prices for all futures
      let futPrices = {};
      if (futPoints.length) {
        const markReqs = futPoints.map(fp =>
          ctx.data.http({ url: `https://www.okx.com/api/v5/public/mark-price?instType=FUTURES&instId=${fp.instId}` })
        );
        const markResps = await Promise.all(markReqs);
        markResps.forEach((r, idx) => {
          const mp = parseFloat(r.data?.data?.[0]?.markPx);
          if (!isNaN(mp)) futPrices[futPoints[idx].instId] = mp;
        });
      }

      // build curve points
      curvePoints = [];

      // perp at day 0
      if (perpMark && spotPrice) {
        curvePoints.push({
          days: 0,
          ann: perpAnnSimple,
          label: 'PERP',
          instId: perpInst,
          isPerp: true,
        });
      }

      futPoints.forEach(fp => {
        const mp = futPrices[fp.instId];
        if (!mp || !spotPrice) return;
        const ann = annPrem(mp, spotPrice, fp.daysLeft);
        if (ann === null) return;
        curvePoints.push({
          days: Math.round(fp.daysLeft),
          ann,
          label: fp.label,
          instId: fp.instId,
          isPerp: false,
        });
      });

      if (!futPoints.length && instrs.length === 0) {
        // no dated futures at all — show a note
        const noteEl = ctx.mount.querySelector('#no-futures-note') || (() => {
          const el = document.createElement('div');
          el.id = 'no-futures-note';
          el.className = 'no-futures';
          el.textContent = `No dated ${underlying} futures listed on OKX — showing perp only.`;
          ctx.mount.querySelector('.panels').before(el);
          return el;
        })();
        noteEl.style.display = '';
      } else {
        const noteEl = ctx.mount.querySelector('#no-futures-note');
        if (noteEl) noteEl.style.display = 'none';
      }

      drawCurve(curvePoints);

      // if history panel is open, refresh it
      if (showHistory && selectedContract) loadHistory();

    } catch(e) {
      tsEl.textContent = 'Error: ' + e.message;
    }
  }

  // ── resize observer ───────────────────────────────────────────────
  const ro = new ResizeObserver(() => {
    drawCurve(curvePoints);
    if (showHistory) {
      sizeHistCanvas();
      // don't re-fetch, just resize canvas (data stays)
    }
  });
  ro.observe(ctx.mount);
  ctx.onCleanup(() => ro.disconnect());

  // ── initial draw + polling ────────────────────────────────────────
  spotEl.textContent = '…';
  perpEl.textContent = '…';
  premEl.textContent = '…';

  await refresh();

  if (showHistory && selectedContract) {
    histPanel.classList.add('open');
    sizeHistCanvas();
    await loadHistory();
  }

  const timer = setInterval(refresh, 60_000);
  ctx.onCleanup(() => clearInterval(timer));
}
