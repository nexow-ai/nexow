export async function render(ctx) {
  const C = () => ctx.theme.colors;
  const DK = () => !!ctx.theme.dark;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const jp = (v, d) => { if (Array.isArray(v)) return v; try { const x = JSON.parse(v); return Array.isArray(x) ? x : d; } catch { return d; } };
  const fnum = v => { const n = Number(v); return isFinite(n) ? n : null; };
  const money = n => (n == null ? '—' : n >= 1e9 ? '$' + (n / 1e9).toFixed(1) + 'B' : n >= 1e6 ? '$' + (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? '$' + Math.round(n / 1e3) + 'K' : '$' + Math.round(n));
  const pct = p => (p == null ? '—' : Math.round(p * 100) + '%');
  const probCol = p => (p >= 0.7 ? '#22c55e' : p >= 0.4 ? '#f59e0b' : '#ef4444');
  const REFRESH = 60, STALE_AFTER = 200, MAX_H = 200;

  const S = ctx.state || {};
  const pref = {
    tab: ['markets', 'soon', 'watch', 'map', 'cmp'].includes(S.tab) ? S.tab : 'markets',
    sort: ['volume24hr', 'volume', 'liquidity', 'move', 'ends'].includes(S.sort) ? S.sort : (['volume24hr', 'volume', 'liquidity'].includes(S.sortKey) ? S.sortKey : 'volume24hr'),
    win: [0, 7, 30].includes(S.win) ? S.win : 0,
    query: typeof S.query === 'string' ? S.query : (typeof S.searchQuery === 'string' ? S.searchQuery : ''),
    sel: typeof S.sel === 'string' ? S.sel : '',
  };
  const save = p => { Object.assign(pref, p); try { ctx.setState(p); } catch {} };
  const watch = {}, hist = {};
  try {
    for (const { key, value } of (await ctx.store.list()) || []) {
      if (key.startsWith('watch:') && value) watch[key.slice(6)] = value;
      else if (key.startsWith('h:') && Array.isArray(value)) hist[key.slice(2)] = value;
    }
  } catch {}

  let trend = [], soon = [], errs = { trend: null, soon: null }, snapAt = null, busy = false, nextIn = REFRESH;
  let M = []; // merged, normalised

  const style = document.createElement('style');
  style.textContent = `.pm *{box-sizing:border-box}.pm button,.pm input,.pm select{font:inherit}
  .pm .btn{padding:4px 10px;border-radius:6px;border:1px solid var(--g);background:transparent;color:inherit;cursor:pointer;font-size:12px}
  .pm .btn.on{background:var(--a);border-color:var(--a);color:#fff}
  .pm .card{border:1px solid var(--g);border-radius:10px;padding:10px 12px;margin-bottom:8px;background:var(--s);cursor:pointer}
  .pm .card.sel{border-color:var(--a)}.pm .muted{opacity:.6}
  .pm .h{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.07em;opacity:.55;margin:12px 0 6px}
  .pm .star{background:none;border:none;cursor:pointer;font-size:15px;padding:0 2px;color:inherit}`;
  ctx.mount.appendChild(style);
  const root = document.createElement('div');
  root.className = 'pm';
  root.style.cssText = 'display:flex;flex-direction:column;height:100%;overflow:hidden;font-family:system-ui,sans-serif;font-size:13px;';
  root.innerHTML = `
    <div style="padding:10px 12px 6px;flex-shrink:0;border-bottom:1px solid var(--g)">
      <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:6px">
        <b style="font-size:15px">🏛 Polymarket</b><span id="tabs" style="display:flex;gap:4px;flex-wrap:wrap"></span>
        <span id="age" style="margin-left:auto;font-size:11px;display:flex;gap:6px;align-items:center"></span>
      </div>
      <div id="ctl" style="display:flex;gap:6px;align-items:center;flex-wrap:wrap"></div>
    </div>
    <div id="status" style="display:none;padding:5px 12px;font-size:12px;flex-shrink:0"></div>
    <div id="body" style="flex:1;overflow-y:auto;padding:8px 10px 10px"></div>`;
  ctx.mount.appendChild(root);
  const $ = id => root.querySelector('#' + id);
  const body = $('body'), ctl = $('ctl'), tabsEl = $('tabs'), ageEl = $('age'), statusEl = $('status');

  function theme() {
    const c = C();
    root.style.background = c.background; root.style.color = c.text;
    root.style.setProperty('--g', c.grid); root.style.setProperty('--a', c.accent);
    root.style.setProperty('--s', DK() ? 'rgba(255,255,255,.05)' : 'rgba(0,0,0,.03)');
    root.style.setProperty('--s2', DK() ? 'rgba(255,255,255,.1)' : 'rgba(0,0,0,.08)');
  }

  // ── normalise ──
  function norm(m) {
    const outs = jp(m.outcomes, []), prices = jp(m.outcomePrices, []).map(fnum);
    const pairs = outs.map((o, i) => ({ label: String(o), p: prices[i] })).filter(x => x.p != null).sort((a, b) => b.p - a.p);
    if (!pairs.length) return null;
    const bid = fnum(m.bestBid), ask = fnum(m.bestAsk);
    const end = m.endDateIso || m.endDate ? new Date(m.endDateIso || m.endDate) : null;
    return {
      id: String(m.id), q: m.question || 'Untitled market', slug: m.slug || '', event: (m.events && m.events[0] && m.events[0].title) || '',
      pairs, lead: pairs[0], yes: (pairs.find(x => /^yes$/i.test(x.label)) || pairs[0]).p,
      v24: fnum(m.volume24hr) ?? 0, vol: fnum(m.volume) ?? 0, liq: fnum(m.liquidity) ?? 0,
      chg: fnum(m.oneDayPriceChange), spread: bid != null && ask != null && ask >= bid ? ask - bid : null,
      end: end && !isNaN(end) ? end.getTime() : null,
    };
  }
  const daysLeft = m => (m.end == null ? null : (m.end - Date.now()) / 864e5);
  function merge() {
    const map = new Map();
    [...trend, ...soon].forEach(r => { const n = norm(r); if (n && !map.has(n.id)) map.set(n.id, n); });
    M = [...map.values()];
  }
  const byId = id => M.find(m => m.id === id);

  // ── fetch (two isolated sources) ──
  async function fetchSrc(url) {
    const res = await ctx.data.http({ url, cacheSeconds: 30, timeoutMs: 15000 });
    if (res.status !== 200) throw new Error('HTTP ' + res.status);
    if (!Array.isArray(res.data)) throw new Error('unexpected response');
    return res.data;
  }
  async function load() {
    if (busy) return; busy = true; paintAge();
    const base = 'https://gamma-api.polymarket.com/markets?active=true&closed=false';
    const now = new Date().toISOString();
    const [a, b] = await Promise.allSettled([
      fetchSrc(`${base}&limit=100&order=volume24hr&ascending=false`),
      fetchSrc(`${base}&limit=60&order=endDate&ascending=true&end_date_min=${encodeURIComponent(now)}`),
    ]);
    if (a.status === 'fulfilled') { trend = a.value; errs.trend = null; } else errs.trend = (a.reason && a.reason.message) || String(a.reason);
    if (b.status === 'fulfilled') { soon = b.value; errs.soon = null; } else errs.soon = (b.reason && b.reason.message) || String(b.reason);
    if (a.status === 'fulfilled' || b.status === 'fulfilled') { snapAt = Date.now(); merge(); await record(); }
    busy = false; nextIn = REFRESH; paintAge(); paint();
    if (pref.tab === 'cmp') loadCmp();
  }
  async function record() {
    for (const id of Object.keys(watch)) {
      const m = byId(id); if (!m) continue;
      const h = hist[id] || (hist[id] = []);
      if (h.length && snapAt - h[h.length - 1][0] < 3 * 60000) continue;
      h.push([snapAt, m.yes]); if (h.length > MAX_H) h.splice(0, h.length - MAX_H);
      try { await ctx.store.put('h:' + id, h); } catch {}
    }
  }
  async function toggleWatch(id) {
    if (watch[id]) { delete watch[id]; delete hist[id]; try { await ctx.store.delete('watch:' + id); await ctx.store.delete('h:' + id); } catch {} }
    else { const m = byId(id); watch[id] = { q: m ? m.q : id, slug: m ? m.slug : '' }; try { await ctx.store.put('watch:' + id, watch[id]); } catch {} await record(); }
    paint();
  }

  // ── svg ──
  function spark(h, w, ht) {
    if (!h || h.length < 2) return '';
    const v = h.map(x => x[1]), lo = Math.min(...v), hi = Math.max(...v), r = hi - lo || 0.02;
    const pts = v.map((y, i) => `${(i / (v.length - 1) * w).toFixed(1)},${(ht - 2 - (y - lo) / r * (ht - 4)).toFixed(1)}`).join(' ');
    const up = v[v.length - 1] >= v[0];
    return `<svg width="${w}" height="${ht}" viewBox="0 0 ${w} ${ht}"><polyline points="${pts}" fill="none" stroke="${up ? C().up : C().down}" stroke-width="1.7"/></svg>`;
  }
  function endsTxt(m) { const d = daysLeft(m); if (d == null) return ''; if (d < 0) return 'ended'; if (d < 1) return Math.max(1, Math.round(d * 24)) + 'h left'; return Math.round(d) + 'd left'; }

  function card(m) {
    const sel = pref.sel === m.id, w = !!watch[m.id];
    const bars = m.pairs.slice(0, sel ? 6 : 3).map((p, i) => `
      <div style="margin-top:${i ? 5 : 0}px"><div style="display:flex;gap:6px;font-size:11px"><span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:.85">${esc(p.label)}</span><b style="color:${probCol(p.p)}">${pct(p.p)}</b></div>
      <div style="height:${i ? 6 : 12}px;border-radius:6px;background:var(--s2);overflow:hidden"><div style="width:${Math.max(2, p.p * 100)}%;height:100%;background:${probCol(p.p)}${i ? '99' : ''}"></div></div></div>`).join('');
    const chg = m.chg == null ? '' : `<span style="color:${m.chg > 0 ? C().up : m.chg < 0 ? C().down : 'inherit'};font-weight:600">${m.chg > 0 ? '▲' : m.chg < 0 ? '▼' : ''}${Math.abs(Math.round(m.chg * 100))}pt 24h</span>`;
    return `<div class="card ${sel ? 'sel' : ''}" data-sel="${m.id}">
      <div style="display:flex;gap:6px;align-items:flex-start"><div style="flex:1;font-weight:600;line-height:1.35">${esc(m.q)}</div>
      <button class="star" data-watch="${m.id}" title="${w ? 'Remove from watchlist' : 'Watch and record its odds'}" style="opacity:${w ? 1 : .4}">${w ? '★' : '☆'}</button></div>
      <div style="margin-top:8px">${bars}</div>
      <div class="muted" style="display:flex;gap:10px;flex-wrap:wrap;margin-top:8px;font-size:11px"><span>24h ${money(m.v24)}</span><span>Liq ${money(m.liq)}</span>${m.spread != null ? `<span>spread ${(m.spread * 100).toFixed(1)}¢</span>` : ''}${endsTxt(m) ? `<span>⏱ ${endsTxt(m)}</span>` : ''}${chg}</div>
      ${sel ? `<div style="margin-top:8px;font-size:11px" class="muted">${m.event ? esc(m.event) + ' · ' : ''}Total volume ${money(m.vol)}</div>
        ${hist[m.id] && hist[m.id].length > 1 ? `<div style="margin-top:6px">${spark(hist[m.id], 260, 36)} <span class="muted" style="font-size:10px">your recorded odds</span></div>` : ''}
        <a href="https://polymarket.com/event/${encodeURIComponent(m.slug)}" target="_blank" rel="noopener" style="font-size:11px;color:var(--a)">Open on Polymarket ↗</a>` : ''}</div>`;
  }
  function filtered(list) {
    const q = pref.query.trim().toLowerCase();
    return list.filter(m => (!q || (m.q + ' ' + m.event).toLowerCase().includes(q)) && (!pref.win || (daysLeft(m) != null && daysLeft(m) >= 0 && daysLeft(m) <= pref.win)));
  }
  const empty = (a, b) => `<div style="text-align:center;padding:36px 14px" class="muted"><div style="font-size:26px">${a}</div><div style="margin-top:4px">${b}</div></div>`;

  function viewMarkets() {
    if (!M.length) return errs.trend ? empty('📡', `Polymarket did not answer (${esc(errs.trend)}). Retrying every minute.`) : empty('⏳', 'Loading markets…');
    const k = pref.sort;
    const rows = filtered(M).sort((a, b) => k === 'move' ? Math.abs(b.chg ?? 0) - Math.abs(a.chg ?? 0) : k === 'ends' ? (a.end ?? 9e15) - (b.end ?? 9e15) : b[k === 'volume24hr' ? 'v24' : k === 'volume' ? 'vol' : 'liq'] - a[k === 'volume24hr' ? 'v24' : k === 'volume' ? 'vol' : 'liq']);
    return rows.length ? rows.slice(0, 60).map(card).join('') : empty('🔍', 'No markets match these filters.');
  }
  function viewSoon() {
    if (!M.length) return errs.soon ? empty('📡', `The closing-soon feed failed (${esc(errs.soon)}).`) : empty('⏳', 'Loading…');
    const rows = filtered(M).filter(m => { const d = daysLeft(m); return d != null && d >= 0; }).sort((a, b) => a.end - b.end);
    if (!rows.length) return empty('🔍', 'Nothing closing in this window.');
    // timeline: one dot per market on a log-ish day axis, y = lead probability
    const W = 340, H = 120, P = 24, maxD = Math.max(7, Math.min(60, Math.max(...rows.map(m => daysLeft(m)))));
    const dots = rows.filter(m => daysLeft(m) <= maxD).map(m => `<circle data-sel="${m.id}" cx="${(P + daysLeft(m) / maxD * (W - P - 6)).toFixed(1)}" cy="${(H - 14 - m.lead.p * (H - 24)).toFixed(1)}" r="${Math.max(2.5, Math.min(8, Math.sqrt(m.v24) / 150))}" fill="${probCol(m.lead.p)}" opacity=".7" style="cursor:pointer"><title>${esc(m.q)} — ${esc(m.lead.label)} ${pct(m.lead.p)}</title></circle>`).join('');
    const chart = `<div class="h" style="margin-top:0">Resolution timeline — leader probability vs days left (dot = 24h volume)</div>
      <svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}"><line x1="${P}" x2="${W - 6}" y1="${H - 14}" y2="${H - 14}" stroke="${C().grid}"/><line x1="${P}" x2="${P}" y1="6" y2="${H - 14}" stroke="${C().grid}"/>
      <text x="2" y="12" font-size="9" fill="${C().text}" opacity=".6">100%</text><text x="2" y="${H - 16}" font-size="9" fill="${C().text}" opacity=".6">0%</text>
      <text x="${P}" y="${H - 3}" font-size="9" fill="${C().text}" opacity=".6">today</text><text x="${W - 6}" y="${H - 3}" font-size="9" text-anchor="end" fill="${C().text}" opacity=".6">${Math.round(maxD)}d</text>${dots}</svg>`;
    return chart + rows.slice(0, 40).map(card).join('');
  }
  function viewWatch() {
    const ids = Object.keys(watch);
    if (!ids.length) return empty('☆', 'Star a market to watch it. The widget records its odds every refresh and charts your own history here.');
    return ids.map(id => {
      const m = byId(id), w = watch[id], h = hist[id] || [];
      if (!m) return `<div class="card"><div style="font-weight:600">${esc(w.q)}</div><div class="muted" style="font-size:11px;margin-top:4px">Not in the current feed (closed or outside the top results). ${h.length > 1 ? 'Last recorded odds:' : ''} ${h.length ? pct(h[h.length - 1][1]) : ''} ${spark(h, 200, 28)}</div><button class="btn" data-watch="${id}" style="margin-top:6px">Remove</button></div>`;
      const first = h.length ? h[0][1] : null, d = first != null ? m.yes - first : null;
      return card(m).replace('<div style="margin-top:8px">', `<div class="muted" style="margin-top:6px;font-size:11px;display:flex;gap:8px;align-items:center">${spark(h, 160, 30) || 'recording…'}${d != null && h.length > 1 ? `<span style="color:${d >= 0 ? C().up : C().down};font-weight:700">${d >= 0 ? '+' : ''}${(d * 100).toFixed(1)}pt since ${Math.max(1, Math.round((Date.now() - h[0][0]) / 60000))} min ago</span>` : ''}</div><div style="margin-top:8px">`);
    }).join('');
  }
  function viewMap() {
    if (!M.length) return empty('⏳', 'No data yet.');
    const bins = Array(10).fill(0); M.forEach(m => { bins[Math.min(9, Math.floor(m.lead.p * 10))]++; });
    const mx = Math.max(...bins, 1), W = 340, H = 90, bw = W / 10;
    const hist10 = `<svg viewBox="0 0 ${W} ${H + 14}" width="100%">${bins.map((c, i) => `<rect x="${i * bw + 2}" y="${H - c / mx * H}" width="${bw - 4}" height="${c / mx * H}" rx="2" fill="${probCol(i / 10 + .05)}" opacity=".8"/><text x="${i * bw + bw / 2}" y="${H + 11}" font-size="9" text-anchor="middle" fill="${C().text}" opacity=".6">${i * 10}</text><text x="${i * bw + bw / 2}" y="${Math.max(9, H - c / mx * H - 3)}" font-size="9" text-anchor="middle" fill="${C().text}">${c || ''}</text>`).join('')}</svg>`;
    const months = new Map(); M.forEach(m => { if (m.end == null || m.end < Date.now()) return; const k = new Date(m.end).toISOString().slice(0, 7); months.set(k, (months.get(k) || 0) + m.v24); });
    const mm = [...months].sort().slice(0, 8), mv = Math.max(...mm.map(x => x[1]), 1);
    const vols = mm.length ? mm.map(([k, v]) => `<div style="display:flex;gap:6px;align-items:center;font-size:11px;margin:3px 0"><span style="width:52px" class="muted">${k}</span><div style="flex:1;height:10px;background:var(--s2);border-radius:5px;overflow:hidden"><div style="width:${v / mv * 100}%;height:100%;background:${C().accent}"></div></div><span style="width:52px;text-align:right">${money(v)}</span></div>`).join('') : '<div class="muted">No end dates.</div>';
    const sp = M.map(m => m.spread).filter(x => x != null).sort((a, b) => a - b), med = sp.length ? sp[Math.floor(sp.length / 2)] : null;
    const tot = M.reduce((s, m) => s + m.v24, 0), sure = M.filter(m => m.lead.p >= 0.95).length;
    const tile = (a, b) => `<div style="flex:1;min-width:90px;padding:8px;border-radius:8px;background:var(--s)"><div class="muted" style="font-size:10px;text-transform:uppercase">${a}</div><div style="font-size:16px;font-weight:700">${b}</div></div>`;
    return `<div style="display:flex;gap:8px;flex-wrap:wrap">${tile('Markets', M.length)}${tile('24h volume', money(tot))}${tile('Median spread', med == null ? '—' : (med * 100).toFixed(1) + '¢')}${tile('Near-certain ≥95%', sure)}</div>
      <div class="h">How confident is the crowd? Markets by leader probability (%)</div>${hist10}
      <div class="h">24h volume by resolution month</div>${vols}`;
  }

  // ── compare venues: the same question on Polymarket, Kalshi and PredictIt ──
  // Polymarket side = the markets already loaded (M). Matched by wording (same numbers, every
  // capitalised word of the question present), NOT by resolution rules.
  const STOP = new Set('will the a an of in on at to by be for and or is are was this that with as from than after before win wins won who what when which does do how many more less over under above below yes no'.split(' '));
  const tok = text => {
    const t = new Set(String(text || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(w => w && !STOP.has(w)));
    const caps = (String(text || '').match(/[A-Z][a-zA-Z]+/g) || []).map(w => w.toLowerCase()).filter(w => w.length >= 3 && !STOP.has(w));
    return { t, caps, n: [...t].filter(w => /^\d+$/.test(w)).sort().join(',') };
  };
  const overlap = (a, b) => {
    if (a.n !== b.n || !a.caps.every(w => b.t.has(w))) return 0;
    let i = 0; a.t.forEach(w => { if (b.t.has(w)) i++; });
    return i >= 3 ? i / Math.min(a.t.size, b.t.size) : 0;
  };
  const cmpState = { rows: [], total: 0, notes: [], at: null, busy: false };
  async function loadCmp() {
    if (cmpState.busy) return;
    cmpState.busy = true; if (pref.tab === 'cmp') paint();
    try {
      const get = url => ctx.data.http({ url, cacheSeconds: 90, timeoutMs: 15000 }).catch(e => ({ status: 0, error: e }));
      const [ka, pi] = await Promise.all([
        get('https://api.elections.kalshi.com/trade-api/v2/events?with_nested_markets=true&limit=200&status=open'),
        get('https://www.predictit.org/api/marketdata/all/')
      ]);
      const notes = [], cand = [];
      if (ka.status === 200) {
        for (const ev of ka.data?.events || []) for (const m of ev.markets || []) {
          const p = parseFloat(m.last_price_dollars || 0);
          if (m.status !== 'active' || !(p > 0)) continue;
          cand.push({ venue: 'Kalshi', label: m.title || m.yes_sub_title || ev.title, p, k: tok([m.title, m.yes_sub_title, ev.title].join(' ')) });
        }
      } else notes.push('Kalshi unavailable (' + (ka.status || 'network error') + ')');
      if (pi.status === 200) {
        for (const m of pi.data?.markets || []) for (const c of m.contracts || []) {
          if (c.status !== 'Open' || c.lastTradePrice == null) continue;
          cand.push({ venue: 'PredictIt', label: (m.shortName || m.name) + ' – ' + (c.shortName || c.name), p: c.lastTradePrice, k: tok((m.name || '') + ' ' + (c.name || '')) });
        }
      } else notes.push('PredictIt unavailable (' + (pi.status || 'network error') + ')');
      const rows = []; let total = 0;
      for (const m of M) {
        const yes = m.pairs.find(x => /^yes$/i.test(x.label));
        if (!yes || !m.pairs.some(x => /^no$/i.test(x.label))) continue;
        total++;
        const k = tok(m.q), best = {};
        for (const c of cand) { const sc = overlap(k, c.k); if (sc > 0 && (!best[c.venue] || sc > best[c.venue].sc)) best[c.venue] = { ...c, sc }; }
        const hits = Object.values(best).map(h => ({ venue: h.venue, label: h.label, p: h.p, gap: (yes.p - h.p) * 100 }));
        if (hits.length) rows.push({ q: m.q, slug: m.slug, pm: yes.p, hits, maxGap: Math.max(...hits.map(h => Math.abs(h.gap))) });
      }
      rows.sort((a, b) => b.maxGap - a.maxGap);
      Object.assign(cmpState, { rows, total, notes, at: Date.now() });
    } catch (e) {
      cmpState.notes = ['Comparison failed (' + ((e && e.message) || e) + ')'];
    } finally {
      cmpState.busy = false; if (pref.tab === 'cmp') paint();
    }
  }
  function viewCmp() {
    if (!M.length) return errs.trend ? empty('📡', `Polymarket did not answer (${esc(errs.trend)}), so there is nothing to compare yet.`) : empty('⏳', 'Loading markets…');
    if (!cmpState.at) return cmpState.notes.length ? empty('📡', esc(cmpState.notes.join(' · '))) : empty('⏳', 'Comparing venues…');
    const note = cmpState.notes.length ? `<div style="color:#f59e0b;font-size:11px;padding:2px 2px 6px">${esc(cmpState.notes.join(' · '))}. Comparing with the rest.</div>` : '';
    const head = `${note}<div class="muted" style="font-size:11px;line-height:1.4;padding:2px 2px 8px">${cmpState.rows.length} of ${cmpState.total} Polymarket yes/no questions have a look-alike on Kalshi or PredictIt, biggest gap first. Matched by wording, not by resolution rules: read the rules before trusting a gap.${cmpState.busy ? ' Refreshing…' : ''}</div>`;
    if (!cmpState.rows.length) return head + empty('🔍', 'No look-alike questions right now. That is normal: the three venues list different things.');
    const track = (a, b) => `<div style="position:relative;height:6px;margin:6px 0 3px;border-radius:3px;background:var(--s2)"><i title="Polymarket" style="position:absolute;top:-2px;left:calc(${(a * 100).toFixed(1)}% - 5px);width:10px;height:10px;border-radius:50%;background:${C().accent}"></i><i title="Other venue" style="position:absolute;top:-2px;left:calc(${(b * 100).toFixed(1)}% - 5px);width:10px;height:10px;border-radius:50%;background:#f59e0b"></i></div>`;
    return head + cmpState.rows.map(r => `<div class="card" style="cursor:default">
      <a href="https://polymarket.com/event/${encodeURIComponent(r.slug)}" target="_blank" rel="noopener" style="display:block;font-weight:600;line-height:1.35;color:inherit;text-decoration:none">${esc(r.q)}</a>
      <div class="muted" style="font-size:11px;margin-top:4px">Polymarket <b style="color:${C().accent}">${pct(r.pm)}</b></div>
      ${r.hits.map(h => { const col = Math.abs(h.gap) >= 10 ? '#ef4444' : Math.abs(h.gap) >= 5 ? '#f59e0b' : 'inherit'; return `<div style="margin-top:6px"><div style="display:flex;gap:6px;align-items:baseline;font-size:11px"><b>${h.venue}</b><span title="${esc(h.label)}" class="muted" style="flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(h.label)}</span><b>${pct(h.p)}</b><b style="color:${col}">${h.gap > 0 ? '+' : ''}${h.gap.toFixed(0)} pts</b></div>${track(r.pm, h.p)}</div>`; }).join('')}</div>`).join('');
  }

  // ── chrome ──
  function paintCtl() {
    const b = (on, a, t) => `<button class="btn ${on ? 'on' : ''}" ${a}>${t}</button>`;
    tabsEl.innerHTML = [['markets', 'Markets'], ['soon', 'Closing soon'], ['watch', `★ Watch${Object.keys(watch).length ? ' ' + Object.keys(watch).length : ''}`], ['map', 'Landscape'], ['cmp', 'Compare venues']].map(([k, t]) => b(pref.tab === k, `data-tab="${k}"`, t)).join('');
    const hasSort = pref.tab === 'markets';
    ctl.innerHTML = `<input id="q" value="${esc(pref.query)}" placeholder="Search markets…" style="flex:1;min-width:110px;padding:5px 9px;border-radius:7px;border:1px solid var(--g);background:var(--s);color:inherit">
      ${hasSort ? `<select id="sort" style="padding:4px 6px;border-radius:6px;border:1px solid var(--g);background:var(--s);color:inherit;font-size:12px">${[['volume24hr', '24h volume'], ['volume', 'Total volume'], ['liquidity', 'Liquidity'], ['move', '24h move'], ['ends', 'Ending soon']].map(([k, t]) => `<option value="${k}" ${pref.sort === k ? 'selected' : ''}>${t}</option>`).join('')}</select>` : ''}
      ${[[0, 'Any date'], [7, '≤ 7d'], [30, '≤ 30d']].map(([k, t]) => b(pref.win === k, `data-win="${k}"`, t)).join('')}`;
    ctl.style.display = pref.tab === 'map' || pref.tab === 'watch' || pref.tab === 'cmp' ? 'none' : 'flex';
  }
  function paintAge() {
    const age = snapAt ? Math.round((Date.now() - snapAt) / 1000) : null;
    const bad = errs.trend || errs.soon, stale = (age != null && age > STALE_AFTER) || (bad && !snapAt);
    ageEl.innerHTML = `<span style="width:8px;height:8px;border-radius:50%;background:${busy ? C().accent : stale ? '#c0392b' : bad ? '#f59e0b' : '#27ae60'}" title="${bad ? esc(errs.trend || errs.soon) : ''}"></span>
      <span class="muted">${age == null ? 'no data' : age < 90 ? age + 's ago' : Math.round(age / 60) + ' min ago'}${busy ? ' · refreshing' : ' · next ' + nextIn + 's'}</span>
      ${stale ? '<b style="color:#c0392b;font-size:10px">STALE</b>' : ''}<button class="btn" data-refresh style="padding:1px 7px">↻</button>`;
    const partial = (errs.trend || errs.soon) && snapAt;
    statusEl.style.display = partial ? 'block' : 'none';
    statusEl.style.color = '#f59e0b';
    statusEl.textContent = partial ? `Partial data — ${errs.trend ? 'trending feed: ' + errs.trend : ''}${errs.trend && errs.soon ? '; ' : ''}${errs.soon ? 'closing-soon feed: ' + errs.soon : ''}. Showing the other feed.` : '';
  }
  function paint() {
    theme(); paintCtl();
    body.innerHTML = { markets: viewMarkets, soon: viewSoon, watch: viewWatch, map: viewMap, cmp: viewCmp }[pref.tab]();
  }

  root.addEventListener('click', e => {
    const t = e.target.closest && e.target.closest('[data-tab],[data-win],[data-watch],[data-sel],[data-refresh]');
    if (!t) return;
    if (t.dataset.tab) { save({ tab: t.dataset.tab }); paint(); if (t.dataset.tab === 'cmp' && (!cmpState.at || Date.now() - cmpState.at > 90000)) loadCmp(); }
    else if (t.dataset.win !== undefined) { save({ win: Number(t.dataset.win) }); paint(); }
    else if (t.dataset.refresh !== undefined) load();
    else if (t.dataset.watch) toggleWatch(t.dataset.watch);
    else if (t.dataset.sel) {
      const id = t.dataset.sel, m = byId(id), same = pref.sel === id;
      save({ sel: same ? '' : id }); paint();
      if (m && !same && ctx.emit) { try { ctx.emit('market', { id, question: m.q, outcome: m.lead.label, probability: m.lead.p, endsAt: m.end }); } catch {} }
    }
  });
  root.addEventListener('change', e => { if (e.target.id === 'sort') { save({ sort: e.target.value }); paint(); } });
  root.addEventListener('input', e => { if (e.target.id === 'q') { save({ query: e.target.value }); const p = body; p.innerHTML = { markets: viewMarkets, soon: viewSoon, watch: viewWatch, map: viewMap, cmp: viewCmp }[pref.tab](); } });

  const tick = setInterval(() => { nextIn = Math.max(0, nextIn - 1); paintAge(); if (nextIn === 0 && !busy) load(); }, 1000);
  ctx.onCleanup(() => clearInterval(tick));
  if (ctx.onResume) ctx.onResume(() => load());
  if (ctx.onThemeChange) ctx.onThemeChange(() => { paintAge(); paint(); });
  theme(); paintAge(); paint();
  await load();
}
