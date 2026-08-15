export async function render(ctx) {
  const { colors, dark } = ctx.theme

  // ── SPARQL queries ────────────────────────────────────────────────────────
  const PRESETS = [
    {
      id: 'volcanoes',
      label: '🌋 Active Volcanoes',
      color: '#e74c3c',
      columns: ['Name', 'Country', 'Elevation (m)'],
      sparql: `SELECT ?item ?itemLabel ?coord ?countryLabel ?elev ?img WHERE {
  ?item wdt:P31/wdt:P279* wd:Q8072 .
  ?item wdt:P625 ?coord .
  ?item wdt:P5 ?status .
  FILTER(?status = wd:Q1455012)
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P2044 ?elev . }
  OPTIONAL { ?item wdt:P18 ?img . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 400`,
      row: r => [r.itemLabel?.value ?? '—', r.countryLabel?.value ?? '—', r.elev?.value ? Math.round(Number(r.elev.value)).toLocaleString() : '—'],
    },
    {
      id: 'reactors',
      label: '⚛️ Nuclear Reactors',
      color: '#27ae60',
      columns: ['Name', 'Country', 'Status'],
      sparql: `SELECT ?item ?itemLabel ?coord ?countryLabel ?statusLabel ?img WHERE {
  ?item wdt:P31/wdt:P279* wd:Q134447 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P5 ?status . }
  OPTIONAL { ?item wdt:P18 ?img . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 600`,
      row: r => [r.itemLabel?.value ?? '—', r.countryLabel?.value ?? '—', r.statusLabel?.value ?? '—'],
    },
    {
      id: 'buildings',
      label: '🏙️ Tallest Buildings',
      color: '#8e44ad',
      columns: ['Name', 'City', 'Height (m)'],
      sparql: `SELECT ?item ?itemLabel ?coord ?cityLabel ?height ?img WHERE {
  ?item wdt:P31/wdt:P279* wd:Q41176 .
  ?item wdt:P625 ?coord .
  ?item wdt:P2048 ?height .
  FILTER(?height >= 200)
  OPTIONAL { ?item wdt:P131 ?city . }
  OPTIONAL { ?item wdt:P18 ?img . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
ORDER BY DESC(?height)
LIMIT 300`,
      row: r => [r.itemLabel?.value ?? '—', r.cityLabel?.value ?? '—', r.height?.value ? Math.round(Number(r.height.value)).toLocaleString() : '—'],
    },
    {
      id: 'unesco',
      label: '🏛️ UNESCO Sites',
      color: '#2980b9',
      columns: ['Name', 'Country', 'Category'],
      sparql: `SELECT ?item ?itemLabel ?coord ?countryLabel ?catLabel ?img WHERE {
  ?item wdt:P31/wdt:P279* wd:Q9259 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P18 ?img . }
  OPTIONAL { ?item wdt:P2435 ?cat . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 1200`,
      row: r => [r.itemLabel?.value ?? '—', r.countryLabel?.value ?? '—', r.catLabel?.value ?? '—'],
    },
    {
      id: 'airports',
      label: '✈️ Major Airports',
      color: '#e67e22',
      columns: ['Name', 'City', 'IATA'],
      sparql: `SELECT ?item ?itemLabel ?coord ?cityLabel ?iata ?img WHERE {
  ?item wdt:P31/wdt:P279* wd:Q1248784 .
  ?item wdt:P625 ?coord .
  ?item wdt:P238 ?iata .
  OPTIONAL { ?item wdt:P131 ?city . }
  OPTIONAL { ?item wdt:P18 ?img . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 800`,
      row: r => [r.itemLabel?.value ?? '—', r.cityLabel?.value ?? '—', r.iata?.value ?? '—'],
    },
  ]

  // ── parse WKT coordinate (lng first!) ─────────────────────────────────────
  function latLng(wkt) {
    const m = /Point\(([-\d.]+) ([-\d.]+)\)/.exec(wkt || '')
    return m ? [Number(m[2]), Number(m[1])] : null
  }

  // ── state ─────────────────────────────────────────────────────────────────
  let activeId = ctx.state.activeId || 'volcanoes'
  let editorOpen = ctx.state.editorOpen ?? false
  let customSparql = ctx.state.customSparql || null  // null = use preset
  let currentRows = []
  let markers = null
  let map = null

  // ── root layout ───────────────────────────────────────────────────────────
  ctx.mount.style.cssText = 'display:flex;flex-direction:column;height:100%;font-family:system-ui,sans-serif;background:' + colors.background + ';color:' + colors.text + ';overflow:hidden'

  // toolbar
  const toolbar = document.createElement('div')
  toolbar.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;padding:8px 10px;border-bottom:1px solid ' + colors.grid + ';align-items:center;flex-shrink:0'
  ctx.mount.appendChild(toolbar)

  // preset buttons
  const btnEls = {}
  PRESETS.forEach(p => {
    const b = document.createElement('button')
    b.textContent = p.label
    b.style.cssText = 'padding:5px 10px;border-radius:6px;border:1px solid ' + colors.grid + ';cursor:pointer;font-size:12px;transition:all .15s;white-space:nowrap'
    b.addEventListener('click', () => selectPreset(p.id))
    toolbar.appendChild(b)
    btnEls[p.id] = b
  })

  // spacer
  const spacer = document.createElement('div')
  spacer.style.flex = '1'
  toolbar.appendChild(spacer)

  // editor toggle
  const editorToggle = document.createElement('button')
  editorToggle.textContent = '{ } Edit SPARQL'
  editorToggle.style.cssText = 'padding:5px 12px;border-radius:6px;border:1px solid ' + colors.accent + ';cursor:pointer;font-size:12px;color:' + colors.accent + ';background:transparent;font-weight:600'
  editorToggle.addEventListener('click', toggleEditor)
  toolbar.appendChild(editorToggle)

  // ── editor panel ──────────────────────────────────────────────────────────
  const editorPanel = document.createElement('div')
  editorPanel.style.cssText = 'flex-shrink:0;border-bottom:1px solid ' + colors.grid + ';background:' + (dark ? '#1a1a2e' : '#f8f8ff') + ';display:none;flex-direction:column'
  ctx.mount.appendChild(editorPanel)

  const editorHeader = document.createElement('div')
  editorHeader.style.cssText = 'display:flex;align-items:center;gap:8px;padding:6px 10px;border-bottom:1px solid ' + colors.grid
  editorPanel.appendChild(editorHeader)

  const editorLabel = document.createElement('span')
  editorLabel.style.cssText = 'font-size:11px;opacity:.7;flex:1'
  editorLabel.textContent = 'SPARQL — edit and Run, or Reset to preset'
  editorHeader.appendChild(editorLabel)

  const runBtn = document.createElement('button')
  runBtn.textContent = '▶ Run'
  runBtn.style.cssText = 'padding:4px 14px;border-radius:5px;border:none;background:' + colors.accent + ';color:#fff;font-size:12px;font-weight:700;cursor:pointer'
  editorHeader.appendChild(runBtn)

  const resetBtn = document.createElement('button')
  resetBtn.textContent = '↺ Reset'
  resetBtn.style.cssText = 'padding:4px 10px;border-radius:5px;border:1px solid ' + colors.grid + ';background:transparent;color:' + colors.text + ';font-size:12px;cursor:pointer'
  editorHeader.appendChild(resetBtn)

  const textarea = document.createElement('textarea')
  textarea.spellcheck = false
  textarea.style.cssText = [
    'width:100%;box-sizing:border-box;padding:10px 12px',
    'font-family:\'Fira Code\',\'Cascadia Code\',Consolas,monospace;font-size:12px;line-height:1.5',
    'background:' + (dark ? '#12122a' : '#fff'),
    'color:' + colors.text,
    'border:none;outline:none;resize:vertical;min-height:130px;max-height:300px',
    'tab-size:2',
  ].join(';')
  editorPanel.appendChild(textarea)

  // tab key indents instead of moving focus
  textarea.addEventListener('keydown', e => {
    if (e.key === 'Tab') {
      e.preventDefault()
      const s = textarea.selectionStart, end = textarea.selectionEnd
      textarea.value = textarea.value.slice(0, s) + '  ' + textarea.value.slice(end)
      textarea.selectionStart = textarea.selectionEnd = s + 2
    }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); runCustom() }
  })

  runBtn.addEventListener('click', runCustom)
  resetBtn.addEventListener('click', resetToPreset)

  // ── main content area (map + table) ───────────────────────────────────────
  const content = document.createElement('div')
  content.style.cssText = 'display:flex;flex:1;overflow:hidden;min-height:0'
  ctx.mount.appendChild(content)

  const mapDiv = document.createElement('div')
  mapDiv.style.cssText = 'flex:1;min-width:0;height:100%'
  content.appendChild(mapDiv)

  const sidebar = document.createElement('div')
  sidebar.style.cssText = 'width:300px;flex-shrink:0;display:flex;flex-direction:column;border-left:1px solid ' + colors.grid + ';overflow:hidden'
  content.appendChild(sidebar)

  const sidebarHead = document.createElement('div')
  sidebarHead.style.cssText = 'padding:8px 12px;font-size:12px;font-weight:600;border-bottom:1px solid ' + colors.grid + ';flex-shrink:0;display:flex;justify-content:space-between'
  sidebar.appendChild(sidebarHead)

  const sidebarCount = document.createElement('span')
  sidebarHead.appendChild(sidebarCount)

  const tableWrap = document.createElement('div')
  tableWrap.style.cssText = 'flex:1;overflow-y:auto'
  sidebar.appendChild(tableWrap)

  // status bar
  const status = document.createElement('div')
  status.style.cssText = 'padding:6px 10px;font-size:11px;opacity:.65;border-top:1px solid ' + colors.grid + ';flex-shrink:0'
  sidebar.appendChild(status)

  // ── Leaflet setup ─────────────────────────────────────────────────────────
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css'
  document.head.appendChild(link)
  const L = (await import('https://esm.sh/leaflet@1.9.4')).default

  L.Icon.Default.mergeOptions({
    iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
    iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
    shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
  })

  map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView([20, 0], 2)
  const tileLayer = L.tileLayer(ctx.map.tileUrl('dataviz'), {
    attribution: ctx.map.attribution,
    maxZoom: ctx.map.maxZoom,
  }).addTo(map)

  ctx.onThemeChange(() => tileLayer.setUrl(ctx.map.tileUrl('dataviz')))

  const ro = new ResizeObserver(() => map.invalidateSize())
  ro.observe(ctx.mount)
  ctx.onCleanup(() => ro.disconnect())

  // ── helpers ───────────────────────────────────────────────────────────────
  function getPreset() { return PRESETS.find(p => p.id === activeId) }

  function styleBtn(id) {
    PRESETS.forEach(p => {
      const b = btnEls[p.id]
      const active = p.id === id
      b.style.background = active ? p.color : (dark ? '#2a2a3a' : '#f0f0f0')
      b.style.color = active ? '#fff' : colors.text
      b.style.borderColor = active ? p.color : colors.grid
      b.style.fontWeight = active ? '700' : '400'
    })
  }

  function toggleEditor() {
    editorOpen = !editorOpen
    editorPanel.style.display = editorOpen ? 'flex' : 'none'
    editorToggle.style.background = editorOpen ? colors.accent : 'transparent'
    editorToggle.style.color = editorOpen ? '#fff' : colors.accent
    ctx.setState({ editorOpen })
    if (editorOpen && !textarea.value) {
      textarea.value = getPreset().sparql
    }
  }

  function resetToPreset() {
    customSparql = null
    textarea.value = getPreset().sparql
    ctx.setState({ customSparql: null })
    loadData(getPreset().sparql)
  }

  function runCustom() {
    const q = textarea.value.trim()
    if (!q) return
    customSparql = q
    ctx.setState({ customSparql: q })
    loadData(q)
  }

  function selectPreset(id) {
    activeId = id
    customSparql = null
    ctx.setState({ activeId: id, customSparql: null })
    styleBtn(id)
    if (editorOpen) textarea.value = getPreset().sparql
    loadData(getPreset().sparql)
  }

  // ── render table ──────────────────────────────────────────────────────────
  function renderTable(rows, preset) {
    const cols = preset?.columns || Object.keys(rows[0] || {}).filter(k => k !== 'coord' && k !== 'img' && k !== 'item').map(k => k.replace('Label', ''))
    sidebarCount.textContent = rows.length.toLocaleString() + ' results'

    const table = document.createElement('table')
    table.style.cssText = 'width:100%;border-collapse:collapse;font-size:11px'

    const thead = document.createElement('thead')
    const hrow = document.createElement('tr')
    cols.forEach(c => {
      const th = document.createElement('th')
      th.textContent = c
      th.style.cssText = 'padding:5px 8px;text-align:left;position:sticky;top:0;background:' + colors.background + ';border-bottom:2px solid ' + colors.grid + ';white-space:nowrap;font-size:11px'
      hrow.appendChild(th)
    })
    thead.appendChild(hrow)
    table.appendChild(thead)

    const tbody = document.createElement('tbody')
    const displayRows = rows.slice(0, 500)
    displayRows.forEach((cells, i) => {
      const tr = document.createElement('tr')
      tr.style.background = i % 2 === 0 ? 'transparent' : (dark ? 'rgba(255,255,255,.03)' : 'rgba(0,0,0,.025)')
      tr.style.cursor = 'pointer'
      tr.addEventListener('mouseenter', () => tr.style.background = dark ? 'rgba(255,255,255,.08)' : 'rgba(0,0,0,.06)')
      tr.addEventListener('mouseleave', () => tr.style.background = i % 2 === 0 ? 'transparent' : (dark ? 'rgba(255,255,255,.03)' : 'rgba(0,0,0,.025)'))
      cells.forEach(val => {
        const td = document.createElement('td')
        td.textContent = val
        td.style.cssText = 'padding:4px 8px;border-bottom:1px solid ' + colors.grid + ';max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap'
        td.title = val
        tr.appendChild(td)
      })
      tbody.appendChild(tr)
    })
    table.appendChild(tbody)

    tableWrap.innerHTML = ''
    tableWrap.appendChild(table)

    if (rows.length > 500) {
      const note = document.createElement('div')
      note.style.cssText = 'padding:6px 10px;font-size:10px;opacity:.5;text-align:center'
      note.textContent = 'Showing first 500 of ' + rows.length.toLocaleString()
      tableWrap.appendChild(note)
    }
  }

  // ── render map ────────────────────────────────────────────────────────────
  function renderMap(bindings, preset) {
    if (markers) { map.removeLayer(markers); markers = null }

    const mc = window._mcLoaded
    const group = mc ? L.markerClusterGroup() : L.layerGroup()
    const color = preset?.color || colors.accent

    const icon = L.divIcon({
      className: '',
      html: `<div style="width:10px;height:10px;border-radius:50%;background:${color};border:2px solid #fff;box-shadow:0 1px 3px rgba(0,0,0,.4)"></div>`,
      iconSize: [10, 10],
      iconAnchor: [5, 5],
    })

    bindings.forEach(r => {
      const ll = latLng(r.coord?.value)
      if (!ll) return
      const name = r.itemLabel?.value || 'Unknown'
      const wdUrl = r.item?.value || ''
      const imgFile = r.img?.value ? r.img.value.split('/').pop() : null
      const imgHtml = imgFile
        ? `<img src="${ctx.image(`https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(imgFile)}?width=220`)}" style="width:100%;border-radius:4px;margin-bottom:6px;display:block" />`
        : ''

      // build extra fields for popup
      const extras = Object.entries(r)
        .filter(([k]) => k !== 'item' && k !== 'coord' && k !== 'img' && !k.endsWith('Label') && !['item'].includes(k))
        .map(([k, v]) => `<div style="font-size:11px;opacity:.75">${k}: <b>${v.value}</b></div>`)
        .join('')

      const popup = `<div style="min-width:180px;max-width:220px">
        ${imgHtml}
        <div style="font-weight:700;font-size:13px;margin-bottom:4px">${name}</div>
        ${extras}
        <a href="${wdUrl}" target="_blank" style="font-size:10px;opacity:.6;display:block;margin-top:6px">View on Wikidata ↗</a>
      </div>`

      L.marker(ll, { icon }).bindPopup(popup).addTo(group)
    })

    group.addTo(map)
    markers = group

    // fit bounds
    try {
      const pts = bindings.map(r => latLng(r.coord?.value)).filter(Boolean)
      if (pts.length > 1) map.fitBounds(pts, { padding: [30, 30], maxZoom: 6 })
    } catch (e) {}
  }

  // ── load data ─────────────────────────────────────────────────────────────
  async function loadData(sparql) {
    status.textContent = 'Querying Wikidata…'
    sidebarCount.textContent = ''
    tableWrap.innerHTML = '<div style="padding:20px;opacity:.5;font-size:12px">Loading…</div>'
    if (markers) { map.removeLayer(markers); markers = null }

    const preset = getPreset()

    try {
      const res = await ctx.data.http({
        url: 'https://query.wikidata.org/sparql',
        method: 'POST',
        body: sparql,
        headers: {
          'content-type': 'application/sparql-query',
          accept: 'application/sparql-results+json',
          'User-Agent': 'WikidataExplorerWidget/1.0',
        },
        timeoutMs: 30000,
        cacheSeconds: 300,
      })

      if (res.status !== 200) {
        tableWrap.innerHTML = `<div style="padding:16px;color:#e74c3c;font-size:12px">Error ${res.status}: ${res.text?.slice(0, 200) || 'Query failed'}</div>`
        status.textContent = 'Query failed'
        return
      }

      const bindings = res.data?.results?.bindings || []
      currentRows = bindings

      if (bindings.length === 0) {
        tableWrap.innerHTML = '<div style="padding:16px;opacity:.5;font-size:12px">No results returned.</div>'
        sidebarCount.textContent = '0 results'
        status.textContent = 'No results'
        return
      }

      // figure out row data — if preset matches, use its row formatter; otherwise auto-detect
      let tableRows
      if (preset && !customSparql) {
        tableRows = bindings.map(preset.row)
      } else {
        // auto: take all label fields or fallback to raw values
        const keys = Object.keys(bindings[0]).filter(k => k !== 'item' && k !== 'coord' && k !== 'img')
        tableRows = bindings.map(r => keys.map(k => r[k]?.value ?? '—'))
        // override columns
        preset.columns = keys.map(k => k.replace('Label', ''))
      }

      renderMap(bindings, preset)
      renderTable(tableRows, preset)
      status.textContent = `${bindings.length.toLocaleString()} items · Wikidata`
    } catch (err) {
      tableWrap.innerHTML = `<div style="padding:16px;color:#e74c3c;font-size:12px">Error: ${err.message}</div>`
      status.textContent = 'Query error'
    }
  }

  // ── try to load markercluster ──────────────────────────────────────────────
  try {
    await import('https://esm.sh/leaflet.markercluster@1')
    const cssA = document.createElement('link'); cssA.rel = 'stylesheet'
    cssA.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.css'
    const cssB = document.createElement('link'); cssB.rel = 'stylesheet'
    cssB.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.Default.css'
    document.head.appendChild(cssA); document.head.appendChild(cssB)
    window._mcLoaded = true
  } catch (e) { window._mcLoaded = false }

  // ── initial render ─────────────────────────────────────────────────────────
  styleBtn(activeId)

  // restore editor state
  if (editorOpen) {
    editorPanel.style.display = 'flex'
    editorToggle.style.background = colors.accent
    editorToggle.style.color = '#fff'
    textarea.value = customSparql || getPreset().sparql
  }

  // load (use custom if saved)
  loadData(customSparql || getPreset().sparql)

  ctx.onCleanup(() => { if (map) map.remove() })
}
