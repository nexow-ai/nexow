
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  /* ── persisted state ─────────────────────────────────── */
  const st = ctx.state;
  let filterQuote  = st.filterQuote  ?? 'ALL';
  let filterMinVol = st.filterMinVol ?? 0;
  let filterSearch = st.filterSearch ?? '';
  let sortKey      = st.sortKey      ?? 'changeRate';
  let sortDir      = st.sortDir      ?? 'desc';

  /* ── sparkline cache: symbol -> number[] | 'loading' | 'err' */
  const sparkCache = {};
  /* track which symbols are in-flight so we don't double-fetch */
  const inFlight   = new Set();

  /* ── DOM shell ───────────────────────────────────────── */
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;display:flex;flex-direction:column;height:100%;overflow:hidden;background:${colors.background};color:${colors.text}`;

  ctx.mount.innerHTML = `
    <style>
      .kc-bar{display:flex;flex-wrap:wrap;gap:6px;padding:10px 12px 8px;border-bottom:1px solid ${colors.grid}}
      .kc-pill{cursor:pointer;padding:3px 10px;border-radius:12px;border:1px solid ${colors.grid};font-size:11px;background:transparent;color:${colors.text};transition:background .15s}
      .kc-pill.active{background:${colors.accent};color:#fff;border-color:${colors.accent}}
      .kc-select{background:${dark?'#1e1e2e':'#f0f0f5'};color:${colors.text};border:1px solid ${colors.grid};border-radius:6px;padding:3px 7px;font-size:11px;cursor:pointer}
      .kc-search{background:${dark?'#1e1e2e':'#f0f0f5'};color:${colors.text};border:1px solid ${colors.grid};border-radius:6px;padding:3px 8px;font-size:11px;flex:1;min-width:120px;max-width:200px;outline:none}
      .kc-table-wrap{flex:1;overflow-y:auto;overscroll-behavior:contain}
      table{width:100%;border-collapse:collapse;font-size:12px}
      thead th{position:sticky;top:0;background:${dark?'#12121a':colors.background};color:${colors.text};padding:7px 10px;text-align:right;white-space:nowrap;cursor:pointer;user-select:none;border-bottom:1px solid ${colors.grid};z-index:2}
      thead th:first-child{text-align:left}
      thead th.spark-col{cursor:default}
      tbody tr{border-bottom:1px solid ${colors.grid}08}
      tbody tr:hover{background:${dark?'#ffffff08':'#00000006'}}
      tbody td{padding:6px 10px;text-align:right;white-space:nowrap;vertical-align:middle}
      tbody td:first-child{text-align:left;font-weight:600;letter-spacing:.3px}
      .up{color:${colors.up}}
      .dn{color:${colors.down}}
      .neutral{color:${colors.text}88}
      .sort-arrow{font-size:9px;margin-left:3px;opacity:.7}
      .kc-status{padding:14px 12px;font-size:12px;color:${colors.text}88}
      canvas.spark{display:block}
    </style>

    <div class="kc-bar" id="bar">
      <div id="pills" style="display:flex;gap:4px;flex-wrap:wrap"></div>
      <select class="kc-select" id="vol-sel">
        <option value="0">Any volume</option>
        <option value="10000">Vol ≥ 10K</option>
        <option value="100000">Vol ≥ 100K</option>
        <option value="500000">Vol ≥ 500K</option>
        <option value="1000000">Vol ≥ 1M</option>
        <option value="5000000">Vol ≥ 5M</option>
        <option value="10000000">Vol ≥ 10M</option>
      </select>
      <input class="kc-search" id="sym-search" placeholder="Search symbol…" value="${filterSearch}">
      <span id="kc-refresh" style="font-size:10px;color:${colors.text}44;align-self:center;margin-left:4px"></span>
    </div>
    <div class="kc-table-wrap" id="wrap">
      <div class="kc-status" id="status">Loading tickers…</div>
    </div>
  `;

  const pillsEl   = ctx.mount.querySelector('#pills');
  const volSel    = ctx.mount.querySelector('#vol-sel');
  const searchEl  = ctx.mount.querySelector('#sym-search');
  const wrap      = ctx.mount.querySelector('#wrap');
  const statusEl  = ctx.mount.querySelector('#status');
  const refreshEl = ctx.mount.querySelector('#kc-refresh');

  const QUOTES = ['ALL','USDT','USDC','BTC'];
  QUOTES.forEach(q => {
    const b = document.createElement('button');
    b.className = 'kc-pill' + (q === filterQuote ? ' active' : '');
    b.textContent = q;
    b.onclick = () => { filterQuote = q; ctx.setState({ filterQuote }); refreshPills(); applyFilters(); };
    pillsEl.appendChild(b);
  });
  function refreshPills() {
    pillsEl.querySelectorAll('.kc-pill').forEach(b => b.classList.toggle('active', b.textContent === filterQuote));
  }

  volSel.value = String(filterMinVol);
  volSel.onchange = () => { filterMinVol = Number(volSel.value); ctx.setState({ filterMinVol }); applyFilters(); };

  let searchTimer;
  searchEl.oninput = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      filterSearch = searchEl.value.trim().toUpperCase();
      ctx.setState({ filterSearch });
      applyFilters();
    }, 200);
  };

  /* ── raw ticker data ─────────────────────────────────── */
  let allTickers = [];

  const COLS = [
    { key:'symbol',     label:'Symbol',   align:'left'  },
    { key:'last',       label:'Price',    align:'right' },
    { key:'changeRate', label:'24h %',    align:'right' },
    { key:'volValue',   label:'Vol (quote)',align:'right'},
    { key:'spark',      label:'24h',      align:'right', noSort:true },
  ];

  function sortIcon(key) {
    if (key !== sortKey) return '<span class="sort-arrow">⇅</span>';
    return `<span class="sort-arrow">${sortDir === 'desc' ? '▼' : '▲'}</span>`;
  }

  function fmtPrice(v) {
    const n = parseFloat(v);
    if (isNaN(n)) return '—';
    if (n >= 1000) return n.toLocaleString(undefined,{maximumFractionDigits:2});
    if (n >= 1)    return n.toFixed(4);
    if (n >= 0.01) return n.toFixed(5);
    return n.toPrecision(4);
  }

  function fmtVol(v) {
    const n = parseFloat(v);
    if (isNaN(n)) return '—';
    if (n >= 1e9) return (n/1e9).toFixed(2)+'B';
    if (n >= 1e6) return (n/1e6).toFixed(2)+'M';
    if (n >= 1e3) return (n/1e3).toFixed(1)+'K';
    return n.toFixed(0);
  }

  function fmtPct(v) {
    const n = parseFloat(v);
    if (isNaN(n)) return '—';
    const s = (n*100).toFixed(2)+'%';
    return n >= 0 ? '+'+s : s;
  }

  function getClass(v) {
    const n = parseFloat(v);
    if (isNaN(n) || n === 0) return 'neutral';
    return n > 0 ? 'up' : 'dn';
  }

  /* ── sparkline drawing ───────────────────────────────── */
  function drawSpark(canvas, prices, changeRate) {
    const W = canvas.width, H = canvas.height;
    const ctx2 = canvas.getContext('2d');
    ctx2.clearRect(0, 0, W, H);
    if (!prices || prices.length < 2) return;
    const min = Math.min(...prices), max = Math.max(...prices);
    const range = max - min || 1;
    const color = parseFloat(changeRate) >= 0 ? colors.up : colors.down;
    ctx2.beginPath();
    prices.forEach((p, i) => {
      const x = (i / (prices.length - 1)) * W;
      const y = H - ((p - min) / range) * H * 0.85 - H * 0.075;
      i === 0 ? ctx2.moveTo(x, y) : ctx2.lineTo(x, y);
    });
    ctx2.strokeStyle = color;
    ctx2.lineWidth = 1.5;
    ctx2.lineJoin = 'round';
    ctx2.stroke();
  }

  /* ── visible-row sparkline loader ────────────────────── */
  let visibleSymbols = [];

  async function fetchSparkBatch(symbols) {
    for (const sym of symbols) {
      if (sparkCache[sym] || inFlight.has(sym)) continue;
      inFlight.add(sym);
      (async () => {
        try {
          const kcSym = sym.replace('-', '-'); // already correct format
          const url = `https://api.kucoin.com/api/v1/market/candles?type=1hour&symbol=${encodeURIComponent(sym)}&limit=24`;
          const res = await ctx.data.http({ url, cacheSeconds: 300 });
          if (res.status === 200 && res.data?.data) {
            // KuCoin returns newest-first: [time,open,close,high,low,volume,turnover]
            const candles = res.data.data.slice().reverse();
            sparkCache[sym] = candles.map(c => parseFloat(c[2])); // close prices
          } else {
            sparkCache[sym] = 'err';
          }
        } catch {
          sparkCache[sym] = 'err';
        } finally {
          inFlight.delete(sym);
          paintSparkForSymbol(sym);
        }
      })();
    }
  }

  function paintSparkForSymbol(sym) {
    const canvas = wrap.querySelector(`canvas[data-sym="${CSS.escape(sym)}"]`);
    if (!canvas) return;
    const prices = sparkCache[sym];
    if (!prices || prices === 'loading' || prices === 'err') return;
    const row = canvas.closest('tr');
    const changeRate = row?.dataset.change ?? '0';
    drawSpark(canvas, prices, changeRate);
  }

  /* ── IO — fetch candles only for rows currently in view ─ */
  let sparkObserver = null;
  function setupSparkObserver() {
    if (sparkObserver) sparkObserver.disconnect();
    sparkObserver = new IntersectionObserver((entries) => {
      const toFetch = [];
      entries.forEach(e => {
        if (e.isIntersecting) {
          const sym = e.target.dataset.sym;
          if (sym) toFetch.push(sym);
        }
      });
      if (toFetch.length) fetchSparkBatch(toFetch);
    }, { root: wrap, rootMargin: '120px' });
    wrap.querySelectorAll('canvas[data-sym]').forEach(c => sparkObserver.observe(c));
  }

  /* ── filter + render table ───────────────────────────── */
  function applyFilters() {
    let rows = allTickers.filter(t => {
      if (filterQuote !== 'ALL' && !t.symbol.endsWith('-' + filterQuote)) return false;
      if (filterSearch && !t.symbol.includes(filterSearch)) return false;
      if (filterMinVol > 0 && parseFloat(t.volValue) < filterMinVol) return false;
      return true;
    });

    rows.sort((a, b) => {
      let av = parseFloat(a[sortKey]) || 0;
      let bv = parseFloat(b[sortKey]) || 0;
      if (sortKey === 'symbol') { av = a.symbol; bv = b.symbol; }
      if (av < bv) return sortDir === 'asc' ? -1 :  1;
      if (av > bv) return sortDir === 'asc' ?  1 : -1;
      return 0;
    });

    if (!rows.length) {
      wrap.innerHTML = `<div class="kc-status">No pairs match the current filters.</div>`;
      return;
    }

    const thead = `<thead><tr>${COLS.map(c => {
      const cls = c.noSort ? 'spark-col' : '';
      return `<th class="${cls}" data-key="${c.key}" style="text-align:${c.align}">${c.label}${c.noSort ? '' : sortIcon(c.key)}</th>`;
    }).join('')}</tr></thead>`;

    const tbody = rows.map(t => {
      const cls = getClass(t.changeRate);
      const cached = sparkCache[t.symbol];
      const canvasHtml = `<canvas class="spark" data-sym="${t.symbol}" width="72" height="28"></canvas>`;
      return `<tr data-change="${t.changeRate}">
        <td>${t.symbol}</td>
        <td>${fmtPrice(t.last)}</td>
        <td class="${cls}">${fmtPct(t.changeRate)}</td>
        <td>${fmtVol(t.volValue)}</td>
        <td style="min-width:76px">${canvasHtml}</td>
      </tr>`;
    }).join('');

    wrap.innerHTML = `<table>${thead}<tbody>${tbody}</tbody></table>`;

    // Sort click handlers
    wrap.querySelectorAll('thead th:not(.spark-col)').forEach(th => {
      th.onclick = () => {
        const k = th.dataset.key;
        if (sortKey === k) sortDir = sortDir === 'desc' ? 'asc' : 'desc';
        else { sortKey = k; sortDir = k === 'symbol' ? 'asc' : 'desc'; }
        ctx.setState({ sortKey, sortDir });
        applyFilters();
      };
    });

    // Paint any already-cached sparklines immediately
    wrap.querySelectorAll('canvas[data-sym]').forEach(canvas => {
      const sym = canvas.dataset.sym;
      const prices = sparkCache[sym];
      if (Array.isArray(prices)) {
        const row = canvas.closest('tr');
        drawSpark(canvas, prices, row?.dataset.change ?? '0');
      }
    });

    // Set up intersection observer for lazy-loading the rest
    setupSparkObserver();
  }

  /* ── ticker poll ─────────────────────────────────────── */
  async function loadTickers() {
    try {
      const res = await ctx.data.http({
        url: 'https://api.kucoin.com/api/v1/market/allTickers',
        cacheSeconds: 30
      });
      if (res.status !== 200) {
        statusEl && (statusEl.textContent = `Error ${res.status}: ${res.text?.slice(0,80)}`);
        return;
      }
      const items = res.data?.data?.ticker;
      if (!items?.length) {
        wrap.innerHTML = `<div class="kc-status">No data returned.</div>`;
        return;
      }
      allTickers = items;
      refreshEl.textContent = 'Updated ' + new Date().toLocaleTimeString();
      applyFilters();
    } catch (e) {
      wrap.innerHTML = `<div class="kc-status">Failed to load: ${e.message}</div>`;
    }
  }

  await loadTickers();
  const timer = setInterval(loadTickers, 30000);
  ctx.onCleanup(() => {
    clearInterval(timer);
    if (sparkObserver) sparkObserver.disconnect();
  });
}
