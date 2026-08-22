export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Layout ────────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    display:flex; flex-direction:column; height:100%;
    background:${colors.background}; color:${colors.text};
    font-family:system-ui,sans-serif; font-size:13px; overflow:hidden;
  `;

  // Loading state
  const loadEl = document.createElement('div');
  loadEl.style.cssText = `flex:1;display:flex;align-items:center;justify-content:center;opacity:.6;`;
  loadEl.textContent = 'Loading Deribit BTC options…';
  ctx.mount.appendChild(loadEl);

  // ── Fetch data ────────────────────────────────────────────────────────────
  let indexPrice, allContracts;
  try {
    const [idxRes, bookRes] = await Promise.all([
      ctx.data.http({ url: 'https://www.deribit.com/api/v2/public/get_index_price?index_name=btc_usd', cacheSeconds: 15 }),
      ctx.data.http({ url: 'https://www.deribit.com/api/v2/public/get_book_summary_by_currency?currency=BTC&kind=option', cacheSeconds: 30 }),
    ]);
    if (idxRes.status !== 200) throw new Error(`Index price error ${idxRes.status}`);
    if (bookRes.status !== 200) throw new Error(`Book summary error ${bookRes.status}`);
    indexPrice = idxRes.data.result.index_price;
    allContracts = bookRes.data.result;
  } catch (e) {
    loadEl.textContent = `Error: ${e.message}`;
    return;
  }

  // ── Parse contracts ───────────────────────────────────────────────────────
  // instrument_name: BTC-29MAR24-50000-C
  const parsed = allContracts
    .map(c => {
      const m = c.instrument_name.match(/^BTC-(\d{1,2}[A-Z]{3}\d{2})-(\d+)-([CP])$/);
      if (!m) return null;
      if (c.mark_iv == null || c.mark_iv <= 0) return null;
      return {
        expiry: m[1],
        strike: parseInt(m[2], 10),
        type: m[3] === 'C' ? 'call' : 'put',
        iv: c.mark_iv,
        oi: c.open_interest || 0,
        name: c.instrument_name,
      };
    })
    .filter(Boolean);

  // Group by expiry, sort by total OI descending
  const expiryMap = {};
  parsed.forEach(c => {
    if (!expiryMap[c.expiry]) expiryMap[c.expiry] = { contracts: [], oi: 0 };
    expiryMap[c.expiry].contracts.push(c);
    expiryMap[c.expiry].oi += c.oi;
  });

  // Sort expiries by date
  const monthOrder = { JAN:1,FEB:2,MAR:3,APR:4,MAY:5,JUN:6,JUL:7,AUG:8,SEP:9,OCT:10,NOV:11,DEC:12 };
  const parseExpiry = s => {
    const d = parseInt(s.slice(0,2)); const m = monthOrder[s.slice(2,5)]; const y = 2000+parseInt(s.slice(5));
    return new Date(y, m-1, d);
  };
  const expiries = Object.keys(expiryMap).sort((a,b) => parseExpiry(a)-parseExpiry(b));

  if (!expiries.length) {
    loadEl.textContent = 'No option data available.';
    return;
  }

  // Default to first expiry with decent OI
  const savedExpiry = ctx.state.expiry && expiries.includes(ctx.state.expiry) ? ctx.state.expiry : expiries[0];

  // ── Build UI ──────────────────────────────────────────────────────────────
  ctx.mount.innerHTML = '';
  ctx.mount.style.padding = '12px';

  // Header row
  const header = document.createElement('div');
  header.style.cssText = 'display:flex;align-items:center;gap:12px;margin-bottom:10px;flex-wrap:wrap;';

  const title = document.createElement('div');
  title.style.cssText = 'font-weight:700;font-size:15px;flex:0 0 auto;';
  title.textContent = 'BTC Volatility Smile';

  const spotBadge = document.createElement('div');
  spotBadge.style.cssText = `
    background:${colors.accent}22; border:1px solid ${colors.accent}55;
    border-radius:6px; padding:3px 10px; font-size:12px; color:${colors.accent}; font-weight:600;
  `;
  spotBadge.textContent = `Index: $${indexPrice.toLocaleString('en-US', {maximumFractionDigits:0})}`;

  const label = document.createElement('label');
  label.style.cssText = 'margin-left:auto;font-size:12px;opacity:.7;display:flex;align-items:center;gap:6px;';
  label.textContent = 'Expiry:';

  const select = document.createElement('select');
  select.style.cssText = `
    background:${colors.grid}; color:${colors.text}; border:1px solid ${colors.grid};
    border-radius:6px; padding:4px 8px; font-size:12px; cursor:pointer;
  `;
  expiries.forEach(exp => {
    const opt = document.createElement('option');
    opt.value = exp;
    opt.textContent = exp;
    if (exp === savedExpiry) opt.selected = true;
    select.appendChild(opt);
  });

  label.appendChild(select);
  header.append(title, spotBadge, label);
  ctx.mount.appendChild(header);

  // Canvas container
  const canvasWrap = document.createElement('div');
  canvasWrap.style.cssText = 'flex:1;position:relative;min-height:0;';
  ctx.mount.appendChild(canvasWrap);

  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'width:100%;height:100%;display:block;';
  canvasWrap.appendChild(canvas);

  // Tooltip
  const tooltip = document.createElement('div');
  tooltip.style.cssText = `
    position:absolute;pointer-events:none;background:${dark?'#1e2028':'#fff'};
    border:1px solid ${colors.grid};border-radius:8px;padding:8px 12px;font-size:12px;
    box-shadow:0 4px 16px #0004;display:none;white-space:nowrap;z-index:10;
  `;
  canvasWrap.appendChild(tooltip);

  // ── Draw function ─────────────────────────────────────────────────────────
  let currentExpiry = savedExpiry;

  function getFilteredData(expiry) {
    const contracts = expiryMap[expiry]?.contracts || [];
    const calls = contracts.filter(c => c.type === 'call').sort((a,b) => a.strike-b.strike);
    const puts  = contracts.filter(c => c.type === 'put').sort((a,b) => a.strike-b.strike);
    return { calls, puts };
  }

  function draw(expiry) {
    const dpr = window.devicePixelRatio || 1;
    const W = canvasWrap.clientWidth;
    const H = canvasWrap.clientHeight;
    canvas.width  = W * dpr;
    canvas.height = H * dpr;
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);

    const pad = { top: 30, right: 24, bottom: 48, left: 56 };
    const pw = W - pad.left - pad.right;
    const ph = H - pad.top - pad.bottom;

    if (pw < 40 || ph < 40) return;

    const { calls, puts } = getFilteredData(expiry);
    const all = [...calls, ...puts];
    if (!all.length) {
      g.fillStyle = colors.text;
      g.font = '14px system-ui';
      g.textAlign = 'center';
      g.fillText('No data for this expiry', W/2, H/2);
      return;
    }

    // Strike range: filter around index ±60%
    const lo = indexPrice * 0.40, hi = indexPrice * 1.60;
    const visible = all.filter(c => c.strike >= lo && c.strike <= hi);
    if (!visible.length) {
      // fallback: use all
    }
    const use = visible.length ? visible : all;

    const strikeMin = Math.min(...use.map(c => c.strike));
    const strikeMax = Math.max(...use.map(c => c.strike));
    const ivMin = Math.max(0, Math.min(...use.map(c => c.iv)) - 3);
    const ivMax = Math.max(...use.map(c => c.iv)) + 3;

    const xScale = s => pad.left + ((s - strikeMin) / (strikeMax - strikeMin || 1)) * pw;
    const yScale = v => pad.top + ph - ((v - ivMin) / (ivMax - ivMin || 1)) * ph;

    // Grid
    g.strokeStyle = colors.grid + '55';
    g.lineWidth = 1;
    const ivTicks = 5;
    for (let i = 0; i <= ivTicks; i++) {
      const iv = ivMin + (ivMax - ivMin) * (i / ivTicks);
      const y = yScale(iv);
      g.beginPath(); g.moveTo(pad.left, y); g.lineTo(W - pad.right, y); g.stroke();
      g.fillStyle = colors.text + 'aa';
      g.font = '11px system-ui';
      g.textAlign = 'right';
      g.fillText(iv.toFixed(1) + '%', pad.left - 6, y + 4);
    }

    // Strike gridlines + labels
    const strikeRange = strikeMax - strikeMin;
    const rawStep = strikeRange / 6;
    const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
    const strikeTick = Math.round(rawStep / mag) * mag || 1000;
    const firstTick = Math.ceil(strikeMin / strikeTick) * strikeTick;
    g.font = '11px system-ui';
    g.textAlign = 'center';
    for (let s = firstTick; s <= strikeMax; s += strikeTick) {
      const x = xScale(s);
      g.strokeStyle = colors.grid + '33';
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(x, pad.top); g.lineTo(x, H - pad.bottom); g.stroke();
      g.fillStyle = colors.text + 'aa';
      g.fillText(`$${(s/1000).toFixed(0)}k`, x, H - pad.bottom + 16);
    }

    // Axis labels
    g.fillStyle = colors.text + 'cc';
    g.font = '11px system-ui';
    g.save(); g.translate(13, pad.top + ph/2); g.rotate(-Math.PI/2);
    g.textAlign = 'center'; g.fillText('Implied Volatility (%)', 0, 0); g.restore();
    g.textAlign = 'center';
    g.fillText('Strike Price', pad.left + pw/2, H - 4);

    // Helper: draw a smooth line through sorted points
    function drawLine(pts, color, dash = []) {
      if (pts.length < 2) return;
      g.strokeStyle = color;
      g.lineWidth = 2;
      g.setLineDash(dash);
      g.beginPath();
      pts.forEach((p, i) => {
        const x = xScale(p.strike), y = yScale(p.iv);
        i === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
      });
      g.stroke();
      g.setLineDash([]);
    }

    const callColor = colors.up || '#26a69a';
    const putColor  = colors.down || '#ef5350';
    const filteredCalls = calls.filter(c => c.strike >= strikeMin && c.strike <= strikeMax);
    const filteredPuts  = puts.filter(c => c.strike >= strikeMin && c.strike <= strikeMax);

    drawLine(filteredCalls, callColor);
    drawLine(filteredPuts,  putColor);

    // Dots — size by OI
    const maxOI = Math.max(...use.map(c => c.oi), 1);
    function drawDots(pts, color) {
      pts.forEach(p => {
        const x = xScale(p.strike), y = yScale(p.iv);
        const r = 3 + Math.sqrt(p.oi / maxOI) * 5;
        g.beginPath();
        g.arc(x, y, r, 0, Math.PI * 2);
        g.fillStyle = color + 'bb';
        g.fill();
        g.strokeStyle = color;
        g.lineWidth = 1.5;
        g.stroke();
      });
    }
    drawDots(filteredCalls, callColor);
    drawDots(filteredPuts,  putColor);

    // Index price line
    if (indexPrice >= strikeMin && indexPrice <= strikeMax) {
      const xi = xScale(indexPrice);
      g.strokeStyle = colors.accent;
      g.lineWidth = 1.5;
      g.setLineDash([4, 4]);
      g.beginPath(); g.moveTo(xi, pad.top); g.lineTo(xi, H - pad.bottom); g.stroke();
      g.setLineDash([]);
      g.fillStyle = colors.accent;
      g.font = 'bold 11px system-ui';
      g.textAlign = 'center';
      g.fillText('Index', xi, pad.top - 6);
    }

    // Legend
    const leg = [
      { label: 'Calls', color: callColor },
      { label: 'Puts',  color: putColor },
    ];
    let lx = pad.left + 8;
    leg.forEach(({ label, color }) => {
      g.fillStyle = color;
      g.fillRect(lx, pad.top + 6, 20, 3);
      g.fillStyle = colors.text;
      g.font = '11px system-ui';
      g.textAlign = 'left';
      g.fillText(label, lx + 24, pad.top + 11);
      lx += 70;
    });
    // OI hint
    g.fillStyle = colors.text + '88';
    g.font = '10px system-ui';
    g.textAlign = 'left';
    g.fillText('● size = open interest', lx + 8, pad.top + 11);
  }

  // ── Tooltip hit-test ──────────────────────────────────────────────────────
  function getHitData(expiry) {
    const { calls, puts } = getFilteredData(expiry);
    const all = [...calls, ...puts];
    const lo = indexPrice * 0.40, hi = indexPrice * 1.60;
    const use = all.filter(c => c.strike >= lo && c.strike <= hi).length
      ? all.filter(c => c.strike >= lo && c.strike <= hi) : all;
    const strikeMin = Math.min(...use.map(c => c.strike));
    const strikeMax = Math.max(...use.map(c => c.strike));
    const ivMin = Math.max(0, Math.min(...use.map(c => c.iv)) - 3);
    const ivMax = Math.max(...use.map(c => c.iv)) + 3;
    const W = canvasWrap.clientWidth, H = canvasWrap.clientHeight;
    const pad = { top: 30, right: 24, bottom: 48, left: 56 };
    const pw = W - pad.left - pad.right, ph = H - pad.top - pad.bottom;
    const xScale = s => pad.left + ((s - strikeMin) / (strikeMax - strikeMin || 1)) * pw;
    const yScale = v => pad.top + ph - ((v - ivMin) / (ivMax - ivMin || 1)) * ph;
    return { all: use, xScale, yScale };
  }

  canvas.addEventListener('mousemove', e => {
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    const { all, xScale, yScale } = getHitData(currentExpiry);
    const maxOI = Math.max(...all.map(c => c.oi), 1);
    let best = null, bestDist = Infinity;
    all.forEach(p => {
      const x = xScale(p.strike), y = yScale(p.iv);
      const r = 3 + Math.sqrt(p.oi / maxOI) * 5;
      const dist = Math.hypot(mx - x, my - y);
      if (dist < r + 4 && dist < bestDist) { best = p; bestDist = dist; }
    });
    if (best) {
      const callColor = colors.up || '#26a69a';
      const putColor  = colors.down || '#ef5350';
      tooltip.style.display = 'block';
      tooltip.style.left = (xScale(best.strike) + 10) + 'px';
      tooltip.style.top  = (yScale(best.iv)  - 10) + 'px';
      tooltip.innerHTML = `
        <div style="font-weight:700;margin-bottom:4px;color:${best.type==='call'?callColor:putColor}">
          ${best.type.toUpperCase()} — Strike $${best.strike.toLocaleString()}
        </div>
        <div>IV: <b>${best.iv.toFixed(2)}%</b></div>
        <div>OI: <b>${best.oi.toLocaleString()}</b> BTC</div>
        <div style="opacity:.6;font-size:11px;margin-top:3px">${best.name}</div>
      `;
    } else {
      tooltip.style.display = 'none';
    }
  });
  canvas.addEventListener('mouseleave', () => { tooltip.style.display = 'none'; });

  // ── Expiry selector ───────────────────────────────────────────────────────
  select.addEventListener('change', () => {
    currentExpiry = select.value;
    ctx.setState({ expiry: currentExpiry });
    draw(currentExpiry);
  });

  // ── Initial draw + resize ─────────────────────────────────────────────────
  draw(currentExpiry);

  const ro = new ResizeObserver(() => draw(currentExpiry));
  ro.observe(canvasWrap);
  ctx.onCleanup(() => ro.disconnect());

  // Theme change
  const offTheme = ctx.onThemeChange(() => draw(currentExpiry));
  ctx.onCleanup(offTheme);
}
