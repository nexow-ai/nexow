export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Layout ────────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    display:flex; flex-direction:column; height:100%;
    background:${colors.background}; color:${colors.text};
    font-family:system-ui,sans-serif; overflow:hidden;
  `;

  // Header bar
  const header = document.createElement('div');
  header.style.cssText = `
    display:flex; align-items:center; gap:8px; padding:10px 14px 8px;
    flex-shrink:0; border-bottom:1px solid ${colors.grid};
  `;
  header.innerHTML = `
    <span style="font-weight:700;font-size:15px;flex:1">KuCoin Spot Screener</span>
  `;

  // Controls row
  const controls = document.createElement('div');
  controls.style.cssText = `
    display:flex; align-items:center; gap:8px; padding:6px 14px;
    flex-shrink:0; border-bottom:1px solid ${colors.grid};
  `;

  // Search input
  const searchInput = document.createElement('input');
  searchInput.placeholder = 'Filter symbol…';
  searchInput.style.cssText = `
    background:${dark ? '#ffffff18' : '#00000010'}; border:1px solid ${colors.grid};
    color:${colors.text}; border-radius:6px; padding:4px 10px; font-size:13px;
    width:140px; outline:none;
  `;

  // Quote filter
  const quoteSelect = document.createElement('select');
  quoteSelect.style.cssText = `
    background:${dark ? '#ffffff18' : '#00000010'}; border:1px solid ${colors.grid};
    color:${colors.text}; border-radius:6px; padding:4px 8px; font-size:13px; outline:none;
  `;
  ['All quotes','USDT','USDC','BTC','ETH','KCS','BRL'].forEach(q => {
    const o = document.createElement('option');
    o.value = q === 'All quotes' ? '' : q;
    o.textContent = q;
    quoteSelect.appendChild(o);
  });

  // Sort selector
  const sortSelect = document.createElement('select');
  sortSelect.style.cssText = quoteSelect.style.cssText;
  [
    ['change_desc','% Change ↓'],
    ['change_asc','% Change ↑'],
    ['vol_desc','Volume ↓'],
    ['vol_asc','Volume ↑'],
    ['price_desc','Price ↓'],
    ['price_asc','Price ↑'],
  ].forEach(([v,t]) => {
    const o = document.createElement('option'); o.value=v; o.textContent=t;
    sortSelect.appendChild(o);
  });

  // Refresh button
  const refreshBtn = document.createElement('button');
  refreshBtn.textContent = '↻ Refresh';
  refreshBtn.style.cssText = `
    background:${colors.accent}22; border:1px solid ${colors.accent}55;
    color:${colors.accent}; border-radius:6px; padding:4px 12px;
    font-size:13px; cursor:pointer; margin-left:auto;
  `;

  // Count label
  const countLabel = document.createElement('span');
  countLabel.style.cssText = `font-size:12px; color:${colors.text}99;`;

  controls.append(searchInput, quoteSelect, sortSelect, refreshBtn, countLabel);

  // Table wrapper
  const tableWrap = document.createElement('div');
  tableWrap.style.cssText = `flex:1; overflow-y:auto; overflow-x:hidden;`;

  const table = document.createElement('table');
  table.style.cssText = `
    width:100%; border-collapse:collapse; font-size:13px; table-layout:fixed;
  `;

  // Thead
  const thead = document.createElement('thead');
  thead.innerHTML = `
    <tr style="position:sticky;top:0;background:${colors.background};z-index:1;border-bottom:2px solid ${colors.grid}">
      <th style="padding:7px 14px;text-align:left;font-weight:600;color:${colors.text}99;width:130px">Symbol</th>
      <th style="padding:7px 10px;text-align:right;font-weight:600;color:${colors.text}99;width:110px">Last Price</th>
      <th style="padding:7px 10px;text-align:right;font-weight:600;color:${colors.text}99;width:100px">24h Change</th>
      <th style="padding:7px 14px 7px 10px;text-align:right;font-weight:600;color:${colors.text}99">24h Vol (quote)</th>
    </tr>`;
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  table.appendChild(tbody);
  tableWrap.appendChild(table);

  ctx.mount.append(header, controls, tableWrap);

  // ── State ─────────────────────────────────────────────────────────────────
  let allTickers = [];
  let filterText = '';
  let filterQuote = '';
  let sortKey = 'change_desc';
  let loading = true;

  // ── Render table ──────────────────────────────────────────────────────────
  function renderTable() {
    let rows = allTickers;

    if (filterQuote) {
      rows = rows.filter(t => t.symbol.endsWith('-' + filterQuote));
    }
    if (filterText) {
      const q = filterText.toUpperCase();
      rows = rows.filter(t => t.symbol.includes(q));
    }

    rows = [...rows].sort((a, b) => {
      switch (sortKey) {
        case 'change_desc': return b.changeRate - a.changeRate;
        case 'change_asc':  return a.changeRate - b.changeRate;
        case 'vol_desc':    return b.volValue - a.volValue;
        case 'vol_asc':     return a.volValue - b.volValue;
        case 'price_desc':  return b.last - a.last;
        case 'price_asc':   return a.last - b.last;
        default: return 0;
      }
    });

    countLabel.textContent = `${rows.length} pair${rows.length !== 1 ? 's' : ''}`;

    tbody.innerHTML = '';
    rows.forEach((t, i) => {
      const pct = t.changeRate * 100;
      const pos = pct >= 0;
      const color = pct === 0 ? colors.text : pos ? colors.up : colors.down;
      const bg = i % 2 === 0 ? 'transparent' : (dark ? '#ffffff05' : '#00000005');

      const tr = document.createElement('tr');
      tr.style.cssText = `background:${bg}; border-bottom:1px solid ${colors.grid}33;`;
      tr.innerHTML = `
        <td style="padding:7px 14px;font-weight:600;font-size:13px;letter-spacing:0.2px">${t.symbol}</td>
        <td style="padding:7px 10px;text-align:right;font-variant-numeric:tabular-nums">${formatPrice(t.last)}</td>
        <td style="padding:7px 10px;text-align:right;color:${color};font-weight:600;font-variant-numeric:tabular-nums">
          ${pos ? '+' : ''}${pct.toFixed(2)}%
        </td>
        <td style="padding:7px 14px 7px 10px;text-align:right;color:${colors.text}cc;font-variant-numeric:tabular-nums">
          ${formatVol(t.volValue)}
        </td>`;
      tbody.appendChild(tr);
    });

    if (rows.length === 0 && !loading) {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td colspan="4" style="padding:32px;text-align:center;color:${colors.text}55">
        No pairs match the current filter</td>`;
      tbody.appendChild(tr);
    }
  }

  function formatPrice(n) {
    const v = parseFloat(n);
    if (isNaN(v)) return '—';
    if (v >= 1000) return v.toLocaleString('en-US', { maximumFractionDigits: 2 });
    if (v >= 1)    return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
    if (v >= 0.01) return v.toPrecision(4);
    return v.toPrecision(3);
  }

  function formatVol(n) {
    const v = parseFloat(n);
    if (isNaN(v)) return '—';
    if (v >= 1e9)  return (v / 1e9).toFixed(2) + 'B';
    if (v >= 1e6)  return (v / 1e6).toFixed(2) + 'M';
    if (v >= 1e3)  return (v / 1e3).toFixed(1) + 'K';
    return v.toFixed(2);
  }

  // ── Loading placeholder ───────────────────────────────────────────────────
  function showLoading() {
    tbody.innerHTML = `<tr><td colspan="4" style="padding:40px;text-align:center;color:${colors.text}66">
      Loading tickers…</td></tr>`;
    countLabel.textContent = '';
  }

  // ── Fetch ─────────────────────────────────────────────────────────────────
  async function fetchTickers() {
    loading = true;
    showLoading();
    try {
      const res = await ctx.data.http({
        url: 'https://api.kucoin.com/api/v1/market/allTickers',
        cacheSeconds: 20,
      });
      if (res.status !== 200) {
        tbody.innerHTML = `<tr><td colspan="4" style="padding:40px;text-align:center;color:${colors.down}">
          Error ${res.status}: ${res.text?.slice(0,120) ?? 'failed to load'}</td></tr>`;
        return;
      }
      const raw = res.data?.data?.ticker ?? [];
      allTickers = raw.map(t => ({
        symbol:     t.symbol,
        last:       parseFloat(t.last)       || 0,
        changeRate: parseFloat(t.changeRate) || 0,
        volValue:   parseFloat(t.volValue)   || 0,
      })).filter(t => t.last > 0);
      loading = false;
      renderTable();
    } catch (e) {
      tbody.innerHTML = `<tr><td colspan="4" style="padding:40px;text-align:center;color:${colors.down}">
        ${e.message}</td></tr>`;
    }
  }

  // ── Wire controls ─────────────────────────────────────────────────────────
  searchInput.addEventListener('input', () => {
    filterText = searchInput.value.trim();
    renderTable();
  });
  quoteSelect.addEventListener('change', () => {
    filterQuote = quoteSelect.value;
    renderTable();
  });
  sortSelect.addEventListener('change', () => {
    sortKey = sortSelect.value;
    renderTable();
  });
  refreshBtn.addEventListener('click', fetchTickers);

  // Auto-refresh every 30 s
  const interval = setInterval(fetchTickers, 30_000);
  ctx.onCleanup(() => clearInterval(interval));

  // Initial load
  showLoading();
  await fetchTickers();
}
