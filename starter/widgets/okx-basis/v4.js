export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── State ────────────────────────────────────────────────────────────────
  let asset = ctx.state.asset || 'BTC';
  let selectedContract = ctx.state.selectedContract || null; // instId string
  let view = ctx.state.view || 'curve'; // 'curve' | 'history'

  // ── Root layout ──────────────────────────────────────────────────────────
  ctx.mount.innerHTML = '';
  ctx.mount.style.cssText = 'display:flex;flex-direction:column;height:100%;overflow:hidden;font-family:system-ui,sans-serif;background:' + colors.background + ';color:' + colors.text;

  // Header
  const header = document.createElement('div');
  header.style.cssText = 'display:flex;align-items:center;gap:8px;padding:10px 14px 6px;flex-shrink:0;flex-wrap:wrap;';

  const title = document.createElement('span');
  title.style.cssText = 'font-weight:700;font-size:14px;margin-right:4px;';
  title.textContent = 'OKX Futures Basis';

  // Asset selector
  const assetSel = document.createElement('div');
  assetSel.style.cssText = 'display:flex;gap:4px;';
  ['BTC','ETH','SOL'].forEach(a => {
    const btn = document.createElement('button');
    btn.textContent = a;
    btn.dataset.asset = a;
    btn.style.cssText = `padding:3px 10px;border-radius:6px;border:1px solid ${colors.grid};cursor:pointer;font-size:12px;font-weight:600;transition:background .15s;background:${a===asset?colors.accent:colors.background};color:${a===asset?'#fff':colors.text}`;
    btn.onclick = () => {
      if (a === asset) return;
      asset = a;
      selectedContract = null;
      view = 'curve';
      ctx.setState({ asset, selectedContract, view });
      refresh();
    };
    assetSel.appendChild(btn);
  });

  // Back button (history view)
  const backBtn = document.createElement('button');
  backBtn.textContent = '← Curve';
  backBtn.style.cssText = `display:none;padding:3px 10px;border-radius:6px;border:1px solid ${colors.grid};cursor:pointer;font-size:12px;background:${colors.background};color:${colors.text}`;
  backBtn.onclick = () => { view = 'curve'; ctx.setState({ view }); showView(); };

  const refreshBtn = document.createElement('button');
  refreshBtn.textContent = '↻';
  refreshBtn.style.cssText = `margin-left:auto;padding:3px 8px;border-radius:6px;border:1px solid ${colors.grid};cursor:pointer;font-size:13px;background:${colors.background};color:${colors.text}`;
  refreshBtn.onclick = () => refresh();

  const statusDot = document.createElement('span');
  statusDot.style.cssText = 'width:7px;height:7px;border-radius:50%;background:#888;display:inline-block;flex-shrink:0;';

  header.append(title, assetSel, backBtn, refreshBtn, statusDot);
  ctx.mount.appendChild(header);

  // Funding row
  const fundingRow = document.createElement('div');
  fundingRow.style.cssText = 'padding:0 14px 6px;font-size:12px;color:' + colors.text + ';opacity:.85;flex-shrink:0;display:flex;gap:16px;flex-wrap:wrap;';
  ctx.mount.appendChild(fundingRow);

  // Main panel
  const main = document.createElement('div');
  main.style.cssText = 'flex:1;min-height:0;position:relative;';
  ctx.mount.appendChild(main);

  // Tooltip
  const tooltip = document.createElement('div');
  tooltip.style.cssText = `position:absolute;pointer-events:none;background:${dark?'rgba(20,20,30,.92)':'rgba(255,255,255,.95)'};border:1px solid ${colors.grid};border-radius:8px;padding:8px 12px;font-size:12px;line-height:1.6;z-index:10;display:none;max-width:200px;`;
  main.appendChild(tooltip);

  // ── Data state ───────────────────────────────────────────────────────────
  let instruments = [];
  let spotPrice = 0;
  let perpBasis = 0;
  let fundingRate = 0;
  let curvePoints = []; // { instId, days, annBasis, price, expTime }
  let historyData = null; // { dates, basis, prices }

  // ── Helpers ──────────────────────────────────────────────────────────────
  const BASE = 'https://www.okx.com';
  const http = url => ctx.data.http({ url, cacheSeconds: 10 });

  function fmtPct(v) { return (v >= 0 ? '+' : '') + (v * 100).toFixed(2) + '%'; }
  function fmtPrice(v) { return v >= 1000 ? '$' + v.toLocaleString('en-US', { maximumFractionDigits: 1 }) : '$' + v.toFixed(4); }

  function getUly(a) {
    // Dated futures & inverse perp use BTC-USD style uly
    return a + '-USD';
  }
  function getPerpId(a) {
    return a + '-USD-SWAP'; // inverse perp
  }
  function getSpotId(a) {
    // Use index price for spot baseline (BTC-USD index)
    return a + '-USD';
  }

  // ── Loading state ─────────────────────────────────────────────────────────
  main.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;color:' + colors.text + ';opacity:.5;font-size:14px;">Loading…</div>';

  // ── Main refresh ──────────────────────────────────────────────────────────
  async function refresh() {
    statusDot.style.background = '#f59e0b';
    try {
      await loadCurveData();
      statusDot.style.background = '#22c55e';
      showView();
    } catch (e) {
      statusDot.style.background = '#ef4444';
      main.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;height:100%;color:#ef4444;font-size:13px;padding:16px;text-align:center;">Error: ${e.message}</div>`;
    }
  }

  async function loadCurveData() {
    const uly = getUly(asset);
    const perpId = getPerpId(asset);
    const indexId = getSpotId(asset);

    // Parallel: instruments + index price + perp mark + funding
    const [instrRes, indexTickRes, markRes, fundingRes] = await Promise.all([
      http(`${BASE}/api/v5/public/instruments?instType=FUTURES&uly=${uly}`),
      http(`${BASE}/api/v5/market/index-tickers?instId=${indexId}`),
      http(`${BASE}/api/v5/public/mark-price?instType=SWAP&instId=${perpId}`),
      http(`${BASE}/api/v5/public/funding-rate?instId=${perpId}`),
    ]);

    if (instrRes.status !== 200) throw new Error('Instruments fetch failed: ' + instrRes.status);
    if (indexTickRes.status !== 200) throw new Error('Index price fetch failed');

    instruments = (instrRes.data?.data || []).filter(i => i.state === 'live');
    if (!instruments.length) throw new Error('No live futures for ' + asset);

    spotPrice = parseFloat(indexTickRes.data?.data?.[0]?.idxPx || 0);
    if (!spotPrice) throw new Error('No index price for ' + asset);

    const markPx = parseFloat(markRes.data?.data?.[0]?.markPx || 0);
    const now = Date.now();

    // Perp basis (funding proxy: 8h rate * 3 * 365)
    const fr = parseFloat(fundingRes.data?.data?.[0]?.fundingRate || 0);
    fundingRate = fr;
    perpBasis = fr * 3 * 365; // annualised

    // Fetch all future tickers in one call
    const tickRes = await http(`${BASE}/api/v5/market/tickers?instType=FUTURES&uly=${uly}`);
    const tickMap = {};
    (tickRes.data?.data || []).forEach(t => { tickMap[t.instId] = parseFloat(t.last || 0); });

    const nowMs = now;
    curvePoints = instruments.map(inst => {
      const expMs = parseFloat(inst.expTime);
      const days = Math.max(0.5, (expMs - nowMs) / 86400000);
      const price = tickMap[inst.instId] || 0;
      const annBasis = price > 0 ? ((price / spotPrice) - 1) * (365 / days) : null;
      return { instId: inst.instId, days, annBasis, price, expTime: expMs, alias: inst.alias };
    }).filter(p => p.annBasis !== null).sort((a, b) => a.days - b.days);

    // Perp point at day 0 conceptually — use a small offset so it shows on curve
    perpBasis = markPx > 0 ? perpBasis : fr * 3 * 365;

    // Funding row
    const perpAnn = (fr * 3 * 365 * 100).toFixed(2);
    const perpColor = fr >= 0 ? colors.up : colors.down;
    fundingRow.innerHTML = `
      <span>Index: <b>${fmtPrice(spotPrice)}</b></span>
      <span>Perp mark: <b>${fmtPrice(markPx)}</b></span>
      <span>Perp funding: <b style="color:${perpColor}">${perpAnn}% ann.</b> <span style="opacity:.6">(${(fr*100).toFixed(4)}%/8h)</span></span>
    `;
  }

  // ── Load history for a contract ───────────────────────────────────────────
  async function loadHistory(instId) {
    const indexId = getSpotId(asset);
    const expTime = instruments.find(i => i.instId === instId)?.expTime;
    const daysLeft = expTime ? Math.max(0.5, (parseFloat(expTime) - Date.now()) / 86400000) : 90;

    const [futRes, idxRes] = await Promise.all([
      http(`${BASE}/api/v5/market/candles?instId=${instId}&bar=1D&limit=30`),
      http(`${BASE}/api/v5/market/index-candles?instId=${indexId}&bar=1D&limit=30`),
    ]);

    if (futRes.status !== 200) throw new Error('Futures candles failed');
    if (idxRes.status !== 200) throw new Error('Index candles failed');

    const futCandles = (futRes.data?.data || []).filter(c => c[8] === '1').reverse();
    const idxCandles = (idxRes.data?.data || []).filter(c => c[4] !== undefined).reverse();

    // Build ts-keyed map for index
    const idxMap = {};
    idxCandles.forEach(c => { idxMap[c[0]] = parseFloat(c[4]); });

    const nowMs = Date.now();
    const rows = [];
    futCandles.forEach(c => {
      const ts = parseInt(c[0]);
      const futClose = parseFloat(c[4]);
      const idxClose = idxMap[c[0]] || idxMap[Object.keys(idxMap).find(k => Math.abs(parseInt(k) - ts) < 86400000 * 0.6)];
      if (!idxClose || !futClose) return;
      // days to expiry AT that candle's date
      const daysAtBar = Math.max(0.5, (parseFloat(expTime || nowMs + daysLeft * 86400000) - ts) / 86400000);
      const annBasis = ((futClose / idxClose) - 1) * (365 / daysAtBar);
      rows.push({ ts, date: new Date(ts).toISOString().slice(0, 10), annBasis, futClose, idxClose });
    });

    historyData = { rows, instId };
  }

  // ── View switcher ─────────────────────────────────────────────────────────
  function showView() {
    backBtn.style.display = view === 'history' ? '' : 'none';
    if (view === 'curve') drawCurve();
    else if (view === 'history' && selectedContract) drawHistory();
  }

  // ── Draw Curve ────────────────────────────────────────────────────────────
  function drawCurve() {
    main.innerHTML = '';
    main.appendChild(tooltip);
    if (!curvePoints.length) {
      main.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;opacity:.5;">No data</div>';
      return;
    }

    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'width:100%;height:100%;display:block;cursor:crosshair;';
    main.appendChild(canvas);

    const dpr = window.devicePixelRatio || 1;
    function resize() {
      const w = main.clientWidth, h = main.clientHeight;
      canvas.width = w * dpr; canvas.height = h * dpr;
      canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
      draw();
    }

    const pad = { t: 24, r: 24, b: 48, l: 56 };

    // Include perp as synthetic point at ~0 days (show as 0.1 for log-like spacing)
    const perpPt = { instId: getPerpId(asset), days: 0, annBasis: fundingRate * 3 * 365, price: 0, alias: 'perp' };
    const allPts = [perpPt, ...curvePoints];

    const allBasis = allPts.map(p => p.annBasis);
    const minB = Math.min(...allBasis), maxB = Math.max(...allBasis);
    const bPad = Math.max(Math.abs(maxB - minB) * 0.15, 0.005);
    const bMin = minB - bPad, bMax = maxB + bPad;
    const maxDays = Math.max(...allPts.map(p => p.days));

    function draw() {
      const w = canvas.width / dpr, h = canvas.height / dpr;
      const ctx2 = canvas.getContext('2d');
      ctx2.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx2.clearRect(0, 0, w, h);

      const cW = w - pad.l - pad.r, cH = h - pad.t - pad.b;
      const xOf = d => pad.l + (d / Math.max(maxDays, 1)) * cW;
      const yOf = b => pad.t + (1 - (b - bMin) / (bMax - bMin)) * cH;

      // Grid
      ctx2.strokeStyle = colors.grid; ctx2.lineWidth = 1;
      const bTicks = 5;
      for (let i = 0; i <= bTicks; i++) {
        const b = bMin + (bMax - bMin) * i / bTicks;
        const y = yOf(b);
        ctx2.globalAlpha = 0.4;
        ctx2.beginPath(); ctx2.moveTo(pad.l, y); ctx2.lineTo(pad.l + cW, y); ctx2.stroke();
        ctx2.globalAlpha = 1;
        ctx2.fillStyle = colors.text; ctx2.font = `10px system-ui`; ctx2.textAlign = 'right';
        ctx2.fillText((b * 100).toFixed(1) + '%', pad.l - 4, y + 3.5);
      }
      // Zero line
      if (bMin < 0 && bMax > 0) {
        const y0 = yOf(0);
        ctx2.strokeStyle = colors.grid; ctx2.lineWidth = 1.5; ctx2.globalAlpha = 0.8;
        ctx2.setLineDash([4, 3]); ctx2.beginPath(); ctx2.moveTo(pad.l, y0); ctx2.lineTo(pad.l + cW, y0); ctx2.stroke();
        ctx2.setLineDash([]); ctx2.globalAlpha = 1;
      }
      // X axis labels
      ctx2.fillStyle = colors.text; ctx2.font = '10px system-ui'; ctx2.textAlign = 'center';
      allPts.filter(p => p.instId !== perpPt.instId).forEach(p => {
        const x = xOf(p.days);
        ctx2.fillText(Math.round(p.days) + 'd', x, h - pad.b + 14);
      });
      ctx2.fillText('Perp', xOf(0), h - pad.b + 14);

      // Filled area under curve
      const grad = ctx2.createLinearGradient(0, pad.t, 0, pad.t + cH);
      const isContango = allBasis.reduce((s, b) => s + b, 0) / allBasis.length >= 0;
      const baseColor = isContango ? colors.up : colors.down;
      grad.addColorStop(0, baseColor + '55');
      grad.addColorStop(1, baseColor + '00');
      ctx2.beginPath();
      allPts.forEach((p, i) => {
        const x = xOf(p.days), y = yOf(p.annBasis);
        if (i === 0) ctx2.moveTo(x, y); else ctx2.lineTo(x, y);
      });
      const lastX = xOf(allPts[allPts.length - 1].days);
      ctx2.lineTo(lastX, pad.t + cH);
      ctx2.lineTo(xOf(0), pad.t + cH);
      ctx2.closePath();
      ctx2.fillStyle = grad; ctx2.fill();

      // Curve line
      ctx2.beginPath(); ctx2.strokeStyle = colors.accent; ctx2.lineWidth = 2;
      allPts.forEach((p, i) => {
        const x = xOf(p.days), y = yOf(p.annBasis);
        if (i === 0) ctx2.moveTo(x, y); else ctx2.lineTo(x, y);
      });
      ctx2.stroke();

      // Dots
      allPts.forEach(p => {
        const x = xOf(p.days), y = yOf(p.annBasis);
        const isSelected = p.instId === selectedContract;
        const dotColor = p.annBasis >= 0 ? colors.up : colors.down;
        ctx2.beginPath();
        ctx2.arc(x, y, isSelected ? 7 : 5, 0, Math.PI * 2);
        ctx2.fillStyle = dotColor; ctx2.fill();
        if (isSelected) { ctx2.strokeStyle = '#fff'; ctx2.lineWidth = 2; ctx2.stroke(); }
      });

      // Axis labels
      ctx2.fillStyle = colors.text; ctx2.font = '10px system-ui'; ctx2.textAlign = 'center';
      ctx2.fillText('Days to Expiry', pad.l + cW / 2, h - 6);
    }

    // Mouse interaction
    canvas.addEventListener('mousemove', e => {
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left, my = e.clientY - rect.top;
      const w = main.clientWidth, h = main.clientHeight;
      const cW = w - pad.l - pad.r;
      const xOf = d => pad.l + (d / Math.max(maxDays, 1)) * cW;

      let closest = null, minDist = 20;
      allPts.forEach(p => {
        const x = xOf(p.days);
        const dist = Math.abs(mx - x);
        if (dist < minDist) { minDist = dist; closest = p; }
      });

      if (closest) {
        tooltip.style.display = 'block';
        const left = Math.min(mx + 12, main.clientWidth - 210);
        tooltip.style.left = left + 'px';
        tooltip.style.top = Math.max(8, my - 60) + 'px';
        const label = closest.alias === 'perp' ? 'Perpetual' : closest.instId + ' (' + Math.round(closest.days) + 'd)';
        const bColor = closest.annBasis >= 0 ? colors.up : colors.down;
        tooltip.innerHTML = `<b>${label}</b><br>Ann. basis: <span style="color:${bColor};font-weight:700">${fmtPct(closest.annBasis)}</span>${closest.price > 0 ? '<br>Last: ' + fmtPrice(closest.price) : ''}`;
        if (closest.alias !== 'perp') {
          tooltip.innerHTML += '<br><span style="opacity:.6;font-size:11px;">Click to view history</span>';
        }
      } else {
        tooltip.style.display = 'none';
      }
    });

    canvas.addEventListener('mouseleave', () => { tooltip.style.display = 'none'; });

    canvas.addEventListener('click', e => {
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const w = main.clientWidth;
      const cW = w - pad.l - pad.r;
      const xOf = d => pad.l + (d / Math.max(maxDays, 1)) * cW;

      let closest = null, minDist = 20;
      allPts.forEach(p => {
        if (p.alias === 'perp') return;
        const dist = Math.abs(mx - xOf(p.days));
        if (dist < minDist) { minDist = dist; closest = p; }
      });

      if (closest) {
        selectedContract = closest.instId;
        ctx.setState({ selectedContract });
        view = 'history';
        ctx.setState({ view });
        showHistoryLoading();
        loadHistory(closest.instId).then(() => drawHistory()).catch(err => {
          main.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;height:100%;color:#ef4444;font-size:13px;padding:16px;text-align:center;">History error: ${err.message}</div>`;
        });
        backBtn.style.display = '';
      }
    });

    const ro = new ResizeObserver(resize);
    ro.observe(main);
    ctx.onCleanup(() => ro.disconnect());
    resize();
  }

  // ── History loading placeholder ───────────────────────────────────────────
  function showHistoryLoading() {
    main.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;opacity:.5;font-size:14px;">Loading history…</div>';
    main.appendChild(tooltip);
  }

  // ── Draw History ──────────────────────────────────────────────────────────
  function drawHistory() {
    main.innerHTML = '';
    main.appendChild(tooltip);
    if (!historyData || !historyData.rows.length) {
      main.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;height:100%;opacity:.5;">No history data</div>`;
      return;
    }

    const { rows } = historyData;
    const label = selectedContract;

    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'width:100%;height:100%;display:block;cursor:crosshair;';
    main.appendChild(canvas);

    const dpr = window.devicePixelRatio || 1;
    const pad = { t: 32, r: 64, b: 48, l: 56 };

    function resize() {
      const w = main.clientWidth, h = main.clientHeight;
      canvas.width = w * dpr; canvas.height = h * dpr;
      canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
      draw();
    }

    const allBasis = rows.map(r => r.annBasis);
    const allPrices = rows.map(r => r.futClose);
    const minB = Math.min(...allBasis), maxB = Math.max(...allBasis);
    const bPad = Math.max(Math.abs(maxB - minB) * 0.15, 0.002);
    const bMin = minB - bPad, bMax = maxB + bPad;
    const minP = Math.min(...allPrices), maxP = Math.max(...allPrices);
    const pPad = (maxP - minP) * 0.08;
    const pMin = minP - pPad, pMax = maxP + pPad;

    function draw() {
      const w = canvas.width / dpr, h = canvas.height / dpr;
      const ctx2 = canvas.getContext('2d');
      ctx2.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx2.clearRect(0, 0, w, h);

      const cW = w - pad.l - pad.r, cH = h - pad.t - pad.b;
      const n = rows.length;
      const xOf = i => pad.l + (i / Math.max(n - 1, 1)) * cW;
      const yOfB = b => pad.t + (1 - (b - bMin) / (bMax - bMin)) * cH;
      const yOfP = p => pad.t + (1 - (p - pMin) / (pMax - pMin)) * cH;

      // Title
      ctx2.fillStyle = colors.text; ctx2.font = 'bold 12px system-ui'; ctx2.textAlign = 'left';
      ctx2.fillText(label + ' — 30d Basis vs Price', pad.l, 18);

      // Grid
      ctx2.strokeStyle = colors.grid; ctx2.lineWidth = 1;
      for (let i = 0; i <= 4; i++) {
        const b = bMin + (bMax - bMin) * i / 4;
        const y = yOfB(b);
        ctx2.globalAlpha = 0.3; ctx2.beginPath(); ctx2.moveTo(pad.l, y); ctx2.lineTo(pad.l + cW, y); ctx2.stroke(); ctx2.globalAlpha = 1;
        ctx2.fillStyle = colors.text; ctx2.font = '10px system-ui'; ctx2.textAlign = 'right';
        ctx2.fillText((b * 100).toFixed(1) + '%', pad.l - 4, y + 3.5);
      }
      // Zero basis line
      if (bMin < 0 && bMax > 0) {
        const y0 = yOfB(0);
        ctx2.strokeStyle = colors.grid; ctx2.lineWidth = 1; ctx2.globalAlpha = 0.7;
        ctx2.setLineDash([4, 3]); ctx2.beginPath(); ctx2.moveTo(pad.l, y0); ctx2.lineTo(pad.l + cW, y0); ctx2.stroke();
        ctx2.setLineDash([]); ctx2.globalAlpha = 1;
      }
      // Right axis price labels
      for (let i = 0; i <= 4; i++) {
        const p = pMin + (pMax - pMin) * i / 4;
        const y = yOfP(p);
        ctx2.fillStyle = colors.accent + 'aa'; ctx2.font = '10px system-ui'; ctx2.textAlign = 'left';
        ctx2.fillText('$' + Math.round(p / 100) * 100, pad.l + cW + 4, y + 3.5);
      }

      // X axis date labels (every ~5 days)
      ctx2.fillStyle = colors.text; ctx2.font = '10px system-ui'; ctx2.textAlign = 'center';
      rows.forEach((r, i) => {
        if (i % 5 === 0 || i === n - 1) {
          ctx2.fillText(r.date.slice(5), xOf(i), h - pad.b + 14);
        }
      });

      // Price area (secondary axis, semi-transparent)
      const priceGrad = ctx2.createLinearGradient(0, pad.t, 0, pad.t + cH);
      priceGrad.addColorStop(0, colors.accent + '33');
      priceGrad.addColorStop(1, colors.accent + '05');
      ctx2.beginPath();
      rows.forEach((r, i) => {
        const x = xOf(i), y = yOfP(r.futClose);
        if (i === 0) ctx2.moveTo(x, y); else ctx2.lineTo(x, y);
      });
      ctx2.lineTo(xOf(n - 1), pad.t + cH); ctx2.lineTo(xOf(0), pad.t + cH); ctx2.closePath();
      ctx2.fillStyle = priceGrad; ctx2.fill();
      ctx2.beginPath(); ctx2.strokeStyle = colors.accent + '99'; ctx2.lineWidth = 1.5;
      rows.forEach((r, i) => {
        const x = xOf(i), y = yOfP(r.futClose);
        if (i === 0) ctx2.moveTo(x, y); else ctx2.lineTo(x, y);
      });
      ctx2.stroke();

      // Basis line
      ctx2.beginPath(); ctx2.lineWidth = 2;
      rows.forEach((r, i) => {
        const x = xOf(i), y = yOfB(r.annBasis);
        if (i === 0) ctx2.moveTo(x, y); else ctx2.lineTo(x, y);
      });
      // Colour by sign — draw as segments
      ctx2.stroke(); // fallback solid

      // Basis dots coloured by sign
      rows.forEach((r, i) => {
        const x = xOf(i), y = yOfB(r.annBasis);
        ctx2.beginPath(); ctx2.arc(x, y, 3, 0, Math.PI * 2);
        ctx2.fillStyle = r.annBasis >= 0 ? colors.up : colors.down;
        ctx2.fill();
      });

      // Legend
      ctx2.font = '10px system-ui'; ctx2.textAlign = 'left';
      ctx2.fillStyle = colors.up; ctx2.fillText('● Ann. basis', pad.l, pad.t - 8);
      ctx2.fillStyle = colors.accent + 'cc'; ctx2.fillText('  ● Price', pad.l + 80, pad.t - 8);
    }

    // Hover tooltip
    canvas.addEventListener('mousemove', e => {
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const w = main.clientWidth;
      const cW = w - pad.l - pad.r;
      const n = rows.length;
      const xOf = i => pad.l + (i / Math.max(n - 1, 1)) * cW;

      let ci = -1, minD = 20;
      rows.forEach((_, i) => {
        const d = Math.abs(mx - xOf(i));
        if (d < minD) { minD = d; ci = i; }
      });
      if (ci >= 0) {
        const r = rows[ci];
        const bColor = r.annBasis >= 0 ? colors.up : colors.down;
        tooltip.style.display = 'block';
        const left = Math.min(mx + 12, main.clientWidth - 200);
        tooltip.style.left = left + 'px';
        tooltip.style.top = '40px';
        tooltip.innerHTML = `<b>${r.date}</b><br>Basis: <span style="color:${bColor};font-weight:700">${fmtPct(r.annBasis)}</span><br>Fut: ${fmtPrice(r.futClose)}<br>Index: ${fmtPrice(r.idxClose)}`;
      } else {
        tooltip.style.display = 'none';
      }
    });
    canvas.addEventListener('mouseleave', () => { tooltip.style.display = 'none'; });

    const ro = new ResizeObserver(resize);
    ro.observe(main);
    ctx.onCleanup(() => ro.disconnect());
    resize();
  }

  // ── Auto-refresh (curve only) ─────────────────────────────────────────────
  const timer = setInterval(() => { if (view === 'curve') refresh(); }, 15000);
  ctx.onCleanup(() => clearInterval(timer));

  // ── Initial load ──────────────────────────────────────────────────────────
  await refresh();

  // If we were in history view and have a contract, reload it
  if (view === 'history' && selectedContract) {
    showHistoryLoading();
    try {
      await loadHistory(selectedContract);
      drawHistory();
      backBtn.style.display = '';
    } catch (e) {
      main.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;height:100%;color:#ef4444;font-size:13px;padding:16px;">History error: ${e.message}</div>`;
    }
  }
}
