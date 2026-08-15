export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── persisted state ──────────────────────────────────────────────────
  const saved = ctx.state;
  let currentPair = saved.pair || 'XBTUSD';
  let bandWidth   = saved.band != null ? saved.band : 100;

  // ── known pairs (Kraken REST format) ─────────────────────────────────
  const PAIRS = ['XBTUSD','ETHUSD','SOLUSD','XRPUSD','LTCUSD','ADAUSD','DOTUSD','MATICUSD','AVAXUSD','LINKUSD'];

  // ── layout ────────────────────────────────────────────────────────────
  ctx.mount.innerHTML = '';
  Object.assign(ctx.mount.style, { display:'flex', flexDirection:'column',
    background: colors.background, color: colors.text, fontFamily:'monospace',
    fontSize:'12px', overflow:'hidden', height:'100%', boxSizing:'border-box', padding:'6px', gap:'4px' });

  // toolbar
  const toolbar = el('div', { display:'flex', gap:'8px', alignItems:'center', flexWrap:'wrap', flexShrink:'0' });

  const pairSel = document.createElement('select');
  Object.assign(pairSel.style, { background: dark?'#1e2530':'#f0f2f5', color: colors.text,
    border:`1px solid ${colors.grid}`, borderRadius:'4px', padding:'3px 6px', fontSize:'12px', fontFamily:'monospace' });
  PAIRS.forEach(p => { const o = document.createElement('option'); o.value = p; o.textContent = p.replace('USD','/USD'); if (p===currentPair) o.selected=true; pairSel.appendChild(o); });

  const bandLabel = elText('span', 'Band ±$');
  const bandInput = document.createElement('input');
  Object.assign(bandInput, { type:'number', min:'10', max:'50000', step:'10', value: bandWidth });
  Object.assign(bandInput.style, { width:'70px', background: dark?'#1e2530':'#f0f2f5', color: colors.text,
    border:`1px solid ${colors.grid}`, borderRadius:'4px', padding:'3px 5px', fontSize:'12px', fontFamily:'monospace' });

  const statusDot = el('div', { width:'7px', height:'7px', borderRadius:'50%', background:'#888', marginLeft:'auto', flexShrink:'0' });
  toolbar.append(pairSel, bandLabel, bandInput, statusDot);
  ctx.mount.appendChild(toolbar);

  // spread bar
  const spreadBar = el('div', { display:'flex', gap:'16px', alignItems:'center',
    padding:'3px 6px', background: dark?'#111822':'#e8edf4', borderRadius:'4px', flexShrink:'0' });
  const midEl   = elText('span','mid: —');
  const spreadEl= elText('span','spread: —');
  const bpsEl   = elText('span','— bps');
  spreadBar.append(midEl, spreadEl, bpsEl);
  ctx.mount.appendChild(spreadBar);

  // main row
  const mainRow = el('div', { display:'flex', gap:'4px', flex:'1', minHeight:'0' });
  ctx.mount.appendChild(mainRow);

  // left col (depth chart + imbalance)
  const leftCol = el('div', { display:'flex', flexDirection:'column', flex:'1.1', minWidth:'0', gap:'4px' });

  const canvas = document.createElement('canvas');
  Object.assign(canvas.style, { width:'100%', flex:'1', minHeight:'0', borderRadius:'4px',
    border:`1px solid ${colors.grid}`, display:'block' });
  leftCol.appendChild(canvas);

  // imbalance meter
  const imbWrap = el('div', { flexShrink:'0', borderRadius:'4px', border:`1px solid ${colors.grid}`, overflow:'hidden' });
  const imbHeader = el('div', { display:'flex', justifyContent:'space-between', padding:'2px 6px',
    background: dark?'#111822':'#e8edf4' });
  const imbBidLbl  = elText('span','');
  const imbTagLbl  = elText('span','');
  const imbAskLbl  = elText('span','');
  Object.assign(imbTagLbl.style, { fontWeight:'bold' });
  imbHeader.append(imbBidLbl, imbTagLbl, imbAskLbl);

  const imbTrack = el('div', { height:'10px', display:'flex', background: dark?'#1e2530':'#dce2ea' });
  const imbBidBar = el('div', { height:'100%', background:'#22c55e', transition:'width .3s' });
  const imbAskBar = el('div', { height:'100%', background:'#ef4444', transition:'width .3s' });
  imbTrack.append(imbBidBar, imbAskBar);
  imbWrap.append(imbHeader, imbTrack);
  leftCol.appendChild(imbWrap);
  mainRow.appendChild(leftCol);

  // centre col: ladder
  const ladderWrap = el('div', { width:'220px', flexShrink:'0', display:'flex', flexDirection:'column',
    border:`1px solid ${colors.grid}`, borderRadius:'4px', overflow:'hidden' });
  const ladderHead = el('div', { display:'grid', gridTemplateColumns:'1fr 1fr 1fr',
    background: dark?'#111822':'#e8edf4', padding:'3px 4px', gap:'4px' });
  ['Price','Size','Cumul'].forEach(h => { const d=elText('div',h); d.style.textAlign='right'; ladderHead.appendChild(d); });
  ladderWrap.appendChild(ladderHead);
  const ladderBody = el('div', { flex:'1', overflowY:'auto' });
  ladderWrap.appendChild(ladderBody);
  mainRow.appendChild(ladderWrap);

  // right col: trades tape
  const tapeWrap = el('div', { width:'170px', flexShrink:'0', display:'flex', flexDirection:'column',
    border:`1px solid ${colors.grid}`, borderRadius:'4px', overflow:'hidden' });
  const tapeHead = el('div', { display:'grid', gridTemplateColumns:'1fr 1fr auto',
    background: dark?'#111822':'#e8edf4', padding:'3px 4px', gap:'4px' });
  ['Price','Size','T'].forEach(h => { const d=elText('div',h); d.style.textAlign='right'; tapeHead.appendChild(d); });
  tapeWrap.appendChild(tapeHead);
  const tapeBody = el('div', { flex:'1', overflowY:'auto' });
  tapeWrap.appendChild(tapeBody);
  mainRow.appendChild(tapeWrap);

  // ── state ─────────────────────────────────────────────────────────────
  let bids=[], asks=[], trades=[], lastTradeId=null;
  let animId=0, pollTimer=null;

  // ── canvas sizing ─────────────────────────────────────────────────────
  const dpr = window.devicePixelRatio||1;
  function resizeCanvas() {
    const r = canvas.getBoundingClientRect();
    canvas.width  = r.width  * dpr;
    canvas.height = r.height * dpr;
  }
  const ro = new ResizeObserver(resizeCanvas);
  ro.observe(canvas);
  resizeCanvas();

  // ── fetch helpers ─────────────────────────────────────────────────────
  async function fetchBook() {
    const r = await ctx.data.http({ url:`https://api.kraken.com/0/public/Depth?pair=${currentPair}&count=50`, cacheSeconds:0 });
    if (r.status!==200 || r.data.error?.length) throw new Error(r.data?.error?.[0]||'book fetch failed');
    const key = Object.keys(r.data.result).find(k=>k!=='last');
    const raw = r.data.result[key];
    bids = raw.bids.map(([p,s])=>[parseFloat(p),parseFloat(s)]);
    asks = raw.asks.map(([p,s])=>[parseFloat(p),parseFloat(s)]);
  }

  async function fetchTrades() {
    let url = `https://api.kraken.com/0/public/Trades?pair=${currentPair}&count=50`;
    if (lastTradeId) url += `&since=${lastTradeId}`;
    const r = await ctx.data.http({ url, cacheSeconds:0 });
    if (r.status!==200 || r.data.error?.length) return;
    const key = Object.keys(r.data.result).find(k=>k!=='last');
    const raw = r.data.result[key];
    lastTradeId = r.data.result.last;
    const newTrades = raw.map(t=>({ price:parseFloat(t[0]), size:parseFloat(t[1]),
      time: t[2], side: t[3]==='b'?'buy':'sell' }));
    if (newTrades.length) {
      trades = [...newTrades.reverse(), ...trades].slice(0,200);
    }
  }

  // ── draw depth chart ──────────────────────────────────────────────────
  function drawDepth() {
    const W = canvas.width, H = canvas.height;
    const g = canvas.getContext('2d');
    g.clearRect(0,0,W,H);
    if (!bids.length||!asks.length) {
      g.fillStyle=colors.text; g.font=`${14*dpr}px monospace`;
      g.textAlign='center'; g.fillText('Loading…',W/2,H/2); return;
    }

    const mid = (bids[0][0]+asks[0][0])/2;
    const halfSpan = bandWidth * 1.5;
    const lo = mid - halfSpan, hi = mid + halfSpan;

    // build stepped cum curves clipped to [lo,hi]
    function cumCurve(levels, ascending) {
      const pts=[], sorted = ascending ? [...levels].sort((a,b)=>a[0]-b[0])
                                       : [...levels].sort((a,b)=>b[0]-a[0]);
      let cum=0;
      for (const [p,s] of sorted) {
        if ((ascending && p<lo)||((!ascending)&&p>hi)) continue;
        cum+=s;
        pts.push([p,cum]);
      }
      return pts;
    }

    const bidCurve = cumCurve(bids, false); // sorted desc, cumulate
    const askCurve = cumCurve(asks, true);  // sorted asc,  cumulate

    const allCum=[...bidCurve.map(p=>p[1]),...askCurve.map(p=>p[1])];
    const maxCum = allCum.length ? Math.max(...allCum)*1.05 : 1;

    const PAD={t:10*dpr, b:22*dpr, l:10*dpr, r:10*dpr};
    const pw=W-PAD.l-PAD.r, ph=H-PAD.t-PAD.b;

    function xp(price){ return PAD.l + (price-lo)/(hi-lo)*pw; }
    function yp(cum)  { return PAD.t + ph - (cum/maxCum)*ph; }

    // grid lines
    g.strokeStyle=dark?'rgba(255,255,255,0.07)':'rgba(0,0,0,0.07)'; g.lineWidth=dpr;
    for(let i=0;i<=4;i++){
      const y=PAD.t+ph*(1-i/4);
      g.beginPath(); g.moveTo(PAD.l,y); g.lineTo(W-PAD.r,y); g.stroke();
    }

    // fill areas
    function drawArea(curve, colour, isAsk) {
      if (!curve.length) return;
      g.beginPath();
      const sorted = isAsk ? [...curve].sort((a,b)=>a[0]-b[0]) : [...curve].sort((a,b)=>b[0]-a[0]);
      const lastX  = isAsk ? xp(Math.min(sorted[sorted.length-1][0],hi)) : xp(Math.max(sorted[sorted.length-1][0],lo));
      const baseY  = PAD.t+ph;

      // step path
      let prev = null;
      for(const [p,c] of sorted){
        const x=xp(p), y=yp(c);
        if(!prev){ g.moveTo(x, baseY); g.lineTo(x,y); }
        else {
          if(isAsk) { g.lineTo(x,prev[1]); g.lineTo(x,y); }
          else      { g.lineTo(x,prev[1]); g.lineTo(x,y); }
        }
        prev=[x,y];
      }
      g.lineTo(prev[0],baseY); g.closePath();
      g.fillStyle=colour; g.fill();
    }

    drawArea(bidCurve,'rgba(34,197,94,0.25)', false);
    drawArea(askCurve,'rgba(239,68,68,0.25)', true);

    // step strokes
    function drawStep(curve, colour, isAsk){
      if(!curve.length)return;
      const sorted=isAsk?[...curve].sort((a,b)=>a[0]-b[0]):[...curve].sort((a,b)=>b[0]-a[0]);
      g.beginPath(); g.strokeStyle=colour; g.lineWidth=1.5*dpr;
      let prev=null;
      for(const [p,c] of sorted){
        const x=xp(p),y=yp(c);
        if(!prev){g.moveTo(x,y);}
        else{g.lineTo(x,prev[1]);g.lineTo(x,y);}
        prev=[x,y];
      }
      g.stroke();
    }
    drawStep(bidCurve,'#22c55e',false);
    drawStep(askCurve,'#ef4444',true);

    // mid line
    const mx=xp(mid);
    g.setLineDash([4*dpr,3*dpr]); g.strokeStyle=dark?'rgba(255,255,255,0.4)':'rgba(0,0,0,0.35)';
    g.lineWidth=dpr; g.beginPath(); g.moveTo(mx,PAD.t); g.lineTo(mx,PAD.t+ph); g.stroke();
    g.setLineDash([]);

    // price axis labels
    g.fillStyle=dark?'rgba(255,255,255,0.5)':'rgba(0,0,0,0.45)'; g.font=`${9*dpr}px monospace`;
    g.textAlign='center';
    const ticks=5;
    for(let i=0;i<=ticks;i++){
      const p=lo+(hi-lo)*i/ticks;
      g.fillText(p.toFixed(0), xp(p), H-5*dpr);
    }

    // y axis (cum BTC)
    g.textAlign='right';
    for(let i=1;i<=4;i++){
      const c=maxCum*i/4;
      g.fillText(c.toFixed(2), PAD.l+pw-2*dpr, yp(c)-2*dpr);
    }
  }

  // ── update spread bar ─────────────────────────────────────────────────
  function updateSpreadBar() {
    if (!bids.length||!asks.length) return;
    const bid=bids[0][0], ask=asks[0][0];
    const mid=(bid+ask)/2;
    const spread=ask-bid;
    const bps=(spread/mid*10000).toFixed(2);
    midEl.textContent   = `mid $${mid.toFixed(2)}`;
    spreadEl.textContent= `spread $${spread.toFixed(2)}`;
    bpsEl.textContent   = `${bps} bps`;
  }

  // ── update imbalance ──────────────────────────────────────────────────
  function updateImbalance() {
    if (!bids.length||!asks.length) return;
    const mid=(bids[0][0]+asks[0][0])/2;
    const lo=mid-bandWidth, hi=mid+bandWidth;
    const bidSz = bids.filter(([p])=>p>=lo).reduce((s,[,z])=>s+z,0);
    const askSz = asks.filter(([p])=>p<=hi).reduce((s,[,z])=>s+z,0);
    const total = bidSz+askSz||1;
    const bidPct=(bidSz/total*100).toFixed(1);
    const askPct=(askSz/total*100).toFixed(1);
    imbBidBar.style.width = bidPct+'%';
    imbAskBar.style.width = askPct+'%';
    imbBidLbl.textContent = `▲ ${bidSz.toFixed(3)} BTC (${bidPct}%)`;
    imbBidLbl.style.color = '#22c55e';
    imbAskLbl.textContent = `${askSz.toFixed(3)} BTC (${askPct}%) ▼`;
    imbAskLbl.style.color = '#ef4444';
    const ratio=bidSz/askSz;
    if (ratio>1.1)      { imbTagLbl.textContent='BID heavy'; imbTagLbl.style.color='#22c55e'; }
    else if(ratio<0.9)  { imbTagLbl.textContent='ASK heavy'; imbTagLbl.style.color='#ef4444'; }
    else                { imbTagLbl.textContent='balanced';  imbTagLbl.style.color=colors.text; }
  }

  // ── update ladder ─────────────────────────────────────────────────────
  function updateLadder() {
    if (!bids.length||!asks.length) { ladderBody.innerHTML=''; return; }
    const LEVELS=12;
    const topAsks=[...asks].slice(0,LEVELS).reverse(); // near→mid
    const topBids=bids.slice(0,LEVELS);                // near→far
    const maxCumBid=topBids.reduce((s,[,z])=>s+z,0)||1;
    const maxCumAsk=topAsks.reduce((s,[,z])=>s+z,0)||1;

    const rows=[];
    let cum=0;
    for(const [p,s] of topAsks){ cum+=s; rows.push({p,s,cum,side:'ask',max:maxCumAsk}); }
    // mid row
    rows.push({mid:true, price:(bids[0][0]+asks[0][0])/2});
    cum=0;
    for(const [p,s] of topBids){ cum+=s; rows.push({p,s,cum,side:'bid',max:maxCumBid}); }

    ladderBody.innerHTML='';
    for(const row of rows){
      const div=el('div',{ display:'grid', gridTemplateColumns:'1fr 1fr 1fr',
        padding:'1px 4px', gap:'4px', position:'relative' });
      if(row.mid){
        div.style.background=dark?'#2a2f3a':'#d6dce8';
        div.style.justifyItems='center';
        const mLabel=elText('div',`── mid $${row.price.toFixed(1)} ──`);
        mLabel.style.gridColumn='1/-1'; mLabel.style.color=colors.text; mLabel.style.opacity='0.7';
        div.appendChild(mLabel);
      } else {
        const pct=(row.cum/row.max*100).toFixed(0)+'%';
        const bg=el('div',{ position:'absolute', top:'0', bottom:'0', right:'0',
          width:pct, background: row.side==='ask'?'rgba(239,68,68,0.12)':'rgba(34,197,94,0.12)',
          pointerEvents:'none' });
        div.appendChild(bg);
        const pEl=elText('div',row.p.toFixed(1));
        pEl.style.color=row.side==='ask'?'#ef4444':'#22c55e';
        pEl.style.textAlign='right';
        const sEl=elText('div',row.s.toFixed(4)); sEl.style.textAlign='right';
        const cEl=elText('div',row.cum.toFixed(3)); cEl.style.textAlign='right';
        cEl.style.opacity='0.65';
        div.append(pEl,sEl,cEl);
      }
      ladderBody.appendChild(div);
    }
  }

  // ── update tape ───────────────────────────────────────────────────────
  function updateTape() {
    tapeBody.innerHTML='';
    for(const t of trades.slice(0,60)){
      const row=el('div',{ display:'grid', gridTemplateColumns:'1fr 1fr auto', padding:'1px 4px', gap:'4px' });
      const isBuy=t.side==='buy';
      const pEl=elText('div',t.price.toFixed(1)); pEl.style.color=isBuy?'#22c55e':'#ef4444'; pEl.style.textAlign='right';
      const sEl=elText('div',t.size.toFixed(4)); sEl.style.textAlign='right'; sEl.style.opacity='0.8';
      const ts=new Date(t.time*1000);
      const tEl=elText('div',ts.toTimeString().slice(0,8)); tEl.style.opacity='0.5';
      row.append(pEl,sEl,tEl);
      tapeBody.appendChild(row);
    }
  }

  // ── poll ──────────────────────────────────────────────────────────────
  async function poll() {
    try {
      await Promise.all([fetchBook(), fetchTrades()]);
      updateSpreadBar();
      updateImbalance();
      updateLadder();
      updateTape();
      statusDot.style.background='#22c55e';
    } catch(e) {
      statusDot.style.background='#ef4444';
    }
    pollTimer = setTimeout(poll, 1500);
  }

  // ── animation loop (depth chart only) ────────────────────────────────
  let raf=0;
  function loop(){ drawDepth(); raf=requestAnimationFrame(loop); }
  raf=requestAnimationFrame(loop);

  // ── pair selector ─────────────────────────────────────────────────────
  pairSel.addEventListener('change', () => {
    currentPair=pairSel.value;
    bids=[]; asks=[]; trades=[]; lastTradeId=null;
    ctx.setState({ pair:currentPair, band:bandWidth });
    ctx.emit('symbol', currentPair);
  });

  // ── band input ────────────────────────────────────────────────────────
  function applyBand(v) {
    const n=parseFloat(v);
    if(isNaN(n)||n<10) return;
    bandWidth=n;
    ctx.setState({ pair:currentPair, band:bandWidth });
  }
  bandInput.addEventListener('change', e => applyBand(e.target.value));
  bandInput.addEventListener('keydown', e => { if(e.key==='Enter') applyBand(e.target.value); });

  // ── wire: react to symbol from another widget ─────────────────────────
  const offSym = ctx.on('symbol', s => {
    if (!s || s===currentPair) return;
    const norm=s.replace('/','').toUpperCase();
    if(PAIRS.includes(norm)){
      currentPair=norm;
      pairSel.value=norm;
      bids=[]; asks=[]; trades=[]; lastTradeId=null;
      ctx.setState({ pair:currentPair, band:bandWidth });
    }
  });

  // ── start ─────────────────────────────────────────────────────────────
  poll();

  // ── cleanup ───────────────────────────────────────────────────────────
  ctx.onCleanup(() => {
    cancelAnimationFrame(raf);
    clearTimeout(pollTimer);
    ro.disconnect();
    offSym();
  });

  // ── helpers ───────────────────────────────────────────────────────────
  function el(tag, styles={}) {
    const d=document.createElement(tag);
    Object.assign(d.style, styles);
    return d;
  }
  function elText(tag, text) {
    const d=document.createElement(tag);
    d.textContent=text;
    return d;
  }
}
