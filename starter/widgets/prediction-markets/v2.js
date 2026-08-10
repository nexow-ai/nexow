export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── DOM shell ──────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};display:flex;flex-direction:column;height:100%;box-sizing:border-box;overflow:hidden;`;

  ctx.mount.innerHTML = `
    <style>
      .pm-header{display:flex;align-items:center;gap:8px;padding:10px 12px 8px;flex-shrink:0}
      .pm-title{font-weight:700;font-size:14px;letter-spacing:.02em;flex:0 0 auto}
      .pm-search{flex:1;min-width:0;background:${dark?'#ffffff18':'#00000010'};border:1px solid ${dark?'#ffffff20':'#00000018'};border-radius:6px;padding:5px 10px;color:${colors.text};font-size:13px;outline:none}
      .pm-search::placeholder{color:${colors.text}88}
      .pm-vol-toggle{display:flex;gap:4px;flex-shrink:0}
      .pm-vbtn{font-size:11px;padding:4px 8px;border-radius:5px;border:1px solid ${dark?'#ffffff25':'#00000018'};background:transparent;color:${colors.text}88;cursor:pointer;transition:all .15s}
      .pm-vbtn.active{background:${colors.accent};color:#fff;border-color:${colors.accent}}
      .pm-refresh{background:transparent;border:none;color:${colors.text}66;cursor:pointer;font-size:15px;padding:2px 4px;line-height:1;flex-shrink:0}
      .pm-refresh:hover{color:${colors.text}}
      .pm-list{flex:1;overflow-y:auto;padding:0 8px 8px;display:flex;flex-direction:column;gap:6px}
      .pm-list::-webkit-scrollbar{width:4px}
      .pm-list::-webkit-scrollbar-track{background:transparent}
      .pm-list::-webkit-scrollbar-thumb{background:${dark?'#ffffff25':'#00000020'};border-radius:2px}
      .pm-card{border-radius:8px;border:1px solid ${dark?'#ffffff12':'#00000012'};background:${dark?'#ffffff08':'#00000005'};padding:9px 11px;cursor:pointer;transition:background .12s}
      .pm-card:hover{background:${dark?'#ffffff12':'#00000010'}}
      .pm-q{font-size:12.5px;font-weight:500;line-height:1.35;margin-bottom:7px}
      .pm-outcomes{display:flex;flex-direction:column;gap:4px}
      .pm-outcome-row{display:flex;align-items:center;gap:7px}
      .pm-outcome-label{font-size:11.5px;color:${colors.text}bb;width:90px;flex-shrink:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .pm-bar-wrap{flex:1;background:${dark?'#ffffff10':'#00000010'};border-radius:3px;height:14px;overflow:hidden;position:relative}
      .pm-bar-fill{height:100%;border-radius:3px;transition:width .3s}
      .pm-bar-pct{position:absolute;right:5px;top:50%;transform:translateY(-50%);font-size:10.5px;font-weight:700;color:#fff;text-shadow:0 0 3px #0006;mix-blend-mode:normal}
      .pm-bar-pct-outside{font-size:11px;font-weight:700;flex-shrink:0;width:38px;text-align:right}
      .pm-meta{display:flex;justify-content:space-between;align-items:center;margin-top:6px}
      .pm-vol{font-size:11px;color:${colors.text}66}
      .pm-ends{font-size:10.5px;color:${colors.text}44}
      .pm-empty{text-align:center;padding:40px 20px;color:${colors.text}55;font-size:13px}
      .pm-loading{text-align:center;padding:40px 20px;color:${colors.text}66;font-size:13px}
    </style>
    <div class="pm-header">
      <span class="pm-title">🔮 Polymarket</span>
      <input class="pm-search" placeholder="Search markets…" id="pm-search" />
      <div class="pm-vol-toggle">
        <button class="pm-vbtn active" data-v="volume24hr">24h Vol</button>
        <button class="pm-vbtn" data-v="volume">Total</button>
        <button class="pm-vbtn" data-v="liquidityNum">Liquidity</button>
      </div>
      <button class="pm-refresh" id="pm-refresh" title="Refresh">↻</button>
    </div>
    <div class="pm-list" id="pm-list"><div class="pm-loading">Loading…</div></div>
  `;

  const listEl = ctx.mount.querySelector('#pm-list');
  const searchEl = ctx.mount.querySelector('#pm-search');
  const refreshBtn = ctx.mount.querySelector('#pm-refresh');
  const vBtns = ctx.mount.querySelectorAll('.pm-vbtn');

  let markets = [];
  let volField = ctx.state.volField || 'volume24hr';
  let query = '';

  // restore active button
  vBtns.forEach(b => b.classList.toggle('active', b.dataset.v === volField));

  // ── helpers ────────────────────────────────────────────────────────────────
  function fmtVol(n) {
    if (n == null) return '—';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(2) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + n.toFixed(0);
  }

  function barColor(pct) {
    if (pct >= 70) return '#22c55e';
    if (pct >= 45) return '#f59e0b';
    return '#ef4444';
  }

  function fmtDate(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    return 'Ends ' + d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function parseOutcomes(market) {
    try {
      const labels = JSON.parse(market.outcomes || '[]');
      const prices = JSON.parse(market.outcomePrices || '[]');
      return labels.map((lbl, i) => ({
        label: lbl,
        pct: Math.round(parseFloat(prices[i] || 0) * 100),
      })).filter(o => !isNaN(o.pct));
    } catch { return []; }
  }

  // ── render list ────────────────────────────────────────────────────────────
  function renderList() {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? markets.filter(m => (m.question || '').toLowerCase().includes(q))
      : markets;

    if (!filtered.length) {
      listEl.innerHTML = `<div class="pm-empty">${q ? 'No markets match your search.' : 'No active markets found.'}</div>`;
      return;
    }

    const volLabel = volField === 'volume24hr' ? '24h vol' : volField === 'volume' ? 'total vol' : 'liquidity';

    listEl.innerHTML = filtered.map(m => {
      const outcomes = parseOutcomes(m);
      const volVal = m[volField] ?? m.volumeNum ?? m.volume24hr;
      const slug = m.slug || '';
      const url = slug ? `https://polymarket.com/event/${slug}` : 'https://polymarket.com';

      const barsHtml = outcomes.slice(0, 4).map(o => {
        const pct = Math.max(0, Math.min(100, o.pct));
        const col = barColor(pct);
        const showInside = pct >= 18;
        return `
          <div class="pm-outcome-row">
            <div class="pm-outcome-label" title="${o.label}">${o.label}</div>
            <div class="pm-bar-wrap">
              <div class="pm-bar-fill" style="width:${pct}%;background:${col}"></div>
              ${showInside ? `<div class="pm-bar-pct">${pct}%</div>` : ''}
            </div>
            ${!showInside ? `<div class="pm-bar-pct-outside" style="color:${col}">${pct}%</div>` : `<div class="pm-bar-pct-outside"></div>`}
          </div>`;
      }).join('');

      return `
        <div class="pm-card" data-url="${url}">
          <div class="pm-q">${m.question || '(no title)'}</div>
          <div class="pm-outcomes">${barsHtml}</div>
          <div class="pm-meta">
            <span class="pm-vol">📊 ${fmtVol(volVal)} ${volLabel}</span>
            <span class="pm-ends">${fmtDate(m.endDate)}</span>
          </div>
        </div>`;
    }).join('');

    // click → open
    listEl.querySelectorAll('.pm-card').forEach(card => {
      card.addEventListener('click', () => window.open(card.dataset.url, '_blank'));
    });
  }

  // ── fetch ──────────────────────────────────────────────────────────────────
  async function fetchMarkets() {
    listEl.innerHTML = '<div class="pm-loading">Loading…</div>';
    try {
      const res = await ctx.data.http({
        url: `https://gamma-api.polymarket.com/markets?limit=40&active=true&closed=false&order=${volField}&ascending=false`,
        cacheSeconds: 60,
      });
      if (res.status !== 200) {
        listEl.innerHTML = `<div class="pm-empty">Error ${res.status}: ${res.text?.slice(0, 80) || 'Failed to load'}</div>`;
        return;
      }
      markets = Array.isArray(res.data) ? res.data : [];
      renderList();
    } catch (e) {
      listEl.innerHTML = `<div class="pm-empty">Error: ${e.message}</div>`;
    }
  }

  // ── events ─────────────────────────────────────────────────────────────────
  vBtns.forEach(b => {
    b.addEventListener('click', () => {
      volField = b.dataset.v;
      ctx.setState({ volField });
      vBtns.forEach(x => x.classList.toggle('active', x === b));
      fetchMarkets();
    });
  });

  searchEl.addEventListener('input', () => {
    query = searchEl.value;
    renderList();
  });

  refreshBtn.addEventListener('click', fetchMarkets);

  await fetchMarkets();
}
