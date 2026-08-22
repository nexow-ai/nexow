
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── constants ────────────────────────────────────────────────────────────────
  const MIN_STRIKES = 6;
  const STALE_MS = 90_000;

  // ── state ────────────────────────────────────────────────────────────────────
  let currency   = ctx.state.currency   || 'BTC';
  let selExpiry  = ctx.state.selExpiry  || null;
  let watchlist  = ctx.state.watchlist  || [];
  let lastGood   = null;
  let staleTimer = null;

  // ── root layout ──────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;font-size:12px;background:${colors.background};color:${colors.text};display:flex;flex-direction:column;height:100%;box-sizing:border-box;overflow:hidden;`;

  const topBar = document.createElement('div');
  topBar.style.cssText = `display:flex;align-items:center;gap:10px;padding:8px 12px;border-bottom:1px solid ${colors.grid};flex-shrink:0;flex-wrap:wrap;`;

  const title = document.createElement('span');
  title.style.cssText = `font-weight:700;font-size:13px;flex:0 0 auto;`;
  title.textContent = 'Deribit Volatility';

  const staleBadge = document.createElement('span');
  staleBadge.style.cssText = `display:none;background:#b45309;color:#fff;font-size:10px;padding:2px 6px;border-radius:4px;flex:0 0 auto;`;
  staleBadge.textContent = 'STALE';

  const currencyWrap = document.createElement('div');
  currencyWrap.style.cssText = `display:flex;gap:4px;flex:0 0 auto;`;
  ['BTC','ETH'].forEach(c => {
    const btn = document.createElement('button');
    btn.textContent = c;
    btn.dataset.cur = c;
    btn.style.cssText = `padding:3px 10px;border-radius:4px;border:1px solid ${colors.grid};cursor:pointer;font-size:11px;font-weight:600;background:${c===currency?colors.accent:colors.background};color:${c===currency?'#fff':colors.text};`;
    btn.onclick = () => { if (c !== currency) { currency = c; selExpiry = null; ctx.setState({ currency, selExpiry }); rebuild(); } };
    currencyWrap.appendChild(btn);
  });

  const expirySelect = document.createElement('select');
  expirySelect.style.cssText = `background:${colors.background};color:${colors.text};border:1px solid ${colors.grid};border-radius:4px;padding:3px 6px;font-size:11px;flex:0 0 auto;`;
  expirySelect.onchange = () => { selExpiry = expirySelect.value; ctx.setState({ selExpiry }); drawAll(); };

  const statsRow = document.createElement('div');
  statsRow.style.cssText = `display:flex;gap:16px;padding:6px 12px;border-bottom:1px solid ${colors.grid};flex-shrink:0;flex-wrap:wrap;`;

  const chartsRow = document.createElement('div');
  chartsRow.style.cssText = `display:flex;flex:1;min-height:0;overflow:hidden;`;

  const smileWrap = document.createElement('div');
  smileWrap.style.cssText = `flex:1;min-width:0;display:flex;flex-direction:column;padding:8px;`;
  const smileTitle = document.createElement('div');
  smileTitle.style.cssText = `font-size:11px;font-weight:600;margin-bottom:4px;color:${colors.text};opacity:0.7;`;
  smileTitle.textContent = 'Volatility Smile';
  const smileCanvas = document.createElement('canvas');
  smileCanvas.style.cssText = `flex:1;min-height:0;width:100%;`;
  smileWrap.append(smileTitle, smileCanvas);

  const divider = document.createElement('div');
  divider.style.cssText = `width:1px;background:${colors.grid};flex-shrink:0;`;

  const termWrap = document.createElement('div');
  termWrap.style.cssText = `flex:1;min-width:0;display:flex;flex-direction:column;padding:8px;`;
  const termTitle = document.createElement('div');
  termTitle.style.cssText = `font-size:11px;font-weight:600;margin-bottom:4px;color:${colors.text};opacity:0.7;`;
  termTitle.textContent = 'Term Structure (ATM IV)';
  const termCanvas = document.createElement('canvas');
  termCanvas.style.cssText = `flex:1;min-height:0;width:100%;`;
  termWrap.append(termTitle, termCanvas);

  chartsRow.append(smileWrap, divider, termWrap);

  const splitRow = document.createElement('div');
  splitRow.style.cssText = `padding:6px 12px;border-top:1px solid ${colors.grid};flex-shrink:0;`;

  const watchlistWrap = document.createElement('div');
  watchlistWrap.style.cssText = `padding:4px 12px 6px;border-top:1px solid ${colors.grid};flex-shrink:0;min-height:28px;`;

  const tooltip = document.createElement('div');
  tooltip.style.cssText = `position:fixed;display:none;background:${dark?'#1e2130':'#fff'};border:1px solid ${colors.grid};border-radius:6px;padding:8px 10px;font-size:11px;line-height:1.6;pointer-events:none;z-index:999;box-shadow:0 2px 8px rgba(0,0,0,0.25);max-width:200px;`;
  document.body.appendChild(tooltip);

  topBar.append(title, staleBadge, currencyWrap, expirySelect);
  ctx.mount.append(topBar, statsRow, chartsRow, splitRow, watchlistWrap);

  // ── loading state ─────────────────────────────────────────────────────────────
  const showLoading = () => {
    [smileCanvas, termCanvas].forEach(canvas => {
      const c = canvas.getContext('2d');
      c.clearRect(0,0,canvas.width,canvas.height);
      c.fillStyle = colors.text;
      c.globalAlpha = 0.4;
      c.font = '13px system-ui';
      c.textAlign = 'center';
      c.fillText('Loading…', canvas.clientWidth/2, canvas.clientHeight/2);
      c.globalAlpha = 1;
    });
    statsRow.innerHTML = '';
    splitRow.innerHTML = '';
  };

  // ── fetch ─────────────────────────────────────────────────────────────────────
  async function fetchData() {
    const indexName = currency.toLowerCase() + '_usd';
    const [sumRes, idxRes] = await Promise.all([
      ctx.data.http({ url: `https://www.deribit.com/api/v2/public/get_book_summary_by_currency?currency=${currency}&kind=option`, cacheSeconds: 15 }),
      ctx.data.http({ url: `https://www.deribit.com/api/v2/public/get_index_price?index_name=${indexName}`, cacheSeconds: 10 }),
    ]);
    if (sumRes.status !== 200 || idxRes.status !== 200) throw new Error(`HTTP ${sumRes.status}/${idxRes.status}`);
    return {
      contracts: sumRes.data.result,
      index: idxRes.data.result.index_price,
      ts: Date.now(),
    };
  }

  // ── stale badge ───────────────────────────────────────────────────────────────
  function markStale() { staleBadge.style.display = 'inline'; }
  function markFresh() { staleBadge.style.display = 'none'; }
  function armStaleTimer() {
    if (staleTimer) clearTimeout(staleTimer);
    staleTimer = setTimeout(markStale, STALE_MS);
  }
  ctx.onCleanup(() => { if (staleTimer) clearTimeout(staleTimer); tooltip.remove(); });

  // ── parse instrument name ──────────────────────────────────────────────────────
  function parseInstr(name) {
    const parts = name.split('-');
    return { expiry: parts[1], strike: +parts[2], kind: parts[3] };
  }

  // ── sort expiries ──────────────────────────────────────────────────────────────
  function sortExpiry(expiries) {
    const mo = { JAN:0,FEB:1,MAR:2,APR:3,MAY:4,JUN:5,JUL:6,AUG:7,SEP:8,OCT:9,NOV:10,DEC:11 };
    return expiries.slice().sort((a,b) => {
      const pa = a.match(/(\d+)([A-Z]+)(\d+)/), pb = b.match(/(\d+)([A-Z]+)(\d+)/);
      if (!pa || !pb) return 0;
      const da = new Date(+('20'+pa[3]), mo[pa[2]], +pa[1]);
      const db = new Date(+('20'+pb[3]), mo[pb[2]], +pb[1]);
      return da - db;
    });
  }

  // ── stat tile ──────────────────────────────────────────────────────────────────
  function statTile(label, value) {
    const d = document.createElement('div');
    d.style.cssText = `display:flex;flex-direction:column;`;
    d.innerHTML = `<span style="font-size:10px;opacity:0.55;">${label}</span><span style="font-size:13px;font-weight:700;">${value}</span>`;
    return d;
  }

  // ── stats row ──────────────────────────────────────────────────────────────────
  function renderStats(contracts, indexPrice, expiry) {
    statsRow.innerHTML = '';
    const all = contracts.filter(c => { const p = parseInstr(c.instrument_name); return p.expiry === expiry; });
    const expiryOI  = all.reduce((s,c) => s + (c.open_interest||0), 0);
    const allSorted = contracts.filter(c => c.mark_iv > 0).map(c => ({ ...c, ...parseInstr(c.instrument_name) }));
    const atm       = allSorted.filter(c => c.kind==='C').sort((a,b) => Math.abs(a.strike-indexPrice) - Math.abs(b.strike-indexPrice))[0];
    const dvolApprox = atm ? atm.mark_iv.toFixed(1)+'%' : '—';
    const vol24 = contracts.reduce((s,c) => s + (c.volume_usd||0), 0);
    const fmt = n => n >= 1e9 ? (n/1e9).toFixed(2)+'B' : n >= 1e6 ? (n/1e6).toFixed(1)+'M' : n >= 1e3 ? (n/1e3).toFixed(0)+'K' : n.toFixed(0);
    statsRow.append(
      statTile(`${currency} DVOL (ATM)`, dvolApprox),
      statTile('24h Vol (USD)',          '$'+fmt(vol24)),
      statTile(`OI (${expiry})`,         fmt(expiryOI)+' '+currency),
      statTile('Index',                  '$'+Math.round(indexPrice).toLocaleString()),
    );
  }

  // ── P/C bar ────────────────────────────────────────────────────────────────────
  function renderPCBar(contracts, expiry) {
    splitRow.innerHTML = '';
    const all    = contracts.filter(c => { const p = parseInstr(c.instrument_name); return p.expiry === expiry; });
    const putOI  = all.filter(c => c.instrument_name.endsWith('-P')).reduce((s,c) => s+(c.open_interest||0),0);
    const callOI = all.filter(c => c.instrument_name.endsWith('-C')).reduce((s,c) => s+(c.open_interest||0),0);
    const total  = putOI + callOI || 1;
    const callPct = (callOI/total*100).toFixed(1);
    const putPct  = (putOI/total*100).toFixed(1);
    const label = document.createElement('div');
    label.style.cssText = `font-size:10px;opacity:0.55;margin-bottom:3px;`;
    label.textContent = `P/C OI Split (${expiry}) — Calls ${callPct}%  Puts ${putPct}%`;
    const bar = document.createElement('div');
    bar.style.cssText = `display:flex;height:10px;border-radius:4px;overflow:hidden;`;
    const cDiv = document.createElement('div'); cDiv.style.cssText = `width:${callPct}%;background:${colors.up};`;
    const pDiv = document.createElement('div'); pDiv.style.cssText = `width:${putPct}%;background:${colors.down};`;
    bar.append(cDiv, pDiv);
    splitRow.append(label, bar);
  }

  // ── watchlist ──────────────────────────────────────────────────────────────────
  function renderWatchlist() {
    watchlistWrap.innerHTML = '';
    if (!watchlist.length) return;
    const header = document.createElement('div');
    header.style.cssText = `font-size:10px;opacity:0.5;margin-bottom:3px;display:flex;align-items:center;gap:6px;`;
    header.innerHTML = `<span>PINNED</span>`;
    const clearBtn = document.createElement('button');
    clearBtn.textContent = '✕ clear all';
    clearBtn.style.cssText = `background:none;border:none;color:${colors.down};font-size:10px;cursor:pointer;padding:0;`;
    clearBtn.onclick = () => { watchlist = []; ctx.setState({ watchlist }); renderWatchlist(); };
    header.appendChild(clearBtn);
    watchlistWrap.appendChild(header);
    const grid = document.createElement('div');
    grid.style.cssText = `display:flex;flex-wrap:wrap;gap:4px;`;
    watchlist.forEach((item, idx) => {
      const chip = document.createElement('div');
      chip.style.cssText = `display:flex;align-items:center;gap:5px;background:${dark?'#ffffff14':'#00000010'};border-radius:4px;padding:2px 7px;font-size:10px;`;
      const kindColor = item.kind === 'C' ? colors.up : colors.down;
      chip.innerHTML = `<span style="color:${kindColor};font-weight:700;">${item.kind}</span><span>${item.name}</span><span style="opacity:0.6;">IV ${item.iv}%</span><span style="opacity:0.6;">Δ ${item.delta}</span><span style="opacity:0.6;">OI ${item.oi}</span>`;
      const rm = document.createElement('button');
      rm.textContent = '×';
      rm.style.cssText = `background:none;border:none;color:${colors.text};opacity:0.5;cursor:pointer;padding:0 0 0 3px;font-size:12px;line-height:1;`;
      rm.onclick = () => { watchlist.splice(idx, 1); ctx.setState({ watchlist }); renderWatchlist(); };
      chip.appendChild(rm);
      grid.appendChild(chip);
    });
    watchlistWrap.appendChild(grid);
  }

  // ── canvas helpers ─────────────────────────────────────────────────────────────
  function dpr() { return window.devicePixelRatio || 1; }
  function resizeCanvas(canvas) {
    const r = dpr();
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w*r) || canvas.height !== Math.round(h*r)) {
      canvas.width  = Math.round(w*r);
      canvas.height = Math.round(h*r);
    }
    return { w: canvas.width, h: canvas.height, r };
  }

  // ── smile chart ────────────────────────────────────────────────────────────────
  let smileHitAreas = [];

  function drawSmile(contracts, indexPrice, expiry) {
    const canvas = smileCanvas;
    const { w, h, r } = resizeCanvas(canvas);
    const ctx2 = canvas.getContext('2d');
    ctx2.clearRect(0, 0, w, h);

    const all = contracts
      .filter(c => { const p = parseInstr(c.instrument_name); return p.expiry === expiry && c.mark_iv > 0; })
      .map(c => ({ ...c, ...parseInstr(c.instrument_name) }));

    const calls = all.filter(c => c.kind === 'C').sort((a,b) => a.strike - b.strike);
    const puts  = all.filter(c => c.kind === 'P').sort((a,b) => a.strike - b.strike);

    const uniqueCallStrikes = new Set(calls.map(c => c.strike)).size;
    const uniquePutStrikes  = new Set(puts.map(c => c.strike)).size;
    if (uniqueCallStrikes < MIN_STRIKES && uniquePutStrikes < MIN_STRIKES) {
      ctx2.fillStyle = colors.text; ctx2.globalAlpha = 0.5;
      ctx2.font = `${13*r}px system-ui`; ctx2.textAlign = 'center'; ctx2.textBaseline = 'middle';
      ctx2.fillText(`Not enough quoted strikes for ${expiry}`, w/2, h*0.45);
      ctx2.font = `${11*r}px system-ui`;
      ctx2.fillText(`(${uniqueCallStrikes} calls, ${uniquePutStrikes} puts — need ≥${MIN_STRIKES} each)`, w/2, h*0.57);
      ctx2.globalAlpha = 1;
      smileHitAreas = [];
      return;
    }

    const lo = indexPrice * 0.4, hi = indexPrice * 1.6;
    const visible = all.filter(c => c.strike >= lo && c.strike <= hi);
    const strikes = visible.map(c => c.strike);
    if (!strikes.length) { strikes.push(indexPrice); }
    const minS = Math.min(...strikes), maxS = Math.max(...strikes);
    const ivs = visible.map(c => c.mark_iv);
    const minIV = Math.max(0, Math.min(...ivs) - 2);
    const maxIV = Math.max(...ivs) + 2;

    const PAD = { l:44*r, r:16*r, t:12*r, b:32*r };
    const pw = w - PAD.l - PAD.r, ph = h - PAD.t - PAD.b;
    const sx = s => PAD.l + (s - minS)/(maxS - minS || 1) * pw;
    const sy = v => PAD.t + (1 - (v - minIV)/(maxIV - minIV || 1)) * ph;

    ctx2.strokeStyle = colors.grid; ctx2.lineWidth = r; ctx2.setLineDash([3*r,4*r]);
    for (let i=0; i<=4; i++) {
      const y = PAD.t + i/4*ph;
      ctx2.beginPath(); ctx2.moveTo(PAD.l, y); ctx2.lineTo(PAD.l+pw, y); ctx2.stroke();
      const v = maxIV - i/4*(maxIV-minIV);
      ctx2.fillStyle = colors.text; ctx2.globalAlpha = 0.5;
      ctx2.font = `${9*r}px system-ui`; ctx2.textAlign = 'right'; ctx2.textBaseline = 'middle';
      ctx2.fillText(v.toFixed(1)+'%', PAD.l-4*r, y);
      ctx2.globalAlpha = 1;
    }
    ctx2.setLineDash([]);

    const nTicks = Math.floor(pw/(60*r));
    const tickStep = Math.ceil((maxS-minS)/Math.max(nTicks,1)/1000)*1000 || 1000;
    const firstTick = Math.ceil(minS/tickStep)*tickStep;
    ctx2.fillStyle = colors.text; ctx2.globalAlpha = 0.5; ctx2.font = `${9*r}px system-ui`; ctx2.textAlign = 'center'; ctx2.textBaseline = 'top';
    for (let s=firstTick; s<=maxS; s+=tickStep) {
      ctx2.fillText((s/1000).toFixed(0)+'K', sx(s), PAD.t+ph+4*r);
    }
    ctx2.globalAlpha = 1;

    const ix = sx(indexPrice);
    if (ix >= PAD.l && ix <= PAD.l+pw) {
      ctx2.strokeStyle = colors.accent; ctx2.lineWidth = 1.5*r; ctx2.setLineDash([5*r,4*r]);
      ctx2.beginPath(); ctx2.moveTo(ix, PAD.t); ctx2.lineTo(ix, PAD.t+ph); ctx2.stroke();
      ctx2.setLineDash([]);
      ctx2.fillStyle = colors.accent; ctx2.font = `${9*r}px system-ui`; ctx2.textAlign = 'center'; ctx2.textBaseline = 'bottom';
      ctx2.fillText('INDEX', ix, PAD.t-1*r);
    }

    smileHitAreas = [];
    const maxOI = Math.max(...all.map(c => c.open_interest||0), 1);

    [[calls, colors.up], [puts, colors.down]].forEach(([series, color]) => {
      const vis = series.filter(c => c.strike >= lo && c.strike <= hi);
      if (vis.length < 2) return;
      ctx2.strokeStyle = color; ctx2.lineWidth = 1.8*r; ctx2.globalAlpha = 0.8;
      ctx2.beginPath();
      vis.forEach((c,i) => { const x=sx(c.strike),y=sy(c.mark_iv); i===0?ctx2.moveTo(x,y):ctx2.lineTo(x,y); });
      ctx2.stroke(); ctx2.globalAlpha = 1;
      vis.forEach(c => {
        const x=sx(c.strike), y=sy(c.mark_iv);
        const dotR = (3+5*(c.open_interest||0)/maxOI)*r;
        ctx2.beginPath(); ctx2.arc(x,y,dotR,0,Math.PI*2);
        ctx2.fillStyle = color; ctx2.globalAlpha = 0.85; ctx2.fill(); ctx2.globalAlpha = 1;
        smileHitAreas.push({ x, y, r: dotR+3*r, data: c });
      });
    });

    ctx2.strokeStyle = colors.grid; ctx2.lineWidth = r;
    ctx2.strokeRect(PAD.l, PAD.t, pw, ph);
  }

  // ── term structure chart ───────────────────────────────────────────────────────
  let termHitAreas = [];

  function drawTerm(contracts, indexPrice, expiries) {
    const canvas = termCanvas;
    const { w, h, r } = resizeCanvas(canvas);
    const ctx2 = canvas.getContext('2d');
    ctx2.clearRect(0, 0, w, h);

    const points = expiries.map(exp => {
      const calls = contracts.filter(c => {
        const p = parseInstr(c.instrument_name);
        return p.expiry === exp && p.kind === 'C' && c.mark_iv > 0;
      }).map(c => ({ ...c, ...parseInstr(c.instrument_name) }));
      if (!calls.length) return null;
      calls.sort((a,b) => Math.abs(a.strike-indexPrice)-Math.abs(b.strike-indexPrice));
      return { exp, iv: calls[0].mark_iv };
    }).filter(Boolean);

    if (!points.length) return;

    const ivs = points.map(p => p.iv);
    const minIV = Math.max(0, Math.min(...ivs)-2);
    const maxIV = Math.max(...ivs)+2;

    const PAD = { l:44*r, r:10*r, t:12*r, b:32*r };
    const pw = w - PAD.l - PAD.r, ph = h - PAD.t - PAD.b;
    const sx = i => PAD.l + (i/(points.length-1||1))*pw;
    const sy = v => PAD.t + (1-(v-minIV)/(maxIV-minIV||1))*ph;

    ctx2.strokeStyle = colors.grid; ctx2.lineWidth = r; ctx2.setLineDash([3*r,4*r]);
    for (let i=0; i<=4; i++) {
      const y = PAD.t+i/4*ph;
      ctx2.beginPath(); ctx2.moveTo(PAD.l,y); ctx2.lineTo(PAD.l+pw,y); ctx2.stroke();
      const v = maxIV-i/4*(maxIV-minIV);
      ctx2.fillStyle = colors.text; ctx2.globalAlpha = 0.5;
      ctx2.font = `${9*r}px system-ui`; ctx2.textAlign = 'right'; ctx2.textBaseline = 'middle';
      ctx2.fillText(v.toFixed(1)+'%', PAD.l-4*r, y);
      ctx2.globalAlpha = 1;
    }
    ctx2.setLineDash([]);

    const grad = ctx2.createLinearGradient(0,PAD.t,0,PAD.t+ph);
    grad.addColorStop(0, colors.accent+'88'); grad.addColorStop(1, colors.accent+'00');
    ctx2.beginPath();
    ctx2.moveTo(sx(0), sy(points[0].iv));
    points.forEach((p,i) => ctx2.lineTo(sx(i), sy(p.iv)));
    ctx2.lineTo(sx(points.length-1), PAD.t+ph);
    ctx2.lineTo(sx(0), PAD.t+ph);
    ctx2.closePath();
    ctx2.fillStyle = grad; ctx2.fill();

    ctx2.strokeStyle = colors.accent; ctx2.lineWidth = 2*r;
    ctx2.beginPath();
    points.forEach((p,i) => { const x=sx(i),y=sy(p.iv); i===0?ctx2.moveTo(x,y):ctx2.lineTo(x,y); });
    ctx2.stroke();

    const selIdx = points.findIndex(p => p.exp === selExpiry);
    termHitAreas = [];
    points.forEach((p,i) => {
      const x=sx(i), y=sy(p.iv), isSel = i===selIdx;
      ctx2.beginPath(); ctx2.arc(x,y,(isSel?6:4)*r,0,Math.PI*2);
      ctx2.fillStyle = isSel ? colors.up : colors.accent; ctx2.fill();
      if (points.length <= 12 || isSel) {
        ctx2.fillStyle = colors.text; ctx2.globalAlpha = isSel?1:0.55;
        ctx2.font = `${isSel?10:8}px system-ui`; ctx2.textAlign = 'center'; ctx2.textBaseline = 'top';
        ctx2.save(); ctx2.translate(x, PAD.t+ph+3*r); ctx2.rotate(-Math.PI/6); ctx2.fillText(p.exp,0,0); ctx2.restore();
        ctx2.globalAlpha = 1;
      }
      termHitAreas.push({ x, y, r:10*r, exp:p.exp, iv:p.iv });
    });

    ctx2.strokeStyle = colors.grid; ctx2.lineWidth = r;
    ctx2.strokeRect(PAD.l, PAD.t, pw, ph);
  }

  // ── drawAll ────────────────────────────────────────────────────────────────────
  let lastContracts = null, lastIndex = null, lastExpiries = null;

  function drawAll() {
    if (!lastContracts) return;
    drawSmile(lastContracts, lastIndex, selExpiry);
    drawTerm(lastContracts, lastIndex, lastExpiries);
    renderStats(lastContracts, lastIndex, selExpiry);
    renderPCBar(lastContracts, selExpiry);
    renderWatchlist();
  }

  // ── rebuild ────────────────────────────────────────────────────────────────────
  async function rebuild() {
    currencyWrap.querySelectorAll('button').forEach(b => {
      const c = b.dataset.cur;
      b.style.background = c===currency ? colors.accent : colors.background;
      b.style.color = c===currency ? '#fff' : colors.text;
    });
    showLoading();
    markFresh();

    let data;
    try {
      data = await fetchData();
      lastGood = data;
      markFresh();
      armStaleTimer();
    } catch(e) {
      if (lastGood) {
        markStale();
        data = lastGood;
      } else {
        smileWrap.innerHTML = `<div style="padding:20px;color:${colors.down};font-size:12px;">Deribit unreachable: ${e.message}</div>`;
        return;
      }
    }

    const { contracts, index } = data;
    lastContracts = contracts;
    lastIndex     = index;

    const expiries = sortExpiry([...new Set(contracts.map(c => parseInstr(c.instrument_name).expiry))]);
    lastExpiries = expiries;

    expirySelect.innerHTML = '';
    expiries.forEach(exp => {
      const opt = document.createElement('option');
      opt.value = opt.textContent = exp;
      expirySelect.appendChild(opt);
    });

    if (selExpiry && expiries.includes(selExpiry)) {
      expirySelect.value = selExpiry;
    } else {
      selExpiry = expiries[0] || null;
      expirySelect.value = selExpiry;
      ctx.setState({ selExpiry });
    }

    drawAll();
  }

  // ── hover / click helpers ──────────────────────────────────────────────────────
  function canvasPos(canvas, e) {
    const rect = canvas.getBoundingClientRect();
    const r2 = dpr();
    return { x:(e.clientX-rect.left)*r2, y:(e.clientY-rect.top)*r2 };
  }

  smileCanvas.addEventListener('mousemove', e => {
    const pos = canvasPos(smileCanvas, e);
    const hit = smileHitAreas.find(a => Math.hypot(pos.x-a.x, pos.y-a.y) < a.r);
    if (hit) {
      const d = hit.data;
      const moneyness = d.strike / (d.underlying_price || lastIndex || d.strike);
      let deltaApprox;
      if (d.kind === 'C') {
        deltaApprox = moneyness < 0.95 ? '+0.70' : moneyness < 1.0 ? '+0.55' : moneyness < 1.05 ? '+0.45' : moneyness < 1.15 ? '+0.25' : '+0.10';
      } else {
        deltaApprox = moneyness > 1.05 ? '-0.10' : moneyness > 1.0 ? '-0.25' : moneyness > 0.95 ? '-0.55' : '-0.70';
      }
      tooltip.style.display = 'block';
      tooltip.style.left = (e.clientX+14)+'px';
      tooltip.style.top  = (e.clientY-10)+'px';
      tooltip.innerHTML = `
        <div style="font-weight:700;margin-bottom:4px;color:${d.kind==='C'?colors.up:colors.down};">${d.instrument_name}</div>
        <div>Strike <b>$${d.strike.toLocaleString()}</b></div>
        <div>Mark IV <b>${d.mark_iv.toFixed(2)}%</b></div>
        <div>Delta <b>${deltaApprox}</b></div>
        <div>OI <b>${(d.open_interest||0).toLocaleString()} ${currency}</b></div>
        <div style="margin-top:4px;font-size:10px;opacity:0.5;">Click to pin to watchlist</div>`;
      smileCanvas.style.cursor = 'pointer';
    } else {
      tooltip.style.display = 'none';
      smileCanvas.style.cursor = 'default';
    }
  });
  smileCanvas.addEventListener('mouseleave', () => { tooltip.style.display = 'none'; });

  smileCanvas.addEventListener('click', e => {
    const pos = canvasPos(smileCanvas, e);
    const hit = smileHitAreas.find(a => Math.hypot(pos.x-a.x, pos.y-a.y) < a.r);
    if (!hit) return;
    const d = hit.data;
    if (watchlist.find(w => w.name === d.instrument_name)) return;
    const moneyness = d.strike / (d.underlying_price || lastIndex || d.strike);
    let deltaApprox;
    if (d.kind === 'C') {
      deltaApprox = moneyness < 0.95 ? '+0.70' : moneyness < 1.0 ? '+0.55' : moneyness < 1.05 ? '+0.45' : moneyness < 1.15 ? '+0.25' : '+0.10';
    } else {
      deltaApprox = moneyness > 1.05 ? '-0.10' : moneyness > 1.0 ? '-0.25' : moneyness > 0.95 ? '-0.55' : '-0.70';
    }
    watchlist = [...watchlist, {
      name: d.instrument_name, kind: d.kind, strike: d.strike,
      iv: d.mark_iv.toFixed(1), delta: deltaApprox,
      oi: (d.open_interest||0).toLocaleString(),
    }];
    ctx.setState({ watchlist });
    renderWatchlist();
    tooltip.style.display = 'none';
  });

  termCanvas.addEventListener('mousemove', e => {
    const pos = canvasPos(termCanvas, e);
    const hit = termHitAreas.find(a => Math.hypot(pos.x-a.x, pos.y-a.y) < a.r);
    if (hit) {
      tooltip.style.display = 'block';
      tooltip.style.left = (e.clientX+14)+'px';
      tooltip.style.top  = (e.clientY-10)+'px';
      tooltip.innerHTML = `<div style="font-weight:700;">${hit.exp}</div><div>ATM IV <b>${hit.iv.toFixed(2)}%</b></div><div style="font-size:10px;opacity:0.5;margin-top:4px;">Click to view smile</div>`;
      termCanvas.style.cursor = 'pointer';
    } else {
      tooltip.style.display = 'none';
      termCanvas.style.cursor = 'default';
    }
  });
  termCanvas.addEventListener('mouseleave', () => { tooltip.style.display = 'none'; });
  termCanvas.addEventListener('click', e => {
    const pos = canvasPos(termCanvas, e);
    const hit = termHitAreas.find(a => Math.hypot(pos.x-a.x, pos.y-a.y) < a.r);
    if (!hit) return;
    selExpiry = hit.exp; expirySelect.value = selExpiry; ctx.setState({ selExpiry }); drawAll();
  });

  // ── resize + theme ─────────────────────────────────────────────────────────────
  const ro = new ResizeObserver(() => drawAll());
  ro.observe(ctx.mount);
  ctx.onCleanup(() => ro.disconnect());
  ctx.onThemeChange(() => rebuild());

  // ── polling ────────────────────────────────────────────────────────────────────
  const poll = setInterval(async () => {
    try {
      const data = await fetchData();
      lastGood = data; lastContracts = data.contracts; lastIndex = data.index;
      markFresh(); armStaleTimer(); drawAll();
    } catch(_) { markStale(); }
  }, 30_000);
  ctx.onCleanup(() => clearInterval(poll));

  // ── initial load ───────────────────────────────────────────────────────────────
  await rebuild();
}
