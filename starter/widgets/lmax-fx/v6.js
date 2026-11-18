// LMAX FX desk: live tape with sparklines, SVG candles built from ticks, spread
// monitor, return-correlation heatmap, session clock and price alerts.
const BASE = 'https://public-data-api.london-demo.lmax.com';
const ALL_DEFAULT = ['eur-usd', 'usd-jpy', 'xau-usd', 'xti-usd', 'uk100'];
const TICK_CAP = 1500;
const SPARK_N = 48;
const SPREAD_CAP = 300;
const STALE_WARN_S = 20;
const STALE_DEAD_S = 90;
const TF = { '1m': 60, '5m': 300 };
// Session windows in UTC hours (start, end), wrapping past midnight where end < start.
const SESSIONS = [
  { name: 'Sydney', s: 21, e: 6 },
  { name: 'Tokyo', s: 0, e: 9 },
  { name: 'London', s: 7, e: 16 },
  { name: 'New York', s: 12, e: 21 },
];

const label = (id) => id.toUpperCase().replace('-', '/');
const pipSize = (id) => id === 'usd-jpy' ? 0.01 : id === 'xau-usd' ? 0.1 : id === 'xti-usd' ? 0.01 : id === 'uk100' ? 1 : 0.0001;
const decimals = (id) => id === 'usd-jpy' ? 3 : id === 'xau-usd' ? 2 : id === 'xti-usd' ? 3 : id === 'uk100' ? 1 : 5;
const fmtPrice = (id, p) => (p === undefined || p === null || !isFinite(p)) ? '—' : p.toFixed(decimals(id));
const fmtPips = (id, s) => (s === undefined || s === null || !isFinite(s)) ? '—' : (s / pipSize(id)).toFixed(1);
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fmtAge = (s) => s < 60 ? Math.round(s) + 's' : s < 3600 ? Math.round(s / 60) + 'm' : Math.round(s / 3600) + 'h';
const fmtCountdown = (ms) => {
  if (ms <= 0) return 'any moment';
  const d = Math.floor(ms / 864e5), h = Math.floor((ms % 864e5) / 36e5), m = Math.floor((ms % 36e5) / 6e4), s = Math.floor((ms % 6e4) / 1e3);
  return d > 0 ? `${d}d ${h}h ${m}m` : h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m ${s}s` : `${s}s`;
};
const fmtTime = (ts) => ts ? new Date(ts).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
const sessionOpenNow = (s, h) => s.s < s.e ? h >= s.s && h < s.e : h >= s.s || h < s.e;

// Next conventional FX week open: Sunday 21:00 UTC.
function nextSessionOpen(from) {
  const d = new Date(from), day = d.getUTCDay(), mins = d.getUTCHours() * 60 + d.getUTCMinutes();
  const closed = day === 6 || (day === 5 && mins >= 21 * 60) || (day === 0 && mins < 21 * 60);
  if (!closed) return new Date(from.getTime() + 36e5);
  const t = new Date(d); t.setUTCDate(d.getUTCDate() + ((7 - day) % 7)); t.setUTCHours(21, 0, 0, 0);
  return t;
}

export async function render(ctx) {
  const C = ctx.theme.colors;
  const dark = ctx.theme.dark;
  const emit = (n, p) => { try { if (typeof ctx.emit === 'function') ctx.emit(n, p); } catch (e) {} };
  const sget = async (k) => { try { const r = await ctx.store.get(k); return r ? r.value : undefined; } catch (e) { return undefined; } };
  const sput = (k, v) => { try { Promise.resolve(ctx.store.put(k, v)).catch(() => {}); } catch (e) {} };

  // ── restore ──────────────────────────────────────────────────────────────
  const S0 = ctx.state || {};
  let chosen = (await sget('instruments')) ?? S0.instruments ?? ALL_DEFAULT.slice(0, 4);
  if (!Array.isArray(chosen) || !chosen.length) chosen = ALL_DEFAULT.slice(0, 4);
  let selected = (await sget('selected')) ?? S0.selected ?? chosen[0];
  if (!chosen.includes(selected)) selected = chosen[0];
  let lastPrices = (await sget('lastPrices')) ?? {};
  let lastSpreads = (await sget('lastSpreads')) ?? {};
  let lastTs = (await sget('lastTimestamps')) ?? {};
  let sparks = (await sget('sparks')) ?? {};
  let alerts = (await sget('alerts')) ?? S0.alerts ?? {};  // { id: [{ price, dir: 'above'|'below' }] }
  let view = ['chart', 'matrix', 'sessions'].includes(S0.view) ? S0.view : 'chart';
  let tf = TF[S0.tf] ? S0.tf : '1m';
  const savePref = (p) => { try { ctx.setState(p); } catch (e) {} };

  // ── runtime ──────────────────────────────────────────────────────────────
  let allInstruments = [];
  let sessionClosed = false;
  let tickers = {};      // id -> { last, dir, bid, ask, spread, open, at }
  let ticks = {};        // id -> [{ t(ms), p }]
  let spreads = {};      // id -> number[]
  let lastFetch = {};    // id -> ms of last spread request
  let hover = null;
  let subs = [];
  let pollTimer = null, clockTimer = null;
  let connectError = '';
  let flash = {};        // id -> 'up'|'dn' (cleared after paint)
  let firedAlerts = [];

  // ── DOM ──────────────────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
    .fx{position:relative;display:flex;flex-direction:column;height:100%;width:100%;overflow:hidden;background:${C.background};color:${C.text};font-family:system-ui,-apple-system,sans-serif;font-size:13px}
    .fx *{box-sizing:border-box}.fx button{font:inherit;color:inherit;cursor:pointer}
    .fx-h{display:flex;align-items:center;gap:8px;padding:8px 10px;border-bottom:1px solid ${C.grid};flex-wrap:wrap}
    .fx-h h2{font-size:13px;font-weight:600;flex:1;margin:0;white-space:nowrap}
    .fx-dot{width:8px;height:8px;border-radius:50%;background:#888}.fx-dot.live{background:#22c55e;box-shadow:0 0 6px #22c55e88}.fx-dot.closed{background:#f59e0b}.fx-dot.err{background:#ef4444}
    .fx-b{padding:3px 9px;border-radius:6px;border:1px solid ${C.grid};background:transparent;font-size:12px}
    .fx-b.on{border-color:${C.accent};color:${C.accent};background:${C.accent}1f}
    .fx-tape{display:flex;gap:6px;padding:8px 10px;overflow-x:auto;border-bottom:1px solid ${C.grid};flex-shrink:0}
    .fx-tile{flex:0 0 auto;min-width:138px;padding:7px 9px;border-radius:8px;background:${dark ? '#ffffff0d' : '#0000000a'};border:1.5px solid transparent;cursor:pointer;position:relative}
    .fx-tile.sel{border-color:${C.accent}}.fx-tile.fu{animation:fxu .5s}.fx-tile.fd{animation:fxd .5s}
    @keyframes fxu{0%{background:${C.up}44}100%{background:transparent}}@keyframes fxd{0%{background:${C.down}44}100%{background:transparent}}
    .fx-sym{font-size:11px;font-weight:600;opacity:.65;display:flex;justify-content:space-between;gap:6px}
    .fx-px{font-size:17px;font-weight:700;line-height:1.2}.fx-meta{font-size:10px;opacity:.65;display:flex;gap:6px;justify-content:space-between}
    .fx-tabs{display:flex;gap:4px;padding:6px 10px;border-bottom:1px solid ${C.grid};align-items:center;flex-wrap:wrap}
    .fx-body{flex:1;min-height:0;overflow:auto;padding:8px 10px}
    .fx-dim{opacity:.6}.fx-msg{padding:22px 12px;text-align:center;opacity:.75;line-height:1.5}
    .fx-in{padding:3px 7px;border-radius:6px;border:1px solid ${C.grid};background:transparent;color:${C.text};width:96px;font-size:12px}
    .fx-chip{display:inline-flex;gap:4px;align-items:center;padding:2px 8px;border-radius:10px;border:1px solid ${C.grid};font-size:11px;margin-right:4px}
    .fx-modal{display:none;position:absolute;inset:0;background:${C.background}ee;z-index:50;align-items:center;justify-content:center}.fx-modal.open{display:flex}
    .fx-box{background:${dark ? '#1e1e2e' : '#fff'};border:1px solid ${C.grid};border-radius:10px;padding:16px;width:280px;max-width:95%;max-height:90%;overflow:auto}
    .fx-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:8px}
    .fx-card{background:${dark ? '#ffffff0a' : '#00000008'};border-radius:6px;padding:8px 10px}
  `;
  document.head.appendChild(style);
  ctx.mount.style.cssText = 'position:relative;height:100%;width:100%;overflow:hidden;';
  ctx.mount.innerHTML = `<div class="fx">
    <div class="fx-h"><span class="fx-dot" data-dot></span><h2>FX tick desk</h2><span class="fx-dim" style="font-size:11px" data-status>Connecting…</span><button class="fx-b" data-manage>⚙ Instruments</button></div>
    <div class="fx-tape" data-tape></div>
    <div class="fx-tabs" data-tabs></div>
    <div class="fx-body" data-body></div>
    <div class="fx-modal" data-modal><div class="fx-box"><h3 style="margin:0 0 10px;font-size:14px">Choose instruments</h3><div data-list></div>
      <div style="display:flex;gap:8px;margin-top:12px"><button class="fx-b" data-cancel style="flex:1">Cancel</button><button class="fx-b on" data-save style="flex:1">Save</button></div></div></div></div>`;
  const root = ctx.mount.querySelector('.fx');
  const $ = (s) => root.querySelector(s);
  const dot = $('[data-dot]'), statusEl = $('[data-status]'), tapeEl = $('[data-tape]'), tabsEl = $('[data-tabs]'), bodyEl = $('[data-body]'), modal = $('[data-modal]');

  function setStatus(kind, text) { dot.className = 'fx-dot ' + kind; statusEl.textContent = text; }

  // ── tick ingestion ───────────────────────────────────────────────────────
  function candlesFor(id, secs) {
    const out = []; let cur = null;
    for (const k of ticks[id] || []) {
      const t = Math.floor(k.t / 1000 / secs) * secs;
      if (!cur || cur.time !== t) { cur = { time: t, open: k.p, high: k.p, low: k.p, close: k.p }; out.push(cur); }
      else { cur.high = Math.max(cur.high, k.p); cur.low = Math.min(cur.low, k.p); cur.close = k.p; }
    }
    return out;
  }
  function ingest(id, price, tsMs) {
    const arr = ticks[id] = ticks[id] || [];
    arr.push({ t: tsMs, p: price });
    if (arr.length > TICK_CAP) arr.shift();
    const prev = tickers[id];
    const dir = prev && prev.last !== undefined ? (price > prev.last ? 'up' : price < prev.last ? 'dn' : prev.dir) : '';
    tickers[id] = { ...(prev || {}), last: price, dir, open: (prev && prev.open) || price, at: Date.now() };
    if (dir && prev && price !== prev.last) flash[id] = dir === 'up' ? 'fu' : 'fd';
    lastPrices[id] = price; lastTs[id] = new Date().toISOString();
    const sp = sparks[id] = sparks[id] || [];
    if (!sp.length || Date.now() - (sp.t || 0) > 5000) { sp.push(price); sp.t = Date.now(); if (sp.length > SPARK_N) sp.shift(); }
    checkAlerts(id, prev ? prev.last : price, price);
  }
  let persistT = 0;
  function persist() {
    if (Date.now() - persistT < 4000) return;
    persistT = Date.now();
    sput('lastPrices', lastPrices); sput('lastTimestamps', lastTs); sput('lastSpreads', lastSpreads);
    sput('sparks', Object.fromEntries(Object.entries(sparks).map(([k, v]) => [k, [...v]])));
  }
  function checkAlerts(id, from, to) {
    const list = alerts[id]; if (!list || !list.length) return;
    const keep = [];
    for (const a of list) {
      const hit = (a.dir === 'above' && from < a.price && to >= a.price) || (a.dir === 'below' && from > a.price && to <= a.price);
      if (hit) { firedAlerts.push({ id, ...a, at: Date.now() }); emit('alert', { symbol: label(id), price: a.price, direction: a.dir, last: to }); } else keep.push(a);
    }
    if (keep.length !== list.length) { alerts[id] = keep; sput('alerts', alerts); savePref({ alerts }); }
  }

  // ── spread: separate REST call, isolated per instrument ─────────────────
  async function fetchSpread(id) {
    if (Date.now() - (lastFetch[id] || 0) < 2000) return;
    lastFetch[id] = Date.now();
    try {
      const r = await ctx.data.http({ url: `${BASE}/v1/ticker/${id}`, cacheSeconds: 2 });
      if (r.status === 204) { if (!sessionClosed) showClosed(); return; }
      if (r.status !== 200 || !r.data) return;
      const bid = parseFloat(r.data.best_bid), ask = parseFloat(r.data.best_ask);
      if (isNaN(bid) || isNaN(ask)) return;
      const spread = ask - bid;
      tickers[id] = { ...(tickers[id] || {}), bid, ask, spread, open: parseFloat(r.data.session_open) || (tickers[id] && tickers[id].open) };
      const h = spreads[id] = spreads[id] || [];
      h.push(spread); if (h.length > SPREAD_CAP) h.shift();
      lastSpreads[id] = spread;
    } catch (e) { /* one instrument's REST failing must not stop the tape */ }
  }

  // ── SVG ──────────────────────────────────────────────────────────────────
  function sparkSvg(vals, up) {
    if (!vals || vals.length < 2) return '';
    const w = 52, h = 16, lo = Math.min(...vals), hi = Math.max(...vals), r = hi - lo || 1;
    const pts = vals.map((v, i) => `${((i / (vals.length - 1)) * w).toFixed(1)},${(h - 1 - ((v - lo) / r) * (h - 2)).toFixed(1)}`).join(' ');
    return `<svg width="${w}" height="${h}"><polyline points="${pts}" fill="none" stroke="${up ? C.up : C.down}" stroke-width="1.3"/></svg>`;
  }
  function chartSvg(id) {
    const cs = candlesFor(id, TF[tf]).slice(-90);
    if (cs.length < 1) return '';
    const W = 640, H = 250, L = 8, R = 62, T = 10, B = 20;
    const al = (alerts[id] || []).map(a => a.price);
    let lo = Math.min(...cs.map(c => c.low), ...al), hi = Math.max(...cs.map(c => c.high), ...al);
    if (hi === lo) { hi += pipSize(id) * 5; lo -= pipSize(id) * 5; }
    const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
    const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
    const bw = (W - L - R) / Math.max(cs.length, 12), x = (i) => L + (i + 0.5) * bw;
    const grid = [0, 1, 2, 3, 4].map(i => { const v = lo + (hi - lo) * i / 4; return `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="${C.grid}" opacity=".5"/><text x="${W - R + 4}" y="${y(v) + 3}" font-size="10" fill="${C.text}" opacity=".65">${fmtPrice(id, v)}</text>`; }).join('');
    const body = cs.map((c, i) => {
      const col = c.close >= c.open ? C.up : C.down, top = y(Math.max(c.open, c.close)), bot = y(Math.min(c.open, c.close));
      return `<line x1="${x(i)}" x2="${x(i)}" y1="${y(c.high)}" y2="${y(c.low)}" stroke="${col}"/><rect x="${x(i) - bw * 0.35}" y="${top}" width="${bw * 0.7}" height="${Math.max(1, bot - top)}" fill="${col}"/>`;
    }).join('');
    const xl = [0, Math.floor(cs.length / 2), cs.length - 1].filter((v, i, a) => a.indexOf(v) === i).map(i => `<text x="${x(i)}" y="${H - 5}" font-size="10" text-anchor="middle" fill="${C.text}" opacity=".6">${new Date(cs[i].time * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</text>`).join('');
    const alines = (alerts[id] || []).map(a => `<line x1="${L}" x2="${W - R}" y1="${y(a.price)}" y2="${y(a.price)}" stroke="#f59e0b" stroke-dasharray="4 3"/><text x="${W - R + 4}" y="${y(a.price) + 3}" font-size="10" fill="#f59e0b">🔔 ${fmtPrice(id, a.price)}</text>`).join('');
    const lastC = cs[cs.length - 1];
    const lastLine = `<line x1="${L}" x2="${W - R}" y1="${y(lastC.close)}" y2="${y(lastC.close)}" stroke="${C.accent}" stroke-dasharray="2 3"/><rect x="${W - R}" y="${y(lastC.close) - 7}" width="${R - 2}" height="14" rx="3" fill="${C.accent}"/><text x="${W - R + 4}" y="${y(lastC.close) + 3}" font-size="10" font-weight="700" fill="#fff">${fmtPrice(id, lastC.close)}</text>`;
    const hv = hover !== null && cs[hover] ? cs[hover] : null;
    const cross = hv ? `<line x1="${x(hover)}" x2="${x(hover)}" y1="${T}" y2="${H - B}" stroke="${C.text}" opacity=".35"/><text x="${L + 4}" y="${T + 10}" font-size="10" fill="${C.text}">O ${fmtPrice(id, hv.open)}  H ${fmtPrice(id, hv.high)}  L ${fmtPrice(id, hv.low)}  C ${fmtPrice(id, hv.close)}</text>` : '';
    return `<svg data-chart data-n="${cs.length}" viewBox="0 0 ${W} ${H}" width="100%" style="touch-action:none;display:block" role="img" aria-label="${label(id)} ${tf} candles">${grid}${body}${alines}${lastLine}${xl}${cross}</svg>`;
  }
  function spreadSvg(id) {
    const h = spreads[id] || [];
    if (h.length < 3) return '<div class="fx-dim" style="font-size:11px">Spread history builds as quotes arrive.</div>';
    const W = 300, H = 46, avg = h.reduce((a, b) => a + b, 0) / h.length, mx = Math.max(...h, avg * 1.2), mn = Math.min(...h, avg * 0.8);
    const y = (v) => 4 + (1 - (v - mn) / (mx - mn || 1)) * (H - 8);
    const pts = h.map((v, i) => `${((i / (h.length - 1)) * W).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
    const sorted = [...h].sort((a, b) => a - b), p95 = sorted[Math.floor(sorted.length * 0.95)];
    const cur = h[h.length - 1], wide = cur > avg * 1.5;
    return `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" preserveAspectRatio="none"><line x1="0" x2="${W}" y1="${y(avg)}" y2="${y(avg)}" stroke="${C.grid}" stroke-dasharray="3 3"/><polyline points="${pts}" fill="none" stroke="${wide ? C.down : C.accent}" stroke-width="1.4" vector-effect="non-scaling-stroke"/></svg>
      <div style="font-size:11px;display:flex;gap:10px;flex-wrap:wrap" class="fx-dim"><span>now <b style="color:${wide ? C.down : C.text}">${fmtPips(id, cur)}</b></span><span>avg ${fmtPips(id, avg)}</span><span>p95 ${fmtPips(id, p95)}</span><span>min ${fmtPips(id, sorted[0])}</span><span>${h.length} samples</span></div>`;
  }
  // Pearson correlation of 1-minute log returns across the chosen instruments.
  function returnsFor(id) {
    const cs = candlesFor(id, 60), m = new Map();
    for (let i = 1; i < cs.length; i++) m.set(cs[i].time, Math.log(cs[i].close / cs[i - 1].close));
    return m;
  }
  function corr(a, b) {
    const xs = [], ys = [];
    for (const [t, v] of a) if (b.has(t)) { xs.push(v); ys.push(b.get(t)); }
    if (xs.length < 3) return { r: null, n: xs.length };
    const mx = xs.reduce((s, v) => s + v, 0) / xs.length, my = ys.reduce((s, v) => s + v, 0) / ys.length;
    let sxy = 0, sxx = 0, syy = 0;
    xs.forEach((v, i) => { sxy += (v - mx) * (ys[i] - my); sxx += (v - mx) ** 2; syy += (ys[i] - my) ** 2; });
    return { r: sxx && syy ? sxy / Math.sqrt(sxx * syy) : null, n: xs.length };
  }
  function matrixHtml() {
    if (chosen.length < 2) return '<div class="fx-msg">Pick at least two instruments to compare how they move together.</div>';
    const rets = Object.fromEntries(chosen.map(id => [id, returnsFor(id)]));
    const cell = 54, lw = 66;
    let any = false;
    const cells = chosen.map((a, i) => chosen.map((b, j) => {
      const { r, n } = i === j ? { r: 1, n: 99 } : corr(rets[a], rets[b]);
      if (r === null) return `<rect x="${lw + j * cell}" y="${22 + i * cell}" width="${cell - 2}" height="${cell - 2}" rx="4" fill="${C.grid}" opacity=".3"/><text x="${lw + j * cell + cell / 2}" y="${22 + i * cell + cell / 2 + 3}" font-size="10" text-anchor="middle" fill="${C.text}" opacity=".5">n=${n}</text>`;
      if (i !== j) any = true;
      const col = r >= 0 ? C.up : C.down;
      return `<rect x="${lw + j * cell}" y="${22 + i * cell}" width="${cell - 2}" height="${cell - 2}" rx="4" fill="${col}" opacity="${(0.12 + Math.abs(r) * 0.75).toFixed(2)}"><title>${label(a)} vs ${label(b)}: ${r.toFixed(2)} (${n} minutes)</title></rect><text x="${lw + j * cell + cell / 2}" y="${22 + i * cell + cell / 2 + 3}" font-size="11" font-weight="600" text-anchor="middle" fill="${C.text}">${r.toFixed(2)}</text>`;
    }).join('')).join('');
    const cols = chosen.map((id, j) => `<text x="${lw + j * cell + cell / 2}" y="14" font-size="10" text-anchor="middle" fill="${C.text}" opacity=".7">${label(id)}</text>`).join('');
    const rows = chosen.map((id, i) => `<text x="${lw - 6}" y="${22 + i * cell + cell / 2 + 3}" font-size="10" text-anchor="end" fill="${C.text}" opacity=".7">${label(id)}</text>`).join('');
    const heat = chosen.map(id => {
      const h = spreads[id] || [], avg = h.length ? h.reduce((a, b) => a + b, 0) / h.length : 0, cur = h[h.length - 1];
      const ratio = avg ? cur / avg : null;
      return `<div class="fx-card"><div class="fx-dim" style="font-size:10px">${label(id)} spread</div><b>${fmtPips(id, cur)}</b> <span class="fx-dim" style="font-size:10px">pip</span>
        <div style="height:5px;border-radius:3px;background:${C.grid};margin-top:4px"><div style="height:100%;border-radius:3px;width:${ratio ? Math.min(100, ratio / 2.5 * 100) : 0}%;background:${ratio > 1.5 ? C.down : ratio > 1.1 ? '#f59e0b' : C.up}"></div></div>
        <div class="fx-dim" style="font-size:10px;margin-top:2px">${ratio ? ratio.toFixed(2) + '× average' : 'no quotes yet'}</div></div>`;
    }).join('');
    return `<div class="fx-dim" style="font-size:11px;margin-bottom:4px">Correlation of 1-minute returns since you opened this widget. Needs 3+ shared minutes${any ? '' : ' — still collecting'}.</div>
      <svg viewBox="0 0 ${lw + chosen.length * cell} ${28 + chosen.length * cell}" width="100%" style="max-width:${lw + chosen.length * cell + 40}px">${cols}${rows}${cells}</svg>
      <div style="font-size:12px;font-weight:600;margin:10px 0 6px">Spread versus its own average</div><div class="fx-grid">${heat}</div>`;
  }
  function sessionsHtml() {
    const now = new Date(), nowH = now.getUTCHours() + now.getUTCMinutes() / 60;
    const weekend = sessionClosed || nextSessionOpen(now).getTime() > now.getTime() + 36e5 + 1000;
    const W = 600, rh = 26, H = 28 + SESSIONS.length * rh;
    const X = (h) => 70 + (h / 24) * (W - 80);
    const bars = SESSIONS.map((s, i) => {
      const segs = s.s < s.e ? [[s.s, s.e]] : [[s.s, 24], [0, s.e]];
      const open = !weekend && sessionOpenNow(s, now.getUTCHours());
      return `<text x="64" y="${28 + i * rh + 14}" font-size="11" text-anchor="end" fill="${C.text}">${s.name}</text>` + segs.map(([a, b]) => `<rect x="${X(a)}" y="${28 + i * rh + 3}" width="${X(b) - X(a)}" height="${rh - 8}" rx="4" fill="${C.accent}" opacity="${open ? 0.75 : 0.25}"/>`).join('');
    }).join('');
    const hrs = [0, 3, 6, 9, 12, 15, 18, 21, 24].map(h => `<text x="${X(h)}" y="12" font-size="9" text-anchor="middle" fill="${C.text}" opacity=".6">${String(h % 24).padStart(2, '0')}</text><line x1="${X(h)}" x2="${X(h)}" y1="16" y2="${H}" stroke="${C.grid}" opacity=".5"/>`).join('');
    const nowLine = `<line x1="${X(nowH)}" x2="${X(nowH)}" y1="14" y2="${H}" stroke="${weekend ? '#f59e0b' : C.up}" stroke-width="2"/><text x="${X(nowH)}" y="${H + 10}" font-size="9" text-anchor="middle" fill="${C.text}">now</text>`;
    const open = weekend ? [] : SESSIONS.filter(s => sessionOpenNow(s, now.getUTCHours())).map(s => s.name);
    const overlap = open.length > 1 ? `Overlap: ${open.join(' + ')} — typically the tightest spreads and heaviest volume.` : open.length ? `${open[0]} only — quieter, spreads can widen.` : 'Weekend: the interbank market is closed.';
    return `<div class="fx-dim" style="font-size:11px;margin-bottom:4px">Trading sessions, UTC hours</div><svg viewBox="0 0 ${W} ${H + 14}" width="100%">${hrs}${bars}${nowLine}</svg>
      <div style="margin-top:8px;font-size:12px">${esc(overlap)}</div>
      ${weekend ? `<div style="margin-top:6px;font-size:12px">Next FX week open (approx.): <b>${fmtTime(nextSessionOpen(now))}</b> — in <b data-cd>${fmtCountdown(nextSessionOpen(now) - now)}</b></div>` : ''}`;
  }

  // ── painting ─────────────────────────────────────────────────────────────
  function ageOf(id) { const t = tickers[id]; return t && t.at ? (Date.now() - t.at) / 1000 : null; }
  function paintTape() {
    tapeEl.innerHTML = chosen.map(id => {
      const d = tickers[id], lp = lastPrices[id], age = ageOf(id), live = d && d.last !== undefined;
      const px = live ? d.last : lp;
      const chg = live && d.open ? (d.last - d.open) / d.open * 100 : null;
      const staleC = age === null ? '' : age > STALE_DEAD_S ? '#ef4444' : age > STALE_WARN_S ? '#f59e0b' : '#22c55e';
      const fl = flash[id] || '';
      return `<div class="fx-tile ${id === selected ? 'sel' : ''} ${fl}" data-id="${id}" role="button" tabindex="0">
        <div class="fx-sym"><span>${label(id)}</span>${(alerts[id] || []).length ? '<span title="alerts set">🔔</span>' : ''}${age !== null ? `<span style="color:${staleC}" title="last tick ${fmtAge(age)} ago">● ${fmtAge(age)}</span>` : ''}</div>
        <div class="fx-px" style="${live ? (d.dir === 'up' ? 'color:' + C.up : d.dir === 'dn' ? 'color:' + C.down : '') : 'opacity:.55'}">${live ? (d.dir === 'up' ? '▲' : d.dir === 'dn' ? '▼' : '') : ''}${fmtPrice(id, px)}</div>
        <div class="fx-meta"><span>${live && d.spread ? fmtPips(id, d.spread) + ' pip' : lastSpreads[id] ? fmtPips(id, lastSpreads[id]) + ' pip' : ''}</span><span style="color:${chg >= 0 ? C.up : C.down}">${chg === null ? '' : (chg >= 0 ? '+' : '') + chg.toFixed(2) + '%'}</span></div>
        ${sparkSvg(sparks[id], chg === null || chg >= 0)}${!live && lp ? `<div class="fx-dim" style="font-size:9px">last seen ${fmtTime(lastTs[id])}</div>` : ''}</div>`;
    }).join('');
    flash = {};
  }
  function paintTabs() {
    tabsEl.innerHTML = [['chart', 'Chart'], ['matrix', 'Correlation & spreads'], ['sessions', 'Sessions']].map(([k, l]) => `<button class="fx-b${view === k ? ' on' : ''}" data-view="${k}">${l}</button>`).join('')
      + (view === 'chart' ? `<span style="margin-left:auto;display:flex;gap:4px">${Object.keys(TF).map(k => `<button class="fx-b${tf === k ? ' on' : ''}" data-tf="${k}">${k}</button>`).join('')}</span>` : '');
  }
  function chartView() {
    const d = tickers[selected], list = alerts[selected] || [];
    const hasTicks = (ticks[selected] || []).length > 0;
    return `<div style="display:flex;gap:8px;align-items:baseline;flex-wrap:wrap"><b style="font-size:15px">${label(selected)}</b><span class="fx-dim" style="font-size:11px">${tf} candles from live ticks · history is not available, the chart fills from when you opened this</span></div>
      <div data-chartHost>${hasTicks ? chartSvg(selected) : `<div class="fx-msg">${sessionClosed ? 'The market is closed, so there are no ticks to draw. Open the Sessions tab for the next open.' : connectError ? esc(connectError) : 'Waiting for the first tick…'}</div>`}</div>
      <div data-spreadHost style="margin:6px 0">${spreadSvg(selected)}</div>
      <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-top:6px"><span class="fx-dim" style="font-size:11px">Price alert</span>
        <input class="fx-in" data-alertprice type="number" step="any" placeholder="${fmtPrice(selected, d && d.last || lastPrices[selected])}" aria-label="Alert price"><button class="fx-b" data-addalert>Add</button>
        ${list.map((a, i) => `<span class="fx-chip">🔔 ${a.dir === 'above' ? '≥' : '≤'} ${fmtPrice(selected, a.price)} <a href="#" data-delalert="${i}" aria-label="Remove alert">✕</a></span>`).join('')}</div>
      ${firedAlerts.slice(-3).map(a => `<div style="margin-top:6px;font-size:12px;color:#f59e0b">🔔 ${label(a.id)} crossed ${fmtPrice(a.id, a.price)} at ${new Date(a.at).toLocaleTimeString()}</div>`).join('')}`;
  }
  function paintBody() {
    bodyEl.innerHTML = view === 'chart' ? chartView() : view === 'matrix' ? matrixHtml() : sessionsHtml();
  }
  // Cheap per-tick update: never rebuild the alert input the user may be typing in.
  function paintLive() {
    paintTape();
    if (view === 'chart') {
      const h = bodyEl.querySelector('[data-chartHost]');
      if (h && (ticks[selected] || []).length) h.innerHTML = chartSvg(selected); else if (h) paintBody();
      const sh = bodyEl.querySelector('[data-spreadHost]'); if (sh) sh.innerHTML = spreadSvg(selected);
    } else if (view === 'matrix') paintBody();
  }
  const paintAll = () => { paintTape(); paintTabs(); paintBody(); };

  // ── closed / open handling ───────────────────────────────────────────────
  function showClosed() {
    sessionClosed = true; setStatus('closed', 'Session closed');
    if (view === 'chart' && !(ticks[selected] || []).length) { view = 'sessions'; paintTabs(); }
    paintBody();
  }
  function hideClosed() { sessionClosed = false; paintBody(); }
  async function probe() {
    try {
      const r = await ctx.data.http({ url: `${BASE}/v1/ticker/${chosen[0]}`, cacheSeconds: 0 });
      return r.status;
    } catch (e) { return 0; }
  }
  function subscribeAll() {
    subs.forEach(s => { try { s(); } catch (e) {} }); subs = [];
    for (const id of chosen) {
      try {
        const off = ctx.data.subscribe({ symbol: id, interval: '1m', provider: 'lmax' }, (c) => {
          if (!c || !isFinite(c.close)) return;
          if (sessionClosed) hideClosed();
          connectError = '';
          setStatus('live', 'Live');
          ingest(id, c.close, c.time ? c.time * 1000 : Date.now());
          fetchSpread(id).then(() => { if (id === selected) { const sh = bodyEl.querySelector('[data-spreadHost]'); if (sh) sh.innerHTML = spreadSvg(id); } });
          persist(); paintLive();
        });
        if (typeof off === 'function') subs.push(off);
      } catch (e) { connectError = `Could not subscribe to ${label(id)}: ${e && e.message || e}`; }
    }
    if (connectError) setStatus('err', 'Partial feed');
  }
  async function start() {
    setStatus('closed', 'Connecting…');
    const st = await probe();
    if (st === 204) {
      showClosed();
      if (!pollTimer) pollTimer = setInterval(async () => { if ((await probe()) === 200) { clearInterval(pollTimer); pollTimer = null; hideClosed(); subscribeAll(); } }, 30000);
      return;
    }
    if (st && st !== 200) { connectError = `Quote service answered HTTP ${st}. Showing last known prices; subscribing anyway.`; setStatus('err', 'Degraded'); }
    subscribeAll();
  }

  // ── instruments ──────────────────────────────────────────────────────────
  async function loadInstruments() {
    try {
      const r = await ctx.data.http({ url: `${BASE}/v1/instruments`, cacheSeconds: 3600 });
      if (r.status === 200 && r.data) { const a = r.data.instruments || r.data; allInstruments = Array.isArray(a) ? a : Object.values(a); }
    } catch (e) {}
    if (!allInstruments.length) allInstruments = ALL_DEFAULT.map(id => ({ instrument_id: id }));
  }
  function openModal() {
    $('[data-list]').innerHTML = allInstruments.map(i => { const id = i.instrument_id || i.id || i; return `<label style="display:flex;gap:8px;padding:5px 2px;cursor:pointer"><input type="checkbox" value="${esc(id)}" ${chosen.includes(id) ? 'checked' : ''}> ${esc(i.symbol || label(String(id)))}</label>`; }).join('');
    modal.classList.add('open');
  }

  // ── events ───────────────────────────────────────────────────────────────
  function select(id) {
    if (id === selected) return;
    selected = id; hover = null;
    sput('selected', id); savePref({ selected: id });
    emit('symbol', label(id));
    paintTape(); paintBody();
  }
  root.addEventListener('click', (e) => {
    const t = e.target.closest('[data-id],[data-view],[data-tf],[data-manage],[data-cancel],[data-save],[data-addalert],[data-delalert]');
    if (!t) return;
    const d = t.dataset;
    if (d.id) return select(d.id);
    if (d.view) { view = d.view; savePref({ view }); paintTabs(); paintBody(); return; }
    if (d.tf) { tf = d.tf; savePref({ tf }); paintTabs(); paintBody(); return; }
    if (d.manage !== undefined) return openModal();
    if (d.cancel !== undefined) return modal.classList.remove('open');
    if (d.save !== undefined) {
      const picked = [...root.querySelectorAll('[data-list] input:checked')].map(c => c.value);
      if (!picked.length) return;
      modal.classList.remove('open');
      chosen = picked; if (!chosen.includes(selected)) selected = chosen[0];
      sput('instruments', chosen); sput('selected', selected); savePref({ instruments: chosen, selected });
      subscribeAll(); paintAll(); return;
    }
    if (d.addalert !== undefined) {
      const input = bodyEl.querySelector('[data-alertprice]'), price = parseFloat(input && input.value);
      if (!isFinite(price)) { if (input) input.focus(); return; }
      const ref = (tickers[selected] && tickers[selected].last) ?? lastPrices[selected];
      const dir = ref !== undefined && price < ref ? 'below' : 'above';
      alerts[selected] = [...(alerts[selected] || []), { price, dir }].slice(-6);
      sput('alerts', alerts); savePref({ alerts }); paintTape(); paintBody(); return;
    }
    if (d.delalert !== undefined) {
      e.preventDefault();
      alerts[selected] = (alerts[selected] || []).filter((_, i) => i !== +d.delalert);
      sput('alerts', alerts); savePref({ alerts }); paintTape(); paintBody();
    }
  });
  bodyEl.addEventListener('pointermove', (e) => {
    const svg = e.target.closest && e.target.closest('[data-chart]');
    if (!svg) return;
    const n = +svg.dataset.n, r = svg.getBoundingClientRect();
    const f = ((e.clientX - r.left) / (r.width || 1)) * 640, idx = Math.floor((f - 8) / ((640 - 70) / Math.max(n, 12)));
    const h = idx >= 0 && idx < n ? idx : null;
    if (h !== hover) { hover = h; const host = bodyEl.querySelector('[data-chartHost]'); if (host) host.innerHTML = chartSvg(selected); }
  });
  bodyEl.addEventListener('pointerleave', () => { if (hover !== null) { hover = null; const host = bodyEl.querySelector('[data-chartHost]'); if (host) host.innerHTML = chartSvg(selected); } });

  // ── boot ─────────────────────────────────────────────────────────────────
  paintAll();
  await loadInstruments();
  await start();
  paintAll();
  // 1s heartbeat: freshness dots age, session countdown ticks, stale feed is called out.
  clockTimer = setInterval(() => {
    paintTape();
    const cd = bodyEl.querySelector('[data-cd]'); if (cd) cd.textContent = fmtCountdown(nextSessionOpen(new Date()) - new Date());
    if (!sessionClosed) {
      const ages = chosen.map(ageOf).filter(a => a !== null);
      if (ages.length && Math.min(...ages) > STALE_DEAD_S) setStatus('err', `No ticks for ${fmtAge(Math.min(...ages))}`);
    } else if (nextSessionOpen(new Date()) - new Date() <= 0) { start(); }
  }, 1000);
  try { const off = ctx.onResume(() => { if (!subs.length || sessionClosed) start(); }); if (typeof off === 'function') ctx.onCleanup(off); } catch (e) {}
  try { const off = ctx.on && ctx.on('symbol', (p) => { const id = String((p && (p.symbol || p.id)) || p || '').toLowerCase().replace('/', '-').replace('_', '-'); if (chosen.includes(id)) select(id); }); if (typeof off === 'function') ctx.onCleanup(off); } catch (e) {}
  ctx.onCleanup(() => {
    subs.forEach(s => { try { s(); } catch (e) {} });
    if (pollTimer) clearInterval(pollTimer);
    if (clockTimer) clearInterval(clockTimer);
    persistT = 0; persist();
    style.remove();
  });
}
