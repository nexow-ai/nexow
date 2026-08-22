export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Stablecoin registry ──────────────────────────────────────────────────
  const COINS = [
    { symbol: 'USDT',  name: 'Tether',       addr: '0xdac17f958d2ee523a2206206994597c13d831ec7', color: '#26a17b' },
    { symbol: 'USDC',  name: 'USD Coin',      addr: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', color: '#2775ca' },
    { symbol: 'DAI',   name: 'Dai',           addr: '0x6b175474e89094c44da98b954eedeac495271d0f', color: '#f5ac37' },
    { symbol: 'crvUSD',name: 'Curve USD',     addr: '0xf939e0a03fb07f59a73314e73794be0e57ac1b4e', color: '#e64980' },
    { symbol: 'FRAX',  name: 'Frax',          addr: '0x853d955acef822db058eb8505911ed77f175b99e', color: '#1a1a2e' },
    { symbol: 'TUSD',  name: 'TrueUSD',       addr: '0x0000000000085d4780b73119b644ae5ecd22b376', color: '#1a7a8a' },
  ];

  const BASE = 'https://prices.curve.finance/v1/usd_price/ethereum';
  const now  = Math.floor(Date.now() / 1000);
  const ago30 = now - 30 * 86400;

  // ── Skeleton ─────────────────────────────────────────────────────────────
  ctx.mount.innerHTML = '';
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};overflow-y:auto;box-sizing:border-box;padding:16px`;

  const header = document.createElement('div');
  header.style.cssText = 'display:flex;align-items:baseline;gap:8px;margin-bottom:14px;flex-wrap:wrap';
  header.innerHTML = `
    <span style="font-size:17px;font-weight:700;color:${colors.text}">🪙 Stablecoin Peg Watch</span>
    <span style="font-size:12px;color:${colors.text}88">via Curve Finance · ${COINS.length} tokens · 30-day deviation</span>`;
  ctx.mount.appendChild(header);

  const grid = document.createElement('div');
  grid.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:12px';
  ctx.mount.appendChild(grid);

  // Loading placeholders
  COINS.forEach(c => {
    const card = document.createElement('div');
    card.id = `card-${c.symbol}`;
    card.style.cssText = `border-radius:10px;padding:14px;background:${dark ? '#ffffff0f' : '#00000008'};border:1px solid ${colors.grid}33`;
    card.innerHTML = `<div style="font-weight:600;font-size:14px;color:${c.color}">${c.symbol}</div>
      <div style="font-size:12px;color:${colors.text}66;margin-bottom:8px">${c.name}</div>
      <div style="color:${colors.text}55;font-size:12px">Loading…</div>`;
    grid.appendChild(card);
  });

  // ── Fetch helpers ─────────────────────────────────────────────────────────
  async function fetchHistory(addr) {
    const r = await ctx.data.http({
      url: `${BASE}/${addr}/history?interval=day&start=${ago30}&end=${now}`,
      cacheSeconds: 300
    });
    if (r.status !== 200) return [];
    return (r.data?.data ?? []).map(d => ({
      ts: new Date(d.timestamp + 'Z').getTime(),
      price: d.price
    }));
  }

  async function fetchSpot(addr) {
    const r = await ctx.data.http({
      url: `${BASE}/${addr}`,
      cacheSeconds: 60
    });
    if (r.status !== 200) return null;
    return r.data?.data?.usd_price ?? null;
  }

  // ── Sparkline renderer (SVG) ──────────────────────────────────────────────
  function sparkline(points, lineColor, W = 220, H = 44) {
    if (!points.length) return '';
    const deviations = points.map(p => (p.price - 1) * 10000); // bp
    const mn = Math.min(...deviations);
    const mx = Math.max(...deviations);
    const range = Math.max(mx - mn, 0.5); // guard flat line
    const pad = 2;

    const scaleY = v => H - pad - ((v - mn) / range) * (H - pad * 2);
    const scaleX = (i, total) => pad + (i / (total - 1)) * (W - pad * 2);

    const path = deviations.map((v, i) =>
      `${i === 0 ? 'M' : 'L'}${scaleX(i, deviations.length).toFixed(1)},${scaleY(v).toFixed(1)}`
    ).join(' ');

    // zero-line y
    const zeroY = scaleY(0).toFixed(1);
    const abovePeg = deviations[deviations.length - 1] >= 0;

    return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
      <line x1="${pad}" y1="${zeroY}" x2="${W - pad}" y2="${zeroY}" stroke="${colors.grid}" stroke-width="1" stroke-dasharray="3,3" opacity="0.6"/>
      <path d="${path}" fill="none" stroke="${lineColor}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="${scaleX(deviations.length - 1, deviations.length).toFixed(1)}" cy="${scaleY(deviations[deviations.length - 1]).toFixed(1)}" r="3" fill="${abovePeg ? colors.up : colors.down}"/>
    </svg>`;
  }

  // ── Build each card ───────────────────────────────────────────────────────
  async function buildCard(coin) {
    const [history, spot] = await Promise.all([
      fetchHistory(coin.addr),
      fetchSpot(coin.addr)
    ]);

    const card = document.getElementById(`card-${coin.symbol}`);
    if (!card) return;

    const latestPrice = spot ?? (history.length ? history[history.length - 1].price : null);
    if (latestPrice === null) {
      card.innerHTML = `<div style="font-weight:600;font-size:14px;color:${coin.color}">${coin.symbol}</div>
        <div style="font-size:12px;color:${colors.text}66;margin-bottom:6px">${coin.name}</div>
        <div style="color:${colors.down};font-size:12px">No data</div>`;
      return;
    }

    const bpNow = ((latestPrice - 1) * 10000);
    const bpAbs = Math.abs(bpNow);
    const direction = bpNow >= 0 ? '▲' : '▼';
    const devColor = bpAbs < 5 ? colors.up : bpAbs < 20 ? colors.text : colors.down;
    const priceStr = latestPrice.toFixed(6);

    // 30d stats
    let maxDev = 0, minDev = 0, avgDev = 0;
    if (history.length) {
      const bps = history.map(p => (p.price - 1) * 10000);
      maxDev = Math.max(...bps);
      minDev = Math.min(...bps);
      avgDev = bps.reduce((a, b) => a + b, 0) / bps.length;
    }

    const spark = sparkline(history, coin.color);

    card.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:2px">
        <div>
          <span style="font-weight:700;font-size:15px;color:${coin.color}">${coin.symbol}</span>
          <span style="font-size:11px;color:${colors.text}66;margin-left:5px">${coin.name}</span>
        </div>
        <div style="text-align:right">
          <div style="font-size:13px;font-weight:600;color:${colors.text}">${priceStr}</div>
          <div style="font-size:12px;font-weight:600;color:${devColor}">${direction} ${bpAbs.toFixed(1)} bp</div>
        </div>
      </div>
      <div style="margin:8px 0 6px 0">${spark || '<div style="height:44px;display:flex;align-items:center;color:'+colors.text+'55;font-size:11px">No 30d history</div>'}</div>
      <div style="display:flex;gap:10px;font-size:11px;color:${colors.text}88">
        <span title="30d high deviation">↑ ${maxDev.toFixed(1)} bp</span>
        <span title="30d low deviation">↓ ${minDev.toFixed(1)} bp</span>
        <span title="30d avg deviation">~${avgDev > 0 ? '+' : ''}${avgDev.toFixed(1)} bp</span>
        <span style="margin-left:auto;color:${colors.text}44">${history.length}d</span>
      </div>`;
  }

  // ── Legend row ────────────────────────────────────────────────────────────
  const legend = document.createElement('div');
  legend.style.cssText = `font-size:11px;color:${colors.text}55;margin-top:12px;line-height:1.7`;
  legend.innerHTML = `<b style="color:${colors.text}88">bp</b> = basis points deviation from $1.00 &nbsp;·&nbsp; dashed line = peg &nbsp;·&nbsp; dot = latest &nbsp;·&nbsp; <span style="color:${colors.up}">green</span> &lt;5bp &nbsp;·&nbsp; <span style="color:${colors.down}">red</span> &gt;20bp`;
  ctx.mount.appendChild(legend);

  // ── Fetch all cards in parallel ───────────────────────────────────────────
  await Promise.allSettled(COINS.map(c => buildCard(c)));
}
