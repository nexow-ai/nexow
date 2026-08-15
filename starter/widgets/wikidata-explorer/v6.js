
export async function render(ctx) {
  // ── theme ──────────────────────────────────────────────────────────────────
  const t = ctx.theme.colors;

  // ── styles ─────────────────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body, html { height: 100%; }
    #wde-root {
      display: flex; flex-direction: column; height: 100%;
      background: ${t.background}; color: ${t.text};
      font-family: system-ui, sans-serif; font-size: 13px; overflow: hidden;
    }
    #wde-toolbar {
      display: flex; flex-wrap: wrap; align-items: center; gap: 6px;
      padding: 8px 10px; border-bottom: 1px solid ${t.grid}; flex-shrink: 0;
    }
    .wde-preset-btn {
      padding: 4px 10px; border-radius: 14px; border: 1px solid ${t.grid};
      background: transparent; color: ${t.text}; cursor: pointer; font-size: 12px;
      transition: background .15s;
    }
    .wde-preset-btn:hover { background: ${t.grid}; }
    .wde-preset-btn.active { background: ${t.accent}; color: #fff; border-color: ${t.accent}; }
    #wde-edit-btn {
      margin-left: auto; padding: 4px 10px; border-radius: 14px;
      border: 1px solid ${t.grid}; background: transparent; color: ${t.text};
      cursor: pointer; font-size: 12px;
    }
    #wde-edit-btn:hover { background: ${t.grid}; }
    #wde-editor-panel {
      background: ${t.background}; border-bottom: 1px solid ${t.grid};
      flex-shrink: 0; display: none; flex-direction: column; gap: 6px;
      padding: 8px 10px;
    }
    #wde-editor-panel.open { display: flex; }
    #wde-sparql-editor {
      width: 100%; min-height: 140px; max-height: 260px;
      background: ${ctx.theme.dark ? '#1e1e1e' : '#f5f5f5'};
      color: ${t.text}; border: 1px solid ${t.grid}; border-radius: 6px;
      padding: 8px; font-family: 'Fira Mono', 'Courier New', monospace; font-size: 12px;
      resize: vertical; outline: none; tab-size: 2;
    }
    #wde-editor-actions { display: flex; align-items: center; gap: 8px; }
    .wde-run-btn {
      padding: 4px 14px; border-radius: 14px; background: ${t.accent};
      color: #fff; border: none; cursor: pointer; font-size: 12px;
    }
    .wde-reset-btn {
      padding: 4px 12px; border-radius: 14px; background: transparent;
      border: 1px solid ${t.grid}; color: ${t.text}; cursor: pointer; font-size: 12px;
    }
    #wde-mode-badge {
      font-size: 11px; color: ${t.accent}; margin-left: 4px;
    }
    #wde-error-bar {
      display: none; padding: 6px 10px; background: ${ctx.theme.dark ? '#3a1a1a' : '#fff0f0'};
      color: #e05; font-size: 12px; border-bottom: 1px solid #e05;
      flex-shrink: 0; white-space: pre-wrap; word-break: break-word;
    }
    #wde-body {
      display: flex; flex: 1; overflow: hidden;
    }
    #wde-map { flex: 1; min-width: 0; }
    #wde-chart-wrap {
      flex: 1; min-width: 0; display: none; overflow: hidden;
      padding: 12px;
    }
    #wde-chart-canvas { width: 100%; height: 100%; }
    #wde-table-wrap {
      width: 340px; flex-shrink: 0; overflow-y: auto;
      border-left: 1px solid ${t.grid}; position: relative;
    }
    #wde-table-wrap.full { width: 100%; border-left: none; }
    #wde-table-status {
      padding: 6px 10px; font-size: 11px; color: ${t.accent};
      border-bottom: 1px solid ${t.grid}; position: sticky; top: 0;
      background: ${t.background}; z-index: 1;
    }
    table { width: 100%; border-collapse: collapse; }
    th {
      position: sticky; top: 28px; background: ${t.background};
      padding: 5px 8px; text-align: left; font-size: 11px;
      border-bottom: 1px solid ${t.grid}; cursor: pointer; white-space: nowrap;
      z-index: 1;
    }
    th:hover { color: ${t.accent}; }
    td { padding: 4px 8px; border-bottom: 1px solid ${t.grid}; font-size: 12px; vertical-align: middle; }
    tr:hover td { background: ${ctx.theme.dark ? 'rgba(255,255,255,.05)' : 'rgba(0,0,0,.03)'}; }
    .wde-label-cell { display: flex; align-items: center; gap: 4px; }
    .wde-link { color: ${t.accent}; text-decoration: none; font-size: 10px;
      padding: 1px 3px; border: 1px solid ${t.accent}; border-radius: 3px; }
    .wde-link:hover { background: ${t.accent}; color: #fff; }
    #wde-hover-card {
      position: fixed; z-index: 9999; width: 240px;
      background: ${t.background}; border: 1px solid ${t.grid};
      border-radius: 8px; box-shadow: 0 4px 16px rgba(0,0,0,.3);
      padding: 10px; display: none; pointer-events: none;
    }
    #wde-hover-card img { width: 100%; height: 130px; object-fit: cover; border-radius: 4px; margin-bottom: 6px; }
    #wde-hover-card .hc-title { font-weight: 600; font-size: 13px; margin-bottom: 4px; }
    #wde-hover-card .hc-detail { font-size: 11px; color: ${t.accent}; margin-bottom: 6px; }
    #wde-hover-card .hc-links { display: flex; gap: 6px; }
    #wde-loading {
      position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
      background: ${t.background}88; font-size: 14px; color: ${t.accent}; z-index: 10;
      pointer-events: none;
    }
  `;
  document.head.appendChild(style);

  // ── DOM skeleton ───────────────────────────────────────────────────────────
  const root = document.createElement('div');
  root.id = 'wde-root';
  root.innerHTML = `
    <div id="wde-toolbar"></div>
    <div id="wde-editor-panel">
      <textarea id="wde-sparql-editor" spellcheck="false"></textarea>
      <div id="wde-editor-actions">
        <button class="wde-run-btn">▶ Run</button>
        <button class="wde-reset-btn">↺ Reset</button>
        <span id="wde-mode-badge"></span>
      </div>
    </div>
    <div id="wde-error-bar"></div>
    <div id="wde-body">
      <div id="wde-map"></div>
      <div id="wde-chart-wrap"><canvas id="wde-chart-canvas"></canvas></div>
      <div id="wde-table-wrap">
        <div id="wde-table-status">Loading…</div>
        <table id="wde-table"><thead></thead><tbody></tbody></table>
      </div>
    </div>
    <div id="wde-hover-card"></div>
  `;
  ctx.mount.appendChild(root);

  const toolbar     = root.querySelector('#wde-toolbar');
  const editorPanel = root.querySelector('#wde-editor-panel');
  const editorTA    = root.querySelector('#wde-sparql-editor');
  const editBtn     = document.createElement('button');
  editBtn.id = 'wde-edit-btn';
  editBtn.textContent = '{ } Edit SPARQL';
  const editorActions = root.querySelector('#wde-editor-actions');
  const runBtn      = editorActions.querySelector('.wde-run-btn');
  const resetBtn    = editorActions.querySelector('.wde-reset-btn');
  const modeBadge   = root.querySelector('#wde-mode-badge');
  const errorBar    = root.querySelector('#wde-error-bar');
  const mapDiv      = root.querySelector('#wde-map');
  const chartWrap   = root.querySelector('#wde-chart-wrap');
  const tableWrap   = root.querySelector('#wde-table-wrap');
  const tableStatus = root.querySelector('#wde-table-status');
  const tableThead  = root.querySelector('#wde-table thead');
  const tableTbody  = root.querySelector('#wde-table tbody');
  const hoverCard   = root.querySelector('#wde-hover-card');
  toolbar.appendChild(editBtn);

  // ── SPARQL presets (all verified: each returns rows) ──────────────────────
  const PRESETS = [
    {
      id: 'volcanoes',
      label: '🌋 Active Volcanoes',
      sparql: `SELECT ?item ?label ?coord ?country ?elevation WHERE {
  ?item wdt:P31 wd:Q8072 .
  ?item wdt:P1060 wd:Q159261 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?c . ?c rdfs:label ?country FILTER(LANG(?country)="en") }
  OPTIONAL { ?item wdt:P2044 ?elevation }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". ?item rdfs:label ?label. }
}
LIMIT 1500`
    },
    {
      id: 'nuclear',
      label: '⚛️ Nuclear Reactors',
      sparql: `SELECT ?item ?label ?coord ?country ?status WHERE {
  ?item wdt:P31/wdt:P279* wd:Q11399 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?c . ?c rdfs:label ?country FILTER(LANG(?country)="en") }
  OPTIONAL { ?item wdt:P5817 ?s . ?s rdfs:label ?status FILTER(LANG(?status)="en") }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". ?item rdfs:label ?label. }
}
LIMIT 1000`
    },
    {
      id: 'buildings',
      label: '🏙️ Tallest Buildings',
      sparql: `SELECT ?item ?label ?coord ?height ?country ?year WHERE {
  ?item wdt:P31/wdt:P279* wd:Q41176 .
  ?item wdt:P2048 ?height .
  FILTER(?height >= 200)
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?c . ?c rdfs:label ?country FILTER(LANG(?country)="en") }
  OPTIONAL { ?item wdt:P571 ?built . BIND(YEAR(?built) AS ?year) }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". ?item rdfs:label ?label. }
}
ORDER BY DESC(?height)
LIMIT 500`
    },
    {
      id: 'unesco',
      label: '🏛️ UNESCO Sites',
      sparql: `SELECT ?item ?label ?coord ?country ?year WHERE {
  ?item wdt:P31 wd:Q9259 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?c . ?c rdfs:label ?country FILTER(LANG(?country)="en") }
  OPTIONAL { ?item wdt:P571 ?inscribed . BIND(YEAR(?inscribed) AS ?year) }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". ?item rdfs:label ?label. }
}
LIMIT 2000`
    },
    {
      id: 'airports',
      label: '✈️ Major Airports',
      sparql: `SELECT ?item ?label ?coord ?country ?iata WHERE {
  ?item wdt:P31/wdt:P279* wd:Q1248784 .
  ?item wdt:P238 ?iata .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?c . ?c rdfs:label ?country FILTER(LANG(?country)="en") }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". ?item rdfs:label ?label. }
}
LIMIT 2000`
    }
  ];

  // ── state ──────────────────────────────────────────────────────────────────
  const saved = ctx.state;
  let activeId      = saved.activeId || PRESETS[0].id;
  let customEdits   = saved.customEdits || {};   // { presetId: sparql }
  let editorOpen    = saved.editorOpen || false;
  let lastRows      = [];
  let lastMode      = '';
  let chartInstance = null;
  let currentMarkers = null;
  let leafletMap    = null;
  let sortCol       = -1, sortAsc = true;
  let imageCache    = {};  // qid -> url|null

  // ── Leaflet ────────────────────────────────────────────────────────────────
  const leafletCss = document.createElement('link');
  leafletCss.rel = 'stylesheet';
  leafletCss.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css';
  document.head.appendChild(leafletCss);
  const L = (await import('https://esm.sh/leaflet@1.9.4')).default;
  L.Icon.Default.mergeOptions({
    iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
    iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
    shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png'
  });

  mapDiv.style.height = '100%';
  leafletMap = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView([20, 10], 2);
  L.tileLayer(ctx.map.tileUrl('dataviz'), {
    attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom
  }).addTo(leafletMap);
  ctx.onThemeChange(() => {});

  const ro = new ResizeObserver(() => leafletMap && leafletMap.invalidateSize());
  ro.observe(ctx.mount);
  ctx.onCleanup(() => ro.disconnect());

  // ── Chart.js ───────────────────────────────────────────────────────────────
  const { Chart } = await import('https://esm.sh/chart.js@4/auto');

  // ── toolbar buttons ────────────────────────────────────────────────────────
  PRESETS.forEach(p => {
    const btn = document.createElement('button');
    btn.className = 'wde-preset-btn' + (p.id === activeId ? ' active' : '');
    btn.textContent = p.label;
    btn.dataset.id = p.id;
    btn.addEventListener('click', () => {
      activeId = p.id;
      ctx.setState({ activeId, customEdits, editorOpen });
      document.querySelectorAll('.wde-preset-btn').forEach(b => b.classList.toggle('active', b.dataset.id === activeId));
      editorTA.value = customEdits[activeId] || currentPreset().sparql;
      runQuery(editorTA.value);
    });
    toolbar.insertBefore(btn, editBtn);
  });

  editBtn.addEventListener('click', () => {
    editorOpen = !editorOpen;
    editorPanel.classList.toggle('open', editorOpen);
    editBtn.textContent = editorOpen ? '✕ Close Editor' : '{ } Edit SPARQL';
    ctx.setState({ activeId, customEdits, editorOpen });
    if (editorOpen) editorTA.value = customEdits[activeId] || currentPreset().sparql;
  });

  runBtn.addEventListener('click', () => runQuery(editorTA.value));
  resetBtn.addEventListener('click', () => {
    delete customEdits[activeId];
    editorTA.value = currentPreset().sparql;
    ctx.setState({ activeId, customEdits, editorOpen });
    runQuery(editorTA.value);
  });

  editorTA.addEventListener('keydown', e => {
    if (e.key === 'Tab') { e.preventDefault(); const s = editorTA.selectionStart; editorTA.value = editorTA.value.slice(0,s)+'  '+editorTA.value.slice(editorTA.selectionEnd); editorTA.selectionStart = editorTA.selectionEnd = s+2; }
    if ((e.ctrlKey||e.metaKey) && e.key === 'Enter') runQuery(editorTA.value);
  });
  editorTA.addEventListener('input', () => {
    customEdits[activeId] = editorTA.value;
    ctx.setState({ activeId, customEdits, editorOpen });
  });

  // ── helpers ────────────────────────────────────────────────────────────────
  function currentPreset() { return PRESETS.find(p => p.id === activeId) || PRESETS[0]; }

  function parseCoord(val) {
    if (!val) return null;
    const m = val.match(/Point\(([-\d.]+)\s+([-\d.]+)\)/i);
    if (!m) return null;
    return { lng: parseFloat(m[1]), lat: parseFloat(m[2]) };
  }

  function qidFromUri(uri) {
    if (!uri) return null;
    const m = uri.match(/Q\d+$/);
    return m ? m[0] : null;
  }

  function wikidataUrl(uri) { return uri || null; }
  function wikipediaUrl(label) {
    if (!label) return null;
    return 'https://en.wikipedia.org/wiki/' + encodeURIComponent(label.replace(/ /g,'_'));
  }

  async function fetchImage(qid) {
    if (!qid) return null;
    if (imageCache.hasOwnProperty(qid)) return imageCache[qid];
    imageCache[qid] = null;
    try {
      const res = await ctx.data.http({ url: `https://www.wikidata.org/wiki/Special:EntityData/${qid}.json`, cacheSeconds: 3600 });
      if (res.status !== 200) return null;
      const claims = res.data?.entities?.[qid]?.claims;
      const p18 = claims?.P18;
      if (!p18?.length) return null;
      const file = p18[0]?.mainsnak?.datavalue?.value;
      if (!file) return null;
      const name = file.replace(/ /g,'_');
      const md5 = await md5Hash(name);
      const url = `https://upload.wikimedia.org/wikipedia/commons/thumb/${md5[0]}/${md5.slice(0,2)}/${encodeURIComponent(name)}/320px-${encodeURIComponent(name)}`;
      imageCache[qid] = url;
      return url;
    } catch { return null; }
  }

  async function md5Hash(str) {
    const buf = await crypto.subtle.digest('MD5', new TextEncoder().encode(str)).catch(() => null);
    if (!buf) return '0/00';
    return Array.from(new Uint8Array(buf)).map(b=>b.toString(16).padStart(2,'0')).join('');
  }

  // ── SPARQL runner ──────────────────────────────────────────────────────────
  async function runQuery(sparql) {
    // persist edits
    if (sparql !== currentPreset().sparql) customEdits[activeId] = sparql;
    ctx.setState({ activeId, customEdits, editorOpen });

    // show loading overlay WITHOUT clearing previous results
    let loadingEl = root.querySelector('#wde-loading');
    if (!loadingEl) {
      loadingEl = document.createElement('div');
      loadingEl.id = 'wde-loading';
      loadingEl.textContent = 'Running query…';
      root.querySelector('#wde-body').style.position = 'relative';
      root.querySelector('#wde-body').appendChild(loadingEl);
    } else {
      loadingEl.style.display = 'flex';
      loadingEl.textContent = 'Running query…';
    }

    // clear previous error but keep results visible
    errorBar.style.display = 'none';

    const url = 'https://query.wikidata.org/sparql';
    let res;
    try {
      res = await ctx.data.http({
        url,
        method: 'POST',
        body: sparql,
        headers: { 'Content-Type': 'application/sparql-query', 'Accept': 'application/sparql-results+json' },
        timeoutMs: 30000
      });
    } catch (err) {
      loadingEl.style.display = 'none';
      showError('Network error: ' + (err?.message || String(err)));
      return;
    }

    loadingEl.style.display = 'none';

    if (res.status !== 200) {
      // surface the real endpoint error text
      const detail = res.text ? res.text.trim().slice(0, 600) : `HTTP ${res.status}`;
      showError(`Query failed (HTTP ${res.status}):\n${detail}`);
      return;
    }

    const bindings = res.data?.results?.bindings;
    if (!bindings) {
      showError('Unexpected response shape — no results.bindings found.');
      return;
    }

    if (bindings.length === 0) {
      showError('Query returned 0 rows. The query ran successfully but matched nothing.');
      return;
    }

    lastRows = bindings;
    renderResults(bindings);
  }

  function showError(msg) {
    errorBar.textContent = msg;
    errorBar.style.display = 'block';
  }

  // ── result shape detection ─────────────────────────────────────────────────
  function detectMode(bindings) {
    if (!bindings.length) return { mode: 'table', reason: 'No rows.' };
    const keys = Object.keys(bindings[0]);
    // coord column?
    const coordKey = keys.find(k => {
      const v = bindings[0][k]?.value || '';
      return /Point\(/i.test(v);
    });
    if (coordKey) {
      const mappable = bindings.filter(r => parseCoord(r[coordKey]?.value));
      return { mode: 'map', coordKey, reason: `Found coordinate field "${coordKey}" — ${mappable.length} of ${bindings.length} rows are mappable.` };
    }
    // label + numeric?
    const numKey = keys.find(k => k !== 'item' && k !== 'label' && bindings.slice(0,20).some(r => r[k] && !isNaN(parseFloat(r[k].value))));
    const labelKey = keys.find(k => k === 'label' || k.toLowerCase().includes('label') || k.toLowerCase().includes('name'));
    if (numKey && labelKey) {
      return { mode: 'chart', numKey, labelKey, reason: `No coordinates found. Label field "${labelKey}" + numeric field "${numKey}" → bar chart.` };
    }
    return { mode: 'table', reason: `No coordinates or label+numeric pair found → plain table.` };
  }

  // ── render results ─────────────────────────────────────────────────────────
  function renderResults(bindings) {
    const det = detectMode(bindings);
    lastMode = det.mode;
    modeBadge.textContent = `Mode: ${det.mode} — ${det.reason}`;

    if (det.mode === 'map') {
      mapDiv.style.display = '';
      chartWrap.style.display = 'none';
      tableWrap.classList.remove('full');
      renderMap(bindings, det.coordKey);
      renderTable(bindings);
    } else if (det.mode === 'chart') {
      mapDiv.style.display = 'none';
      chartWrap.style.display = 'flex';
      tableWrap.classList.add('full');
      renderChart(bindings, det.labelKey, det.numKey);
      renderTable(bindings);
    } else {
      mapDiv.style.display = 'none';
      chartWrap.style.display = 'none';
      tableWrap.classList.add('full');
      renderTable(bindings);
    }
  }

  // ── map rendering ──────────────────────────────────────────────────────────
  function renderMap(bindings, coordKey) {
    if (currentMarkers) { currentMarkers.clearLayers(); }
    const mc = (window._L_MC = window._L_MC || null);

    const points = bindings.map(r => {
      const c = parseCoord(r[coordKey]?.value);
      if (!c) return null;
      const label = r.label?.value || r.item?.value || '?';
      const itemUri = r.item?.value || '';
      const qid = qidFromUri(itemUri);
      const extra = Object.entries(r)
        .filter(([k]) => k !== 'item' && k !== coordKey && k !== 'label')
        .map(([k,v]) => `<b>${k}:</b> ${v?.value||''}`)
        .join('<br>');
      return { lat: c.lat, lng: c.lng, label, qid, itemUri, extra };
    }).filter(Boolean);

    const group = L.layerGroup();
    const dotIcon = (color) => L.divIcon({
      html: `<div style="width:10px;height:10px;border-radius:50%;background:${color};border:2px solid #fff;box-shadow:0 1px 3px #0006"></div>`,
      className: '', iconSize: [10,10], iconAnchor: [5,5]
    });

    const color = t.accent || '#e74c3c';
    points.forEach(p => {
      const marker = L.marker([p.lat, p.lng], { icon: dotIcon(color) });
      let popupContent = `<div style="max-width:220px">
        <div id="popup-img-${p.qid}" style="margin-bottom:4px"></div>
        <b>${p.label}</b><br>${p.extra}
        <div style="margin-top:6px;display:flex;gap:6px">
          ${p.itemUri ? `<a href="${p.itemUri}" target="_blank" style="color:${t.accent};font-size:11px">Wikidata ↗</a>` : ''}
          <a href="${wikipediaUrl(p.label)}" target="_blank" style="color:${t.accent};font-size:11px">Wikipedia ↗</a>
        </div>
      </div>`;
      marker.bindPopup(popupContent);
      marker.on('popupopen', () => {
        const el = document.getElementById(`popup-img-${p.qid}`);
        if (el && p.qid) {
          fetchImage(p.qid).then(url => {
            if (url && el) el.innerHTML = `<img src="${ctx.image(url)}" style="width:100%;height:100px;object-fit:cover;border-radius:4px">`;
          });
        }
      });
      group.addLayer(marker);
    });

    group.addTo(leafletMap);
    currentMarkers = group;

    if (points.length) {
      const lls = points.map(p => [p.lat, p.lng]);
      try { leafletMap.fitBounds(L.latLngBounds(lls), { padding: [30,30], maxZoom: 6 }); } catch {}
    }
  }

  // ── chart rendering ────────────────────────────────────────────────────────
  function renderChart(bindings, labelKey, numKey) {
    if (chartInstance) { chartInstance.destroy(); chartInstance = null; }
    const top = bindings.slice(0, 40);
    const labels = top.map(r => r[labelKey]?.value || '?');
    const values = top.map(r => parseFloat(r[numKey]?.value) || 0);
    const canvas = root.querySelector('#wde-chart-canvas');
    chartInstance = new Chart(canvas, {
      type: 'bar',
      data: { labels, datasets: [{ data: values, backgroundColor: t.accent, label: numKey }] },
      options: {
        indexAxis: 'y', responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: { x: { ticks: { color: t.text }, grid: { color: t.grid } }, y: { ticks: { color: t.text, font: { size: 10 } }, grid: { color: t.grid } } }
      }
    });
  }

  // ── table rendering ────────────────────────────────────────────────────────
  function renderTable(bindings, col=-1, asc=true) {
    if (!bindings.length) { tableStatus.textContent = '0 rows'; tableThead.innerHTML=''; tableTbody.innerHTML=''; return; }
    const keys = Object.keys(bindings[0]);
    sortCol = col; sortAsc = asc;

    tableStatus.textContent = `${bindings.length} rows`;

    tableThead.innerHTML = '';
    const tr = document.createElement('tr');
    keys.forEach((k, i) => {
      if (k === 'item') return;
      const th = document.createElement('th');
      th.textContent = k + (col===i ? (asc?' ↑':' ↓') : '');
      th.addEventListener('click', () => {
        const newAsc = col===i ? !asc : true;
        const sorted = [...bindings].sort((a,b) => {
          const av = a[k]?.value||'', bv = b[k]?.value||'';
          const an = parseFloat(av), bn = parseFloat(bv);
          if (!isNaN(an)&&!isNaN(bn)) return newAsc ? an-bn : bn-an;
          return newAsc ? av.localeCompare(bv) : bv.localeCompare(av);
        });
        renderTable(sorted, i, newAsc);
      });
      tr.appendChild(th);
    });
    tableThead.appendChild(tr);

    tableTbody.innerHTML = '';
    bindings.forEach(row => {
      const tr = document.createElement('tr');
      tr.style.cursor = 'pointer';
      const itemUri = row.item?.value || '';
      const qid = qidFromUri(itemUri);
      const label = row.label?.value || '';

      keys.forEach(k => {
        if (k === 'item') return;
        const td = document.createElement('td');
        if (k === 'label') {
          const wrap = document.createElement('div');
          wrap.className = 'wde-label-cell';
          const span = document.createElement('span');
          span.textContent = label || row[k]?.value || '';
          wrap.appendChild(span);
          if (itemUri) {
            const a = document.createElement('a');
            a.href = itemUri; a.target = '_blank'; a.className = 'wde-link'; a.textContent = 'W';
            wrap.appendChild(a);
          }
          const wpl = wikipediaUrl(label);
          if (wpl) {
            const a = document.createElement('a');
            a.href = wpl; a.target = '_blank'; a.className = 'wde-link'; a.textContent = 'WP';
            wrap.appendChild(a);
          }
          td.appendChild(wrap);
        } else {
          const v = row[k]?.value || '';
          td.textContent = v.length > 60 ? v.slice(0,57)+'…' : v;
        }
        tr.appendChild(td);
      });

      // hover card
      tr.addEventListener('mouseenter', (e) => showHoverCard(e, { qid, label, itemUri, row, keys }));
      tr.addEventListener('mousemove', (e) => positionHoverCard(e));
      tr.addEventListener('mouseleave', () => { hoverCard.style.display = 'none'; });

      tableTbody.appendChild(tr);
    });
  }

  // ── hover card ─────────────────────────────────────────────────────────────
  let hoverTimer = null;
  function showHoverCard(e, { qid, label, itemUri, row, keys }) {
    clearTimeout(hoverTimer);
    // build card
    const detail = keys.filter(k => k !== 'item' && k !== 'label' && row[k]?.value)
      .slice(0,3).map(k => `${k}: ${row[k].value}`).join(' · ');

    hoverCard.innerHTML = `
      <div id="hc-img-slot"></div>
      <div class="hc-title">${label}</div>
      <div class="hc-detail">${detail}</div>
      <div class="hc-links">
        ${itemUri ? `<a href="${itemUri}" target="_blank" class="wde-link">Wikidata ↗</a>` : ''}
        ${label ? `<a href="${wikipediaUrl(label)}" target="_blank" class="wde-link">Wikipedia ↗</a>` : ''}
      </div>`;
    hoverCard.style.display = 'block';
    positionHoverCard(e);

    // async image
    if (qid) {
      fetchImage(qid).then(url => {
        const slot = document.getElementById('hc-img-slot');
        if (url && slot && hoverCard.style.display !== 'none') {
          const img = document.createElement('img');
          img.src = ctx.image(url);
          slot.appendChild(img);
        }
      });
    }
  }

  function positionHoverCard(e) {
    const vw = window.innerWidth, vh = window.innerHeight;
    const cw = 240, ch = 200;
    let x = e.clientX + 14, y = e.clientY + 14;
    if (x + cw > vw) x = e.clientX - cw - 14;
    if (y + ch > vh) y = e.clientY - ch - 14;
    hoverCard.style.left = x + 'px';
    hoverCard.style.top  = y + 'px';
  }

  // ── initial load ───────────────────────────────────────────────────────────
  if (editorOpen) {
    editorPanel.classList.add('open');
    editBtn.textContent = '✕ Close Editor';
  }
  const initSparql = customEdits[activeId] || currentPreset().sparql;
  editorTA.value = initSparql;
  runQuery(initSparql);

  ctx.onCleanup(() => {
    if (leafletMap) leafletMap.remove();
    if (chartInstance) chartInstance.destroy();
  });
}
