export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Layout ────────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    background:${colors.background};color:${colors.text};
    font-family:system-ui,sans-serif;display:flex;flex-direction:column;
    height:100%;box-sizing:border-box;padding:12px 16px;overflow:hidden;
  `;

  const header = document.createElement('div');
  header.style.cssText = 'display:flex;align-items:baseline;gap:16px;margin-bottom:8px;flex-shrink:0';
  header.innerHTML = `
    <span style="font-size:14px;font-weight:700;letter-spacing:.05em">BTC Futures Curve</span>
    <span id="hdr-spot" style="font-size:12px;color:${colors.text}88"></span>
    <span style="margin-left:auto;font-size:11px;color:${colors.text}55" id="hdr-ts"></span>
  `;
  ctx.mount.appendChild(header);

  const chartWrap = document.createElement('div');
  chartWrap.style.cssText = 'flex:1;min-height:0;position:relative';
  ctx.mount.appendChild(chartWrap);

  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'width:100%;height:100%';
  chartWrap.appendChild(canvas);

  const tooltip = document.createElement('div');
  tooltip.style.cssText = `
    position:absolute;pointer-events:none;display:none;
    background:${dark ? '#1e2130' : '#fff'};border:1px solid ${colors.grid};
    border-radius:6px;padding:6px 10px;font-size:12px;line-height:1.6;
    box-shadow:0 2px 8px #0004;z-index:10;
  `;
  chartWrap.appendChild(tooltip);

  // ── State ─────────────────────────────────────────────────────────────────
  let points = [];   // { days, ann, label, isPerp }
  let spotPx = 0;

  // ── Fetch ─────────────────────────────────────────────────────────────────
  async function fetchAll() {
    const BASE = 'https://www.okx.com';
    const get = url => ctx.data.http({ url, cacheSeconds: 8 });

    const [instRes, spotRes, perpRes] = await Promise.all([
      get(`${BASE}/api/v5/public/instruments?instType=FUTURES&uly=BTC-USD`),
      get(`${BASE}/api/v5/market/ticker?instId=BTC-USDT`),
      get(`${BASE}/api/v5/public/mark-price?instType=SWAP&instId=BTC-USDT-SWAP`),
    ]);

    if (instRes.status !== 200 || spotRes.status !== 200 || perpRes.status !== 200) {
      throw new Error(`HTTP error: inst=${instRes.status} spot=${spotRes.status} perp=${perpRes.status}`);
    }

    const instruments = instRes.data.data;   // array of futures instruments
    spotPx = parseFloat(spotRes.data.data[0].last);
    const perpMark = parseFloat(perpRes.data.data[0].markPx);
    const now = Date.now();

    // Fetch all future tickers in parallel
    const tickerRes = await Promise.all(
      instruments.map(ins => get(`${BASE}/api/v5/market/ticker?instId=${ins.instId}`))
    );

    const newPoints = [];

    // Perp at day=0
    const perpAnn = (perpMark / spotPx - 1) * 365;
    newPoints.push({ days: 0, ann: perpAnn * 100, label: 'PERP', price: perpMark, isPerp: true });

    // Dated futures
    instruments.forEach((ins, i) => {
      const tr = tickerRes[i];
      if (tr.status !== 200) return;
      const last = parseFloat(tr.data.data[0]?.last);
      if (!last) return;
      const expMs = parseInt(ins.expTime, 10);
      const days = (expMs - now) / 86400000;
      if (days < 0) return;
      const ann = ((last / spotPx - 1) / (days / 365)) * 100;
      const expLabel = ins.instId.split('-').slice(-1)[0]; // e.g. "260821"
      // Format as YYMMDD -> DD-Mon-YY
      const y = '20' + expLabel.slice(0, 2);
      const m = expLabel.slice(2, 4);
      const d = expLabel.slice(4, 6);
      const mon = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][parseInt(m,10)-1];
      newPoints.push({ days, ann: ann, label: `${d} ${mon} ${y}`, price: last, isPerp: false });
    });

    newPoints.sort((a, b) => a.days - b.days);
    points = newPoints;

    // Update header
    document.getElementById('hdr-spot').textContent =
      `Spot $${spotPx.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
    document.getElementById('hdr-ts').textContent =
      'Updated ' + new Date().toLocaleTimeString();

    draw();
  }

  // ── Drawing ───────────────────────────────────────────────────────────────
  const PAD = { top: 20, right: 24, bottom: 48, left: 56 };

  function draw() {
    const dpr = window.devicePixelRatio || 1;
    const W = chartWrap.clientWidth;
    const H = chartWrap.clientHeight;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);

    if (!points.length) {
      g.fillStyle = colors.text + '55';
      g.font = '13px system-ui';
      g.textAlign = 'center';
      g.fillText('Loading…', W / 2, H / 2);
      return;
    }

    const plotW = W - PAD.left - PAD.right;
    const plotH = H - PAD.top - PAD.bottom;

    const maxDays = Math.max(...points.map(p => p.days), 10);
    const annVals = points.map(p => p.ann);
    const annMin = Math.min(...annVals);
    const annMax = Math.max(...annVals);
    const annPad = Math.max((annMax - annMin) * 0.2, 1);
    const yMin = annMin - annPad;
    const yMax = annMax + annPad;

    const xScale = v => PAD.left + (v / maxDays) * plotW;
    const yScale = v => PAD.top + plotH - ((v - yMin) / (yMax - yMin)) * plotH;

    // Grid lines + Y axis labels
    g.strokeStyle = colors.grid + '55';
    g.lineWidth = 1;
    const yTicks = niceTicksFor(yMin, yMax, 5);
    yTicks.forEach(t => {
      const y = yScale(t);
      g.beginPath(); g.moveTo(PAD.left, y); g.lineTo(W - PAD.right, y); g.stroke();
      g.fillStyle = colors.text + '88';
      g.font = `11px system-ui`;
      g.textAlign = 'right';
      g.fillText(t.toFixed(1) + '%', PAD.left - 6, y + 4);
    });

    // Zero line
    if (yMin < 0 && yMax > 0) {
      const y0 = yScale(0);
      g.strokeStyle = colors.text + '33';
      g.lineWidth = 1;
      g.setLineDash([4, 4]);
      g.beginPath(); g.moveTo(PAD.left, y0); g.lineTo(W - PAD.right, y0); g.stroke();
      g.setLineDash([]);
    }

    // Axes
    g.strokeStyle = colors.grid;
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(PAD.left, PAD.top);
    g.lineTo(PAD.left, PAD.top + plotH);
    g.lineTo(PAD.left + plotW, PAD.top + plotH);
    g.stroke();

    // Curve (connect non-perp points sorted by days)
    const curvePoints = points.filter(p => !p.isPerp);
    const allCurveWithPerp = [...points].sort((a, b) => a.days - b.days);

    // Draw line through all points including perp
    g.beginPath();
    g.strokeStyle = colors.accent + 'cc';
    g.lineWidth = 2;
    allCurveWithPerp.forEach((p, i) => {
      const x = xScale(p.days);
      const y = yScale(p.ann);
      if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
    });
    g.stroke();

    // Shaded area under curve
    if (allCurveWithPerp.length > 1) {
      g.beginPath();
      allCurveWithPerp.forEach((p, i) => {
        const x = xScale(p.days);
        const y = yScale(p.ann);
        if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
      });
      const lastX = xScale(allCurveWithPerp[allCurveWithPerp.length - 1].days);
      const firstX = xScale(allCurveWithPerp[0].days);
      const base = yScale(Math.max(yMin, 0));
      g.lineTo(lastX, base);
      g.lineTo(firstX, base);
      g.closePath();
      g.fillStyle = colors.accent + '18';
      g.fill();
    }

    // Draw dots
    points.forEach(p => {
      const x = xScale(p.days);
      const y = yScale(p.ann);
      const positive = p.ann >= 0;
      const col = positive ? colors.up : colors.down;

      g.beginPath();
      g.arc(x, y, p.isPerp ? 6 : 5, 0, Math.PI * 2);
      g.fillStyle = col;
      g.fill();
      g.strokeStyle = colors.background;
      g.lineWidth = 1.5;
      g.stroke();

      // X-axis label
      g.save();
      g.translate(x, PAD.top + plotH + 12);
      g.rotate(-Math.PI / 4);
      g.fillStyle = colors.text + (p.isPerp ? 'cc' : '88');
      g.font = `${p.isPerp ? '11px' : '10px'} system-ui`;
      g.textAlign = 'right';
      g.fillText(p.isPerp ? 'PERP' : p.label, 0, 0);
      g.restore();
    });

    // X axis title
    g.fillStyle = colors.text + '55';
    g.font = '11px system-ui';
    g.textAlign = 'center';
    g.fillText('Days to Expiry', PAD.left + plotW / 2, H - 4);

    // Y axis title
    g.save();
    g.translate(12, PAD.top + plotH / 2);
    g.rotate(-Math.PI / 2);
    g.fillStyle = colors.text + '55';
    g.font = '11px system-ui';
    g.textAlign = 'center';
    g.fillText('Ann. Premium %', 0, 0);
    g.restore();

    // Store hit areas for tooltip
    canvas._hitPoints = points.map(p => ({ x: xScale(p.days), y: yScale(p.ann), ...p }));
  }

  // ── Tooltip ───────────────────────────────────────────────────────────────
  canvas.addEventListener('mousemove', e => {
    const hits = canvas._hitPoints;
    if (!hits) return;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    let closest = null, minD = Infinity;
    hits.forEach(h => {
      const d = Math.hypot(mx - h.x, my - h.y);
      if (d < minD) { minD = d; closest = h; }
    });
    if (closest && minD < 40) {
      const annColor = closest.ann >= 0 ? colors.up : colors.down;
      tooltip.innerHTML = `
        <div style="font-weight:700;margin-bottom:2px">${closest.isPerp ? 'Perpetual Swap' : closest.label}</div>
        <div>Days to expiry: <b>${closest.isPerp ? '∞' : closest.days.toFixed(1)}</b></div>
        <div>Price: <b>$${closest.price.toLocaleString(undefined,{maximumFractionDigits:1})}</b></div>
        <div>Ann. premium: <b style="color:${annColor}">${closest.ann >= 0 ? '+' : ''}${closest.ann.toFixed(2)}%</b></div>
      `;
      const W = chartWrap.clientWidth;
      let left = closest.x + 12;
      if (left + 210 > W) left = closest.x - 220;
      tooltip.style.left = left + 'px';
      tooltip.style.top = Math.max(4, closest.y - 40) + 'px';
      tooltip.style.display = 'block';
    } else {
      tooltip.style.display = 'none';
    }
  });
  canvas.addEventListener('mouseleave', () => { tooltip.style.display = 'none'; });

  // ── Nice ticks ────────────────────────────────────────────────────────────
  function niceTicksFor(min, max, count) {
    const range = max - min;
    const step = Math.pow(10, Math.floor(Math.log10(range / count)));
    const nice = [1, 2, 2.5, 5, 10].find(n => (range / (n * step)) <= count) * step;
    const start = Math.ceil(min / nice) * nice;
    const ticks = [];
    for (let v = start; v <= max + nice * 0.01; v += nice) ticks.push(parseFloat(v.toFixed(10)));
    return ticks;
  }

  // ── Resize ────────────────────────────────────────────────────────────────
  const ro = new ResizeObserver(() => draw());
  ro.observe(chartWrap);
  ctx.onCleanup(() => ro.disconnect());

  // ── Theme change ──────────────────────────────────────────────────────────
  ctx.onThemeChange(() => draw());

  // ── Initial load + poll ───────────────────────────────────────────────────
  // Show loading state
  draw();

  try {
    await fetchAll();
  } catch (err) {
    ctx.mount.innerHTML = `<div style="padding:20px;color:${colors.down};font-size:13px">Error: ${err.message}</div>`;
    return;
  }

  const interval = setInterval(async () => {
    try { await fetchAll(); } catch (_) {}
  }, 15_000);
  ctx.onCleanup(() => clearInterval(interval));
}
