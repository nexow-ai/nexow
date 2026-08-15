export async function render(ctx) {
  const { colors, dark } = ctx.theme

  // ── Layout ──────────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    display:flex; flex-direction:column; height:100%; overflow:hidden;
    font-family:system-ui,sans-serif; background:${colors.background}; color:${colors.text};
  `

  const toolbar = document.createElement('div')
  toolbar.style.cssText = `
    display:flex; align-items:center; gap:8px; padding:8px 12px; flex-shrink:0;
    border-bottom:1px solid ${colors.grid}; flex-wrap:wrap;
  `

  const body = document.createElement('div')
  body.style.cssText = `display:flex; flex:1; overflow:hidden; min-height:0;`

  const mapPane = document.createElement('div')
  mapPane.style.cssText = `flex:1.5; min-width:0; height:100%; position:relative;`

  const tablePane = document.createElement('div')
  tablePane.style.cssText = `
    width:320px; flex-shrink:0; height:100%; overflow-y:auto;
    border-left:1px solid ${colors.grid}; background:${colors.background};
    font-size:12px;
  `

  body.appendChild(mapPane)
  body.appendChild(tablePane)
  ctx.mount.appendChild(toolbar)
  ctx.mount.appendChild(body)

  // ── Questions ────────────────────────────────────────────────────────────────
  const QUESTIONS = [
    {
      id: 'volcanoes',
      label: '🌋 Active Volcanoes',
      color: '#e63946',
      markerColor: '#e63946',
      query: `SELECT DISTINCT ?item ?itemLabel ?coord ?countryLabel ?elev WHERE {
  ?item wdt:P31/wdt:P279* wd:Q8072 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P2044 ?elev . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 2000`,
      cols: ['Name', 'Country', 'Elevation (m)'],
      row: r => [
        r.itemLabel?.value ?? '—',
        r.countryLabel?.value ?? '—',
        r.elev?.value ? Math.round(+r.elev.value).toLocaleString() : '—'
      ],
      popup: r => `<b>${r.itemLabel?.value ?? '?'}</b><br>
        ${r.countryLabel?.value ? `🌍 ${r.countryLabel.value}` : ''}
        ${r.elev?.value ? `<br>⛰ ${Math.round(+r.elev.value).toLocaleString()} m` : ''}`
    },
    {
      id: 'reactors',
      label: '⚛️ Nuclear Reactors',
      color: '#2ec4b6',
      markerColor: '#2ec4b6',
      query: `SELECT DISTINCT ?item ?itemLabel ?coord ?countryLabel ?statusLabel WHERE {
  ?item wdt:P31/wdt:P279* wd:Q134447 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P5817 ?status . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 2000`,
      cols: ['Name', 'Country', 'Status'],
      row: r => [
        r.itemLabel?.value ?? '—',
        r.countryLabel?.value ?? '—',
        r.statusLabel?.value ?? '—'
      ],
      popup: r => `<b>${r.itemLabel?.value ?? '?'}</b><br>
        ${r.countryLabel?.value ? `🌍 ${r.countryLabel.value}` : ''}
        ${r.statusLabel?.value ? `<br>⚡ ${r.statusLabel.value}` : ''}`
    },
    {
      id: 'skyscrapers',
      label: '🏙 Tallest Buildings',
      color: '#f4a261',
      markerColor: '#f4a261',
      query: `SELECT DISTINCT ?item ?itemLabel ?coord ?countryLabel ?height WHERE {
  ?item wdt:P31/wdt:P279* wd:Q11303 .
  ?item wdt:P625 ?coord .
  ?item wdt:P2048 ?height .
  OPTIONAL { ?item wdt:P17 ?country . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
ORDER BY DESC(?height)
LIMIT 500`,
      cols: ['Name', 'Country', 'Height (m)'],
      row: r => [
        r.itemLabel?.value ?? '—',
        r.countryLabel?.value ?? '—',
        r.height?.value ? Math.round(+r.height.value).toLocaleString() : '—'
      ],
      popup: r => `<b>${r.itemLabel?.value ?? '?'}</b><br>
        ${r.countryLabel?.value ? `🌍 ${r.countryLabel.value}` : ''}
        ${r.height?.value ? `<br>📏 ${Math.round(+r.height.value).toLocaleString()} m` : ''}`
    },
    {
      id: 'unesco',
      label: '🏛 UNESCO World Heritage',
      color: '#6a4c93',
      markerColor: '#6a4c93',
      query: `SELECT DISTINCT ?item ?itemLabel ?coord ?countryLabel ?img WHERE {
  ?item wdt:P31/wdt:P279* wd:Q9259 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P18 ?img . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 2000`,
      cols: ['Name', 'Country'],
      row: r => [
        r.itemLabel?.value ?? '—',
        r.countryLabel?.value ?? '—'
      ],
      popup: r => {
        let html = `<b>${r.itemLabel?.value ?? '?'}</b><br>`
        if (r.countryLabel?.value) html += `🌍 ${r.countryLabel.value}`
        if (r.img?.value) {
          const file = r.img.value.split('/').pop()
          const src = ctx.image(`https://commons.wikimedia.org/wiki/Special:FilePath/${file}?width=260`)
          html += `<br><img src="${src}" style="width:100%;margin-top:6px;border-radius:4px;">`
        }
        return html
      }
    }
  ]

  // ── State ────────────────────────────────────────────────────────────────────
  let activeId = ctx.state.question || QUESTIONS[0].id
  let leafletMap = null
  let markerLayer = null
  let currentData = []
  let sortCol = 0
  let sortAsc = true

  // ── Toolbar buttons ──────────────────────────────────────────────────────────
  const title = document.createElement('span')
  title.style.cssText = `font-weight:700; font-size:14px; margin-right:4px; color:${colors.accent};`
  title.textContent = 'Wikidata Explorer'
  toolbar.appendChild(title)

  const btnGroup = document.createElement('div')
  btnGroup.style.cssText = `display:flex; gap:6px; flex-wrap:wrap;`
  toolbar.appendChild(btnGroup)

  const countBadge = document.createElement('span')
  countBadge.style.cssText = `margin-left:auto; font-size:11px; opacity:0.6; white-space:nowrap;`
  toolbar.appendChild(countBadge)

  const buttons = {}
  QUESTIONS.forEach(q => {
    const btn = document.createElement('button')
    btn.textContent = q.label
    btn.style.cssText = `
      padding:5px 10px; border-radius:6px; border:1.5px solid ${q.color};
      background:transparent; color:${q.color}; cursor:pointer; font-size:12px;
      font-weight:600; transition:all .15s;
    `
    btn.addEventListener('mouseenter', () => {
      if (activeId !== q.id) btn.style.background = q.color + '22'
    })
    btn.addEventListener('mouseleave', () => {
      if (activeId !== q.id) btn.style.background = 'transparent'
    })
    btn.addEventListener('click', () => {
      if (activeId === q.id) return
      activeId = q.id
      ctx.setState({ question: q.id })
      updateActiveBtn()
      loadAndRender()
    })
    buttons[q.id] = btn
    btnGroup.appendChild(btn)
  })

  function updateActiveBtn() {
    QUESTIONS.forEach(q => {
      const btn = buttons[q.id]
      const active = activeId === q.id
      btn.style.background = active ? q.color : 'transparent'
      btn.style.color = active ? '#fff' : q.color
    })
  }
  updateActiveBtn()

  // ── Leaflet setup ─────────────────────────────────────────────────────────────
  const L = (await import('https://esm.sh/leaflet@1.9.4')).default
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css'
  document.head.appendChild(link)

  const mcMod = await import('https://esm.sh/leaflet.markercluster@1')
  const mcLink1 = document.createElement('link')
  mcLink1.rel = 'stylesheet'
  mcLink1.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.css'
  document.head.appendChild(mcLink1)
  const mcLink2 = document.createElement('link')
  mcLink2.rel = 'stylesheet'
  mcLink2.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.Default.css'
  document.head.appendChild(mcLink2)

  L.Icon.Default.mergeOptions({
    iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
    iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
    shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png'
  })

  leafletMap = L.map(mapPane, { maxZoom: ctx.map.maxZoom }).setView([20, 10], 2)
  const tiles = L.tileLayer(ctx.map.tileUrl('dataviz'), {
    attribution: ctx.map.attribution,
    maxZoom: ctx.map.maxZoom
  }).addTo(leafletMap)

  ctx.onThemeChange(() => tiles.setUrl(ctx.map.tileUrl('dataviz')))

  const ro = new ResizeObserver(() => leafletMap.invalidateSize())
  ro.observe(mapPane)
  ctx.onCleanup(() => ro.disconnect())

  // ── WKT parser ───────────────────────────────────────────────────────────────
  function latLng(wkt) {
    const m = /Point\(([-\d.]+)\s+([-\d.]+)\)/.exec(wkt || '')
    return m ? [Number(m[2]), Number(m[1])] : null
  }

  // ── SPARQL fetch ─────────────────────────────────────────────────────────────
  async function fetchSparql(query) {
    const res = await ctx.data.http({
      url: 'https://query.wikidata.org/sparql',
      method: 'POST',
      body: query,
      headers: {
        'content-type': 'application/sparql-query',
        'accept': 'application/sparql-results+json'
      },
      timeoutMs: 30000,
      cacheSeconds: 600
    })
    if (res.status !== 200) throw new Error(`SPARQL error ${res.status}`)
    const json = res.data ?? JSON.parse(res.text)
    return json.results.bindings
  }

  // ── Loading state ─────────────────────────────────────────────────────────────
  const loadOverlay = document.createElement('div')
  loadOverlay.style.cssText = `
    position:absolute; inset:0; display:flex; align-items:center; justify-content:center;
    background:${colors.background}cc; z-index:1000; font-size:14px; pointer-events:none;
    flex-direction:column; gap:8px;
  `
  mapPane.style.position = 'relative'
  mapPane.appendChild(loadOverlay)

  function setLoading(msg) {
    loadOverlay.style.display = 'flex'
    loadOverlay.innerHTML = `
      <div style="width:36px;height:36px;border:3px solid ${colors.grid};border-top-color:${colors.accent};
        border-radius:50%;animation:spin .7s linear infinite;"></div>
      <div style="color:${colors.text};opacity:.8;">${msg}</div>
    `
    if (!document.getElementById('wd-spin')) {
      const s = document.createElement('style')
      s.id = 'wd-spin'
      s.textContent = '@keyframes spin{to{transform:rotate(360deg)}}'
      document.head.appendChild(s)
    }
  }

  function clearLoading() {
    loadOverlay.style.display = 'none'
  }

  function setError(msg) {
    loadOverlay.style.display = 'flex'
    loadOverlay.innerHTML = `<div style="color:#e63946;padding:16px;text-align:center;">⚠️ ${msg}</div>`
  }

  // ── Table renderer ────────────────────────────────────────────────────────────
  function renderTable(q, rows) {
    tablePane.innerHTML = ''
    if (!rows.length) {
      tablePane.innerHTML = `<div style="padding:20px;opacity:.6;text-align:center;">No results</div>`
      return
    }

    const hdr = document.createElement('div')
    hdr.style.cssText = `padding:8px 10px; font-weight:700; font-size:13px;
      border-bottom:1px solid ${colors.grid}; color:${q.color}; position:sticky; top:0;
      background:${colors.background}; z-index:1;`
    hdr.textContent = `${rows.length.toLocaleString()} results`
    tablePane.appendChild(hdr)

    // Deduplicate by QID
    const seen = new Set()
    const deduped = rows.filter(r => {
      const id = r.item?.value
      if (seen.has(id)) return false
      seen.add(id)
      return true
    })

    const table = document.createElement('table')
    table.style.cssText = `width:100%; border-collapse:collapse;`

    // Header
    const thead = document.createElement('thead')
    const hr = document.createElement('tr')
    hr.style.cssText = `position:sticky;top:36px;background:${colors.background};z-index:1;`
    q.cols.forEach((col, i) => {
      const th = document.createElement('th')
      th.style.cssText = `padding:5px 8px; text-align:left; font-size:11px; font-weight:600;
        border-bottom:2px solid ${colors.grid}; cursor:pointer; white-space:nowrap;
        user-select:none; opacity:.75;`
      th.textContent = col + (sortCol === i ? (sortAsc ? ' ▲' : ' ▼') : '')
      th.addEventListener('click', () => {
        if (sortCol === i) sortAsc = !sortAsc; else { sortCol = i; sortAsc = true }
        renderTable(q, rows)
      })
      hr.appendChild(th)
    })
    thead.appendChild(hr)
    table.appendChild(thead)

    // Sort
    const sorted = [...deduped].sort((a, b) => {
      const ra = q.row(a)[sortCol], rb = q.row(b)[sortCol]
      const na = parseFloat(ra?.toString().replace(/,/g, '') || ''), nb = parseFloat(rb?.toString().replace(/,/g, '') || '')
      let cmp
      if (!isNaN(na) && !isNaN(nb)) cmp = na - nb
      else cmp = (ra ?? '').toString().localeCompare((rb ?? '').toString())
      return sortAsc ? cmp : -cmp
    })

    const tbody = document.createElement('tbody')
    sorted.forEach((r, idx) => {
      const tr = document.createElement('tr')
      tr.style.cssText = `cursor:pointer; transition:background .1s;`
      const cells = q.row(r)
      cells.forEach(cell => {
        const td = document.createElement('td')
        td.style.cssText = `padding:4px 8px; border-bottom:1px solid ${colors.grid}44;
          font-size:11px; max-width:140px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;`
        td.title = cell
        td.textContent = cell
        tr.appendChild(td)
      })
      const bg = dark
        ? (idx % 2 === 0 ? '#ffffff08' : 'transparent')
        : (idx % 2 === 0 ? '#00000006' : 'transparent')
      tr.style.background = bg
      tr.addEventListener('mouseenter', () => tr.style.background = colors.accent + '22')
      tr.addEventListener('mouseleave', () => tr.style.background = bg)
      // Click: fly map to this item
      tr.addEventListener('click', () => {
        const ll = latLng(r.coord?.value)
        if (ll) leafletMap.setView(ll, Math.max(leafletMap.getZoom(), 6), { animate: true })
      })
      tbody.appendChild(tr)
    })
    table.appendChild(tbody)
    tablePane.appendChild(table)
  }

  // ── Map markers ───────────────────────────────────────────────────────────────
  function renderMarkers(q, rows) {
    if (markerLayer) {
      leafletMap.removeLayer(markerLayer)
      markerLayer = null
    }

    const group = L.markerClusterGroup({
      maxClusterRadius: 40,
      spiderfyOnMaxZoom: true,
      showCoverageOnHover: false,
      iconCreateFunction: cluster => {
        const c = cluster.getChildCount()
        const sz = c > 500 ? 44 : c > 100 ? 38 : 32
        return L.divIcon({
          html: `<div style="width:${sz}px;height:${sz}px;border-radius:50%;
            background:${q.color}dd;display:flex;align-items:center;justify-content:center;
            color:#fff;font-size:${sz > 38 ? 13 : 11}px;font-weight:700;
            border:2px solid #fff6;box-shadow:0 2px 8px #0005;">${c}</div>`,
          className: '',
          iconSize: [sz, sz],
          iconAnchor: [sz/2, sz/2]
        })
      }
    })

    const icon = L.divIcon({
      html: `<div style="width:10px;height:10px;border-radius:50%;
        background:${q.color};border:2px solid #fff;box-shadow:0 1px 4px #0006;"></div>`,
      className: '',
      iconSize: [10, 10],
      iconAnchor: [5, 5]
    })

    let placed = 0
    rows.forEach(r => {
      const ll = latLng(r.coord?.value)
      if (!ll) return
      const marker = L.marker(ll, { icon })
      marker.bindPopup(q.popup(r), { maxWidth: 280 })
      group.addLayer(marker)
      placed++
    })

    if (placed > 0) {
      leafletMap.addLayer(group)
      markerLayer = group
      try { leafletMap.fitBounds(group.getBounds(), { padding: [30, 30], maxZoom: 6 }) } catch (_) {}
    }
    return placed
  }

  // ── Main load ─────────────────────────────────────────────────────────────────
  async function loadAndRender() {
    const q = QUESTIONS.find(x => x.id === activeId)
    if (!q) return

    sortCol = 0; sortAsc = true
    setLoading(`Querying Wikidata for ${q.label}…`)
    tablePane.innerHTML = ''
    countBadge.textContent = ''

    try {
      const rows = await fetchSparql(q.query)
      currentData = rows
      clearLoading()
      const placed = renderMarkers(q, rows)
      renderTable(q, rows)
      countBadge.textContent = `${placed.toLocaleString()} mapped`
    } catch (err) {
      setError(err.message || 'Query failed')
      tablePane.innerHTML = `<div style="padding:16px;color:#e63946;font-size:12px;">
        Failed to load data.<br><br>${err.message}</div>`
    }
  }

  setLoading('Loading…')
  await loadAndRender()

  ctx.onCleanup(() => {
    if (leafletMap) { leafletMap.remove(); leafletMap = null }
  })
}
