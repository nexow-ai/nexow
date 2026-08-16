
import { get_venue_doc } from './venue_doc.js'; // not real, just a reminder — using wikidata SPARQL directly

export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── QUESTIONS ────────────────────────────────────────────────────────────────
  const QUESTIONS = [
    {
      id: 'volcanoes', label: '🌋 Active Volcanoes',
      sparql: `SELECT ?item ?label ?coord ?elevation WHERE {
  ?item wdt:P31/wdt:P279* wd:Q8072 ;
        wdt:P140 wd:Q10856 .
  OPTIONAL { ?item wdt:P625 ?coord . }
  OPTIONAL { ?item wdt:P2044 ?elevation . }
  ?item rdfs:label ?label FILTER(LANG(?label)="en") .
} LIMIT 300`
    },
    {
      id: 'reactors', label: '⚛️ Nuclear Reactors',
      sparql: `SELECT ?item ?label ?coord ?country WHERE {
  ?item wdt:P31/wdt:P279* wd:Q134447 .
  OPTIONAL { ?item wdt:P625 ?coord . }
  OPTIONAL { ?item wdt:P17 ?countryItem .
             ?countryItem rdfs:label ?country FILTER(LANG(?country)="en") . }
  ?item rdfs:label ?label FILTER(LANG(?label)="en") .
} LIMIT 400`
    },
    {
      id: 'buildings', label: '🏙️ Tallest Buildings',
      sparql: `SELECT ?item ?label ?coord ?height ?city WHERE {
  ?item wdt:P31/wdt:P279* wd:Q41176 ;
        wdt:P2048 ?height .
  FILTER(?height >= 200)
  OPTIONAL { ?item wdt:P625 ?coord . }
  OPTIONAL { ?item wdt:P131 ?cityItem .
             ?cityItem rdfs:label ?city FILTER(LANG(?city)="en") . }
  ?item rdfs:label ?label FILTER(LANG(?label)="en") .
} ORDER BY DESC(?height) LIMIT 200`
    },
    {
      id: 'unesco', label: '🏛️ UNESCO Sites',
      sparql: `SELECT ?item ?label ?coord ?year ?country WHERE {
  ?item wdt:P31/wdt:P279* wd:Q9259 .
  OPTIONAL { ?item wdt:P625 ?coord . }
  OPTIONAL { ?item wdt:P571 ?yearVal .
             BIND(YEAR(?yearVal) AS ?year) }
  OPTIONAL { ?item wdt:P17 ?countryItem .
             ?countryItem rdfs:label ?country FILTER(LANG(?country)="en") . }
  ?item rdfs:label ?label FILTER(LANG(?label)="en") .
} LIMIT 400`
    },
    {
      id: 'earthquakes', label: '🌍 Major Earthquakes',
      sparql: `SELECT ?item ?label ?coord ?magnitude ?date WHERE {
  ?item wdt:P31 wd:Q7944 ;
        wdt:P2528 ?magnitude .
  FILTER(?magnitude >= 7.0)
  OPTIONAL { ?item wdt:P625 ?coord . }
  OPTIONAL { ?item wdt:P585 ?date . }
  ?item rdfs:label ?label FILTER(LANG(?label)="en") .
} ORDER BY DESC(?magnitude) LIMIT 200`
    },
    {
      id: 'airports', label: '✈️ Major Airports',
      sparql: `SELECT ?item ?label ?coord ?iata ?country WHERE {
  ?item wdt:P31/wdt:P279* wd:Q1248784 ;
        wdt:P238 ?iata .
  OPTIONAL { ?item wdt:P625 ?coord . }
  OPTIONAL { ?item wdt:P17 ?countryItem .
             ?countryItem rdfs:label ?country FILTER(LANG(?country)="en") . }
  ?item rdfs:label ?label FILTER(LANG(?label)="en") .
} LIMIT 400`
    }
  ];

  // ── STATE ─────────────────────────────────────────────────────────────────────
  let activeIdx = ctx.state.activeIdx ?? 0;
  let editedSparql = ctx.state.editedSparql ?? null;
  let sparqlOpen = false;
  let currentQuery = editedSparql ?? QUESTIONS[activeIdx].sparql;

  // current result data
  let rows = [];
  let mapMarkers = null;
  let leafletMap = null;
  let chart = null;
  let currentMode = null; // 'map' | 'chart' | 'table'
  let modeReason = '';

  // ── DOM SCAFFOLD ──────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};display:flex;flex-direction:column;height:100%;overflow:hidden;box-sizing:border-box;`;

  ctx.mount.innerHTML = `
    <style>
      .wde-toolbar { display:flex;flex-wrap:wrap;gap:6px;padding:8px 10px;background:${colors.background};border-bottom:1px solid ${colors.grid};align-items:center;flex-shrink:0; }
      .wde-qbtn { padding:5px 10px;border-radius:6px;border:1px solid ${colors.grid};background:${colors.background};color:${colors.text};cursor:pointer;font-size:12px;white-space:nowrap;transition:background .15s; }
      .wde-qbtn:hover { background:${colors.grid}; }
      .wde-qbtn.active { background:${colors.accent};color:#fff;border-color:${colors.accent}; }
      .wde-sparql-toggle { margin-left:auto;padding:5px 10px;border-radius:6px;border:1px solid ${colors.grid};background:${colors.background};color:${colors.accent};cursor:pointer;font-size:12px;font-weight:600; }
      .wde-sparql-panel { flex-shrink:0;background:${dark ? '#1a1a2e' : '#f5f5ff'};border-bottom:1px solid ${colors.grid};padding:8px 10px;display:none;flex-direction:column;gap:6px; }
      .wde-sparql-panel.open { display:flex; }
      .wde-sparql-editor { width:100%;height:140px;resize:vertical;font-family:'Courier New',monospace;font-size:12px;background:${dark ? '#0d0d1a' : '#fff'};color:${colors.text};border:1px solid ${colors.grid};border-radius:4px;padding:6px;box-sizing:border-box; }
      .wde-sparql-actions { display:flex;gap:6px;align-items:center; }
      .wde-run-btn { padding:5px 14px;background:${colors.accent};color:#fff;border:none;border-radius:5px;cursor:pointer;font-size:12px;font-weight:600; }
      .wde-reset-btn { padding:5px 10px;background:${colors.background};color:${colors.text};border:1px solid ${colors.grid};border-radius:5px;cursor:pointer;font-size:12px; }
      .wde-hint { font-size:11px;color:${colors.text}88;margin-left:auto; }
      .wde-mode-badge { flex-shrink:0;padding:4px 10px;background:${colors.background};border-bottom:1px solid ${colors.grid};font-size:11px;color:${colors.text}99;display:flex;align-items:center;gap:6px; }
      .wde-mode-badge b { color:${colors.accent}; }
      .wde-body { display:flex;flex:1;min-height:0; }
      .wde-map-pane { flex:1;min-width:0;position:relative; }
      #wde-map { width:100%;height:100%; }
      .wde-right { width:280px;flex-shrink:0;display:flex;flex-direction:column;border-left:1px solid ${colors.grid}; }
      .wde-filter { padding:6px 8px;border-bottom:1px solid ${colors.grid}; }
      .wde-filter input { width:100%;box-sizing:border-box;padding:4px 8px;border:1px solid ${colors.grid};border-radius:4px;background:${colors.background};color:${colors.text};font-size:12px; }
      .wde-table-wrap { flex:1;overflow-y:auto; }
      table.wde-tbl { width:100%;border-collapse:collapse;font-size:11px; }
      table.wde-tbl th { position:sticky;top:0;background:${dark ? '#222' : '#f0f0f0'};padding:5px 6px;text-align:left;z-index:1;border-bottom:1px solid ${colors.grid};color:${colors.text}; }
      table.wde-tbl td { padding:4px 6px;border-bottom:1px solid ${colors.grid}20;color:${colors.text};vertical-align:top; }
      table.wde-tbl tr:hover td { background:${colors.grid}30;cursor:pointer; }
      .wde-status { padding:20px;text-align:center;color:${colors.text}80;font-size:13px; }
      .wde-chart-wrap { flex:1;display:flex;flex-direction:column;min-height:0; }
      #wde-chart-canvas { flex:1;min-height:0; }
      .wde-full-table { flex:1;display:flex;flex-direction:column;min-height:0; }
    </style>

    <div class="wde-toolbar">
      ${QUESTIONS.map((q, i) => `<button class="wde-qbtn${i === activeIdx ? ' active' : ''}" data-idx="${i}">${q.label}</button>`).join('')}
      <button class="wde-sparql-toggle" id="wde-sparql-toggle">{ } SPARQL</button>
    </div>

    <div class="wde-sparql-panel" id="wde-sparql-panel">
      <textarea class="wde-sparql-editor" id="wde-sparql-editor" spellcheck="false"></textarea>
      <div class="wde-sparql-actions">
        <button class="wde-run-btn" id="wde-run-btn">▶ Run</button>
        <button class="wde-reset-btn" id="wde-reset-btn">↺ Reset</button>
        <span class="wde-hint">Rows with <code>?coord</code> → map · <code>?label</code> + number → chart · else → table</span>
      </div>
    </div>

    <div class="wde-mode-badge" id="wde-mode-badge" style="display:none"></div>

    <div class="wde-body" id="wde-body">
      <div class="wde-status" id="wde-status" style="width:100%;text-align:center;padding-top:40px;">Loading…</div>
    </div>
  `;

  // ── ELEMENT REFS ──────────────────────────────────────────────────────────────
  const toolbar = ctx.mount.querySelector('.wde-toolbar');
  const sparqlToggle = ctx.mount.querySelector('#wde-sparql-toggle');
  const sparqlPanel = ctx.mount.querySelector('#wde-sparql-panel');
  const sparqlEditor = ctx.mount.querySelector('#wde-sparql-editor');
  const runBtn = ctx.mount.querySelector('#wde-run-btn');
  const resetBtn = ctx.mount.querySelector('#wde-reset-btn');
  const body = ctx.mount.querySelector('#wde-body');
  const status = ctx.mount.querySelector('#wde-status');
  const modeBadge = ctx.mount.querySelector('#wde-mode-badge');

  sparqlEditor.value = currentQuery;

  // ── SPARQL PANEL TOGGLE ───────────────────────────────────────────────────────
  sparqlToggle.addEventListener('click', () => {
    sparqlOpen = !sparqlOpen;
    sparqlPanel.classList.toggle('open', sparqlOpen);
    sparqlToggle.style.background = sparqlOpen ? colors.accent : colors.background;
    sparqlToggle.style.color = sparqlOpen ? '#fff' : colors.accent;
  });

  sparqlEditor.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); runQuery(); }
    if (e.key === 'Tab') { e.preventDefault(); const s = sparqlEditor.selectionStart; sparqlEditor.value = sparqlEditor.value.slice(0, s) + '  ' + sparqlEditor.value.slice(sparqlEditor.selectionEnd); sparqlEditor.selectionStart = sparqlEditor.selectionEnd = s + 2; }
  });

  runBtn.addEventListener('click', runQuery);
  resetBtn.addEventListener('click', () => {
    const q = QUESTIONS[activeIdx].sparql;
    sparqlEditor.value = q;
    currentQuery = q;
    ctx.setState({ editedSparql: null });
    runQuery();
  });

  // ── QUESTION BUTTONS ──────────────────────────────────────────────────────────
  toolbar.addEventListener('click', e => {
    const btn = e.target.closest('.wde-qbtn');
    if (!btn) return;
    const idx = +btn.dataset.idx;
    if (idx === activeIdx) return;
    activeIdx = idx;
    toolbar.querySelectorAll('.wde-qbtn').forEach((b, i) => b.classList.toggle('active', i === idx));
    currentQuery = QUESTIONS[idx].sparql;
    sparqlEditor.value = currentQuery;
    ctx.setState({ activeIdx: idx, editedSparql: null });
    runQuery();
  });

  // ── LEAFLET SETUP ─────────────────────────────────────────────────────────────
  async function ensureLeaflet() {
    if (window.__leafletLoaded) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css';
    document.head.appendChild(link);
    const mcLink = document.createElement('link');
    mcLink.rel = 'stylesheet';
    mcLink.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.css';
    document.head.appendChild(mcLink);
    const mcLink2 = document.createElement('link');
    mcLink2.rel = 'stylesheet';
    mcLink2.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.Default.css';
    document.head.appendChild(mcLink2);
    window.__leafletLoaded = true;
  }

  // ── PARSE WIKIDATA COORD ──────────────────────────────────────────────────────
  function parseCoord(val) {
    if (!val) return null;
    const m = String(val).match(/Point\(([+-]?\d+\.?\d*)\s+([+-]?\d+\.?\d*)\)/);
    if (m) return { lat: +m[2], lng: +m[1] };
    return null;
  }

  // ── DETECT RESULT MODE ────────────────────────────────────────────────────────
  function detectMode(results) {
    if (!results.length) return { mode: 'table', reason: 'No results returned.' };

    const vars = Object.keys(results[0]);

    // check for coords
    const coordVar = vars.find(v => v === 'coord' || v.toLowerCase().includes('coord') || v.toLowerCase().includes('location'));
    if (coordVar) {
      const withCoord = results.filter(r => parseCoord(r[coordVar]?.value));
      if (withCoord.length > 0) {
        return { mode: 'map', reason: `${withCoord.length} of ${results.length} rows have a <b>?${coordVar}</b> coordinate — plotted on the map.` };
      }
    }

    // check for label + number
    const labelVar = vars.find(v => v === 'label' || v === 'name' || v === 'itemLabel');
    const numVar = vars.find(v => {
      if (v === labelVar || v === 'item') return false;
      const sample = results.slice(0, 20).map(r => r[v]?.value).filter(Boolean);
      return sample.length > 0 && sample.every(s => !isNaN(parseFloat(s)));
    });
    if (labelVar && numVar) {
      return { mode: 'chart', reason: `Rows have <b>?${labelVar}</b> labels and a numeric <b>?${numVar}</b> — shown as a bar chart.` };
    }

    return { mode: 'table', reason: `No coordinates or numeric series detected — showing as a table.` };
  }

  // ── RENDER MAP MODE ───────────────────────────────────────────────────────────
  async function renderMapMode(results, tableRows) {
    await ensureLeaflet();
    const L = (await import('https://esm.sh/leaflet@1.9.4')).default;
    const mc = await import('https://esm.sh/leaflet.markercluster@1');

    L.Icon.Default.mergeOptions({
      iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
      iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
      shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png'
    });

    body.innerHTML = `
      <div class="wde-map-pane"><div id="wde-map"></div></div>
      <div class="wde-right">
        <div class="wde-filter"><input id="wde-filter" placeholder="Filter results…" /></div>
        <div class="wde-table-wrap" id="wde-table-wrap"></div>
      </div>
    `;

    const mapDiv = body.querySelector('#wde-map');
    const filterInput = body.querySelector('#wde-filter');
    const tableWrap = body.querySelector('#wde-table-wrap');

    if (leafletMap) { leafletMap.remove(); leafletMap = null; }

    leafletMap = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView([20, 0], 2);
    L.tileLayer(ctx.map.tileUrl('streets-v2'), {
      attribution: ctx.map.attribution,
      maxZoom: ctx.map.maxZoom
    }).addTo(leafletMap);

    ctx.onThemeChange(() => {
      const tl = Object.values(leafletMap._layers).find(l => l._url);
      if (tl) tl.setUrl(ctx.map.tileUrl('streets-v2'));
    });

    const vars = Object.keys(results[0]);
    const coordVar = vars.find(v => v === 'coord' || v.toLowerCase().includes('coord') || v.toLowerCase().includes('location'));

    const group = L.markerClusterGroup();
    const markerMap = new Map();

    results.forEach((r, i) => {
      const pt = parseCoord(r[coordVar]?.value);
      if (!pt) return;
      const label = r.label?.value || r.itemLabel?.value || r.name?.value || '(unnamed)';
      const extras = vars.filter(v => v !== coordVar && v !== 'item' && v !== 'label' && v !== 'itemLabel').map(v => {
        const val = r[v]?.value;
        if (!val) return '';
        return `<tr><td style="color:${colors.text}80;padding-right:6px">${v}</td><td>${val}</td></tr>`;
      }).filter(Boolean).join('');
      const popup = `<b>${label}</b>${extras ? `<table style="margin-top:4px;font-size:11px">${extras}</table>` : ''}`;
      const m = L.marker([pt.lat, pt.lng]).bindPopup(popup);
      group.addLayer(m);
      markerMap.set(i, m);
    });

    leafletMap.addLayer(group);
    if (group.getLayers().length) {
      try { leafletMap.fitBounds(group.getBounds(), { padding: [20, 20] }); } catch (_) {}
    }

    const ro = new ResizeObserver(() => leafletMap && leafletMap.invalidateSize());
    ro.observe(mapDiv);
    ctx.onCleanup(() => ro.disconnect());

    function buildTable(filtered) {
      const cols = vars.filter(v => v !== 'item' && v !== coordVar);
      tableWrap.innerHTML = `<table class="wde-tbl">
        <thead><tr>${cols.map(c => `<th>${c}</th>`).join('')}</tr></thead>
        <tbody>${filtered.map((r, i) => {
          const origIdx = tableRows.indexOf(r);
          return `<tr data-idx="${origIdx}">${cols.map(c => `<td>${r[c]?.value ?? '—'}</td>`).join('')}</tr>`;
        }).join('')}</tbody>
      </table>`;
      tableWrap.querySelectorAll('tr[data-idx]').forEach(tr => {
        tr.addEventListener('click', () => {
          const idx = +tr.dataset.idx;
          const r = tableRows[idx];
          const pt = parseCoord(r[coordVar]?.value);
          if (pt && leafletMap) {
            leafletMap.setView([pt.lat, pt.lng], 8);
            markerMap.get(idx)?.openPopup();
          }
        });
      });
    }

    buildTable(tableRows);

    filterInput.addEventListener('input', () => {
      const q = filterInput.value.toLowerCase();
      const filtered = q ? tableRows.filter(r => Object.values(r).some(v => String(v?.value ?? '').toLowerCase().includes(q))) : tableRows;
      buildTable(filtered);
    });
  }

  // ── RENDER CHART MODE ─────────────────────────────────────────────────────────
  async function renderChartMode(results) {
    const { Chart } = await import('https://esm.sh/chart.js@4/auto');

    const vars = Object.keys(results[0]);
    const labelVar = vars.find(v => v === 'label' || v === 'name' || v === 'itemLabel');
    const numVar = vars.find(v => {
      if (v === labelVar || v === 'item') return false;
      const sample = results.slice(0, 20).map(r => r[v]?.value).filter(Boolean);
      return sample.length > 0 && sample.every(s => !isNaN(parseFloat(s)));
    });

    const top = results.slice(0, 40);
    const labels = top.map(r => r[labelVar]?.value ?? '?');
    const values = top.map(r => parseFloat(r[numVar]?.value) || 0);

    body.innerHTML = `
      <div class="wde-chart-wrap" style="padding:12px;flex:1;min-height:0;width:100%;box-sizing:border-box;">
        <canvas id="wde-chart-canvas"></canvas>
      </div>
    `;

    const canvas = body.querySelector('#wde-chart-canvas');

    if (chart) { chart.destroy(); chart = null; }

    chart = new Chart(canvas, {
      type: 'bar',
      data: {
        labels,
        datasets: [{
          label: numVar,
          data: values,
          backgroundColor: colors.accent + 'cc',
          borderColor: colors.accent,
          borderWidth: 1
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        indexAxis: labels.length > 10 ? 'y' : 'x',
        plugins: {
          legend: { display: false },
          tooltip: { callbacks: { label: c => `${numVar}: ${c.raw.toLocaleString()}` } }
        },
        scales: {
          x: { ticks: { color: colors.text, maxRotation: 45, font: { size: 10 } }, grid: { color: colors.grid + '44' } },
          y: { ticks: { color: colors.text, font: { size: 10 } }, grid: { color: colors.grid + '44' } }
        }
      }
    });
    ctx.onCleanup(() => { if (chart) { chart.destroy(); chart = null; } });
  }

  // ── RENDER TABLE MODE ─────────────────────────────────────────────────────────
  function renderTableMode(results) {
    const vars = Object.keys(results[0]).filter(v => v !== 'item');
    body.innerHTML = `
      <div class="wde-full-table" style="width:100%">
        <div class="wde-filter" style="padding:6px 8px;border-bottom:1px solid ${colors.grid}">
          <input id="wde-filter" placeholder="Filter results…" style="width:100%;box-sizing:border-box;padding:4px 8px;border:1px solid ${colors.grid};border-radius:4px;background:${colors.background};color:${colors.text};font-size:12px;" />
        </div>
        <div class="wde-table-wrap" id="wde-table-wrap" style="flex:1;overflow-y:auto;">
          <table class="wde-tbl" style="width:100%;border-collapse:collapse;font-size:12px;">
            <thead><tr>${vars.map(c => `<th style="position:sticky;top:0;background:${dark ? '#222' : '#f0f0f0'};padding:5px 8px;text-align:left;border-bottom:1px solid ${colors.grid};color:${colors.text}">${c}</th>`).join('')}</tr></thead>
            <tbody id="wde-tbody"></tbody>
          </table>
        </div>
      </div>
    `;

    const tbody = body.querySelector('#wde-tbody');
    const filterInput = body.querySelector('#wde-filter');

    function buildRows(data) {
      tbody.innerHTML = data.map(r =>
        `<tr>${vars.map(c => `<td style="padding:4px 8px;border-bottom:1px solid ${colors.grid}20;color:${colors.text}">${r[c]?.value ?? '—'}</td>`).join('')}</tr>`
      ).join('');
    }

    buildRows(results);
    filterInput.addEventListener('input', () => {
      const q = filterInput.value.toLowerCase();
      buildRows(q ? results.filter(r => vars.some(v => String(r[v]?.value ?? '').toLowerCase().includes(q))) : results);
    });
  }

  // ── RUN QUERY ─────────────────────────────────────────────────────────────────
  async function runQuery() {
    const sparql = sparqlEditor.value.trim();
    currentQuery = sparql;
    ctx.setState({ editedSparql: sparql === QUESTIONS[activeIdx].sparql ? null : sparql });

    // destroy old map/chart
    if (leafletMap) { leafletMap.remove(); leafletMap = null; }
    if (chart) { chart.destroy(); chart = null; }

    body.innerHTML = `<div class="wde-status" style="width:100%;padding-top:40px;">⏳ Running SPARQL query…</div>`;
    modeBadge.style.display = 'none';

    const url = 'https://query.wikidata.org/sparql?query=' + encodeURIComponent(sparql) + '&format=json';
    const res = await ctx.data.http({ url, cacheSeconds: 120, headers: { 'Accept': 'application/sparql-results+json' } });

    if (res.status !== 200) {
      body.innerHTML = `<div class="wde-status" style="width:100%;color:${colors.down}">❌ SPARQL error (${res.status}): ${res.text?.slice(0, 300) ?? 'unknown error'}</div>`;
      modeBadge.style.display = 'none';
      return;
    }

    const bindings = res.data?.results?.bindings ?? [];
    if (!bindings.length) {
      body.innerHTML = `<div class="wde-status" style="width:100%">No results returned. Try adjusting the query.</div>`;
      modeBadge.style.display = 'none';
      return;
    }

    // deduplicate by ?item
    const seen = new Set();
    rows = bindings.filter(r => {
      const id = r.item?.value;
      if (!id) return true;
      if (seen.has(id)) return false;
      seen.add(id); return true;
    });

    const { mode, reason } = detectMode(rows);
    currentMode = mode;
    modeReason = reason;

    const modeIcon = mode === 'map' ? '🗺️ Map' : mode === 'chart' ? '📊 Chart' : '📋 Table';
    modeBadge.innerHTML = `<b>${modeIcon}</b> <span>${reason}</span>`;
    modeBadge.style.display = 'flex';

    if (mode === 'map') await renderMapMode(rows, rows);
    else if (mode === 'chart') await renderChartMode(rows);
    else renderTableMode(rows);
  }

  // ── INIT ──────────────────────────────────────────────────────────────────────
  await runQuery();
}
