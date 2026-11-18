export async function render(ctx) {
  const C = ctx.theme.colors;
  const dark = ctx.theme.dark;
  const COINS = [
    { id: 'USDT', addr: '0xdac17f958d2ee523a2206206994597c13d831ec7' },
    { id: 'USDC', addr: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' },
    { id: 'DAI', addr: '0x6b175474e89094c44da98b954eedeac495271d0f' },
    { id: 'crvUSD', addr: '0xf939e0a03fb07f59a73314e73794be0e57ac1b4e' },
    { id: 'FRAX', addr: '0x853d955acef822db058eb8505911ed77f175b99e' },
    { id: 'TUSD', addr: '0x0000000000085d4780b73119b644ae5ecd22b376' },
  ];
  const PAIRS = [
    { label: 'USDT / USDC', pool: '0x3041cbd36888becc7bbcbc0045e3b1f144466f5f', main: '0xdac17f958d2ee523a2206206994597c13d831ec7', ref: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' },
    { label: 'USDC / DAI', pool: '0xbebc44782c7db0a1a60cb6fe97d0b483032ff1c7', main: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', ref: '0x6b175474e89094c44da98b954eedeac495271d0f' },
    { label: 'crvUSD / USDT', pool: '0x390f3595bca2df7d23783dfd126427cceb997bf4', main: '0xf939e0a03fb07f59a73314e73794be0e57ac1b4e', ref: '0xdac17f958d2ee523a2206206994597c13d831ec7' },
    { label: 'crvUSD / USDC', pool: '0x4dece678ceceb27446b35c672dc7d61f30bad69e', main: '0xf939e0a03fb07f59a73314e73794be0e57ac1b4e', ref: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' },
    { label: 'FRAX / USDC', pool: '0xdcef968d416a41cdac0ed8702fac8128a64241a2', main: '0x853d955acef822db058eb8505911ed77f175b99e', ref: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' },
  ];
  const WINDOWS = [7, 30, 90, 365];
  const PALETTE = ['#3b82f6', '#f59e0b', '#a855f7', '#ef4444', '#10b981', '#ec4899'];
  const REFRESH_MS = 300000;

  const S = ctx.state || {};
  let windowDays = WINDOWS.includes(S.windowDays) ? S.windowDays : 30;
  let thresholdBp = Number.isFinite(S.thresholdBp) ? S.thresholdBp : 10;
  let tab = ['peg', 'heat', 'compare', 'pair'].includes(S.activeTab) ? S.activeTab : 'peg';
  let sort = ['worst', 'now', 'avg', 'days'].includes(S.sort) ? S.sort : 'worst';
  let pins = Array.isArray(S.pins) ? S.pins.filter(p => COINS.some(c => c.id === p)) : [];
  let sel = Array.isArray(S.sel) && S.sel.length ? S.sel.filter(p => COINS.some(c => c.id === p)) : COINS.slice(0, 3).map(c => c.id);
  let pairIdx = Math.min(PAIRS.length - 1, Math.max(0, S.pairIdx ?? 0));
  let pairInterval = ['1h', '4h', '1d'].includes(S.pairInterval) ? S.pairInterval : '1h';
  let focus = S.focus && COINS.some(c => c.id === S.focus) ? S.focus : null;

  const save = () => ctx.setState({ windowDays, thresholdBp, activeTab: tab, sort, pins, sel, pairIdx, pairInterval, focus });
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const bp = v => Math.round((v - 1) * 10000);
  const sbp = v => (bp(v) >= 0 ? '+' : '') + bp(v) + ' bp';
  const OK = '#22c55e', WARN = '#f59e0b', BAD = '#ef4444';
  const devColor = a => a >= thresholdBp ? BAD : a >= thresholdBp / 2 ? WARN : OK;
  const nowTs = () => Math.floor(Date.now() / 1000);
  const dkey = ts => new Date(ts * 1000).toISOString().slice(0, 10);

  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${C.background};color:${C.text};display:flex;flex-direction:column;height:100%;overflow:hidden;box-sizing:border-box;`;
  ctx.mount.innerHTML = `
    <style>
      .cp-b{padding:3px 10px;border-radius:14px;border:1px solid ${C.grid};cursor:pointer;font-size:11px;background:transparent;color:${C.text}}
      .cp-b.on{background:${C.accent};color:#fff;border-color:${C.accent}}
      .cp-in,.cp-sel{padding:3px 6px;border-radius:6px;border:1px solid ${C.grid};background:${C.background};color:${C.text};font-size:11px}
      .cp-card{border:1px solid ${C.grid};border-radius:8px;margin-bottom:7px;padding:7px 10px;display:grid;grid-template-columns:104px 1fr;gap:4px 10px;align-items:center;cursor:pointer}
      .cp-card.flag{border-color:${BAD};background:${dark ? '#2a1010' : '#fff5f5'}}
      .cp-card.foc{box-shadow:0 0 0 2px ${C.accent}}
      .cp-star{background:none;border:none;cursor:pointer;color:${C.accent};font-size:13px;padding:0}
    </style>
    <div id="cp-top" style="display:flex;gap:6px;padding:8px 10px;border-bottom:1px solid ${C.grid};flex-wrap:wrap;align-items:center;flex-shrink:0"></div>
    <div id="cp-sub" style="display:flex;gap:6px;padding:5px 10px;flex-wrap:wrap;align-items:center;flex-shrink:0;font-size:11px"></div>
    <div id="cp-body" style="flex:1;min-height:0;overflow-y:auto;padding:4px 10px"></div>
    <div style="display:flex;justify-content:space-between;padding:3px 10px 5px;font-size:10px;opacity:.65;flex-shrink:0"><span id="cp-sum"></span><span id="cp-stale"></span></div>`;
  const $ = id => ctx.mount.querySelector('#' + id);
  const el = { top: $('cp-top'), sub: $('cp-sub'), body: $('cp-body'), sum: $('cp-sum'), stale: $('cp-stale') };

  // ── data cache ──
  let coinData = {}; // id -> { pts, days } | { err }
  let pairData = null; // { candles } | { err }
  let loadedAt = 0, gen = 0, busy = false;
  let lastFlagged = '';

  async function fetchCoin(coin, days) {
    try {
      const r = await ctx.data.http({ url: `https://prices.curve.finance/v1/usd_price/ethereum/${coin.addr}/history?interval=day&start=${nowTs() - days * 86400}&end=${nowTs()}`, cacheSeconds: 300 });
      if (r.status !== 200) return { err: r.status === 404 ? 'not tracked by Curve' : 'HTTP ' + r.status };
      const pts = (r.data?.data || []).map(p => ({
        ts: typeof p.timestamp === 'string' ? Math.floor(new Date(p.timestamp.endsWith('Z') ? p.timestamp : p.timestamp + 'Z').getTime() / 1000) : p.timestamp,
        price: p.price
      })).filter(p => p.price > 0 && isFinite(p.ts));
      return pts.length >= 2 ? { pts } : { err: 'no price history returned' };
    } catch (e) { return { err: (e && e.message) || 'request failed' }; }
  }
  async function fetchPair(pair, days, iv) {
    try {
      const [n, u] = { '1h': [1, 'hour'], '4h': [4, 'hour'], '1d': [1, 'day'] }[iv];
      const r = await ctx.data.http({ url: `https://prices.curve.finance/v1/ohlc/ethereum/${pair.pool}?main_token=${pair.main}&reference_token=${pair.ref}&agg_number=${n}&agg_units=${u}&start=${nowTs() - days * 86400}&end=${nowTs()}`, cacheSeconds: 300 });
      if (r.status !== 200) return { err: 'HTTP ' + r.status };
      const candles = (r.data?.data || []).filter(c => c.close > 0);
      return candles.length >= 2 ? { candles } : { err: 'no data for this pool and window' };
    } catch (e) { return { err: (e && e.message) || 'request failed' }; }
  }
  async function loadCoins(g) {
    const res = await Promise.all(COINS.map(c => fetchCoin(c, windowDays)));
    if (g !== gen) return;
    COINS.forEach((c, i) => { coinData[c.id] = res[i]; });
  }
  async function loadPair(g) {
    const r = await fetchPair(PAIRS[pairIdx], windowDays, pairInterval);
    if (g === gen) pairData = r;
  }
  async function loadAll(showLoading) {
    if (busy) return; busy = true;
    const g = ++gen;
    if (showLoading) el.body.innerHTML = `<div style="padding:24px;text-align:center;font-size:12px;opacity:.6">Loading Curve prices...</div>`;
    await Promise.all([loadCoins(g), tab === 'pair' ? loadPair(g) : Promise.resolve()]);
    busy = false;
    if (g !== gen) return;
    loadedAt = Date.now(); renderStale(); view();
    emitAlerts();
  }

  // ── stats ──
  const stats = (id) => {
    const d = coinData[id]; if (!d || !d.pts) return null;
    const a = d.pts.map(p => Math.abs(bp(p.price)));
    const byDay = {}; d.pts.forEach(p => { byDay[dkey(p.ts)] = p.price; });
    const days = Object.values(byDay);
    const cur = d.pts[d.pts.length - 1].price;
    const mean = d.pts.reduce((s, p) => s + p.price, 0) / d.pts.length;
    const sd = Math.sqrt(d.pts.reduce((s, p) => s + (p.price - mean) ** 2, 0) / d.pts.length);
    return {
      cur, curBp: bp(cur), worst: Math.max(...a), avg: Math.round(a.reduce((s, v) => s + v, 0) / a.length),
      offDays: days.filter(v => Math.abs(bp(v)) >= thresholdBp).length, nDays: days.length, byDay, sdBp: sd * 10000
    };
  };
  const flaggedNow = () => COINS.filter(c => { const s = stats(c.id); return s && Math.abs(s.curBp) >= thresholdBp; }).map(c => c.id);
  function emitAlerts() {
    const f = flaggedNow(); const k = f.join(',');
    if (k !== lastFlagged) { lastFlagged = k; ctx.emit('peg-alert', { thresholdBp, flagged: f }); }
  }

  // ── chart helpers ──
  function spark(pts, w, h, color) {
    const devs = pts.map(p => (p.price - 1) * 10000);
    const lim = Math.max(thresholdBp * 1.3, ...devs.map(Math.abs), 3);
    const x = i => 2 + i / (pts.length - 1) * (w - 4), y = v => h / 2 - v / lim * (h / 2 - 3);
    const yt = y(thresholdBp), yb = y(-thresholdBp);
    return `<svg viewBox="0 0 ${w} ${h}" style="width:100%;height:${h}px" preserveAspectRatio="none" role="img" aria-label="Deviation from $1 in basis points">
      <rect x="0" y="${yt}" width="${w}" height="${yb - yt}" fill="${OK}" fill-opacity=".1"/>
      <line x1="0" x2="${w}" y1="${y(0)}" y2="${y(0)}" stroke="${C.grid}"/>
      <line x1="0" x2="${w}" y1="${yt}" y2="${yt}" stroke="${BAD}" stroke-dasharray="3 3" stroke-opacity=".6"/><line x1="0" x2="${w}" y1="${yb}" y2="${yb}" stroke="${BAD}" stroke-dasharray="3 3" stroke-opacity=".6"/>
      <polyline fill="none" stroke="${color}" stroke-width="1.6" vector-effect="non-scaling-stroke" points="${devs.map((v, i) => x(i) + ',' + y(v)).join(' ')}"/></svg>`;
  }

  // ── controls ──
  function renderTop() {
    const T = [['peg', 'Peg'], ['heat', 'Heatmap'], ['compare', 'Compare'], ['pair', 'Pools']];
    el.top.innerHTML = T.map(([k, l]) => `<button class="cp-b${tab === k ? ' on' : ''}" data-tab="${k}">${l}</button>`).join('')
      + `<span style="opacity:.3">|</span>` + WINDOWS.map(d => `<button class="cp-b${windowDays === d ? ' on' : ''}" data-win="${d}">${d === 365 ? '1y' : d + 'd'}</button>`).join('')
      + `<label style="margin-left:auto;font-size:11px;display:flex;gap:4px;align-items:center">flag at <input id="cp-th" class="cp-in" type="number" min="1" max="500" style="width:48px;text-align:right" value="${thresholdBp}" aria-label="Threshold in basis points" /> bp</label>`;
    let sub = '';
    if (tab === 'peg') sub = `<span style="opacity:.6">Sort</span>` + [['worst', 'Worst'], ['now', 'Now'], ['avg', 'Avg'], ['days', 'Days off']].map(([k, l]) => `<button class="cp-b${sort === k ? ' on' : ''}" data-sort="${k}">${l}</button>`).join('') + `<span style="opacity:.6">Click a card to focus; star to pin</span>`;
    else if (tab === 'compare') sub = `<span style="opacity:.6">Overlay</span>` + COINS.map((c, i) => `<button class="cp-b${sel.includes(c.id) ? ' on' : ''}" data-sel="${c.id}" style="${sel.includes(c.id) ? `background:${PALETTE[i]};border-color:${PALETTE[i]}` : ''}">${c.id}</button>`).join('');
    else if (tab === 'pair') sub = `<select id="cp-pair" class="cp-sel" aria-label="Pool">${PAIRS.map((p, i) => `<option value="${i}"${i === pairIdx ? ' selected' : ''}>${p.label}</option>`).join('')}</select>` + ['1h', '4h', '1d'].map(iv => `<button class="cp-b${pairInterval === iv ? ' on' : ''}" data-iv="${iv}">${iv}</button>`).join('');
    else sub = `<span style="opacity:.6">Each cell is one day: green = tight, amber = drifting, red = beyond ${thresholdBp} bp</span>`;
    el.sub.innerHTML = sub;
  }
  function renderStale() {
    if (!loadedAt) return;
    const s = Math.round((Date.now() - loadedAt) / 1000);
    const late = s > REFRESH_MS / 1000 * 2;
    const left = Math.max(0, Math.round((REFRESH_MS - (Date.now() - loadedAt)) / 1000));
    el.stale.textContent = (late ? 'STALE - ' : '') + 'updated ' + (s < 60 ? s + 's' : Math.round(s / 60) + 'm') + ' ago' + (late ? '' : ' · next in ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0'));
    el.stale.style.color = late ? BAD : C.text;
  }
  const tick = setInterval(renderStale, 1000);
  ctx.onCleanup(() => clearInterval(tick));

  // ── views ──
  function errBox(msg) { return `<div style="border:1px dashed ${C.grid};border-radius:8px;padding:14px;text-align:center;font-size:12px;margin:8px 0"><b>No data</b><br><span style="opacity:.7">${esc(msg)}</span></div>`; }
  function viewPeg() {
    const ok = COINS.filter(c => stats(c.id)), bad = COINS.filter(c => !stats(c.id));
    if (!ok.length) { el.body.innerHTML = errBox('Curve prices could not be loaded for any stablecoin. It retries automatically every 5 minutes.'); el.sum.textContent = ''; return; }
    const key = { worst: s => -s.worst, now: s => -Math.abs(s.curBp), avg: s => -s.avg, days: s => -s.offDays }[sort];
    ok.sort((a, b) => (pins.includes(b.id) - pins.includes(a.id)) || key(stats(a.id)) - key(stats(b.id)));
    el.body.innerHTML = ok.map(c => {
      const s = stats(c.id), a = Math.abs(s.curBp), fl = a >= thresholdBp, col = devColor(a);
      return `<div class="cp-card${fl ? ' flag' : ''}${focus === c.id ? ' foc' : ''}" data-coin="${c.id}">
        <div><div style="display:flex;gap:4px;align-items:center"><b style="font-size:13px">${c.id}</b><button class="cp-star" data-pin="${c.id}" aria-label="Pin ${c.id}">${pins.includes(c.id) ? '★' : '☆'}</button></div>
          <div style="font-size:12px;opacity:.75">$${s.cur.toFixed(5)}</div><div style="font-size:15px;font-weight:700;color:${col}">${sbp(s.cur)}</div>
          <div style="font-size:10px;opacity:.65">worst ${s.worst} · avg ${s.avg} bp<br>${s.offDays}/${s.nDays} days off-peg · σ ${s.sdBp.toFixed(1)}</div>${fl ? `<div style="font-size:10px;color:${BAD};font-weight:700">FLAGGED</div>` : ''}</div>
        ${spark(coinData[c.id].pts, 300, focus === c.id ? 110 : 54, col)}</div>`;
    }).join('') + (bad.length ? `<div style="border:1px dashed ${C.grid};border-radius:8px;padding:6px 10px;font-size:11px;opacity:.75">Unavailable: ${bad.map(c => `${c.id} (${esc(coinData[c.id]?.err || '...')})`).join(', ')}</div>` : '');
    const f = flaggedNow();
    el.sum.textContent = f.length ? `${f.length} flagged now: ${f.join(', ')}` : `All ${ok.length} within ${thresholdBp} bp now`;
  }
  function viewHeat() {
    const ok = COINS.filter(c => stats(c.id));
    if (!ok.length) { el.body.innerHTML = errBox('No stablecoin history to chart.'); return; }
    const days = [...new Set(ok.flatMap(c => Object.keys(stats(c.id).byDay)))].sort();
    const W = Math.max(300, el.body.clientWidth || 520), lab = 56, cw = (W - lab - 4) / days.length, ch = 26;
    let o = '';
    ok.forEach((c, r) => {
      o += `<text x="0" y="${r * (ch + 3) + ch / 2 + 4}" font-size="11" fill="${C.text}">${c.id}</text>`;
      const by = stats(c.id).byDay;
      days.forEach((d, i) => {
        const v = by[d]; if (v == null) { o += `<rect x="${lab + i * cw}" y="${r * (ch + 3)}" width="${Math.max(1, cw - 1)}" height="${ch}" fill="${C.grid}" fill-opacity=".25"/>`; return; }
        const a = Math.abs(bp(v)), col = devColor(a);
        o += `<rect x="${lab + i * cw}" y="${r * (ch + 3)}" width="${Math.max(1, cw - 1)}" height="${ch}" rx="2" fill="${col}" fill-opacity="${Math.min(1, 0.3 + a / thresholdBp * 0.6)}"><title>${c.id} ${d}: $${v.toFixed(5)} (${sbp(v)})</title></rect>`;
      });
    });
    const H = ok.length * (ch + 3) + 16, step = Math.max(1, Math.round(days.length / 6));
    days.forEach((d, i) => { if (i % step === 0) o += `<text x="${lab + i * cw}" y="${H - 2}" font-size="9" fill="${C.text}">${d.slice(5)}</text>`; });
    el.body.innerHTML = `<svg viewBox="0 0 ${W} ${H}" style="width:100%" role="img" aria-label="Daily deviation heatmap">${o}</svg>`;
    el.sum.textContent = `${ok.length} coins × ${days.length} days`;
  }
  function viewCompare() {
    const ids = sel.filter(id => stats(id));
    if (!ids.length) { el.body.innerHTML = errBox('Select at least one coin with data.'); return; }
    const W = Math.max(300, el.body.clientWidth || 520), H = Math.max(180, (el.body.clientHeight || 300) - 50), p = { l: 44, r: 8, t: 8, b: 20 };
    const all = ids.flatMap(id => coinData[id].pts);
    const t0 = Math.min(...all.map(q => q.ts)), t1 = Math.max(...all.map(q => q.ts));
    const lim = Math.max(thresholdBp * 1.3, ...all.map(q => Math.abs((q.price - 1) * 10000)), 3);
    const x = t => p.l + (t - t0) / (t1 - t0 || 1) * (W - p.l - p.r), y = v => p.t + (H - p.t - p.b) / 2 * (1 - v / lim);
    let o = '';
    [-lim, -lim / 2, 0, lim / 2, lim].forEach(v => { o += `<line x1="${p.l}" x2="${W - p.r}" y1="${y(v)}" y2="${y(v)}" stroke="${C.grid}" stroke-width=".5"/><text x="${p.l - 4}" y="${y(v) + 3}" text-anchor="end" font-size="9" fill="${C.text}">${v >= 0 ? '+' : ''}${v.toFixed(0)}</text>`; });
    [thresholdBp, -thresholdBp].forEach(v => { o += `<line x1="${p.l}" x2="${W - p.r}" y1="${y(v)}" y2="${y(v)}" stroke="${BAD}" stroke-dasharray="4 3" stroke-opacity=".6"/>`; });
    ids.forEach(id => { const i = COINS.findIndex(c => c.id === id); o += `<polyline fill="none" stroke="${PALETTE[i]}" stroke-width="1.6" points="${coinData[id].pts.map(q => x(q.ts) + ',' + y((q.price - 1) * 10000)).join(' ')}"/>`; });
    o += `<text x="${p.l}" y="${H - 4}" font-size="9" fill="${C.text}">${new Date(t0 * 1000).toLocaleDateString()}</text><text x="${W - p.r}" y="${H - 4}" font-size="9" text-anchor="end" fill="${C.text}">${new Date(t1 * 1000).toLocaleDateString()}</text>`;
    el.body.innerHTML = `<div style="font-size:11px;opacity:.6;margin:2px 0">Deviation from $1 (bp); dashed red = ±${thresholdBp} bp</div><svg viewBox="0 0 ${W} ${H}" style="width:100%;height:${H}px" role="img" aria-label="Overlay of stablecoin deviations">${o}</svg>`
      + `<div style="display:flex;gap:10px;flex-wrap:wrap;font-size:11px">${ids.map(id => `<span><span style="color:${PALETTE[COINS.findIndex(c => c.id === id)]}">&#9632;</span> ${id} ${sbp(stats(id).cur)}</span>`).join('')}</div>`;
    el.sum.textContent = `${ids.length} overlaid`;
  }
  function viewPair() {
    const d = pairData;
    if (!d) { el.body.innerHTML = `<div style="padding:24px;text-align:center;font-size:12px;opacity:.6">Loading pool...</div>`; return; }
    if (d.err) { el.body.innerHTML = errBox(`${PAIRS[pairIdx].label}: ${d.err}`); el.sum.textContent = ''; return; }
    const cs = d.candles, W = Math.max(300, el.body.clientWidth || 520), H = Math.max(160, (el.body.clientHeight || 300) - 110), p = { l: 52, r: 8, t: 8, b: 20 };
    const lo = Math.min(...cs.map(c => c.low), 1 - thresholdBp / 10000), hi = Math.max(...cs.map(c => c.high), 1 + thresholdBp / 10000), pad = (hi - lo) * 0.06;
    const t0 = cs[0].time, t1 = cs[cs.length - 1].time;
    const x = t => p.l + (t - t0) / (t1 - t0 || 1) * (W - p.l - p.r), y = v => p.t + (H - p.t - p.b) * (1 - (v - (lo - pad)) / (hi - lo + 2 * pad));
    let o = `<rect x="${p.l}" y="${y(1 + thresholdBp / 10000)}" width="${W - p.l - p.r}" height="${y(1 - thresholdBp / 10000) - y(1 + thresholdBp / 10000)}" fill="${OK}" fill-opacity=".1"/><line x1="${p.l}" x2="${W - p.r}" y1="${y(1)}" y2="${y(1)}" stroke="${C.grid}"/>`;
    for (let i = 0; i <= 4; i++) { const v = lo - pad + (hi - lo + 2 * pad) * i / 4; o += `<text x="${p.l - 4}" y="${y(v) + 3}" text-anchor="end" font-size="9" fill="${C.text}">${v.toFixed(5)}</text>`; }
    o += `<polygon fill="${C.accent}" fill-opacity=".1" points="${cs.map(c => x(c.time) + ',' + y(c.high)).join(' ')} ${cs.slice().reverse().map(c => x(c.time) + ',' + y(c.low)).join(' ')}"/><polyline fill="none" stroke="${C.accent}" stroke-width="1.5" points="${cs.map(c => x(c.time) + ',' + y(c.close)).join(' ')}"/>`;
    o += `<text x="${p.l}" y="${H - 4}" font-size="9" fill="${C.text}">${new Date(t0 * 1000).toLocaleDateString()}</text><text x="${W - p.r}" y="${H - 4}" font-size="9" text-anchor="end" fill="${C.text}">${new Date(t1 * 1000).toLocaleDateString()}</text>`;
    const closes = cs.map(c => c.close), cur = closes[closes.length - 1];
    const devs = closes.map(bp); let wi = 0; devs.forEach((v, i) => { if (Math.abs(v) > Math.abs(devs[wi])) wi = i; });
    // deviation histogram
    const bins = 9, lim = Math.max(...devs.map(Math.abs), thresholdBp, 1), counts = Array(bins).fill(0);
    devs.forEach(v => { counts[Math.min(bins - 1, Math.floor((v + lim) / (2 * lim) * bins))]++; });
    const cm = Math.max(...counts), hw = Math.max(200, W - 12);
    const hist = counts.map((n, i) => `<rect x="${i * hw / bins + 1}" y="${34 - n / cm * 32}" width="${hw / bins - 2}" height="${n / cm * 32}" fill="${Math.abs(((i + 0.5) / bins * 2 - 1) * lim) >= thresholdBp ? BAD : OK}" fill-opacity=".7"><title>${n} candles</title></rect>`).join('');
    el.body.innerHTML = `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:${H}px" role="img" aria-label="Pool exchange rate">${o}</svg>
      <div style="display:flex;gap:14px;flex-wrap:wrap;font-size:12px;margin:4px 0"><span>Rate <b>${cur.toFixed(6)}</b></span><span>Dev <b style="color:${devColor(Math.abs(bp(cur)))}">${sbp(cur)}</b></span><span>Worst <b style="color:${BAD}">${new Date(cs[wi].time * 1000).toLocaleDateString()} ${devs[wi] >= 0 ? '+' : ''}${devs[wi]} bp</b></span></div>
      <div style="font-size:10px;opacity:.6">Distribution of deviation (${-lim} to +${lim} bp)</div><svg viewBox="0 0 ${hw} 36" style="width:100%;height:36px" role="img" aria-label="Deviation histogram">${hist}</svg>`;
    el.sum.textContent = `${PAIRS[pairIdx].label} · ${cs.length} candles`;
  }
  function view() {
    renderTop();
    if (tab === 'peg') viewPeg(); else if (tab === 'heat') viewHeat(); else if (tab === 'compare') viewCompare(); else viewPair();
  }

  // ── events ──
  el.top.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.tab) { tab = b.dataset.tab; save(); if (tab === 'pair' && !pairData) { view(); await loadAll(false); } else view(); }
    else if (b.dataset.win) { windowDays = +b.dataset.win; save(); pairData = null; renderTop(); await loadAll(true); }
  });
  el.top.addEventListener('change', e => {
    if (e.target.id === 'cp-th') { thresholdBp = Math.max(1, Math.min(500, parseInt(e.target.value, 10) || 10)); save(); view(); emitAlerts(); }
  });
  el.sub.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.sort) sort = b.dataset.sort;
    else if (b.dataset.sel) sel = sel.includes(b.dataset.sel) ? sel.filter(s => s !== b.dataset.sel) : [...sel, b.dataset.sel];
    else if (b.dataset.iv) { pairInterval = b.dataset.iv; pairData = null; save(); view(); await loadAll(false); return; }
    save(); view();
  });
  el.sub.addEventListener('change', async e => { if (e.target.id === 'cp-pair') { pairIdx = +e.target.value; pairData = null; save(); view(); await loadAll(false); } });
  el.body.addEventListener('click', e => {
    const pin = e.target.closest('[data-pin]')?.dataset.pin;
    if (pin) { pins = pins.includes(pin) ? pins.filter(p => p !== pin) : [...pins, pin]; save(); viewPeg(); return; }
    const c = e.target.closest('[data-coin]')?.dataset.coin;
    if (c) { focus = focus === c ? null : c; save(); if (focus) ctx.emit('coin', { id: focus, ...(({ cur, curBp }) => ({ price: cur, bp: curBp }))(stats(focus)) }); viewPeg(); }
  });
  ctx.onCleanup(ctx.on('coin', c => { const id = c && (c.id || c); if (COINS.some(k => k.id === id) && id !== focus) { focus = id; save(); if (tab === 'peg') viewPeg(); } }));
  ctx.onCleanup(ctx.onThemeChange(() => view()));
  ctx.onCleanup(ctx.onResume(() => loadAll(false)));
  const timer = setInterval(() => loadAll(false), REFRESH_MS);
  ctx.onCleanup(() => clearInterval(timer));

  renderTop();
  await loadAll(true);
}
