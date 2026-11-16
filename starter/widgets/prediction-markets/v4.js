export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── DOM setup ────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};display:flex;flex-direction:column;height:100%;box-sizing:border-box;overflow:hidden;`;

  ctx.mount.innerHTML = `
    <div id="header" style="padding:12px 14px 8px;flex-shrink:0;">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
        <span style="font-size:15px;font-weight:700;letter-spacing:-.3px;">🏛 Polymarket</span>
        <span style="font-size:11px;opacity:.5;margin-left:auto;" id="last-updated">—</span>
        <button id="refresh-btn" title="Refresh" style="background:none;border:1px solid ${colors.grid};border-radius:6px;color:${colors.text};cursor:pointer;font-size:13px;padding:2px 8px;opacity:.8;">↻</button>
      </div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
        <input id="search" placeholder="Search markets…" style="flex:1;min-width:120px;padding:6px 10px;border-radius:7px;border:1px solid ${colors.grid};background:${dark?'rgba(255,255,255,.07)':'rgba(0,0,0,.04)'};color:${colors.text};font-size:13px;outline:none;" />
        <div style="display:flex;gap:4px;">
          <button class="sort-btn" data-sort="volume24hr" style="font-size:11px;padding:4px 9px;border-radius:6px;border:1px solid ${colors.grid};cursor:pointer;background:${colors.accent};color:#fff;">24h Vol</button>
          <button class="sort-btn" data-sort="volume" style="font-size:11px;padding:4px 9px;border-radius:6px;border:1px solid ${colors.grid};cursor:pointer;background:${dark?'rgba(255,255,255,.08)':'rgba(0,0,0,.06)'};color:${colors.text};">Total Vol</button>
          <button class="sort-btn" data-sort="liquidity" style="font-size:11px;padding:4px 9px;border-radius:6px;border:1px solid ${colors.grid};cursor:pointer;background:${dark?'rgba(255,255,255,.08)':'rgba(0,0,0,.06)'};color:${colors.text};">Liquidity</button>
        </div>
      </div>
    </div>
    <div id="status-bar" style="display:none;padding:6px 14px;font-size:12px;color:${colors.text};opacity:.7;flex-shrink:0;"></div>
    <div id="list" style="flex:1;overflow-y:auto;padding:0 10px 10px;"></div>
  `;

  const listEl = ctx.mount.querySelector('#list');
  const searchEl = ctx.mount.querySelector('#search');
  const refreshBtn = ctx.mount.querySelector('#refresh-btn');
  const lastUpdatedEl = ctx.mount.querySelector('#last-updated');
  const statusBar = ctx.mount.querySelector('#status-bar');
  const sortBtns = ctx.mount.querySelectorAll('.sort-btn');

  let allMarkets = [];
  const savedSortKey = [ctx.state?.sortKey, ctx.state?.volField].find(key => ['volume24hr', 'volume', 'liquidity'].includes(key));
  let sortKey = savedSortKey ?? 'volume24hr';
  let searchQuery = typeof ctx.state?.searchQuery === 'string' ? ctx.state.searchQuery : '';
  searchEl.value = searchQuery;
  sortBtns.forEach(btn => {
    btn.style.background = btn.dataset.sort === sortKey ? colors.accent : (dark ? 'rgba(255,255,255,.08)' : 'rgba(0,0,0,.06)');
    btn.style.color = btn.dataset.sort === sortKey ? '#fff' : colors.text;
  });
  let loading = false;
  let refreshTimer = null;

  // ── Helpers ───────────────────────────────────────────────────────────────
  const fmt = (n) => {
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(0) + 'K';
    return '$' + n.toFixed(0);
  };

  const probColor = (p) => {
    if (p >= 0.7) return '#22c55e';
    if (p >= 0.4) return '#f59e0b';
    return '#ef4444';
  };

  const showStatus = (msg, isError = false) => {
    statusBar.style.display = msg ? 'block' : 'none';
    statusBar.style.color = isError ? '#ef4444' : colors.text;
    statusBar.style.opacity = isError ? '1' : '.7';
    statusBar.textContent = msg;
  };

  // ── Render markets ────────────────────────────────────────────────────────
  const renderList = () => {
    const q = searchQuery.toLowerCase();
    const filtered = allMarkets.filter(m =>
      !q || m.question.toLowerCase().includes(q) ||
      (m.events?.[0]?.title || '').toLowerCase().includes(q)
    );

    if (filtered.length === 0) {
      listEl.innerHTML = `<div style="text-align:center;padding:40px 20px;opacity:.5;font-size:14px;">
        ${searchQuery ? `No markets matching "${searchQuery}"` : 'No active markets found'}
      </div>`;
      return;
    }

    listEl.innerHTML = filtered.map(m => {
      const outcomes = (() => {
        try { return JSON.parse(m.outcomes || '[]'); } catch { return []; }
      })();
      const prices = (() => {
        try { return JSON.parse(m.outcomePrices || '[]').map(Number); } catch { return []; }
      })();

      // Sort outcomes by price descending (top outcome first)
      const pairs = outcomes.map((o, i) => ({ label: o, prob: prices[i] ?? 0 }))
        .filter(x => !isNaN(x.prob))
        .sort((a, b) => b.prob - a.prob);

      const vol24 = m.volume24hr ?? 0;
      const volTotal = m.volume ?? 0;
      const liq = m.liquidity ?? 0;
      const volLabel = sortKey === 'liquidity' ? `Liq: ${fmt(liq)}` :
                       sortKey === 'volume' ? `Vol: ${fmt(volTotal)}` :
                       `24h: ${fmt(vol24)}`;

      const endDate = m.endDateIso ? new Date(m.endDateIso).toLocaleDateString(undefined, { month:'short', day:'numeric', year:'numeric' }) : '';

      const barsHtml = pairs.slice(0, 4).map((p, idx) => {
        const pct = Math.round(p.prob * 100);
        const col = probColor(p.prob);
        const filled = idx === 0; // top outcome gets filled bar
        const barPct = Math.max(pct, 2);
        return `
          <div style="margin-bottom:${idx < pairs.slice(0,4).length - 1 ? '5px' : '0'};">
            <div style="display:flex;align-items:center;gap:6px;margin-bottom:2px;">
              <span style="font-size:11px;color:${colors.text};opacity:.85;min-width:0;flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${p.label}</span>
              <span style="font-size:11px;font-weight:700;color:${col};flex-shrink:0;">${pct}%</span>
            </div>
            <div style="height:${filled ? 14 : 8}px;background:${dark?'rgba(255,255,255,.08)':'rgba(0,0,0,.07)'};border-radius:${filled ? 7 : 4}px;overflow:hidden;position:relative;">
              <div style="width:${barPct}%;height:100%;background:${filled ? col : col + '88'};border-radius:${filled ? 7 : 4}px;transition:width .3s;display:flex;align-items:center;">
                ${filled && pct > 18 ? `<span style="font-size:10px;font-weight:700;color:#fff;padding-left:7px;white-space:nowrap;">${pct}%</span>` : ''}
              </div>
            </div>
          </div>`;
      }).join('');

      const slug = m.slug || '';
      const url = slug ? `https://polymarket.com/event/${slug}` : 'https://polymarket.com';

      return `
        <div class="mkt-card" data-url="${url}" style="
          background:${dark?'rgba(255,255,255,.05)':'rgba(0,0,0,.03)'};
          border:1px solid ${colors.grid};
          border-radius:10px;
          padding:11px 13px;
          margin-bottom:8px;
          cursor:pointer;
          transition:border-color .15s;
        " onmouseover="this.style.borderColor='${colors.accent}'" onmouseout="this.style.borderColor='${colors.grid}'">
          <div style="font-size:13px;font-weight:600;line-height:1.35;margin-bottom:8px;color:${colors.text};">${m.question}</div>
          ${barsHtml}
          <div style="display:flex;gap:10px;margin-top:8px;font-size:11px;opacity:.55;">
            <span>📊 ${volLabel}</span>
            ${endDate ? `<span>⏱ Ends ${endDate}</span>` : ''}
          </div>
        </div>`;
    }).join('');

    // Click to open
    listEl.querySelectorAll('.mkt-card').forEach(card => {
      card.addEventListener('click', () => {
        window.open(card.dataset.url, '_blank', 'noopener');
      });
    });
  };

  // ── Fetch data ────────────────────────────────────────────────────────────
  const fetchMarkets = async () => {
    if (loading) return;
    loading = true;
    refreshBtn.style.opacity = '.4';
    showStatus('');

    // Show loading state only if list is empty
    if (allMarkets.length === 0) {
      listEl.innerHTML = `<div style="text-align:center;padding:40px 20px;opacity:.5;font-size:14px;">Loading markets…</div>`;
    }

    try {
      const res = await ctx.data.http({
        url: `https://gamma-api.polymarket.com/markets?limit=30&active=true&closed=false&order=${sortKey}&ascending=false`,
        cacheSeconds: 0
      });

      if (res.status !== 200) {
        showStatus(`API error ${res.status}: ${res.text?.slice(0, 120) || 'Unknown error'}`, true);
        if (allMarkets.length === 0) {
          listEl.innerHTML = `<div style="text-align:center;padding:40px 20px;color:#ef4444;font-size:13px;">⚠️ Polymarket API returned ${res.status}. Try refreshing.</div>`;
        }
        return;
      }

      const markets = Array.isArray(res.data) ? res.data : [];

      if (markets.length === 0) {
        allMarkets = [];
        lastUpdatedEl.textContent = 'Updated just now';
        showStatus('No active markets returned by Polymarket. The API may be temporarily unavailable — try refreshing.', true);
        listEl.innerHTML = `<div style="text-align:center;padding:40px 20px;opacity:.6;font-size:13px;">
          <div style="font-size:28px;margin-bottom:10px;">📭</div>
          <div style="font-weight:600;margin-bottom:4px;">No markets available right now</div>
          <div style="font-size:12px;">Polymarket returned an empty list. Try refreshing in a moment.</div>
        </div>`;
        return;
      }

      allMarkets = markets;
      const now = new Date();
      lastUpdatedEl.textContent = `Updated ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
      showStatus('');
      renderList();
    } catch (err) {
      showStatus(`Failed to load: ${err?.message || err}`, true);
      if (allMarkets.length === 0) {
        listEl.innerHTML = `<div style="text-align:center;padding:40px 20px;color:#ef4444;font-size:13px;">⚠️ Could not reach Polymarket. Check your connection and try refreshing.</div>`;
      }
    } finally {
      loading = false;
      refreshBtn.style.opacity = '1';
    }
  };

  // ── Auto-refresh every 60s ────────────────────────────────────────────────
  const startRefresh = () => {
    if (refreshTimer) clearInterval(refreshTimer);
    refreshTimer = setInterval(() => fetchMarkets(), 60_000);
  };

  ctx.onCleanup(() => { if (refreshTimer) clearInterval(refreshTimer); });
  ctx.onResume(() => fetchMarkets());

  // ── Event wiring ──────────────────────────────────────────────────────────
  refreshBtn.addEventListener('click', () => fetchMarkets());

  searchEl.addEventListener('input', () => {
    searchQuery = searchEl.value.trim();
    ctx.setState({ searchQuery });
    renderList();
  });

  sortBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      sortKey = btn.dataset.sort;
      ctx.setState({ sortKey });
      sortBtns.forEach(b => {
        b.style.background = b === btn ? colors.accent : (dark ? 'rgba(255,255,255,.08)' : 'rgba(0,0,0,.06)');
        b.style.color = b === btn ? '#fff' : colors.text;
        b.style.borderColor = colors.grid;
      });
      fetchMarkets();
    });
  });

  // ── Initial load ──────────────────────────────────────────────────────────
  await fetchMarkets();
  startRefresh();
}
