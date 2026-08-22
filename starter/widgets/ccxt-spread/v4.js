
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── state ────────────────────────────────────────────────────────────────
  let base  = (ctx.state.base  || 'BTC').toUpperCase();
  let quote = (ctx.state.quote || 'USDT').toUpperCase();

  // ── styles ────────────────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { background: ${colors.background}; }
    #root { display: flex; flex-direction: column; height: 100%; padding: 12px; font-family: system-ui, sans-serif; color: ${colors.text}; background: ${colors.background}; }
    #header { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; flex-wrap: wrap; }
    #header h2 { font-size: 15px; font-weight: 700; flex: 1; min-width: 120px; }
    .inp { background: ${dark ? '#1e1e2e' : '#f0f0f5'}; border: 1px solid ${dark ? '#333' : '#ccc'}; border-radius: 6px; color: ${colors.text}; padding: 5px 9px; font-size: 13px; width: 70px; text-transform: uppercase; }
    .sep { font-size: 14px; color: ${colors.text}; opacity: .5; }
    .btn { background: ${colors.accent}; border: none; border-radius: 6px; color: #fff; padding: 5px 14px; font-size: 13px; cursor: pointer; font-weight: 600; }
    #symbols { display: flex; gap: 14px; margin-bottom: 10px; flex-wrap: wrap; }
    .sym-chip { font-size: 10px; color: ${colors.text}; opacity: .55; background: ${dark ? '#1a1a2a' : '#f0f0f5'}; border-radius: 4px; padding: 2px 7px; }
    .sym-chip span { opacity: 1; font-weight: 600; color: ${colors.text}; }
    #stats { display: flex; gap: 12px; margin-bottom: 10px; flex-wrap: wrap; }
    .stat { background: ${dark ? '#1a1a2a' : '#f5f5ff'}; border-radius: 8px; padding: 6px 12px; min-width: 90px; }
    .stat-label { font-size: 10px; opacity: .55; text-transform: uppercase; letter-spacing: .04em; }
    .stat-val { font-size: 16px; font-weight: 700; color: ${colors.accent}; }
    #chart-wrap { flex: 1; min-height: 0; position: relative; margin-bottom: 6px; }
    #chart-wrap canvas { width: 100% !important; height: 100% !important; }
    #status { font-size: 11px; opacity: .45; text-align: right; }
    #error-msg { color: #e05; font-size: 13px; padding: 20px; }
  `;
  document.head.appendChild(style);

  const root = document.createElement('div');
  root.id = 'root';
  root.innerHTML = `
    <div id="header">
      <h2>Cross-Exchange Spread</h2>
      <input id="inp-base"  class="inp" value="${base}"  maxlength="10" style="width:65px"/>
      <span class="sep">/</span>
      <input id="inp-quote" class="inp" value="${quote}" maxlength="10" style="width:65px"/>
      <button class="btn" id="go-btn">Go</button>
    </div>
    <div id="symbols"></div>
    <div id="stats">
      <div class="stat"><div class="stat-label">Current</div><div class="stat-val" id="s-cur">—</div></div>
      <div class="stat"><div class="stat-label">24h Avg</div><div class="stat-val" id="s-avg">—</div></div>
      <div class="stat"><div class="stat-label">24h Max</div><div class="stat-val" id="s-max">—</div></div>
      <div class="stat"><div class="stat-label">24h Min</div><div class="stat-val" id="s-min">—</div></div>
      <div class="stat"><div class="stat-label">Venues</div><div class="stat-val" id="s-venues">—</div></div>
    </div>
    <div id="chart-wrap"><canvas id="cv"></canvas></div>
    <div id="status" id="st">Loading…</div>
  `;
  ctx.mount.appendChild(root);

  // ── venue definitions ─────────────────────────────────────────────────────
  const venues = [
    {
      id: 'kraken',   label: 'Kraken',
      sym: (b, q) => `${b}${q}`,
      fetch: async (b, q) => {
        const sym = `${b}${q}`;
        const url = `https://api.kraken.com/0/public/OHLC?pair=${sym}&interval=1&since=${Math.floor(Date.now()/1000) - 90*60}`;
        const r = await ctx.data.http({ url, cacheSeconds: 0 });
        if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
        const d = r.data;
        if (d.error && d.error.length) throw new Error(d.error[0]);
        const keys = Object.keys(d.result || {}).filter(k => k !== 'last');
        if (!keys.length) throw new Error('Pair not listed');
        const rows = d.result[keys[0]];
        if (!rows || !rows.length) throw new Error('No data');
        return rows.map(c => ({ t: c[0] * 1000, p: parseFloat(c[4]) }));
      }
    },
    {
      id: 'okx',      label: 'OKX',
      sym: (b, q) => `${b}-${q}`,
      fetch: async (b, q) => {
        const sym = `${b}-${q}`;
        const url = `https://www.okx.com/api/v5/market/candles?instId=${sym}&bar=1m&limit=1440`;
        const r = await ctx.data.http({ url, cacheSeconds: 0 });
        if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
        const d = r.data;
        if (d.code !== '0') throw new Error(d.msg || `Code ${d.code}`);
        if (!d.data || !d.data.length) throw new Error('Pair not listed');
        return d.data.map(c => ({ t: parseInt(c[0]), p: parseFloat(c[4]) })).reverse();
      }
    },
    {
      id: 'kucoin',   label: 'KuCoin',
      sym: (b, q) => `${b}-${q}`,
      fetch: async (b, q) => {
        const sym = `${b}-${q}`;
        const now = Math.floor(Date.now() / 1000);
        const start = now - 1440 * 60;
        const url = `https://api.kucoin.com/api/v1/market/candles?type=1min&symbol=${sym}&startAt=${start}&endAt=${now}`;
        const r = await ctx.data.http({ url, cacheSeconds: 0 });
        if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
        const d = r.data;
        if (d.code !== '200000') throw new Error(d.msg || `Code ${d.code}`);
        if (!d.data || !d.data.length) throw new Error('Pair not listed');
        return d.data.map(c => ({ t: parseInt(c[0]) * 1000, p: parseFloat(c[2]) })).reverse();
      }
    },
    {
      id: 'bybit',    label: 'Bybit',
      sym: (b, q) => `${b}${q}`,
      fetch: async (b, q) => {
        const sym = `${b}${q}`;
        const url = `https://api.bybit.com/v5/market/kline?category=spot&symbol=${sym}&interval=1&limit=1440`;
        const r = await ctx.data.http({ url, cacheSeconds: 0 });
        if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
        const d = r.data;
        if (d.retCode !== 0) throw new Error(d.retMsg || `Code ${d.retCode}`);
        const list = d.result?.list;
        if (!list || !list.length) throw new Error('Pair not listed');
        return list.map(c => ({ t: parseInt(c[0]), p: parseFloat(c[4]) })).reverse();
      }
    },
  ];

  // ── symbol legend ────────────────────────────────────────────────────────
  function renderSymbols() {
    const el = document.getElementById('symbols');
    el.innerHTML = venues.map(v =>
      `<div class="sym-chip">${v.label}: <span>${v.sym(base, quote)}</span></div>`
    ).join('');
  }

  // ── chart ────────────────────────────────────────────────────────────────
  let Chart;

  async function loadChart() {
    const m = await import('https://esm.sh/chart.js@4/auto');
    Chart = m.default || m.Chart;
  }

  let chart = null;

  function buildChart(labels, dispBps, avgBps) {
    const canvas = document.getElementById('cv');
    if (!canvas) return;
    if (chart) { chart.destroy(); chart = null; }

    const grad = canvas.getContext('2d').createLinearGradient(0, 0, 0, canvas.offsetHeight || 200);
    grad.addColorStop(0, colors.accent + 'aa');
    grad.addColorStop(1, colors.accent + '11');

    chart = new Chart(canvas, {
      type: 'line',
      data: {
        labels,
        datasets: [
          {
            label: 'Spread (bps)',
            data: dispBps,
            borderColor: colors.accent,
            backgroundColor: grad,
            borderWidth: 1.5,
            pointRadius: 0,
            fill: true,
            tension: 0.2,
          },
          {
            label: '24h Avg',
            data: Array(labels.length).fill(avgBps),
            borderColor: colors.up,
            borderDash: [4, 4],
            borderWidth: 1.2,
            pointRadius: 0,
            fill: false,
          }
        ]
      },
      options: {
        animation: false,
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: dark ? '#1a1a2a' : '#fff',
            titleColor: colors.text,
            bodyColor: colors.text,
            borderColor: colors.grid,
            borderWidth: 1,
            callbacks: {
              label: ctx2 => ` ${ctx2.parsed.y?.toFixed(1)} bps`
            }
          }
        },
        scales: {
          x: {
            ticks: {
              color: colors.text, maxRotation: 0, autoSkip: true, maxTicksLimit: 8,
              font: { size: 10 }
            },
            grid: { color: colors.grid + '44' }
          },
          y: {
            ticks: { color: colors.text, font: { size: 10 } },
            grid: { color: colors.grid + '44' }
          }
        }
      }
    });
  }

  // ── align candles by timestamp ────────────────────────────────────────────
  function alignCandles(results) {
    // results: array of { candles: [{t, p}], label }
    const maps = results.map(r => {
      const m = new Map();
      r.candles.forEach(c => m.set(Math.round(c.t / 60000) * 60000, c.p));
      return m;
    });

    // intersect all timestamps
    let common = null;
    for (const m of maps) {
      const keys = new Set(m.keys());
      common = common ? new Set([...common].filter(k => keys.has(k))) : keys;
    }
    if (!common || !common.size) return [];

    const sorted = [...common].sort((a, b) => a - b);
    return sorted.map(t => {
      const prices = maps.map(m => m.get(t));
      return { t, prices };
    });
  }

  // ── load data ─────────────────────────────────────────────────────────────
  async function load() {
    document.getElementById('status').textContent = 'Fetching…';
    // clear stats
    ['s-cur','s-avg','s-max','s-min','s-venues'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.textContent = '—';
    });

    // fetch all venues in parallel; capture failures individually
    const fetched = await Promise.all(
      venues.map(async v => {
        try {
          const candles = await v.fetch(base, quote);
          return { id: v.id, label: v.label, candles, error: null };
        } catch (e) {
          return { id: v.id, label: v.label, candles: null, error: e.message || String(e) };
        }
      })
    );

    const ok   = fetched.filter(f => f.candles && f.candles.length > 0);
    const bad  = fetched.filter(f => !f.candles || f.candles.length === 0);

    // update status chip colour per venue
    updateSymbolChips(bad);

    if (ok.length < 2) {
      const msg = ok.length === 0
        ? `No venues returned data for ${base}/${quote}`
        : `Only 1 venue live — need ≥2 for spread`;
      document.getElementById('status').textContent = msg;
      if (chart) { chart.destroy(); chart = null; }
      return;
    }

    const aligned = alignCandles(ok);
    if (!aligned.length) {
      document.getElementById('status').textContent = 'No overlapping timestamps across venues';
      if (chart) { chart.destroy(); chart = null; }
      return;
    }

    // compute dispersion bps = (max-min)/median * 10000
    const dispBps = aligned.map(row => {
      const prices = row.prices;
      const mx = Math.max(...prices);
      const mn = Math.min(...prices);
      const sorted = [...prices].sort((a,b)=>a-b);
      const mid = sorted.length % 2 === 0
        ? (sorted[sorted.length/2-1] + sorted[sorted.length/2]) / 2
        : sorted[Math.floor(sorted.length/2)];
      return mid > 0 ? (mx - mn) / mid * 10000 : 0;
    });

    const labels = aligned.map(row => {
      const d = new Date(row.t);
      return `${d.getHours().toString().padStart(2,'0')}:${d.getMinutes().toString().padStart(2,'0')}`;
    });

    const avg = dispBps.reduce((a,b)=>a+b,0) / dispBps.length;
    const max = Math.max(...dispBps);
    const min = Math.min(...dispBps);
    const cur = dispBps[dispBps.length - 1];

    document.getElementById('s-cur').textContent   = cur.toFixed(1)  + ' bps';
    document.getElementById('s-avg').textContent   = avg.toFixed(1)  + ' bps';
    document.getElementById('s-max').textContent   = max.toFixed(1)  + ' bps';
    document.getElementById('s-min').textContent   = min.toFixed(1)  + ' bps';
    document.getElementById('s-venues').textContent = `${ok.length} / ${venues.length}`;

    buildChart(labels, dispBps, avg);

    const errSummary = bad.length
      ? `  ·  ${bad.map(b => `${b.label}: ${b.error}`).join('  |  ')}`
      : '';
    document.getElementById('status').textContent =
      `Updated ${new Date().toLocaleTimeString()}  ·  ${ok.length} venues live${errSummary}`;
  }

  // ── colour the symbol chips to indicate down/missing venues ──────────────
  function updateSymbolChips(bad) {
    const badIds = new Set(bad.map(b => b.id));
    const badMap = {};
    bad.forEach(b => { badMap[b.id] = b.error; });

    const el = document.getElementById('symbols');
    el.innerHTML = venues.map(v => {
      const isDown = badIds.has(v.id);
      const reason = badMap[v.id] || '';
      const opacity = isDown ? '0.4' : '1';
      const strikeStyle = isDown ? 'text-decoration:line-through;' : '';
      const title = isDown ? ` title="${reason}"` : '';
      return `<div class="sym-chip" style="opacity:${opacity}"${title}>${v.label}: <span style="${strikeStyle}">${v.sym(base, quote)}</span>${isDown ? ` <em style="font-style:normal;font-size:9px;color:#e05;opacity:1">(${truncErr(reason)})</em>` : ''}</div>`;
    }).join('');
  }

  function truncErr(s) {
    if (!s) return 'error';
    return s.length > 28 ? s.slice(0, 28) + '…' : s;
  }

  // ── pair change ──────────────────────────────────────────────────────────
  function applyPair(newBase, newQuote) {
    base  = newBase.toUpperCase().trim();
    quote = newQuote.toUpperCase().trim();
    if (!base || !quote) return;
    ctx.setState({ base, quote });
    document.querySelector('#header h2').textContent = `Cross-Exchange Spread · ${base}/${quote}`;
    renderSymbols();
    load();
  }

  document.getElementById('go-btn').addEventListener('click', () => {
    applyPair(
      document.getElementById('inp-base').value,
      document.getElementById('inp-quote').value
    );
  });

  ['inp-base','inp-quote'].forEach(id => {
    document.getElementById(id).addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        applyPair(
          document.getElementById('inp-base').value,
          document.getElementById('inp-quote').value
        );
      }
    });
  });

  // ── wire: accept symbol from other widgets ────────────────────────────────
  const offSym = ctx.on('symbol', s => {
    if (!s || typeof s !== 'string') return;
    const parts = s.replace(/[-_/]/g, '/').split('/');
    if (parts.length === 2) {
      document.getElementById('inp-base').value  = parts[0].toUpperCase();
      document.getElementById('inp-quote').value = parts[1].toUpperCase();
      applyPair(parts[0], parts[1]);
    }
  });
  ctx.onCleanup(offSym);

  // ── polling ───────────────────────────────────────────────────────────────
  await loadChart();
  renderSymbols();
  document.querySelector('#header h2').textContent = `Cross-Exchange Spread · ${base}/${quote}`;
  await load();

  const timer = setInterval(load, 60_000);
  ctx.onCleanup(() => {
    clearInterval(timer);
    if (chart) { chart.destroy(); chart = null; }
  });

  ctx.onResume(() => load());
}
