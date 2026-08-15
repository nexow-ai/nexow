
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── persisted state ──────────────────────────────────────────────────────
  const st = ctx.state;
  let selQuote   = st.selQuote   ?? 'USDT';
  let minVol     = st.minVol     ?? 100000;
  let search     = st.search     ?? '';
  let sortCol    = st.sortCol    ?? 'changeRate';
  let sortDir    = st.sortDir    ?? 'desc';
  let activeView = st.activeView ?? 'all';
  let pinnedSet  = new Set(st.pinned ?? []);

  // ── candle cache ─────────────────────────────────────────────────────────
  const sparkCache = {};

  // ── root layout ──────────────────────────────────────────────────────────
  const root = ctx.mount;
  root.style.cssText = `display:flex;flex-direction:column;height:100%;overflow:hidden;background:${colors.background};color:${colors.text};font-family:system-ui,sans-serif;font-size:13px;`;

  root.innerHTML = `
  <style>
    .kc-mood   { display:flex;align-items:center;gap:10px;padding:8px 12px;border-bottom:1px solid ${colors.grid};flex-wrap:wrap;flex-shrink:0; }
    .kc-mood b { font-size:15px; }
    .kc-chip   { padding:2px 7px;border-radius:10px;font-size:11px;background:${dark?'#ffffff18':'#00000010'}; }
    .kc-bar    { display:flex;align-items:center;gap:8px;padding:6px 12px;border-bottom:1px solid ${colors.grid};flex-shrink:0;flex-wrap:wrap; }
    .kc-pill   { padding:3px 10px;border-radius:12px;cursor:pointer;border:1px solid ${colors.grid};background:transparent;color:${colors.text};font-size:12px;transition:background .15s; }
    .kc-pill.active { background:${colors.accent};color:#fff;border-color:${colors.accent}; }
    .kc-sel    { background:transparent;border:1px solid ${colors.grid};color:${colors.text};border-radius:8px;padding:3px 7px;font-size:12px; }
    .kc-input  { background:transparent;border:1px solid ${colors.grid};color:${colors.text};border-radius:8px;padding:3px 8px;font-size:12px;width:110px;outline:none; }
    .kc-views  { display:flex;gap:0;border-bottom:1px solid ${colors.grid};flex-shrink:0; }
    .kc-tab    { flex:1;padding:6px 0;text-align:center;cursor:pointer;font-size:12px;font-weight:600;border-bottom:2px solid transparent;color:${colors.text};opacity:.55;transition:opacity .15s; }
    .kc-tab.active { opacity:1;border-bottom-color:${colors.accent}; }
    .kc-tbl    { flex:1;overflow-y:auto; }
    table      { width:100%;border-collapse:collapse; }
    th         { position:sticky;top:0;background:${colors.background};padding:6px 10px;text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.04em;opacity:.6;cursor:pointer;user-select:none;white-space:nowrap; }
    th:hover   { opacity:1; }
    td         { padding:5px 10px;border-bottom:1px solid ${colors.grid};white-space:nowrap;vertical-align:middle; }
    tr.pinned-row td { background:${dark?'#ffffff08':'#00000008'}; }
    tr:hover td { background:${dark?'#ffffff10':'#00000009'}; }
    .pin-icon  { opacity:.25;margin-right:4px;font-size:11px;cursor:pointer; }
    tr.pinned-row .pin-icon { opacity:1;color:${colors.accent}; }
    .up   { color:${colors.up}; }
    .dn   { color:${colors.down}; }
    .empty-msg { padding:32px;text-align:center;opacity:.5; }
  </style>
  <div class="kc-mood" id="mood"></div>
  <div class="kc-bar">
    <div style="display:flex;gap:4px;align-items:center;flex-wrap:wrap" id="quotePills"></div>
    <select class="kc-sel" id="volSel"></select>
    <input  class="kc-input" id="symSearch" placeholder="🔍 symbol…" value="${search}">
  </div>
  <div class="kc-views">
    <div class="kc-tab" data-view="all">All</div>
    <div class="kc-tab" data-view="gainers">Gainers</div>
    <div class="kc-tab" data-view="losers">Losers</div>
  </div>
  <div class="kc-tbl" id="tbl"></div>`;

  // ── element refs ──────────────────────────────────────────────────────────
  const moodEl   = root.querySelector('#mood');
  const quotesEl = root.querySelector('#quotePills');
  const volSel   = root.querySelector('#volSel');
  const symInput = root.querySelector('#symSearch');
  const tblEl    = root.querySelector('#tbl');

  // ── quote pills ───────────────────────────────────────────────────────────
  const QUOTES = ['ALL','USDT','USDC','BTC'];
  QUOTES.forEach(q => {
    const b = document.createElement('button');
    b.className = 'kc-pill' + (q === selQuote ? ' active' : '');
    b.textContent = q;
    b.onclick = () => { selQuote = q; ctx.setState({ selQuote }); renderPills(); renderAll(); };
    quotesEl.appendChild(b);
  });
  function renderPills() {
    quotesEl.querySelectorAll('.kc-pill').forEach(b => b.classList.toggle('active', b.textContent === selQuote));
  }

  // ── volume dropdown ───────────────────────────────────────────────────────
  const VOL_OPTS = [0,10000,100000,500000,1000000,5000000,10000000];
  const VOL_LABELS = ['Any vol','10K+','100K+','500K+','1M+','5M+','10M+'];
  VOL_OPTS.forEach((v,i) => {
    const o = document.createElement('option');
    o.value = v; o.textContent = VOL_LABELS[i];
    if (v === minVol) o.selected = true;
    volSel.appendChild(o);
  });
  volSel.onchange = () => { minVol = +volSel.value; ctx.setState({ minVol }); renderAll(); };

  // ── view tabs ─────────────────────────────────────────────────────────────
  root.querySelectorAll('.kc-tab').forEach(t => {
    t.classList.toggle('active', t.dataset.view === activeView);
    t.onclick = () => {
      activeView = t.dataset.view;
      ctx.setState({ activeView });
      root.querySelectorAll('.kc-tab').forEach(x => x.classList.toggle('active', x.dataset.view === activeView));
      renderAll();
    };
  });

  // ── symbol search ─────────────────────────────────────────────────────────
  symInput.oninput = () => { search = symInput.value.trim().toUpperCase(); ctx.setState({ search }); renderAll(); };

  // ── ticker data ───────────────────────────────────────────────────────────
  let allTickers = [];

  async function fetchTickers() {
    const r = await ctx.data.http({ url: 'https://api.kucoin.com/api/v1/market/allTickers', cacheSeconds: 20 });
    if (r.status !== 200) throw new Error(`KuCoin ${r.status}`);
    return r.data.data.ticker || [];
  }

  // ── mood bar ──────────────────────────────────────────────────────────────
  function renderMood(filtered) {
    const changes = filtered.map(t => +t.changeRate * 100).filter(v => !isNaN(v));
    if (!changes.length) { moodEl.innerHTML = '—'; return; }
    const up = changes.filter(v => v > 0).length;
    const dn = changes.filter(v => v < 0).length;
    const sorted = [...changes].sort((a,b)=>a-b);
    const mid = sorted[Math.floor(sorted.length/2)];
    const mood = up > dn*1.3 ? '🟢 Bullish' : dn > up*1.3 ? '🔴 Bearish' : '🟡 Neutral';
    moodEl.innerHTML = `<b>${mood}</b>
      <span class="kc-chip up">▲ ${up} up</span>
      <span class="kc-chip dn">▼ ${dn} dn</span>
      <span class="kc-chip">Median <b>${mid>=0?'+':''}${mid.toFixed(2)}%</b></span>
      <span class="kc-chip" style="opacity:.55">${changes.length} pairs</span>`;
  }

  // ── format helpers ────────────────────────────────────────────────────────
  function fmtPrice(p) {
    const n = +p; if (!n) return '—';
    return n < 0.001 ? n.toExponential(3) : n < 1 ? n.toPrecision(4) : n.toLocaleString(undefined,{maximumFractionDigits:4});
  }
  function fmtVol(v) {
    const n = +v; if (!n) return '—';
    if (n>=1e9) return (n/1e9).toFixed(2)+'B';
    if (n>=1e6) return (n/1e6).toFixed(2)+'M';
    if (n>=1e3) return (n/1e3).toFixed(1)+'K';
    return n.toFixed(0);
  }
  function fmtChg(r) {
    const n = +r*100; if (isNaN(n)) return '—';
    return (n>=0?'+':'')+n.toFixed(2)+'%';
  }

  // ── IntersectionObserver for sparklines ────────────────────────────────────
  const io = new IntersectionObserver(entries => {
    entries.forEach(e => { if (e.isIntersecting) loadSparkline(e.target); });
  }, { root: tblEl, rootMargin: '120px' });

  async function loadSparkline(canvas) {
    const sym = canvas.dataset.sym;
    if (!sym || canvas.dataset.loaded) return;
    canvas.dataset.loaded = 'pending';
    try {
      let candles = sparkCache[sym];
      if (!candles) {
        const end = Date.now();
        const start = end - 24*3600*1000;
        const r = await ctx.data.http({ url: `https://api.kucoin.com/api/v1/market/candles?type=1hour&symbol=${sym}&startAt=${Math.floor(start/1000)}&endAt=${Math.floor(end/1000)}`, cacheSeconds: 300 });
        if (r.status === 200 && r.data?.data) {
          // KuCoin returns [time,open,close,high,low,volume,turnover] newest-first
          candles = (r.data.data || []).reverse().map(c => +c[2]);
          sparkCache[sym] = candles;
        } else { candles = []; }
      }
      canvas.dataset.loaded = 'done';
      drawSparkline(canvas, candles);
    } catch { canvas.dataset.loaded = 'err'; }
  }

  function drawSparkline(canvas, data) {
    if (!data.length) return;
    const w = canvas.width, h = canvas.height;
    const ctx2 = canvas.getContext('2d');
    ctx2.clearRect(0,0,w,h);
    const mn = Math.min(...data), mx = Math.max(...data);
    const range = mx - mn || 1;
    const pts = data.map((v,i) => [i/(data.length-1||1)*w, h - ((v-mn)/range)*(h-4)-2]);
    const up = data[data.length-1] >= data[0];
    ctx2.beginPath();
    pts.forEach(([x,y],i) => i===0 ? ctx2.moveTo(x,y) : ctx2.lineTo(x,y));
    ctx2.strokeStyle = up ? colors.up : colors.down;
    ctx2.lineWidth = 1.5;
    ctx2.stroke();
    // fill
    ctx2.lineTo(w, h); ctx2.lineTo(0, h); ctx2.closePath();
    ctx2.fillStyle = up ? colors.up+'28' : colors.down+'28';
    ctx2.fill();
  }

  // ── sort helpers ──────────────────────────────────────────────────────────
  const COLS = ['symbol','last','changeRate','volValue'];
  function sortedRows(rows) {
    return [...rows].sort((a,b) => {
      if (sortCol === 'symbol') return sortDir==='asc' ? a.symbol.localeCompare(b.symbol) : b.symbol.localeCompare(a.symbol);
      const va = +a[sortCol]||0, vb = +b[sortCol]||0;
      return sortDir==='asc' ? va-vb : vb-va;
    });
  }
  function setSort(col) {
    if (sortCol===col) sortDir = sortDir==='asc'?'desc':'asc';
    else { sortCol=col; sortDir='desc'; }
    ctx.setState({ sortCol, sortDir });
    renderAll();
  }
  function arrow(col) { return sortCol===col ? (sortDir==='asc'?'↑':'↓') : ''; }

  // ── empty state helper ─────────────────────────────────────────────────────
  function emptyReason() {
    const reasons = [];
    if (selQuote !== 'ALL') reasons.push(`quote = ${selQuote}`);
    if (minVol > 0) reasons.push(`min vol = ${fmtVol(minVol)}`);
    if (search) reasons.push(`search "${search}"`);
    if (activeView !== 'all') reasons.push(`view = ${activeView}`);
    return reasons.length ? `No pairs match: ${reasons.join(', ')}` : 'No data';
  }

  // ── main render ───────────────────────────────────────────────────────────
  function renderAll() {
    // disconnect old observers
    tblEl.querySelectorAll('canvas[data-sym]').forEach(c => io.unobserve(c));

    // filter (mood uses pre-view filter)
    let base = allTickers.filter(t => {
      const parts = t.symbol.split('-');
      const quote = parts[parts.length-1];
      if (selQuote !== 'ALL' && quote !== selQuote) return false;
      if (minVol > 0 && (+t.volValue||0) < minVol) return false;
      if (search && !t.symbol.includes(search)) return false;
      return true;
    });

    renderMood(base);

    let rows = base;
    if (activeView === 'gainers') rows = base.filter(t => +t.changeRate > 0);
    else if (activeView === 'losers') rows = base.filter(t => +t.changeRate < 0);

    // pin split
    const pinned = rows.filter(t => pinnedSet.has(t.symbol));
    const unpinned = rows.filter(t => !pinnedSet.has(t.symbol));
    const sorted = [...pinned, ...sortedRows(unpinned)];

    if (!sorted.length) {
      tblEl.innerHTML = `<div class="empty-msg">${emptyReason()}</div>`;
      return;
    }

    const table = document.createElement('table');
    table.innerHTML = `<thead><tr>
      <th style="width:24px"></th>
      <th data-col="symbol">Symbol ${arrow('symbol')}</th>
      <th data-col="last" style="text-align:right">Price ${arrow('last')}</th>
      <th data-col="changeRate" style="text-align:right">24h % ${arrow('changeRate')}</th>
      <th data-col="volValue" style="text-align:right">Volume ${arrow('volValue')}</th>
      <th style="text-align:right;min-width:80px">24h</th>
    </tr></thead>`;

    table.querySelectorAll('th[data-col]').forEach(th => {
      th.onclick = () => setSort(th.dataset.col);
    });

    const tbody = document.createElement('tbody');
    sorted.forEach(t => {
      const isPinned = pinnedSet.has(t.symbol);
      const chg = +t.changeRate * 100;
      const cls = chg >= 0 ? 'up' : 'dn';
      const tr = document.createElement('tr');
      if (isPinned) tr.className = 'pinned-row';
      tr.style.cursor = 'pointer';

      const canvas = document.createElement('canvas');
      canvas.width = 72; canvas.height = 28;
      canvas.dataset.sym = t.symbol;
      if (sparkCache[t.symbol]) {
        drawSparkline(canvas, sparkCache[t.symbol]);
        canvas.dataset.loaded = 'done';
      }

      tr.innerHTML = `
        <td><span class="pin-icon" title="Pin">${isPinned ? '📌' : '·'}</span></td>
        <td><b>${t.symbol}</b></td>
        <td style="text-align:right">${fmtPrice(t.last)}</td>
        <td style="text-align:right" class="${cls}">${fmtChg(t.changeRate)}</td>
        <td style="text-align:right">${fmtVol(t.volValue)}</td>
        <td style="text-align:right"></td>`;

      tr.cells[5].appendChild(canvas);

      // pin toggle
      tr.cells[0].querySelector('.pin-icon').onclick = (e) => {
        e.stopPropagation();
        if (pinnedSet.has(t.symbol)) pinnedSet.delete(t.symbol);
        else pinnedSet.add(t.symbol);
        ctx.setState({ pinned: [...pinnedSet] });
        renderAll();
      };

      // row click → emit symbol
      tr.onclick = (e) => {
        if (e.target.closest('.pin-icon')) return;
        const sym = t.symbol.replace('-', '');   // e.g. BTC-USDT → BTCUSDT
        ctx.emit('symbol', sym);
        ctx.emit('selection', { symbol: t.symbol, last: +t.last, changeRate: +t.changeRate });
      };

      tbody.appendChild(tr);
      io.observe(canvas);
    });

    table.appendChild(tbody);
    tblEl.innerHTML = '';
    tblEl.appendChild(table);
  }

  // ── initial load & poll ───────────────────────────────────────────────────
  moodEl.innerHTML = `<span style="opacity:.5">Loading…</span>`;
  tblEl.innerHTML  = `<div class="empty-msg" style="opacity:.5">Fetching tickers…</div>`;

  async function refresh() {
    try {
      allTickers = await fetchTickers();
      renderAll();
    } catch(err) {
      tblEl.innerHTML = `<div class="empty-msg">⚠ ${err.message}</div>`;
    }
  }

  await refresh();
  const timer = setInterval(refresh, 30000);
  ctx.onCleanup(() => { clearInterval(timer); io.disconnect(); });
}
