
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── constants ────────────────────────────────────────────────────────────────
  const PAGE = 100;          // rows rendered at once
  const REFRESH_MS = 30000;
  const QUOTES = ['ALL','USDT','USDC','BTC'];
  const VOL_OPTIONS = [
    { label:'Any',   value:0 },
    { label:'10K',   value:10_000 },
    { label:'100K',  value:100_000 },
    { label:'500K',  value:500_000 },
    { label:'1M',    value:1_000_000 },
    { label:'5M',    value:5_000_000 },
    { label:'10M',   value:10_000_000 },
  ];

  // ── state ────────────────────────────────────────────────────────────────────
  let tickers   = [];
  let filtered  = [];
  let pinned    = new Set(ctx.state.pinned || []);
  let sortKey   = ctx.state.sortKey   || 'changePct';
  let sortDir   = ctx.state.sortDir   || -1;
  let quote     = ctx.state.quote     || 'ALL';
  let minVol    = ctx.state.minVol    || 0;
  let search    = ctx.state.search    || '';
  let view      = ctx.state.view      || 'all';   // all | gainers | losers
  let page      = 0;                              // current page (0-based)
  const sparkCache = {};
  const observers  = [];

  // ── root styles ──────────────────────────────────────────────────────────────
  const root = ctx.mount;
  root.style.cssText = `font-family:system-ui,sans-serif;display:flex;flex-direction:column;height:100%;overflow:hidden;background:${colors.background};color:${colors.text};font-size:13px`;

  // ── helpers ──────────────────────────────────────────────────────────────────
  const fmt  = n => n == null ? '—' : Math.abs(n) >= 1e9 ? (n/1e9).toFixed(2)+'B'
                             : Math.abs(n) >= 1e6  ? (n/1e6).toFixed(2)+'M'
                             : Math.abs(n) >= 1e3  ? (n/1e3).toFixed(2)+'K'
                             : n.toFixed(2);
  const fmtP = n => n == null ? '—' : (n >= 0 ? '+' : '') + n.toFixed(2) + '%';
  const fmtPrice = n => {
    if (n == null) return '—';
    if (n >= 1000) return n.toFixed(2);
    if (n >= 1)    return n.toFixed(4);
    return n.toPrecision(4);
  };
  const median = arr => {
    if (!arr.length) return 0;
    const s = [...arr].sort((a,b)=>a-b);
    const m = Math.floor(s.length/2);
    return s.length%2 ? s[m] : (s[m-1]+s[m])/2;
  };
  const saveState = () => ctx.setState({
    pinned:[...pinned], sortKey, sortDir, quote, minVol, search, view
  });

  // ── build DOM skeleton ───────────────────────────────────────────────────────
  root.innerHTML = '';

  // mood bar
  const moodBar = document.createElement('div');
  moodBar.style.cssText = `padding:8px 12px;border-bottom:1px solid ${colors.grid};display:flex;align-items:center;gap:16px;flex-shrink:0;flex-wrap:wrap;`;
  root.appendChild(moodBar);

  // toolbar
  const toolbar = document.createElement('div');
  toolbar.style.cssText = `padding:8px 12px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;flex-shrink:0;border-bottom:1px solid ${colors.grid}`;
  root.appendChild(toolbar);

  // view tabs
  const tabBar = document.createElement('div');
  tabBar.style.cssText = `padding:4px 12px;display:flex;gap:4px;flex-shrink:0;border-bottom:1px solid ${colors.grid}`;
  root.appendChild(tabBar);

  // table wrapper (scrollable)
  const tableWrap = document.createElement('div');
  tableWrap.style.cssText = `flex:1;overflow-y:auto;overflow-x:auto;`;
  root.appendChild(tableWrap);

  // pagination bar
  const pageBar = document.createElement('div');
  pageBar.style.cssText = `padding:6px 12px;border-top:1px solid ${colors.grid};display:flex;gap:8px;align-items:center;flex-shrink:0;font-size:12px;color:${colors.text}88`;
  root.appendChild(pageBar);

  // ── toolbar widgets ──────────────────────────────────────────────────────────
  // search
  const searchEl = document.createElement('input');
  searchEl.type        = 'text';
  searchEl.placeholder = 'Search…';
  searchEl.value       = search;
  searchEl.style.cssText = `background:${colors.grid}33;border:1px solid ${colors.grid};border-radius:6px;padding:4px 8px;color:${colors.text};font-size:12px;width:110px`;
  toolbar.appendChild(searchEl);

  // quote pills
  const pillWrap = document.createElement('div');
  pillWrap.style.cssText = 'display:flex;gap:4px;flex-wrap:wrap';
  QUOTES.forEach(q => {
    const b = document.createElement('button');
    b.textContent = q;
    b.dataset.q   = q;
    b.style.cssText = `padding:3px 9px;border-radius:12px;border:1px solid ${colors.grid};cursor:pointer;font-size:12px;transition:all .15s`;
    b.style.background = q === quote ? colors.accent : 'transparent';
    b.style.color      = q === quote ? '#fff' : colors.text;
    b.onclick = () => { quote = q; page = 0; saveState(); renderAll(); };
    pillWrap.appendChild(b);
  });
  toolbar.appendChild(pillWrap);

  // min volume
  const volSel = document.createElement('select');
  volSel.style.cssText = `background:${colors.grid}33;border:1px solid ${colors.grid};border-radius:6px;padding:4px 6px;color:${colors.text};font-size:12px;cursor:pointer`;
  VOL_OPTIONS.forEach(o => {
    const opt = document.createElement('option');
    opt.value = o.value; opt.textContent = 'Vol ≥ '+o.label;
    if (o.value === minVol) opt.selected = true;
    volSel.appendChild(opt);
  });
  toolbar.appendChild(volSel);

  // ── tab bar ──────────────────────────────────────────────────────────────────
  ['all','gainers','losers'].forEach(v => {
    const b = document.createElement('button');
    b.textContent = v[0].toUpperCase()+v.slice(1);
    b.dataset.v   = v;
    b.style.cssText = `padding:4px 14px;border-radius:10px;border:none;cursor:pointer;font-size:12px;transition:all .15s`;
    b.style.background = v === view ? colors.accent : 'transparent';
    b.style.color      = v === view ? '#fff' : colors.text;
    b.onclick = () => { view = v; page = 0; saveState(); renderAll(); };
    tabBar.appendChild(b);
  });

  // ── mood bar renderer ────────────────────────────────────────────────────────
  function renderMood() {
    // mood is over the full filtered set (ignore gainers/losers split)
    const up   = filtered.filter(r => r.changePct >= 0).length;
    const down = filtered.filter(r => r.changePct < 0).length;
    const med  = median(filtered.map(r => r.changePct));
    const bull = up > down*1.2, bear = down > up*1.2;
    const mood = bull ? '🟢 Bullish' : bear ? '🔴 Bearish' : '🟡 Neutral';
    moodBar.innerHTML = `
      <span style="font-weight:700">${mood}</span>
      <span>▲ <b style="color:${colors.up}">${up}</b></span>
      <span>▼ <b style="color:${colors.down}">${down}</b></span>
      <span>Median <b style="color:${med>=0?colors.up:colors.down}">${fmtP(med)}</b></span>
      <span style="color:${colors.text}88">${filtered.length} pairs</span>
    `;
  }

  // ── filter + sort ─────────────────────────────────────────────────────────────
  function applyFilters() {
    const q  = search.trim().toUpperCase();
    filtered = tickers.filter(r => {
      if (quote !== 'ALL' && r.quote !== quote) return false;
      if (minVol > 0 && r.volQuote < minVol)    return false;
      if (q && !r.symbol.includes(q))            return false;
      return true;
    });
    applySort();
  }

  function applySort() {
    filtered.sort((a,b) => {
      const pa = pinned.has(a.symbol), pb = pinned.has(b.symbol);
      if (pa !== pb) return pa ? -1 : 1;
      const av = a[sortKey] ?? 0, bv = b[sortKey] ?? 0;
      return (av - bv) * sortDir;
    });
  }

  // ── table renderer (paged) ───────────────────────────────────────────────────
  function renderTable() {
    // disconnect old observers
    observers.forEach(o => o.disconnect());
    observers.length = 0;

    // which rows to show: gainers/losers slice THEN page
    let rows = filtered;
    if (view === 'gainers') rows = filtered.filter(r => r.changePct >= 0);
    if (view === 'losers')  rows = filtered.filter(r => r.changePct < 0);

    const total      = rows.length;
    const totalPages = Math.max(1, Math.ceil(total / PAGE));
    if (page >= totalPages) page = totalPages - 1;
    const pageRows = rows.slice(page * PAGE, (page + 1) * PAGE);

    // ── pagination bar ────────────────────────────────────────────────────────
    pageBar.innerHTML = '';
    if (total === 0) {
      pageBar.textContent = '';
    } else {
      const info = document.createElement('span');
      info.textContent = `Showing ${page*PAGE+1}–${Math.min((page+1)*PAGE, total)} of ${total}`;
      pageBar.appendChild(info);
      if (totalPages > 1) {
        const prev = document.createElement('button');
        prev.textContent = '‹ Prev';
        prev.disabled    = page === 0;
        prev.style.cssText = `padding:2px 10px;border-radius:6px;border:1px solid ${colors.grid};cursor:pointer;background:transparent;color:${colors.text};font-size:12px`;
        prev.onclick = () => { page--; renderAll(); };
        const next = document.createElement('button');
        next.textContent = 'Next ›';
        next.disabled    = page >= totalPages - 1;
        next.style.cssText = prev.style.cssText;
        next.onclick = () => { page++; renderAll(); };
        pageBar.appendChild(prev);
        pageBar.appendChild(next);
      }
    }

    // ── table markup ─────────────────────────────────────────────────────────
    if (total === 0) {
      const parts = [];
      if (quote !== 'ALL')  parts.push(`quote = ${quote}`);
      if (minVol > 0)       parts.push(`min vol = ${VOL_OPTIONS.find(o=>o.value===minVol)?.label || minVol}`);
      if (search.trim())    parts.push(`search = "${search.trim()}"`);
      if (view !== 'all')   parts.push(`view = ${view}`);
      tableWrap.innerHTML = `<div style="padding:40px;text-align:center;color:${colors.text}88">No pairs match${parts.length?': '+parts.join(', '):''}.</div>`;
      return;
    }

    const colStyle = 'padding:8px 10px;border-bottom:1px solid '+colors.grid+'22;white-space:nowrap;';
    const headStyle = `padding:8px 10px;background:${colors.grid}22;cursor:pointer;white-space:nowrap;user-select:none;font-size:12px;font-weight:600;color:${colors.text}88`;

    const cols = [
      { key:'pin',        label:'',       w:'28px'  },
      { key:'symbol',     label:'Symbol', w:'130px' },
      { key:'lastPrice',  label:'Price',  w:'100px' },
      { key:'changePct',  label:'24h %',  w:'80px'  },
      { key:'volQuote',   label:'Vol',    w:'90px'  },
      { key:'spark',      label:'24h',    w:'80px'  },
    ];

    let html = `<table style="width:100%;border-collapse:collapse;table-layout:fixed">
      <colgroup>${cols.map(c=>`<col style="width:${c.w}">`).join('')}</colgroup>
      <thead><tr>`;
    cols.forEach(c => {
      const arrow = c.key === sortKey ? (sortDir === 1 ? ' ↑' : ' ↓') : '';
      const sortable = !['pin','spark'].includes(c.key);
      html += `<th data-k="${c.key}" style="${headStyle}${sortable?'':'cursor:default'}">${c.label}${arrow}</th>`;
    });
    html += '</tr></thead><tbody>';

    pageRows.forEach(r => {
      const isPinned = pinned.has(r.symbol);
      const pct      = r.changePct ?? 0;
      const pctColor = pct >= 0 ? colors.up : colors.down;
      html += `<tr data-sym="${r.symbol}" style="cursor:pointer;transition:background .1s">
        <td style="${colStyle}text-align:center">
          <span class="pin-btn" data-sym="${r.symbol}" style="cursor:pointer;font-size:14px;opacity:${isPinned?1:.25};user-select:none">${isPinned?'📌':'·'}</span>
        </td>
        <td style="${colStyle}font-weight:600;font-size:12px">${r.base}<span style="color:${colors.text}55;font-weight:400">/${r.quote}</span></td>
        <td style="${colStyle}text-align:right">${fmtPrice(r.lastPrice)}</td>
        <td style="${colStyle}text-align:right;font-weight:600;color:${pctColor}">${fmtP(pct)}</td>
        <td style="${colStyle}text-align:right;color:${colors.text}99">${fmt(r.volQuote)}</td>
        <td style="${colStyle}padding:4px 10px"><canvas data-sym="${r.symbol}" width="72" height="28"></canvas></td>
      </tr>`;
    });
    html += '</tbody></table>';
    tableWrap.innerHTML = html;

    // sort header click
    tableWrap.querySelector('thead').addEventListener('click', e => {
      const k = e.target.closest('th')?.dataset.k;
      if (!k || ['pin','spark'].includes(k)) return;
      if (sortKey === k) sortDir *= -1; else { sortKey = k; sortDir = -1; }
      page = 0; saveState(); renderAll();
    });

    // row hover
    tableWrap.querySelectorAll('tbody tr').forEach(tr => {
      tr.addEventListener('mouseenter', () => tr.style.background = colors.grid+'33');
      tr.addEventListener('mouseleave', () => tr.style.background = '');
    });

    // pin clicks
    tableWrap.querySelectorAll('.pin-btn').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const sym = btn.dataset.sym;
        if (pinned.has(sym)) pinned.delete(sym); else pinned.add(sym);
        saveState(); renderAll();
      });
    });

    // row click -> emit
    tableWrap.querySelectorAll('tbody tr').forEach(tr => {
      tr.addEventListener('click', e => {
        if (e.target.closest('.pin-btn')) return;
        const sym = tr.dataset.sym;
        const r   = tickers.find(t => t.symbol === sym);
        if (!r) return;
        ctx.emit('symbol', sym);
        ctx.emit('selection', { symbol: sym, price: r.lastPrice, changePct: r.changePct });
      });
    });

    // ── sparklines with IntersectionObserver ─────────────────────────────────
    const io = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        const canvas = entry.target;
        const sym    = canvas.dataset.sym;
        io.unobserve(canvas);
        drawOrFetchSpark(canvas, sym);
      });
    }, { root: tableWrap, rootMargin: '120px' });

    tableWrap.querySelectorAll('canvas[data-sym]').forEach(c => io.observe(c));
    observers.push(io);
  }

  // ── sparkline fetch/draw ─────────────────────────────────────────────────────
  async function drawOrFetchSpark(canvas, sym) {
    if (sparkCache[sym]) { drawSpark(canvas, sparkCache[sym], sym); return; }
    try {
      const url = `https://api.kucoin.com/api/v1/market/candles?type=1hour&symbol=${sym}&startAt=${Math.floor(Date.now()/1000)-86400}&endAt=${Math.floor(Date.now()/1000)}`;
      const res = await ctx.data.http({ url, cacheSeconds: 300 });
      if (res.status !== 200 || !res.data?.data) return;
      // candles come newest-first: [time,open,close,high,low,vol,turnover]
      const closes = res.data.data.map(c => parseFloat(c[2])).reverse();
      if (closes.length < 2) return;
      sparkCache[sym] = closes;
      // re-find canvas (may have scrolled away and been replaced)
      const live = tableWrap.querySelector(`canvas[data-sym="${sym}"]`);
      if (live) drawSpark(live, closes, sym);
    } catch(_) {}
  }

  function drawSpark(canvas, closes, sym) {
    const r    = tickers.find(t => t.symbol === sym);
    const rise = !r || r.changePct >= 0;
    const col  = rise ? colors.up : colors.down;
    const dpr  = window.devicePixelRatio || 1;
    const W = 72, H = 28;
    canvas.width  = W * dpr; canvas.height = H * dpr;
    canvas.style.width  = W+'px'; canvas.style.height = H+'px';
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);
    const mn = Math.min(...closes), mx = Math.max(...closes);
    const rx = v => ((v-mn)/(mx-mn||1)) * (W-2) + 1;
    const ry = v => H - 2 - ((v-mn)/(mx-mn||1)) * (H-4);
    g.clearRect(0,0,W,H);
    g.beginPath();
    closes.forEach((v,i) => i===0 ? g.moveTo(rx(i/(closes.length-1)*(W-2)+1), ry(v))
                                  : g.lineTo(rx(i/(closes.length-1)*(W-2)+1), ry(v)));
    g.strokeStyle = col; g.lineWidth = 1.5; g.stroke();
    // fill
    g.lineTo(W-1, H); g.lineTo(1, H); g.closePath();
    g.fillStyle = col+'33'; g.fill();
  }

  // ── full render ───────────────────────────────────────────────────────────────
  function renderAll() {
    applyFilters();
    // sync pill styles
    pillWrap.querySelectorAll('button').forEach(b => {
      const active = b.dataset.q === quote;
      b.style.background = active ? colors.accent : 'transparent';
      b.style.color      = active ? '#fff' : colors.text;
    });
    // sync tab styles
    tabBar.querySelectorAll('button').forEach(b => {
      const active = b.dataset.v === view;
      b.style.background = active ? colors.accent : 'transparent';
      b.style.color      = active ? '#fff' : colors.text;
    });
    renderMood();
    renderTable();
  }

  // ── event listeners ───────────────────────────────────────────────────────────
  searchEl.addEventListener('input', () => { search = searchEl.value; page = 0; saveState(); renderAll(); });
  volSel.addEventListener('change', () => { minVol = Number(volSel.value); page = 0; saveState(); renderAll(); });

  // ── fetch tickers ─────────────────────────────────────────────────────────────
  function parseTicker(t) {
    const parts = (t.symbol||'').split('-');
    return {
      symbol   : t.symbol,
      base     : parts[0] || t.symbol,
      quote    : parts[1] || '',
      lastPrice: parseFloat(t.last)            || 0,
      changePct: parseFloat(t.changeRate)*100  || 0,
      volQuote : parseFloat(t.volValue)        || 0,
    };
  }

  async function fetchTickers() {
    const res = await ctx.data.http({ url:'https://api.kucoin.com/api/v1/market/allTickers', cacheSeconds:20 });
    if (res.status !== 200 || !res.data?.data?.ticker) throw new Error('KuCoin API error '+res.status);
    tickers = res.data.data.ticker.map(parseTicker);
    renderAll();
  }

  // ── loading state ─────────────────────────────────────────────────────────────
  tableWrap.innerHTML = `<div style="padding:40px;text-align:center;color:${colors.text}88">Loading tickers…</div>`;

  try {
    await fetchTickers();
  } catch(e) {
    tableWrap.innerHTML = `<div style="padding:40px;text-align:center;color:${colors.down}">Failed to load: ${e.message}</div>`;
    return;
  }

  const timer = setInterval(async () => {
    try { await fetchTickers(); } catch(_) {}
  }, REFRESH_MS);

  ctx.onCleanup(() => {
    clearInterval(timer);
    observers.forEach(o => o.disconnect());
  });
}
