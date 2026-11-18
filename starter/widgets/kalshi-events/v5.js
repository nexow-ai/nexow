export async function render(ctx) {
  const C = ctx.theme.colors;
  const dark = ctx.theme.dark;
  const REFRESH_MS = 45_000;
  const PAGES = 3;
  const BASE = 'https://api.elections.kalshi.com/trade-api/v2';
  const CATEGORIES = ['economics', 'politics', 'crypto', 'weather'];
  const RANGES = { '1d': 86400, '7d': 7 * 86400, '30d': 30 * 86400 };
  const emit = (n, p) => { try { if (typeof ctx.emit === 'function') ctx.emit(n, p); } catch (e) {} };
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  // ── persisted prefs (ctx.state) ──────────────────────────────────────────
  const S0 = ctx.state || {};
  const pref = {
    tab: ['all', 'movers', 'closing', 'pinned'].includes(S0.tab) ? S0.tab : 'all',
    search: typeof S0.search === 'string' ? S0.search : '',
    categories: Array.isArray(S0.categories) ? S0.categories : [],
    sort: ['volume', 'move', 'close', 'prob'].includes(S0.sort) ? S0.sort : 'volume',
    bin: Number.isInteger(S0.bin) ? S0.bin : null,
    range: RANGES[S0.range] ? S0.range : '7d',
    pins: Array.isArray(S0.pins) ? S0.pins.slice(0, 100) : [],
    selected: S0.selectedTicker || S0.selected || null,
    collapsed: S0.collapsed && typeof S0.collapsed === 'object' ? S0.collapsed : {},
    limit: Number.isInteger(S0.limit) ? S0.limit : 8,
  };
  const save = (patch) => { Object.assign(pref, patch); try { ctx.setState(patch); } catch (e) {} };

  // ── runtime state ────────────────────────────────────────────────────────
  let markets = [];
  let lastOk = 0;          // epoch ms of last fully/partly successful fetch
  let lastErr = '';        // message of the last failed refresh
  let pageErrors = 0;
  let loading = true;
  let fetching = false;
  let detail = { ticker: null, sticks: [], err: '', loading: false, hover: null };
  const history = new Map(); // ticker -> last yes% seen across refreshes (session sparkline)

  // ── layout ───────────────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
    .kx{font-family:system-ui,sans-serif;background:${C.background};color:${C.text};display:flex;flex-direction:column;height:100%;overflow:hidden;font-size:13px}
    .kx *{box-sizing:border-box}
    .kx button{font:inherit;color:inherit;cursor:pointer}
    .kx-top{display:flex;flex-wrap:wrap;gap:6px;padding:8px 10px;border-bottom:1px solid ${C.grid};align-items:center}
    .kx-in{flex:1;min-width:110px;padding:5px 9px;border-radius:6px;border:1px solid ${C.grid};background:transparent;color:${C.text};outline:none}
    .kx-chip{padding:3px 9px;border-radius:12px;border:1px solid ${C.grid};background:transparent;font-size:12px}
    .kx-chip.on{border-color:${C.accent};background:${C.accent}22;color:${C.accent}}
    .kx-tabs{display:flex;gap:2px;padding:0 10px;border-bottom:1px solid ${C.grid}}
    .kx-tab{padding:7px 10px;background:none;border:none;border-bottom:2px solid transparent;opacity:.7}
    .kx-tab.on{border-bottom-color:${C.accent};opacity:1;font-weight:600}
    .kx-body{display:flex;flex:1;min-height:0}
    .kx-list{flex:1;overflow-y:auto;padding:6px 8px;min-width:0}
    .kx-side{width:330px;flex-shrink:0;border-left:1px solid ${C.grid};overflow-y:auto;padding:10px}
    @media (max-width:640px){.kx-body{flex-direction:column}.kx-side{width:auto;border-left:none;border-top:1px solid ${C.grid};max-height:55%}}
    .kx-row{display:grid;grid-template-columns:18px 1fr 48px 66px 56px;gap:6px;align-items:center;padding:7px 8px;border-top:1px solid ${C.grid}55;cursor:pointer}
    .kx-row:hover{background:${C.accent}12}.kx-row.sel{background:${C.accent}22}
    .kx-star{background:none;border:none;font-size:14px;line-height:1;padding:0;opacity:.5}.kx-star.on{opacity:1;color:#f5b301}
    .kx-card{margin-bottom:8px;border:1px solid ${C.grid};border-radius:10px;overflow:hidden}
    .kx-ch{display:flex;gap:8px;align-items:center;padding:7px 10px;background:${C.grid}22;cursor:pointer}
    .kx-dim{opacity:.6}.kx-sm{font-size:11px}
    .kx-msg{padding:28px 14px;text-align:center;opacity:.75;line-height:1.5}
    .kx-more{width:100%;margin-top:6px;padding:7px;background:none;border:1px dashed ${C.grid};border-radius:8px}
    .kx-bar{height:3px;background:${C.grid}55;border-radius:2px;margin-top:3px}.kx-bar>i{display:block;height:100%;background:${C.accent};border-radius:2px}
    .kx-warn{color:#e8a317}
    .kx-stat{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin:8px 0}.kx-stat div{background:${C.grid}22;border-radius:6px;padding:5px 8px}
  `;
  document.head.appendChild(style);
  ctx.mount.innerHTML = '';
  const root = document.createElement('div');
  root.className = 'kx';
  root.innerHTML = `
    <div class="kx-top">
      <input class="kx-in" type="search" placeholder="Search events or markets…" aria-label="Search markets">
      <span data-cats style="display:flex;gap:4px;flex-wrap:wrap"></span>
      <select data-sort class="kx-in" style="flex:0 0 auto;min-width:0" aria-label="Sort">
        <option value="volume">Volume</option><option value="move">Biggest move</option>
        <option value="close">Closing soonest</option><option value="prob">Probability</option></select>
      <span data-fresh class="kx-sm" style="margin-left:auto;white-space:nowrap"></span>
    </div>
    <div class="kx-tabs" data-tabs></div>
    <div class="kx-body"><div class="kx-list" data-list></div><div class="kx-side" data-side hidden></div></div>`;
  ctx.mount.appendChild(root);
  const $ = (s) => root.querySelector(s);
  const input = $('.kx-in'), sortSel = $('[data-sort]'), listEl = $('[data-list]'), sideEl = $('[data-side]'), freshEl = $('[data-fresh]');
  input.value = pref.search; sortSel.value = pref.sort;

  // ── formatting ───────────────────────────────────────────────────────────
  const num = (v) => { const n = typeof v === 'string' ? parseFloat(v) : v; return Number.isFinite(n) ? n : null; };
  // Kalshi quotes cents on the legacy fields and dollar strings on *_dollars; normalise to cents.
  const cents = (m, f) => { const c = num(m[f]); if (c !== null) return c; const d = num(m[f + '_dollars']); return d === null ? null : d * 100; };
  const fmtVol = (v) => v >= 1e6 ? '$' + (v / 1e6).toFixed(1) + 'M' : v >= 1e3 ? '$' + (v / 1e3).toFixed(0) + 'K' : '$' + Math.round(v || 0);
  const fmtMove = (m) => (m > 0 ? '+' : '') + m.toFixed(0) + ' pp';
  const mvColor = (m) => m > 0 ? C.up : m < 0 ? C.down : C.text;
  const fmtDate = (iso) => iso ? new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' }) : '—';
  const until = (iso) => {
    if (!iso) return '';
    const ms = new Date(iso).getTime() - Date.now();
    if (ms <= 0) return 'closing';
    const h = ms / 3.6e6;
    return h < 24 ? Math.max(1, Math.round(h)) + 'h' : Math.round(h / 24) + 'd';
  };

  function candleClose(c) {
    const d = num(c.price && c.price.close_dollars);
    return num(c.price && c.price.close) ?? num(c.yes && c.yes.close) ?? (d === null ? null : d * 100) ?? num(c.yes_bid && c.yes_bid.close) ?? num(c.close);
  }

  // ── data: events, page-by-page so one bad page does not drop the rest ───
  async function fetchMarkets() {
    if (fetching) return;
    fetching = true;
    const all = [];
    let cursor = null, ok = 0, bad = 0, firstErr = '';
    for (let p = 0; p < PAGES; p++) {
      try {
        let url = BASE + '/events?with_nested_markets=true&limit=200&status=open';
        if (cursor) url += '&cursor=' + encodeURIComponent(cursor);
        const resp = await ctx.data.http({ url, cacheSeconds: 40 });
        if (!resp || resp.status !== 200) throw new Error('HTTP ' + (resp && resp.status));
        const events = Array.isArray(resp.data && resp.data.events) ? resp.data.events : [];
        for (const ev of events) {
          const series = ev.series_ticker || ev.event_ticker || '—';
          for (const m of (ev.markets || [])) {
            if (!m || !m.ticker || (m.status && m.status !== 'open' && m.status !== 'active')) continue;
            const yes = cents(m, 'yes_bid') ?? cents(m, 'last_price') ?? 0;
            const ask = cents(m, 'yes_ask');
            const prev = cents(m, 'previous_price') ?? cents(m, 'open_price') ?? yes;
            const vol = num(m.volume_24h) ?? num(m.volume) ?? 0;
            all.push({
              ticker: m.ticker, title: m.title || m.subtitle || m.ticker,
              sub: m.yes_sub_title || m.subtitle || '',
              series, seriesTitle: ev.title || series,
              category: String(ev.category || '').toLowerCase(),
              yes, ask, spread: ask !== null ? Math.max(0, ask - yes) : null,
              move: yes - prev, vol, oi: num(m.open_interest) ?? null,
              closeDate: m.close_time || m.expiration_time || ev.close_time || null,
              noTrades: !(num(m.volume) > 0) && !(vol > 0),
            });
          }
        }
        ok++;
        cursor = resp.data && resp.data.cursor;
        if (!cursor) break;
      } catch (e) { bad++; firstErr = firstErr || (e && e.message) || 'request failed'; break; }
    }
    fetching = false; loading = false;
    pageErrors = bad;
    if (ok > 0 && all.length) {
      markets = all; lastOk = Date.now(); lastErr = bad ? 'some pages failed: ' + firstErr : '';
      for (const m of all) history.set(m.ticker, [...(history.get(m.ticker) || []).slice(-29), m.yes]);
    } else if (ok > 0) { markets = []; lastOk = Date.now(); lastErr = ''; }
    else lastErr = firstErr || 'no response';
    paint();
    if (pref.selected && detail.ticker !== pref.selected) openDetail(pref.selected);
  }

  // ── derived views ────────────────────────────────────────────────────────
  function visible() {
    const q = pref.search.trim().toLowerCase();
    let a = markets.filter(m => {
      if (pref.categories.length && !pref.categories.some(c => m.category.includes(c))) return false;
      if (pref.bin !== null && (m.noTrades || Math.min(9, Math.floor(m.yes / 10)) !== pref.bin)) return false;
      if (q && !(m.title + ' ' + m.seriesTitle + ' ' + m.category + ' ' + m.sub).toLowerCase().includes(q)) return false;
      return true;
    });
    if (pref.tab === 'pinned') a = a.filter(m => pref.pins.includes(m.ticker));
    if (pref.tab === 'closing') a = a.filter(m => m.closeDate && new Date(m.closeDate) > Date.now() && new Date(m.closeDate) < Date.now() + 14 * 864e5);
    const by = pref.tab === 'movers' ? 'move' : pref.tab === 'closing' ? 'close' : pref.sort;
    const key = { volume: m => -m.vol, move: m => -Math.abs(m.move), close: m => m.closeDate ? new Date(m.closeDate).getTime() : Infinity, prob: m => -m.yes }[by];
    return a.sort((x, y) => key(x) - key(y));
  }

  // ── SVG pieces ───────────────────────────────────────────────────────────
  // Where the open book sits: how many markets are priced in each 10-point band.
  function distSvg(list) {
    const bins = new Array(10).fill(0);
    for (const m of list) if (!m.noTrades) bins[Math.min(9, Math.floor(m.yes / 10))]++;
    const mx = Math.max(1, ...bins), W = 300, H = 46, bw = W / 10;
    const bars = bins.map((n, i) => {
      const h = Math.max(n ? 2 : 0, (n / mx) * 30), on = pref.bin === i;
      return `<g data-bin="${i}" style="cursor:pointer"><rect x="${i * bw}" y="0" width="${bw}" height="${H}" fill="transparent"/>
        <rect x="${i * bw + 2}" y="${34 - h}" width="${bw - 4}" height="${h}" rx="2" fill="${on ? C.accent : C.accent + '77'}"/>
        <text x="${i * bw + bw / 2}" y="44" font-size="8" text-anchor="middle" fill="${C.text}" opacity=".6">${i * 10}</text>
        ${n ? `<text x="${i * bw + bw / 2}" y="${31 - h}" font-size="8" text-anchor="middle" fill="${C.text}">${n}</text>` : ''}</g>`;
    }).join('');
    return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Markets by implied probability">${bars}</svg>`;
  }
  function sparkSvg(vals, w = 40, h = 14) {
    if (!vals || vals.length < 2) return '';
    const lo = Math.min(...vals), hi = Math.max(...vals), r = hi - lo || 1;
    const pts = vals.map((v, i) => `${(i / (vals.length - 1)) * w},${h - 1 - ((v - lo) / r) * (h - 2)}`).join(' ');
    return `<svg width="${w}" height="${h}" style="vertical-align:middle"><polyline points="${pts}" fill="none" stroke="${C.accent}" stroke-width="1.2"/></svg>`;
  }
  // Closing timeline: next 14 days, one dot per market, height = probability.
  function timelineSvg(list) {
    const W = 600, H = 120, now = Date.now(), span = 14 * 864e5;
    const dots = list.filter(m => m.closeDate).slice(0, 250).map(m => {
      const x = 10 + ((new Date(m.closeDate).getTime() - now) / span) * (W - 20);
      if (x < 10 || x > W - 10) return '';
      const sel = m.ticker === pref.selected;
      return `<circle data-tk="${esc(m.ticker)}" cx="${x.toFixed(1)}" cy="${(100 - m.yes * 0.9).toFixed(1)}" r="${sel ? 5 : 3}" fill="${sel ? C.accent : C.accent + '99'}" stroke="${C.background}" style="cursor:pointer"><title>${esc(m.title)} · ${m.yes}% · closes ${fmtDate(m.closeDate)}</title></circle>`;
    }).join('');
    const ticks = [0, 2, 4, 6, 8, 10, 12, 14].map(d => `<text x="${10 + (d / 14) * (W - 20)}" y="116" font-size="9" text-anchor="middle" fill="${C.text}" opacity=".6">${d ? '+' + d + 'd' : 'now'}</text>`).join('');
    const grid = [0, 50, 100].map(p => `<line x1="10" x2="${W - 10}" y1="${100 - p * 0.9}" y2="${100 - p * 0.9}" stroke="${C.grid}" stroke-dasharray="3 3"/><text x="0" y="${103 - p * 0.9}" font-size="8" fill="${C.text}" opacity=".6">${p}</text>`).join('');
    return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Markets closing in the next 14 days">${grid}${dots}${ticks}</svg>`;
  }

  // ── painting ─────────────────────────────────────────────────────────────
  function paintChrome() {
    $('[data-cats]').innerHTML = CATEGORIES.map(c => `<button class="kx-chip${pref.categories.includes(c) ? ' on' : ''}" data-cat="${c}">${c[0].toUpperCase() + c.slice(1)}</button>`).join('');
    const tabs = [['all', 'All'], ['movers', 'Movers'], ['closing', 'Closing soon'], ['pinned', `★ Watchlist${pref.pins.length ? ' (' + pref.pins.length + ')' : ''}`]];
    $('[data-tabs]').innerHTML = tabs.map(([k, l]) => `<button class="kx-tab${pref.tab === k ? ' on' : ''}" data-tab="${k}">${l}</button>`).join('');
  }
  function paintFresh() {
    if (!lastOk) { freshEl.textContent = lastErr ? 'offline' : 'loading…'; return; }
    const age = Math.round((Date.now() - lastOk) / 1000);
    const stale = age > REFRESH_MS / 1000 * 2.2 || lastErr;
    freshEl.className = 'kx-sm' + (stale ? ' kx-warn' : ' kx-dim');
    freshEl.textContent = (stale ? '⚠ ' : '● ') + (age < 60 ? age + 's' : Math.round(age / 60) + 'm') + ' ago' + (lastErr ? ' · refresh failed' : '');
    freshEl.title = lastErr ? 'Showing last good data. ' + lastErr : 'Refreshes every ' + REFRESH_MS / 1000 + 's';
  }
  function row(m) {
    const pinned = pref.pins.includes(m.ticker);
    const h = history.get(m.ticker);
    return `<div class="kx-row${m.ticker === pref.selected ? ' sel' : ''}" data-tk="${esc(m.ticker)}">
      <button class="kx-star${pinned ? ' on' : ''}" data-pin="${esc(m.ticker)}" aria-label="${pinned ? 'Unpin' : 'Pin'}" aria-pressed="${pinned}">${pinned ? '★' : '☆'}</button>
      <div style="min-width:0"><div style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis${m.noTrades ? ';opacity:.55' : ''}" title="${esc(m.title)}">${esc(m.title)}${m.sub && m.sub !== m.title ? ` <span class="kx-dim kx-sm">${esc(m.sub)}</span>` : ''}</div>
        <div class="kx-bar"><i style="width:${Math.min(100, Math.max(0, m.yes))}%"></i></div></div>
      <div style="text-align:right;font-weight:600">${m.noTrades ? '—' : m.yes + '%'}</div>
      <div style="text-align:right;color:${mvColor(m.move)}" class="kx-sm">${m.noTrades ? 'no trades' : fmtMove(m.move)} ${sparkSvg(h, 28, 12)}</div>
      <div style="text-align:right" class="kx-sm kx-dim">${pref.sort === 'close' || pref.tab === 'closing' ? until(m.closeDate) : fmtVol(m.vol)}</div></div>`;
  }
  function paintList() {
    const list = visible();
    if (loading) { listEl.innerHTML = '<div class="kx-msg">Fetching Kalshi markets…</div>'; return; }
    if (!markets.length) {
      listEl.innerHTML = `<div class="kx-msg">${lastErr ? 'Could not reach Kalshi (' + esc(lastErr) + '). It will retry automatically; nothing is lost.' : 'No open markets found right now.'}<br><button class="kx-chip" data-retry style="margin-top:10px">Retry now</button></div>`;
      return;
    }
    let html = '';
    if (pref.tab === 'all' || pref.tab === 'movers') {
      html += `<div class="kx-sm kx-dim" style="margin:2px 2px 0">Implied probability of open markets${pref.bin !== null ? ` · filtering ${pref.bin * 10}–${pref.bin * 10 + 10}% <a href="#" data-clearbin>clear</a>` : ' · tap a band to filter'}</div>${distSvg(markets.filter(m => pref.categories.length === 0 || pref.categories.some(c => m.category.includes(c))))}`;
    }
    if (pref.tab === 'closing') html += `<div class="kx-sm kx-dim" style="margin:2px">Closing in the next 14 days — height is probability</div>${timelineSvg(list)}`;
    if (!list.length) {
      html += `<div class="kx-msg">${pref.tab === 'pinned' ? 'Nothing pinned yet. Tap ☆ on a market to watch it here.' : 'No markets match this search or filter. Try clearing a category or the probability band.'}</div>`;
      listEl.innerHTML = html; return;
    }
    html += `<div class="kx-sm kx-dim" style="padding:4px 2px">${list.length.toLocaleString()} market${list.length === 1 ? '' : 's'}</div>`;
    if (pref.tab === 'all') {
      const groups = new Map();
      for (const m of list) { if (!groups.has(m.series)) groups.set(m.series, { title: m.seriesTitle, ticker: m.series, items: [] }); groups.get(m.series).items.push(m); }
      const gl = [...groups.values()];
      const shown = gl.slice(0, pref.limit);
      for (const g of shown) {
        const col = pref.collapsed[g.ticker];
        html += `<div class="kx-card"><div class="kx-ch" data-group="${esc(g.ticker)}"><b style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(g.title)}</b><span class="kx-sm kx-dim">${g.items.length} · ${fmtVol(g.items.reduce((s, m) => s + m.vol, 0))}</span><span class="kx-sm">${col ? '▶' : '▼'}</span></div>${col ? '' : g.items.slice(0, 6).map(row).join('')}${!col && g.items.length > 6 ? `<div class="kx-sm kx-dim" style="padding:5px 10px">+${g.items.length - 6} more — search to narrow</div>` : ''}</div>`;
      }
      if (gl.length > shown.length) html += `<button class="kx-more" data-more>Show ${gl.length - shown.length} more events…</button>`;
    } else html += list.slice(0, 60).map(row).join('');
    const top = listEl.scrollTop;
    listEl.innerHTML = html; listEl.scrollTop = top;
  }
  function paint() { paintChrome(); paintFresh(); paintList(); paintSide(); }

  // ── detail pane: price history chart for the selected market ────────────
  async function openDetail(ticker) {
    const m = markets.find(x => x.ticker === ticker);
    detail = { ticker, sticks: [], err: '', loading: true, hover: null };
    paintSide();
    try {
      const now = Math.floor(Date.now() / 1000), span = RANGES[pref.range];
      const period = span <= 86400 ? 60 : span <= 7 * 86400 ? 60 : 1440;
      const url = `${BASE}/markets/${encodeURIComponent(ticker)}/candlesticks?start_ts=${now - span}&end_ts=${now}&period_interval=${period}`;
      const r = await ctx.data.http({ url, cacheSeconds: 60 });
      if (detail.ticker !== ticker) return; // selection moved on
      if (!r || r.status !== 200) throw new Error('HTTP ' + (r && r.status));
      const raw = (r.data && (r.data.candlesticks || r.data.candles)) || [];
      detail.sticks = raw.map(c => ({
        t: c.end_period_ts || c.ts || 0,
        v: candleClose(c),
        vol: num(c.volume) ?? 0,
      })).filter(c => c.v !== null && c.t);
    } catch (e) { if (detail.ticker === ticker) detail.err = (e && e.message) || 'failed'; }
    if (detail.ticker === ticker) { detail.loading = false; paintSide(); }
  }
  function chartSvg(m) {
    const pts = detail.sticks;
    const W = 310, H = 170, L = 28, R = 8, T = 8, B = 22;
    if (pts.length < 2) return '';
    const vs = pts.map(p => p.v);
    const lo = Math.max(0, Math.floor((Math.min(...vs) - 4) / 5) * 5), hi = Math.min(100, Math.ceil((Math.max(...vs) + 4) / 5) * 5);
    const t0 = pts[0].t, t1 = pts[pts.length - 1].t || t0 + 1;
    const x = t => L + ((t - t0) / (t1 - t0 || 1)) * (W - L - R), y = v => T + (1 - (v - lo) / (hi - lo || 1)) * (H - T - B - 26);
    const mv = Math.max(1, ...pts.map(p => p.vol));
    const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
    const area = `${line}L${x(t1)},${H - B - 26}L${x(t0)},${H - B - 26}Z`;
    const grid = [0, 1, 2, 3].map(i => { const v = lo + (hi - lo) * i / 3; return `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="${C.grid}" opacity=".5"/><text x="${L - 3}" y="${y(v) + 3}" font-size="8" text-anchor="end" fill="${C.text}" opacity=".6">${Math.round(v)}%</text>`; }).join('');
    const xl = [0, 0.5, 1].map(f => { const t = t0 + (t1 - t0) * f; return `<text x="${x(t)}" y="${H - 4}" font-size="8" text-anchor="${f === 0 ? 'start' : f === 1 ? 'end' : 'middle'}" fill="${C.text}" opacity=".6">${new Date(t * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' })}</text>`; }).join('');
    const vbars = pts.map(p => { const h = (p.vol / mv) * 20; return `<rect x="${x(p.t) - 1}" y="${H - B - h}" width="2" height="${h}" fill="${C.accent}" opacity=".35"/>`; }).join('');
    const hv = detail.hover !== null ? pts[detail.hover] : null;
    const cross = hv ? `<line x1="${x(hv.t)}" x2="${x(hv.t)}" y1="${T}" y2="${H - B}" stroke="${C.text}" opacity=".4"/><circle cx="${x(hv.t)}" cy="${y(hv.v)}" r="3.5" fill="${C.accent}"/>` : '';
    const last = pts[pts.length - 1];
    return `<svg data-chart viewBox="0 0 ${W} ${H}" width="100%" style="touch-action:none" role="img" aria-label="Yes price history">
      ${grid}<path d="${area}" fill="${C.accent}" opacity=".15"/><path d="${line}" fill="none" stroke="${C.accent}" stroke-width="1.6" stroke-linejoin="round"/>${vbars}${xl}${cross}
      <circle cx="${x(last.t)}" cy="${y(last.v)}" r="3" fill="${C.accent}"/>
      ${hv ? `<text x="${Math.min(W - 70, Math.max(L, x(hv.t) - 30))}" y="${T + 8}" font-size="10" font-weight="700" fill="${C.text}">${hv.v.toFixed(0)}% · ${new Date(hv.t * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</text>` : ''}</svg>`;
  }
  function paintSide() {
    const m = markets.find(x => x.ticker === pref.selected);
    if (!pref.selected || !m) { sideEl.hidden = true; return; }
    sideEl.hidden = false;
    const pinned = pref.pins.includes(m.ticker);
    const sticks = detail.sticks;
    const change = sticks.length > 1 ? sticks[sticks.length - 1].v - sticks[0].v : null;
    let chart;
    if (detail.loading) chart = '<div class="kx-msg">Loading price history…</div>';
    else if (detail.err) chart = `<div class="kx-msg">Could not load the price history (${esc(detail.err)}). The list above is unaffected. <br><button class="kx-chip" data-redetail style="margin-top:8px">Retry</button></div>`;
    else if (sticks.length < 2) chart = '<div class="kx-msg">No price history for this window — the market has not traded enough. Try a longer range.</div>';
    else chart = chartSvg(m);
    sideEl.innerHTML = `
      <div style="display:flex;gap:8px;align-items:flex-start"><div style="flex:1;font-weight:600;line-height:1.35">${esc(m.title)}</div>
        <button class="kx-star${pinned ? ' on' : ''}" data-pin="${esc(m.ticker)}" style="font-size:18px">${pinned ? '★' : '☆'}</button>
        <button class="kx-star" data-close style="font-size:16px" aria-label="Close">✕</button></div>
      <div class="kx-sm kx-dim">${esc(m.seriesTitle)} · closes ${fmtDate(m.closeDate)} (${until(m.closeDate)})</div>
      <div style="font-size:28px;font-weight:700;margin:6px 0;color:${C.accent}">${m.noTrades ? '—' : m.yes + '%'} <span class="kx-sm" style="color:${mvColor(m.move)}">${m.noTrades ? '' : fmtMove(m.move) + ' vs prev'}</span></div>
      <div style="display:flex;gap:4px;margin-bottom:6px">${Object.keys(RANGES).map(r => `<button class="kx-chip${pref.range === r ? ' on' : ''}" data-range="${r}">${r}</button>`).join('')}
        ${change !== null ? `<span class="kx-sm" style="margin-left:auto;color:${mvColor(change)}">${fmtMove(change)} over ${pref.range}</span>` : ''}</div>
      ${chart}
      <div class="kx-stat"><div><div class="kx-sm kx-dim">24h volume</div>${fmtVol(m.vol)}</div><div><div class="kx-sm kx-dim">Open interest</div>${m.oi === null ? '—' : m.oi.toLocaleString()}</div>
        <div><div class="kx-sm kx-dim">Yes bid / ask</div>${m.yes}¢ / ${m.ask === null ? '—' : m.ask + '¢'}</div><div><div class="kx-sm kx-dim">Spread</div>${m.spread === null ? '—' : m.spread + '¢'}</div></div>`;
  }

  // ── events ───────────────────────────────────────────────────────────────
  function select(ticker) {
    const m = markets.find(x => x.ticker === ticker);
    if (pref.selected === ticker) { save({ selected: null, selectedTicker: null }); detail.ticker = null; paint(); return; }
    save({ selected: ticker, selectedTicker: ticker });
    if (m) emit('market', { ticker: m.ticker, title: m.title, yesPct: m.yes, series: m.series });
    paintList(); openDetail(ticker);
  }
  root.addEventListener('click', (e) => {
    const t = e.target.closest('[data-pin],[data-cat],[data-tab],[data-range],[data-group],[data-more],[data-clearbin],[data-retry],[data-redetail],[data-close],[data-bin],[data-tk]');
    if (!t) return;
    const d = t.dataset;
    if (d.pin !== undefined) { e.stopPropagation(); const p = pref.pins.includes(d.pin) ? pref.pins.filter(x => x !== d.pin) : [...pref.pins, d.pin]; save({ pins: p }); paint(); return; }
    if (d.cat) { save({ categories: pref.categories.includes(d.cat) ? pref.categories.filter(c => c !== d.cat) : [...pref.categories, d.cat], limit: 8 }); paint(); return; }
    if (d.tab) { save({ tab: d.tab }); paint(); return; }
    if (d.range) { save({ range: d.range }); openDetail(pref.selected); return; }
    if (d.group !== undefined) { save({ collapsed: { ...pref.collapsed, [d.group]: !pref.collapsed[d.group] } }); paintList(); return; }
    if (d.more !== undefined) { save({ limit: 9999 }); paintList(); return; }
    if (d.clearbin !== undefined) { e.preventDefault(); save({ bin: null }); paintList(); return; }
    if (d.retry !== undefined) { loading = true; paintList(); fetchMarkets(); return; }
    if (d.redetail !== undefined) { openDetail(pref.selected); return; }
    if (d.close !== undefined) { select(pref.selected); return; }
    if (d.bin !== undefined || t.closest('[data-bin]')) { const b = +(t.closest('[data-bin]').dataset.bin); save({ bin: pref.bin === b ? null : b }); paintList(); return; }
    if (d.tk) select(d.tk);
  });
  sideEl.addEventListener('pointermove', (e) => {
    const svg = e.target.closest && e.target.closest('[data-chart]');
    if (!svg || detail.sticks.length < 2) return;
    const r = svg.getBoundingClientRect(), f = (e.clientX - r.left) / (r.width || 1) * 310;
    const frac = Math.min(1, Math.max(0, (f - 28) / (310 - 36)));
    const idx = Math.round(frac * (detail.sticks.length - 1));
    if (idx !== detail.hover) { detail.hover = idx; const m = markets.find(x => x.ticker === pref.selected); const holder = svg.parentNode; const tmp = document.createElement('div'); tmp.innerHTML = chartSvg(m); holder.replaceChild(tmp.firstChild, svg); }
  });
  sideEl.addEventListener('pointerleave', () => { if (detail.hover !== null) { detail.hover = null; paintSide(); } });
  let st = null;
  input.addEventListener('input', () => { clearTimeout(st); st = setTimeout(() => { save({ search: input.value, limit: 8 }); paintList(); }, 200); });
  sortSel.addEventListener('change', () => { save({ sort: sortSel.value }); paintList(); });
  ctx.onCleanup(() => { clearTimeout(st); style.remove(); });

  // ── boot + auto-refresh ──────────────────────────────────────────────────
  paint();
  await fetchMarkets();
  const refresh = setInterval(fetchMarkets, REFRESH_MS);
  const tick = setInterval(paintFresh, 1000);
  ctx.onCleanup(() => { clearInterval(refresh); clearInterval(tick); });
  try { const off = ctx.onResume(() => fetchMarkets()); if (typeof off === 'function') ctx.onCleanup(off); } catch (e) {}
  try { const off = ctx.on && ctx.on('symbol', (p) => { const q = String((p && (p.symbol || p.query)) || p || '').trim(); if (q) { input.value = q; save({ search: q }); paintList(); } }); if (typeof off === 'function') ctx.onCleanup(off); } catch (e) {}
}
