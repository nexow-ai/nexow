export async function render(ctx) {
  const C = ctx.theme.colors;
  const dark = ctx.theme.dark;
  const API = 'https://api.frankfurter.dev/v1/';
  const MAJORS = ['USD', 'EUR', 'GBP', 'JPY', 'CHF', 'CAD', 'AUD'];
  const RANGES = [['30d', 30], ['90d', 90], ['1y', 365]];
  const REFRESH_MS = 1800000;
  const S = ctx.state || {};
  let from = S.from || 'USD';
  let to = S.to || 'EUR';
  let amount = S.amount != null && isFinite(S.amount) ? Number(S.amount) : 1;
  let range = [30, 90, 365].includes(S.range) ? S.range : 90;
  let watch = Array.isArray(S.watch) && S.watch.length ? S.watch.slice(0, 8) : ['EUR', 'GBP', 'JPY', 'CHF'];
  let alertAt = S.alertAt != null && isFinite(S.alertAt) ? Number(S.alertAt) : null; // target rate for from->to, keyed to pair
  let alertPair = S.alertPair || null;
  let view = ['chart', 'table', 'matrix'].includes(S.view) ? S.view : 'chart';

  const save = () => ctx.setState({ from, to, amount, range, watch, alertAt, alertPair, view });
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fmt = (v, d = 4) => !isFinite(v) ? '-' : v.toLocaleString(undefined, { maximumFractionDigits: v >= 100 ? 2 : d });
  const iso = ms => new Date(ms).toISOString().slice(0, 10);
  const soft = dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.045)';
  const line = dark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.12)';

  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${C.background};color:${C.text};padding:14px;box-sizing:border-box;height:100%;overflow-y:auto;display:flex;flex-direction:column;gap:12px;`;
  ctx.mount.innerHTML = `
    <style>
      .fx-c{background:${soft};border:1px solid ${line};border-radius:12px;padding:12px}
      .fx-in{background:${soft};color:${C.text};border:1px solid ${line};border-radius:8px;padding:6px 10px;font-size:15px;box-sizing:border-box;min-width:0}
      .fx-b{border:1px solid ${line};background:transparent;color:${C.text};border-radius:14px;padding:3px 10px;font-size:11px;cursor:pointer}
      .fx-b.on{background:${C.accent};color:#fff;border-color:${C.accent}}
      .fx-a{background:${C.accent};color:#fff;border:none;border-radius:8px;padding:6px 12px;font-size:16px;cursor:pointer}
      .fx-row{display:grid;grid-template-columns:50px 1fr 76px 70px 20px;gap:8px;align-items:center;font-size:12px;padding:5px 0;border-top:1px solid ${line};cursor:pointer}
    </style>
    <div class="fx-c">
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
        <input id="fx-amt" class="fx-in" type="number" min="0" step="any" style="width:110px" value="${amount}" aria-label="Amount" />
        <select id="fx-from" class="fx-in" style="flex:1" aria-label="From currency"></select>
        <button id="fx-swap" class="fx-a" title="Swap" aria-label="Swap currencies">&#8644;</button>
        <select id="fx-to" class="fx-in" style="flex:1" aria-label="To currency"></select>
      </div>
      <div id="fx-res" style="margin-top:10px;min-height:52px"></div>
    </div>
    <div class="fx-c" style="flex:1;min-height:220px;display:flex;flex-direction:column">
      <div id="fx-tabs" style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:8px"></div>
      <div id="fx-view" style="flex:1;min-height:0"></div>
    </div>
    <div style="display:flex;justify-content:space-between;font-size:10px;opacity:.65"><span id="fx-src">Source: ECB reference rates via Frankfurter</span><span id="fx-stale"></span></div>`;
  const $ = id => ctx.mount.querySelector('#' + id);
  const el = { amt: $('fx-amt'), from: $('fx-from'), to: $('fx-to'), swap: $('fx-swap'), res: $('fx-res'), tabs: $('fx-tabs'), view: $('fx-view'), stale: $('fx-stale'), src: $('fx-src') };

  // ── currencies (fall back to majors if the list is unavailable) ──
  let names = {}, listErr = null;
  try {
    const r = await ctx.data.http({ url: API + 'currencies', cacheSeconds: 3600 });
    if (r.status === 200 && r.data && typeof r.data === 'object') names = r.data; else listErr = 'HTTP ' + r.status;
  } catch (e) { listErr = (e && e.message) || 'request failed'; }
  if (!Object.keys(names).length) MAJORS.forEach(c => { names[c] = c; });
  const codes = Object.keys(names).sort();
  [from, to].forEach(c => { if (!names[c]) { names[c] = c; codes.push(c); } });
  const fill = (sel, v) => { sel.innerHTML = codes.map(c => `<option value="${c}">${c} - ${esc(names[c])}</option>`).join(''); sel.value = v; };
  fill(el.from, from); fill(el.to, to);

  // ── data state: each source fails on its own ──
  let latest = null, latestErr = null; // { date, rates } with base=from
  let series = null, seriesErr = null; // { dates, byCur }
  let usd = null; // base USD latest for the matrix
  let loadedAt = 0, gen = 0;
  let hover = -1;

  async function getJson(url) {
    try {
      const r = await ctx.data.http({ url, cacheSeconds: 300 });
      if (r.status === 200 && r.data) return { data: r.data };
      return { err: r.status === 404 || r.status === 422 ? 'this currency pair is not published by the ECB' : `HTTP ${r.status}${r.text ? ': ' + String(r.text).slice(0, 80) : ''}` };
    } catch (e) { return { err: (e && e.message) || 'request failed' }; }
  }
  async function loadAll() {
    const g = ++gen;
    const syms = [...new Set([to, ...watch.filter(w => w !== from)])].join(',');
    const [a, b, c] = await Promise.all([
      getJson(`${API}latest?base=${from}`),
      getJson(`${API}${iso(Date.now() - range * 86400000)}..${iso(Date.now())}?base=${from}&symbols=${syms}`),
      view === 'matrix' || !usd ? getJson(`${API}latest?base=USD`) : Promise.resolve(null),
    ]);
    if (g !== gen) return;
    if (a.data) { latest = { date: a.data.date, rates: Object.assign({ [from]: 1 }, a.data.rates) }; latestErr = null; loadedAt = Date.now(); } else latestErr = a.err;
    if (b.data && b.data.rates) {
      const dates = Object.keys(b.data.rates).sort();
      series = { dates, rate: cur => dates.map(d => b.data.rates[d][cur]).filter(v => v != null), dd: cur => dates.filter(d => b.data.rates[d][cur] != null) };
      seriesErr = null;
    } else { seriesErr = b.err; }
    if (c && c.data) usd = Object.assign({ USD: 1 }, c.data.rates);
    renderResult(); renderView(); renderStale();
  }

  // ── conversion card ──
  function renderResult() {
    if (from === to) { el.res.innerHTML = `<div style="font-size:13px;opacity:.7">Pick two different currencies.</div>`; return; }
    if (!latest || latest.rates[to] == null) {
      el.res.innerHTML = `<div style="color:${C.down};font-size:13px"><b>Rate unavailable.</b> ${esc(latestErr || 'The ECB does not publish ' + from + '/' + to)}. Showing nothing rather than a guess; it retries automatically.</div>`;
      return;
    }
    const rate = latest.rates[to], out = amount * rate;
    const diff = Math.round((Date.now() - new Date(latest.date).getTime()) / 86400000);
    const note = diff <= 0 ? `Today's ECB rate (${latest.date})` : `ECB rate of ${latest.date} (${diff}d ago${diff > 1 ? ', weekend or holiday' : ''})`;
    let delta = '';
    if (series) {
      const v = series.rate(to), first = v[0], lastV = v[v.length - 1];
      if (first && lastV) { const p = (lastV / first - 1) * 100; delta = ` &middot; <span style="color:${p >= 0 ? C.up : C.down}">${p >= 0 ? '+' : ''}${p.toFixed(2)}% over ${range}d</span>`; }
    }
    let al = '';
    if (alertAt != null && alertPair === from + to) {
      const hit = rate >= alertAt;
      al = ` &middot; <span style="color:${hit ? C.up : C.text}">${hit ? 'ALERT: at or above' : 'target'} ${fmt(alertAt, 6)}</span>`;
    }
    el.res.innerHTML = `<div style="font-size:24px;font-weight:700;letter-spacing:-.5px">${fmt(amount, 6)} ${from} = <span style="color:${C.accent}">${fmt(out, 6)} ${to}</span></div>
      <div style="font-size:12px;opacity:.75;margin-top:2px">1 ${from} = ${rate.toFixed(6)} ${to} &middot; 1 ${to} = ${(1 / rate).toFixed(6)} ${from}${delta}${al}<br>${note}</div>`;
  }

  // ── tabs ──
  function renderTabs() {
    el.tabs.innerHTML = [['chart', 'Chart'], ['table', 'Watchlist'], ['matrix', 'Cross rates']].map(([k, l]) => `<button class="fx-b${view === k ? ' on' : ''}" data-view="${k}">${l}</button>`).join('')
      + (view === 'chart' ? `<span style="opacity:.3">|</span>` + RANGES.map(([l, d]) => `<button class="fx-b${range === d ? ' on' : ''}" data-range="${d}">${l}</button>`).join('') + `<span style="margin-left:auto;display:flex;gap:4px;align-items:center;font-size:11px">alert at <input id="fx-al" class="fx-in" type="number" step="any" style="width:80px;font-size:11px;padding:3px 6px" value="${alertAt != null && alertPair === from + to ? alertAt : ''}" placeholder="rate" aria-label="Alert target rate" /></span>` : '');
  }

  // ── views ──
  const note = (t, s) => `<div style="height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:4px;font-size:12px;padding:16px"><b>${esc(t)}</b><span style="opacity:.7">${esc(s || '')}</span></div>`;
  function viewChart() {
    if (from === to) return note('Pick two different currencies');
    if (!series || !series.rate(to).length) return note('Chart unavailable', seriesErr || `No ${from}/${to} history in this window.`);
    const dates = series.dd(to), v = series.rate(to), n = v.length;
    const W = Math.max(280, el.view.clientWidth || 520), H = Math.max(150, (el.view.clientHeight || 220) - 4), p = { l: 52, r: 10, t: 10, b: 20 };
    let lo = Math.min(...v), hi = Math.max(...v);
    if (alertAt != null && alertPair === from + to) { lo = Math.min(lo, alertAt); hi = Math.max(hi, alertAt); }
    const pad = (hi - lo) * 0.08 || hi * 0.01; lo -= pad; hi += pad;
    const x = i => p.l + i / (n - 1 || 1) * (W - p.l - p.r), y = r => p.t + (H - p.t - p.b) * (1 - (r - lo) / (hi - lo));
    const avg = v.reduce((s, q) => s + q, 0) / n, imax = v.indexOf(Math.max(...v)), imin = v.indexOf(Math.min(...v));
    const rets = v.slice(1).map((q, i) => Math.log(q / v[i])); const mu = rets.reduce((s, q) => s + q, 0) / (rets.length || 1);
    const vol = Math.sqrt(rets.reduce((s, q) => s + (q - mu) ** 2, 0) / (rets.length || 1)) * Math.sqrt(252) * 100;
    const pct = Math.round(v.filter(q => q <= v[n - 1]).length / n * 100);
    let o = '';
    for (let i = 0; i <= 4; i++) { const r = lo + (hi - lo) * i / 4; o += `<line x1="${p.l}" x2="${W - p.r}" y1="${y(r)}" y2="${y(r)}" stroke="${line}" stroke-width=".5"/><text x="${p.l - 4}" y="${y(r) + 3}" text-anchor="end" font-size="9" fill="${C.text}">${r.toFixed(r >= 100 ? 2 : 4)}</text>`; }
    const step = Math.max(1, Math.round(n / 5));
    dates.forEach((d, i) => { if (i % step === 0) o += `<text x="${x(i)}" y="${H - 5}" text-anchor="middle" font-size="9" fill="${C.text}">${d.slice(5)}</text>`; });
    const pts = v.map((r, i) => `${x(i)},${y(r)}`).join(' ');
    o += `<defs><linearGradient id="fxg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${C.accent}" stop-opacity=".3"/><stop offset="1" stop-color="${C.accent}" stop-opacity="0"/></linearGradient></defs>
      <polygon points="${x(0)},${H - p.b} ${pts} ${x(n - 1)},${H - p.b}" fill="url(#fxg)"/><polyline points="${pts}" fill="none" stroke="${C.accent}" stroke-width="2"/>
      <line x1="${p.l}" x2="${W - p.r}" y1="${y(avg)}" y2="${y(avg)}" stroke="${C.text}" stroke-opacity=".4" stroke-dasharray="4 3"/><text x="${W - p.r}" y="${y(avg) - 3}" text-anchor="end" font-size="9" fill="${C.text}" fill-opacity=".7">avg ${avg.toFixed(4)}</text>
      <circle cx="${x(imax)}" cy="${y(v[imax])}" r="3.5" fill="${C.up}"/><circle cx="${x(imin)}" cy="${y(v[imin])}" r="3.5" fill="${C.down}"/>`;
    if (alertAt != null && alertPair === from + to) o += `<line x1="${p.l}" x2="${W - p.r}" y1="${y(alertAt)}" y2="${y(alertAt)}" stroke="${C.down}" stroke-dasharray="2 3"/><text x="${p.l + 4}" y="${y(alertAt) - 3}" font-size="9" fill="${C.down}">alert ${fmt(alertAt, 6)}</text>`;
    if (hover >= 0 && hover < n) o += `<line x1="${x(hover)}" x2="${x(hover)}" y1="${p.t}" y2="${H - p.b}" stroke="${C.text}" stroke-opacity=".4"/><circle cx="${x(hover)}" cy="${y(v[hover])}" r="4" fill="${C.accent}" stroke="${C.background}"/><text x="${Math.min(W - 130, Math.max(p.l, x(hover) - 55))}" y="${p.t + 8}" font-size="10" fill="${C.text}">${dates[hover]}  ${v[hover].toFixed(5)}</text>`;
    el.view.innerHTML = `<svg id="fx-svg" viewBox="0 0 ${W} ${H}" style="width:100%;height:${H}px" role="img" aria-label="${from} to ${to} history">${o}</svg>
      <div style="display:flex;gap:12px;flex-wrap:wrap;font-size:11px;opacity:.85;margin-top:4px"><span style="color:${C.up}">high ${v[imax].toFixed(4)} (${dates[imax].slice(5)})</span><span style="color:${C.down}">low ${v[imin].toFixed(4)} (${dates[imin].slice(5)})</span><span>ann. vol ${vol.toFixed(1)}%</span><span>now at ${pct}th percentile of range</span></div>`;
    const svg = el.view.querySelector('#fx-svg');
    svg.addEventListener('mousemove', e => { const r = svg.getBoundingClientRect(); const k = Math.round(((e.clientX - r.left) / (r.width || W) * W - p.l) / ((W - p.l - p.r) / (n - 1 || 1))); hover = Math.max(0, Math.min(n - 1, k)); viewChart(); });
    svg.addEventListener('mouseleave', () => { hover = -1; viewChart(); });
  }
  function viewTable() {
    if (!latest) return note('Rates unavailable', latestErr || 'Could not load the latest rates.');
    const rows = watch.filter(c => c !== from);
    const add = codes.filter(c => c !== from && !watch.includes(c));
    el.view.innerHTML = rows.map(c => {
      const r = latest.rates[c];
      if (r == null) return `<div class="fx-row" data-cur="${c}"><b>${c}</b><span style="opacity:.6">no rate</span><span></span><span></span><button class="fx-b" data-del="${c}" aria-label="Remove ${c}">x</button></div>`;
      let spark = '<span style="opacity:.4">-</span>', ch = '';
      if (series) {
        const v = series.rate(c);
        if (v.length > 1) {
          const lo = Math.min(...v), hi = Math.max(...v), pp = (v[v.length - 1] / v[0] - 1) * 100;
          spark = `<svg viewBox="0 0 100 24" preserveAspectRatio="none" style="width:100%;height:24px"><polyline fill="none" stroke="${pp >= 0 ? C.up : C.down}" stroke-width="1.5" vector-effect="non-scaling-stroke" points="${v.map((q, i) => `${i / (v.length - 1) * 100},${22 - (q - lo) / ((hi - lo) || 1) * 20}`).join(' ')}"/></svg>`;
          ch = `<span style="color:${pp >= 0 ? C.up : C.down}">${pp >= 0 ? '+' : ''}${pp.toFixed(1)}%</span>`;
        }
      }
      return `<div class="fx-row" data-cur="${c}" style="${c === to ? `background:${soft}` : ''}"><b>${c}</b>${spark}<span style="text-align:right">${fmt(amount * r, 4)}</span><span style="text-align:right">${ch}</span><button class="fx-b" data-del="${c}" aria-label="Remove ${c}" style="padding:0 5px">x</button></div>`;
    }).join('') + `<div style="margin-top:8px;display:flex;gap:6px;align-items:center;font-size:11px"><select id="fx-add" class="fx-in" style="font-size:11px;padding:3px 6px"><option value="">Add currency...</option>${add.map(c => `<option value="${c}">${c}</option>`).join('')}</select><span style="opacity:.6">${amount} ${from} in each, ${range}d change${seriesErr ? ' (history unavailable)' : ''}</span></div>`;
  }
  function viewMatrix() {
    if (!usd) return note('Cross rates unavailable', 'The ECB base table could not be loaded.');
    const cs = MAJORS.filter(c => usd[c] != null);
    const W = Math.max(280, el.view.clientWidth || 520), lab = 36, cw = (W - lab) / cs.length;
    let o = '';
    cs.forEach((c, i) => o += `<text x="${lab + i * cw + cw / 2}" y="12" text-anchor="middle" font-size="10" fill="${C.text}">${c}</text>`);
    cs.forEach((r, ri) => {
      o += `<text x="0" y="${28 + ri * 30 + 15}" font-size="10" fill="${C.text}">${r}</text>`;
      cs.forEach((c, ci) => {
        const v = usd[c] / usd[r], sel = r === from && c === to;
        o += `<g data-x="${r}|${c}" style="cursor:pointer"><rect x="${lab + ci * cw + 1}" y="${18 + ri * 30 + 1}" width="${cw - 2}" height="28" rx="4" fill="${r === c ? C.grid : C.accent}" fill-opacity="${r === c ? 0.3 : 0.08 + 0.12 * ((ri + ci) % 3)}" stroke="${sel ? C.accent : 'none'}" stroke-width="2"/><text x="${lab + ci * cw + cw / 2}" y="${18 + ri * 30 + 18}" text-anchor="middle" font-size="10" fill="${C.text}">${r === c ? '-' : (v >= 100 ? v.toFixed(1) : v.toFixed(3))}</text></g>`;
      });
    });
    el.view.innerHTML = `<div style="font-size:11px;opacity:.6;margin-bottom:4px">Row currency priced in column currency. Click a cell to load that pair.</div><svg viewBox="0 0 ${W} ${18 + cs.length * 30}" style="width:100%" role="img" aria-label="Cross rate matrix">${o}</svg>`;
  }
  function renderView() {
    renderTabs();
    ({ chart: viewChart, table: viewTable, matrix: viewMatrix })[view]();
  }
  function renderStale() {
    if (!loadedAt) { el.stale.textContent = latestErr ? 'offline' : ''; return; }
    const s = Math.round((Date.now() - loadedAt) / 1000), late = s > REFRESH_MS / 1000 * 2;
    el.stale.textContent = (late ? 'STALE - ' : 'checked ') + (s < 60 ? s + 's' : Math.round(s / 60) + 'm') + ' ago';
    el.stale.style.color = late ? C.down : C.text;
    if (listErr) el.src.textContent = 'Currency list unavailable (' + listErr + '): showing majors only';
  }
  const tick = setInterval(renderStale, 10000);
  ctx.onCleanup(() => clearInterval(tick));

  // ── events ──
  function setPair(f, t, silent) {
    if (!names[f] || !names[t]) return;
    from = f; to = t; el.from.value = f; el.to.value = t; hover = -1; save();
    if (!silent) ctx.emit('pair', { from, to, rate: latest && latest.rates[to] });
    renderResult(); loadAll();
  }
  let deb;
  el.amt.addEventListener('input', () => { amount = parseFloat(el.amt.value) || 0; save(); renderResult(); if (view === 'table') renderView(); clearTimeout(deb); deb = setTimeout(() => ctx.emit('amount', amount), 400); });
  el.from.addEventListener('change', () => setPair(el.from.value, to));
  el.to.addEventListener('change', () => setPair(from, el.to.value));
  el.swap.addEventListener('click', () => setPair(to, from));
  el.tabs.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.view) { view = b.dataset.view; save(); renderView(); if (view === 'matrix' && !usd) loadAll(); }
    else if (b.dataset.range) { range = +b.dataset.range; save(); renderView(); loadAll(); }
  });
  el.tabs.addEventListener('change', e => {
    if (e.target.id !== 'fx-al') return;
    const v = parseFloat(e.target.value);
    if (isFinite(v) && v > 0) { alertAt = v; alertPair = from + to; } else { alertAt = null; alertPair = null; }
    save(); renderResult(); renderView();
    if (alertAt != null && latest && latest.rates[to] >= alertAt) ctx.emit('fx-alert', { from, to, target: alertAt, rate: latest.rates[to] });
  });
  el.view.addEventListener('click', e => {
    const del = e.target.closest('[data-del]')?.dataset.del;
    if (del) { watch = watch.filter(c => c !== del); save(); renderView(); loadAll(); return; }
    const row = e.target.closest('[data-cur]')?.dataset.cur;
    if (row) { setPair(from, row); return; }
    const g = e.target.closest('[data-x]')?.dataset.x;
    if (g) { const [r, c] = g.split('|'); if (r !== c) setPair(r, c); }
  });
  el.view.addEventListener('change', e => {
    if (e.target.id === 'fx-add' && e.target.value) { watch = [...watch, e.target.value].slice(0, 8); save(); renderView(); loadAll(); }
  });
  ctx.onCleanup(ctx.on('pair', p => { if (p && p.from && p.to && (p.from !== from || p.to !== to)) setPair(p.from, p.to, true); }));
  ctx.onCleanup(ctx.on('amount', a => { const v = parseFloat(a); if (isFinite(v) && v !== amount) { amount = v; el.amt.value = v; save(); renderResult(); } }));
  ctx.onCleanup(ctx.onThemeChange(() => renderView()));
  ctx.onCleanup(ctx.onResume(() => loadAll()));
  const timer = setInterval(loadAll, REFRESH_MS);
  ctx.onCleanup(() => { clearInterval(timer); clearTimeout(deb); });

  renderTabs();
  el.res.innerHTML = `<span style="opacity:.6;font-size:13px">Fetching...</span>`;
  await loadAll();
}
