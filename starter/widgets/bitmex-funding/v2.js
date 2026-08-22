export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── persisted sort state ──────────────────────────────────────────────────
  const SORT_OPTIONS = ['rate', 'annRate', 'vol24h'];
  let sortKey  = SORT_OPTIONS.includes(ctx.state.sortKey)  ? ctx.state.sortKey  : 'annRate';
  let sortDir  = ctx.state.sortDir === 1 ? 1 : -1;

  // ── DOM skeleton ──────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};display:flex;flex-direction:column;height:100%;overflow:hidden;`;

  // — top banner: countdown + refresh
  const banner = document.createElement('div');
  banner.style.cssText = `display:flex;align-items:center;justify-content:space-between;padding:8px 14px 6px;flex-shrink:0;border-bottom:1px solid ${colors.grid};`;

  const countdownEl = document.createElement('div');
  countdownEl.style.cssText = `font-size:13px;font-weight:600;letter-spacing:.02em;`;

  const metaEl = document.createElement('div');
  metaEl.style.cssText = `font-size:11px;opacity:.55;display:flex;align-items:center;gap:10px;`;

  const refreshBtn = document.createElement('button');
  refreshBtn.textContent = '↻';
  refreshBtn.style.cssText = `background:none;border:1px solid ${colors.grid};color:${colors.text};border-radius:4px;padding:2px 7px;cursor:pointer;font-size:13px;`;

  banner.appendChild(countdownEl);
  banner.appendChild(metaEl);
  metaEl.appendChild(document.createTextNode('Refreshes every 30s'));
  metaEl.appendChild(refreshBtn);
  ctx.mount.appendChild(banner);

  // — sort pills
  const pillRow = document.createElement('div');
  pillRow.style.cssText = `display:flex;gap:6px;padding:7px 14px 6px;flex-shrink:0;border-bottom:1px solid ${colors.grid};align-items:center;`;
  const pillLabel = document.createElement('span');
  pillLabel.textContent = 'Sort by:';
  pillLabel.style.cssText = `font-size:11px;opacity:.55;margin-right:2px;`;
  pillRow.appendChild(pillLabel);

  const PILL_LABELS = { rate:'Funding Rate', annRate:'Ann. Rate', vol24h:'24h Volume' };
  const pills = {};
  for (const key of SORT_OPTIONS) {
    const p = document.createElement('button');
    p.dataset.key = key;
    p.textContent = PILL_LABELS[key];
    p.style.cssText = `border:1px solid ${colors.grid};background:none;color:${colors.text};border-radius:12px;padding:3px 11px;font-size:11px;cursor:pointer;transition:all .15s;`;
    p.addEventListener('click', () => {
      if (sortKey === key) { sortDir *= -1; }
      else { sortKey = key; sortDir = -1; }
      ctx.setState({ sortKey, sortDir });
      renderRows();
      updatePills();
    });
    pillRow.appendChild(p);
    pills[key] = p;
  }
  ctx.mount.appendChild(pillRow);

  function updatePills() {
    for (const [k, p] of Object.entries(pills)) {
      const active = k === sortKey;
      p.style.background = active ? colors.accent : 'none';
      p.style.color       = active ? '#fff' : colors.text;
      p.style.borderColor = active ? colors.accent : colors.grid;
      const arrow = active ? (sortDir === -1 ? ' ▼' : ' ▲') : '';
      p.textContent = PILL_LABELS[k] + arrow;
    }
  }
  updatePills();

  // — table wrapper
  const tableWrap = document.createElement('div');
  tableWrap.style.cssText = `flex:1;overflow-y:auto;`;
  ctx.mount.appendChild(tableWrap);

  const table = document.createElement('table');
  table.style.cssText = `width:100%;border-collapse:collapse;font-size:12px;`;

  // thead
  const thead = document.createElement('thead');
  thead.innerHTML = `
    <tr style="position:sticky;top:0;background:${colors.background};z-index:2;">
      <th style="text-align:left;padding:6px 14px;font-size:11px;opacity:.6;font-weight:600;white-space:nowrap;">SYMBOL</th>
      <th style="text-align:left;padding:6px 6px;font-size:11px;opacity:.6;font-weight:600;white-space:nowrap;">DIRECTION</th>
      <th style="text-align:right;padding:6px 10px;font-size:11px;opacity:.6;font-weight:600;white-space:nowrap;">FUNDING 8h</th>
      <th style="text-align:right;padding:6px 10px;font-size:11px;opacity:.6;font-weight:600;white-space:nowrap;">ANNUALISED</th>
      <th style="text-align:right;padding:6px 10px;font-size:11px;opacity:.6;font-weight:600;white-space:nowrap;">MARK</th>
      <th style="text-align:right;padding:6px 14px;font-size:11px;opacity:.6;font-weight:600;white-space:nowrap;">24H CHG</th>
      <th style="text-align:right;padding:6px 14px;font-size:11px;opacity:.6;font-weight:600;white-space:nowrap;">VOL 24H</th>
    </tr>
  `;
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  table.appendChild(tbody);
  tableWrap.appendChild(table);

  // ── data + state ─────────────────────────────────────────────────────────
  let instruments = [];
  let nextFundingTs = null;
  let loadingEl = null;

  // loading placeholder
  function showLoading() {
    tbody.innerHTML = '';
    loadingEl = document.createElement('tr');
    loadingEl.innerHTML = `<td colspan="7" style="text-align:center;padding:40px;opacity:.5;">Loading funding data…</td>`;
    tbody.appendChild(loadingEl);
  }

  // countdown ticker
  let countdownTimer = null;
  function startCountdown() {
    if (countdownTimer) clearInterval(countdownTimer);
    countdownTimer = setInterval(() => {
      if (!nextFundingTs) return;
      const secs = Math.max(0, Math.floor((nextFundingTs - Date.now()) / 1000));
      const h = Math.floor(secs / 3600);
      const m = Math.floor((secs % 3600) / 60);
      const s = secs % 60;
      const pad = n => String(n).padStart(2,'0');
      countdownEl.innerHTML =
        `<span style="opacity:.55;font-weight:400;font-size:11px;">Next funding in </span>` +
        `<span style="font-size:15px;font-weight:700;font-variant-numeric:tabular-nums;letter-spacing:.05em;color:${colors.accent};">${pad(h)}:${pad(m)}:${pad(s)}</span>`;
    }, 1000);
    ctx.onCleanup(() => clearInterval(countdownTimer));
  }

  // colour-coding helpers
  // positive rate → longs pay shorts → warm red tint on row
  // negative rate → shorts pay longs → cool blue/green tint on row
  function rowStyle(rate) {
    if (Math.abs(rate) < 0.000005) {
      return `background:transparent;`;
    }
    if (rate > 0) {
      // longs pay shorts — red tint
      const intensity = Math.min(Math.abs(rate) / 0.001, 1);
      const alpha = 0.08 + intensity * 0.18;
      return `background:rgba(${dark?'220,60,60':'200,40,40'},${alpha});`;
    } else {
      // shorts pay longs — blue/teal tint
      const intensity = Math.min(Math.abs(rate) / 0.001, 1);
      const alpha = 0.08 + intensity * 0.18;
      return `background:rgba(${dark?'40,160,120':'20,140,100'},${alpha});`;
    }
  }

  function directionBadge(rate) {
    if (Math.abs(rate) < 0.000005) return `<span style="opacity:.4;font-size:10px;">NEUTRAL</span>`;
    if (rate > 0) {
      return `<span style="font-size:10px;font-weight:700;color:${colors.down || '#e05'};" title="Longs pay shorts">L→S</span>`;
    } else {
      return `<span style="font-size:10px;font-weight:700;color:${colors.up || '#0a8'};" title="Shorts pay longs">S→L</span>`;
    }
  }

  function fmtRate(r) {
    if (r == null) return '—';
    const pct = (r * 100).toFixed(4);
    const c = r > 0.0001 ? (colors.down||'#e05') : r < -0.0001 ? (colors.up||'#0a8') : colors.text;
    return `<span style="color:${c};font-weight:600;">${r >= 0 ? '+':''}${pct}%</span>`;
  }

  function fmtAnn(r) {
    if (r == null) return '—';
    // 3 payments/day × 365
    const ann = r * 3 * 365 * 100;
    const c = ann > 5 ? (colors.down||'#e05') : ann < -5 ? (colors.up||'#0a8') : colors.text;
    return `<span style="color:${c};font-weight:600;">${ann >= 0 ? '+':''}${ann.toFixed(1)}%</span>`;
  }

  function fmtPrice(p) {
    if (p == null) return '—';
    return p >= 1000 ? p.toLocaleString(undefined,{minimumFractionDigits:1,maximumFractionDigits:1})
         : p >= 1    ? p.toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:4})
                     : p.toFixed(5);
  }

  function fmtVol(v) {
    if (v == null) return '—';
    if (v >= 1e9) return (v/1e9).toFixed(2)+'B';
    if (v >= 1e6) return (v/1e6).toFixed(2)+'M';
    if (v >= 1e3) return (v/1e3).toFixed(1)+'K';
    return v.toFixed(0);
  }

  function contType(row) {
    if (row.isInverse) return `<span style="opacity:.5;font-size:9px;margin-left:4px;">INV</span>`;
    if (row.isQuanto)  return `<span style="opacity:.5;font-size:9px;margin-left:4px;">QTO</span>`;
    return `<span style="opacity:.5;font-size:9px;margin-left:4px;">LIN</span>`;
  }

  function sortedRows() {
    return [...instruments].sort((a, b) => {
      let va, vb;
      if (sortKey === 'rate') {
        va = a.fundingRate ?? 0;
        vb = b.fundingRate ?? 0;
      } else if (sortKey === 'annRate') {
        va = (a.fundingRate ?? 0) * 3 * 365;
        vb = (b.fundingRate ?? 0) * 3 * 365;
      } else {
        va = a.volume24h ?? 0;
        vb = b.volume24h ?? 0;
      }
      return sortDir * (vb - va);
    });
  }

  function renderRows() {
    tbody.innerHTML = '';
    const rows = sortedRows();
    if (!rows.length) {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td colspan="7" style="text-align:center;padding:40px;opacity:.5;">No perpetual swaps found.</td>`;
      tbody.appendChild(tr);
      return;
    }
    for (const row of rows) {
      const rate   = row.fundingRate ?? 0;
      const prev   = row.prevPrice24h;
      const last   = row.lastPrice;
      const chgPct = (prev && prev !== 0) ? ((last - prev) / prev * 100) : null;
      const chgStr = chgPct != null
        ? `<span style="color:${chgPct >= 0 ? (colors.up||'#0a8') : (colors.down||'#e05')};font-weight:600;">${chgPct >= 0 ? '+':''}${chgPct.toFixed(2)}%</span>`
        : '—';

      const tr = document.createElement('tr');
      tr.style.cssText = rowStyle(rate) + `border-bottom:1px solid ${colors.grid}20;transition:background .3s;`;

      tr.innerHTML = `
        <td style="padding:9px 14px;font-weight:700;white-space:nowrap;">${row.symbol}${contType(row)}</td>
        <td style="padding:9px 6px;white-space:nowrap;">${directionBadge(rate)}</td>
        <td style="padding:9px 10px;text-align:right;font-variant-numeric:tabular-nums;">${fmtRate(rate)}</td>
        <td style="padding:9px 10px;text-align:right;font-variant-numeric:tabular-nums;">${fmtAnn(rate)}</td>
        <td style="padding:9px 10px;text-align:right;font-variant-numeric:tabular-nums;opacity:.85;">${fmtPrice(row.markPrice)}</td>
        <td style="padding:9px 14px;text-align:right;font-variant-numeric:tabular-nums;">${chgStr}</td>
        <td style="padding:9px 14px;text-align:right;font-variant-numeric:tabular-nums;opacity:.7;">${fmtVol(row.volume24h)}</td>
      `;
      tbody.appendChild(tr);
    }
  }

  // ── fetch ─────────────────────────────────────────────────────────────────
  async function fetchData() {
    const url = 'https://www.bitmex.com/api/v1/instrument?filter=%7B%22state%22%3A%22Open%22%2C%22typ%22%3A%22FFWCSX%22%7D&columns=symbol,fundingRate,indicativeFundingRate,markPrice,lastPrice,prevPrice24h,volume24h,fundingTimestamp,isQuanto,isInverse&count=50';
    const res = await ctx.data.http({ url, cacheSeconds: 25 });
    if (res.status !== 200 || !Array.isArray(res.data)) {
      throw new Error(`BitMEX returned ${res.status}: ${res.text?.slice(0,120)}`);
    }
    return res.data;
  }

  async function load() {
    try {
      const data = await fetchData();
      instruments = data;
      // pick earliest fundingTimestamp across all rows
      const ts = data
        .map(r => r.fundingTimestamp ? new Date(r.fundingTimestamp).getTime() : null)
        .filter(Boolean);
      nextFundingTs = ts.length ? Math.min(...ts) : null;
      startCountdown();
      renderRows();
    } catch (err) {
      tbody.innerHTML = '';
      const tr = document.createElement('tr');
      tr.innerHTML = `<td colspan="7" style="text-align:center;padding:40px;color:${colors.down||'#e05'};">Error: ${err.message}</td>`;
      tbody.appendChild(tr);
    }
  }

  // ── init & polling ────────────────────────────────────────────────────────
  showLoading();
  startCountdown();
  await load();

  const timer = setInterval(load, 30_000);
  ctx.onCleanup(() => clearInterval(timer));

  refreshBtn.addEventListener('click', load);

  // theme reactivity
  ctx.onThemeChange(() => {
    ctx.mount.style.background = ctx.theme.colors.background;
    ctx.mount.style.color = ctx.theme.colors.text;
    renderRows();
  });
}
