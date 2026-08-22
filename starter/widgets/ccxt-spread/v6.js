
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Persist state ─────────────────────────────────────────────────────────
  const saved = ctx.state;
  let base     = saved.base     || 'BTC';
  let quote    = saved.quote    || 'USDT';
  let paused   = saved.paused   || false;
  let interval = saved.interval || 15;

  // ── Symbol helpers ────────────────────────────────────────────────────────
  const sym = (b, q) => ({
    kraken: `${b}${q}`,
    okx:    `${b}-${q}`,
    kucoin: `${b}-${q}`,
    bybit:  `${b}${q}`,
  });

  const VENUES = [
    { id: 'kraken', label: 'Kraken',  provider: 'kraken' },
    { id: 'okx',    label: 'OKX',     provider: 'okx'    },
    { id: 'kucoin', label: 'KuCoin',  provider: 'kucoin' },
    { id: 'bybit',  label: 'Bybit',   provider: 'bybit'  },
  ];

  // ── Dispersion history: timestamp → { prices } ────────────────────────────
  // Keyed by minute timestamp (unix seconds, floored to minute)
  const dispersionMap = new Map(); // ts → { v1price, v2price, … }

  // ── Layout ────────────────────────────────────────────────────────────────
  const el = ctx.mount;
  el.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};display:flex;flex-direction:column;height:100%;overflow:hidden;box-sizing:border-box;padding:10px 14px 8px;gap:8px;`;

  // Header
  const header = el.appendChild(document.createElement('div'));
  header.style.cssText = 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;';

  const title = header.appendChild(document.createElement('div'));
  title.style.cssText = 'font-size:15px;font-weight:700;flex:0 0 auto;';
  title.textContent = 'Cross-Exchange Price Comparison';

  const spacer = header.appendChild(document.createElement('div'));
  spacer.style.flex = '1';

  // Pair input
  const pairWrap = header.appendChild(document.createElement('div'));
  pairWrap.style.cssText = 'display:flex;align-items:center;gap:4px;';

  const baseIn = pairWrap.appendChild(document.createElement('input'));
  baseIn.value = base;
  baseIn.style.cssText = `width:52px;padding:3px 6px;border-radius:5px;border:1px solid ${colors.grid};background:${colors.background};color:${colors.text};font-size:13px;text-align:center;text-transform:uppercase;`;

  const slash = pairWrap.appendChild(document.createElement('span'));
  slash.textContent = '/';
  slash.style.cssText = 'color:#888;font-size:13px;';

  const quoteIn = pairWrap.appendChild(document.createElement('input'));
  quoteIn.value = quote;
  quoteIn.style.cssText = `width:52px;padding:3px 6px;border-radius:5px;border:1px solid ${colors.grid};background:${colors.background};color:${colors.text};font-size:13px;text-align:center;text-transform:uppercase;`;

  const goBtn = pairWrap.appendChild(document.createElement('button'));
  goBtn.textContent = 'Go';
  goBtn.style.cssText = `padding:3px 10px;border-radius:5px;border:none;background:${colors.accent};color:#fff;font-size:13px;cursor:pointer;`;

  // Controls row
  const controls = el.appendChild(document.createElement('div'));
  controls.style.cssText = 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;';

  const pauseBtn = controls.appendChild(document.createElement('button'));
  pauseBtn.style.cssText = `padding:3px 10px;border-radius:5px;border:1px solid ${colors.grid};background:${colors.background};color:${colors.text};font-size:12px;cursor:pointer;`;

  const countdownEl = controls.appendChild(document.createElement('span'));
  countdownEl.style.cssText = 'font-size:12px;color:#888;min-width:60px;';

  const intLabel = controls.appendChild(document.createElement('span'));
  intLabel.textContent = 'Refresh:';
  intLabel.style.cssText = 'font-size:12px;color:#888;';

  const intSel = controls.appendChild(document.createElement('select'));
  intSel.style.cssText = `font-size:12px;padding:2px 4px;border-radius:4px;border:1px solid ${colors.grid};background:${colors.background};color:${colors.text};cursor:pointer;`;
  [[10,'10s'],[15,'15s'],[30,'30s'],[60,'1m'],[120,'2m']].forEach(([v,l]) => {
    const o = intSel.appendChild(document.createElement('option'));
    o.value = v; o.textContent = l;
    if (v === interval) o.selected = true;
  });

  // Symbol legend (venue rows)
  const legend = el.appendChild(document.createElement('div'));
  legend.style.cssText = `display:grid;grid-template-columns:repeat(${VENUES.length},1fr);gap:6px;`;

  // Stats bar
  const statsBar = el.appendChild(document.createElement('div'));
  statsBar.style.cssText = `display:flex;gap:10px;flex-wrap:wrap;padding:5px 8px;background:${dark?'#1a1a2e':'#f0f0f8'};border-radius:6px;font-size:12px;`;

  // Chart area
  const chartWrap = el.appendChild(document.createElement('div'));
  chartWrap.style.cssText = 'flex:1;min-height:0;position:relative;';

  const canvas = chartWrap.appendChild(document.createElement('canvas'));
  canvas.style.cssText = 'width:100%;height:100%;display:block;';

  const chartMsg = chartWrap.appendChild(document.createElement('div'));
  chartMsg.style.cssText = `position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:13px;color:#888;pointer-events:none;`;

  const ccxtNote = el.appendChild(document.createElement('div'));
  ccxtNote.style.cssText = `font-size:11px;color:#888;padding:3px 0 0;line-height:1.5;`;
  ccxtNote.innerHTML = `<b>CCXT</b> is a unified adapter that speaks to 100+ exchanges through one interface — add it from the <i>Connect data</i> panel (choose an exchange in the dropdown, no credentials needed for public data) and it will appear here automatically.`;

  // ── Resize observer ────────────────────────────────────────────────────────
  let cw = 0, ch = 0;
  const ro = new ResizeObserver(() => {
    const r = canvas.getBoundingClientRect();
    cw = r.width * devicePixelRatio | 0;
    ch = r.height * devicePixelRatio | 0;
    canvas.width = cw;
    canvas.height = ch;
    drawChart();
  });
  ro.observe(canvas);
  ctx.onCleanup(() => ro.disconnect());

  // ── Venue state ───────────────────────────────────────────────────────────
  let venueState = {}; // id → { price, error, symbol }

  // ── Draw helpers ──────────────────────────────────────────────────────────
  function renderLegend() {
    legend.innerHTML = '';
    const symbols = sym(base, quote);
    VENUES.forEach(v => {
      const cell = legend.appendChild(document.createElement('div'));
      const vs = venueState[v.id];
      const ok = vs && !vs.error;
      const err = vs && vs.error;
      cell.style.cssText = `padding:4px 6px;border-radius:5px;border:1px solid ${colors.grid};font-size:11px;opacity:${err?0.45:1};`;
      cell.innerHTML = `<div style="font-weight:700;font-size:12px;">${v.label}</div>
        <div style="font-family:monospace;color:${ok?colors.accent:'#888'};${err?'text-decoration:line-through;':''}${err?'font-size:10px;':''}">
          ${symbols[v.id]}
        </div>
        ${err?`<div style="font-size:10px;color:#c77;margin-top:2px;" title="${(vs.error||'').replace(/"/g,'&quot;')}">${truncErr(vs.error)}</div>`:''}`;
    });
  }

  function truncErr(e) {
    if (!e) return '';
    const s = String(e);
    if (s.toLowerCase().includes('not listed') || s.toLowerCase().includes('404') || s.toLowerCase().includes('symbol')) return 'Pair not listed';
    if (s.toLowerCase().includes('network') || s.toLowerCase().includes('timeout')) return 'Network error';
    if (s.length > 38) return s.slice(0, 35) + '…';
    return s;
  }

  function renderStats(bpsNow) {
    statsBar.innerHTML = '';
    const vals = dispersionSeries();
    const bpsList = vals.map(r => r.bps);
    const live  = VENUES.filter(v => venueState[v.id] && !venueState[v.id].error).length;
    const total = VENUES.length;

    const prices = VENUES.map(v => venueState[v.id]?.price).filter(Boolean);
    const spread = prices.length >= 2 ? (Math.max(...prices) - Math.min(...prices)) : 0;
    const mid    = prices.length ? prices.reduce((a,b)=>a+b,0)/prices.length : 0;

    const stats = [
      { label:'Venues live',  value:`${live} / ${total}` },
      { label:'Spread (bps)', value: bpsNow != null ? bpsNow.toFixed(1) : '—' },
      { label:`Spread (${quote})`, value: mid>0 ? spread.toFixed(mid>100?2:4) : '—' },
      { label:'24h avg (bps)',value: bpsList.length ? (bpsList.reduce((a,b)=>a+b,0)/bpsList.length).toFixed(1) : '—' },
      { label:'24h max (bps)',value: bpsList.length ? Math.max(...bpsList).toFixed(1) : '—' },
    ];
    stats.forEach(s => {
      const d = statsBar.appendChild(document.createElement('div'));
      d.style.cssText = 'display:flex;flex-direction:column;gap:1px;padding:0 6px;border-right:1px solid '+colors.grid+';';
      d.innerHTML = `<span style="color:#888">${s.label}</span><span style="font-weight:700">${s.value}</span>`;
    });
  }

  function renderTable() {
    // sort prices ascending, failed at bottom
    const rows = VENUES.map(v => ({...v, ...venueState[v.id]}));
    const live = rows.filter(r => !r.error && r.price);
    const dead = rows.filter(r => r.error || !r.price);
    live.sort((a,b) => a.price - b.price);

    const prices = live.map(r => r.price);
    const mid = prices.length ? prices.reduce((a,b)=>a+b,0)/prices.length : 0;
    const minP = prices.length ? Math.min(...prices) : 0;
    const maxP = prices.length ? Math.max(...prices) : 0;

    // bps now
    const bpsNow = mid > 0 ? (maxP - minP) / mid * 10000 : null;

    // update stats
    renderStats(bpsNow);

    return bpsNow;
  }

  // ── Dispersion series ─────────────────────────────────────────────────────
  function dispersionSeries() {
    const out = [];
    dispersionMap.forEach((prices, ts) => {
      const vals = Object.values(prices).filter(Boolean);
      if (vals.length < 2) return;
      const mn = Math.min(...vals), mx = Math.max(...vals);
      const md = vals.reduce((a,b)=>a+b,0)/vals.length;
      out.push({ ts, bps: md > 0 ? (mx-mn)/md*10000 : 0 });
    });
    out.sort((a,b) => a.ts - b.ts);
    return out;
  }

  // ── Chart ─────────────────────────────────────────────────────────────────
  function drawChart() {
    const g = canvas.getContext('2d');
    if (!g) return;
    g.clearRect(0, 0, cw, ch);

    const series = dispersionSeries();
    const PAD = { t: 10, r: 10, b: 28, l: 48 };
    const W = cw - PAD.l - PAD.r;
    const H = ch - PAD.t - PAD.b;

    if (!series.length || series.every(r => r.bps === 0)) {
      chartMsg.textContent = 'Collecting history…';
      chartMsg.style.display = 'flex';
      return;
    }
    chartMsg.style.display = 'none';

    const bpsVals = series.map(r => r.bps);
    const maxBps  = Math.max(...bpsVals) * 1.1 || 1;
    const avgBps  = bpsVals.reduce((a,b)=>a+b,0)/bpsVals.length;
    const ts0 = series[0].ts, ts1 = series[series.length-1].ts;
    const tsRange = ts1 - ts0 || 1;

    const xOf = ts => PAD.l + (ts - ts0) / tsRange * W;
    const yOf = v  => PAD.t + H - (v / maxBps) * H;

    // Grid lines
    g.strokeStyle = colors.grid;
    g.lineWidth = 0.5 * devicePixelRatio;
    [0, 0.25, 0.5, 0.75, 1].forEach(f => {
      const y = PAD.t + H * f;
      g.beginPath(); g.moveTo(PAD.l, y); g.lineTo(PAD.l + W, y); g.stroke();
      g.fillStyle = '#888';
      g.font = `${10*devicePixelRatio}px system-ui`;
      g.textAlign = 'right';
      g.fillText((maxBps*(1-f)).toFixed(1), PAD.l - 4*devicePixelRatio, y + 3*devicePixelRatio);
    });

    // Area fill
    const grad = g.createLinearGradient(0, PAD.t, 0, PAD.t+H);
    grad.addColorStop(0, colors.accent + '88');
    grad.addColorStop(1, colors.accent + '11');
    g.beginPath();
    g.moveTo(xOf(series[0].ts), PAD.t+H);
    series.forEach(r => g.lineTo(xOf(r.ts), yOf(r.bps)));
    g.lineTo(xOf(series[series.length-1].ts), PAD.t+H);
    g.closePath();
    g.fillStyle = grad;
    g.fill();

    // Line
    g.beginPath();
    g.strokeStyle = colors.accent;
    g.lineWidth = 1.5 * devicePixelRatio;
    series.forEach((r,i) => i===0 ? g.moveTo(xOf(r.ts),yOf(r.bps)) : g.lineTo(xOf(r.ts),yOf(r.bps)));
    g.stroke();

    // Avg dashed line
    const ay = yOf(avgBps);
    g.beginPath();
    g.strokeStyle = dark ? '#aaa' : '#666';
    g.lineWidth = devicePixelRatio;
    g.setLineDash([4*devicePixelRatio, 4*devicePixelRatio]);
    g.moveTo(PAD.l, ay); g.lineTo(PAD.l+W, ay);
    g.stroke();
    g.setLineDash([]);
    g.fillStyle = dark ? '#aaa' : '#666';
    g.font = `${9*devicePixelRatio}px system-ui`;
    g.textAlign = 'left';
    g.fillText(`avg ${avgBps.toFixed(1)}`, PAD.l+2*devicePixelRatio, ay - 3*devicePixelRatio);

    // X-axis labels
    g.fillStyle = '#888';
    g.font = `${9*devicePixelRatio}px system-ui`;
    g.textAlign = 'center';
    const nLabels = Math.min(6, series.length);
    for (let i = 0; i <= nLabels; i++) {
      const ts = ts0 + tsRange * i / nLabels;
      const x  = xOf(ts);
      const d  = new Date(ts * 1000);
      const lbl = d.toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'});
      g.fillText(lbl, x, PAD.t + H + 16*devicePixelRatio);
    }

    // Y-axis label
    g.save();
    g.translate(10*devicePixelRatio, PAD.t + H/2);
    g.rotate(-Math.PI/2);
    g.textAlign = 'center';
    g.fillText('bps', 0, 0);
    g.restore();
  }

  // ── Seed from historical candles ──────────────────────────────────────────
  async function seedHistory() {
    const symbols = sym(base, quote);
    const results = await Promise.all(
      VENUES.map(async v => {
        try {
          const candles = await ctx.data.history({
            symbol:   symbols[v.id],
            interval: '1m',
            limit:    1440,
            provider: v.provider,
          });
          return { id: v.id, candles };
        } catch(e) {
          return { id: v.id, candles: [] };
        }
      })
    );

    // Merge into dispersionMap by minute timestamp
    results.forEach(({ id, candles }) => {
      candles.forEach(c => {
        const ts = Math.floor(c.time / 60) * 60;
        if (!dispersionMap.has(ts)) dispersionMap.set(ts, {});
        dispersionMap.get(ts)[id] = c.close;
      });
    });

    // Drop any minute that has fewer than 2 venues
    dispersionMap.forEach((prices, ts) => {
      if (Object.values(prices).filter(Boolean).length < 2) dispersionMap.delete(ts);
    });

    // Prune to last 24h
    const cutoff = Math.floor(Date.now()/1000) - 86400;
    dispersionMap.forEach((_, ts) => { if (ts < cutoff) dispersionMap.delete(ts); });

    drawChart();
  }

  // ── Live price fetch ──────────────────────────────────────────────────────
  async function fetchPrices() {
    const symbols = sym(base, quote);
    await Promise.all(
      VENUES.map(async v => {
        try {
          const candles = await ctx.data.history({
            symbol:   symbols[v.id],
            interval: '1m',
            limit:    2,
            provider: v.provider,
          });
          if (!candles || !candles.length) throw new Error('No data returned');
          const last = candles[candles.length - 1];
          venueState[v.id] = { price: last.close, error: null, symbol: symbols[v.id] };

          // Record into dispersion map
          const ts = Math.floor(last.time / 60) * 60;
          if (!dispersionMap.has(ts)) dispersionMap.set(ts, {});
          dispersionMap.get(ts)[v.id] = last.close;

          // Prune old
          const cutoff = Math.floor(Date.now()/1000) - 86400;
          dispersionMap.forEach((_,t) => { if (t < cutoff) dispersionMap.delete(t); });
        } catch(e) {
          venueState[v.id] = { price: null, error: e.message || String(e), symbol: symbols[v.id] };
        }
      })
    );

    renderLegend();
    renderTable();
    drawChart();
  }

  // ── Countdown / interval ─────────────────────────────────────────────────
  let countdown = 0;
  let tickTimer = null;

  function updatePauseBtn() {
    pauseBtn.textContent = paused ? '▶ Resume' : '⏸ Pause';
  }
  updatePauseBtn();

  function startCountdown() {
    countdown = interval;
    if (tickTimer) clearInterval(tickTimer);
    tickTimer = setInterval(() => {
      if (!paused) {
        countdown--;
        countdownEl.textContent = `Next in ${countdown}s`;
        if (countdown <= 0) {
          countdown = interval;
          fetchPrices();
        }
      } else {
        countdownEl.textContent = 'Paused';
      }
    }, 1000);
  }
  ctx.onCleanup(() => { if (tickTimer) clearInterval(tickTimer); });

  // ── Events ────────────────────────────────────────────────────────────────
  pauseBtn.onclick = () => {
    paused = !paused;
    updatePauseBtn();
    ctx.setState({ paused });
  };

  intSel.onchange = () => {
    interval = +intSel.value;
    ctx.setState({ interval });
    countdown = interval;
  };

  function applyPair() {
    const b = baseIn.value.trim().toUpperCase();
    const q = quoteIn.value.trim().toUpperCase();
    if (!b || !q) return;
    base = b; quote = q;
    venueState = {};
    dispersionMap.clear();
    ctx.setState({ base, quote });
    ctx.emit('symbol', `${base}/${quote}`);
    renderLegend();
    seedHistory().then(() => fetchPrices());
  }

  goBtn.onclick = applyPair;
  [baseIn, quoteIn].forEach(inp => {
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') applyPair(); });
  });

  // Wire: incoming symbol changes
  const offSym = ctx.on('symbol', s => {
    if (!s) return;
    const parts = String(s).toUpperCase().split(/[\/\-_]/);
    if (parts.length < 2) return;
    const [nb, nq] = parts;
    if (nb === base && nq === quote) return;
    base = nb; quote = nq;
    baseIn.value = base; quoteIn.value = quote;
    venueState = {};
    dispersionMap.clear();
    ctx.setState({ base, quote });
    renderLegend();
    seedHistory().then(() => fetchPrices());
  });
  ctx.onCleanup(offSym);

  // ── Boot ──────────────────────────────────────────────────────────────────
  // Draw loading state immediately
  chartMsg.textContent = 'Seeding from 1-minute candles…';
  chartMsg.style.display = 'flex';
  renderLegend();

  await seedHistory();
  await fetchPrices();
  startCountdown();
}
