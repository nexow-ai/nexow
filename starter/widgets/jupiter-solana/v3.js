
import { createChart, CrosshairMode, LineStyle } from 'https://esm.sh/lightweight-charts@4';

const MINTS = {
  SOL:  'So11111111111111111111111111111111111111112',
  JUP:  'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
  BONK: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
  USDC: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  USDT: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
};

const INTERVAL_MAP = {
  '1h': '1_HOUR', '4h': '4_HOUR', '1D': '1_DAY', '1W': '1_WEEK',
};

const USDC_MINT = MINTS.USDC;
const QUOTE_AMOUNTS = [100, 1_000, 10_000, 100_000];

function fmt(n) {
  if (n === null || n === undefined) return '—';
  if (n >= 1e6) return '$' + (n / 1e6).toFixed(2) + 'M';
  if (n >= 1000) return '$' + n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (n >= 1)    return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 8 });
}

function pctColor(v, dark) {
  if (v > 0) return dark ? '#26a69a' : '#0fa888';
  if (v < 0) return dark ? '#ef5350' : '#e03131';
  return dark ? '#aaa' : '#555';
}

export async function render(ctx) {
  const { dark, colors } = ctx.theme;
  const bg = colors.background, text = colors.text, accent = colors.accent;

  // ── Restore persisted state ──────────────────────────────────────────────
  const savedTokens = ctx.state.customTokens || [];
  const tokenList = [
    ...Object.entries(MINTS).map(([sym, mint]) => ({ sym, mint, custom: false, icon: null })),
    ...savedTokens,
  ];

  let selectedMint = ctx.state.selectedMint || MINTS.SOL;
  let selectedSym  = ctx.state.selectedSym  || 'SOL';
  let selectedIvl  = ctx.state.selectedIvl  || '1h';
  let prices       = {};
  let lc           = null;

  // ── Root layout ──────────────────────────────────────────────────────────
  ctx.mount.innerHTML = '';
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${bg};color:${text};display:flex;flex-direction:column;height:100%;box-sizing:border-box;overflow:hidden;`;

  // ── Token cards row ──────────────────────────────────────────────────────
  const cardsWrap = document.createElement('div');
  cardsWrap.style.cssText = `display:flex;flex-wrap:wrap;gap:5px;padding:10px 10px 4px;flex-shrink:0;`;
  ctx.mount.appendChild(cardsWrap);

  // ── Add-token row ────────────────────────────────────────────────────────
  const addRow = document.createElement('div');
  addRow.style.cssText = `display:flex;gap:6px;padding:4px 10px 6px;flex-shrink:0;align-items:center;`;
  ctx.mount.appendChild(addRow);

  const mintInput = document.createElement('input');
  mintInput.placeholder = 'Paste token mint address to add…';
  mintInput.style.cssText = `flex:1;padding:5px 10px;border-radius:6px;border:1px solid ${dark?'#333':'#ddd'};background:${dark?'#1a1a1a':'#fff'};color:${text};font-size:12px;outline:none;`;
  addRow.appendChild(mintInput);

  const addBtn = document.createElement('button');
  addBtn.textContent = 'Add';
  addBtn.style.cssText = `padding:5px 13px;border-radius:6px;border:none;background:${accent};color:#fff;font-weight:700;font-size:12px;cursor:pointer;white-space:nowrap;`;
  addRow.appendChild(addBtn);

  const addStatus = document.createElement('span');
  addStatus.style.cssText = `font-size:11px;opacity:.65;min-width:80px;`;
  addRow.appendChild(addStatus);

  // ── Main area (chart + swap) ─────────────────────────────────────────────
  const main = document.createElement('div');
  main.style.cssText = `display:flex;flex-direction:column;flex:1;min-height:0;padding:0 10px 8px;gap:6px;`;
  ctx.mount.appendChild(main);

  // Chart header
  const chartHeader = document.createElement('div');
  chartHeader.style.cssText = `display:flex;justify-content:space-between;align-items:center;flex-shrink:0;`;
  main.appendChild(chartHeader);

  const chartTitle = document.createElement('span');
  chartTitle.style.cssText = `font-weight:700;font-size:13px;`;
  chartTitle.textContent = `${selectedSym} / USD  •  ${selectedIvl}`;
  chartHeader.appendChild(chartTitle);

  const ivlWrap = document.createElement('div');
  ivlWrap.style.cssText = `display:flex;gap:4px;`;
  chartHeader.appendChild(ivlWrap);

  function styleIvlBtn(btn) {
    const active = btn.dataset.ivl === selectedIvl;
    btn.style.background = active ? accent : (dark ? '#2a2a2a' : '#e8e8e8');
    btn.style.color = active ? '#fff' : text;
  }

  Object.keys(INTERVAL_MAP).forEach(ivl => {
    const b = document.createElement('button');
    b.textContent = ivl;
    b.dataset.ivl = ivl;
    b.style.cssText = `padding:3px 8px;border-radius:4px;border:none;cursor:pointer;font-size:12px;font-weight:600;`;
    styleIvlBtn(b);
    b.onclick = () => {
      selectedIvl = ivl;
      ctx.setState({ selectedIvl });
      ivlWrap.querySelectorAll('button').forEach(styleIvlBtn);
      loadChart();
    };
    ivlWrap.appendChild(b);
  });

  const chartDiv = document.createElement('div');
  chartDiv.style.cssText = `flex:1;min-height:0;border-radius:8px;overflow:hidden;`;
  main.appendChild(chartDiv);

  // Swap section
  const swapSection = document.createElement('div');
  swapSection.style.cssText = `flex-shrink:0;border-radius:8px;background:${dark?'#161616':'#f4f4f4'};padding:8px 12px;`;
  main.appendChild(swapSection);

  const swapLabel = document.createElement('div');
  swapLabel.style.cssText = `font-size:10px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;opacity:.5;margin-bottom:6px;`;
  swapLabel.textContent = 'Swap Depth vs USDC';
  swapSection.appendChild(swapLabel);

  const swapGrid = document.createElement('div');
  swapGrid.style.cssText = `display:grid;grid-template-columns:repeat(4,1fr);gap:6px;`;
  swapSection.appendChild(swapGrid);

  // ── Helpers ──────────────────────────────────────────────────────────────

  function renderCards() {
    cardsWrap.innerHTML = '';
    tokenList.forEach(({ sym, mint, icon }) => {
      const p = prices[mint] || {};
      const price = p.usdPrice;
      const chg   = p.priceChange24h;
      const isSelected = mint === selectedMint;

      const card = document.createElement('div');
      card.style.cssText = `
        display:flex;flex-direction:column;padding:7px 10px;border-radius:7px;cursor:pointer;
        min-width:80px;flex:1;
        background:${isSelected ? (dark?'#1e2a3a':'#dbeafe') : (dark?'#141414':'#f9f9f9')};
        border:1.5px solid ${isSelected ? accent : (dark?'#2a2a2a':'#e2e2e2')};
        transition:border .15s,background .15s;
      `;

      const hdr = document.createElement('div');
      hdr.style.cssText = `display:flex;align-items:center;gap:5px;margin-bottom:3px;`;
      if (icon) {
        const img = document.createElement('img');
        img.src = ctx.image(icon);
        img.style.cssText = `width:16px;height:16px;border-radius:50%;object-fit:cover;flex-shrink:0;`;
        img.onerror = () => img.style.display = 'none';
        hdr.appendChild(img);
      }
      const symEl = document.createElement('span');
      symEl.style.cssText = `font-size:11px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;`;
      symEl.textContent = sym;
      hdr.appendChild(symEl);
      card.appendChild(hdr);

      const priceEl = document.createElement('div');
      priceEl.style.cssText = `font-size:12px;font-weight:700;`;
      priceEl.textContent = price != null ? fmt(price) : '…';
      card.appendChild(priceEl);

      if (chg != null) {
        const chgEl = document.createElement('div');
        chgEl.style.cssText = `font-size:10px;font-weight:600;color:${pctColor(chg, dark)};margin-top:1px;`;
        chgEl.textContent = (chg >= 0 ? '+' : '') + chg.toFixed(2) + '%';
        card.appendChild(chgEl);
      }

      card.onclick = () => {
        selectedMint = mint;
        selectedSym  = sym;
        ctx.setState({ selectedMint, selectedSym });
        renderCards();
        chartTitle.textContent = `${sym} / USD  •  ${selectedIvl}`;
        loadChart();
        loadSwapQuotes();
      };

      cardsWrap.appendChild(card);
    });
  }

  async function fetchPrices() {
    const mints = tokenList.map(t => t.mint).join(',');
    try {
      const r = await ctx.data.http({
        url: `https://lite-api.jup.ag/price/v3?ids=${mints}`,
        cacheSeconds: 20,
      });
      if (r.status !== 200) return;
      const data = r.data || {};
      Object.entries(data).forEach(([mint, info]) => {
        prices[mint] = { usdPrice: info?.usdPrice ?? null, priceChange24h: info?.priceChange24h ?? null };
      });
      renderCards();
    } catch (_) {}
  }

  async function loadChart() {
    chartTitle.textContent = `${selectedSym} / USD  •  ${selectedIvl}`;
    if (lc) { lc.remove(); lc = null; }
    chartDiv.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;opacity:.4;font-size:13px;">Loading chart…</div>';

    const ivlToken = INTERVAL_MAP[selectedIvl] || '1_HOUR';
    try {
      const r = await ctx.data.http({
        url: `https://datapi.jup.ag/v2/charts/${selectedMint}?interval=${ivlToken}&to=${Date.now()}&candles=200&type=price`,
        cacheSeconds: 30,
      });
      if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
      const raw = r.data?.candles || [];
      if (!raw.length) {
        chartDiv.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;opacity:.4;font-size:13px;">No chart data</div>';
        return;
      }

      chartDiv.innerHTML = '';
      lc = createChart(chartDiv, {
        width: chartDiv.clientWidth,
        height: chartDiv.clientHeight,
        layout: { background: { color: 'transparent' }, textColor: text },
        grid: { vertLines: { color: colors.grid }, horzLines: { color: colors.grid } },
        crosshair: { mode: CrosshairMode.Normal },
        rightPriceScale: { borderColor: colors.grid },
        timeScale: { borderColor: colors.grid, timeVisible: true },
      });

      const cSeries = lc.addCandlestickSeries({
        upColor: colors.up || '#26a69a', downColor: colors.down || '#ef5350',
        borderUpColor: colors.up || '#26a69a', borderDownColor: colors.down || '#ef5350',
        wickUpColor: colors.up || '#26a69a', wickDownColor: colors.down || '#ef5350',
      });

      const candles = raw
        .map(c => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close }))
        .sort((a, b) => a.time - b.time);
      cSeries.setData(candles);

      const last = candles[candles.length - 1];
      const lSeries = lc.addLineSeries({
        color: accent, lineWidth: 1, lineStyle: LineStyle.Dashed,
        lastValueVisible: true, priceLineVisible: false,
      });
      lSeries.setData([{ time: candles[0].time, value: last.close }, { time: last.time, value: last.close }]);

      lc.timeScale().fitContent();

      const ro = new ResizeObserver(() => {
        if (lc) lc.applyOptions({ width: chartDiv.clientWidth, height: chartDiv.clientHeight });
      });
      ro.observe(chartDiv);
      ctx.onCleanup(() => ro.disconnect());
    } catch (e) {
      chartDiv.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;height:100%;opacity:.5;font-size:12px;">Chart error: ${e.message}</div>`;
    }
  }

  async function loadSwapQuotes() {
    if (selectedMint === USDC_MINT) {
      swapGrid.innerHTML = `<div style="grid-column:1/-1;font-size:12px;opacity:.5;text-align:center;padding:4px 0;">Select a non-USDC token to see swap depth</div>`;
      return;
    }

    // Show loading placeholders
    swapGrid.innerHTML = '';
    QUOTE_AMOUNTS.forEach(amt => {
      const cell = document.createElement('div');
      cell.style.cssText = `background:${dark?'#111':'#fff'};border-radius:6px;padding:8px;text-align:center;`;
      cell.innerHTML = `<div style="font-size:11px;font-weight:700;opacity:.55;">${fmtAmt(amt)}</div><div style="font-size:12px;margin-top:4px;opacity:.35;">…</div>`;
      swapGrid.appendChild(cell);
    });

    const spotPrice = prices[selectedMint]?.usdPrice;
    const decimals  = prices[selectedMint]?.decimals ?? 9;

    // Fetch decimals if not cached — use token search
    let tokenDecimals = decimals;
    try {
      const mr = await ctx.data.http({
        url: `https://lite-api.jup.ag/tokens/v2/search?query=${selectedMint}`,
        cacheSeconds: 600,
      });
      if (mr.status === 200 && Array.isArray(mr.data)) {
        const meta = mr.data.find(t => t.id === selectedMint);
        if (meta?.decimals != null) tokenDecimals = meta.decimals;
      }
    } catch (_) {}

    await Promise.all(QUOTE_AMOUNTS.map(async (usdAmt, i) => {
      const cell = swapGrid.children[i];
      try {
        if (!spotPrice) throw new Error('No price data');
        const tokenAmt = usdAmt / spotPrice;
        const lamports = Math.round(tokenAmt * Math.pow(10, tokenDecimals));
        if (lamports < 1) throw new Error('Amount too small');

        const r = await ctx.data.http({
          url: `https://lite-api.jup.ag/swap/v1/quote?inputMint=${selectedMint}&outputMint=${USDC_MINT}&amount=${lamports}&slippageBps=50`,
          cacheSeconds: 30,
        });
        if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
        const q = r.data;

        const outAmt     = Number(q.outAmount) / 1e6;    // USDC has 6 decimals
        const impactRaw  = parseFloat(q.priceImpactPct); // raw decimal, e.g. 0.000057
        const impactPct  = impactRaw * 100;              // convert to %

        const impactColor =
          impactPct < 0.1  ? (dark ? '#26a69a' : '#0fa888') :
          impactPct < 0.5  ? '#f5a623' :
          impactPct < 2    ? '#ef8c00' :
                             '#ef5350';

        const impactLabel = impactPct < 0.01 ? '<0.01%' : impactPct.toFixed(impactPct < 0.1 ? 4 : 2) + '%';

        cell.innerHTML = `
          <div style="font-size:11px;font-weight:700;opacity:.5;">${fmtAmt(usdAmt)} in</div>
          <div style="font-size:12px;font-weight:700;margin-top:3px;">${fmt(outAmt)}</div>
          <div style="font-size:10px;font-weight:700;color:${impactColor};margin-top:2px;">impact ${impactLabel}</div>
        `;
      } catch (e) {
        cell.innerHTML = `
          <div style="font-size:11px;font-weight:700;opacity:.5;">${fmtAmt(usdAmt)}</div>
          <div style="font-size:10px;margin-top:4px;opacity:.4;">${e.message}</div>
        `;
      }
    }));
  }

  function fmtAmt(n) {
    return n >= 1000 ? '$' + (n / 1000) + 'k' : '$' + n;
  }

  // ── Add token handler ────────────────────────────────────────────────────
  async function addToken() {
    const rawMint = mintInput.value.trim();
    if (!rawMint) return;
    if (rawMint.length < 32 || rawMint.length > 44) {
      addStatus.textContent = '✗ Invalid address'; return;
    }
    if (tokenList.find(t => t.mint === rawMint)) {
      addStatus.textContent = '✗ Already added'; return;
    }
    addStatus.textContent = 'Resolving…';
    addBtn.disabled = true;

    try {
      const r = await ctx.data.http({
        url: `https://lite-api.jup.ag/tokens/v2/search?query=${rawMint}`,
        cacheSeconds: 60,
      });
      if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
      const tokens = Array.isArray(r.data) ? r.data : [];
      const meta = tokens.find(t => t.id === rawMint);

      const sym  = meta?.symbol  || rawMint.slice(0, 6) + '…';
      const icon = meta?.icon    || null;

      const entry = { sym, mint: rawMint, custom: true, icon };
      tokenList.push(entry);

      // Persist only custom tokens
      ctx.setState({ customTokens: tokenList.filter(t => t.custom).map(({ sym, mint, icon }) => ({ sym, mint, custom: true, icon })) });

      mintInput.value = '';
      addStatus.textContent = `✓ Added ${sym}`;
      setTimeout(() => { addStatus.textContent = ''; }, 3000);

      // Fetch price for new token
      await fetchPrices();
      renderCards();
    } catch (e) {
      addStatus.textContent = '✗ ' + e.message;
    } finally {
      addBtn.disabled = false;
    }
  }

  addBtn.onclick = addToken;
  mintInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addToken(); } });

  // ── Prefetch icons for built-in tokens ───────────────────────────────────
  async function prefetchIcons() {
    try {
      // Fetch one at a time per symbol using token search
      await Promise.all(
        tokenList.filter(t => !t.custom && !t.icon).map(async t => {
          const r = await ctx.data.http({
            url: `https://lite-api.jup.ag/tokens/v2/search?query=${t.mint}`,
            cacheSeconds: 3600,
          });
          if (r.status === 200 && Array.isArray(r.data)) {
            const meta = r.data.find(m => m.id === t.mint);
            if (meta?.icon) t.icon = meta.icon;
          }
        })
      );
      renderCards();
    } catch (_) {}
  }

  // ── Boot ─────────────────────────────────────────────────────────────────
  renderCards();
  chartDiv.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;opacity:.4;font-size:13px;">Loading…</div>';

  await Promise.all([fetchPrices(), prefetchIcons()]);
  renderCards();
  await loadChart();
  await loadSwapQuotes();

  const priceTimer = setInterval(fetchPrices, 20_000);
  ctx.onCleanup(() => {
    clearInterval(priceTimer);
    if (lc) lc.remove();
  });
}
