export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Layout ────────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    background:${colors.background};color:${colors.text};
    font-family:system-ui,sans-serif;
    display:flex;flex-direction:column;
    padding:16px;box-sizing:border-box;height:100%;
  `;

  const header = document.createElement('div');
  header.style.cssText = 'display:flex;align-items:baseline;gap:16px;flex-shrink:0;margin-bottom:8px;';

  const title = document.createElement('div');
  title.textContent = 'BTC Futures Basis Curve — OKX';
  title.style.cssText = `font-weight:700;font-size:15px;`;

  const meta = document.createElement('div');
  meta.style.cssText = `font-size:11px;color:${colors.grid};`;

  header.appendChild(title);
  header.appendChild(meta);

  const statsRow = document.createElement('div');
  statsRow.style.cssText = 'display:flex;gap:32px;flex-shrink:0;margin-bottom:12px;';

  const chartWrap = document.createElement('div');
  chartWrap.style.cssText = 'flex:1;min-height:0;position:relative;';

  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'width:100%;height:100%;';
  chartWrap.appendChild(canvas);

  ctx.mount.appendChild(header);
  ctx.mount.appendChild(statsRow);
  ctx.mount.appendChild(chartWrap);

  // stat card helper
  function statCard(label, valueEl) {
    const wrap = document.createElement('div');
    wrap.style.cssText = `display:flex;flex-direction:column;gap:2px;`;
    const lbl = document.createElement('div');
    lbl.style.cssText = `font-size:10px;text-transform:uppercase;letter-spacing:.06em;color:${colors.grid};`;
    lbl.textContent = label;
    wrap.appendChild(lbl);
    wrap.appendChild(valueEl);
    statsRow.appendChild(wrap);
    return valueEl;
  }

  function makeVal(size = '20px', bold = true) {
    const el = document.createElement('div');
    el.style.cssText = `font-size:${size};font-weight:${bold ? 700 : 400};font-variant-numeric:tabular-nums;`;
    el.textContent = '…';
    return el;
  }

  const spotEl   = makeVal('18px');
  const perpEl   = makeVal('18px');
  const premEl   = makeVal('26px');
  const updEl    = makeVal('11px', false);
  updEl.style.color = colors.grid;

  statCard('BTC Spot (USDT)', spotEl);
  statCard('Perp Mark', perpEl);
  statCard('Perp Ann. Premium', premEl);
  statCard('Updated', updEl);

  // tooltip overlay
  const tooltip = document.createElement('div');
  tooltip.style.cssText = `
    position:absolute;display:none;pointer-events:none;
    background:${dark ? 'rgba(30,32,38,.92)' : 'rgba(255,255,255,.94)'};
    border:1px solid ${colors.grid};border-radius:6px;
    padding:8px 12px;font-size:12px;line-height:1.6;
    box-shadow:0 4px 16px rgba(0,0,0,.25);white-space:nowrap;
  `;
  chartWrap.appendChild(tooltip);

  // ── Data fetch ───────────────────────────────────────────────────────────
  async function fetchAll() {
    const [spotRes, perpRes, instrRes, markRes] = await Promise.all([
      ctx.data.http({ url: 'https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT', cacheSeconds: 5 }),
      ctx.data.http({ url: 'https://www.okx.com/api/v5/public/mark-price?instType=SWAP&instId=BTC-USDT-SWAP', cacheSeconds: 5 }),
      ctx.data.http({ url: 'https://www.okx.com/api/v5/public/instruments?instType=FUTURES&uly=BTC-USD', cacheSeconds: 60 }),
      ctx.data.http({ url: 'https://www.okx.com/api/v5/public/mark-price?instType=FUTURES&uly=BTC-USD', cacheSeconds: 5 }),
    ]);

    if (spotRes.status !== 200 || perpRes.status !== 200 || instrRes.status !== 200 || markRes.status !== 200) {
      throw new Error(`HTTP error: spot=${spotRes.status} perp=${perpRes.status} instr=${instrRes.status} mark=${markRes.status}`);
    }

    const spot   = parseFloat(spotRes.data.data[0].last);
    const perpMk = parseFloat(perpRes.data.data[0].markPx);

    // build expiry map from instruments (instId -> expTime ms)
    const expMap = {};
    for (const ins of instrRes.data.data) {
      if (ins.state === 'live') expMap[ins.instId] = parseInt(ins.expTime, 10);
    }

    // build mark-price map
    const markMap = {};
    for (const m of markRes.data.data) {
      markMap[m.instId] = parseFloat(m.markPx);
    }

    const now = Date.now();
    const points = [];

    for (const [instId, expMs] of Object.entries(expMap)) {
      const mark = markMap[instId];
      if (!mark) continue;
      const daysToExp = (expMs - now) / 86400000;
      if (daysToExp < 0) continue;
      const annPrem = ((mark / spot - 1) * (365 / daysToExp)) * 100;
      points.push({ instId, daysToExp, mark, annPrem });
    }

    // sort by days
    points.sort((a, b) => a.daysToExp - b.daysToExp);

    // perp point at x=0
    const perpAnnPrem = ((perpMk / spot - 1) * 365) * 100; // rough; real perp uses funding
    const perpPoint   = { instId: 'BTC-USDT-SWAP', daysToExp: 0, mark: perpMk, annPrem: perpAnnPrem, isPerp: true };

    return { spot, perpMk, perpAnnPrem, points, perpPoint };
  }

  // ── Drawing ───────────────────────────────────────────────────────────────
  let lastData = null;
  let hoverIdx = null;

  function draw(data) {
    const dpr  = window.devicePixelRatio || 1;
    const W    = chartWrap.clientWidth;
    const H    = chartWrap.clientHeight;
    canvas.width  = W * dpr;
    canvas.height = H * dpr;
    canvas.style.width  = W + 'px';
    canvas.style.height = H + 'px';
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);

    const pad = { top: 20, right: 24, bottom: 44, left: 56 };
    const cw  = W - pad.left - pad.right;
    const ch  = H - pad.top  - pad.bottom;
    if (cw <= 0 || ch <= 0) return;

    const allPoints = [data.perpPoint, ...data.points];

    const maxDays = Math.max(...allPoints.map(p => p.daysToExp), 30);
    const prems   = allPoints.map(p => p.annPrem);
    let yMin = Math.min(...prems);
    let yMax = Math.max(...prems);
    const yPad = Math.max(Math.abs(yMax - yMin) * 0.2, 0.5);
    yMin -= yPad; yMax += yPad;

    const xS = d => pad.left + (d / maxDays) * cw;
    const yS = v => pad.top  + (1 - (v - yMin) / (yMax - yMin)) * ch;

    // grid
    g.strokeStyle = colors.grid + '44';
    g.lineWidth   = 1;

    // horizontal grid lines & y-axis labels
    const yTicks = 5;
    g.textAlign    = 'right';
    g.textBaseline = 'middle';
    g.font         = `11px system-ui`;
    g.fillStyle    = colors.grid;
    for (let i = 0; i <= yTicks; i++) {
      const v   = yMin + (yMax - yMin) * (i / yTicks);
      const y   = yS(v);
      g.beginPath(); g.moveTo(pad.left, y); g.lineTo(pad.left + cw, y); g.stroke();
      g.fillText(v.toFixed(1) + '%', pad.left - 6, y);
    }

    // zero line
    if (yMin < 0 && yMax > 0) {
      const y0 = yS(0);
      g.strokeStyle = colors.grid + '88';
      g.lineWidth   = 1.5;
      g.setLineDash([4, 4]);
      g.beginPath(); g.moveTo(pad.left, y0); g.lineTo(pad.left + cw, y0); g.stroke();
      g.setLineDash([]);
    }

    // x-axis labels
    g.textAlign    = 'center';
    g.textBaseline = 'top';
    g.fillStyle    = colors.grid;
    const xLabels = [0, 30, 60, 90, 180, 270, 365].filter(d => d <= maxDays + 10);
    for (const d of xLabels) {
      const x = xS(d);
      g.beginPath(); g.moveTo(x, pad.top + ch); g.lineTo(x, pad.top + ch + 4); g.strokeStyle = colors.grid + '66'; g.lineWidth = 1; g.stroke();
      g.fillText(d === 0 ? 'Perp' : d + 'd', x, pad.top + ch + 8);
    }

    // x-axis label
    g.fillStyle = colors.grid;
    g.font      = '11px system-ui';
    g.textAlign = 'center';
    g.fillText('Days to Expiry', pad.left + cw / 2, H - 6);

    // curve line through dated futures (not perp)
    if (data.points.length > 0) {
      const linePoints = data.points.filter(p => !p.isPerp);
      if (linePoints.length >= 2) {
        g.beginPath();
        g.strokeStyle = colors.accent + 'aa';
        g.lineWidth   = 1.5;
        g.setLineDash([5, 3]);
        linePoints.forEach((p, i) => {
          const x = xS(p.daysToExp), y = yS(p.annPrem);
          i === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
        });
        g.stroke();
        g.setLineDash([]);
      }
    }

    // draw points
    const hitZones = [];
    for (let i = 0; i < allPoints.length; i++) {
      const p    = allPoints[i];
      const x    = xS(p.daysToExp);
      const y    = yS(p.annPrem);
      const isHov = hoverIdx === i;

      const col = p.isPerp
        ? (p.annPrem >= 0 ? colors.up : colors.down)
        : colors.accent;

      // glow on hover
      if (isHov) {
        g.beginPath();
        g.arc(x, y, 10, 0, Math.PI * 2);
        g.fillStyle = col + '33';
        g.fill();
      }

      g.beginPath();
      g.arc(x, y, p.isPerp ? 7 : 5.5, 0, Math.PI * 2);
      g.fillStyle   = col;
      g.strokeStyle = dark ? '#000' : '#fff';
      g.lineWidth   = 1.5;
      g.fill();
      g.stroke();

      // label below perp
      if (p.isPerp) {
        g.fillStyle    = col;
        g.font         = 'bold 10px system-ui';
        g.textAlign    = 'center';
        g.textBaseline = 'top';
        g.fillText('PERP', x, y + 10);
      }

      hitZones.push({ x, y, p, i });
    }

    return hitZones;
  }

  // ── Interaction ──────────────────────────────────────────────────────────
  let hitZones = [];

  canvas.addEventListener('mousemove', e => {
    if (!lastData) return;
    const rect = canvas.getBoundingClientRect();
    const mx   = e.clientX - rect.left;
    const my   = e.clientY - rect.top;
    let closest = null, minDist = Infinity;
    for (const hz of hitZones) {
      const d = Math.hypot(hz.x - mx, hz.y - my);
      if (d < minDist) { minDist = d; closest = hz; }
    }
    if (closest && minDist < 28) {
      hoverIdx = closest.i;
      const p = closest.p;
      const col = p.annPrem >= 0 ? colors.up : colors.down;
      tooltip.innerHTML = `
        <div style="font-weight:700;margin-bottom:4px">${p.isPerp ? 'PERP (BTC-USDT-SWAP)' : p.instId}</div>
        <div>Days to expiry: <b>${p.isPerp ? '∞' : p.daysToExp.toFixed(1)}</b></div>
        <div>Mark price: <b>$${p.mark.toLocaleString(undefined, { maximumFractionDigits: 1 })}</b></div>
        <div>Ann. premium: <b style="color:${col}">${p.annPrem >= 0 ? '+' : ''}${p.annPrem.toFixed(2)}%</b></div>
      `;
      let tx = closest.x + 14, ty = closest.y - 10;
      if (tx + 220 > chartWrap.clientWidth) tx = closest.x - 230;
      if (ty < 0) ty = 4;
      tooltip.style.left    = tx + 'px';
      tooltip.style.top     = ty + 'px';
      tooltip.style.display = 'block';
    } else {
      hoverIdx  = null;
      tooltip.style.display = 'none';
    }
    hitZones = draw(lastData) || hitZones;
  });

  canvas.addEventListener('mouseleave', () => {
    hoverIdx = null;
    tooltip.style.display = 'none';
    if (lastData) hitZones = draw(lastData) || hitZones;
  });

  // ── Refresh loop ─────────────────────────────────────────────────────────
  function fmtUSD(v) { return '$' + v.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 }); }

  async function refresh() {
    try {
      const data = await fetchAll();
      lastData = data;

      spotEl.textContent = fmtUSD(data.spot);
      perpEl.textContent = fmtUSD(data.perpMk);
      const pct = data.perpAnnPrem;
      premEl.textContent = (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%';
      premEl.style.color = pct >= 0 ? colors.up : colors.down;
      updEl.textContent  = new Date().toLocaleTimeString();

      meta.textContent = `${data.points.length} dated contracts · ann. vs BTC-USDT spot`;
      hitZones = draw(data) || [];
    } catch (err) {
      meta.textContent = 'Error: ' + err.message;
    }
  }

  // resize
  const ro = new ResizeObserver(() => { if (lastData) hitZones = draw(lastData) || []; });
  ro.observe(chartWrap);
  ctx.onCleanup(() => ro.disconnect());

  // theme change
  ctx.onThemeChange(() => { if (lastData) hitZones = draw(lastData) || []; });

  await refresh();
  const timer = setInterval(refresh, 5000);
  ctx.onCleanup(() => clearInterval(timer));
}
