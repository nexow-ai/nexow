export async function render(ctx) {
  const C = ctx.theme.colors, dark = ctx.theme.dark, TXT = C.text, ACC = C.accent;
  const GRID = C.grid || (dark ? '#2a3140' : '#e2e6ec');
  const st = ctx.state || {};
  const IND = [
    { label: 'GDP per capita', code: 'NY.GDP.PCAP.CD', fmt: 'cur' },
    { label: 'GDP growth', code: 'NY.GDP.MKTP.KD.ZG', fmt: 'pct' },
    { label: 'Inflation', code: 'FP.CPI.TOTL.ZG', fmt: 'pct' },
    { label: 'Unemployment', code: 'SL.UEM.TOTL.ZS', fmt: 'pct' },
    { label: 'Life expectancy', code: 'SP.DYN.LE00.IN', fmt: 'dec', unit: 'yrs' },
    { label: 'Population', code: 'SP.POP.TOTL', fmt: 'int' },
    { label: 'CO₂ per capita', code: 'EN.ATM.CO2E.PC', fmt: 'dec', unit: 't' },
    { label: 'Internet users', code: 'IT.NET.USER.ZS', fmt: 'pct' },
    { label: 'Public debt / GDP', code: 'GC.DOD.TOTL.GD.ZS', fmt: 'pct' },
    { label: 'Gini index', code: 'SI.POV.GINI', fmt: 'dec' },
  ];
  const POPULAR = [['US', 'United States'], ['CN', 'China'], ['DE', 'Germany'], ['FR', 'France'], ['GB', 'United Kingdom'], ['JP', 'Japan'], ['IN', 'India'], ['BR', 'Brazil'], ['CA', 'Canada'], ['AU', 'Australia'], ['ES', 'Spain'], ['IT', 'Italy'], ['MX', 'Mexico'], ['KR', 'South Korea'], ['RU', 'Russia'], ['ZA', 'South Africa'], ['NG', 'Nigeria'], ['AR', 'Argentina'], ['ID', 'Indonesia'], ['SE', 'Sweden']].map(([code, name]) => ({ code, name }));
  const COLORS = ['#4f83f0', '#f06060', '#3fb950', '#e3b341'];
  const Y0 = 1960, Y1 = new Date().getFullYear();

  let ind = IND.find(i => i.code === st.indicatorCode) || IND[0];
  let sel = Array.isArray(st.countries) && st.countries.length ? st.countries.slice(0, 4) : [st.country1 || { code: 'ES', name: 'Spain' }, st.country2 || { code: 'FR', name: 'France' }];
  let tab = ['trend', 'rank', 'table'].includes(st.tab) ? st.tab : 'trend';
  let from = Number.isFinite(st.from) ? st.from : 1990, to = Number.isFinite(st.to) ? st.to : Y1;
  let mode = ['abs', 'index', 'log'].includes(st.mode) ? st.mode : 'abs';
  let sortKey = st.sortKey || 'last', sortDir = st.sortDir || 'desc';
  let all = POPULAR, allOk = false;
  let series = {};   // code -> {pts:[[y,v]], err}
  let rank = null, rankErr = null, rankBusy = false;
  let fetchedAt = 0, loading = false;
  const emit = (n, p) => { try { if (typeof ctx.emit === 'function') ctx.emit(n, p); } catch (e) {} };
  const save = p => { try { ctx.setState(p); } catch (e) {} };
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const mk = (tag, css, text) => { const e = document.createElement(tag); if (css) e.style.cssText = css; if (text != null) e.textContent = text; return e; };

  function fv(v, f = ind) {
    if (v == null || !isFinite(v)) return '—';
    const a = Math.abs(v), sc = (d, s) => (v / d).toFixed(s);
    if (f.fmt === 'cur') return '$' + (a >= 1e9 ? sc(1e9, 1) + 'B' : a >= 1e6 ? sc(1e6, 1) + 'M' : a >= 1e3 ? sc(1e3, 1) + 'K' : v.toFixed(0));
    if (f.fmt === 'pct') return v.toFixed(1) + '%';
    if (f.fmt === 'int') return a >= 1e9 ? sc(1e9, 2) + 'B' : a >= 1e6 ? sc(1e6, 1) + 'M' : a >= 1e3 ? sc(1e3, 0) + 'K' : v.toFixed(0);
    return v.toFixed(2) + (f.unit ? ' ' + f.unit : '');
  }
  const colorOf = c => COLORS[sel.findIndex(s => s.code === c)] || ACC;

  // ── layout ──
  const m = ctx.mount; m.innerHTML = '';
  m.style.cssText = `display:flex;flex-direction:column;background:${C.background};color:${TXT};font-family:system-ui,sans-serif;height:100%;box-sizing:border-box;overflow:hidden`;
  const head = mk('div', 'padding:10px 14px 0;flex-shrink:0');
  const body = mk('div', 'flex:1;min-height:0;overflow-y:auto;padding:6px 14px 4px');
  const foot = mk('div', `flex-shrink:0;padding:5px 14px;font-size:11px;opacity:.6;display:flex;gap:8px;align-items:center;border-top:1px solid ${GRID}`);
  m.append(head, body, foot);

  const btn = (t, on, fn, extra = '') => { const b = mk('button', `padding:4px 10px;border-radius:14px;border:none;cursor:pointer;font-size:12px;background:${on ? ACC : GRID};color:${on ? '#fff' : TXT};${extra}`, t); b.onclick = fn; return b; };

  function paintHead() {
    head.innerHTML = '';
    const pills = mk('div', 'display:flex;gap:5px;overflow-x:auto;padding-bottom:8px');
    IND.forEach(i => pills.appendChild(btn(i.label, i.code === ind.code, () => { ind = i; save({ indicatorCode: i.code }); rank = null; rankErr = null; paintHead(); loadSeries(); if (tab === 'rank') loadRank(); }, 'flex:0 0 auto')));
    const row = mk('div', 'display:flex;gap:6px;flex-wrap:wrap;align-items:center;padding-bottom:8px');
    sel.forEach((c, i) => {
      const chip = mk('span', `display:inline-flex;align-items:center;gap:5px;padding:3px 4px 3px 9px;border-radius:14px;border:1.5px solid ${COLORS[i]};font-size:12px;cursor:pointer`, c.name);
      chip.title = 'Focus ' + c.name; chip.onclick = () => emit('country', { code: c.code, name: c.name });
      if (sel.length > 1) { const x = mk('span', 'opacity:.55;padding:0 5px', '×'); x.title = 'Remove'; x.onclick = e => { e.stopPropagation(); sel = sel.filter(s => s.code !== c.code); delete series[c.code]; save({ countries: sel }); paintHead(); paintBody(); }; chip.appendChild(x); }
      row.appendChild(chip);
    });
    if (sel.length < 4) {
      const add = mk('select', `background:${GRID};color:${TXT};border:none;border-radius:6px;padding:4px 7px;font-size:12px;max-width:150px`);
      add.innerHTML = '<option value="">+ add country</option>' + all.filter(c => !sel.some(s => s.code === c.code)).map(c => `<option value="${esc(c.code)}">${esc(c.name)}</option>`).join('');
      add.onchange = () => addCountry(all.find(c => c.code === add.value));
      row.appendChild(add);
    }
    const tabs = mk('div', 'display:flex;gap:5px;margin-left:auto');
    [['trend', 'Trend'], ['rank', 'Ranking'], ['table', 'Table']].forEach(([k, t]) => tabs.appendChild(btn(t, tab === k, () => { tab = k; save({ tab }); paintHead(); paintBody(); if (k === 'rank' && !rank) loadRank(); })));
    row.appendChild(tabs);
    head.append(pills, row);
  }
  function addCountry(c) {
    if (!c || sel.some(s => s.code === c.code) || sel.length >= 4) return;
    sel = [...sel, { code: c.code, name: c.name }]; save({ countries: sel }); paintHead(); loadSeries();
  }

  // ── data (each country and the ranking are independent sources) ──
  async function getJson(url) {
    const r = await ctx.data.http({ url, cacheSeconds: 300 });
    if (r.status !== 200) throw new Error('HTTP ' + r.status);
    return r.data;
  }
  async function loadSeries() {
    loading = true; paintBody();
    const code = ind.code, want = sel.slice();
    const res = await Promise.allSettled(want.map(c => getJson(`https://api.worldbank.org/v2/country/${c.code}/indicator/${code}?format=json&per_page=200&date=${Y0}:${Y1}`)));
    if (code !== ind.code) return; // indicator changed while in flight
    res.forEach((r, i) => {
      const c = want[i].code;
      if (r.status === 'rejected') { series[c] = { pts: [], err: (r.reason && r.reason.message) || 'request failed' }; return; }
      const b = r.value;
      if (b && Array.isArray(b) && b[0] && b[0].message) { series[c] = { pts: [], err: (b[0].message[0] && b[0].message[0].value) || 'API message' }; return; }
      const rows = Array.isArray(b) && Array.isArray(b[1]) ? b[1] : [];
      series[c] = { pts: rows.filter(x => x.value != null).map(x => [parseInt(x.date), x.value]).sort((a, z) => a[0] - z[0]), err: null };
    });
    fetchedAt = Date.now(); loading = false; paintBody();
    const first = sel[0] && series[sel[0].code]; const lp = first && first.pts[first.pts.length - 1];
    if (lp) emit('indicator', { code: ind.code, label: ind.label, country: sel[0].code, year: lp[0], value: lp[1] });
  }
  async function loadCountries() {
    try {
      const b = await getJson('https://api.worldbank.org/v2/country?format=json&per_page=400');
      const rows = Array.isArray(b) && Array.isArray(b[1]) ? b[1].filter(c => c.region && c.region.value !== 'Aggregates') : [];
      if (rows.length > 50) { all = rows.map(c => ({ code: c.id, name: c.name })).sort((a, z) => a.name.localeCompare(z.name)); allOk = true; paintHead(); }
    } catch (e) { /* keep POPULAR */ }
  }
  async function loadRank() {
    if (rankBusy) return; rankBusy = true; rankErr = null; paintBody();
    const code = ind.code;
    try {
      if (!allOk) await loadCountries();
      if (!allOk) throw new Error('country list unavailable');
      const b = await getJson(`https://api.worldbank.org/v2/country/all/indicator/${code}?format=json&per_page=400&mrnev=1`);
      const ok = new Set(all.map(c => c.code));
      const rows = Array.isArray(b) && Array.isArray(b[1]) ? b[1].filter(r => r.value != null && ok.has(r.country.id)) : [];
      if (code !== ind.code) return;
      if (!rows.length) throw new Error('no ranking data for this indicator');
      rank = rows.map(r => ({ code: r.country.id, name: r.country.value, v: r.value, y: parseInt(r.date) })).sort((a, z) => z.v - a.v);
    } catch (e) { rankErr = (e && e.message) || 'failed'; rank = null; }
    rankBusy = false; paintBody();
  }

  // ── views ──
  function window_(pts) { return pts.filter(p => p[0] >= from && p[0] <= to); }
  function trend() {
    const live = sel.filter(c => series[c.code] && window_(series[c.code].pts).length);
    if (!live.length) return '';
    const idxMode = mode === 'index';
    const data = live.map(c => {
      let pts = window_(series[c.code].pts); const b = pts[0][1];
      if (idxMode) pts = b ? pts.map(([y, v]) => [y, v / b * 100]) : pts;
      return { c, pts };
    });
    const canLog = data.every(d => d.pts.every(p => p[1] > 0));
    const useLog = mode === 'log' && canLog;
    const W = 600, H = 250, L = 52, R = 56, T = 12, B = 24, pw = W - L - R, ph = H - T - B;
    const ys = data.flatMap(d => d.pts.map(p => useLog ? Math.log10(p[1]) : p[1]));
    let lo = Math.min(...ys), hi = Math.max(...ys); if (hi === lo) { hi += 1; lo -= 1; }
    const pad = (hi - lo) * .06; lo -= pad; hi += pad;
    const xs = data.flatMap(d => d.pts.map(p => p[0])), x0 = Math.min(...xs), x1 = Math.max(...xs, x0 + 1);
    const X = y => L + (y - x0) / (x1 - x0) * pw, Y = v => T + ph - ((useLog ? Math.log10(v) : v) - lo) / (hi - lo) * ph;
    let s = `<svg id="wbt" viewBox="0 0 ${W} ${H}" width="100%" style="display:block;touch-action:none" role="img" aria-label="${esc(ind.label)} over time">`;
    for (let k = 0; k <= 4; k++) {
      const raw = lo + (hi - lo) * k / 4, v = useLog ? Math.pow(10, raw) : raw, y = T + ph - k / 4 * ph;
      s += `<line x1="${L}" x2="${W - R}" y1="${y}" y2="${y}" stroke="${GRID}" opacity=".7"/><text x="${L - 5}" y="${y + 3}" font-size="10" text-anchor="end" fill="${TXT}" opacity=".65">${idxMode ? Math.round(v) : fv(v)}</text>`;
    }
    const step = Math.max(1, Math.round((x1 - x0) / 7 / 5) * 5);
    for (let y = Math.ceil(x0 / step) * step; y <= x1; y += step) s += `<text x="${X(y)}" y="${H - 6}" font-size="10" text-anchor="middle" fill="${TXT}" opacity=".65">${y}</text>`;
    if (idxMode) s += `<line x1="${L}" x2="${W - R}" y1="${Y(100)}" y2="${Y(100)}" stroke="${TXT}" opacity=".3" stroke-dasharray="4 3"/>`;
    data.forEach(({ c, pts }) => {
      const col = colorOf(c.code), d = pts.map((p, i) => (i ? 'L' : 'M') + X(p[0]).toFixed(1) + ' ' + Y(p[1]).toFixed(1)).join('');
      const lp = pts[pts.length - 1];
      s += `<path d="${d}" fill="none" stroke="${col}" stroke-width="2.4" stroke-linejoin="round"/><circle cx="${X(lp[0])}" cy="${Y(lp[1])}" r="3.5" fill="${col}"/>
        <text x="${X(lp[0]) + 7}" y="${Y(lp[1]) + 4}" font-size="11" font-weight="700" fill="${col}">${idxMode ? Math.round(lp[1]) : fv(lp[1])}</text>`;
    });
    s += `<line id="wbl" y1="${T}" y2="${T + ph}" stroke="${TXT}" opacity="0" stroke-dasharray="3 3"/><g id="wbtip"></g></svg>`;
    trend.geom = { data, X, x0, x1, W, L, pw, T, Y, idxMode };
    return s + (mode === 'log' && !canLog ? `<div style="font-size:11px;opacity:.6">Log scale needs all-positive values — showing linear.</div>` : '');
  }
  function wireTrend() {
    const svg = body.querySelector('#wbt'); if (!svg || !trend.geom) return;
    const g = trend.geom, line = svg.querySelector('#wbl'), tip = svg.querySelector('#wbtip');
    const move = e => {
      const r = svg.getBoundingClientRect(); if (!r.width) return;
      const yr = Math.round(g.x0 + ((e.clientX - r.left) / r.width * g.W - g.L) / g.pw * (g.x1 - g.x0));
      const rows = g.data.map(d => ({ c: d.c, p: d.pts.find(p => p[0] === yr) })).filter(x => x.p);
      if (!rows.length) return;
      const cx = g.X(yr); line.setAttribute('x1', cx); line.setAttribute('x2', cx); line.setAttribute('opacity', '.5');
      const tx = cx > g.W - 190 ? cx - 150 : cx + 8;
      tip.innerHTML = `<rect x="${tx - 4}" y="${g.T}" width="146" height="${16 + rows.length * 14}" rx="5" fill="${dark ? '#1e2433' : '#fff'}" stroke="${GRID}"/><text x="${tx}" y="${g.T + 12}" font-size="11" font-weight="700" fill="${TXT}">${yr}</text>` +
        rows.map((x, i) => `<text x="${tx}" y="${g.T + 26 + i * 14}" font-size="11" fill="${colorOf(x.c.code)}">${esc(x.c.name.slice(0, 12))} ${g.idxMode ? Math.round(x.p[1]) : fv(x.p[1])}</text>`).join('');
    };
    svg.addEventListener('pointermove', move); svg.addEventListener('pointerdown', move);
    svg.addEventListener('pointerleave', () => { line.setAttribute('opacity', '0'); tip.innerHTML = ''; });
  }
  function controls() {
    const w = mk('div', 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;font-size:12px;padding:6px 0');
    const lab = mk('span', 'opacity:.7;min-width:92px', `${from} – ${to}`);
    const mkR = (val, on) => { const r = document.createElement('input'); r.type = 'range'; r.min = Y0; r.max = Y1; r.value = val; r.style.cssText = `flex:1;min-width:70px;accent-color:${ACC}`; r.oninput = () => on(+r.value); return r; };
    const rf = mkR(from, v => { from = Math.min(v, to - 2); lab.textContent = `${from} – ${to}`; redraw(); });
    const rt = mkR(to, v => { to = Math.max(v, from + 2); lab.textContent = `${from} – ${to}`; redraw(); });
    rf.setAttribute('aria-label', 'From year'); rt.setAttribute('aria-label', 'To year');
    const redraw = () => { save({ from, to }); const slot = body.querySelector('#wbslot'); if (slot) { slot.innerHTML = trend() || emptyMsg(); wireTrend(); } };
    w.append(lab, rf, rt);
    [['abs', 'Absolute'], ['index', 'Index=100'], ['log', 'Log']].forEach(([k, t]) => w.appendChild(btn(t, mode === k, () => { mode = k; save({ mode }); paintBody(); })));
    return w;
  }
  function emptyMsg() {
    const bad = sel.filter(c => series[c.code] && series[c.code].err);
    return `<div style="padding:30px 0;text-align:center;opacity:.7;font-size:14px">${bad.length === sel.length ? `⚠️ The World Bank API did not answer (${esc(bad[0].err)}).` : 'No data for this indicator in the selected years.'}</div>`;
  }
  function notes() {
    const bad = sel.filter(c => series[c.code] && series[c.code].err);
    const empty = sel.filter(c => series[c.code] && !series[c.code].err && !window_(series[c.code].pts).length);
    let s = '';
    if (bad.length && bad.length < sel.length) s += `<div style="font-size:12px;color:#e0a030;padding:2px 0">⚠️ Could not load: ${bad.map(c => esc(c.name)).join(', ')} — the others are shown.</div>`;
    if (empty.length) s += `<div style="font-size:12px;opacity:.65;padding:2px 0">No data in range for: ${empty.map(c => esc(c.name)).join(', ')}.</div>`;
    return s;
  }
  function rankView() {
    if (rankBusy) return `<div style="padding:30px 0;text-align:center;opacity:.6">Loading ranking…</div>`;
    if (rankErr) { return `<div style="padding:30px 0;text-align:center;opacity:.7;font-size:14px">⚠️ Ranking unavailable: ${esc(rankErr)}.</div>`; }
    if (!rank) return `<div style="padding:30px 0;text-align:center;opacity:.6">Loading ranking…</div>`;
    const n = rank.length, mx = Math.max(...rank.map(r => r.v)), mn = Math.min(0, ...rank.map(r => r.v));
    const rowH = 4, W = 600, L = 8, H = n * 0 + 70, pw = W - L * 2;
    // distribution strip: every country is one bar, in rank order; selected ones are lifted and labelled
    let s = `<div style="font-size:12px;opacity:.7;padding:4px 0">${esc(ind.label)} — latest value for ${n} countries. Click a bar to add it.</div>
      <svg viewBox="0 0 ${W} ${H + 40}" width="100%" style="display:block" role="img" aria-label="Ranking of ${n} countries by ${esc(ind.label)}">`;
    const bw = pw / n;
    rank.forEach((r, i) => {
      const isSel = sel.some(c => c.code === r.code), h = Math.max(1, (r.v - mn) / (mx - mn || 1) * H);
      s += `<rect data-c="${esc(r.code)}" x="${L + i * bw}" y="${H - h + 24}" width="${Math.max(1, bw - .6)}" height="${h}" fill="${isSel ? colorOf(r.code) : ACC}" opacity="${isSel ? 1 : .35}" style="cursor:pointer"><title>#${i + 1} ${esc(r.name)}: ${fv(r.v)} (${r.y})</title></rect>`;
    });
    sel.forEach(c => {
      const i = rank.findIndex(r => r.code === c.code); if (i < 0) return;
      const x = L + i * bw + bw / 2;
      s += `<text x="${Math.min(W - 40, Math.max(40, x))}" y="${14}" font-size="10" font-weight="700" text-anchor="middle" fill="${colorOf(c.code)}">#${i + 1} ${esc(c.name.slice(0, 10))}</text><line x1="${x}" x2="${x}" y1="17" y2="${24 + H}" stroke="${colorOf(c.code)}" opacity=".5"/>`;
    });
    s += `</svg><div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:4px 10px;font-size:12px;padding-top:4px">`;
    rank.slice(0, 10).forEach((r, i) => { s += `<div data-c="${esc(r.code)}" style="cursor:pointer;display:flex;justify-content:space-between;gap:6px"><span>${i + 1}. ${esc(r.name)}</span><b>${fv(r.v)}</b></div>`; });
    return s + '</div>';
  }
  function tableView() {
    const rows = sel.map(c => {
      const pts = series[c.code] ? series[c.code].pts : [], w = window_(pts), last = w[w.length - 1], first = w[0];
      const yrs = last && first ? last[0] - first[0] : 0;
      const ch = last && first && first[1] ? (last[1] / first[1] - 1) * 100 : null;
      const cagr = last && first && first[1] > 0 && last[1] > 0 && yrs > 0 ? (Math.pow(last[1] / first[1], 1 / yrs) - 1) * 100 : null;
      const vals = w.map(p => p[1]);
      return { c, err: series[c.code] && series[c.code].err, last: last ? last[1] : null, year: last ? last[0] : null, ch, cagr, min: vals.length ? Math.min(...vals) : null, max: vals.length ? Math.max(...vals) : null, w };
    });
    const d = sortDir === 'asc' ? 1 : -1;
    rows.sort((a, z) => { const x = sortKey === 'name' ? a.c.name : a[sortKey], y = sortKey === 'name' ? z.c.name : z[sortKey]; if (x == null) return 1; if (y == null) return -1; return (typeof x === 'string' ? x.localeCompare(y) : x - y) * d; });
    const th = (k, t) => `<th data-k="${k}" style="text-align:${k === 'name' ? 'left' : 'right'};padding:6px 6px;cursor:pointer;white-space:nowrap">${t}${sortKey === k ? (sortDir === 'asc' ? ' ▲' : ' ▼') : ''}</th>`;
    let s = `<table style="width:100%;border-collapse:collapse;font-size:12px"><thead><tr style="background:${GRID}">${th('name', 'Country')}${th('last', 'Latest')}${th('year', 'Year')}${th('ch', 'Change')}${th('cagr', 'CAGR')}<th style="padding:6px">Trend</th></tr></thead><tbody>`;
    rows.forEach(r => {
      let sp = '';
      if (r.w.length > 1) { const lo = r.min, hi = r.max, x0 = r.w[0][0], x1 = r.w[r.w.length - 1][0]; sp = `<svg viewBox="0 0 80 22" width="80" height="22"><path d="${r.w.map((p, i) => (i ? 'L' : 'M') + ((p[0] - x0) / (x1 - x0 || 1) * 78 + 1).toFixed(1) + ' ' + (20 - (p[1] - lo) / (hi - lo || 1) * 18).toFixed(1)).join('')}" fill="none" stroke="${colorOf(r.c.code)}" stroke-width="1.6"/></svg>`; }
      s += `<tr style="border-bottom:1px solid ${GRID}"><td style="padding:6px"><span style="color:${colorOf(r.c.code)}">●</span> ${esc(r.c.name)}${r.err ? ' <span title="' + esc(r.err) + '" style="color:#e0a030">⚠</span>' : ''}</td><td style="text-align:right;padding:6px"><b>${fv(r.last)}</b></td><td style="text-align:right;padding:6px;opacity:.7">${r.year ?? '—'}</td><td style="text-align:right;padding:6px">${r.ch == null ? '—' : (r.ch > 0 ? '+' : '') + r.ch.toFixed(0) + '%'}</td><td style="text-align:right;padding:6px">${r.cagr == null ? '—' : r.cagr.toFixed(1) + '%/yr'}</td><td style="padding:6px;text-align:right">${sp}</td></tr>`;
    });
    return s + '</tbody></table>';
  }
  function paintBody() {
    if (loading && !Object.keys(series).length) { body.innerHTML = `<div style="padding:40px 0;text-align:center;opacity:.55">Loading…</div>`; return; }
    if (tab === 'trend') {
      body.innerHTML = '';
      body.appendChild(controls());
      const slot = mk('div'); slot.id = 'wbslot'; slot.innerHTML = trend() || emptyMsg(); body.appendChild(slot);
      const n = mk('div'); n.innerHTML = notes(); body.appendChild(n); wireTrend();
    } else if (tab === 'rank') {
      body.innerHTML = rankView();
      body.querySelectorAll('[data-c]').forEach(e => e.onclick = () => { const r = rank.find(x => x.code === e.dataset.c); if (r) { addCountry({ code: r.code, name: r.name }); } emit('country', { code: e.dataset.c, name: (rank.find(x => x.code === e.dataset.c) || {}).name }); });
    } else {
      body.innerHTML = tableView() + notes();
      body.querySelectorAll('th[data-k]').forEach(h => h.onclick = () => { const k = h.dataset.k; if (sortKey === k) sortDir = sortDir === 'asc' ? 'desc' : 'asc'; else { sortKey = k; sortDir = k === 'name' ? 'asc' : 'desc'; } save({ sortKey, sortDir }); paintBody(); });
    }
    paintFoot();
  }
  function paintFoot() {
    foot.innerHTML = '';
    const lastYr = Math.max(0, ...sel.map(c => (series[c.code] && series[c.code].pts.length) ? series[c.code].pts[series[c.code].pts.length - 1][0] : 0));
    const t = mk('span', '', fetchedAt ? `${lastYr ? 'latest year ' + lastYr + ' · ' : ''}fetched ${Math.max(0, Math.floor((Date.now() - fetchedAt) / 60000))} min ago` : 'World Bank open data');
    t.id = 'wbage';
    const r = btn('Refresh', false, () => { rank = null; loadSeries(); if (tab === 'rank') loadRank(); }, 'margin-left:auto;font-size:11px;padding:2px 9px');
    foot.append(t, r);
  }
  const tick = setInterval(() => { if (fetchedAt) paintFoot(); }, 60000);
  ctx.onCleanup(() => clearInterval(tick));
  if (typeof ctx.on === 'function') { try { const off = ctx.on('country', p => { const code = String(p && (p.code || p) || '').toUpperCase(); const c = all.find(x => x.code === code); if (c) addCountry(c); }); if (typeof off === 'function') ctx.onCleanup(off); } catch (e) {} }

  paintHead(); paintBody();
  loadCountries();
  await loadSeries();
  if (tab === 'rank') loadRank();
}
