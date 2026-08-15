export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── DOM skeleton ──────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};display:flex;flex-direction:column;height:100%;box-sizing:border-box;padding:12px 14px;gap:10px;overflow:hidden`;

  // Header row: title + asset switcher + funding badge
  const header = document.createElement('div');
  header.style.cssText = 'display:flex;align-items:center;gap:8px;flex-shrink:0;flex-wrap:wrap';

  const title = document.createElement('span');
  title.style.cssText = `font-size:13px;font-weight:600;color:${colors.text};opacity:.7;margin-right:4px`;
  title.textContent = 'Futures Curve';

  const assetBtns = {};
  ['BTC','ETH','SOL'].forEach(a => {
    const btn = document.createElement('button');
    btn.textContent = a;
    btn.style.cssText = `border:none;border-radius:6px;padding:3px 10px;font-size:12px;font-weight:600;cursor:pointer;transition:background .15s,color .15s`;
    btn.onclick = () => selectAsset(a);
    assetBtns[a] = btn;
    header.appendChild(btn);
  });

  // Funding rate badge
  const fundingBadge = document.createElement('div');
  fundingBadge.style.cssText = `margin-left:auto;display:flex;flex-direction:column;align-items:flex-end;gap:0px`;
  const fundingLabel = document.createElement('span');
  fundingLabel.style.cssText = `font-size:10px;opacity:.5;line-height:1`;
  fundingLabel.textContent = 'Perp funding (8h)';
  const fundingVal = document.createElement('span');
  fundingVal.style.cssText = `font-size:15px;font-weight:700;line-height:1.2`;
  fundingVal.textContent = '—';
  fundingBadge.append(fundingLabel, fundingVal);

  header.prepend(title);
  header.appendChild(fundingBadge);

  // Stat row: spot + perp mark
  const stats = document.createElement('div');
  stats.style.cssText = 'display:flex;gap:16px;flex-shrink:0;flex-wrap:wrap';

  function statBox(label) {
    const wrap = document.createElement('div');
    wrap.style.cssText = `background:${dark ? 'rgba(255,255,255,.05)' : 'rgba(0,0,0,.04)'};border-radius:8px;padding:6px 12px;min-width:100px`;
    const lbl = document.createElement('div');
    lbl.style.cssText = `font-size:10px;opacity:.5;margin-bottom:2px`;
    lbl.textContent = label;
    const val = document.createElement('div');
    val.style.cssText = `font-size:14px;font-weight:700`;
    val.textContent = '—';
    wrap.append(lbl, val);
    return { wrap, val };
  }

  const spotBox  = statBox('Spot');
  const perpBox  = statBox('Perp mark');
  stats.append(spotBox.wrap, perpBox.wrap);

  // Chart canvas
  const canvasWrap = document.createElement('div');
  canvasWrap.style.cssText = 'flex:1;position:relative;min-height:0';
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'width:100%;height:100%;display:block';
  canvasWrap.appendChild(canvas);

  // Error / loading overlay
  const overlay = document.createElement('div');
  overlay.style.cssText = `position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:13px;opacity:.6;pointer-events:none`;
  overlay.textContent = 'Loading…';
  canvasWrap.appendChild(overlay);

  ctx.mount.append(header, stats, canvasWrap);

  // ── State ─────────────────────────────────────────────────────────────────
  let asset = ctx.state.asset || 'BTC';
  let chartData = [];   // { dte, ann, label }
  let perpAnn  = null;
  let perpFund = null;
  let spotPx   = null;
  let perpPx   = null;

  function styleButtons() {
    Object.entries(assetBtns).forEach(([a, btn]) => {
      const active = a === asset;
      btn.style.background = active ? colors.accent : (dark ? 'rgba(255,255,255,.08)' : 'rgba(0,0,0,.07)');
      btn.style.color = active ? '#fff' : colors.text;
    });
  }

  function fmtPx(n) {
    if (n == null) return '—';
    return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  }
  function fmtPct(n) {
    if (n == null) return '—';
    const sign = n >= 0 ? '+' : '';
    return sign + n.toFixed(4) + '%';
  }
  function fmtFunding(n) {
    if (n == null) return '—';
    const sign = n >= 0 ? '+' : '';
    return sign + (n * 100).toFixed(4) + '%';
  }

  async function fetchAll() {
    overlay.textContent = 'Loading…';
    overlay.style.display = 'flex';
    chartData = [];

    // coin → spot instId, uly for futures, swap instId, funding instId
    const cfg = {
      BTC: { spot: 'BTC-USDT', uly: 'BTC-USD', swap: 'BTC-USDT-SWAP' },
      ETH: { spot: 'ETH-USDT', uly: 'ETH-USD', swap: 'ETH-USDT-SWAP' },
      SOL: { spot: 'SOL-USDT', uly: 'SOL-USD', swap: 'SOL-USDT-SWAP' },
    };
    const c = cfg[asset];

    const BASE = 'https://www.okx.com';

    try {
      const [spotRes, instrRes, markRes, swapMarkRes, fundRes] = await Promise.all([
        ctx.data.http({ url: `${BASE}/api/v5/market/ticker?instId=${c.spot}`, cacheSeconds: 5 }),
        ctx.data.http({ url: `${BASE}/api/v5/public/instruments?instType=FUTURES&uly=${c.uly}`, cacheSeconds: 30 }),
        ctx.data.http({ url: `${BASE}/api/v5/public/mark-price?instType=FUTURES&uly=${c.uly}`, cacheSeconds: 5 }),
        ctx.data.http({ url: `${BASE}/api/v5/public/mark-price?instType=SWAP&instId=${c.swap}`, cacheSeconds: 5 }),
        ctx.data.http({ url: `${BASE}/api/v5/public/funding-rate?instId=${c.swap}`, cacheSeconds: 5 }),
      ]);

      if (spotRes.status !== 200) throw new Error(`Spot HTTP ${spotRes.status}`);
      if (instrRes.status !== 200) throw new Error(`Instruments HTTP ${instrRes.status}`);

      spotPx = parseFloat(spotRes.data?.data?.[0]?.last);
      if (!spotPx) throw new Error('No spot price');

      perpPx = parseFloat(swapMarkRes.data?.data?.[0]?.markPx) || null;

      const funding = parseFloat(fundRes.data?.data?.[0]?.fundingRate);
      perpFund = isNaN(funding) ? null : funding;

      // perp annualised = funding * 3 * 365 * 100  (3 settlements/day)
      perpAnn = perpFund != null ? perpFund * 3 * 365 * 100 : null;

      // Build mark-price map (only plain instIds: no _UM, no _XPERP)
      const markMap = {};
      (markRes.data?.data || []).forEach(m => {
        if (!m.instId.includes('_')) markMap[m.instId] = parseFloat(m.markPx);
      });

      // Build curve points from instruments
      const now = Date.now();
      const futurePoints = [];
      (instrRes.data?.data || []).forEach(inst => {
        if (inst.state !== 'live') return;
        if (inst.instId.includes('_')) return; // skip _UM variants
        const markPx = markMap[inst.instId];
        if (!markPx || !spotPx) return;
        const expMs = parseInt(inst.expTime);
        const dte = (expMs - now) / 86400000;
        if (dte <= 0) return;
        const ann = ((markPx / spotPx - 1) / (dte / 365)) * 100;
        futurePoints.push({
          dte,
          ann,
          label: inst.instId.split('-').slice(-1)[0], // e.g. "260821"
          markPx,
        });
      });

      futurePoints.sort((a, b) => a.dte - b.dte);
      chartData = futurePoints;

      // Update stat boxes
      spotBox.val.textContent  = fmtPx(spotPx);
      perpBox.val.textContent  = fmtPx(perpPx);

      // Funding badge
      fundingVal.textContent = fmtFunding(perpFund);
      const annLabel = perpAnn != null
        ? ` (${perpAnn >= 0 ? '+' : ''}${perpAnn.toFixed(2)}% ann.)`
        : '';
      fundingLabel.textContent = `Perp funding (8h)${annLabel}`;
      fundingVal.style.color = (perpFund ?? 0) >= 0 ? colors.up : colors.down;

      if (chartData.length === 0) {
        overlay.textContent = 'No futures data';
        overlay.style.display = 'flex';
      } else {
        overlay.style.display = 'none';
      }

      drawChart();
    } catch (e) {
      overlay.textContent = `Error: ${e.message}`;
      overlay.style.display = 'flex';
    }
  }

  // ── Chart drawing ─────────────────────────────────────────────────────────
  function drawChart() {
    const dpr = window.devicePixelRatio || 1;
    const W = canvasWrap.clientWidth;
    const H = canvasWrap.clientHeight;
    if (!W || !H) return;

    canvas.width  = W * dpr;
    canvas.height = H * dpr;
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);

    const PAD = { top: 18, right: 20, bottom: 36, left: 58 };
    const cw = W - PAD.left - PAD.right;
    const ch = H - PAD.top  - PAD.bottom;

    g.clearRect(0, 0, W, H);

    if (!chartData.length && perpAnn == null) return;

    // Collect all points including perp at dte=0
    const allPts = [];
    if (perpAnn != null) allPts.push({ dte: 0, ann: perpAnn, label: 'PERP', isPerp: true });
    chartData.forEach(p => allPts.push(p));

    const maxDte = allPts.length ? Math.max(...allPts.map(p => p.dte)) * 1.05 : 365;
    const annVals = allPts.map(p => p.ann);
    let minAnn = Math.min(...annVals);
    let maxAnn = Math.max(...annVals);
    const pad = (maxAnn - minAnn) * 0.25 || 1;
    minAnn -= pad; maxAnn += pad;

    const toX = d => PAD.left + (d / maxDte) * cw;
    const toY = a => PAD.top  + ch - ((a - minAnn) / (maxAnn - minAnn)) * ch;

    // Grid lines
    const nGridY = 4;
    g.strokeStyle = dark ? 'rgba(255,255,255,.07)' : 'rgba(0,0,0,.06)';
    g.lineWidth = 1;
    for (let i = 0; i <= nGridY; i++) {
      const a = minAnn + (maxAnn - minAnn) * (i / nGridY);
      const y = toY(a);
      g.beginPath(); g.moveTo(PAD.left, y); g.lineTo(PAD.left + cw, y); g.stroke();
    }

    // Zero line
    if (minAnn < 0 && maxAnn > 0) {
      const y0 = toY(0);
      g.strokeStyle = dark ? 'rgba(255,255,255,.2)' : 'rgba(0,0,0,.15)';
      g.lineWidth = 1;
      g.setLineDash([4, 3]);
      g.beginPath(); g.moveTo(PAD.left, y0); g.lineTo(PAD.left + cw, y0); g.stroke();
      g.setLineDash([]);
    }

    // Y axis labels
    g.fillStyle = colors.text;
    g.globalAlpha = 0.45;
    g.font = `10px system-ui,sans-serif`;
    g.textAlign = 'right';
    for (let i = 0; i <= nGridY; i++) {
      const a = minAnn + (maxAnn - minAnn) * (i / nGridY);
      const y = toY(a);
      g.fillText((a >= 0 ? '+' : '') + a.toFixed(1) + '%', PAD.left - 5, y + 3.5);
    }
    g.globalAlpha = 1;

    // X axis labels (DTE)
    g.textAlign = 'center';
    g.globalAlpha = 0.45;
    const dteSteps = [0, 30, 90, 180, 365].filter(d => d <= maxDte);
    dteSteps.forEach(d => {
      const x = toX(d);
      g.fillText(d === 0 ? 'PERP' : `${d}d`, x, H - PAD.bottom + 14);
    });
    g.globalAlpha = 1;

    // Curve line through futures only
    const futurePts = allPts.filter(p => !p.isPerp);
    if (futurePts.length >= 2) {
      g.beginPath();
      g.strokeStyle = colors.accent;
      g.lineWidth = 2;
      futurePts.forEach((p, i) => {
        const x = toX(p.dte), y = toY(p.ann);
        i === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
      });
      g.stroke();
    }

    // Draw points
    allPts.forEach(p => {
      const x = toX(p.dte), y = toY(p.ann);
      const isPerp = !!p.isPerp;
      const r = isPerp ? 6 : 5;
      const col = p.ann >= 0 ? colors.up : colors.down;

      // Point
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.fillStyle = isPerp ? colors.accent : col;
      g.fill();
      if (isPerp) {
        g.strokeStyle = colors.accent;
        g.lineWidth = 2;
        g.stroke();
      }

      // Label above/below
      g.fillStyle = colors.text;
      g.globalAlpha = 0.75;
      g.font = isPerp ? `bold 10px system-ui,sans-serif` : `10px system-ui,sans-serif`;
      g.textAlign = 'center';
      const annStr = (p.ann >= 0 ? '+' : '') + p.ann.toFixed(2) + '%';
      const labelY = y - r - 4;
      const labelText = isPerp ? `PERP ${annStr}` : `${p.label} ${annStr}`;
      g.fillText(labelText, Math.min(Math.max(x, PAD.left + 30), W - 30), Math.max(labelY, PAD.top + 10));
      g.globalAlpha = 1;
    });

    // Axis labels
    g.fillStyle = colors.text;
    g.globalAlpha = 0.35;
    g.font = '10px system-ui,sans-serif';
    g.textAlign = 'left';
    g.fillText('Ann. premium', PAD.left, PAD.top - 5);
    g.textAlign = 'right';
    g.fillText('Days to expiry →', PAD.left + cw, H - PAD.bottom + 26);
    g.globalAlpha = 1;
  }

  // ── Asset selector ────────────────────────────────────────────────────────
  function selectAsset(a) {
    asset = a;
    ctx.setState({ asset });
    styleButtons();
    fetchAll();
  }

  // ── Init & polling ────────────────────────────────────────────────────────
  styleButtons();
  await fetchAll();

  const interval = setInterval(fetchAll, 10000);
  ctx.onCleanup(() => clearInterval(interval));

  // Redraw on resize
  const ro = new ResizeObserver(() => drawChart());
  ro.observe(canvasWrap);
  ctx.onCleanup(() => ro.disconnect());

  // Theme changes
  ctx.onThemeChange(() => {
    ctx.mount.style.background = ctx.theme.colors.background;
    ctx.mount.style.color = ctx.theme.colors.text;
    drawChart();
  });

  ctx.onResume(() => fetchAll());
}
