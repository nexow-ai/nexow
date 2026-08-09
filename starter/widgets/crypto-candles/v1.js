export async function render(ctx) {
  const { colors, dark } = ctx.theme;
  const SYMBOL = 'BTCUSDT';
  const INTERVAL = '15m';
  const LIMIT = 300;
  const BASE = 'https://api.binance.com';

  // ── Layout ──────────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    display:flex; flex-direction:column; height:100%; background:${colors.background};
    font-family:system-ui,sans-serif; color:${colors.text}; overflow:hidden;
  `;

  // Header
  const header = document.createElement('div');
  header.style.cssText = `
    display:flex; align-items:center; gap:10px; padding:10px 14px 6px;
    flex-shrink:0;
  `;

  const titleEl = document.createElement('div');
  titleEl.style.cssText = `font-size:15px; font-weight:700; letter-spacing:.5px;`;
  titleEl.textContent = `${SYMBOL}  ·  ${INTERVAL}`;

  const priceEl = document.createElement('div');
  priceEl.style.cssText = `font-size:20px; font-weight:700; margin-left:6px;`;
  priceEl.textContent = '—';

  const badge = document.createElement('div');
  badge.style.cssText = `
    font-size:12px; font-weight:600; padding:3px 8px; border-radius:99px;
    background:${colors.grid}; color:${colors.text};
  `;
  badge.textContent = '…';

  header.append(titleEl, priceEl, badge);

  // Chart container
  const chartWrap = document.createElement('div');
  chartWrap.style.cssText = `flex:1; min-height:0; position:relative;`;

  ctx.mount.append(header, chartWrap);

  // Loading state
  const loadMsg = document.createElement('div');
  loadMsg.style.cssText = `
    position:absolute; inset:0; display:flex; align-items:center; justify-content:center;
    color:${colors.text}; opacity:.5; font-size:14px;
  `;
  loadMsg.textContent = 'Loading…';
  chartWrap.appendChild(loadMsg);

  // ── Library ─────────────────────────────────────────────────────────────────
  const { createChart, CandlestickSeries, HistogramSeries, CrosshairMode } =
    await import('https://esm.sh/lightweight-charts@4');

  // ── Create chart ────────────────────────────────────────────────────────────
  const makeOpts = () => ({
    layout: { background: { color: colors.background }, textColor: colors.text },
    grid: { vertLines: { color: colors.grid }, horzLines: { color: colors.grid } },
    crosshair: { mode: CrosshairMode ? CrosshairMode.Normal : 1 },
    rightPriceScale: { borderColor: colors.grid },
    timeScale: { borderColor: colors.grid, timeVisible: true, secondsVisible: false },
    width: chartWrap.clientWidth,
    height: chartWrap.clientHeight,
  });

  const chart = createChart(chartWrap, makeOpts());

  // Pane 1 – candlesticks
  const candleSeries = chart.addSeries(CandlestickSeries, {
    upColor: colors.up,
    downColor: colors.down,
    borderUpColor: colors.up,
    borderDownColor: colors.down,
    wickUpColor: colors.up,
    wickDownColor: colors.down,
  });

  // Pane 2 – volume
  const volumeSeries = chart.addSeries(HistogramSeries, {
    color: colors.up,
    priceFormat: { type: 'volume' },
    priceScaleId: 'vol',
  });
  chart.priceScale('vol').applyOptions({
    scaleMargins: { top: 0.8, bottom: 0 },
  });

  // ── Fetch klines ─────────────────────────────────────────────────────────────
  async function loadData() {
    const [klinesRes, tickerRes] = await Promise.all([
      ctx.data.http({
        url: `${BASE}/api/v3/klines?symbol=${SYMBOL}&interval=${INTERVAL}&limit=${LIMIT}`,
        cacheSeconds: 30,
      }),
      ctx.data.http({
        url: `${BASE}/api/v3/ticker/24hr?symbol=${SYMBOL}`,
        cacheSeconds: 30,
      }),
    ]);

    if (klinesRes.status !== 200) {
      loadMsg.textContent = `Error ${klinesRes.status}: ${klinesRes.text?.slice(0, 80)}`;
      return;
    }

    loadMsg.remove();

    const raw = klinesRes.data; // array of arrays
    const candles = raw.map(r => ({
      time: Math.floor(r[0] / 1000),
      open: parseFloat(r[1]),
      high: parseFloat(r[2]),
      low: parseFloat(r[3]),
      close: parseFloat(r[4]),
      volume: parseFloat(r[5]),
    }));

    candleSeries.setData(candles);
    volumeSeries.setData(
      candles.map(c => ({
        time: c.time,
        value: c.volume,
        color: c.close >= c.open
          ? colors.up + 'aa'
          : colors.down + 'aa',
      }))
    );
    chart.timeScale().fitContent();

    // Price + 24h badge
    if (tickerRes.status === 200 && tickerRes.data) {
      const t = tickerRes.data;
      const price = parseFloat(t.lastPrice);
      const pct = parseFloat(t.priceChangePercent);
      priceEl.textContent = price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      badge.textContent = `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}% 24h`;
      const isUp = pct >= 0;
      badge.style.background = isUp ? colors.up + '33' : colors.down + '33';
      badge.style.color = isUp ? colors.up : colors.down;
    }
  }

  await loadData();

  // ── Tooltip: crosshair subscription ─────────────────────────────────────────
  chart.subscribeCrosshairMove(param => {
    if (!param || !param.time) return;
    const c = param.seriesData?.get(candleSeries);
    if (c) {
      priceEl.textContent = c.close.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
  });

  // ── Live refresh every 15 s ──────────────────────────────────────────────────
  const interval = setInterval(loadData, 15_000);
  ctx.onCleanup(() => clearInterval(interval));

  // ── Resize ───────────────────────────────────────────────────────────────────
  const ro = new ResizeObserver(() => {
    chart.applyOptions({
      width: chartWrap.clientWidth,
      height: chartWrap.clientHeight,
    });
  });
  ro.observe(chartWrap);
  ctx.onCleanup(() => ro.disconnect());

  // ── Theme changes ────────────────────────────────────────────────────────────
  ctx.onThemeChange(theme => {
    chart.applyOptions({
      layout: { background: { color: theme.colors.background }, textColor: theme.colors.text },
      grid: { vertLines: { color: theme.colors.grid }, horzLines: { color: theme.colors.grid } },
    });
    candleSeries.applyOptions({
      upColor: theme.colors.up, downColor: theme.colors.down,
      borderUpColor: theme.colors.up, borderDownColor: theme.colors.down,
      wickUpColor: theme.colors.up, wickDownColor: theme.colors.down,
    });
  });

  // ── Cleanup chart ────────────────────────────────────────────────────────────
  ctx.onCleanup(() => chart.remove());
}
