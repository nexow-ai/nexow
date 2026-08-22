export async function render(ctx) {
  const { background, text, grid, accent, up, down } = ctx.theme.colors;

  /* ── palette ─────────────────────────────────────────── */
  const BAR_COLORS = [
    '#4e79a7','#f28e2b','#e15759','#76b7b2','#59a14f',
    '#edc948','#b07aa1','#ff9da7','#9c755f','#bab0ac',
    '#d37295','#8cd17d','#86bcb6','#f1ce63','#499894',
    '#e15759','#79706e','#d4a6c8','#b6992d','#fabfd2',
  ];

  /* ── root layout ──────────────────────────────────────── */
  ctx.mount.style.cssText = `
    font-family: system-ui, sans-serif;
    background: ${background};
    color: ${text};
    display: flex;
    flex-direction: column;
    height: 100%;
    overflow: hidden;
    box-sizing: border-box;
  `;

  const topBar = document.createElement('div');
  topBar.style.cssText = `
    display: flex; align-items: center; gap: 8px;
    padding: 8px 12px; flex-shrink: 0;
    border-bottom: 1px solid ${grid};
  `;

  const filterInput = document.createElement('input');
  filterInput.placeholder = '🔍 Filter markets…';
  filterInput.style.cssText = `
    flex: 1; padding: 5px 10px; border-radius: 6px;
    border: 1px solid ${grid}; background: ${background};
    color: ${text}; font-size: 13px; outline: none;
  `;

  const stamp = document.createElement('span');
  stamp.style.cssText = `font-size: 11px; color: ${grid}; white-space: nowrap;`;

  topBar.appendChild(filterInput);
  topBar.appendChild(stamp);

  const scroll = document.createElement('div');
  scroll.style.cssText = `flex: 1; overflow-y: auto; padding: 8px 12px 16px;`;

  ctx.mount.appendChild(topBar);
  ctx.mount.appendChild(scroll);

  /* ── helpers ──────────────────────────────────────────── */
  function price(c) {
    if (c.lastTradePrice > 0) return c.lastTradePrice;
    const b = c.bestBuyYesCost, s = c.bestSellYesCost;
    if (b != null && s != null) return (b + s) / 2;
    return b ?? s ?? 0;
  }

  function fmtChg(delta) {
    const sign = delta >= 0 ? '+' : '';
    return `${sign}${Math.round(delta * 100)}¢`;
  }

  function chgColor(delta) {
    if (delta > 0.005) return up;
    if (delta < -0.005) return down;
    return grid;
  }

  /* ── single-contract row (original mini-bar style) ─────── */
  function singleRow(c) {
    const p = price(c);
    const delta = p - (c.lastClosePrice ?? p);
    const row = document.createElement('div');
    row.style.cssText = `
      display: flex; align-items: center; gap: 8px;
      padding: 3px 0; font-size: 12px;
    `;
    const label = document.createElement('span');
    label.textContent = c.shortName || c.name;
    label.style.cssText = `flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: ${text};`;

    const pct = document.createElement('span');
    pct.textContent = `${Math.round(p * 100)}¢`;
    pct.style.cssText = `font-weight: 600; color: ${text}; min-width: 32px; text-align: right;`;

    const barWrap = document.createElement('div');
    barWrap.style.cssText = `width: 80px; height: 6px; background: ${grid}; border-radius: 3px; overflow: hidden;`;
    const bar = document.createElement('div');
    bar.style.cssText = `height: 100%; width: ${Math.round(p * 100)}%; background: ${accent}; border-radius: 3px; transition: width .3s;`;
    barWrap.appendChild(bar);

    const chg = document.createElement('span');
    chg.textContent = fmtChg(delta);
    chg.style.cssText = `font-size: 11px; color: ${chgColor(delta)}; min-width: 36px; text-align: right;`;

    row.appendChild(label);
    row.appendChild(pct);
    row.appendChild(barWrap);
    row.appendChild(chg);
    return row;
  }

  /* ── multi-contract stacked-bar view ──────────────────── */
  function multiView(contracts, marketSum) {
    const wrap = document.createElement('div');
    wrap.style.cssText = `margin-top: 2px;`;

    /* Stacked bar */
    const stackWrap = document.createElement('div');
    stackWrap.style.cssText = `
      display: flex; height: 18px; border-radius: 4px;
      overflow: hidden; margin-bottom: 8px;
      background: ${grid};
    `;

    // segments proportional to each contract's price (as % of sum, capped 100)
    const total = Math.min(marketSum, 1.0); // visual cap
    contracts.forEach((c, i) => {
      const p = price(c);
      const widthPct = (p / Math.max(marketSum, 0.001)) * Math.min(marketSum, 1.0) * 100;
      if (widthPct < 0.3) return;
      const seg = document.createElement('div');
      seg.title = `${c.shortName || c.name}: ${Math.round(p * 100)}¢`;
      seg.style.cssText = `
        width: ${widthPct.toFixed(2)}%;
        background: ${BAR_COLORS[i % BAR_COLORS.length]};
        transition: width .3s;
      `;
      stackWrap.appendChild(seg);
    });

    /* Overbook flag */
    const overFlag = document.createElement('div');
    if (marketSum > 1.05) {
      const over = Math.round((marketSum - 1) * 100);
      overFlag.textContent = `⚠ Book sums to ${Math.round(marketSum * 100)}¢ — ${over}¢ over 100`;
      overFlag.style.cssText = `
        font-size: 11px; color: ${down};
        margin-bottom: 6px; font-weight: 500;
      `;
    }

    /* Legend rows */
    const legend = document.createElement('div');
    legend.style.cssText = `display: flex; flex-direction: column; gap: 3px;`;

    contracts.forEach((c, i) => {
      const p = price(c);
      const delta = p - (c.lastClosePrice ?? p);
      const color = BAR_COLORS[i % BAR_COLORS.length];

      const row = document.createElement('div');
      row.style.cssText = `
        display: flex; align-items: center; gap: 6px;
        font-size: 12px; line-height: 1.4;
      `;

      const dot = document.createElement('div');
      dot.style.cssText = `
        width: 9px; height: 9px; border-radius: 50%;
        background: ${color}; flex-shrink: 0;
      `;

      const name = document.createElement('span');
      name.textContent = c.shortName || c.name;
      name.style.cssText = `flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: ${text};`;

      const prob = document.createElement('span');
      prob.textContent = `${Math.round(p * 100)}¢`;
      prob.style.cssText = `font-weight: 700; color: ${text}; min-width: 30px; text-align: right;`;

      // thin inline bar showing absolute probability
      const miniBar = document.createElement('div');
      miniBar.style.cssText = `
        width: 60px; height: 5px; background: ${grid};
        border-radius: 3px; overflow: hidden; flex-shrink: 0;
      `;
      const miniFill = document.createElement('div');
      miniFill.style.cssText = `
        height: 100%; width: ${Math.round(p * 100)}%;
        background: ${color}; border-radius: 3px; transition: width .3s;
      `;
      miniBar.appendChild(miniFill);

      const chg = document.createElement('span');
      chg.textContent = fmtChg(delta);
      chg.style.cssText = `font-size: 11px; color: ${chgColor(delta)}; min-width: 34px; text-align: right;`;

      row.appendChild(dot);
      row.appendChild(name);
      row.appendChild(prob);
      row.appendChild(miniBar);
      row.appendChild(chg);
      legend.appendChild(row);
    });

    wrap.appendChild(stackWrap);
    wrap.appendChild(overFlag);
    wrap.appendChild(legend);
    return wrap;
  }

  /* ── build a market card ──────────────────────────────── */
  function buildCard(market, isMulti) {
    const open = market.contracts.filter(c => c.status === 'Open');
    const sum = open.reduce((s, c) => s + price(c), 0);
    const defaultOpen = open.length <= 3;

    const card = document.createElement('div');
    card.style.cssText = `
      border: 1px solid ${grid}; border-radius: 8px;
      margin-bottom: 8px; overflow: hidden;
    `;

    /* header */
    const hdr = document.createElement('div');
    hdr.style.cssText = `
      display: flex; align-items: center; gap: 8px;
      padding: 8px 12px; cursor: pointer;
      background: ${ctx.theme.dark ? 'rgba(255,255,255,.04)' : 'rgba(0,0,0,.03)'};
      user-select: none;
    `;
    hdr.title = 'Click to expand / collapse';

    const caret = document.createElement('span');
    caret.style.cssText = `font-size: 10px; flex-shrink: 0; color: ${grid};`;

    const title = document.createElement('span');
    title.textContent = market.shortName || market.name;
    title.style.cssText = `flex: 1; font-size: 13px; font-weight: 600; line-height: 1.3; color: ${text};`;

    const sumBadge = document.createElement('span');
    const sumPct = Math.round(sum * 100);
    sumBadge.textContent = `Σ${sumPct}¢`;
    const badgeColor = sum > 1.05 ? down : sum < 0.7 ? grid : (ctx.theme.dark ? '#aaa' : '#555');
    sumBadge.style.cssText = `
      font-size: 11px; font-weight: 600; color: ${badgeColor};
      padding: 1px 6px; border-radius: 10px;
      border: 1px solid ${grid}; white-space: nowrap;
    `;

    hdr.appendChild(caret);
    hdr.appendChild(title);
    hdr.appendChild(sumBadge);

    /* body */
    const body = document.createElement('div');
    body.style.cssText = `padding: 8px 12px 10px;`;

    if (isMulti) {
      body.appendChild(multiView(open, sum));
    } else {
      open.forEach(c => body.appendChild(singleRow(c)));
    }

    let expanded = defaultOpen;
    function applyState() {
      caret.textContent = expanded ? '▾' : '▸';
      body.style.display = expanded ? 'block' : 'none';
    }
    applyState();

    hdr.addEventListener('click', () => { expanded = !expanded; applyState(); });
    card.appendChild(hdr);
    card.appendChild(body);
    return card;
  }

  /* ── fetch & render ───────────────────────────────────── */
  let allMarkets = [];
  let filterText = '';

  stamp.textContent = 'Loading…';

  async function fetchAndRender() {
    try {
      const res = await ctx.data.http({
        url: 'https://www.predictit.org/api/marketdata/all/',
        cacheSeconds: 55,
      });
      if (res.status !== 200) {
        scroll.innerHTML = `<div style="color:${down};padding:16px">HTTP ${res.status}: could not load PredictIt data.</div>`;
        return;
      }
      allMarkets = (res.data?.markets ?? []).filter(m => m.status === 'Open');
      stamp.textContent = `Updated ${new Date().toLocaleTimeString()}`;
      renderList();
    } catch (e) {
      scroll.innerHTML = `<div style="color:${down};padding:16px">Error: ${e.message}</div>`;
    }
  }

  function renderList() {
    scroll.innerHTML = '';
    const q = filterText.toLowerCase();
    const filtered = q
      ? allMarkets.filter(m =>
          (m.name + m.shortName).toLowerCase().includes(q) ||
          m.contracts.some(c => (c.name + c.shortName).toLowerCase().includes(q))
        )
      : allMarkets;

    if (filtered.length === 0) {
      scroll.innerHTML = `<div style="color:${grid};padding:16px;text-align:center">No markets found.</div>`;
      return;
    }

    filtered.forEach(m => {
      const open = m.contracts.filter(c => c.status === 'Open');
      const isMulti = open.length >= 3;
      scroll.appendChild(buildCard(m, isMulti));
    });
  }

  filterInput.addEventListener('input', () => {
    filterText = filterInput.value;
    renderList();
  });

  await fetchAndRender();

  const timer = setInterval(fetchAndRender, 60_000);
  ctx.onCleanup(() => clearInterval(timer));
}
