
// ─── Wikidata Explorer ───────────────────────────────────────────────────────
// Presets, SPARQL editor, map/chart/table auto-renderer with hover cards,
// Wikidata/Wikipedia links, error surfacing, and state persistence.

export async function render(ctx) {
  // ── constants ──────────────────────────────────────────────────────────────
  const WD_ENDPOINT = 'https://query.wikidata.org/sparql'
  const TIMEOUT = 30000
  const CACHE = 600

  const PRESETS = [
    {
      id: 'volcanoes',
      label: '🌋 Active Volcanoes',
      sparql: `SELECT ?item ?itemLabel ?coord ?country ?countryLabel ?elevation ?img WHERE {
  ?item wdt:P31/wdt:P279* wd:Q8072 .
  ?item wdt:P625 ?coord .
  ?item wdt:P17 ?country .
  OPTIONAL { ?item wdt:P2044 ?elevation . }
  OPTIONAL { ?item wdt:P18 ?img . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
ORDER BY ?itemLabel
LIMIT 2000`,
    },
    {
      id: 'reactors',
      label: '⚛️ Nuclear Reactors',
      sparql: `SELECT ?item ?itemLabel ?coord ?country ?countryLabel ?status ?statusLabel ?img WHERE {
  ?item wdt:P31/wdt:P279* wd:Q134447 .
  ?item wdt:P625 ?coord .
  ?item wdt:P17 ?country .
  OPTIONAL { ?item wdt:P5817 ?status . }
  OPTIONAL { ?item wdt:P18 ?img . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
ORDER BY ?itemLabel
LIMIT 2000`,
    },
    {
      id: 'buildings',
      label: '🏙 Tallest Buildings',
      sparql: `SELECT ?item ?itemLabel ?coord ?height ?city ?cityLabel ?country ?countryLabel ?img WHERE {
  ?item wdt:P31/wdt:P279* wd:Q41176 .
  ?item wdt:P2048 ?height .
  ?item wdt:P625 ?coord .
  FILTER(?height > 200)
  OPTIONAL { ?item wdt:P131 ?city . }
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P18 ?img . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
ORDER BY DESC(?height)
LIMIT 1000`,
    },
    {
      id: 'unesco',
      label: '🏛 UNESCO Sites',
      sparql: `SELECT ?item ?itemLabel ?coord ?country ?countryLabel ?inception ?img WHERE {
  ?item wdt:P31/wdt:P279* wd:Q9259 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P571 ?inception . }
  OPTIONAL { ?item wdt:P18 ?img . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
ORDER BY ?itemLabel
LIMIT 2000`,
    },
  ]

  // ── state ──────────────────────────────────────────────────────────────────
  let activePresetId = ctx.state.activePresetId || PRESETS[0].id
  // Per-preset saved SPARQL edits: { presetId -> sparql string }
  let savedSparql = ctx.state.savedSparql || {}
  let currentResults = null   // last successful results
  let currentMode = null
  let currentModeReason = ''
  let sortCol = null, sortAsc = true
  let editorOpen = false
  let running = false
  let map = null, markerGroup = null, tileLayer = null, labelsLayer = null
  let chart = null
  let hoverCard = null
  let hoverTimeout = null

  // ── helpers ────────────────────────────────────────────────────────────────
  function getPreset(id) { return PRESETS.find(p => p.id === id) }
  function activeSparql() {
    return savedSparql[activePresetId] || getPreset(activePresetId).sparql
  }
  function isDirty() {
    const preset = getPreset(activePresetId)
    return !!preset && (savedSparql[activePresetId] || '').trim() !== '' &&
      savedSparql[activePresetId] !== preset.sparql
  }

  function latLng(wkt) {
    const m = /Point\(([-\d.]+) ([-\d.]+)\)/.exec(wkt || '')
    return m ? [Number(m[2]), Number(m[1])] : null
  }
  function imgSrc(url) {
    if (!url) return null
    const file = url.split('/').pop()
    return ctx.image(`https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(file)}?width=400`)
  }
  function wdLink(itemVal) {
    const qid = itemVal ? itemVal.split('/').pop() : null
    return qid ? `https://www.wikidata.org/wiki/${qid}` : null
  }
  function wpLink(itemVal) {
    const qid = itemVal ? itemVal.split('/').pop() : null
    return qid ? `https://en.wikipedia.org/wiki/Special:EntityPage/${qid}` : null
  }
  function fmtVal(v) {
    if (!v) return '—'
    // strip URLs
    if (v.startsWith('http://www.wikidata.org/entity/')) return v.split('/').pop()
    if (v.startsWith('http')) return v
    // strip date time suffix
    if (/^\d{4}-\d{2}-\d{2}T/.test(v)) return v.slice(0, 10)
    return v
  }
  function isCoordCol(col, rows) {
    return rows.some(r => r[col]?.value && /^Point\(/.test(r[col].value))
  }
  function isNumCol(col, rows) {
    return rows.length > 0 && rows.filter(r => r[col]?.value).length > 0 &&
      rows.every(r => !r[col]?.value || !isNaN(Number(r[col].value)))
  }
  function isLabelCol(col) {
    return /label/i.test(col) || col === 'item'
  }
  function detectMode(cols, rows) {
    // Map?
    const coordCol = cols.find(c => isCoordCol(c, rows))
    if (coordCol) {
      const ct = rows.filter(r => r[coordCol]?.value).length
      return {
        mode: 'map', coordCol,
        reason: `📍 Map mode — ${ct} of ${rows.length} rows have coordinates (column "${coordCol}")`
      }
    }
    // Chart?
    const numCol = cols.find(c => isNumCol(c, rows) && !isLabelCol(c))
    const labelCol = cols.find(c => isLabelCol(c) && c !== numCol)
    if (numCol && labelCol) {
      return {
        mode: 'chart', numCol, labelCol,
        reason: `📊 Chart mode — rows have labels ("${labelCol}") and numbers ("${numCol}"), no coordinates found`
      }
    }
    return {
      mode: 'table',
      reason: `📋 Table mode — no coordinate column and no label+number pairing found; showing raw results`
    }
  }

  // ── CSS ────────────────────────────────────────────────────────────────────
  const c = ctx.theme.colors
  const style = document.createElement('style')
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body, #wd-root { font-family: system-ui, sans-serif; background: ${c.background}; color: ${c.text}; height: 100%; }
    #wd-root { display: flex; flex-direction: column; height: 100%; overflow: hidden; }

    /* toolbar */
    #wd-toolbar { display: flex; align-items: center; gap: 6px; padding: 8px 10px; border-bottom: 1px solid ${c.grid}; flex-shrink: 0; flex-wrap: wrap; }
    .preset-btn { padding: 5px 10px; border-radius: 6px; border: 1px solid ${c.grid}; background: ${c.background}; color: ${c.text}; cursor: pointer; font-size: 12px; white-space: nowrap; }
    .preset-btn.active { background: ${c.accent}; color: #fff; border-color: ${c.accent}; }
    .preset-btn.dirty::after { content: '●'; margin-left: 4px; color: #f59e0b; }
    #wd-spacer { flex: 1; }
    #wd-edit-btn { padding: 5px 10px; border-radius: 6px; border: 1px solid ${c.grid}; background: ${c.background}; color: ${c.text}; cursor: pointer; font-size: 12px; }
    #wd-edit-btn.open { background: ${c.grid}; }

    /* mode bar */
    #wd-modebar { padding: 5px 10px; font-size: 11px; color: ${c.accent}; background: ${c.accent}22; border-bottom: 1px solid ${c.accent}44; flex-shrink: 0; display: none; min-height: 24px; }
    #wd-modebar.visible { display: block; }

    /* error bar */
    #wd-errorbar { padding: 8px 12px; font-size: 12px; background: #ef444422; border-bottom: 2px solid #ef4444; flex-shrink: 0; display: none; line-height: 1.5; }
    #wd-errorbar.visible { display: block; }
    #wd-errorbar pre { white-space: pre-wrap; word-break: break-all; margin-top: 4px; font-size: 11px; opacity: .85; max-height: 80px; overflow-y: auto; color: #ef4444; }
    #wd-errorbar-dismiss { float: right; cursor: pointer; font-size: 16px; line-height: 1; color: #ef4444; background: none; border: none; }

    /* editor */
    #wd-editor { padding: 8px 10px; border-bottom: 1px solid ${c.grid}; flex-shrink: 0; display: none; }
    #wd-editor.open { display: block; }
    #wd-editor textarea { width: 100%; height: 180px; font-family: monospace; font-size: 12px; background: ${c.background}; color: ${c.text}; border: 1px solid ${c.grid}; border-radius: 6px; padding: 8px; resize: vertical; tab-size: 2; }
    #wd-editor-btns { display: flex; gap: 6px; margin-top: 6px; align-items: center; }
    .ed-btn { padding: 4px 12px; border-radius: 6px; border: 1px solid ${c.grid}; background: ${c.background}; color: ${c.text}; cursor: pointer; font-size: 12px; }
    .ed-btn.primary { background: ${c.accent}; color: #fff; border-color: ${c.accent}; }
    .ed-btn.danger { color: #ef4444; border-color: #ef4444; }
    #wd-running-indicator { font-size: 11px; color: ${c.accent}; display: none; }
    #wd-running-indicator.visible { display: inline; }

    /* body */
    #wd-body { display: flex; flex: 1; overflow: hidden; }
    #wd-map-pane { flex: 1; min-width: 0; position: relative; }
    #wd-map { width: 100%; height: 100%; }
    #wd-chart-pane { flex: 1; min-width: 0; overflow: auto; padding: 12px; display: none; }
    #wd-table-pane { width: 340px; flex-shrink: 0; overflow: auto; border-left: 1px solid ${c.grid}; display: flex; flex-direction: column; }
    #wd-table-pane.fullwidth { width: 100%; border-left: none; }
    #wd-table-header { padding: 6px 10px; font-size: 11px; color: ${c.text}88; border-bottom: 1px solid ${c.grid}; flex-shrink: 0; display: flex; justify-content: space-between; align-items: center; }
    #wd-table-scroll { flex: 1; overflow: auto; }
    #wd-table { width: 100%; border-collapse: collapse; font-size: 12px; }
    #wd-table th { position: sticky; top: 0; background: ${c.background}; padding: 5px 8px; text-align: left; border-bottom: 1px solid ${c.grid}; cursor: pointer; white-space: nowrap; color: ${c.text}88; font-size: 11px; }
    #wd-table th:hover { color: ${c.accent}; }
    #wd-table td { padding: 5px 8px; border-bottom: 1px solid ${c.grid}22; max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: middle; }
    #wd-table tr:hover { background: ${c.grid}22; cursor: pointer; }
    #wd-table tr.active-row { background: ${c.accent}22; }
    .link-icon { margin-right: 4px; text-decoration: none; font-size: 13px; opacity: .7; }
    .link-icon:hover { opacity: 1; }

    /* loading / empty */
    #wd-loading { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; background: ${c.background}cc; font-size: 13px; color: ${c.text}88; z-index: 1000; }

    /* hover card */
    #wd-hovercard { position: fixed; width: 260px; background: ${c.background}; border: 1px solid ${c.grid}; border-radius: 10px; box-shadow: 0 8px 32px #0006; z-index: 9999; pointer-events: none; display: none; overflow: hidden; }
    #wd-hovercard.visible { display: block; }
    #wd-hovercard img { width: 100%; max-height: 140px; object-fit: cover; display: block; }
    #wd-hovercard-body { padding: 10px 12px; }
    #wd-hovercard-title { font-weight: 600; font-size: 13px; margin-bottom: 6px; }
    #wd-hovercard-fields { font-size: 11px; color: ${c.text}bb; line-height: 1.7; }
    #wd-hovercard-links { margin-top: 8px; display: flex; gap: 8px; }
    #wd-hovercard-links a { font-size: 11px; color: ${c.accent}; text-decoration: none; }
    #wd-hovercard-links a:hover { text-decoration: underline; }
  `
  document.head.appendChild(style)

  // ── DOM ────────────────────────────────────────────────────────────────────
  ctx.mount.innerHTML = ''
  const root = document.createElement('div')
  root.id = 'wd-root'
  ctx.mount.appendChild(root)

  // toolbar
  const toolbar = document.createElement('div')
  toolbar.id = 'wd-toolbar'
  root.appendChild(toolbar)

  const presetBtns = {}
  PRESETS.forEach(p => {
    const btn = document.createElement('button')
    btn.className = 'preset-btn' + (p.id === activePresetId ? ' active' : '')
    btn.textContent = p.label
    if (savedSparql[p.id] && savedSparql[p.id] !== p.sparql) btn.classList.add('dirty')
    btn.onclick = () => selectPreset(p.id)
    presetBtns[p.id] = btn
    toolbar.appendChild(btn)
  })

  const spacer = document.createElement('div')
  spacer.id = 'wd-spacer'
  toolbar.appendChild(spacer)

  const editBtn = document.createElement('button')
  editBtn.id = 'wd-edit-btn'
  editBtn.textContent = '✏️ Edit SPARQL'
  editBtn.onclick = toggleEditor
  toolbar.appendChild(editBtn)

  // mode bar
  const modebar = document.createElement('div')
  modebar.id = 'wd-modebar'
  root.appendChild(modebar)

  // error bar
  const errorbar = document.createElement('div')
  errorbar.id = 'wd-errorbar'
  const errorDismiss = document.createElement('button')
  errorDismiss.id = 'wd-errorbar-dismiss'
  errorDismiss.innerHTML = '✕'
  errorDismiss.onclick = () => errorbar.classList.remove('visible')
  const errorMsg = document.createElement('span')
  const errorPre = document.createElement('pre')
  errorbar.appendChild(errorDismiss)
  errorbar.appendChild(errorMsg)
  errorbar.appendChild(errorPre)
  root.appendChild(errorbar)

  // editor
  const editor = document.createElement('div')
  editor.id = 'wd-editor'
  const textarea = document.createElement('textarea')
  textarea.spellcheck = false
  textarea.value = activeSparql()
  textarea.addEventListener('keydown', e => {
    if (e.key === 'Tab') { e.preventDefault(); const s = textarea.selectionStart; textarea.value = textarea.value.slice(0,s)+'  '+textarea.value.slice(textarea.selectionEnd); textarea.selectionStart = textarea.selectionEnd = s+2 }
  })
  textarea.addEventListener('input', () => {
    // live-save edits to savedSparql so they persist even without running
    savedSparql[activePresetId] = textarea.value
    persistState()
    updateDirtyBadge()
  })
  editor.appendChild(textarea)
  const edBtns = document.createElement('div')
  edBtns.id = 'wd-editor-btns'
  const runBtn = document.createElement('button')
  runBtn.className = 'ed-btn primary'
  runBtn.textContent = '▶ Run'
  runBtn.onclick = () => runQuery(textarea.value)
  const resetBtn = document.createElement('button')
  resetBtn.className = 'ed-btn danger'
  resetBtn.textContent = '↺ Reset to preset'
  resetBtn.onclick = () => {
    delete savedSparql[activePresetId]
    persistState()
    textarea.value = getPreset(activePresetId).sparql
    updateDirtyBadge()
  }
  const runIndicator = document.createElement('span')
  runIndicator.id = 'wd-running-indicator'
  runIndicator.textContent = '⏳ Running…'
  edBtns.appendChild(runBtn)
  edBtns.appendChild(resetBtn)
  edBtns.appendChild(runIndicator)
  editor.appendChild(edBtns)
  root.appendChild(editor)

  // body
  const body = document.createElement('div')
  body.id = 'wd-body'
  root.appendChild(body)

  const mapPane = document.createElement('div')
  mapPane.id = 'wd-map-pane'
  const mapDiv = document.createElement('div')
  mapDiv.id = 'wd-map'
  mapPane.appendChild(mapDiv)
  const loadingDiv = document.createElement('div')
  loadingDiv.id = 'wd-loading'
  loadingDiv.textContent = '⏳ Loading…'
  mapPane.appendChild(loadingDiv)
  body.appendChild(mapPane)

  const chartPane = document.createElement('div')
  chartPane.id = 'wd-chart-pane'
  body.appendChild(chartPane)

  const tablePane = document.createElement('div')
  tablePane.id = 'wd-table-pane'
  const tableHeader = document.createElement('div')
  tableHeader.id = 'wd-table-header'
  tableHeader.innerHTML = '<span id="wd-table-count"></span>'
  tablePane.appendChild(tableHeader)
  const tableScroll = document.createElement('div')
  tableScroll.id = 'wd-table-scroll'
  const table = document.createElement('table')
  table.id = 'wd-table'
  tableScroll.appendChild(table)
  tablePane.appendChild(tableScroll)
  body.appendChild(tablePane)

  // hover card
  hoverCard = document.createElement('div')
  hoverCard.id = 'wd-hovercard'
  document.body.appendChild(hoverCard)

  // ── Leaflet ────────────────────────────────────────────────────────────────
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

  const L = (await import('https://esm.sh/leaflet@1.9.4')).default
  await import('https://esm.sh/leaflet.markercluster@1')

  L.Icon.Default.mergeOptions({
    iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
    iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
    shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
  })

  map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView([20, 0], 2)
  tileLayer = L.tileLayer(ctx.map.tileUrl('dataviz'), { attribution: ctx.map.attributionFor('dataviz'), maxZoom: ctx.map.maxZoom }).addTo(map)
  labelsLayer = L.tileLayer(ctx.map.labelsUrl(), { maxZoom: ctx.map.maxZoom }).addTo(map)

  ctx.onThemeChange(() => { tileLayer.setUrl(ctx.map.tileUrl('dataviz')) })

  const ro = new ResizeObserver(() => map.invalidateSize())
  ro.observe(mapPane)
  ctx.onCleanup(() => { ro.disconnect(); hoverCard.remove() })

  // ── hover card logic ───────────────────────────────────────────────────────
  function showHoverCard(row, cols, x, y) {
    clearTimeout(hoverTimeout)
    const label = (row.itemLabel || row.item)?.value || ''
    const imgUrl = row.img?.value ? imgSrc(row.img.value) : null
    const wd = wdLink(row.item?.value)
    const wp = wpLink(row.item?.value)

    const displayCols = cols.filter(c => c !== 'img' && c !== 'coord' && !c.endsWith('url') && !c.endsWith('Url'))
    const fields = displayCols
      .filter(c => row[c]?.value && c !== 'item')
      .map(c => `<span style="color:${ctx.theme.colors.text}66">${c}:</span> ${fmtVal(row[c].value)}`)
      .join('<br>')

    hoverCard.innerHTML = `
      ${imgUrl ? `<img src="${imgUrl}" onerror="this.style.display='none'">` : ''}
      <div id="wd-hovercard-body">
        <div id="wd-hovercard-title">${label}</div>
        <div id="wd-hovercard-fields">${fields}</div>
        <div id="wd-hovercard-links">
          ${wd ? `<a href="${wd}" target="_blank" rel="noopener">🔗 Wikidata</a>` : ''}
          ${wp ? `<a href="${wp}" target="_blank" rel="noopener">📖 Wikipedia</a>` : ''}
        </div>
      </div>`
    hoverCard.classList.add('visible')
    positionHoverCard(x, y)
  }
  function positionHoverCard(x, y) {
    const w = 260, h = 300, vw = window.innerWidth, vh = window.innerHeight
    let left = x + 16, top = y - 20
    if (left + w > vw - 8) left = x - w - 8
    if (top + h > vh - 8) top = vh - h - 8
    if (top < 8) top = 8
    hoverCard.style.left = left + 'px'
    hoverCard.style.top = top + 'px'
  }
  function hideHoverCard() {
    hoverTimeout = setTimeout(() => hoverCard.classList.remove('visible'), 120)
  }

  // ── render results ─────────────────────────────────────────────────────────
  function renderResults(bindings) {
    if (!bindings || !bindings.length) {
      loadingDiv.textContent = 'No results returned.'
      loadingDiv.style.display = 'flex'
      modebar.textContent = '📋 Table mode — query returned 0 rows'
      modebar.classList.add('visible')
      table.innerHTML = ''
      document.getElementById('wd-table-count').textContent = '0 rows'
      return
    }

    const cols = Object.keys(bindings[0])
    const { mode, coordCol, numCol, labelCol, reason } = detectMode(cols, bindings)
    currentMode = mode
    currentModeReason = reason

    modebar.textContent = reason
    modebar.classList.add('visible')

    // dedup
    const seen = new Set()
    const rows = bindings.filter(r => {
      const k = r.item?.value || JSON.stringify(r)
      if (seen.has(k)) return false
      seen.add(k)
      return true
    })

    if (mode === 'map') {
      mapPane.style.display = ''
      chartPane.style.display = 'none'
      tablePane.classList.remove('fullwidth')
      renderMap(rows, cols, coordCol)
    } else if (mode === 'chart') {
      mapPane.style.display = 'none'
      chartPane.style.display = 'block'
      tablePane.classList.remove('fullwidth')
      renderChart(rows, cols, numCol, labelCol)
    } else {
      mapPane.style.display = 'none'
      chartPane.style.display = 'none'
      tablePane.classList.add('fullwidth')
    }

    renderTable(rows, cols, mode === 'map' ? coordCol : null)
    document.getElementById('wd-table-count').textContent = `${rows.length} rows`
    loadingDiv.style.display = 'none'
  }

  function renderMap(rows, cols, coordCol) {
    if (markerGroup) { map.removeLayer(markerGroup) }
    markerGroup = L.markerClusterGroup()
    const bounds = []
    rows.forEach((row, i) => {
      const ll = latLng(row[coordCol]?.value)
      if (!ll) return
      bounds.push(ll)
      const label = (row.itemLabel || row.item)?.value || '?'
      const imgUrl = row.img?.value ? imgSrc(row.img.value) : null
      const wd = wdLink(row.item?.value)
      const wp = wpLink(row.item?.value)
      const displayCols = cols.filter(c => c !== coordCol && c !== 'img' && !c.endsWith('url') && !c.endsWith('Url'))
      const fields = displayCols
        .filter(c => row[c]?.value && c !== 'item')
        .map(c => `<tr><td style="color:${ctx.theme.colors.text}88;padding:1px 6px 1px 0;font-size:11px">${c}</td><td style="font-size:11px">${fmtVal(row[c].value)}</td></tr>`)
        .join('')

      const popup = L.popup({ maxWidth: 280 }).setContent(`
        ${imgUrl ? `<img src="${imgUrl}" style="width:100%;max-height:120px;object-fit:cover;border-radius:4px;margin-bottom:6px" onerror="this.style.display='none'">` : ''}
        <b style="font-size:13px">${label}</b>
        ${fields ? `<table style="margin-top:6px;width:100%">${fields}</table>` : ''}
        <div style="margin-top:8px;display:flex;gap:10px">
          ${wd ? `<a href="${wd}" target="_blank" rel="noopener" style="font-size:11px;color:${ctx.theme.colors.accent}">🔗 Wikidata</a>` : ''}
          ${wp ? `<a href="${wp}" target="_blank" rel="noopener" style="font-size:11px;color:${ctx.theme.colors.accent}">📖 Wikipedia</a>` : ''}
        </div>`)

      const marker = L.marker(ll).bindPopup(popup)
      marker._wdRow = row
      marker._wdCols = cols
      marker._wdIdx = i
      marker.on('mouseover', e => showHoverCard(row, cols, e.originalEvent.clientX, e.originalEvent.clientY))
      marker.on('mouseout', hideHoverCard)
      markerGroup.addLayer(marker)
    })
    map.addLayer(markerGroup)
    if (bounds.length) map.fitBounds(L.latLngBounds(bounds), { padding: [30, 30] })
  }

  async function renderChart(rows, cols, numCol, labelCol) {
    chartPane.innerHTML = ''
    const { Chart, registerables } = await import('https://esm.sh/chart.js@4/auto')
    if (chart) { try { chart.destroy() } catch(e) {} chart = null }
    const canvas = document.createElement('canvas')
    chartPane.appendChild(canvas)
    const top = rows.slice(0, 40)
    chart = new Chart(canvas, {
      type: 'bar',
      data: {
        labels: top.map(r => fmtVal(r[labelCol]?.value || '')),
        datasets: [{ label: numCol, data: top.map(r => Number(r[numCol]?.value || 0)), backgroundColor: c.accent + 'bb', borderRadius: 4 }]
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { ticks: { color: c.text }, grid: { color: c.grid } },
          y: { ticks: { color: c.text, font: { size: 11 } }, grid: { display: false } }
        }
      }
    })
    ctx.onCleanup(() => { try { chart?.destroy() } catch(e) {} })
  }

  function renderTable(rows, cols, coordCol) {
    // Sort
    let sorted = [...rows]
    if (sortCol) {
      sorted.sort((a, b) => {
        const av = a[sortCol]?.value || '', bv = b[sortCol]?.value || ''
        const an = Number(av), bn = Number(bv)
        if (!isNaN(an) && !isNaN(bn)) return sortAsc ? an - bn : bn - an
        return sortAsc ? av.localeCompare(bv) : bv.localeCompare(av)
      })
    }

    const visCols = cols.filter(c => c !== coordCol && c !== 'img')
    table.innerHTML = ''
    const thead = table.createTHead()
    const hrow = thead.insertRow()
    visCols.forEach(col => {
      const th = document.createElement('th')
      th.textContent = col + (sortCol === col ? (sortAsc ? ' ▲' : ' ▼') : '')
      th.onclick = () => { if (sortCol === col) sortAsc = !sortAsc; else { sortCol = col; sortAsc = true }; renderTable(rows, cols, coordCol) }
      hrow.appendChild(th)
    })
    // links header
    const thLinks = document.createElement('th')
    thLinks.textContent = 'Links'
    hrow.appendChild(thLinks)

    const tbody = table.createTBody()
    sorted.forEach(row => {
      const tr = tbody.insertRow()
      visCols.forEach(col => {
        const td = tr.insertCell()
        const v = row[col]?.value
        td.textContent = v ? fmtVal(v) : '—'
        td.title = v || ''
      })
      // links cell
      const tdLinks = tr.insertCell()
      const wd = wdLink(row.item?.value)
      const wp = wpLink(row.item?.value)
      if (wd) { const a = document.createElement('a'); a.href = wd; a.target = '_blank'; a.rel = 'noopener'; a.className = 'link-icon'; a.title = 'Wikidata'; a.textContent = '🔗'; tdLinks.appendChild(a) }
      if (wp) { const a = document.createElement('a'); a.href = wp; a.target = '_blank'; a.rel = 'noopener'; a.className = 'link-icon'; a.title = 'Wikipedia'; a.textContent = '📖'; tdLinks.appendChild(a) }

      tr.addEventListener('mouseenter', e => showHoverCard(row, cols, e.clientX, e.clientY))
      tr.addEventListener('mousemove', e => positionHoverCard(e.clientX, e.clientY))
      tr.addEventListener('mouseleave', hideHoverCard)
      tr.addEventListener('click', () => {
        if (coordCol) {
          const ll = latLng(row[coordCol]?.value)
          if (ll) { map.setView(ll, 10) }
        }
        document.querySelectorAll('#wd-table tr.active-row').forEach(r => r.classList.remove('active-row'))
        tr.classList.add('active-row')
      })
    })
  }

  // ── query runner ───────────────────────────────────────────────────────────
  async function runQuery(sparql) {
    if (running) return
    running = true
    runBtn.disabled = true
    runIndicator.classList.add('visible')
    loadingDiv.textContent = '⏳ Running query…'
    loadingDiv.style.display = 'flex'

    // Hide previous error, but keep previous results on screen
    errorbar.classList.remove('visible')

    try {
      const res = await ctx.data.http({
        url: WD_ENDPOINT,
        method: 'POST',
        body: sparql,
        headers: { 'content-type': 'application/sparql-query', accept: 'application/sparql-results+json' },
        timeoutMs: TIMEOUT,
        cacheSeconds: CACHE,
      })

      if (res.status !== 200) {
        // Surface the actual error text from the endpoint
        const detail = res.text || ''
        showError(
          `SPARQL query failed (HTTP ${res.status})`,
          detail
        )
        return
      }

      let bindings
      try {
        const parsed = typeof res.data === 'object' ? res.data : JSON.parse(res.text)
        bindings = parsed?.results?.bindings
        if (!Array.isArray(bindings)) throw new Error('Unexpected response shape')
      } catch (parseErr) {
        showError('Could not parse SPARQL response', res.text?.slice(0, 2000) || parseErr.message)
        return
      }

      currentResults = bindings
      renderResults(bindings)

    } catch (err) {
      // Network timeout or proxy error
      showError(
        err.message?.includes('timeout') || err.message?.includes('Timeout')
          ? '⏱ Query timed out — try adding a LIMIT, a FILTER, or removing OPTIONAL clauses'
          : `Query error: ${err.message}`,
        err.stack || ''
      )
    } finally {
      running = false
      runBtn.disabled = false
      runIndicator.classList.remove('visible')
      // Hide the loading overlay only if we got results (renderResults handles it),
      // but on error we keep the previous result visible, so remove the overlay:
      if (errorbar.classList.contains('visible')) {
        loadingDiv.style.display = 'none'
      }
    }
  }

  function showError(msg, detail) {
    errorMsg.textContent = msg
    errorPre.textContent = detail?.trim() || ''
    errorbar.classList.add('visible')
    // Keep previous results on screen — do NOT clear the map/table
    // If there were no previous results, show empty state in loading overlay
    if (!currentResults) {
      loadingDiv.textContent = '⚠️ ' + msg
      loadingDiv.style.display = 'flex'
    } else {
      loadingDiv.style.display = 'none'
    }
  }

  // ── editor toggle ──────────────────────────────────────────────────────────
  function toggleEditor() {
    editorOpen = !editorOpen
    editor.className = editorOpen ? 'open' : ''
    editBtn.className = editorOpen ? 'open' : ''
    editBtn.textContent = editorOpen ? '✕ Close editor' : '✏️ Edit SPARQL'
    if (editorOpen) textarea.value = activeSparql()
  }

  function updateDirtyBadge() {
    PRESETS.forEach(p => {
      const btn = presetBtns[p.id]
      if (!btn) return
      btn.classList.toggle('dirty', !!(savedSparql[p.id] && savedSparql[p.id] !== p.sparql))
    })
  }

  // ── preset selection ───────────────────────────────────────────────────────
  function selectPreset(id) {
    if (id === activePresetId && currentResults) return
    activePresetId = id
    persistState()
    Object.values(presetBtns).forEach(b => b.classList.remove('active'))
    presetBtns[id].classList.add('active')
    if (editorOpen) textarea.value = activeSparql()
    // Reset view
    currentResults = null
    sortCol = null
    table.innerHTML = ''
    if (markerGroup) { map.removeLayer(markerGroup); markerGroup = null }
    mapPane.style.display = ''
    chartPane.style.display = 'none'
    tablePane.classList.remove('fullwidth')
    modebar.classList.remove('visible')
    errorbar.classList.remove('visible')
    loadingDiv.textContent = '⏳ Loading…'
    loadingDiv.style.display = 'flex'
    runQuery(activeSparql())
  }

  function persistState() {
    ctx.setState({ activePresetId, savedSparql })
  }

  // ── initial load ───────────────────────────────────────────────────────────
  updateDirtyBadge()
  runQuery(activeSparql())
}
