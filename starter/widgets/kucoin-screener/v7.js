export async function render(ctx) {
  const C = ctx.theme.colors;
  const PAGE = 60, REFRESH_MS = 30000;
  const QUOTES = ['ALL', 'USDT', 'USDC', 'BTC', 'ETH'];
  const VOLS = [[0, 'Any'], [1e4, '$10K'], [1e5, '$100K'], [5e5, '$500K'], [1e6, '$1M'], [1e7, '$10M']];
  const VIEWS = [['table', 'Screener'], ['map', 'Market map'], ['dist', 'Distribution']];
  const st = ctx.state || {};
  let pinned = new Set(Array.isArray(st.pinned) ? st.pinned : []);
  let sortKey = st.sortKey || 'volUsd', sortDir = st.sortDir === 1 ? 1 : -1;
  let quote = QUOTES.includes(st.quote) ? st.quote : 'USDT';
  let minVol = Number(st.minVol) >= 0 ? Number(st.minVol) : 1e5;
  let search = st.search || '';
  let view = VIEWS.some(v => v[0] === st.view) ? st.view : 'table';
  let sel = st.sel || null;
  let range = Array.isArray(st.range) && st.range.length === 2 ? st.range : null; // 24h % bin filter
  let page = 0, tickers = [], fetchedAt = 0, err = '', rows = [];
  const sparks = {}, sparkBusy = new Set();
  let detail = { sym: null, state: 'idle', candles: [] };

  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const save = () => { try { ctx.setState({ pinned: [...pinned], sortKey, sortDir, quote, minVol, search, view, sel, range }); } catch (_) {} };
  const fmt = n => n == null ? '—' : n >= 1e9 ? (n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : n.toFixed(0);
  const fpx = n => !n ? '—' : n >= 1000 ? n.toFixed(2) : n >= 1 ? n.toFixed(4) : n.toPrecision(4);
  const fpc = n => (n >= 0 ? '+' : '') + n.toFixed(2) + '%';
  const col = v => v >= 0 ? C.up : C.down;
  const median = a => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const btn = on => `padding:3px 10px;border-radius:12px;border:1px solid ${C.grid};cursor:pointer;font-size:12px;background:${on ? C.accent : 'transparent'};color:${on ? '#fff' : C.text}`;
  const inp = `background:transparent;color:${C.text};border:1px solid ${C.grid};border-radius:6px;padding:3px 6px;font:inherit;font-size:12px`;

  ctx.mount.style.cssText = `height:100%;display:flex;flex-direction:column;overflow:hidden;box-sizing:border-box;background:${C.background};color:${C.text};font:13px system-ui,sans-serif`;
  ctx.mount.innerHTML = `
    <div id="mood" style="padding:8px 12px;border-bottom:1px solid ${C.grid};flex-shrink:0"></div>
    <div id="bar" style="padding:6px 12px;display:flex;gap:6px;align-items:center;flex-wrap:wrap;border-bottom:1px solid ${C.grid};flex-shrink:0">
      <input id="q" placeholder="Search…" style="${inp};width:100px">
      <span id="quotes" style="display:flex;gap:4px"></span>
      <select id="vol" style="${inp}"></select>
      <span id="views" style="display:flex;gap:4px;margin-left:auto"></span>
      <span id="stale" style="font-size:11px;opacity:.8"></span>
    </div>
    <div id="msg" style="flex-shrink:0"></div>
    <div style="flex:1;min-height:0;display:flex;overflow:hidden">
      <div id="main" style="flex:1;min-width:0;overflow:auto"></div>
      <div id="det" style="width:300px;flex-shrink:0;border-left:1px solid ${C.grid};overflow:auto;display:none;padding:8px 10px"></div>
    </div>`;
  const $ = id => ctx.mount.querySelector('#' + id);
  $('q').value = search;
  $('vol').innerHTML = VOLS.map(([v, l]) => `<option value="${v}"${v === minVol ? ' selected' : ''}>Vol ≥ ${l}</option>`).join('');

  // ---- data ----
  function parse(t) {
    const [base, q] = (t.symbol || '').split('-');
    const last = +t.last || 0, hi = +t.high || 0, lo = +t.low || 0, bid = +t.buy || 0, ask = +t.sell || 0;
    return { symbol: t.symbol, base, quote: q || '', last, changePct: (+t.changeRate || 0) * 100, volQuote: +t.volValue || 0, hi, lo, avg: +t.averagePrice || 0, open: +t.open || 0,
      spreadBp: last && bid && ask ? (ask - bid) / last * 1e4 : null, rangePos: hi > lo ? (last - lo) / (hi - lo) : null, rangePct: lo ? (hi / lo - 1) * 100 : 0, fee: +t.takerFeeRate || 0 };
  }
  async function fetchTickers() {
    try {
      const r = await ctx.data.http({ url: 'https://api.kucoin.com/api/v1/market/allTickers', cacheSeconds: 20, timeoutMs: 12000 });
      if (r.status !== 200 || !r.data || !r.data.data || !Array.isArray(r.data.data.ticker)) throw new Error(r.status === 0 ? 'KuCoin timed out' : 'KuCoin answered ' + r.status);
      const px = {}; r.data.data.ticker.forEach(t => { if (/-USDT$/.test(t.symbol)) px[t.symbol.split('-')[0]] = +t.last || 0; });
      tickers = r.data.data.ticker.map(parse).map(t => ({ ...t, volUsd: t.quote === 'USDT' || t.quote === 'USDC' ? t.volQuote : t.volQuote * (px[t.quote] || 0) }));
      fetchedAt = Date.now(); err = '';
      if (sel) { const s = tickers.find(x => x.symbol === sel); if (s) ctx.emit('selection', { symbol: s.symbol, price: s.last, changePct: s.changePct }); }
    } catch (e) { err = e.message; }
    draw();
  }

  async function loadCandles(sym) {
    detail = { sym, state: 'loading', candles: [] }; drawDetail();
    try {
      const now = Math.floor(Date.now() / 1000);
      const r = await ctx.data.http({ url: `https://api.kucoin.com/api/v1/market/candles?type=1hour&symbol=${sym}&startAt=${now - 86400 * 3}&endAt=${now}`, cacheSeconds: 120 });
      if (detail.sym !== sym) return;
      const d = r.status === 200 && r.data && r.data.data;
      if (!Array.isArray(d) || d.length < 2) throw new Error(r.status === 200 ? 'no candles for this market' : 'candles HTTP ' + r.status);
      detail.candles = d.map(c => ({ t: +c[0], o: +c[1], c: +c[2], h: +c[3], l: +c[4], v: +c[5] })).reverse();
      detail.state = 'ok'; sparks[sym] = detail.candles.slice(-24).map(c => c.c);
    } catch (e) { if (detail.sym === sym) detail = { sym, state: 'err', msg: e.message, candles: [] }; }
    drawDetail();
  }
  async function loadSpark(sym) {
    if (sparks[sym] || sparkBusy.has(sym) || sparkBusy.size > 6) return;
    sparkBusy.add(sym);
    try {
      const now = Math.floor(Date.now() / 1000);
      const r = await ctx.data.http({ url: `https://api.kucoin.com/api/v1/market/candles?type=1hour&symbol=${sym}&startAt=${now - 86400}&endAt=${now}`, cacheSeconds: 300 });
      const d = r.status === 200 && r.data && r.data.data;
      if (Array.isArray(d) && d.length > 1) { sparks[sym] = d.map(c => +c[2]).reverse(); const el = ctx.mount.querySelector(`[data-sp="${sym}"]`); if (el) el.innerHTML = spark(sym); }
    } catch (_) { /* a missing sparkline is fine */ } finally { sparkBusy.delete(sym); }
  }
  const spark = sym => {
    const a = sparks[sym]; if (!a) return '';
    const mn = Math.min(...a), mx = Math.max(...a), W = 70, H = 22;
    const pts = a.map((v, i) => `${(i / (a.length - 1) * W).toFixed(1)},${(H - 2 - (v - mn) / (mx - mn || 1) * (H - 4)).toFixed(1)}`).join(' ');
    return `<svg width="${W}" height="${H}"><polyline points="${pts}" fill="none" stroke="${col(a[a.length - 1] - a[0])}" stroke-width="1.4"/></svg>`;
  };

  // ---- filtering ----
  function filter() {
    const q = search.trim().toUpperCase();
    rows = tickers.filter(r => (quote === 'ALL' || r.quote === quote) && r.volUsd >= minVol && (!q || r.symbol.includes(q)) && (!range || (r.changePct >= range[0] && r.changePct < range[1])));
    rows.sort((a, b) => {
      const pa = pinned.has(a.symbol), pb = pinned.has(b.symbol); if (pa !== pb) return pa ? -1 : 1;
      return ((a[sortKey] ?? 0) - (b[sortKey] ?? 0)) * sortDir || a.symbol.localeCompare(b.symbol);
    });
  }

  // ---- views ----
  function moodHtml() {
    if (!tickers.length) return '<span style="opacity:.7">Loading KuCoin tickers…</span>';
    const pool = rows.length ? rows : []; const up = pool.filter(r => r.changePct >= 0).length, dn = pool.length - up;
    const med = median(pool.map(r => r.changePct)), vol = pool.reduce((a, r) => a + r.volUsd, 0);
    const best = pool.length ? pool.reduce((a, b) => b.changePct > a.changePct ? b : a) : null;
    const w = pool.length ? up / pool.length * 100 : 50;
    return `<div style="display:flex;gap:16px;align-items:center;flex-wrap:wrap"><b>${pool.length} markets</b>
      <span style="display:inline-block;width:140px;height:8px;border-radius:4px;overflow:hidden;background:${C.down}"><i style="display:block;height:100%;width:${w}%;background:${C.up}"></i></span>
      <span style="color:${C.up}">▲ ${up}</span><span style="color:${C.down}">▼ ${dn}</span>
      <span>median <b style="color:${col(med)}">${fpc(med)}</b></span><span>24h vol <b>$${fmt(vol)}</b></span>
      ${best ? `<span>top <b>${esc(best.base)}</b> <b style="color:${C.up}">${fpc(best.changePct)}</b></span>` : ''}</div>`;
  }

  function tableHtml() {
    const total = rows.length, pages = Math.max(1, Math.ceil(total / PAGE)); if (page >= pages) page = pages - 1;
    if (!total) return `<div style="padding:40px;text-align:center;opacity:.7">No markets match these filters${range ? ` (24h move ${range[0]}…${range[1]}%)` : ''}. <a id="clr" style="color:${C.accent};cursor:pointer">Clear the filters</a></div>`;
    const cols = [['pin', ''], ['symbol', 'Market'], ['last', 'Price'], ['changePct', '24h'], ['rangePos', '24h range'], ['volUsd', 'Volume'], ['spreadBp', 'Spread'], ['sp', 'Trend']];
    const th = cols.map(([k, l]) => `<th data-k="${k}" style="text-align:${k === 'symbol' ? 'left' : 'right'};padding:6px 8px;font-size:11px;opacity:.7;cursor:${['pin', 'sp'].includes(k) ? 'default' : 'pointer'};white-space:nowrap">${l}${k === sortKey ? (sortDir === 1 ? ' ↑' : ' ↓') : ''}</th>`).join('');
    const body = rows.slice(page * PAGE, (page + 1) * PAGE).map(r => {
      const rp = r.rangePos == null ? '' : `<svg width="70" height="12"><rect x="0" y="5" width="70" height="2" fill="${C.grid}"/><circle cx="${(3 + r.rangePos * 64).toFixed(1)}" cy="6" r="3.5" fill="${col(r.changePct)}"/></svg>`;
      return `<tr data-s="${r.symbol}" style="cursor:pointer;${r.symbol === sel ? `background:${C.accent}22` : ''}">
        <td data-pin="${r.symbol}" style="padding:4px 8px;text-align:center;opacity:${pinned.has(r.symbol) ? 1 : .25}">${pinned.has(r.symbol) ? '★' : '☆'}</td>
        <td style="padding:4px 8px;font-weight:600">${esc(r.base)}<span style="opacity:.5;font-weight:400">/${esc(r.quote)}</span></td>
        <td style="text-align:right;padding:4px 8px">${fpx(r.last)}</td>
        <td style="text-align:right;padding:4px 8px;font-weight:600;color:${col(r.changePct)}">${fpc(r.changePct)}</td>
        <td style="text-align:right;padding:4px 8px">${rp}</td>
        <td style="text-align:right;padding:4px 8px;opacity:.85">$${fmt(r.volUsd)}</td>
        <td style="text-align:right;padding:4px 8px;opacity:.7">${r.spreadBp == null ? '—' : r.spreadBp.toFixed(1) + 'bp'}</td>
        <td data-sp="${r.symbol}" style="text-align:right;padding:2px 8px">${spark(r.symbol)}</td></tr>`;
    }).join('');
    const nav = pages > 1 ? `<div style="padding:6px 10px;display:flex;gap:8px;align-items:center;font-size:12px"><button data-pg="-1" style="${btn(false)}" ${page === 0 ? 'disabled' : ''}>‹</button>${page + 1} / ${pages}<button data-pg="1" style="${btn(false)}" ${page >= pages - 1 ? 'disabled' : ''}>›</button><span style="opacity:.6">${total} markets</span></div>` : '';
    return `<table style="width:100%;border-collapse:collapse"><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table>${nav}`;
  }

  function mapHtml() {   // treemap: area = USD volume, colour = 24h move
    const items = rows.filter(r => r.volUsd > 0).sort((a, b) => b.volUsd - a.volUsd).slice(0, 48);
    if (!items.length) return `<div style="padding:40px;text-align:center;opacity:.7">Nothing to draw: no market has USD-convertible volume under these filters.</div>`;
    const W = 700, H = 420, out = [];
    (function lay(a, x, y, w, h) {   // balanced binary split
      if (a.length === 1) return out.push({ r: a[0], x, y, w, h });
      const tot = a.reduce((s, r) => s + r.volUsd, 0); let acc = 0, i = 0;
      while (i < a.length - 1 && acc + a[i].volUsd <= tot / 2) acc += a[i++].volUsd; if (i === 0) { acc = a[0].volUsd; i = 1; }
      const f = acc / tot;
      if (w >= h) { lay(a.slice(0, i), x, y, w * f, h); lay(a.slice(i), x + w * f, y, w * (1 - f), h); }
      else { lay(a.slice(0, i), x, y, w, h * f); lay(a.slice(i), x, y + h * f, w, h * (1 - f)); }
    })(items, 0, 0, W, H);
    const cells = out.map(({ r, x, y, w, h }) => {
      const k = Math.min(1, Math.abs(r.changePct) / 10), big = w > 56 && h > 34;
      return `<g data-s="${r.symbol}" style="cursor:pointer"><rect x="${x + .5}" y="${y + .5}" width="${w - 1}" height="${h - 1}" fill="${col(r.changePct)}" fill-opacity="${(.25 + k * .65).toFixed(2)}" stroke="${r.symbol === sel ? C.accent : C.background}" stroke-width="${r.symbol === sel ? 2.5 : 1}"/>${big ? `<text x="${x + 6}" y="${y + 16}" font-size="12" font-weight="700" fill="${C.text}">${esc(r.base)}</text><text x="${x + 6}" y="${y + 30}" font-size="10" fill="${C.text}">${fpc(r.changePct)}</text>` : ''}<title>${esc(r.symbol)} ${fpc(r.changePct)} · $${fmt(r.volUsd)}</title></g>`;
    }).join('');
    return `<div style="padding:8px"><svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block">${cells}</svg><div style="font-size:11px;opacity:.6;margin-top:4px">Top ${items.length} markets by USD volume. Area = volume, colour = 24h move (saturates at ±10%). Click a tile for detail.</div></div>`;
  }

  function distHtml() {   // histogram of 24h moves; click a bar to filter
    const pool = tickers.filter(r => (quote === 'ALL' || r.quote === quote) && r.volUsd >= minVol);
    if (!pool.length) return `<div style="padding:40px;text-align:center;opacity:.7">No markets under the quote / volume filters.</div>`;
    const edges = []; for (let e = -20; e <= 20; e += 2) edges.push(e);
    const bins = edges.slice(0, -1).map((lo, i) => ({ lo: i === 0 ? -1e9 : lo, hi: i === edges.length - 2 ? 1e9 : edges[i + 1], dl: lo, dh: edges[i + 1], n: 0 }));
    pool.forEach(r => { const b = bins.find(b => r.changePct >= b.lo && r.changePct < b.hi); if (b) b.n++; });
    const mx = Math.max(...bins.map(b => b.n), 1), W = 700, H = 240, bw = (W - 20) / bins.length;
    const bars = bins.map((b, i) => {
      const h = b.n / mx * (H - 50), on = range && range[0] === b.lo && range[1] === b.hi;
      return `<g data-bin="${b.lo},${b.hi}" style="cursor:pointer"><rect x="${10 + i * bw + 1}" y="${H - 24 - h}" width="${bw - 2}" height="${h}" fill="${col(b.dl + 1)}" fill-opacity="${on ? 1 : .55}" stroke="${on ? C.accent : 'none'}" stroke-width="2"/><text x="${10 + i * bw + bw / 2}" y="${H - 28 - h}" font-size="9" text-anchor="middle" fill="${C.text}">${b.n || ''}</text><text x="${10 + i * bw + bw / 2}" y="${H - 10}" font-size="9" text-anchor="middle" fill="${C.text}" opacity=".6">${i === 0 ? '≤-18' : i === bins.length - 1 ? '≥18' : b.dl}</text></g>`;
    }).join('');
    const med = median(pool.map(r => r.changePct)), mxp = 10 + ((Math.max(-20, Math.min(20, med)) + 20) / 40) * (W - 20);
    return `<div style="padding:8px"><svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block">${bars}<line x1="${mxp}" x2="${mxp}" y1="10" y2="${H - 24}" stroke="${C.text}" stroke-dasharray="3 3" opacity=".6"/><text x="${mxp + 4}" y="20" font-size="10" fill="${C.text}">median ${fpc(med)}</text></svg>
      <div style="font-size:11px;opacity:.6">24h moves of ${pool.length} markets in 2% buckets. Click a bar to filter the screener to it${range ? ` — <a id="clr" style="color:${C.accent};cursor:pointer">clear (${range[0] < -100 ? '≤' : range[0]}…${range[1] > 100 ? '∞' : range[1]}%)</a>` : ''}.</div></div>`;
  }

  function detailHtml() {
    const r = tickers.find(t => t.symbol === sel);
    if (!r) return `<div style="opacity:.7">${esc(sel || '')} is no longer listed.</div>`;
    const d = detail.sym === sel ? detail : { state: 'loading', candles: [] };
    let chart = `<div style="padding:30px 0;text-align:center;opacity:.7">Loading candles…</div>`;
    if (d.state === 'err') chart = `<div style="padding:20px 0;text-align:center;color:${C.down}">Candles unavailable: ${esc(d.msg)}</div>`;
    if (d.state === 'ok') {
      const cs = d.candles, W = 280, H = 150, vh = 28, ph = H - vh - 4, mn = Math.min(...cs.map(c => c.l)), mx = Math.max(...cs.map(c => c.h)), vm = Math.max(...cs.map(c => c.v), 1), cw = W / cs.length;
      const y = p => 4 + (1 - (p - mn) / (mx - mn || 1)) * (ph - 8);
      chart = `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block">${cs.map((c, i) => { const x = i * cw + cw / 2, k = col(c.c - c.o); return `<line x1="${x}" x2="${x}" y1="${y(c.h)}" y2="${y(c.l)}" stroke="${k}"/><rect x="${x - cw * .35}" y="${Math.min(y(c.o), y(c.c))}" width="${cw * .7}" height="${Math.max(1, Math.abs(y(c.o) - y(c.c)))}" fill="${k}"/><rect x="${x - cw * .35}" y="${H - c.v / vm * vh}" width="${cw * .7}" height="${c.v / vm * vh}" fill="${k}" opacity=".35"/>`; }).join('')}<text x="2" y="12" font-size="9" fill="${C.text}" opacity=".7">${fpx(mx)}</text><text x="2" y="${ph}" font-size="9" fill="${C.text}" opacity=".7">${fpx(mn)}</text></svg><div style="font-size:10px;opacity:.6">1h candles, last ${cs.length} hours</div>`;
    }
    const kv = (a, b) => `<div style="display:flex;justify-content:space-between;padding:2px 0;border-bottom:1px solid ${C.grid}55"><span style="opacity:.6">${a}</span><span>${b}</span></div>`;
    return `<div style="display:flex;justify-content:space-between;align-items:center"><b style="font-size:15px">${esc(r.base)}/${esc(r.quote)}</b><span><span data-pin="${r.symbol}" style="cursor:pointer;font-size:16px">${pinned.has(r.symbol) ? '★' : '☆'}</span> <span id="close" style="cursor:pointer;opacity:.6">✕</span></span></div>
      <div style="font-size:20px;font-weight:700;margin:2px 0">${fpx(r.last)} <span style="font-size:13px;color:${col(r.changePct)}">${fpc(r.changePct)}</span></div>${chart}
      <div style="margin-top:6px;font-size:12px">${kv('24h high / low', fpx(r.hi) + ' / ' + fpx(r.lo))}${kv('24h swing', r.rangePct.toFixed(1) + '%')}${kv('Avg price (24h)', fpx(r.avg))}${kv('Quote volume', fmt(r.volQuote) + ' ' + esc(r.quote))}${kv('Spread', r.spreadBp == null ? '—' : r.spreadBp.toFixed(1) + ' bp')}${kv('Taker fee', (r.fee * 100).toFixed(2) + '%')}</div>`;
  }
  function drawDetail() { const d = $('det'); d.style.display = sel ? '' : 'none'; if (sel) d.innerHTML = detailHtml(); }

  function draw() {
    filter();
    $('mood').innerHTML = moodHtml();
    $('quotes').innerHTML = QUOTES.map(q => `<button data-q="${q}" style="${btn(q === quote)}">${q}</button>`).join('');
    $('views').innerHTML = VIEWS.map(([k, l]) => `<button data-v="${k}" style="${btn(k === view)}">${l}</button>`).join('');
    $('msg').innerHTML = err ? `<div style="padding:6px 12px;color:${C.down};border-bottom:1px solid ${C.grid}">${esc(err)}${tickers.length ? ' — showing the last good snapshot.' : ''}</div>` : '';
    if (!tickers.length) $('main').innerHTML = `<div style="padding:40px;text-align:center;opacity:.7">${err ? 'KuCoin is unreachable right now. Retrying every 30s.' : 'Loading tickers…'}</div>`;
    else { const sc = $('main').scrollTop; $('main').innerHTML = view === 'table' ? tableHtml() : view === 'map' ? mapHtml() : distHtml(); $('main').scrollTop = sc; }
    drawDetail(); stale();
    if (view === 'table') rows.slice(page * PAGE, page * PAGE + 14).forEach(r => loadSpark(r.symbol));
  }
  function stale() {
    const a = fetchedAt ? Math.round((Date.now() - fetchedAt) / 1000) : null;
    $('stale').innerHTML = a == null ? '' : `<span style="color:${a > 75 ? C.down : C.up}">●</span> ${a}s ago`;
  }

  // ---- interaction ----
  function select(sym) { sel = sym; save(); const r = tickers.find(t => t.symbol === sym); if (r) { ctx.emit('symbol', sym); ctx.emit('selection', { symbol: sym, price: r.last, changePct: r.changePct }); } draw(); loadCandles(sym); }
  ctx.mount.addEventListener('click', e => {
    const T = e.target.closest ? e.target : e.target.parentElement, c = s => T.closest(s);
    let el;
    if ((el = c('[data-pin]'))) { const s = el.dataset.pin; pinned.has(s) ? pinned.delete(s) : pinned.add(s); save(); return draw(); }
    if ((el = c('th[data-k]'))) { const k = el.dataset.k; if (k === 'pin' || k === 'sp') return; if (sortKey === k) sortDir *= -1; else { sortKey = k; sortDir = -1; } page = 0; save(); return draw(); }
    if ((el = c('[data-q]'))) { quote = el.dataset.q; page = 0; save(); return draw(); }
    if ((el = c('[data-v]'))) { view = el.dataset.v; save(); return draw(); }
    if ((el = c('[data-pg]'))) { page += +el.dataset.pg; return draw(); }
    if ((el = c('[data-bin]'))) { const [a, b] = el.dataset.bin.split(',').map(Number); range = range && range[0] === a && range[1] === b ? null : [a, b]; page = 0; save(); return draw(); }
    if (c('#clr')) { range = null; search = ''; minVol = 0; quote = 'ALL'; $('q').value = ''; $('vol').value = '0'; save(); return draw(); }
    if (c('#close')) { sel = null; save(); return drawDetail(); }
    if ((el = c('[data-s]'))) select(el.dataset.s);
  });
  $('q').addEventListener('input', e => { search = e.target.value; page = 0; save(); draw(); });
  $('vol').addEventListener('change', e => { minVol = +e.target.value; page = 0; save(); draw(); });

  const offResume = ctx.onResume && ctx.onResume(() => fetchTickers());
  const offTheme = ctx.onThemeChange && ctx.onThemeChange(() => draw());
  const timer = setInterval(() => { if (!document.hidden) fetchTickers(); }, REFRESH_MS);
  const tick = setInterval(stale, 1000);
  ctx.onCleanup(() => { clearInterval(timer); clearInterval(tick); try { offResume && offResume(); offTheme && offTheme(); } catch (_) {} });
  draw();
  await fetchTickers();
  if (sel && tickers.some(t => t.symbol === sel)) loadCandles(sel);
}
