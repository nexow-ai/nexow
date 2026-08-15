
export async function render(ctx) {
  const { colors, dark } = ctx.theme

  /* ── SPARQL presets ─────────────────────────────────────────── */
  const PRESETS = [
    {
      id: 'volcanoes',
      label: '🌋 Active Volcanoes',
      color: '#e74c3c',
      columns: ['Name', 'Country', 'Elevation (m)'],
      sparql: `SELECT DISTINCT ?item ?itemLabel ?coord ?countryLabel ?elev ?img WHERE {
  ?item wdt:P31/wdt:P279* wd:Q8072 .
  ?item wdt:P625 ?coord .
  ?item wdt:P31/wdt:P279* wd:Q11483816 .
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P2044 ?elev . }
  OPTIONAL { ?item wdt:P18 ?img . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 500`,
      rowFn: r => [
        r.itemLabel?.value ?? '—',
        r.countryLabel?.value ?? '—',
        r.elev ? Math.round(Number(r.elev.value)).toLocaleString() : '—',
      ],
    },
    {
      id: 'reactors',
      label: '⚛️ Nuclear Reactors',
      color: '#27ae60',
      columns: ['Name', 'Country', 'Status'],
      sparql: `SELECT DISTINCT ?item ?itemLabel ?coord ?countryLabel ?statusLabel ?img WHERE {
  ?item wdt:P31/wdt:P279* wd:Q134447 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P5817 ?status . }
  OPTIONAL { ?item wdt:P18 ?img . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 1000`,
      rowFn: r => [
        r.itemLabel?.value ?? '—',
        r.countryLabel?.value ?? '—',
        r.statusLabel?.value ?? '—',
      ],
    },
    {
      id: 'buildings',
      label: '🏙 Tallest Buildings',
      color: '#2980b9',
      columns: ['Name', 'City', 'Height (m)'],
      sparql: `SELECT DISTINCT ?item ?itemLabel ?coord ?cityLabel ?height ?img WHERE {
  ?item wdt:P31/wdt:P279* wd:Q11303 .
  ?item wdt:P625 ?coord .
  ?item wdt:P2048 ?height .
  FILTER(?height > 200)
  OPTIONAL { ?item wdt:P131 ?city . }
  OPTIONAL { ?item wdt:P18 ?img . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
ORDER BY DESC(?height)
LIMIT 500`,
      rowFn: r => [
        r.itemLabel?.value ?? '—',
        r.cityLabel?.value ?? '—',
        r.height ? Math.round(Number(r.height.value)).toLocaleString() : '—',
      ],
    },
    {
      id: 'unesco',
      label: '🏛 UNESCO Sites',
      color: '#8e44ad',
      columns: ['Name', 'Country', 'Year'],
      sparql: `SELECT DISTINCT ?item ?itemLabel ?coord ?countryLabel ?year ?img WHERE {
  ?item wdt:P31/wdt:P279* wd:Q9259 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P571 ?inception . BIND(YEAR(?inception) AS ?year) }
  OPTIONAL { ?item wdt:P18 ?img . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 1500`,
      rowFn: r => [
        r.itemLabel?.value ?? '—',
        r.countryLabel?.value ?? '—',
        r.year?.value ?? '—',
      ],
    },
  ]

  /* ── helpers ────────────────────────────────────────────────── */
  function latLng(wkt) {
    const m = /Point\(([-\d.]+) ([-\d.]+)\)/.exec(wkt || '')
    return m ? [Number(m[2]), Number(m[1])] : null
  }

  function imgSrc(row) {
    if (!row.img?.value) return null
    const file = row.img.value.split('/').pop()
    return ctx.image(`https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(file)}?width=300`)
  }

  /* ── state ──────────────────────────────────────────────────── */
  let activeId   = ctx.state.activeId   || 'volcanoes'
  let editorOpen = ctx.state.editorOpen || false
  let customSQL  = ctx.state.customSQL  || null   // null = use preset
  let sortCol    = 0
  let sortAsc    = true
  let results    = []
  let markers    = null
  let map        = null
  let loading    = false

  /* ── DOM scaffold ───────────────────────────────────────────── */
  ctx.mount.innerHTML = ''
  ctx.mount.style.cssText = 'display:flex;flex-direction:column;height:100%;overflow:hidden;background:' + colors.background + ';color:' + colors.text + ';font-family:system-ui,sans-serif;'

  // top bar
  const topBar = document.createElement('div')
  topBar.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;padding:8px 10px;border-bottom:1px solid ' + colors.grid + ';align-items:center;flex-shrink:0;'
  ctx.mount.appendChild(topBar)

  // preset buttons
  const presetBtns = {}
  PRESETS.forEach(p => {
    const btn = document.createElement('button')
    btn.textContent = p.label
    btn.style.cssText = `border:none;border-radius:6px;padding:5px 11px;font-size:12px;cursor:pointer;transition:all .15s;`
    btn.addEventListener('click', () => { setPreset(p.id); run() })
    topBar.appendChild(btn)
    presetBtns[p.id] = btn
  })

  // spacer
  const spacer = document.createElement('div'); spacer.style.flex='1'; topBar.appendChild(spacer)

  // edit SPARQL button
  const editBtn = document.createElement('button')
  editBtn.style.cssText = `border:1px solid ${colors.grid};border-radius:6px;padding:5px 11px;font-size:12px;cursor:pointer;background:transparent;color:${colors.text};display:flex;align-items:center;gap:5px;`
  editBtn.innerHTML = `<span style="font-size:14px">✏️</span> Edit SPARQL`
  editBtn.addEventListener('click', toggleEditor)
  topBar.appendChild(editBtn)

  // editor panel (hidden initially)
  const editorPanel = document.createElement('div')
  editorPanel.style.cssText = `flex-shrink:0;border-bottom:1px solid ${colors.grid};background:${dark ? '#0d1117' : '#f6f8fa'};display:none;`
  ctx.mount.appendChild(editorPanel)

  const editorInner = document.createElement('div')
  editorInner.style.cssText = 'display:flex;flex-direction:column;padding:8px 10px;gap:6px;'
  editorPanel.appendChild(editorInner)

  const editorLabel = document.createElement('div')
  editorLabel.style.cssText = `font-size:11px;color:${colors.text};opacity:.6;font-family:monospace;`
  editorLabel.textContent = 'SPARQL — edit and press Run to re-execute'
  editorInner.appendChild(editorLabel)

  const textarea = document.createElement('textarea')
  textarea.style.cssText = `width:100%;box-sizing:border-box;min-height:140px;max-height:260px;font-family:'Fira Mono','Cascadia Code',monospace;font-size:12px;line-height:1.5;padding:8px;border:1px solid ${colors.grid};border-radius:6px;background:${dark ? '#161b22' : '#fff'};color:${colors.text};resize:vertical;outline:none;tab-size:2;`
  editorInner.appendChild(textarea)

  // prevent form submission on Enter; allow tab for indentation
  textarea.addEventListener('keydown', e => {
    if (e.key === 'Tab') {
      e.preventDefault()
      const s = textarea.selectionStart, end = textarea.selectionEnd
      textarea.value = textarea.value.substring(0, s) + '  ' + textarea.value.substring(end)
      textarea.selectionStart = textarea.selectionEnd = s + 2
    }
  })

  const editorActions = document.createElement('div')
  editorActions.style.cssText = 'display:flex;gap:8px;align-items:center;'
  editorInner.appendChild(editorActions)

  const runBtn = document.createElement('button')
  runBtn.style.cssText = `border:none;border-radius:6px;padding:5px 14px;font-size:12px;cursor:pointer;font-weight:600;background:${colors.accent};color:#fff;`
  runBtn.textContent = '▶ Run'
  runBtn.addEventListener('click', () => { customSQL = textarea.value; ctx.setState({ customSQL }); run() })
  editorActions.appendChild(runBtn)

  const resetBtn = document.createElement('button')
  resetBtn.style.cssText = `border:1px solid ${colors.grid};border-radius:6px;padding:5px 11px;font-size:12px;cursor:pointer;background:transparent;color:${colors.text};`
  resetBtn.textContent = 'Reset to preset'
  resetBtn.addEventListener('click', () => { customSQL = null; ctx.setState({ customSQL: null }); syncTextarea(); run() })
  editorActions.appendChild(resetBtn)

  const editorStatus = document.createElement('span')
  editorStatus.style.cssText = 'font-size:11px;opacity:.6;margin-left:4px;'
  editorActions.appendChild(editorStatus)

  // main area: map + table
  const mainArea = document.createElement('div')
  mainArea.style.cssText = 'display:flex;flex:1;min-height:0;overflow:hidden;'
  ctx.mount.appendChild(mainArea)

  const mapDiv = document.createElement('div')
  mapDiv.style.cssText = 'flex:1;min-width:0;'
  mainArea.appendChild(mapDiv)

  const tableWrap = document.createElement('div')
  tableWrap.style.cssText = `width:320px;flex-shrink:0;border-left:1px solid ${colors.grid};display:flex;flex-direction:column;overflow:hidden;`
  mainArea.appendChild(tableWrap)

  const tableHeader = document.createElement('div')
  tableHeader.style.cssText = `padding:8px 10px;font-size:12px;font-weight:600;border-bottom:1px solid ${colors.grid};flex-shrink:0;background:${colors.background};`
  tableWrap.appendChild(tableHeader)

  const tableScroll = document.createElement('div')
  tableScroll.style.cssText = 'flex:1;overflow-y:auto;'
  tableWrap.appendChild(tableScroll)

  /* ── Leaflet + cluster ──────────────────────────────────────── */
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css'
  document.head.appendChild(link)

  const mcLink1 = document.createElement('link')
  mcLink1.rel = 'stylesheet'
  mcLink1.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.css'
  document.head.appendChild(mcLink1)

  const mcLink2 = document.createElement('link')
  mcLink2.rel = 'stylesheet'
  mcLink2.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.Default.css'
  document.head.appendChild(mcLink2)

  const L   = (await import('https://esm.sh/leaflet@1.9.4')).default
  await import('https://esm.sh/leaflet.markercluster@1')

  L.Icon.Default.mergeOptions({
    iconUrl:       'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
    iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
    shadowUrl:     'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
  })

  map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView([20, 0], 2)
  const tiles = L.tileLayer(ctx.map.tileUrl(), { attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom }).addTo(map)
  ctx.onThemeChange(() => tiles.setUrl(ctx.map.tileUrl()))

  const ro = new ResizeObserver(() => map.invalidateSize())
  ro.observe(ctx.mount)
  ctx.onCleanup(() => ro.disconnect())

  /* ── preset / editor helpers ────────────────────────────────── */
  function getPreset() { return PRESETS.find(p => p.id === activeId) }

  function syncTextarea() {
    const q = customSQL !== null ? customSQL : (getPreset()?.sparql ?? '')
    textarea.value = q
    editorStatus.textContent = customSQL !== null ? '(custom query)' : '(preset)'
  }

  function setPreset(id) {
    activeId = id
    ctx.setState({ activeId })
    // keep custom SQL if user has edited; reset to new preset otherwise
    if (customSQL === null) syncTextarea()
    updatePresetButtons()
  }

  function updatePresetButtons() {
    const p = getPreset()
    PRESETS.forEach(pr => {
      const b = presetBtns[pr.id]
      if (pr.id === activeId) {
        b.style.background = p.color
        b.style.color = '#fff'
        b.style.fontWeight = '600'
      } else {
        b.style.background = dark ? '#2a2a2a' : '#f0f0f0'
        b.style.color = colors.text
        b.style.fontWeight = '400'
      }
    })
  }

  function toggleEditor() {
    editorOpen = !editorOpen
    ctx.setState({ editorOpen })
    editorPanel.style.display = editorOpen ? 'block' : 'none'
    editBtn.style.background   = editorOpen ? (dark ? '#2a2a2a' : '#e8e8e8') : 'transparent'
    editBtn.style.fontWeight   = editorOpen ? '600' : '400'
    if (editorOpen) syncTextarea()
  }

  /* ── data + render ──────────────────────────────────────────── */
  async function run() {
    const preset = getPreset()
    const query  = customSQL !== null ? customSQL : preset.sparql
    if (editorOpen) syncTextarea()

    loading = true
    tableHeader.textContent = 'Loading…'
    tableScroll.innerHTML   = `<div style="padding:20px;text-align:center;opacity:.5;font-size:13px;">Querying Wikidata…</div>`
    editorStatus.textContent = customSQL !== null ? '(custom query)' : '(preset)'
    runBtn.disabled = true
    runBtn.textContent = '⏳ Running…'

    // clear map
    if (markers) { map.removeLayer(markers); markers = null }

    try {
      const res = await ctx.data.http({
        url: 'https://query.wikidata.org/sparql',
        method: 'POST',
        body: query,
        headers: { 'content-type': 'application/sparql-query', accept: 'application/sparql-results+json' },
        timeoutMs: 30000,
        cacheSeconds: 600,
      })

      if (res.status !== 200) {
        const msg = res.text?.match(/Message: ([^\n<]+)/)?.[1] || res.text?.slice(0, 200) || `HTTP ${res.status}`
        throw new Error(msg)
      }

      const bindings = res.data?.results?.bindings ?? []

      // detect columns from custom query (no preset column names)
      let columns, rowFn
      if (customSQL !== null) {
        // derive columns from first binding's keys (except coord/img)
        const keys = bindings.length
          ? Object.keys(bindings[0]).filter(k => k !== 'coord' && k !== 'img' && k !== 'item')
          : []
        columns = keys.map(k => k.replace(/Label$/, ''))
        rowFn = r => keys.map(k => r[k]?.value ?? '—')
      } else {
        columns = preset.columns
        rowFn   = preset.rowFn
      }

      // deduplicate by item
      const seen = new Set()
      results = bindings.filter(r => {
        const id = r.item?.value ?? Math.random()
        if (seen.has(id)) return false
        seen.add(id); return true
      })

      // pick marker color
      const markerColor = customSQL !== null ? colors.accent : preset.color

      // build markers
      const group = L.markerClusterGroup({ maxClusterRadius: 50 })
      const icon  = makeIcon(markerColor)
      let   placed = 0

      results.forEach((r, i) => {
        const ll = latLng(r.coord?.value)
        if (!ll) return
        placed++
        const row  = rowFn(r)
        const name = row[0] ?? r.itemLabel?.value ?? '?'
        const src  = imgSrc(r)
        let popup  = `<div style="font-size:13px;max-width:240px;">`
        if (src) popup += `<img src="${src}" style="width:100%;border-radius:4px;margin-bottom:6px;">`
        popup += `<strong>${name}</strong>`
        row.slice(1).forEach((val, ci) => {
          if (val && val !== '—') {
            const label = columns[ci + 1] || ''
            popup += `<br><span style="opacity:.7">${label}:</span> ${val}`
          }
        })
        if (r.item?.value) popup += `<br><a href="${r.item.value}" target="_blank" style="font-size:11px;opacity:.6">Wikidata ↗</a>`
        popup += `</div>`
        const m = L.marker(ll, { icon }).bindPopup(popup)
        m._rowIndex = i
        group.addLayer(m)
      })

      map.addLayer(group)
      markers = group
      if (placed > 0) { try { map.fitBounds(group.getBounds(), { padding: [30, 30] }) } catch(_){} }

      // header
      const label = customSQL !== null ? 'Custom query' : preset.label
      tableHeader.innerHTML = `<span>${label}</span> <span style="opacity:.5;font-size:11px;margin-left:6px;">${placed} mapped</span>`

      // table
      renderTable(columns, results, rowFn)
      editorStatus.textContent = customSQL !== null ? '(custom query)' : '(preset)'

    } catch (err) {
      tableHeader.textContent = 'Error'
      tableScroll.innerHTML = `<div style="padding:16px;font-size:12px;color:#e74c3c;white-space:pre-wrap;">${err.message}</div>`
      editorStatus.textContent = '⚠ error'
    } finally {
      loading = false
      runBtn.disabled = false
      runBtn.textContent = '▶ Run'
    }
  }

  function makeIcon(color) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 36"><path d="M12 0C5.37 0 0 5.37 0 12c0 9 12 24 12 24s12-15 12-24C24 5.37 18.63 0 12 0z" fill="${color}" stroke="#fff" stroke-width="1.5"/><circle cx="12" cy="12" r="4" fill="#fff" opacity=".9"/></svg>`
    return L.icon({
      iconUrl: 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(svg),
      iconSize: [24, 36], iconAnchor: [12, 36], popupAnchor: [0, -36],
    })
  }

  function renderTable(columns, rows, rowFn) {
    const table = document.createElement('table')
    table.style.cssText = `width:100%;border-collapse:collapse;font-size:12px;`

    const thead = document.createElement('thead')
    const hrow  = document.createElement('tr')
    hrow.style.cssText = `position:sticky;top:0;background:${colors.background};`
    columns.forEach((col, ci) => {
      const th = document.createElement('th')
      th.textContent = col + (sortCol === ci ? (sortAsc ? ' ↑' : ' ↓') : '')
      th.style.cssText = `padding:6px 8px;text-align:left;border-bottom:1px solid ${colors.grid};cursor:pointer;white-space:nowrap;opacity:.7;font-weight:600;`
      th.addEventListener('click', () => {
        if (sortCol === ci) sortAsc = !sortAsc; else { sortCol = ci; sortAsc = true }
        renderTable(columns, rows, rowFn)
      })
      hrow.appendChild(th)
    })
    thead.appendChild(hrow)
    table.appendChild(thead)

    const tbody = document.createElement('tbody')
    const sorted = [...rows].sort((a, b) => {
      const va = rowFn(a)[sortCol] ?? ''
      const vb = rowFn(b)[sortCol] ?? ''
      const na = parseFloat(va.toString().replace(/,/g, ''))
      const nb = parseFloat(vb.toString().replace(/,/g, ''))
      if (!isNaN(na) && !isNaN(nb)) return sortAsc ? na - nb : nb - na
      return sortAsc ? va.toString().localeCompare(vb.toString()) : vb.toString().localeCompare(va.toString())
    })

    sorted.forEach((r, i) => {
      const row  = rowFn(r)
      const tr   = document.createElement('tr')
      const orig = r._origIndex ?? i
      tr.style.cssText = `cursor:pointer;transition:background .1s;`
      tr.addEventListener('mouseenter', () => { tr.style.background = dark ? '#222' : '#f5f5f5' })
      tr.addEventListener('mouseleave', () => { tr.style.background = '' })
      tr.addEventListener('click', () => {
        const ll = latLng(r.coord?.value)
        if (ll) { map.setView(ll, 8); }
      })
      row.forEach(val => {
        const td = document.createElement('td')
        td.textContent = val ?? '—'
        td.style.cssText = `padding:5px 8px;border-bottom:1px solid ${colors.grid};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:160px;`
        tr.appendChild(td)
      })
      tbody.appendChild(tr)
    })

    table.appendChild(tbody)
    tableScroll.innerHTML = ''
    tableScroll.appendChild(table)
  }

  /* ── init ───────────────────────────────────────────────────── */
  updatePresetButtons()
  syncTextarea()

  // restore editor state
  if (editorOpen) {
    editorPanel.style.display = 'block'
    editBtn.style.background  = dark ? '#2a2a2a' : '#e8e8e8'
    editBtn.style.fontWeight  = '600'
  }

  // restore custom SQL to textarea
  if (customSQL !== null) {
    textarea.value = customSQL
    editorStatus.textContent = '(custom query)'
  }

  run()

  ctx.onCleanup(() => {
    if (map) { map.remove(); map = null }
  })
}
