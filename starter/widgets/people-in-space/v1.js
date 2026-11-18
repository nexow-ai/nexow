// ISS live position + 90 min ground track on built-in map (api.wheretheiss.at, HTTPS keyless)
// Contract: read-only; units km, km/h; track = 10 points at 10-min steps; stale data kept in ctx.state.
export async function render(ctx) {
  const c = ctx.theme.colors;
  ctx.mount.innerHTML = `<div style="display:flex;flex-direction:column;height:100%;min-height:280px;color:${c.text};background:${c.background};font:14px system-ui">
  <div id="st" style="display:flex;flex-wrap:wrap;gap:6px 16px;padding:8px 10px">Loading ISS position…</div>
  <div id="map" style="flex:1;min-height:200px"></div></div>`;
  const $ = (s) => ctx.mount.querySelector(s);
  const API = 'https://api.wheretheiss.at/v1/satellites/25544';
  const last = ctx.state.last;
  let L, map, marker, line1, timer, dead = false, lastTrack = 0;
  const paint = (d, stale, err) => {
    const age = Math.max(0, Math.round(Date.now() / 1000 - d.timestamp));
    $('#st').innerHTML = `<b>ISS</b><span>Alt ${d.altitude.toFixed(0)} km</span><span>Speed ${Math.round(d.velocity).toLocaleString()} km/h (${(d.velocity / 3600).toFixed(2)} km/s)</span><span>${d.latitude.toFixed(2)}°, ${d.longitude.toFixed(2)}°</span><span style="opacity:.7">${stale ? 'STALE · ' : ''}updated ${age}s ago${err ? ' · ' + err : ''}</span>`;
  };
  if (last) paint(last, true);
  const splitTrack = (pts) => {
    const segs = [[]];
    pts.forEach((p, i) => {
      if (i && Math.abs(p[1] - pts[i - 1][1]) > 180) segs.push([]);
      segs[segs.length - 1].push(p);
    });
    return segs;
  };
  async function track(now) {
    const ts = Array.from({ length: 10 }, (_, i) => now + i * 600);
    const r = await ctx.data.http({ url: `${API}/positions?timestamps=${ts.join(',')}&units=kilometers`, cacheSeconds: 300 });
    if (r.status !== 200 || !Array.isArray(r.data)) throw new Error('track HTTP ' + r.status);
    return r.data.map((p) => [p.latitude, p.longitude]);
  }
  async function load() {
    if (dead || ctx.paused) return;
    try {
      const r = await ctx.data.http({ url: API, cacheSeconds: 5 });
      if (r.status !== 200 || !r.data) throw new Error('HTTP ' + r.status);
      const d = r.data;
      ctx.setState({ last: d });
      paint(d);
      if (!map) return;
      marker.setLatLng([d.latitude, d.longitude]);
      if (Date.now() - lastTrack > 120000) {
        lastTrack = Date.now();
        line1.setLatLngs(splitTrack(await track(Math.floor(Date.now() / 1000))));
      }
      if (!ctx.state.panned) map.panTo([d.latitude, d.longitude]);
    } catch (e) {
      if (ctx.state.last) paint(ctx.state.last, true, e.message);
      else $('#st').textContent = 'Error: ' + e.message;
    }
  }
  try {
    L = (await import('https://esm.sh/leaflet@1.9.4')).default;
    const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css'; document.head.appendChild(l);
    const s0 = last ? [last.latitude, last.longitude] : [0, 0];
    map = L.map($('#map'), { maxZoom: ctx.map.maxZoom, worldCopyJump: true }).setView(s0, 3);
    const tiles = L.tileLayer(ctx.map.tileUrl(), { attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom }).addTo(map);
    ctx.onCleanup(ctx.onThemeChange(() => tiles.setUrl(ctx.map.tileUrl())));
    marker = L.circleMarker(s0, { radius: 8, color: '#fff', weight: 2, fillColor: c.accent || '#e33', fillOpacity: 1 }).addTo(map);
    line1 = L.polyline([], { color: c.accent || '#e33', weight: 3, dashArray: '6 6' }).addTo(map);
    map.on('dragstart', () => ctx.setState({ panned: true }));
    const ro = new ResizeObserver(() => map.invalidateSize()); ro.observe(ctx.mount);
    ctx.onCleanup(() => { ro.disconnect(); map.remove(); });
  } catch (e) {
    $('#map').textContent = 'Map failed: ' + e.message;
  }
  await load();
  const start = () => { clearInterval(timer); timer = setInterval(load, 10000); };
  start();
  ctx.onPause(() => clearInterval(timer));
  ctx.onResume(() => { load(); start(); });
  ctx.onCleanup(() => { dead = true; clearInterval(timer); });
}
