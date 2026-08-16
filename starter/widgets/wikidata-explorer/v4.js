
export async function render(ctx) {
  // ── theme ──────────────────────────────────────────────────────────────────
  const t = ctx.theme.colors

  // ── preset questions ───────────────────────────────────────────────────────
  const QUESTIONS = [
    {
      id: 'volcanoes', label: '🌋 Active Volcanoes',
      sparql: `SELECT ?item ?itemLabel ?coord ?elevation ?img ?article WHERE {
  ?item wdt:P31/wdt:P279* wd:Q8072 .
  ?item wdt:P685 ?wd_id .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P2044 ?elevation . }
  OPTIONAL { ?item wdt:P18 ?img . }
  OPTIONAL {
    ?article schema:about ?item ;
             schema:inLanguage "en" ;
             schema:isPartOf <https://en.wikipedia.org/> .
  }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 600`
    },
    {
      id: 'reactors', label: '⚛️ Nuclear Reactors',
      sparql: `SELECT ?item ?itemLabel ?coord ?countryLabel ?img ?article WHERE {
  ?item wdt:P31/wdt:P279* wd:Q134447 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P18 ?img . }
  OPTIONAL {
    ?article schema:about ?item ;
             schema:inLanguage "en" ;
             schema:isPartOf <https://en.wikipedia.org/> .
  }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 600`
    },
    {
      id: 'buildings', label: '🏙️ Tallest Buildings',
      sparql: `SELECT ?item ?itemLabel ?coord ?height ?cityLabel ?img ?article WHERE {
  ?item wdt:P31/wdt:P279* wd:Q41176 .
  ?item wdt:P2048 ?height .
  FILTER(?height > 200)
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P131 ?city . }
  OPTIONAL { ?item wdt:P18 ?img . }
  OPTIONAL {
    ?article schema:about ?item ;
             schema:inLanguage "en" ;
             schema:isPartOf <https://en.wikipedia.org/> .
  }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
ORDER BY DESC(?height)
LIMIT 400`
    },
    {
      id: 'unesco', label: '🏛️ UNESCO Sites',
      sparql: `SELECT ?item ?itemLabel ?coord ?year ?countryLabel ?img ?article WHERE {
  ?item wdt:P31/wdt:P279* wd:Q9259 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P571 ?date . BIND(YEAR(?date) AS ?year) }
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P18 ?img . }
  OPTIONAL {
    ?article schema:about ?item ;
             schema:inLanguage "en" ;
             schema:isPartOf <https://en.wikipedia.org/> .
  }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 1200`
    },
    {
      id: 'earthquakes', label: '🌍 Major Earthquakes',
      sparql: `SELECT ?item ?itemLabel ?coord ?magnitude ?date ?img ?article WHERE {
  ?item wdt:P31/wdt:P279* wd:Q7944 .
  ?item wdt:P625 ?coord .
  ?item wdt:P2528 ?magnitude .
  FILTER(?magnitude >= 7.0)
  OPTIONAL { ?item wdt:P585 ?date . }
  OPTIONAL { ?item wdt:P18 ?img . }
  OPTIONAL {
    ?article schema:about ?item ;
             schema:inLanguage "en" ;
             schema:isPartOf <https://en.wikipedia.org/> .
  }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
ORDER BY DESC(?magnitude)
LIMIT 500`
    },
    {
      id: 'airports', label: '✈️ Major Airports',
      sparql: `SELECT ?item ?itemLabel ?coord ?iata ?countryLabel ?img ?article WHERE {
  ?item wdt:P31/wdt:P279* wd:Q1248784 .
  ?item wdt:P625 ?coord .
  ?item wdt:P238 ?iata .
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P18 ?img . }
  OPTIONAL {
    ?article schema:about ?item ;
             schema:inLanguage "en" ;
             schema:isPartOf <https://en.wikipedia.org/> .
  }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 800`
    }
  ]

  // ── parse WKT coord ────────────────────────────────────────────────────────
  function latLng(wkt) {
    const m = /Point\(([-\d.]+)\s+([-\d.]+)\)/.exec(wkt || '')
    return m ? [Number(m[2]), Number(m[1])] : null
  }

  // ── detect result shape ────────────────────────────────────────────────────
  function detectMode(rows, vars) {
    const coordVars = vars.filter(v => ['coord','location','coordinates','geo'].includes(v.toLowerCase()))
    const hasCoord = coordVars.length > 0 && rows.some(r => {
      const cv = coordVars.find(v => r[v]?.value)
      return cv && latLng(r[cv].value)
    })
    if (hasCoord) return { mode: 'map', coordVar: coordVars[0], reason: null }

    const labelVars = vars.filter(v => v.toLowerCase().endsWith('label') || v === 'item')
    const numVars = vars.filter(v => !v.toLowerCase().endsWith('label') && v !== 'item' && rows.some(r => r[v] && !isNaN(Number(r[v].value))))
    if (labelVars.length && numVars.length) {
      return { mode: 'chart', labelVar: labelVars[0], numVar: numVars[0], reason: null }
    }
    return { mode: 'table', reason: null }
  }

  // ── image url helper ───────────────────────────────────────────────────────
  function imageUrl(imgVal) {
    if (!imgVal) return null
    const file = imgVal.split('/').pop()
    return ctx.image(`https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(file)}?width=320`)
  }

  // ── wikidata entity id from URL ────────────────────────────────────────────
  function entityId(itemVal) {
    if (!itemVal) return null
    const m = /\/(Q\d+)$/.exec(itemVal)
    return m ? m[1] : null
  }

  // ── restore state ──────────────────────────────────────────────────────────
  let activeId = ctx.state.activeId || QUESTIONS[0].id
  let customSparql = null
  let editorOpen = ctx.state.editorOpen || false
  let currentRows = []
  let currentVars = []
  let currentMode = null
  let filterText = ''
  let map = null
  let markers = null
  let chart = null
  let chartCanvas = null

  // ── root layout ───────────────────────────────────────────────────────────
  const root = ctx.mount
  root.innerHTML = ''
  root.style.cssText = `font-family:system-ui,sans-serif;background:${t.background};color:${t.text};display:flex;flex-direction:column;height:100%;overflow:hidden;`

  // ── toolbar ───────────────────────────────────────────────────────────────
  const toolbar = document.createElement('div')
  toolbar.style.cssText = `display:flex;flex-wrap:wrap;gap:6px;padding:8px 10px;border-bottom:1px solid ${t.grid};background:${t.background};flex-shrink:0;align-items:center;`
  root.appendChild(toolbar)

  const btnStyle = (active) => `padding:5px 10px;border-radius:6px;border:1px solid ${active ? t.accent : t.grid};background:${active ? t.accent : 'transparent'};color:${active ? '#fff' : t.text};cursor:pointer;font-size:12px;font-weight:${active?'600':'400'};transition:all .15s;white-space:nowrap;`

  const qBtns = {}
  QUESTIONS.forEach(q => {
    const b = document.createElement('button')
    b.textContent = q.label
    b.style.cssText = btnStyle(q.id === activeId)
    b.onclick = () => selectQuestion(q.id)
    toolbar.appendChild(b)
    qBtns[q.id] = b
  })

  const sep = document.createElement('div')
  sep.style.cssText = `flex:1`
  toolbar.appendChild(sep)

  const editorBtn = document.createElement('button')
  editorBtn.textContent = '{ } SPARQL'
  editorBtn.style.cssText = btnStyle(editorOpen) + `margin-left:4px;`
  editorBtn.onclick = () => { editorOpen = !editorOpen; ctx.setState({ editorOpen }); renderEditorPane() }
  toolbar.appendChild(editorBtn)

  // ── mode badge ────────────────────────────────────────────────────────────
  const modeBadge = document.createElement('div')
  modeBadge.style.cssText = `padding:4px 10px;font-size:11px;color:${t.text};opacity:.75;border-bottom:1px solid ${t.grid};background:${t.background};flex-shrink:0;min-height:22px;`
  root.appendChild(modeBadge)

  // ── editor pane ───────────────────────────────────────────────────────────
  const editorWrap = document.createElement('div')
  editorWrap.style.cssText = `display:none;flex-direction:column;border-bottom:1px solid ${t.grid};background:${t.background};flex-shrink:0;`
  root.appendChild(editorWrap)

  const editorArea = document.createElement('textarea')
  editorArea.style.cssText = `width:100%;box-sizing:border-box;resize:vertical;min-height:130px;max-height:260px;font-family:'Courier New',monospace;font-size:12px;line-height:1.5;padding:8px 10px;background:${ctx.theme.dark ? '#1a1a2e' : '#f7f7fc'};color:${t.text};border:none;border-bottom:1px solid ${t.grid};outline:none;tab-size:2;`
  editorArea.spellcheck = false
  editorArea.addEventListener('keydown', e => {
    if (e.key === 'Tab') { e.preventDefault(); const s = editorArea.selectionStart; editorArea.value = editorArea.value.slice(0,s) + '  ' + editorArea.value.slice(editorArea.selectionEnd); editorArea.selectionStart = editorArea.selectionEnd = s+2 }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); runCustom() }
  })
  editorWrap.appendChild(editorArea)

  const editorFooter = document.createElement('div')
  editorFooter.style.cssText = `display:flex;align-items:center;gap:8px;padding:6px 10px;`
  editorWrap.appendChild(editorFooter)

  const runBtn = document.createElement('button')
  runBtn.innerHTML = '▶ Run'
  runBtn.style.cssText = `padding:4px 14px;border-radius:5px;border:none;background:${t.accent};color:#fff;cursor:pointer;font-size:12px;font-weight:600;`
  runBtn.onclick = runCustom

  const resetBtn = document.createElement('button')
  resetBtn.innerHTML = '↺ Reset'
  resetBtn.style.cssText = `padding:4px 12px;border-radius:5px;border:1px solid ${t.grid};background:transparent;color:${t.text};cursor:pointer;font-size:12px;`
  resetBtn.onclick = () => { customSparql = null; const q = QUESTIONS.find(q=>q.id===activeId); editorArea.value = q.sparql; runQuery(q.sparql) }

  const editorHint = document.createElement('span')
  editorHint.style.cssText = `font-size:11px;color:${t.text};opacity:.55;margin-left:4px;`
  editorHint.textContent = 'Ctrl/⌘+Enter to run · rows need ?coord to map'

  editorFooter.append(runBtn, resetBtn, editorHint)

  function renderEditorPane() {
    editorWrap.style.display = editorOpen ? 'flex' : 'none'
    editorBtn.style.cssText = btnStyle(editorOpen) + `margin-left:4px;`
  }
  renderEditorPane()

  // ── body (map + table side by side) ──────────────────────────────────────
  const body = document.createElement('div')
  body.style.cssText = `display:flex;flex:1;min-height:0;overflow:hidden;`
  root.appendChild(body)

  const mapPane = document.createElement('div')
  mapPane.style.cssText = `flex:1;min-width:0;position:relative;`
  body.appendChild(mapPane)

  const mapDiv = document.createElement('div')
  mapDiv.style.cssText = `width:100%;height:100%;`
  mapPane.appendChild(mapDiv)

  // loading overlay on map
  const mapLoading = document.createElement('div')
  mapLoading.style.cssText = `position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:${t.background}cc;z-index:1000;font-size:14px;color:${t.text};`
  mapLoading.textContent = 'Loading…'
  mapPane.appendChild(mapLoading)

  const rightPane = document.createElement('div')
  rightPane.style.cssText = `width:340px;min-width:220px;display:flex;flex-direction:column;border-left:1px solid ${t.grid};background:${t.background};overflow:hidden;`
  body.appendChild(rightPane)

  // filter box
  const filterWrap = document.createElement('div')
  filterWrap.style.cssText = `padding:6px 8px;border-bottom:1px solid ${t.grid};flex-shrink:0;`
  const filterInput = document.createElement('input')
  filterInput.placeholder = 'Filter rows…'
  filterInput.style.cssText = `width:100%;box-sizing:border-box;padding:5px 8px;border-radius:5px;border:1px solid ${t.grid};background:${t.background};color:${t.text};font-size:12px;outline:none;`
  filterInput.oninput = () => { filterText = filterInput.value.toLowerCase(); renderTable() }
  filterWrap.appendChild(filterInput)
  rightPane.appendChild(filterWrap)

  const tableWrap = document.createElement('div')
  tableWrap.style.cssText = `flex:1;overflow-y:auto;overflow-x:hidden;`
  rightPane.appendChild(tableWrap)

  // ── hover card ───────────────────────────────────────────────────────────
  const hoverCard = document.createElement('div')
  hoverCard.style.cssText = `position:fixed;z-index:99999;pointer-events:none;background:${t.background};border:1px solid ${t.grid};border-radius:10px;box-shadow:0 6px 24px #0005;padding:0;width:260px;display:none;overflow:hidden;`
  document.body.appendChild(hoverCard)
  ctx.onCleanup(() => hoverCard.remove())

  let hoverTimeout = null
  function showHoverCard(e, row, vars) {
    clearTimeout(hoverTimeout)
    hoverCard.innerHTML = ''

    const label = row.itemLabel?.value || row.item?.value || '—'
    const imgVal = row.img?.value
    const itemVal = row.item?.value
    const articleVal = row.article?.value
    const qid = entityId(itemVal)

    // image
    if (imgVal) {
      const img = document.createElement('img')
      img.src = imageUrl(imgVal)
      img.style.cssText = `width:100%;height:140px;object-fit:cover;display:block;background:${t.grid};`
      img.onerror = () => img.remove()
      hoverCard.appendChild(img)
    }

    const inner = document.createElement('div')
    inner.style.cssText = `padding:10px 12px;`
    hoverCard.appendChild(inner)

    const titleEl = document.createElement('div')
    titleEl.style.cssText = `font-weight:700;font-size:13px;color:${t.text};margin-bottom:6px;`
    titleEl.textContent = label
    inner.appendChild(titleEl)

    // extra fields
    const extraVars = vars.filter(v => !['item','itemLabel','coord','location','img','article'].includes(v) && row[v]?.value)
    extraVars.slice(0,4).forEach(v => {
      const line = document.createElement('div')
      line.style.cssText = `font-size:11px;color:${t.text};opacity:.75;margin-bottom:3px;`
      const val = row[v].value
      const display = v.toLowerCase().endsWith('label') ? val : `${v.replace(/Label$/,'')}: ${val}`
      line.textContent = display
      inner.appendChild(line)
    })

    // links
    const links = document.createElement('div')
    links.style.cssText = `display:flex;gap:8px;margin-top:8px;pointer-events:all;`
    if (qid) {
      const wd = document.createElement('a')
      wd.href = `https://www.wikidata.org/wiki/${qid}`
      wd.target = '_blank'
      wd.textContent = '🔗 Wikidata'
      wd.style.cssText = `font-size:11px;color:${t.accent};text-decoration:none;`
      links.appendChild(wd)
    }
    if (articleVal) {
      const wp = document.createElement('a')
      wp.href = articleVal
      wp.target = '_blank'
      wp.textContent = '📖 Wikipedia'
      wp.style.cssText = `font-size:11px;color:${t.accent};text-decoration:none;`
      links.appendChild(wp)
    }
    if (links.children.length) inner.appendChild(links)

    hoverCard.style.display = 'block'
    positionHoverCard(e)
  }

  function positionHoverCard(e) {
    const cw = hoverCard.offsetWidth || 260
    const ch = hoverCard.offsetHeight || 200
    const vw = window.innerWidth, vh = window.innerHeight
    let x = e.clientX + 14, y = e.clientY + 14
    if (x + cw > vw - 8) x = e.clientX - cw - 14
    if (y + ch > vh - 8) y = e.clientY - ch - 14
    hoverCard.style.left = x + 'px'
    hoverCard.style.top = y + 'px'
  }

  function hideHoverCard() {
    clearTimeout(hoverTimeout)
    hoverTimeout = setTimeout(() => { hoverCard.style.display = 'none' }, 120)
  }

  // ── Leaflet setup ─────────────────────────────────────────────────────────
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

  const [L, mcMod] = await Promise.all([
    import('https://esm.sh/leaflet@1.9.4').then(m => m.default),
    import('https://esm.sh/leaflet.markercluster@1')
  ])

  L.Icon.Default.mergeOptions({
    iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
    iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
    shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png'
  })

  map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView([20, 0], 2)
  const tiles = L.tileLayer(ctx.map.tileUrl(), { attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom }).addTo(map)
  ctx.onThemeChange(() => tiles.setUrl(ctx.map.tileUrl()))

  markers = L.markerClusterGroup({ maxClusterRadius: 40 })
  map.addLayer(markers)

  const ro = new ResizeObserver(() => map && map.invalidateSize())
  ro.observe(mapDiv)
  ctx.onCleanup(() => ro.disconnect())

  // canvas for chart mode
  const chartWrap = document.createElement('div')
  chartWrap.style.cssText = `position:absolute;inset:0;background:${t.background};display:none;overflow:hidden;padding:12px;box-sizing:border-box;`
  mapPane.appendChild(chartWrap)

  // ── render table ──────────────────────────────────────────────────────────
  function renderTable() {
    if (!currentRows.length) { tableWrap.innerHTML = `<div style="padding:16px;font-size:12px;opacity:.6;color:${t.text}">No results</div>`; return }

    const displayVars = currentVars.filter(v => !['img','article','coord','location'].includes(v))
    const filtered = filterText
      ? currentRows.filter(r => displayVars.some(v => (r[v]?.value||'').toLowerCase().includes(filterText)))
      : currentRows

    // build table
    const tbl = document.createElement('table')
    tbl.style.cssText = `width:100%;border-collapse:collapse;font-size:11px;`

    const thead = document.createElement('thead')
    const hrow = document.createElement('tr')
    displayVars.forEach(v => {
      const th = document.createElement('th')
      th.textContent = v.replace(/Label$/,'')
      th.style.cssText = `padding:5px 6px;text-align:left;border-bottom:1px solid ${t.grid};color:${t.text};opacity:.65;font-weight:600;position:sticky;top:0;background:${t.background};white-space:nowrap;`
      hrow.appendChild(th)
    })
    // links column header
    const thLinks = document.createElement('th')
    thLinks.textContent = 'Links'
    thLinks.style.cssText = `padding:5px 6px;text-align:left;border-bottom:1px solid ${t.grid};color:${t.text};opacity:.65;font-weight:600;position:sticky;top:0;background:${t.background};`
    hrow.appendChild(thLinks)
    thead.appendChild(hrow)
    tbl.appendChild(thead)

    const tbody = document.createElement('tbody')
    filtered.slice(0,500).forEach((row, i) => {
      const tr = document.createElement('tr')
      tr.style.cssText = `cursor:pointer;border-bottom:1px solid ${t.grid}22;`
      tr.onmouseenter = (e) => {
        tr.style.background = t.grid + '44'
        showHoverCard(e, row, currentVars)
      }
      tr.onmousemove = (e) => positionHoverCard(e)
      tr.onmouseleave = () => { tr.style.background = ''; hideHoverCard() }
      tr.onclick = () => flyToRow(row)

      displayVars.forEach(v => {
        const td = document.createElement('td')
        const raw = row[v]?.value || ''
        let display = raw
        if (v === 'item') {
          const qid = entityId(raw)
          display = qid || raw
        }
        if (!isNaN(Number(display)) && display !== '') display = Number(display).toLocaleString(undefined,{maximumFractionDigits:1})
        td.textContent = display.length > 40 ? display.slice(0,38)+'…' : display
        td.style.cssText = `padding:5px 6px;color:${t.text};white-space:nowrap;overflow:hidden;max-width:160px;text-overflow:ellipsis;`
        tr.appendChild(td)
      })

      // links cell
      const tdLinks = document.createElement('td')
      tdLinks.style.cssText = `padding:5px 6px;white-space:nowrap;`
      const qid = entityId(row.item?.value)
      if (qid) {
        const a = document.createElement('a')
        a.href = `https://www.wikidata.org/wiki/${qid}`
        a.target = '_blank'
        a.title = 'Wikidata'
        a.textContent = 'WD'
        a.style.cssText = `font-size:10px;color:${t.accent};text-decoration:none;padding:1px 4px;border:1px solid ${t.accent}55;border-radius:3px;margin-right:3px;`
        a.onclick = e => e.stopPropagation()
        tdLinks.appendChild(a)
      }
      if (row.article?.value) {
        const a = document.createElement('a')
        a.href = row.article.value
        a.target = '_blank'
        a.title = 'Wikipedia'
        a.textContent = 'WP'
        a.style.cssText = `font-size:10px;color:${t.accent};text-decoration:none;padding:1px 4px;border:1px solid ${t.accent}55;border-radius:3px;`
        a.onclick = e => e.stopPropagation()
        tdLinks.appendChild(a)
      }
      tr.appendChild(tdLinks)

      tbody.appendChild(tr)
    })
    tbl.appendChild(tbody)

    tableWrap.innerHTML = ''
    const count = document.createElement('div')
    count.style.cssText = `padding:4px 8px;font-size:10px;color:${t.text};opacity:.55;border-bottom:1px solid ${t.grid};`
    count.textContent = `${filtered.length.toLocaleString()} of ${currentRows.length.toLocaleString()} rows${filtered.length > 500 ? ' (showing 500)' : ''}`
    tableWrap.appendChild(count)
    tableWrap.appendChild(tbl)
  }

  function flyToRow(row) {
    const cv = currentVars.find(v => ['coord','location','coordinates','geo'].includes(v.toLowerCase()))
    if (!cv) return
    const ll = latLng(row[cv]?.value)
    if (!ll) return
    map.flyTo(ll, 8, { duration: 1 })
  }

  // ── render map ────────────────────────────────────────────────────────────
  function renderMap(rows, vars) {
    markers.clearLayers()
    chartWrap.style.display = 'none'
    mapDiv.style.display = 'block'

    const coordVar = vars.find(v => ['coord','location','coordinates','geo'].includes(v.toLowerCase()))
    if (!coordVar) return

    const seen = new Set()
    rows.forEach(row => {
      const ll = latLng(row[coordVar]?.value)
      if (!ll) return
      const key = ll[0].toFixed(4) + ',' + ll[1].toFixed(4)
      if (seen.has(key)) return
      seen.add(key)

      const label = row.itemLabel?.value || entityId(row.item?.value) || '?'
      const imgVal = row.img?.value
      const itemVal = row.item?.value
      const articleVal = row.article?.value
      const qid = entityId(itemVal)

      const extraVars = vars.filter(v => !['item','coord','location','img','article'].includes(v) && row[v]?.value)
      let popupContent = `<div style="font-size:13px;min-width:180px;max-width:260px;">`

      if (imgVal) {
        popupContent += `<img src="${imageUrl(imgVal)}" style="width:100%;height:120px;object-fit:cover;border-radius:4px;margin-bottom:6px;display:block;" onerror="this.remove()">`
      }
      popupContent += `<b style="font-size:13px;">${label}</b>`

      extraVars.slice(0, 4).forEach(v => {
        const val = row[v].value
        const num = !isNaN(Number(val)) ? Number(val).toLocaleString(undefined,{maximumFractionDigits:1}) : val
        popupContent += `<div style="font-size:11px;margin-top:3px;opacity:.8;">${v.replace(/Label$/,'')}: ${num}</div>`
      })

      const linkParts = []
      if (qid) linkParts.push(`<a href="https://www.wikidata.org/wiki/${qid}" target="_blank" style="font-size:11px;color:#4a90d9;text-decoration:none;padding:2px 6px;border:1px solid #4a90d966;border-radius:3px;">🔗 Wikidata</a>`)
      if (articleVal) linkParts.push(`<a href="${articleVal}" target="_blank" style="font-size:11px;color:#4a90d9;text-decoration:none;padding:2px 6px;border:1px solid #4a90d966;border-radius:3px;">📖 Wikipedia</a>`)
      if (linkParts.length) popupContent += `<div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap;">${linkParts.join('')}</div>`

      popupContent += `</div>`

      const m = L.marker(ll)
      m.bindPopup(popupContent, { maxWidth: 280 })
      markers.addLayer(m)
    })

    if (markers.getLayers().length) {
      try { map.fitBounds(markers.getBounds(), { padding: [30,30], maxZoom: 6 }) } catch(e) {}
    }
  }

  // ── render chart ──────────────────────────────────────────────────────────
  async function renderChart(rows, labelVar, numVar) {
    mapDiv.style.display = 'none'
    chartWrap.style.display = 'block'
    chartWrap.innerHTML = ''

    const { Chart } = await import('https://esm.sh/chart.js@4/auto')

    const top = rows.slice(0, 30)
    const labels = top.map(r => (r[labelVar]?.value || '?').replace(/\s+/g,' ').slice(0,30))
    const data = top.map(r => Number(r[numVar]?.value) || 0)

    const canvas = document.createElement('canvas')
    canvas.style.cssText = `width:100%;height:100%;`
    chartWrap.appendChild(canvas)

    if (chart) { try { chart.destroy() } catch(e) {} chart = null }
    chart = new Chart(canvas, {
      type: 'bar',
      data: {
        labels,
        datasets: [{ data, backgroundColor: t.accent + 'bb', borderColor: t.accent, borderWidth: 1 }]
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => ` ${c.raw.toLocaleString()}` } } },
        scales: {
          x: { ticks: { color: t.text, font: { size: 10 } }, grid: { color: t.grid } },
          y: { ticks: { color: t.text, font: { size: 10 } }, grid: { display: false } }
        }
      }
    })
  }

  // ── run query ─────────────────────────────────────────────────────────────
  async function runQuery(sparql) {
    mapLoading.style.display = 'flex'
    mapLoading.textContent = 'Querying Wikidata…'
    modeBadge.textContent = ''
    tableWrap.innerHTML = ''

    try {
      const res = await ctx.data.http({
        url: 'https://query.wikidata.org/sparql',
        method: 'POST',
        body: sparql,
        headers: { 'content-type': 'application/sparql-query', accept: 'application/sparql-results+json' },
        timeoutMs: 30000,
        cacheSeconds: 300
      })

      if (res.status !== 200) {
        mapLoading.textContent = `Error ${res.status}: ${res.text?.slice(0,200)}`
        return
      }

      const bindings = res.data?.results?.bindings || []
      const vars = res.data?.head?.vars || []

      // deduplicate by ?item
      const seen = new Set()
      currentRows = bindings.filter(r => {
        const id = r.item?.value
        if (!id) return true
        if (seen.has(id)) return false
        seen.add(id); return true
      })
      currentVars = vars

      const { mode, coordVar, labelVar, numVar } = detectMode(currentRows, vars)
      currentMode = mode

      // badge
      if (mode === 'map') {
        const cv = vars.find(v => ['coord','location','coordinates','geo'].includes(v.toLowerCase()))
        const mapped = currentRows.filter(r => r[cv]?.value && latLng(r[cv].value)).length
        modeBadge.innerHTML = `<b>🗺️ Map</b> — ${mapped.toLocaleString()} of ${currentRows.length.toLocaleString()} rows have a <code>?${cv}</code> coordinate — plotted on the map`
      } else if (mode === 'chart') {
        const lv = vars.find(v => v.toLowerCase().endsWith('label') || v === 'item')
        const nv = vars.find(v => !v.toLowerCase().endsWith('label') && v !== 'item' && currentRows.some(r => r[v] && !isNaN(Number(r[v].value))))
        modeBadge.innerHTML = `<b>📊 Chart</b> — rows have <code>?${lv}</code> labels and a numeric <code>?${nv}</code> — shown as a bar chart`
      } else {
        modeBadge.innerHTML = `<b>📋 Table</b> — no coordinate or label+number columns detected — showing as a plain table`
      }

      if (mode === 'map') {
        renderMap(currentRows, vars)
      } else if (mode === 'chart') {
        const lv = vars.find(v => v.toLowerCase().endsWith('label') || v === 'item')
        const nv = vars.find(v => !v.toLowerCase().endsWith('label') && v !== 'item' && currentRows.some(r => r[v] && !isNaN(Number(r[v].value))))
        await renderChart(currentRows, lv, nv)
      } else {
        mapDiv.style.display = 'none'
        chartWrap.style.display = 'none'
        mapLoading.style.display = 'none'
      }

      renderTable()
      mapLoading.style.display = 'none'

    } catch (err) {
      mapLoading.textContent = `Failed: ${err.message}`
    }
  }

  function runCustom() {
    customSparql = editorArea.value
    runQuery(customSparql)
  }

  // ── select question ───────────────────────────────────────────────────────
  function selectQuestion(id) {
    activeId = id
    ctx.setState({ activeId })
    Object.entries(qBtns).forEach(([qid, btn]) => { btn.style.cssText = btnStyle(qid === id) })
    const q = QUESTIONS.find(q => q.id === id)
    customSparql = null
    if (editorOpen) editorArea.value = q.sparql
    runQuery(q.sparql)
  }

  // ── initial load ──────────────────────────────────────────────────────────
  const initQ = QUESTIONS.find(q => q.id === activeId)
  editorArea.value = initQ.sparql
  await runQuery(initQ.sparql)

  ctx.onCleanup(() => {
    if (map) { map.remove(); map = null }
    if (chart) { try { chart.destroy() } catch(e) {} }
  })
}
