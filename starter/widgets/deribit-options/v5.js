
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  /* ── persistent state ── */
  let currency  = ctx.state.currency  || 'BTC';
  let selExpiry = ctx.state.selExpiry || null;
  let watchList = ctx.state.watchList || [];

  /* ── root layout ── */
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};display:flex;flex-direction:column;height:100%;overflow:hidden;box-sizing:border-box;padding:8px;gap:6px;`;

  /* ── header ── */
  const header = document.createElement('div');
  header.style.cssText = `display:flex;align-items:center;gap:10px;flex-shrink:0;flex-wrap:wrap;`;

  const title = document.createElement('span');
  title.style.cssText = `font-size:13px;font-weight:700;letter-spacing:.04em;opacity:.85;`;
  title.textContent = 'Deribit Options Dashboard';

  const currencyBtns = document.createElement('div');
  currencyBtns.style.cssText = `display:flex;gap:4px;margin-left:4px;`;
  ['BTC','ETH'].forEach(c => {
    const b = document.createElement('button');
    b.textContent = c;
    b.dataset.c = c;
    b.style.cssText = `padding:3px 10px;border-radius:4px;border:1px solid ${colors.grid};cursor:pointer;font-size:12px;font-weight:600;transition:all .15s;background:${c===currency?colors.accent:colors.background};color:${c===currency?'#fff':colors.text};`;
    b.onclick = () => { currency = c; ctx.setState({ currency }); rebuildAll(); };
    currencyBtns.appendChild(b);
  });

  const staleTag = document.createElement('span');
  staleTag.style.cssText = `margin-left:auto;font-size:10px;padding:2px 7px;border-radius:3px;background:#b45309;color:#fff;display:none;`;
  staleTag.textContent = '⚠ STALE DATA';

  header.append(title, currencyBtns, staleTag);

  /* ── stats row ── */
  const statsRow = document.createElement('div');
  statsRow.style.cssText = `display:flex;gap:6px;flex-shrink:0;flex-wrap:wrap;`;

  function makeTile(label) {
    const tile = document.createElement('div');
    tile.style.cssText = `background:${dark?'rgba(255,255,255,.05)':'rgba(0,0,0,.04)'};border:1px solid ${colors.grid};border-radius:6px;padding:6px 10px;display:flex;flex-direction:column;gap:2px;min-width:120px;flex:1;`;
    const lbl = document.createElement('div');
    lbl.style.cssText = `font-size:10px;opacity:.55;text-transform:uppercase;letter-spacing:.06em;`;
    lbl.textContent = label;
    const val = document.createElement('div');
    val.style.cssText = `font-size:18px;font-weight:700;letter-spacing:.02em;`;
    val.textContent = '—';
    tile.append(lbl, val);
    return { tile, val };
  }

  const dvolTile   = makeTile('DVOL');
  const vol24Tile  = makeTile('24h Option Vol (USD)');
  const oiTile     = makeTile('Expiry OI (USD)');
  const expiryLbl  = makeTile('Selected Expiry');
  statsRow.append(dvolTile.tile, vol24Tile.tile, oiTile.tile, expiryLbl.tile);

  /* DVOL sparkline canvas inside the tile */
  const dvolSpark = document.createElement('canvas');
  dvolSpark.style.cssText = `width:100%;height:28px;display:block;margin-top:2px;`;
  dvolTile.tile.appendChild(dvolSpark);

  /* ── main charts row ── */
  const chartsRow = document.createElement('div');
  chartsRow.style.cssText = `display:flex;gap:6px;flex:1;min-height:0;`;

  /* left: smile chart */
  const smileWrap = document.createElement('div');
  smileWrap.style.cssText = `flex:1;min-width:0;display:flex;flex-direction:column;background:${dark?'rgba(255,255,255,.03)':'rgba(0,0,0,.02)'};border:1px solid ${colors.grid};border-radius:6px;padding:6px;`;
  const smileTitle = document.createElement('div');
  smileTitle.style.cssText = `font-size:11px;font-weight:600;opacity:.7;margin-bottom:4px;flex-shrink:0;`;
  const smileCanvas = document.createElement('canvas');
  smileCanvas.style.cssText = `flex:1;min-height:0;width:100%;cursor:crosshair;`;
  smileWrap.append(smileTitle, smileCanvas);

  /* right: term structure */
  const termWrap = document.createElement('div');
  termWrap.style.cssText = `flex:1;min-width:0;display:flex;flex-direction:column;background:${dark?'rgba(255,255,255,.03)':'rgba(0,0,0,.02)'};border:1px solid ${colors.grid};border-radius:6px;padding:6px;`;
  const termTitle = document.createElement('div');
  termTitle.style.cssText = `font-size:11px;font-weight:600;opacity:.7;margin-bottom:4px;flex-shrink:0;`;
  termTitle.textContent = 'Term Structure — ATM IV';
  const termCanvas = document.createElement('canvas');
  termCanvas.style.cssText = `flex:1;min-height:0;width:100%;cursor:pointer;`;
  termWrap.append(termTitle, termCanvas);

  chartsRow.append(smileWrap, termWrap);

  /* ── put/call OI bar ── */
  const pcWrap = document.createElement('div');
  pcWrap.style.cssText = `flex-shrink:0;background:${dark?'rgba(255,255,255,.03)':'rgba(0,0,0,.02)'};border:1px solid ${colors.grid};border-radius:6px;padding:6px 10px;display:flex;flex-direction:column;gap:4px;`;
  const pcTitle = document.createElement('div');
  pcTitle.style.cssText = `font-size:10px;font-weight:600;opacity:.6;`;
  pcTitle.textContent = 'PUT / CALL OI SPLIT (selected expiry)';
  const pcBarRow = document.createElement('div');
  pcBarRow.style.cssText = `display:flex;align-items:center;gap:6px;`;
  const putLabel  = document.createElement('span');
  putLabel.style.cssText  = `font-size:11px;color:#f87171;min-width:60px;text-align:right;`;
  const callLabel = document.createElement('span');
  callLabel.style.cssText = `font-size:11px;color:${colors.up};min-width:60px;`;
  const barTrack  = document.createElement('div');
  barTrack.style.cssText  = `flex:1;height:14px;border-radius:7px;background:${colors.up};overflow:hidden;position:relative;`;
  const putBar    = document.createElement('div');
  putBar.style.cssText    = `position:absolute;right:0;top:0;height:100%;background:#f87171;border-radius:0 7px 7px 0;transition:width .4s;`;
  barTrack.appendChild(putBar);
  pcBarRow.append(putLabel, barTrack, callLabel);
  pcWrap.append(pcTitle, pcBarRow);

  /* ── watchlist ── */
  const watchWrap = document.createElement('div');
  watchWrap.style.cssText = `flex-shrink:0;`;

  const watchTitle = document.createElement('div');
  watchTitle.style.cssText = `font-size:10px;font-weight:600;opacity:.55;padding:2px 0 3px;text-transform:uppercase;letter-spacing:.05em;`;
  watchTitle.textContent = 'Pinned Instruments';

  const watchList_el = document.createElement('div');
  watchList_el.style.cssText = `display:flex;flex-wrap:wrap;gap:4px;`;
  watchWrap.append(watchTitle, watchList_el);

  /* tooltip */
  const tooltip = document.createElement('div');
  tooltip.style.cssText = `position:fixed;pointer-events:none;background:${dark?'rgba(20,20,30,.95)':'rgba(255,255,255,.97)'};border:1px solid ${colors.grid};border-radius:6px;padding:8px 10px;font-size:11px;line-height:1.6;z-index:9999;display:none;box-shadow:0 4px 16px rgba(0,0,0,.25);max-width:220px;`;
  document.body.appendChild(tooltip);
  ctx.onCleanup(() => tooltip.remove());

  /* ── assemble ── */
  ctx.mount.innerHTML = '';
  ctx.mount.append(header, statsRow, chartsRow, pcWrap, watchWrap);

  /* ═══════════════════════════════════════════
     DATA
  ═══════════════════════════════════════════ */
  let cachedData = null;   // last good fetch
  let lastFetch  = 0;

  async function fetchAll() {
    const base = 'https://www.deribit.com/api/v2/public';
    const now   = Date.now();
    const d24h  = now - 86400000;

    const [summaryRes, indexRes, dvolRes] = await Promise.all([
      ctx.data.http({ url: `${base}/get_book_summary_by_currency?currency=${currency}&kind=option`, cacheSeconds: 30 }),
      ctx.data.http({ url: `${base}/get_index_price?index_name=${currency.toLowerCase()}_usd`, cacheSeconds: 10 }),
      ctx.data.http({ url: `${base}/get_volatility_index_data?currency=${currency}&start_timestamp=${d24h}&end_timestamp=${now}&resolution=3600`, cacheSeconds: 60 }),
    ]);

    if (summaryRes.status !== 200) throw new Error(`Book summary ${summaryRes.status}`);
    if (indexRes.status   !== 200) throw new Error(`Index price ${indexRes.status}`);

    const contracts  = summaryRes.data?.result ?? [];
    const indexPrice = indexRes.data?.result?.index_price ?? null;
    const dvolRows   = dvolRes.status === 200 ? (dvolRes.data?.result?.data ?? []) : [];

    return { contracts, indexPrice, dvolRows, fetchedAt: now };
  }

  /* ═══════════════════════════════════════════
     RENDER WATCHLIST
  ═══════════════════════════════════════════ */
  function renderWatchList(contracts) {
    watchList_el.innerHTML = '';
    watchList.forEach((item, idx) => {
      const live = contracts.find(c => c.instrument_name === item.instrument_name);
      const iv   = live ? (live.mark_iv ?? live.iv ?? 0).toFixed(1) : item.iv.toFixed(1);
      const chip = document.createElement('div');
      chip.style.cssText = `display:flex;align-items:center;gap:6px;background:${dark?'rgba(255,255,255,.07)':'rgba(0,0,0,.06)'};border:1px solid ${colors.grid};border-radius:5px;padding:4px 8px;font-size:11px;`;
      chip.innerHTML = `<span style="font-weight:600">${item.instrument_name}</span> <span style="opacity:.7">K=${item.strike}</span> <span style="color:${colors.accent}">IV ${iv}%</span> <span style="opacity:.55">Δ ${item.delta?.toFixed(2)??'—'}</span> <span style="opacity:.55">OI ${fmtK(item.oi)}</span>`;
      const rm = document.createElement('span');
      rm.textContent = '×';
      rm.style.cssText = `cursor:pointer;opacity:.45;margin-left:2px;font-size:13px;`;
      rm.onclick = () => { watchList.splice(idx, 1); ctx.setState({ watchList }); renderWatchList(contracts); };
      chip.appendChild(rm);
      watchList_el.appendChild(chip);
    });
    watchWrap.style.display = watchList.length ? '' : 'none';
  }

  /* ═══════════════════════════════════════════
     HELPERS
  ═══════════════════════════════════════════ */
  function fmtK(n) {
    if (n == null) return '—';
    if (n >= 1e9) return (n/1e9).toFixed(1)+'B';
    if (n >= 1e6) return (n/1e6).toFixed(1)+'M';
    if (n >= 1e3) return (n/1e3).toFixed(1)+'K';
    return n.toFixed(0);
  }

  function parseExpiry(name) {
    // e.g. BTC-27JUN25-100000-C
    const m = name.match(/-(\d{1,2})([A-Z]{3})(\d{2})-/);
    if (!m) return null;
    return `${m[1]}${m[2]}${m[3]}`;
  }

  function expiryDate(tag) {
    const months = {JAN:0,FEB:1,MAR:2,APR:3,MAY:4,JUN:5,JUL:6,AUG:7,SEP:8,OCT:9,NOV:10,DEC:11};
    const m = tag.match(/^(\d{1,2})([A-Z]{3})(\d{2})$/);
    if (!m) return new Date(0);
    return new Date(2000+parseInt(m[3]), months[m[2]], parseInt(m[1]));
  }

  function drawSpark(canvas, values, lineColor) {
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const W = rect.width  || canvas.offsetWidth  || 120;
    const H = rect.height || canvas.offsetHeight || 28;
    canvas.width  = W * dpr;
    canvas.height = H * dpr;
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);
    if (!values.length) return;
    const mn = Math.min(...values), mx = Math.max(...values);
    const pad = 2;
    const scaleY = v => pad + (H - 2*pad) * (1 - (mx === mn ? 0.5 : (v - mn)/(mx - mn)));
    g.beginPath();
    values.forEach((v, i) => {
      const x = pad + (W - 2*pad) * i / (values.length - 1);
      const y = scaleY(v);
      i === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
    });
    g.strokeStyle = lineColor;
    g.lineWidth   = 1.5;
    g.stroke();

    // area fill
    g.lineTo(pad + (W - 2*pad), H);
    g.lineTo(pad, H);
    g.closePath();
    const grad = g.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, lineColor + '55');
    grad.addColorStop(1, lineColor + '00');
    g.fillStyle = grad;
    g.fill();
  }

  /* ═══════════════════════════════════════════
     CHART DRAWING
  ═══════════════════════════════════════════ */
  let smilePoints = [];   // for hit-testing
  let termPoints  = [];

  function drawSmile(canvas, callData, putData, indexPrice, expiry, minStrikes = 5) {
    const dpr  = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const W    = rect.width  || canvas.offsetWidth  || 300;
    const H    = rect.height || canvas.offsetHeight || 200;
    canvas.width  = W * dpr;
    canvas.height = H * dpr;
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);

    const pad = { top: 16, right: 20, bottom: 36, left: 48 };
    const cw  = W - pad.left - pad.right;
    const ch  = H - pad.top  - pad.bottom;

    g.clearRect(0, 0, W, H);

    /* degrade check */
    const allPts = [...callData, ...putData];
    if (allPts.length < minStrikes) {
      g.fillStyle = colors.text;
      g.globalAlpha = 0.5;
      g.font = `12px system-ui`;
      g.textAlign = 'center';
      g.fillText(`Not enough strikes to draw a smile (${allPts.length} quoted)`, W/2, H/2);
      g.globalAlpha = 1;
      smilePoints = [];
      return;
    }

    const range = indexPrice ? indexPrice * 0.6 : Infinity;
    const filt  = allPts.filter(p => !indexPrice || Math.abs(p.strike - indexPrice) <= range);
    const draw  = filt.length >= minStrikes ? filt : allPts;

    const strikes = draw.map(d => d.strike);
    const ivs     = draw.map(d => d.iv);
    const kMin    = Math.min(...strikes), kMax = Math.max(...strikes);
    const ivMin   = Math.max(0, Math.min(...ivs) - 2);
    const ivMax   = Math.max(...ivs) + 2;

    const sx = k  => pad.left + (k - kMin) / (kMax - kMin) * cw;
    const sy = iv => pad.top  + (1 - (iv - ivMin)/(ivMax - ivMin)) * ch;

    /* grid */
    g.strokeStyle = colors.grid;
    g.lineWidth   = 0.5;
    g.globalAlpha = 0.4;
    for (let i = 0; i <= 4; i++) {
      const y = pad.top + ch * i / 4;
      g.beginPath(); g.moveTo(pad.left, y); g.lineTo(pad.left+cw, y); g.stroke();
      const iv = ivMax - (ivMax-ivMin)*i/4;
      g.fillStyle = colors.text; g.globalAlpha = 0.5; g.font = '10px system-ui'; g.textAlign = 'right';
      g.fillText(iv.toFixed(1)+'%', pad.left-4, y+3);
      g.globalAlpha = 0.4;
    }
    g.globalAlpha = 1;

    /* index price line */
    if (indexPrice && indexPrice >= kMin && indexPrice <= kMax) {
      const x = sx(indexPrice);
      g.strokeStyle = colors.accent;
      g.lineWidth   = 1;
      g.setLineDash([4, 3]);
      g.beginPath(); g.moveTo(x, pad.top); g.lineTo(x, pad.top+ch); g.stroke();
      g.setLineDash([]);
      g.fillStyle = colors.accent; g.font = '9px system-ui'; g.textAlign = 'center'; g.globalAlpha = 0.8;
      g.fillText('Spot', x, pad.top - 4);
      g.globalAlpha = 1;
    }

    smilePoints = [];

    function drawSeries(data, color, type) {
      const pts = data
        .filter(p => !indexPrice || Math.abs(p.strike - indexPrice) <= range || draw === allPts)
        .sort((a,b) => a.strike - b.strike);
      if (!pts.length) return;

      const oiMax = Math.max(...pts.map(p => p.oi || 0));

      g.beginPath();
      pts.forEach((p, i) => {
        const x = sx(p.strike), y = sy(p.iv);
        i === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
      });
      g.strokeStyle = color; g.lineWidth = 1.5; g.globalAlpha = 0.7; g.stroke(); g.globalAlpha = 1;

      pts.forEach(p => {
        const x  = sx(p.strike), y = sy(p.iv);
        const r  = oiMax > 0 ? 3 + (p.oi / oiMax) * 5 : 4;
        g.beginPath(); g.arc(x, y, r, 0, Math.PI*2);
        g.fillStyle = color; g.globalAlpha = 0.85; g.fill(); g.globalAlpha = 1;
        smilePoints.push({ x, y, r, ...p, type, color });
      });
    }

    drawSeries(callData.filter(p => !indexPrice || Math.abs(p.strike-indexPrice)<=range || draw===allPts), colors.up, 'call');
    drawSeries(putData .filter(p => !indexPrice || Math.abs(p.strike-indexPrice)<=range || draw===allPts), '#f87171', 'put');

    /* x-axis labels */
    g.fillStyle = colors.text; g.globalAlpha = 0.5; g.font = '10px system-ui'; g.textAlign = 'center';
    const tickCount = Math.min(6, Math.floor(cw / 60));
    for (let i = 0; i <= tickCount; i++) {
      const k = kMin + (kMax-kMin)*i/tickCount;
      g.fillText(k >= 1000 ? (k/1000).toFixed(0)+'k' : k.toFixed(0), sx(k), H - pad.bottom + 14);
    }
    g.globalAlpha = 1;

    /* axis labels */
    g.save(); g.translate(10, H/2); g.rotate(-Math.PI/2);
    g.fillStyle = colors.text; g.globalAlpha = 0.45; g.font = '10px system-ui'; g.textAlign = 'center';
    g.fillText('Implied Vol (%)', 0, 0); g.restore(); g.globalAlpha = 1;
    g.fillStyle = colors.text; g.globalAlpha = 0.45; g.font = '10px system-ui'; g.textAlign = 'center';
    g.fillText('Strike', W/2, H - 4); g.globalAlpha = 1;
  }

  function drawTerm(canvas, termData, selExpiry) {
    const dpr  = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const W    = rect.width  || canvas.offsetWidth  || 300;
    const H    = rect.height || canvas.offsetHeight || 200;
    canvas.width  = W * dpr;
    canvas.height = H * dpr;
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);

    const pad = { top: 16, right: 20, bottom: 42, left: 48 };
    const cw  = W - pad.left - pad.right;
    const ch  = H - pad.top  - pad.bottom;

    g.clearRect(0, 0, W, H);
    if (!termData.length) return;

    const ivs  = termData.map(d => d.atm);
    const ivMin = Math.max(0, Math.min(...ivs) - 3);
    const ivMax = Math.max(...ivs) + 3;

    const sx = i  => pad.left + cw * i / (termData.length - 1 || 1);
    const sy = iv => pad.top  + (1 - (iv - ivMin)/(ivMax - ivMin)) * ch;

    /* grid */
    g.strokeStyle = colors.grid; g.lineWidth = 0.5; g.globalAlpha = 0.4;
    for (let i = 0; i <= 4; i++) {
      const y = pad.top + ch * i / 4;
      g.beginPath(); g.moveTo(pad.left, y); g.lineTo(pad.left+cw, y); g.stroke();
      const iv = ivMax - (ivMax-ivMin)*i/4;
      g.fillStyle = colors.text; g.globalAlpha = 0.5; g.font = '10px system-ui'; g.textAlign = 'right';
      g.fillText(iv.toFixed(1)+'%', pad.left-4, y+3);
      g.globalAlpha = 0.4;
    }
    g.globalAlpha = 1;

    /* area fill */
    g.beginPath();
    termData.forEach((d, i) => { const x=sx(i), y=sy(d.atm); i===0?g.moveTo(x,y):g.lineTo(x,y); });
    g.lineTo(sx(termData.length-1), pad.top+ch);
    g.lineTo(sx(0), pad.top+ch);
    g.closePath();
    const grad = g.createLinearGradient(0, pad.top, 0, pad.top+ch);
    grad.addColorStop(0, colors.accent+'66');
    grad.addColorStop(1, colors.accent+'00');
    g.fillStyle = grad; g.fill();

    /* line */
    g.beginPath();
    termData.forEach((d, i) => { const x=sx(i), y=sy(d.atm); i===0?g.moveTo(x,y):g.lineTo(x,y); });
    g.strokeStyle = colors.accent; g.lineWidth = 2; g.stroke();

    termPoints = [];

    /* dots */
    termData.forEach((d, i) => {
      const x = sx(i), y = sy(d.atm);
      const isSel = d.expiry === selExpiry;
      g.beginPath(); g.arc(x, y, isSel ? 6 : 4, 0, Math.PI*2);
      g.fillStyle = isSel ? colors.accent : (dark ? '#fff' : '#333');
      g.globalAlpha = isSel ? 1 : 0.75; g.fill(); g.globalAlpha = 1;
      if (isSel) { g.beginPath(); g.arc(x,y,8,0,Math.PI*2); g.strokeStyle=colors.accent; g.lineWidth=1.5; g.stroke(); }
      termPoints.push({ x, y, r: 8, expiry: d.expiry, atm: d.atm });
    });

    /* x labels — dates */
    g.fillStyle = colors.text; g.globalAlpha = 0.5; g.font = '10px system-ui'; g.textAlign = 'center';
    const step = Math.max(1, Math.floor(termData.length / Math.floor(cw / 52)));
    termData.forEach((d, i) => {
      if (i % step !== 0 && i !== termData.length-1) return;
      g.fillText(d.expiry, sx(i), H - pad.bottom + 14);
    });
    g.globalAlpha = 1;
  }

  /* ═══════════════════════════════════════════
     EXPIRY SELECTOR
  ═══════════════════════════════════════════ */
  function buildExpirySelector(expiries, selExpiry, onSelect) {
    let old = smileWrap.querySelector('.expiry-select');
    if (old) old.remove();
    const wrap = document.createElement('div');
    wrap.className = 'expiry-select';
    wrap.style.cssText = `display:flex;gap:4px;flex-wrap:wrap;flex-shrink:0;margin-bottom:4px;`;
    expiries.forEach(e => {
      const b = document.createElement('button');
      b.textContent = e;
      const sel = e === selExpiry;
      b.style.cssText = `padding:2px 7px;font-size:11px;border-radius:3px;border:1px solid ${colors.grid};cursor:pointer;background:${sel?colors.accent:'transparent'};color:${sel?'#fff':colors.text};font-weight:${sel?700:400};`;
      b.onclick = () => onSelect(e);
      wrap.appendChild(b);
    });
    smileWrap.insertBefore(wrap, smileCanvas);
  }

  /* ═══════════════════════════════════════════
     TOOLTIP LOGIC
  ═══════════════════════════════════════════ */
  let pinnedTooltip = null;

  function hitTest(canvas, points, evt) {
    const rect = canvas.getBoundingClientRect();
    const mx   = evt.clientX - rect.left;
    const my   = evt.clientY - rect.top;
    const dpr  = window.devicePixelRatio || 1;
    // canvas coords are in CSS pixels already (we scaled dpr in draw)
    return points.find(p => Math.hypot(p.x - mx, p.y - my) <= (p.r + 4));
  }

  function showTooltip(p, evt, isSmile) {
    if (!p) { tooltip.style.display = 'none'; return; }
    let html = '';
    if (isSmile) {
      html = `<b>${p.instrument_name}</b><br>Strike: ${p.strike.toLocaleString()}<br>Mark IV: <b>${p.iv.toFixed(2)}%</b><br>Delta: ${p.delta?.toFixed(3) ?? '—'}<br>OI: ${fmtK(p.oi)} USD<br><span style="opacity:.55;font-size:10px">Click to pin</span>`;
    } else {
      html = `<b>${p.expiry}</b><br>ATM IV: <b>${p.atm.toFixed(2)}%</b>`;
    }
    tooltip.innerHTML = html;
    tooltip.style.display = 'block';
    const tw = tooltip.offsetWidth, th = tooltip.offsetHeight;
    let lx = evt.clientX + 14, ly = evt.clientY - 10;
    if (lx + tw > window.innerWidth  - 8) lx = evt.clientX - tw - 14;
    if (ly + th > window.innerHeight - 8) ly = window.innerHeight - th - 8;
    tooltip.style.left = lx + 'px';
    tooltip.style.top  = ly + 'px';
  }

  /* ═══════════════════════════════════════════
     MAIN BUILD
  ═══════════════════════════════════════════ */
  async function rebuildAll() {
    /* update currency buttons */
    currencyBtns.querySelectorAll('button').forEach(b => {
      const sel = b.dataset.c === currency;
      b.style.background = sel ? colors.accent : colors.background;
      b.style.color      = sel ? '#fff' : colors.text;
    });

    smileTitle.textContent = `Volatility Smile — ${currency}`;
    dvolTile.val.textContent = '…';
    vol24Tile.val.textContent = '…';
    oiTile.val.textContent = '…';
    expiryLbl.val.textContent = '…';

    let data;
    try {
      data = await fetchAll();
      cachedData = data;
      lastFetch  = Date.now();
      staleTag.style.display = 'none';
    } catch (e) {
      if (cachedData) {
        data = cachedData;
        staleTag.style.display = '';
      } else {
        ctx.mount.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;height:100%;color:${colors.text};opacity:.6;font-size:13px;">⚠ Deribit unreachable — ${e.message}</div>`;
        return;
      }
    }

    const { contracts, indexPrice, dvolRows } = data;

    /* ── DVOL ── */
    if (dvolRows.length) {
      const closes = dvolRows.map(r => r[4]);  // [ts, open, high, low, close]
      const latest = closes[closes.length - 1];
      dvolTile.val.textContent = latest.toFixed(2);
      requestAnimationFrame(() => drawSpark(dvolSpark, closes, colors.accent));
    } else {
      dvolTile.val.textContent = '—';
    }

    /* ── 24h vol ── */
    const vol24 = contracts.reduce((s, c) => s + (c.volume_usd ?? 0), 0);
    vol24Tile.val.textContent = '$' + fmtK(vol24);

    /* ── build per-expiry map ── */
    const expiryMap = {};
    contracts.forEach(c => {
      const exp = parseExpiry(c.instrument_name);
      if (!exp) return;
      const parts = c.instrument_name.split('-');
      const type  = parts[parts.length-1] === 'C' ? 'call' : 'put';
      const strike = parseFloat(parts[parts.length-2]);
      const iv     = c.mark_iv ?? c.iv ?? 0;
      const oi     = c.open_interest ?? 0;
      const delta  = c.greeks?.delta ?? null;
      if (!expiryMap[exp]) expiryMap[exp] = { calls: [], puts: [], totalOI: 0 };
      const entry = { instrument_name: c.instrument_name, strike, iv, oi, delta };
      if (type === 'call') expiryMap[exp].calls.push(entry);
      else                 expiryMap[exp].puts.push(entry);
      expiryMap[exp].totalOI += oi;
    });

    const expiries = Object.keys(expiryMap).sort((a,b) => expiryDate(a)-expiryDate(b));
    if (!expiries.length) {
      smileCanvas.getContext('2d').clearRect(0,0,smileCanvas.width,smileCanvas.height);
      return;
    }

    /* default / validate selExpiry */
    if (!selExpiry || !expiryMap[selExpiry]) selExpiry = expiries[0];
    ctx.setState({ selExpiry });

    buildExpirySelector(expiries, selExpiry, e => {
      selExpiry = e; ctx.setState({ selExpiry }); rebuildAll();
    });

    /* ── smile ── */
    const { calls, puts, totalOI } = expiryMap[selExpiry];
    expiryLbl.val.textContent = selExpiry;

    const oiUSD = totalOI * (indexPrice ?? 0);
    oiTile.val.textContent = '$' + fmtK(oiUSD);

    smileTitle.textContent = `Volatility Smile — ${currency} ${selExpiry}`;
    requestAnimationFrame(() => drawSmile(smileCanvas, calls, puts, indexPrice, selExpiry));

    /* ── put/call bar ── */
    const callOI = calls.reduce((s, c) => s + c.oi, 0);
    const putOI  = puts .reduce((s, c) => s + c.oi, 0);
    const total  = callOI + putOI;
    const putPct = total > 0 ? putOI / total : 0.5;
    putBar.style.width   = (putPct * 100) + '%';
    putLabel.textContent  = `PUT ${(putPct*100).toFixed(0)}%`;
    callLabel.textContent = `${((1-putPct)*100).toFixed(0)}% CALL`;

    /* ── term structure ── */
    const termData = expiries.map(exp => {
      const all   = [...expiryMap[exp].calls, ...expiryMap[exp].puts];
      if (!all.length) return null;
      let atm;
      if (indexPrice) {
        const sorted = all.slice().sort((a,b) => Math.abs(a.strike-indexPrice) - Math.abs(b.strike-indexPrice));
        atm = sorted[0].iv;
      } else {
        atm = all.reduce((s,c) => s + c.iv, 0) / all.length;
      }
      return { expiry: exp, atm };
    }).filter(Boolean);

    requestAnimationFrame(() => drawTerm(termCanvas, termData, selExpiry));

    /* ── watchlist ── */
    renderWatchList(contracts);
  }

  /* ═══════════════════════════════════════════
     EVENTS
  ═══════════════════════════════════════════ */
  smileCanvas.addEventListener('mousemove', evt => {
    if (pinnedTooltip) return;
    const p = hitTest(smileCanvas, smilePoints, evt);
    showTooltip(p, evt, true);
  });
  smileCanvas.addEventListener('mouseleave', () => {
    if (!pinnedTooltip) tooltip.style.display = 'none';
  });
  smileCanvas.addEventListener('click', evt => {
    const p = hitTest(smileCanvas, smilePoints, evt);
    if (!p) { pinnedTooltip = null; tooltip.style.display = 'none'; return; }
    // pin to watchlist
    if (!watchList.find(w => w.instrument_name === p.instrument_name)) {
      watchList.push({ instrument_name: p.instrument_name, strike: p.strike, iv: p.iv, delta: p.delta, oi: p.oi });
      ctx.setState({ watchList });
      renderWatchList(cachedData?.contracts ?? []);
    }
    pinnedTooltip = p;
    showTooltip(p, evt, true);
  });

  termCanvas.addEventListener('mousemove', evt => {
    const p = hitTest(termCanvas, termPoints, evt);
    showTooltip(p, evt, false);
  });
  termCanvas.addEventListener('mouseleave', () => { tooltip.style.display = 'none'; });
  termCanvas.addEventListener('click', evt => {
    const p = hitTest(termCanvas, termPoints, evt);
    if (!p) return;
    selExpiry = p.expiry; ctx.setState({ selExpiry }); rebuildAll();
  });

  /* dismiss pinned tooltip on outside click */
  document.addEventListener('click', evt => {
    if (!smileCanvas.contains(evt.target)) {
      pinnedTooltip = null;
      tooltip.style.display = 'none';
    }
  });

  /* ── resize ── */
  const ro = new ResizeObserver(() => {
    if (!cachedData) return;
    const { contracts, indexPrice } = cachedData;
    const expiryMap = {};
    contracts.forEach(c => {
      const exp = parseExpiry(c.instrument_name);
      if (!exp) return;
      const parts = c.instrument_name.split('-');
      const type  = parts[parts.length-1] === 'C' ? 'call' : 'put';
      const strike = parseFloat(parts[parts.length-2]);
      const iv     = c.mark_iv ?? c.iv ?? 0;
      const oi     = c.open_interest ?? 0;
      const delta  = c.greeks?.delta ?? null;
      if (!expiryMap[exp]) expiryMap[exp] = { calls: [], puts: [] };
      const entry = { instrument_name: c.instrument_name, strike, iv, oi, delta };
      if (type === 'call') expiryMap[exp].calls.push(entry);
      else                 expiryMap[exp].puts.push(entry);
    });
    if (expiryMap[selExpiry]) {
      const { calls, puts } = expiryMap[selExpiry];
      drawSmile(smileCanvas, calls, puts, indexPrice, selExpiry);
    }
    const expiries = Object.keys(expiryMap).sort((a,b) => expiryDate(a)-expiryDate(b));
    const termData = expiries.map(exp => {
      const all = [...(expiryMap[exp]?.calls??[]), ...(expiryMap[exp]?.puts??[])];
      if (!all.length) return null;
      let atm = indexPrice
        ? all.slice().sort((a,b)=>Math.abs(a.strike-indexPrice)-Math.abs(b.strike-indexPrice))[0].iv
        : all.reduce((s,c)=>s+c.iv,0)/all.length;
      return { expiry: exp, atm };
    }).filter(Boolean);
    drawTerm(termCanvas, termData, selExpiry);
    if (cachedData.dvolRows?.length) drawSpark(dvolSpark, cachedData.dvolRows.map(r=>r[4]), colors.accent);
  });
  ro.observe(ctx.mount);
  ctx.onCleanup(() => ro.disconnect());

  /* ── loading placeholder ── */
  smileTitle.textContent = `Volatility Smile — ${currency}`;
  smilePoints = []; termPoints = [];
  dvolTile.val.textContent = '…';
  vol24Tile.val.textContent = '…';
  oiTile.val.textContent = '…';
  expiryLbl.val.textContent = '…';

  /* ── initial load + polling ── */
  await rebuildAll();
  const timer = setInterval(rebuildAll, 30000);
  ctx.onCleanup(() => clearInterval(timer));
}
