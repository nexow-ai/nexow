export async function render(ctx) {
  const CHAIN_TOKENS = {
    bsc: [
      { symbol: 'CAKE',  address: '0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82', protocol: 'v3' },
      { symbol: 'WBNB',  address: '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c', protocol: 'v3' },
      { symbol: 'USDT',  address: '0x55d398326f99059ff775485246999027b3197955', protocol: 'v3' },
      { symbol: 'USDC',  address: '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d', protocol: 'v3' },
      { symbol: 'ETH',   address: '0x2170ed0880ac9a755fd29b2688956bd959f933f8', protocol: 'v3' },
      { symbol: 'BTCB',  address: '0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c', protocol: 'v3' },
      { symbol: 'XRP',   address: '0x1d2f0da169ceb9fc7b3144628db156f3f6c60dbe', protocol: 'v3' },
      { symbol: 'ADA',   address: '0x3ee2200efb3400fabb9aacf31297cbdd1d435d47', protocol: 'v3' },
    ],
    ethereum: [
      { symbol: 'CAKE',  address: '0x152649eA73beAb28c5b49B26eb48f7EAD6d4c898', protocol: 'v3' },
      { symbol: 'WETH',  address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', protocol: 'v3' },
      { symbol: 'USDT',  address: '0xdAC17F958D2ee523a2206206994597C13D831ec7', protocol: 'v3' },
      { symbol: 'USDC',  address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', protocol: 'v3' },
      { symbol: 'ETH',   address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', protocol: 'v3' },
      { symbol: 'WBTC',  address: '0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599', protocol: 'v3' },
      { symbol: 'UNI',   address: '0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984', protocol: 'v3' },
      { symbol: 'LINK',  address: '0x514910771AF9Ca656af840dff83E8264EcF986CA', protocol: 'v3' },
    ],
    base: [
      { symbol: 'CAKE',  address: '0x3055913c90Fcc1A6CE9a358911721eEb942013A1', protocol: 'v3' },
      { symbol: 'WETH',  address: '0x4200000000000000000000000000000000000006', protocol: 'v3' },
      { symbol: 'USDC',  address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', protocol: 'v3' },
      { symbol: 'ETH',   address: '0x4200000000000000000000000000000000000006', protocol: 'v3' },
      { symbol: 'CBBTC', address: '0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf', protocol: 'v3' },
      { symbol: 'AERO',  address: '0x940181a94A35A4569E4529A3CDfB74e38FD98631', protocol: 'v3' },
      { symbol: 'DAI',   address: '0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb', protocol: 'v3' },
      { symbol: 'DEGEN', address: '0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed', protocol: 'v3' },
    ],
  };

  const CHAIN_LABELS = { bsc: 'BNB Chain', ethereum: 'Ethereum', base: 'Base' };
  const PERIODS = [
    { label: '1D', api: '1D', desc: '24 hours' },
    { label: '7D', api: '1W', desc: '7 days' },
    { label: '30D', api: '1M', desc: '30 days' },
    { label: '1Y', api: '1Y', desc: '1 year' },
  ];
  const REFRESH = 60, STALE_AFTER = 180;
  const C = () => ctx.theme.colors;
  const DK = () => !!ctx.theme.dark;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safeNum = v => { const n = parseFloat(v); return isFinite(n) ? n : null; };
  const fmtP = p => (p == null ? '—' : p >= 1000 ? '$' + p.toLocaleString(undefined, { maximumFractionDigits: 2 }) : p >= 1 ? '$' + p.toFixed(4) : p >= 0.01 ? '$' + p.toFixed(5) : '$' + p.toPrecision(3));
  const fmtC = c => (c == null ? '—' : (c >= 0 ? '+' : '') + c.toFixed(2) + '%');
  const CMP = '#f59e0b';

  // ── persisted prefs ──
  const S = ctx.state || {};
  const pref = {
    chain: CHAIN_TOKENS[S.chain] ? S.chain : 'bsc',
    token: S.token || 'CAKE',
    compare: S.compare || 'NONE',
    period: PERIODS.some(p => p.label === S.period) ? S.period : '1D',
    mode: ['line', 'candles'].includes(S.mode) ? S.mode : 'line',
    sort: ['default', 'change', 'volatility'].includes(S.sort) ? S.sort : 'default',
    favs: Array.isArray(S.favs) ? S.favs.filter(x => typeof x === 'string').slice(0, 24) : [],
  };
  const save = p => { Object.assign(pref, p); try { ctx.setState(p); } catch {} };

  // ── data ──
  const cache = {};                // `${chain}:${sym}:${period}` -> { candles, error, at }
  let lastOk = null, busy = false, nextIn = REFRESH, loadSeq = 0;
  const toks = () => {
    const seen = new Set();
    return CHAIN_TOKENS[pref.chain].filter(t => { const k = t.address.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
  };
  const key = (t, p = pref.period) => `${pref.chain}:${t.symbol}:${p}`;
  function validCandle(r) {
    if (!r || typeof r !== 'object') return null;
    const time = r.bucket ? Math.floor(new Date(r.bucket).getTime() / 1000) : null;
    if (!time || !isFinite(time)) return null;
    const close = safeNum(r.close); if (close === null || close <= 0) return null;
    return { time, open: safeNum(r.open) ?? close, high: safeNum(r.high) ?? close, low: safeNum(r.low) ?? close, close };
  }
  async function fetchSeries(chain, t, period) {
    const api = PERIODS.find(p => p.label === period).api;
    try {
      const res = await ctx.data.http({ url: `https://explorer.pancakeswap.com/api/cached/tokens/chart/${chain}/${t.address}/${t.protocol}/price?period=${api}`, cacheSeconds: 45, timeoutMs: 15000 });
      if (res.status !== 200) {
        const d = res.data;
        return { error: `HTTP ${res.status}${d && typeof d === 'object' && (d.message || d.error) ? ' — ' + (d.message || d.error) : ''}` };
      }
      if (!Array.isArray(res.data)) return { error: 'unexpected response shape' };
      const candles = res.data.map(validCandle).filter(Boolean).sort((a, b) => a.time - b.time);
      return candles.length ? { candles } : { error: res.data.length ? 'rows failed validation' : 'no data indexed' };
    } catch (e) { return { error: 'fetch failed — ' + ((e && e.message) || e) }; }
  }
  async function loadAll() {
    if (busy) return; busy = true; const seq = ++loadSeq; paintAge();
    const chain = pref.chain, period = pref.period, tl = toks();
    const out = await Promise.all(tl.map(t => fetchSeries(chain, t, period)));
    if (seq !== loadSeq) { busy = false; return; }
    let ok = 0;
    tl.forEach((t, i) => {
      const k = `${chain}:${t.symbol}:${period}`, old = cache[k];
      if (out[i].candles) { cache[k] = { candles: out[i].candles, at: Date.now() }; ok++; }
      else cache[k] = { candles: old && old.candles, error: out[i].error, at: old && old.at };   // keep stale candles, remember the error
    });
    if (ok) lastOk = Date.now();
    busy = false; nextIn = REFRESH; paintAge(); paint();
  }
  const series = t => cache[key(t)];

  // ── math ──
  const rebase = cs => { const b = cs[0].close; return cs.map(c => ({ ...c, close: c.close / b * 100 })); };
  const rets = cs => { const m = new Map(); for (let i = 1; i < cs.length; i++) m.set(cs[i].time, Math.log(cs[i].close / cs[i - 1].close)); return m; };
  function corr(a, b) {
    const ra = rets(a), rb = rets(b), xs = [], ys = [];
    ra.forEach((v, t) => { if (rb.has(t)) { xs.push(v); ys.push(rb.get(t)); } });
    if (xs.length < 6) return null;
    const mx = xs.reduce((s, v) => s + v, 0) / xs.length, my = ys.reduce((s, v) => s + v, 0) / ys.length;
    let sxy = 0, sxx = 0, syy = 0;
    xs.forEach((x, i) => { sxy += (x - mx) * (ys[i] - my); sxx += (x - mx) ** 2; syy += (ys[i] - my) ** 2; });
    return sxx && syy ? sxy / Math.sqrt(sxx * syy) : null;
  }
  function stats(cs) {
    const first = cs[0].close, last = cs[cs.length - 1].close;
    let hi = -Infinity, lo = Infinity, peak = -Infinity, dd = 0;
    cs.forEach(c => { hi = Math.max(hi, c.high); lo = Math.min(lo, c.low); peak = Math.max(peak, c.close); dd = Math.min(dd, c.close / peak - 1); });
    const r = [...rets(cs).values()], mean = r.reduce((s, v) => s + v, 0) / (r.length || 1);
    const vol = r.length > 1 ? Math.sqrt(r.reduce((s, v) => s + (v - mean) ** 2, 0) / (r.length - 1)) : null;
    return { first, last, change: (last / first - 1) * 100, hi, lo, dd: dd * 100, vol: vol == null ? null : vol * 100 };
  }
  const tm = (t, long) => {
    const d = new Date(t * 1000);
    return long || pref.period !== '1D' ? d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + (pref.period === '1D' || pref.period === '7D' ? ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '') : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  // ── skeleton ──
  const style = document.createElement('style');
  style.textContent = `.pk *{box-sizing:border-box}.pk button,.pk select{font:inherit}
  .pk .btn{border:none;border-radius:6px;padding:4px 10px;cursor:pointer;font-size:12px;font-weight:600;background:var(--s2);color:inherit}
  .pk .btn.on{background:var(--a);color:#fff}
  .pk .tile{border-radius:10px;padding:8px 10px;cursor:pointer;border:2px solid transparent;background:var(--s);position:relative}
  .pk .tile.sel{border-color:var(--a)}.pk .tile.cmp{border-color:${CMP}}
  .pk .muted{opacity:.6}.pk .h{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.07em;opacity:.55;margin:0 0 6px}
  .pk .fav{position:absolute;right:6px;top:4px;background:none;border:none;cursor:pointer;color:inherit;font-size:13px;padding:0}`;
  ctx.mount.appendChild(style);
  const root = document.createElement('div');
  root.className = 'pk';
  root.style.cssText = 'display:flex;flex-direction:column;height:100%;overflow-y:auto;font-family:system-ui,sans-serif;font-size:13px;';
  root.innerHTML = `
    <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;padding:10px 12px 4px">
      <span id="chains" style="display:flex;gap:4px"></span>
      <select id="sort" title="Sort tiles" style="padding:3px 6px;border-radius:6px;border:1px solid var(--g);background:var(--s);color:inherit;font-size:12px"></select>
      <span id="periods" style="display:flex;gap:4px;margin-left:auto"></span>
    </div>
    <div id="age" style="display:flex;gap:8px;align-items:center;padding:0 12px 6px;font-size:11px"></div>
    <div id="grid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(132px,1fr));gap:6px;padding:0 12px 8px"></div>
    <div id="chartBox" style="padding:4px 12px 8px"></div>
    <div id="heat" style="padding:4px 12px 14px"></div>`;
  ctx.mount.appendChild(root);
  const $ = id => root.querySelector('#' + id);
  function theme() {
    const c = C();
    root.style.background = c.background; root.style.color = c.text;
    root.style.setProperty('--g', c.grid); root.style.setProperty('--a', c.accent);
    root.style.setProperty('--s', DK() ? 'rgba(255,255,255,.06)' : 'rgba(0,0,0,.04)');
    root.style.setProperty('--s2', DK() ? 'rgba(255,255,255,.12)' : 'rgba(0,0,0,.08)');
  }

  // ── pieces ──
  function sparkSvg(cs, w, h, col) {
    if (!cs || cs.length < 2) return '';
    const v = cs.map(c => c.close), lo = Math.min(...v), hi = Math.max(...v), r = hi - lo || lo * 0.01 || 1;
    const pts = v.map((y, i) => `${(i / (v.length - 1) * w).toFixed(1)},${(h - 2 - (y - lo) / r * (h - 4)).toFixed(1)}`).join(' ');
    return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="${col}" stroke-width="1.6" vector-effect="non-scaling-stroke"/></svg>`;
  }
  const isFav = t => pref.favs.includes(pref.chain + ':' + t.symbol);
  function tile(t) {
    const s = series(t), cs = s && s.candles, st = cs ? stats(cs) : null;
    const col = st ? (st.change >= 0 ? C().up : C().down) : C().grid;
    const cls = t.symbol === pref.token ? 'sel' : t.symbol === pref.compare ? 'cmp' : '';
    return `<div class="tile ${cls}" data-sym="${t.symbol}">
      <button class="fav" data-fav="${t.symbol}" title="${isFav(t) ? 'Unfavourite' : 'Favourite (sorts first)'}" style="opacity:${isFav(t) ? 1 : .35}">${isFav(t) ? '★' : '☆'}</button>
      <div style="font-weight:700">${esc(t.symbol)}</div>
      ${st ? `<div style="font-weight:600">${fmtP(st.last)}</div><div style="font-size:11px;font-weight:600;color:${col}">${fmtC(st.change)}${s.error ? ' <span title="' + esc(s.error) + '">⚠</span>' : ''}</div><div style="margin-top:3px">${sparkSvg(cs, 100, 22, col)}</div>`
        : s ? `<div class="muted" style="font-size:12px;font-style:italic;margin-top:4px" title="${esc(s.error)}">Not indexed</div><div class="muted" style="font-size:10px">${esc(s.error)}</div>`
          : `<div class="muted" style="margin-top:4px">Loading…</div>`}
    </div>`;
  }
  function orderedTokens() {
    const tl = toks().slice(), chg = t => { const s = series(t); return s && s.candles ? stats(s.candles).change : -Infinity; }, vol = t => { const s = series(t); return s && s.candles ? (stats(s.candles).vol ?? -1) : -1; };
    if (pref.sort === 'change') tl.sort((a, b) => chg(b) - chg(a));
    else if (pref.sort === 'volatility') tl.sort((a, b) => vol(b) - vol(a));
    return [...tl.filter(isFav), ...tl.filter(t => !isFav(t))];
  }

  // chart: crosshair via mousemove; hover info in header
  let chartGeo = null;
  function chart() {
    const tl = toks(), t1 = tl.find(t => t.symbol === pref.token) || tl[0];
    const t2 = pref.compare !== 'NONE' ? tl.find(t => t.symbol === pref.compare && t.symbol !== t1.symbol) : null;
    const s1 = series(t1), s2 = t2 && series(t2);
    const desc = PERIODS.find(p => p.label === pref.period).desc;
    chartGeo = null;
    let inner;
    if (!s1) inner = `<div class="muted" style="padding:50px 0;text-align:center">Loading ${esc(t1.symbol)}…</div>`;
    else if (!s1.candles) inner = `<div style="padding:40px 12px;text-align:center"><div style="font-size:24px">⚠</div><b>${esc(t1.symbol)} has no chart on ${CHAIN_LABELS[pref.chain]}</b><div class="muted" style="margin-top:4px">${esc(s1.error)} — pick another token or chain.</div></div>`;
    else {
      const cmpOk = t2 && s2 && s2.candles;
      const A = cmpOk ? rebase(s1.candles) : s1.candles, B = cmpOk ? rebase(s2.candles) : null;
      const candle = pref.mode === 'candles' && !cmpOk;
      const W = 600, H = 230, PL = 8, PR = 58, PT = 8, PB = 20;
      const all = [...A.flatMap(c => candle ? [c.high, c.low] : [c.close]), ...(B ? B.map(c => c.close) : [])];
      let lo = Math.min(...all), hi = Math.max(...all); const pad = (hi - lo || hi * 0.01 || 1) * 0.06; lo -= pad; hi += pad;
      const t0 = Math.min(A[0].time, B ? B[0].time : Infinity), t1e = Math.max(A[A.length - 1].time, B ? B[B.length - 1].time : -Infinity), span = t1e - t0 || 1;
      const X = t => PL + (t - t0) / span * (W - PL - PR), Y = v => PT + (1 - (v - lo) / (hi - lo)) * (H - PT - PB);
      const path = arr => arr.map((c, i) => `${i ? 'L' : 'M'}${X(c.time).toFixed(1)},${Y(c.close).toFixed(1)}`).join('');
      const up = A[A.length - 1].close >= A[0].close, lc = up ? C().up : C().down;
      const grid = [0, 1, 2, 3].map(i => { const v = lo + (hi - lo) * i / 3; return `<line x1="${PL}" x2="${W - PR}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}" stroke="${C().grid}" stroke-opacity=".5"/><text x="${W - PR + 4}" y="${(Y(v) + 3).toFixed(1)}" font-size="9" fill="${C().text}" opacity=".7">${cmpOk ? v.toFixed(1) : fmtP(v).replace('$', '')}</text>`; }).join('');
      const xl = [0, .5, 1].map((f, i) => `<text x="${(PL + f * (W - PL - PR)).toFixed(1)}" y="${H - 5}" font-size="9" text-anchor="${i === 0 ? 'start' : i === 2 ? 'end' : 'middle'}" fill="${C().text}" opacity=".6">${tm(Math.round(t0 + span * f))}</text>`).join('');
      let marks;
      if (candle) {
        const bw = Math.max(1, Math.min(8, (W - PL - PR) / A.length * 0.7));
        marks = A.map(c => { const col = c.close >= c.open ? C().up : C().down, x = X(c.time); return `<line x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${Y(c.high).toFixed(1)}" y2="${Y(c.low).toFixed(1)}" stroke="${col}"/><rect x="${(x - bw / 2).toFixed(1)}" y="${Math.min(Y(c.open), Y(c.close)).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1, Math.abs(Y(c.open) - Y(c.close))).toFixed(1)}" fill="${col}"/>`; }).join('');
      } else {
        marks = `<path d="${path(A)} L${X(A[A.length - 1].time).toFixed(1)},${H - PB} L${X(A[0].time).toFixed(1)},${H - PB}Z" fill="${C().accent}" opacity=".08"/><path d="${path(A)}" fill="none" stroke="${C().accent}" stroke-width="2"/>` +
          (B ? `<path d="${path(B)}" fill="none" stroke="${CMP}" stroke-width="2" stroke-dasharray="5 3"/>` : '');
      }
      const st = stats(s1.candles), c = cmpOk ? corr(s1.candles, s2.candles) : null;
      chartGeo = { A, B, X, Y, W, H, PL, PR, PT, PB, cmpOk, candle };
      inner = `<div style="display:flex;gap:10px;flex-wrap:wrap;font-size:11px;margin-bottom:6px">
          <span><b style="color:${C().accent}">${esc(t1.symbol)}</b> ${cmpOk ? A[A.length - 1].close.toFixed(1) : fmtP(st.last)}</span>
          ${cmpOk ? `<span><b style="color:${CMP}">${esc(t2.symbol)}</b> ${B[B.length - 1].close.toFixed(1)}</span><span>corr <b>${c == null ? '—' : c.toFixed(2)}</b></span>` : ''}
          ${t2 && !cmpOk ? `<span style="color:${C().down}">⚠ ${esc(t2.symbol)}: ${esc((s2 && s2.error) || 'loading')}</span>` : ''}
          <span id="hov" class="muted" style="margin-left:auto"></span></div>
        <svg id="svg" viewBox="0 0 ${W} ${H}" width="100%" style="display:block;touch-action:none">${grid}${xl}${marks}<line id="xh" x1="0" x2="0" y1="${PT}" y2="${H - PB}" stroke="${C().text}" stroke-opacity=".5" display="none"/></svg>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(82px,1fr));gap:6px;margin-top:8px">
          ${[['Change', fmtC(st.change), st.change >= 0 ? C().up : C().down], ['High', fmtP(st.hi)], ['Low', fmtP(st.lo)], ['Max drawdown', st.dd.toFixed(1) + '%', C().down], ['Volatility / bar', st.vol == null ? '—' : st.vol.toFixed(2) + '%']].map(([a, b, col]) => `<div style="background:var(--s);border-radius:8px;padding:5px 8px"><div class="muted" style="font-size:9px;text-transform:uppercase">${a}</div><div style="font-weight:700;${col ? 'color:' + col : ''}">${b}</div></div>`).join('')}</div>`;
    }
    const opts = tl.filter(t => t.symbol !== t1.symbol).map(t => `<option value="${t.symbol}" ${t.symbol === pref.compare ? 'selected' : ''}>${esc(t.symbol)}</option>`).join('');
    return `<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:6px"><b>${esc(t1.symbol)}${t2 ? ' vs ' + esc(t2.symbol) : ''} — ${desc}</b>
      <span style="margin-left:auto;display:flex;gap:4px;align-items:center"><button class="btn ${pref.mode === 'line' ? 'on' : ''}" data-mode="line">Line</button><button class="btn ${pref.mode === 'candles' ? 'on' : ''}" data-mode="candles">Candles</button>
      <span class="muted" style="font-size:12px">vs</span><select id="cmp" style="padding:2px 6px;border-radius:6px;border:1px solid var(--g);background:var(--s);color:inherit;font-size:12px"><option value="NONE">— none —</option>${opts}</select></span></div>${inner}`;
  }

  function heat() {
    const tl = toks().filter(t => { const s = series(t); return s && s.candles && s.candles.length > 6; });
    if (tl.length < 3) return `<div class="h">Return correlation</div><div class="muted" style="font-size:12px">Not enough indexed tokens on ${CHAIN_LABELS[pref.chain]} for a correlation matrix.</div>`;
    const n = tl.length, cell = 100 / (n + 1);
    const color = v => { if (v == null) return 'transparent'; const a = Math.min(1, Math.abs(v)); return v >= 0 ? `rgba(34,139,230,${(a * .85).toFixed(2)})` : `rgba(224,49,49,${(a * .85).toFixed(2)})`; };
    let cells = '';
    tl.forEach((a, i) => tl.forEach((b, j) => {
      const v = i === j ? 1 : corr(series(a).candles, series(b).candles);
      cells += `<rect data-pair="${a.symbol}|${b.symbol}" x="${(j + 1) * cell + .4}" y="${(i + 1) * cell + .4}" width="${cell - .8}" height="${cell - .8}" rx="1.5" fill="${color(v)}" stroke="${C().grid}" stroke-opacity=".4" stroke-width=".2" style="cursor:pointer"><title>${esc(a.symbol)} / ${esc(b.symbol)}: ${v == null ? 'n/a' : v.toFixed(2)}</title></rect>
        ${n <= 9 && v != null ? `<text x="${(j + 1.5) * cell}" y="${(i + 1.5) * cell + 1.4}" font-size="3.4" text-anchor="middle" fill="${C().text}" pointer-events="none">${v.toFixed(2)}</text>` : ''}`;
    }));
    const lab = tl.map((t, i) => `<text x="${(i + 1.5) * cell}" y="${cell * .6}" font-size="3.4" text-anchor="middle" fill="${C().text}" opacity=".7">${esc(t.symbol.slice(0, 5))}</text><text x="${cell * .9}" y="${(i + 1.5) * cell + 1.2}" font-size="3.4" text-anchor="end" fill="${C().text}" opacity=".7">${esc(t.symbol.slice(0, 5))}</text>`).join('');
    return `<div class="h">Return correlation, ${PERIODS.find(p => p.label === pref.period).desc} — tap a cell to compare that pair</div><svg viewBox="0 0 100 100" width="100%" style="max-width:380px;display:block">${lab}${cells}</svg>
      <div class="muted" style="font-size:10px">Blue = move together, red = move opposite. Computed from this widget's own candle returns.</div>`;
  }

  function paintAge() {
    const age = lastOk ? Math.round((Date.now() - lastOk) / 1000) : null;
    const errCount = toks().filter(t => { const s = series(t); return s && s.error; }).length;
    const stale = lastOk == null ? (!busy && errCount > 0) : age > STALE_AFTER;
    $('age').innerHTML = `<span style="width:8px;height:8px;border-radius:50%;background:${busy ? C().accent : stale ? '#c0392b' : errCount ? '#f59e0b' : '#27ae60'}"></span>
      <span class="muted">${lastOk ? 'updated ' + (age < 90 ? age + 's' : Math.round(age / 60) + ' min') + ' ago' : busy ? 'loading…' : 'no data'}${busy ? '' : ' · next ' + nextIn + 's'}</span>
      ${stale ? '<b style="color:#c0392b;font-size:10px">STALE</b>' : ''}${errCount && lastOk ? `<span style="color:#f59e0b">${errCount} of ${toks().length} tokens failed</span>` : ''}
      <button class="btn" data-refresh style="padding:1px 8px;margin-left:auto">↻</button>`;
  }
  function paint() {
    theme();
    $('chains').innerHTML = Object.entries(CHAIN_LABELS).map(([id, l]) => `<button class="btn ${id === pref.chain ? 'on' : ''}" data-chain="${id}">${l}</button>`).join('');
    $('periods').innerHTML = PERIODS.map(p => `<button class="btn ${p.label === pref.period ? 'on' : ''}" data-period="${p.label}">${p.label}</button>`).join('');
    $('sort').innerHTML = [['default', 'Order: default'], ['change', 'Order: change'], ['volatility', 'Order: volatility']].map(([k, t]) => `<option value="${k}" ${pref.sort === k ? 'selected' : ''}>${t}</option>`).join('');
    $('grid').innerHTML = orderedTokens().map(tile).join('');
    $('chartBox').innerHTML = chart();
    $('heat').innerHTML = heat();
  }

  function select(sym, cmp) {
    const t = toks().find(x => x.symbol === sym); if (!t) return;
    const p = { token: sym };
    if (cmp !== undefined) p.compare = cmp; else if (pref.compare === sym) p.compare = 'NONE';
    save(p); paint();
    const s = series(t), st = s && s.candles ? stats(s.candles) : null;
    if (ctx.emit) { try { ctx.emit('token', { chain: pref.chain, symbol: sym, address: t.address, price: st && st.last, change: st && st.change, period: pref.period }); } catch {} }
  }

  root.addEventListener('click', e => {
    const t = e.target.closest && e.target.closest('[data-chain],[data-period],[data-mode],[data-fav],[data-sym],[data-pair],[data-refresh]');
    if (!t) return;
    const d = t.dataset;
    if (d.chain) {
      const first = CHAIN_TOKENS[d.chain][0].symbol, has = CHAIN_TOKENS[d.chain].some(x => x.symbol === pref.token);
      save({ chain: d.chain, token: has ? pref.token : first, compare: CHAIN_TOKENS[d.chain].some(x => x.symbol === pref.compare) ? pref.compare : 'NONE' }); paint(); loadAll();
    } else if (d.period) { save({ period: d.period }); paint(); loadAll(); }
    else if (d.mode) { save({ mode: d.mode }); paint(); }
    else if (d.fav) { const k = pref.chain + ':' + d.fav; save({ favs: isFav({ symbol: d.fav }) ? pref.favs.filter(x => x !== k) : [...pref.favs, k] }); paint(); }
    else if (d.pair) { const [a, b] = d.pair.split('|'); if (a !== b) select(a, b); }
    else if (d.sym) select(d.sym);
    else if (d.refresh !== undefined) loadAll();
  });
  root.addEventListener('change', e => {
    if (e.target.id === 'cmp') { save({ compare: e.target.value }); paint(); }
    else if (e.target.id === 'sort') { save({ sort: e.target.value }); paint(); }
  });
  root.addEventListener('mousemove', e => {
    const svg = e.target.closest && e.target.closest('#svg'); if (!svg || !chartGeo) return;
    const g = chartGeo, r = svg.getBoundingClientRect(); if (!r.width) return;
    const x = (e.clientX - r.left) / r.width * g.W; let best = g.A[0], bd = Infinity;
    g.A.forEach(c => { const dd = Math.abs(g.X(c.time) - x); if (dd < bd) { bd = dd; best = c; } });
    const xh = svg.querySelector('#xh'); xh.setAttribute('x1', g.X(best.time)); xh.setAttribute('x2', g.X(best.time)); xh.setAttribute('display', 'inline');
    let other = ''; if (g.B) { const o = g.B.reduce((m, c) => (Math.abs(c.time - best.time) < Math.abs(m.time - best.time) ? c : m), g.B[0]); other = ` · <span style="color:${CMP}">${o.close.toFixed(1)}</span>`; }
    const h = root.querySelector('#hov'); if (h) h.innerHTML = `${esc(tm(best.time, true))} · ${g.cmpOk ? best.close.toFixed(1) : fmtP(best.close)}${other}`;
  });

  const tick = setInterval(() => { nextIn = Math.max(0, nextIn - 1); paintAge(); if (nextIn === 0 && !busy) loadAll(); }, 1000);
  ctx.onCleanup(() => clearInterval(tick));
  if (ctx.onResume) ctx.onResume(() => loadAll());
  if (ctx.onThemeChange) ctx.onThemeChange(() => { paintAge(); paint(); });

  if (!CHAIN_TOKENS[pref.chain].some(t => t.symbol === pref.token)) pref.token = CHAIN_TOKENS[pref.chain][0].symbol;
  paintAge(); paint();
  await loadAll();
}
