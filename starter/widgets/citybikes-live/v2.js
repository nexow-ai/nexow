// CityBikes: nearest stations on map, pinned favourites, 60s refresh, offline handling.
export async function render(ctx) {
  const C = ctx.theme.colors;
  const root = ctx.mount;
  root.style.cssText = `height:100%;display:flex;flex-direction:column;box-sizing:border-box;color:${C.text};background:${C.background};font:13px system-ui,sans-serif;min-width:0`;
  root.innerHTML = `<div style="padding:12px">Loading…</div>`;
  const S = ctx.state || {};
  let city = S.city || 'Paris';
  let favs = Array.isArray(S.favs) ? S.favs : []; // [{net,id,name}]
  let net = null, origin = null, stations = [], updated = S.updated || null, err = '', timer = null, busy = false, L = null, map = null, layer = null, gen = 0;
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const dist = (a, b, c, d) => { const r = x => x * Math.PI / 180; const h = Math.sin(r(c - a) / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(r(d - b) / 2) ** 2; return 12742 * Math.asin(Math.sqrt(h)); };
  const ago = t => { if (!t) return '—'; const s = Math.max(0, Math.round((Date.now() - t) / 1000)); return s < 60 ? s + 's ago' : s < 3600 ? Math.round(s / 60) + ' min ago' : Math.round(s / 3600) + ' h ago'; };
  const bars = s => {
    if (s.free_bikes == null && s.empty_slots == null) return `<span style="opacity:.6">no data</span>`;
    const b = s.free_bikes ?? 0, d = s.empty_slots ?? 0, t = Math.max(1, b + d);
    return `<span style="display:inline-flex;width:90px;height:8px;border-radius:4px;overflow:hidden;background:${C.grid};vertical-align:middle"><i style="width:${b / t * 100}%;background:${C.up}"></i><i style="width:${d / t * 100}%;background:${C.accent}"></i></span> <b>${b}</b>🚲 <b>${d}</b>🅿`;
  };
  root.innerHTML = `<div style="padding:8px;display:flex;gap:6px;flex-wrap:wrap;align-items:center">
    <input id="q" style="flex:1;min-width:120px;min-height:40px;font-size:16px;padding:0 8px;box-sizing:border-box" placeholder="City">
    <button id="go" style="min-height:40px;padding:0 12px">Search</button><button id="rf" style="min-height:40px;padding:0 12px" aria-label="Refresh now">⟳</button></div>
    <div id="st" style="padding:0 8px 4px;font-size:12px;opacity:.85" aria-live="polite"></div>
    <div id="body" style="flex:1;overflow:auto;min-height:0"><div id="fav"></div><div id="map" style="height:240px;min-height:200px"></div><div id="list"></div></div>`;
  const $ = id => root.querySelector('#' + id);
  $('q').value = city;
  const save = () => ctx.setState({ city, favs, updated });
  const isFav = s => favs.some(f => f.net === net?.id && f.id === s.id);
  function toggle(id) {
    const s = stations.find(x => x.id === id); if (!s) return;
    favs = isFav(s) ? favs.filter(f => !(f.net === net.id && f.id === id)) : [...favs, { net: net.id, id, name: s.name, city: net.location?.city }];
    save(); paint();
  }
  function row(s, extra = '') {
    const f = isFav(s);
    return `<div style="display:flex;align-items:center;gap:8px;padding:4px 8px;min-height:44px;border-top:1px solid ${C.grid}">
      <button data-pin="${esc(s.id)}" aria-label="${f ? 'Unpin' : 'Pin'} ${esc(s.name)}" aria-pressed="${f}" style="min-width:44px;min-height:44px;background:none;border:0;font-size:20px;cursor:pointer;color:${f ? '#f5b301' : C.text}">${f ? '★' : '☆'}</button>
      <div style="flex:1;min-width:0"><div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(s.name)}</div><div>${bars(s)}</div></div><div style="opacity:.7;white-space:nowrap">${extra}</div></div>`;
  }
  function paint() {
    const st = $('st');
    const offline = stations.length && stations.every(s => s.free_bikes == null);
    const stale = updated && Date.now() - updated > 180000;
    st.innerHTML = `${esc(net?.name || '')}${net ? ' · ' : ''}Updated ${ago(updated)} (auto-refresh 60 s)` +
      (err ? `<div style="color:${C.down}">⚠ ${esc(err)}${stations.length ? ' — showing last data.' : ''}</div>` : '') +
      (offline ? `<div style="color:${C.down}">⚠ Network reports no live station data (offline).</div>` : '') +
      (stale && !err ? `<div style="color:${C.down}">Data may be stale.</div>` : '');
    const mine = favs.filter(f => f.net === net?.id).map(f => stations.find(s => s.id === f.id) || { id: f.id, name: f.name + ' (missing)' });
    const other = favs.filter(f => f.net !== net?.id);
    $('fav').innerHTML = favs.length ? `<div style="padding:4px 8px;font-weight:600">★ Favourites</div>` + mine.map(s => row(s)).join('') +
      other.map(f => `<div style="padding:6px 8px 6px 60px;opacity:.65;border-top:1px solid ${C.grid}">${esc(f.name)} <small>(${esc(f.city || f.net)} — search that city to see live)</small> <button data-unpin="${esc(f.net)}|${esc(f.id)}" style="min-height:32px">Remove</button></div>`).join('') : `<div style="padding:4px 8px;opacity:.7">Tap ☆ on a station to pin it.</div>`;
    const near = nearest();
    $('list').innerHTML = `<div style="padding:4px 8px;font-weight:600">Nearest stations</div>` + near.map(s => row(s, s.d.toFixed(2) + ' km')).join('');
    drawMap(near);
  }
  const nearest = () => origin ? stations.map(s => ({ ...s, d: dist(origin.lat, origin.lng, s.latitude, s.longitude) })).sort((a, b) => a.d - b.d).slice(0, 15) : [];
  async function drawMap(near) {
    if (!L) {
      L = (await import('https://esm.sh/leaflet@1.9.4')).default;
      const k = document.createElement('link'); k.rel = 'stylesheet'; k.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css'; document.head.appendChild(k);
    }
    if (!map) {
      map = L.map($('map'), { maxZoom: ctx.map.maxZoom });
      const tl = L.tileLayer(ctx.map.tileUrl(), { attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom }).addTo(map);
      ctx.onThemeChange(() => tl.setUrl(ctx.map.tileUrl()));
      layer = L.layerGroup().addTo(map);
      const ro = new ResizeObserver(() => map.invalidateSize()); ro.observe(root); ctx.onCleanup(() => { ro.disconnect(); map.remove(); });
    }
    layer.clearLayers();
    if (!origin) return;
    const pts = [[origin.lat, origin.lng]];
    L.circleMarker([origin.lat, origin.lng], { radius: 6, color: C.accent }).addTo(layer);
    near.forEach(s => {
      const b = s.free_bikes, d = s.empty_slots, t = Math.max(1, (b ?? 0) + (d ?? 0));
      const html = `<div style="background:${C.background};color:${C.text};border:1px solid ${C.grid};border-radius:4px;padding:1px 3px;font:11px system-ui;white-space:nowrap;transform:translate(-50%,-50%)">${b ?? '?'}🚲 ${d ?? '?'}🅿<div style="display:flex;height:4px;background:${C.grid}"><i style="width:${(b ?? 0) / t * 100}%;background:${C.up}"></i><i style="width:${(d ?? 0) / t * 100}%;background:${C.accent}"></i></div></div>`;
      L.marker([s.latitude, s.longitude], { title: s.name, icon: L.divIcon({ html, className: '', iconSize: [0, 0] }) }).addTo(layer);
      pts.push([s.latitude, s.longitude]);
    });
    if (pts.length > 1) map.fitBounds(pts, { padding: [20, 20] }); else map.setView(pts[0], 14);
  }
  async function loadStations() {
    const r = await ctx.data.http({ url: `https://api.citybik.es/v2/networks/${encodeURIComponent(net.id)}`, timeoutMs: 15000 });
    if (r.status !== 200 || !r.data?.network) throw new Error(`Network ${net.id} unavailable (HTTP ${r.status})`);
    stations = (r.data.network.stations || []).filter(s => s.latitude != null && s.longitude != null);
    updated = Date.now(); err = ''; save();
  }
  async function refresh() {
    if (busy || !net) return; busy = true;
    try { await loadStations(); } catch (e) { err = e.message || 'Refresh failed'; }
    busy = false; paint();
  }
  async function search() {
    const my = ++gen; city = $('q').value.trim() || city; save();
    $('st').textContent = 'Searching…'; err = '';
    try {
      const g = await ctx.map.geocode(city);
      if (my !== gen) return;
      if (!g.length) { $('st').textContent = `No place found for “${city}”.`; return; }
      origin = { lat: g[0].lat, lng: g[0].lng };
      const r = await ctx.data.http({ url: 'https://api.citybik.es/v2/networks?fields=id,name,location', cacheSeconds: 3600, timeoutMs: 20000 });
      if (r.status !== 200) throw new Error(`Network list HTTP ${r.status}`);
      let best = null, bd = 1e9;
      for (const n of r.data?.networks || []) { const l = n.location; if (!l) continue; const d = dist(origin.lat, origin.lng, l.latitude, l.longitude); if (d < bd) { bd = d; best = n; } }
      if (!best || bd > 40) { net = null; stations = []; $('st').textContent = `No bike-share network within 40 km of “${city}”.`; paint(); return; }
      net = best; stations = []; await loadStations();
    } catch (e) { err = e.message || 'Search failed'; }
    if (my === gen) paint();
  }
  root.addEventListener('click', e => {
    const p = e.target.closest('[data-pin]'); if (p) return toggle(p.dataset.pin);
    const u = e.target.closest('[data-unpin]'); if (u) { const [n, i] = u.dataset.unpin.split('|'); favs = favs.filter(f => !(f.net === n && f.id === i)); save(); paint(); }
  });
  $('go').onclick = search; $('rf').onclick = refresh;
  $('q').addEventListener('keydown', e => { if (e.key === 'Enter') search(); });
  const start = () => { clearInterval(timer); timer = setInterval(() => { if (!ctx.paused) refresh(); }, 60000); };
  ctx.onPause(() => clearInterval(timer));
  ctx.onResume(() => { refresh(); start(); });
  const tick = setInterval(() => { if (!ctx.paused && net) paint(); }, 15000);
  ctx.onCleanup(() => { clearInterval(timer); clearInterval(tick); });
  ctx.actions?.setReadout?.(() => ({ city, network: net?.name, favourites: favs.length, updated }));
  start();
  await search();
}
