
import { createChart, CrosshairMode, LineStyle } from 'https://esm.sh/lightweight-charts@4';

const TOKENS = [
  { symbol: 'SOL',  mint: 'So11111111111111111111111111111111111111112',  color: '#9945FF' },
  { symbol: 'JUP',  mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', color: '#19E68C' },
  { symbol: 'BONK', mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', color: '#F7931A' },
  { symbol: 'USDC', mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', color: '#2775CA' },
  { symbol: 'USDT', mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', color: '#50AF95' },
];

const INTERVALS = ['1H','4H','1D','1W'];
const INTERVAL_MAP = { '1H':'1_HOUR','4H':'4_HOUR','1D':'1_DAY','1W':'1_WEEK' };
const INTERVAL_CANDLES = { '1H':168,'4H':180,'1D':180,'1W':104 };

const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const IMPACT_SIZES = [100, 250, 500, 750, 1000, 2500, 5000, 7500, 10000, 25000, 50000, 75000, 100000];

export async function render(ctx) {
  const c = ctx.theme.colors;
  const dark = ctx.theme.dark;

  /* ── restore state ── */
  let selectedMint  = ctx.state.selectedMint  || TOKENS[0].mint;
  let selectedIv    = ctx.state.selectedIv    || '1D';
  let activeTab     = ctx.state.activeTab     || 'chart';

  /* ── token list (built-in + persisted custom) ── */
  let tokens = [...TOKENS];
  const stored = await ctx.store.list();
  for (const { key, value } of stored) {
    if (key.startsWith('token:') && value?.mint && !tokens.find(t => t.mint === value.mint)) {
      tokens.push(value);
    }
  }

  /* ── helpers ── */
  const fmtUsd = n => n == null ? '—' : '$' + (n >= 1e6 ? (n/1e6).toFixed(2)+'M' : n >= 1e3 ? (n/1e3).toFixed(2)+'K' : n.toFixed(n < 1 ? 6 : 2));
  const fmtPct = n => n == null ? '—' : (n >= 0 ? '+' : '') + n.toFixed(2) + '%';
  const tok    = () => tokens.find(t => t.mint === selectedMint) || tokens[0];

  /* ── root ── */
  ctx.mount.innerHTML = '';
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${c.background};color:${c.text};display:flex;flex-direction:column;height:100%;overflow:hidden;box-sizing:border-box;`;

  /* ── token bar ── */
  const bar = document.createElement('div');
  bar.style.cssText = `display:flex;gap:8px;padding:10px 12px 0;flex-wrap:wrap;flex-shrink:0;`;
  ctx.mount.appendChild(bar);

  /* ── price cards map ── */
  const cardEls = {};
  const priceMap = {};

  function buildCards() {
    bar.innerHTML = '';
    tokens.forEach(t => {
      const card = document.createElement('div');
      card.dataset.mint = t.mint;
      const active = t.mint === selectedMint;
      card.style.cssText = `cursor:pointer;border-radius:10px;padding:8px 12px;min-width:90px;border:1.5px solid ${active ? t.color||c.accent : 'transparent'};background:${active ? (dark?'rgba(255,255,255,.07)':'rgba(0,0,0,.06)') : (dark?'rgba(255,255,255,.04)':'rgba(0,0,0,.03)')};transition:border .15s,background .15s;flex-shrink:0;`;
      const sym  = document.createElement('div');
      sym.style.cssText = `font-size:12px;font-weight:700;color:${t.color||c.accent};display:flex;align-items:center;gap:5px;`;
      if (t.logoURI) {
        const img = document.createElement('img');
        img.src = ctx.image(t.logoURI);
        img.style.cssText = 'width:14px;height:14px;border-radius:50%;';
        sym.appendChild(img);
      }
      sym.appendChild(document.createTextNode(t.symbol));
      const price = document.createElement('div');
      price.style.cssText = `font-size:13px;font-weight:600;margin-top:2px;`;
      price.textContent = '…';
      const chg = document.createElement('div');
      chg.style.cssText = `font-size:11px;margin-top:1px;color:${c.text};opacity:.6;`;
      chg.textContent = '—';
      card.appendChild(sym); card.appendChild(price); card.appendChild(chg);
      card.addEventListener('click', () => {
        selectedMint = t.mint;
        ctx.setState({ selectedMint });
        ctx.emit('symbol', t.mint);
        buildCards();
        if (activeTab === 'chart') refreshChart();
        else { refreshImpact(); }
      });
      cardEls[t.mint] = { price, chg, card };
      bar.appendChild(card);
    });

    /* add-token input */
    const addWrap = document.createElement('div');
    addWrap.style.cssText = `display:flex;align-items:center;gap:6px;margin-left:auto;flex-shrink:0;`;
    const inp = document.createElement('input');
    inp.placeholder = 'Paste mint address…';
    inp.style.cssText = `background:${dark?'rgba(255,255,255,.07)':'rgba(0,0,0,.06)'};border:1px solid ${dark?'rgba(255,255,255,.15)':'rgba(0,0,0,.12)'};color:${c.text};border-radius:8px;padding:6px 10px;font-size:11px;width:200px;outline:none;`;
    const addBtn = document.createElement('button');
    addBtn.textContent = 'Add';
    addBtn.style.cssText = `background:${c.accent};color:#fff;border:none;border-radius:8px;padding:6px 12px;font-size:11px;cursor:pointer;font-weight:600;`;
    addWrap.appendChild(inp); addWrap.appendChild(addBtn);
    bar.appendChild(addWrap);

    const doAdd = async () => {
      const mint = inp.value.trim();
      if (!mint || mint.length < 32) { inp.style.borderColor='red'; return; }
      if (tokens.find(t => t.mint === mint)) { inp.style.borderColor='orange'; return; }
      inp.style.borderColor=''; addBtn.disabled = true; addBtn.textContent = '…';
      try {
        const searchUrl = 'https://lite-api.jup.ag/tokens/v2/search?query=' + encodeURIComponent(mint);
        const r = await ctx.data.http({ url: searchUrl, cacheSeconds: 60 });
        const list = Array.isArray(r.data) ? r.data : [];
        const meta = list.find(x => x.address === mint) || list[0];
        if (!meta) throw new Error('Not found');
        const nt = { symbol: meta.symbol||mint.slice(0,6), mint, color: '#'+Math.floor(Math.random()*0xffffff).toString(16).padStart(6,'0'), logoURI: meta.logoURI||'' };
        tokens.push(nt);
        await ctx.store.put('token:'+mint, nt);
        inp.value = '';
        buildCards();
        await refreshPrices();
      } catch(e) {
        inp.style.borderColor='red';
      }
      addBtn.disabled = false; addBtn.textContent = 'Add';
    };
    addBtn.addEventListener('click', doAdd);
    inp.addEventListener('keydown', e => { if (e.key==='Enter') { e.preventDefault(); doAdd(); } });
  }
  buildCards();

  /* ── tab bar ── */
  const tabBar = document.createElement('div');
  tabBar.style.cssText = `display:flex;gap:0;padding:8px 12px 0;flex-shrink:0;`;
  const tabStyles = (active) => `cursor:pointer;padding:6px 18px;font-size:12px;font-weight:600;border-radius:8px 8px 0 0;border:1.5px solid ${active?(dark?'rgba(255,255,255,.15)':'rgba(0,0,0,.15)'):'transparent'};border-bottom:none;background:${active?(dark?'rgba(255,255,255,.06)':'rgba(0,0,0,.04)'):'transparent'};color:${c.text};opacity:${active?1:.5};transition:opacity .15s;`;
  const tabChart  = document.createElement('div'); tabChart.textContent  = '📈 Price Chart';
  const tabImpact = document.createElement('div'); tabImpact.textContent = '💧 Liquidity / Impact';
  tabBar.appendChild(tabChart); tabBar.appendChild(tabImpact);
  ctx.mount.appendChild(tabBar);

  function updateTabStyles() {
    tabChart.style.cssText  = tabStyles(activeTab==='chart');
    tabImpact.style.cssText = tabStyles(activeTab==='impact');
  }
  updateTabStyles();

  tabChart.addEventListener('click',  () => { activeTab='chart';  ctx.setState({activeTab}); updateTabStyles(); showPanel(); });
  tabImpact.addEventListener('click', () => { activeTab='impact'; ctx.setState({activeTab}); updateTabStyles(); showPanel(); refreshImpact(); });

  /* ── panel container ── */
  const panel = document.createElement('div');
  panel.style.cssText = `flex:1;min-height:0;overflow:hidden;border:1.5px solid ${dark?'rgba(255,255,255,.1)':'rgba(0,0,0,.08)'};border-radius:0 8px 8px 8px;margin:0 12px 12px;display:flex;flex-direction:column;`;
  ctx.mount.appendChild(panel);

  /* ═══════════════════════════════════════════
     CHART PANEL
  ═══════════════════════════════════════════ */
  const chartPanel = document.createElement('div');
  chartPanel.style.cssText = 'flex:1;min-height:0;display:flex;flex-direction:column;';

  const ivRow = document.createElement('div');
  ivRow.style.cssText = `display:flex;gap:6px;padding:8px 12px;flex-shrink:0;`;
  INTERVALS.forEach(iv => {
    const b = document.createElement('button');
    b.textContent = iv;
    b.dataset.iv = iv;
    const active = iv === selectedIv;
    b.style.cssText = `background:${active?c.accent:'transparent'};color:${active?'#fff':c.text};border:1px solid ${active?c.accent:(dark?'rgba(255,255,255,.15)':'rgba(0,0,0,.12)')};border-radius:6px;padding:4px 10px;font-size:11px;cursor:pointer;font-weight:600;`;
    b.addEventListener('click', () => {
      selectedIv = iv; ctx.setState({ selectedIv });
      ivRow.querySelectorAll('button').forEach(x => {
        const a = x.dataset.iv === iv;
        x.style.background = a ? c.accent : 'transparent';
        x.style.color       = a ? '#fff'   : c.text;
        x.style.borderColor = a ? c.accent : (dark?'rgba(255,255,255,.15)':'rgba(0,0,0,.12)');
      });
      refreshChart();
    });
    ivRow.appendChild(b);
  });
  chartPanel.appendChild(ivRow);

  const chartDiv = document.createElement('div');
  chartDiv.style.cssText = 'flex:1;min-height:0;position:relative;';
  chartPanel.appendChild(chartDiv);

  const pill = document.createElement('div');
  pill.style.cssText = `position:absolute;top:10px;right:12px;background:${dark?'rgba(30,30,40,.92)':'rgba(240,240,255,.92)'};border-radius:8px;padding:4px 10px;font-size:12px;font-weight:700;z-index:10;pointer-events:none;color:${c.text};`;
  chartDiv.appendChild(pill);

  let lwChart = null;
  let areaSeries = null;

  function initChart() {
    if (lwChart) { lwChart.remove(); lwChart = null; }
    lwChart = createChart(chartDiv, {
      width: chartDiv.clientWidth, height: chartDiv.clientHeight || 300,
      layout:  { background: { color: 'transparent' }, textColor: c.text },
      grid:    { vertLines: { color: dark?'rgba(255,255,255,.05)':'rgba(0,0,0,.05)' }, horzLines: { color: dark?'rgba(255,255,255,.05)':'rgba(0,0,0,.05)' } },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: dark?'rgba(255,255,255,.1)':'rgba(0,0,0,.1)' },
      timeScale: { borderColor: dark?'rgba(255,255,255,.1)':'rgba(0,0,0,.1)', timeVisible: true },
      handleScroll: true, handleScale: true,
    });
    const tc = tok().color || c.accent;
    areaSeries = lwChart.addAreaSeries({
      lineColor: tc, topColor: tc + '55', bottomColor: tc + '00',
      lineWidth: 2, priceLineVisible: false,
    });
  }

  async function refreshChart() {
    if (activeTab !== 'chart') return;
    if (!lwChart) initChart();
    pill.textContent = '…';
    try {
      const t = tok();
      const ivToken = INTERVAL_MAP[selectedIv] || '1_DAY';
      const limit   = INTERVAL_CANDLES[selectedIv] || 180;
      const url = 'https://datapi.jup.ag/v2/charts/' + t.mint + '?interval=' + ivToken + '&to=' + Date.now() + '&candles=' + limit + '&type=price';
      const r = await ctx.data.http({ url, cacheSeconds: 30 });
      if (r.status !== 200) throw new Error('HTTP ' + r.status);
      const candles = (r.data?.candles || []).map(cd => ({ time: cd.time, value: cd.close })).filter(x => x.value > 0);
      if (!candles.length) throw new Error('No data');
      if (lwChart) { lwChart.remove(); lwChart = null; }
      initChart();
      areaSeries.setData(candles);
      lwChart.timeScale().fitContent();
      const last = candles[candles.length - 1].value;
      pill.textContent = fmtUsd(last);
      pill.style.color = (tok().color || c.accent);
    } catch(e) {
      pill.textContent = 'No chart data';
    }
  }

  const ro = new ResizeObserver(() => { if (lwChart) lwChart.applyOptions({ width: chartDiv.clientWidth, height: chartDiv.clientHeight || 300 }); });
  ro.observe(chartDiv);
  ctx.onCleanup(() => { ro.disconnect(); if (lwChart) lwChart.remove(); });

  /* ═══════════════════════════════════════════
     IMPACT PANEL
  ═══════════════════════════════════════════ */
  const impactPanel = document.createElement('div');
  impactPanel.style.cssText = 'flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden;';

  const impactStatus = document.createElement('div');
  impactStatus.style.cssText = `padding:10px 16px;font-size:12px;opacity:.7;flex-shrink:0;`;
  impactPanel.appendChild(impactStatus);

  const impactChartDiv = document.createElement('div');
  impactChartDiv.style.cssText = 'flex:1;min-height:0;position:relative;';
  impactPanel.appendChild(impactChartDiv);

  let impactPoints = [];

  function drawImpactChart() {
    const W = impactChartDiv.clientWidth  || 400;
    const H = impactChartDiv.clientHeight || 280;
    let canvas = impactChartDiv.querySelector('canvas');
    if (!canvas) {
      canvas = document.createElement('canvas');
      canvas.style.cssText = 'position:absolute;top:0;left:0;';
      impactChartDiv.appendChild(canvas);
    }
    canvas.width  = W;
    canvas.height = H;
    const g = canvas.getContext('2d');
    g.clearRect(0, 0, W, H);

    if (!impactPoints.length) return;

    const PAD = { top: 24, right: 20, bottom: 44, left: 56 };
    const cW = W - PAD.left - PAD.right;
    const cH = H - PAD.top  - PAD.bottom;

    const maxSize   = impactPoints[impactPoints.length - 1].size;
    const maxImpact = Math.max(...impactPoints.map(p => p.impact), 2);

    const xScale = v => PAD.left + (v / maxSize) * cW;
    const yScale = v => PAD.top  + cH - (v / maxImpact) * cH;

    // grid
    g.strokeStyle = dark ? 'rgba(255,255,255,.06)' : 'rgba(0,0,0,.06)';
    g.lineWidth = 1;
    [0, 0.25, 0.5, 0.75, 1].forEach(f => {
      const y = PAD.top + f * cH;
      g.beginPath(); g.moveTo(PAD.left, y); g.lineTo(PAD.left + cW, y); g.stroke();
      const label = ((1 - f) * maxImpact).toFixed(2) + '%';
      g.fillStyle = dark ? 'rgba(255,255,255,.45)' : 'rgba(0,0,0,.45)';
      g.font = '10px system-ui,sans-serif';
      g.textAlign = 'right';
      g.fillText(label, PAD.left - 4, y + 3);
    });

    // x-axis labels
    [0, 0.25, 0.5, 0.75, 1].forEach(f => {
      const x = PAD.left + f * cW;
      g.strokeStyle = dark ? 'rgba(255,255,255,.06)' : 'rgba(0,0,0,.06)';
      g.beginPath(); g.moveTo(x, PAD.top); g.lineTo(x, PAD.top + cH); g.stroke();
      const val = f * maxSize;
      g.fillStyle = dark ? 'rgba(255,255,255,.45)' : 'rgba(0,0,0,.45)';
      g.font = '10px system-ui,sans-serif';
      g.textAlign = 'center';
      const lbl = val >= 1000 ? '$' + (val/1000).toFixed(0) + 'K' : '$' + val.toFixed(0);
      g.fillText(lbl, x, PAD.top + cH + 14);
    });

    // 1% threshold line
    if (maxImpact >= 1) {
      const y1 = yScale(1);
      g.save();
      g.strokeStyle = '#F7931A';
      g.lineWidth = 1.5;
      g.setLineDash([5, 4]);
      g.beginPath(); g.moveTo(PAD.left, y1); g.lineTo(PAD.left + cW, y1); g.stroke();
      g.setLineDash([]);
      g.fillStyle = '#F7931A';
      g.font = 'bold 10px system-ui,sans-serif';
      g.textAlign = 'left';
      g.fillText('1% impact', PAD.left + 4, y1 - 4);
      g.restore();

      // find crossing
      let crossX = null;
      for (let i = 1; i < impactPoints.length; i++) {
        const a = impactPoints[i-1], b = impactPoints[i];
        if (a.impact < 1 && b.impact >= 1) {
          const tt = (1 - a.impact) / (b.impact - a.impact);
          crossX = a.size + tt * (b.size - a.size);
          break;
        }
      }
      if (crossX !== null) {
        const cx = xScale(crossX);
        g.save();
        g.strokeStyle = '#F7931A';
        g.lineWidth = 1.5;
        g.setLineDash([3, 3]);
        g.beginPath(); g.moveTo(cx, PAD.top); g.lineTo(cx, PAD.top + cH); g.stroke();
        g.setLineDash([]);
        const lbl = crossX >= 1000 ? '$'+(crossX/1000).toFixed(1)+'K' : '$'+crossX.toFixed(0);
        g.fillStyle = '#F7931A';
        g.font = 'bold 10px system-ui,sans-serif';
        g.textAlign = crossX / maxSize > 0.7 ? 'right' : 'left';
        g.fillText(lbl, cx + (crossX / maxSize > 0.7 ? -4 : 4), PAD.top + 14);
        g.beginPath(); g.arc(cx, y1, 4.5, 0, Math.PI*2);
        g.fillStyle = '#F7931A'; g.fill();
        g.restore();
      }
    }

    // curve fill
    const tc = tok().color || c.accent;
    g.beginPath();
    impactPoints.forEach((p, i) => {
      const x = xScale(p.size), y = yScale(p.impact);
      i === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
    });
    const lastPt = impactPoints[impactPoints.length-1];
    g.lineTo(xScale(lastPt.size), PAD.top + cH);
    g.lineTo(xScale(0), PAD.top + cH);
    g.closePath();
    g.fillStyle = tc + '22';
    g.fill();

    // curve line
    g.beginPath();
    impactPoints.forEach((p, i) => {
      const x = xScale(p.size), y = yScale(p.impact);
      i === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
    });
    g.strokeStyle = tc;
    g.lineWidth = 2.5;
    g.lineJoin = 'round';
    g.stroke();

    // dots
    impactPoints.forEach(p => {
      g.beginPath(); g.arc(xScale(p.size), yScale(p.impact), 3, 0, Math.PI*2);
      g.fillStyle = tc; g.fill();
    });

    // axes
    g.strokeStyle = dark ? 'rgba(255,255,255,.2)' : 'rgba(0,0,0,.2)';
    g.lineWidth = 1;
    g.beginPath(); g.moveTo(PAD.left, PAD.top); g.lineTo(PAD.left, PAD.top + cH); g.lineTo(PAD.left + cW, PAD.top + cH); g.stroke();

    // axis titles
    g.save();
    g.fillStyle = dark ? 'rgba(255,255,255,.4)' : 'rgba(0,0,0,.4)';
    g.font = '10px system-ui,sans-serif';
    g.textAlign = 'center';
    g.fillText('Trade size (USDC)', PAD.left + cW / 2, H - 6);
    g.translate(12, PAD.top + cH / 2);
    g.rotate(-Math.PI/2);
    g.fillText('Price impact (%)', 0, 0);
    g.restore();
  }

  const roImpact = new ResizeObserver(() => drawImpactChart());
  roImpact.observe(impactChartDiv);
  ctx.onCleanup(() => roImpact.disconnect());

  let impactLoading = false;
  async function refreshImpact() {
    if (activeTab !== 'impact') return;
    if (impactLoading) return;
    impactLoading = true;
    impactPoints = [];
    drawImpactChart();
    const t = tok();
    impactStatus.textContent = 'Fetching liquidity quotes for ' + t.symbol + '/USDC\u2026';

    if (t.mint === USDC_MINT) {
      impactStatus.textContent = 'Select a non-USDC token to see impact.';
      impactLoading = false;
      return;
    }

    const results = [];
    for (const size of IMPACT_SIZES) {
      const amtLamports = Math.round(size * 1e6); // USDC = 6 decimals
      const quoteUrl = 'https://lite-api.jup.ag/swap/v1/quote?inputMint=' + USDC_MINT + '&outputMint=' + t.mint + '&amount=' + amtLamports + '&slippageBps=5000';
      try {
        const qRes = await ctx.data.http({ url: quoteUrl, cacheSeconds: 15 });
        if (qRes.status !== 200) continue;
        const q = qRes.data;
        const impact = parseFloat(q?.priceImpactPct);
        if (!isFinite(impact)) continue;
        results.push({ size, impact: Math.abs(impact) });
      } catch(e) { /* skip */ }
    }

    impactLoading = false;
    if (!results.length) {
      impactStatus.textContent = 'No quote data available for this token.';
      drawImpactChart();
      return;
    }

    impactPoints = results;

    let crossLabel = '';
    for (let i = 1; i < results.length; i++) {
      const a = results[i-1], b = results[i];
      if (a.impact < 1 && b.impact >= 1) {
        const tt = (1 - a.impact) / (b.impact - a.impact);
        const crossX = a.size + tt * (b.size - a.size);
        crossLabel = ' \u00b7 1% impact at \u2248 ' + fmtUsd(crossX);
        break;
      }
    }
    if (!crossLabel && results[results.length-1].impact < 1) crossLabel = ' \u00b7 <1% impact across all sizes';

    impactStatus.textContent = t.symbol + '/USDC swap depth' + crossLabel;
    drawImpactChart();
  }

  function showPanel() {
    panel.innerHTML = '';
    if (activeTab === 'chart') {
      panel.appendChild(chartPanel);
      setTimeout(() => { initChart(); refreshChart(); }, 0);
    } else {
      panel.appendChild(impactPanel);
      setTimeout(() => { drawImpactChart(); refreshImpact(); }, 0);
    }
  }
  showPanel();

  /* ── price polling ── */
  async function refreshPrices() {
    const mints = tokens.map(t => t.mint).join(',');
    const priceUrl = 'https://lite-api.jup.ag/price/v3?ids=' + mints;
    try {
      const r = await ctx.data.http({ url: priceUrl, cacheSeconds: 20 });
      if (r.status !== 200) return;
      const data = r.data || {};
      tokens.forEach(t => {
        const entry = data[t.mint];
        if (!entry) return;
        const p = entry.usdPrice;
        priceMap[t.mint] = p;
        if (cardEls[t.mint]) {
          cardEls[t.mint].price.textContent = fmtUsd(p);
        }
      });

      tokens.forEach(async t => {
        try {
          const chartUrl = 'https://datapi.jup.ag/v2/charts/' + t.mint + '?interval=1_DAY&to=' + Date.now() + '&candles=2&type=price';
          const cr = await ctx.data.http({ url: chartUrl, cacheSeconds: 300 });
          const candles = cr.data?.candles || [];
          if (candles.length >= 2) {
            const prev = candles[0].close;
            const cur  = candles[candles.length-1].close;
            const chgPct = prev > 0 ? ((cur - prev) / prev) * 100 : null;
            if (cardEls[t.mint]) {
              const el = cardEls[t.mint].chg;
              el.textContent = fmtPct(chgPct);
              el.style.color = chgPct == null ? c.text : chgPct >= 0 ? c.up : c.down;
              el.style.opacity = 1;
            }
          }
        } catch(e) {}
      });
    } catch(e) {}
  }

  refreshPrices();
  const priceTimer = setInterval(refreshPrices, 20000);
  ctx.onCleanup(() => clearInterval(priceTimer));

  ctx.onThemeChange(() => {
    if (lwChart) lwChart.applyOptions({ layout: { textColor: ctx.theme.colors.text }, grid: { vertLines: { color: ctx.theme.dark?'rgba(255,255,255,.05)':'rgba(0,0,0,.05)' }, horzLines: { color: ctx.theme.dark?'rgba(255,255,255,.05)':'rgba(0,0,0,.05)' } } });
    drawImpactChart();
  });
}
