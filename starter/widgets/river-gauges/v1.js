// River gauges near a dropped map point: USGS NWIS iv gage height (00065), 3-day sparklines.
export async function render(ctx) {
  const c = ctx.theme.colors
  const root = ctx.mount
  root.innerHTML = `<div style="padding:12px;color:${c.text};font:14px system-ui">Loading map…</div>`
  const st = ctx.state || {}
  let pt = st.point || { lat: 38.9, lng: -77.05 }
  let radius = st.radius ?? 0.15 // degrees
  let cache = st.cache || null
  let seq = 0
  const bg = ctx.theme.dark ? '#ffffff12' : '#00000008'
  root.innerHTML = `<div id="w" style="display:flex;flex-direction:column;height:100%;min-height:360px;color:${c.text};font:14px system-ui;box-sizing:border-box">
    <div id="map" style="flex:0 0 40%;min-height:150px"></div>
    <div style="display:flex;gap:8px;align-items:center;padding:6px 8px;flex-wrap:wrap;font-size:12px">
      <span id="hint">Click the map to drop a point</span>
      <label style="margin-left:auto">Radius <select id="rad" style="min-height:32px;font-size:14px">
      ${[[0.05,'~5 km'],[0.15,'~15 km'],[0.3,'~30 km']].map(([v,l])=>`<option value="${v}" ${v==radius?'selected':''}>${l}</option>`).join('')}</select></label>
    </div>
    <div id="list" style="flex:1;overflow:auto;padding:0 8px 8px"></div></div>`
  const $ = s => root.querySelector(s)
  const list = $('#list'), hint = $('#hint')
  const esc = s => String(s).replace(/[&<>"]/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[m]))

  function spark(vals) {
    const w = 120, h = 36
    const mn = Math.min(...vals), mx = Math.max(...vals), r = mx - mn || 1
    const d = vals.map((v, i) => `${i ? 'L' : 'M'}${(i / (vals.length - 1 || 1) * w).toFixed(1)},${(h - 2 - (v - mn) / r * (h - 4)).toFixed(1)}`).join('')
    return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="3-day gage height trend, ${mn} to ${mx} ft"><path d="${d}" fill="none" stroke="${c.accent}" stroke-width="1.5"/></svg>`
  }
  function paint(note) {
    if (!cache) return
    const rows = cache.sites
    hint.textContent = note || `Updated ${new Date(cache.at).toLocaleTimeString()} · ${rows.length} gauges`
    if (!rows.length) { list.innerHTML = `<div style="padding:12px;opacity:.7">No active gage-height gauges within this radius. Try a larger one or another spot.</div>`; return }
    list.innerHTML = rows.map(s => {
      const last = s.v[s.v.length - 1], chg = last - s.v[0]
      return `<div style="display:flex;gap:10px;align-items:center;justify-content:space-between;padding:8px;margin-top:6px;border-radius:8px;background:${bg}">
        <div style="min-width:0;flex:1"><div style="font-weight:600;overflow-wrap:anywhere">${esc(s.name)}</div>
        <div style="font-size:12px;opacity:.7">${s.km.toFixed(1)} km · ${s.id} · ${new Date(s.t).toLocaleString([], {month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'})}</div></div>
        <div style="text-align:right"><div style="font-size:20px;font-weight:700">${last.toFixed(2)} <span style="font-size:12px">ft</span></div>
        <div style="font-size:12px;color:${chg>=0?c.up:c.down}">${chg>=0?'+':''}${chg.toFixed(2)} ft / 3d</div></div>${spark(s.v)}</div>`
    }).join('')
  }
  const km = (a, b, x, y) => { const R = 6371, t = Math.PI / 180, dl = (x - a) * t, dg = (y - b) * t
    return 2 * R * Math.asin(Math.sqrt(Math.sin(dl / 2) ** 2 + Math.cos(a * t) * Math.cos(x * t) * Math.sin(dg / 2) ** 2)) }

  async function load() {
    const my = ++seq
    if (!cache) list.innerHTML = `<div style="padding:12px;opacity:.7">Loading gauges…</div>`
    else hint.textContent = 'Refreshing…'
    const b = [pt.lng - radius, pt.lat - radius, pt.lng + radius, pt.lat + radius].map(n => n.toFixed(4)).join(',')
    try {
      const r = await ctx.data.http({ url: `https://waterservices.usgs.gov/nwis/iv/?format=json&bBox=${b}&parameterCd=00065&period=P3D&siteStatus=active`, cacheSeconds: 120, timeoutMs: 25000 })
      if (my !== seq) return
      if (r.status === 404 || (r.status === 400 && /no sites/i.test(r.text || ''))) { cache = { at: Date.now(), sites: [] } }
      else if (r.status !== 200 || !r.data) throw new Error('USGS returned HTTP ' + r.status)
      else {
        const m = new Map()
        for (const ts of r.data.value?.timeSeries || []) {
          const id = ts.sourceInfo.siteCode[0].value
          const vals = (ts.values?.[0]?.value || []).filter(p => +p.value > -999990 && p.value !== '')
          if (!vals.length || m.has(id)) continue
          const g = ts.sourceInfo.geoLocation.geogLocation
          const step = Math.max(1, Math.ceil(vals.length / 100))
          const v = vals.filter((_, i) => i % step === 0 || i === vals.length - 1).map(p => +p.value)
          m.set(id, { id, name: ts.sourceInfo.siteName, km: km(pt.lat, pt.lng, g.latitude, g.longitude), v, t: Date.parse(vals[vals.length - 1].dateTime) })
        }
        cache = { at: Date.now(), sites: [...m.values()].sort((a, b) => a.km - b.km).slice(0, 15) }
      }
      ctx.setState({ cache })
      paint()
      const top = cache.sites[0]
      ctx.glance?.set({ template: 'metric', title: top ? top.name.slice(0, 40) : 'River gauges', value: top ? top.v[top.v.length - 1].toFixed(2) : '—', unit: 'ft', staleAfter: 1800 }).catch(() => {})
    } catch (e) {
      if (my !== seq) return
      if (cache) paint(`Refresh failed (${e.message}) — showing data from ${new Date(cache.at).toLocaleTimeString()}`)
      else list.innerHTML = `<div style="padding:12px;color:${c.down}">Error: ${esc(e.message)} <button id="re" style="min-height:40px">Retry</button></div>`, $('#re')?.addEventListener('click', load)
    }
  }

  let map, marker, circle
  try {
    const L = (await import('https://esm.sh/leaflet@1.9.4')).default
    const lk = document.createElement('link'); lk.rel = 'stylesheet'; lk.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css'; document.head.appendChild(lk)
    L.Icon.Default.mergeOptions({ iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png', iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png', shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png' })
    map = L.map($('#map'), { maxZoom: ctx.map.maxZoom }).setView([pt.lat, pt.lng], 10)
    const tiles = L.tileLayer(ctx.map.tileUrl(), { attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom }).addTo(map)
    ctx.onThemeChange(() => tiles.setUrl(ctx.map.tileUrl()))
    marker = L.marker([pt.lat, pt.lng], { draggable: true }).addTo(map)
    circle = L.circle([pt.lat, pt.lng], { radius: radius * 111000, color: c.accent, weight: 1 }).addTo(map)
    const drop = ll => { pt = { lat: ll.lat, lng: ll.lng }; marker.setLatLng(ll); circle.setLatLng(ll); ctx.setState({ point: pt }); cache = null; load() }
    map.on('click', e => drop(e.latlng))
    marker.on('dragend', () => drop(marker.getLatLng()))
    $('#rad').addEventListener('change', e => { radius = +e.target.value; circle.setRadius(radius * 111000); ctx.setState({ radius }); cache = null; load() })
    const ro = new ResizeObserver(() => map.invalidateSize()); ro.observe(root)
    ctx.onCleanup(() => { ro.disconnect(); map.remove() })
  } catch (e) {
    $('#map').innerHTML = `<div style="padding:12px;color:${c.down}">Map unavailable: ${esc(e.message)}</div>`
  }
  if (cache) paint()
  load()
  let timer = setInterval(() => { if (!ctx.paused) load() }, 300000)
  ctx.onPause(() => clearInterval(timer))
  ctx.onResume(() => { clearInterval(timer); load(); timer = setInterval(() => { if (!ctx.paused) load() }, 300000) })
  ctx.onCleanup(() => clearInterval(timer))
}
