export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // Restore persisted filter state
  const saved = ctx.state;
  let quote = saved.quote ?? 'USDT';
  let minVol = saved.minVol ?? 500000;
  let search = saved.search ?? '';
  let sortKey = saved.sortKey ?? 'changeRate';
  let sortDir = saved.sortDir ?? -1; // -1 = desc

  // ── DOM ──────────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    display:flex; flex-direction:column; height:100%; overflow:hidden;
    background:${colors.background}; color:${colors.text}; font-family:sans-serif;
    box-sizing:border-box;
  `;

  // Toolbar
  const toolbar = document.createElement('div');
  toolbar.style.cssText = `
    display:flex; flex-wrap:wrap; gap:8px; align-items:center;
    padding:10px 12px; border-bottom:1px solid ${colors.grid}; flex-shrink:0;
  `;

  // Quote currency pills
  const quotes = ['ALL', 'USDT', 'USDC', 'BTC'];
  const pillWrap = document.createElement('div');
  pillWrap.style.cssText = 'display:flex; gap:4px;';
  const pills = {};
  quotes.forEach(q => {
    const p = document.createElement('button');
    p.textContent = q;
    p.dataset.q = q;
    p.style.cssText = `
      padding:4px 10px; border-radius:16px; border:1px solid ${colors.grid};
      cursor:pointer; font-size:12px; font-weight:600;
      background:${quote === q ? colors.accent : 'transparent'};
      color:${quote === q ? '#fff' : colors.text};
      transition:background .15s;
    `;
    p.onclick = () => {
      quote = q;
      ctx.setState({ quote });
      updatePills();
      render_table();
    };
    pills[q] = p;
    pillWrap.appendChild(p);
  });

  function updatePills() {
    quotes.forEach(q => {
      pills[q].style.background = quote === q ? colors.accent : 'transparent';
      pills[q].style.color = quote === q ? '#fff' : colors.text;
    });
  }

  // Min volume selector
  const volLabel = document.createElement('label');
  volLabel.style.cssText = 'display:flex; align-items:center; gap:6px; font-size:12px; color:'+colors.text+'; white-space:nowrap;';
  volLabel.textContent = 'Min Vol:';
  const volSel = document.createElement('select');
  volSel.style.cssText = `
    padding:4px 8px; border-radius:8px; border:1px solid ${colors.grid};
    background:${colors.background}; color:${colors.text}; font-size:12px; cursor:pointer;
  `;
  const volOptions = [
    { label: 'Any', value: 0 },
    { label: '10K', value: 10_000 },
    { label: '100K', value: 100_000 },
    { label: '500K', value: 500_000 },
    { label: '1M', value: 1_000_000 },
    { label: '5M', value: 5_000_000 },
    { label: '10M', value: 10_000_000 },
  ];
  volOptions.forEach(o => {
    const opt = document.createElement('option');
    opt.value = o.value;
    opt.textContent = o.label;
    if (o.value === minVol) opt.selected = true;
    volSel.appendChild(opt);
  });
  volSel.onchange = () => {
    minVol = Number(volSel.value);
    ctx.setState({ minVol });
    render_table();
  };
  volLabel.appendChild(volSel);

  // Search box
  const searchBox = document.createElement('input');
  searchBox.type = 'text';
  searchBox.placeholder = 'Search symbol…';
  searchBox.value = search;
  searchBox.style.cssText = `
    padding:4px 10px; border-radius:8px; border:1px solid ${colors.grid};
    background:${colors.background}; color:${colors.text}; font-size:12px;
    outline:none; width:130px; margin-left:auto;
  `;
  searchBox.oninput = () => {
    search = searchBox.value.trim().toUpperCase();
    ctx.setState({ search: searchBox.value.trim() });
    render_table();
  };

  // Refresh indicator
  const refreshEl = document.createElement('span');
  refreshEl.style.cssText = 'font-size:11px; color:'+colors.grid+'; white-space:nowrap;';
  refreshEl.textContent = '…';

  toolbar.append(pillWrap, volLabel, searchBox, refreshEl);

  // Table wrapper
  const tableWrap = document.createElement('div');
  tableWrap.style.cssText = 'flex:1; overflow-y:auto;';

  // Table
  const table = document.createElement('table');
  table.style.cssText = `
    width:100%; border-collapse:collapse; font-size:13px; table-layout:fixed;
  `;

  // Thead
  const thead = document.createElement('thead');
  const headerRow = document.createElement('tr');
  headerRow.style.cssText = `
    position:sticky; top:0; background:${colors.background};
    border-bottom:2px solid ${colors.grid};
  `;
  const cols = [
    { key: 'symbol',     label: 'Symbol',   align: 'left',  width: '28%' },
    { key: 'last',       label: 'Last Price', align: 'right', width: '22%' },
    { key: 'changeRate', label: '24h %',    align: 'right', width: '18%' },
    { key: 'volValue',   label: '24h Vol',  align: 'right', width: '32%' },
  ];
  cols.forEach(col => {
    const th = document.createElement('th');
    th.textContent = col.label + (sortKey === col.key ? (sortDir > 0 ? ' ↑' : ' ↓') : '');
    th.style.cssText = `
      padding:8px 12px; text-align:${col.align}; width:${col.width};
      cursor:pointer; user-select:none; font-size:12px; font-weight:700;
      color:${colors.text}; white-space:nowrap;
    `;
    th.onclick = () => {
      if (sortKey === col.key) sortDir *= -1; else { sortKey = col.key; sortDir = col.key === 'symbol' ? 1 : -1; }
      ctx.setState({ sortKey, sortDir });
      updateHeaders();
      render_table();
    };
    headerRow.appendChild(th);
    th._col = col;
  });
  thead.appendChild(headerRow);
  table.appendChild(thead);

  function updateHeaders() {
    Array.from(headerRow.children).forEach((th, i) => {
      const col = cols[i];
      th.textContent = col.label + (sortKey === col.key ? (sortDir > 0 ? ' ↑' : ' ↓') : '');
    });
  }

  const tbody = document.createElement('tbody');
  table.appendChild(tbody);
  tableWrap.appendChild(table);
  ctx.mount.append(toolbar, tableWrap);

  // ── Data ─────────────────────────────────────────────────────────────────
  let allTickers = [];

  function fmtPrice(v) {
    const n = parseFloat(v);
    if (isNaN(n)) return '—';
    if (n >= 1000) return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
    if (n >= 1)    return n.toFixed(4);
    if (n >= 0.01) return n.toFixed(6);
    return n.toPrecision(4);
  }

  function fmtVol(v) {
    const n = parseFloat(v);
    if (isNaN(n)) return '—';
    if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return n.toFixed(0);
  }

  function render_table() {
    const sq = search.toUpperCase();
    let rows = allTickers.filter(t => {
      const sym = (t.symbol || '').replace('-', '');
      // quote filter
      if (quote !== 'ALL') {
        const parts = (t.symbol || '').split('-');
        if (parts[1] !== quote) return false;
      }
      // volume filter
      if (minVol > 0 && parseFloat(t.volValue) < minVol) return false;
      // search
      if (sq && !sym.includes(sq) && !(t.symbol || '').toUpperCase().includes(sq)) return false;
      return true;
    });

    // sort
    rows.sort((a, b) => {
      let av = a[sortKey], bv = b[sortKey];
      if (sortKey === 'symbol') return sortDir * av.localeCompare(bv);
      av = parseFloat(av) || 0;
      bv = parseFloat(bv) || 0;
      return sortDir * (bv - av);
    });

    tbody.innerHTML = '';

    if (rows.length === 0) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 4;
      td.textContent = 'No pairs match your filters.';
      td.style.cssText = 'text-align:center; padding:32px; color:'+colors.grid+';';
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }

    rows.forEach((t, i) => {
      const tr = document.createElement('tr');
      tr.style.cssText = `
        border-bottom:1px solid ${colors.grid};
        background:${i % 2 === 0 ? 'transparent' : (dark ? 'rgba(255,255,255,.03)' : 'rgba(0,0,0,.02)')};
      `;
      tr.onmouseenter = () => tr.style.background = dark ? 'rgba(255,255,255,.07)' : 'rgba(0,0,0,.05)';
      tr.onmouseleave = () => tr.style.background = i % 2 === 0 ? 'transparent' : (dark ? 'rgba(255,255,255,.03)' : 'rgba(0,0,0,.02)');

      const chg = parseFloat(t.changeRate) || 0;
      const chgColor = chg > 0 ? colors.up : chg < 0 ? colors.down : colors.text;
      const chgSign = chg > 0 ? '+' : '';

      const cells = [
        { text: t.symbol, align: 'left',  style: 'font-weight:600;' },
        { text: fmtPrice(t.last), align: 'right', style: '' },
        { text: chgSign + (chg * 100).toFixed(2) + '%', align: 'right', style: `color:${chgColor}; font-weight:600;` },
        { text: fmtVol(t.volValue), align: 'right', style: 'color:'+colors.text+';' },
      ];

      cells.forEach(c => {
        const td = document.createElement('td');
        td.textContent = c.text;
        td.style.cssText = `padding:7px 12px; text-align:${c.align}; ${c.style}`;
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
  }

  // ── Fetch ─────────────────────────────────────────────────────────────────
  // Show loading state
  tbody.innerHTML = '';
  const loadTr = document.createElement('tr');
  const loadTd = document.createElement('td');
  loadTd.colSpan = 4;
  loadTd.textContent = 'Loading tickers…';
  loadTd.style.cssText = 'text-align:center; padding:32px; color:'+colors.grid+';';
  loadTr.appendChild(loadTd);
  tbody.appendChild(loadTr);

  async function fetchTickers() {
    const res = await ctx.data.http({ url: 'https://api.kucoin.com/api/v1/market/allTickers', cacheSeconds: 30 });
    if (res.status !== 200) {
      tbody.innerHTML = '';
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 4;
      td.textContent = `Error ${res.status}: could not load tickers.`;
      td.style.cssText = 'text-align:center; padding:32px; color:'+colors.down+';';
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }
    allTickers = (res.data?.data?.ticker ?? []).filter(t => t.last && parseFloat(t.last) > 0);
    const ts = res.data?.data?.time ? new Date(res.data.data.time).toLocaleTimeString() : new Date().toLocaleTimeString();
    refreshEl.textContent = `Updated ${ts} · ${allTickers.length} pairs`;
    render_table();
  }

  await fetchTickers();

  const interval = setInterval(fetchTickers, 30_000);
  ctx.onCleanup(() => clearInterval(interval));
}
