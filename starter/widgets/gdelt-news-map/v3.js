export async function render(ctx) {
  const { colors, dark } = ctx.theme

  // ── Layout ───────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    display:flex; flex-direction:column; height:100%; overflow:hidden;
    background:${colors.background}; color:${colors.text}; font-family:sans-serif;
    box-sizing:border-box;
  `

  // Top bar
  const topBar = document.createElement('div')
  topBar.style.cssText = `
    display:flex; align-items:center; gap:8px; padding:8px 10px;
    border-bottom:1px solid ${colors.grid}; flex-shrink:0;
  `
  const input = document.createElement('input')
  input.placeholder = 'Search topic… e.g. "earthquake"'
  input.value = ctx.state.query || ''
  input.style.cssText = `
    flex:1; padding:6px 10px; border-radius:6px; border:1px solid ${colors.grid};
    background:${dark ? '#1e2030' : '#f5f5f5'}; color:${colors.text};
    font-size:13px; outline:none;
  `
  const timeSel = document.createElement('select')
  timeSel.style.cssText = `
    padding:6px 8px; border-radius:6px; border:1px solid ${colors.grid};
    background:${dark ? '#1e2030' : '#f5f5f5'}; color:${colors.text}; font-size:13px;
  `
  ;[['24h','24 hours'],['3d','3 days'],['7d','7 days']].forEach(([v,l]) => {
    const o = document.createElement('option'); o.value = v; o.textContent = l
    if ((ctx.state.timespan || '7d') === v) o.selected = true
    timeSel.appendChild(o)
  })
  const btn = document.createElement('button')
  btn.textContent = 'Search'
  btn.style.cssText = `
    padding:6px 14px; border-radius:6px; border:none;
    background:${colors.accent}; color:#fff; font-size:13px; cursor:pointer;
  `
  topBar.append(input, timeSel, btn)
  ctx.mount.appendChild(topBar)

  // Main area: map + list
  const main = document.createElement('div')
  main.style.cssText = `display:flex; flex:1; overflow:hidden; min-height:0;`

  const mapDiv = document.createElement('div')
  mapDiv.style.cssText = `flex:1.5; position:relative; min-width:0;`

  const listDiv = document.createElement('div')
  listDiv.style.cssText = `
    width:300px; overflow-y:auto; border-left:1px solid ${colors.grid};
    padding:0; display:flex; flex-direction:column;
  `
  main.append(mapDiv, listDiv)
  ctx.mount.appendChild(main)

  // Timeline canvas
  const timelineWrap = document.createElement('div')
  timelineWrap.style.cssText = `
    height:90px; flex-shrink:0; border-top:1px solid ${colors.grid};
    position:relative; padding:4px 10px 4px 10px; box-sizing:border-box;
  `
  const canvas = document.createElement('canvas')
  canvas.style.cssText = `width:100%; height:100%; display:block; cursor:crosshair;`
  timelineWrap.appendChild(canvas)
  ctx.mount.appendChild(timelineWrap)

  // Status overlay
  const status = document.createElement('div')
  status.style.cssText = `
    position:absolute; top:50%; left:50%; transform:translate(-50%,-50%);
    background:${dark ? 'rgba(0,0,0,.7)' : 'rgba(255,255,255,.85)'}; 
    color:${colors.text}; padding:10px 18px; border-radius:8px; font-size:13px;
    pointer-events:none; z-index:1000;
  `
  status.textContent = 'Enter a topic and press Search'
  mapDiv.style.position = 'relative'
  mapDiv.appendChild(status)

  // Tone legend
  const legend = document.createElement('div')
  legend.style.cssText = `
    position:absolute; bottom:28px; left:10px; z-index:900;
    background:${dark ? 'rgba(20,22,35,.88)' : 'rgba(255,255,255,.88)'};
    border-radius:7px; padding:7px 10px; font-size:11px; color:${colors.text};
    border:1px solid ${colors.grid}; display:none; pointer-events:none;
  `
  legend.innerHTML = `
    <div style="font-weight:600;margin-bottom:5px">Tone</div>
    <div style="display:flex;align-items:center;gap:5px;margin-bottom:3px">
      <span style="width:12px;height:12px;border-radius:50%;background:#e74c3c;display:inline-block"></span> Negative (&lt; −2)
    </div>
    <div style="display:flex;align-items:center;gap:5px;margin-bottom:3px">
      <span style="width:12px;height:12px;border-radius:50%;background:#f39c12;display:inline-block"></span> Neutral (−2 to +2)
    </div>
    <div style="display:flex;align-items:center;gap:5px">
      <span style="width:12px;height:12px;border-radius:50%;background:#27ae60;display:inline-block"></span> Positive (&gt; +2)
    </div>
  `
  mapDiv.appendChild(legend)

  // ── Leaflet ──────────────────────────────────────────────────────────────
  const link = document.createElement('link')
  link.rel = 'stylesheet'; link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css'
  document.head.appendChild(link)
  const mcLink = document.createElement('link')
  mcLink.rel = 'stylesheet'; mcLink.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.css'
  document.head.appendChild(mcLink)
  const mcLink2 = document.createElement('link')
  mcLink2.rel = 'stylesheet'; mcLink2.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.Default.css'
  document.head.appendChild(mcLink2)

  const L = (await import('https://esm.sh/leaflet@1.9.4')).default
  const mc = await import('https://esm.sh/leaflet.markercluster@1')

  L.Icon.Default.mergeOptions({
    iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
    iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
    shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png'
  })

  const map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom, zoomControl: true }).setView([20, 10], 2)
  L.tileLayer(ctx.map.tileUrl('dataviz'), {
    attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom
  }).addTo(map)

  const ro = new ResizeObserver(() => map.invalidateSize())
  ro.observe(mapDiv)
  ctx.onCleanup(() => ro.disconnect())
  ctx.onThemeChange(() => {
    // tile layer re-skin handled by ctx.map automatically on next URL call
  })

  // ── State ────────────────────────────────────────────────────────────────
  let allArticles = []       // full article list from artgeo GeoJSON features
  let volBins = []           // [{date, count}]
  let brushStart = null      // Date
  let brushEnd = null        // Date
  let brushing = false
  let brushDragMode = null   // null | 'new' | 'move' | 'left' | 'right'
  let brushDragStartX = 0
  let brushDragStartDates = null
  let clusterGroup = null

  // ── Tone helpers ─────────────────────────────────────────────────────────
  function toneFromTitle(title) {
    // GDELT artgeo GeoJSON doesn't carry a tone field directly — we'll store it
    // from the artlist response matched by URL, or use the feature property if present
    return null
  }

  function toneColor(tone) {
    if (tone == null) return colors.accent
    if (tone < -2) return '#e74c3c'
    if (tone > 2)  return '#27ae60'
    return '#f39c12'
  }

  function toneIcon(tone) {
    const c = toneColor(tone)
    return L.divIcon({
      className: '',
      html: `<div style="
        width:12px;height:12px;border-radius:50%;
        background:${c};border:2px solid rgba(255,255,255,0.8);
        box-shadow:0 1px 3px rgba(0,0,0,.4);
      "></div>`,
      iconSize: [12, 12], iconAnchor: [6, 6]
    })
  }

  // ── Parse GDELT seendate ──────────────────────────────────────────────────
  function parseGdeltDate(s) {
    // YYYYMMDDTHHMMSSZ
    if (!s) return null
    const m = s.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/)
    if (!m) return null
    return new Date(Date.UTC(+m[1],+m[2]-1,+m[3],+m[4],+m[5],+m[6]))
  }

  function fmtDate(d) {
    if (!d) return ''
    return d.toLocaleString(undefined, { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit' })
  }

  // ── Render map markers ────────────────────────────────────────────────────
  function applyBrushFilter() {
    const filtered = allArticles.filter(a => {
      if (!brushStart || !brushEnd) return true
      const d = a._date
      if (!d) return true
      return d >= brushStart && d <= brushEnd
    })
    drawMarkers(filtered)
    drawList(filtered)
    drawTimeline()
  }

  function drawMarkers(articles) {
    if (clusterGroup) map.removeLayer(clusterGroup)
    clusterGroup = L.markerClusterGroup({ maxClusterRadius: 40 })

    articles.forEach(a => {
      const [lng, lat] = a._coords
      const tone = a._tone
      const marker = L.marker([lat, lng], { icon: toneIcon(tone) })
      const img = a._image
        ? `<img src="${ctx.image(a._image)}" style="width:100%;max-height:90px;object-fit:cover;border-radius:4px;margin-bottom:4px">`
        : ''
      const toneStr = tone != null ? `<span style="color:${toneColor(tone)};font-weight:600">${tone > 0 ? '+' : ''}${tone.toFixed(1)}</span>` : ''
      marker.bindPopup(`
        <div style="width:220px;font-family:sans-serif;font-size:12px">
          ${img}
          <div style="font-weight:600;margin-bottom:3px;line-height:1.3">${a._title}</div>
          <div style="color:#888;margin-bottom:2px">${a._domain} · ${fmtDate(a._date)}</div>
          ${tone != null ? `<div>Tone: ${toneStr}</div>` : ''}
          <a href="${a._url}" target="_blank" style="color:${colors.accent};font-size:11px">Read article ↗</a>
        </div>
      `)
      clusterGroup.addLayer(marker)
    })
    map.addLayer(clusterGroup)
    legend.style.display = articles.length ? 'block' : 'none'
  }

  // ── Article list ──────────────────────────────────────────────────────────
  function drawList(articles) {
    listDiv.innerHTML = ''
    if (!articles.length) {
      listDiv.innerHTML = `<div style="padding:16px;color:${colors.text};opacity:.5;font-size:13px">No articles in range</div>`
      return
    }
    const sorted = [...articles].sort((a,b) => (b._date||0) - (a._date||0))
    sorted.forEach(a => {
      const card = document.createElement('a')
      card.href = a._url; card.target = '_blank'
      card.style.cssText = `
        display:flex; gap:8px; padding:8px 10px; border-bottom:1px solid ${colors.grid};
        text-decoration:none; color:${colors.text}; cursor:pointer;
        transition:background .15s;
      `
      card.onmouseenter = () => card.style.background = dark ? '#1e2030' : '#f5f5f5'
      card.onmouseleave = () => card.style.background = 'transparent'

      const toneC = toneColor(a._tone)
      const dot = `<div style="width:8px;height:8px;border-radius:50%;background:${toneC};flex-shrink:0;margin-top:4px"></div>`

      const thumb = a._image
        ? `<img src="${ctx.image(a._image)}" style="width:44px;height:44px;object-fit:cover;border-radius:4px;flex-shrink:0">`
        : `<div style="width:44px;height:44px;background:${colors.grid};border-radius:4px;flex-shrink:0;display:flex;align-items:center;justify-content:center;font-size:18px">📰</div>`

      card.innerHTML = `
        ${thumb}
        <div style="flex:1;min-width:0">
          <div style="font-size:12px;font-weight:600;line-height:1.3;margin-bottom:2px;
            overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical">
            ${a._title}
          </div>
          <div style="font-size:11px;opacity:.6;display:flex;align-items:center;gap:4px">
            ${dot} ${a._domain} · ${fmtDate(a._date)}
          </div>
        </div>
      `
      listDiv.appendChild(card)
    })
  }

  // ── Timeline ──────────────────────────────────────────────────────────────
  function drawTimeline() {
    const dpr = window.devicePixelRatio || 1
    const W = timelineWrap.clientWidth - 20
    const H = timelineWrap.clientHeight - 8
    canvas.width = W * dpr; canvas.height = H * dpr
    canvas.style.width = W + 'px'; canvas.style.height = H + 'px'
    const g = canvas.getContext('2d')
    g.scale(dpr, dpr)
    g.clearRect(0, 0, W, H)

    if (!volBins.length) return

    const PAD_L = 32, PAD_R = 10, PAD_T = 8, PAD_B = 22
    const cW = W - PAD_L - PAD_R
    const cH = H - PAD_T - PAD_B

    const maxCount = Math.max(...volBins.map(b => b.count), 1)
    const n = volBins.length
    const bw = cW / n

    // Brush highlight background
    if (brushStart && brushEnd) {
      const dates = volBins.map(b => b.date)
      const minD = dates[0], maxD = dates[dates.length - 1]
      const span = maxD - minD || 1
      const bx1 = PAD_L + ((brushStart - minD) / span) * cW
      const bx2 = PAD_L + ((brushEnd   - minD) / span) * cW
      g.fillStyle = dark ? 'rgba(99,179,237,.18)' : 'rgba(66,153,225,.13)'
      g.fillRect(bx1, PAD_T, bx2 - bx1, cH)
    }

    // Bars — color by average tone of articles in that day if available
    volBins.forEach((b, i) => {
      const x = PAD_L + i * bw
      const h = (b.count / maxCount) * cH
      const y = PAD_T + cH - h

      // Is this bin within brush?
      let inBrush = true
      if (brushStart && brushEnd) {
        inBrush = b.date >= brushStart && b.date <= brushEnd
      }

      // Color bar by tone bucket if we have tone data
      let barColor
      if (b.avgTone != null) {
        barColor = toneColor(b.avgTone)
      } else {
        barColor = colors.accent
      }
      g.fillStyle = inBrush ? barColor : (dark ? '#333' : '#ccc')
      g.fillRect(x + 1, y, Math.max(bw - 2, 1), h)
    })

    // Brush border lines
    if (brushStart && brushEnd) {
      const dates = volBins.map(b => b.date)
      const minD = dates[0], maxD = dates[dates.length - 1]
      const span = maxD - minD || 1
      const bx1 = PAD_L + ((brushStart - minD) / span) * cW
      const bx2 = PAD_L + ((brushEnd   - minD) / span) * cW
      g.strokeStyle = dark ? '#63b3ed' : '#3182ce'
      g.lineWidth = 1.5
      g.beginPath(); g.moveTo(bx1, PAD_T); g.lineTo(bx1, PAD_T + cH); g.stroke()
      g.beginPath(); g.moveTo(bx2, PAD_T); g.lineTo(bx2, PAD_T + cH); g.stroke()
    }

    // X-axis labels
    g.fillStyle = colors.text; g.font = '10px sans-serif'; g.globalAlpha = 0.6
    g.textAlign = 'center'
    const labelEvery = Math.ceil(n / 6)
    volBins.forEach((b, i) => {
      if (i % labelEvery === 0 || i === n - 1) {
        const x = PAD_L + i * bw + bw / 2
        const label = b.date.toLocaleDateString(undefined, { month:'short', day:'numeric' })
        g.fillText(label, x, H - 4)
      }
    })
    g.globalAlpha = 1

    // Y-axis max
    g.textAlign = 'right'; g.font = '9px sans-serif'; g.globalAlpha = 0.5
    g.fillStyle = colors.text
    g.fillText(maxCount, PAD_L - 2, PAD_T + 10)
    g.globalAlpha = 1
  }

  // ── Brush interaction ─────────────────────────────────────────────────────
  function xToDate(x) {
    const W = canvas.clientWidth
    const PAD_L = 32, PAD_R = 10
    const cW = W - PAD_L - PAD_R
    const dates = volBins.map(b => b.date)
    const minD = dates[0].getTime(), maxD = dates[dates.length - 1].getTime()
    const frac = Math.max(0, Math.min(1, (x - PAD_L) / cW))
    return new Date(minD + frac * (maxD - minD))
  }

  function dateToX(d) {
    const W = canvas.clientWidth
    const PAD_L = 32, PAD_R = 10
    const cW = W - PAD_L - PAD_R
    const dates = volBins.map(b => b.date)
    const minD = dates[0].getTime(), maxD = dates[dates.length - 1].getTime()
    const frac = (d - minD) / (maxD - minD)
    return PAD_L + frac * cW
  }

  function getHandleAt(x) {
    if (!brushStart || !brushEnd || !volBins.length) return null
    const x1 = dateToX(brushStart), x2 = dateToX(brushEnd)
    if (Math.abs(x - x1) < 8) return 'left'
    if (Math.abs(x - x2) < 8) return 'right'
    if (x > x1 && x < x2) return 'move'
    return null
  }

  canvas.addEventListener('mousedown', e => {
    if (!volBins.length) return
    const rect = canvas.getBoundingClientRect()
    const x = e.clientX - rect.left
    const handle = getHandleAt(x)
    brushDragStartX = x
    brushDragStartDates = { start: brushStart ? new Date(brushStart) : null, end: brushEnd ? new Date(brushEnd) : null }

    if (handle === 'move' || handle === 'left' || handle === 'right') {
      brushDragMode = handle
    } else {
      brushDragMode = 'new'
      brushStart = xToDate(x)
      brushEnd = xToDate(x)
    }
    brushing = true
  })

  window.addEventListener('mousemove', e => {
    if (!brushing || !volBins.length) return
    const rect = canvas.getBoundingClientRect()
    const x = e.clientX - rect.left
    const dx = x - brushDragStartX
    const dDays = (xToDate(x) - xToDate(brushDragStartX))

    if (brushDragMode === 'new') {
      const anchor = brushDragStartDates.start || xToDate(brushDragStartX)
      const cur = xToDate(x)
      brushStart = cur < anchor ? cur : anchor
      brushEnd   = cur < anchor ? anchor : cur
    } else if (brushDragMode === 'left') {
      const newStart = new Date(brushDragStartDates.start.getTime() + dDays)
      if (newStart < brushDragStartDates.end) brushStart = newStart
    } else if (brushDragMode === 'right') {
      const newEnd = new Date(brushDragStartDates.end.getTime() + dDays)
      if (newEnd > brushDragStartDates.start) brushEnd = newEnd
    } else if (brushDragMode === 'move') {
      brushStart = new Date(brushDragStartDates.start.getTime() + dDays)
      brushEnd   = new Date(brushDragStartDates.end.getTime() + dDays)
    }
    applyBrushFilter()
  })

  window.addEventListener('mouseup', () => {
    if (brushing) {
      brushing = false
      brushDragMode = null
      applyBrushFilter()
    }
  })

  canvas.addEventListener('dblclick', () => {
    brushStart = null; brushEnd = null
    applyBrushFilter()
  })

  // cursor style
  canvas.addEventListener('mousemove', e => {
    if (brushing) return
    const rect = canvas.getBoundingClientRect()
    const handle = getHandleAt(e.clientX - rect.left)
    canvas.style.cursor = handle === 'left' || handle === 'right' ? 'ew-resize'
      : handle === 'move' ? 'grab' : 'crosshair'
  })

  // ── Search ────────────────────────────────────────────────────────────────
  async function doSearch() {
    const query = input.value.trim()
    if (!query) return
    const timespan = timeSel.value
    ctx.setState({ query, timespan })
    brushStart = null; brushEnd = null

    status.style.display = 'block'
    status.textContent = '⏳ Searching…'
    legend.style.display = 'none'
    listDiv.innerHTML = `<div style="padding:16px;color:${colors.text};font-size:13px;opacity:.6">Loading…</div>`
    if (clusterGroup) { map.removeLayer(clusterGroup); clusterGroup = null }
    volBins = []; allArticles = []
    drawTimeline()

    const qEnc = encodeURIComponent(query)

    // Fetch artlist (has tone) and timelinevol in parallel — but GDELT allows only
    // one request per 5s from shared IPs; we stagger by caching both for 1h.
    // Actually we fetch artlist first then timelinevol sequentially to be safe.
    const artlistUrl = `https://api.gdeltproject.org/api/v2/doc/doc?query=${qEnc}&mode=artlist&format=json&maxrecords=250&timespan=${timespan}&sort=DateDesc`
    const volUrl     = `https://api.gdeltproject.org/api/v2/doc/doc?query=${qEnc}&mode=timelinevol&format=json&timespan=${timespan}`

    // Fetch artlist
    let artRes
    try {
      artRes = await ctx.data.http({ url: artlistUrl, cacheSeconds: 3600 })
    } catch(e) {
      status.textContent = '❌ Network error: ' + e.message; return
    }
    if (artRes.status === 429) { status.textContent = '⚠️ GDELT rate-limiting — try again shortly.'; return }
    if (artRes.status !== 200 || !artRes.data) {
      status.textContent = `❌ GDELT error: ${artRes.text?.slice(0,120) || artRes.status}`; return
    }

    const rawArticles = artRes.data.articles || []
    if (!rawArticles.length) {
      status.style.display = 'none'
      listDiv.innerHTML = `<div style="padding:16px;font-size:13px;opacity:.6">No articles found for "${query}"</div>`
      return
    }

    // Build a tone map keyed by URL for later matching to geo features
    const toneByUrl = {}
    rawArticles.forEach(a => {
      if (a.tone != null) toneByUrl[a.url] = parseFloat(a.tone)
    })
    const titleByUrl = {}; const imageByUrl = {}; const domainByUrl = {}; const dateByUrl = {}
    rawArticles.forEach(a => {
      titleByUrl[a.url] = a.title
      imageByUrl[a.url] = a.socialimage
      domainByUrl[a.url] = a.domain
      dateByUrl[a.url]  = parseGdeltDate(a.seendate)
    })

    // Fetch geo
    const geoUrl = `https://api.gdeltproject.org/api/v2/doc/doc?query=${qEnc}&mode=artgeo&format=geojson&maxrecords=250&timespan=${timespan}`
    let geoRes
    try {
      geoRes = await ctx.data.http({ url: geoUrl, cacheSeconds: 3600 })
    } catch(e) {
      status.textContent = '❌ Network error: ' + e.message; return
    }
    if (geoRes.status === 429) { status.textContent = '⚠️ GDELT rate-limiting — try again shortly.'; return }

    const features = geoRes.data?.features || []

    // Build article list from geo features + enrich with artlist tone
    allArticles = features.map(f => {
      const props = f.properties || {}
      const url   = props.url || props.sourceurl || ''
      const tone  = toneByUrl[url] != null ? toneByUrl[url]
                  : (props.tone != null ? parseFloat(props.tone) : null)
      const date  = dateByUrl[url] || parseGdeltDate(props.seendate || props.dateadded)
      return {
        _url:    url,
        _title:  titleByUrl[url] || props.name || props.title || url,
        _domain: domainByUrl[url] || props.domain || new URL(url.startsWith('http') ? url : 'https://x').hostname,
        _image:  imageByUrl[url] || props.socialimage || '',
        _date:   date,
        _tone:   tone,
        _coords: f.geometry?.coordinates || [0, 0]
      }
    }).filter(a => a._coords[0] !== 0 || a._coords[1] !== 0)

    // Fetch volume timeline
    let volData = null
    try {
      const vRes = await ctx.data.http({ url: volUrl, cacheSeconds: 3600 })
      if (vRes.status === 200 && vRes.data) volData = vRes.data
    } catch(e) { /* non-fatal */ }

    // Build volBins from timeline data
    if (volData?.timeline?.[0]?.data) {
      const raw = volData.timeline[0].data
      // raw: [{date:'YYYYMMDDTHHMMSSZ', value:...}]
      // Aggregate by day
      const dayMap = {}
      raw.forEach(pt => {
        const d = parseGdeltDate(pt.date)
        if (!d) return
        const key = d.toISOString().slice(0,10)
        if (!dayMap[key]) dayMap[key] = { date: new Date(key + 'T00:00:00Z'), count: 0 }
        dayMap[key].count += parseFloat(pt.value) || 0
      })
      // Annotate with avg tone from allArticles per day
      const toneDay = {}; const toneDayN = {}
      allArticles.forEach(a => {
        if (!a._date || a._tone == null) return
        const key = a._date.toISOString().slice(0,10)
        toneDay[key] = (toneDay[key] || 0) + a._tone
        toneDayN[key] = (toneDayN[key] || 0) + 1
      })
      volBins = Object.values(dayMap).sort((a,b) => a.date - b.date)
      volBins.forEach(b => {
        const key = b.date.toISOString().slice(0,10)
        b.avgTone = toneDayN[key] ? toneDay[key] / toneDayN[key] : null
        b.count = Math.round(b.count)
      })
    } else {
      // Fall back: synthesize from artlist dates
      const dayMap = {}
      allArticles.forEach(a => {
        if (!a._date) return
        const key = a._date.toISOString().slice(0,10)
        if (!dayMap[key]) dayMap[key] = { date: new Date(key + 'T00:00:00Z'), count: 0, toneSum: 0, toneN: 0 }
        dayMap[key].count++
        if (a._tone != null) { dayMap[key].toneSum += a._tone; dayMap[key].toneN++ }
      })
      volBins = Object.values(dayMap).sort((a,b) => a.date - b.date)
      volBins.forEach(b => { b.avgTone = b.toneN ? b.toneSum / b.toneN : null })
    }

    status.style.display = 'none'
    applyBrushFilter()
  }

  btn.addEventListener('click', doSearch)
  input.addEventListener('keydown', e => { if (e.key === 'Enter') doSearch() })

  // Auto-run if previous state
  if (ctx.state.query) doSearch()
}
