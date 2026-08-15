export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  /* ── shell ── */
  ctx.mount.style.cssText = `
    font-family: system-ui, sans-serif;
    background: ${colors.background};
    color: ${colors.text};
    height: 100%;
    overflow-y: auto;
    box-sizing: border-box;
    padding: 12px;
  `;

  const style = document.createElement('style');
  style.textContent = `
    .pi-header {
      display: flex; align-items: center; justify-content: space-between;
      margin-bottom: 12px;
    }
    .pi-title { font-size: 15px; font-weight: 700; letter-spacing: .3px; }
    .pi-ts { font-size: 11px; opacity: .5; }
    .pi-market {
      background: ${dark ? 'rgba(255,255,255,.05)' : 'rgba(0,0,0,.04)'};
      border: 1px solid ${dark ? 'rgba(255,255,255,.08)' : 'rgba(0,0,0,.09)'};
      border-radius: 10px;
      margin-bottom: 14px;
      overflow: hidden;
    }
    .pi-mhead {
      display: flex; align-items: flex-start; gap: 10px;
      padding: 10px 12px 8px;
      border-bottom: 1px solid ${dark ? 'rgba(255,255,255,.07)' : 'rgba(0,0,0,.07)'};
      cursor: pointer; user-select: none;
    }
    .pi-mhead:hover { background: ${dark ? 'rgba(255,255,255,.04)' : 'rgba(0,0,0,.03)'}; }
    .pi-mimg {
      width: 36px; height: 36px; border-radius: 6px;
      object-fit: cover; flex-shrink: 0;
    }
    .pi-minfo { flex: 1; min-width: 0; }
    .pi-mname {
      font-size: 12.5px; font-weight: 600; line-height: 1.3;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .pi-msub { font-size: 10.5px; opacity: .5; margin-top: 2px; }
    .pi-toggle { font-size: 11px; opacity: .4; margin-top: 4px; flex-shrink: 0; padding-left: 4px; }
    .pi-contracts { padding: 0 12px 10px; }
    .pi-row {
      display: grid;
      grid-template-columns: 1fr 70px 72px;
      align-items: center;
      gap: 6px;
      padding: 5px 0;
      border-bottom: 1px solid ${dark ? 'rgba(255,255,255,.05)' : 'rgba(0,0,0,.05)'};
      font-size: 12px;
    }
    .pi-row:last-child { border-bottom: none; }
    .pi-cname {
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      opacity: .85;
    }
    .pi-price {
      text-align: right;
      font-weight: 700;
      font-size: 13px;
    }
    .pi-bar-wrap {
      height: 6px; border-radius: 3px;
      background: ${dark ? 'rgba(255,255,255,.1)' : 'rgba(0,0,0,.1)'};
      overflow: hidden;
    }
    .pi-bar-fill {
      height: 100%; border-radius: 3px;
      transition: width .4s ease;
    }
    .pi-change {
      text-align: right;
      font-size: 11px;
      font-weight: 600;
    }
    .up { color: ${colors.up}; }
    .dn { color: ${colors.down}; }
    .nt { color: ${colors.text}; opacity: .45; }
    .pi-status { text-align: center; padding: 40px 0; opacity: .5; font-size: 13px; }
    .pi-search {
      width: 100%; box-sizing: border-box;
      padding: 7px 10px; border-radius: 7px;
      border: 1px solid ${dark ? 'rgba(255,255,255,.15)' : 'rgba(0,0,0,.15)'};
      background: ${dark ? 'rgba(255,255,255,.06)' : 'rgba(0,0,0,.04)'};
      color: ${colors.text}; font-size: 12.5px;
      margin-bottom: 12px; outline: none;
    }
    .pi-search::placeholder { opacity: .4; }
  `;
  document.head.appendChild(style);

  /* ── layout ── */
  const header = document.createElement('div');
  header.className = 'pi-header';
  header.innerHTML = `
    <span class="pi-title">🗳️ PredictIt Political Markets</span>
    <span class="pi-ts" id="pi-ts">Loading…</span>
  `;
  ctx.mount.appendChild(header);

  const search = document.createElement('input');
  search.className = 'pi-search';
  search.placeholder = 'Filter markets…';
  ctx.mount.appendChild(search);

  const board = document.createElement('div');
  ctx.mount.appendChild(board);

  /* ── helpers ── */
  function resolvePrice(c) {
    if (c.lastTradePrice > 0) return c.lastTradePrice;
    const b = c.bestBuyYesCost, s = c.bestSellYesCost;
    if (b != null && s != null) return (b + s) / 2;
    if (b != null) return b;
    if (s != null) return s;
    return null;
  }

  function fmtChange(price, close) {
    if (price == null || close == null || close === 0) return { txt: '—', cls: 'nt' };
    const diff = price - close;
    const pct = (diff / close) * 100;
    const sign = diff > 0 ? '+' : '';
    const cls = diff > 0.001 ? 'up' : diff < -0.001 ? 'dn' : 'nt';
    return { txt: `${sign}${(diff * 100).toFixed(1)}¢  (${sign}${pct.toFixed(0)}%)`, cls };
  }

  function barColor(price) {
    if (price == null) return colors.grid;
    if (price >= 0.6) return colors.up;
    if (price <= 0.35) return colors.down;
    return colors.accent;
  }

  /* ── collapsed state ── */
  const collapsed = {};

  function buildMarket(m, filter) {
    const div = document.createElement('div');
    div.className = 'pi-market';

    const openContracts = (m.contracts || []).filter(c => c.status === 'Open');
    const ts = m.timeStamp ? new Date(m.timeStamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';

    const isCollapsed = collapsed[m.id] !== false; // default collapsed if >3 contracts
    if (collapsed[m.id] === undefined) collapsed[m.id] = openContracts.length > 4;

    const mhead = document.createElement('div');
    mhead.className = 'pi-mhead';
    mhead.innerHTML = `
      <img class="pi-mimg" src="${ctx.image(m.image)}" alt="" />
      <div class="pi-minfo">
        <div class="pi-mname" title="${m.name}">${m.shortName || m.name}</div>
        <div class="pi-msub">${openContracts.length} contract${openContracts.length !== 1 ? 's' : ''} · updated ${ts}</div>
      </div>
      <div class="pi-toggle">${collapsed[m.id] ? '▾' : '▴'}</div>
    `;

    const contractsDiv = document.createElement('div');
    contractsDiv.className = 'pi-contracts';
    contractsDiv.style.display = collapsed[m.id] ? 'none' : 'block';

    openContracts.forEach(c => {
      const price = resolvePrice(c);
      const chg = fmtChange(price, c.lastClosePrice);
      const pct = price != null ? Math.round(price * 100) : 0;

      const row = document.createElement('div');
      row.className = 'pi-row';
      row.innerHTML = `
        <div>
          <div class="pi-cname" title="${c.name}">${c.shortName || c.name}</div>
          <div class="pi-bar-wrap">
            <div class="pi-bar-fill" style="width:${pct}%; background:${barColor(price)};"></div>
          </div>
        </div>
        <div class="pi-price">${price != null ? pct + '¢' : '—'}</div>
        <div class="pi-change ${chg.cls}">${chg.txt}</div>
      `;
      contractsDiv.appendChild(row);
    });

    mhead.addEventListener('click', () => {
      collapsed[m.id] = !collapsed[m.id];
      contractsDiv.style.display = collapsed[m.id] ? 'none' : 'block';
      mhead.querySelector('.pi-toggle').textContent = collapsed[m.id] ? '▾' : '▴';
    });

    div.appendChild(mhead);
    div.appendChild(contractsDiv);
    return div;
  }

  let allMarkets = [];

  function renderBoard(filter) {
    board.innerHTML = '';
    const q = (filter || '').toLowerCase();
    const visible = q
      ? allMarkets.filter(m =>
          m.name.toLowerCase().includes(q) ||
          (m.shortName || '').toLowerCase().includes(q)
        )
      : allMarkets;

    if (!visible.length) {
      board.innerHTML = `<div class="pi-status">No markets match "${filter}"</div>`;
      return;
    }
    visible.forEach(m => board.appendChild(buildMarket(m, filter)));
  }

  search.addEventListener('input', () => renderBoard(search.value));

  /* ── fetch ── */
  async function load() {
    board.innerHTML = '<div class="pi-status">Loading markets…</div>';
    const res = await ctx.data.http({
      url: 'https://www.predictit.org/api/marketdata/all/',
      cacheSeconds: 60
    });
    if (res.status !== 200) {
      board.innerHTML = `<div class="pi-status">Error ${res.status} — ${res.text?.slice(0, 80) || 'unknown'}</div>`;
      return;
    }
    const raw = res.data;
    if (!raw?.markets?.length) {
      board.innerHTML = `<div class="pi-status">No open markets returned.</div>`;
      return;
    }
    allMarkets = raw.markets.filter(m => m.status === 'Open');
    const ts = allMarkets[0]?.timeStamp
      ? new Date(allMarkets[0].timeStamp).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      : '';
    document.getElementById('pi-ts').textContent = ts ? `Updated ${ts}` : '';
    renderBoard(search.value);
  }

  await load();

  /* ── 60-second poll (respects PredictIt ToS) ── */
  const timer = setInterval(load, 60_000);
  ctx.onCleanup(() => clearInterval(timer));
  ctx.onCleanup(() => style.remove());
  ctx.onResume(() => load());
}
