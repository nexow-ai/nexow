export async function render(ctx) {
  const C = () => ctx.theme.colors;
  const DK = () => !!ctx.theme.dark;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = v => (typeof v === 'number' && isFinite(v) ? v : null);
  const cents = v => (v == null ? '—' : Math.round(v * 100) + '¢');
  const sgn = v => (v == null ? '—' : (v > 0 ? '+' : '') + Math.round(v * 100) + '¢');
  const surf = () => (DK() ? 'rgba(255,255,255,.06)' : 'rgba(0,0,0,.04)');
  const PAL = ['#4e79a7', '#f28e2b', '#e15759', '#76b7b2', '#59a14f', '#edc948', '#b07aa1', '#ff9da7', '#9c755f', '#bab0ac'];
  const REFRESH = 60, STALE_AFTER = 180, MAX_HIST = 240;

  // ── persisted prefs (state) + pins/history (store) ──
  const S = ctx.state || {};
  const pref = {
    tab: ['markets', 'movers', 'edges'].includes(S.tab) ? S.tab : 'markets',
    filter: ['all', 'pinned', 'multi', 'binary'].includes(S.filter) ? S.filter : 'all',
    sort: ['name', 'move', 'overround', 'leader'].includes(S.sort) ? S.sort : 'move',
    query: typeof S.query === 'string' ? S.query : '',
    open: Array.isArray(S.open) ? S.open.map(String) : [],
  };
  const save = p => { Object.assign(pref, p); try { ctx.setState(p); } catch {} };
  const pins = new Set();
  const hist = {}; // marketId -> [[t, {contractId: price}]]
  try {
    for (const { key, value } of (await ctx.store.list()) || []) {
      if (key.startsWith('pin:') && value) pins.add(key.slice(4));
      else if (key.startsWith('hist:') && Array.isArray(value)) hist[key.slice(5)] = value;
    }
  } catch {}

  // ── state ──
  let markets = [], snapAt = null, lastErr = null, busy = false, nextIn = REFRESH, flash = '';
  const open = new Set(pref.open);

  // ── skeleton ──
  const style = document.createElement('style');
  style.textContent = `
    .pi *{box-sizing:border-box}
    .pi button,.pi input,.pi select{font:inherit}
    .pi .btn{padding:4px 10px;border-radius:6px;border:1px solid var(--g);background:transparent;color:inherit;cursor:pointer;font-size:12px}
    .pi .btn.on{background:var(--a);border-color:var(--a);color:#fff}
    .pi .card{border:1px solid var(--g);border-radius:9px;margin-bottom:8px;overflow:hidden}
    .pi .card.pin{border-color:var(--a)}
    .pi .hd{display:flex;align-items:center;gap:7px;padding:7px 10px;cursor:pointer;background:var(--s)}
    .pi .chip{font-size:10px;font-weight:700;padding:1px 7px;border-radius:9px;background:var(--s2);white-space:nowrap}
    .pi .row{cursor:pointer}.pi .row:hover{background:var(--s)}
    .pi table{width:100%;border-collapse:collapse;font-size:12px}
    .pi td,.pi th{padding:5px 6px;border-bottom:1px solid var(--g);text-align:right;white-space:nowrap}
    .pi td:first-child,.pi th:first-child{text-align:left;white-space:normal}
    .pi th{font-size:10px;text-transform:uppercase;letter-spacing:.06em;opacity:.6;cursor:pointer}
    .pi .muted{opacity:.6}.pi .h{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.07em;opacity:.55;margin:10px 0 6px}
  `;
  ctx.mount.appendChild(style);
  const root = document.createElement('div');
  root.className = 'pi';
  root.style.cssText = 'display:flex;flex-direction:column;height:100%;overflow:hidden;font-family:system-ui,sans-serif;font-size:13px;';
  root.innerHTML = `
    <div id="tb" style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;padding:8px 10px;flex-shrink:0;border-bottom:1px solid var(--g)">
      <input id="q" placeholder="Search markets…" autocomplete="off" style="flex:1;min-width:120px;padding:5px 8px;border-radius:6px;border:1px solid var(--g);background:var(--s);color:inherit">
      <span id="tabs" style="display:flex;gap:4px"></span>
    </div>
    <div id="sub" style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;padding:5px 10px;flex-shrink:0;border-bottom:1px solid var(--g)"></div>
    <div id="snap" style="display:flex;gap:8px;align-items:center;padding:4px 10px;font-size:11px;flex-shrink:0;background:var(--s)"></div>
    <div id="body" style="flex:1;overflow-y:auto;padding:8px 10px"></div>`;
  ctx.mount.appendChild(root);
  const $ = id => root.querySelector('#' + id);
  const body = $('body'), snap = $('snap'), sub = $('sub'), tabs = $('tabs'), qEl = $('q');
  qEl.value = pref.query;
  function theme() {
    const c = C();
    root.style.cssText += `background:${c.background};color:${c.text};`;
    root.style.setProperty('--g', c.grid); root.style.setProperty('--a', c.accent);
    root.style.setProperty('--s', surf()); root.style.setProperty('--s2', DK() ? 'rgba(255,255,255,.12)' : 'rgba(0,0,0,.08)');
  }

  // ── derived data ──
  function derive(m) {
    const cs = (m.contracts || []).filter(c => c.status === 'Open').map((c, i) => ({
      id: String(c.id), name: c.shortName || c.name, i,
      last: num(c.lastTradePrice), close: num(c.lastClosePrice),
      ask: num(c.bestBuyYesCost), bid: num(c.bestSellYesCost),
      askNo: num(c.bestBuyNoCost), bidNo: num(c.bestSellNoCost),
    }));
    cs.forEach(c => { c.chg = c.last != null && c.close != null ? c.last - c.close : null; });
    const sum = f => cs.reduce((s, c) => s + (c[f] ?? 0), 0);
    const all = f => cs.length > 0 && cs.every(c => c[f] != null);
    const n = cs.length;
    const askSum = all('ask') ? sum('ask') : null;
    const bidSum = all('bid') ? sum('bid') : null;
    const noSum = all('askNo') ? sum('askNo') : null;
    const leader = cs.slice().sort((a, b) => (b.last ?? -1) - (a.last ?? -1))[0] || null;
    const move = cs.reduce((mx, c) => Math.max(mx, Math.abs(c.chg ?? 0)), 0);
    return {
      id: String(m.id), name: m.shortName || m.name || 'Market', full: m.name, url: m.url, cs, n,
      book: sum('last'), askSum, bidSum,
      yesEdge: askSum != null && n >= 2 ? 1 - askSum : null,           // buy every Yes, one pays $1
      noEdge: noSum != null && n >= 3 ? n - 1 - noSum : null,          // buy every No, n-1 pay $1
      leader, move,
    };
  }
  let D = [];
  const byId = id => D.find(d => d.id === id);

  // ── fetch ──
  async function load() {
    if (busy) return;
    busy = true; paintSnap();
    try {
      const res = await ctx.data.http({ url: 'https://www.predictit.org/api/marketdata/all/', cacheSeconds: 50, timeoutMs: 15000 });
      if (res.status !== 200) throw new Error('HTTP ' + res.status);
      const ms = res.data && res.data.markets;
      if (!Array.isArray(ms)) throw new Error('unexpected response shape');
      markets = ms; D = ms.map(derive); snapAt = Date.now(); lastErr = null;
      await recordHistory();
    } catch (e) { lastErr = (e && e.message) || String(e); }
    busy = false; nextIn = REFRESH; paintSnap(); paint();
  }
  async function recordHistory() {
    for (const id of pins) {
      const d = byId(id); if (!d) continue;
      const h = hist[id] || (hist[id] = []);
      if (h.length && snapAt - h[h.length - 1][0] < 4 * 60000) continue;
      const pt = {}; d.cs.forEach(c => { if (c.last != null) pt[c.id] = c.last; });
      h.push([snapAt, pt]); if (h.length > MAX_HIST) h.splice(0, h.length - MAX_HIST);
      try { await ctx.store.put('hist:' + id, h); } catch {}
    }
  }
  async function togglePin(id) {
    if (pins.has(id)) { pins.delete(id); try { await ctx.store.delete('pin:' + id); await ctx.store.delete('hist:' + id); } catch {} delete hist[id]; }
    else { pins.add(id); try { await ctx.store.put('pin:' + id, true); } catch {} snapAt && (await recordHistory()); }
    paint();
  }

  // ── svg bits ──
  function spark(points, w, h, color) {
    if (points.length < 2) return '';
    const lo = Math.min(...points), hi = Math.max(...points), r = hi - lo || 0.01;
    const d = points.map((v, i) => `${(i / (points.length - 1) * w).toFixed(1)},${(h - 2 - ((v - lo) / r) * (h - 4)).toFixed(1)}`).join(' ');
    return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><polyline points="${d}" fill="none" stroke="${color}" stroke-width="1.6"/></svg>`;
  }
  function ladder(d) {
    // per contract: bar to last, whisker from bid to ask
    return d.cs.map((c, i) => {
      const col = PAL[i % PAL.length], W = 100;
      const lo = c.bid != null ? c.bid : c.last, hi = c.ask != null ? c.ask : c.last;
      return `<div style="display:grid;grid-template-columns:minmax(70px,1.3fr) 2.2fr 46px 52px;gap:6px;align-items:center;margin:5px 0;font-size:12px">
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(c.name)}">${esc(c.name)}</span>
        <svg viewBox="0 0 ${W} 12" preserveAspectRatio="none" height="14" width="100%">
          <rect x="0" y="3" width="${W}" height="6" rx="3" fill="var(--s2)"/>
          <rect x="0" y="3" width="${Math.max(1, (c.last ?? 0) * W)}" height="6" rx="3" fill="${col}"/>
          ${lo != null && hi != null ? `<rect x="${lo * W}" y="0" width="${Math.max(1, (hi - lo) * W)}" height="12" fill="none" stroke="${C().text}" stroke-width=".8" vector-effect="non-scaling-stroke" opacity=".7"><title>bid ${cents(c.bid)} / ask ${cents(c.ask)}</title></rect>` : ''}
        </svg>
        <b style="text-align:right">${cents(c.last)}</b>
        <span style="text-align:right;color:${(c.chg ?? 0) > 0 ? C().up : (c.chg ?? 0) < 0 ? C().down : 'inherit'}">${sgn(c.chg)}</span></div>`;
    }).join('');
  }
  function trackChart(d) {
    const h = hist[d.id]; if (!h || h.length < 2) return `<div class="muted" style="font-size:11px;margin-top:6px">Tracking started — price history for pinned markets builds up as this widget refreshes.</div>`;
    const W = 320, H = 70;
    const lines = d.cs.slice().sort((a, b) => (b.last ?? 0) - (a.last ?? 0)).slice(0, 4).map(c => {
      const pts = h.map(([, p]) => p[c.id]).map(v => (v == null ? null : v));
      return { c, pts };
    });
    const all = lines.flatMap(l => l.pts.filter(v => v != null)); if (!all.length) return '';
    const lo = Math.max(0, Math.min(...all) - 0.02), hi = Math.min(1, Math.max(...all) + 0.02), r = hi - lo || 0.05;
    const paths = lines.map(({ c, pts }) => {
      const dd = pts.map((v, i) => v == null ? '' : `${i ? 'L' : 'M'}${(i / (pts.length - 1) * W).toFixed(1)},${(H - ((v - lo) / r) * H).toFixed(1)}`).join('');
      return `<path d="${dd}" fill="none" stroke="${PAL[c.i % PAL.length]}" stroke-width="1.8"/>`;
    }).join('');
    const mins = Math.round((h[h.length - 1][0] - h[0][0]) / 60000);
    return `<div class="h">Your tracked history · ${mins < 120 ? mins + ' min' : Math.round(mins / 60) + ' h'} · ${h.length} points</div>
      <svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" preserveAspectRatio="none">${paths}</svg>
      <div style="display:flex;gap:10px;flex-wrap:wrap;font-size:10px">${lines.map(l => `<span><i style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${PAL[l.c.i % PAL.length]}"></i> ${esc(l.c.name)}</span>`).join('')}</div>`;
  }

  // ── views ──
  function card(d) {
    const isOpen = open.has(d.id), pin = pins.has(d.id);
    const over = d.book > 1.05;
    return `<div class="card ${pin ? 'pin' : ''}" data-id="${d.id}">
      <div class="hd" data-toggle="${d.id}">
        <button data-pin="${d.id}" class="btn" style="border:none;padding:0 3px;opacity:${pin ? 1 : .4}" title="${pin ? 'Unpin (clears tracked history)' : 'Pin and track history'}">📌</button>
        <span style="flex:1;font-weight:600;font-size:12px;line-height:1.3">${esc(d.name)}</span>
        ${d.leader ? `<span class="chip" title="Leading contract">${esc(d.leader.name)} ${cents(d.leader.last)}</span>` : ''}
        <span class="chip" style="${over ? 'background:#c0392b;color:#fff' : ''}" title="Sum of last-trade prices">Σ ${Math.round(d.book * 100)}¢</span>
        <span class="muted">${isOpen ? '▲' : '▼'}</span>
      </div>
      ${isOpen ? `<div style="padding:6px 10px 10px">${ladder(d)}
        <div class="muted" style="font-size:11px;margin-top:4px">Bar = last trade · box = bid→ask spread${d.askSum != null ? ` · Yes asks sum ${cents(d.askSum)}` : ''}${d.bidSum != null ? ` · bids ${cents(d.bidSum)}` : ''}</div>
        ${trackChart(d)}
        ${d.url ? `<a href="${esc(d.url)}" target="_blank" rel="noopener" style="font-size:11px;color:var(--a)">Open on PredictIt ↗</a>` : ''}</div>` : ''}
    </div>`;
  }
  function viewMarkets() {
    const q = pref.query.trim().toLowerCase();
    let rows = D.filter(d => (!q || (d.name + ' ' + (d.full || '')).toLowerCase().includes(q)) &&
      (pref.filter === 'all' || (pref.filter === 'pinned' && pins.has(d.id)) || (pref.filter === 'multi' && d.n >= 3) || (pref.filter === 'binary' && d.n <= 2)));
    const key = { name: (a, b) => a.name.localeCompare(b.name), move: (a, b) => b.move - a.move, overround: (a, b) => b.book - a.book, leader: (a, b) => (b.leader?.last ?? 0) - (a.leader?.last ?? 0) }[pref.sort];
    rows = rows.sort(key);
    if (!rows.length) return `<div class="muted" style="text-align:center;padding:36px 12px">${pref.filter === 'pinned' ? 'Nothing pinned yet — tap 📌 on a market to track it.' : 'No markets match.'}</div>`;
    return rows.slice(0, 60).map(card).join('') + (rows.length > 60 ? `<div class="muted" style="text-align:center;font-size:11px">Showing 60 of ${rows.length} — refine the search.</div>` : '');
  }
  function viewMovers() {
    const rows = [];
    D.forEach(d => d.cs.forEach(c => { if (c.last != null && c.chg != null && c.close != null) rows.push({ d, c }); }));
    if (!rows.length) return '<div class="muted" style="text-align:center;padding:36px">No contract data.</div>';
    const W = 320, H = 150, P = 22;
    const maxC = Math.max(0.05, ...rows.map(r => Math.abs(r.c.chg))) * 1.1;
    const dots = rows.map(({ d, c }) => {
      const x = P + c.last * (W - P - 6), y = H / 2 - (c.chg / maxC) * (H / 2 - 8);
      return `<circle data-go="${d.id}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${Math.abs(c.chg) > 0.03 ? 4 : 2.5}" fill="${c.chg >= 0 ? C().up : C().down}" opacity=".7" style="cursor:pointer"><title>${esc(d.name)} — ${esc(c.name)}: ${cents(c.last)} (${sgn(c.chg)})</title></circle>`;
    }).join('');
    const scatter = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}"><line x1="${P}" x2="${W - 6}" y1="${H / 2}" y2="${H / 2}" stroke="${C().grid}"/>
      <text x="2" y="12" font-size="9" fill="${C().text}" opacity=".6">+${Math.round(maxC * 100)}¢</text><text x="2" y="${H - 4}" font-size="9" fill="${C().text}" opacity=".6">−${Math.round(maxC * 100)}¢</text>
      <text x="${W / 2}" y="${H - 1}" font-size="9" text-anchor="middle" fill="${C().text}" opacity=".6">implied probability →</text>${dots}</svg>`;
    const list = (arr, label, col) => `<div><div style="font-size:11px;font-weight:700;color:${col};border-bottom:2px solid var(--g);padding-bottom:3px;margin-bottom:4px">${label}</div>${arr.map(({ d, c }) => `<div class="row" data-go="${d.id}" style="padding:4px 2px;border-bottom:1px solid var(--g)"><div style="font-size:11px;font-weight:600">${esc(c.name)}</div><div class="muted" style="font-size:10px">${esc(d.name)}</div><div><b>${cents(c.last)}</b> <span style="color:${col}">${sgn(c.chg)}</span></div></div>`).join('') || '<div class="muted">None</div>'}</div>`;
    const up = rows.filter(r => r.c.chg > 0).sort((a, b) => b.c.chg - a.c.chg).slice(0, 8);
    const dn = rows.filter(r => r.c.chg < 0).sort((a, b) => a.c.chg - b.c.chg).slice(0, 8);
    return `<div class="h" style="margin-top:0">Price vs move since last close — every open contract</div>${scatter}
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-top:8px">${list(up, '▲ Gainers', C().up)}${list(dn, '▼ Losers', C().down)}</div>`;
  }
  function viewEdges() {
    const rows = D.filter(d => d.yesEdge != null || d.noEdge != null);
    if (!rows.length) return '<div class="muted" style="text-align:center;padding:36px">No order-book prices to compare.</div>';
    const best = d => Math.max(d.yesEdge ?? -9, d.noEdge ?? -9);
    rows.sort((a, b) => best(b) - best(a));
    const col = v => (v == null ? '' : v > 0 ? `color:${C().up};font-weight:700` : `opacity:.65`);
    return `<div class="muted" style="font-size:11px;margin-bottom:6px">Gross edge before PredictIt's 10% profit fee and withdrawal fee, at best ask. <b>Yes edge</b>: buy one Yes in every contract (pays $1 once). <b>No edge</b>: buy a No in every contract of a 3+ contract market (pays n−1). Positive after fees is rare — that is the point.</div>
      <table><tr><th>Market</th><th>n</th><th>Σ Yes ask</th><th>Yes edge</th><th>No edge</th></tr>
      ${rows.slice(0, 40).map(d => `<tr class="row" data-go="${d.id}"><td>${esc(d.name)}</td><td>${d.n}</td><td>${cents(d.askSum)}</td><td style="${col(d.yesEdge)}">${sgn(d.yesEdge)}</td><td style="${col(d.noEdge)}">${sgn(d.noEdge)}</td></tr>`).join('')}</table>`;
  }
  function paintSub() {
    const b = (on, a, t) => `<button class="btn ${on ? 'on' : ''}" ${a}>${t}</button>`;
    tabs.innerHTML = [['markets', 'Markets'], ['movers', '📈 Movers'], ['edges', '⚖ Edges']].map(([k, t]) => b(pref.tab === k, `data-tab="${k}"`, t)).join('');
    sub.style.display = pref.tab === 'markets' ? 'flex' : 'none';
    sub.innerHTML = [['all', 'All'], ['pinned', `📌 Pinned ${pins.size || ''}`], ['multi', '3+ contracts'], ['binary', 'Yes/No']].map(([k, t]) => b(pref.filter === k, `data-filter="${k}"`, t)).join('') +
      `<select id="sort" style="margin-left:auto;padding:3px 6px;border-radius:6px;border:1px solid var(--g);background:var(--s);color:inherit;font-size:12px">${[['move', 'Biggest move'], ['leader', 'Leader price'], ['overround', 'Overround'], ['name', 'Name']].map(([k, t]) => `<option value="${k}" ${pref.sort === k ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
  }
  function paintSnap() {
    const age = snapAt ? Math.round((Date.now() - snapAt) / 1000) : null;
    const stale = lastErr != null || (age != null && age > STALE_AFTER);
    const ageTxt = age == null ? 'no data yet' : age < 90 ? age + 's ago' : Math.round(age / 60) + ' min ago';
    snap.innerHTML = `<span style="width:8px;height:8px;border-radius:50%;background:${snap && busy ? C().accent : stale ? '#c0392b' : '#27ae60'}"></span>
      <span>Snapshot ${ageTxt}</span>${stale ? `<span class="chip" style="background:#c0392b;color:#fff">${lastErr ? 'STALE — ' + esc(lastErr) : 'STALE'}</span>` : ''}
      <span class="muted" style="margin-left:auto">${busy ? 'Refreshing…' : 'next in ' + nextIn + 's'}</span><button class="btn" data-refresh style="padding:1px 7px">↻</button>`;
  }
  function paint() {
    theme(); paintSub();
    if (!D.length) {
      body.innerHTML = lastErr
        ? `<div style="text-align:center;padding:40px 14px"><div style="font-size:26px">📡</div><b>PredictIt did not answer</b><div class="muted" style="margin-top:4px">${esc(lastErr)}. It will retry every minute — or press ↻.</div></div>`
        : '<div class="muted" style="text-align:center;padding:40px">Fetching PredictIt…</div>';
      return;
    }
    body.innerHTML = { markets: viewMarkets, movers: viewMovers, edges: viewEdges }[pref.tab]();
  }

  // ── events ──
  root.addEventListener('click', e => {
    const t = e.target.closest && e.target.closest('[data-tab],[data-filter],[data-pin],[data-toggle],[data-go],[data-refresh]');
    if (!t) return;
    if (t.dataset.tab) { save({ tab: t.dataset.tab }); paint(); }
    else if (t.dataset.filter) { save({ filter: t.dataset.filter }); paint(); }
    else if (t.dataset.refresh !== undefined) load();
    else if (t.dataset.pin) togglePin(t.dataset.pin);
    else if (t.dataset.toggle) {
      const id = t.dataset.toggle;
      open.has(id) ? open.delete(id) : open.add(id);
      save({ open: [...open].slice(-30) });
      const d = byId(id);
      if (d && open.has(id) && ctx.emit) { try { ctx.emit('market', { id, name: d.name, leader: d.leader && d.leader.name, price: d.leader && d.leader.last }); } catch {} }
      paint();
    } else if (t.dataset.go) {
      const id = t.dataset.go; open.add(id); save({ tab: 'markets', open: [...open].slice(-30), query: '', filter: 'all' });
      qEl.value = ''; paint();
      const el = body.querySelector(`[data-id="${id}"]`); if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center' });
    }
  });
  root.addEventListener('change', e => { if (e.target.id === 'sort') { save({ sort: e.target.value }); paint(); } });
  qEl.addEventListener('input', () => { save({ query: qEl.value }); paint(); });

  const tick = setInterval(() => { nextIn = Math.max(0, nextIn - 1); paintSnap(); if (nextIn === 0 && !busy) load(); }, 1000);
  ctx.onCleanup(() => clearInterval(tick));
  if (ctx.onResume) ctx.onResume(() => load());
  if (ctx.onThemeChange) ctx.onThemeChange(() => { paintSnap(); paint(); });

  theme(); paintSnap(); paint();
  await load();
}
