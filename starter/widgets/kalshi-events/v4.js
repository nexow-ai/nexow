
export async function render(ctx) {
  const { colors, dark } = ctx.theme;
  const REFRESH_MS = 45_000;
  const SERIES_SHOW = 6;      // series shown before "show more"
  const MARKETS_PER_SERIES = 4; // markets shown per series before "show more"
  const PAGES = 3;

  // ── state ──────────────────────────────────────────────────────────────────
  let allMarkets = [];
  let filteredMarkets = [];
  let searchQ = ctx.state.search || '';
  let activeCategories = ctx.state.categories || [];
  let sortMode = ctx.state.sort || 'volume'; // 'volume' | 'move'
  let selectedMarketTicker = ctx.state.selectedTicker || null;
  let candleData = [];
  let candleLoading = false;
  let candleError = '';
  let lastUpdated = null;
  let refreshTimer = null;
  let showSeriesCount = ctx.state.showSeriesCount || SERIES_SHOW;
  let expandedSeriesMore = ctx.state.expandedSeriesMore || {}; // seriesTicker -> true
  let expandedSeries = ctx.state.expandedSeries || {};

  const CATEGORIES = ['economics', 'politics', 'crypto', 'weather'];

  // ── mount ──────────────────────────────────────────────────────────────────
  ctx.mount.innerHTML = '';
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};display:flex;flex-direction:column;height:100%;overflow:hidden;`;

  // ── top bar ────────────────────────────────────────────────────────────────
  const topBar = document.createElement('div');
  topBar.style.cssText = `display:flex;flex-wrap:wrap;gap:6px;padding:8px 10px 6px;border-bottom:1px solid ${colors.grid};flex-shrink:0;align-items:center;`;

  const searchBox = document.createElement('input');
  searchBox.type = 'text';
  searchBox.placeholder = 'Search markets…';
  searchBox.value = searchQ;
  searchBox.style.cssText = `flex:1;min-width:120px;padding:5px 9px;border-radius:6px;border:1px solid ${colors.grid};background:${dark?'#1e2130':colors.background};color:${colors.text};font-size:13px;outline:none;`;

  const catRow = document.createElement('div');
  catRow.style.cssText = `display:flex;gap:4px;flex-wrap:wrap;`;
  const catPills = {};
  CATEGORIES.forEach(cat => {
    const pill = document.createElement('button');
    pill.textContent = cat[0].toUpperCase() + cat.slice(1);
    pill.dataset.cat = cat;
    catPills[cat] = pill;
    pill.style.cssText = pillStyle(activeCategories.includes(cat));
    pill.addEventListener('click', () => {
      if (activeCategories.includes(cat)) activeCategories = activeCategories.filter(c => c !== cat);
      else activeCategories = [...activeCategories, cat];
      updateCatPills();
      ctx.setState({ categories: activeCategories });
      applyFiltersAndRender();
    });
    catRow.appendChild(pill);
  });

  const sortRow = document.createElement('div');
  sortRow.style.cssText = `display:flex;gap:4px;`;
  ['volume','move'].forEach(s => {
    const btn = document.createElement('button');
    btn.textContent = s === 'volume' ? 'Vol ↓' : 'Move ↓';
    btn.dataset.sort = s;
    btn.style.cssText = sortBtnStyle(sortMode === s);
    btn.addEventListener('click', () => {
      sortMode = s;
      ctx.setState({ sort: s });
      updateSortBtns();
      applyFiltersAndRender();
    });
    sortRow.appendChild(btn);
  });

  const lastUpdEl = document.createElement('span');
  lastUpdEl.style.cssText = `font-size:11px;color:${colors.grid};margin-left:auto;white-space:nowrap;`;

  topBar.appendChild(searchBox);
  topBar.appendChild(catRow);
  topBar.appendChild(sortRow);
  topBar.appendChild(lastUpdEl);
  ctx.mount.appendChild(topBar);

  // ── body split ─────────────────────────────────────────────────────────────
  const body = document.createElement('div');
  body.style.cssText = `display:flex;flex:1;overflow:hidden;`;
  ctx.mount.appendChild(body);

  const listPane = document.createElement('div');
  listPane.style.cssText = `flex:1;overflow-y:auto;padding:6px 8px;`;
  body.appendChild(listPane);

  const chartPane = document.createElement('div');
  chartPane.style.cssText = `width:0;overflow:hidden;transition:width 0.2s;display:flex;flex-direction:column;border-left:1px solid ${colors.grid};`;
  body.appendChild(chartPane);

  // ── helpers ────────────────────────────────────────────────────────────────
  function pillStyle(active) {
    return `padding:3px 9px;border-radius:12px;font-size:12px;cursor:pointer;border:1px solid ${active?colors.accent:colors.grid};background:${active?colors.accent+'22':'transparent'};color:${active?colors.accent:colors.text};transition:all 0.15s;`;
  }
  function sortBtnStyle(active) {
    return `padding:3px 9px;border-radius:6px;font-size:12px;cursor:pointer;border:1px solid ${active?colors.accent:colors.grid};background:${active?colors.accent+'22':'transparent'};color:${active?colors.accent:colors.text};`;
  }
  function updateCatPills() {
    CATEGORIES.forEach(cat => { catPills[cat].style.cssText = pillStyle(activeCategories.includes(cat)); });
  }
  function updateSortBtns() {
    sortRow.querySelectorAll('button').forEach(b => { b.style.cssText = sortBtnStyle(b.dataset.sort === sortMode); });
  }

  function fmtVol(v) {
    if (!v && v !== 0) return '—';
    if (v >= 1_000_000) return '$' + (v/1_000_000).toFixed(1) + 'M';
    if (v >= 1_000) return '$' + (v/1_000).toFixed(0) + 'K';
    return '$' + v.toFixed(0);
  }
  function fmtMove(m) {
    if (m === null || m === undefined || isNaN(m)) return '—';
    const sign = m > 0 ? '+' : '';
    return sign + m.toFixed(1) + ' pp';
  }
  function moveColor(m) {
    if (!m || isNaN(m)) return colors.text;
    return m > 0 ? colors.up : m < 0 ? colors.down : colors.text;
  }

  // ── fetch ──────────────────────────────────────────────────────────────────
  const statusEl = document.createElement('div');
  statusEl.style.cssText = `padding:24px;text-align:center;color:${colors.text};font-size:14px;`;
  statusEl.textContent = 'Loading markets…';
  listPane.appendChild(statusEl);

  async function fetchMarkets() {
    try {
      let all = [];
      let cursor = null;
      for (let p = 0; p < PAGES; p++) {
        let url = 'https://api.elections.kalshi.com/trade-api/v2/events?with_nested_markets=true&limit=200&status=open';
        if (cursor) url += '&cursor=' + encodeURIComponent(cursor);
        const resp = await ctx.data.http({ url, cacheSeconds: 40 });
        if (resp.status !== 200) throw new Error('HTTP ' + resp.status);
        const events = resp.data?.events || [];
        for (const ev of events) {
          const seriesTicker = ev.series_ticker || ev.event_ticker || '—';
          const category = (ev.category || '').toLowerCase();
          for (const mkt of (ev.markets || [])) {
            if (mkt.status && mkt.status !== 'open') continue;
            const yesCents = mkt.yes_bid ?? mkt.last_price ?? 0;
            const prevClose = mkt.previous_price ?? mkt.open_price ?? yesCents;
            const move = yesCents - prevClose;
            const vol = mkt.volume_24h ?? mkt.volume ?? 0;
            all.push({
              ticker: mkt.ticker,
              title: mkt.title || mkt.subtitle || mkt.ticker,
              seriesTicker,
              seriesTitle: ev.title || seriesTicker,
              category,
              yesPct: yesCents,
              move,
              vol,
              closeDate: mkt.close_time || ev.close_time || null,
              noTrades: !mkt.volume || mkt.volume === 0,
              settled: mkt.status === 'settled' || mkt.status === 'finalized',
            });
          }
        }
        cursor = resp.data?.cursor;
        if (!cursor) break;
      }
      allMarkets = all;
      lastUpdated = new Date();
      applyFiltersAndRender();
    } catch(e) {
      statusEl.textContent = 'Failed to load: ' + e.message;
    }
  }

  function applyFiltersAndRender() {
    const q = searchQ.trim().toLowerCase();
    filteredMarkets = allMarkets.filter(m => {
      if (m.settled) return false;
      if (activeCategories.length > 0 && !activeCategories.some(c => m.category.includes(c))) return false;
      if (q && !m.title.toLowerCase().includes(q) && !m.seriesTitle.toLowerCase().includes(q) && !m.category.includes(q)) return false;
      return true;
    });
    renderList();
  }

  // ── render list ────────────────────────────────────────────────────────────
  function renderList() {
    listPane.innerHTML = '';

    if (lastUpdated) {
      lastUpdEl.textContent = 'Updated ' + lastUpdated.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'});
    }

    const total = filteredMarkets.length;

    if (total === 0 && allMarkets.length === 0) {
      const msg = document.createElement('div');
      msg.style.cssText = `padding:32px 16px;text-align:center;color:${colors.grid};font-size:14px;`;
      msg.textContent = 'Loading markets…';
      listPane.appendChild(msg);
      return;
    }

    if (total === 0) {
      const msg = document.createElement('div');
      msg.style.cssText = `padding:32px 16px;text-align:center;color:${colors.grid};font-size:14px;`;
      if (searchQ || activeCategories.length > 0) {
        msg.textContent = 'No markets match your current search or filters — try broadening your search or clearing a category.';
      } else {
        msg.textContent = 'No open markets found right now.';
      }
      listPane.appendChild(msg);
      return;
    }

    // group by series
    const seriesMap = new Map();
    for (const m of filteredMarkets) {
      if (!seriesMap.has(m.seriesTicker)) seriesMap.set(m.seriesTicker, { title: m.seriesTitle, ticker: m.seriesTicker, markets: [] });
      seriesMap.get(m.seriesTicker).markets.push(m);
    }

    // sort series
    const seriesList = [...seriesMap.values()];
    if (sortMode === 'volume') {
      seriesList.sort((a, b) => b.markets.reduce((s, m) => s + m.vol, 0) - a.markets.reduce((s, m) => s + m.vol, 0));
    } else {
      seriesList.sort((a, b) => {
        const maxMove = arr => Math.max(...arr.map(m => Math.abs(m.move)));
        return maxMove(b.markets) - maxMove(a.markets);
      });
    }

    // total count banner
    const countBanner = document.createElement('div');
    countBanner.style.cssText = `font-size:12px;color:${colors.grid};padding:2px 4px 6px;`;
    countBanner.textContent = `${total.toLocaleString()} market${total !== 1 ? 's' : ''} across ${seriesList.length} series`;
    listPane.appendChild(countBanner);

    const visibleSeries = seriesList.slice(0, showSeriesCount);

    visibleSeries.forEach(series => {
      listPane.appendChild(renderSeries(series));
    });

    if (seriesList.length > showSeriesCount) {
      const rem = seriesList.length - showSeriesCount;
      const moreBtn = document.createElement('button');
      moreBtn.textContent = `Show ${rem} more series…`;
      moreBtn.style.cssText = `width:100%;margin-top:6px;padding:8px;background:transparent;border:1px dashed ${colors.grid};border-radius:8px;color:${colors.grid};font-size:13px;cursor:pointer;`;
      moreBtn.addEventListener('click', () => {
        showSeriesCount = seriesList.length;
        ctx.setState({ showSeriesCount });
        renderList();
      });
      listPane.appendChild(moreBtn);
    }
  }

  function renderSeries(series) {
    const wrapper = document.createElement('div');
    wrapper.style.cssText = `margin-bottom:10px;border:1px solid ${colors.grid};border-radius:10px;overflow:hidden;`;

    const collapsed = expandedSeries[series.ticker] === false;
    const showMore = expandedSeriesMore[series.ticker] === true;

    // sort markets within series
    let mktsSorted = [...series.markets];
    if (sortMode === 'volume') mktsSorted.sort((a, b) => b.vol - a.vol);
    else mktsSorted.sort((a, b) => Math.abs(b.move) - Math.abs(a.move));

    const seriesVol = mktsSorted.reduce((s, m) => s + m.vol, 0);

    const header = document.createElement('div');
    header.style.cssText = `display:flex;align-items:center;justify-content:space-between;padding:8px 12px;background:${dark?'#1a1e2e':'#f0f2f7'};cursor:pointer;gap:8px;flex-wrap:wrap;`;
    header.innerHTML = `<span style="font-weight:600;font-size:13px;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(series.title)}</span><span style="font-size:12px;color:${colors.grid};white-space:nowrap;">${mktsSorted.length} market${mktsSorted.length!==1?'s':''} · ${fmtVol(seriesVol)}</span><span style="font-size:11px;color:${colors.grid};">${collapsed?'▶':'▼'}</span>`;
    header.addEventListener('click', () => {
      expandedSeries[series.ticker] = !collapsed;
      ctx.setState({ expandedSeries });
      renderList();
    });
    wrapper.appendChild(header);

    if (collapsed) return wrapper;

    const visibleMkts = showMore ? mktsSorted : mktsSorted.slice(0, MARKETS_PER_SERIES);

    visibleMkts.forEach(m => {
      wrapper.appendChild(renderMarketRow(m));
    });

    if (mktsSorted.length > MARKETS_PER_SERIES && !showMore) {
      const rem = mktsSorted.length - MARKETS_PER_SERIES;
      const moreBtn = document.createElement('div');
      moreBtn.textContent = `+ ${rem} more market${rem!==1?'s':''}`;
      moreBtn.style.cssText = `padding:7px 14px;font-size:12px;color:${colors.accent};cursor:pointer;background:${dark?'#161925':'#f8f9fc'};border-top:1px solid ${colors.grid};`;
      moreBtn.addEventListener('click', () => {
        expandedSeriesMore[series.ticker] = true;
        ctx.setState({ expandedSeriesMore });
        renderList();
      });
      wrapper.appendChild(moreBtn);
    }

    return wrapper;
  }

  function renderMarketRow(m) {
    const row = document.createElement('div');
    const isSelected = m.ticker === selectedMarketTicker;
    row.style.cssText = `display:grid;grid-template-columns:1fr 56px 72px 72px;gap:4px;align-items:center;padding:8px 12px;border-top:1px solid ${colors.grid};cursor:pointer;background:${isSelected?(dark?'#1e2a40':'#eaf2ff'):'transparent'};transition:background 0.1s;`;
    row.addEventListener('mouseenter', () => { if (!isSelected) row.style.background = dark?'#1a1e2e':'#f5f7ff'; });
    row.addEventListener('mouseleave', () => { row.style.background = isSelected?(dark?'#1e2a40':'#eaf2ff'):'transparent'; });

    const titleCell = document.createElement('div');
    titleCell.style.cssText = `min-width:0;`;

    const titleLine = document.createElement('div');
    titleLine.style.cssText = `font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;`;

    if (m.noTrades) {
      titleLine.style.color = colors.grid;
      titleLine.title = m.title + ' — no trades yet';
      titleLine.textContent = m.title;
    } else {
      titleLine.textContent = m.title;
    }

    // probability bar
    const barWrap = document.createElement('div');
    barWrap.style.cssText = `height:3px;background:${colors.grid}44;border-radius:2px;margin-top:3px;width:100%;`;
    const barFill = document.createElement('div');
    const pct = Math.min(100, Math.max(0, m.yesPct));
    barFill.style.cssText = `height:100%;width:${pct}%;background:${colors.accent};border-radius:2px;`;
    barWrap.appendChild(barFill);

    titleCell.appendChild(titleLine);
    titleCell.appendChild(barWrap);

    const yesPctEl = document.createElement('div');
    yesPctEl.style.cssText = `font-size:13px;font-weight:600;text-align:right;color:${colors.text};`;
    yesPctEl.textContent = m.noTrades ? '—' : m.yesPct + '%';

    const moveEl = document.createElement('div');
    moveEl.style.cssText = `font-size:12px;text-align:right;color:${moveColor(m.move)};`;
    moveEl.textContent = m.noTrades ? 'No trades yet' : fmtMove(m.move);

    const volEl = document.createElement('div');
    volEl.style.cssText = `font-size:12px;text-align:right;color:${colors.grid};`;
    volEl.textContent = fmtVol(m.vol);

    row.appendChild(titleCell);
    row.appendChild(yesPctEl);
    row.appendChild(moveEl);
    row.appendChild(volEl);

    row.addEventListener('click', () => {
      if (selectedMarketTicker === m.ticker) {
        selectedMarketTicker = null;
        ctx.setState({ selectedTicker: null });
        closeChart();
      } else {
        selectedMarketTicker = m.ticker;
        ctx.setState({ selectedTicker: m.ticker });
        openChart(m);
      }
      renderList();
    });

    return row;
  }

  // ── chart pane ─────────────────────────────────────────────────────────────
  function closeChart() {
    chartPane.style.width = '0';
    chartPane.style.borderLeft = 'none';
    chartPane.innerHTML = '';
  }

  async function openChart(mkt) {
    chartPane.style.width = '320px';
    chartPane.style.borderLeft = `1px solid ${colors.grid}`;
    chartPane.style.padding = '0';
    chartPane.innerHTML = '';

    const header = document.createElement('div');
    header.style.cssText = `padding:10px 12px 6px;border-bottom:1px solid ${colors.grid};flex-shrink:0;`;
    const titleEl = document.createElement('div');
    titleEl.style.cssText = `font-size:12px;font-weight:600;line-height:1.3;`;
    titleEl.textContent = mkt.title;

    const metaEl = document.createElement('div');
    metaEl.style.cssText = `font-size:11px;color:${colors.grid};margin-top:3px;display:flex;justify-content:space-between;`;
    const currentEl = document.createElement('span');
    currentEl.textContent = mkt.noTrades ? 'No trades yet' : `YES: ${mkt.yesPct}%`;
    currentEl.style.color = colors.accent;
    const resEl = document.createElement('span');
    if (mkt.closeDate) {
      const d = new Date(mkt.closeDate);
      resEl.textContent = 'Resolves ' + d.toLocaleDateString([], {month:'short',day:'numeric',year:'numeric'});
    }
    metaEl.appendChild(currentEl);
    metaEl.appendChild(resEl);

    const closeBtn = document.createElement('button');
    closeBtn.textContent = '✕';
    closeBtn.style.cssText = `float:right;background:none;border:none;color:${colors.grid};cursor:pointer;font-size:14px;margin-top:-2px;`;
    closeBtn.addEventListener('click', () => {
      selectedMarketTicker = null;
      ctx.setState({ selectedTicker: null });
      closeChart();
      renderList();
    });
    header.appendChild(closeBtn);
    header.appendChild(titleEl);
    header.appendChild(metaEl);
    chartPane.appendChild(header);

    const canvasWrap = document.createElement('div');
    canvasWrap.style.cssText = `flex:1;position:relative;overflow:hidden;padding:8px;`;
    chartPane.appendChild(canvasWrap);

    const loadEl = document.createElement('div');
    loadEl.style.cssText = `position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:${colors.grid};font-size:13px;`;
    loadEl.textContent = 'Loading chart…';
    canvasWrap.appendChild(loadEl);

    // fetch candles
    try {
      const now = Math.floor(Date.now() / 1000);
      const start = now - 7 * 24 * 3600;
      const url = `https://api.elections.kalshi.com/trade-api/v2/markets/${encodeURIComponent(mkt.ticker)}/candlesticks?start_ts=${start}&end_ts=${now}&period_interval=60`;
      const resp = await ctx.data.http({ url, cacheSeconds: 60 });

      if (resp.status !== 200) throw new Error('HTTP ' + resp.status);
      const sticks = resp.data?.candlesticks || resp.data?.candles || [];

      loadEl.remove();

      if (sticks.length === 0) {
        const noData = document.createElement('div');
        noData.style.cssText = `display:flex;align-items:center;justify-content:center;height:100%;color:${colors.grid};font-size:13px;text-align:center;padding:16px;`;
        noData.textContent = 'No price history yet — this market has not had enough trading activity to display a chart.';
        canvasWrap.appendChild(noData);
        return;
      }

      drawChart(canvasWrap, sticks, mkt);
    } catch(e) {
      loadEl.textContent = 'Could not load chart: ' + e.message;
    }
  }

  function drawChart(container, sticks, mkt) {
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'width:100%;height:100%;display:block;';
    container.appendChild(canvas);

    function draw() {
      const W = container.clientWidth;
      const H = container.clientHeight;
      canvas.width = W * devicePixelRatio;
      canvas.height = H * devicePixelRatio;
      canvas.style.width = W + 'px';
      canvas.style.height = H + 'px';
      const g = canvas.getContext('2d');
      g.scale(devicePixelRatio, devicePixelRatio);

      // extract close prices (yes price in cents = %)
      const pts = sticks.map(c => ({
        t: c.end_period_ts || c.ts || 0,
        v: c.yes?.close ?? c.close ?? null,
      })).filter(p => p.v !== null);

      if (pts.length === 0) {
        g.fillStyle = colors.grid;
        g.font = '13px system-ui';
        g.textAlign = 'center';
        g.fillText('No price data', W/2, H/2);
        return;
      }

      const PAD = { t: 20, r: 16, b: 32, l: 36 };
      const cw = W - PAD.l - PAD.r;
      const ch = H - PAD.t - PAD.b;

      const vals = pts.map(p => p.v);
      let yMin = Math.max(0, Math.min(...vals) - 5);
      let yMax = Math.min(100, Math.max(...vals) + 5);
      if (yMax - yMin < 10) { yMin = Math.max(0, yMin - 5); yMax = Math.min(100, yMax + 5); }

      const xScale = i => PAD.l + (i / (pts.length - 1 || 1)) * cw;
      const yScale = v => PAD.t + ch - ((v - yMin) / (yMax - yMin || 1)) * ch;

      // grid lines
      g.strokeStyle = colors.grid + '55';
      g.lineWidth = 1;
      const yTicks = 4;
      for (let i = 0; i <= yTicks; i++) {
        const yv = yMin + (yMax - yMin) * (i / yTicks);
        const y = yScale(yv);
        g.beginPath(); g.moveTo(PAD.l, y); g.lineTo(PAD.l + cw, y); g.stroke();
        g.fillStyle = colors.grid;
        g.font = '10px system-ui';
        g.textAlign = 'right';
        g.fillText(Math.round(yv) + '%', PAD.l - 3, y + 3);
      }

      // x-axis labels
      const xLabelCount = Math.min(5, pts.length);
      g.fillStyle = colors.grid;
      g.font = '10px system-ui';
      g.textAlign = 'center';
      for (let i = 0; i < xLabelCount; i++) {
        const idx = Math.round(i * (pts.length - 1) / (xLabelCount - 1 || 1));
        const d = new Date(pts[idx].t * 1000);
        const label = d.toLocaleDateString([], {month:'short',day:'numeric'});
        g.fillText(label, xScale(idx), H - PAD.b + 14);
      }

      // current price line
      const current = mkt.yesPct;
      if (current >= yMin && current <= yMax) {
        const yc = yScale(current);
        g.strokeStyle = colors.accent + '88';
        g.setLineDash([4, 3]);
        g.lineWidth = 1;
        g.beginPath(); g.moveTo(PAD.l, yc); g.lineTo(PAD.l + cw, yc); g.stroke();
        g.setLineDash([]);
        g.fillStyle = colors.accent;
        g.font = 'bold 10px system-ui';
        g.textAlign = 'left';
        g.fillText(current + '%', PAD.l + cw + 2, yc + 3);
      }

      // area fill
      const grad = g.createLinearGradient(0, PAD.t, 0, PAD.t + ch);
      grad.addColorStop(0, colors.accent + '44');
      grad.addColorStop(1, colors.accent + '06');
      g.fillStyle = grad;
      g.beginPath();
      pts.forEach((p, i) => {
        const x = xScale(i), y = yScale(p.v);
        if (i === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      });
      g.lineTo(xScale(pts.length - 1), PAD.t + ch);
      g.lineTo(xScale(0), PAD.t + ch);
      g.closePath();
      g.fill();

      // line
      g.strokeStyle = colors.accent;
      g.lineWidth = 1.5;
      g.lineJoin = 'round';
      g.beginPath();
      pts.forEach((p, i) => {
        const x = xScale(i), y = yScale(p.v);
        if (i === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      });
      g.stroke();

      // dot at last point
      const lx = xScale(pts.length - 1);
      const ly = yScale(pts[pts.length - 1].v);
      g.beginPath();
      g.arc(lx, ly, 4, 0, Math.PI * 2);
      g.fillStyle = colors.accent;
      g.fill();
    }

    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(container);
    ctx.onCleanup(() => ro.disconnect());
  }

  // ── search handler ─────────────────────────────────────────────────────────
  let searchTimer = null;
  searchBox.addEventListener('input', () => {
    searchQ = searchBox.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      ctx.setState({ search: searchQ });
      showSeriesCount = SERIES_SHOW;
      ctx.setState({ showSeriesCount: SERIES_SHOW });
      applyFiltersAndRender();
    }, 250);
  });

  // ── initial restore ────────────────────────────────────────────────────────
  const loadingEl = document.createElement('div');
  loadingEl.style.cssText = `padding:32px 16px;text-align:center;color:${colors.grid};font-size:14px;`;
  loadingEl.textContent = 'Fetching Kalshi markets…';
  listPane.appendChild(loadingEl);

  await fetchMarkets();

  // restore selected market after first load
  if (selectedMarketTicker) {
    const m = allMarkets.find(m => m.ticker === selectedMarketTicker);
    if (m) openChart(m);
  }

  // ── auto-refresh ───────────────────────────────────────────────────────────
  refreshTimer = setInterval(async () => {
    await fetchMarkets();
    if (selectedMarketTicker) {
      const m = allMarkets.find(m => m.ticker === selectedMarketTicker);
      if (m) {
        // update chart header only
        const currentEl = chartPane.querySelector('[data-role="current"]');
        if (currentEl) currentEl.textContent = `YES: ${m.yesPct}%`;
      }
    }
  }, REFRESH_MS);
  ctx.onCleanup(() => clearInterval(refreshTimer));

  function esc(s) {
    return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  }
}
