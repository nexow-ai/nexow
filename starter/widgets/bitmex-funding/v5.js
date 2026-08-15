export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Persist state ──────────────────────────────────────────────────────────
  let sortKey   = ctx.state.sortKey   ?? 'fundingRate';
  let sortDir   = ctx.state.sortDir   ?? -1; // -1 desc, +1 asc
  let filterQ   = ctx.state.filterQ   ?? '';
  let selected  = ctx.state.selected  ?? null;

  // ── DOM scaffold ──────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `display:flex;flex-direction:column;height:100%;overflow:hidden;font-family:system-ui,sans-serif;font-size:13px;background:${colors.background};color:${colors.text};box-sizing:border-box`;

  ctx.mount.innerHTML = `
  <style>
    .fr-top{display:flex;align-items:center;gap:8px;padding:8px 10px 6px;flex-shrink:0;flex-wrap:wrap}
    .fr-countdown{font-size:17px;font-weight:700;letter-spacing:.5px;color:${colors.accent};margin-right:4px}
    .fr-countdown-label{font-size:11px;color:${colors.text}88;white-space:nowrap}
    .fr-sort-pills{display:flex;gap:4px;margin-left:auto}
    .fr-pill{padding:3px 9px;border-radius:12px;border:1px solid ${colors.grid};background:transparent;color:${colors.text};cursor:pointer;font-size:11px;transition:all .15s;white-space:nowrap}
    .fr-pill.active{background:${colors.accent};color:#fff;border-color:${colors.accent}}
    .fr-filter{padding:3px 8px;border-radius:8px;border:1px solid ${colors.grid};background:transparent;color:${colors.text};font-size:12px;width:110px;outline:none}
    .fr-filter::placeholder{color:${colors.text}55}
    .fr-meta{font-size:11px;color:${colors.text}66;margin-left:auto;white-space:nowrap}
    .fr-refresh{background:none;border:none;cursor:pointer;color:${colors.text}88;font-size:14px;padding:2px 4px;border-radius:4px}
    .fr-refresh:hover{color:${colors.text}}
    .fr-board{flex:1;overflow-y:auto;overflow-x:hidden;min-height:0}
    .fr-board::-webkit-scrollbar{width:4px}
    .fr-board::-webkit-scrollbar-thumb{background:${colors.grid};border-radius:2px}
    .fr-table{width:100%;border-collapse:collapse}
    .fr-table th{position:sticky;top:0;background:${colors.background};padding:5px 8px;text-align:right;font-size:11px;font-weight:600;color:${colors.text}88;cursor:pointer;white-space:nowrap;z-index:2;border-bottom:1px solid ${colors.grid}22}
    .fr-table th.sym{text-align:left}
    .fr-table th:hover{color:${colors.text}}
    .fr-table th .sort-arr{opacity:.4;margin-left:2px}
    .fr-table th.sorted .sort-arr{opacity:1;color:${colors.accent}}
    .fr-table td{padding:5px 8px;text-align:right;border-bottom:1px solid ${colors.grid}18;transition:background .2s;white-space:nowrap}
    .fr-table td.sym{text-align:left;font-weight:600;letter-spacing:.3px}
    .fr-row{cursor:pointer;transition:filter .1s}
    .fr-row:hover{filter:brightness(1.12)}
    .fr-row.selected td{outline:2px solid ${colors.accent}55;outline-offset:-1px}
    .fr-badge{display:inline-block;font-size:9px;padding:1px 4px;border-radius:3px;font-weight:700;margin-left:4px;vertical-align:middle}
    .fr-dir{display:inline-block;font-size:9px;padding:1px 5px;border-radius:3px;font-weight:700;margin-left:3px;vertical-align:middle}
    /* detail strip */
    .fr-detail{flex-shrink:0;border-top:1px solid ${colors.grid}44;overflow:hidden;transition:max-height .25s ease}
    .fr-detail.open{max-height:340px}
    .fr-detail.closed{max-height:0}
    .fr-detail-inner{padding:8px 10px;display:flex;flex-direction:column;gap:4px}
    .fr-detail-title{font-size:12px;font-weight:700;color:${colors.accent};display:flex;align-items:center;gap:8px}
    .fr-detail-charts{display:flex;gap:6px;height:240px}
    .fr-detail-charts canvas{flex:1;min-width:0}
    /* responsive — hide cols when narrow */
    @media(max-width:480px){
      .fr-col-ann{display:none}
      .fr-col-vol{display:none}
      .fr-col-chg{display:none}
    }
    @media(max-width:360px){
      .fr-col-mark{display:none}
    }
  </style>
  <div class="fr-top">
    <div>
      <span class="fr-countdown" id="fr-cd">--:--:--</span>
      <span class="fr-countdown-label">to next funding</span>
    </div>
    <input class="fr-filter" id="fr-filter" placeholder="Filter symbol…" value="${filterQ}">
    <div class="fr-sort-pills">
      <button class="fr-pill" data-sort="fundingRate">Rate</button>
      <button class="fr-pill" data-sort="annRate">Ann.Rate</button>
      <button class="fr-pill" data-sort="volume24h">Vol</button>
    </div>
    <span class="fr-meta" id="fr-meta">loading…</span>
    <button class="fr-refresh" id="fr-btn" title="Refresh">↻</button>
  </div>
  <div class="fr-board" id="fr-board">
    <table class="fr-table" id="fr-table">
      <thead id="fr-thead"></thead>
      <tbody id="fr-tbody"></tbody>
    </table>
  </div>
  <div class="fr-detail closed" id="fr-detail">
    <div class="fr-detail-inner" id="fr-detail-inner"></div>
  </div>`;

  const cdEl    = ctx.mount.querySelector('#fr-cd');
  const metaEl  = ctx.mount.querySelector('#fr-meta');
  const filterEl= ctx.mount.querySelector('#fr-filter');
  const boardEl = ctx.mount.querySelector('#fr-board');
  const tbodyEl = ctx.mount.querySelector('#fr-tbody');
  const detailEl= ctx.mount.querySelector('#fr-detail');
  const detailIn= ctx.mount.querySelector('#fr-detail-inner');
  const refreshBtn = ctx.mount.querySelector('#fr-btn');

  // ── Countdown timer ────────────────────────────────────────────────────────
  let nextFundingTs = null;
  let cdInterval = setInterval(() => {
    if (!nextFundingTs) return;
    const diff = nextFundingTs - Date.now();
    if (diff <= 0) { cdEl.textContent = '00:00:00'; return; }
    const h = Math.floor(diff/3600000);
    const m = Math.floor((diff%3600000)/60000);
    const s = Math.floor((diff%60000)/1000);
    cdEl.textContent = `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
  }, 1000);
  ctx.onCleanup(() => clearInterval(cdInterval));

  // ── Updated-ago ticker ─────────────────────────────────────────────────────
  let lastFetch = null;
  let agoInterval = setInterval(() => {
    if (!lastFetch) return;
    const s = Math.floor((Date.now()-lastFetch)/1000);
    metaEl.textContent = s < 5 ? 'just now' : `updated ${s}s ago`;
  }, 5000);
  ctx.onCleanup(() => clearInterval(agoInterval));

  // ── Data store ─────────────────────────────────────────────────────────────
  let instruments = [];
  let detailChart = null;

  // ── Column header ──────────────────────────────────────────────────────────
  function buildHeader() {
    const thead = ctx.mount.querySelector('#fr-thead');
    const cols = [
      { key:'symbol',      label:'Symbol',   cls:'sym',           sortable:true  },
      { key:'fundingRate', label:'8h Rate',  cls:'',              sortable:true  },
      { key:'dir',         label:'Pays',     cls:'',              sortable:false },
      { key:'annRate',     label:'Ann.Rate', cls:'fr-col-ann',    sortable:true  },
      { key:'markPrice',   label:'Mark',     cls:'fr-col-mark',   sortable:false },
      { key:'lastChangePcnt', label:'24h Δ', cls:'fr-col-chg',   sortable:false },
      { key:'volume24h',   label:'Vol 24h',  cls:'fr-col-vol',    sortable:true  },
    ];
    thead.innerHTML = `<tr>${cols.map(c=>`
      <th class="${c.cls}${c.key===sortKey?' sorted':''}" data-sort="${c.sortable?c.key:''}">
        ${c.label}${c.sortable?`<span class="sort-arr">${c.key===sortKey?(sortDir===-1?'▼':'▲'):'⇅'}</span>`:''}
      </th>`).join('')}</tr>`;
    thead.querySelectorAll('th[data-sort]').forEach(th=>{
      const k = th.dataset.sort; if(!k) return;
      th.addEventListener('click',()=>{ toggleSort(k); });
    });
  }

  function toggleSort(k) {
    if(sortKey===k) sortDir = -sortDir;
    else { sortKey=k; sortDir=-1; }
    ctx.setState({ sortKey, sortDir });
    buildHeader();
    renderBoard();
  }

  // ── Sort pills ─────────────────────────────────────────────────────────────
  ctx.mount.querySelectorAll('.fr-pill').forEach(btn=>{
    btn.classList.toggle('active', btn.dataset.sort===sortKey);
    btn.addEventListener('click',()=>{
      const k = btn.dataset.sort;
      if(sortKey===k) sortDir=-sortDir; else { sortKey=k; sortDir=-1; }
      ctx.setState({ sortKey, sortDir });
      ctx.mount.querySelectorAll('.fr-pill').forEach(b=>b.classList.toggle('active',b.dataset.sort===sortKey));
      buildHeader();
      renderBoard();
    });
  });

  // ── Filter ─────────────────────────────────────────────────────────────────
  filterEl.addEventListener('input', ()=>{
    filterQ = filterEl.value.trim().toUpperCase();
    ctx.setState({ filterQ });
    renderBoard();
  });

  // ── Row colour helpers ─────────────────────────────────────────────────────
  function rowBg(rate) {
    if(rate === null || rate === undefined) return 'transparent';
    const intensity = Math.min(Math.abs(rate)/0.003, 1); // saturate at 0.3%
    const alpha = 0.08 + intensity*0.22;
    if(rate > 0) return dark
      ? `rgba(220,80,60,${alpha})`
      : `rgba(180,40,30,${alpha})`;
    else return dark
      ? `rgba(40,180,130,${alpha})`
      : `rgba(20,140,100,${alpha})`;
  }

  function dirBadge(rate) {
    if(rate === null || rate === undefined || rate === 0) return '';
    const bg   = rate > 0 ? '#c0392b' : '#16a085';
    const text = rate > 0 ? 'L→S' : 'S→L';
    return `<span class="fr-dir" style="background:${bg};color:#fff">${text}</span>`;
  }

  function typeBadge(inst) {
    if(inst.isInverse) return `<span class="fr-badge" style="background:#7f5af044;color:#7f5af0">INV</span>`;
    if(inst.isQuanto)  return `<span class="fr-badge" style="background:#f59e0b44;color:#d97706">QTO</span>`;
    return `<span class="fr-badge" style="background:#3b82f644;color:#3b82f6">LIN</span>`;
  }

  function fmtRate(r) {
    if(r===null||r===undefined) return '—';
    const pct = (r*100).toFixed(4);
    const col = r>0 ? '#e05050' : r<0 ? '#38b2a0' : colors.text;
    return `<span style="color:${col};font-weight:600">${r>0?'+':''}${pct}%</span>`;
  }
  function fmtAnn(r) {
    if(r===null||r===undefined) return '—';
    const ann = r*3*365*100;
    const col = ann>0 ? '#e05050' : ann<0 ? '#38b2a0' : colors.text;
    return `<span style="color:${col}">${ann>0?'+':''}${ann.toFixed(1)}%</span>`;
  }
  function fmtChg(c) {
    if(c===null||c===undefined) return '—';
    const col = c>0?'#38b2a0':c<0?'#e05050':colors.text;
    return `<span style="color:${col}">${c>0?'+':''}${(c*100).toFixed(2)}%</span>`;
  }
  function fmtVol(v) {
    if(!v) return '—';
    if(v>=1e9) return (v/1e9).toFixed(2)+'B';
    if(v>=1e6) return (v/1e6).toFixed(2)+'M';
    if(v>=1e3) return (v/1e3).toFixed(1)+'K';
    return String(v);
  }
  function fmtPrice(p) {
    if(p===null||p===undefined) return '—';
    if(p>=10000) return p.toLocaleString(undefined,{maximumFractionDigits:1});
    if(p>=100)   return p.toLocaleString(undefined,{maximumFractionDigits:2});
    return p.toPrecision(5);
  }

  // ── Board render ───────────────────────────────────────────────────────────
  function renderBoard() {
    const q = filterQ.toUpperCase();
    let rows = instruments.filter(i=> !q || i.symbol.includes(q));
    rows.sort((a,b)=>{
      let av = a[sortKey]??-Infinity, bv = b[sortKey]??-Infinity;
      if(sortKey==='annRate'){ av=a.fundingRate*3*365; bv=b.fundingRate*3*365; }
      return (av-bv)*sortDir;
    });

    // sync pills
    ctx.mount.querySelectorAll('.fr-pill').forEach(b=>b.classList.toggle('active',b.dataset.sort===sortKey));

    tbodyEl.innerHTML = rows.map(inst=>{
      const isSel = inst.symbol===selected;
      return `<tr class="fr-row${isSel?' selected':''}" data-sym="${inst.symbol}" style="background:${rowBg(inst.fundingRate)}">
        <td class="sym">${inst.symbol}${typeBadge(inst)}</td>
        <td>${fmtRate(inst.fundingRate)}${dirBadge(inst.fundingRate)}</td>
        <td>${dirBadge(inst.fundingRate)?'':''}</td>
        <td class="fr-col-ann">${fmtAnn(inst.fundingRate)}</td>
        <td class="fr-col-mark">${fmtPrice(inst.markPrice)}</td>
        <td class="fr-col-chg">${fmtChg(inst.lastChangePcnt)}</td>
        <td class="fr-col-vol">${fmtVol(inst.volume24h)}</td>
      </tr>`;
    }).join('');

    // Note: we removed the separate "Pays" column since dirBadge is inline with the rate
    // Rebuild without the empty 3rd column
    tbodyEl.innerHTML = rows.map(inst=>{
      const isSel = inst.symbol===selected;
      return `<tr class="fr-row${isSel?' selected':''}" data-sym="${inst.symbol}" style="background:${rowBg(inst.fundingRate)}">
        <td class="sym">${inst.symbol}${typeBadge(inst)}</td>
        <td>${fmtRate(inst.fundingRate)} ${dirBadge(inst.fundingRate)}</td>
        <td class="fr-col-ann">${fmtAnn(inst.fundingRate)}</td>
        <td class="fr-col-mark">${fmtPrice(inst.markPrice)}</td>
        <td class="fr-col-chg">${fmtChg(inst.lastChangePcnt)}</td>
        <td class="fr-col-vol">${fmtVol(inst.volume24h)}</td>
      </tr>`;
    }).join('');

    tbodyEl.querySelectorAll('.fr-row').forEach(tr=>{
      tr.addEventListener('click',()=> pickSymbol(tr.dataset.sym));
    });
  }

  // rebuild header to match 6 cols (no separate Pays col)
  function buildHeader6() {
    const thead = ctx.mount.querySelector('#fr-thead');
    const cols = [
      { key:'symbol',         label:'Symbol',   cls:'sym',          sortable:true  },
      { key:'fundingRate',    label:'8h Rate',  cls:'',             sortable:true  },
      { key:'annRate',        label:'Ann.Rate', cls:'fr-col-ann',   sortable:true  },
      { key:'markPrice',      label:'Mark',     cls:'fr-col-mark',  sortable:false },
      { key:'lastChangePcnt', label:'24h Δ',    cls:'fr-col-chg',   sortable:false },
      { key:'volume24h',      label:'Vol 24h',  cls:'fr-col-vol',   sortable:true  },
    ];
    thead.innerHTML = `<tr>${cols.map(c=>`
      <th class="${c.cls}${c.key===sortKey?' sorted':''}" data-sort="${c.sortable?c.key:''}">
        ${c.label}${c.sortable?`<span class="sort-arr">${c.key===sortKey?(sortDir===-1?'▼':'▲'):'⇅'}</span>`:''}
      </th>`).join('')}</tr>`;
    thead.querySelectorAll('th[data-sort]').forEach(th=>{
      const k=th.dataset.sort; if(!k) return;
      th.addEventListener('click',()=>{ toggleSort(k); });
    });
  }

  // ── Pick symbol → detail strip ─────────────────────────────────────────────
  async function pickSymbol(sym) {
    if(selected === sym) {
      // toggle off
      selected = null;
      ctx.setState({ selected });
      detailEl.className = 'fr-detail closed';
      detailIn.innerHTML = '';
      if(detailChart) { detailChart.dispose(); detailChart = null; }
      renderBoard();
      return;
    }
    selected = sym;
    ctx.setState({ selected });
    ctx.emit('symbol', sym);
    renderBoard();

    detailEl.className = 'fr-detail open';
    detailIn.innerHTML = `<div class="fr-detail-title"><span>${sym}</span><span style="font-size:11px;color:${colors.text}88">Loading history…</span></div>`;
    if(detailChart) { detailChart.dispose(); detailChart = null; }

    // fetch funding history and price candles in parallel
    let fundingData, priceData;
    try {
      const [fResp, pResp] = await Promise.all([
        ctx.data.http({ url:`https://www.bitmex.com/api/v1/funding?symbol=${encodeURIComponent(sym)}&reverse=true&count=200`, cacheSeconds:300 }),
        ctx.data.http({ url:`https://www.bitmex.com/api/v1/trade/bucketed?binSize=1h&symbol=${encodeURIComponent(sym)}&count=200&reverse=true`, cacheSeconds:60 })
      ]);
      if(fResp.status!==200) throw new Error(`Funding HTTP ${fResp.status}`);
      if(pResp.status!==200) throw new Error(`Price HTTP ${pResp.status}`);
      fundingData = (fResp.data||[]).slice().reverse();
      priceData   = (pResp.data||[]).slice().reverse();
    } catch(e) {
      detailIn.innerHTML = `<div style="color:#e05050;padding:8px">Failed to load history: ${e.message}</div>`;
      return;
    }

    if(!fundingData.length) {
      detailIn.innerHTML = `<div style="padding:8px;color:${colors.text}88">No funding history for ${sym}</div>`;
      return;
    }

    const mean = fundingData.reduce((s,d)=>s+(d.fundingRate||0),0)/fundingData.length;

    // build detail
    detailIn.innerHTML = `
      <div class="fr-detail-title">
        <span>${sym}</span>
        <span style="font-size:11px;color:${colors.text}88">Last ${fundingData.length} funding stamps · mean ${(mean*100).toFixed(4)}%</span>
      </div>
      <div id="fr-echarts" style="flex:1;min-height:240px;width:100%"></div>`;

    const { default: echarts } = await import('https://esm.sh/echarts@5');
    const chartEl = detailIn.querySelector('#fr-echarts');
    if(detailChart) detailChart.dispose();
    detailChart = echarts.init(chartEl, null, { renderer:'canvas' });

    const fTimes = fundingData.map(d=>d.timestamp);
    const fRates = fundingData.map(d=>(d.fundingRate||0)*100);

    const pTimes = priceData.map(d=>d.timestamp);
    const pClose = priceData.map(d=>d.close);

    const posCol = dark ? '#e05050' : '#c0392b';
    const negCol = dark ? '#38b2a0' : '#16a085';

    detailChart.setOption({
      backgroundColor:'transparent',
      grid: [
        { top:'4%', left:55, right:14, height:'42%' },
        { top:'58%', left:55, right:14, bottom:30 }
      ],
      tooltip: { trigger:'axis', axisPointer:{ type:'cross' },
        backgroundColor: colors.background, borderColor: colors.grid,
        textStyle:{ color: colors.text, fontSize:11 } },
      axisPointer:{ link:[{ xAxisIndex:'all' }] },
      xAxis:[
        { type:'category', data:pTimes, gridIndex:0, axisLabel:{show:false}, axisLine:{lineStyle:{color:colors.grid}} },
        { type:'category', data:fTimes, gridIndex:1, axisLabel:{color:colors.text+'88',fontSize:9,rotate:30,formatter:v=>v.slice(5,16)}, axisLine:{lineStyle:{color:colors.grid}} }
      ],
      yAxis:[
        { gridIndex:0, name:'Price', nameTextStyle:{color:colors.text+'88',fontSize:10}, axisLabel:{color:colors.text+'88',fontSize:10}, splitLine:{lineStyle:{color:colors.grid+'44'}}, axisLine:{lineStyle:{color:colors.grid}} },
        { gridIndex:1, name:'Rate %', nameTextStyle:{color:colors.text+'88',fontSize:10}, axisLabel:{color:colors.text+'88',fontSize:10,formatter:v=>v.toFixed(3)+'%'}, splitLine:{lineStyle:{color:colors.grid+'44'}}, axisLine:{lineStyle:{color:colors.grid}} }
      ],
      series:[
        {
          name:'Price', type:'line', xAxisIndex:0, yAxisIndex:0,
          data:pClose,
          smooth:true, symbol:'none',
          lineStyle:{ color:colors.accent, width:1.5 },
          areaStyle:{ color:{ type:'linear', x:0,y:0,x2:0,y2:1,
            colorStops:[{offset:0,color:colors.accent+'55'},{offset:1,color:colors.accent+'05'}] } }
        },
        {
          name:'Funding', type:'bar', xAxisIndex:1, yAxisIndex:1,
          data: fRates.map(v=>({
            value:v,
            itemStyle:{ color: v>=0 ? posCol : negCol, opacity:0.85 }
          })),
          barCategoryGap:'10%'
        },
        {
          name:'Mean', type:'line', xAxisIndex:1, yAxisIndex:1,
          data: fRates.map(()=>mean*100),
          lineStyle:{ color:'#f59e0b', type:'dashed', width:1.5 },
          symbol:'none'
        }
      ]
    });

    ctx.onCleanup(()=>{ if(detailChart){ detailChart.dispose(); detailChart=null; } });
  }

  // ── Fetch instruments ─────────────────────────────────────────────────────
  async function fetchData() {
    metaEl.textContent = 'loading…';
    try {
      const resp = await ctx.data.http({
        url:`https://www.bitmex.com/api/v1/instrument?filter=%7B%22state%22%3A%22Open%22%2C%22typ%22%3A%22FFWCSX%22%7D&count=100`,
        cacheSeconds:25
      });
      if(resp.status!==200) {
        metaEl.textContent = `Error ${resp.status}`;
        if(!instruments.length) {
          tbodyEl.innerHTML=`<tr><td colspan="6" style="text-align:center;padding:24px;color:#e05050">BitMEX returned HTTP ${resp.status}. Try refreshing.</td></tr>`;
        }
        return;
      }
      const data = resp.data||[];
      if(!data.length) {
        tbodyEl.innerHTML=`<tr><td colspan="6" style="text-align:center;padding:24px;color:${colors.text}88">No active perpetuals returned by BitMEX.</td></tr>`;
        return;
      }
      instruments = data;
      // pick the earliest nextFundingTimestamp
      const fts = data.map(d=>d.fundingTimestamp).filter(Boolean).map(t=>new Date(t).getTime());
      if(fts.length) nextFundingTs = Math.min(...fts);
      lastFetch = Date.now();
      metaEl.textContent = 'just now';
      renderBoard();
    } catch(e) {
      metaEl.textContent = 'fetch error';
      if(!instruments.length) {
        tbodyEl.innerHTML=`<tr><td colspan="6" style="text-align:center;padding:24px;color:#e05050">Failed to reach BitMEX: ${e.message}<br>Check your network and try refreshing.</td></tr>`;
      }
    }
  }

  // ── Auto-refresh every 30s ─────────────────────────────────────────────────
  refreshBtn.addEventListener('click', fetchData);
  const pollInterval = setInterval(fetchData, 30000);
  ctx.onCleanup(()=> clearInterval(pollInterval));

  // ── Init ───────────────────────────────────────────────────────────────────
  // Show loading state immediately
  tbodyEl.innerHTML=`<tr><td colspan="6" style="text-align:center;padding:32px;color:${colors.text}88">Loading BitMEX perpetuals…</td></tr>`;
  buildHeader6();
  await fetchData();

  // If a symbol was previously selected, restore its detail
  if(selected && instruments.find(i=>i.symbol===selected)) {
    await pickSymbol(selected);
  }

  ctx.onResume(fetchData);
}
