
export async function render(ctx) {
  const { colors, dark } = ctx.theme

  /* ── PRESETS ── */
  const PRESETS = [
    {
      id: 'volcanoes', icon: '🌋', label: 'Active Volcanoes',
      sparql: `SELECT ?item ?itemLabel ?coord ?country ?countryLabel ?elev ?img WHERE {
  ?item wdt:P31/wdt:P279* wd:Q8072 .
  ?item wdt:P685 ?dummy .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P2044 ?elev . }
  OPTIONAL { ?item wdt:P18 ?img . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 800`
    },
    {
      id: 'reactors', icon: '⚛️', label: 'Nuclear Reactors',
      sparql: `SELECT ?item ?itemLabel ?coord ?country ?countryLabel ?status ?statusLabel ?img WHERE {
  ?item wdt:P31/wdt:P279* wd:Q134447 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P5817 ?status . }
  OPTIONAL { ?item wdt:P18 ?img . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 1000`
    },
    {
      id: 'buildings', icon: '🏙', label: 'Tallest Buildings',
      sparql: `SELECT ?item ?itemLabel ?coord ?country ?countryLabel ?height ?img WHERE {
  ?item wdt:P31/wdt:P279* wd:Q41176 .
  ?item wdt:P2048 ?height .
  FILTER(?height > 300)
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P18 ?img . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
ORDER BY DESC(?height)
LIMIT 500`
    },
    {
      id: 'unesco', icon: '🏛', label: 'UNESCO Sites',
      sparql: `SELECT ?item ?itemLabel ?coord ?country ?countryLabel ?img WHERE {
  ?item wdt:P31/wdt:P279* wd:Q9259 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P18 ?img . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 1200`
    }
  ]

  const PRESET_COLORS = { volcanoes: '#ef4444', reactors: '#3b82f6', buildings: '#f59e0b', unesco: '#10b981' }

  /* ── STATE ── */
  let activeId = ctx.state.activeId || 'volcanoes'
  let customQueries = ctx.state.customQueries || {}
  let sortCol = null, sortAsc = true
  let currentRows = [], currentCols = [], currentMode = null, currentModeReason = ''
  let map = null, markerLayer = null, chartInstance = null
  let editorOpen = ctx.state.editorOpen || false
  let hoverCard = null, hoverTimeout = null
  let mapDiv = null

  /* ── ROOT LAYOUT ── */
  ctx.mount.innerHTML = ''
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;display:flex;flex-direction:column;height:100%;overflow:hidden;background:${colors.background};color:${colors.text};`

  /* ── TOOLBAR ── */
  const toolbar = document.createElement('div')
  toolbar.style.cssText = `display:flex;align-items:center;gap:6px;padding:8px 10px;flex-shrink:0;flex-wrap:wrap;background:${dark?'#1e1e2e':'#f8fafc'};border-bottom:1px solid ${colors.grid};`
  ctx.mount.appendChild(toolbar)

  const presetBtns = {}
  PRESETS.forEach(p => {
    const b = document.createElement('button')
    b.textContent = `${p.icon} ${p.label}`
    b.style.cssText = `border:none;border-radius:6px;padding:5px 10px;cursor:pointer;font-size:12px;font-weight:600;transition:all .15s;`
    b.onclick = () => { activeId = p.id; ctx.setState({ activeId }); refreshPreset(); runQuery() }
    toolbar.appendChild(b)
    presetBtns[p.id] = b
  })

  const spacer = document.createElement('div'); spacer.style.flex = '1'
  toolbar.appendChild(spacer)

  const editBtn = document.createElement('button')
  editBtn.textContent = '✏️ Edit SPARQL'
  editBtn.style.cssText = `border:1px solid ${colors.grid};border-radius:6px;padding:5px 10px;cursor:pointer;font-size:12px;background:transparent;color:${colors.text};`
  editBtn.onclick = () => { editorOpen = !editorOpen; ctx.setState({ editorOpen }); renderEditorPanel() }
  toolbar.appendChild(editBtn)

  /* ── STATUS BAR ── */
  const statusBar = document.createElement('div')
  statusBar.style.cssText = `flex-shrink:0;padding:5px 12px;font-size:12px;background:${dark?'#1e3a5f':'#eff6ff'};color:${dark?'#93c5fd':'#1d4ed8'};border-bottom:1px solid ${colors.grid};display:none;`
  ctx.mount.appendChild(statusBar)

  /* ── EDITOR PANEL ── */
  const editorPanel = document.createElement('div')
  editorPanel.style.cssText = `flex-shrink:0;display:none;border-bottom:1px solid ${colors.grid};background:${dark?'#0f1117':'#f1f5f9'};padding:8px 10px;`
  ctx.mount.appendChild(editorPanel)

  function renderEditorPanel() {
    editorPanel.style.display = editorOpen ? 'block' : 'none'
    editBtn.style.background = editorOpen ? colors.accent : 'transparent'
    editBtn.style.color = editorOpen ? '#fff' : colors.text
    if (!editorOpen) return
    editorPanel.innerHTML = ''
    const preset = PRESETS.find(p => p.id === activeId)
    const curQ = customQueries[activeId] || preset.sparql

    const ta = document.createElement('textarea')
    ta.value = curQ
    ta.style.cssText = `width:100%;height:160px;font-family:monospace;font-size:12px;border:1px solid ${colors.grid};border-radius:6px;padding:8px;background:${dark?'#1e1e2e':'#fff'};color:${colors.text};resize:vertical;box-sizing:border-box;tab-size:2;`
    ta.addEventListener('keydown', e => { if (e.key === 'Tab') { e.preventDefault(); const s = ta.selectionStart, end = ta.selectionEnd; ta.value = ta.value.substring(0,s)+'  '+ta.value.substring(end); ta.selectionStart = ta.selectionEnd = s+2 } })
    editorPanel.appendChild(ta)

    const row = document.createElement('div')
    row.style.cssText = `display:flex;gap:8px;margin-top:6px;align-items:center;`

    const runBtn = document.createElement('button')
    runBtn.textContent = '▶ Run'
    runBtn.style.cssText = `border:none;border-radius:6px;padding:5px 14px;background:${colors.accent};color:#fff;cursor:pointer;font-size:12px;font-weight:700;`
    runBtn.onclick = () => { customQueries[activeId] = ta.value; ctx.setState({ customQueries }); runQuery() }

    const resetBtn = document.createElement('button')
    resetBtn.textContent = '↺ Reset to preset'
    resetBtn.style.cssText = `border:1px solid ${colors.grid};border-radius:6px;padding:5px 12px;background:transparent;color:${colors.text};cursor:pointer;font-size:12px;`
    resetBtn.onclick = () => { delete customQueries[activeId]; ctx.setState({ customQueries }); ta.value = preset.sparql; runQuery() }

    const hint = document.createElement('span')
    hint.style.cssText = `font-size:11px;color:${colors.text};opacity:.6;`
    hint.textContent = customQueries[activeId] ? '(custom query active)' : '(preset query)'

    row.appendChild(runBtn); row.appendChild(resetBtn); row.appendChild(hint)
    editorPanel.appendChild(row)
  }

  /* ── MAIN AREA ── */
  const mainArea = document.createElement('div')
  mainArea.style.cssText = `display:flex;flex:1;min-height:0;overflow:hidden;`
  ctx.mount.appendChild(mainArea)

  /* LEFT: map or chart */
  const leftPane = document.createElement('div')
  leftPane.style.cssText = `flex:1.2;min-width:0;position:relative;`
  mainArea.appendChild(leftPane)

  mapDiv = document.createElement('div')
  mapDiv.style.cssText = `width:100%;height:100%;`
  leftPane.appendChild(mapDiv)

  const chartDiv = document.createElement('div')
  chartDiv.style.cssText = `width:100%;height:100%;display:none;padding:16px;box-sizing:border-box;overflow:auto;`
  leftPane.appendChild(chartDiv)

  /* RIGHT: table */
  const rightPane = document.createElement('div')
  rightPane.style.cssText = `flex:1;min-width:0;display:flex;flex-direction:column;border-left:1px solid ${colors.grid};overflow:hidden;`
  mainArea.appendChild(rightPane)

  const tableHeader = document.createElement('div')
  tableHeader.style.cssText = `padding:6px 10px;font-size:12px;font-weight:700;flex-shrink:0;border-bottom:1px solid ${colors.grid};background:${dark?'#1e1e2e':'#f8fafc'};`
  rightPane.appendChild(tableHeader)

  const tableWrap = document.createElement('div')
  tableWrap.style.cssText = `overflow:auto;flex:1;`
  rightPane.appendChild(tableWrap)

  /* ── HOVER CARD ── */
  hoverCard = document.createElement('div')
  hoverCard.style.cssText = `position:fixed;z-index:9999;background:${dark?'#1e1e2e':'#fff'};border:1px solid ${colors.grid};border-radius:10px;padding:0;box-shadow:0 8px 30px rgba(0,0,0,.3);width:240px;pointer-events:none;display:none;overflow:hidden;`
  document.body.appendChild(hoverCard)
  ctx.onCleanup(() => { hoverCard.remove() })

  /* ── LEAFLET ── */
  const L = (await import('https://esm.sh/leaflet@1.9.4')).default
  const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css'; document.head.appendChild(link)
  await import('https://esm.sh/leaflet.markercluster@1')
  const mcLink = document.createElement('link'); mcLink.rel = 'stylesheet'; mcLink.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.css'; document.head.appendChild(mcLink)
  const mcLink2 = document.createElement('link'); mcLink2.rel = 'stylesheet'; mcLink2.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.Default.css'; document.head.appendChild(mcLink2)

  L.Icon.Default.mergeOptions({ iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png', iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png', shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png' })

  map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView([20, 0], 2)
  L.tileLayer(ctx.map.tileUrl('dataviz'), { attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom }).addTo(map)

  ctx.onThemeChange(() => {
    // tile refresh handled by re-render
  })

  const ro = new ResizeObserver(() => map && map.invalidateSize())
  ro.observe(ctx.mount)
  ctx.onCleanup(() => ro.disconnect())

  /* ── HELPERS ── */
  function latLng(wkt) {
    const m = /Point\(([-\d.]+) ([-\d.]+)\)/.exec(wkt || '')
    return m ? [Number(m[2]), Number(m[1])] : null
  }

  function wikidataUrl(itemUri) {
    if (!itemUri) return null
    const qid = itemUri.split('/').pop()
    return `https://www.wikidata.org/wiki/${qid}`
  }

  function wikipediaUrl(itemUri) {
    if (!itemUri) return null
    const qid = itemUri.split('/').pop()
    return `https://en.wikipedia.org/wiki/Special:GoToLinkedPage/wikidata/${qid}`
  }

  function imgSrc(imgVal, width = 200) {
    if (!imgVal) return null
    const file = imgVal.split('/').pop()
    return ctx.image(`https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(file)}?width=${width}`)
  }

  function detectMode(rows, cols) {
    const coordCol = cols.find(c => rows.some(r => r[c] && /^Point\(/.test(r[c])))
    if (coordCol) {
      const mapped = rows.filter(r => latLng(r[coordCol])).length
      return { mode: 'map', coordCol, reason: `📍 Map mode — ${mapped} of ${rows.length} rows have coordinates (column "${coordCol}")` }
    }
    const labelCol = cols.find(c => c.toLowerCase().includes('label') || c === 'item')
    const numCol = cols.find(c => c !== labelCol && rows.some(r => r[c] && !isNaN(Number(r[c]))))
    if (labelCol && numCol) {
      return { mode: 'chart', labelCol, numCol, reason: `📊 Chart mode — rows have labels ("${labelCol}") and numbers ("${numCol}"), no coordinates found` }
    }
    return { mode: 'table', reason: `📋 Table mode — no coordinate or label+number columns detected; showing raw results` }
  }

  function showHoverCard(e, row, cols) {
    clearTimeout(hoverTimeout)
    const imgCol = cols.find(c => /^img/i.test(c) || c === 'image')
    const labelCol = cols.find(c => /label/i.test(c)) || cols[0]
    const itemCol = cols.find(c => c === 'item')
    const img = imgCol && row[imgCol] ? imgSrc(row[imgCol], 300) : null
    const label = row[labelCol] || '—'
    const wdUrl = itemCol ? wikidataUrl(row[itemCol]) : null
    const wpUrl = itemCol ? wikipediaUrl(row[itemCol]) : null

    const extraCols = cols.filter(c => c !== imgCol && !c.endsWith('Label') && c !== 'item' && row[c] && !/^http/.test(row[c]))

    let html = ''
    if (img) html += `<img src="${img}" style="width:240px;height:130px;object-fit:cover;display:block;">`
    html += `<div style="padding:10px 12px 8px;">`
    html += `<div style="font-weight:700;font-size:13px;margin-bottom:6px;line-height:1.3;">${label}</div>`
    extraCols.slice(0, 3).forEach(c => {
      const val = row[c]; if (!val) return
      const display = isNaN(Number(val)) ? val : Number(val).toLocaleString()
      html += `<div style="font-size:11px;color:${colors.text};opacity:.75;margin-bottom:2px;"><span style="font-weight:600;">${c}:</span> ${display}</div>`
    })
    if (wdUrl || wpUrl) {
      html += `<div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;">`
      if (wdUrl) html += `<a href="${wdUrl}" target="_blank" style="font-size:11px;color:${colors.accent};text-decoration:none;display:inline-flex;align-items:center;gap:3px;">🔗 Wikidata</a>`
      if (wpUrl) html += `<a href="${wpUrl}" target="_blank" style="font-size:11px;color:${dark?'#34d399':'#059669'};text-decoration:none;display:inline-flex;align-items:center;gap:3px;">📖 Wikipedia</a>`
      html += `</div>`
    }
    html += `</div>`

    hoverCard.innerHTML = html
    hoverCard.style.display = 'block'
    positionHoverCard(e)
  }

  function positionHoverCard(e) {
    const cardW = 240, cardH = 280
    let x = e.clientX + 14, y = e.clientY - 40
    if (x + cardW > window.innerWidth - 10) x = e.clientX - cardW - 14
    if (y + cardH > window.innerHeight - 10) y = window.innerHeight - cardH - 10
    if (y < 4) y = 4
    hoverCard.style.left = x + 'px'
    hoverCard.style.top = y + 'px'
  }

  function hideHoverCard(delay = 120) {
    hoverTimeout = setTimeout(() => { hoverCard.style.display = 'none' }, delay)
  }

  /* ── RENDER MAP ── */
  function renderMap(rows, coordCol, cols) {
    if (markerLayer) { map.removeLayer(markerLayer); markerLayer = null }
    markerLayer = L.markerClusterGroup({ maxClusterRadius: 40, disableClusteringAtZoom: 8 })

    const color = PRESET_COLORS[activeId] || '#3b82f6'
    const icon = L.divIcon({ className: '', html: `<div style="width:12px;height:12px;border-radius:50%;background:${color};border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.4);"></div>`, iconSize: [12, 12], iconAnchor: [6, 6] })

    const itemCol = cols.find(c => c === 'item')
    const imgCol = cols.find(c => /^img/i.test(c) || c === 'image')
    const labelCol = cols.find(c => /label/i.test(c)) || cols[1] || cols[0]

    rows.forEach((row, i) => {
      const ll = latLng(row[coordCol]); if (!ll) return
      const marker = L.marker(ll, { icon })
      const label = row[labelCol] || '?'
      const wdUrl = itemCol ? wikidataUrl(row[itemCol]) : null
      const wpUrl = itemCol ? wikipediaUrl(row[itemCol]) : null
      const imgUrl = imgCol && row[imgCol] ? imgSrc(row[imgCol], 260) : null

      let popHtml = ''
      if (imgUrl) popHtml += `<img src="${imgUrl}" style="width:100%;height:110px;object-fit:cover;border-radius:4px 4px 0 0;display:block;margin:-8px -8px 8px;">`
      popHtml += `<b style="font-size:13px;">${label}</b><br>`
      cols.filter(c => c !== coordCol && c !== itemCol && c !== imgCol && !c.endsWith('Label') && row[c] && !/^http/.test(row[c])).slice(0, 3).forEach(c => {
        const val = row[c]
        const display = isNaN(Number(val)) ? val : Number(val).toLocaleString()
        popHtml += `<span style="font-size:11px;opacity:.8;"><b>${c}:</b> ${display}</span><br>`
      })
      if (wdUrl || wpUrl) {
        popHtml += `<div style="margin-top:6px;display:flex;gap:10px;">`
        if (wdUrl) popHtml += `<a href="${wdUrl}" target="_blank" style="font-size:11px;color:#3b82f6;">🔗 Wikidata</a>`
        if (wpUrl) popHtml += `<a href="${wpUrl}" target="_blank" style="font-size:11px;color:#10b981;">📖 Wikipedia</a>`
        popHtml += `</div>`
      }
      marker.bindPopup(popHtml, { maxWidth: 260 })
      marker.on('mouseover', e2 => { showHoverCard({ clientX: e2.originalEvent.clientX, clientY: e2.originalEvent.clientY }, row, cols) })
      marker.on('mouseout', () => hideHoverCard())
      marker.on('mousemove', e2 => { if (hoverCard.style.display !== 'none') positionHoverCard({ clientX: e2.originalEvent.clientX, clientY: e2.originalEvent.clientY }) })
      markerLayer.addLayer(marker)
    })

    map.addLayer(markerLayer)
    try { if (markerLayer.getLayers().length) map.fitBounds(markerLayer.getBounds(), { padding: [24, 24] }) } catch(e) {}
  }

  /* ── RENDER CHART ── */
  function renderChart(rows, labelCol, numCol) {
    chartDiv.innerHTML = ''
    const { createChart } = {}
    // Use ECharts for bar chart
    import('https://esm.sh/echarts@5').then(ec => {
      if (chartInstance) { try { chartInstance.dispose() } catch(e){} }
      chartDiv.style.display = 'block'
      mapDiv.style.display = 'none'
      chartInstance = ec.init(chartDiv, dark ? 'dark' : null)
      const top20 = [...rows].sort((a,b) => Number(b[numCol]) - Number(a[numCol])).slice(0, 40)
      chartInstance.setOption({
        backgroundColor: 'transparent',
        tooltip: { trigger: 'axis' },
        grid: { left: '2%', right: '4%', bottom: '20%', containLabel: true },
        xAxis: { type: 'category', data: top20.map(r => r[labelCol] || '?'), axisLabel: { rotate: 35, fontSize: 10 } },
        yAxis: { type: 'value' },
        series: [{ type: 'bar', data: top20.map(r => Number(r[numCol])), itemStyle: { color: PRESET_COLORS[activeId] || '#3b82f6' } }]
      })
    })
  }

  /* ── RENDER TABLE ── */
  function renderTable(rows, cols, highlightRow) {
    const displayCols = cols.filter(c => !c.endsWith('Label') || cols.includes(c.replace('Label', '')))
      // prefer label cols over raw URIs
      .map(c => {
        if (!c.endsWith('Label') && cols.includes(c + 'Label')) return c + 'Label'
        return c
      })
      .filter((c, i, a) => a.indexOf(c) === i)

    const itemCol = cols.find(c => c === 'item')
    const imgCol = cols.find(c => /^img/i.test(c) || c === 'image')
    const showCols = displayCols.filter(c => c !== itemCol && c !== imgCol)
    tableHeader.textContent = `${rows.length} results`

    const sorted = sortCol ? [...rows].sort((a, b) => {
      const av = a[sortCol] || '', bv = b[sortCol] || ''
      const an = Number(av), bn = Number(bv)
      if (!isNaN(an) && !isNaN(bn)) return sortAsc ? an - bn : bn - an
      return sortAsc ? av.localeCompare(bv) : bv.localeCompare(av)
    }) : rows

    let html = `<table style="width:100%;border-collapse:collapse;font-size:12px;">`
    html += `<thead><tr style="background:${dark?'#1e1e2e':'#f8fafc'};position:sticky;top:0;z-index:1;">`
    showCols.forEach(c => {
      const arrow = sortCol === c ? (sortAsc ? ' ▲' : ' ▼') : ''
      html += `<th data-col="${c}" style="padding:6px 8px;text-align:left;cursor:pointer;white-space:nowrap;border-bottom:2px solid ${colors.grid};user-select:none;">${c}${arrow}</th>`
    })
    html += `<th style="padding:6px 8px;text-align:left;border-bottom:2px solid ${colors.grid};white-space:nowrap;">Links</th>`
    html += `</tr></thead><tbody>`

    sorted.forEach((row, i) => {
      const bg = i % 2 === 0 ? 'transparent' : (dark ? 'rgba(255,255,255,.03)' : 'rgba(0,0,0,.025)')
      const hi = highlightRow === i ? (dark ? 'rgba(99,102,241,.25)' : 'rgba(99,102,241,.12)') : bg
      html += `<tr data-idx="${i}" style="background:${hi};cursor:pointer;transition:background .1s;">`
      showCols.forEach(c => {
        let val = row[c] || ''
        if (/^http/.test(val)) val = `<a href="${val}" target="_blank" style="color:${colors.accent};text-decoration:none;font-size:11px;">[link]</a>`
        else if (!isNaN(Number(val)) && val !== '') val = Number(val).toLocaleString()
        html += `<td style="padding:5px 8px;border-bottom:1px solid ${colors.grid};max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${row[c] || ''}">${val}</td>`
      })
      // links cell
      const wdUrl = itemCol ? wikidataUrl(row[itemCol]) : null
      const wpUrl = itemCol ? wikipediaUrl(row[itemCol]) : null
      let linksHtml = ''
      if (wdUrl) linksHtml += `<a href="${wdUrl}" target="_blank" title="Wikidata" style="text-decoration:none;margin-right:5px;">🔗</a>`
      if (wpUrl) linksHtml += `<a href="${wpUrl}" target="_blank" title="Wikipedia" style="text-decoration:none;">📖</a>`
      html += `<td style="padding:5px 8px;border-bottom:1px solid ${colors.grid};white-space:nowrap;">${linksHtml}</td>`
      html += `</tr>`
    })

    html += `</tbody></table>`
    tableWrap.innerHTML = html

    // sort headers
    tableWrap.querySelectorAll('th[data-col]').forEach(th => {
      th.addEventListener('click', () => {
        const c = th.dataset.col
        if (sortCol === c) sortAsc = !sortAsc; else { sortCol = c; sortAsc = true }
        renderTable(currentRows, currentCols)
      })
    })

    // row hover → hover card; row click → fly to map
    tableWrap.querySelectorAll('tr[data-idx]').forEach(tr => {
      const idx = Number(tr.dataset.idx)
      const row = sorted[idx]
      tr.addEventListener('mouseenter', e => {
        tr.style.background = dark ? 'rgba(255,255,255,.07)' : 'rgba(0,0,0,.05)'
        showHoverCard(e, row, cols)
      })
      tr.addEventListener('mousemove', e => positionHoverCard(e))
      tr.addEventListener('mouseleave', () => {
        tr.style.background = idx % 2 === 0 ? 'transparent' : (dark ? 'rgba(255,255,255,.03)' : 'rgba(0,0,0,.025)')
        hideHoverCard()
      })
      if (currentMode === 'map') {
        const coordCol = cols.find(c => rows.some(r => r[c] && /^Point\(/.test(r[c])))
        tr.addEventListener('click', () => {
          if (!coordCol) return
          const ll = latLng(row[coordCol]); if (!ll) return
          map.setView(ll, 10, { animate: true })
        })
      }
    })
  }

  /* ── LOADING STATE ── */
  function showLoading() {
    tableWrap.innerHTML = `<div style="padding:20px;text-align:center;opacity:.5;font-size:13px;">Loading…</div>`
    tableHeader.textContent = 'Loading…'
    statusBar.style.display = 'none'
    if (markerLayer) { map.removeLayer(markerLayer); markerLayer = null }
    chartDiv.style.display = 'none'
    mapDiv.style.display = 'block'
  }

  /* ── MAIN QUERY ── */
  async function runQuery() {
    showLoading()
    renderEditorPanel()

    const preset = PRESETS.find(p => p.id === activeId)
    const sparql = customQueries[activeId] || preset.sparql

    let bindings
    try {
      const res = await ctx.data.http({
        url: 'https://query.wikidata.org/sparql',
        method: 'POST',
        body: sparql,
        headers: { 'content-type': 'application/sparql-query', accept: 'application/sparql-results+json' },
        timeoutMs: 30000,
        cacheSeconds: 600
      })
      if (res.status !== 200) {
        tableWrap.innerHTML = `<div style="padding:16px;color:#ef4444;font-size:12px;">SPARQL error ${res.status}: ${res.text?.slice(0,300)}</div>`
        tableHeader.textContent = 'Error'
        return
      }
      bindings = res.data?.results?.bindings || []
    } catch(err) {
      tableWrap.innerHTML = `<div style="padding:16px;color:#ef4444;font-size:12px;">Error: ${err.message}</div>`
      tableHeader.textContent = 'Error'
      return
    }

    if (!bindings.length) {
      tableWrap.innerHTML = `<div style="padding:16px;opacity:.5;font-size:13px;">No results.</div>`
      tableHeader.textContent = '0 results'
      return
    }

    // flatten bindings
    const cols = Object.keys(bindings[0])
    // dedupe by item
    const seen = new Set()
    const rows = []
    bindings.forEach(b => {
      const flat = {}; cols.forEach(c => { flat[c] = b[c]?.value }); 
      const key = flat.item || JSON.stringify(flat)
      if (!seen.has(key)) { seen.add(key); rows.push(flat) }
    })

    const allCols = [...new Set(bindings.flatMap(b => Object.keys(b)))]
    allCols.forEach(c => { if (!cols.includes(c)) cols.push(c) })

    currentRows = rows; currentCols = allCols

    const { mode, coordCol, labelCol, numCol, reason } = detectMode(rows, allCols)
    currentMode = mode; currentModeReason = reason

    statusBar.textContent = reason
    statusBar.style.display = 'block'

    if (mode === 'map') {
      mapDiv.style.display = 'block'
      chartDiv.style.display = 'none'
      renderMap(rows, coordCol, allCols)
      renderTable(rows, allCols)
    } else if (mode === 'chart') {
      renderChart(rows, labelCol, numCol)
      renderTable(rows, allCols)
    } else {
      mapDiv.style.display = 'block'
      chartDiv.style.display = 'none'
      renderTable(rows, allCols)
    }
  }

  /* ── PRESET BUTTON STYLING ── */
  function refreshPreset() {
    PRESETS.forEach(p => {
      const b = presetBtns[p.id]
      const isActive = p.id === activeId
      b.style.background = isActive ? (PRESET_COLORS[p.id] || colors.accent) : (dark ? '#2a2a3e' : '#e2e8f0')
      b.style.color = isActive ? '#fff' : colors.text
    })
  }

  refreshPreset()
  renderEditorPanel()
  runQuery()

  ctx.onCleanup(() => {
    if (map) { map.remove(); map = null }
    if (chartInstance) { try { chartInstance.dispose() } catch(e){} chartInstance = null }
  })
}
