export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Layout ────────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    font-family: system-ui, sans-serif;
    background: ${colors.background};
    color: ${colors.text};
    padding: 16px;
    box-sizing: border-box;
    height: 100%;
    display: flex;
    flex-direction: column;
    gap: 12px;
    overflow: auto;
  `;

  // Header
  const header = document.createElement('div');
  header.style.cssText = `display:flex;justify-content:space-between;align-items:center;flex-shrink:0`;
  header.innerHTML = `
    <div style="font-size:15px;font-weight:700;letter-spacing:.02em">BTC/USDT — Cross-Exchange Price Comparison</div>
    <div id="ts" style="font-size:11px;opacity:.5"></div>
  `;
  ctx.mount.appendChild(header);

  // Table container
  const tableWrap = document.createElement('div');
  tableWrap.style.cssText = `flex:1;overflow:auto;border-radius:8px;border:1px solid ${dark ? 'rgba(255,255,255,.08)' : 'rgba(0,0,0,.08)'}`;
  ctx.mount.appendChild(tableWrap);

  const table = document.createElement('table');
  table.style.cssText = `width:100%;border-collapse:collapse;font-size:13px`;

  const thead = document.createElement('thead');
  thead.innerHTML = `<tr>
    ${['Exchange','Last Price','Δ Median (bps)','vs Median','Status'].map((h,i) =>
      `<th style="text-align:${i===0?'left':'right'};padding:10px 14px;font-size:11px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;opacity:.55;border-bottom:1px solid ${dark?'rgba(255,255,255,.1)':'rgba(0,0,0,.1)'};">${h}</th>`
    ).join('')}
  </tr>`;
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  table.appendChild(tbody);
  tableWrap.appendChild(table);

  // Status row (loading)
  const statusRow = document.createElement('tr');
  statusRow.innerHTML = `<td colspan="5" style="text-align:center;padding:24px;opacity:.5">Loading prices…</td>`;
  tbody.appendChild(statusRow);

  // Footer legend
  const footer = document.createElement('div');
  footer.style.cssText = `font-size:11px;opacity:.4;text-align:right;flex-shrink:0`;
  footer.textContent = 'bps = basis points (price − median) / median × 10000';
  ctx.mount.appendChild(footer);

  // ── Venue definitions ─────────────────────────────────────────────────────
  const VENUES = [
    { id: 'kraken',  label: 'Kraken',  symbol: 'BTCUSDT',   provider: 'kraken'  },
    { id: 'okx',     label: 'OKX',     symbol: 'BTC-USDT',  provider: 'okx'     },
    { id: 'kucoin',  label: 'KuCoin',  symbol: 'BTC-USDT',  provider: 'kucoin'  },
    { id: 'bybit',   label: 'Bybit',   symbol: 'BTCUSDT',   provider: 'bybit'   },
    { id: 'ccxt-okx',label: 'OKX (CCXT)',   symbol: 'BTC/USDT', provider: 'ccxt', exchangeId: 'okx'   },
    { id: 'ccxt-bybit',label: 'Bybit (CCXT)', symbol: 'BTC/USDT', provider: 'ccxt', exchangeId: 'bybit' },
  ];

  // ── Fetch & render ────────────────────────────────────────────────────────
  async function fetchPrice(venue) {
    try {
      const opts = { symbol: venue.symbol, interval: '1m', limit: 1, provider: venue.provider };
      if (venue.exchangeId) opts.exchangeId = venue.exchangeId;
      const candles = await ctx.data.history(opts);
      if (!candles || candles.length === 0) return { ...venue, price: null, error: 'No data' };
      const last = candles[candles.length - 1];
      return { ...venue, price: last.close, time: last.time, error: null };
    } catch (e) {
      return { ...venue, price: null, error: e?.message || 'Error' };
    }
  }

  function median(arr) {
    const s = [...arr].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 === 0 ? (s[m - 1] + s[m]) / 2 : s[m];
  }

  function fmt(n) {
    return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function renderTable(results) {
    const prices = results.filter(r => r.price !== null).map(r => r.price);
    const med = prices.length > 0 ? median(prices) : null;

    // find highest/lowest among valid
    let maxPrice = -Infinity, minPrice = Infinity;
    prices.forEach(p => { if (p > maxPrice) maxPrice = p; if (p < minPrice) minPrice = p; });

    tbody.innerHTML = '';

    results.forEach((r, i) => {
      const tr = document.createElement('tr');
      const rowBg = i % 2 === 0
        ? (dark ? 'rgba(255,255,255,.02)' : 'rgba(0,0,0,.02)')
        : 'transparent';
      tr.style.cssText = `background:${rowBg};transition:background .15s`;
      tr.onmouseenter = () => { tr.style.background = dark ? 'rgba(255,255,255,.06)' : 'rgba(0,0,0,.05)' };
      tr.onmouseleave = () => { tr.style.background = rowBg };

      let bps = null, bpsStr = '—', barHtml = '', statusHtml = '', priceStr = '—';

      if (r.error) {
        statusHtml = `<span style="color:${colors.down};font-size:11px">${r.error}</span>`;
      } else if (r.price !== null && med !== null) {
        bps = ((r.price - med) / med) * 10000;
        priceStr = `$${fmt(r.price)}`;
        bpsStr = (bps >= 0 ? '+' : '') + bps.toFixed(2);

        const isHigh = r.price === maxPrice && prices.length > 1;
        const isLow  = r.price === minPrice && prices.length > 1;
        const bpsColor = bps > 0.5 ? colors.up : bps < -0.5 ? colors.down : colors.text;

        // mini bar width ±50bps max
        const pct = Math.min(Math.abs(bps) / 50, 1) * 100;
        const barColor = bps >= 0 ? colors.up : colors.down;
        barHtml = `
          <div style="display:flex;align-items:center;justify-content:flex-end;gap:6px">
            <div style="width:60px;height:8px;border-radius:4px;background:${dark?'rgba(255,255,255,.08)':'rgba(0,0,0,.08)'}">
              <div style="height:100%;width:${pct}%;border-radius:4px;background:${barColor};
                ${bps<0 ? 'margin-left:auto;' : ''}"></div>
            </div>
            <span style="color:${bpsColor};min-width:56px;text-align:right;font-variant-numeric:tabular-nums">${bpsStr}</span>
          </div>`;

        if (isHigh)  statusHtml = `<span style="background:${colors.up};color:#fff;padding:2px 7px;border-radius:20px;font-size:10px;font-weight:700">HIGHEST</span>`;
        else if (isLow) statusHtml = `<span style="background:${colors.down};color:#fff;padding:2px 7px;border-radius:20px;font-size:10px;font-weight:700">LOWEST</span>`;
        else statusHtml = `<span style="opacity:.3;font-size:11px">—</span>`;
      } else if (r.price !== null) {
        priceStr = `$${fmt(r.price)}`;
      }

      tr.innerHTML = `
        <td style="padding:11px 14px;font-weight:600">${r.label}</td>
        <td style="padding:11px 14px;text-align:right;font-variant-numeric:tabular-nums;font-size:14px;font-weight:500">${priceStr}</td>
        <td style="padding:11px 14px;text-align:right">${barHtml || `<span style="opacity:.3">—</span>`}</td>
        <td style="padding:11px 14px;text-align:right;opacity:.45;font-size:12px;font-variant-numeric:tabular-nums">${med !== null && r.price !== null ? '$' + fmt(med) : '—'}</td>
        <td style="padding:11px 14px;text-align:right">${statusHtml}</td>
      `;
      tbody.appendChild(tr);
    });

    // Median summary row
    if (med !== null) {
      const summaryRow = document.createElement('tr');
      summaryRow.style.cssText = `border-top:2px solid ${dark?'rgba(255,255,255,.12)':'rgba(0,0,0,.12)'}`;
      summaryRow.innerHTML = `
        <td style="padding:10px 14px;font-size:11px;opacity:.5;font-weight:600">CROSS-VENUE MEDIAN</td>
        <td style="padding:10px 14px;text-align:right;font-variant-numeric:tabular-nums;font-weight:700;font-size:14px">$${fmt(med)}</td>
        <td colspan="3" style="padding:10px 14px;text-align:right;font-size:11px;opacity:.4">${prices.length} of ${results.length} venues live</td>
      `;
      tbody.appendChild(summaryRow);
    }

    // timestamp
    const ts = ctx.mount.querySelector('#ts');
    if (ts) ts.textContent = 'Updated ' + new Date().toLocaleTimeString();
  }

  async function refresh() {
    const results = await Promise.all(VENUES.map(fetchPrice));
    renderTable(results);
  }

  // Initial render
  await refresh();

  // Poll every 15 s
  const timer = setInterval(refresh, 15000);
  ctx.onCleanup(() => clearInterval(timer));

  ctx.onThemeChange(() => {
    ctx.mount.style.background = ctx.theme.colors.background;
    ctx.mount.style.color = ctx.theme.colors.text;
    refresh();
  });
}
