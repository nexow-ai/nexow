export async function render(ctx) {
  const { colors, dark } = ctx.theme

  // ── Stylesheet ───────────────────────────────────────────────────────────────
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

  // ── Questions menu ───────────────────────────────────────────────────────────
  const QUESTIONS = [
    {
      id: 'volcanoes',
      label: '🌋 Active Volcanoes',
      icon: '🌋',
      color: '#e25822',
      sparql: `SELECT DISTINCT ?item ?itemLabel ?coord ?countryLabel ?elevation ?img WHERE {
  ?item wdt:P31/wdt:P279* wd:Q8072 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P2044 ?elevation . }
  OPTIONAL { ?item wdt:P18 ?img . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
ORDER BY ?itemLabel
LIMIT 2000`,
      cols: ['Name', 'Country', 'Elevation (m)'],
      row: r => [
        r.itemLabel?.value || '—',
        r.countryLabel?.value || '—',
        r.elevation ? Number(r.elevation.value).toLocaleString() : '—'
      ],
      popup: r => {
        const name = r.itemLabel?.value || 'Unknown'
        const country = r.countryLabel?.value || ''
        const elev = r.elevation ? `${Number(r.elevation.value).toLocaleString()} m` : ''
        return `<b>${name}</b>${country ? `<br>${country}` : ''}${elev ? `<br>Elevation: ${elev}` : ''}`
      }
    },
    {
      id: 'nuclear',
      label: '⚛️ Nuclear Reactors',
      icon: '⚛️',
      color: '#00b8a9',
      sparql: `SELECT DISTINCT ?item ?itemLabel ?coord ?countryLabel ?img WHERE {
  ?item wdt:P31/wdt:P279* wd:Q134447 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P18 ?img . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
ORDER BY ?countryLabel ?itemLabel
LIMIT 2000`,
      cols: ['Name', 'Country'],
      row: r => [
        r.itemLabel?.value || '—',
        r.countryLabel?.value || '—'
      ],
      popup: r => {
        const name = r.itemLabel?.value || 'Unknown'
        const country = r.countryLabel?.value || ''
        return `<b>${name}</b>${country ? `<br>${country}` : ''}`
      }
    },
    {
      id: 'skyscrapers',
      label: '🏙️ Tallest Buildings',
      icon: '🏙️',
      color: '#6c5ce7',
      sparql: `SELECT DISTINCT ?item ?itemLabel ?coord ?countryLabel ?height ?floors WHERE {
  ?item wdt:P31/wdt:P279* wd:Q41176 .
  ?item wdt:P625 ?coord .
  ?item wdt:P2048 ?height .
  FILTER(?height > 200)
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P1101 ?floors . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
ORDER BY DESC(?height)
LIMIT 1000`,
      cols: ['Name', 'Country', 'Height (m)', 'Floors'],
      row: r => [
        r.itemLabel?.value || '—',
        r.countryLabel?.value || '—',
        r.height ? Math.round(Number(r.height.value)).toLocaleString() : '—',
        r.floors ? Number(r.floors.value).toLocaleString() : '—'
      ],
      popup: r => {
        const name = r.itemLabel?.value || 'Unknown'
        const country = r.countryLabel?.value || ''
        const h = r.height ? `${Math.round(Number(r.height.value))} m` : ''
        const fl = r.floors ? `${r.floors.value} floors` : ''
        return `<b>${name}</b>${country ? `<br>${country}` : ''}${h ? `<br>Height: ${h}` : ''}${fl ? `<br>${fl}` : ''}`
      }
    },
    {
      id: 'unesco',
      label: '🏛️ UNESCO World Heritage',
      icon: '🏛️',
      color: '#fdcb6e',
      sparql: `SELECT DISTINCT ?item ?itemLabel ?coord ?countryLabel ?inception ?img WHERE {
  ?item wdt:P31/wdt:P279* wd:Q9259 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P571 ?inception . }
  OPTIONAL { ?item wdt:P18 ?img . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
ORDER BY ?countryLabel ?itemLabel
LIMIT 2000`,
      cols: ['Name', 'Country', 'Inscribed'],
      row: r => [
        r.itemLabel?.value || '—',
        r.countryLabel?.value || '—',
        r.inception ? r.inception.value.slice(0, 4) : '—'
      ],
      popup: r => {
        const name = r.itemLabel?.value || 'Unknown'
        const country = r.countryLabel?.value || ''
        const year = r.inception ? r.inception.value.slice(0, 4) : ''
        return `<b>${name}</b>${country ? `<br>${country}` : ''}${year ? `<br>Inscribed: ${year}` : ''}`
      }
    },
    {
      id: 'earthquakes',
      label: '🌍 Major Earthquakes',
      icon: '🌍',
      color: '#d63031',
      sparql: `SELECT DISTINCT ?item ?itemLabel ?coord ?countryLabel ?date ?magnitude WHERE {
  ?item wdt:P31/wdt:P279* wd:Q7944 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P585 ?date . }
  OPTIONAL { ?item wdt:P2044 ?magnitude . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
ORDER BY DESC(?date)
LIMIT 1500`,
      cols: ['Name', 'Country', 'Date', 'Magnitude'],
      row: r => [
        r.itemLabel?.value || '—',
        r.countryLabel?.value || '—',
        r.date ? r.date.value.slice(0, 10) : '—',
        r.magnitude ? Number(r.magnitude.value).toFixed(1) : '—'
      ],
      popup: r => {
        const name = r.itemLabel?.value || 'Unknown'
        const country = r.countryLabel?.value || ''
        const date = r.date ? r.date.value.slice(0, 10) : ''
        const mag = r.magnitude ? `M${Number(r.magnitude.value).toFixed(1)}` : ''
        return `<b>${name}</b>${country ? `<br>${country}` : ''}${date ? `<br>${date}` : ''}${mag ? `<br>${mag}` : ''}`
      }
    },
    {
      id: 'airports',
      label: '✈️ Major Airports',
      icon: '✈️',
      color: '#0984e3',
      sparql: `SELECT DISTINCT ?item ?itemLabel ?coord ?countryLabel ?iata WHERE {
  ?item wdt:P31/wdt:P279* wd:Q1248784 .
  ?item wdt:P625 ?coord .
  ?item wdt:P238 ?iata .
  OPTIONAL { ?item wdt:P17 ?country . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
ORDER BY ?countryLabel ?itemLabel
LIMIT 2000`,
      cols: ['Name', 'Country', 'IATA'],
      row: r => [
        r.itemLabel?.value || '—',
        r.countryLabel?.value || '—',
        r.iata?.value || '—'
      ],
      popup: r => {
        const name = r.itemLabel?.value || 'Unknown'
        const country = r.countryLabel?.value || ''
        const iata = r.iata?.value || ''
        return `<b>${name}</b>${country ? `<br>${country}` : ''}${iata ? `<br>IATA: <b>${iata}</b>` : ''}`
      }
    }
  ]

  // ── Layout ────────────────────────────────────────────────────────────────────
  const c = colors
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${c.background};color:${c.text};display:flex;flex-direction:column;height:100%;overflow:hidden;`

  // Header / menu bar
  const header = document.createElement('div')
  header.style.cssText = `display:flex;align-items:center;gap:6px;padding:8px 10px;background:${dark ? '#111' : '#f0f0f0'};border-bottom:1px solid ${c.grid};flex-wrap:wrap;flex-shrink:0;`

  const title = document.createElement('span')
  title.textContent = 'Wikidata Explorer'
  title.style.cssText = `font-weight:700;font-size:13px;color:${c.accent};margin-right:6px;white-space:nowrap;`
  header.appendChild(title)

  const btnGroup = document.createElement('div')
  btnGroup.style.cssText = `display:flex;gap:4px;flex-wrap:wrap;`
  header.appendChild(btnGroup)

  const countBadge = document.createElement('span')
  countBadge.style.cssText = `margin-left:auto;font-size:11px;color:${c.text};opacity:.6;white-space:nowrap;`
  header.appendChild(countBadge)

  ctx.mount.appendChild(header)

  // Main area: map + table side by side
  const main = document.createElement('div')
  main.style.cssText = `display:flex;flex:1;min-height:0;overflow:hidden;`
  ctx.mount.appendChild(main)

  const mapDiv = document.createElement('div')
  mapDiv.style.cssText = `flex:1.4;min-width:0;height:100%;`
  main.appendChild(mapDiv)

  const tableSide = document.createElement('div')
  tableSide.style.cssText = `width:300px;min-width:220px;display:flex;flex-direction:column;border-left:1px solid ${c.grid};overflow:hidden;flex-shrink:0;`
  main.appendChild(tableSide)

  const searchBox = document.createElement('input')
  searchBox.placeholder = '🔍 Filter…'
  searchBox.style.cssText = `border:none;outline:none;padding:7px 10px;font-size:12px;background:${dark ? '#1a1a1a' : '#fafafa'};color:${c.text};border-bottom:1px solid ${c.grid};width:100%;box-sizing:border-box;flex-shrink:0;`
  tableSide.appendChild(searchBox)

  const tableWrap = document.createElement('div')
  tableWrap.style.cssText = `flex:1;overflow-y:auto;`
  tableSide.appendChild(tableWrap)

  // Loading overlay
  const loadingEl = document.createElement('div')
  loadingEl.style.cssText = `position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;background:${c.background};z-index:9999;gap:10px;pointer-events:none;`
  loadingEl.innerHTML = `<div style="font-size:28px">🔍</div><div style="font-size:14px;opacity:.7">Loading from Wikidata…</div>`
  main.style.position = 'relative'
  main.appendChild(loadingEl)

  function setLoading(on, msg) {
    if (on) {
      loadingEl.style.display = 'flex'
      loadingEl.querySelector('div:last-child').textContent = msg || 'Loading from Wikidata…'
    } else {
      loadingEl.style.display = 'none'
    }
  }

  // ── Leaflet ──────────────────────────────────────────────────────────────────
  const L = (await import('https://esm.sh/leaflet@1.9.4')).default
  await import('https://esm.sh/leaflet.markercluster@1')

  L.Icon.Default.mergeOptions({
    iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
    iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
    shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png'
  })

  const map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView([20, 10], 2)
  const tiles = L.tileLayer(ctx.map.tileUrl('dataviz'), {
    attribution: ctx.map.attribution,
    maxZoom: ctx.map.maxZoom
  }).addTo(map)

  ctx.onThemeChange(() => tiles.setUrl(ctx.map.tileUrl('dataviz')))

  const ro = new ResizeObserver(() => map.invalidateSize())
  ro.observe(mapDiv)
  ctx.onCleanup(() => { ro.disconnect(); map.remove() })

  // WKT parser
  function latLng(wkt) {
    const m = /Point\(([-\d.]+)\s+([-\d.]+)\)/.exec(wkt || '')
    return m ? [Number(m[2]), Number(m[1])] : null
  }

  // ── State ────────────────────────────────────────────────────────────────────
  let currentQ = ctx.state.questionId ? QUESTIONS.find(q => q.id === ctx.state.questionId) || QUESTIONS[0] : QUESTIONS[0]
  let allRows = []
  let clusterGroup = null
  let filterText = ''

  // ── Build colored circle icon ────────────────────────────────────────────────
  function circleIcon(color) {
    return L.divIcon({
      className: '',
      html: `<div style="width:10px;height:10px;border-radius:50%;background:${color};border:2px solid white;box-shadow:0 1px 3px rgba(0,0,0,.4)"></div>`,
      iconSize: [12, 12],
      iconAnchor: [6, 6]
    })
  }

  // ── Render table ─────────────────────────────────────────────────────────────
  function renderTable(rows, q) {
    const filtered = filterText
      ? rows.filter(r => q.row(r).some(v => String(v).toLowerCase().includes(filterText)))
      : rows

    const tbl = document.createElement('table')
    tbl.style.cssText = `width:100%;border-collapse:collapse;font-size:11px;`

    const thead = tbl.createTHead()
    const hr = thead.insertRow()
    q.cols.forEach(col => {
      const th = document.createElement('th')
      th.textContent = col
      th.style.cssText = `text-align:left;padding:5px 6px;position:sticky;top:0;background:${dark ? '#1a1a1a' : '#f5f5f5'};color:${c.text};border-bottom:1px solid ${c.grid};font-weight:600;white-space:nowrap;`
      hr.appendChild(th)
    })

    const tbody = tbl.createTBody()
    filtered.slice(0, 800).forEach((r, i) => {
      const tr = tbody.insertRow()
      tr.style.cssText = `cursor:pointer;background:${i % 2 === 0 ? (dark ? 'transparent' : '#fff') : (dark ? '#1a1a1a' : '#f9f9f9')};`
      tr.onmouseenter = () => tr.style.background = dark ? '#2a2a2a' : '#eef4ff'
      tr.onmouseleave = () => tr.style.background = i % 2 === 0 ? (dark ? 'transparent' : '#fff') : (dark ? '#1a1a1a' : '#f9f9f9')

      q.row(r).forEach(val => {
        const td = tr.insertCell()
        td.textContent = val
        td.style.cssText = `padding:4px 6px;border-bottom:1px solid ${c.grid};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:120px;`
        td.title = String(val)
      })

      tr.onclick = () => {
        const ll = latLng(r.coord?.value)
        if (ll) {
          map.flyTo(ll, 7, { duration: 0.8 })
        }
      }
    })

    tableWrap.innerHTML = ''
    tableWrap.appendChild(tbl)

    const shown = Math.min(filtered.length, 800)
    countBadge.textContent = `${shown.toLocaleString()}${filtered.length > 800 ? '+' : ''} of ${filtered.length.toLocaleString()} shown`
    if (shown < filtered.length) {
      const note = document.createElement('div')
      note.style.cssText = `padding:6px;font-size:10px;color:${c.text};opacity:.5;text-align:center;`
      note.textContent = `Showing first 800 — use filter to narrow`
      tableWrap.appendChild(note)
    }
  }

  // ── Render markers ────────────────────────────────────────────────────────────
  function renderMarkers(rows, q) {
    if (clusterGroup) map.removeLayer(clusterGroup)
    clusterGroup = L.markerClusterGroup({ maxClusterRadius: 40 })
    const icon = circleIcon(q.color)

    rows.forEach(r => {
      const ll = latLng(r.coord?.value)
      if (!ll) return
      const m = L.marker(ll, { icon })
      m.bindPopup(q.popup(r), { maxWidth: 260 })
      clusterGroup.addLayer(m)
    })

    map.addLayer(clusterGroup)
    if (rows.length > 0) {
      try { map.fitBounds(clusterGroup.getBounds(), { padding: [20, 20], maxZoom: 5 }) } catch (_) {}
    }
  }

  // ── Run query ────────────────────────────────────────────────────────────────
  async function runQuery(q) {
    setLoading(true, `Querying Wikidata for ${q.label}…`)
    tableWrap.innerHTML = ''
    countBadge.textContent = ''

    try {
      const res = await ctx.data.http({
        url: 'https://query.wikidata.org/sparql',
        method: 'POST',
        body: q.sparql,
        headers: {
          'content-type': 'application/sparql-query',
          'accept': 'application/sparql-results+json'
        },
        timeoutMs: 30000,
        cacheSeconds: 600
      })

      if (res.status !== 200) {
        setLoading(false)
        tableWrap.innerHTML = `<div style="padding:16px;color:${colors.down};font-size:13px;">Error ${res.status}: ${res.text?.slice(0, 200)}</div>`
        return
      }

      const bindings = res.data?.results?.bindings || []
      // Deduplicate by item URI
      const seen = new Set()
      allRows = bindings.filter(r => {
        const id = r.item?.value
        if (!id || seen.has(id)) return false
        seen.add(id)
        return true
      })

      setLoading(false)
      renderMarkers(allRows, q)
      renderTable(allRows, q)
    } catch (err) {
      setLoading(false)
      tableWrap.innerHTML = `<div style="padding:16px;color:${colors.down};font-size:13px;">Failed: ${err.message}</div>`
    }
  }

  // ── Build buttons ─────────────────────────────────────────────────────────────
  function styleBtn(btn, active) {
    btn.style.cssText = `padding:4px 10px;border-radius:14px;border:1px solid ${active ? currentQ.color : c.grid};background:${active ? currentQ.color : 'transparent'};color:${active ? '#fff' : c.text};cursor:pointer;font-size:11px;font-weight:${active ? '600' : '400'};transition:all .15s;white-space:nowrap;`
  }

  const buttons = []
  QUESTIONS.forEach(q => {
    const btn = document.createElement('button')
    btn.textContent = q.label
    styleBtn(btn, q.id === currentQ.id)
    btn.onclick = async () => {
      if (currentQ.id === q.id) return
      currentQ = q
      filterText = ''
      searchBox.value = ''
      ctx.setState({ questionId: q.id })
      buttons.forEach((b, i) => styleBtn(b, QUESTIONS[i].id === q.id))
      await runQuery(q)
    }
    buttons.push(btn)
    btnGroup.appendChild(btn)
  })

  // ── Search / filter ───────────────────────────────────────────────────────────
  searchBox.addEventListener('input', () => {
    filterText = searchBox.value.trim().toLowerCase()
    renderTable(allRows, currentQ)
  })

  // ── Initial load ──────────────────────────────────────────────────────────────
  setLoading(true)
  await runQuery(currentQ)
}
