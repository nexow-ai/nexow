
export async function render(ctx) {
  const { colors, dark } = ctx.theme;
  const UNDERLYINGS = ['BTC', 'ETH', 'SOL'];

  // ── restore persisted state ─────────────────────────────────────────────
  let currentUly    = ctx.state.underlying || 'BTC';
  let selectedInst  = ctx.state.selectedInst || null;
  let view          = ctx.state.view || 'curve'; // 'curve' | 'history'

  // ── root layout ─────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};display:flex;flex-direction:column;height:100%;overflow:hidden;box-sizing:border-box;`;

  const header = document.createElement('div');
  header.style.cssText = `display:flex;align-items:center;gap:8px;padding:10px 14px 6px;flex-shrink:0;flex-wrap:wrap;`;

  // underlying switcher
  const tabGroup = document.createElement('div');
  tabGroup.style.cssText = `display:flex;gap:4px;`;
  UNDERLYINGS.forEach(u => {
    const btn = document.createElement('button');
    btn.textContent = u;
    btn.dataset.uly = u;
    btn.style.cssText = `padding:4px 12px;border-radius:6px;border:1px solid ${colors.grid};cursor:pointer;font-size:13px;font-weight:600;transition:background .15s;background:${u===currentUly?colors.accent:'transparent'};color:${u===currentUly?'#fff':colors.text};`;
    btn.onclick = () => {
      if (u === currentUly) return;
      currentUly = u;
      selectedInst = null;
      view = 'curve';
      ctx.setState({ underlying: u, selectedInst: null, view: 'curve' });
      updateTabStyles();
      refresh();
    };
    tabGroup.appendChild(btn);
  });
  function updateTabStyles() {
    tabGroup.querySelectorAll('button').forEach(b => {
      const active = b.dataset.uly === currentUly;
      b.style.background = active ? colors.accent : 'transparent';
      b.style.color       = active ? '#fff' : colors.text;
    });
  }

  // back button (hidden when on curve view)
  const backBtn = document.createElement('button');
  backBtn.textContent = '← Curve';
  backBtn.style.cssText = `padding:4px 12px;border-radius:6px;border:1px solid ${colors.grid};cursor:pointer;font-size:13px;background:transparent;color:${colors.text};display:none;`;
  backBtn.onclick = () => {
    view = 'curve'; selectedInst = null;
    ctx.setState({ view: 'curve', selectedInst: null });
    backBtn.style.display = 'none';
    mainArea.innerHTML = '';
    renderCurveView();
  };

  // spacer + timestamp
  const spacer = document.createElement('div'); spacer.style.flex = '1';
  const tsEl   = document.createElement('span');
  tsEl.style.cssText = `font-size:11px;color:${colors.grid};`;

  header.appendChild(tabGroup);
  header.appendChild(backBtn);
  header.appendChild(spacer);
  header.appendChild(tsEl);

  const mainArea = document.createElement('div');
  mainArea.style.cssText = `flex:1;min-height:0;position:relative;overflow:hidden;`;

  ctx.mount.appendChild(header);
  ctx.mount.appendChild(mainArea);

  // ── loading placeholder ─────────────────────────────────────────────────
  function showLoading(msg = 'Loading…') {
    mainArea.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;height:100%;color:${colors.grid};font-size:14px;">${msg}</div>`;
  }
  function showError(msg) {
    mainArea.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;height:100%;color:${colors.down};font-size:13px;padding:20px;text-align:center;">${msg}</div>`;
  }

  // ── helpers ─────────────────────────────────────────────────────────────
  function daysToExpiry(expStr) {
    // expStr = "YYYYMMDD"
    const y = +expStr.slice(0,4), m = +expStr.slice(4,6)-1, d = +expStr.slice(6,8);
    return (Date.UTC(y,m,d) - Date.now()) / 86400000;
  }
  function annualisedBasis(futPx, spotPx, days) {
    if (!spotPx || !futPx || days <= 0) return null;
    return ((futPx / spotPx) - 1) * (365 / days) * 100;
  }
  function fmtPx(n)   { return n == null ? '—' : n >= 1000 ? n.toLocaleString('en',{maximumFractionDigits:1}) : n.toPrecision(5); }
  function fmtPct(n)  { return n == null ? '—' : (n >= 0 ? '+' : '') + n.toFixed(2) + '%'; }
  function fmtTime(d) { return d.toLocaleTimeString('en',{hour:'2-digit',minute:'2-digit',second:'2-digit'}); }

  // ── data fetch ──────────────────────────────────────────────────────────
  async function fetchAll() {
    const uly    = currentUly;
    const settle = (uly === 'BTC' || uly === 'ETH') ? 'USD' : 'USDT';
    const qUly   = `${uly}-${settle}`;
    const spotId = `${uly}-USDT`;
    const perpId = `${uly}-${settle}-SWAP`;

    // spot
    const [spotR, perpMarkR, perpFundR, instR] = await Promise.all([
      ctx.data.http({ url: `https://www.okx.com/api/v5/market/ticker?instId=${spotId}`, cacheSeconds: 0 }),
      ctx.data.http({ url: `https://www.okx.com/api/v5/public/mark-price?instType=SWAP&instId=${perpId}`, cacheSeconds: 0 }),
      ctx.data.http({ url: `https://www.okx.com/api/v5/public/funding-rate?instId=${perpId}`, cacheSeconds: 0 }),
      ctx.data.http({ url: `https://www.okx.com/api/v5/public/instruments?instType=FUTURES&uly=${qUly}`, cacheSeconds: 0 }),
    ]);

    if (spotR.status !== 200) throw new Error(`Spot fetch failed (${spotR.status})`);

    const spotPx  = parseFloat(spotR.data?.data?.[0]?.last);
    const markPx  = parseFloat(perpMarkR.data?.data?.[0]?.markPx);
    const fundRaw = parseFloat(perpFundR.data?.data?.[0]?.fundingRate);
    const fundAnn = isNaN(fundRaw) ? null : fundRaw * 3 * 365 * 100; // 8h × 3 × 365

    // filter & sort dated futures
    const instruments = (instR.data?.data || []).filter(i => i.state === 'live');
    const noFutures   = instruments.length === 0;

    // fetch last prices for each future in parallel (batch)
    let futurePoints = [];
    if (!noFutures) {
      const priceResults = await Promise.all(
        instruments.map(i =>
          ctx.data.http({ url: `https://www.okx.com/api/v5/market/ticker?instId=${i.instId}`, cacheSeconds: 0 })
        )
      );
      futurePoints = instruments.map((inst, idx) => {
        const px   = parseFloat(priceResults[idx].data?.data?.[0]?.last);
        const days = daysToExpiry(inst.expTime?.slice(0,8) || inst.instId.slice(-6));
        const basis= annualisedBasis(px, spotPx, days);
        return { instId: inst.instId, expTime: inst.expTime, days, px, basis };
      }).filter(p => p.days > 0 && p.basis != null)
        .sort((a, b) => a.days - b.days);
    }

    // perp point (day=0 placeholder for axis; we plot at a tiny offset)
    const perpBasis = annualisedBasis(markPx, spotPx, 365/365); // same day = annualised directly
    const perpPoint = { instId: perpId, days: 0, px: markPx, basis: (markPx/spotPx - 1)*100*365 };

    return { spotPx, markPx, fundRaw, fundAnn, futurePoints, perpPoint, noFutures, uly };
  }

  // ── CURVE VIEW ──────────────────────────────────────────────────────────
  async function renderCurveView() {
    backBtn.style.display = 'none';
    showLoading('Fetching curve data…');
    let d;
    try { d = await fetchAll(); } catch(e) { showError(e.message); return; }

    tsEl.textContent = 'Updated ' + fmtTime(new Date());

    mainArea.innerHTML = '';

    // top stats bar
    const stats = document.createElement('div');
    stats.style.cssText = `display:flex;gap:16px;padding:6px 14px 4px;flex-wrap:wrap;flex-shrink:0;`;

    const perpBasisAnn = d.perpPoint.basis;
    const basisColor   = perpBasisAnn >= 0 ? colors.up : colors.down;

    function statBlock(label, val, valColor) {
      const el = document.createElement('div');
      el.style.cssText = `display:flex;flex-direction:column;align-items:flex-start;`;
      el.innerHTML = `<span style="font-size:10px;color:${colors.grid};text-transform:uppercase;letter-spacing:.05em;">${label}</span><span style="font-size:17px;font-weight:700;color:${valColor||colors.text};">${val}</span>`;
      return el;
    }

    stats.appendChild(statBlock(`${d.uly} Spot`, fmtPx(d.spotPx)));
    stats.appendChild(statBlock('Perp Mark', fmtPx(d.markPx)));
    stats.appendChild(statBlock('Perp Basis Ann.', fmtPct(perpBasisAnn), basisColor));
    stats.appendChild(statBlock('Funding Ann.', d.fundAnn == null ? '—' : fmtPct(d.fundAnn), d.fundAnn >= 0 ? colors.up : colors.down));

    if (d.noFutures) {
      mainArea.appendChild(stats);
      mainArea.appendChild((() => {
        const el = document.createElement('div');
        el.style.cssText = `padding:20px 14px;font-size:13px;color:${colors.grid};`;
        el.textContent = `No dated ${d.uly}-USD futures currently listed on OKX. Showing perp data only.`;
        return el;
      })());
    } else {
      mainArea.appendChild(stats);
      drawCurveCanvas(d);
    }
  }

  function drawCurveCanvas(d) {
    const wrap = document.createElement('div');
    wrap.style.cssText = `flex:1;position:relative;width:100%;height:calc(100% - 56px);`;
    mainArea.appendChild(wrap);

    const canvas = document.createElement('canvas');
    wrap.appendChild(canvas);

    const tooltip = document.createElement('div');
    tooltip.style.cssText = `position:absolute;pointer-events:none;display:none;background:${dark?'#1e2130':'#fff'};border:1px solid ${colors.grid};border-radius:6px;padding:6px 10px;font-size:12px;color:${colors.text};white-space:nowrap;z-index:10;`;
    wrap.appendChild(tooltip);

    const allPts = [d.perpPoint, ...d.futurePoints];
    const ro = new ResizeObserver(() => drawChart(canvas, wrap, allPts, d, tooltip));
    ro.observe(wrap);
    ctx.onCleanup(() => ro.disconnect());
    drawChart(canvas, wrap, allPts, d, tooltip);
  }

  function drawChart(canvas, wrap, allPts, d, tooltip) {
    const W = wrap.clientWidth, H = wrap.clientHeight;
    if (!W || !H) return;
    canvas.width = W; canvas.height = H;
    const ctx2 = canvas.getContext('2d');
    const PAD = { t: 20, r: 30, b: 40, l: 56 };
    const cw = W - PAD.l - PAD.r, ch = H - PAD.t - PAD.b;

    // scales
    const maxDays  = Math.max(...allPts.map(p => p.days), 1);
    const basisVals= allPts.map(p => p.basis).filter(b => b != null);
    let   minB     = Math.min(...basisVals), maxB = Math.max(...basisVals);
    const pad      = (maxB - minB) * 0.2 || 1;
    minB -= pad; maxB += pad;

    function xOf(days) { return PAD.l + (days / maxDays) * cw; }
    function yOf(b)    { return PAD.t + (1 - (b - minB)/(maxB - minB)) * ch; }

    // zero line
    ctx2.strokeStyle = colors.grid + '88';
    ctx2.lineWidth   = 1;
    ctx2.setLineDash([4, 4]);
    const y0 = yOf(0);
    if (y0 >= PAD.t && y0 <= PAD.t + ch) {
      ctx2.beginPath(); ctx2.moveTo(PAD.l, y0); ctx2.lineTo(PAD.l + cw, y0); ctx2.stroke();
    }
    ctx2.setLineDash([]);

    // curve fill
    ctx2.beginPath();
    allPts.forEach((p, i) => {
      const x = xOf(p.days), y = yOf(p.basis);
      i === 0 ? ctx2.moveTo(x, y) : ctx2.lineTo(x, y);
    });
    ctx2.lineTo(xOf(allPts[allPts.length-1].days), PAD.t + ch);
    ctx2.lineTo(xOf(allPts[0].days), PAD.t + ch);
    ctx2.closePath();
    const grad = ctx2.createLinearGradient(0, PAD.t, 0, PAD.t + ch);
    grad.addColorStop(0, colors.up + '44');
    grad.addColorStop(1, colors.up + '00');
    ctx2.fillStyle = grad;
    ctx2.fill();

    // curve line
    ctx2.beginPath();
    allPts.forEach((p, i) => {
      const x = xOf(p.days), y = yOf(p.basis);
      i === 0 ? ctx2.moveTo(x, y) : ctx2.lineTo(x, y);
    });
    ctx2.strokeStyle = colors.accent;
    ctx2.lineWidth   = 2;
    ctx2.stroke();

    // axes
    ctx2.strokeStyle = colors.grid;
    ctx2.lineWidth   = 1;
    ctx2.beginPath(); ctx2.moveTo(PAD.l, PAD.t); ctx2.lineTo(PAD.l, PAD.t+ch); ctx2.lineTo(PAD.l+cw, PAD.t+ch); ctx2.stroke();

    // y ticks
    ctx2.fillStyle  = colors.grid;
    ctx2.font       = '10px system-ui,sans-serif';
    ctx2.textAlign  = 'right';
    const nTicks = 5;
    for (let i = 0; i <= nTicks; i++) {
      const b = minB + (maxB - minB) * i / nTicks;
      const y = yOf(b);
      ctx2.fillText((b >= 0 ? '+' : '') + b.toFixed(1) + '%', PAD.l - 4, y + 3);
      ctx2.strokeStyle = colors.grid + '33'; ctx2.beginPath(); ctx2.moveTo(PAD.l, y); ctx2.lineTo(PAD.l+cw, y); ctx2.stroke();
    }

    // x ticks
    ctx2.textAlign  = 'center';
    ctx2.fillStyle  = colors.grid;
    const xTickPts  = allPts;
    xTickPts.forEach(p => {
      const x = xOf(p.days);
      const label = p.days === 0 ? 'Perp' : Math.round(p.days) + 'd';
      ctx2.fillText(label, x, PAD.t + ch + 16);
    });

    // dots
    allPts.forEach(p => {
      const x = xOf(p.days), y = yOf(p.basis);
      const col = p.basis >= 0 ? colors.up : colors.down;
      ctx2.beginPath(); ctx2.arc(x, y, p.instId === selectedInst ? 7 : 5, 0, Math.PI*2);
      ctx2.fillStyle = col; ctx2.fill();
      ctx2.strokeStyle = colors.background; ctx2.lineWidth = 1.5; ctx2.stroke();
    });

    // y-axis label
    ctx2.save(); ctx2.translate(13, PAD.t + ch/2); ctx2.rotate(-Math.PI/2);
    ctx2.fillStyle = colors.grid; ctx2.font = '10px system-ui,sans-serif'; ctx2.textAlign = 'center';
    ctx2.fillText('Ann. basis %', 0, 0);
    ctx2.restore();

    // ── interactivity ──────────────────────────────────────────────────────
    canvas.style.cursor = 'crosshair';
    const hitRadius = 12;

    function findNearest(mx, my) {
      let best = null, bestD = Infinity;
      allPts.forEach(p => {
        const dx = mx - xOf(p.days), dy = my - yOf(p.basis);
        const dist = Math.sqrt(dx*dx + dy*dy);
        if (dist < bestD) { bestD = dist; best = p; }
      });
      return bestD < hitRadius ? best : null;
    }

    canvas.onmousemove = e => {
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left, my = e.clientY - rect.top;
      const hit = findNearest(mx, my);
      if (hit) {
        canvas.style.cursor = 'pointer';
        tooltip.style.display = 'block';
        tooltip.style.left = (xOf(hit.days) + 12) + 'px';
        tooltip.style.top  = (yOf(hit.basis) - 24) + 'px';
        tooltip.innerHTML = `<b>${hit.instId}</b><br>Days: ${hit.days === 0 ? 'Perp' : Math.round(hit.days)}<br>Last: ${fmtPx(hit.px)}<br>Basis: ${fmtPct(hit.basis)}`;
      } else {
        canvas.style.cursor = 'crosshair';
        tooltip.style.display = 'none';
      }
    };
    canvas.onmouseleave = () => { tooltip.style.display = 'none'; canvas.style.cursor = 'crosshair'; };
    canvas.onclick = e => {
      const rect = canvas.getBoundingClientRect();
      const hit = findNearest(e.clientX - rect.left, e.clientY - rect.top);
      if (hit && hit.instId !== d.perpPoint.instId) {
        selectedInst = hit.instId;
        ctx.setState({ selectedInst: hit.instId, view: 'history' });
        view = 'history';
        backBtn.style.display = '';
        mainArea.innerHTML = '';
        renderHistoryView(hit.instId, d.spotPx);
      }
    };
  }

  // ── HISTORY VIEW ────────────────────────────────────────────────────────
  async function renderHistoryView(instId, spotPx) {
    backBtn.style.display = '';
    showLoading(`Loading history for ${instId}…`);

    // fetch 30d of daily candles
    const end   = Date.now();
    const start = end - 30 * 86400000;
    const bar   = '1D';

    const [futR, spotR] = await Promise.all([
      ctx.data.http({ url: `https://www.okx.com/api/v5/market/candles?instId=${instId}&bar=${bar}&limit=30`, cacheSeconds: 0 }),
      ctx.data.http({ url: `https://www.okx.com/api/v5/market/candles?instId=${instId.replace(/\d{6}$/,'')}-USDT&bar=${bar}&limit=30`, cacheSeconds: 0 }),
    ]).catch(e => { showError(e.message); return [null, null]; });

    if (!futR) return;
    if (futR.status !== 200) { showError(`History fetch failed (${futR.status})`); return; }

    const futCandles  = (futR.data?.data || []).reverse();  // oldest first
    const spotCandles = (spotR.data?.data || []).reverse();

    // build spot map ts->close
    const spotMap = {};
    spotCandles.forEach(c => { spotMap[c[0]] = parseFloat(c[4]); });

    // extract expiry from instId (last 6 chars YYMMDD -> YYYYMMDD)
    const expSuffix = instId.match(/(\d{6})$/)?.[1];
    const expFull   = expSuffix ? '20' + expSuffix : null;
    function daysLeft(ts) {
      if (!expFull) return null;
      const y = +expFull.slice(0,4), mo = +expFull.slice(4,6)-1, dd = +expFull.slice(6,8);
      return (Date.UTC(y, mo, dd) - +ts) / 86400000;
    }

    const pts = futCandles.map(c => {
      const ts    = +c[0];
      const futPx = parseFloat(c[4]);
      const sptPx = spotMap[c[0]] || spotPx;
      const days  = daysLeft(ts);
      const basis = (days && days > 0) ? annualisedBasis(futPx, sptPx, days) : null;
      return { ts, futPx, sptPx, basis, date: new Date(ts) };
    }).filter(p => p.basis != null);

    if (!pts.length) { showError('Not enough history data for this contract.'); return; }

    tsEl.textContent = 'Updated ' + fmtTime(new Date());
    mainArea.innerHTML = '';

    const title = document.createElement('div');
    title.style.cssText = `padding:6px 14px 2px;font-size:13px;font-weight:600;color:${colors.text};flex-shrink:0;`;
    title.textContent = `${instId} — 30-day annualised basis & price`;
    mainArea.appendChild(title);

    const wrap = document.createElement('div');
    wrap.style.cssText = `flex:1;position:relative;width:100%;height:calc(100% - 36px);`;
    mainArea.appendChild(wrap);

    const canvas = document.createElement('canvas');
    wrap.appendChild(canvas);

    const tooltip = document.createElement('div');
    tooltip.style.cssText = `position:absolute;pointer-events:none;display:none;background:${dark?'#1e2130':'#fff'};border:1px solid ${colors.grid};border-radius:6px;padding:6px 10px;font-size:12px;color:${colors.text};white-space:nowrap;z-index:10;`;
    wrap.appendChild(tooltip);

    const ro = new ResizeObserver(() => drawHistoryChart(canvas, wrap, pts, tooltip));
    ro.observe(wrap);
    ctx.onCleanup(() => ro.disconnect());
    drawHistoryChart(canvas, wrap, pts, tooltip);
  }

  function drawHistoryChart(canvas, wrap, pts, tooltip) {
    const W = wrap.clientWidth, H = wrap.clientHeight;
    if (!W || !H) return;
    canvas.width = W; canvas.height = H;
    const ctx2 = canvas.getContext('2d');
    const PAD  = { t: 20, r: 64, b: 40, l: 56 };
    const cw   = W - PAD.l - PAD.r, ch = H - PAD.t - PAD.b;

    const minTs = pts[0].ts, maxTs = pts[pts.length-1].ts;
    const bVals = pts.map(p => p.basis);
    const pVals = pts.map(p => p.futPx);
    let minB = Math.min(...bVals), maxB = Math.max(...bVals);
    let minP = Math.min(...pVals), maxP = Math.max(...pVals);
    const padB = (maxB - minB) * 0.2 || 1;
    const padP = (maxP - minP) * 0.1 || maxP * 0.05;
    minB -= padB; maxB += padB;
    minP -= padP; maxP += padP;

    function xOf(ts) { return PAD.l + ((ts - minTs) / (maxTs - minTs || 1)) * cw; }
    function yB(b)   { return PAD.t + (1 - (b - minB) / (maxB - minB)) * ch; }
    function yP(p)   { return PAD.t + (1 - (p - minP) / (maxP - minP)) * ch; }

    // zero line
    ctx2.strokeStyle = colors.grid + '66'; ctx2.lineWidth = 1; ctx2.setLineDash([4,4]);
    const yz = yB(0);
    if (yz >= PAD.t && yz <= PAD.t + ch) { ctx2.beginPath(); ctx2.moveTo(PAD.l, yz); ctx2.lineTo(PAD.l+cw, yz); ctx2.stroke(); }
    ctx2.setLineDash([]);

    // price line
    ctx2.beginPath();
    pts.forEach((p, i) => { const x = xOf(p.ts), y = yP(p.futPx); i===0 ? ctx2.moveTo(x,y) : ctx2.lineTo(x,y); });
    ctx2.strokeStyle = colors.accent + 'aa'; ctx2.lineWidth = 1.5; ctx2.stroke();

    // axes
    ctx2.strokeStyle = colors.grid; ctx2.lineWidth = 1;
    ctx2.beginPath(); ctx2.moveTo(PAD.l, PAD.t); ctx2.lineTo(PAD.l, PAD.t+ch); ctx2.lineTo(PAD.l+cw, PAD.t+ch); ctx2.stroke();
    // right axis
    ctx2.beginPath(); ctx2.moveTo(PAD.l+cw, PAD.t); ctx2.lineTo(PAD.l+cw, PAD.t+ch); ctx2.stroke();

    // y ticks – basis (left)
    ctx2.fillStyle = colors.grid; ctx2.font = '10px system-ui,sans-serif'; ctx2.textAlign = 'right';
    for (let i = 0; i <= 5; i++) {
      const b = minB + (maxB - minB) * i / 5;
      const y = yB(b);
      ctx2.fillText((b>=0?'+':'')+b.toFixed(1)+'%', PAD.l-4, y+3);
      ctx2.strokeStyle = colors.grid + '22'; ctx2.beginPath(); ctx2.moveTo(PAD.l, y); ctx2.lineTo(PAD.l+cw, y); ctx2.stroke();
    }

    // y ticks – price (right)
    ctx2.textAlign = 'left'; ctx2.fillStyle = colors.accent + 'cc';
    for (let i = 0; i <= 4; i++) {
      const p = minP + (maxP - minP) * i / 4;
      const y = yP(p);
      ctx2.fillText(fmtPx(p), PAD.l+cw+4, y+3);
    }

    // x ticks
    ctx2.fillStyle = colors.grid; ctx2.textAlign = 'center';
    const step = Math.max(1, Math.floor(pts.length / 5));
    for (let i = 0; i < pts.length; i += step) {
      const p = pts[i];
      const x = xOf(p.ts);
      const label = p.date.toLocaleDateString('en', { month: 'short', day: 'numeric' });
      ctx2.fillText(label, x, PAD.t + ch + 16);
    }

    // basis dots
    pts.forEach(p => {
      const x = xOf(p.ts), y = yB(p.basis);
      ctx2.beginPath(); ctx2.arc(x, y, 4, 0, Math.PI*2);
      ctx2.fillStyle = p.basis >= 0 ? colors.up : colors.down;
      ctx2.fill();
    });

    // axis labels
    ctx2.save(); ctx2.translate(13, PAD.t + ch/2); ctx2.rotate(-Math.PI/2);
    ctx2.fillStyle = colors.grid; ctx2.font = '10px system-ui,sans-serif'; ctx2.textAlign = 'center';
    ctx2.fillText('Ann. basis %', 0, 0); ctx2.restore();
    ctx2.save(); ctx2.translate(W-10, PAD.t + ch/2); ctx2.rotate(Math.PI/2);
    ctx2.fillStyle = colors.accent + 'cc'; ctx2.font = '10px system-ui,sans-serif'; ctx2.textAlign = 'center';
    ctx2.fillText('Price', 0, 0); ctx2.restore();

    // hover
    canvas.onmousemove = e => {
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      let best = null, bestDx = Infinity;
      pts.forEach(p => { const dx = Math.abs(mx - xOf(p.ts)); if (dx < bestDx) { bestDx = dx; best = p; } });
      if (best && bestDx < 20) {
        tooltip.style.display = 'block';
        tooltip.style.left = (xOf(best.ts) + 10) + 'px';
        tooltip.style.top  = (yB(best.basis) - 30) + 'px';
        tooltip.innerHTML = `<b>${best.date.toLocaleDateString('en',{month:'short',day:'numeric'})}</b><br>Basis: ${fmtPct(best.basis)}<br>Price: ${fmtPx(best.futPx)}`;
      } else { tooltip.style.display = 'none'; }
    };
    canvas.onmouseleave = () => { tooltip.style.display = 'none'; };
  }

  // ── main refresh loop ───────────────────────────────────────────────────
  async function refresh() {
    if (view === 'curve') {
      await renderCurveView();
    } else if (view === 'history' && selectedInst) {
      backBtn.style.display = '';
      // fetch fresh spot then render history
      const uly    = currentUly;
      const settle = (uly === 'BTC' || uly === 'ETH') ? 'USD' : 'USDT';
      const spotId = `${uly}-USDT`;
      const r = await ctx.data.http({ url: `https://www.okx.com/api/v5/market/ticker?instId=${spotId}`, cacheSeconds: 0 }).catch(() => null);
      const spotPx = parseFloat(r?.data?.data?.[0]?.last) || null;
      await renderHistoryView(selectedInst, spotPx);
    }
  }

  // initial render
  if (view === 'history' && selectedInst) {
    showLoading();
    backBtn.style.display = '';
    const uly    = currentUly;
    const spotId = `${uly}-USDT`;
    const r = await ctx.data.http({ url: `https://www.okx.com/api/v5/market/ticker?instId=${spotId}`, cacheSeconds: 0 }).catch(() => null);
    const spotPx = parseFloat(r?.data?.data?.[0]?.last) || null;
    await renderHistoryView(selectedInst, spotPx);
  } else {
    view = 'curve';
    await renderCurveView();
  }

  // auto-refresh every 60 s
  const timer = setInterval(refresh, 60000);
  ctx.onCleanup(() => clearInterval(timer));
}
