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

  // ── libs: each one optional, so a CDN hiccup degrades one view, not the widget
  let L = null;
  try {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css';
    document.head.appendChild(link);
    L = (await import('https://esm.sh/leaflet@1.9.4')).default;
    L.Icon.Default.mergeOptions({
      iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
      iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
      shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
    });
  } catch (e) { L = null; }

  // ── state ─────────────────────────────────────────────────────────────────
  let activeIdx = typeof ctx.state.activeIdx === 'number' ? ctx.state.activeIdx : 0;
  let editorOpen = false;
  const st0 = ctx.state || {};
  let pins = st0.pins && typeof st0.pins === 'object' ? { ...st0.pins } : {};   // qid -> {label}
  let sorts = st0.sorts && typeof st0.sorts === 'object' ? { ...st0.sorts } : {}; // question id -> {v, dir}
  let pinnedOnly = !!st0.pinnedOnly;
  let selQid = st0.sel || null;
  let binFilter = null;
  let lastRunAt = 0;
  const markersById = new Map();
  const emit = (n, p) => { try { if (typeof ctx.emit === 'function') ctx.emit(n, p); } catch (e) {} };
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
  const pinBar = document.createElement('div');
  pinBar.style.cssText = `display:flex;align-items:center;gap:6px;padding:4px 8px;font-size:11px;border-bottom:1px solid ${C.grid};`;
  const pinBtn = document.createElement('button');
  pinBtn.style.cssText = `padding:2px 8px;border-radius:10px;border:1px solid ${C.grid};cursor:pointer;font-size:11px;background:transparent;color:${C.text};`;
  pinBtn.onclick = () => { pinnedOnly = !pinnedOnly; ctx.setState({ pinnedOnly }); renderTable(); };
  const countEl = document.createElement('span');
  countEl.style.cssText = 'margin-left:auto;opacity:.6;';
  pinBar.appendChild(pinBtn); pinBar.appendChild(countEl);
  rightPanel.appendChild(pinBar);
  const histWrap = document.createElement('div');
  histWrap.style.cssText = `flex-shrink:0;border-bottom:1px solid ${C.grid};`;
  rightPanel.appendChild(histWrap);

  const tableWrap = document.createElement('div');
  tableWrap.style.cssText = `flex:1;overflow-y:auto;`;
  rightPanel.appendChild(tableWrap);

  // hover card
  hoverCard = document.createElement('div');
  hoverCard.style.cssText = `position:fixed;z-index:9999;background:${C.background};border:1px solid ${C.grid};border-radius:10px;padding:0;box-shadow:0 8px 24px #0006;width:260px;pointer-events:none;display:none;overflow:hidden;`;
  document.body.appendChild(hoverCard);
  ctx.onCleanup(() => hoverCard.remove());

  // ── map init ──────────────────────────────────────────────────────────────
  if (L) {
    try {
      mapInstance = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView([20, 0], 2);
      L.tileLayer(ctx.map.tileUrl('dataviz'), { attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom }).addTo(mapInstance);
      markerGroup = L.featureGroup().addTo(mapInstance);
    } catch (e) { mapInstance = null; markerGroup = null; }
  }
    const ro = new ResizeObserver(() => { mapInstance && mapInstance.invalidateSize(); });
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

  const ageEl = document.createElement('span');
  ageEl.style.cssText = 'margin-left:auto;font-size:11px;white-space:nowrap;';
  function updateAge() {
    if (!lastRunAt) { ageEl.textContent = ''; return; }
    const m = Math.floor((Date.now() - lastRunAt) / 60000);
    ageEl.textContent = m < 1 ? 'updated just now' : 'updated ' + m + ' min ago';
    ageEl.style.color = m >= 15 ? '#e0a030' : 'inherit';
    ageEl.title = m >= 15 ? 'Data may be stale — press Run to refresh' : '';
  }
  const ageTimer = setInterval(updateAge, 30000);
  ctx.onCleanup(() => clearInterval(ageTimer));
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
    updateAge();
    statusBar.appendChild(ageEl);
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

  const isNum = v => v != null && v !== '' && !isNaN(parseFloat(v)) && !/Q\d+/.test(v) && !String(v).startsWith('http');
  function numVarOf(rows, vars) {
    const skip = /label|item|article|image|url|coord|location|date|inception|iata/i;
    return vars.find(v => !skip.test(v) && rows.some(r => isNum(r[v]?.value))) || null;
  }
  function keyOf(row, idx) { return itemId(row.item?.value) || ('r' + idx); }
  function visibleRows() {
    const vars = currentVars;
    const displayVars = vars.filter(v => v !== 'image' && v !== 'article');
    let rows = currentRows.map((r, i) => ({ r, k: keyOf(r, i) }));
    if (filterText) rows = rows.filter(x => displayVars.some(v => (x.r[v]?.value || '').toLowerCase().includes(filterText)));
    if (pinnedOnly) rows = rows.filter(x => pins[x.k]);
    const nv = numVarOf(currentRows, vars);
    if (binFilter && nv) rows = rows.filter(x => { const n = parseFloat(x.r[nv]?.value); return n >= binFilter.lo && (n < binFilter.hi || (binFilter.last && n <= binFilter.hi)); });
    const sort = sorts[QUESTIONS_FINAL[activeIdx].id];
    if (sort && vars.includes(sort.v)) {
      const d = sort.dir === 'desc' ? -1 : 1;
      rows.sort((a, b) => {
        const x = a.r[sort.v]?.value ?? '', y = b.r[sort.v]?.value ?? '';
        if (isNum(x) && isNum(y)) return (parseFloat(x) - parseFloat(y)) * d;
        return String(x).localeCompare(String(y)) * d;
      });
    }
    return rows;
  }

  function renderHist() {
    histWrap.innerHTML = '';
    const nv = numVarOf(currentRows, currentVars);
    if (!nv) return;
    const vals = currentRows.map(r => parseFloat(r[nv]?.value)).filter(n => isFinite(n));
    if (vals.length < 3) return;
    const lo = Math.min(...vals), hi = Math.max(...vals), B = 12, w = (hi - lo) / B || 1;
    const bins = Array.from({ length: B }, (_, i) => ({ lo: lo + i * w, hi: lo + (i + 1) * w, n: 0, last: i === B - 1 }));
    vals.forEach(n => { bins[Math.min(B - 1, Math.floor((n - lo) / w))].n++; });
    const mx = Math.max(...bins.map(b => b.n)), W = 264, H = 54;
    let svg = `<svg viewBox="0 0 ${W} ${H + 14}" width="100%" style="display:block;padding:4px 8px;box-sizing:border-box" role="img" aria-label="Distribution of ${nv}">`;
    bins.forEach((b, i) => {
      const h = Math.max(1, (b.n / mx) * H), x = i * (W / B) + 1, on = binFilter && binFilter.lo === b.lo;
      svg += `<rect data-b="${i}" x="${x}" y="${H - h}" width="${W / B - 2}" height="${h}" rx="2" fill="${C.accent}" opacity="${binFilter ? (on ? 1 : 0.25) : 0.75}" style="cursor:pointer"><title>${b.lo.toLocaleString(undefined, { maximumFractionDigits: 1 })} to ${b.hi.toLocaleString(undefined, { maximumFractionDigits: 1 })}: ${b.n}</title></rect>`;
    });
    svg += `<text x="1" y="${H + 11}" font-size="9" fill="${C.text}" opacity=".6">${nv} ${lo.toLocaleString(undefined, { maximumFractionDigits: 1 })}</text><text x="${W - 1}" y="${H + 11}" font-size="9" text-anchor="end" fill="${C.text}" opacity=".6">${hi.toLocaleString(undefined, { maximumFractionDigits: 1 })}</text></svg>`;
    histWrap.innerHTML = svg;
    histWrap.querySelectorAll('rect[data-b]').forEach(el => {
      el.onclick = () => {
        const b = bins[+el.dataset.b];
        binFilter = binFilter && binFilter.lo === b.lo ? null : { lo: b.lo, hi: b.hi, last: b.last };
        renderHist(); renderTable();
      };
    });
  }

  function togglePin(k, row) {
    if (pins[k]) delete pins[k]; else pins[k] = { label: row.itemLabel?.value || k };
    ctx.setState({ pins });
    const m = markersById.get(k);
    if (m) m.setStyle({ fillColor: pins[k] ? '#f5a623' : C.accent, radius: pins[k] ? 9 : 7 });
    emit('pins', Object.keys(pins));
    renderTable();
  }

  function selectRow(k, row, fly) {
    selQid = k; ctx.setState({ sel: k });
    const c = currentMode?.coordVar ? parseCoord(row[currentMode.coordVar]?.value) : null;
    if (c && fly && mapInstance) mapInstance.flyTo([c.lat, c.lng], 8, { duration: 0.8 });
    emit('item', { qid: itemId(row.item?.value), label: row.itemLabel?.value || null, lat: c ? c.lat : null, lng: c ? c.lng : null, source: 'wikidata' });
    renderTable();
  }

  function renderTable() {
    const vars = currentVars;
    const displayVars = vars.filter(v => v !== 'image' && v !== 'article');
    const rows = visibleRows();
    const nPins = Object.keys(pins).length;
    pinBtn.textContent = (pinnedOnly ? '★ Pinned only' : '☆ Pinned') + ' (' + nPins + ')';
    pinBtn.style.background = pinnedOnly ? C.accent : 'transparent';
    pinBtn.style.color = pinnedOnly ? '#fff' : C.text;
    countEl.textContent = rows.length + ' / ' + currentRows.length + (binFilter ? ' · range' : '');
    const sort = sorts[QUESTIONS_FINAL[activeIdx].id];

    tableWrap.innerHTML = '';
    if (!rows.length) {
      tableWrap.innerHTML = `<div style="padding:20px;text-align:center;opacity:.5;font-size:13px;">${pinnedOnly && !nPins ? 'Nothing pinned yet — click the star on a row.' : 'No results'}</div>`;
      return;
    }

    const tbl = document.createElement('table');
    tbl.style.cssText = 'width:100%;border-collapse:collapse;font-size:11px;';
    const hbg = ctx.theme.dark ? '#1a1a2e' : '#e8edf2';
    const hr = document.createElement('tr');
    hr.style.cssText = `background:${C.grid};`;
    const th0 = document.createElement('th');
    th0.style.cssText = `position:sticky;top:0;background:${hbg};width:18px;`;
    hr.appendChild(th0);
    for (const v of displayVars) {
      const th = document.createElement('th');
      th.textContent = v + (sort && sort.v === v ? (sort.dir === 'desc' ? ' ▼' : ' ▲') : '');
      th.title = 'Sort by ' + v;
      th.style.cssText = `padding:5px 7px;text-align:left;font-weight:600;color:${C.text};white-space:nowrap;position:sticky;top:0;background:${hbg};cursor:pointer;`;
      th.onclick = () => {
        const qid = QUESTIONS_FINAL[activeIdx].id;
        const cur = sorts[qid];
        if (!cur || cur.v !== v) sorts[qid] = { v, dir: 'asc' };
        else if (cur.dir === 'asc') sorts[qid] = { v, dir: 'desc' };
        else delete sorts[qid];
        ctx.setState({ sorts });
        renderTable();
      };
      hr.appendChild(th);
    }
    const thLinks = document.createElement('th');
    thLinks.textContent = '🔗';
    thLinks.style.cssText = `padding:5px 7px;text-align:center;font-weight:600;color:${C.text};position:sticky;top:0;background:${hbg};`;
    hr.appendChild(thLinks);
    const thead = document.createElement('thead');
    thead.appendChild(hr);
    tbl.appendChild(thead);

    const tbody = document.createElement('tbody');
    rows.forEach(({ r: row, k }) => {
      const tr = document.createElement('tr');
      const isSel = k === selQid;
      tr.style.cssText = `border-bottom:1px solid ${C.grid};cursor:pointer;${isSel ? 'background:' + C.accent + '33;' : ''}`;
      tr.onmouseenter = (e) => {
        clearTimeout(hoverTimeout);
        hoverTimeout = setTimeout(() => renderHoverCard(row, vars, e.clientX, e.clientY), 300);
      };
      tr.onmouseleave = () => { clearTimeout(hoverTimeout); hideHoverCard(); };
      tr.onclick = () => selectRow(k, row, true);

      const tdPin = document.createElement('td');
      tdPin.textContent = pins[k] ? '★' : '☆';
      tdPin.title = pins[k] ? 'Unpin' : 'Pin';
      tdPin.style.cssText = `padding:5px 4px 5px 7px;color:${pins[k] ? '#f5a623' : C.text};opacity:${pins[k] ? 1 : .5};`;
      tdPin.onclick = e => { e.stopPropagation(); togglePin(k, row); };
      tr.appendChild(tdPin);

      for (const v of displayVars) {
        const td = document.createElement('td');
        let val = row[v]?.value || '';
        if (/date|inception/i.test(v) && val) val = val.slice(0, 10);
        else if (isNum(val)) val = parseFloat(val).toLocaleString();
        else if (val.startsWith('http')) val = val.split('/').pop();
        td.textContent = val;
        td.style.cssText = `padding:5px 7px;color:${C.text};max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;`;
        tr.appendChild(td);
      }

      const tdLinks = document.createElement('td');
      tdLinks.style.cssText = 'padding:5px 7px;text-align:center;white-space:nowrap;';
      const qid = itemId(row.item?.value);
      const articleUrl = row.article?.value;
      for (const [href, txt, ttl] of [[qid && `https://www.wikidata.org/wiki/${qid}`, 'W', 'Wikidata'], [articleUrl, 'WP', 'Wikipedia']]) {
        if (!href) continue;
        const a = document.createElement('a');
        a.href = href; a.target = '_blank'; a.textContent = txt; a.title = ttl;
        a.style.cssText = `color:${C.accent};text-decoration:none;font-weight:700;margin-right:4px;font-size:11px;`;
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
    if (!mapInstance || !markerGroup) return renderTableOnly(rows, vars, 'Map library unavailable — showing the table.');
    vizPane.querySelectorAll('.table-msg').forEach(e => e.remove());
    markersById.clear();
    mapDiv.style.display = 'block';
    chartDiv.style.display = 'none';
    markerGroup.clearLayers();
    mapInstance.invalidateSize();

    rows.forEach((row, ri) => {
      const c = parseCoord(row[coordVar]?.value);
      if (!c) return;
      const mk = keyOf(row, ri);
      const label = row.itemLabel?.value || '?';
      const marker = L.circleMarker([c.lat, c.lng], {
        radius: pins[mk] ? 9 : 7, fillColor: pins[mk] ? '#f5a623' : C.accent, color: '#fff', weight: 1.5, fillOpacity: 0.85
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
      marker.on('click', () => { hideHoverCard(); selectRow(mk, row, false); });
      markersById.set(mk, marker);

      markerGroup.addLayer(marker);
    });

    if (markerGroup.getLayers().length > 0) {
      try { mapInstance.fitBounds(markerGroup.getBounds(), { padding: [30, 30] }); } catch(e) {}
    }
  }

  function renderChart(rows, vars, labelVar, numVar) {
    mapDiv.style.display = 'none';
    chartDiv.style.display = 'block';
    const top = rows.slice(0, 30).map((r, i) => ({ r, k: keyOf(r, i), l: r[labelVar]?.value || '?', v: parseFloat(r[numVar]?.value) || 0 }));
    const mx = Math.max(...top.map(t => t.v), 1), rowH = 20, W = 560, lw = 150;
    let svg = `<svg viewBox="0 0 ${W} ${top.length * rowH + 24}" width="100%" style="display:block" role="img" aria-label="${numVar} by ${labelVar}">`;
    top.forEach((t, i) => {
      const y = i * rowH + 10, bw = Math.max(1, (t.v / mx) * (W - lw - 70));
      svg += `<g data-k="${i}" style="cursor:pointer"><text x="${lw - 6}" y="${y + 12}" font-size="11" text-anchor="end" fill="${C.text}">${String(t.l).slice(0, 24).replace(/</g, '&lt;')}${pins[t.k] ? ' ★' : ''}</text><rect x="${lw}" y="${y}" width="${bw}" height="14" rx="3" fill="${pins[t.k] ? '#f5a623' : C.accent}" opacity="${t.k === selQid ? 1 : .75}"/><text x="${lw + bw + 5}" y="${y + 12}" font-size="10" fill="${C.text}" opacity=".7">${t.v.toLocaleString()}</text></g>`;
    });
    chartDiv.style.overflowY = 'auto';
    chartDiv.innerHTML = svg + '</svg>';
    chartDiv.querySelectorAll('g[data-k]').forEach(g => { g.onclick = () => { const t = top[+g.dataset.k]; selectRow(t.k, t.r, false); renderChart(rows, vars, labelVar, numVar); }; });
  }

  function renderTableOnly(rows, vars, why) {
    mapDiv.style.display = 'none';
    chartDiv.style.display = 'none';
    // show a message in vizPane
    vizPane.querySelectorAll('.table-msg').forEach(e => e.remove());
    const msg = document.createElement('div');
    msg.className = 'table-msg';
    msg.style.cssText = `position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:${C.text};opacity:.4;font-size:13px;`;
    msg.textContent = why || 'Table view — see results on the right';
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
      lastRunAt = Date.now();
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
    binFilter = null;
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
    renderHist();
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
