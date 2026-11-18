export async function render(ctx) {
  const C = ctx.theme.colors, dark = ctx.theme.dark;
  const st = ctx.state || {};
  const ACC = C.accent, TXT = C.text, GRID = C.grid || (dark ? '#2a3140' : '#e2e6ec');
  let place = { name: st.city || 'London', lat: st.lat ?? 51.5085, lon: st.lon ?? -0.1257 };
  let F = !!st.useFahrenheit;
  let places = Array.isArray(st.places) ? st.places.filter(p => p && isFinite(p.lat) && isFinite(p.lon)).slice(0, 8) : [];
  let metric = ['temp', 'rain', 'wind'].includes(st.metric) ? st.metric : 'temp';
  let view = 'next';            // 'next' (48h from now) or a day index 0..6
  let data = null, aq = null, aqErr = null, fetchedAt = 0, err = null, busy = false, hover = null;
  const emit = (n, p) => { try { if (typeof ctx.emit === 'function') ctx.emit(n, p); } catch (e) {} };
  const save = p => { try { ctx.setState(p); } catch (e) {} };
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  function wmo(c) {
    if (c === 0) return ['☀️', 'Clear'];
    if (c <= 2) return ['🌤️', 'Partly cloudy'];
    if (c === 3) return ['☁️', 'Overcast'];
    if (c <= 48) return ['🌫️', 'Fog'];
    if (c <= 57) return ['🌦️', 'Drizzle'];
    if (c <= 67) return ['🌧️', 'Rain'];
    if (c <= 77) return ['❄️', 'Snow'];
    if (c <= 82) return ['🌦️', 'Showers'];
    if (c <= 86) return ['🌨️', 'Snow showers'];
    if (c <= 99) return ['⛈️', 'Thunderstorm'];
    return ['🌡️', 'Unknown'];
  }
  const aqiLabel = v => v == null ? null : v <= 20 ? ['Good', '#3fb950'] : v <= 40 ? ['Fair', '#9bcf3a'] : v <= 60 ? ['Moderate', '#e3b341'] : v <= 80 ? ['Poor', '#f0883e'] : ['Very poor', '#f85149'];
  const uvLabel = v => v == null ? '' : v < 3 ? 'low' : v < 6 ? 'moderate' : v < 8 ? 'high' : v < 11 ? 'very high' : 'extreme';
  const deg = d => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round((d % 360) / 45) % 8];
  const tU = () => F ? '°F' : '°C', wU = () => F ? 'mph' : 'km/h';

  // ── DOM ──
  const root = ctx.mount; root.innerHTML = '';
  root.style.cssText = `font-family:system-ui,sans-serif;background:${C.background};color:${TXT};display:flex;flex-direction:column;height:100%;box-sizing:border-box;overflow:hidden`;
  const style = document.createElement('style');
  const soft = dark ? 'rgba(255,255,255,.07)' : 'rgba(0,0,0,.05)';
  style.textContent = `
  .wf-bar{display:flex;gap:8px;padding:10px 14px 0;flex-shrink:0}
  .wf-bar input{flex:1;min-width:0;padding:7px 11px;border-radius:8px;border:1.5px solid ${GRID};background:${dark ? '#1e2430' : C.background};color:${TXT};font-size:14px;outline:none}
  .wf-bar input:focus{border-color:${ACC}}
  .wf-btn{padding:6px 12px;border-radius:8px;border:1.5px solid ${GRID};background:transparent;color:${TXT};font-size:13px;font-weight:600;cursor:pointer}
  .wf-btn:hover{border-color:${ACC}} .wf-btn.on{background:${ACC};border-color:${ACC};color:#fff}
  .wf-chips{display:flex;gap:6px;padding:8px 14px 0;overflow-x:auto;flex-shrink:0}
  .wf-chip{flex:0 0 auto;padding:3px 10px;border-radius:14px;background:${soft};font-size:12px;cursor:pointer;border:1px solid transparent}
  .wf-chip.on{border-color:${ACC}}
  .wf-dd{margin:6px 14px 0;background:${dark ? '#1e2430' : '#fff'};border:1.5px solid ${GRID};border-radius:10px;overflow:hidden;box-shadow:0 4px 16px rgba(0,0,0,.18)}
  .wf-dd div{padding:9px 12px;cursor:pointer;font-size:13px;border-bottom:1px solid ${GRID}} .wf-dd div:last-child{border:none} .wf-dd div:hover{background:${GRID}}
  .wf-scroll{flex:1;overflow-y:auto;padding:10px 14px 14px}
  .wf-pill{background:${soft};border-radius:16px;padding:5px 12px;font-size:12px;white-space:nowrap}
  .wf-sec{font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.08em;opacity:.55;margin:14px 0 6px;display:flex;align-items:center;gap:8px}
  .wf-day{display:grid;grid-template-columns:38px 26px 1fr 34px;align-items:center;gap:8px;padding:5px 6px;border-radius:8px;cursor:pointer;font-size:13px}
  .wf-day:hover{background:${soft}} .wf-day.on{background:${ACC}22;outline:1px solid ${ACC}55}
  .wf-msg{padding:26px 0;text-align:center;opacity:.65;font-size:14px}
  `;
  document.head.appendChild(style); ctx.onCleanup(() => style.remove());

  const bar = document.createElement('div'); bar.className = 'wf-bar';
  const input = document.createElement('input'); input.placeholder = 'Search city…'; input.value = place.name;
  const goBtn = mk('button', 'wf-btn', 'Search'); const starBtn = mk('button', 'wf-btn', '☆'); starBtn.title = 'Save this place';
  const unitBtn = mk('button', 'wf-btn', '');
  bar.append(input, goBtn, starBtn, unitBtn); root.appendChild(bar);
  const chips = mk('div', 'wf-chips'); root.appendChild(chips);
  const ddHost = mk('div', ''); root.appendChild(ddHost);
  const scroll = mk('div', 'wf-scroll'); root.appendChild(scroll);
  function mk(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

  // ── data ──
  async function getJson(url, cache) {
    const r = await ctx.data.http({ url, cacheSeconds: cache });
    if (r.status !== 200) throw new Error('HTTP ' + r.status);
    if (r.data && r.data.error) throw new Error(r.data.reason || 'API error');
    return r.data;
  }
  async function load(manual) {
    if (busy) return; busy = true; err = null; if (!data) paint();
    const { lat, lon } = place;
    const unit = (F ? '&temperature_unit=fahrenheit&wind_speed_unit=mph' : '');
    const wxUrl = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
      `&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,wind_direction_10m,relative_humidity_2m,surface_pressure,is_day` +
      `&hourly=temperature_2m,precipitation_probability,precipitation,wind_speed_10m,is_day` +
      `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,sunrise,sunset,uv_index_max` +
      `&timezone=auto&forecast_days=7${unit}`;
    const aqUrl = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}&current=european_aqi,pm2_5&timezone=auto`;
    // isolated: a dead air-quality endpoint must not take the forecast down
    const [w, a] = await Promise.allSettled([getJson(wxUrl, manual ? 0 : 300), getJson(aqUrl, manual ? 0 : 600)]);
    if (w.status === 'fulfilled' && w.value && w.value.current && w.value.hourly && w.value.daily) {
      data = w.value; fetchedAt = Date.now(); err = null;
      emit('weather', { name: place.name, lat, lon, temp: data.current.temperature_2m, unit: tU(), code: data.current.weather_code });
    } else {
      err = w.status === 'rejected' ? (w.reason && w.reason.message) || 'request failed' : 'The weather service returned no forecast.';
    }
    if (a.status === 'fulfilled') { aq = a.value && a.value.current || null; aqErr = aq ? null : 'no data'; } else { aq = null; aqErr = (a.reason && a.reason.message) || 'failed'; }
    busy = false; paint();
  }

  // ── charts ──
  function smooth(pts) {
    if (pts.length < 3) return pts.map((p, i) => (i ? 'L' : 'M') + p[0] + ' ' + p[1]).join('');
    let d = `M${pts[0][0]} ${pts[0][1]}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
      d += `C${(p1[0] + (p2[0] - p0[0]) / 6).toFixed(1)} ${(p1[1] + (p2[1] - p0[1]) / 6).toFixed(1)},${(p2[0] - (p3[0] - p1[0]) / 6).toFixed(1)} ${(p2[1] - (p3[1] - p1[1]) / 6).toFixed(1)},${p2[0]} ${p2[1]}`;
    }
    return d;
  }
  function hourWindow() {
    const h = data.hourly, n = h.time.length;
    let a, b;
    if (view === 'next') {
      const nowKey = data.current.time.slice(0, 13);
      a = Math.max(0, h.time.findIndex(t => t.slice(0, 13) === nowKey)); b = Math.min(n, a + 48);
    } else { a = view * 24; b = Math.min(n, a + 24); }
    const idx = []; for (let i = a; i < b; i++) idx.push(i);
    return idx;
  }
  function chart() {
    const h = data.hourly, idx = hourWindow();
    if (!idx.length) return `<div class="wf-msg">No hourly data for this range.</div>`;
    const key = { temp: 'temperature_2m', rain: 'precipitation_probability', wind: 'wind_speed_10m' }[metric];
    const ys = idx.map(i => h[key][i]), ok = ys.some(v => v != null);
    if (!ok) return `<div class="wf-msg">The service has no ${metric} data for this place.</div>`;
    const W = 560, H = 160, L = 34, R = 8, T = 10, B = 22, pw = W - L - R, ph = H - T - B;
    const vals = ys.filter(v => v != null);
    let lo = metric === 'rain' ? 0 : Math.min(...vals), hi = metric === 'rain' ? 100 : Math.max(...vals);
    if (metric === 'wind') lo = 0; if (hi - lo < 1) hi = lo + 1;
    const pad = metric === 'temp' ? (hi - lo) * .15 : 0; lo -= pad; hi += pad;
    const X = i => L + (idx.length === 1 ? pw / 2 : i * pw / (idx.length - 1)), Y = v => T + ph - (v - lo) / (hi - lo) * ph;
    let s = `<svg id="wfc" viewBox="0 0 ${W} ${H}" width="100%" style="display:block;touch-action:none" role="img" aria-label="Hourly ${metric}">`;
    // night bands
    let ns = null;
    idx.forEach((gi, i) => {
      const night = h.is_day && h.is_day[gi] === 0;
      if (night && ns === null) ns = i; if ((!night || i === idx.length - 1) && ns !== null) { const e = night ? i : i - 1; s += `<rect x="${X(ns) - (ns ? pw / (idx.length - 1) / 2 : 0)}" y="${T}" width="${Math.max(2, X(e) - X(ns) + pw / (idx.length - 1) / 2)}" height="${ph}" fill="${TXT}" opacity="${dark ? .07 : .05}"/>`; ns = null; }
    });
    for (let k = 0; k <= 4; k++) { const v = lo + (hi - lo) * k / 4, y = Y(v); s += `<line x1="${L}" x2="${W - R}" y1="${y}" y2="${y}" stroke="${GRID}" opacity=".6"/><text x="${L - 4}" y="${y + 3}" font-size="9" text-anchor="end" fill="${TXT}" opacity=".6">${Math.round(v)}</text>`; }
    idx.forEach((gi, i) => { const hr = +h.time[gi].slice(11, 13); if (hr % 6 === 0) s += `<text x="${X(i)}" y="${H - 6}" font-size="9" text-anchor="middle" fill="${TXT}" opacity=".6">${hr === 0 ? DAYS[new Date(h.time[gi].slice(0, 10) + 'T12:00').getDay()] : hr + 'h'}</text>`; });
    if (metric === 'rain') {
      const bw = Math.max(2, pw / idx.length - 1.5);
      ys.forEach((v, i) => { if (v != null) s += `<rect x="${X(i) - bw / 2}" y="${Y(v)}" width="${bw}" height="${Y(lo) - Y(v)}" rx="1.5" fill="${ACC}" opacity=".8"/>`; });
    } else {
      const pts = ys.map((v, i) => v == null ? null : [+X(i).toFixed(1), +Y(v).toFixed(1)]).filter(Boolean);
      const d = smooth(pts);
      s += `<defs><linearGradient id="wfg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${ACC}" stop-opacity=".35"/><stop offset="1" stop-color="${ACC}" stop-opacity="0"/></linearGradient></defs>`;
      s += `<path d="${d}L${pts[pts.length - 1][0]} ${T + ph}L${pts[0][0]} ${T + ph}Z" fill="url(#wfg)"/><path d="${d}" fill="none" stroke="${ACC}" stroke-width="2.2" stroke-linecap="round"/>`;
    }
    if (view === 'next') s += `<circle cx="${X(0)}" cy="${ys[0] == null ? T : Y(ys[0])}" r="4.5" fill="${ACC}" stroke="#fff" stroke-width="1.5"/>`;
    s += `<line id="wfl" y1="${T}" y2="${T + ph}" stroke="${TXT}" opacity="0" stroke-dasharray="3 3"/><text id="wft" y="${T + 8}" font-size="11" font-weight="600" fill="${TXT}"></text></svg>`;
    chart.geom = { idx, ys, X, W, L, pw, key };
    return s;
  }
  function wireScrub() {
    const svg = scroll.querySelector('#wfc'); if (!svg || !chart.geom) return;
    const g = chart.geom, line = svg.querySelector('#wfl'), tx = svg.querySelector('#wft'), h = data.hourly;
    const move = e => {
      const r = svg.getBoundingClientRect(); if (!r.width) return;
      const x = (e.clientX - r.left) / r.width * g.W;
      let i = Math.round((x - g.L) / g.pw * (g.idx.length - 1)); i = Math.max(0, Math.min(g.idx.length - 1, i));
      const v = g.ys[i]; if (v == null) return;
      const cx = g.X(i); line.setAttribute('x1', cx); line.setAttribute('x2', cx); line.setAttribute('opacity', '.5');
      const u = metric === 'temp' ? tU() : metric === 'rain' ? '%' : ' ' + wU();
      tx.textContent = `${h.time[g.idx[i]].slice(5, 10).replace('-', '/')} ${h.time[g.idx[i]].slice(11, 16)}  ${Math.round(v * 10) / 10}${u}`;
      tx.setAttribute('x', Math.min(Math.max(cx + 6, g.L), g.W - 150)); hover = i;
    };
    svg.addEventListener('pointermove', move); svg.addEventListener('pointerdown', move);
    svg.addEventListener('pointerleave', () => { line.setAttribute('opacity', '0'); tx.textContent = ''; });
  }
  function heat() {
    const h = data.hourly.precipitation_probability, d = data.daily;
    if (!h || !h.some(v => v != null)) return '';
    const cw = 20, ch = 15, L = 34;
    let s = `<svg viewBox="0 0 ${L + cw * 24} ${ch * d.time.length + 14}" width="100%" style="display:block" role="img" aria-label="Rain probability by day and hour">`;
    d.time.forEach((t, r) => {
      s += `<text x="${L - 6}" y="${r * ch + 11}" font-size="10" text-anchor="end" fill="${TXT}" opacity="${view === r ? 1 : .65}">${DAYS[new Date(t + 'T12:00').getDay()]}</text>`;
      for (let c = 0; c < 24; c++) { const v = h[r * 24 + c]; if (v == null) continue; s += `<rect data-d="${r}" x="${L + c * cw + 1}" y="${r * ch + 1}" width="${cw - 2}" height="${ch - 2}" rx="2.5" fill="${ACC}" opacity="${(.06 + v / 100 * .94).toFixed(2)}" style="cursor:pointer"><title>${DAYS[new Date(t + 'T12:00').getDay()]} ${c}h: ${v}%</title></rect>`; }
    });
    for (let c = 0; c < 24; c += 6) s += `<text x="${L + c * cw + cw / 2}" y="${ch * d.time.length + 11}" font-size="9" text-anchor="middle" fill="${TXT}" opacity=".6">${c}h</text>`;
    return s + '</svg>';
  }

  // ── paint ──
  function ago() { if (!fetchedAt) return ''; const m = Math.floor((Date.now() - fetchedAt) / 60000); return m < 1 ? 'updated just now' : `updated ${m} min ago`; }
  function paintChips() {
    chips.innerHTML = ''; chips.style.display = places.length ? 'flex' : 'none';
    places.forEach(p => {
      const c = mk('div', 'wf-chip' + (p.lat === place.lat && p.lon === place.lon ? ' on' : ''), p.name.split(',')[0]); c.title = p.name;
      const x = mk('span', '', ' ×'); x.style.opacity = '.5'; x.title = 'Remove';
      x.onclick = e => { e.stopPropagation(); places = places.filter(q => q !== p); save({ places }); paint(); };
      c.appendChild(x); c.onclick = () => setPlace(p); chips.appendChild(c);
    });
    const saved = places.some(p => p.lat === place.lat && p.lon === place.lon);
    starBtn.textContent = saved ? '★' : '☆'; starBtn.classList.toggle('on', saved);
    unitBtn.textContent = F ? '°F' : '°C';
  }
  function paint() {
    paintChips();
    if (!data) { scroll.innerHTML = err ? `<div class="wf-msg">⚠️ Couldn't load the forecast for ${esc(place.name)}: ${esc(err)}.<br><br></div>` : `<div class="wf-msg">Loading weather…</div>`;
      if (err) { const b = mk('button', 'wf-btn', 'Try again'); b.onclick = () => load(true); scroll.firstChild.appendChild(b); } return; }
    const c = data.current, d = data.daily, [ico, lab] = wmo(c.weather_code);
    const a = aq && aqiLabel(aq.european_aqi);
    const uv = d.uv_index_max && d.uv_index_max[0];
    const rise = d.sunrise && d.sunrise[0] && d.sunrise[0].slice(11), set = d.sunset && d.sunset[0] && d.sunset[0].slice(11);
    const gmin = Math.min(...d.temperature_2m_min), gmax = Math.max(...d.temperature_2m_max), span = gmax - gmin || 1;
    let h = `${err ? `<div class="wf-msg" style="padding:4px 0;color:#e0a030">⚠️ Refresh failed (${esc(err)}) — showing the last forecast.</div>` : ''}
    <div style="display:flex;justify-content:space-between;align-items:center">
      <div><div style="font-size:15px;font-weight:700;opacity:.85">${esc(place.name)}</div><div style="font-size:52px;font-weight:700;line-height:1.05">${Math.round(c.temperature_2m)}${tU()}</div><div style="font-size:14px;opacity:.7">${lab} · feels ${Math.round(c.apparent_temperature)}${tU()}</div></div>
      <div style="font-size:56px;line-height:1">${ico}</div></div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px">
      <span class="wf-pill">💧 ${c.relative_humidity_2m}%</span>
      <span class="wf-pill">💨 ${Math.round(c.wind_speed_10m)} ${wU()} <span style="display:inline-block;transform:rotate(${(c.wind_direction_10m || 0) + 180}deg)">↑</span> ${deg(c.wind_direction_10m || 0)}</span>
      <span class="wf-pill">⏲ ${Math.round(c.surface_pressure)} hPa</span>
      ${uv != null ? `<span class="wf-pill">☀ UV ${Math.round(uv)} ${uvLabel(uv)}</span>` : ''}
      ${rise ? `<span class="wf-pill">🌅 ${rise} · 🌇 ${set}</span>` : ''}
      <span class="wf-pill" ${a ? `style="border:1px solid ${a[1]}"` : ''}>🫁 ${a ? `AQI ${aq.european_aqi} ${a[0]}` : 'Air quality unavailable'}</span></div>
    <div class="wf-sec">${[['temp', 'Temperature'], ['rain', 'Rain chance'], ['wind', 'Wind']].map(([k, t]) => `<button class="wf-btn ${metric === k ? 'on' : ''}" data-m="${k}" style="padding:3px 10px;font-size:11px">${t}</button>`).join('')}
      <button class="wf-btn ${view === 'next' ? 'on' : ''}" data-v="next" style="padding:3px 10px;font-size:11px;margin-left:auto">Next 48 h</button></div>
    ${chart()}
    <div class="wf-sec">7 days <span style="text-transform:none;letter-spacing:0;font-weight:400">tap a day to chart it</span></div>`;
    d.time.forEach((t, i) => {
      const dt = new Date(t + 'T12:00'), lo = d.temperature_2m_min[i], hi = d.temperature_2m_max[i], p = d.precipitation_probability_max && d.precipitation_probability_max[i];
      h += `<div class="wf-day ${view === i ? 'on' : ''}" data-d="${i}"><b style="opacity:.75">${i === 0 ? 'Today' : DAYS[dt.getDay()]}</b><span style="font-size:18px">${wmo(d.weather_code[i])[0]}</span>
        <div style="position:relative;height:8px;border-radius:4px;background:${soft}"><div style="position:absolute;top:0;height:8px;border-radius:4px;background:linear-gradient(90deg,${dark ? '#6cb6ff' : '#4a90d9'},#f0883e);left:${((lo - gmin) / span * 100).toFixed(1)}%;width:${Math.max(4, (hi - lo) / span * 100).toFixed(1)}%"></div></div>
        <span style="font-size:12px;opacity:.7;text-align:right">${p != null ? p + '%' : ''}</span></div>
        <div style="display:flex;justify-content:space-between;font-size:11px;opacity:.55;margin:-2px 6px 3px 72px"><span>${Math.round(lo)}°</span><span>${Math.round(hi)}°</span></div>`;
    });
    const hm = heat();
    if (hm) h += `<div class="wf-sec">Rain probability by hour</div>${hm}`;
    h += `<div style="font-size:11px;opacity:.5;margin-top:12px" id="wfage">${ago()} · auto-refresh 10 min <button class="wf-btn" id="wfr" style="padding:1px 8px;font-size:11px;margin-left:6px">Refresh</button></div>`;
    scroll.innerHTML = h;
    scroll.querySelectorAll('[data-m]').forEach(b => b.onclick = () => { metric = b.dataset.m; save({ metric }); paint(); });
    scroll.querySelectorAll('[data-v]').forEach(b => b.onclick = () => { view = 'next'; paint(); });
    scroll.querySelectorAll('.wf-day,rect[data-d]').forEach(e => e.onclick = () => { view = +e.dataset.d; paint(); });
    const r = scroll.querySelector('#wfr'); if (r) r.onclick = () => load(true);
    wireScrub();
  }

  // ── search / places ──
  async function setPlace(p) {
    place = { name: p.name, lat: p.lat, lon: p.lon }; input.value = p.name; view = 'next'; data = null; aq = null;
    save({ city: p.name, lat: p.lat, lon: p.lon }); emit('location', { name: p.name, lat: p.lat, lon: p.lon }); paint(); await load(false);
  }
  async function search() {
    const q = input.value.trim(); if (!q) return; ddHost.innerHTML = '';
    scroll.innerHTML = `<div class="wf-msg">Searching for “${esc(q)}”…</div>`;
    let res;
    try { res = (await getJson(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=en`, 300)).results || []; }
    catch (e) { scroll.innerHTML = `<div class="wf-msg">⚠️ Place search failed: ${esc(e.message)}. Try again in a moment.</div>`; return; }
    if (!res.length) { scroll.innerHTML = `<div class="wf-msg">No places found for “${esc(q)}”.</div>`; return; }
    const pick = r => { ddHost.innerHTML = ''; setPlace({ name: [r.name, r.admin1, r.country].filter(Boolean).join(', '), lat: r.latitude, lon: r.longitude }); };
    if (res.length === 1) return pick(res[0]);
    paint();
    const dd = mk('div', 'wf-dd');
    res.forEach(r => { const it = mk('div', ''); it.innerHTML = `<b>${esc(r.name)}</b><span style="opacity:.6;font-size:12px"> ${esc([r.admin1, r.country].filter(Boolean).join(', '))}</span>`; it.onclick = () => pick(r); dd.appendChild(it); });
    ddHost.appendChild(dd);
  }
  goBtn.onclick = search; input.onkeydown = e => { if (e.key === 'Enter') search(); };
  starBtn.onclick = () => {
    const i = places.findIndex(p => p.lat === place.lat && p.lon === place.lon);
    if (i >= 0) places.splice(i, 1); else places = [place, ...places].slice(0, 8);
    save({ places }); paintChips();
  };
  unitBtn.onclick = () => { F = !F; save({ useFahrenheit: F }); data = null; load(false); paint(); };
  if (typeof ctx.on === 'function') {
    try { const off = ctx.on('location', p => { if (p && isFinite(p.lat) && isFinite(p.lon) && (p.lat !== place.lat || p.lon !== place.lon)) setPlace({ name: p.name || `${(+p.lat).toFixed(2)}, ${(+p.lon).toFixed(2)}`, lat: +p.lat, lon: +p.lon }); }); if (typeof off === 'function') ctx.onCleanup(off); } catch (e) {}
  }
  const tick = setInterval(() => { const el = scroll.querySelector('#wfage'); if (el && fetchedAt) { const t = el.firstChild; if (t) t.textContent = ago() + ' · auto-refresh 10 min '; } }, 30000);
  const auto = setInterval(() => load(false), 600000);
  ctx.onCleanup(() => { clearInterval(tick); clearInterval(auto); });

  paint();
  await load(false);
}
