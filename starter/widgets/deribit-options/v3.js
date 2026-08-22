
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  /* ── persisted state ── */
  let currency = ctx.state.currency || 'BTC';
  let pinnedExpiry = ctx.state.expiry || null;

  /* ── watch list from durable store ── */
  let watchList = [];
  const loadWatchList = async () => {
    const items = await ctx.store.list();
    watchList = items
      .filter(i => i.key.startsWith('watch:'))
      .sort((a, b) => b.value.addedAt - a.value.addedAt);
  };
  await loadWatchList();

  /* ── root layout ── */
  ctx.mount.innerHTML = '';
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};display:flex;flex-direction:column;height:100%;overflow:hidden;box-sizing:border-box;`;

  /* ── TOP BAR ── */
  const topBar = document.createElement('div');
  topBar.style.cssText = `display:flex;align-items:center;gap:10px;padding:8px 12px;border-bottom:1px solid ${colors.grid};flex-shrink:0;flex-wrap:wrap;`;

  const title = document.createElement('span');
  title.style.cssText = `font-weight:700;font-size:15px;margin-right:4px;`;
  title.textContent = 'Vol Surface';

  // currency toggle
  const currencyToggle = document.createElement('div');
  currencyToggle.style.cssText = `display:flex;border:1px solid ${colors.grid};border-radius:6px;overflow:hidden;`;
  ['BTC','ETH'].forEach(c => {
    const btn = document.createElement('button');
    btn.textContent = c;
    btn.dataset.c = c;
    btn.style.cssText = `padding:3px 10px;border:none;cursor:pointer;font-size:12px;font-weight:600;transition:background .15s;background:${c===currency?colors.accent:colors.background};color:${c===currency?'#fff':colors.text};`;
    btn.onclick = () => { if(c!==currency){currency=c; ctx.setState({currency,expiry:null}); pinnedExpiry=null; rebuild();} };
    currencyToggle.appendChild(btn);
  });

  // stat chips
  const chipStyle = (label) => {
    const wrap = document.createElement('div');
    wrap.style.cssText = `display:flex;flex-direction:column;align-items:center;padding:2px 10px;border-radius:6px;background:${dark?'rgba(255,255,255,.05)':'rgba(0,0,0,.04)'};min-width:80px;`;
    const lbl = document.createElement('span');
    lbl.style.cssText = `font-size:9px;text-transform:uppercase;letter-spacing:.5px;opacity:.55;`;
    lbl.textContent = label;
    const val = document.createElement('span');
    val.style.cssText = `font-size:13px;font-weight:700;`;
    val.textContent = '—';
    wrap.appendChild(lbl); wrap.appendChild(val);
    return { wrap, val };
  };
  const dvolChip  = chipStyle('DVOL');
  const volChip   = chipStyle('24h Vol (USD)');
  const oiChip    = chipStyle('Expiry OI');
  const expiryLabel = document.createElement('span');
  expiryLabel.style.cssText = `font-size:11px;opacity:.6;margin-left:auto;`;

  topBar.appendChild(title);
  topBar.appendChild(currencyToggle);
  topBar.appendChild(dvolChip.wrap);
  topBar.appendChild(volChip.wrap);
  topBar.appendChild(oiChip.wrap);
  topBar.appendChild(expiryLabel);
  ctx.mount.appendChild(topBar);

  /* ── MAIN CONTENT (charts row + watchlist) ── */
  const mainContent = document.createElement('div');
  mainContent.style.cssText = `display:flex;flex-direction:column;flex:1;overflow:hidden;`;
  ctx.mount.appendChild(mainContent);

  /* charts row */
  const chartsRow = document.createElement('div');
  chartsRow.style.cssText = `display:flex;flex:1;min-height:0;gap:0;`;
  mainContent.appendChild(chartsRow);

  /* ── LEFT: smile panel ── */
  const smilePanel = document.createElement('div');
  smilePanel.style.cssText = `flex:1.4;display:flex;flex-direction:column;border-right:1px solid ${colors.grid};padding:8px;min-width:0;`;
  chartsRow.appendChild(smilePanel);

  const smileTitle = document.createElement('div');
  smileTitle.style.cssText = `font-size:11px;font-weight:600;opacity:.7;margin-bottom:4px;display:flex;align-items:center;gap:8px;`;
  smileTitle.innerHTML = `<span>VOLATILITY SMILE</span>`;
  smilePanel.appendChild(smileTitle);

  const smileCanvasWrap = document.createElement('div');
  smileCanvasWrap.style.cssText = `flex:1;position:relative;min-height:0;`;
  smilePanel.appendChild(smileCanvasWrap);

  const smileCanvas = document.createElement('canvas');
  smileCanvas.style.cssText = `width:100%;height:100%;display:block;cursor:crosshair;`;
  smileCanvasWrap.appendChild(smileCanvas);

  /* ── RIGHT: term structure + P/C bar ── */
  const rightPanel = document.createElement('div');
  rightPanel.style.cssText = `flex:1;display:flex;flex-direction:column;padding:8px;min-width:0;`;
  chartsRow.appendChild(rightPanel);

  const termTitle = document.createElement('div');
  termTitle.style.cssText = `font-size:11px;font-weight:600;opacity:.7;margin-bottom:4px;`;
  termTitle.textContent = 'TERM STRUCTURE (ATM IV)';
  rightPanel.appendChild(termTitle);

  const termCanvasWrap = document.createElement('div');
  termCanvasWrap.style.cssText = `flex:1;position:relative;min-height:0;`;
  rightPanel.appendChild(termCanvasWrap);

  const termCanvas = document.createElement('canvas');
  termCanvas.style.cssText = `width:100%;height:100%;display:block;cursor:pointer;`;
  termCanvasWrap.appendChild(termCanvas);

  /* P/C bar */
  const pcSection = document.createElement('div');
  pcSection.style.cssText = `flex-shrink:0;padding:6px 0 0;`;
  rightPanel.appendChild(pcSection);

  const pcTitle = document.createElement('div');
  pcTitle.style.cssText = `font-size:10px;font-weight:600;opacity:.6;margin-bottom:3px;`;
  pcTitle.textContent = 'PUT / CALL OI SPLIT';
  pcSection.appendChild(pcTitle);

  const pcBarOuter = document.createElement('div');
  pcBarOuter.style.cssText = `height:18px;border-radius:4px;overflow:hidden;background:${dark?'rgba(255,255,255,.07)':'rgba(0,0,0,.07)'};position:relative;`;
  pcSection.appendChild(pcBarOuter);

  const pcBarPut = document.createElement('div');
  pcBarPut.style.cssText = `height:100%;background:${colors.down};position:absolute;left:0;top:0;transition:width .4s;`;
  pcBarOuter.appendChild(pcBarPut);
  const pcBarCall = document.createElement('div');
  pcBarCall.style.cssText = `height:100%;background:${colors.up};position:absolute;right:0;top:0;transition:width .4s;`;
  pcBarOuter.appendChild(pcBarCall);

  const pcLabel = document.createElement('div');
  pcLabel.style.cssText = `font-size:10px;opacity:.7;margin-top:2px;text-align:center;`;
  pcSection.appendChild(pcLabel);

  /* ── WATCHLIST panel ── */
  const watchPanel = document.createElement('div');
  watchPanel.style.cssText = `flex-shrink:0;border-top:1px solid ${colors.grid};padding:6px 12px;max-height:130px;overflow-y:auto;`;
  mainContent.appendChild(watchPanel);

  const watchTitle = document.createElement('div');
  watchTitle.style.cssText = `font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;opacity:.55;margin-bottom:4px;`;
  watchTitle.textContent = 'PINNED CONTRACTS';
  watchPanel.appendChild(watchTitle);

  const watchTable = document.createElement('div');
  watchPanel.appendChild(watchTable);

  /* ── TOOLTIP ── */
  const tooltip = document.createElement('div');
  tooltip.style.cssText = `position:fixed;pointer-events:none;background:${dark?'rgba(20,20,30,.97)':'rgba(255,255,255,.97)'};border:1px solid ${colors.grid};border-radius:7px;padding:8px 11px;font-size:12px;line-height:1.65;z-index:9999;display:none;max-width:220px;box-shadow:0 4px 16px rgba(0,0,0,.25);`;
  document.body.appendChild(tooltip);
  ctx.onCleanup(() => tooltip.remove());

  /* ═══════════════ DATA ═══════════════ */
  let allContracts = [];
  let indexPrice   = 0;
  let expiries     = [];
  let selectedExpiry = pinnedExpiry;
  let smileData    = { calls:[], puts:[] };
  let termData     = [];
  let dvol         = null;

  const showLoading = (canvas) => {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.offsetWidth, h = canvas.offsetHeight;
    if(!w||!h) return;
    canvas.width = w*dpr; canvas.height = h*dpr;
    const ctx2 = canvas.getContext('2d');
    ctx2.scale(dpr,dpr);
    ctx2.fillStyle = colors.background;
    ctx2.fillRect(0,0,w,h);
    ctx2.fillStyle = colors.text;
    ctx2.globalAlpha = .4;
    ctx2.font = '13px system-ui';
    ctx2.textAlign='center'; ctx2.textBaseline='middle';
    ctx2.fillText('Loading…', w/2, h/2);
    ctx2.globalAlpha = 1;
  };

  showLoading(smileCanvas); showLoading(termCanvas);

  const fetchData = async () => {
    const indexName = currency === 'BTC' ? 'btc_usd' : 'eth_usd';

    const [summaryRes, indexRes] = await Promise.all([
      ctx.data.http({ url: `https://www.deribit.com/api/v2/public/get_book_summary_by_currency?currency=${currency}&kind=option`, cacheSeconds: 30 }),
      ctx.data.http({ url: `https://www.deribit.com/api/v2/public/get_index_price?index_name=${indexName}`, cacheSeconds: 15 }),
    ]);

    // fetch DVOL
    const dvolRes = await ctx.data.http({ url: `https://www.deribit.com/api/v2/public/get_volatility_index_data?currency=${currency}&start_timestamp=${Date.now()-86400000}&end_timestamp=${Date.now()}&resolution=3600`, cacheSeconds: 60 });

    if(summaryRes.status !== 200 || indexRes.status !== 200) throw new Error('Deribit API error');

    allContracts = (summaryRes.data?.result || []).filter(c => c.instrument_name && c.mark_iv != null && c.mark_iv > 0);
    indexPrice = indexRes.data?.result?.index_price || 0;

    // DVOL: last value
    const dvolData = dvolRes.data?.result?.data;
    if(dvolData && dvolData.length) dvol = dvolData[dvolData.length-1][4]; // close

    // extract expiries
    const expirySet = new Set();
    allContracts.forEach(c => {
      const parts = c.instrument_name.split('-');
      if(parts.length >= 3) expirySet.add(parts[1]);
    });
    expiries = Array.from(expirySet).sort((a,b) => parseExpiry(a)-parseExpiry(b));
    if(!selectedExpiry || !expiries.includes(selectedExpiry)) selectedExpiry = expiries[0];

    // 24h option volume (USD)
    const totalVol24h = allContracts.reduce((s,c) => s + (c.volume_usd||c.volume*indexPrice||0), 0);
    volChip.val.textContent = formatLarge(totalVol24h);

    // DVOL chip
    dvolChip.val.textContent = dvol ? dvol.toFixed(1)+'%' : '—';

    computeDerived();
  };

  const parseExpiry = (exp) => {
    const months = {JAN:0,FEB:1,MAR:2,APR:3,MAY:4,JUN:5,JUL:6,AUG:7,SEP:8,OCT:9,NOV:10,DEC:11};
    const m = exp.match(/^(\d+)([A-Z]{3})(\d+)$/);
    if(!m) return 0;
    return new Date(2000+parseInt(m[3]), months[m[2]], parseInt(m[1])).getTime();
  };

  const daysToExpiry = (exp) => {
    const ms = parseExpiry(exp) - Date.now();
    return Math.max(ms/86400000, 0);
  };

  const formatLarge = (n) => {
    if(n>=1e9) return (n/1e9).toFixed(2)+'B';
    if(n>=1e6) return (n/1e6).toFixed(1)+'M';
    if(n>=1e3) return (n/1e3).toFixed(0)+'K';
    return n.toFixed(0);
  };

  const computeDerived = () => {
    if(!selectedExpiry) return;
    expiryLabel.textContent = `Expiry: ${selectedExpiry}  (${daysToExpiry(selectedExpiry).toFixed(1)}d)`;

    const expContracts = allContracts.filter(c => c.instrument_name.includes(`-${selectedExpiry}-`));

    // expiry OI & P/C split
    let callOI = 0, putOI = 0;
    expContracts.forEach(c => {
      const isCall = c.instrument_name.endsWith('-C');
      const oi = c.open_interest || 0;
      if(isCall) callOI += oi; else putOI += oi;
    });
    const totalOI = callOI + putOI;
    oiChip.val.textContent = formatLarge(totalOI * indexPrice);

    const putPct = totalOI ? putOI/totalOI*100 : 50;
    const callPct = 100 - putPct;
    pcBarPut.style.width = putPct.toFixed(1)+'%';
    pcBarCall.style.width = callPct.toFixed(1)+'%';
    pcLabel.textContent = `Puts ${putPct.toFixed(1)}%  ·  Calls ${callPct.toFixed(1)}%`;

    // smile data
    const callMap = {}, putMap = {};
    expContracts.forEach(c => {
      const parts = c.instrument_name.split('-');
      const strike = parseFloat(parts[2]);
      const isCall = parts[3] === 'C';
      const iv = c.mark_iv;
      const oi = c.open_interest || 0;
      const delta = c.greeks?.delta ?? null;
      if(!iv||!strike) return;
      const obj = { strike, iv, oi, delta, name: c.instrument_name };
      if(isCall) callMap[strike] = obj; else putMap[strike] = obj;
    });

    // filter strikes to ±70% of spot
    const lo = indexPrice * 0.30, hi = indexPrice * 1.70;
    smileData.calls = Object.values(callMap).filter(d=>d.strike>=lo&&d.strike<=hi).sort((a,b)=>a.strike-b.strike);
    smileData.puts  = Object.values(putMap).filter(d=>d.strike>=lo&&d.strike<=hi).sort((a,b)=>a.strike-b.strike);

    // term structure: ATM IV per expiry
    termData = expiries.map(exp => {
      const ec = allContracts.filter(c => c.instrument_name.includes(`-${exp}-`));
      if(!ec.length) return null;
      // find nearest-to-ATM call
      let best = null, bestDist = Infinity;
      ec.forEach(c => {
        const parts = c.instrument_name.split('-');
        const strike = parseFloat(parts[2]);
        const dist = Math.abs(strike - indexPrice);
        if(parts[3]==='C' && dist < bestDist && c.mark_iv>0) { best=c; bestDist=dist; }
      });
      if(!best) return null;
      return { exp, iv: best.mark_iv, dte: daysToExpiry(exp) };
    }).filter(Boolean);

    drawSmile();
    drawTerm();
    renderWatchList();
  };

  /* ═══════════════ DRAW SMILE ═══════════════ */
  let smileHitBoxes = [];
  let pinnedTip = null;

  const drawSmile = () => {
    const dpr = window.devicePixelRatio || 1;
    const w = smileCanvas.offsetWidth, h = smileCanvas.offsetHeight;
    if(!w||!h) return;
    smileCanvas.width = w*dpr; smileCanvas.height = h*dpr;
    const c = smileCanvas.getContext('2d');
    c.scale(dpr,dpr);

    const PAD = { l:48, r:16, t:12, b:36 };
    const cw = w-PAD.l-PAD.r, ch = h-PAD.t-PAD.b;

    c.fillStyle = colors.background;
    c.fillRect(0,0,w,h);

    const allPts = [...smileData.calls, ...smileData.puts];
    if(!allPts.length){ drawEmpty(c,w,h,'No data'); return; }

    const strikes = allPts.map(d=>d.strike);
    const ivs     = allPts.map(d=>d.iv);
    const minS = Math.min(...strikes), maxS = Math.max(...strikes);
    const minIV = Math.max(0, Math.min(...ivs)*0.9), maxIV = Math.max(...ivs)*1.08;
    const rangeS = maxS-minS||1, rangeIV = maxIV-minIV||1;

    const xOf = s => PAD.l + (s-minS)/rangeS*cw;
    const yOf = v => PAD.t + ch - (v-minIV)/rangeIV*ch;

    // grid
    c.strokeStyle = colors.grid; c.lineWidth=.5;
    const ivTicks = 5;
    for(let i=0;i<=ivTicks;i++){
      const iv = minIV + (maxIV-minIV)*i/ivTicks;
      const y = yOf(iv);
      c.beginPath(); c.moveTo(PAD.l,y); c.lineTo(PAD.l+cw,y); c.stroke();
      c.fillStyle=colors.text; c.globalAlpha=.5; c.font='10px system-ui'; c.textAlign='right'; c.textBaseline='middle';
      c.fillText(iv.toFixed(0)+'%', PAD.l-4, y);
      c.globalAlpha=1;
    }
    // strike ticks
    const sTicks = 5;
    for(let i=0;i<=sTicks;i++){
      const s = minS + rangeS*i/sTicks;
      const x = xOf(s);
      c.beginPath(); c.moveTo(x,PAD.t); c.lineTo(x,PAD.t+ch); c.stroke();
      c.fillStyle=colors.text; c.globalAlpha=.5; c.font='10px system-ui'; c.textAlign='center'; c.textBaseline='top';
      c.fillText(formatStrike(s), x, PAD.t+ch+4);
      c.globalAlpha=1;
    }

    // index price line
    if(indexPrice >= minS && indexPrice <= maxS){
      const xi = xOf(indexPrice);
      c.save(); c.setLineDash([4,4]);
      c.strokeStyle = colors.accent; c.lineWidth=1.5; c.globalAlpha=.8;
      c.beginPath(); c.moveTo(xi,PAD.t); c.lineTo(xi,PAD.t+ch); c.stroke();
      c.globalAlpha=.9; c.fillStyle=colors.accent; c.font='bold 10px system-ui'; c.textAlign='center';
      c.fillText(formatStrike(indexPrice), xi, PAD.t+ch+18);
      c.restore();
    }

    // lines + dots
    smileHitBoxes = [];
    const maxOI = Math.max(...allPts.map(d=>d.oi),1);

    const drawSeries = (pts, color) => {
      if(!pts.length) return;
      c.beginPath();
      pts.forEach((d,i)=>{ const x=xOf(d.strike),y=yOf(d.iv); i===0?c.moveTo(x,y):c.lineTo(x,y); });
      c.strokeStyle=color; c.lineWidth=1.8; c.globalAlpha=.8; c.stroke(); c.globalAlpha=1;

      pts.forEach(d => {
        const x=xOf(d.strike), y=yOf(d.iv);
        const r = 3 + (d.oi/maxOI)*7;
        c.beginPath(); c.arc(x,y,r,0,Math.PI*2);
        c.fillStyle=color; c.globalAlpha=.25; c.fill(); c.globalAlpha=1;
        c.strokeStyle=color; c.lineWidth=1.5; c.stroke();
        smileHitBoxes.push({x,y,r:r+4,data:d});
      });
    };

    drawSeries(smileData.puts, colors.down);
    drawSeries(smileData.calls, colors.up);

    // legend
    c.font='10px system-ui'; c.textBaseline='middle';
    [[colors.up,'Calls'],[colors.down,'Puts']].forEach(([col,lbl],i)=>{
      const lx=PAD.l+8+i*65, ly=PAD.t+10;
      c.fillStyle=col; c.beginPath(); c.arc(lx,ly,5,0,Math.PI*2); c.fill();
      c.fillStyle=colors.text; c.globalAlpha=.8; c.textAlign='left';
      c.fillText(lbl, lx+8, ly); c.globalAlpha=1;
    });
  };

  /* ═══════════════ DRAW TERM ═══════════════ */
  let termHitBoxes = [];

  const drawTerm = () => {
    const dpr = window.devicePixelRatio || 1;
    const w = termCanvas.offsetWidth, h = termCanvas.offsetHeight;
    if(!w||!h) return;
    termCanvas.width = w*dpr; termCanvas.height = h*dpr;
    const c = termCanvas.getContext('2d');
    c.scale(dpr,dpr);

    const PAD = {l:44,r:16,t:12,b:40};
    const cw=w-PAD.l-PAD.r, ch=h-PAD.t-PAD.b;

    c.fillStyle = colors.background;
    c.fillRect(0,0,w,h);

    if(!termData.length){ drawEmpty(c,w,h,'No data'); return; }

    const ivs = termData.map(d=>d.iv);
    const minIV=Math.max(0,Math.min(...ivs)*0.9), maxIV=Math.max(...ivs)*1.1;
    const n = termData.length;
    const rangeIV = maxIV-minIV||1;

    const xOf = i => PAD.l + (n===1?cw/2:i/(n-1)*cw);
    const yOf = v => PAD.t + ch - (v-minIV)/rangeIV*ch;

    // grid
    c.strokeStyle=colors.grid; c.lineWidth=.5;
    for(let i=0;i<=4;i++){
      const iv=minIV+(maxIV-minIV)*i/4;
      const y=yOf(iv);
      c.beginPath(); c.moveTo(PAD.l,y); c.lineTo(PAD.l+cw,y); c.stroke();
      c.fillStyle=colors.text; c.globalAlpha=.5; c.font='10px system-ui'; c.textAlign='right'; c.textBaseline='middle';
      c.fillText(iv.toFixed(0)+'%', PAD.l-4, y); c.globalAlpha=1;
    }

    // area fill
    const grad = c.createLinearGradient(0,PAD.t,0,PAD.t+ch);
    grad.addColorStop(0, colors.accent+'88');
    grad.addColorStop(1, colors.accent+'08');
    c.beginPath();
    termData.forEach((d,i)=>{ const x=xOf(i),y=yOf(d.iv); i===0?c.moveTo(x,y):c.lineTo(x,y); });
    c.lineTo(xOf(n-1),PAD.t+ch); c.lineTo(xOf(0),PAD.t+ch); c.closePath();
    c.fillStyle=grad; c.fill();

    // line
    c.beginPath();
    termData.forEach((d,i)=>{ const x=xOf(i),y=yOf(d.iv); i===0?c.moveTo(x,y):c.lineTo(x,y); });
    c.strokeStyle=colors.accent; c.lineWidth=2; c.stroke();

    // dots + labels
    termHitBoxes=[];
    termData.forEach((d,i)=>{
      const x=xOf(i), y=yOf(d.iv);
      const isSelected = d.exp===selectedExpiry;
      c.beginPath(); c.arc(x,y,isSelected?6:4,0,Math.PI*2);
      c.fillStyle=isSelected?colors.accent:'rgba(128,128,128,.6)'; c.fill();
      c.strokeStyle=colors.accent; c.lineWidth=1.5; c.stroke();

      // expiry label
      c.save(); c.translate(x,PAD.t+ch+6); c.rotate(-Math.PI/4);
      c.fillStyle=colors.text; c.globalAlpha=.6; c.font='9px system-ui'; c.textAlign='right'; c.textBaseline='middle';
      c.fillText(d.exp,0,0); c.restore();

      termHitBoxes.push({x,y,r:10,exp:d.exp,iv:d.iv,dte:d.dte});
    });
  };

  const drawEmpty = (c,w,h,msg) => {
    c.fillStyle=colors.text; c.globalAlpha=.35; c.font='13px system-ui';
    c.textAlign='center'; c.textBaseline='middle'; c.fillText(msg,w/2,h/2); c.globalAlpha=1;
  };

  const formatStrike = (s) => s>=1000?`${(s/1000).toFixed(1)}k`:s.toFixed(0);

  /* ═══════════════ WATCH LIST ═══════════════ */
  const renderWatchList = () => {
    watchTable.innerHTML='';
    if(!watchList.length){
      const empty = document.createElement('div');
      empty.style.cssText=`font-size:11px;opacity:.4;`;
      empty.textContent='Click a point on the smile to pin a contract.';
      watchTable.appendChild(empty);
      return;
    }
    const table = document.createElement('table');
    table.style.cssText=`width:100%;border-collapse:collapse;font-size:11px;`;
    const hdr = document.createElement('tr');
    ['Instrument','Strike','Mark IV','Delta','OI',''].forEach(h=>{
      const th=document.createElement('th');
      th.style.cssText=`text-align:left;padding:2px 6px;opacity:.5;font-weight:600;font-size:10px;white-space:nowrap;`;
      th.textContent=h; hdr.appendChild(th);
    });
    table.appendChild(hdr);
    watchList.forEach(item=>{
      const d = item.value;
      const tr = document.createElement('tr');
      tr.style.cssText=`border-top:1px solid ${colors.grid}11;`;
      [
        d.name,
        formatStrike(d.strike),
        (d.iv||0).toFixed(1)+'%',
        d.delta!=null?d.delta.toFixed(3):'—',
        formatLarge(d.oi||0),
        '×'
      ].forEach((v,vi)=>{
        const td=document.createElement('td');
        td.style.cssText=`padding:3px 6px;white-space:nowrap;${vi===5?'cursor:pointer;opacity:.4;':''}`;
        td.textContent=v;
        if(vi===5) td.onclick=async()=>{ await ctx.store.delete(item.key); await loadWatchList(); renderWatchList(); };
        tr.appendChild(td);
      });
      table.appendChild(tr);
    });
    watchTable.appendChild(table);
  };

  /* ═══════════════ INTERACTIONS ═══════════════ */

  // hit-test helper
  const hitTest = (boxes, ex, ey) => {
    for(const b of boxes){
      const dx=ex-b.x, dy=ey-b.y;
      if(dx*dx+dy*dy<=b.r*b.r) return b;
    }
    return null;
  };

  const showTip = (e, content) => {
    tooltip.innerHTML=content;
    tooltip.style.display='block';
    const vw=window.innerWidth, vh=window.innerHeight;
    let lx=e.clientX+14, ly=e.clientY-10;
    if(lx+230>vw) lx=e.clientX-234;
    if(ly+120>vh) ly=e.clientY-120;
    tooltip.style.left=lx+'px'; tooltip.style.top=ly+'px';
  };
  const hideTip = () => { tooltip.style.display='none'; };

  const smileTipHtml = (d) =>
    `<b style="font-size:12px">${d.name}</b><br>
    Strike: <b>${formatStrike(d.strike)}</b><br>
    Mark IV: <b>${(d.iv||0).toFixed(2)}%</b><br>
    Delta: <b>${d.delta!=null?d.delta.toFixed(4):'—'}</b><br>
    Open Interest: <b>${formatLarge(d.oi||0)}</b>`;

  smileCanvas.addEventListener('mousemove', e => {
    const rect=smileCanvas.getBoundingClientRect();
    const ex=e.clientX-rect.left, ey=e.clientY-rect.top;
    const hit=hitTest(smileHitBoxes,ex,ey);
    if(hit){ showTip(e,smileTipHtml(hit.data)); smileCanvas.style.cursor='pointer'; }
    else   { hideTip(); smileCanvas.style.cursor='crosshair'; }
  });
  smileCanvas.addEventListener('mouseleave',hideTip);

  smileCanvas.addEventListener('click', async e => {
    const rect=smileCanvas.getBoundingClientRect();
    const ex=e.clientX-rect.left, ey=e.clientY-rect.top;
    const hit=hitTest(smileHitBoxes,ex,ey);
    if(!hit) return;
    const d=hit.data;
    const key='watch:'+d.name;
    const existing = watchList.find(w=>w.key===key);
    if(existing){ await ctx.store.delete(key); }
    else { await ctx.store.put(key,{ name:d.name, strike:d.strike, iv:d.iv, delta:d.delta, oi:d.oi, addedAt:Date.now() }); }
    await loadWatchList();
    renderWatchList();
  });

  termCanvas.addEventListener('mousemove', e=>{
    const rect=termCanvas.getBoundingClientRect();
    const ex=e.clientX-rect.left, ey=e.clientY-rect.top;
    const hit=hitTest(termHitBoxes,ex,ey);
    if(hit){
      showTip(e,`<b>${hit.exp}</b><br>ATM IV: <b>${hit.iv.toFixed(2)}%</b><br>DTE: <b>${hit.dte.toFixed(1)}d</b>`);
      termCanvas.style.cursor='pointer';
    } else { hideTip(); termCanvas.style.cursor='default'; }
  });
  termCanvas.addEventListener('mouseleave',hideTip);
  termCanvas.addEventListener('click',e=>{
    const rect=termCanvas.getBoundingClientRect();
    const hit=hitTest(termHitBoxes,e.clientX-rect.left,e.clientY-rect.top);
    if(!hit) return;
    selectedExpiry=hit.exp; ctx.setState({currency,expiry:selectedExpiry});
    computeDerived();
  });

  /* ═══════════════ RESIZE ═══════════════ */
  const ro = new ResizeObserver(()=>{ drawSmile(); drawTerm(); });
  ro.observe(smileCanvasWrap); ro.observe(termCanvasWrap);
  ctx.onCleanup(()=>ro.disconnect());

  /* ═══════════════ BUILD ═══════════════ */
  const rebuild = async () => {
    showLoading(smileCanvas); showLoading(termCanvas);
    // update currency toggle buttons
    currencyToggle.querySelectorAll('button').forEach(b=>{
      const active=b.dataset.c===currency;
      b.style.background=active?colors.accent:colors.background;
      b.style.color=active?'#fff':colors.text;
    });
    try { await fetchData(); }
    catch(err){
      smileCanvas.getContext('2d').clearRect(0,0,smileCanvas.width,smileCanvas.height);
      drawEmpty(smileCanvas.getContext('2d'),smileCanvas.offsetWidth,smileCanvas.offsetHeight,'Error: '+err.message);
    }
  };

  await rebuild();

  // auto-refresh every 30s
  const timer = setInterval(rebuild, 30000);
  ctx.onCleanup(()=>clearInterval(timer));
}
