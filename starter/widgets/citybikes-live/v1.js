// CityBikes: pick a city, find nearest bike-share network, map nearest stations with bikes/docks bars.
export async function render(ctx) {
  const c = ctx.theme.colors;
  ctx.mount.innerHTML = `<div style="padding:12px;color:${c.text};font:14px system-ui">Loading…</div>`;
  const N = 15;
  let city = ctx.state.city ?? 'Paris';
  let L, map, layer, ro;
  const root = document.createElement('div');
  root.style.cssText = `display:flex;flex-direction:column;height:100%;min-height:320px;color:${c.text};font:14px system-ui;box-sizing:border-box`;
  root.innerHTML = `<div style="display:flex;gap:6px;padding:8px;flex-wrap:wrap"><input class=q style="flex:1;min-width:140px;height:40px;font-size:16px;padding:0 8px;box-sizing:border-box" placeholder="City"><button class=go style="height:44px;min-width:60px">Find</button></div>
  <div class=st style="padding:0 8px 6px;font-size:12px;opacity:.8"></div>
  <div class=map style="flex:1;min-height:220px"></div>
  <div class=list style="max-height:30%;overflow:auto;padding:4px 8px"></div>`;
  ctx.mount.innerHTML = ''; ctx.mount.appendChild(root);
  const q = root.querySelector('.q'), st = root.querySelector('.st'), list = root.querySelector('.list');
  q.value = city;
  const esc = s => String(s ?? '').replace(/[&<>"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));
  const dist = (a, b, x, y) => { const r = Math.PI / 180, dx = (y - b) * r * Math.cos((a + x) / 2 * r), dy = (x - a) * r; return Math.hypot(dx, dy) * 6371000; };
  const bars = (s, w) => { const t = Math.max(1, (s.free_bikes || 0) + (s.empty_slots || 0)); const b = Math.round((s.free_bikes || 0) / t * 100), d = Math.round((s.empty_slots || 0) / t * 100);
    return `<div style="width:${w}px;height:6px;background:#8884;border-radius:3px;display:flex;overflow:hidden"><i style="width:${b}%;background:#2e9e5b"></i><i style="width:${d}%;background:#4a8fe7"></i></div>`; };
  async function init() {
    L = (await import('https://esm.sh/leaflet@1.9.4')).default;
    const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css'; document.head.appendChild(l);
    map = L.map(root.querySelector('.map'), { maxZoom: ctx.map.maxZoom }).setView([48.85, 2.35], 13);
    const t = L.tileLayer(ctx.map.tileUrl(), { attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom }).addTo(map);
    ctx.onThemeChange(() => t.setUrl(ctx.map.tileUrl()));
    layer = L.layerGroup().addTo(map);
    ro = new ResizeObserver(() => map.invalidateSize()); ro.observe(ctx.mount);
    ctx.onCleanup(() => { ro.disconnect(); map.remove(); });
  }
  async function search() {
    city = q.value.trim(); if (!city) return;
    ctx.setState({ city });
    st.textContent = 'Searching…';
    try {
      const g = await ctx.map.geocode(city);
      if (!g.length) { st.textContent = `No place found for "${city}".`; return; }
      const { lat, lng } = g[0];
      const r = await ctx.data.http({ url: 'https://api.citybik.es/v2/networks?fields=id,name,location', cacheSeconds: 3600, timeoutMs: 20000 });
      const nets = r.data?.networks;
      if (r.status !== 200 || !nets) throw new Error('CityBikes HTTP ' + r.status);
      const best = nets.filter(n => n.location).map(n => ({ n, d: dist(lat, lng, n.location.latitude, n.location.longitude) })).sort((a, b) => a.d - b.d)[0];
      if (!best || best.d > 40000) { st.textContent = `No bike-share network near ${city}.`; layer.clearLayers(); list.innerHTML = ''; return; }
      const nr = await ctx.data.http({ url: 'https://api.citybik.es/v2/networks/' + encodeURIComponent(best.n.id), timeoutMs: 20000 });
      const sts = nr.data?.network?.stations;
      if (nr.status !== 200 || !sts) throw new Error('Network HTTP ' + nr.status);
      const near = sts.filter(s => s.latitude != null).map(s => ({ ...s, d: dist(lat, lng, s.latitude, s.longitude) })).sort((a, b) => a.d - b.d).slice(0, N);
      layer.clearLayers();
      L.circleMarker([lat, lng], { radius: 6, color: '#e55' }).addTo(layer).bindTooltip('You: ' + city);
      near.forEach(s => {
        const icon = L.divIcon({ className: '', iconSize: [52, 30], iconAnchor: [26, 15], html: `<div style="background:#fffe;color:#111;border-radius:6px;padding:2px 3px;font:700 11px system-ui;text-align:center;box-shadow:0 1px 3px #0006">${s.free_bikes ?? '?'}🚲 ${s.empty_slots ?? '?'}🅿${bars(s, 46)}</div>` });
        L.marker([s.latitude, s.longitude], { icon }).addTo(layer).bindPopup(`<b>${esc(s.name)}</b><br>${s.free_bikes} bikes · ${s.empty_slots} free docks`);
      });
      if (near.length) map.fitBounds(L.latLngBounds([[lat, lng], ...near.map(s => [s.latitude, s.longitude])]), { padding: [30, 30] });
      list.innerHTML = near.map(s => `<div style="display:flex;align-items:center;gap:8px;min-height:36px;border-top:1px solid #8883"><div style="flex:1;min-width:0"><div style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(s.name)}</div>${bars(s, 120)}</div><div style="font-size:12px;text-align:right;white-space:nowrap"><span style="color:#2e9e5b">${s.free_bikes ?? '?'} bikes</span> · <span style="color:#4a8fe7">${s.empty_slots ?? '?'} docks</span><br>${Math.round(s.d)} m</div></div>`).join('') || 'No stations.';
      const ts = near[0]?.timestamp ? new Date(near[0].timestamp.replace('+00:00Z', 'Z')) : null;
      st.textContent = `${best.n.name} (${best.n.location.city ?? ''}) · ${near.length} nearest stations` + (ts && !isNaN(ts) ? ` · data ${ts.toLocaleTimeString()}` : '');
    } catch (e) { st.textContent = 'Error: ' + e.message; }
  }
  root.querySelector('.go').onclick = search;
  q.addEventListener('keydown', e => { if (e.key === 'Enter') search(); });
  try { await init(); } catch (e) { st.textContent = 'Map failed: ' + e.message; return; }
  ctx.onCleanup(ctx.onResume(() => search()));
  search();
}
