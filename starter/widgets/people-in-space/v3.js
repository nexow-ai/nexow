// ISS live position + 90 min ground track + "who is overhead" readout for a persisted picked place (api.wheretheiss.at, HTTPS keyless)
// Contract: read-only; km, km/h; place persisted in ctx.state.place {lat,lng}; last good reading kept in ctx.state.last with its ORIGINAL timestamp; feed failures shown as a banner with Retry.
export async function render(ctx) {
  const c = ctx.theme.colors;
  ctx.mount.innerHTML = `<div style="display:flex;flex-direction:column;height:100%;min-height:280px;color:${c.text};background:${c.background};font:14px system-ui">
  <div id="err" role="alert" style="display:none;margin:6px 10px 0;padding:8px 10px;border-radius:6px;border:1px solid #d9822b;background:rgba(217,130,43,.15)"></div>
  <div id="st" style="display:flex;flex-wrap:wrap;gap:6px 16px;padding:8px 10px">Loading ISS position…</div>
  <div id="ov" style="padding:0 10px 8px;display:flex;flex-wrap:wrap;gap:4px 16px"></div>
  <div id="map" style="flex:1;min-height:200px"></div></div>`;
  const $ = (s) => ctx.mount.querySelector(s);
  const API = 'https://api.wheretheiss.at/v1/satellites/25544';
  const last = ctx.state.last;
  let L, map, marker, line1, pin, timer, dead = false, lastTrack = 0, failing = null;
  const rad = Math.PI / 180, R = 6371;
  const vec = (lat, lon, r) => [r * Math.cos(lat * rad) * Math.cos(lon * rad), r * Math.cos(lat * rad) * Math.sin(lon * rad), r * Math.sin(lat * rad)];
  function sunElev(lat, lon) {
    const n = Date.now() / 86400000 - 10957.5;
    const Lm = 280.46 + 0.9856474 * n, g = (357.528 + 0.9856003 * n) * rad;
    const lam = (Lm + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad, eps = 23.439 * rad;
    const dec = Math.asin(Math.sin(eps) * Math.sin(lam)), ra = Math.atan2(Math.cos(eps) * Math.sin(lam), Math.cos(lam));
    const ha = (280.46061837 + 360.98564736629 * n + lon) * rad - ra;
    return Math.asin(Math.sin(lat * rad) * Math.sin(dec) + Math.cos(lat * rad) * Math.cos(dec) * Math.cos(ha)) / rad;
  }
  const ago = (s) => s < 90 ? s + 's' : s < 5400 ? Math.round(s / 60) + ' min' : (s / 3600).toFixed(1) + ' h';
  function overhead(d, stale) {
    const p = ctx.state.place, el = $('#ov');
    if (!p) { el.innerHTML = '<span style="opacity:.7">Tap the map to pick a place for the "who is overhead" readout.</span>'; return; }
    if (!d) { el.innerHTML = `<span><b>Place</b> ${p.lat.toFixed(2)}°, ${p.lng.toFixed(2)}°</span><span style="opacity:.7">Waiting for an ISS position…</span>`; return; }
    const o = vec(p.lat, p.lng, R), s = vec(d.latitude, d.longitude, R + d.altitude);
    const dv = s.map((v, i) => v - o[i]), range = Math.hypot(...dv);
    const up = vec(p.lat, p.lng, 1), elev = Math.asin(dv.reduce((a, v, i) => a + v * up[i], 0) / range) / rad;
    const dl = (d.longitude - p.lng) * rad, dp = (d.latitude - p.lat) * rad;
    const h = Math.sin(dp / 2) ** 2 + Math.cos(p.lat * rad) * Math.cos(d.latitude * rad) * Math.sin(dl / 2) ** 2;
    const ground = 2 * R * Math.asin(Math.sqrt(h));
    const sun = sunElev(p.lat, p.lng), dark = sun < -6, lit = d.visibility !== 'eclipsed';
    let v;
    if (stale) v = 'Visibility unknown — live position unavailable';
    else if (elev <= 0) v = 'Below the horizon';
    else if (!dark) v = 'Above horizon, but the sky is too bright (sun ' + sun.toFixed(0) + '°)';
    else if (!lit) v = 'Above horizon but in Earth\'s shadow — not visible';
    else v = elev >= 10 ? '✅ Visible now' : 'Visible but very low';
    el.innerHTML = `<span><b>Place</b> ${p.lat.toFixed(2)}°, ${p.lng.toFixed(2)}°</span><span>${stale ? 'Last-known ' : ''}ground distance ${Math.round(ground).toLocaleString()} km</span><span>Slant range ${Math.round(range).toLocaleString()} km</span><span>Elevation ${elev.toFixed(0)}°</span><span><b>${v}</b></span><span style="opacity:.7">${dark ? 'Dark sky' : 'Daylight/twilight'} at place · evaluated now, not a pass forecast</span>`;
  }
  function banner() {
    const e = $('#err');
    if (!failing) { e.style.display = 'none'; return; }
    const d = ctx.state.last;
    const off = typeof navigator !== 'undefined' && navigator.onLine === false;
    const why = off ? 'You appear to be offline.' : 'The ISS position feed (api.wheretheiss.at) is not responding (' + failing + ').';
    const when = d ? ` Showing the last known position from ${new Date(d.timestamp * 1000).toLocaleTimeString()} (${ago(Math.max(0, Math.round(Date.now() / 1000 - d.timestamp)))} ago); the ISS has moved since. Retrying every 10 s.` : ' No earlier position is saved yet. Retrying every 10 s.';
    e.innerHTML = `<b>Feed down.</b> ${why}${when} <button id="rt" style="min-height:32px;margin-left:6px;cursor:pointer">Retry now</button>`;
    e.style.display = 'block';
    e.querySelector('#rt').onclick = () => load(true);
  }
  const paint = (d, stale) => {
    const age = Math.max(0, Math.round(Date.now() / 1000 - d.timestamp));
    $('#st').innerHTML = `<b>ISS</b><span>Alt ${d.altitude.toFixed(0)} km</span><span>Speed ${Math.round(d.velocity).toLocaleString()} km/h (${(d.velocity / 3600).toFixed(2)} km/s)</span><span>${d.latitude.toFixed(2)}°, ${d.longitude.toFixed(2)}°</span><span style="opacity:.7">${stale ? 'STALE · last known · ' : ''}reading from ${new Date(d.timestamp * 1000).toLocaleTimeString()} (${ago(age)} ago)</span>`;
    overhead(d, stale);
    banner();
  };
  if (last) paint(last, true); else overhead(null);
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
  async function load(force) {
    if (dead || (ctx.paused && !force)) return;
    let d;
    try {
      const r = await ctx.data.http({ url: API, cacheSeconds: force ? 0 : 5 });
      if (r.status !== 200 || !r.data || typeof r.data.latitude !== 'number') throw new Error(r.status === 200 ? 'bad response' : 'HTTP ' + r.status);
      d = r.data;
    } catch (e) {
      if (dead) return;
      failing = e.message || 'network error';
      if (ctx.state.last) paint(ctx.state.last, true);
      else { $('#st').innerHTML = '<b>ISS position unavailable</b>'; banner(); }
      return;
    }
    failing = null;
    ctx.setState({ last: d });
    paint(d);
    if (!map) return;
    marker.setLatLng([d.latitude, d.longitude]);
    if (!ctx.state.panned) map.panTo([d.latitude, d.longitude]);
    if (Date.now() - lastTrack > 120000) {
      lastTrack = Date.now();
      try { line1.setLatLngs(splitTrack(await track(Math.floor(Date.now() / 1000)))); } catch (e) { lastTrack = 0; }
    }
  }
  try {
    L = (await import('https://esm.sh/leaflet@1.9.4')).default;
    const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css'; document.head.appendChild(l);
    const s0 = last ? [last.latitude, last.longitude] : [0, 0];
    map = L.map($('#map'), { maxZoom: ctx.map.maxZoom, worldCopyJump: true }).setView(s0, 3);
    const tiles = L.tileLayer(ctx.map.tileUrl(), { attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom }).addTo(map);
    ctx.onCleanup(ctx.onThemeChange(() => tiles.setUrl(ctx.map.tileUrl())));
    marker = L.circleMarker(s0, { radius: 8, color: '#fff', weight: 2, fillColor: failing ? '#888' : (c.accent || '#e33'), fillOpacity: 1 }).addTo(map).bindTooltip('ISS (last known if feed is down)');
    line1 = L.polyline([], { color: c.accent || '#e33', weight: 3, dashArray: '6 6' }).addTo(map);
    const setPin = (p) => {
      if (pin) pin.setLatLng([p.lat, p.lng]);
      else pin = L.circleMarker([p.lat, p.lng], { radius: 6, color: '#fff', weight: 2, fillColor: '#2a7de1', fillOpacity: 1 }).addTo(map).bindTooltip('Your place');
    };
    if (ctx.state.place) setPin(ctx.state.place);
    map.on('click', (e) => {
      const p = { lat: +e.latlng.lat.toFixed(4), lng: +(((e.latlng.lng + 540) % 360) - 180).toFixed(4) };
      ctx.setState({ place: p });
      setPin(p);
      overhead(ctx.state.last || null, !!failing);
    });
    map.on('dragstart', () => ctx.setState({ panned: true }));
    const ro = new ResizeObserver(() => map.invalidateSize()); ro.observe(ctx.mount);
    ctx.onCleanup(() => { ro.disconnect(); map.remove(); });
  } catch (e) {
    $('#map').textContent = 'Map failed: ' + e.message;
  }
  await load();
  const start = () => { clearInterval(timer); timer = setInterval(load, 10000); };
  start();
  const on = () => load(true), off = () => banner();
  window.addEventListener('online', on); window.addEventListener('offline', off);
  ctx.onPause(() => clearInterval(timer));
  ctx.onResume(() => { load(); start(); });
  ctx.onCleanup(() => { dead = true; clearInterval(timer); window.removeEventListener('online', on); window.removeEventListener('offline', off); });
}
