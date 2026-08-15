
export async function render(ctx) {
  const { colors, dark } = ctx.theme

  // ─── Presets ────────────────────────────────────────────────────────────────
  const PRESETS = [
    {
      id: 'volcanoes',
      label: '🌋 Active Volcanoes',
      sparql: `SELECT ?item ?itemLabel ?coord ?country ?countryLabel ?elevation WHERE {
  ?item wdt:P31/wdt:P279* wd:Q8072 .
  ?item wdt:P685 ?code .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P2044 ?elevation . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 3000`,
    },
    {
      id: 'reactors',
      label: '⚛️ Nuclear Reactors',
      sparql: `SELECT ?item ?itemLabel ?coord ?country ?countryLabel ?starttime WHERE {
  ?item wdt:P31/wdt:P279* wd:Q134447 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P729 ?starttime . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 3000`,
    },
    {
      id: 'buildings',
      label: '🏙 Tallest Buildings',
      sparql: `SELECT ?item ?itemLabel ?coord ?country ?countryLabel ?height WHERE {
  ?item wdt:P31/wdt:P279* wd:Q11303 .
  ?item wdt:P2048 ?height .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country . }
  FILTER(?height > 200)
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
ORDER BY DESC(?height)
LIMIT 1000`,
    },
    {
      id: 'unesco',
      label: '🏛 UNESCO Sites',
      sparql: `SELECT ?item ?itemLabel ?coord ?country ?countryLabel ?img WHERE {
  ?item wdt:P31/wdt:P279* wd:Q9259 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P18 ?img . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 3000`,
    },
  ]

  // ─── State ───────────────────────────────────────────────────────────────────
  let activePreset = ctx.state.activePreset || 'volcanoes'
  let customQueries = ctx.state.customQueries || {}
  let results = []
  let sparqlEditorOpen = ctx.state.sparqlEditorOpen || false
  let sortCol = null, sortDir = 1
  let mapInstance = null, markerGroup = null
  let displayMode = null // 'map' | 'chart' | 'table'
  let modeReason = ''

  // ─── Root layout ─────────────────────────────────────────────────────────────
  const root = ctx.mount
  root.style.cssText = `display:flex;flex-direction:column;height:100%;background:${colors.background};color:${colors.text};font-family:system-ui,sans-serif;overflow:hidden;`

  root.innerHTML = `
    <div id="toolbar" style="display:flex;align-items:center;gap:6px;padding:8px 10px;border-bottom:1px solid ${colors.grid};flex-wrap:wrap;flex-shrink:0;">
      ${PRESETS.map(p => `<button data-preset="${p.id}" style="padding:5px 10px;border-radius:6px;border:1px solid ${colors.grid};cursor:pointer;font-size:12px;white-space:nowrap;">${p.label}</button>`).join('')}
      <div style="flex:1"></div>
      <button id="editBtn" style="padding:5px 10px;border-radius:6px;border:1px solid ${colors.grid};cursor:pointer;font-size:12px;">✏️ Edit SPARQL</button>
    </div>
    <div id="editorPanel" style="display:none;flex-direction:column;border-bottom:1px solid ${colors.grid};background:${dark?'#1a1a2e':'#f8f8ff'};flex-shrink:0;">
      <textarea id="sparqlEditor" spellcheck="false" style="width:100%;height:160px;box-sizing:border-box;padding:10px;font-family:monospace;font-size:12px;border:none;outline:none;background:transparent;color:${colors.text};resize:vertical;"></textarea>
      <div style="display:flex;gap:8px;padding:6px 10px;border-top:1px solid ${colors.grid};">
        <button id="runBtn" style="padding:4px 14px;border-radius:5px;background:${colors.accent};color:#fff;border:none;cursor:pointer;font-size:12px;">▶ Run</button>
        <button id="resetBtn" style="padding:4px 14px;border-radius:5px;border:1px solid ${colors.grid};background:transparent;color:${colors.text};cursor:pointer;font-size:12px;">↺ Reset to preset</button>
        <span id="editorStatus" style="font-size:11px;color:${colors.text};opacity:0.6;align-self:center;"></span>
      </div>
    </div>
    <div id="modeBar" style="display:none;padding:4px 12px;font-size:11px;background:${dark?'#0f1a2e':'#eef4ff'};border-bottom:1px solid ${colors.grid};flex-shrink:0;color:${dark?'#7aa8e0':'#3366aa'};">
    </div>
    <div id="main" style="display:flex;flex:1;overflow:hidden;min-height:0;">
      <div id="mapDiv" style="flex:1;min-width:0;position:relative;"></div>
      <div id="tableDiv" style="width:310px;overflow-y:auto;border-left:1px solid ${colors.grid};font-size:12px;flex-shrink:0;"></div>
    </div>
    <div id="statusBar" style="padding:4px 12px;font-size:11px;opacity:0.6;border-top:1px solid ${colors.grid};flex-shrink:0;"></div>
  `

  // ─── Leaflet ──────────────────────────────────────────────────────────────────
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css'
  document.head.appendChild(link)
  const mcLink = document.createElement('link')
  mcLink.rel = 'stylesheet'
  mcLink.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.css'
  document.head.appendChild(mcLink)
  const mcLink2 = document.createElement('link')
  mcLink2.rel = 'stylesheet'
  mcLink2.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.Default.css'
  document.head.appendChild(mcLink2)

  const L = (await import('https://esm.sh/leaflet@1.9.4')).default
  await import('https://esm.sh/leaflet.markercluster@1')
  const { Chart, registerables } = await import('https://esm.sh/chart.js@4/auto')

  L.Icon.Default.mergeOptions({
    iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
    iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
    shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
  })

  const mapDiv = root.querySelector('#mapDiv')
  mapInstance = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView([20, 0], 2)
  L.tileLayer(ctx.map.tileUrl('dataviz'), { attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom }).addTo(mapInstance)

  const ro = new ResizeObserver(() => mapInstance.invalidateSize())
  ro.observe(mapDiv)
  ctx.onCleanup(() => ro.disconnect())

  // ─── Helpers ──────────────────────────────────────────────────────────────────
  function latLng(wkt) {
    const m = /Point\(([-\d.]+) ([-\d.]+)\)/.exec(wkt || '')
    return m ? [Number(m[2]), Number(m[1])] : null
  }

  function preset() { return PRESETS.find(p => p.id === activePreset) }

  function currentSparql() {
    return customQueries[activePreset] || preset().sparql
  }

  function setStatus(msg) {
    root.querySelector('#statusBar').textContent = msg
  }

  function setEditorStatus(msg) {
    root.querySelector('#editorStatus').textContent = msg
  }

  // ─── Mode detection ──────────────────────────────────────────────────────────
  function detectMode(bindings) {
    if (!bindings.length) return { mode: 'table', reason: 'No results returned — showing table.' }

    const keys = Object.keys(bindings[0])

    // Check for coords
    const coordKey = keys.find(k => bindings.some(r => r[k]?.value && /^Point\(/.test(r[k].value)))
    if (coordKey) {
      const mappable = bindings.filter(r => r[coordKey]?.value && /^Point\(/.test(r[coordKey].value))
      return {
        mode: 'map',
        reason: `📍 Map mode — ${mappable.length} of ${bindings.length} rows have coordinates (column "${coordKey}").`,
        coordKey,
        mappable,
      }
    }

    // Check for label + number pair
    const labelKey = keys.find(k => k.endsWith('Label') || k === 'label' || k === 'name')
    const numKey = keys.find(k => k !== labelKey && bindings.some(r => r[k]?.value && !isNaN(Number(r[k].value))))
    if (labelKey && numKey) {
      const chartable = bindings.filter(r => r[labelKey]?.value && r[numKey]?.value && !isNaN(Number(r[numKey].value)))
      return {
        mode: 'chart',
        reason: `📊 Chart mode — rows have labels ("${labelKey}") and numbers ("${numKey}"), no coordinates found.`,
        labelKey,
        numKey,
        chartable,
      }
    }

    return {
      mode: 'table',
      reason: `📋 Table mode — no coordinates or label+number pairs found; showing all ${bindings.length} rows as a table.`,
    }
  }

  // ─── Chart rendering ─────────────────────────────────────────────────────────
  let chartInstance = null
  function renderChart(modeInfo) {
    // hide map, show chart canvas in mapDiv
    mapDiv.style.display = 'none'

    let chartWrap = root.querySelector('#chartWrap')
    if (!chartWrap) {
      chartWrap = document.createElement('div')
      chartWrap.id = 'chartWrap'
      chartWrap.style.cssText = `flex:1;min-width:0;padding:12px;box-sizing:border-box;display:flex;flex-direction:column;`
      mapDiv.parentNode.insertBefore(chartWrap, mapDiv)
    }
    chartWrap.style.display = 'flex'

    if (chartInstance) { chartInstance.destroy(); chartInstance = null }
    chartWrap.innerHTML = ''

    const { labelKey, numKey, chartable } = modeInfo
    const top = chartable.slice(0, 40)

    const canvas = document.createElement('canvas')
    chartWrap.appendChild(canvas)

    chartInstance = new Chart(canvas, {
      type: 'bar',
      data: {
        labels: top.map(r => r[labelKey]?.value || '?'),
        datasets: [{
          label: numKey,
          data: top.map(r => Number(r[numKey]?.value)),
          backgroundColor: colors.accent + 'cc',
          borderColor: colors.accent,
          borderWidth: 1,
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { ticks: { color: colors.text, font: { size: 10 }, maxRotation: 45 }, grid: { color: colors.grid } },
          y: { ticks: { color: colors.text }, grid: { color: colors.grid } },
        }
      }
    })
  }

  // ─── Map rendering ────────────────────────────────────────────────────────────
  const PRESET_COLORS = { volcanoes: '#e74c3c', reactors: '#3498db', buildings: '#f39c12', unesco: '#27ae60' }

  function renderMap(modeInfo, bindings) {
    // restore map, hide chart
    mapDiv.style.display = ''
    const chartWrap = root.querySelector('#chartWrap')
    if (chartWrap) chartWrap.style.display = 'none'
    if (chartInstance) { chartInstance.destroy(); chartInstance = null }

    if (markerGroup) { mapInstance.removeLayer(markerGroup) }
    markerGroup = L.markerClusterGroup({ maxClusterRadius: 40 })

    const color = PRESET_COLORS[activePreset] || colors.accent
    const keys = Object.keys(bindings[0] || {}).filter(k => k !== modeInfo.coordKey)
    const { coordKey, mappable } = modeInfo

    const iconHtml = `<div style="width:12px;height:12px;border-radius:50%;background:${color};border:2px solid #fff;box-shadow:0 1px 3px rgba(0,0,0,.4);"></div>`
    const icon = L.divIcon({ html: iconHtml, className: '', iconSize: [14, 14], iconAnchor: [7, 7] })

    mappable.forEach(row => {
      const ll = latLng(row[coordKey].value)
      if (!ll) return
      const label = row.itemLabel?.value || row.label?.value || 'Unknown'
      let popupHtml = `<b style="font-size:13px;">${label}</b><br/>`
      if (row.img?.value) {
        const file = row.img.value.split('/').pop()
        const src = ctx.image(`https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(file)}?width=240`)
        popupHtml += `<img src="${src}" style="max-width:220px;max-height:140px;object-fit:cover;border-radius:4px;margin:4px 0;display:block;"/>`
      }
      keys.filter(k => k !== 'item' && k !== 'itemLabel' && k !== 'img').forEach(k => {
        const v = row[k]?.value
        if (!v) return
        const disp = v.startsWith('http://www.wikidata.org/entity/') ? null : v.length > 80 ? v.slice(0, 80) + '…' : v
        if (disp) popupHtml += `<span style="font-size:11px;opacity:.8;">${k}: <b>${disp}</b></span><br/>`
      })
      const wd = row.item?.value
      if (wd) popupHtml += `<a href="${wd}" target="_blank" style="font-size:10px;color:${colors.accent};">Wikidata ↗</a>`
      L.marker(ll, { icon }).bindPopup(popupHtml, { maxWidth: 260 }).addTo(markerGroup)
    })

    mapInstance.addLayer(markerGroup)
    if (mappable.length > 0) {
      try { mapInstance.fitBounds(markerGroup.getBounds(), { padding: [30, 30] }) } catch (_) {}
    }
  }

  // ─── Table rendering ──────────────────────────────────────────────────────────
  function renderTable(bindings, modeInfo) {
    const div = root.querySelector('#tableDiv')
    if (!bindings.length) { div.innerHTML = `<div style="padding:16px;opacity:.6;">No results</div>`; return }

    const keys = Object.keys(bindings[0]).filter(k => k !== 'item')
    const isMap = modeInfo.mode === 'map'
    const coordKey = modeInfo.coordKey

    // for chart mode, show the side table too
    const rows = bindings

    let sorted = [...rows]
    if (sortCol) {
      sorted.sort((a, b) => {
        const av = a[sortCol]?.value || '', bv = b[sortCol]?.value || ''
        const an = Number(av), bn = Number(bv)
        if (!isNaN(an) && !isNaN(bn)) return (an - bn) * sortDir
        return av.localeCompare(bv) * sortDir
      })
    }

    const displayKeys = keys.filter(k => k !== coordKey && k !== 'img')
    const labelKey = modeInfo.labelKey

    div.innerHTML = `
      <table style="width:100%;border-collapse:collapse;">
        <thead>
          <tr style="position:sticky;top:0;background:${colors.background};z-index:1;">
            ${displayKeys.map(k => `<th data-col="${k}" style="padding:6px 8px;text-align:left;border-bottom:1px solid ${colors.grid};cursor:pointer;font-size:11px;white-space:nowrap;user-select:none;">${k}${sortCol===k?(sortDir===1?' ▲':' ▼'):''}</th>`).join('')}
          </tr>
        </thead>
        <tbody>
          ${sorted.slice(0, 500).map((row, i) => {
            const label = row.itemLabel?.value || row[labelKey]?.value || ''
            return `<tr data-idx="${i}" style="cursor:pointer;border-bottom:1px solid ${colors.grid}22;">
              ${displayKeys.map(k => {
                let v = row[k]?.value || ''
                if (v.startsWith('http://www.wikidata.org/entity/')) v = ''
                if (v.length > 40) v = v.slice(0, 40) + '…'
                return `<td style="padding:5px 8px;font-size:11px;white-space:nowrap;overflow:hidden;max-width:150px;">${v}</td>`
              }).join('')}
            </tr>`
          }).join('')}
        </tbody>
      </table>
    `

    // Sort headers
    div.querySelectorAll('th[data-col]').forEach(th => {
      th.addEventListener('click', () => {
        const col = th.getAttribute('data-col')
        if (sortCol === col) sortDir *= -1
        else { sortCol = col; sortDir = 1 }
        renderTable(bindings, modeInfo)
      })
    })

    // Click row → fly map
    if (isMap) {
      div.querySelectorAll('tr[data-idx]').forEach(tr => {
        tr.addEventListener('mouseenter', () => tr.style.background = dark ? '#ffffff11' : '#00000011')
        tr.addEventListener('mouseleave', () => tr.style.background = '')
        tr.addEventListener('click', () => {
          const idx = Number(tr.getAttribute('data-idx'))
          const row = sorted[idx]
          const ll = latLng(row[coordKey]?.value)
          if (ll) mapInstance.flyTo(ll, 8, { duration: 1 })
        })
      })
    }
  }

  // ─── Run query ────────────────────────────────────────────────────────────────
  async function runQuery(sparql) {
    setStatus('⏳ Running query…')
    root.querySelector('#modeBar').style.display = 'none'
    root.querySelector('#tableDiv').innerHTML = ''

    const res = await ctx.data.http({
      url: 'https://query.wikidata.org/sparql',
      method: 'POST',
      body: sparql,
      headers: { 'content-type': 'application/sparql-query', accept: 'application/sparql-results+json' },
      timeoutMs: 30000,
      cacheSeconds: 600,
    })

    if (res.status !== 200) {
      setStatus(`❌ Query failed (HTTP ${res.status})`)
      root.querySelector('#tableDiv').innerHTML = `<div style="padding:16px;color:#e74c3c;font-size:12px;">Error: ${res.text?.slice(0, 300) || 'Unknown error'}</div>`
      return
    }

    const bindings = res.data?.results?.bindings || []
    results = bindings

    const modeInfo = detectMode(bindings)
    displayMode = modeInfo.mode
    modeReason = modeInfo.reason

    // Show mode bar
    const modeBar = root.querySelector('#modeBar')
    modeBar.textContent = modeReason
    modeBar.style.display = ''

    if (modeInfo.mode === 'map') {
      renderMap(modeInfo, bindings)
      renderTable(bindings, modeInfo)
      setStatus(`✓ ${modeInfo.mappable.length} locations mapped from ${bindings.length} results`)
    } else if (modeInfo.mode === 'chart') {
      renderChart(modeInfo)
      renderTable(bindings, modeInfo)
      setStatus(`✓ ${modeInfo.chartable.length} rows charted`)
    } else {
      // table-only: hide map, show full-width table
      mapDiv.style.display = 'none'
      const chartWrap = root.querySelector('#chartWrap')
      if (chartWrap) chartWrap.style.display = 'none'
      root.querySelector('#tableDiv').style.width = '100%'
      root.querySelector('#tableDiv').style.borderLeft = 'none'
      renderTable(bindings, modeInfo)
      setStatus(`✓ ${bindings.length} results`)
    }
  }

  // ─── Toolbar buttons ──────────────────────────────────────────────────────────
  function updatePresetButtons() {
    root.querySelectorAll('[data-preset]').forEach(btn => {
      const active = btn.getAttribute('data-preset') === activePreset
      btn.style.background = active ? colors.accent : (dark ? '#2a2a3e' : '#f0f0f0')
      btn.style.color = active ? '#fff' : colors.text
      btn.style.fontWeight = active ? '600' : '400'
      btn.style.borderColor = active ? colors.accent : colors.grid
    })
  }

  function openEditor() {
    const panel = root.querySelector('#editorPanel')
    const textarea = root.querySelector('#sparqlEditor')
    textarea.value = currentSparql()
    panel.style.display = 'flex'
    setEditorStatus('')
    root.querySelector('#editBtn').textContent = '✕ Close'
  }
  function closeEditor() {
    root.querySelector('#editorPanel').style.display = 'none'
    root.querySelector('#editBtn').textContent = '✏️ Edit SPARQL'
  }

  root.querySelectorAll('[data-preset]').forEach(btn => {
    btn.addEventListener('click', () => {
      activePreset = btn.getAttribute('data-preset')
      sortCol = null
      // reset table width
      root.querySelector('#tableDiv').style.width = '310px'
      root.querySelector('#tableDiv').style.borderLeft = `1px solid ${colors.grid}`
      ctx.setState({ activePreset, customQueries, sparqlEditorOpen })
      updatePresetButtons()
      if (sparqlEditorOpen) root.querySelector('#sparqlEditor').value = currentSparql()
      runQuery(currentSparql())
    })
  })

  root.querySelector('#editBtn').addEventListener('click', () => {
    sparqlEditorOpen = !sparqlEditorOpen
    if (sparqlEditorOpen) openEditor()
    else closeEditor()
    ctx.setState({ activePreset, customQueries, sparqlEditorOpen })
  })

  root.querySelector('#runBtn').addEventListener('click', () => {
    const sparql = root.querySelector('#sparqlEditor').value.trim()
    if (!sparql) return
    customQueries = { ...customQueries, [activePreset]: sparql }
    ctx.setState({ activePreset, customQueries, sparqlEditorOpen })
    setEditorStatus('Running custom query…')
    runQuery(sparql).then(() => setEditorStatus('✓ Done'))
  })

  root.querySelector('#resetBtn').addEventListener('click', () => {
    const updated = { ...customQueries }
    delete updated[activePreset]
    customQueries = updated
    ctx.setState({ activePreset, customQueries, sparqlEditorOpen })
    root.querySelector('#sparqlEditor').value = preset().sparql
    setEditorStatus('Reset to preset')
    runQuery(preset().sparql).then(() => setEditorStatus('✓ Done'))
  })

  // Tab key in textarea
  root.querySelector('#sparqlEditor').addEventListener('keydown', e => {
    if (e.key === 'Tab') {
      e.preventDefault()
      const ta = e.target, s = ta.selectionStart, en = ta.selectionEnd
      ta.value = ta.value.slice(0, s) + '  ' + ta.value.slice(en)
      ta.selectionStart = ta.selectionEnd = s + 2
    }
  })

  // ─── Init ─────────────────────────────────────────────────────────────────────
  updatePresetButtons()
  if (sparqlEditorOpen) openEditor()
  setStatus('Loading…')
  await runQuery(currentSparql())

  ctx.onCleanup(() => {
    if (mapInstance) mapInstance.remove()
    if (chartInstance) chartInstance.destroy()
  })
}
