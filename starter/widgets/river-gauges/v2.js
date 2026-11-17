// River gauges near a draggable pin (USGS NWIS iv, 00065) with linked brushable 3-day sparklines.
export async function render(ctx) {
  const C = ctx.theme.colors;
  const st = ctx.state || {};
  let pin = st.pin && isFinite(st.pin.lat) ? st.pin : { lat: 38.9072, lng: -77.0369 };
  let radius = st.radius ?? 15;
  let gauges = st.cache?.gauges || null;
  let fetchedAt = st.cache?.t || 0;
  let range = st.range || null; // [t0,t1] ms
  let err = '', loading = false, map, marker, box, L;
  const DAY = 864e5;
  ctx.mount.innerHTML = `<div style="font:13px system-ui;color:${C.text};padding:12px">Loading gauges…</div>`;
  const root = ctx.mount;
  root.style.cssText = `display:flex;flex-direction:column;height:100%;min-height:0;background:${C.background};color:${C.text};font:13px system-ui;box-sizing:border-box;overflow:auto`;
  root.innerHTML = `<div class="m" style="height:220px;min-height:160px;flex:none"></div>
  <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:8px">
   <label>Box <select class="r" style="min-height:40px;font-size:16px"><option value="5">~5 km</option><option value="15">~15 km</option><option value="30">~30 km</option></select></label>
   <button class="rz" style="min-height:40px;padding:0 12px">Reset zoom</button>
   <span class="info" style="opacity:.75;flex:1;min-width:120px"></span></div>
  <div class="list" style="padding:0 8px 8px"></div>`;
  const $ = s => root.querySelector(s);
  $('.r').value = String(radius);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const km = (a, b, c, d) => { const r = x => x * Math.PI / 180; const h = Math.sin(r(c - a) / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(r(d - b) / 2) ** 2; return 12742 * Math.asin(Math.sqrt(h)); };

  function spark(g, i) {
    const W = 260, H = 54, now = fetchedAt || Date.now();
    const full = [now - 3 * DAY, now];
    const dom = range || full;
    if (!g.pts.length) return `<div style="height:${H}px;display:flex;align-items:center;opacity:.7">no recent reading</div>`;
    const vis = g.pts.filter(p => p[0] >= dom[0] && p[0] <= dom[1]);
    if (!vis.length) return `<div style="height:${H}px;display:flex;align-items:center;opacity:.7">no readings in selected range</div>`;
    let lo = Math.min(...vis.map(p => p[1])), hi = Math.max(...vis.map(p => p[1]));
    if (hi - lo < 0.05) { hi += .05; lo -= .05; }
    const d = vis.map((p, k) => `${k ? 'L' : 'M'}${((p[0] - dom[0]) / (dom[1] - dom[0]) * W).toFixed(1)},${(H - 4 - (p[1] - lo) / (hi - lo) * (H - 8)).toFixed(1)}`).join('');
    return `<div class="sp" data-i="${i}" style="position:relative;touch-action:none;cursor:crosshair"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="width:100%;height:${H}px;display:block"><path d="${d}" fill="none" stroke="${C.accent}" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg><div class="br" style="position:absolute;top:0;bottom:0;background:${C.accent};opacity:.25;display:none"></div></div>`;
  }
  function paintList() {
    const l = $('.list');
    if (!gauges) { l.innerHTML = loading ? 'Loading gauges…' : ''; }
    else if (!gauges.length) l.innerHTML = `<div style="padding:8px">No active gauges with gage height inside this box.</div>`;
    else l.innerHTML = gauges.map((g, i) => {
      const last = g.pts[g.pts.length - 1], first = g.pts[0];
      const dlt = last && first && g.pts.length > 1 ? last[1] - first[1] : null;
      return `<div style="border:1px solid ${C.grid};border-radius:8px;padding:8px;margin-bottom:8px">
      <div style="display:flex;justify-content:space-between;gap:8px"><b style="min-width:0;overflow-wrap:anywhere">${esc(g.name)}</b>
      <span style="white-space:nowrap">${last ? last[1].toFixed(2) + ' ft' : '—'}</span></div>
      <div style="opacity:.7;font-size:12px">${g.dist.toFixed(1)} km · USGS ${esc(g.id)}${dlt != null ? ` · 3d ${dlt >= 0 ? '+' : ''}${dlt.toFixed(2)} ft` : ''}${last ? ` · ${new Date(last[0]).toLocaleString()}` : ''}</div>
      ${spark(g, i)}</div>`;
    }).join('');
    wireBrush();
    $('.info').textContent = (err ? 'Update failed: ' + err + '. ' : '') + (fetchedAt ? 'Updated ' + new Date(fetchedAt).toLocaleTimeString() : '') + (range ? ' · zoomed' : ' · drag on a sparkline to zoom all');
    $('.info').style.color = err ? C.down : '';
  }
  function wireBrush() {
    root.querySelectorAll('.sp').forEach(el => {
      const bar = el.querySelector('.br'); let x0 = null;
      const fx = e => { const r = el.getBoundingClientRect(); return Math.max(0, Math.min(r.width, e.clientX - r.left)); };
      el.onpointerdown = e => { x0 = fx(e); el.setPointerCapture(e.pointerId); bar.style.display = 'block'; bar.style.left = x0 + 'px'; bar.style.width = '0px'; };
      el.onpointermove = e => { if (x0 == null) return; const x = fx(e); bar.style.left = Math.min(x, x0) + 'px'; bar.style.width = Math.abs(x - x0) + 'px'; };
      el.onpointerup = e => {
        if (x0 == null) return; const x1 = fx(e), w = el.getBoundingClientRect().width, a = x0; x0 = null;
        if (Math.abs(x1 - a) < 6) { bar.style.display = 'none'; return; }
        const now = fetchedAt || Date.now(), dom = range || [now - 3 * DAY, now];
        const t = x => dom[0] + x / w * (dom[1] - dom[0]);
        range = [t(Math.min(a, x1)), t(Math.max(a, x1))];
        ctx.setState({ range }); paintList();
      };
    });
  }
  $('.rz').onclick = () => { range = null; ctx.setState({ range: null }); paintList(); };
  $('.r').onchange = e => { radius = +e.target.value; ctx.setState({ radius }); drawBox(); load(); };

  async function load() {
    loading = true; err = ''; if (!gauges) paintList();
    const dLat = radius / 111, dLng = radius / (111 * Math.cos(pin.lat * Math.PI / 180));
    const bb = [pin.lng - dLng, pin.lat - dLat, pin.lng + dLng, pin.lat + dLat].map(v => v.toFixed(4)).join(',');
    const url = `https://waterservices.usgs.gov/nwis/iv/?format=json&bBox=${bb}&parameterCd=00065&period=P3D&siteStatus=active`;
    try {
      const res = await ctx.data.http({ url, timeoutMs: 25000, cacheSeconds: 120 });
      if (res.status !== 200) throw new Error('USGS HTTP ' + res.status);
      const ts = res.data?.value?.timeSeries || [];
      const by = {};
      for (const s of ts) {
        const id = s.sourceInfo?.siteCode?.[0]?.value; if (!id) continue;
        const gl = s.sourceInfo.geoLocation?.geogLocation || {};
        const nd = s.variable?.noDataValue ?? -999999;
        const raw = s.values?.[0]?.value || [];
        const pts = raw.map(v => [Date.parse(v.dateTime), parseFloat(v.value)]).filter(p => isFinite(p[0]) && isFinite(p[1]) && p[1] !== nd && p[1] > -999);
        const step = Math.ceil(pts.length / 120);
        const g = by[id] || (by[id] = { id, name: s.sourceInfo.siteName, dist: km(pin.lat, pin.lng, gl.latitude, gl.longitude), pts: [] });
        if (pts.length > g.pts.length) g.pts = pts.filter((_, k) => k % step === 0 || k === pts.length - 1);
      }
      gauges = Object.values(by).sort((a, b) => a.dist - b.dist).slice(0, 15);
      fetchedAt = Date.now();
      ctx.setState({ cache: { t: fetchedAt, gauges } });
    } catch (e) { err = e.message || String(e); }
    loading = false; paintList();
  }
  function drawBox() {
    if (!map) return;
    const dLat = radius / 111, dLng = radius / (111 * Math.cos(pin.lat * Math.PI / 180));
    const b = [[pin.lat - dLat, pin.lng - dLng], [pin.lat + dLat, pin.lng + dLng]];
    if (box) box.setBounds(b); else box = L.rectangle(b, { color: C.accent, weight: 1, fill: false }).addTo(map);
  }
  function setPin(ll) {
    pin = { lat: +ll.lat.toFixed(5), lng: +ll.lng.toFixed(5) };
    ctx.setState({ pin, cache: null }); gauges = null; marker.setLatLng(pin); drawBox(); load();
  }
  paintList();
  try {
    L = (await import('https://esm.sh/leaflet@1.9.4')).default;
    const lk = document.createElement('link'); lk.rel = 'stylesheet'; lk.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css'; document.head.appendChild(lk);
    L.Icon.Default.mergeOptions({ iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png', iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png', shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png' });
    map = L.map($('.m'), { maxZoom: ctx.map.maxZoom }).setView([pin.lat, pin.lng], 11);
    const tiles = L.tileLayer(ctx.map.tileUrl(), { attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom }).addTo(map);
    const th = ctx.onThemeChange(() => tiles.setUrl(ctx.map.tileUrl())); ctx.onCleanup(th);
    marker = L.marker([pin.lat, pin.lng], { draggable: true }).addTo(map);
    marker.on('dragend', () => setPin(marker.getLatLng()));
    map.on('click', e => setPin(e.latlng));
    drawBox();
    const ro = new ResizeObserver(() => map.invalidateSize()); ro.observe(root);
    ctx.onCleanup(() => { ro.disconnect(); map.remove(); });
  } catch (e) { $('.m').textContent = 'Map unavailable: ' + e.message; }
  load();
  let timer = setInterval(() => { if (!ctx.paused) load(); }, 300000);
  ctx.onPause(() => clearInterval(timer));
  ctx.onResume(() => { clearInterval(timer); load(); timer = setInterval(() => { if (!ctx.paused) load(); }, 300000); });
  ctx.onCleanup(() => clearInterval(timer));
}
