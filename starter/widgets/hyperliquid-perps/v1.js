export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // --- Loading state ---
  ctx.mount.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;height:100%;color:${colors.text};font-family:sans-serif;font-size:14px;opacity:.6">Loading Hyperliquid markets…</div>`;

  const HL = 'https://api.hyperliquid.xyz/info';

  async function hlPost(body) {
    const res = await ctx.data.http({
      url: HL,
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
      cacheSeconds: 15,
    });
    if (res.status !== 200) throw new Error(`Hyperliquid API ${res.status}`);
    return res.data;
  }

  let sortCol = 'oi';
  let sortDir = -1; // descending by default

  async function loadAndRender() {
    try {
      // Fetch meta (coin info, including oracle prices) and market data (marks, funding, OI) in parallel
      const [metaAndCtx, allMids] = await Promise.all([
        hlPost({ type: 'metaAndAssetCtxs' }),
        hlPost({ type: 'allMids' }),
      ]);

      const universe = metaAndCtx[0].universe; // array of { name, szDecimals, ... }
      const assetCtxs = metaAndCtx[1];          // parallel array of per-asset context

      // allMids is an object { coin: midPrice }
      const mids = allMids;

      // Build rows
      const rows = universe.map((asset, i) => {
        const ctx2 = assetCtxs[i] || {};
        const coin = asset.name;
        const markPx = parseFloat(ctx2.markPx || 0);
        const midPx  = parseFloat(mids[coin] || markPx);
        const oraclePx = parseFloat(ctx2.oraclePx || 0);
        const prevDayPx = parseFloat(ctx2.prevDayPx || 0);
        const funding = parseFloat(ctx2.funding || 0);
        const oi = parseFloat(ctx2.openInterest || 0);
        const change24h = prevDayPx > 0 ? (markPx - prevDayPx) / prevDayPx : 0;
        const premium = oraclePx > 0 ? (markPx - oraclePx) / oraclePx : 0;
        return { coin, markPx, midPx, oraclePx, prevDayPx, funding, oi, change24h, premium };
      }).filter(r => r.markPx > 0);

      renderTable(rows);
    } catch (e) {
      ctx.mount.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;height:100%;color:${colors.down};font-family:sans-serif;font-size:13px;padding:16px;text-align:center">Error: ${e.message}</div>`;
    }
  }

  function sortRows(rows) {
    return [...rows].sort((a, b) => {
      let av = a[sortCol], bv = b[sortCol];
      if (typeof av === 'string') av = av.toLowerCase(), bv = bv.toLowerCase();
      return sortDir * (av > bv ? 1 : av < bv ? -1 : 0);
    });
  }

  let lastRows = [];

  function renderTable(rows) {
    lastRows = rows;
    const sorted = sortRows(rows);

    const { colors: c, dark: dk } = ctx.theme;

    const fmt = (n, dec = 2) => {
      if (!isFinite(n) || n === 0) return '—';
      if (Math.abs(n) >= 1e9) return (n / 1e9).toFixed(2) + 'B';
      if (Math.abs(n) >= 1e6) return (n / 1e6).toFixed(2) + 'M';
      if (Math.abs(n) >= 1e3) return (n / 1e3).toFixed(2) + 'K';
      return n.toFixed(dec);
    };

    const fmtPx = (n) => {
      if (!isFinite(n) || n === 0) return '—';
      if (n >= 1000) return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      if (n >= 1) return n.toFixed(4);
      return n.toPrecision(4);
    };

    const fmtPct = (n) => {
      if (!isFinite(n)) return '—';
      const sign = n > 0 ? '+' : '';
      return sign + (n * 100).toFixed(4) + '%';
    };

    const fmtChange = (n) => {
      if (!isFinite(n)) return '—';
      const sign = n > 0 ? '+' : '';
      return sign + (n * 100).toFixed(2) + '%';
    };

    const colColor = (n, neutral = false) => {
      if (!isFinite(n) || n === 0 || neutral) return c.text;
      return n > 0 ? c.up : c.down;
    };

    const cols = [
      { key: 'coin',      label: 'Coin',         align: 'left'  },
      { key: 'markPx',    label: 'Mark Price',    align: 'right' },
      { key: 'change24h', label: '24h Change',    align: 'right' },
      { key: 'funding',   label: 'Funding Rate',  align: 'right' },
      { key: 'oi',        label: 'Open Interest', align: 'right' },
      { key: 'premium',   label: 'Premium',       align: 'right' },
    ];

    const bg = dk ? '#0f1117' : '#f5f6fa';
    const cardBg = dk ? '#181c27' : '#ffffff';
    const headerBg = dk ? '#1e2330' : '#eef0f6';
    const borderCol = dk ? '#2a3045' : '#dde1ee';
    const mutedText = dk ? '#6b7594' : '#8891b0';
    const rowHover = dk ? '#1e2538' : '#f0f3ff';

    const thStyle = (col) => `
      padding:10px 14px;
      text-align:${col.align};
      font-size:11px;
      font-weight:600;
      text-transform:uppercase;
      letter-spacing:.05em;
      color:${mutedText};
      cursor:pointer;
      white-space:nowrap;
      user-select:none;
      background:${headerBg};
      border-bottom:1px solid ${borderCol};
      position:sticky;top:0;z-index:2;
    `;

    const tdStyle = (align, color = c.text) => `
      padding:9px 14px;
      text-align:${align};
      font-size:13px;
      color:${color};
      white-space:nowrap;
      border-bottom:1px solid ${borderCol};
      font-variant-numeric:tabular-nums;
    `;

    const arrow = (col) => {
      if (sortCol !== col.key) return `<span style="opacity:.3;margin-left:4px">↕</span>`;
      return sortDir === 1
        ? `<span style="margin-left:4px">↑</span>`
        : `<span style="margin-left:4px">↓</span>`;
    };

    const headerHtml = cols.map(col =>
      `<th style="${thStyle(col)}" data-col="${col.key}">${col.label}${arrow(col)}</th>`
    ).join('');

    const rowsHtml = sorted.map(r => {
      const changePct = fmtChange(r.change24h);
      const changeColor = colColor(r.change24h);
      const fundingColor = colColor(r.funding);
      const premiumColor = colColor(r.premium);

      // OI in USD (OI is in coins, multiply by mark price)
      const oiUsd = r.oi * r.markPx;
      const oiStr = fmt(oiUsd, 2);
      const oiColor = c.text;

      const fundingAnn = r.funding * 24 * 365;

      const coinBadge = `<span style="
        display:inline-block;
        background:${dk ? '#252d42' : '#eef0fb'};
        color:${c.accent || '#6c7de8'};
        border-radius:4px;
        padding:2px 7px;
        font-size:11px;
        font-weight:700;
        letter-spacing:.03em;
      ">${r.coin}</span>`;

      return `<tr class="hl-row" style="transition:background .1s">
        <td style="${tdStyle('left')}">${coinBadge}</td>
        <td style="${tdStyle('right')}">${fmtPx(r.markPx)}</td>
        <td style="${tdStyle('right', changeColor)}">${changePct}</td>
        <td style="${tdStyle('right', fundingColor)}" title="Annualised: ${fmtPct(fundingAnn)}">${fmtPct(r.funding)}</td>
        <td style="${tdStyle('right', oiColor)}">$${oiStr}</td>
        <td style="${tdStyle('right', premiumColor)}">${fmtPct(r.premium)}</td>
      </tr>`;
    }).join('');

    ctx.mount.innerHTML = `
      <div style="
        height:100%;
        display:flex;
        flex-direction:column;
        background:${bg};
        font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;
        overflow:hidden;
      ">
        <div style="
          padding:12px 16px 8px;
          background:${cardBg};
          border-bottom:1px solid ${borderCol};
          display:flex;
          align-items:center;
          gap:12px;
          flex-shrink:0;
        ">
          <div style="display:flex;align-items:center;gap:8px">
            <svg width="22" height="22" viewBox="0 0 100 100" fill="none">
              <circle cx="50" cy="50" r="50" fill="#00b4d8"/>
              <path d="M25 70 L50 30 L75 70" stroke="white" stroke-width="8" stroke-linejoin="round" fill="none"/>
            </svg>
            <span style="font-weight:700;font-size:16px;color:${c.text}">Hyperliquid Perps</span>
          </div>
          <span style="font-size:12px;color:${mutedText};margin-left:auto">${sorted.length} markets · sorted by ${cols.find(x=>x.key===sortCol)?.label}</span>
          <button id="hl-refresh" style="
            background:${dk?'#252d42':'#eef0fb'};
            border:none;
            border-radius:6px;
            padding:5px 11px;
            font-size:12px;
            cursor:pointer;
            color:${c.text};
          ">↻ Refresh</button>
        </div>
        <div style="overflow-y:auto;flex:1;min-height:0">
          <table style="width:100%;border-collapse:collapse">
            <thead><tr>${headerHtml}</tr></thead>
            <tbody id="hl-tbody">${rowsHtml}</tbody>
          </table>
        </div>
        <div style="
          padding:6px 16px;
          font-size:11px;
          color:${mutedText};
          background:${cardBg};
          border-top:1px solid ${borderCol};
          flex-shrink:0;
        ">
          Funding rate per 8h · Premium = (Mark − Oracle) / Oracle · OI in USD · Updates every 15s
        </div>
      </div>
    `;

    // Row hover effect
    ctx.mount.querySelectorAll('.hl-row').forEach(row => {
      row.addEventListener('mouseenter', () => row.style.background = rowHover);
      row.addEventListener('mouseleave', () => row.style.background = '');
    });

    // Sort header clicks
    ctx.mount.querySelectorAll('th[data-col]').forEach(th => {
      th.addEventListener('click', () => {
        const col = th.dataset.col;
        if (sortCol === col) {
          sortDir *= -1;
        } else {
          sortCol = col;
          sortDir = col === 'coin' ? 1 : -1;
        }
        renderTable(lastRows);
      });
    });

    // Refresh button
    const refreshBtn = ctx.mount.querySelector('#hl-refresh');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', () => {
        refreshBtn.textContent = '↻ Refreshing…';
        loadAndRender();
      });
    }
  }

  // Initial load
  await loadAndRender();

  // Auto-refresh every 15s
  const timer = setInterval(loadAndRender, 15000);
  ctx.onCleanup(() => clearInterval(timer));

  // Theme change
  ctx.onThemeChange(() => renderTable(lastRows));
}
