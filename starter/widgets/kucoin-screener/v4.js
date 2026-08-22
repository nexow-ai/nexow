
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Restore persisted state ──────────────────────────────────────────────
  const st = ctx.state;
  let activeQuote  = st.activeQuote  ?? 'ALL';
  let minVol       = st.minVol       ?? 0;
  let searchText   = st.searchText   ?? '';
  let sortKey      = st.sortKey      ?? 'changeRate';
  let sortDir      = st.sortDir      ?? 'desc';
  let activeView   = st.activeView   ?? 'all'; // 'all' | 'gainers' | 'losers'

  const QUOTES     = ['ALL','USDT','USDC','BTC'];
  const VOL_OPTS   = [
    { label: 'Any vol',  value: 0 },
    { label: '10K+',     value: 10_000 },
    { label: '100K+',    value: 100_000 },
    { label: '500K+',    value: 500_000 },
    { label: '1M+',      value: 1_000_000 },
    { label: '5M+',      value: 5_000_000 },
    { label: '10M+',     value: 10_000_000 },
  ];

  const sparkCache = {};   // symbol -> [{close}]
  let   tickers    = [];
  let   observer   = null;

  // ── Root layout ──────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `display:flex;flex-direction:column;height:100%;overflow:hidden;
    background:${colors.background};color:${colors.text};font-family:system-ui,sans-serif;font-size:13px;`;

  // ── Top bar ──────────────────────────────────────────────────────────────
  const topBar = document.createElement('div');
  topBar.style.cssText = `flex-shrink:0;padding:8px 10px 4px;display:flex;flex-direction:column;gap:6px;`;
  ctx.mount.appendChild(topBar);

  // Mood summary line
  const moodBar = document.createElement('div');
  moodBar.style.cssText = `font-size:12px;padding:4px 8px;border-radius:6px;
    background:${dark?'#1a1a2e':'#f0f4ff'};display:flex;gap:14px;align-items:center;flex-wrap:wrap;`;
  topBar.appendChild(moodBar);

  // View tabs + filter row
  const filterRow = document.createElement('div');
  filterRow.style.cssText = `display:flex;gap:6px;align-items:center;flex-wrap:wrap;`;
  topBar.appendChild(filterRow);

  // View tabs
  const tabGroup = document.createElement('div');
  tabGroup.style.cssText = `display:flex;border-radius:6px;overflow:hidden;border:1px solid ${dark?'#333':'#ddd'};flex-shrink:0;`;
  filterRow.appendChild(tabGroup);

  function tabBtn(label, view) {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = `padding:4px 10px;border:none;cursor:pointer;font-size:12px;transition:background .15s;`;
    b.onclick = () => { activeView = view; ctx.setState({ activeView }); renderAll(); };
    tabGroup.appendChild(b);
    return b;
  }
  const tabAll     = tabBtn('All',     'all');
  const tabGainers = tabBtn('Gainers', 'gainers');
  const tabLosers  = tabBtn('Losers',  'losers');

  // Separator
  const sep = document.createElement('div');
  sep.style.cssText = `width:1px;height:22px;background:${dark?'#333':'#ddd'};margin:0 2px;`;
  filterRow.appendChild(sep);

  // Quote pills
  const pillBox = document.createElement('div');
  pillBox.style.cssText = `display:flex;gap:4px;`;
  filterRow.appendChild(pillBox);
  QUOTES.forEach(q => {
    const p = document.createElement('button');
    p.textContent = q;
    p.dataset.quote = q;
    p.style.cssText = `padding:3px 8px;border-radius:12px;border:1px solid ${dark?'#444':'#ccc'};
      cursor:pointer;font-size:11px;transition:all .15s;`;
    p.onclick = () => { activeQuote = q; ctx.setState({ activeQuote }); renderAll(); };
    pillBox.appendChild(p);
  });

  // Min vol select
  const volSel = document.createElement('select');
  volSel.style.cssText = `padding:3px 6px;border-radius:6px;border:1px solid ${dark?'#444':'#ccc'};
    background:${dark?'#1e1e1e':'#fff'};color:${colors.text};font-size:11px;cursor:pointer;`;
  VOL_OPTS.forEach(o => {
    const opt = document.createElement('option');
    opt.value = o.value; opt.textContent = o.label;
    if (o.value === minVol) opt.selected = true;
    volSel.appendChild(opt);
  });
  volSel.onchange = () => { minVol = Number(volSel.value); ctx.setState({ minVol }); renderAll(); };
  filterRow.appendChild(volSel);

  // Search
  const searchBox = document.createElement('input');
  searchBox.type = 'text';
  searchBox.placeholder = '🔍 Symbol…';
  searchBox.value = searchText;
  searchBox.style.cssText = `padding:3px 8px;border-radius:6px;border:1px solid ${dark?'#444':'#ccc'};
    background:${dark?'#1e1e1e':'#fff'};color:${colors.text};font-size:11px;width:100px;`;
  searchBox.oninput = () => { searchText = searchBox.value.trim().toUpperCase(); ctx.setState({ searchText }); renderAll(); };
  filterRow.appendChild(searchBox);

  // Count badge
  const countBadge = document.createElement('span');
  countBadge.style.cssText = `font-size:11px;color:${dark?'#888':'#999'};margin-left:auto;`;
  filterRow.appendChild(countBadge);

  // ── Table ─────────────────────────────────────────────────────────────────
  const tableWrap = document.createElement('div');
  tableWrap.style.cssText = `flex:1;overflow-y:auto;`;
  ctx.mount.appendChild(tableWrap);

  const table = document.createElement('table');
  table.style.cssText = `width:100%;border-collapse:collapse;table-layout:fixed;`;
  tableWrap.appendChild(table);

  // Header
  const thead = document.createElement('thead');
  table.appendChild(thead);
  const hrow = document.createElement('tr');
  hrow.style.cssText = `position:sticky;top:0;z-index:2;background:${colors.background};`;
  thead.appendChild(hrow);

  const COLS = [
    { key:'symbol',     label:'Symbol',   w:'18%', align:'left'  },
    { key:'last',       label:'Price',    w:'15%', align:'right' },
    { key:'changeRate', label:'24h %',    w:'12%', align:'right' },
    { key:'volValue',   label:'Vol (Q)',  w:'18%', align:'right' },
    { key:'spark',      label:'24h',      w:'37%', align:'center', noSort:true },
  ];

  COLS.forEach(c => {
    const th = document.createElement('th');
    th.textContent = c.noSort ? c.label : (sortKey === c.key ? c.label + (sortDir==='desc'?' ↓':' ↑') : c.label);
    th.style.cssText = `width:${c.w};padding:6px 8px;text-align:${c.align};
      font-weight:600;font-size:11px;color:${dark?'#aaa':'#666'};border-bottom:1px solid ${dark?'#2a2a2a':'#eee'};
      ${c.noSort?'':'cursor:pointer;user-select:none;'}`;
    if (!c.noSort) {
      th.onclick = () => {
        if (sortKey === c.key) sortDir = sortDir==='desc'?'asc':'desc';
        else { sortKey = c.key; sortDir = 'desc'; }
        ctx.setState({ sortKey, sortDir });
        renderAll();
      };
    }
    hrow.appendChild(th);
  });

  const tbody = document.createElement('tbody');
  table.appendChild(tbody);

  // ── Helpers ───────────────────────────────────────────────────────────────
  function fmtPrice(n) {
    const f = parseFloat(n);
    if (!isFinite(f)) return '—';
    if (f >= 1)    return f.toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:4});
    if (f >= 0.01) return f.toFixed(4);
    return f.toFixed(8);
  }
  function fmtVol(n) {
    const f = parseFloat(n);
    if (!isFinite(f)) return '—';
    if (f >= 1e9) return (f/1e9).toFixed(2)+'B';
    if (f >= 1e6) return (f/1e6).toFixed(2)+'M';
    if (f >= 1e3) return (f/1e3).toFixed(1)+'K';
    return f.toFixed(0);
  }
  function fmtPct(n) {
    const f = parseFloat(n)*100;
    if (!isFinite(f)) return '—';
    return (f>0?'+':'')+f.toFixed(2)+'%';
  }
  function median(arr) {
    if (!arr.length) return 0;
    const s = [...arr].sort((a,b)=>a-b);
    const m = Math.floor(s.length/2);
    return s.length%2 ? s[m] : (s[m-1]+s[m])/2;
  }

  function drawSpark(canvas, closes, positive) {
    const dpr = window.devicePixelRatio||1;
    const W = canvas.clientWidth||72, H = canvas.clientHeight||28;
    canvas.width  = W*dpr; canvas.height = H*dpr;
    const g = canvas.getContext('2d'); g.scale(dpr,dpr);
    if (!closes||closes.length<2) {
      g.fillStyle = dark?'#333':'#ddd';
      g.fillRect(W/2-12,H/2-1,24,2);
      return;
    }
    const mn=Math.min(...closes), mx=Math.max(...closes), rng=mx-mn||1;
    const xs=closes.map((_,i)=>i/(closes.length-1)*W);
    const ys=closes.map(c=>H-2-(c-mn)/rng*(H-4));
    g.beginPath(); g.moveTo(xs[0],ys[0]);
    for(let i=1;i<xs.length;i++) g.lineTo(xs[i],ys[i]);
    const col = positive ? colors.up : colors.down;
    g.strokeStyle=col; g.lineWidth=1.5; g.stroke();
    const grad=g.createLinearGradient(0,0,0,H);
    grad.addColorStop(0,col+'55'); grad.addColorStop(1,col+'00');
    g.lineTo(xs[xs.length-1],H); g.lineTo(xs[0],H); g.closePath();
    g.fillStyle=grad; g.fill();
  }

  // ── Mood summary ─────────────────────────────────────────────────────────
  function updateMood(filtered) {
    const gainers = filtered.filter(t=>parseFloat(t.changeRate)>0);
    const losers  = filtered.filter(t=>parseFloat(t.changeRate)<0);
    const flat    = filtered.filter(t=>parseFloat(t.changeRate)===0);
    const allPcts = filtered.map(t=>parseFloat(t.changeRate)*100).filter(isFinite);
    const med     = median(allPcts);
    const mood    = med > 0.5 ? '🟢 Bullish' : med < -0.5 ? '🔴 Bearish' : '🟡 Neutral';

    moodBar.innerHTML = '';
    const items = [
      { label: mood, style: `font-weight:700;` },
      { label: `▲ ${gainers.length} up`,  style: `color:${colors.up};font-weight:600;` },
      { label: `▼ ${losers.length} down`, style: `color:${colors.down};font-weight:600;` },
      ...(flat.length ? [{ label: `— ${flat.length} flat`, style: `color:${dark?'#888':'#999'};` }] : []),
      { label: `Median ${(med>0?'+':'')+med.toFixed(2)}%`, style: `color:${med>=0?colors.up:colors.down};` },
      { label: `${filtered.length} pairs`, style: `color:${dark?'#888':'#999'};` },
    ];
    items.forEach(({label,style}) => {
      const s = document.createElement('span');
      s.textContent = label; s.style.cssText = style||'';
      moodBar.appendChild(s);
    });
  }

  // ── Filter + sort + render ────────────────────────────────────────────────
  function getFiltered() {
    let rows = tickers;
    if (activeQuote !== 'ALL') rows = rows.filter(t=>t.symbol.endsWith('-'+activeQuote));
    if (minVol > 0)            rows = rows.filter(t=>parseFloat(t.volValue)>=minVol);
    if (searchText)            rows = rows.filter(t=>t.symbol.includes(searchText));
    if (activeView==='gainers') rows = rows.filter(t=>parseFloat(t.changeRate)>0);
    if (activeView==='losers')  rows = rows.filter(t=>parseFloat(t.changeRate)<0);
    rows = [...rows].sort((a,b)=>{
      let av=parseFloat(a[sortKey])||0, bv=parseFloat(b[sortKey])||0;
      if(sortKey==='symbol'){av=a.symbol;bv=b.symbol;}
      return sortDir==='desc'
        ? (typeof av==='string'?av<bv?1:av>bv?-1:0 : bv-av)
        : (typeof av==='string'?av>bv?1:av<bv?-1:0 : av-bv);
    });
    return rows;
  }

  function updateTabStyles() {
    [[tabAll,'all'],[tabGainers,'gainers'],[tabLosers,'losers']].forEach(([btn,view])=>{
      const active = activeView===view;
      btn.style.background = active ? (dark?'#2a4a7f':'#2563eb') : (dark?'#1a1a1a':'#f5f5f5');
      btn.style.color      = active ? '#fff' : colors.text;
    });
  }

  function updatePillStyles() {
    pillBox.querySelectorAll('button').forEach(p=>{
      const active = p.dataset.quote===activeQuote;
      p.style.background   = active?(dark?'#2a4a7f':'#2563eb'):(dark?'transparent':'transparent');
      p.style.color        = active?'#fff':colors.text;
      p.style.borderColor  = active?(dark?'#2a4a7f':'#2563eb'):(dark?'#444':'#ccc');
    });
  }

  function updateSortHeaders() {
    hrow.querySelectorAll('th').forEach((th,i)=>{
      const c=COLS[i];
      if(c.noSort) return;
      th.textContent = sortKey===c.key ? c.label+(sortDir==='desc'?' ↓':' ↑') : c.label;
    });
  }

  function renderAll() {
    updateTabStyles();
    updatePillStyles();
    updateSortHeaders();

    const filtered = getFiltered();

    // Update mood bar always over the unfiltered-by-view base set (all visible pairs)
    let moodBase = tickers;
    if (activeQuote!=='ALL') moodBase=moodBase.filter(t=>t.symbol.endsWith('-'+activeQuote));
    if (minVol>0)            moodBase=moodBase.filter(t=>parseFloat(t.volValue)>=minVol);
    if (searchText)          moodBase=moodBase.filter(t=>t.symbol.includes(searchText));
    updateMood(moodBase);

    countBadge.textContent = `${filtered.length} pairs`;

    // Disconnect old observer
    if (observer) { observer.disconnect(); observer = null; }

    tbody.innerHTML = '';

    const bg0 = dark?'#111':'#fff';
    const bg1 = dark?'#161616':'#fafafa';
    const hov = dark?'#1e1e2e':'#f0f4ff';

    filtered.forEach((t, idx) => {
      const pct = parseFloat(t.changeRate)*100;
      const pos = pct >= 0;
      const tr  = document.createElement('tr');
      tr.style.cssText = `background:${idx%2?bg1:bg0};cursor:default;transition:background .1s;`;
      tr.onmouseenter = ()=>{ tr.style.background=hov; };
      tr.onmouseleave = ()=>{ tr.style.background=idx%2?bg1:bg0; };

      // Symbol
      const tdSym = document.createElement('td');
      tdSym.textContent = t.symbol;
      tdSym.style.cssText = `padding:5px 8px;font-weight:600;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;`;
      tr.appendChild(tdSym);

      // Price
      const tdPrice = document.createElement('td');
      tdPrice.textContent = fmtPrice(t.last);
      tdPrice.style.cssText = `padding:5px 8px;text-align:right;font-variant-numeric:tabular-nums;font-size:12px;`;
      tr.appendChild(tdPrice);

      // Change
      const tdChg = document.createElement('td');
      tdChg.textContent = fmtPct(t.changeRate);
      tdChg.style.cssText = `padding:5px 8px;text-align:right;font-weight:600;font-size:12px;
        color:${pos?colors.up:colors.down};`;
      tr.appendChild(tdChg);

      // Volume
      const tdVol = document.createElement('td');
      tdVol.textContent = fmtVol(t.volValue);
      tdVol.style.cssText = `padding:5px 8px;text-align:right;font-size:12px;color:${dark?'#aaa':'#666'};`;
      tr.appendChild(tdVol);

      // Sparkline
      const tdSpark = document.createElement('td');
      tdSpark.style.cssText = `padding:3px 8px;`;
      const canvas = document.createElement('canvas');
      canvas.style.cssText = `width:100%;height:28px;display:block;`;
      tdSpark.appendChild(canvas);
      tr.appendChild(tdSpark);
      tbody.appendChild(tr);

      // Draw cached sparkline immediately
      if (sparkCache[t.symbol]) {
        drawSpark(canvas, sparkCache[t.symbol], pos);
      } else {
        canvas.dataset.symbol   = t.symbol;
        canvas.dataset.positive = pos ? '1' : '0';
      }
    });

    // IntersectionObserver for lazy sparkline fetching
    observer = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        const canvas = entry.target;
        const sym    = canvas.dataset.symbol;
        if (!sym || sparkCache[sym]) return;
        observer.unobserve(canvas);
        delete canvas.dataset.symbol; // prevent double-fetch
        fetchSpark(sym).then(closes => {
          sparkCache[sym] = closes;
          const pos = canvas.dataset.positive === '1';
          drawSpark(canvas, closes, pos);
        });
      });
    }, { root: tableWrap, rootMargin: '120px' });

    tbody.querySelectorAll('canvas[data-symbol]').forEach(c => observer.observe(c));
  }

  async function fetchSpark(symbol) {
    try {
      const url = `https://api.kucoin.com/api/v1/market/candles?type=1hour&symbol=${symbol}&startAt=${Math.floor(Date.now()/1000)-86400}&endAt=${Math.floor(Date.now()/1000)}`;
      const resp = await ctx.data.http({ url, cacheSeconds: 300 });
      if (resp.status!==200 || !resp.data?.data) return [];
      // KuCoin returns [[time,open,close,high,low,volume,turnover],...] newest first
      return resp.data.data.map(c=>parseFloat(c[2])).reverse();
    } catch { return []; }
  }

  // ── Loading state ─────────────────────────────────────────────────────────
  moodBar.textContent = 'Loading market data…';

  async function fetchTickers() {
    const resp = await ctx.data.http({ url:'https://api.kucoin.com/api/v1/market/allTickers', cacheSeconds: 30 });
    if (resp.status!==200) throw new Error(`HTTP ${resp.status}`);
    const raw = resp.data?.data?.ticker;
    if (!Array.isArray(raw)) throw new Error('Unexpected response shape');
    // filter out nullish entries
    tickers = raw.filter(t => t.symbol && t.last != null);
  }

  try {
    await fetchTickers();
    renderAll();
  } catch(e) {
    ctx.mount.innerHTML = `<div style="padding:24px;color:${colors.down}">Failed to load tickers: ${e.message}</div>`;
    return;
  }

  // ── Poll every 30s ────────────────────────────────────────────────────────
  const interval = setInterval(async () => {
    try {
      await fetchTickers();
      renderAll();
    } catch {}
  }, 30_000);
  ctx.onCleanup(() => {
    clearInterval(interval);
    if (observer) observer.disconnect();
  });
}
