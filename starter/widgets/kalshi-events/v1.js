export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Styles ──────────────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: system-ui, sans-serif; }
    #kb-root {
      width: 100%; height: 100%;
      background: ${colors.background};
      color: ${colors.text};
      display: flex; flex-direction: column;
      overflow: hidden;
    }
    #kb-header {
      padding: 10px 14px 6px;
      display: flex; align-items: center; gap: 10px;
      border-bottom: 1px solid ${dark ? '#2a2a2a' : '#e5e7eb'};
      flex-shrink: 0;
    }
    #kb-title { font-size: 15px; font-weight: 700; flex: 1; }
    #kb-count { font-size: 11px; color: ${colors.text}99; }
    #kb-search {
      padding: 4px 9px; border-radius: 6px; font-size: 12px;
      border: 1px solid ${dark ? '#333' : '#d1d5db'};
      background: ${dark ? '#1a1a1a' : '#f9fafb'};
      color: ${colors.text};
      width: 160px; outline: none;
    }
    #kb-scroll {
      flex: 1; overflow-y: auto;
      padding: 8px 10px 12px;
    }
    #kb-scroll::-webkit-scrollbar { width: 5px; }
    #kb-scroll::-webkit-scrollbar-thumb { background: ${dark ? '#333' : '#d1d5db'}; border-radius: 3px; }
    .kb-series {
      margin-bottom: 14px;
      border: 1px solid ${dark ? '#252525' : '#e5e7eb'};
      border-radius: 8px;
      overflow: hidden;
    }
    .kb-series-head {
      padding: 7px 12px;
      background: ${dark ? '#161616' : '#f3f4f6'};
      font-size: 11px; font-weight: 700;
      letter-spacing: .04em; text-transform: uppercase;
      color: ${colors.text}bb;
      display: flex; align-items: center; justify-content: space-between;
      cursor: pointer; user-select: none;
    }
    .kb-series-head .kb-cat {
      font-size: 10px; font-weight: 500;
      padding: 2px 6px; border-radius: 10px;
      background: ${dark ? '#252525' : '#e5e7eb'};
      color: ${colors.text}99;
      text-transform: none; letter-spacing: 0;
    }
    .kb-series-body { display: block; }
    .kb-series-body.collapsed { display: none; }
    .kb-market {
      padding: 8px 12px;
      display: grid;
      grid-template-columns: 1fr 62px 62px 80px;
      align-items: center;
      gap: 6px;
      border-top: 1px solid ${dark ? '#1e1e1e' : '#f0f0f0'};
      font-size: 12px;
      transition: background .12s;
    }
    .kb-market:hover { background: ${dark ? '#111' : '#f9fafb'}; }
    .kb-q {
      font-size: 12px; line-height: 1.35;
      color: ${colors.text};
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .kb-prob {
      font-size: 14px; font-weight: 700;
      text-align: right;
    }
    .kb-move {
      font-size: 11px; font-weight: 600;
      text-align: right;
    }
    .kb-vol {
      font-size: 11px; color: ${colors.text}88;
      text-align: right;
    }
    .kb-bar-wrap {
      height: 3px; border-radius: 2px;
      background: ${dark ? '#252525' : '#e5e7eb'};
      margin-top: 4px;
      grid-column: 1 / -1;
    }
    .kb-bar {
      height: 100%; border-radius: 2px;
    }
    #kb-loading, #kb-error {
      flex: 1; display: flex; align-items: center; justify-content: center;
      font-size: 13px; color: ${colors.text}88;
    }
    #kb-error { color: #f87171; }
    .col-head {
      padding: 0 12px 4px;
      display: grid;
      grid-template-columns: 1fr 62px 62px 80px;
      gap: 6px;
      font-size: 10px; font-weight: 600;
      text-transform: uppercase; letter-spacing: .06em;
      color: ${colors.text}66;
      flex-shrink: 0;
    }
    .col-head span { text-align: right; }
    .col-head span:first-child { text-align: left; }
  `;
  document.head.appendChild(style);

  const root = document.createElement('div');
  root.id = 'kb-root';

  const header = document.createElement('div');
  header.id = 'kb-header';
  header.innerHTML = `
    <div id="kb-title">🎲 Kalshi Markets</div>
    <span id="kb-count"></span>
    <input id="kb-search" type="text" placeholder="Search…" autocomplete="off" />
  `;
  root.appendChild(header);

  const loading = document.createElement('div');
  loading.id = 'kb-loading';
  loading.textContent = 'Loading markets…';
  root.appendChild(loading);

  ctx.mount.appendChild(root);

  // Search state
  let query = '';
  const searchEl = header.querySelector('#kb-search');
  searchEl.addEventListener('input', () => {
    query = searchEl.value.trim().toLowerCase();
    renderMarkets(allEvents);
  });
  // Prevent form submission on Enter
  searchEl.addEventListener('keydown', e => { if (e.key === 'Enter') e.preventDefault(); });

  let allEvents = [];

  // ── Fetch ────────────────────────────────────────────────────────────────
  // Fetch up to 3 pages (600 events) to get a fuller picture
  async function fetchEvents() {
    const pages = [];
    let cursor = '';
    for (let i = 0; i < 3; i++) {
      const url = `https://api.elections.kalshi.com/trade-api/v2/events?with_nested_markets=true&limit=200&status=open${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`;
      const res = await ctx.data.http({ url, cacheSeconds: 60 });
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
      const events = res.data?.events ?? [];
      pages.push(...events);
      cursor = res.data?.cursor ?? '';
      if (!cursor || events.length < 200) break;
    }
    return pages;
  }

  try {
    allEvents = await fetchEvents();
  } catch (e) {
    root.removeChild(loading);
    const errEl = document.createElement('div');
    errEl.id = 'kb-error';
    errEl.textContent = `Failed to load: ${e.message}`;
    root.appendChild(errEl);
    return;
  }

  root.removeChild(loading);

  // Column headers
  const colHead = document.createElement('div');
  colHead.className = 'col-head';
  colHead.innerHTML = `<span>Question</span><span>YES %</span><span>Move</span><span>Vol 24h</span>`;
  root.appendChild(colHead);

  const scroll = document.createElement('div');
  scroll.id = 'kb-scroll';
  root.appendChild(scroll);

  // ── Render ───────────────────────────────────────────────────────────────
  const collapsed = new Set(); // series tickers that are collapsed

  function fmtVol(v) {
    const n = parseFloat(v) || 0;
    if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
    if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
    return `$${n.toFixed(0)}`;
  }

  function renderMarkets(events) {
    scroll.innerHTML = '';

    // Filter
    const filtered = query
      ? events.filter(ev => {
          const txt = (ev.title + ' ' + ev.series_ticker + ' ' + ev.category).toLowerCase();
          return txt.includes(query) || (ev.markets || []).some(m => m.title.toLowerCase().includes(query));
        })
      : events;

    // Group by series
    const seriesMap = new Map();
    for (const ev of filtered) {
      const key = ev.series_ticker || ev.event_ticker;
      if (!seriesMap.has(key)) {
        seriesMap.set(key, { category: ev.category, title: ev.title, markets: [] });
      }
      for (const m of (ev.markets || [])) {
        if (m.status === 'active') {
          seriesMap.get(key).markets.push(m);
        }
      }
    }

    // Count
    let totalMarkets = 0;
    for (const s of seriesMap.values()) totalMarkets += s.markets.length;
    document.getElementById('kb-count').textContent = `${totalMarkets} markets · ${seriesMap.size} series`;

    if (seriesMap.size === 0) {
      const empty = document.createElement('div');
      empty.style.cssText = 'padding:32px;text-align:center;color:' + colors.text + '66;font-size:13px';
      empty.textContent = query ? 'No markets match your search.' : 'No active markets found.';
      scroll.appendChild(empty);
      return;
    }

    // Sort series by total 24h volume descending
    const sorted = [...seriesMap.entries()].sort((a, b) => {
      const volA = a[1].markets.reduce((s, m) => s + (parseFloat(m.volume_24h_fp) || 0), 0);
      const volB = b[1].markets.reduce((s, m) => s + (parseFloat(m.volume_24h_fp) || 0), 0);
      return volB - volA;
    });

    for (const [seriesTicker, { category, title, markets }] of sorted) {
      if (markets.length === 0) continue;

      // Sort markets by volume desc
      markets.sort((a, b) => (parseFloat(b.volume_24h_fp) || 0) - (parseFloat(a.volume_24h_fp) || 0));

      const section = document.createElement('div');
      section.className = 'kb-series';

      const head = document.createElement('div');
      head.className = 'kb-series-head';
      const isCollapsed = collapsed.has(seriesTicker);
      head.innerHTML = `
        <span>${seriesTicker}${title ? ' — ' + title : ''}</span>
        <span class="kb-cat">${category || '—'}</span>
      `;
      head.title = 'Click to collapse/expand';

      const body = document.createElement('div');
      body.className = 'kb-series-body' + (isCollapsed ? ' collapsed' : '');

      head.addEventListener('click', () => {
        if (collapsed.has(seriesTicker)) {
          collapsed.delete(seriesTicker);
          body.classList.remove('collapsed');
        } else {
          collapsed.add(seriesTicker);
          body.classList.add('collapsed');
        }
      });

      for (const m of markets) {
        const lastP = parseFloat(m.last_price_dollars) || 0;
        const prevP = parseFloat(m.previous_price_dollars) || 0;
        const prob = Math.round(lastP * 100);
        const move = Math.round((lastP - prevP) * 100);
        const vol = parseFloat(m.volume_24h_fp) || 0;

        const moveStr = move === 0 ? '0pp' : (move > 0 ? `+${move}pp` : `${move}pp`);
        const moveColor = move > 0 ? colors.up : move < 0 ? colors.down : colors.text + '88';
        const barColor = prob >= 50 ? colors.up : colors.down;

        const row = document.createElement('div');
        row.className = 'kb-market';
        row.innerHTML = `
          <div>
            <div class="kb-q" title="${m.title.replace(/"/g, '&quot;')}">${m.title}</div>
            <div class="kb-bar-wrap"><div class="kb-bar" style="width:${prob}%;background:${barColor}"></div></div>
          </div>
          <div class="kb-prob" style="color:${barColor}">${prob}%</div>
          <div class="kb-move" style="color:${moveColor}">${moveStr}</div>
          <div class="kb-vol">${fmtVol(vol)}</div>
        `;
        body.appendChild(row);
      }

      section.appendChild(head);
      section.appendChild(body);
      scroll.appendChild(section);
    }
  }

  renderMarkets(allEvents);

  // ── Auto-refresh every 90s ───────────────────────────────────────────────
  const timer = setInterval(async () => {
    try {
      allEvents = await fetchEvents();
      renderMarkets(allEvents);
    } catch (_) { /* silent on refresh */ }
  }, 90_000);
  ctx.onCleanup(() => clearInterval(timer));

  ctx.onResume(async () => {
    try {
      allEvents = await fetchEvents();
      renderMarkets(allEvents);
    } catch (_) {}
  });
}
