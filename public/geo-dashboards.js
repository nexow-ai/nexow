// Geo dashboards seeder — creates two screens of live-animated world-map widgets.
// Run from the app's own tab (signed in): (await import('/geo-dashboards.js')).seed()
// Safe to delete this file after seeding; the screens live in your account.

const LEAFLET_BOOT = `
async function boot(ctx, mapDivBg) {
  ctx.mount.style.position = 'relative'
  const mapDiv = document.createElement('div')
  mapDiv.style.cssText = 'position:absolute;inset:0;background:' + (mapDivBg || '#0b1220')
  ctx.mount.appendChild(mapDiv)
  const L = (await import('https://esm.sh/leaflet@1.9.4')).default
  await new Promise(function (res) {
    const l = document.createElement('link'); l.rel = 'stylesheet'
    l.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css'
    l.onload = res; l.onerror = res
    document.head.appendChild(l)
  })
  return { L: L, mapDiv: mapDiv }
}
function chip(mount, pos, interactive) {
  const d = document.createElement('div')
  d.style.cssText = 'position:absolute;z-index:1000;' + pos
    + 'background:rgba(10,14,24,0.72);color:#e7ecf5;font:12px/1.45 system-ui,sans-serif;'
    + 'padding:6px 10px;border-radius:10px;backdrop-filter:blur(6px);'
    + 'pointer-events:' + (interactive ? 'auto' : 'none')
  mount.appendChild(d)
  return d
}
function watchSize(ctx, map) {
  const ro = new ResizeObserver(function () { map.invalidateSize() })
  ro.observe(ctx.mount)
  ctx.onCleanup(function () { ro.disconnect() })
  setTimeout(function () { map.invalidateSize() }, 300)
}
`

// ─── 1. Quakes Live ── USGS 24h feed, magnitude-scaled dots, ripple pulses ───
const W_QUAKES = LEAFLET_BOOT + `
export async function render(ctx) {
  const b = await boot(ctx)
  const L = b.L
  const map = L.map(b.mapDiv, { maxZoom: ctx.map.maxZoom, minZoom: 1, zoomControl: false,
    maxBounds: [[-85, -195], [85, 195]], maxBoundsViscosity: 0.8 }).setView([18, 8], 2)
  const tiles = L.tileLayer(ctx.map.tileUrl('dataviz'), { attribution: ctx.map.attributionFor('dataviz'),
    maxZoom: ctx.map.maxZoom, noWrap: true }).addTo(map)
  ctx.onThemeChange(function () { tiles.setUrl(ctx.map.tileUrl('dataviz')) })
  watchSize(ctx, map)

  const head = chip(ctx.mount, 'top:10px;left:10px;', false)
  head.textContent = 'Loading earthquakes…'
  const legend = chip(ctx.mount, 'bottom:10px;left:10px;', false)
  legend.innerHTML = '<span style="color:#8e8e93">●</span> &lt;2.5 '
    + '<span style="color:#34c759">●</span> 2.5+ <span style="color:#ffcc00">●</span> 4+ '
    + '<span style="color:#ff9500">●</span> 5+ <span style="color:#ff3b30">●</span> 6+'

  const canvas = L.canvas({ padding: 0.3 })
  const layer = L.layerGroup().addTo(map)
  let ripples = []

  function colorFor(mag) {
    return mag >= 6 ? '#ff3b30' : mag >= 5 ? '#ff9500' : mag >= 4 ? '#ffcc00' : mag >= 2.5 ? '#34c759' : '#8e8e93'
  }

  async function load() {
    const res = await ctx.data.http({ url: 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson', cacheSeconds: 60 })
    const feats = res && res.status === 200 && res.data && res.data.features
    if (!feats) { head.textContent = 'USGS feed unavailable (' + (res ? res.status : '?') + ')'; return }
    layer.clearLayers(); ripples = []
    let maxMag = -10
    feats.forEach(function (f) {
      const c = f.geometry && f.geometry.coordinates
      if (!c) return
      const mag = f.properties.mag || 0
      if (mag > maxMag) maxMag = mag
      const col = colorFor(mag)
      const m = L.circleMarker([c[1], c[0]], { renderer: canvas, radius: Math.max(2, mag * 2.2),
        color: col, weight: 1, fillColor: col, fillOpacity: 0.5 })
      m.bindPopup('<b>M ' + (mag || 0).toFixed(1) + '</b> · ' + (f.properties.place || 'unknown')
        + '<br>' + new Date(f.properties.time).toLocaleString() + ' · depth ' + Math.round(c[2]) + ' km')
      layer.addLayer(m)
      if (Date.now() - f.properties.time < 3 * 3600e3 && mag >= 2.5) {
        const r = L.circleMarker([c[1], c[0]], { renderer: canvas, radius: 2, color: col, weight: 2, fill: false, opacity: 0.9, interactive: false })
        layer.addLayer(r)
        ripples.push({ m: r, born: performance.now() - Math.random() * 2200, base: Math.max(6, mag * 3) })
      }
    })
    head.textContent = '🌍 ' + feats.length + ' quakes · last 24 h · max M ' + maxMag.toFixed(1) + ' · ' + ripples.length + ' recent pulsing'
  }

  let raf
  function tick(now) {
    for (let i = 0; i < ripples.length; i++) {
      const r = ripples[i]
      const t = ((now - r.born) % 2200) / 2200
      r.m.setRadius(2 + t * r.base * 2)
      r.m.setStyle({ opacity: 0.9 * (1 - t) })
    }
    raf = requestAnimationFrame(tick)
  }
  raf = requestAnimationFrame(tick)
  const iv = setInterval(load, 120000)
  ctx.onCleanup(function () { clearInterval(iv); cancelAnimationFrame(raf) })
  ctx.onResume(load)
  await load()
}
`

// ─── 2. ISS Live ── night-lights basemap, tweened marker, ground track ───────
const W_ISS = LEAFLET_BOOT + `
export async function render(ctx) {
  const b = await boot(ctx, '#02030a')
  const L = b.L
  const style = 'earth-night'
  const mz = ctx.map.maxZoomFor(style)
  const map = L.map(b.mapDiv, { crs: L.CRS.EPSG4326, maxZoom: mz, minZoom: 1, zoomControl: false, worldCopyJump: true }).setView([0, 0], 2)
  L.tileLayer(ctx.map.tileUrl(style), { tileSize: 512, attribution: ctx.map.attributionFor(style), maxZoom: mz }).addTo(map)
  watchSize(ctx, map)

  const st = document.createElement('style')
  st.textContent = '@keyframes issPulse{0%{transform:scale(0.6);opacity:0.9}100%{transform:scale(2.8);opacity:0}}'
    + '.iss-dot{position:relative;width:14px;height:14px}'
    + '.iss-dot .c{position:absolute;inset:0;border-radius:50%;background:#ffd60a;box-shadow:0 0 12px #ffd60a}'
    + '.iss-dot .p{position:absolute;inset:0;border-radius:50%;border:2px solid #ffd60a;animation:issPulse 1.8s ease-out infinite}'
  document.head.appendChild(st)
  const icon = L.divIcon({ className: '', html: '<div class="iss-dot"><div class="p"></div><div class="c"></div></div>', iconSize: [14, 14], iconAnchor: [7, 7] })
  const marker = L.marker([0, 0], { icon: icon, interactive: false }).addTo(map)
  const trailLine = L.polyline([], { color: '#ffd60a', weight: 2, opacity: 0.45, interactive: false }).addTo(map)

  const head = chip(ctx.mount, 'top:10px;left:10px;', false)
  head.textContent = '🛰 Locating the ISS…'
  const btn = chip(ctx.mount, 'top:10px;right:10px;cursor:pointer;', true)
  let follow = true
  function paintBtn() { btn.textContent = follow ? '📍 following · click to free' : '🗺 free · click to follow' }
  paintBtn()
  btn.onclick = function () { follow = !follow; paintBtn() }
  map.on('dragstart', function () { follow = false; paintBtn() })

  let prev = null, cur = null, curT = 0, first = true
  const segs = [[]]
  async function poll() {
    const r = await ctx.data.http({ url: 'https://api.wheretheiss.at/v1/satellites/25544', cacheSeconds: 0, timeoutMs: 8000 })
    if (!r || r.status !== 200 || !r.data || typeof r.data.latitude !== 'number') return
    const d = r.data
    prev = cur
    cur = { lat: d.latitude, lng: d.longitude }
    curT = performance.now()
    head.textContent = '🛰 ISS · alt ' + Math.round(d.altitude) + ' km · ' + Math.round(d.velocity).toLocaleString() + ' km/h · ' + d.visibility
    const seg = segs[segs.length - 1]
    const last = seg[seg.length - 1]
    if (last && Math.abs(d.longitude - last[1]) > 180) segs.push([[d.latitude, d.longitude]])
    else seg.push([d.latitude, d.longitude])
    let n = 0
    for (let i = 0; i < segs.length; i++) n += segs[i].length
    if (n > 600 && segs[0].length) { segs[0].shift(); if (!segs[0].length) segs.shift() }
    trailLine.setLatLngs(segs)
    if (first) { first = false; map.setView([d.latitude, d.longitude], 3) }
  }
  let raf
  function frame(now) {
    if (prev && cur) {
      const t = Math.min(1, (now - curT) / 5000)
      let dl = cur.lng - prev.lng
      if (dl > 180) dl -= 360
      if (dl < -180) dl += 360
      let lng = prev.lng + dl * t
      if (lng > 180) lng -= 360
      if (lng < -180) lng += 360
      const lat = prev.lat + (cur.lat - prev.lat) * t
      marker.setLatLng([lat, lng])
      if (follow) map.panTo([lat, lng], { animate: false })
    } else if (cur) {
      marker.setLatLng([cur.lat, cur.lng])
    }
    raf = requestAnimationFrame(frame)
  }
  raf = requestAnimationFrame(frame)
  const iv = setInterval(poll, 5000)
  ctx.onCleanup(function () { clearInterval(iv); cancelAnimationFrame(raf) })
  ctx.onResume(poll)
  await poll()
}
`

// ─── 3. Day & Night ── computed solar terminator, live clock, sun marker ─────
const W_TERMINATOR = LEAFLET_BOOT + `
export async function render(ctx) {
  const b = await boot(ctx)
  const L = b.L
  const map = L.map(b.mapDiv, { maxZoom: ctx.map.maxZoom, minZoom: 1, zoomControl: false,
    maxBounds: [[-85, -195], [85, 195]], maxBoundsViscosity: 0.8 }).setView([22, 10], 2)
  const tiles = L.tileLayer(ctx.map.tileUrl(), { attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom, noWrap: true }).addTo(map)
  ctx.onThemeChange(function () { tiles.setUrl(ctx.map.tileUrl()) })
  watchSize(ctx, map)

  const rad = Math.PI / 180
  function solar(now) {
    const d = now.getTime() / 86400000 - 10957.5
    const g = ((357.529 + 0.98560028 * d) % 360) * rad
    const q = (280.459 + 0.98564736 * d) % 360
    const lam = (q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * rad
    const e = 23.4393 * rad
    const dec = Math.asin(Math.sin(e) * Math.sin(lam)) / rad
    let ra = Math.atan2(Math.cos(e) * Math.sin(lam), Math.cos(lam)) / rad
    let eqt = q - ra
    eqt = ((eqt + 540) % 360) - 180
    const h = now.getUTCHours() + now.getUTCMinutes() / 60 + now.getUTCSeconds() / 3600
    let lng = 15 * (12 - h) + eqt
    lng = ((lng + 540) % 360) - 180
    return { dec: dec, lng: lng }
  }
  function nightPts(sun) {
    const pts = []
    for (let i = -180; i <= 180; i += 3) {
      const H = (i - sun.lng) * rad
      let lat = Math.atan(-Math.cos(H) / Math.tan(sun.dec * rad)) / rad
      pts.push([Math.max(-85, Math.min(85, lat)), i])
    }
    const poleLat = sun.dec > 0 ? -85 : 85
    pts.push([poleLat, 180])
    pts.unshift([poleLat, -180])
    return pts
  }
  const sun0 = solar(new Date())
  const night = L.polygon(nightPts(sun0), { color: '#94a3ff', weight: 1, opacity: 0.35,
    fillColor: '#0a1030', fillOpacity: 0.45, interactive: false }).addTo(map)
  const sunIcon = L.divIcon({ className: '', html: '<div style="font-size:24px;filter:drop-shadow(0 0 6px #ffd60a)">☀️</div>', iconSize: [24, 24], iconAnchor: [12, 12] })
  const sunMarker = L.marker([sun0.dec, sun0.lng], { icon: sunIcon, interactive: false }).addTo(map)

  const head = chip(ctx.mount, 'top:10px;left:10px;', false)
  function redraw() {
    const s = solar(new Date())
    night.setLatLngs(nightPts(s))
    sunMarker.setLatLng([s.dec, s.lng])
  }
  function clock() {
    const now = new Date()
    head.textContent = '🌗 Day & Night · ' + now.toUTCString().slice(17, 25) + ' UTC · sun over '
      + Math.abs(sunMarker.getLatLng().lng).toFixed(1) + '°' + (sunMarker.getLatLng().lng >= 0 ? 'E' : 'W')
  }
  clock()
  const iv1 = setInterval(redraw, 30000)
  const iv2 = setInterval(clock, 1000)
  ctx.onCleanup(function () { clearInterval(iv1); clearInterval(iv2) })
}
`

// ─── 4. World Weather ── Open-Meteo bulk, colored temp pills, auto tour ──────
const W_WEATHER = LEAFLET_BOOT + `
export async function render(ctx) {
  const CITIES = [
    ['Reykjavík', 64.15, -21.94], ['London', 51.51, -0.13], ['Paris', 48.86, 2.35],
    ['Madrid', 40.42, -3.70], ['Berlin', 52.52, 13.40], ['Rome', 41.90, 12.49],
    ['Moscow', 55.76, 37.62], ['Istanbul', 41.01, 28.98], ['Cairo', 30.04, 31.24],
    ['Lagos', 6.52, 3.38], ['Nairobi', -1.29, 36.82], ['Johannesburg', -26.20, 28.05],
    ['Dubai', 25.20, 55.27], ['Mumbai', 19.08, 72.88], ['Delhi', 28.61, 77.21],
    ['Singapore', 1.35, 103.82], ['Jakarta', -6.21, 106.85], ['Hong Kong', 22.32, 114.17],
    ['Shanghai', 31.23, 121.47], ['Tokyo', 35.68, 139.69], ['Seoul', 37.57, 126.98],
    ['Sydney', -33.87, 151.21], ['Auckland', -36.85, 174.76], ['Honolulu', 21.31, -157.86],
    ['Anchorage', 61.22, -149.90], ['Vancouver', 49.28, -123.12], ['Los Angeles', 34.05, -118.24],
    ['Mexico City', 19.43, -99.13], ['Chicago', 41.88, -87.63], ['New York', 40.71, -74.01],
    ['Bogotá', 4.71, -74.07], ['Lima', -12.05, -77.04], ['São Paulo', -23.55, -46.63],
    ['Buenos Aires', -34.60, -58.38]
  ]
  const b = await boot(ctx)
  const L = b.L
  const map = L.map(b.mapDiv, { maxZoom: ctx.map.maxZoom, minZoom: 1, zoomControl: false,
    maxBounds: [[-85, -195], [85, 195]], maxBoundsViscosity: 0.8 }).setView([22, 10], 2)
  const tiles = L.tileLayer(ctx.map.tileUrl('dataviz'), { attribution: ctx.map.attributionFor('dataviz'),
    maxZoom: ctx.map.maxZoom, noWrap: true }).addTo(map)
  ctx.onThemeChange(function () { tiles.setUrl(ctx.map.tileUrl('dataviz')) })
  watchSize(ctx, map)

  const st = document.createElement('style')
  st.textContent = '@keyframes wxHot{0%,100%{box-shadow:0 0 2px #f04e3e}50%{box-shadow:0 0 14px #f04e3e}}'
    + '.wx-pill{display:inline-block;white-space:nowrap;padding:2px 7px;border-radius:999px;'
    + 'color:#fff;font:11px/1.5 system-ui,sans-serif;border:1px solid rgba(255,255,255,0.35);'
    + 'text-shadow:0 1px 2px rgba(0,0,0,0.5);transform:translate(-50%,-50%)}'
    + '.wx-extreme{animation:wxHot 1.4s ease-in-out infinite}'
  document.head.appendChild(st)

  function tempColor(t) {
    return t <= -10 ? '#4f83ff' : t <= 0 ? '#6fb1ff' : t <= 10 ? '#57c7c0'
      : t <= 20 ? '#3fbf6f' : t <= 28 ? '#e0a72e' : t <= 35 ? '#f0812e' : '#f04e3e'
  }
  function wxEmoji(code) {
    if (code === 0) return '☀️'
    if (code <= 3) return '⛅'
    if (code <= 48) return '🌫'
    if (code <= 67) return '🌧'
    if (code <= 77) return '❄️'
    if (code <= 82) return '🌦'
    return '⛈'
  }

  const head = chip(ctx.mount, 'top:10px;left:10px;', false)
  head.textContent = 'Loading weather…'
  const btn = chip(ctx.mount, 'top:10px;right:10px;cursor:pointer;', true)
  let touring = true
  function paintBtn() { btn.textContent = touring ? '⏸ pause tour' : '▶️ resume tour' }
  paintBtn()
  btn.onclick = function () { touring = !touring; paintBtn() }
  map.on('dragstart', function () { touring = false; paintBtn() })

  const markers = []
  async function load() {
    const lats = CITIES.map(function (c) { return c[1] }).join(',')
    const lngs = CITIES.map(function (c) { return c[2] }).join(',')
    const r = await ctx.data.http({
      url: 'https://api.open-meteo.com/v1/forecast?latitude=' + lats + '&longitude=' + lngs
        + '&current=temperature_2m,weather_code,wind_speed_10m&timezone=UTC',
      cacheSeconds: 300, timeoutMs: 15000
    })
    const rows = r && r.status === 200 && (Array.isArray(r.data) ? r.data : (r.data ? [r.data] : null))
    if (!rows) { head.textContent = 'Open-Meteo unavailable (' + (r ? r.status : '?') + ')'; return }
    markers.forEach(function (m) { map.removeLayer(m) })
    markers.length = 0
    let hot = null, cold = null
    rows.forEach(function (row, i) {
      const city = CITIES[i]
      const cur = row && row.current
      if (!city || !cur) return
      const t = cur.temperature_2m
      if (hot === null || t > hot.t) hot = { n: city[0], t: t }
      if (cold === null || t < cold.t) cold = { n: city[0], t: t }
      const extreme = t >= 36 || t <= -15
      const html = '<div class="wx-pill' + (extreme ? ' wx-extreme' : '') + '" style="background:' + tempColor(t) + 'cc">'
        + wxEmoji(cur.weather_code) + ' ' + city[0] + ' ' + Math.round(t) + '°</div>'
      const m = L.marker([city[1], city[2]], { icon: L.divIcon({ className: '', html: html, iconSize: [0, 0] }) })
      m.bindPopup('<b>' + city[0] + '</b><br>' + t + ' °C · wind ' + cur.wind_speed_10m + ' km/h')
      m.addTo(map)
      markers.push(m)
    })
    if (hot && cold) head.textContent = '🌡 ' + rows.length + ' cities · hottest ' + hot.n + ' ' + Math.round(hot.t) + '° · coldest ' + cold.n + ' ' + Math.round(cold.t) + '°'
  }

  let tourIdx = 0
  const tour = setInterval(function () {
    if (!touring || !markers.length) return
    tourIdx = (tourIdx + 1) % markers.length
    const m = markers[tourIdx]
    map.flyTo(m.getLatLng(), 4, { duration: 1.8 })
    setTimeout(function () { if (touring) m.openPopup() }, 1900)
  }, 6500)
  const iv = setInterval(load, 600000)
  ctx.onCleanup(function () { clearInterval(iv); clearInterval(tour) })
  ctx.onResume(load)
  await load()
}
`

// ─── 5. Aurora Now ── NOAA OVATION oval over night lights, shimmering ────────
const W_AURORA = LEAFLET_BOOT + `
export async function render(ctx) {
  const b = await boot(ctx, '#02030a')
  const L = b.L
  const style = 'earth-night'
  const mz = ctx.map.maxZoomFor(style)
  const map = L.map(b.mapDiv, { crs: L.CRS.EPSG4326, maxZoom: mz, minZoom: 1, zoomControl: false }).setView([30, 0], 1)
  L.tileLayer(ctx.map.tileUrl(style), { tileSize: 512, attribution: ctx.map.attributionFor(style), maxZoom: mz }).addTo(map)
  watchSize(ctx, map)

  map.createPane('aurora')
  const pane = map.getPane('aurora')
  const canvas = L.canvas({ pane: 'aurora', padding: 0.2 })
  const layer = L.layerGroup().addTo(map)

  const head = chip(ctx.mount, 'top:10px;left:10px;', false)
  head.textContent = 'Loading aurora forecast…'

  function colorFor(v) {
    return v < 25 ? '#2fd97b' : v < 50 ? '#a3e635' : v < 75 ? '#facc15' : '#f472b6'
  }
  async function load() {
    const r = await ctx.data.http({ url: 'https://services.swpc.noaa.gov/json/ovation_aurora_latest.json', cacheSeconds: 300, timeoutMs: 20000 })
    const rows = r && r.status === 200 && r.data && r.data.coordinates
    if (!rows) { head.textContent = 'NOAA SWPC unavailable (' + (r ? r.status : '?') + ')'; return }
    layer.clearLayers()
    let n = 0, max = 0
    for (let i = 0; i < rows.length; i++) {
      const v = rows[i][2]
      if (v < 8) continue
      if (v > max) max = v
      let lng = rows[i][0]
      if (lng > 180) lng -= 360
      layer.addLayer(L.circleMarker([rows[i][1], lng], { renderer: canvas,
        radius: 2 + v / 10, stroke: false, fillColor: colorFor(v), fillOpacity: 0.45, interactive: false }))
      n++
    }
    head.textContent = '🌌 Aurora oval · ' + n + ' cells · peak ' + max + '% · ' + String(r.data['Forecast Time'] || '').replace('T', ' ').slice(0, 16) + 'Z'
  }
  let raf
  function shimmer(now) {
    if (pane) pane.style.opacity = 0.7 + 0.25 * Math.sin(now / 650)
    raf = requestAnimationFrame(shimmer)
  }
  raf = requestAnimationFrame(shimmer)
  const iv = setInterval(load, 300000)
  ctx.onCleanup(function () { clearInterval(iv); cancelAnimationFrame(raf) })
  ctx.onResume(load)
  await load()
}
`

// ─── 6. Earth Timelapse ── NASA MODIS daily imagery, looping fortnight ───────
const W_TIMELAPSE = LEAFLET_BOOT + `
export async function render(ctx) {
  const b = await boot(ctx, '#020814')
  const L = b.L
  const style = 'earth'
  const mz = ctx.map.maxZoomFor(style)
  const map = L.map(b.mapDiv, { crs: L.CRS.EPSG4326, maxZoom: mz, minZoom: 1, zoomControl: false }).setView([10, 0], 1)
  watchSize(ctx, map)

  const dates = []
  for (let i = 14; i >= 3; i--) {
    dates.push(new Date(Date.now() - i * 86400000).toISOString().slice(0, 10))
  }
  const layers = dates.map(function (d) {
    return L.tileLayer(ctx.map.tileUrl(style, { date: d }), { tileSize: 512,
      attribution: ctx.map.attributionFor(style), maxZoom: mz })
  })
  let idx = 0
  layers[0].addTo(map)

  const label = chip(ctx.mount, 'top:10px;left:10px;', false)
  label.textContent = '🌎 ' + dates[0]
  const btn = chip(ctx.mount, 'top:10px;right:10px;cursor:pointer;', true)
  let playing = true
  function paintBtn() { btn.textContent = playing ? '⏸ pause' : '▶️ play' }
  paintBtn()
  btn.onclick = function () { playing = !playing; paintBtn() }
  const note = chip(ctx.mount, 'bottom:10px;left:10px;', false)
  note.textContent = 'NASA MODIS daily true color · looping last 12 days'

  function step() {
    if (!playing) return
    const prev = layers[idx]
    idx = (idx + 1) % layers.length
    const next = layers[idx]
    next.addTo(map)
    setTimeout(function () { map.removeLayer(prev) }, 260)
    label.textContent = '🌎 ' + dates[idx]
  }
  const iv = setInterval(step, 1000)
  ctx.onCleanup(function () { clearInterval(iv) })
}
`

export async function seed() {
  const nuxtEl = document.querySelector('#__nuxt')
  if (!nuxtEl || !nuxtEl.__vue_app__) throw new Error('Run this from the Nexow app tab once it has loaded.')
  const qa = nuxtEl.__vue_app__.config.globalProperties.$nuxt
  const dashMod = await import('/_nuxt/composables/widgets/useDashboards.ts')
  return await qa.runWithContext(async () => {
    const dash = dashMod.useDashboards()
    const a = await dash.createScreenWithWidgets('Live Earth', [
      { title: 'Quakes Live', prompt: 'Live world earthquake map — USGS last 24 h, magnitude-scaled dots, recent quakes pulse with expanding ripples. Refreshes every 2 minutes.', code: W_QUAKES },
      { title: 'ISS Tracker', prompt: 'The International Space Station live over NASA night lights — smoothly animated position, pulsing beacon, ground track, click to toggle follow mode.', code: W_ISS },
      { title: 'Day & Night', prompt: 'The solar terminator computed live — night shading, subsolar sun marker and a ticking UTC clock, redrawn as the Earth turns.', code: W_TERMINATOR }
    ])
    const p = await dash.createScreenWithWidgets('Planet Watch', [
      { title: 'World Weather', prompt: 'Current temperatures in 34 world cities from Open-Meteo — colored pills, extreme-heat pulse, and an auto-flying city tour you can pause.', code: W_WEATHER },
      { title: 'Aurora Now', prompt: 'NOAA OVATION aurora forecast shimmering over NASA night-lights imagery — both polar ovals, colored by probability. Refreshes every 5 minutes.', code: W_AURORA },
      { title: 'Earth Timelapse', prompt: 'NASA MODIS daily true-color imagery of the whole planet, looping the last 12 days as an animated timelapse.', code: W_TIMELAPSE }
    ])
    return { liveEarth: a, planetWatch: p }
  })
}
