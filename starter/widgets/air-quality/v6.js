export async function render(ctx) {
  const C = ctx.theme.colors, dark = ctx.theme.dark;
  const st = ctx.state || {};
  const COL = ['#2fb36b', '#98c91a', '#e8b800', '#f07f00', '#e83e1c', '#9b1b1b'];
  const LAB = ['Good', 'Fair', 'Moderate', 'Poor', 'Very poor', 'Extremely poor'];
  const DESC = [
    'Air quality is satisfactory. Enjoy outdoor activities.',
    'Acceptable. Very sensitive people may notice mild effects.',
    'Sensitive groups should limit prolonged outdoor exertion.',
    'Everyone may start to feel effects. Take it easy outside.',
    'Health warning. Avoid prolonged outdoor activity.',
    'Hazardous. Stay indoors if you can.'
  ];
  const TH = { eu: [20, 40, 60, 80, 100], us: [50, 100, 150, 200, 300] };
  const POL = [
    { key: 'pm2_5', label: 'PM2.5', th: [10, 20, 25, 50, 75] },
    { key: 'pm10', label: 'PM10', th: [20, 40, 50, 100, 150] },
    { key: 'ozone', label: 'O₃', th: [60, 100, 130, 240, 380] },
    { key: 'nitrogen_dioxide', label: 'NO₂', th: [40, 90, 120, 230, 340] },
    { key: 'sulphur_dioxide', label: 'SO₂', th: [100, 200, 350, 500, 750] },
    { key: 'carbon_monoxide', label: 'CO', th: [4400, 9400, 12400, 15400, 30000] }
  ];
  const POPULAR = ['London', 'Delhi', 'Los Angeles', 'Beijing', 'Madrid', 'Sydney'];
  const REFRESH_MS = 10 * 60 * 1000, STALE_MS = 20 * 60 * 1000;
  const mut = `color-mix(in srgb, ${C.text} 62%, transparent)`;
  const faint = `color-mix(in srgb, ${C.text} 14%, transparent)`;
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const num = v => typeof v === 'number' && isFinite(v);
  const okPlace = p => p && typeof p.name === 'string' && num(p.lat) && num(p.lon);
  const key = p => p.lat.toFixed(2) + ',' + p.lon.toFixed(2);

  let places = (Array.isArray(st.places) ? st.places : []).filter(okPlace).slice(0, 6);
  let cur = okPlace(st.cur) ? st.cur : (places[0] || null);
  let scale = st.scale === 'us' ? 'us' : 'eu';
  let tab = ['now', 'heat', 'compare'].includes(st.tab) ? st.tab : 'now';
  let metric = st.metric || 'aqi';
  if (metric !== 'aqi' && !POL.some(p => p.key === metric)) metric = 'aqi';
  const cache = new Map(); // key -> { data, at } | { err, at }
  let choices = [], note = '', loadingMsg = '', disposed = false;

  const persist = () => ctx.setState({ places, cur, scale, tab, metric });
  const level = (v, th) => (num(v) ? th.findIndex(t => v <= t) : -1);
  const lvl = (v, th) => { const i = level(v, th); return i < 0 ? (num(v) ? 5 : -1) : i; };

  ctx.mount.style.cssText = `height:100%;overflow:auto;box-sizing:border-box;padding:12px;background:${C.background};color:${C.text};font:13px system-ui,sans-serif;`;
  ctx.mount.innerHTML = `
    <style>
      .aq *{box-sizing:border-box}
      .aq input{padding:6px 10px;border-radius:8px;border:1px solid ${faint};background:transparent;color:${C.text};font-size:13px;outline:none;flex:1;min-width:110px}
      .aq input:focus{border-color:${C.accent}}
      .aq button{cursor:pointer;font:inherit;color:${C.text};background:transparent;border:1px solid ${faint};border-radius:8px;padding:5px 10px}
      .aq button.on{background:${C.accent};border-color:${C.accent};color:#fff;font-weight:600}
      .aq .row{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:8px}
      .aq .chip{border-radius:14px;padding:2px 9px;font-size:11px}
      .aq .tile{border:1px solid ${faint};border-radius:10px;padding:8px;cursor:pointer;text-align:center}
      .aq .tile.sel{outline:2px solid ${C.accent}}
      .aq .cmp{display:grid;grid-template-columns:1fr 70px 110px 24px;gap:8px;align-items:center;padding:7px 4px;border-bottom:1px solid ${faint};cursor:pointer}
    </style>
    <div class="aq">
      <div class="row"><input id="q" placeholder="Search a city..." aria-label="City"><button id="go">Go</button><button id="pin" title="Pin this place">☆</button><button id="loc" title="Use my location (asks permission)">◎</button></div>
      <div id="choices" class="row"></div>
      <div class="row" id="bar"></div>
      <div id="body"></div>
    </div>`;
  const $ = s => ctx.mount.querySelector(s);
  const qEl = $('#q'), body = $('#body'), bar = $('#bar'), choicesEl = $('#choices');

  const getAqi = d => (scale === 'us' ? d.hourly.us_aqi : d.hourly.european_aqi) || [];
  function nowIdx(d) {
    const t = d.hourly.time || [];
    const local = new Date(Date.now() + (d.utc_offset_seconds || 0) * 1000).toISOString().slice(0, 13) + ':00';
    let i = t.indexOf(local);
    if (i < 0) { i = 0; for (let k = 0; k < t.length; k++) if (t[k] <= local) i = k; }
    return i;
  }
  const hh = s => s.slice(11, 16);
  const dayLbl = s => new Date(s.slice(0, 10) + 'T00:00:00Z').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', timeZone: 'UTC' });

  function ageStr(at) {
    const m = Math.floor((Date.now() - at) / 60000);
    return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : Math.floor(m / 60) + ' h ago';
  }
  function paintBar() {
    const e = cur && cache.get(key(cur));
    const stale = e && e.at && Date.now() - e.at > STALE_MS;
    const status = e && e.data ? `<span style="font-size:11px;color:${stale ? COL[3] : mut}">${stale ? '⚠ stale · ' : ''}updated ${ageStr(e.at)}</span>` : '';
    const t = (id, l) => `<button data-tab="${id}" class="${tab === id ? 'on' : ''}">${l}</button>`;
    bar.innerHTML = t('now', 'Now') + t('heat', 'Heatmap') + t('compare', 'Compare' + (places.length ? ' (' + places.length + ')' : '')) +
      `<span style="flex:1"></span>${status}<button data-scale="${scale === 'eu' ? 'us' : 'eu'}" title="Switch AQI scale">${scale === 'eu' ? 'EU AQI' : 'US AQI'}</button>`;
    const pinned = cur && places.some(p => key(p) === key(cur));
    $('#pin').textContent = pinned ? '★' : '☆';
    choicesEl.innerHTML = choices.length > 1 ? choices.map((c, i) => `<button data-pick="${i}" class="chip">${esc(c.name)}${c.admin1 ? ', ' + esc(c.admin1) : ''} ${esc(c.country_code || '')}</button>`).join('') : '';
  }

  // ── charts ───────────────────────────────────────────────────────────────
  function lineChart(vals, times, nowI, th, color, unit) {
    const W = 640, H = 190, pl = 34, pr = 8, pt = 8, pb = 22, n = vals.length;
    const nums = vals.filter(num);
    if (n < 2 || nums.length < 2) return `<div style="padding:20px;text-align:center;color:${mut}">No ${esc(unit)} series for this place.</div>`;
    const top = Math.max(Math.max(...nums), th[1]) * 1.12;
    const X = i => pl + (i / (n - 1)) * (W - pl - pr), Y = v => pt + (1 - Math.min(v, top) / top) * (H - pt - pb);
    let s = `<svg viewBox="0 0 ${W} ${H}" width="100%" style="display:block;touch-action:none" id="ch">`;
    for (let k = 0; k < 6; k++) {
      const lo = k ? th[k - 1] : 0, hi = k < 5 ? th[k] : top;
      if (lo >= top) break;
      s += `<rect x="${pl}" y="${Y(Math.min(hi, top))}" width="${W - pl - pr}" height="${Y(lo) - Y(Math.min(hi, top))}" fill="${COL[k]}" opacity=".13"/>`;
      if (k < 5 && hi < top) s += `<text x="${pl - 4}" y="${Y(hi) + 3}" font-size="9" text-anchor="end" fill="${C.text}" opacity=".6">${hi}</text>`;
    }
    s += `<rect x="${X(nowI)}" y="${pt}" width="${Math.max(0, W - pr - X(nowI))}" height="${H - pt - pb}" fill="${C.text}" opacity=".05"/>`;
    s += `<text x="${W - pr - 4}" y="${pt + 10}" font-size="9" text-anchor="end" fill="${C.text}" opacity=".55">forecast</text>`;
    let d = '', pen = false;
    vals.forEach((v, i) => { if (!num(v)) { pen = false; return; } d += (pen ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v).toFixed(1); pen = true; });
    s += `<path d="${d}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linejoin="round"/>`;
    times.forEach((t, i) => { if (t.slice(11, 13) === '00' && i > 0) s += `<line x1="${X(i)}" x2="${X(i)}" y1="${pt}" y2="${H - pb}" stroke="${C.text}" opacity=".15" stroke-dasharray="2 3"/><text x="${X(i) + 3}" y="${H - 6}" font-size="9" fill="${C.text}" opacity=".6">${dayLbl(t)}</text>`; });
    s += `<line x1="${X(nowI)}" x2="${X(nowI)}" y1="${pt}" y2="${H - pb}" stroke="${C.accent}" stroke-width="1.5"/><text x="${X(nowI) + 3}" y="${pt + 10}" font-size="9" fill="${C.accent}">now</text>`;
    s += `<line id="hv" y1="${pt}" y2="${H - pb}" stroke="${C.text}" opacity="0" /><circle id="hd" r="4" fill="${color}" stroke="${C.background}" opacity="0"/><rect id="hit" x="${pl}" y="0" width="${W - pl}" height="${H}" fill="transparent"/></svg><div id="ro" style="font-size:12px;min-height:18px;color:${mut}">Hover or touch the chart to read a value.</div>`;
    return s;
  }
  function wireHover(vals, times, th, unit) {
    const svg = body.querySelector('#ch'); if (!svg) return;
    const hit = svg.querySelector('#hit'), hv = svg.querySelector('#hv'), hd = svg.querySelector('#hd'), ro = body.querySelector('#ro');
    const W = 640, H = 190, pl = 34, pr = 8, pt = 8, pb = 22, n = vals.length;
    const nums = vals.filter(num), top = Math.max(Math.max(...nums), th[1]) * 1.12;
    const mv = e => {
      const r = svg.getBoundingClientRect(); if (!r.width) return;
      const f = ((e.clientX - r.left) / r.width * W - pl) / (W - pl - pr);
      const i = Math.max(0, Math.min(n - 1, Math.round(f * (n - 1)))), v = vals[i];
      if (!num(v)) return;
      const x = pl + (i / (n - 1)) * (W - pl - pr), y = pt + (1 - Math.min(v, top) / top) * (H - pt - pb);
      hv.setAttribute('x1', x); hv.setAttribute('x2', x); hv.setAttribute('opacity', '.4');
      hd.setAttribute('cx', x); hd.setAttribute('cy', y); hd.setAttribute('opacity', '1');
      const l = lvl(v, th);
      ro.innerHTML = `${dayLbl(times[i])} ${hh(times[i])} · <b style="color:${COL[l] || C.text}">${v < 10 ? v.toFixed(1) : Math.round(v)} ${esc(unit)}</b> · ${LAB[l] || ''}`;
    };
    hit.addEventListener('pointermove', mv); hit.addEventListener('pointerdown', mv);
  }

  // ── views ────────────────────────────────────────────────────────────────
  function viewNow(d) {
    const h = d.hourly, i = nowIdx(d), th = TH[scale], A = getAqi(d), aqi = A[i];
    const l = lvl(aqi, th), color = COL[l] || '#888';
    let drv = null, dl = -1;
    for (const p of POL) { const pl = lvl(h[p.key]?.[i], p.th); if (pl > dl) { dl = pl; drv = p; } }
    // best 3-hour window over the next 24h
    let best = null;
    for (let k = i; k + 2 < Math.min(A.length, i + 24); k++) {
      const w = [A[k], A[k + 1], A[k + 2]]; if (!w.every(num)) continue;
      const avg = (w[0] + w[1] + w[2]) / 3; if (!best || avg < best.avg) best = { k, avg };
    }
    const series = metric === 'aqi' ? A : (h[metric] || []);
    const pol = POL.find(p => p.key === metric);
    const cth = pol ? pol.th : th, unit = pol ? 'µg/m³ ' + pol.label : (scale === 'eu' ? 'EU AQI' : 'US AQI');
    const a = Math.max(0, i - 24), b = Math.min(series.length, i + 49);
    const vs = series.slice(a, b), ts = (h.time || []).slice(a, b);
    const tiles = POL.map(p => {
      const v = h[p.key]?.[i], pl = lvl(v, p.th), pct = num(v) ? Math.min(100, v / p.th[4] * 100) : 0;
      return `<div class="tile ${metric === p.key ? 'sel' : ''}" data-metric="${p.key}" title="Chart ${p.label}"><div style="font-size:11px;color:${mut}">${p.label}</div><div style="font-size:18px;font-weight:800;color:${COL[pl] || C.text}">${num(v) ? (v < 10 ? v.toFixed(1) : Math.round(v)) : '—'}</div><div style="height:4px;border-radius:2px;background:${faint};margin-top:4px"><div style="height:4px;border-radius:2px;width:${pct}%;background:${COL[pl] || '#888'}"></div></div></div>`;
    }).join('');
    body.innerHTML = `
      <div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin-bottom:6px">
        <div><div style="font-size:11px;color:${mut}">${esc(cur.name)} · ${hh(h.time[i])} local</div>
          <div style="display:flex;align-items:baseline;gap:8px"><span style="font-size:52px;font-weight:800;line-height:1;color:${color}">${num(aqi) ? aqi : '—'}</span><span style="font-size:16px;font-weight:700;color:${color}">${LAB[l] || 'No reading'}</span></div></div>
        <div style="flex:1;min-width:150px;font-size:12px;color:${mut}">${DESC[l] || ''}
          ${drv && dl >= 2 ? `<div style="margin-top:5px"><span class="chip" style="background:${color}26;color:${color};border:1px solid ${color}66">↑ ${drv.label} drives it</span></div>` : ''}
          ${best ? `<div style="margin-top:5px">Best 3 h to go out: <b style="color:${C.text}">${dayLbl(h.time[best.k])} ${hh(h.time[best.k])}–${hh(h.time[best.k + 2])}</b> (~${Math.round(best.avg)})</div>` : ''}</div>
      </div>
      <div style="font-size:11px;color:${mut};margin:4px 0 2px">${metric === 'aqi' ? 'AQI' : pol.label} · 24 h back, 48 h ahead <button data-metric="aqi" style="padding:0 6px;font-size:11px;margin-left:6px">AQI</button></div>
      ${lineChart(vs, ts, i - a, cth, color, unit)}
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(88px,1fr));gap:8px;margin-top:8px">${tiles}</div>`;
    wireHover(vs, ts, cth, unit);
  }
  function viewHeat(d) {
    const h = d.hourly, th = TH[scale], A = getAqi(d), t = h.time || [], i = nowIdx(d);
    const days = [...new Set(t.map(x => x.slice(0, 10)))];
    let grid = `<div style="display:grid;grid-template-columns:52px repeat(24,1fr);gap:2px;font-size:9px;color:${mut}"><div></div>` + [...Array(24).keys()].map(x => `<div style="text-align:center">${x % 6 === 0 ? x : ''}</div>`).join('');
    for (const day of days) {
      grid += `<div style="align-self:center">${dayLbl(day + 'T00')}</div>`;
      for (let hr = 0; hr < 24; hr++) {
        const idx = t.indexOf(day + 'T' + String(hr).padStart(2, '0') + ':00'), v = idx >= 0 ? A[idx] : null, l = lvl(v, th);
        grid += `<div title="${day} ${String(hr).padStart(2, '0')}:00 · ${num(v) ? v + ' ' + LAB[l] : 'no data'}" style="aspect-ratio:1;min-height:14px;border-radius:3px;background:${l >= 0 ? COL[l] : faint};opacity:${idx > i ? .55 : 1};${idx === i ? `outline:2px solid ${C.text};` : ''}"></div>`;
      }
    }
    grid += '</div>';
    const byHr = [...Array(24).keys()].map(hr => { const xs = A.filter((v, k) => num(v) && k <= i && +t[k].slice(11, 13) === hr); return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null; });
    const ok = byHr.map((v, hr) => [v, hr]).filter(x => x[0] != null).sort((a, b) => a[0] - b[0]);
    body.innerHTML = `<div style="font-size:11px;color:${mut};margin-bottom:6px">Hour of day × day, local time. Faded cells are forecast; outlined cell is now.</div>${grid}
      ${ok.length ? `<div style="font-size:12px;margin-top:10px;color:${mut}">Cleanest hour so far: <b style="color:${C.text}">${String(ok[0][1]).padStart(2, '0')}:00</b> (avg ${Math.round(ok[0][0])}) · dirtiest: <b style="color:${C.text}">${String(ok[ok.length - 1][1]).padStart(2, '0')}:00</b> (avg ${Math.round(ok[ok.length - 1][0])})</div>` : ''}
      <div style="display:flex;gap:4px;margin-top:10px;font-size:10px;flex-wrap:wrap">${LAB.map((x, k) => `<span class="chip" style="background:${COL[k]}30;border:1px solid ${COL[k]}">${x} ≤${k < 5 ? th[k] : '+'}</span>`).join('')}</div>`;
  }
  function spark(A, i, th) {
    const v = A.slice(Math.max(0, i - 24), i + 25), nums = v.filter(num);
    if (nums.length < 2) return '';
    const lo = Math.min(...nums), hi = Math.max(...nums), r = hi - lo || 1, w = 110, h = 26;
    const p = v.map((x, k) => num(x) ? (k ? 'L' : 'M') + (k / (v.length - 1) * w).toFixed(1) + ' ' + (h - 2 - (x - lo) / r * (h - 4)).toFixed(1) : '').join('');
    const nx = Math.min(24, i) / (v.length - 1) * w;
    return `<svg viewBox="0 0 ${w} ${h}" width="110" height="${h}"><path d="${p}" fill="none" stroke="${COL[lvl(A[i], th)] || '#888'}" stroke-width="1.6"/><line x1="${nx}" x2="${nx}" y1="0" y2="${h}" stroke="${C.accent}" opacity=".7"/></svg>`;
  }
  function viewCompare() {
    if (!places.length) { body.innerHTML = `<div style="padding:24px;text-align:center;color:${mut}">Pin places with ☆ to compare their air side by side. Or start with:<div class="row" style="justify-content:center;margin-top:8px">${POPULAR.map(p => `<button data-add="${p}" class="chip">+ ${p}</button>`).join('')}</div></div>`; return; }
    const th = TH[scale];
    const rows = places.map(p => {
      const e = cache.get(key(p));
      if (!e) return { p, html: `<span style="color:${mut}">loading…</span>`, v: -1 };
      if (!e.data) return { p, html: `<span style="color:${COL[4]}">unavailable · tap to retry</span>`, v: -2 };
      const A = getAqi(e.data), i = nowIdx(e.data), v = A[i], l = lvl(v, th);
      return { p, v: num(v) ? v : -1, html: `<span class="chip" style="background:${COL[l] || '#888'}33;color:${COL[l] || C.text};font-weight:700;border:1px solid ${COL[l] || '#888'}">${num(v) ? v : '—'} ${LAB[l] || ''}</span>`, sp: spark(A, i, th) };
    });
    rows.sort((a, b) => b.v - a.v);
    body.innerHTML = `<div style="font-size:11px;color:${mut};margin-bottom:4px">Worst first. Sparklines run 24 h back to 24 h ahead; the blue tick is now.</div>` + rows.map(r =>
      `<div class="cmp" data-go="${esc(key(r.p))}"><div style="font-weight:${cur && key(cur) === key(r.p) ? 700 : 400}">${esc(r.p.name)}</div><div style="grid-column:span 1">${r.html}</div><div>${r.sp || ''}</div><button data-unpin="${esc(key(r.p))}" style="padding:0 6px" title="Unpin">✕</button></div>`).join('');
  }

  function paint() {
    paintBar();
    if (tab === 'compare') return viewCompare();
    if (!cur) { body.innerHTML = `<div style="padding:24px;text-align:center;color:${mut}">${esc(loadingMsg) || 'Search for a city to see its air.'}<div class="row" style="justify-content:center;margin-top:8px">${POPULAR.map(p => `<button data-search="${p}" class="chip">${p}</button>`).join('')}</div></div>`; return; }
    const e = cache.get(key(cur));
    if (!e) { body.innerHTML = `<div style="padding:30px;text-align:center;color:${mut}">Loading air quality for <b>${esc(cur.name)}</b>…</div>`; return; }
    if (!e.data) { body.innerHTML = `<div style="padding:24px;text-align:center"><div style="color:${COL[4]};font-weight:600">${esc(e.err)}</div><div style="color:${mut};margin:6px 0 10px">Open-Meteo's air-quality service did not return usable data.</div><button id="retry">Retry</button></div>`; return; }
    try { tab === 'heat' ? viewHeat(e.data) : viewNow(e.data); } catch (x) { body.innerHTML = `<div style="padding:24px;text-align:center;color:${COL[4]}">Could not draw this data (${esc(x.message)}).</div>`; }
  }

  // ── data ─────────────────────────────────────────────────────────────────
  async function fetchAQ(p) {
    const k = key(p);
    try {
      const r = await ctx.data.http({ url: `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${p.lat}&longitude=${p.lon}&hourly=pm2_5,pm10,ozone,nitrogen_dioxide,sulphur_dioxide,carbon_monoxide,european_aqi,us_aqi&timezone=auto&past_days=3&forecast_days=3`, cacheSeconds: 300 });
      if (r.status !== 200 || !r.data?.hourly?.time?.length) throw new Error(r.status === 200 ? 'Empty air-quality response' : 'Air-quality service answered HTTP ' + r.status);
      cache.set(k, { data: r.data, at: Date.now() });
      return true;
    } catch (e) {
      const old = cache.get(k);
      if (old && old.data) { old.err = e.message; return false; } // keep last good data, let it go stale
      cache.set(k, { err: 'Could not load air quality: ' + (e.message || e), at: Date.now() });
      return false;
    }
  }
  function announce() {
    const e = cur && cache.get(key(cur)); if (!e || !e.data) return;
    const i = nowIdx(e.data), th = TH[scale], A = getAqi(e.data);
    ctx.emit('location', { name: cur.name, lat: cur.lat, lon: cur.lon });
    ctx.emit('aqi', { name: cur.name, aqi: A[i] ?? null, scale, level: LAB[lvl(A[i], th)] || null });
  }
  async function refresh(all) {
    const targets = [];
    if (cur) targets.push(cur);
    if (all || tab === 'compare') places.forEach(p => { if (!targets.some(t => key(t) === key(p))) targets.push(p); });
    await Promise.all(targets.map(fetchAQ));
    if (disposed) return;
    paint(); announce();
  }
  async function choose(p) {
    cur = { name: p.name, lat: p.lat, lon: p.lon }; choices = []; persist(); paint();
    if (!cache.get(key(cur))?.data) cache.delete(key(cur));
    await refresh(false);
  }
  async function search(name) {
    name = name.trim(); if (!name) return;
    loadingMsg = ''; body.innerHTML = `<div style="padding:30px;text-align:center;color:${mut}">Looking for <b>${esc(name)}</b>…</div>`;
    try {
      const r = await ctx.data.http({ url: `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=5&language=en`, cacheSeconds: 300 });
      const hits = (r.status === 200 && r.data?.results) || [];
      if (!hits.length) { cur = cur; body.innerHTML = `<div style="padding:24px;text-align:center;color:${COL[4]}">${r.status === 200 ? `No city called "${esc(name)}" was found. Try another spelling.` : 'The geocoder answered HTTP ' + r.status + '.'}</div>`; return; }
      choices = hits.map(h => ({ name: h.name + (h.country ? ', ' + h.country : ''), lat: h.latitude, lon: h.longitude, admin1: h.admin1, country_code: h.country_code }));
      qEl.value = choices[0].name;
      await choose(choices[0]);
    } catch (e) { body.innerHTML = `<div style="padding:24px;text-align:center;color:${COL[4]}">Search failed: ${esc(e.message || e)}</div>`; }
  }

  // ── events ───────────────────────────────────────────────────────────────
  $('#go').onclick = () => search(qEl.value);
  qEl.onkeydown = e => { if (e.key === 'Enter') search(qEl.value); };
  $('#pin').onclick = () => {
    if (!cur) return;
    const k = key(cur), at = places.findIndex(p => key(p) === k);
    if (at >= 0) places.splice(at, 1); else if (places.length < 6) places.push({ ...cur }); else note = 'Pin limit is 6.';
    persist(); paint(); if (tab === 'compare') refresh(true);
  };
  $('#loc').onclick = () => {
    if (!navigator.geolocation) { loadingMsg = 'Geolocation is not available here.'; return paint(); }
    navigator.geolocation.getCurrentPosition(
      pos => choose({ name: 'My location', lat: +pos.coords.latitude.toFixed(2), lon: +pos.coords.longitude.toFixed(2) }),
      () => { body.innerHTML = `<div style="padding:24px;text-align:center;color:${mut}">Location permission was not given. Search a city instead.</div>`; }, { timeout: 8000 });
  };
  ctx.mount.addEventListener('click', e => {
    const t = e.target.closest('button,[data-metric],[data-go]'); if (!t || !ctx.mount.contains(t)) return;
    const D = t.dataset;
    if (D.unpin) { e.stopPropagation(); places = places.filter(p => key(p) !== D.unpin); persist(); return paint(); }
    if (D.tab) { tab = D.tab; persist(); paint(); if (tab === 'compare') refresh(true); }
    else if (D.scale) { scale = D.scale; persist(); paint(); announce(); }
    else if (D.metric) { metric = D.metric; persist(); paint(); }
    else if (D.pick) choose(choices[+D.pick]);
    else if (D.search) { qEl.value = D.search; search(D.search); }
    else if (D.add) { search(D.add).then(() => { if (cur && places.length < 6 && !places.some(p => key(p) === key(cur))) { places.push({ ...cur }); persist(); } tab = 'compare'; persist(); refresh(true); }); }
    else if (D.go) { const p = places.find(x => key(x) === D.go); if (p) { const e2 = cache.get(D.go); if (e2 && !e2.data) cache.delete(D.go); tab = 'now'; qEl.value = p.name; choose(p); } }
    else if (t.id === 'retry') { cache.delete(key(cur)); paint(); refresh(false); }
  });

  const timer = setInterval(() => refresh(false), REFRESH_MS);
  const tick = setInterval(paintBar, 30000);
  ctx.onCleanup(() => { disposed = true; clearInterval(timer); clearInterval(tick); });
  if (typeof ctx.onResume === 'function') ctx.onResume(() => refresh(false));
  if (typeof ctx.on === 'function') {
    const off = ctx.on('location', p => { if (p && num(p.lat) && num(p.lon) && (!cur || key(p) !== key(cur))) { qEl.value = p.name || ''; choose({ name: p.name || 'Selected place', lat: p.lat, lon: p.lon }); } });
    if (typeof off === 'function') ctx.onCleanup(off);
  }

  if (cur) { qEl.value = cur.name; paint(); await refresh(tab === 'compare'); }
  else await search('London');
}
