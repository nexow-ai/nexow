
export async function render(ctx) {
  const { mount, theme } = ctx;
  const c = theme.colors;

  mount.innerHTML = '';
  mount.style.cssText = `background:${c.background};color:${c.text};font-family:sans-serif;display:flex;flex-direction:column;padding:12px;box-sizing:border-box;height:100%;`;

  // Header
  const header = document.createElement('div');
  header.style.cssText = `display:flex;align-items:baseline;gap:8px;margin-bottom:8px;flex-shrink:0;`;
  header.innerHTML = `<span style="font-size:15px;font-weight:700;color:${c.text}">BTC/USDT Cross-Exchange Dispersion</span><span style="font-size:11px;color:${c.text}66">max − min across venues, basis points, 24h</span>`;
  mount.appendChild(header);

  // Loading
  const loading = document.createElement('div');
  loading.style.cssText = `flex:1;display:flex;align-items:center;justify-content:center;color:${c.text}66;font-size:13px;`;
  loading.textContent = 'Loading 24h of candles from all venues…';
  mount.appendChild(loading);

  // Fetch 1-minute candles from all venues simultaneously
  // Use 1440 candles = 24h @ 1m interval
  const LIMIT = 1440;
  const SYMBOL = 'BTC/USDT';
  const INTERVAL = '1m';

  const venues = [
    { label: 'Kraken',  provider: 'kraken' },
    { label: 'OKX',     provider: 'okx' },
    { label: 'KuCoin',  provider: 'kucoin' },
    { label: 'Bybit',   provider: 'bybit' },
  ];

  let results;
  try {
    results = await Promise.all(
      venues.map(v =>
        ctx.data.history({ symbol: SYMBOL, interval: INTERVAL, limit: LIMIT, provider: v.provider })
          .then(candles => ({ label: v.label, candles, error: null }))
          .catch(err => ({ label: v.label, candles: [], error: err?.message || String(err) }))
      )
    );
  } catch (e) {
    loading.textContent = `Error: ${e?.message || e}`;
    return;
  }

  // Find candles with at least 2 valid venues
  // Align by time: build a map of time -> prices across venues
  const timeMap = new Map(); // time -> { label: price }

  for (const { label, candles } of results) {
    if (!candles) continue;
    for (const c of candles) {
      if (!timeMap.has(c.time)) timeMap.set(c.time, {});
      timeMap.get(c.time)[label] = c.close;
    }
  }

  // Build dispersion series: for each timestamp where >= 2 venues have data
  const series = [];
  for (const [time, prices] of timeMap) {
    const vals = Object.values(prices).filter(p => p > 0);
    if (vals.length < 2) continue;
    const mn = Math.min(...vals);
    const mx = Math.max(...vals);
    const med = vals.reduce((a, b) => a + b, 0) / vals.length;
    const bps = ((mx - mn) / med) * 10000;
    series.push({ time, bps, venueCount: vals.length });
  }

  series.sort((a, b) => a.time - b.time);

  // Trim to last 24h
  const now = Date.now() / 1000;
  const cutoff = now - 86400;
  const trimmed = series.filter(s => s.time >= cutoff);
  const chartData = trimmed.length > 10 ? trimmed : series.slice(-1440);

  loading.remove();

  if (chartData.length < 2) {
    const msg = document.createElement('div');
    msg.style.cssText = `flex:1;display:flex;align-items:center;justify-content:center;color:${c.text}66;font-size:13px;`;
    msg.textContent = 'Not enough overlapping data across venues. Try again shortly.';
    mount.appendChild(msg);
    return;
  }

  // Stats bar
  const bpsVals = chartData.map(d => d.bps);
  const avgBps  = bpsVals.reduce((a, b) => a + b, 0) / bpsVals.length;
  const maxBps  = Math.max(...bpsVals);
  const minBps  = Math.min(...bpsVals);
  const latBps  = bpsVals[bpsVals.length - 1];

  const stats = document.createElement('div');
  stats.style.cssText = `display:flex;gap:16px;margin-bottom:10px;flex-shrink:0;`;

  const mkStat = (label, val, color) => {
    const d = document.createElement('div');
    d.style.cssText = `display:flex;flex-direction:column;`;
    d.innerHTML = `<span style="font-size:10px;color:${c.text}66;text-transform:uppercase;letter-spacing:.5px;">${label}</span><span style="font-size:17px;font-weight:700;color:${color || c.text}">${val.toFixed(1)} <span style="font-size:11px;font-weight:400">bps</span></span>`;
    return d;
  };

  stats.appendChild(mkStat('Now', latBps, latBps > avgBps * 1.5 ? c.down : c.accent));
  stats.appendChild(mkStat('24h Avg', avgBps, c.text));
  stats.appendChild(mkStat('24h Max', maxBps, c.down));
  stats.appendChild(mkStat('24h Min', minBps, c.up));
  mount.appendChild(stats);

  // Venue error notices
  const errors = results.filter(r => r.error);
  if (errors.length) {
    const note = document.createElement('div');
    note.style.cssText = `font-size:10px;color:${c.text}55;margin-bottom:6px;flex-shrink:0;`;
    note.textContent = `⚠ Excluded (no data): ${errors.map(e => e.label).join(', ')}`;
    mount.appendChild(note);
  }

  // Chart container
  const chartWrap = document.createElement('div');
  chartWrap.style.cssText = `flex:1;min-height:0;position:relative;`;
  mount.appendChild(chartWrap);

  // Draw chart with lightweight-charts
  const { createChart } = await import('https://esm.sh/lightweight-charts@4');

  const chart = createChart(chartWrap, {
    width: chartWrap.clientWidth,
    height: chartWrap.clientHeight,
    layout: { background: { color: 'transparent' }, textColor: c.text },
    grid: { vertLines: { color: c.grid + '44' }, horzLines: { color: c.grid + '44' } },
    crosshair: { mode: 1 },
    rightPriceScale: { borderColor: c.grid },
    timeScale: { borderColor: c.grid, timeVisible: true, secondsVisible: false },
    handleScroll: true,
    handleScale: true,
  });

  // Area series for dispersion
  const area = chart.addAreaSeries({
    lineColor: c.accent,
    topColor: c.accent + '66',
    bottomColor: c.accent + '08',
    lineWidth: 2,
    priceFormat: { type: 'custom', formatter: v => v.toFixed(1) + ' bps' },
    title: 'Spread (bps)',
  });

  area.setData(chartData.map(d => ({ time: d.time, value: d.bps })));
  chart.timeScale().fitContent();

  // Avg line
  const avgLine = chart.addLineSeries({
    color: c.text + '55',
    lineWidth: 1,
    lineStyle: 2, // dashed
    priceFormat: { type: 'custom', formatter: v => v.toFixed(1) + ' bps' },
    title: 'Avg',
  });
  avgLine.setData(chartData.map(d => ({ time: d.time, value: avgBps })));

  // Resize observer
  const ro = new ResizeObserver(() => {
    chart.applyOptions({
      width: chartWrap.clientWidth,
      height: chartWrap.clientHeight,
    });
  });
  ro.observe(chartWrap);

  // Theme change
  ctx.onThemeChange(t => {
    chart.applyOptions({
      layout: { background: { color: 'transparent' }, textColor: t.colors.text },
      grid: { vertLines: { color: t.colors.grid + '44' }, horzLines: { color: t.colors.grid + '44' } },
    });
    area.applyOptions({ lineColor: t.colors.accent, topColor: t.colors.accent + '66', bottomColor: t.colors.accent + '08' });
    avgLine.applyOptions({ color: t.colors.text + '55' });
  });

  ctx.onCleanup(() => {
    ro.disconnect();
    chart.remove();
  });
}
