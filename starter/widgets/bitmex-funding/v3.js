export async function render(ctx) {
  const c = ctx.theme.colors;

  /* ── state ── */
  let sortKey = ctx.state.sortKey || 'fundingRate';
  let sortDir = ctx.state.sortDir || -1; // -1 = desc
  let selectedSymbol = ctx.state.selectedSymbol || null;
  let instruments = [];
  let detailData = { funding: [], candles: [] };
  let detailLoading = false;
  let refreshTimer = null;
  let countdownTimer = null;

  /* ── root layout ── */
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${c.background};color:${c.text};display:flex;flex-direction:column;height:100%;overflow:hidden;`;

  /* ── styles ── */
  const style = document.createElement('style');
  style.textContent = `
    .hdr { display:flex; align-items:center; gap:10px; padding:10px 14px 6px; flex-shrink:0; border-bottom:1px solid ${c.grid}22; }
    .title { font-size:13px; font-weight:700; letter-spacing:.04em; opacity:.9; }
    .cdown { margin-left:auto; font-size:11px; font-weight:600; opacity:.7; }
    .cdown span { font-variant-numeric:tabular-nums; letter-spacing:.06em; }
    .sort-bar { display:flex; gap:6px; padding:6px 14px 4px; flex-shrink:0; align-items:center; }
    .sort-lbl { font-size:10px; opacity:.5; text-transform:uppercase; letter-spacing:.06em; margin-right:2px; }
    .spill { flex:1; overflow-y:auto; }
    .pill { background:${c.grid}33; border:1px solid ${c.grid}44; border-radius:20px; padding:3px 10px; font-size:11px; cursor:pointer; transition:background .15s,color .15s; user-select:none; white-space:nowrap; }
    .pill.active { background:${c.accent}33; border-color:${c.accent}88; color:${c.accent}; }
    .pill:hover:not(.active) { background:${c.grid}55; }
    .board { width:100%; border-collapse:collapse; font-size:12px; }
    .board th { position:sticky; top:0; background:${c.background}; padding:5px 10px; text-align:right; font-size:10px; font-weight:600; letter-spacing:.05em; opacity:.5; cursor:pointer; white-space:nowrap; border-bottom:1px solid ${c.grid}33; z-index:2; }
    .board th:first-child { text-align:left; }
    .board th.sorted { opacity:1; color:${c.accent}; }
    .board td { padding:5px 10px; border-bottom:1px solid ${c.grid}18; vertical-align:middle; white-space:nowrap; }
    .board td:first-child { text-align:left; }
    .board td:not(:first-child) { text-align:right; }
    .board tr.selected td { background:${c.accent}12 !important; }
    .board tr:hover td { background:${c.grid}18; cursor:pointer; }
    .sym { font-weight:700; font-size:12px; }
    .badge { font-size:9px; padding:1px 4px; border-radius:3px; margin-left:4px; font-weight:700; opacity:.8; }
    .inv { background:#88440044; color:#cc8844; }
    .lin { background:#44448844; color:#8888cc; }
    .qto { background:#44884444; color:#88cc88; }
    .dir-badge { font-size:9px; padding:2px 5px; border-radius:10px; font-weight:700; display:inline-block; }
    .dir-long  { background:#e8545422; color:#e85454; }
    .dir-short { background:#22bb9922; color:#22bb99; }
    .bar-wrap { display:inline-flex; align-items:center; gap:4px; }
    .ann-bar { height:6px; border-radius:3px; display:inline-block; min-width:2px; }
    .detail-wrap { flex-shrink:0; border-top:2px solid ${c.accent}55; background:${c.background}; }
    .detail-hdr { display:flex; align-items:center; gap:8px; padding:8px 14px 4px; border-bottom:1px solid ${c.grid}22; }
    .detail-sym { font-size:13px; font-weight:700; }
    .detail-close { margin-left:auto; cursor:pointer; opacity:.5; font-size:16px; line-height:1; padding:2px 6px; border-radius:4px; }
    .detail-close:hover { opacity:1; background:${c.grid}33; }
    .charts-row { display:flex; gap:0; }
    .chart-box { flex:1; min-width:0; }
    .chart-label { font-size:9px; opacity:.45; text-transform:uppercase; letter-spacing:.08em; padding:2px 14px 0; }
    .loading-row td { text-align:center !important; padding:30px; opacity:.4; font-size:12px; }
    .refresh-btn { background:none; border:1px solid ${c.grid}44; border-radius:4px; padding:2px 8px; font-size:10px; color:${c.text}; cursor:pointer; opacity:.6; }
    .refresh-btn:hover { opacity:1; }
  `;
  document.head.appendChild(style);

  /* ── header ── */
  const hdr = document.createElement('div');
  hdr.className = 'hdr';
  hdr.innerHTML = `
    <span class="title">⚡ BitMEX Funding Radar</span>
    <button class="refresh-btn" id="refreshBtn">↻ Refresh</button>
    <span class="cdown" id="cdownWrap">Next funding: <span id="cdownVal">—</span></span>
  `;
  ctx.mount.appendChild(hdr);

  /* ── sort bar ── */
  const sortBar = document.createElement('div');
  sortBar.className = 'sort-bar';
  sortBar.innerHTML = `
    <span class="sort-lbl">Sort:</span>
    <button class="pill ${sortKey==='fundingRate'?'active':''}" data-key="fundingRate">Funding Rate</button>
    <button class="pill ${sortKey==='annRate'?'active':''}" data-key="annRate">Ann. Rate</button>
    <button class="pill ${sortKey==='volume24h'?'active':''}" data-key="volume24h">24h Volume</button>
  `;
  ctx.mount.appendChild(sortBar);
  sortBar.querySelectorAll('.pill').forEach(p => {
    p.addEventListener('click', () => {
      if (sortKey === p.dataset.key) sortDir *= -1;
      else { sortKey = p.dataset.key; sortDir = -1; }
      ctx.setState({ sortKey, sortDir });
      sortBar.querySelectorAll('.pill').forEach(x => x.classList.toggle('active', x.dataset.key===sortKey));
      renderBoard();
    });
  });

  /* ── spill (table area) ── */
  const spill = document.createElement('div');
  spill.className = 'spill';
  ctx.mount.appendChild(spill);

  const table = document.createElement('table');
  table.className = 'board';
  table.innerHTML = `
    <thead>
      <tr>
        <th id="th-sym">CONTRACT</th>
        <th id="th-dir">DIRECTION</th>
        <th id="th-fundingRate" class="${sortKey==='fundingRate'?'sorted':''}">RATE (8H) ${sortKey==='fundingRate'?(sortDir>0?'▲':'▼'):''}</th>
        <th id="th-annRate" class="${sortKey==='annRate'?'sorted':''}">ANN. RATE ${sortKey==='annRate'?(sortDir>0?'▲':'▼'):''}</th>
        <th>MARK</th>
        <th>24H CHG</th>
        <th id="th-volume24h" class="${sortKey==='volume24h'?'sorted':''}">VOL 24H ${sortKey==='volume24h'?(sortDir>0?'▲':'▼'):''}</th>
      </tr>
    </thead>
    <tbody id="tbody"></tbody>
  `;
  spill.appendChild(table);

  /* ── detail strip ── */
  const detailWrap = document.createElement('div');
  detailWrap.className = 'detail-wrap';
  detailWrap.style.display = 'none';
  ctx.mount.appendChild(detailWrap);

  detailWrap.innerHTML = `
    <div class="detail-hdr">
      <span class="detail-sym" id="detailSym">—</span>
      <span id="detailMeta" style="font-size:11px;opacity:.5"></span>
      <span class="detail-close" id="detailClose">✕</span>
    </div>
    <div class="charts-row">
      <div class="chart-box">
        <div class="chart-label">Price (1h candles)</div>
        <div id="priceChart" style="height:130px;"></div>
      </div>
      <div class="chart-box">
        <div class="chart-label">Funding history (~200 stamps) — mean line</div>
        <div id="fundChart" style="height:130px;"></div>
      </div>
    </div>
  `;
  document.getElementById('detailClose').addEventListener('click', () => {
    selectedSymbol = null;
    ctx.setState({ selectedSymbol: null });
    detailWrap.style.display = 'none';
    table.querySelectorAll('tr.selected').forEach(r => r.classList.remove('selected'));
    disposeCharts();
  });

  let priceEchart = null, fundEchart = null;
  function disposeCharts() {
    if (priceEchart) { priceEchart.dispose(); priceEchart = null; }
    if (fundEchart)  { fundEchart.dispose();  fundEchart = null;  }
  }

  /* ── countdown ── */
  function startCountdown() {
    if (countdownTimer) clearInterval(countdownTimer);
    const el = document.getElementById('cdownVal');
    function tick() {
      if (!instruments.length) { el.textContent = '—'; return; }
      // pick earliest nextFundingTimestamp from active instruments
      const ts = instruments
        .filter(i => i.nextFundingTimestamp)
        .map(i => new Date(i.nextFundingTimestamp).getTime())
        .sort((a,b)=>a-b)[0];
      if (!ts) { el.textContent = '—'; return; }
      const diff = ts - Date.now();
      if (diff <= 0) { el.textContent = '00:00:00'; return; }
      const h = Math.floor(diff/3600000);
      const m = Math.floor((diff%3600000)/60000);
      const s = Math.floor((diff%60000)/1000);
      el.textContent = `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
    }
    tick();
    countdownTimer = setInterval(tick, 1000);
  }

  /* ── fetch instruments ── */
  async function fetchData() {
    const res = await ctx.data.http({ url:'https://www.bitmex.com/api/v1/instrument/active', cacheSeconds:25 });
    if (res.status !== 200) throw new Error(`BitMEX returned ${res.status}`);
    const all = res.data || [];
    // keep only perpetuals (FFWCSX) that have real volume
    instruments = all.filter(i => i.typ === 'FFWCSX' && i.state === 'Open');
    startCountdown();
    renderBoard();
    // re-open detail if previously selected
    if (selectedSymbol) {
      const r = table.querySelector(`tr[data-sym="${selectedSymbol}"]`);
      if (r) { r.classList.add('selected'); loadDetail(selectedSymbol); }
    }
  }

  /* ── helpers ── */
  const fmtRate  = r => (r !== null && r !== undefined) ? (r*100).toFixed(4)+'%' : '—';
  const fmtAnn   = r => {
    if (r === null || r === undefined) return '—';
    const v = r * 3 * 365 * 100;
    return (v>=0?'+':'')+v.toFixed(1)+'%';
  };
  const annVal   = r => (r !== null && r !== undefined) ? r * 3 * 365 * 100 : 0;
  const fmtPrice = (p, sym) => {
    if (p === null || p === undefined) return '—';
    if (p < 0.01) return p.toFixed(6);
    if (p < 1)   return p.toFixed(4);
    if (p < 100) return p.toFixed(3);
    return p.toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2});
  };
  const fmtVol = v => {
    if (!v) return '—';
    if (v>=1e9) return (v/1e9).toFixed(1)+'B';
    if (v>=1e6) return (v/1e6).toFixed(1)+'M';
    if (v>=1e3) return (v/1e3).toFixed(0)+'K';
    return v.toString();
  };
  function rowBg(rate) {
    if (rate === null || rate === undefined) return 'transparent';
    const abs = Math.min(Math.abs(rate) / 0.002, 1); // saturate at 0.2%
    const a = (0.08 + abs * 0.18).toFixed(2);
    return rate > 0
      ? `rgba(220,80,80,${a})`
      : `rgba(30,190,150,${a})`;
  }
  function typeTag(inst) {
    if (inst.isInverse) return '<span class="badge inv">INV</span>';
    if (inst.isQuanto)  return '<span class="badge qto">QTO</span>';
    return '<span class="badge lin">LIN</span>';
  }
  function dirBadge(rate) {
    if (rate === null || rate === undefined) return '';
    return rate >= 0
      ? '<span class="dir-badge dir-long">L→S</span>'
      : '<span class="dir-badge dir-short">S→L</span>';
  }

  /* ── render board ── */
  function renderBoard() {
    // update sort header indicators
    ['fundingRate','annRate','volume24h'].forEach(k => {
      const th = document.getElementById('th-'+k);
      if (!th) return;
      const base = k==='fundingRate'?'RATE (8H)':k==='annRate'?'ANN. RATE':'VOL 24H';
      th.textContent = base + (sortKey===k ? (sortDir>0?' ▲':' ▼') : '');
      th.className = sortKey===k ? 'sorted' : '';
    });

    const sorted = [...instruments].sort((a,b) => {
      let av, bv;
      if (sortKey === 'fundingRate') { av = a.fundingRate||0; bv = b.fundingRate||0; }
      else if (sortKey === 'annRate') { av = annVal(a.fundingRate); bv = annVal(b.fundingRate); }
      else { av = a.volume24h||0; bv = b.volume24h||0; }
      return (av - bv) * sortDir;
    });

    const maxAbs = Math.max(...instruments.map(i => Math.abs(annVal(i.fundingRate))), 1);

    const tbody = document.getElementById('tbody');
    if (!tbody) return;
    tbody.innerHTML = '';

    if (!instruments.length) {
      tbody.innerHTML = `<tr class="loading-row"><td colspan="7">Loading instruments…</td></tr>`;
      return;
    }

    sorted.forEach(inst => {
      const rate = inst.fundingRate;
      const ann  = annVal(rate);
      const chg  = inst.lastChangePcnt;
      const chgColor = (chg||0) >= 0 ? c.up : c.down;
      const barW = Math.round(Math.min(Math.abs(ann)/maxAbs*60, 60));
      const barColor = (rate||0)>=0 ? '#e85454' : '#22bb99';

      const tr = document.createElement('tr');
      tr.dataset.sym = inst.symbol;
      if (inst.symbol === selectedSymbol) tr.classList.add('selected');
      tr.style.background = rowBg(rate);

      tr.innerHTML = `
        <td>
          <span class="sym">${inst.symbol}</span>
          ${typeTag(inst)}
        </td>
        <td>${dirBadge(rate)}</td>
        <td style="color:${(rate||0)>=0?'#e87070':'#22bb99'};font-weight:700;font-variant-numeric:tabular-nums;">
          ${(rate||0)>=0?'+':''}${fmtRate(rate)}
        </td>
        <td>
          <div class="bar-wrap">
            <span style="color:${(ann||0)>=0?'#e87070':'#22bb99'};font-variant-numeric:tabular-nums;">${fmtAnn(rate)}</span>
            <span class="ann-bar" style="width:${barW}px;background:${barColor};opacity:.55;"></span>
          </div>
        </td>
        <td style="font-variant-numeric:tabular-nums;">${fmtPrice(inst.markPrice)}</td>
        <td style="color:${chgColor};font-variant-numeric:tabular-nums;">
          ${chg!==null&&chg!==undefined?(chg>=0?'+':''+(chg*100).toFixed(2)+'%'):'—'}
        </td>
        <td style="font-variant-numeric:tabular-nums;">${fmtVol(inst.volume24h)}</td>
      `;
      tr.addEventListener('click', () => toggleDetail(inst.symbol, tr));
      tbody.appendChild(tr);
    });
  }

  /* ── detail toggle ── */
  async function toggleDetail(sym, tr) {
    const wasSame = selectedSymbol === sym;
    // deselect all
    table.querySelectorAll('tr.selected').forEach(r => r.classList.remove('selected'));
    if (wasSame) {
      selectedSymbol = null;
      ctx.setState({ selectedSymbol: null });
      detailWrap.style.display = 'none';
      disposeCharts();
      return;
    }
    selectedSymbol = sym;
    ctx.setState({ selectedSymbol: sym });
    tr.classList.add('selected');
    detailWrap.style.display = 'block';
    document.getElementById('detailSym').textContent = sym;
    document.getElementById('detailMeta').textContent = '';
    document.getElementById('priceChart').innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;font-size:11px;opacity:.4;">Loading…</div>';
    document.getElementById('fundChart').innerHTML  = '<div style="display:flex;align-items:center;justify-content:center;height:100%;font-size:11px;opacity:.4;">Loading…</div>';
    disposeCharts();
    loadDetail(sym);
  }

  async function loadDetail(sym) {
    try {
      const [fundRes, candleRes] = await Promise.all([
        ctx.data.http({ url:`https://www.bitmex.com/api/v1/funding?symbol=${sym}&count=200&reverse=true`, cacheSeconds:300 }),
        ctx.data.history({ provider:'bitmex', symbol:sym, interval:'1h', limit:200 })
      ]);

      /* ── price chart ── */
      const { createChart } = await import('https://esm.sh/lightweight-charts@4');
      const priceEl = document.getElementById('priceChart');
      if (!priceEl) return;
      priceEl.innerHTML = '';
      priceEchart = createChart(priceEl, {
        width: priceEl.clientWidth || 300,
        height: 130,
        layout: { background:{ color:'transparent' }, textColor: c.text },
        grid: { vertLines:{ color:c.grid+'22' }, horzLines:{ color:c.grid+'22' } },
        timeScale: { borderColor:c.grid+'44', timeVisible:true },
        rightPriceScale: { borderColor:c.grid+'44' },
        handleScroll: false, handleScale: false,
      });
      const candleSeries = priceEchart.addCandlestickSeries({
        upColor: c.up, downColor: c.down,
        borderUpColor: c.up, borderDownColor: c.down,
        wickUpColor: c.up, wickDownColor: c.down,
      });
      const candles = (candleRes||[]).map(d=>({time:d.time, open:d.open, high:d.high, low:d.low, close:d.close}));
      if (candles.length) candleSeries.setData(candles);

      /* ── funding bar chart ── */
      const ECharts = await import('https://esm.sh/echarts@5');
      const fundEl = document.getElementById('fundChart');
      if (!fundEl) return;
      fundEl.innerHTML = '';
      fundEchart = ECharts.init(fundEl, null, { width: fundEl.clientWidth || 300, height: 130 });

      const rows = (fundRes.status===200 ? (fundRes.data||[]) : []).slice().reverse();
      const dates = rows.map(r => r.timestamp.slice(0,16).replace('T',' '));
      const rates = rows.map(r => +(r.fundingRate*100).toFixed(5));
      const mean  = rates.length ? rates.reduce((a,b)=>a+b,0)/rates.length : 0;

      const inst = instruments.find(i=>i.symbol===sym);
      document.getElementById('detailMeta').textContent =
        inst ? `Mark: ${fmtPrice(inst.markPrice)} · Ann: ${fmtAnn(inst.fundingRate)} · Mean funding: ${(mean>=0?'+':'')+mean.toFixed(4)}%` : '';

      fundEchart.setOption({
        backgroundColor: 'transparent',
        animation: false,
        grid: { top:8, bottom:28, left:52, right:12 },
        tooltip: { trigger:'axis', formatter: p => `${p[0].name}<br/>${p[0].marker} ${p[0].value}%` },
        xAxis: { type:'category', data:dates, axisLabel:{ show:false }, axisLine:{ lineStyle:{ color:c.grid+'44' } }, axisTick:{ show:false } },
        yAxis: { type:'value', axisLabel:{ color:c.text+'88', fontSize:9, formatter: v=>v+'%' }, splitLine:{ lineStyle:{ color:c.grid+'22' } }, axisLine:{ show:false } },
        series: [
          {
            type:'bar', data: rates,
            itemStyle: { color: p => p.value >= 0 ? '#e85454cc' : '#22bb99cc' },
            barMaxWidth: 8,
          },
          {
            type:'line', data: rates.map(()=>+mean.toFixed(6)),
            lineStyle:{ color:c.accent, width:1.5, type:'dashed' },
            symbol:'none', tooltip:{ show:false },
          }
        ]
      });

      // resize observer
      const ro2 = new ResizeObserver(() => {
        if (priceEchart) priceEchart.applyOptions({ width: priceEl.clientWidth });
        if (fundEchart)  fundEchart.resize();
      });
      ro2.observe(priceEl);
      ro2.observe(fundEl);
      ctx.onCleanup(() => ro2.disconnect());

    } catch(e) {
      document.getElementById('priceChart').innerHTML = `<div style="padding:10px;font-size:11px;color:${c.down};">${e.message}</div>`;
    }
  }

  /* ── initial loading state ── */
  const tbody0 = document.createElement('tbody');
  tbody0.id = 'tbody';
  tbody0.innerHTML = `<tr class="loading-row"><td colspan="7">Fetching active instruments…</td></tr>`;
  table.appendChild(tbody0);

  /* ── refresh ── */
  document.getElementById('refreshBtn').addEventListener('click', () => fetchData().catch(e => {
    const tb = document.getElementById('tbody');
    if (tb) tb.innerHTML = `<tr class="loading-row"><td colspan="7" style="color:${c.down};">${e.message}</td></tr>`;
  }));

  /* ── auto-refresh every 30s ── */
  async function loop() {
    try { await fetchData(); } catch(e) {
      const tb = document.getElementById('tbody');
      if (tb) tb.innerHTML = `<tr class="loading-row"><td colspan="7" style="color:${c.down};">${e.message}</td></tr>`;
    }
  }
  await loop();
  refreshTimer = setInterval(loop, 30000);

  ctx.onCleanup(() => {
    clearInterval(refreshTimer);
    clearInterval(countdownTimer);
    disposeCharts();
    style.remove();
  });

  /* ── theme reactivity ── */
  ctx.onThemeChange(() => {
    // re-render is handled by full refresh; just update body bg
    ctx.mount.style.background = ctx.theme.colors.background;
  });

  /* ── resize ── */
  const ro = new ResizeObserver(() => {
    if (priceEchart) priceEchart.applyOptions({ width: document.getElementById('priceChart')?.clientWidth || 300 });
    if (fundEchart)  fundEchart.resize();
  });
  ro.observe(ctx.mount);
  ctx.onCleanup(() => ro.disconnect());
}
