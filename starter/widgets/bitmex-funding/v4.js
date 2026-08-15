export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── persisted state ─────────────────────────────────────────────────────────
  const saved = ctx.state;
  let sortKey   = saved.sortKey   || 'annRate';
  let sortDir   = saved.sortDir   || -1;          // -1 desc, 1 asc
  let filterTxt = saved.filterTxt || '';
  let selectedSym = saved.selectedSym || null;

  // ── root layout ─────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};display:flex;flex-direction:column;height:100%;overflow:hidden;`;

  ctx.mount.innerHTML = `
    <style>
      .fr-wrap{display:flex;flex-direction:column;height:100%;overflow:hidden}
      .fr-header{flex:0 0 auto;padding:10px 14px 6px;border-bottom:1px solid ${colors.grid}}
      .fr-header-top{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
      .fr-title{font-size:13px;font-weight:700;opacity:.85;white-space:nowrap}
      .fr-countdown{font-size:19px;font-weight:700;letter-spacing:.5px;font-variant-numeric:tabular-nums;flex:1;text-align:center}
      .fr-countdown small{font-size:10px;font-weight:400;opacity:.6;display:block;text-align:center;margin-top:1px}
      .fr-updated{font-size:10px;opacity:.45;white-space:nowrap;text-align:right}
      .fr-controls{display:flex;align-items:center;gap:8px;margin-top:7px;flex-wrap:wrap}
      .fr-search{background:${dark?'rgba(255,255,255,.07)':'rgba(0,0,0,.06)'};border:1px solid ${colors.grid};border-radius:6px;padding:4px 8px;color:${colors.text};font-size:12px;width:140px;outline:none}
      .fr-search:focus{border-color:${colors.accent}}
      .fr-sort-pill{background:transparent;border:1px solid ${colors.grid};border-radius:14px;padding:3px 10px;font-size:11px;cursor:pointer;color:${colors.text};white-space:nowrap;transition:background .15s}
      .fr-sort-pill.active{background:${colors.accent};border-color:${colors.accent};color:#fff;font-weight:600}
      .fr-refresh{background:transparent;border:1px solid ${colors.grid};border-radius:6px;padding:3px 8px;font-size:12px;cursor:pointer;color:${colors.text};margin-left:auto}
      .fr-refresh:hover{border-color:${colors.accent};color:${colors.accent}}
      .fr-board-wrap{flex:1 1 0;overflow:auto;min-height:0}
      .fr-table{width:100%;border-collapse:collapse;font-size:12px}
      .fr-table th{position:sticky;top:0;background:${colors.background};padding:6px 10px;text-align:right;font-size:10px;text-transform:uppercase;letter-spacing:.5px;opacity:.55;cursor:pointer;white-space:nowrap;border-bottom:1px solid ${colors.grid};user-select:none}
      .fr-table th:first-child{text-align:left}
      .fr-table th:hover{opacity:.9}
      .fr-table td{padding:6px 10px;text-align:right;border-bottom:1px solid ${dark?'rgba(255,255,255,.04)':'rgba(0,0,0,.04)'};}
      .fr-table td:first-child{text-align:left}
      .fr-table tr.fr-row{cursor:pointer;transition:filter .1s}
      .fr-table tr.fr-row:hover{filter:brightness(1.2)}
      .fr-table tr.fr-row.selected td{outline:1px solid ${colors.accent};outline-offset:-1px}
      .fr-badge{font-size:9px;font-weight:700;padding:1px 4px;border-radius:3px;margin-left:4px;vertical-align:middle;letter-spacing:.3px}
      .fr-direction{font-size:9px;font-weight:700;padding:1px 5px;border-radius:3px;white-space:nowrap}
      .fr-detail{flex:0 0 auto;border-top:2px solid ${colors.accent};background:${dark?'rgba(255,255,255,.03)':'rgba(0,0,0,.02)'};padding:10px 14px 0}
      .fr-detail-title{font-size:12px;font-weight:700;margin-bottom:6px;opacity:.8}
      .fr-charts-row{display:flex;gap:8px;height:160px}
      .fr-chart-box{flex:1;min-width:0}
      .fr-chart-label{font-size:10px;opacity:.5;margin-bottom:2px}
      .fr-err{padding:40px;text-align:center;opacity:.5;font-size:13px}
      .fr-ann-bar{display:inline-block;height:6px;border-radius:2px;vertical-align:middle;margin-left:5px;min-width:2px;opacity:.6}
    </style>
    <div class="fr-wrap">
      <div class="fr-header">
        <div class="fr-header-top">
          <div class="fr-title">BitMEX Funding Radar</div>
          <div class="fr-countdown" id="countdown">--:--:--<small>next funding stamp</small></div>
          <div class="fr-updated" id="updated"></div>
        </div>
        <div class="fr-controls">
          <input class="fr-search" id="search" placeholder="Filter symbol…" value="${filterTxt}">
          <button class="fr-sort-pill${sortKey==='rate'?' active':''}" data-sort="rate">Rate ▸</button>
          <button class="fr-sort-pill${sortKey==='annRate'?' active':''}" data-sort="annRate">Ann. Rate ▸</button>
          <button class="fr-sort-pill${sortKey==='vol24h'?' active':''}" data-sort="vol24h">24h Vol ▸</button>
          <button class="fr-refresh" id="refreshBtn">↻ Refresh</button>
        </div>
      </div>
      <div class="fr-board-wrap" id="boardWrap">
        <div class="fr-err" id="loadingMsg">Loading…</div>
      </div>
      <div class="fr-detail" id="detail" style="display:none"></div>
    </div>
  `;

  // ── element refs ─────────────────────────────────────────────────────────────
  const countdownEl = ctx.mount.querySelector('#countdown');
  const updatedEl   = ctx.mount.querySelector('#updated');
  const boardWrap   = ctx.mount.querySelector('#boardWrap');
  const loadingMsg  = ctx.mount.querySelector('#loadingMsg');
  const detailEl    = ctx.mount.querySelector('#detail');
  const searchEl    = ctx.mount.querySelector('#search');
  const refreshBtn  = ctx.mount.querySelector('#refreshBtn');

  // ── data ─────────────────────────────────────────────────────────────────────
  let instruments = [];
  let lastFetchMs = 0;
  let nextFundingTs = null; // unix ms

  // ── countdown ticker ─────────────────────────────────────────────────────────
  let countdownRaf = 0;
  function tickCountdown() {
    if (nextFundingTs) {
      const diff = Math.max(0, nextFundingTs - Date.now());
      const h = Math.floor(diff / 3600000);
      const m = Math.floor((diff % 3600000) / 60000);
      const s = Math.floor((diff % 60000) / 1000);
      const hh = String(h).padStart(2,'0');
      const mm = String(m).padStart(2,'0');
      const ss = String(s).padStart(2,'0');
      countdownEl.innerHTML = `${hh}:${mm}:${ss}<small>next funding stamp</small>`;
    }
    countdownRaf = requestAnimationFrame(tickCountdown);
  }
  countdownRaf = requestAnimationFrame(tickCountdown);
  ctx.onCleanup(() => cancelAnimationFrame(countdownRaf));

  // ── fetch instruments ─────────────────────────────────────────────────────────
  async function fetchInstruments() {
    const url = `https://www.bitmex.com/api/v1/instrument?filter=%7B%22state%22%3A%22Open%22%2C%22typ%22%3A%22FFWCSX%22%7D&columns=symbol,markPrice,lastPrice,prevClosePrice,fundingRate,fundingTimestamp,indicativeFundingRate,volume24h,turnover24h,isInverse,quoteCurrency&count=60`;
    const res = await ctx.data.http({ url, cacheSeconds: 25 });
    if (res.status !== 200) throw new Error(`BitMEX returned HTTP ${res.status}`);
    if (!Array.isArray(res.data) || res.data.length === 0) throw new Error('BitMEX returned no instruments');
    return res.data;
  }

  // ── row colour from funding rate ──────────────────────────────────────────────
  function rowBg(rate) {
    if (rate === null || rate === undefined) return 'transparent';
    const abs = Math.abs(rate);
    // scale: 0.0001 (typical) → mild, 0.003+ → intense
    const intensity = Math.min(abs / 0.003, 1);
    const alpha = 0.08 + intensity * 0.28;
    if (rate > 0) return dark
      ? `rgba(220,80,60,${alpha})`
      : `rgba(200,40,20,${alpha})`;
    return dark
      ? `rgba(30,180,130,${alpha})`
      : `rgba(10,150,110,${alpha})`;
  }

  function dirBadge(rate) {
    if (rate === null || rate === undefined || rate === 0) return '';
    if (rate > 0) return `<span class="fr-direction" style="background:rgba(220,80,60,.25);color:#e05040">L→S</span>`;
    return `<span class="fr-direction" style="background:rgba(30,180,130,.25);color:#1eb88a">S→L</span>`;
  }

  function annBar(annPct, maxAnn) {
    if (!annPct || maxAnn === 0) return '';
    const w = Math.min(Math.abs(annPct) / maxAnn * 44, 44);
    const col = annPct > 0 ? '#e05040' : '#1eb88a';
    return `<span class="fr-ann-bar" style="width:${w}px;background:${col}"></span>`;
  }

  // ── render board ──────────────────────────────────────────────────────────────
  function renderBoard() {
    if (!instruments.length) return;

    const filt = filterTxt.toLowerCase().trim();
    let rows = instruments.filter(r => !filt || r.symbol.toLowerCase().includes(filt));

    rows.sort((a, b) => {
      const av = sortKey === 'vol24h' ? (a.volume24h||0)
               : sortKey === 'rate'   ? (a.fundingRate||0)
               :                        annualize(a.fundingRate);
      const bv = sortKey === 'vol24h' ? (b.volume24h||0)
               : sortKey === 'rate'   ? (b.fundingRate||0)
               :                        annualize(b.fundingRate);
      return (bv - av) * sortDir * -1; // sortDir -1 = desc (biggest first)
    });

    const maxAnn = Math.max(...rows.map(r => Math.abs(annualize(r.fundingRate))));

    if (!rows.length) {
      boardWrap.innerHTML = `<div class="fr-err">No contracts match "${filt}"</div>`;
      return;
    }

    // sort header arrows
    const arrowFor = k => k === sortKey ? (sortDir === -1 ? ' ▼' : ' ▲') : '';

    const tableHtml = `
      <table class="fr-table">
        <thead>
          <tr>
            <th data-col="symbol">Symbol</th>
            <th data-col="rate">Funding${arrowFor('rate')}</th>
            <th data-col="annRate">Ann. Rate${arrowFor('annRate')}</th>
            <th>Direction</th>
            <th>Mark Price</th>
            <th>24h Chg</th>
            <th data-col="vol24h">24h Vol${arrowFor('vol24h')}</th>
          </tr>
        </thead>
        <tbody>
          ${rows.map(r => {
            const rate = r.fundingRate ?? 0;
            const ratePct = (rate * 100).toFixed(4);
            const ann = annualize(rate);
            const annPct = ann.toFixed(2);
            const chg = r.prevClosePrice ? ((r.lastPrice - r.prevClosePrice) / r.prevClosePrice * 100) : null;
            const chgStr = chg !== null ? (chg >= 0 ? '+' : '') + chg.toFixed(2) + '%' : '—';
            const chgColor = chg === null ? colors.text : chg >= 0 ? colors.up : colors.down;
            const vol = fmtVol(r.volume24h);
            const mark = fmtPrice(r.markPrice, r.quoteCurrency);
            const typTag = r.isInverse ? 'INV' : r.quoteCurrency === 'USDT' ? 'LIN' : 'QTO';
            const typColor = r.isInverse ? colors.accent : r.quoteCurrency === 'USDT' ? '#9c6cf7' : '#f0a040';
            const isSelected = r.symbol === selectedSym;
            return `<tr class="fr-row${isSelected?' selected':''}" data-sym="${r.symbol}" style="background:${rowBg(rate)}">
              <td><b>${r.symbol}</b><span class="fr-badge" style="background:${typColor}22;color:${typColor}">${typTag}</span></td>
              <td style="color:${rate>0?'#e05040':rate<0?'#1eb88a':colors.text};font-weight:600">${ratePct}%</td>
              <td style="color:${ann>0?'#e05040':ann<0?'#1eb88a':colors.text};font-weight:600">${annPct}%${annBar(ann, maxAnn)}</td>
              <td>${dirBadge(rate)}</td>
              <td>${mark}</td>
              <td style="color:${chgColor}">${chgStr}</td>
              <td style="opacity:.75">${vol}</td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>`;

    boardWrap.innerHTML = tableHtml;

    // click to select / deselect
    boardWrap.querySelectorAll('.fr-row').forEach(tr => {
      tr.addEventListener('click', () => {
        const sym = tr.dataset.sym;
        if (selectedSym === sym) {
          selectedSym = null;
          ctx.setState({ selectedSym: null });
          detailEl.style.display = 'none';
          renderBoard();
        } else {
          selectedSym = sym;
          ctx.setState({ selectedSym: sym });
          renderBoard();
          loadDetail(sym);
        }
      });
    });

    // col header sort
    boardWrap.querySelectorAll('th[data-col]').forEach(th => {
      th.addEventListener('click', () => {
        const col = th.dataset.col;
        if (col === 'symbol') return;
        const colKey = col === 'rate' ? 'rate' : col === 'vol24h' ? 'vol24h' : 'annRate';
        if (sortKey === colKey) sortDir = sortDir * -1;
        else { sortKey = colKey; sortDir = -1; }
        ctx.setState({ sortKey, sortDir });
        renderBoard();
      });
    });

    // re-open detail if we still have one
    if (selectedSym && instruments.find(r => r.symbol === selectedSym)) {
      detailEl.style.display = '';
    }
  }

  // ── detail strip ──────────────────────────────────────────────────────────────
  let detailChart = null;
  let detailCleanup = null;

  async function loadDetail(sym) {
    detailEl.style.display = '';
    detailEl.innerHTML = `<div class="fr-detail-title">${sym} — loading history…</div><div class="fr-charts-row"><div class="fr-chart-box" id="dFunding"></div><div class="fr-chart-box" id="dPrice"></div></div>`;

    try {
      const [fundRes, priceRes] = await Promise.all([
        ctx.data.http({ url: `https://www.bitmex.com/api/v1/funding?symbol=${sym}&count=200&reverse=true`, cacheSeconds: 60 }),
        ctx.data.http({ url: `https://www.bitmex.com/api/v1/trade/bucketed?binSize=1h&symbol=${sym}&count=200&reverse=true`, cacheSeconds: 60 })
      ]);

      if (fundRes.status !== 200) throw new Error(`Funding fetch failed: HTTP ${fundRes.status}`);
      if (priceRes.status !== 200) throw new Error(`Price fetch failed: HTTP ${priceRes.status}`);

      const fundingData = (fundRes.data || []).reverse();
      const priceData   = (priceRes.data || []).reverse();

      if (!fundingData.length) throw new Error('No funding history');

      const meanRate = fundingData.reduce((s, d) => s + d.fundingRate, 0) / fundingData.length;

      detailEl.innerHTML = `
        <div class="fr-detail-title">${sym} — last ${fundingData.length} funding stamps · mean ${(meanRate*100).toFixed(4)}%</div>
        <div class="fr-charts-row">
          <div class="fr-chart-box"><div class="fr-chart-label">Funding Rate (8h)</div><div id="dFunding" style="height:130px"></div></div>
          <div class="fr-chart-box"><div class="fr-chart-label">Price (1h)</div><div id="dPrice" style="height:130px"></div></div>
        </div>`;

      if (detailCleanup) { detailCleanup(); detailCleanup = null; }

      const echarts = (await import('https://esm.sh/echarts@5')).default || (await import('https://esm.sh/echarts@5'));
      const ec = echarts.init || echarts.default?.init;
      const echartsLib = typeof echarts.init === 'function' ? echarts : (await import('https://esm.sh/echarts@5/dist/echarts.esm.min.js'));

      const fundEl  = detailEl.querySelector('#dFunding');
      const priceEl = detailEl.querySelector('#dPrice');

      // --- funding bar chart ---
      const fChart = echartsLib.init(fundEl, dark ? 'dark' : null, { renderer: 'canvas' });
      const fTimes = fundingData.map(d => d.timestamp.slice(0,16).replace('T',' '));
      const fRates = fundingData.map(d => +(d.fundingRate * 100).toFixed(5));
      fChart.setOption({
        backgroundColor: 'transparent',
        animation: false,
        grid: { top: 8, bottom: 28, left: 44, right: 8 },
        xAxis: { type: 'category', data: fTimes, axisLabel: { fontSize: 9, color: colors.text+'88', rotate: 30, interval: Math.floor(fTimes.length / 5) }, axisLine: { lineStyle: { color: colors.grid } }, splitLine: { show: false } },
        yAxis: { type: 'value', axisLabel: { fontSize: 9, color: colors.text+'88', formatter: v => v + '%' }, splitLine: { lineStyle: { color: colors.grid, type: 'dashed', opacity: .4 } } },
        series: [
          {
            type: 'bar',
            data: fRates.map(v => ({ value: v, itemStyle: { color: v >= 0 ? 'rgba(220,80,60,.75)' : 'rgba(30,180,130,.75)' } })),
            barMaxWidth: 8
          },
          {
            type: 'line',
            data: Array(fRates.length).fill(+(meanRate*100).toFixed(5)),
            symbol: 'none',
            lineStyle: { color: colors.accent, type: 'dashed', width: 1.5 },
            z: 10
          }
        ],
        tooltip: { trigger: 'axis', backgroundColor: colors.background, borderColor: colors.grid, textStyle: { color: colors.text, fontSize: 11 }, formatter: p => `${p[0].name}<br/>${(+p[0].value).toFixed(4)}%` }
      });

      // --- price line chart ---
      const pChart = echartsLib.init(priceEl, dark ? 'dark' : null, { renderer: 'canvas' });
      const pTimes = priceData.map(d => d.timestamp.slice(0,16).replace('T',' '));
      const pClose = priceData.map(d => d.close);
      pChart.setOption({
        backgroundColor: 'transparent',
        animation: false,
        grid: { top: 8, bottom: 28, left: 52, right: 8 },
        xAxis: { type: 'category', data: pTimes, axisLabel: { fontSize: 9, color: colors.text+'88', rotate: 30, interval: Math.floor(pTimes.length / 5) }, axisLine: { lineStyle: { color: colors.grid } }, splitLine: { show: false } },
        yAxis: { type: 'value', scale: true, axisLabel: { fontSize: 9, color: colors.text+'88', formatter: v => fmtShort(v) }, splitLine: { lineStyle: { color: colors.grid, type: 'dashed', opacity: .4 } } },
        series: [{ type: 'line', data: pClose, symbol: 'none', lineStyle: { color: colors.accent, width: 1.5 }, areaStyle: { color: { type: 'linear', x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: colors.accent + '44' }, { offset: 1, color: colors.accent + '00' }] } } }],
        tooltip: { trigger: 'axis', backgroundColor: colors.background, borderColor: colors.grid, textStyle: { color: colors.text, fontSize: 11 } }
      });

      detailCleanup = () => { fChart.dispose(); pChart.dispose(); };

      const ro = new ResizeObserver(() => { fChart.resize(); pChart.resize(); });
      ro.observe(fundEl); ro.observe(priceEl);
      ctx.onCleanup(() => { ro.disconnect(); if (detailCleanup) detailCleanup(); });

    } catch(e) {
      detailEl.innerHTML = `<div class="fr-err">⚠ ${e.message}</div>`;
    }
  }

  // ── main fetch + render ───────────────────────────────────────────────────────
  async function refresh() {
    try {
      instruments = await fetchInstruments();
      lastFetchMs = Date.now();

      // derive next funding ts from first instrument
      const ft = instruments[0]?.fundingTimestamp;
      nextFundingTs = ft ? new Date(ft).getTime() : null;

      // update board
      if (boardWrap.querySelector('.fr-err')) boardWrap.innerHTML = '';
      renderBoard();

      // refresh detail if open
      if (selectedSym) loadDetail(selectedSym);

      updatedEl.textContent = 'just now';
      updateUpdatedLabel();
    } catch(e) {
      loadingMsg && (loadingMsg.style.display = '');
      boardWrap.innerHTML = `<div class="fr-err">⚠ ${e.message || 'Failed to load BitMEX data.'}<br><small style="opacity:.6">Check your connection or try refreshing.</small></div>`;
      updatedEl.textContent = 'error';
    }
  }

  // "updated Xs ago" label
  let updatedInterval = setInterval(() => updateUpdatedLabel(), 5000);
  ctx.onCleanup(() => clearInterval(updatedInterval));
  function updateUpdatedLabel() {
    if (!lastFetchMs) return;
    const s = Math.floor((Date.now() - lastFetchMs) / 1000);
    updatedEl.textContent = s < 5 ? 'just now' : `updated ${s}s ago`;
  }

  // auto-refresh every 30s
  let refreshTimer = setInterval(refresh, 30000);
  ctx.onCleanup(() => clearInterval(refreshTimer));

  ctx.onResume(() => refresh());

  // ── sort pill buttons ─────────────────────────────────────────────────────────
  ctx.mount.querySelectorAll('.fr-sort-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      const k = btn.dataset.sort;
      if (sortKey === k) sortDir = sortDir * -1;
      else { sortKey = k; sortDir = -1; }
      ctx.setState({ sortKey, sortDir });
      ctx.mount.querySelectorAll('.fr-sort-pill').forEach(b => b.classList.toggle('active', b.dataset.sort === sortKey));
      renderBoard();
    });
  });

  // ── search ────────────────────────────────────────────────────────────────────
  searchEl.addEventListener('input', () => {
    filterTxt = searchEl.value;
    ctx.setState({ filterTxt });
    renderBoard();
  });

  // ── manual refresh ────────────────────────────────────────────────────────────
  refreshBtn.addEventListener('click', () => refresh());

  // ── helpers ──────────────────────────────────────────────────────────────────
  function annualize(rate) {
    if (rate === null || rate === undefined) return 0;
    return rate * 3 * 365 * 100; // 3 payments/day × 365 days
  }

  function fmtPrice(p, quote) {
    if (p === null || p === undefined) return '—';
    if (p < 0.01) return p.toFixed(6);
    if (p < 10)   return p.toFixed(4);
    return p.toLocaleString(undefined, { maximumFractionDigits: 2 });
  }

  function fmtShort(v) {
    if (v >= 1e6) return (v/1e6).toFixed(1)+'M';
    if (v >= 1e3) return (v/1e3).toFixed(1)+'K';
    return v.toFixed(2);
  }

  function fmtVol(v) {
    if (!v) return '—';
    if (v >= 1e9) return (v/1e9).toFixed(2)+'B';
    if (v >= 1e6) return (v/1e6).toFixed(2)+'M';
    if (v >= 1e3) return (v/1e3).toFixed(1)+'K';
    return v.toLocaleString();
  }

  // ── initial load ──────────────────────────────────────────────────────────────
  await refresh();

  // restore detail strip if symbol was selected
  if (selectedSym && instruments.find(r => r.symbol === selectedSym)) {
    loadDetail(selectedSym);
  }
}
