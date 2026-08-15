export async function render(ctx) {
  const { colors, dark } = ctx.theme

  // ── Presets ──────────────────────────────────────────────────────────────────
  const PRESETS = [
    {
      id: 'volcanoes',
      label: '🌋 Volcanoes',
      query: `SELECT ?item ?itemLabel ?coord ?img ?country WHERE {
  ?item wdt:P31/wdt:P279* wd:Q8072 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P18 ?img . }
  OPTIONAL { ?item wdt:P17 ?countryItem .
             ?countryItem rdfs:label ?country FILTER(LANG(?country)="en") }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
} LIMIT 2000`
    },
    {
      id: 'nuclear',
      label: '⚛️ Nuclear Reactors',
      query: `SELECT ?item ?itemLabel ?coord ?img ?country WHERE {
  ?item wdt:P31/wdt:P279* wd:Q134447 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P18 ?img . }
  OPTIONAL { ?item wdt:P17 ?countryItem .
             ?countryItem rdfs:label ?country FILTER(LANG(?country)="en") }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
} LIMIT 2000`
    },
    {
      id: 'buildings',
      label: '🏙️ Tallest Buildings',
      query: `SELECT ?item ?itemLabel ?height ?coord ?img ?country WHERE {
  ?item wdt:P31/wdt:P279* wd:Q41176 .
  ?item wdt:P2048 ?height .
  FILTER(?height >= 200)
  OPTIONAL { ?item wdt:P625 ?coord . }
  OPTIONAL { ?item wdt:P18 ?img . }
  OPTIONAL { ?item wdt:P17 ?countryItem .
             ?countryItem rdfs:label ?country FILTER(LANG(?country)="en") }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
} ORDER BY DESC(?height) LIMIT 500`
    },
    {
      id: 'unesco',
      label: '🏛️ UNESCO Sites',
      query: `SELECT ?item ?itemLabel ?coord ?img ?country WHERE {
  ?item wdt:P31/wdt:P279* wd:Q9259 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P18 ?img . }
  OPTIONAL { ?item wdt:P17 ?countryItem .
             ?countryItem rdfs:label ?country FILTER(LANG(?country)="en") }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
} LIMIT 2000`
    },
    {
      id: 'airports',
      label: '✈️ Major Airports',
      query: `SELECT ?item ?itemLabel ?coord ?iata ?img ?country WHERE {
  ?item wdt:P31/wdt:P279* wd:Q1248784 .
  ?item wdt:P238 ?iata .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P18 ?img . }
  OPTIONAL { ?item wdt:P17 ?countryItem .
             ?countryItem rdfs:label ?country FILTER(LANG(?country)="en") }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
} LIMIT 2000`
    }
  ]

  // ── State ─────────────────────────────────────────────────────────────────────
  let activeId    = ctx.state.activeId    || 'volcanoes'
  let customQuery = ctx.state.customQuery || null   // per-preset edits
  let editorOpen  = false
  let currentRows = []
  let sortCol     = null
  let sortAsc     = true
  let renderMode  = ''
  let modeReason  = ''
  let leafletMap  = null
  let markerLayer = null
  let chartInst   = null

  // ── Helpers ───────────────────────────────────────────────────────────────────
  function latLng(wkt) {
    const m = /Point\(([-\d.]+) ([-\d.]+)\)/.exec(wkt || '')
    return m ? [Number(m[2]), Number(m[1])] : null
  }

  function activePreset() { return PRESETS.find(p => p.id === activeId) }

  function getQuery() {
    const saved = ctx.state[`query_${activeId}`]
    return saved || activePreset().query
  }

  // ── Detect result shape ───────────────────────────────────────────────────────
  function detectMode(rows) {
    if (!rows.length) return { mode: 'table', reason: 'No rows returned — showing empty table.' }
    const sample = rows[0]
    const keys = Object.keys(sample)

    // MAP: any row has a coord field
    const coordKey = keys.find(k => sample[k] && /Point\(/.test(sample[k]))
    if (coordKey) {
      const mappable = rows.filter(r => r[coordKey] && latLng(r[coordKey]))
      if (mappable.length > 0) {
        return { mode: 'map', reason: `Found coordinate field "${coordKey}" — ${mappable.length} of ${rows.length} rows are mappable.`, coordKey }
      }
    }

    // CHART: has a label-like column + a numeric column
    const labelKey = keys.find(k => k.toLowerCase().includes('label') || k === 'name' || k === 'item')
    const numKey   = keys.find(k => {
      if (k === labelKey || k === 'item') return false
      return rows.slice(0, 20).some(r => r[k] && !isNaN(Number(r[k])))
    })
    if (labelKey && numKey) {
      return { mode: 'chart', reason: `Found label field "${labelKey}" and numeric field "${numKey}" — showing bar chart.`, labelKey, numKey }
    }

    // TABLE fallback
    return { mode: 'table', reason: `No coordinates or label+number pair detected — showing plain table.` }
  }

  // ── DOM skeleton ──────────────────────────────────────────────────────────────
  ctx.mount.innerHTML = ''
  ctx.mount.style.cssText = 'display:flex;flex-direction:column;height:100%;background:' + colors.background + ';color:' + colors.text + ';font-family:system-ui,sans-serif;overflow:hidden'

  // toolbar
  const toolbar = document.createElement('div')
  toolbar.style.cssText = 'display:flex;align-items:center;gap:6px;padding:8px 10px;flex-wrap:wrap;border-bottom:1px solid ' + colors.grid + ';flex-shrink:0'
  ctx.mount.appendChild(toolbar)

  // preset buttons
  const presetBtns = {}
  PRESETS.forEach(p => {
    const b = document.createElement('button')
    b.textContent = p.label
    b.style.cssText = `padding:4px 10px;border-radius:4px;border:1px solid ${colors.grid};background:transparent;color:${colors.text};cursor:pointer;font-size:12px;white-space:nowrap`
    b.addEventListener('click', () => selectPreset(p.id))
    toolbar.appendChild(b)
    presetBtns[p.id] = b
  })

  // spacer
  const spacer = document.createElement('div'); spacer.style.flex = '1'; toolbar.appendChild(spacer)

  // edit button
  const editBtn = document.createElement('button')
  editBtn.style.cssText = `padding:4px 10px;border-radius:4px;border:1px solid ${colors.grid};background:transparent;color:${colors.text};cursor:pointer;font-size:12px`
  editBtn.textContent = '{ } Edit SPARQL'
  toolbar.appendChild(editBtn)

  // editor panel
  const editorPanel = document.createElement('div')
  editorPanel.style.cssText = `display:none;flex-direction:column;gap:6px;padding:8px 10px;border-bottom:1px solid ${colors.grid};flex-shrink:0;background:${dark ? '#1a1a2e' : '#f8f8ff'}`
  ctx.mount.appendChild(editorPanel)

  const textarea = document.createElement('textarea')
  textarea.style.cssText = `width:100%;box-sizing:border-box;min-height:140px;max-height:240px;font-family:monospace;font-size:12px;background:${dark ? '#0d0d1a' : '#fff'};color:${colors.text};border:1px solid ${colors.grid};border-radius:4px;padding:8px;resize:vertical;tab-size:2`
  editorPanel.appendChild(textarea)

  const editorRow = document.createElement('div')
  editorRow.style.cssText = 'display:flex;gap:8px;align-items:center'
  editorPanel.appendChild(editorRow)

  const runBtn = document.createElement('button')
  runBtn.textContent = '▶ Run'
  runBtn.style.cssText = `padding:4px 14px;border-radius:4px;border:none;background:${colors.accent};color:#fff;cursor:pointer;font-size:12px`

  const resetBtn = document.createElement('button')
  resetBtn.textContent = '↺ Reset'
  resetBtn.style.cssText = `padding:4px 10px;border-radius:4px;border:1px solid ${colors.grid};background:transparent;color:${colors.text};cursor:pointer;font-size:12px`

  const modeLabel = document.createElement('span')
  modeLabel.style.cssText = `font-size:11px;color:${dark ? '#aaa' : '#666'};flex:1;margin-left:8px`

  editorRow.appendChild(runBtn)
  editorRow.appendChild(resetBtn)
  editorRow.appendChild(modeLabel)

  // content area
  const contentArea = document.createElement('div')
  contentArea.style.cssText = 'display:flex;flex:1;overflow:hidden;min-height:0'
  ctx.mount.appendChild(contentArea)

  // map pane
  const mapPane = document.createElement('div')
  mapPane.style.cssText = 'flex:1;min-width:0;position:relative'
  contentArea.appendChild(mapPane)

  // right pane (table or chart)
  const rightPane = document.createElement('div')
  rightPane.style.cssText = `width:340px;flex-shrink:0;border-left:1px solid ${colors.grid};display:flex;flex-direction:column;overflow:hidden`
  contentArea.appendChild(rightPane)

  const rightHeader = document.createElement('div')
  rightHeader.style.cssText = `padding:6px 10px;font-size:11px;color:${dark ? '#aaa' : '#666'};border-bottom:1px solid ${colors.grid};flex-shrink:0;background:${colors.background}`
  rightPane.appendChild(rightHeader)

  const rightContent = document.createElement('div')
  rightContent.style.cssText = 'flex:1;overflow:auto;min-height:0'
  rightPane.appendChild(rightContent)

  // loading overlay
  const loadingEl = document.createElement('div')
  loadingEl.style.cssText = `position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:14px;color:${colors.text};background:${colors.background};z-index:999`
  loadingEl.textContent = 'Loading…'
  mapPane.appendChild(loadingEl)

  // ── Leaflet setup ─────────────────────────────────────────────────────────────
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css'
  document.head.appendChild(link)
  const L = (await import('https://esm.sh/leaflet@1.9.4')).default
  L.Icon.Default.mergeOptions({
    iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
    iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
    shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png'
  })

  const mcLink1 = document.createElement('link'); mcLink1.rel='stylesheet'
  mcLink1.href='https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.css'; document.head.appendChild(mcLink1)
  const mcLink2 = document.createElement('link'); mcLink2.rel='stylesheet'
  mcLink2.href='https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.Default.css'; document.head.appendChild(mcLink2)
  await import('https://esm.sh/leaflet.markercluster@1')

  leafletMap = L.map(mapPane, { maxZoom: ctx.map.maxZoom }).setView([20, 0], 2)
  const tiles = L.tileLayer(ctx.map.tileUrl(), { attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom }).addTo(leafletMap)
  ctx.onThemeChange(() => tiles.setUrl(ctx.map.tileUrl()))

  const ro = new ResizeObserver(() => leafletMap.invalidateSize())
  ro.observe(mapPane)
  ctx.onCleanup(() => { ro.disconnect(); leafletMap.remove() })

  // ── Chart.js ──────────────────────────────────────────────────────────────────
  const { Chart } = await import('https://esm.sh/chart.js@4/auto')

  // ── Editor toggle ─────────────────────────────────────────────────────────────
  editBtn.addEventListener('click', () => {
    editorOpen = !editorOpen
    editorPanel.style.display = editorOpen ? 'flex' : 'none'
    editBtn.style.background = editorOpen ? colors.accent : 'transparent'
    editBtn.style.color = editorOpen ? '#fff' : colors.text
    if (editorOpen) textarea.value = getQuery()
  })

  textarea.addEventListener('keydown', e => {
    if (e.key === 'Tab') { e.preventDefault(); const s = textarea.selectionStart; textarea.setRangeText('  ', s, s, 'end') }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') runCustom()
  })

  runBtn.addEventListener('click', runCustom)
  resetBtn.addEventListener('click', () => {
    const states = {}
    states[`query_${activeId}`] = null
    ctx.setState(states)
    textarea.value = activePreset().query
    runCustom()
  })

  function runCustom() {
    const q = textarea.value.trim()
    if (!q) return
    const states = {}
    states[`query_${activeId}`] = q
    ctx.setState(states)
    loadAndRender(q)
  }

  // ── Preset selection ──────────────────────────────────────────────────────────
  function selectPreset(id) {
    activeId = id
    ctx.setState({ activeId })
    PRESETS.forEach(p => {
      const b = presetBtns[p.id]
      b.style.background = p.id === id ? colors.accent : 'transparent'
      b.style.color = p.id === id ? '#fff' : colors.text
    })
    if (editorOpen) textarea.value = getQuery()
    loadAndRender(getQuery())
  }

  // ── Main data + render ────────────────────────────────────────────────────────
  async function loadAndRender(query) {
    loadingEl.style.display = 'flex'
    loadingEl.textContent = 'Running SPARQL…'

    // clear previous
    if (markerLayer) { leafletMap.removeLayer(markerLayer); markerLayer = null }
    if (chartInst) { chartInst.destroy(); chartInst = null }
    rightContent.innerHTML = ''
    rightHeader.textContent = ''
    modeLabel.textContent = ''

    try {
      const res = await ctx.data.http({
        url: 'https://query.wikidata.org/sparql',
        method: 'POST',
        body: query,
        headers: { 'content-type': 'application/sparql-query', accept: 'application/sparql-results+json' },
        timeoutMs: 30000,
        cacheSeconds: 300
      })

      if (res.status !== 200) {
        loadingEl.textContent = `SPARQL error ${res.status}: ${res.text?.slice(0, 200) || 'unknown error'}`
        return
      }

      const bindings = res.data?.results?.bindings || []
      // flatten: each row is { key: rawValue }
      currentRows = bindings.map(b => {
        const row = {}
        Object.keys(b).forEach(k => { row[k] = b[k]?.value ?? null })
        return row
      })

      const detected = detectMode(currentRows)
      renderMode  = detected.mode
      modeReason  = detected.reason
      modeLabel.textContent = `Mode: ${renderMode} — ${modeReason}`

      if (renderMode === 'map') {
        renderMap(currentRows, detected.coordKey, L)
        renderTable(currentRows, detected.coordKey)
      } else if (renderMode === 'chart') {
        renderMapEmpty(L)
        renderChart(currentRows, detected.labelKey, detected.numKey)
      } else {
        renderMapEmpty(L)
        renderTable(currentRows, null)
      }

      loadingEl.style.display = 'none'
      rightHeader.textContent = `${currentRows.length} rows · ${renderMode} mode`

    } catch (err) {
      loadingEl.textContent = 'Error: ' + err.message
    }
  }

  // ── Map rendering ─────────────────────────────────────────────────────────────
  function renderMap(rows, coordKey, L) {
    const group = L.markerClusterGroup({ maxClusterRadius: 40 })
    const mappable = rows.filter(r => r[coordKey] && latLng(r[coordKey]))

    mappable.forEach(row => {
      const ll = latLng(row[coordKey])
      if (!ll) return
      const label  = row.itemLabel || row.label || row.name || row.item?.split('/').pop() || '?'
      const imgUrl = row.img
        ? ctx.image(`https://commons.wikimedia.org/wiki/Special:FilePath/${row.img.split('/').pop()}?width=200`)
        : null
      const wdUrl  = row.item ? `https://www.wikidata.org/wiki/${row.item.split('/').pop()}` : '#'

      // extra fields for popup
      const extras = Object.keys(row)
        .filter(k => !['item','itemLabel','coord','img','coordKey',coordKey].includes(k) && k !== coordKey && row[k])
        .slice(0, 4)
        .map(k => `<tr><td style="color:#888;padding-right:6px;font-size:11px">${k}</td><td style="font-size:11px">${String(row[k]).slice(0,80)}</td></tr>`)
        .join('')

      const popup = `
        <div style="max-width:220px;font-family:system-ui">
          ${imgUrl ? `<img src="${imgUrl}" style="width:100%;border-radius:4px;margin-bottom:6px">` : ''}
          <b style="font-size:13px">${label}</b>
          ${extras ? `<table style="margin-top:6px;border-collapse:collapse">${extras}</table>` : ''}
          <a href="${wdUrl}" target="_blank" style="font-size:11px;color:#4a9eff;display:block;margin-top:6px">Wikidata ↗</a>
        </div>`

      L.circleMarker(ll, { radius: 6, fillColor: colors.accent, color: '#fff', weight: 1, fillOpacity: 0.85 })
        .bindPopup(popup)
        .addTo(group)
    })

    leafletMap.addLayer(group)
    markerLayer = group

    if (mappable.length) {
      try { leafletMap.fitBounds(group.getBounds(), { padding: [20, 20] }) } catch (e) {}
    }
  }

  function renderMapEmpty(L) {
    // show a dimmed "no map data" label on the map
    const info = L.control({ position: 'bottomleft' })
    info.onAdd = () => {
      const d = L.DomUtil.create('div')
      d.style.cssText = `background:${colors.background};color:${colors.text};padding:4px 8px;border-radius:4px;font-size:11px;opacity:0.7`
      d.textContent = 'No coordinates in this result'
      return d
    }
    info.addTo(leafletMap)
    markerLayer = { remove: () => leafletMap.removeControl(info) }  // reuse cleanup slot
    // override remove to call removeControl
    markerLayer = { _isControl: true, _ctrl: info, L }
  }

  // ── Chart rendering ───────────────────────────────────────────────────────────
  function renderChart(rows, labelKey, numKey) {
    const top = rows.slice(0, 40)
    const labels = top.map(r => String(r[labelKey] || '?').slice(0, 30))
    const values = top.map(r => Number(r[numKey]) || 0)

    const canvas = document.createElement('canvas')
    canvas.style.cssText = 'width:100%;height:100%'
    rightContent.innerHTML = ''
    rightContent.appendChild(canvas)

    chartInst = new Chart(canvas, {
      type: 'bar',
      data: {
        labels,
        datasets: [{
          label: numKey,
          data: values,
          backgroundColor: colors.accent + 'cc',
          borderColor: colors.accent,
          borderWidth: 1
        }]
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { ticks: { color: colors.text }, grid: { color: colors.grid } },
          y: { ticks: { color: colors.text, font: { size: 10 } }, grid: { color: colors.grid } }
        }
      }
    })
  }

  // ── Table rendering ───────────────────────────────────────────────────────────
  function renderTable(rows, coordKey) {
    if (!rows.length) {
      rightContent.innerHTML = `<div style="padding:16px;color:${colors.text};opacity:.6;font-size:13px">No results</div>`
      return
    }

    // columns: skip raw item URIs and coord if mapped
    const allKeys = Object.keys(rows[0])
    const skip = new Set(['img'])
    if (coordKey) skip.add(coordKey)
    const cols = allKeys.filter(k => !skip.has(k))

    // sort
    let displayed = [...rows]
    if (sortCol) {
      displayed.sort((a, b) => {
        const av = a[sortCol] || ''; const bv = b[sortCol] || ''
        const an = Number(av); const bn = Number(bv)
        const cmp = (!isNaN(an) && !isNaN(bn)) ? an - bn : String(av).localeCompare(String(bv))
        return sortAsc ? cmp : -cmp
      })
    }

    const table = document.createElement('table')
    table.style.cssText = `width:100%;border-collapse:collapse;font-size:11px`

    const thead = document.createElement('thead')
    const hrow  = document.createElement('tr')
    cols.forEach(k => {
      const th = document.createElement('th')
      th.textContent = (sortCol === k ? (sortAsc ? '▲ ' : '▼ ') : '') + k
      th.style.cssText = `padding:5px 8px;text-align:left;background:${dark ? '#1e1e2e' : '#f0f0f0'};color:${colors.text};cursor:pointer;position:sticky;top:0;border-bottom:1px solid ${colors.grid};white-space:nowrap`
      th.addEventListener('click', () => {
        if (sortCol === k) sortAsc = !sortAsc; else { sortCol = k; sortAsc = true }
        renderTable(rows, coordKey)
      })
      hrow.appendChild(th)
    })
    thead.appendChild(hrow)
    table.appendChild(thead)

    const tbody = document.createElement('tbody')
    displayed.slice(0, 500).forEach((row, i) => {
      const tr = document.createElement('tr')
      tr.style.background = i % 2 === 0 ? 'transparent' : (dark ? '#ffffff08' : '#00000005')
      cols.forEach(k => {
        const td = document.createElement('td')
        td.style.cssText = `padding:4px 8px;border-bottom:1px solid ${colors.grid};max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap`
        const val = row[k]
        if (val && val.startsWith?.('http')) {
          const a = document.createElement('a')
          a.href = val; a.target = '_blank'
          a.textContent = val.includes('wikidata.org') ? val.split('/').pop() : '↗'
          a.style.color = colors.accent
          td.appendChild(a)
        } else {
          td.textContent = val != null ? String(val).slice(0, 120) : ''
        }
        tr.appendChild(td)
      })
      tbody.appendChild(tr)
    })
    table.appendChild(tbody)

    rightContent.innerHTML = ''
    rightContent.appendChild(table)
  }

  // ── Cleanup old marker layer helper ──────────────────────────────────────────
  const origLoad = loadAndRender
  // patch cleanup before each run already done above via if(markerLayer)

  // ── Boot ──────────────────────────────────────────────────────────────────────
  selectPreset(activeId)

  ctx.onCleanup(() => {
    if (chartInst) chartInst.destroy()
  })
}
