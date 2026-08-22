export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── State ──────────────────────────────────────────────────────────────────
  const ASSETS = ['BTC', 'ETH', 'SOL'];
  let asset = ctx.state.asset || 'BTC';
  let tooltip = null;
  let chartData = null; // { points, perpBasis, fundingRate, fundingAnnual }

  // ── DOM ────────────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;display:flex;flex-direction:column;height:100%;box-sizing:border-box;background:${colors.background};color:${colors.text};overflow:hidden;`;

  // Header row
  const header = document.createElement('div');
  header.style.cssText = `display:flex;align-items:center;justify-content:space-between;padding:10px 14px 4px;flex-shrink:0;`;

  const title = document.createElement('div');
  title.style.cssText = `font-size:13px;font-weight:600;opacity:.7;letter-spacing:.04em;`;
  title.textContent = 'FUTURES BASIS CURVE';

  const tabs = document.createElement('div');
  tabs.style.cssText = `display:flex;gap:4px;`;
  ASSETS.forEach(a => {
    const btn = document.createElement('button');
    btn.dataset.asset = a;
    btn.textContent = a;
    btn.style.cssText = `padding:3px 10px;border-radius:4px;border:none;cursor:pointer;font-size:12px;font-weight:600;transition:all .15s;`;
    const active = a === asset;
    btn.style.background = active ? colors.accent : (dark ? '#ffffff18' : '#00000010');
    btn.style.color = active ? '#fff' : colors.text;
    btn.onclick = () => {
      asset = a;
      ctx.setState({ asset });
      ctx.emit('symbol', a);
      updateTabStyles();
      load();
    };
    tabs.appendChild(btn);
  });

  function updateTabStyles() {
    tabs.querySelectorAll('button').forEach(b => {
      const active = b.dataset.asset === asset;
      b.style.background = active ? colors.accent : (dark ? '#ffffff18' : '#00000010');
      b.style.color = active ? '#fff' : colors.text;
    });
  }

  header.appendChild(title);
  header.appendChild(tabs);
  ctx.mount.appendChild(header);

  // Stats bar
  const statsBar = document.createElement('div');
  statsBar.style.cssText = `display:flex;align-items:center;gap:20px;padding:4px 14px 6px;flex-shrink:0;flex-wrap:wrap;`;
  ctx.mount.appendChild(statsBar);

  // Canvas
  const canvasWrap = document.createElement('div');
  canvasWrap.style.cssText = `flex:1;position:relative;min-height:0;padding:0 6px 6px;box-sizing:border-box;`;
  ctx.mount.appendChild(canvasWrap);

  const canvas = document.createElement('canvas');
  canvas.style.cssText = `width:100%;height:100%;display:block;`;
  canvasWrap.appendChild(canvas);

  // Tooltip
  const tip = document.createElement('div');
  tip.style.cssText = `position:absolute;padding:6px 10px;background:${dark ? '#1e2232' : '#fff'};border:1px solid ${dark ? '#ffffff22' : '#00000018'};border-radius:6px;font-size:11px;line-height:1.6;pointer-events:none;display:none;z-index:10;box-shadow:0 2px 8px #0004;`;
  canvasWrap.appendChild(tip);

  // ── Helpers ────────────────────────────────────────────────────────────────
  function stat(label, value, color) {
    const el = document.createElement('div');
    el.style.cssText = `display:flex;flex-direction:column;`;
    el.innerHTML = `<span style="font-size:10px;opacity:.5;font-weight:600;letter-spacing:.05em;">${label}</span>
                    <span style="font-size:15px;font-weight:700;color:${color || colors.text};">${value}</span>`;
    return el;
  }

  function fmt(n, dp = 2) { return n == null ? '—' : n.toFixed(dp) + '%'; }
  function fmtPrice(n) { return n == null ? '—' : '$' + n.toLocaleString('en-US', { maximumFractionDigits: 2 }); }

  // ── Fetch ──────────────────────────────────────────────────────────────────
  async function load() {
    statsBar.innerHTML = `<span style="font-size:12px;opacity:.45;">Loading…</span>`;
    chartData = null;
    draw();

    try {
      const base = asset;  // e.g. BTC
      const spotId    = `${base}-USDT`;
      const perpId    = `${base}-USDT-SWAP`;
      const futUly    = `${base}-USD`;

      const [spotR, markR, futsR, fundR] = await Promise.all([
        ctx.data.http({ url: `https://www.okx.com/api/v5/market/ticker?instId=${spotId}`, cacheSeconds: 10 }),
        ctx.data.http({ url: `https://www.okx.com/api/v5/public/mark-price?instType=SWAP&instId=${perpId}`, cacheSeconds: 10 }),
        ctx.data.http({ url: `https://www.okx.com/api/v5/public/instruments?instType=FUTURES&uly=${futUly}`, cacheSeconds: 60 }),
        ctx.data.http({ url: `https://www.okx.com/api/v5/public/funding-rate?instId=${perpId}`, cacheSeconds: 10 }),
      ]);

      if (spotR.status !== 200 || !spotR.data?.data?.[0]) throw new Error('Spot fetch failed');
      if (markR.status !== 200 || !markR.data?.data?.[0]) throw new Error('Mark price fetch failed');
      if (futsR.status !== 200 || !futsR.data?.data)       throw new Error('Futures list fetch failed');

      const spotPrice  = parseFloat(spotR.data.data[0].last);
      const markPrice  = parseFloat(markR.data.data[0].markPx);
      const fundingRate = fundR.status === 200 && fundR.data?.data?.[0]
        ? parseFloat(fundR.data.data[0].fundingRate)
        : null;

      // Funding: 3 settlements per day × 365
      const fundingAnnual = fundingRate != null ? fundingRate * 3 * 365 * 100 : null;

      // Perp basis at day 0
      const perpBasis = ((markPrice / spotPrice) - 1) * 365 * 100;

      // Fetch tickers for all futures in parallel (batch)
      const instruments = futsR.data.data.filter(i => i.state === 'live');
      const now = Date.now();

      const tickerResults = await Promise.all(
        instruments.map(inst =>
          ctx.data.http({ url: `https://www.okx.com/api/v5/market/ticker?instId=${inst.instId}`, cacheSeconds: 10 })
        )
      );

      const points = [];
      instruments.forEach((inst, idx) => {
        const tr = tickerResults[idx];
        if (tr.status !== 200 || !tr.data?.data?.[0]) return;
        const last = parseFloat(tr.data.data[0].last);
        if (!last || !isFinite(last)) return;
        const expMs = parseFloat(inst.expTime);
        const days = (expMs - now) / 86400000;
        if (days <= 0) return;
        const annBasis = ((last / spotPrice) - 1) * (365 / days) * 100;
        points.push({ days, annBasis, instId: inst.instId, alias: inst.alias, price: last, expMs });
      });

      points.sort((a, b) => a.days - b.days);

      chartData = { points, perpBasis, fundingRate, fundingAnnual, spotPrice, markPrice };

      // Stats bar
      statsBar.innerHTML = '';
      statsBar.appendChild(stat('SPOT', fmtPrice(spotPrice)));
      statsBar.appendChild(stat('PERP MARK', fmtPrice(markPrice)));

      const perpColor = perpBasis >= 0 ? colors.up : colors.down;
      statsBar.appendChild(stat('PERP BASIS (ann.)', fmt(perpBasis), perpColor));

      const fColor = fundingAnnual == null ? colors.text : (fundingAnnual >= 0 ? colors.up : colors.down);
      statsBar.appendChild(stat('FUNDING (ann.)', fundingAnnual == null ? '—' : fmt(fundingAnnual), fColor));

      draw();
    } catch (e) {
      statsBar.innerHTML = `<span style="font-size:12px;color:${colors.down};">Error: ${e.message}</span>`;
      chartData = null;
      draw();
    }
  }

  // ── Draw ───────────────────────────────────────────────────────────────────
  function draw() {
    const dpr = window.devicePixelRatio || 1;
    const W = canvasWrap.clientWidth;
    const H = canvasWrap.clientHeight;
    canvas.width  = W * dpr;
    canvas.height = H * dpr;
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);

    const PAD = { top: 18, right: 20, bottom: 36, left: 54 };
    const cw = W - PAD.left - PAD.right;
    const ch = H - PAD.top  - PAD.bottom;

    g.clearRect(0, 0, W, H);

    if (!chartData || chartData.points.length === 0) {
      if (chartData) {
        // No futures points but loaded
        g.fillStyle = colors.text;
        g.globalAlpha = .3;
        g.font = '13px system-ui';
        g.textAlign = 'center';
        g.fillText('No futures data', W / 2, H / 2);
        g.globalAlpha = 1;
      }
      return;
    }

    const { points, perpBasis } = chartData;

    // All y values including perp
    const allY = [perpBasis, ...points.map(p => p.annBasis)];
    const allX = [0, ...points.map(p => p.days)];

    const yMin = Math.min(...allY);
    const yMax = Math.max(...allY);
    const yPad = Math.max(Math.abs(yMax - yMin) * 0.2, 0.5);
    const yLo  = yMin - yPad;
    const yHi  = yMax + yPad;

    const xMin = 0;
    const xMax = Math.max(...allX) * 1.06;

    const tx = x => PAD.left + (x - xMin) / (xMax - xMin) * cw;
    const ty = y => PAD.top  + (yHi - y) / (yHi - yLo) * ch;
    const zero = ty(0);

    // Zero line
    if (zero >= PAD.top && zero <= PAD.top + ch) {
      g.beginPath();
      g.moveTo(PAD.left, zero);
      g.lineTo(PAD.left + cw, zero);
      g.strokeStyle = dark ? '#ffffff18' : '#00000012';
      g.lineWidth = 1;
      g.setLineDash([4, 4]);
      g.stroke();
      g.setLineDash([]);
    }

    // Grid lines Y
    const yRange = yHi - yLo;
    const yStep = niceStep(yRange / 5);
    const yStart = Math.ceil(yLo / yStep) * yStep;
    g.font = `10px system-ui`;
    g.textAlign = 'right';
    for (let y = yStart; y <= yHi + 0.001; y += yStep) {
      const py = ty(y);
      if (py < PAD.top - 2 || py > PAD.top + ch + 2) continue;
      g.beginPath();
      g.moveTo(PAD.left, py);
      g.lineTo(PAD.left + cw, py);
      g.strokeStyle = dark ? '#ffffff0c' : '#0000000a';
      g.lineWidth = 1;
      g.stroke();
      g.fillStyle = colors.text;
      g.globalAlpha = .45;
      g.fillText(y.toFixed(1) + '%', PAD.left - 4, py + 3.5);
      g.globalAlpha = 1;
    }

    // Build full series: perp at 0 + sorted futures
    const series = [{ days: 0, annBasis: perpBasis, isPerp: true }, ...points];

    // Gradient fill under curve
    const grad = g.createLinearGradient(0, PAD.top, 0, PAD.top + ch);
    const upC   = colors.up   || '#26a69a';
    const downC = colors.down || '#ef5350';
    const overallPos = perpBasis >= 0 && points.every(p => p.annBasis >= 0);
    const overallNeg = perpBasis <  0 && points.every(p => p.annBasis <  0);
    if (overallPos) {
      grad.addColorStop(0, upC + '44');
      grad.addColorStop(1, upC + '08');
    } else if (overallNeg) {
      grad.addColorStop(0, downC + '08');
      grad.addColorStop(1, downC + '44');
    } else {
      grad.addColorStop(0, upC + '33');
      grad.addColorStop(0.5, upC + '11');
      grad.addColorStop(1, downC + '22');
    }

    g.beginPath();
    series.forEach((p, i) => {
      const px = tx(p.days), py = ty(p.annBasis);
      i === 0 ? g.moveTo(px, py) : g.lineTo(px, py);
    });
    g.lineTo(tx(series[series.length - 1].days), ty(yLo));
    g.lineTo(tx(0), ty(yLo));
    g.closePath();
    g.fillStyle = grad;
    g.fill();

    // Curve line
    g.beginPath();
    series.forEach((p, i) => {
      const px = tx(p.days), py = ty(p.annBasis);
      i === 0 ? g.moveTo(px, py) : g.lineTo(px, py);
    });
    g.strokeStyle = colors.accent || '#5b8af7';
    g.lineWidth = 2;
    g.lineJoin = 'round';
    g.stroke();

    // Dots
    series.forEach(p => {
      const px = tx(p.days), py = ty(p.annBasis);
      const col = p.annBasis >= 0 ? upC : downC;
      g.beginPath();
      g.arc(px, py, p.isPerp ? 5 : 4, 0, Math.PI * 2);
      g.fillStyle = col;
      g.fill();
      g.strokeStyle = dark ? '#000' : '#fff';
      g.lineWidth = 1.5;
      g.stroke();
    });

    // X axis labels (days)
    g.font = '10px system-ui';
    g.textAlign = 'center';
    g.fillStyle = colors.text;
    series.forEach(p => {
      const px = tx(p.days);
      const label = p.isPerp ? 'PERP' : `${Math.round(p.days)}d`;
      g.globalAlpha = .5;
      g.fillText(label, px, PAD.top + ch + 16);
      g.globalAlpha = 1;
    });

    // Axes
    g.beginPath();
    g.moveTo(PAD.left, PAD.top);
    g.lineTo(PAD.left, PAD.top + ch);
    g.lineTo(PAD.left + cw, PAD.top + ch);
    g.strokeStyle = dark ? '#ffffff22' : '#00000018';
    g.lineWidth = 1;
    g.stroke();

    // Tooltip hit areas (stored for mouse)
    canvas._series = series;
    canvas._tx = tx;
    canvas._ty = ty;
  }

  function niceStep(raw) {
    const exp = Math.pow(10, Math.floor(Math.log10(raw)));
    const frac = raw / exp;
    if (frac < 1.5) return exp;
    if (frac < 3.5) return 2 * exp;
    if (frac < 7.5) return 5 * exp;
    return 10 * exp;
  }

  // ── Tooltip mouse ──────────────────────────────────────────────────────────
  canvas.addEventListener('mousemove', e => {
    if (!canvas._series) { tip.style.display = 'none'; return; }
    const rect = canvasWrap.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    let best = null, bestD = Infinity;
    canvas._series.forEach(p => {
      const px = canvas._tx(p.days), py = canvas._ty(p.annBasis);
      const d = Math.hypot(mx - px, my - py);
      if (d < bestD) { bestD = d; best = p; }
    });
    if (best && bestD < 28) {
      const col = best.annBasis >= 0 ? (colors.up || '#26a69a') : (colors.down || '#ef5350');
      tip.style.display = 'block';
      tip.style.color = colors.text;
      tip.innerHTML = `<b style="color:${col}">${best.isPerp ? 'PERP' : best.instId}</b><br>
        ${best.isPerp ? '' : `Expiry: <b>${Math.round(best.days)}d</b><br>`}
        Price: <b>${best.price != null ? '$' + best.price.toLocaleString('en-US', { maximumFractionDigits: 4 }) : '—'}</b><br>
        Ann. Basis: <b style="color:${col}">${best.annBasis.toFixed(3)}%</b>`;
      const tipW = 190, tipH = 80;
      let lx = e.clientX - rect.left + 12;
      let ly = e.clientY - rect.top  - 10;
      if (lx + tipW > canvasWrap.clientWidth - 4)  lx -= tipW + 20;
      if (ly + tipH > canvasWrap.clientHeight - 4) ly -= tipH + 10;
      tip.style.left = lx + 'px';
      tip.style.top  = ly + 'px';
    } else {
      tip.style.display = 'none';
    }
  });
  canvas.addEventListener('mouseleave', () => { tip.style.display = 'none'; });

  // ── Resize ─────────────────────────────────────────────────────────────────
  const ro = new ResizeObserver(() => draw());
  ro.observe(ctx.mount);
  ctx.onCleanup(() => ro.disconnect());

  // ── Theme change ───────────────────────────────────────────────────────────
  ctx.onThemeChange(() => draw());

  // ── Wire ───────────────────────────────────────────────────────────────────
  const off = ctx.on('symbol', s => {
    const a = ASSETS.find(x => x === s || x === s?.split('-')[0]?.toUpperCase());
    if (a && a !== asset) { asset = a; ctx.setState({ asset }); updateTabStyles(); load(); }
  });
  ctx.onCleanup(off);

  // ── Poll ───────────────────────────────────────────────────────────────────
  await load();
  const iv = setInterval(load, 15000);
  ctx.onCleanup(() => clearInterval(iv));
}
