export async function render(ctx) {
  let C = ctx.theme.colors, dark = ctx.theme.dark;
  const st = ctx.state || {};
  const save = p => { try { ctx.setState(p); } catch (e) {} };
  const VENUES = [
    { id: 'binance', label: 'Binance', color: '#f0b90b', sym: (b, q) => `${b}${q}` },
    { id: 'bybit',   label: 'Bybit',   color: '#f97316', sym: (b, q) => `${b}${q}` },
    { id: 'okx',     label: 'OKX',     color: '#8b5cf6', sym: (b, q) => `${b}-${q}` },
    { id: 'kucoin',  label: 'KuCoin',  color: '#10b981', sym: (b, q) => `${b}-${q}` },
    { id: 'kraken',  label: 'Kraken',  color: '#06b6d4', sym: (b, q) => `${b}${q}` },
  ];
  const RANGES = { '1h': 60, '6h': 360, '24h': 1440 };
  const PRESETS = [['BTC', 'USDT'], ['ETH', 'USDT'], ['SOL', 'USDT'], ['XRP', 'USDT'], ['DOGE', 'USDT']];
  const VIEWS = [['lines', 'Premium'], ['matrix', 'Matrix'], ['route', 'Route'], ['table', 'Venues']];

  let base = st.base || 'BTC', quote = st.quote || 'USDT';
  let paused = !!st.paused, interval = [10, 15, 30, 60, 120].includes(st.interval) ? st.interval : 30;
  let range = RANGES[st.range] ? st.range : '6h';
  let view = VIEWS.some(v => v[0] === st.view) ? st.view : 'lines';
  let hidden = Array.isArray(st.hidden) ? st.hidden : [];
  let fee = Number.isFinite(st.fee) ? st.fee : 5;
  let net = st.net !== false;
  let route = Array.isArray(st.route) && st.route.length === 2 ? st.route : null;
  let pins = Array.isArray(st.pins) ? st.pins.slice(0, 12) : [];

  const series = {}; const vs = {};
  VENUES.forEach(v => { series[v.id] = new Map(); vs[v.id] = { price: null, ts: 0, err: '', n: 0 }; });
  let lastOk = 0, countdown = interval, busy = false, hoverT = null, G = null, dead = false, gen = 0;

  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const bps = v => (v >= 0 ? '+' : '') + v.toFixed(1);
  const fmtP = p => p == null ? '-' : p >= 1000 ? p.toLocaleString('en-US', { maximumFractionDigits: 2 }) : p >= 1 ? p.toFixed(4) : p.toFixed(6);
  const hhmm = t => new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const ago = s => { s = Math.max(0, Math.round(s)); return s < 90 ? s + 's' : s < 5400 ? Math.round(s / 60) + 'm' : Math.round(s / 3600) + 'h'; };
  const median = a => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const UP = () => C.up || '#22c55e', DN = () => C.down || '#ef4444';
  const mix = (v, lim) => { const a = Math.min(1, Math.abs(v) / lim); return (v >= 0 ? UP() : DN()) + Math.round(a * 200 + 20).toString(16).padStart(2, '0'); };

  const css = () => `
    .cs{font-family:system-ui,sans-serif;background:${C.background};color:${C.text};display:flex;flex-direction:column;height:100%;overflow:hidden;box-sizing:border-box;padding:8px 10px;gap:6px;font-size:12px}
    .cs *{box-sizing:border-box}
    .cs button,.cs select,.cs input{font:inherit;color:${C.text};background:${C.background};border:1px solid ${C.grid};border-radius:5px;padding:3px 8px}
    .cs button{cursor:pointer}.cs button.on{background:${C.accent};color:#fff;border-color:${C.accent}}
    .cs input{width:56px;text-align:center;text-transform:uppercase}.cs input.n{width:48px;text-transform:none}
    .cs-row{display:flex;gap:6px;align-items:center;flex-wrap:wrap;flex-shrink:0}
    .cs-card{border:1px solid ${C.grid};border-radius:7px;padding:4px 8px;min-width:90px}
    .cs-card small{opacity:.55;display:block;font-size:10px}.cs-card b{font-size:13px}
    .cs-chip{display:inline-flex;gap:4px;align-items:center;border:1px solid ${C.grid};border-radius:10px;padding:1px 7px;font-size:10px}
    .cs table{width:100%;border-collapse:collapse}.cs th,.cs td{padding:4px 6px;text-align:right;white-space:nowrap}
    .cs th{font-size:10px;opacity:.65;border-bottom:1px solid ${C.grid}}.cs th:first-child,.cs td:first-child{text-align:left}
    .cs-msg{display:flex;align-items:center;justify-content:center;height:100%;text-align:center;padding:14px;opacity:.75;line-height:1.5}
  `;
  ctx.mount.innerHTML = `<style id="css"></style><div class="cs">
    <div class="cs-row" id="top"></div>
    <div class="cs-row" id="ctl"></div>
    <div class="cs-row" id="cards"></div>
    <div class="cs-row" id="best" style="padding:5px 8px;border-radius:6px"></div>
    <div class="cs-row" id="vtabs" style="gap:4px"></div>
    <div id="ro" style="min-height:15px;font-size:11px;flex-shrink:0"></div>
    <div id="view" style="flex:1;min-height:150px;overflow:auto;position:relative"></div>
  </div>`;
  const $ = id => ctx.mount.querySelector('#' + id);

  // analytics
  function liveVenues() {
    const now = Date.now() / 1000;
    return VENUES.filter(v => vs[v.id].price != null && now - vs[v.id].ts < 900);
  }
  function current() {
    const lv = liveVenues(); if (lv.length < 2) return null;
    const p = lv.map(v => vs[v.id].price), med = median(p);
    const lo = lv.reduce((a, v) => vs[v.id].price < vs[a.id].price ? v : a), hi = lv.reduce((a, v) => vs[v.id].price > vs[a.id].price ? v : a);
    const gross = (vs[hi.id].price - vs[lo.id].price) / med * 1e4;
    return { lv, med, lo, hi, gross, net: gross - 2 * fee, spread: vs[hi.id].price - vs[lo.id].price };
  }
  function build() {
    const cutoff = Date.now() / 1000 - RANGES[range] * 60;
    const keys = new Set(); VENUES.forEach(v => series[v.id].forEach((_, t) => { if (t >= cutoff) keys.add(t); }));
    const ts = [...keys].sort((a, b) => a - b), last = {}, rows = [];
    for (const t of ts) {
      const pr = {};
      VENUES.forEach(v => { const x = series[v.id].get(t); if (x != null) last[v.id] = { p: x, t }; if (last[v.id] && t - last[v.id].t <= 180) pr[v.id] = last[v.id].p; });
      const ids = Object.keys(pr); if (ids.length < 2) continue;
      const vals = ids.map(i => pr[i]), med = median(vals);
      const prem = {}; ids.forEach(i => { prem[i] = (pr[i] / med - 1) * 1e4; });
      rows.push({ t, pr, prem, med, spread: (Math.max(...vals) - Math.min(...vals)) / med * 1e4 });
    }
    return rows;
  }
  function bucket(rows, n = 220) {
    if (rows.length <= n) return rows;
    const step = Math.ceil(rows.length / n), out = [];
    for (let i = 0; i < rows.length; i += step) out.push(rows[Math.min(rows.length - 1, i + step - 1)]);
    return out;
  }

  // header / controls
  function paintTop() {
    $('css').textContent = css();
    const isPinned = pins.some(p => p[0] === base && p[1] === quote);
    $('top').innerHTML = `<b style="font-size:14px">Cross-exchange spread</b><span style="flex:1"></span>
      <input id="b" value="${esc(base)}" maxlength="10"><span>/</span><input id="q" value="${esc(quote)}" maxlength="8"><button id="go" class="on">Go</button>
      <button id="pin" title="Pin this pair">${isPinned ? 'Pinned' : 'Pin'}</button>`;
    const all = [...PRESETS, ...pins.filter(p => !PRESETS.some(x => x[0] === p[0] && x[1] === p[1]))];
    $('ctl').innerHTML = all.map(([b, q]) => `<button data-p="${esc(b)}/${esc(q)}" class="${b === base && q === quote ? 'on' : ''}" style="padding:2px 7px">${esc(b)}${q === 'USDT' ? '' : '/' + esc(q)}</button>`).join('') +
      `<span style="flex:1"></span><span id="fresh" class="cs-chip"></span>
       <button id="pause">${paused ? 'Resume' : 'Pause'}</button>
       <select id="iv">${[10, 15, 30, 60, 120].map(v => `<option value="${v}" ${v === interval ? 'selected' : ''}>${v < 60 ? v + 's' : v / 60 + 'm'}</option>`).join('')}</select>`;
    $('vtabs').innerHTML = VIEWS.map(([k, l]) => `<button data-v="${k}" class="${k === view ? 'on' : ''}">${l}</button>`).join('') +
      `<span style="flex:1"></span>` + Object.keys(RANGES).map(r => `<button data-r="${r}" class="${r === range ? 'on' : ''}">${r}</button>`).join('') +
      `<span style="opacity:.6">fee/leg</span><input class="n" id="fee" type="number" min="0" max="100" step="0.5" value="${fee}"><span style="opacity:.6">bps</span>`;
    paintFresh();
  }
  function go(b, q, silent) {
    b = String(b).trim().toUpperCase(); q = String(q).trim().toUpperCase(); if (!b || !q) return;
    base = b; quote = q; save({ base, quote }); if (!silent) ctx.emit('symbol', b + '/' + q);
    VENUES.forEach(v => { series[v.id].clear(); vs[v.id] = { price: null, ts: 0, err: '', n: 0 }; });
    hoverT = null; paintTop(); paintAll(); boot();
  }
  ctx.mount.addEventListener('click', e => {
    const t = e.target, d = t.dataset || {};
    if (t.id === 'go') return go($('b').value, $('q').value);
    if (t.id === 'pin') { const has = pins.some(p => p[0] === base && p[1] === quote); pins = has ? pins.filter(p => !(p[0] === base && p[1] === quote)) : [[base, quote], ...pins].slice(0, 12); save({ pins }); return paintTop(); }
    if (t.id === 'pause') { paused = !paused; save({ paused }); return paintTop(); }
    if (d.p) { const [b, q] = d.p.split('/'); return go(b, q); }
    if (d.v) { view = d.v; save({ view }); paintTop(); return paintAll(); }
    if (d.r) { range = d.r; save({ range }); paintTop(); return paintAll(); }
    if (d.buy) { route = [d.buy, d.sell]; view = 'route'; save({ route, view }); paintTop(); paintAll(); }
    if (d.retry) return fetchVenue(VENUES.find(v => v.id === d.retry), 3).then(() => { paintAll(); paintFresh(); });
    const card = t.closest && t.closest('[data-vid]');
    if (card) { const id = card.dataset.vid; hidden = hidden.includes(id) ? hidden.filter(h => h !== id) : [...hidden, id]; save({ hidden }); return paintAll(); }
    if (t.id === 'net') { net = !net; save({ net }); paintAll(); }
  });
  ctx.mount.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.target.id === 'b' || e.target.id === 'q')) go($('b').value, $('q').value); });
  ctx.mount.addEventListener('change', e => {
    if (e.target.id === 'iv') { interval = +e.target.value; save({ interval }); countdown = interval; }
    if (e.target.id === 'fee') { fee = Math.max(0, +e.target.value || 0); save({ fee }); paintAll(); }
  });
  const offSym = ctx.on('symbol', s => {
    const p = String(s || '').toUpperCase().split(/[\/\-_]/); if (p.length < 2 || !p[0] || !p[1]) return;
    if (p[0] !== base || p[1] !== quote) go(p[0], p[1], true);
  });
  ctx.onCleanup(offSym);

  function paintFresh() {
    const f = $('fresh'); if (!f) return;
    if (!lastOk) { f.textContent = busy ? 'loading...' : 'no data yet'; return; }
    const age = Date.now() / 1000 - lastOk / 1000, lim = Math.max(interval, 20) * 2.5;
    const c = age < lim ? UP() : age < lim * 3 ? '#f59e0b' : DN();
    f.innerHTML = `<i style="width:6px;height:6px;border-radius:50%;background:${c};display:inline-block"></i>${age > lim * 3 ? 'stale ' : 'updated '}${ago(age)} ago · ${paused ? 'paused' : 'next ' + Math.max(0, countdown) + 's'}`;
  }

  // cards + best route
  function paintCards() {
    const cur = current(), now = Date.now() / 1000;
    $('cards').innerHTML = VENUES.map(v => {
      const s = vs[v.id], age = now - s.ts;
      const stale = s.price != null && age > 240, off = hidden.includes(v.id);
      const prem = cur && s.price != null && cur.lv.includes(v) ? (s.price / cur.med - 1) * 1e4 : null;
      return `<div class="cs-card" data-vid="${v.id}" style="cursor:pointer;border-color:${s.err ? DN() : off ? C.grid : v.color};opacity:${off ? .45 : 1}" title="Click to ${off ? 'show' : 'hide'} in the chart">
        <small style="color:${v.color}">${v.label}${stale ? ' · stale ' + ago(age) : ''}</small>
        <b data-vid="${v.id}">${s.price != null ? fmtP(s.price) : '-'}</b>
        <small data-vid="${v.id}" style="color:${prem == null ? C.text : prem >= 0 ? UP() : DN()}">${s.err ? esc(s.err.slice(0, 26)) : prem != null ? bps(prem) + ' bps' : 'excluded'}</small>
        ${s.err ? `<button data-retry="${v.id}" style="padding:0 6px;font-size:10px">retry</button>` : ''}</div>`;
    }).join('');
    const b = $('best');
    if (!cur) { b.style.background = 'transparent'; b.innerHTML = `<span style="opacity:.7">Need at least two venues quoting ${esc(base)}/${esc(quote)} to compute a spread.</span>`; return; }
    const prof = cur.net > 0;
    b.style.background = (prof ? UP() : C.grid) + '22';
    const rows = build(), pct = rows.length > 5 ? Math.round(rows.filter(r => r.spread <= cur.gross).length / rows.length * 100) : null;
    b.innerHTML = `<span>Buy <b style="color:${cur.lo.color}">${cur.lo.label}</b> @ ${fmtP(vs[cur.lo.id].price)}</span><span>sell <b style="color:${cur.hi.color}">${cur.hi.label}</b> @ ${fmtP(vs[cur.hi.id].price)}</span>
      <span>gross <b>${bps(cur.gross)}</b> bps</span><span>net of ${fee * 2} bps fees <b style="color:${prof ? UP() : DN()}">${bps(cur.net)}</b> bps</span>
      ${pct != null ? `<span style="opacity:.7">wider than ${pct}% of the last ${range}</span>` : ''}
      <span style="margin-left:auto;font-weight:700;color:${prof ? UP() : C.text}">${prof ? 'edge after fees' : 'no edge after fees'}</span>`;
  }

  // views
  const lineChart = (rows, keysFn, opts) => {
    const box = $('view'), W = Math.max(320, box.clientWidth || 640), H = Math.max(200, box.clientHeight || 260);
    const pl = 46, pr = 10, pt = 8, pb = 20, cw = W - pl - pr, ch = H - pt - pb;
    const t0 = rows[0].t, t1 = rows[rows.length - 1].t;
    let lo = Infinity, hi = -Infinity; rows.forEach(r => keysFn(r).forEach(([, v]) => { if (v < lo) lo = v; if (v > hi) hi = v; }));
    (opts.guides || []).forEach(g => { if (g < lo) lo = g; if (g > hi) hi = g; });
    if (opts.zero) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
    const pd = (hi - lo) * 0.08 || 1; lo -= pd; hi += pd;
    const X = t => pl + (t1 === t0 ? .5 : (t - t0) / (t1 - t0)) * cw, Y = v => pt + ch - (v - lo) / (hi - lo) * ch;
    G = { pl, cw, t0, t1, W, H, rows };
    let s = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" style="display:block">`;
    for (let i = 0; i <= 4; i++) { const v = lo + (hi - lo) * i / 4, y = Y(v); s += `<line x1="${pl}" x2="${W - pr}" y1="${y}" y2="${y}" stroke="${C.grid}" stroke-opacity=".4"/><text x="${pl - 4}" y="${y + 3}" text-anchor="end" font-size="10" fill="${C.text}" opacity=".55">${v.toFixed(1)}</text>`; }
    if (opts.zero) s += `<line x1="${pl}" x2="${W - pr}" y1="${Y(0)}" y2="${Y(0)}" stroke="${C.text}" stroke-opacity=".5"/>`;
    for (let i = 0; i <= 4; i++) s += `<text x="${pl + cw * i / 4}" y="${H - 5}" text-anchor="${i === 0 ? 'start' : i === 4 ? 'end' : 'middle'}" font-size="10" fill="${C.text}" opacity=".5">${hhmm(t0 + (t1 - t0) * i / 4)}</text>`;
    s += opts.under ? opts.under(X, Y, rows) : '';
    (opts.guides || []).forEach(g => { s += `<line x1="${pl}" x2="${W - pr}" y1="${Y(g)}" y2="${Y(g)}" stroke="${DN()}" stroke-dasharray="4 3" opacity=".8"/>`; });
    const names = {}; rows.forEach(r => keysFn(r).forEach(([k]) => { names[k] = 1; }));
    Object.keys(names).forEach(k => {
      let d = '', pen = false;
      rows.forEach(r => { const e = keysFn(r).find(x => x[0] === k); if (!e) { pen = false; return; } d += (pen ? 'L' : 'M') + X(r.t).toFixed(1) + ' ' + Y(e[1]).toFixed(1); pen = true; });
      s += `<path d="${d}" fill="none" stroke="${opts.color(k)}" stroke-width="${opts.w || 1.5}"/>`;
    });
    s += `<g id="xh"></g></svg>`;
    box.innerHTML = s;
  };
  function empty(msg) { G = null; $('view').innerHTML = `<div class="cs-msg">${msg}</div>`; $('ro').textContent = ''; }
  function noDataMsg() {
    const errs = VENUES.filter(v => vs[v.id].err).map(v => v.label + ': ' + vs[v.id].err);
    return busy ? 'Seeding from 1-minute candles...' : `No overlapping history for ${esc(base)}/${esc(quote)}.${errs.length ? '<br><small>' + esc(errs.join(' · ')) + '</small>' : ''}`;
  }
  function paintView() {
    const rows = bucket(build());
    if (view === 'table') return paintTable(rows);
    if (view === 'matrix') return paintMatrix();
    if (!rows.length) return empty(noDataMsg());
    if (view === 'route') return paintRoute(rows);
    const vis = VENUES.filter(v => !hidden.includes(v.id));
    lineChart(rows, r => vis.filter(v => r.prem[v.id] != null).map(v => [v.id, r.prem[v.id]]), {
      zero: true, color: k => VENUES.find(v => v.id === k).color,
      under: (X, Y, rs) => {
        let up = '', dn = '';
        rs.forEach((r, i) => { const vals = Object.values(r.prem); up += (i ? 'L' : 'M') + X(r.t).toFixed(1) + ' ' + Y(Math.max(...vals)).toFixed(1); });
        for (let i = rs.length - 1; i >= 0; i--) dn += 'L' + X(rs[i].t).toFixed(1) + ' ' + Y(Math.min(...Object.values(rs[i].prem))).toFixed(1);
        return `<path d="${up}${dn}Z" fill="${C.accent}" opacity=".12"/>`;
      },
    });
    paintRo();
  }
  function paintRo() {
    const ro = $('ro'); if (!G || !G.rows) { return; }
    const idx = hoverT == null ? G.rows.length - 1 : G.rows.reduce((b, r, i) => Math.abs(r.t - hoverT) < Math.abs(G.rows[b].t - hoverT) ? i : b, 0);
    const r = G.rows[idx]; if (!r) return;
    if (view === 'route') {
      ro.innerHTML = `<b>${hhmm(r.t)}</b> &nbsp; gross ${bps(r.g)} bps · net ${bps(r.g - 2 * fee)} bps`;
    } else ro.innerHTML = `<b>${hhmm(r.t)}</b> &nbsp; ` + VENUES.filter(v => r.prem[v.id] != null).map(v => `<span style="color:${v.color}">${v.label} <b>${bps(r.prem[v.id])}</b></span>`).join(' &nbsp; ') + ` &nbsp; <span style="opacity:.7">spread ${r.spread.toFixed(1)} bps</span>`;
    const xh = ctx.mount.querySelector('#xh');
    if (xh) { if (hoverT == null) xh.innerHTML = ''; else { const x = G.pl + (G.t1 === G.t0 ? .5 : (r.t - G.t0) / (G.t1 - G.t0)) * G.cw; xh.innerHTML = `<line x1="${x}" x2="${x}" y1="0" y2="${G.H}" stroke="${C.text}" stroke-opacity=".45" stroke-dasharray="3 3"/>`; } }
  }
  $('view').addEventListener('mousemove', e => { if (!G) return; const r = $('view').getBoundingClientRect(); hoverT = G.t0 + Math.max(0, Math.min(1, (e.clientX - r.left - G.pl) / G.cw)) * (G.t1 - G.t0); paintRo(); });
  $('view').addEventListener('mouseleave', () => { hoverT = null; paintRo(); });

  function paintMatrix() {
    G = null; $('ro').innerHTML = '';
    const lv = liveVenues(); if (lv.length < 2) return empty(noDataMsg());
    const all = lv.map(v => vs[v.id].price), med = median(all);
    const cell = (a, b) => { const g = (vs[b.id].price - vs[a.id].price) / med * 1e4; return net ? g - 2 * fee : g; };
    let lim = 1; lv.forEach(a => lv.forEach(b => { if (a !== b) lim = Math.max(lim, Math.abs(cell(a, b))); }));
    $('view').innerHTML = `<div style="padding:2px 0 6px;display:flex;gap:8px;align-items:center;font-size:11px"><span style="opacity:.7">Rows buy, columns sell. Click a cell to study the route.</span><button id="net" class="${net ? 'on' : ''}" style="padding:1px 8px">net of fees</button></div>
      <table><thead><tr><th>buy \\ sell</th>${lv.map(v => `<th style="color:${v.color}">${v.label}</th>`).join('')}</tr></thead><tbody>` +
      lv.map(a => `<tr><td style="color:${a.color};font-weight:700">${a.label}</td>${lv.map(b => a === b ? `<td style="opacity:.3">-</td>` : `<td data-buy="${a.id}" data-sell="${b.id}" style="cursor:pointer;text-align:center;font-weight:600;background:${mix(cell(a, b), lim)};outline:${route && route[0] === a.id && route[1] === b.id ? '2px solid ' + C.accent : 'none'}">${bps(cell(a, b))}</td>`).join('')}</tr>`).join('') + '</tbody></table>';
  }
  function paintRoute(rows) {
    if (!route || !VENUES.some(v => v.id === route[0]) || !VENUES.some(v => v.id === route[1])) {
      const c = current(); if (c) route = [c.lo.id, c.hi.id]; else return empty('Pick a route in the Matrix tab.');
    }
    const [a, b] = route, A = VENUES.find(v => v.id === a), B = VENUES.find(v => v.id === b);
    const rr = rows.filter(r => r.pr[a] != null && r.pr[b] != null).map(r => ({ ...r, g: (r.pr[b] - r.pr[a]) / r.med * 1e4 }));
    if (rr.length < 2) return empty(`No overlapping history for ${A.label} and ${B.label}.`);
    const thr = 2 * fee, pos = rr.filter(r => r.g > thr).length;
    lineChart(rr, r => [['g', r.g]], {
      zero: true, w: 1.8, guides: [thr], color: () => C.accent,
      under: (X, Y, rs) => rs.map(r => r.g > thr ? `<rect x="${X(r.t) - 1}" y="8" width="3" height="${Y(0) > 8 ? 12 : 0}" fill="${UP()}" opacity=".6"/>` : '').join(''),
    });
    G.rows = rr;
    const arr = rr.map(r => r.g), avg = arr.reduce((x, y) => x + y, 0) / arr.length;
    $('ro').innerHTML = `<span style="color:${A.color};font-weight:700">${A.label}</span> to <span style="color:${B.color};font-weight:700">${B.label}</span> &nbsp; avg ${bps(avg)} · max ${bps(Math.max(...arr))} · min ${bps(Math.min(...arr))} bps · profitable after fees ${(pos / rr.length * 100).toFixed(0)}% of the window (red line = ${thr} bps round trip)`;
    ctx.emit('route', { pair: base + '/' + quote, buy: a, sell: b, grossBps: arr[arr.length - 1] });
  }
  function paintTable(rows) {
    G = null; $('ro').innerHTML = '';
    const cur = current(), now = Date.now() / 1000;
    const spark = id => {
      const pts = rows.filter(r => r.prem[id] != null).slice(-60); if (pts.length < 2) return '';
      const v = pts.map(r => r.prem[id]), lo = Math.min(...v), hi = Math.max(...v), rg = hi - lo || 1;
      return `<svg width="70" height="18"><path d="${pts.map((r, i) => (i ? 'L' : 'M') + (i / (pts.length - 1) * 68 + 1).toFixed(1) + ' ' + (16 - (r.prem[id] - lo) / rg * 14).toFixed(1)).join('')}" fill="none" stroke="${VENUES.find(x => x.id === id).color}" stroke-width="1.3"/></svg>`;
    };
    const list = VENUES.map(v => ({ v, s: vs[v.id] })).sort((x, y) => (x.s.price == null) - (y.s.price == null) || x.s.price - y.s.price);
    $('view').innerHTML = `<table><thead><tr><th>Venue</th><th>Symbol</th><th>Price</th><th>vs median</th><th>Range ${range}</th><th>Trend</th><th>Age</th></tr></thead><tbody>` + list.map(({ v, s }) => {
      const pr = cur && s.price != null && cur.lv.includes(v) ? (s.price / cur.med - 1) * 1e4 : null;
      const vals = [...series[v.id].entries()].filter(([t]) => t >= now - RANGES[range] * 60).map(e => e[1]);
      return `<tr style="opacity:${s.price == null ? .55 : 1}"><td style="color:${v.color};font-weight:700">${v.label}</td><td style="font-family:monospace">${esc(v.sym(base, quote))}</td><td>${fmtP(s.price)}</td><td style="background:${pr == null ? 'transparent' : mix(pr, 10)}">${pr == null ? '-' : bps(pr)}</td><td>${vals.length ? fmtP(Math.min(...vals)) + ' - ' + fmtP(Math.max(...vals)) : '-'}</td><td>${spark(v.id)}</td><td>${s.err ? `<span style="color:${DN()}">${esc(s.err.slice(0, 30))}</span>` : s.ts ? ago(now - s.ts) : '-'}</td></tr>`;
    }).join('') + '</tbody></table>';
  }
  function paintAll() { paintCards(); paintView(); }

  // data
  async function fetchVenue(v, limit) {
    const sym = v.sym(base, quote), mine = gen;
    try {
      const cs = await ctx.data.history({ symbol: sym, interval: '1m', limit, provider: v.id });
      if (mine !== gen) return;
      if (!cs || !cs.length) throw new Error('No candles for ' + sym);
      cs.forEach(c => { const t = c.time > 1e12 ? c.time / 1000 : c.time; if (c.close > 0) series[v.id].set(Math.floor(t / 60) * 60, c.close); });
      const l = cs[cs.length - 1], lt = l.time > 1e12 ? l.time / 1000 : l.time;
      vs[v.id] = { price: l.close, ts: lt, err: '', n: cs.length };
      const cut = Date.now() / 1000 - 86400; series[v.id].forEach((_, t) => { if (t < cut) series[v.id].delete(t); });
      lastOk = Date.now();
    } catch (e) {
      if (mine !== gen) return;
      const m = String(e && e.message || e), low = m.toLowerCase();
      vs[v.id] = { ...vs[v.id], err: low.includes('not found') || low.includes('symbol') || low.includes('404') || low.includes('no candles') ? 'Pair not listed' : low.includes('451') || low.includes('403') ? 'Blocked from here' : m.slice(0, 40) };
    }
  }
  async function boot() {
    const mine = ++gen; busy = true; paintFresh(); paintAll();
    await Promise.all(VENUES.map(v => fetchVenue(v, 1440)));
    if (mine !== gen || dead) return;
    busy = false; countdown = interval; paintAll(); paintFresh(); announce();
  }
  async function refresh() {
    if (busy) return; busy = true;
    await Promise.all(VENUES.map(v => fetchVenue(v, 3)));
    busy = false; if (dead) return;
    countdown = interval; paintAll(); paintFresh(); announce();
  }
  function announce() {
    const c = current(); if (!c) return;
    ctx.emit('spread', { pair: base + '/' + quote, grossBps: +c.gross.toFixed(2), netBps: +c.net.toFixed(2), buy: c.lo.id, sell: c.hi.id, venues: c.lv.length });
  }

  const tick = setInterval(() => { if (paused) return paintFresh(); countdown--; if (countdown <= 0) refresh(); paintFresh(); }, 1000);
  ctx.onCleanup(() => { dead = true; clearInterval(tick); });
  ctx.onCleanup(ctx.onResume(() => refresh()));
  ctx.onCleanup(ctx.onThemeChange(() => { C = ctx.theme.colors; dark = ctx.theme.dark; paintTop(); paintAll(); }));
  let rt = 0; const ro = new ResizeObserver(() => { clearTimeout(rt); rt = setTimeout(paintView, 80); });
  ro.observe(ctx.mount); ctx.onCleanup(() => { ro.disconnect(); clearTimeout(rt); });

  paintTop(); await boot();
}
