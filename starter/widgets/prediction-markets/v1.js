export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  const root = ctx.mount;
  root.innerHTML = '';
  root.style.cssText = `
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
    background: ${colors.background};
    color: ${colors.text};
    display: flex;
    flex-direction: column;
    height: 100%;
    overflow: hidden;
    box-sizing: border-box;
  `;

  // Header
  const header = document.createElement('div');
  header.style.cssText = `
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 14px 16px 10px;
    border-bottom: 1px solid ${dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)'};
    flex-shrink: 0;
  `;
  header.innerHTML = `
    <div style="display:flex;align-items:center;gap:10px;">
      <span style="font-size:18px;">🎲</span>
      <span style="font-weight:700;font-size:15px;letter-spacing:-0.3px;">Polymarket — Most Active</span>
    </div>
    <div style="display:flex;align-items:center;gap:8px;">
      <span id="pm-sort-label" style="font-size:11px;color:${colors.text}99;">Sort:</span>
      <select id="pm-sort" style="font-size:11px;background:${dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.06)'};color:${colors.text};border:none;border-radius:6px;padding:4px 8px;cursor:pointer;outline:none;">
        <option value="volume24hr">24h Volume</option>
        <option value="volume">Total Volume</option>
        <option value="liquidity">Liquidity</option>
      </select>
      <button id="pm-refresh" style="font-size:11px;background:${dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.06)'};color:${colors.text};border:none;border-radius:6px;padding:4px 10px;cursor:pointer;">↻</button>
    </div>
  `;
  root.appendChild(header);

  // Loading state
  const body = document.createElement('div');
  body.style.cssText = `flex:1;overflow-y:auto;padding:8px 12px 12px;`;
  body.innerHTML = `<div style="padding:40px;text-align:center;color:${colors.text}66;font-size:13px;">Loading markets…</div>`;
  root.appendChild(body);

  // Footer
  const footer = document.createElement('div');
  footer.style.cssText = `
    font-size:10px;color:${colors.text}55;padding:6px 16px;
    border-top:1px solid ${dark?'rgba(255,255,255,0.06)':'rgba(0,0,0,0.06)'};
    flex-shrink:0;display:flex;justify-content:space-between;align-items:center;
  `;
  footer.innerHTML = `<span>Data: Polymarket Gamma API · Prices are implied probabilities</span><span id="pm-updated"></span>`;
  root.appendChild(footer);

  const sortEl = root.querySelector('#pm-sort');
  const refreshEl = root.querySelector('#pm-refresh');
  const updatedEl = root.querySelector('#pm-updated');

  function fmtVol(n) {
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(2) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + n.toFixed(0);
  }

  function outcomeColor(price) {
    // green for high probability, red for low
    const p = parseFloat(price);
    if (p >= 0.65) return '#22c55e';
    if (p >= 0.45) return colors.accent || '#f59e0b';
    return '#ef4444';
  }

  function renderMarkets(markets) {
    if (!markets || markets.length === 0) {
      body.innerHTML = `<div style="padding:40px;text-align:center;color:${colors.text}66;font-size:13px;">No active markets found.</div>`;
      return;
    }

    body.innerHTML = '';
    const sortKey = sortEl.value;

    markets.forEach((m, i) => {
      let outcomes = [];
      let prices = [];
      try { outcomes = JSON.parse(m.outcomes || '[]'); } catch(e) { outcomes = []; }
      try { prices = JSON.parse(m.outcomePrices || '[]'); } catch(e) { prices = []; }

      const vol24h = m.volume24hr || 0;
      const volTotal = m.volumeNum || parseFloat(m.volume || 0);
      const liq = m.liquidityNum || parseFloat(m.liquidity || 0);

      const displayVol = sortKey === 'volume' ? volTotal : sortKey === 'liquidity' ? liq : vol24h;
      const volLabel = sortKey === 'volume' ? 'Total Vol' : sortKey === 'liquidity' ? 'Liquidity' : '24h Vol';

      const card = document.createElement('div');
      card.style.cssText = `
        background:${dark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.03)'};
        border:1px solid ${dark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.07)'};
        border-radius:10px;
        padding:12px 14px;
        margin-bottom:8px;
        cursor:pointer;
        transition:background 0.15s;
      `;
      card.onmouseenter = () => card.style.background = dark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.055)';
      card.onmouseleave = () => card.style.background = dark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.03)';

      // Question row
      const qRow = document.createElement('div');
      qRow.style.cssText = `display:flex;align-items:flex-start;justify-content:space-between;gap:10px;margin-bottom:10px;`;
      qRow.innerHTML = `
        <div style="font-size:13px;font-weight:600;line-height:1.4;flex:1;color:${colors.text};">
          <span style="color:${colors.text}44;font-size:11px;font-weight:500;margin-right:6px;">#${i+1}</span>${m.question || 'Unknown'}
        </div>
        <div style="text-align:right;flex-shrink:0;">
          <div style="font-size:13px;font-weight:700;color:${colors.text};">${fmtVol(displayVol)}</div>
          <div style="font-size:10px;color:${colors.text}55;">${volLabel}</div>
        </div>
      `;
      card.appendChild(qRow);

      // Outcome bars
      if (outcomes.length > 0) {
        const barsRow = document.createElement('div');
        barsRow.style.cssText = `display:flex;flex-direction:column;gap:5px;`;

        outcomes.forEach((label, idx) => {
          const rawPrice = prices[idx];
          const prob = rawPrice !== undefined ? parseFloat(rawPrice) : null;
          const pct = prob !== null ? (prob * 100).toFixed(1) : '—';
          const barWidth = prob !== null ? Math.max(2, prob * 100) : 0;
          const barColor = prob !== null ? outcomeColor(rawPrice) : colors.text + '33';

          const row = document.createElement('div');
          row.style.cssText = `display:flex;align-items:center;gap:8px;`;

          const nameEl = document.createElement('div');
          nameEl.style.cssText = `font-size:11px;color:${colors.text}99;min-width:80px;max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex-shrink:0;`;
          nameEl.title = label;
          nameEl.textContent = label;

          const barWrap = document.createElement('div');
          barWrap.style.cssText = `flex:1;height:6px;border-radius:3px;background:${dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)'};overflow:hidden;`;
          const bar = document.createElement('div');
          bar.style.cssText = `height:100%;width:${barWidth}%;border-radius:3px;background:${barColor};transition:width 0.4s ease;`;
          barWrap.appendChild(bar);

          const pctEl = document.createElement('div');
          pctEl.style.cssText = `font-size:12px;font-weight:700;color:${barColor};min-width:40px;text-align:right;`;
          pctEl.textContent = prob !== null ? `${pct}%` : '—';

          row.appendChild(nameEl);
          row.appendChild(barWrap);
          row.appendChild(pctEl);
          barsRow.appendChild(row);
        });

        card.appendChild(barsRow);
      }

      // Click to open
      card.addEventListener('click', () => {
        const slug = m.slug;
        if (slug) window.open(`https://polymarket.com/event/${slug}`, '_blank');
      });

      body.appendChild(card);
    });
  }

  async function load() {
    const sortKey = sortEl.value;
    body.innerHTML = `<div style="padding:40px;text-align:center;color:${colors.text}66;font-size:13px;">Loading markets…</div>`;

    const url = `https://gamma-api.polymarket.com/markets?limit=25&active=true&closed=false&order=${sortKey}&ascending=false`;
    const resp = await ctx.data.http({ url, cacheSeconds: 60 });

    if (resp.status !== 200 || !resp.data) {
      body.innerHTML = `<div style="padding:40px;text-align:center;color:#ef4444;font-size:13px;">Failed to load markets (status ${resp.status}).<br>Please try again later.</div>`;
      return;
    }

    const markets = Array.isArray(resp.data) ? resp.data : [];

    // Filter out restricted/closed and take top 15
    const active = markets
      .filter(m => m.active && !m.closed && !m.archived)
      .slice(0, 15);

    renderMarkets(active);

    const now = new Date();
    updatedEl.textContent = `Updated ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  }

  // Theme reactivity for tile layer (not needed here but keep sort/refresh wired)
  sortEl.addEventListener('change', load);
  refreshEl.addEventListener('click', load);

  ctx.onThemeChange(() => {
    // Re-render with new theme colors
    render(ctx);
  });

  await load();
}
