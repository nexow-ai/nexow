export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── State ──────────────────────────────────────────────────────────────────
  let currency = ctx.state.currency || 'BTC';
  let selectedExpiry = ctx.state.selectedExpiry || null;

  // ── Root layout ────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    background:${colors.background};color:${colors.text};
    font-family:system-ui,sans-serif;font-size:13px;
    display:flex;flex-direction:column;height:100%;box-sizing:border-box;overflow:hidden;
  `;

  // Header bar
  const header = document.createElement('div');
  header.style.cssText = `
    display:flex;align-items:center;gap:10px;padding:8px 12px;
    border-bottom:1px solid ${colors.grid};flex-shrink:0;
  `;

  const title = document.createElement('div');
  title.style.cssText = `font-weight:700;font-size:14px;flex:1`;
  title.textContent = 'Deribit Options';

  // Currency toggle
  const toggle = document.createElement('div');
  toggle.style.cssText = `display:flex;gap:4px;`;
  ['BTC','ETH'].forEach(c => {
    const btn = document.createElement('button');
    btn.textContent = c;
    btn.dataset.ccy = c;
    btn.style.cssText = `
      padding:3px 10px;border-radius:4px;border:1px solid ${colors.grid};
      cursor:pointer;font-size:12px;font-weight:600;transition:all .15s;
      background:${c===currency?colors.accent:colors.background};
      color:${c===currency?'#fff':colors.text};
    `;
    btn.onclick = () => { if (c !== currency) { currency = c; selectedExpiry = null; ctx.setState({ currency, selectedExpiry }); refreshAll(); } };
    toggle.appendChild(btn);
  });

  header.appendChild(title);
  header.appendChild(toggle);
  ctx.mount.appendChild(header);

  // Expiry selector row
  const expiryRow = document.createElement('div');
  expiryRow.style.cssText = `
    display:flex;align-items:center;gap:6px;padding:6px 12px;
    border-bottom:1px solid ${colors.grid};flex-shrink:0;overflow-x:auto;
    scrollbar-width:none;
  `;

  // Two-panel body
  const body = document.createElement('div');
  body.style.cssText = `display:flex;flex:1;min-height:0;gap:0;`;

  // Left: smile chart
  const smilePanel = document.createElement('div');
  smilePanel.style.cssText = `flex:1;min-width:0;padding:8px 12px;display:flex;flex-direction:column;`;

  const smileTitle = document.createElement('div');
  smileTitle.style.cssText = `font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.06em;opacity:.6;margin-bottom:4px;`;
  smileTitle.textContent = 'Volatility Smile';

  const smileCanvas = document.createElement('canvas');
  smileCanvas.style.cssText = `flex:1;min-height:0;width:100%;display:block;`;

  smilePanel.appendChild(smileTitle);
  smilePanel.appendChild(smileCanvas);

  // Divider
  const divider = document.createElement('div');
  divider.style.cssText = `width:1px;background:${colors.grid};flex-shrink:0;`;

  // Right: term structure
  const termPanel = document.createElement('div');
  termPanel.style.cssText = `width:280px;min-width:200px;padding:8px 12px;display:flex;flex-direction:column;flex-shrink:0;`;

  const termTitle = document.createElement('div');
  termTitle.style.cssText = `font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.06em;opacity:.6;margin-bottom:4px;`;
  termTitle.textContent = 'Term Structure (ATM IV)';

  const termCanvas = document.createElement('canvas');
  termCanvas.style.cssText = `flex:1;min-height:0;width:100%;display:block;`;

  termPanel.appendChild(termTitle);
  termPanel.appendChild(termCanvas);

  body.appendChild(smilePanel);
  body.appendChild(divider);
  body.appendChild(termPanel);

  ctx.mount.appendChild(expiryRow);
  ctx.mount.appendChild(body);

  // Tooltip
  const tooltip = document.createElement('div');
  tooltip.style.cssText = `
    position:fixed;background:${dark?'#1e2030':'#fff'};
    border:1px solid ${colors.grid};border-radius:6px;
    padding:7px 10px;font-size:12px;pointer-events:none;
    box-shadow:0 3px 12px rgba(0,0,0,.2);z-index:9999;display:none;line-height:1.6;
  `;
  document.body.appendChild(tooltip);
  ctx.onCleanup(() => tooltip.remove());

  // Loading state
  function showLoading(msg) {
    smileCanvas.getContext('2d').clearRect(0, 0, smileCanvas.width, smileCanvas.height);
    termCanvas.getContext('2d').clearRect(0, 0, termCanvas.width, termCanvas.height);
    const sc = smileCanvas.getContext('2d');
    sc.fillStyle = colors.text;
    sc.font = '13px system-ui';
    sc.textAlign = 'center';
    sc.fillText(msg, smileCanvas.width / 2, smileCanvas.height / 2);
  }

  // ── Data ───────────────────────────────────────────────────────────────────
  let allData = [];
  let indexPrice = 0;
  let expiries = [];
  let termStructure = []; // [{ expiry, label, atmIV, daysToExpiry }]
  let smilePoints = { calls: [], puts: [] }; // for selected expiry
  let smileHitAreas = [];

  async function fetchData() {
    const indexName = currency === 'BTC' ? 'btc_usd' : 'eth_usd';
    const [bookRes, idxRes] = await Promise.all([
      ctx.data.http({ url: `https://www.deribit.com/api/v2/public/get_book_summary_by_currency?currency=${currency}&kind=option`, cacheSeconds: 20 }),
      ctx.data.http({ url: `https://www.deribit.com/api/v2/public/get_index_price?index_name=${indexName}`, cacheSeconds: 10 }),
    ]);

    if (bookRes.status !== 200) throw new Error(`Book API ${bookRes.status}`);
    if (idxRes.status !== 200) throw new Error(`Index API ${idxRes.status}`);

    indexPrice = idxRes.data.result.index_price;
    allData = bookRes.data.result.filter(r => r.mark_iv != null && r.mark_iv > 0);

    // Parse instrument names: CCY-DDMMMYY-STRIKE-{C|P}
    allData = allData.map(r => {
      const parts = r.instrument_name.split('-');
      return {
        ...r,
        expiry: parts[1],
        strike: parseFloat(parts[2]),
        type: parts[3], // 'C' or 'P'
      };
    });

    // Build sorted expiries with days-to-expiry
    const expirySet = new Set(allData.map(r => r.expiry));
    const now = Date.now();
    expiries = Array.from(expirySet).map(e => {
      const d = parseExpiry(e);
      return { expiry: e, label: e, ms: d, daysToExpiry: Math.max(0, (d - now) / 86400000) };
    }).sort((a, b) => a.ms - b.ms);

    // Build term structure: for each expiry, find ATM IV
    // ATM = closest call+put pair to the index price, average their IVs
    termStructure = expiries.map(({ expiry, label, daysToExpiry }) => {
      const exContracts = allData.filter(r => r.expiry === expiry);
      const underlying = exContracts[0]?.underlying_price || indexPrice;

      // Find the strike closest to underlying
      const strikes = [...new Set(exContracts.map(r => r.strike))].sort((a, b) => a - b);
      if (!strikes.length) return null;
      const atmStrike = strikes.reduce((best, s) => Math.abs(s - underlying) < Math.abs(best - underlying) ? s : best, strikes[0]);

      const atmContracts = exContracts.filter(r => r.strike === atmStrike);
      const ivVals = atmContracts.map(r => r.mark_iv).filter(v => v > 0);
      if (!ivVals.length) return null;
      const atmIV = ivVals.reduce((a, b) => a + b, 0) / ivVals.length;
      return { expiry, label, atmIV, daysToExpiry, underlying };
    }).filter(Boolean);

    // Default: first expiry with decent liquidity or just first
    if (!selectedExpiry || !expiries.find(e => e.expiry === selectedExpiry)) {
      const candidate = expiries.find(e => {
        const ex = allData.filter(r => r.expiry === e.expiry && r.open_interest > 0);
        return ex.length >= 4;
      }) || expiries[0];
      if (candidate) selectedExpiry = candidate.expiry;
    }
  }

  function parseExpiry(str) {
    // DDMMMYY e.g. 25JAN25
    const months = { JAN:0,FEB:1,MAR:2,APR:3,MAY:4,JUN:5,JUL:6,AUG:7,SEP:8,OCT:9,NOV:10,DEC:11 };
    const day = parseInt(str.slice(0, 2));
    const mon = months[str.slice(2, 5).toUpperCase()];
    const yr = 2000 + parseInt(str.slice(5));
    return new Date(yr, mon, day, 8, 0, 0).getTime(); // Deribit expires at 08:00 UTC
  }

  function buildSmilePoints() {
    const contracts = allData.filter(r => r.expiry === selectedExpiry);
    const underlying = contracts[0]?.underlying_price || indexPrice;
    const range = underlying * 0.65;

    const calls = contracts
      .filter(r => r.type === 'C' && Math.abs(r.strike - underlying) < range)
      .sort((a, b) => a.strike - b.strike);
    const puts = contracts
      .filter(r => r.type === 'P' && Math.abs(r.strike - underlying) < range)
      .sort((a, b) => a.strike - b.strike);

    smilePoints = { calls, puts, underlying };
  }

  // ── Draw smile ─────────────────────────────────────────────────────────────
  function drawSmile() {
    const canvas = smileCanvas;
    const dpr = window.devicePixelRatio || 1;
    const W = canvas.offsetWidth;
    const H = canvas.offsetHeight;
    if (W < 10 || H < 10) return;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    const ctx2 = canvas.getContext('2d');
    ctx2.scale(dpr, dpr);
    ctx2.clearRect(0, 0, W, H);

    const pad = { top: 20, right: 20, bottom: 40, left: 50 };
    const plotW = W - pad.left - pad.right;
    const plotH = H - pad.top - pad.bottom;

    const { calls, puts, underlying } = smilePoints;
    const allPts = [...calls, ...puts];
    if (!allPts.length) {
      ctx2.fillStyle = colors.text;
      ctx2.font = '13px system-ui';
      ctx2.textAlign = 'center';
      ctx2.fillText('No data for this expiry', W / 2, H / 2);
      return;
    }

    const strikes = allPts.map(p => p.strike);
    const ivs = allPts.map(p => p.mark_iv);
    const minStrike = Math.min(...strikes);
    const maxStrike = Math.max(...strikes);
    const minIV = Math.max(0, Math.min(...ivs) - 3);
    const maxIV = Math.max(...ivs) + 5;

    const xScale = s => pad.left + ((s - minStrike) / (maxStrike - minStrike || 1)) * plotW;
    const yScale = v => pad.top + (1 - (v - minIV) / (maxIV - minIV || 1)) * plotH;

    // Grid lines
    ctx2.strokeStyle = colors.grid;
    ctx2.lineWidth = 0.5;
    const ivTicks = 5;
    for (let i = 0; i <= ivTicks; i++) {
      const v = minIV + (maxIV - minIV) * (i / ivTicks);
      const y = yScale(v);
      ctx2.beginPath();
      ctx2.moveTo(pad.left, y);
      ctx2.lineTo(pad.left + plotW, y);
      ctx2.stroke();
      ctx2.fillStyle = colors.text;
      ctx2.font = `10px system-ui`;
      ctx2.textAlign = 'right';
      ctx2.globalAlpha = 0.7;
      ctx2.fillText(v.toFixed(1) + '%', pad.left - 4, y + 3);
      ctx2.globalAlpha = 1;
    }

    // Strike ticks
    const strikeTicks = 6;
    for (let i = 0; i <= strikeTicks; i++) {
      const s = minStrike + (maxStrike - minStrike) * (i / strikeTicks);
      const x = xScale(s);
      ctx2.fillStyle = colors.text;
      ctx2.font = `10px system-ui`;
      ctx2.textAlign = 'center';
      ctx2.globalAlpha = 0.6;
      ctx2.fillText(s >= 1000 ? (s / 1000).toFixed(0) + 'k' : s.toFixed(0), x, H - pad.bottom + 14);
      ctx2.globalAlpha = 1;
    }

    // Axis labels
    ctx2.save();
    ctx2.translate(13, pad.top + plotH / 2);
    ctx2.rotate(-Math.PI / 2);
    ctx2.fillStyle = colors.text;
    ctx2.globalAlpha = 0.5;
    ctx2.font = '10px system-ui';
    ctx2.textAlign = 'center';
    ctx2.fillText('Implied Vol (%)', 0, 0);
    ctx2.restore();

    ctx2.fillStyle = colors.text;
    ctx2.globalAlpha = 0.5;
    ctx2.font = '10px system-ui';
    ctx2.textAlign = 'center';
    ctx2.fillText('Strike', pad.left + plotW / 2, H - 4);
    ctx2.globalAlpha = 1;

    // Index price line
    if (underlying >= minStrike && underlying <= maxStrike) {
      const x = xScale(underlying);
      ctx2.strokeStyle = colors.accent;
      ctx2.lineWidth = 1.5;
      ctx2.setLineDash([5, 4]);
      ctx2.beginPath();
      ctx2.moveTo(x, pad.top);
      ctx2.lineTo(x, pad.top + plotH);
      ctx2.stroke();
      ctx2.setLineDash([]);
      ctx2.fillStyle = colors.accent;
      ctx2.font = 'bold 10px system-ui';
      ctx2.textAlign = 'center';
      ctx2.fillText((underlying / 1000).toFixed(1) + 'k', x, pad.top - 5);
    }

    // Draw line + dots
    smileHitAreas = [];

    function drawSeries(pts, color) {
      if (!pts.length) return;
      // Line
      ctx2.strokeStyle = color;
      ctx2.lineWidth = 2;
      ctx2.globalAlpha = 0.85;
      ctx2.beginPath();
      pts.forEach((p, i) => {
        const x = xScale(p.strike);
        const y = yScale(p.mark_iv);
        i === 0 ? ctx2.moveTo(x, y) : ctx2.lineTo(x, y);
      });
      ctx2.stroke();
      ctx2.globalAlpha = 1;

      // Dots
      const maxOI = Math.max(...pts.map(p => p.open_interest || 0), 1);
      pts.forEach(p => {
        const x = xScale(p.strike);
        const y = yScale(p.mark_iv);
        const r = 3 + (p.open_interest / maxOI) * 5;
        ctx2.beginPath();
        ctx2.arc(x, y, r, 0, Math.PI * 2);
        ctx2.fillStyle = color;
        ctx2.globalAlpha = 0.8;
        ctx2.fill();
        ctx2.globalAlpha = 1;
        smileHitAreas.push({ x, y, r: r + 4, p });
      });
    }

    const callColor = colors.up || '#26a69a';
    const putColor = colors.down || '#ef5350';
    drawSeries(calls, callColor);
    drawSeries(puts, putColor);

    // Legend
    const lx = pad.left + 10;
    const ly = pad.top + 12;
    [[callColor, 'Calls'], [putColor, 'Puts']].forEach(([c, label], i) => {
      ctx2.fillStyle = c;
      ctx2.fillRect(lx + i * 60, ly - 8, 12, 8);
      ctx2.fillStyle = colors.text;
      ctx2.font = '10px system-ui';
      ctx2.textAlign = 'left';
      ctx2.fillText(label, lx + i * 60 + 15, ly);
    });
  }

  // ── Draw term structure ─────────────────────────────────────────────────────
  function drawTerm() {
    const canvas = termCanvas;
    const dpr = window.devicePixelRatio || 1;
    const W = canvas.offsetWidth;
    const H = canvas.offsetHeight;
    if (W < 10 || H < 10) return;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    const ctx2 = canvas.getContext('2d');
    ctx2.scale(dpr, dpr);
    ctx2.clearRect(0, 0, W, H);

    if (!termStructure.length) return;

    const pad = { top: 20, right: 16, bottom: 60, left: 44 };
    const plotW = W - pad.left - pad.right;
    const plotH = H - pad.top - pad.bottom;

    const n = termStructure.length;
    const ivs = termStructure.map(t => t.atmIV);
    const minIV = Math.max(0, Math.min(...ivs) - 3);
    const maxIV = Math.max(...ivs) + 5;

    const xScale = i => pad.left + (i / Math.max(n - 1, 1)) * plotW;
    const yScale = v => pad.top + (1 - (v - minIV) / (maxIV - minIV || 1)) * plotH;

    // Grid
    ctx2.strokeStyle = colors.grid;
    ctx2.lineWidth = 0.5;
    const ivTicks = 4;
    for (let i = 0; i <= ivTicks; i++) {
      const v = minIV + (maxIV - minIV) * (i / ivTicks);
      const y = yScale(v);
      ctx2.beginPath();
      ctx2.moveTo(pad.left, y);
      ctx2.lineTo(pad.left + plotW, y);
      ctx2.stroke();
      ctx2.fillStyle = colors.text;
      ctx2.font = '9px system-ui';
      ctx2.textAlign = 'right';
      ctx2.globalAlpha = 0.65;
      ctx2.fillText(v.toFixed(1) + '%', pad.left - 3, y + 3);
      ctx2.globalAlpha = 1;
    }

    // Highlight selected expiry column
    const selIdx = termStructure.findIndex(t => t.expiry === selectedExpiry);
    if (selIdx >= 0) {
      const x = xScale(selIdx);
      ctx2.fillStyle = colors.accent;
      ctx2.globalAlpha = 0.08;
      ctx2.fillRect(x - 14, pad.top, 28, plotH);
      ctx2.globalAlpha = 1;
    }

    // Line
    const lineColor = colors.accent;
    ctx2.strokeStyle = lineColor;
    ctx2.lineWidth = 2;
    ctx2.beginPath();
    termStructure.forEach((t, i) => {
      const x = xScale(i);
      const y = yScale(t.atmIV);
      i === 0 ? ctx2.moveTo(x, y) : ctx2.lineTo(x, y);
    });
    ctx2.stroke();

    // Area fill
    ctx2.beginPath();
    termStructure.forEach((t, i) => {
      const x = xScale(i);
      const y = yScale(t.atmIV);
      i === 0 ? ctx2.moveTo(x, y) : ctx2.lineTo(x, y);
    });
    ctx2.lineTo(xScale(n - 1), pad.top + plotH);
    ctx2.lineTo(xScale(0), pad.top + plotH);
    ctx2.closePath();
    ctx2.fillStyle = lineColor;
    ctx2.globalAlpha = 0.12;
    ctx2.fill();
    ctx2.globalAlpha = 1;

    // Dots + labels
    termStructure.forEach((t, i) => {
      const x = xScale(i);
      const y = yScale(t.atmIV);
      const isSelected = t.expiry === selectedExpiry;

      ctx2.beginPath();
      ctx2.arc(x, y, isSelected ? 5 : 3.5, 0, Math.PI * 2);
      ctx2.fillStyle = isSelected ? colors.accent : lineColor;
      ctx2.globalAlpha = isSelected ? 1 : 0.75;
      ctx2.fill();
      ctx2.globalAlpha = 1;

      if (isSelected) {
        ctx2.fillStyle = colors.accent;
        ctx2.font = 'bold 9px system-ui';
        ctx2.textAlign = 'center';
        ctx2.fillText(t.atmIV.toFixed(1) + '%', x, y - 9);
      }

      // X-axis label — rotated
      ctx2.save();
      ctx2.translate(x, pad.top + plotH + 8);
      ctx2.rotate(-Math.PI / 3.5);
      ctx2.fillStyle = colors.text;
      ctx2.font = isSelected ? 'bold 9px system-ui' : '9px system-ui';
      ctx2.textAlign = 'right';
      ctx2.globalAlpha = isSelected ? 1 : 0.65;
      ctx2.fillText(t.label, 0, 0);
      ctx2.restore();
      ctx2.globalAlpha = 1;
    });

    // Axis label
    ctx2.save();
    ctx2.translate(11, pad.top + plotH / 2);
    ctx2.rotate(-Math.PI / 2);
    ctx2.fillStyle = colors.text;
    ctx2.globalAlpha = 0.45;
    ctx2.font = '9px system-ui';
    ctx2.textAlign = 'center';
    ctx2.fillText('ATM IV (%)', 0, 0);
    ctx2.restore();
    ctx2.globalAlpha = 1;
  }

  // ── Expiry buttons ──────────────────────────────────────────────────────────
  function buildExpiryButtons() {
    expiryRow.innerHTML = '';
    const lbl = document.createElement('span');
    lbl.textContent = 'Expiry:';
    lbl.style.cssText = `opacity:.55;font-size:11px;white-space:nowrap;`;
    expiryRow.appendChild(lbl);

    expiries.forEach(({ expiry, label }) => {
      const btn = document.createElement('button');
      btn.textContent = label;
      const active = expiry === selectedExpiry;
      btn.style.cssText = `
        padding:2px 8px;border-radius:4px;border:1px solid ${active ? colors.accent : colors.grid};
        cursor:pointer;font-size:11px;white-space:nowrap;
        background:${active ? colors.accent : 'transparent'};
        color:${active ? '#fff' : colors.text};
        transition:all .12s;
      `;
      btn.onclick = () => {
        if (expiry !== selectedExpiry) {
          selectedExpiry = expiry;
          ctx.setState({ selectedExpiry });
          buildSmilePoints();
          drawSmile();
          drawTerm();
          buildExpiryButtons();
        }
      };
      expiryRow.appendChild(btn);
    });
  }

  // ── Smile tooltip interaction ───────────────────────────────────────────────
  smileCanvas.addEventListener('mousemove', e => {
    const rect = smileCanvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    let hit = null;
    for (const h of smileHitAreas) {
      const dx = mx - h.x, dy = my - h.y;
      if (Math.sqrt(dx * dx + dy * dy) <= h.r) { hit = h; break; }
    }
    if (hit) {
      tooltip.style.display = 'block';
      tooltip.style.left = (e.clientX + 14) + 'px';
      tooltip.style.top = (e.clientY - 10) + 'px';
      const p = hit.p;
      tooltip.innerHTML = `
        <b>${p.instrument_name}</b><br>
        Strike: <b>${p.strike.toLocaleString()}</b><br>
        Mark IV: <b>${p.mark_iv.toFixed(2)}%</b><br>
        Open Interest: <b>${(p.open_interest || 0).toLocaleString()}</b>
      `;
    } else {
      tooltip.style.display = 'none';
    }
  });
  smileCanvas.addEventListener('mouseleave', () => { tooltip.style.display = 'none'; });

  // ── Term structure click ────────────────────────────────────────────────────
  termCanvas.addEventListener('click', e => {
    const rect = termCanvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const dpr = window.devicePixelRatio || 1;
    const W = termCanvas.offsetWidth;
    const n = termStructure.length;
    const padLeft = 44, padRight = 16;
    const plotW = W - padLeft - padRight;
    const xScale = i => padLeft + (i / Math.max(n - 1, 1)) * plotW;
    let closest = null, minDist = 20;
    termStructure.forEach((t, i) => {
      const x = xScale(i);
      const d = Math.abs(mx - x);
      if (d < minDist) { minDist = d; closest = t; }
    });
    if (closest) {
      selectedExpiry = closest.expiry;
      ctx.setState({ selectedExpiry });
      buildSmilePoints();
      drawSmile();
      drawTerm();
      buildExpiryButtons();
    }
  });

  // ── Resize observer ─────────────────────────────────────────────────────────
  const ro = new ResizeObserver(() => { drawSmile(); drawTerm(); });
  ro.observe(ctx.mount);
  ctx.onCleanup(() => ro.disconnect());

  // ── Currency toggle recolor ─────────────────────────────────────────────────
  function refreshAll() {
    // Update toggle buttons
    toggle.querySelectorAll('button').forEach(b => {
      const active = b.dataset.ccy === currency;
      b.style.background = active ? colors.accent : colors.background;
      b.style.color = active ? '#fff' : colors.text;
      b.style.borderColor = active ? colors.accent : colors.grid;
    });
    showLoading(`Loading ${currency} options…`);
    loadAndDraw();
  }

  async function loadAndDraw() {
    try {
      await fetchData();
      buildSmilePoints();
      buildExpiryButtons();
      drawSmile();
      drawTerm();
    } catch (err) {
      smileCanvas.getContext('2d').clearRect(0, 0, smileCanvas.width, smileCanvas.height);
      const ctx2 = smileCanvas.getContext('2d');
      ctx2.fillStyle = colors.down || '#ef5350';
      ctx2.font = '13px system-ui';
      ctx2.textAlign = 'center';
      ctx2.fillText('Error: ' + err.message, smileCanvas.offsetWidth / 2, smileCanvas.offsetHeight / 2);
    }
  }

  // ── Theme change ────────────────────────────────────────────────────────────
  ctx.onThemeChange(() => { drawSmile(); drawTerm(); });

  // ── Initial load ────────────────────────────────────────────────────────────
  showLoading(`Loading ${currency} options…`);
  await loadAndDraw();
}
