
import { createChart } from 'https://esm.sh/lightweight-charts@4';

const QUESTIONS = [
  {
    id: 'volcanoes',
    label: '🌋 Active Volcanoes',
    sparql: `SELECT ?item ?itemLabel ?coord ?elevation ?image ?article WHERE {
  ?item wdt:P31/wdt:P279* wd:Q8072 ;
        wdt:P685 ?taxon .
  OPTIONAL { ?item wdt:P625 ?coord }
  OPTIONAL { ?item wdt:P2044 ?elevation }
  OPTIONAL { ?item wdt:P18 ?image }
  OPTIONAL {
    ?article schema:about ?item ;
             schema:inLanguage "en" ;
             schema:isPartOf <https://en.wikipedia.org/> .
  }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en" }
} LIMIT 300`,
  },
  {
    id: 'volcanoes',
    label: '🌋 Active Volcanoes',
    sparql: `SELECT ?item ?itemLabel ?coord ?elevation ?image ?article WHERE {
  ?item wdt:P31 wd:Q8072 .
  OPTIONAL { ?item wdt:P625 ?coord }
  OPTIONAL { ?item wdt:P2044 ?elevation }
  OPTIONAL { ?item wdt:P18 ?image }
  OPTIONAL {
    ?article schema:about ?item ;
             schema:inLanguage "en" ;
             schema:isPartOf <https://en.wikipedia.org/> .
  }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en" }
} LIMIT 300`,
  },
  {
    id: 'reactors',
    label: '⚛️ Nuclear Reactors',
    sparql: `SELECT ?item ?itemLabel ?coord ?image ?article WHERE {
  ?item wdt:P31/wdt:P279* wd:Q134447 .
  OPTIONAL { ?item wdt:P625 ?coord }
  OPTIONAL { ?item wdt:P18 ?image }
  OPTIONAL {
    ?article schema:about ?item ;
             schema:inLanguage "en" ;
             schema:isPartOf <https://en.wikipedia.org/> .
  }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en" }
} LIMIT 300`,
  },
  {
    id: 'buildings',
    label: '🏙️ Tallest Buildings',
    sparql: `SELECT ?item ?itemLabel ?coord ?height ?image ?article WHERE {
  ?item wdt:P31 wd:Q41176 ;
        wdt:P2048 ?height .
  FILTER(?height >= 200)
  OPTIONAL { ?item wdt:P625 ?coord }
  OPTIONAL { ?item wdt:P18 ?image }
  OPTIONAL {
    ?article schema:about ?item ;
             schema:inLanguage "en" ;
             schema:isPartOf <https://en.wikipedia.org/> .
  }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en" }
} ORDER BY DESC(?height) LIMIT 200`,
  },
  {
    id: 'unesco',
    label: '🏛️ UNESCO Sites',
    sparql: `SELECT ?item ?itemLabel ?coord ?inception ?image ?article WHERE {
  ?item wdt:P31 wd:Q9259 .
  OPTIONAL { ?item wdt:P625 ?coord }
  OPTIONAL { ?item wdt:P571 ?inception }
  OPTIONAL { ?item wdt:P18 ?image }
  OPTIONAL {
    ?article schema:about ?item ;
             schema:inLanguage "en" ;
             schema:isPartOf <https://en.wikipedia.org/> .
  }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en" }
} LIMIT 300`,
  },
  {
    id: 'earthquakes',
    label: '🌍 Major Earthquakes',
    sparql: `SELECT ?item ?itemLabel ?coord ?magnitude ?date ?image ?article WHERE {
  ?item wdt:P31 wd:Q7944 ;
        wdt:P2528 ?magnitude .
  FILTER(?magnitude >= 7)
  OPTIONAL { ?item wdt:P625 ?coord }
  OPTIONAL { ?item wdt:P585 ?date }
  OPTIONAL { ?item wdt:P18 ?image }
  OPTIONAL {
    ?article schema:about ?item ;
             schema:inLanguage "en" ;
             schema:isPartOf <https://en.wikipedia.org/> .
  }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en" }
} ORDER BY DESC(?magnitude) LIMIT 200`,
  },
  {
    id: 'airports',
    label: '✈️ Major Airports',
    sparql: `SELECT ?item ?itemLabel ?coord ?iata ?image ?article WHERE {
  ?item wdt:P31/wdt:P279* wd:Q1248784 ;
        wdt:P238 ?iata .
  OPTIONAL { ?item wdt:P625 ?coord }
  OPTIONAL { ?item wdt:P18 ?image }
  OPTIONAL {
    ?article schema:about ?item ;
             schema:inLanguage "en" ;
             schema:isPartOf <https://en.wikipedia.org/> .
  }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en" }
} LIMIT 300`,
  },
];

// deduplicate by id
const UNIQUE_QUESTIONS = [];
const seenIds = new Set();
for (const q of QUESTIONS) {
  if (!seenIds.has(q.id)) {
    seenIds.add(q.id);
    UNIQUE_QUESTIONS.push(q);
  }
}
UNIQUE_QUESTIONS[0] = QUESTIONS[1]; // use the simpler volcano query

const QUESTIONS_FINAL = [
  {
    id: 'volcanoes',
    label: '🌋 Active Volcanoes',
    sparql: `SELECT ?item ?itemLabel ?coord ?elevation ?image ?article WHERE {
  ?item wdt:P31 wd:Q8072 .
  OPTIONAL { ?item wdt:P625 ?coord }
  OPTIONAL { ?item wdt:P2044 ?elevation }
  OPTIONAL { ?item wdt:P18 ?image }
  OPTIONAL {
    ?article schema:about ?item ;
             schema:inLanguage "en" ;
             schema:isPartOf <https://en.wikipedia.org/> .
  }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en" }
} LIMIT 300`,
  },
  {
    id: 'reactors',
    label: '⚛️ Nuclear Reactors',
    sparql: `SELECT ?item ?itemLabel ?coord ?image ?article WHERE {
  ?item wdt:P31/wdt:P279* wd:Q134447 .
  OPTIONAL { ?item wdt:P625 ?coord }
  OPTIONAL { ?item wdt:P18 ?image }
  OPTIONAL {
    ?article schema:about ?item ;
             schema:inLanguage "en" ;
             schema:isPartOf <https://en.wikipedia.org/> .
  }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en" }
} LIMIT 300`,
  },
  {
    id: 'buildings',
    label: '🏙️ Tallest Buildings',
    sparql: `SELECT ?item ?itemLabel ?coord ?height ?image ?article WHERE {
  ?item wdt:P31 wd:Q41176 ;
        wdt:P2048 ?height .
  FILTER(?height >= 200)
  OPTIONAL { ?item wdt:P625 ?coord }
  OPTIONAL { ?item wdt:P18 ?image }
  OPTIONAL {
    ?article schema:about ?item ;
             schema:inLanguage "en" ;
             schema:isPartOf <https://en.wikipedia.org/> .
  }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en" }
} ORDER BY DESC(?height) LIMIT 200`,
  },
  {
    id: 'unesco',
    label: '🏛️ UNESCO Sites',
    sparql: `SELECT ?item ?itemLabel ?coord ?inception ?image ?article WHERE {
  ?item wdt:P31 wd:Q9259 .
  OPTIONAL { ?item wdt:P625 ?coord }
  OPTIONAL { ?item wdt:P571 ?inception }
  OPTIONAL { ?item wdt:P18 ?image }
  OPTIONAL {
    ?article schema:about ?item ;
             schema:inLanguage "en" ;
             schema:isPartOf <https://en.wikipedia.org/> .
  }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en" }
} LIMIT 300`,
  },
  {
    id: 'earthquakes',
    label: '🌍 Major Earthquakes',
    sparql: `SELECT ?item ?itemLabel ?coord ?magnitude ?date ?image ?article WHERE {
  ?item wdt:P31 wd:Q7944 ;
        wdt:P2528 ?magnitude .
  FILTER(?magnitude >= 7)
  OPTIONAL { ?item wdt:P625 ?coord }
  OPTIONAL { ?item wdt:P585 ?date }
  OPTIONAL { ?item wdt:P18 ?image }
  OPTIONAL {
    ?article schema:about ?item ;
             schema:inLanguage "en" ;
             schema:isPartOf <https://en.wikipedia.org/> .
  }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en" }
} ORDER BY DESC(?magnitude) LIMIT 200`,
  },
  {
    id: 'airports',
    label: '✈️ Major Airports',
    sparql: `SELECT ?item ?itemLabel ?coord ?iata ?image ?article WHERE {
  ?item wdt:P31/wdt:P279* wd:Q1248784 ;
        wdt:P238 ?iata .
  OPTIONAL { ?item wdt:P625 ?coord }
  OPTIONAL { ?item wdt:P18 ?image }
  OPTIONAL {
    ?article schema:about ?item ;
             schema:inLanguage "en" ;
             schema:isPartOf <https://en.wikipedia.org/> .
  }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en" }
} LIMIT 300`,
  },
];

function parseCoord(val) {
  if (!val) return null;
  const m = String(val).match(/Point\(([-\d.]+)\s+([-\d.]+)\)/i);
  if (m) return { lng: parseFloat(m[1]), lat: parseFloat(m[2]) };
  return null;
}

function wikimediaThumb(url, width = 320) {
  if (!url) return null;
  try {
    const u = new URL(url);
    const parts = u.pathname.split('/');
    const filename = parts[parts.length - 1];
    const md5 = [...filename].reduce ? md5hash(filename) : '';
    return `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(filename)}?width=${width}`;
  } catch { return null; }
}

function itemId(uri) {
  if (!uri) return null;
  const m = String(uri).match(/\/(Q\d+)$/);
  return m ? m[1] : null;
}

function detectMode(rows, vars) {
  const coordVars = vars.filter(v => /coord|location|geo|pos/i.test(v));
  const hasCoords = coordVars.length > 0 && rows.some(r => parseCoord(r[coordVars[0]]?.value));
  if (hasCoords) {
    const coordVar = coordVars[0];
    const count = rows.filter(r => parseCoord(r[coordVar]?.value)).length;
    return { mode: 'map', reason: `${count} of ${rows.length} rows have a \`?${coordVar}\` coordinate — plotted on the map`, coordVar };
  }
  const labelVars = vars.filter(v => /label/i.test(v));
  const numVars = vars.filter(v => !/label|item|article|image|url/i.test(v) &&
    rows.some(r => r[v] && !isNaN(parseFloat(r[v]?.value))));
  if (labelVars.length > 0 && numVars.length > 0) {
    return { mode: 'chart', reason: `Rows have \`?${labelVars[0]}\` labels and a numeric \`?${numVars[0]}\` — shown as a bar chart`, labelVar: labelVars[0], numVar: numVars[0] };
  }
  return { mode: 'table', reason: `No coordinates or label+number pair found — shown as a table` };
}

export async function render(ctx) {
  const C = ctx.theme.colors;

  // ── load Leaflet ──────────────────────────────────────────────────────────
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

  // load ECharts for bar chart mode
  const echarts = (await import('https://esm.sh/echarts@5')).default;

  // ── state ─────────────────────────────────────────────────────────────────
  let activeIdx = typeof ctx.state.activeIdx === 'number' ? ctx.state.activeIdx : 0;
  let editorOpen = false;
  // Per-question edited SPARQL — persisted in ctx.state
  let editedQueries = ctx.state.editedQueries ? { ...ctx.state.editedQueries } : {};
  let currentRows = [];
  let currentVars = [];
  let currentMode = null;
  let isRunning = false;
  let lastErrorText = null; // last error message
  let lastResults = null;   // {rows, vars} from last successful run
  let filterText = '';
  let mapInstance = null;
  let chartInstance = null;
  let markerGroup = null;
  let hoverCard = null;
  let hoverTimeout = null;

  function currentSparql() {
    const q = QUESTIONS_FINAL[activeIdx];
    return editedQueries[q.id] !== undefined ? editedQueries[q.id] : q.sparql;
  }

  // ── layout ────────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `display:flex;flex-direction:column;height:100%;background:${C.background};color:${C.text};font-family:system-ui,sans-serif;overflow:hidden;`;

  // toolbar
  const toolbar = document.createElement('div');
  toolbar.style.cssText = `display:flex;flex-wrap:wrap;gap:6px;padding:8px;border-bottom:1px solid ${C.grid};flex-shrink:0;align-items:center;`;

  const qBtns = QUESTIONS_FINAL.map((q, i) => {
    const btn = document.createElement('button');
    btn.textContent = q.label;
    btn.style.cssText = `padding:4px 10px;border-radius:6px;border:1px solid ${C.grid};cursor:pointer;font-size:12px;transition:all .15s;background:${i === activeIdx ? C.accent : C.background};color:${i === activeIdx ? '#fff' : C.text};`;
    btn.onclick = () => selectQuestion(i);
    return btn;
  });
  qBtns.forEach(b => toolbar.appendChild(b));

  const sparqlBtn = document.createElement('button');
  sparqlBtn.textContent = '{ } SPARQL';
  sparqlBtn.style.cssText = `margin-left:auto;padding:4px 10px;border-radius:6px;border:1px solid ${C.accent};cursor:pointer;font-size:12px;background:transparent;color:${C.accent};`;
  sparqlBtn.onclick = () => toggleEditor();
  toolbar.appendChild(sparqlBtn);

  ctx.mount.appendChild(toolbar);

  // status bar
  const statusBar = document.createElement('div');
  statusBar.style.cssText = `padding:4px 10px;font-size:11px;color:${C.text};opacity:.7;flex-shrink:0;border-bottom:1px solid ${C.grid};min-height:22px;display:flex;align-items:center;gap:8px;`;
  ctx.mount.appendChild(statusBar);

  // error banner (hidden by default)
  const errorBanner = document.createElement('div');
  errorBanner.style.cssText = `display:none;padding:6px 12px;background:#c0392b22;border-bottom:2px solid #c0392b;font-size:12px;color:#e74c3c;flex-shrink:0;white-space:pre-wrap;max-height:80px;overflow-y:auto;`;
  ctx.mount.appendChild(errorBanner);

  // SPARQL editor panel
  const editorPanel = document.createElement('div');
  editorPanel.style.cssText = `display:none;flex-direction:column;background:${ctx.theme.dark ? '#1a1a2e' : '#f0f4f8'};border-bottom:1px solid ${C.grid};flex-shrink:0;`;

  const editorArea = document.createElement('textarea');
  editorArea.style.cssText = `width:100%;box-sizing:border-box;padding:10px;font-family:'Fira Mono',monospace;font-size:12px;background:${ctx.theme.dark ? '#0d0d1a' : '#fff'};color:${C.text};border:none;outline:none;resize:vertical;min-height:130px;border-bottom:1px solid ${C.grid};`;
  editorArea.spellcheck = false;
  editorArea.value = currentSparql();
  editorArea.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); runQuery(); }
    if (e.key === 'Tab') { e.preventDefault(); const s = editorArea.selectionStart; editorArea.value = editorArea.value.slice(0, s) + '  ' + editorArea.value.slice(editorArea.selectionEnd); editorArea.selectionStart = editorArea.selectionEnd = s + 2; }
  });
  // Save edits as the user types
  editorArea.addEventListener('input', () => {
    const q = QUESTIONS_FINAL[activeIdx];
    editedQueries[q.id] = editorArea.value;
    ctx.setState({ editedQueries });
  });

  const editorBtns = document.createElement('div');
  editorBtns.style.cssText = `display:flex;gap:8px;padding:6px 10px;align-items:center;`;

  const runBtn = document.createElement('button');
  runBtn.textContent = '▶ Run';
  runBtn.style.cssText = `padding:4px 14px;border-radius:5px;border:none;cursor:pointer;background:${C.accent};color:#fff;font-size:12px;`;
  runBtn.onclick = () => runQuery();

  const resetBtn = document.createElement('button');
  resetBtn.textContent = '↺ Reset';
  resetBtn.style.cssText = `padding:4px 10px;border-radius:5px;border:1px solid ${C.grid};cursor:pointer;background:transparent;color:${C.text};font-size:12px;`;
  resetBtn.onclick = () => {
    const q = QUESTIONS_FINAL[activeIdx];
    delete editedQueries[q.id];
    ctx.setState({ editedQueries });
    editorArea.value = q.sparql;
  };

  const editorHint = document.createElement('span');
  editorHint.style.cssText = `margin-left:auto;font-size:11px;opacity:.5;color:${C.text};`;
  editorHint.textContent = 'Rows with ?coord → map  ·  ?label + number → chart  ·  else → table  ·  Ctrl+Enter to run';

  editorBtns.appendChild(runBtn);
  editorBtns.appendChild(resetBtn);
  editorBtns.appendChild(editorHint);
  editorPanel.appendChild(editorArea);
  editorPanel.appendChild(editorBtns);
  ctx.mount.appendChild(editorPanel);

  // main content area
  const main = document.createElement('div');
  main.style.cssText = `display:flex;flex:1;overflow:hidden;`;
  ctx.mount.appendChild(main);

  // map / chart pane
  const vizPane = document.createElement('div');
  vizPane.style.cssText = `flex:1;position:relative;overflow:hidden;`;
  main.appendChild(vizPane);

  const mapDiv = document.createElement('div');
  mapDiv.style.cssText = `width:100%;height:100%;`;
  vizPane.appendChild(mapDiv);

  const chartDiv = document.createElement('div');
  chartDiv.style.cssText = `width:100%;height:100%;display:none;`;
  vizPane.appendChild(chartDiv);

  // right panel: filter + table
  const rightPanel = document.createElement('div');
  rightPanel.style.cssText = `width:280px;display:flex;flex-direction:column;border-left:1px solid ${C.grid};flex-shrink:0;overflow:hidden;`;
  main.appendChild(rightPanel);

  const filterInput = document.createElement('input');
  filterInput.placeholder = 'Filter…';
  filterInput.style.cssText = `padding:6px 10px;border:none;border-bottom:1px solid ${C.grid};background:${C.background};color:${C.text};font-size:12px;outline:none;`;
  filterInput.oninput = () => { filterText = filterInput.value.toLowerCase(); renderTable(); };
  rightPanel.appendChild(filterInput);

  const tableWrap = document.createElement('div');
  tableWrap.style.cssText = `flex:1;overflow-y:auto;`;
  rightPanel.appendChild(tableWrap);

  // hover card
  hoverCard = document.createElement('div');
  hoverCard.style.cssText = `position:fixed;z-index:9999;background:${C.background};border:1px solid ${C.grid};border-radius:10px;padding:0;box-shadow:0 8px 24px #0006;width:260px;pointer-events:none;display:none;overflow:hidden;`;
  document.body.appendChild(hoverCard);
  ctx.onCleanup(() => hoverCard.remove());

  // ── map init ──────────────────────────────────────────────────────────────
  mapInstance = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView([20, 0], 2);
  L.tileLayer(ctx.map.tileUrl('dataviz'), { attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom }).addTo(mapInstance);
  markerGroup = L.featureGroup().addTo(mapInstance);

  const ro = new ResizeObserver(() => {
    mapInstance && mapInstance.invalidateSize();
    chartInstance && chartInstance.resize();
  });
  ro.observe(ctx.mount);
  ctx.onCleanup(() => ro.disconnect());

  ctx.onThemeChange(() => {
    // nothing expensive; the tile layer self-updates
  });

  // ── helpers ───────────────────────────────────────────────────────────────
  function showError(text) {
    errorBanner.style.display = 'block';
    errorBanner.textContent = '⚠ ' + text;
  }
  function hideError() {
    errorBanner.style.display = 'none';
    errorBanner.textContent = '';
  }

  function setStatus(text, badge) {
    statusBar.innerHTML = '';
    if (badge) {
      const b = document.createElement('span');
      b.style.cssText = `padding:2px 8px;border-radius:10px;font-size:11px;font-weight:600;background:${badge.bg};color:${badge.fg};`;
      b.textContent = badge.text;
      statusBar.appendChild(b);
    }
    const t = document.createElement('span');
    t.textContent = text;
    statusBar.appendChild(t);
  }

  function renderHoverCard(row, vars, x, y) {
    const label = row.itemLabel?.value || row[vars.find(v => /label/i.test(v))]?.value || '(no label)';
    const itemUri = row.item?.value;
    const qid = itemId(itemUri);
    const imgUrl = row.image?.value;
    const articleUrl = row.article?.value;
    const thumb = imgUrl ? wikimediaThumb(imgUrl, 240) : null;

    let html = '';
    if (thumb) {
      html += `<img src="${ctx.image(thumb)}" style="width:100%;height:130px;object-fit:cover;display:block;">`;
    }
    html += `<div style="padding:10px 12px;">`;
    html += `<div style="font-weight:700;font-size:13px;margin-bottom:6px;color:${C.text}">${label}</div>`;

    // extra fields
    const skip = new Set(['item','itemLabel','image','article','coord','location']);
    const extras = vars.filter(v => !skip.has(v) && row[v]?.value);
    for (const v of extras.slice(0, 4)) {
      let val = row[v].value;
      if (/date|inception/i.test(v)) val = val.slice(0, 10);
      else if (!isNaN(parseFloat(val))) val = parseFloat(val).toLocaleString();
      html += `<div style="font-size:11px;color:${C.text};opacity:.7;margin-bottom:2px;"><b>${v}:</b> ${val}</div>`;
    }

    html += `<div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;">`;
    if (qid) html += `<a href="https://www.wikidata.org/wiki/${qid}" target="_blank" style="font-size:11px;color:${C.accent};text-decoration:none;">📄 Wikidata</a>`;
    if (articleUrl) html += `<a href="${articleUrl}" target="_blank" style="font-size:11px;color:${C.accent};text-decoration:none;">📖 Wikipedia</a>`;
    html += `</div></div>`;

    hoverCard.innerHTML = html;
    hoverCard.style.display = 'block';
    positionHoverCard(x, y);
  }

  function positionHoverCard(x, y) {
    const cw = 260, ch = hoverCard.offsetHeight || 200;
    const vw = window.innerWidth, vh = window.innerHeight;
    let left = x + 14, top = y - 10;
    if (left + cw > vw - 10) left = x - cw - 14;
    if (top + ch > vh - 10) top = vh - ch - 10;
    if (top < 10) top = 10;
    hoverCard.style.left = left + 'px';
    hoverCard.style.top = top + 'px';
  }

  function hideHoverCard() {
    hoverCard.style.display = 'none';
  }

  document.addEventListener('mousemove', e => {
    if (hoverCard.style.display !== 'none') positionHoverCard(e.clientX, e.clientY);
  });

  function renderTable() {
    const vars = currentVars;
    const skip = new Set(['image','article']);
    const displayVars = vars.filter(v => !skip.has(v));
    const rows = filterText
      ? currentRows.filter(r => displayVars.some(v => (r[v]?.value || '').toLowerCase().includes(filterText)))
      : currentRows;

    tableWrap.innerHTML = '';
    if (!rows.length) {
      tableWrap.innerHTML = `<div style="padding:20px;text-align:center;opacity:.5;font-size:13px;">No results</div>`;
      return;
    }

    const tbl = document.createElement('table');
    tbl.style.cssText = `width:100%;border-collapse:collapse;font-size:11px;`;
    const thead = document.createElement('thead');
    const hr = document.createElement('tr');
    hr.style.cssText = `background:${C.grid};`;
    for (const v of displayVars) {
      const th = document.createElement('th');
      th.textContent = v;
      th.style.cssText = `padding:5px 7px;text-align:left;font-weight:600;color:${C.text};white-space:nowrap;position:sticky;top:0;background:${ctx.theme.dark ? '#1a1a2e' : '#e8edf2'};`;
      hr.appendChild(th);
    }
    // links column header
    const thLinks = document.createElement('th');
    thLinks.textContent = '🔗';
    thLinks.style.cssText = `padding:5px 7px;text-align:center;font-weight:600;color:${C.text};position:sticky;top:0;background:${ctx.theme.dark ? '#1a1a2e' : '#e8edf2'};`;
    hr.appendChild(thLinks);

    thead.appendChild(hr);
    tbl.appendChild(thead);

    const tbody = document.createElement('tbody');
    rows.forEach((row, idx) => {
      const tr = document.createElement('tr');
      tr.style.cssText = `border-bottom:1px solid ${C.grid};cursor:pointer;transition:background .1s;`;
      tr.onmouseenter = (e) => {
        tr.style.background = C.grid;
        clearTimeout(hoverTimeout);
        hoverTimeout = setTimeout(() => renderHoverCard(row, vars, e.clientX, e.clientY), 300);
      };
      tr.onmouseleave = () => {
        tr.style.background = '';
        clearTimeout(hoverTimeout);
        hideHoverCard();
      };
      tr.onclick = () => {
        if (currentMode?.mode === 'map') {
          const coordVar = currentMode.coordVar;
          const c = parseCoord(row[coordVar]?.value);
          if (c) mapInstance.flyTo([c.lat, c.lng], 8, { duration: 0.8 });
        }
      };

      for (const v of displayVars) {
        const td = document.createElement('td');
        let val = row[v]?.value || '';
        if (/date|inception/i.test(v) && val) val = val.slice(0, 10);
        else if (!isNaN(parseFloat(val)) && val && !/Q\d+/.test(val)) val = parseFloat(val).toLocaleString();
        else if (val.startsWith('http')) val = val.split('/').pop();
        td.textContent = val;
        td.style.cssText = `padding:5px 7px;color:${C.text};max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;`;
        tr.appendChild(td);
      }

      // links cell
      const tdLinks = document.createElement('td');
      tdLinks.style.cssText = `padding:5px 7px;text-align:center;white-space:nowrap;`;
      const qid = itemId(row.item?.value);
      const articleUrl = row.article?.value;
      if (qid) {
        const a = document.createElement('a');
        a.href = `https://www.wikidata.org/wiki/${qid}`;
        a.target = '_blank';
        a.textContent = 'W';
        a.title = 'Wikidata';
        a.style.cssText = `color:${C.accent};text-decoration:none;font-weight:700;margin-right:4px;font-size:11px;`;
        a.onclick = e => e.stopPropagation();
        tdLinks.appendChild(a);
      }
      if (articleUrl) {
        const a = document.createElement('a');
        a.href = articleUrl;
        a.target = '_blank';
        a.textContent = 'WP';
        a.title = 'Wikipedia';
        a.style.cssText = `color:${C.accent};text-decoration:none;font-weight:700;font-size:11px;`;
        a.onclick = e => e.stopPropagation();
        tdLinks.appendChild(a);
      }
      tr.appendChild(tdLinks);

      tbody.appendChild(tr);
    });
    tbl.appendChild(tbody);
    tableWrap.appendChild(tbl);
  }

  function renderMap(rows, vars, coordVar) {
    mapDiv.style.display = 'block';
    chartDiv.style.display = 'none';
    markerGroup.clearLayers();
    mapInstance.invalidateSize();

    rows.forEach(row => {
      const c = parseCoord(row[coordVar]?.value);
      if (!c) return;
      const label = row.itemLabel?.value || '?';
      const marker = L.circleMarker([c.lat, c.lng], {
        radius: 7, fillColor: C.accent, color: '#fff', weight: 1.5, fillOpacity: 0.85
      });

      // Build popup with links
      const qid = itemId(row.item?.value);
      const articleUrl = row.article?.value;
      const imgUrl = row.image?.value;
      const thumb = imgUrl ? wikimediaThumb(imgUrl, 200) : null;
      const skip = new Set(['item','itemLabel','image','article','coord','location']);
      const extras = vars.filter(v => !skip.has(v) && row[v]?.value);
      let popHtml = '';
      if (thumb) popHtml += `<img src="${ctx.image(thumb)}" style="width:100%;height:100px;object-fit:cover;border-radius:4px;margin-bottom:6px;">`;
      popHtml += `<b style="font-size:13px;">${label}</b>`;
      for (const v of extras.slice(0, 3)) {
        let val = row[v].value;
        if (/date|inception/i.test(v)) val = val.slice(0, 10);
        else if (!isNaN(parseFloat(val))) val = parseFloat(val).toLocaleString();
        popHtml += `<br><small><b>${v}:</b> ${val}</small>`;
      }
      popHtml += `<br><div style="margin-top:6px;display:flex;gap:8px;">`;
      if (qid) popHtml += `<a href="https://www.wikidata.org/wiki/${qid}" target="_blank" style="font-size:11px;color:${C.accent}">📄 Wikidata</a>`;
      if (articleUrl) popHtml += `<a href="${articleUrl}" target="_blank" style="font-size:11px;color:${C.accent}">📖 Wikipedia</a>`;
      popHtml += `</div>`;

      marker.bindPopup(popHtml, { maxWidth: 220 });

      marker.on('mouseover', (e) => {
        clearTimeout(hoverTimeout);
        hoverTimeout = setTimeout(() => renderHoverCard(row, vars, e.originalEvent.clientX, e.originalEvent.clientY), 250);
      });
      marker.on('mouseout', () => { clearTimeout(hoverTimeout); hideHoverCard(); });
      marker.on('click', () => hideHoverCard());

      markerGroup.addLayer(marker);
    });

    if (markerGroup.getLayers().length > 0) {
      try { mapInstance.fitBounds(markerGroup.getBounds(), { padding: [30, 30] }); } catch(e) {}
    }
  }

  function renderChart(rows, vars, labelVar, numVar) {
    mapDiv.style.display = 'none';
    chartDiv.style.display = 'block';

    const top = rows.slice(0, 40);
    const labels = top.map(r => r[labelVar]?.value || '?');
    const values = top.map(r => parseFloat(r[numVar]?.value) || 0);

    if (!chartInstance) {
      chartInstance = echarts.init(chartDiv, ctx.theme.dark ? 'dark' : null);
    }
    chartInstance.setOption({
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis' },
      xAxis: { type: 'category', data: labels, axisLabel: { rotate: 35, fontSize: 10, color: C.text } },
      yAxis: { type: 'value', axisLabel: { color: C.text } },
      series: [{ type: 'bar', data: values, itemStyle: { color: C.accent }, barMaxWidth: 40 }],
      grid: { left: 60, right: 20, top: 20, bottom: 90 },
    }, true);
  }

  function renderTableOnly(rows, vars) {
    mapDiv.style.display = 'none';
    chartDiv.style.display = 'none';
    // show a message in vizPane
    vizPane.querySelectorAll('.table-msg').forEach(e => e.remove());
    const msg = document.createElement('div');
    msg.className = 'table-msg';
    msg.style.cssText = `position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:${C.text};opacity:.4;font-size:13px;`;
    msg.textContent = 'Table view — see results on the right';
    vizPane.appendChild(msg);
  }

  async function runQuery() {
    if (isRunning) return;
    isRunning = true;
    hideError();
    runBtn.disabled = true;
    runBtn.textContent = '⏳ Running…';
    setStatus('Running query…');

    const sparql = editorOpen ? editorArea.value : currentSparql();
    const url = 'https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(sparql);

    try {
      const res = await ctx.data.http({ url, timeoutMs: 25000, headers: { 'Accept': 'application/sparql-results+json' } });

      if (res.status !== 200) {
        // Surface the actual error text, keep previous results on screen
        const errText = res.text || `HTTP ${res.status}`;
        showError(`Query failed (HTTP ${res.status}):\n${errText}`);
        setStatus(lastResults ? `Showing previous results` : 'Query failed');
        // re-render previous results if we have them
        if (lastResults) {
          applyResults(lastResults.rows, lastResults.vars);
        }
        return;
      }

      const bindings = res.data?.results?.bindings || [];
      const vars = res.data?.head?.vars || [];

      if (!bindings.length) {
        showError('Query returned 0 results. The query may have timed out or returned nothing. Try adding a LIMIT or narrowing the filter.');
        setStatus(lastResults ? 'Showing previous results (new query was empty)' : 'No results');
        if (lastResults) applyResults(lastResults.rows, lastResults.vars);
        return;
      }

      // deduplicate by ?item
      const seen = new Set();
      const deduped = bindings.filter(r => {
        const id = r.item?.value;
        if (!id) return true;
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      });

      lastResults = { rows: deduped, vars };
      hideError();
      applyResults(deduped, vars);

    } catch (err) {
      const msg = err?.message || String(err);
      showError(`Network or parse error:\n${msg}`);
      setStatus(lastResults ? 'Showing previous results' : 'Error');
      if (lastResults) applyResults(lastResults.rows, lastResults.vars);
    } finally {
      isRunning = false;
      runBtn.disabled = false;
      runBtn.textContent = '▶ Run';
    }
  }

  function applyResults(rows, vars) {
    currentRows = rows;
    currentVars = vars;
    const detection = detectMode(rows, vars);
    currentMode = detection;

    const modeEmoji = detection.mode === 'map' ? '🗺️ Map' : detection.mode === 'chart' ? '📊 Chart' : '📋 Table';
    const modeBg = detection.mode === 'map' ? '#1a7a4a' : detection.mode === 'chart' ? '#7a4a1a' : '#4a4a7a';
    setStatus(detection.reason, { text: modeEmoji, bg: modeBg, fg: '#fff' });

    if (detection.mode === 'map') {
      renderMap(rows, vars, detection.coordVar);
    } else if (detection.mode === 'chart') {
      renderChart(rows, vars, detection.labelVar, detection.numVar);
    } else {
      renderTableOnly(rows, vars);
    }

    filterText = filterInput.value.toLowerCase();
    renderTable();
  }

  function toggleEditor() {
    editorOpen = !editorOpen;
    editorPanel.style.display = editorOpen ? 'flex' : 'none';
    sparqlBtn.style.background = editorOpen ? C.accent : 'transparent';
    sparqlBtn.style.color = editorOpen ? '#fff' : C.accent;
    if (editorOpen) editorArea.focus();
  }

  function selectQuestion(i) {
    activeIdx = i;
    ctx.setState({ activeIdx });
    qBtns.forEach((b, j) => {
      b.style.background = j === i ? C.accent : C.background;
      b.style.color = j === i ? '#fff' : C.text;
    });
    const q = QUESTIONS_FINAL[i];
    editorArea.value = editedQueries[q.id] !== undefined ? editedQueries[q.id] : q.sparql;
    lastResults = null; // reset previous results when switching questions
    runQuery();
  }

  // ── initial load ──────────────────────────────────────────────────────────
  setStatus('Loading…');
  // Restore editedQueries from state
  editedQueries = ctx.state.editedQueries ? { ...ctx.state.editedQueries } : {};
  // Set initial editor content
  const initQ = QUESTIONS_FINAL[activeIdx];
  editorArea.value = editedQueries[initQ.id] !== undefined ? editedQueries[initQ.id] : initQ.sparql;

  await runQuery();
}
