export async function render(ctx) {
  const c = ctx.theme.colors;

  // ── SPARQL queries ──────────────────────────────────────────────────────────
  const QUESTIONS = [
    {
      id: 'volcanoes',
      icon: '🌋',
      label: 'Active Volcanoes',
      color: '#e74c3c',
      columns: ['Name', 'Country', 'Elevation (m)'],
      sparql: `SELECT ?item ?itemLabel ?coord ?countryLabel ?elev WHERE {
  ?item wdt:P31/wdt:P279* wd:Q8072 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P2044 ?elev . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
ORDER BY DESC(?elev)
LIMIT 2000`,
      row: r => [r.itemLabel?.value || '—', r.countryLabel?.value || '—', r.elev?.value ? Math.round(Number(r.elev.value)).toLocaleString() : '—'],
    },
    {
      id: 'nuclear',
      icon: '⚛️',
      label: 'Nuclear Reactors',
      color: '#27ae60',
      columns: ['Plant', 'Country', 'Status'],
      sparql: `SELECT ?item ?itemLabel ?coord ?countryLabel ?statusLabel WHERE {
  ?item wdt:P31/wdt:P279* wd:Q134447 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P5817 ?status . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 2000`,
      row: r => [r.itemLabel?.value || '—', r.countryLabel?.value || '—', r.statusLabel?.value || '—'],
    },
    {
      id: 'buildings',
      icon: '🏙️',
      label: 'Tallest Buildings',
      color: '#2980b9',
      columns: ['Building', 'Country', 'Height (m)'],
      sparql: `SELECT ?item ?itemLabel ?coord ?countryLabel ?height WHERE {
  ?item wdt:P31/wdt:P279* wd:Q41176 .
  ?item wdt:P625 ?coord .
  ?item wdt:P2048 ?height .
  FILTER(?height > 200)
  OPTIONAL { ?item wdt:P17 ?country . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
ORDER BY DESC(?height)
LIMIT 1000`,
      row: r => [r.itemLabel?.value || '—', r.countryLabel?.value || '—', r.height?.value ? Math.round(Number(r.height.value)).toLocaleString() : '—'],
    },
    {
      id: 'unesco',
      icon: '🏛️',
      label: 'UNESCO Heritage Sites',
      color: '#8e44ad',
      columns: ['Site', 'Country', 'Inscribed'],
      sparql: `SELECT ?item ?itemLabel ?coord ?countryLabel ?inception WHERE {
  ?item wdt:P31/wdt:P279* wd:Q9259 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P571 ?inception . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
ORDER BY ?inception
LIMIT 2000`,
      row: r => [r.itemLabel?.value || '—', r.countryLabel?.value || '—', r.inception?.value ? r.inception.value.slice(0, 4) : '—'],
    },
    {
      id: 'earthquakes',
      icon: '🌍',
      label: 'Major Earthquakes',
      color: '#e67e22',
      columns: ['Event', 'Date', 'Magnitude'],
      sparql: `SELECT ?item ?itemLabel ?coord ?date ?mag WHERE {
  ?item wdt:P31/wdt:P279* wd:Q7944 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P585 ?date . }
  OPTIONAL { ?item wdt:P2218 ?mag . }
  FILTER(!BOUND(?mag) || ?mag >= 6.0)
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
ORDER BY DESC(?date)
LIMIT 2000`,
      row: r => [r.itemLabel?.value || '—', r.date?.value ? r.date.value.slice(0, 10) : '—', r.mag?.value ? Number(r.mag.value).toFixed(1) : '—'],
    },
    {
      id: 'airports',
      icon: '✈️',
      label: 'Major Airports',
      color: '#16a085',
      columns: ['Airport', 'Country', 'IATA'],
      sparql: `SELECT ?item ?itemLabel ?coord ?countryLabel ?iata WHERE {
  ?item wdt:P31/wdt:P279* wd:Q1248784 .
  ?item wdt:P625 ?coord .
  ?item wdt:P238 ?iata .
  OPTIONAL { ?item wdt:P17 ?country . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
ORDER BY ?iata
LIMIT 2000`,
      row: r => [r.itemLabel?.value || '—', r.countryLabel?.value || '—', r.iata?.value || '—'],
    },
  ];

  function latLng(wkt) {
    const m = /Point\(([-\d.]+) ([-\d.]+)\)/.exec(wkt || '');
    return m ? [Number(m[2]), Number(m[1])] : null;
  }

  // ── State ───────────────────────────────────────────────────────────────────
  let activeId = ctx.state.questionId || QUESTIONS[0].id;
  let filterText = '';
  let currentRows = [];
  let markerLayer = null;
  let leafletMap = null;
  let editorOpen = ctx.state.editorOpen || false;
  let customSparql = '';

  // ── DOM ─────────────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = 'display:flex;flex-direction:column;height:100%;overflow:hidden;font-family:system-ui,sans-serif;background:' + c.background + ';color:' + c.text;

  // Toolbar
  const toolbar = document.createElement('div');
  toolbar.style.cssText = `display:flex;flex-wrap:wrap;gap:6px;padding:8px 10px;border-bottom:1px solid ${c.grid};flex-shrink:0;align-items:center;`;

  const btnGroup = document.createElement('div');
  btnGroup.style.cssText = 'display:flex;flex-wrap:wrap;gap:5px;flex:1;';

  QUESTIONS.forEach(q => {
    const btn = document.createElement('button');
    btn.dataset.qid = q.id;
    btn.textContent = q.icon + ' ' + q.label;
    btn.style.cssText = `padding:4px 10px;border-radius:20px;border:1px solid ${c.grid};cursor:pointer;font-size:12px;font-weight:500;transition:all .15s;background:${c.background};color:${c.text};white-space:nowrap;`;
    btn.addEventListener('click', () => selectQuestion(q.id));
    btnGroup.appendChild(btn);
  });

  toolbar.appendChild(btnGroup);

  // Editor toggle
  const editorToggle = document.createElement('button');
  editorToggle.textContent = '{ } SPARQL';
  editorToggle.title = 'Edit SPARQL query';
  editorToggle.style.cssText = `padding:4px 10px;border-radius:20px;border:1px solid ${c.accent};cursor:pointer;font-size:12px;font-weight:600;background:${editorOpen ? c.accent : 'transparent'};color:${editorOpen ? '#fff' : c.accent};white-space:nowrap;flex-shrink:0;transition:all .15s;`;
  editorToggle.addEventListener('click', toggleEditor);
  toolbar.appendChild(editorToggle);

  ctx.mount.appendChild(toolbar);

  // SPARQL editor panel
  const editorPanel = document.createElement('div');
  editorPanel.style.cssText = `display:${editorOpen ? 'flex' : 'none'};flex-direction:column;border-bottom:1px solid ${c.grid};background:${ctx.theme.dark ? '#0d1117' : '#f6f8fa'};flex-shrink:0;`;

  const editorHeader = document.createElement('div');
  editorHeader.style.cssText = `display:flex;align-items:center;padding:6px 10px;gap:8px;font-size:12px;color:${c.text};opacity:.7;`;
  editorHeader.innerHTML = `<span style="flex:1">Edit the SPARQL query below — the map updates when you click <strong>Run</strong></span>`;

  const runBtn = document.createElement('button');
  runBtn.textContent = '▶ Run';
  runBtn.style.cssText = `padding:4px 14px;border-radius:4px;border:none;cursor:pointer;font-size:12px;font-weight:700;background:${c.accent};color:#fff;`;
  runBtn.addEventListener('click', () => runCustomSparql());

  const resetBtn = document.createElement('button');
  resetBtn.textContent = '↺ Reset';
  resetBtn.style.cssText = `padding:4px 10px;border-radius:4px;border:1px solid ${c.grid};cursor:pointer;font-size:12px;background:transparent;color:${c.text};`;
  resetBtn.addEventListener('click', () => {
    const q = QUESTIONS.find(q => q.id === activeId);
    editorTextarea.value = q.sparql;
    customSparql = q.sparql;
  });

  editorHeader.appendChild(runBtn);
  editorHeader.appendChild(resetBtn);
  editorPanel.appendChild(editorHeader);

  const editorTextarea = document.createElement('textarea');
  editorTextarea.style.cssText = `width:100%;min-height:140px;max-height:260px;box-sizing:border-box;padding:8px 12px;border:none;border-top:1px solid ${c.grid};resize:vertical;font-family:'Fira Code','Cascadia Code','JetBrains Mono',monospace;font-size:12px;line-height:1.5;background:${ctx.theme.dark ? '#0d1117' : '#f6f8fa'};color:${ctx.theme.dark ? '#e6edf3' : '#1f2328'};outline:none;`;
  editorTextarea.spellcheck = false;
  editorTextarea.addEventListener('input', () => { customSparql = editorTextarea.value; });
  editorTextarea.addEventListener('keydown', e => {
    if (e.key === 'Tab') { e.preventDefault(); const s = editorTextarea.selectionStart; editorTextarea.setRangeText('  ', s, s, 'end'); }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') runCustomSparql();
  });
  editorPanel.appendChild(editorTextarea);

  const editorHint = document.createElement('div');
  editorHint.style.cssText = `padding:3px 12px;font-size:11px;opacity:.5;`;
  editorHint.textContent = 'Ctrl/⌘+Enter to run · Tab to indent · rows must have ?coord (WKT Point) to appear on map';
  editorPanel.appendChild(editorHint);

  ctx.mount.appendChild(editorPanel);

  // Main area: map + table
  const mainArea = document.createElement('div');
  mainArea.style.cssText = 'display:flex;flex:1;overflow:hidden;';

  // Map pane
  const mapPane = document.createElement('div');
  mapPane.style.cssText = 'flex:1.3;min-width:0;position:relative;';
  const mapDiv = document.createElement('div');
  mapDiv.style.cssText = 'width:100%;height:100%;';
  mapPane.appendChild(mapDiv);

  // Status overlay
  const statusOverlay = document.createElement('div');
  statusOverlay.style.cssText = `position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);background:${c.background}cc;padding:16px 24px;border-radius:10px;text-align:center;font-size:14px;pointer-events:none;z-index:1000;`;
  statusOverlay.textContent = 'Loading…';
  mapPane.appendChild(statusOverlay);

  // Right pane: filter + table
  const rightPane = document.createElement('div');
  rightPane.style.cssText = `width:300px;min-width:220px;display:flex;flex-direction:column;border-left:1px solid ${c.grid};flex-shrink:0;`;

  const filterRow = document.createElement('div');
  filterRow.style.cssText = `padding:7px 8px;border-bottom:1px solid ${c.grid};display:flex;align-items:center;gap:6px;flex-shrink:0;`;

  const filterInput = document.createElement('input');
  filterInput.placeholder = 'Filter…';
  filterInput.style.cssText = `flex:1;padding:5px 8px;border-radius:6px;border:1px solid ${c.grid};background:${c.background};color:${c.text};font-size:12px;outline:none;`;
  filterInput.addEventListener('input', () => { filterText = filterInput.value.toLowerCase(); renderTable(); });
  filterRow.appendChild(filterInput);

  const countBadge = document.createElement('span');
  countBadge.style.cssText = `font-size:11px;opacity:.6;white-space:nowrap;`;
  filterRow.appendChild(countBadge);

  rightPane.appendChild(filterRow);

  const tableWrap = document.createElement('div');
  tableWrap.style.cssText = 'flex:1;overflow-y:auto;overflow-x:hidden;';
  rightPane.appendChild(tableWrap);

  mainArea.appendChild(mapPane);
  mainArea.appendChild(rightPane);
  ctx.mount.appendChild(mainArea);

  // ── Leaflet ─────────────────────────────────────────────────────────────────
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css';
  document.head.appendChild(link);

  const L = (await import('https://esm.sh/leaflet@1.9.4')).default;
  L.Icon.Default.mergeOptions({
    iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
    iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
    shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
  });

  leafletMap = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView([20, 10], 2);
  const tiles = L.tileLayer(ctx.map.tileUrl('dataviz'), { attribution: ctx.map.attributionFor('dataviz'), maxZoom: ctx.map.maxZoom }).addTo(leafletMap);

  ctx.onThemeChange(() => tiles.setUrl(ctx.map.tileUrl('dataviz')));

  const ro = new ResizeObserver(() => leafletMap.invalidateSize());
  ro.observe(mapPane);
  ctx.onCleanup(() => ro.disconnect());

  const mcLink = document.createElement('link');
  mcLink.rel = 'stylesheet';
  mcLink.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.css';
  document.head.appendChild(mcLink);
  const mcLink2 = document.createElement('link');
  mcLink2.rel = 'stylesheet';
  mcLink2.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.Default.css';
  document.head.appendChild(mcLink2);
  await import('https://esm.sh/leaflet.markercluster@1');

  // ── Helpers ──────────────────────────────────────────────────────────────────
  function updateTabButtons() {
    btnGroup.querySelectorAll('button').forEach(btn => {
      const q = QUESTIONS.find(q => q.id === btn.dataset.qid);
      const active = btn.dataset.qid === activeId;
      btn.style.background = active ? q.color : c.background;
      btn.style.color = active ? '#fff' : c.text;
      btn.style.borderColor = active ? q.color : c.grid;
    });
  }

  function toggleEditor() {
    editorOpen = !editorOpen;
    editorPanel.style.display = editorOpen ? 'flex' : 'none';
    editorToggle.style.background = editorOpen ? c.accent : 'transparent';
    editorToggle.style.color = editorOpen ? '#fff' : c.accent;
    ctx.setState({ editorOpen });
    if (editorOpen) {
      const q = QUESTIONS.find(q => q.id === activeId);
      if (!customSparql) { editorTextarea.value = q.sparql; customSparql = q.sparql; }
      setTimeout(() => leafletMap.invalidateSize(), 50);
    } else {
      setTimeout(() => leafletMap.invalidateSize(), 50);
    }
  }

  function renderTable() {
    const q = QUESTIONS.find(q => q.id === activeId);
    const filtered = currentRows.filter(r => {
      if (!filterText) return true;
      return r.cells.some(c => String(c).toLowerCase().includes(filterText));
    });
    countBadge.textContent = filtered.length + ' / ' + currentRows.length;

    let html = `<table style="width:100%;border-collapse:collapse;font-size:11px;">`;
    html += `<thead><tr>`;
    q.columns.forEach(col => {
      html += `<th style="padding:5px 6px;text-align:left;position:sticky;top:0;background:${c.background};border-bottom:1px solid ${c.grid};opacity:.7;font-weight:600;">${col}</th>`;
    });
    html += `</tr></thead><tbody>`;

    filtered.forEach((r, i) => {
      const bg = i % 2 === 0 ? 'transparent' : (ctx.theme.dark ? 'rgba(255,255,255,.03)' : 'rgba(0,0,0,.02)');
      html += `<tr data-idx="${r.idx}" style="cursor:${r.ll ? 'pointer' : 'default'};background:${bg};" class="trow">`;
      r.cells.forEach(cell => {
        html += `<td style="padding:5px 6px;border-bottom:1px solid ${c.grid}20;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:120px;" title="${cell}">${cell}</td>`;
      });
      html += `</tr>`;
    });
    html += `</tbody></table>`;
    tableWrap.innerHTML = html;

    tableWrap.querySelectorAll('.trow').forEach(tr => {
      tr.addEventListener('mouseenter', () => { tr.style.background = c.accent + '22'; });
      tr.addEventListener('mouseleave', () => { const i = Number(tr.dataset.idx); tr.style.background = i % 2 === 0 ? 'transparent' : (ctx.theme.dark ? 'rgba(255,255,255,.03)' : 'rgba(0,0,0,.02)'); });
      tr.addEventListener('click', () => {
        const r = currentRows[Number(tr.dataset.idx)];
        if (r?.ll) leafletMap.setView(r.ll, 8);
      });
    });
  }

  function setStatus(msg) {
    statusOverlay.style.display = msg ? 'block' : 'none';
    statusOverlay.textContent = msg || '';
  }

  async function runQuery(sparql) {
    setStatus('Running query…');
    tableWrap.innerHTML = '';
    countBadge.textContent = '';
    if (markerLayer) { leafletMap.removeLayer(markerLayer); markerLayer = null; }

    const res = await ctx.data.http({
      url: 'https://query.wikidata.org/sparql',
      method: 'POST',
      body: sparql,
      headers: { 'content-type': 'application/sparql-query', accept: 'application/sparql-results+json' },
      timeoutMs: 30000,
      cacheSeconds: 300,
    });

    if (res.status !== 200) {
      setStatus('Error ' + res.status + ': ' + (res.text || 'Query failed'));
      return;
    }

    const bindings = res.data?.results?.bindings || [];
    if (!bindings.length) { setStatus('No results returned'); return; }

    const q = QUESTIONS.find(q => q.id === activeId);

    // Deduplicate by item
    const seen = new Set();
    const deduped = bindings.filter(r => {
      const id = r.item?.value || JSON.stringify(r);
      if (seen.has(id)) return false;
      seen.add(id); return true;
    });

    // Parse rows
    const color = q ? q.color : c.accent;
    currentRows = deduped.map((r, idx) => {
      const ll = r.coord ? latLng(r.coord.value) : null;
      const cells = q ? q.row(r) : Object.values(r).map(v => v?.value || '—');
      return { idx, ll, cells, label: cells[0] };
    });

    // Build markers
    const group = L.markerClusterGroup({ maxClusterRadius: 40 });
    const icon = (col) => L.divIcon({
      html: `<div style="width:10px;height:10px;border-radius:50%;background:${col};border:2px solid #fff;box-shadow:0 1px 3px rgba(0,0,0,.5);"></div>`,
      className: '', iconSize: [10, 10], iconAnchor: [5, 5],
    });

    currentRows.forEach(r => {
      if (!r.ll) return;
      const marker = L.marker(r.ll, { icon: icon(color) });
      marker.bindPopup(`<div style="font-size:12px;min-width:140px;"><strong>${r.cells[0]}</strong><br/>${r.cells.slice(1).map((v, i) => `<span style="opacity:.7">${q?.columns[i + 1] || ''}: </span>${v}`).join('<br/>')}</div>`);
      group.addLayer(marker);
    });

    leafletMap.addLayer(group);
    markerLayer = group;

    try { if (group.getLayers().length) leafletMap.fitBounds(group.getBounds(), { padding: [30, 30], maxZoom: 8 }); }
    catch (_) {}

    setStatus(null);
    renderTable();
  }

  async function runCustomSparql() {
    const sparql = editorTextarea.value.trim();
    if (!sparql) return;
    customSparql = sparql;
    // Temporarily clear q row parser when running fully custom query — use generic cells
    const q = QUESTIONS.find(q => q.id === activeId);
    await runQuery(sparql);
  }

  function selectQuestion(id) {
    activeId = id;
    const q = QUESTIONS.find(q => q.id === id);
    customSparql = q.sparql;
    if (editorOpen) editorTextarea.value = q.sparql;
    ctx.setState({ questionId: id });
    updateTabButtons();
    runQuery(q.sparql);
    ctx.emit('selection', { question: id });
  }

  // ── Init ─────────────────────────────────────────────────────────────────────
  updateTabButtons();
  const initQ = QUESTIONS.find(q => q.id === activeId);
  customSparql = initQ.sparql;
  if (editorOpen) editorTextarea.value = initQ.sparql;
  await runQuery(initQ.sparql);
}
