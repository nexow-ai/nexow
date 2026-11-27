export async function render(ctx) {
  const C = () => ctx.theme.colors;
  const DK = () => !!ctx.theme.dark;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const CATS = [
    { id: 'cafe', label: 'Café', icon: '☕', color: '#e67e22', w: 1 },
    { id: 'restaurant', label: 'Food', icon: '🍽️', color: '#d6336c', w: 1 },
    { id: 'supermarket', label: 'Grocery', icon: '🛒', color: '#2f9e44', w: 1.5 },
    { id: 'pharmacy', label: 'Pharmacy', icon: '💊', color: '#20c997', w: 1.2 },
    { id: 'atm', label: 'ATM', icon: '🏧', color: '#2980b9', w: 0.6 },
    { id: 'hospital', label: 'Hospital', icon: '🏥', color: '#e03131', w: 0.8 },
    { id: 'bus', label: 'Bus stop', icon: '🚌', color: '#7048e8', w: 1.2 },
    { id: 'toilets', label: 'Toilets', icon: '🚻', color: '#868e96', w: 0.4 },
  ];
  const catMap = Object.fromEntries(CATS.map(c => [c.id, c]));
  const catOf = t => {
    if (!t) return null;
    if (t.highway === 'bus_stop') return 'bus';
    if (t.shop === 'supermarket') return 'supermarket';
    const a = t.amenity; return catMap[a] ? a : null;
  };
  const ENDPOINTS = ['https://overpass-api.de/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
  const WALK_M_PER_MIN = 80;

  // ── persisted prefs / saved places ──
  const S = ctx.state || {};
  const pref = {
    place: typeof S.place === 'string' && S.place ? S.place : 'Covent Garden, London',
    radius: Math.max(100, Math.min(3000, Number(S.radius) || 500)),
    cats: Object.fromEntries(CATS.map(c => [c.id, !(S.cats && S.cats[c.id] === false)])),
    sort: S.sort === 'name' ? 'name' : 'dist',
    view: S.view === 'insights' ? 'insights' : 'list',
    onlySaved: !!S.onlySaved,
    recent: Array.isArray(S.recent) ? S.recent.filter(x => typeof x === 'string').slice(0, 5) : [],
  };
  const save = p => { Object.assign(pref, p); try { ctx.setState(p); } catch {} };
  const saved = {};
  try { for (const { key, value } of (await ctx.store.list()) || []) if (key.startsWith('saved:') && value) saved[key.slice(6)] = value; } catch {}

  // ── DOM ──
  const style = document.createElement('style');
  style.textContent = `.op *{box-sizing:border-box}.op button,.op input{font:inherit}
  .op .chip{display:flex;align-items:center;gap:4px;padding:3px 9px;border-radius:16px;cursor:pointer;font-size:12px;border:2px solid var(--c);background:transparent;color:var(--c)}
  .op .chip.on{background:var(--c);color:#fff}
  .op .btn{padding:4px 10px;border-radius:6px;border:1px solid var(--g);background:transparent;color:inherit;cursor:pointer;font-size:12px}.op .btn.on{background:var(--a);border-color:var(--a);color:#fff}
  .op .row{display:flex;align-items:center;gap:7px;padding:6px 8px;border-bottom:1px solid var(--g);cursor:pointer;font-size:12px}.op .row:hover,.op .row.act{background:var(--s)}
  .op .muted{opacity:.6}.op .h{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.07em;opacity:.55;margin:10px 0 5px}`;
  ctx.mount.appendChild(style);
  const root = document.createElement('div');
  root.className = 'op';
  root.style.cssText = 'display:flex;flex-direction:column;height:100%;overflow:hidden;font-family:system-ui,sans-serif;font-size:13px;';
  root.innerHTML = `
    <div style="display:flex;align-items:center;gap:8px;padding:8px 10px;flex-wrap:wrap;border-bottom:1px solid var(--g);flex-shrink:0">
      <input id="place" placeholder="Enter a place…" list="recent" style="flex:1;min-width:140px;padding:6px 10px;border-radius:6px;border:1px solid var(--g);background:var(--s);color:inherit;outline:none">
      <datalist id="recent"></datalist>
      <label style="display:flex;align-items:center;gap:6px;white-space:nowrap"><span class="muted">Radius</span><input id="radius" type="range" min="100" max="3000" step="100" style="width:110px"><b id="rv" style="min-width:48px"></b></label>
      <button id="go" class="btn on">Search</button>
    </div>
    <div id="chips" style="display:flex;align-items:center;gap:6px;padding:6px 10px;flex-wrap:wrap;border-bottom:1px solid var(--g);flex-shrink:0"></div>
    <div style="display:flex;flex:1;min-height:0;overflow:hidden">
      <div id="map" style="flex:1;min-width:0"></div>
      <div style="width:250px;flex-shrink:0;display:flex;flex-direction:column;border-left:1px solid var(--g);background:var(--s)">
        <div id="ptabs" style="display:flex;gap:4px;padding:6px;border-bottom:1px solid var(--g)"></div>
        <div id="panel" style="flex:1;overflow-y:auto"></div>
      </div>
    </div>
    <div id="status" style="padding:5px 12px;font-size:12px;border-top:1px solid var(--g);flex-shrink:0;min-height:26px;display:flex;align-items:center;gap:8px"></div>`;
  ctx.mount.appendChild(root);
  const $ = id => root.querySelector('#' + id);
  const placeEl = $('place'), radiusEl = $('radius'), panel = $('panel'), statusEl = $('status');
  placeEl.value = pref.place; radiusEl.value = pref.radius;
  function theme() {
    const c = C();
    root.style.background = c.background; root.style.color = c.text;
    root.style.setProperty('--g', c.grid); root.style.setProperty('--a', c.accent);
    root.style.setProperty('--s', DK() ? 'rgba(255,255,255,.05)' : 'rgba(0,0,0,.035)');
  }
  theme();
  const rvLabel = () => { $('rv').textContent = (pref.radius >= 1000 ? (pref.radius / 1000).toFixed(1) + ' km' : pref.radius + ' m'); };
  rvLabel();

  // ── Leaflet ──
  const link = document.createElement('link');
  link.rel = 'stylesheet'; link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css';
  document.head.appendChild(link);
  let L, map = null, mapErr = null;
  try {
    L = (await import('https://esm.sh/leaflet@1.9.4')).default;
    L.Icon.Default.mergeOptions({
      iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
      iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
      shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
    });
    map = L.map($('map'), { maxZoom: ctx.map.maxZoom }).setView([51.511, -0.1226], 15);
    const tiles = L.tileLayer(ctx.map.tileUrl('streets-v2'), { attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom }).addTo(map);
    ctx.onThemeChange(() => { try { tiles.setUrl(ctx.map.tileUrl('streets-v2')); } catch {} theme(); paintAll(); });
    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(ctx.mount); ctx.onCleanup(() => ro.disconnect());
  } catch (e) {
    mapErr = (e && e.message) || String(e);
    $('map').innerHTML = `<div style="padding:30px 14px;text-align:center" class="muted">Map tiles could not load (${esc(mapErr)}). The list and insights still work.</div>`;
  }

  // ── state ──
  let results = [], centre = null, centreName = '', radiusUsed = 0, fetchedAt = null, activeId = null, token = 0;
  const layers = {}; let ring = null, ring2 = null, centreMark = null, status = '';
  const dist = (a, b, c, d) => { const R = 6371000, r = x => x * Math.PI / 180, dl = r(c - a), dn = r(d - b); const q = Math.sin(dl / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(dn / 2) ** 2; return R * 2 * Math.atan2(Math.sqrt(q), Math.sqrt(1 - q)); };
  const walk = m => Math.max(1, Math.round(m / WALK_M_PER_MIN));
  const setStatus = (html, err) => { status = html; statusEl.innerHTML = `<span style="${err ? 'color:#e03131' : ''}">${html}</span><span id="age" class="muted" style="margin-left:auto"></span>`; paintAge(); };
  function paintAge() {
    const a = root.querySelector('#age'); if (!a) return;
    if (!fetchedAt) { a.textContent = ''; return; }
    const m = Math.round((Date.now() - fetchedAt) / 60000);
    a.textContent = m < 1 ? 'OSM data just fetched' : `OSM data fetched ${m} min ago${m >= 30 ? ' — search again to refresh' : ''}`;
  }

  // ── map helpers ──
  function icon(r, hi) {
    const c = catMap[r.cat], sv = !!saved[r.id], s = hi ? 1.3 : 1;
    return L.divIcon({ className: '', iconSize: [26 * s, 26 * s], iconAnchor: [13 * s, 13 * s],
      html: `<div style="width:${26 * s}px;height:${26 * s}px;border-radius:50%;background:${hi ? '#fff' : c.color};border:${sv ? '3px solid #fcc419' : '2px solid ' + (hi ? c.color : 'rgba(0,0,0,.25)')};display:flex;align-items:center;justify-content:center;font-size:${13 * s}px;box-shadow:0 2px 4px rgba(0,0,0,.3)">${c.icon}</div>` });
  }
  function clearMap() {
    if (map) { Object.values(layers).forEach(m => { try { map.removeLayer(m); } catch {} }); [ring, ring2, centreMark].forEach(l => { if (l) try { map.removeLayer(l); } catch {} }); }
    for (const k in layers) delete layers[k];
    ring = ring2 = centreMark = null;
  }
  function visible() {
    let v = results.filter(r => pref.cats[r.cat] && (!pref.onlySaved || saved[r.id]));
    v = v.slice().sort((a, b) => (pref.sort === 'name' ? a.name.localeCompare(b.name) : a.d - b.d));
    return v;
  }
  function syncMarkers() {
    if (!map) return;
    results.forEach(r => {
      const m = layers[r.id]; if (!m) return;
      const show = pref.cats[r.cat] && (!pref.onlySaved || saved[r.id]);
      const on = map.hasLayer(m);
      if (show && !on) map.addLayer(m); else if (!show && on) map.removeLayer(m);
    });
  }
  function setActive(id, emit) {
    if (activeId && layers[activeId]) { const r = results.find(x => x.id === activeId); if (r) layers[activeId].setIcon(icon(r, false)); }
    activeId = id;
    const r = results.find(x => x.id === id);
    if (r && layers[id]) { layers[id].setIcon(icon(r, true)); try { map.panTo(layers[id].getLatLng()); } catch {} }
    paintPanel();
    if (emit && r && ctx.emit) { try { ctx.emit('poi', { name: r.name, category: r.cat, lat: r.lat, lon: r.lon, distance: Math.round(r.d) }); } catch {} }
  }

  // ── panel ──
  function score() {
    let tot = 0, ws = 0;
    const per = CATS.map(c => {
      const list = results.filter(r => r.cat === c.id), n = list.length, near = n ? Math.min(...list.map(r => r.d)) : null;
      const f = near == null ? 0 : 0.7 * (near <= 250 ? 1 : near >= 1500 ? 0 : 1 - (near - 250) / 1250) + 0.3 * Math.min(1, n / 5);
      tot += c.w * f; ws += c.w; return { c, n, near, f };
    });
    return { score: Math.round(100 * tot / ws), per };
  }
  function panelList() {
    const v = visible();
    if (!results.length) return `<div class="muted" style="padding:18px 12px;text-align:center">${status ? '' : 'Search a place to see what is around it.'}</div>`;
    if (!v.length) return `<div class="muted" style="padding:18px 12px;text-align:center">${pref.onlySaved ? 'No saved places in view — tap ☆ on a result.' : 'Every category is switched off.'}</div>`;
    return v.slice(0, 150).map(r => `<div class="row ${r.id === activeId ? 'act' : ''}" data-poi="${r.id}"><span style="font-size:15px">${catMap[r.cat].icon}</span>
      <div style="flex:1;min-width:0"><div style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(r.name)}</div><div class="muted">${Math.round(r.d)} m · ${walk(r.d)} min walk</div></div>
      <button data-save="${r.id}" class="btn" style="border:none;padding:0 4px;font-size:15px" title="${saved[r.id] ? 'Remove from saved' : 'Save this place'}">${saved[r.id] ? '★' : '☆'}</button></div>`).join('');
  }
  function panelInsights() {
    if (!results.length) return `<div class="muted" style="padding:18px 12px;text-align:center">No data to analyse yet.</div>`;
    const { score: sc, per } = score();
    const col = sc >= 70 ? C().up : sc >= 40 ? '#f59e0b' : C().down;
    const lab = sc >= 80 ? 'Everything on your doorstep' : sc >= 60 ? 'Very convenient' : sc >= 40 ? 'Some errands on foot' : sc >= 20 ? 'Car helpful' : 'Sparse for this radius';
    // stacked distance histogram
    const bins = 6, bw = radiusUsed / bins, counts = Array.from({ length: bins }, () => ({}));
    results.forEach(r => { const i = Math.min(bins - 1, Math.floor(r.d / bw)); counts[i][r.cat] = (counts[i][r.cat] || 0) + 1; });
    const mx = Math.max(1, ...counts.map(b => Object.values(b).reduce((s, x) => s + x, 0))), W = 230, H = 70, cw = W / bins;
    const bars = counts.map((b, i) => { let y = H; return CATS.map(c => { const n = b[c.id] || 0; if (!n) return ''; const h = n / mx * H; y -= h; return `<rect x="${i * cw + 2}" y="${y.toFixed(1)}" width="${cw - 4}" height="${h.toFixed(1)}" fill="${c.color}"><title>${c.label}: ${n} within ${Math.round(i * bw)}-${Math.round((i + 1) * bw)} m</title></rect>`; }).join(''); }).join('');
    const ax = [0, 1, 2, 3, 4, 5, 6].filter(i => i % 2 === 0).map(i => `<text x="${Math.min(W - 8, i * cw)}" y="${H + 11}" font-size="8" fill="${C().text}" opacity=".6">${Math.round(i * bw)}</text>`).join('');
    return `<div style="padding:10px">
      <div style="display:flex;align-items:center;gap:10px"><div style="font-size:34px;font-weight:800;color:${col};line-height:1">${sc}</div><div><b>Walk score</b><div class="muted" style="font-size:11px">${lab}</div></div></div>
      <div class="muted" style="font-size:10px;margin-top:4px">Weighted by nearest distance and variety within ${radiusUsed} m — an estimate from OpenStreetMap, not an official rating.</div>
      <div class="h">Nearest of each</div>
      ${per.map(p => `<div style="display:flex;align-items:center;gap:6px;font-size:12px;margin:3px 0;${pref.cats[p.c.id] ? '' : 'opacity:.4'}"><span>${p.c.icon}</span><span style="flex:1">${p.c.label}</span>${p.near == null ? '<span class="muted">none</span>' : `<b>${walk(p.near)} min</b><span class="muted" style="width:30px;text-align:right">${p.n}×</span>`}</div>`).join('')}
      <div class="h">How far out things are (m)</div>
      <svg viewBox="0 0 ${W} ${H + 14}" width="100%">${bars}<line x1="0" x2="${W}" y1="${H}" y2="${H}" stroke="${C().grid}"/>${ax}</svg></div>`;
  }
  function paintPanel() {
    $('ptabs').innerHTML = [['list', `List ${visible().length || ''}`], ['insights', 'Insights']].map(([k, t]) => `<button class="btn ${pref.view === k ? 'on' : ''}" data-view="${k}">${t}</button>`).join('') +
      (pref.view === 'list' ? `<span style="margin-left:auto;display:flex;gap:4px"><button class="btn ${pref.sort === 'dist' ? 'on' : ''}" data-sort="dist" title="Nearest first">m</button><button class="btn ${pref.sort === 'name' ? 'on' : ''}" data-sort="name" title="A–Z">A–Z</button></span>` : '');
    panel.innerHTML = pref.view === 'list' ? panelList() : panelInsights();
  }
  function paintChips() {
    const counts = {}; results.forEach(r => { counts[r.cat] = (counts[r.cat] || 0) + 1; });
    $('chips').innerHTML = CATS.map(c => `<button class="chip ${pref.cats[c.id] ? 'on' : ''}" data-cat="${c.id}" style="--c:${c.color}">${c.icon} ${c.label}${counts[c.id] ? ` <b>${counts[c.id]}</b>` : ''}</button>`).join('') +
      `<button class="btn ${pref.onlySaved ? 'on' : ''}" data-saved style="margin-left:auto">★ Saved ${Object.keys(saved).length || ''}</button>`;
    $('recent').innerHTML = pref.recent.map(r => `<option value="${esc(r)}"></option>`).join('');
  }
  function paintAll() { theme(); paintChips(); paintPanel(); }

  // ── search ──
  async function post(url, ql) {
    return ctx.data.http({ url, method: 'POST', body: ql, headers: { 'content-type': 'text/plain' }, timeoutMs: 30000, cacheSeconds: 900 });
  }
  async function search(over) {
    const my = ++token, over0 = over || {};
    const q = (over0.name || placeEl.value || '').trim();
    if (!q && !(over0.lat != null)) return;
    pref.radius = Math.max(100, Math.min(3000, Number(radiusEl.value) || 500)); rvLabel();
    results = []; activeId = null; clearMap(); paintAll();
    let lat, lon, name;
    if (over0.lat != null && over0.lon != null) { lat = over0.lat; lon = over0.lon; name = over0.name || `${lat.toFixed(4)}, ${lon.toFixed(4)}`; placeEl.value = name; }
    else {
      setStatus(`⏳ Geocoding “${esc(q)}”…`);
      try {
        const g = await ctx.data.http({ url: `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=jsonv2&limit=1`, headers: { 'Accept-Language': 'en' }, cacheSeconds: 300 });
        if (my !== token) return;
        if (g.status !== 200) return setStatus(`❌ Geocoder answered HTTP ${g.status}. Try again in a moment.`, true);
        if (!Array.isArray(g.data) || !g.data.length) return setStatus(`❌ Place not found: “${esc(q)}”. Try a street, district or city.`, true);
        lat = Number(g.data[0].lat); lon = Number(g.data[0].lon); name = (g.data[0].display_name || q).split(',').slice(0, 2).join(',');
        if (!isFinite(lat) || !isFinite(lon)) return setStatus('❌ The geocoder returned an invalid location.', true);
      } catch (e) { if (my === token) setStatus(`❌ Geocode failed: ${esc(e && e.message)}`, true); return; }
    }
    centre = { lat, lon }; centreName = name; radiusUsed = pref.radius;
    save({ place: q || name, radius: pref.radius, recent: [q || name, ...pref.recent.filter(x => x !== (q || name))].slice(0, 5) });
    if (map) {
      map.setView([lat, lon], radiusUsed <= 300 ? 17 : radiusUsed <= 700 ? 16 : radiusUsed <= 1500 ? 15 : 14);
      ring = L.circle([lat, lon], { radius: radiusUsed, color: C().accent, fillColor: C().accent, fillOpacity: 0.05, weight: 2 }).addTo(map);
      ring2 = L.circle([lat, lon], { radius: radiusUsed / 2, color: C().accent, fill: false, weight: 1, dashArray: '4 4' }).addTo(map);
      centreMark = L.circleMarker([lat, lon], { radius: 4, color: C().accent, fillColor: C().accent, fillOpacity: 1 }).addTo(map);
    }
    const around = `(around:${radiusUsed},${lat},${lon})`;
    const ql = `[out:json][timeout:25];(nwr["amenity"~"^(cafe|restaurant|pharmacy|atm|hospital|toilets)$"]${around};nwr["shop"="supermarket"]${around};node["highway"="bus_stop"]${around};);out center 700;`;
    setStatus(`⏳ Asking OpenStreetMap what is within ${radiusUsed} m…`);
    let res = null, lastErr = '';
    for (const url of ENDPOINTS) {
      const t0 = Date.now();
      try {
        const r = await post(url, ql);
        if (my !== token) return;
        if (r.status === 200 && r.data && Array.isArray(r.data.elements)) { res = r; break; }
        lastErr = r.status === 429 ? 'rate-limited' : r.status === 400 ? 'query rejected (area too large?)' : `HTTP ${r.status}`;
      } catch (e) { if (my !== token) return; lastErr = (e && e.message) || 'network error'; }
      setStatus(`⏳ ${esc(lastErr)} — trying the backup Overpass server…`);
    }
    if (!res) return setStatus(`❌ Overpass is not answering (${esc(lastErr)}). ${radiusUsed > 1500 ? `Try a radius under ${Math.round(radiusUsed * 0.6)} m.` : 'Wait a minute and search again.'}`, true);
    const seen = new Set();
    for (const el of res.data.elements) {
      const la = el.lat ?? (el.center && el.center.lat), lo = el.lon ?? (el.center && el.center.lon), cat = catOf(el.tags);
      if (la == null || lo == null || !cat) continue;
      const id = `${el.type}-${el.id}`; if (seen.has(id)) continue; seen.add(id);
      const t = el.tags || {};
      results.push({ id, lat: la, lon: lo, cat, name: t.name || t['name:en'] || t.operator || catMap[cat].label, d: dist(lat, lon, la, lo) });
    }
    results.sort((a, b) => a.d - b.d);
    fetchedAt = Date.now();
    if (map) results.forEach(r => { const m = L.marker([r.lat, r.lon], { icon: icon(r, false) }); m.on('click', () => setActive(r.id, true)); layers[r.id] = m; });
    syncMarkers(); paintAll();
    if (!results.length) return setStatus(`ℹ️ Nothing from these categories within ${radiusUsed} m of ${esc(centreName)}. Widen the radius.`);
    setStatus(`✅ ${results.length} places within ${radiusUsed} m of <b>${esc(centreName)}</b>${results.length >= 700 ? ' (capped at 700)' : ''}`);
    if (ctx.emit && !over0.fromEvent) { try { ctx.emit('place', { lat, lon, name: centreName }); } catch {} }
  }

  // ── events ──
  root.addEventListener('click', e => {
    const t = e.target.closest && e.target.closest('[data-cat],[data-saved],[data-view],[data-sort],[data-poi],[data-save],#go');
    if (!t) return;
    const d = t.dataset;
    if (t.id === 'go') search();
    else if (d.cat) { save({ cats: { ...pref.cats, [d.cat]: !pref.cats[d.cat] } }); syncMarkers(); paintAll(); }
    else if (d.saved !== undefined) { save({ onlySaved: !pref.onlySaved }); syncMarkers(); paintAll(); }
    else if (d.view) { save({ view: d.view }); paintPanel(); }
    else if (d.sort) { save({ sort: d.sort }); paintPanel(); }
    else if (d.save) toggleSave(d.save);
    else if (d.poi) setActive(d.poi, true);
  });
  async function toggleSave(id) {
    const r = results.find(x => x.id === id); if (!r) return;
    if (saved[id]) { delete saved[id]; try { await ctx.store.delete('saved:' + id); } catch {} }
    else { saved[id] = { name: r.name, cat: r.cat, lat: r.lat, lon: r.lon }; try { await ctx.store.put('saved:' + id, saved[id]); } catch {} }
    if (layers[id]) layers[id].setIcon(icon(r, id === activeId));
    syncMarkers(); paintAll();
  }
  placeEl.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); search(); } });
  let deb = null;
  radiusEl.addEventListener('input', () => { pref.radius = Number(radiusEl.value); rvLabel(); clearTimeout(deb); deb = setTimeout(() => search(), 700); });
  ctx.onCleanup(() => { clearTimeout(deb); token++; if (map) try { map.remove(); } catch {} link.remove(); });
  const age = setInterval(paintAge, 30000); ctx.onCleanup(() => clearInterval(age));
  if (ctx.on) {
    const off = ctx.on('place', p => { if (p && Number.isFinite(p.lat) && Number.isFinite(p.lon) && !(centre && Math.abs(centre.lat - p.lat) < 1e-5 && Math.abs(centre.lon - p.lon) < 1e-5)) search({ lat: p.lat, lon: p.lon, name: p.name, fromEvent: true }); });
    if (typeof off === 'function') ctx.onCleanup(off);
  }

  paintAll();
  setStatus('⏳ Loading…');
  await search();
}
