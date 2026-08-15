
export async function render(ctx) {
  // ── theme ──────────────────────────────────────────────────────────────────
  const T = ctx.theme.colors;

  // ── presets ───────────────────────────────────────────────────────────────
  const PRESETS = [
    {
      id: 'volcanoes', label: '🌋 Volcanoes',
      query: `SELECT ?item ?label ?coord ?elevation ?country WHERE {
  ?item wdt:P31/wdt:P279* wd:Q8072 ;
        wdt:P685 ?vnum ;
        rdfs:label ?label .
  OPTIONAL { ?item wdt:P625 ?coord }
  OPTIONAL { ?item wdt:P2044 ?elevation }
  OPTIONAL { ?item wdt:P17 ?countryE . ?countryE rdfs:label ?country FILTER(LANG(?country)='en') }
  FILTER(LANG(?label)='en')
} LIMIT 500`
    },
    {
      id: 'reactors', label: '⚛️ Reactors',
      query: `SELECT ?item ?label ?coord ?country ?status WHERE {
  ?item wdt:P31/wdt:P279* wd:Q134447 ;
        rdfs:label ?label .
  OPTIONAL { ?item wdt:P625 ?coord }
  OPTIONAL { ?item wdt:P17 ?cE . ?cE rdfs:label ?country FILTER(LANG(?country)='en') }
  OPTIONAL { ?item wdt:P5817 ?sE . ?sE rdfs:label ?status FILTER(LANG(?status)='en') }
  FILTER(LANG(?label)='en')
} LIMIT 500`
    },
    {
      id: 'buildings', label: '🏙️ Tall Buildings',
      query: `SELECT ?item ?label ?coord ?height ?country WHERE {
  ?item wdt:P31/wdt:P279* wd:Q41176 ;
        wdt:P2048 ?height ;
        rdfs:label ?label .
  FILTER(?height > 200)
  OPTIONAL { ?item wdt:P625 ?coord }
  OPTIONAL { ?item wdt:P17 ?cE . ?cE rdfs:label ?country FILTER(LANG(?country)='en') }
  FILTER(LANG(?label)='en')
} ORDER BY DESC(?height) LIMIT 300`
    },
    {
      id: 'unesco', label: '🏛️ UNESCO Sites',
      query: `SELECT ?item ?label ?coord ?country WHERE {
  ?item wdt:P31/wdt:P279* wd:Q9259 ;
        rdfs:label ?label .
  OPTIONAL { ?item wdt:P625 ?coord }
  OPTIONAL { ?item wdt:P17 ?cE . ?cE rdfs:label ?country FILTER(LANG(?country)='en') }
  FILTER(LANG(?label)='en')
} LIMIT 500`
    },
    {
      id: 'airports', label: '✈️ Airports',
      query: `SELECT ?item ?label ?coord ?iata ?country WHERE {
  ?item wdt:P31/wdt:P279* wd:Q1248784 ;
        wdt:P238 ?iata ;
        rdfs:label ?label .
  OPTIONAL { ?item wdt:P625 ?coord }
  OPTIONAL { ?item wdt:P17 ?cE . ?cE rdfs:label ?country FILTER(LANG(?country)='en') }
  FILTER(LANG(?label)='en')
} LIMIT 500`
    }
  ];

  // ── state ──────────────────────────────────────────────────────────────────
  let activeId   = ctx.state.activeId   || 'volcanoes';
  let queries    = ctx.state.queries    || {};
  let editorOpen = false;
  let results    = [];
  let mode       = '';
  let modeReason = '';
  let mapInst    = null, markerGroup = null, chartInst = null;
  let sortCol    = null, sortDir = 1;
  let imageCache = {};   // QID -> image URL (or null)

  // restore per-preset edits
  const getQuery = id => queries[id] || PRESETS.find(p => p.id === id).query;
  const saveQuery = (id, q) => { queries = { ...queries, [id]: q }; ctx.setState({ queries, activeId }); };

  // ── root layout ───────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `display:flex;flex-direction:column;height:100%;background:${T.background};color:${T.text};font-family:system-ui,sans-serif;overflow:hidden;`;

  // toolbar
  const toolbar = document.createElement('div');
  toolbar.style.cssText = `display:flex;flex-wrap:wrap;gap:6px;padding:8px;border-bottom:1px solid ${T.grid};align-items:center;flex-shrink:0;`;
  ctx.mount.appendChild(toolbar);

  // preset buttons
  const btnEls = {};
  PRESETS.forEach(p => {
    const b = document.createElement('button');
    b.textContent = p.label;
    b.style.cssText = `padding:4px 10px;border-radius:6px;border:1px solid ${T.grid};background:${T.background};color:${T.text};cursor:pointer;font-size:12px;`;
    b.onclick = () => selectPreset(p.id);
    toolbar.appendChild(b);
    btnEls[p.id] = b;
  });

  const spacer = document.createElement('div'); spacer.style.flex = '1'; toolbar.appendChild(spacer);

  // mode badge
  const modeBadge = document.createElement('span');
  modeBadge.style.cssText = `font-size:11px;padding:3px 8px;border-radius:10px;background:${T.grid};color:${T.text};opacity:0.8;display:none;`;
  toolbar.appendChild(modeBadge);

  // editor toggle
  const editorToggle = document.createElement('button');
  editorToggle.textContent = '{ } Edit SPARQL';
  editorToggle.style.cssText = `padding:4px 10px;border-radius:6px;border:1px solid ${T.accent};background:transparent;color:${T.accent};cursor:pointer;font-size:12px;`;
  editorToggle.onclick = () => { editorOpen = !editorOpen; editorPanel.style.display = editorOpen ? 'flex' : 'none'; editorToggle.style.background = editorOpen ? T.accent : 'transparent'; editorToggle.style.color = editorOpen ? T.background : T.accent; };
  toolbar.appendChild(editorToggle);

  // ── editor panel ──────────────────────────────────────────────────────────
  const editorPanel = document.createElement('div');
  editorPanel.style.cssText = `display:none;flex-direction:row;gap:6px;padding:8px;border-bottom:1px solid ${T.grid};flex-shrink:0;`;
  ctx.mount.appendChild(editorPanel);

  const textarea = document.createElement('textarea');
  textarea.style.cssText = `flex:1;min-height:120px;background:${T.background};color:${T.text};border:1px solid ${T.grid};border-radius:6px;padding:8px;font-family:monospace;font-size:12px;resize:vertical;tab-size:2;`;
  textarea.addEventListener('keydown', e => {
    if (e.key === 'Tab') { e.preventDefault(); const s = textarea.selectionStart, en = textarea.selectionEnd; textarea.value = textarea.value.substring(0,s)+'  '+textarea.value.substring(en); textarea.selectionStart = textarea.selectionEnd = s+2; }
    if ((e.ctrlKey||e.metaKey) && e.key === 'Enter') runQuery();
  });
  editorPanel.appendChild(textarea);

  const editorBtns = document.createElement('div');
  editorBtns.style.cssText = `display:flex;flex-direction:column;gap:6px;`;
  editorPanel.appendChild(editorBtns);

  const makeBtn = (label, color, fn) => {
    const b = document.createElement('button');
    b.textContent = label; b.onclick = fn;
    b.style.cssText = `padding:6px 12px;border-radius:6px;border:none;background:${color};color:#fff;cursor:pointer;font-size:12px;white-space:nowrap;`;
    editorBtns.appendChild(b); return b;
  };
  makeBtn('▶ Run', T.accent, () => runQuery());
  makeBtn('↺ Reset', '#888', () => { saveQuery(activeId, PRESETS.find(p=>p.id===activeId).query); textarea.value = getQuery(activeId); runQuery(); });

  // ── content area ──────────────────────────────────────────────────────────
  const content = document.createElement('div');
  content.style.cssText = `display:flex;flex:1;overflow:hidden;min-height:0;`;
  ctx.mount.appendChild(content);

  // left: map or chart
  const vizPane = document.createElement('div');
  vizPane.style.cssText = `flex:1;position:relative;min-width:0;`;
  content.appendChild(vizPane);

  const mapDiv = document.createElement('div');
  mapDiv.style.cssText = `width:100%;height:100%;`;
  vizPane.appendChild(mapDiv);

  const chartDiv = document.createElement('div');
  chartDiv.style.cssText = `width:100%;height:100%;display:none;overflow:hidden;`;
  vizPane.appendChild(chartDiv);

  // right: table
  const tablePane = document.createElement('div');
  tablePane.style.cssText = `width:320px;display:flex;flex-direction:column;border-left:1px solid ${T.grid};overflow:hidden;flex-shrink:0;`;
  content.appendChild(tablePane);

  const tableHeader = document.createElement('div');
  tableHeader.style.cssText = `padding:6px 10px;font-size:12px;font-weight:600;border-bottom:1px solid ${T.grid};flex-shrink:0;`;
  tablePane.appendChild(tableHeader);

  const tableScroll = document.createElement('div');
  tableScroll.style.cssText = `flex:1;overflow:auto;`;
  tablePane.appendChild(tableScroll);

  // loading overlay
  const loading = document.createElement('div');
  loading.style.cssText = `position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:${T.background}cc;font-size:14px;z-index:20;`;
  loading.textContent = 'Loading…';
  vizPane.appendChild(loading);

  // ── hover card ────────────────────────────────────────────────────────────
  const hoverCard = document.createElement('div');
  hoverCard.style.cssText = `position:fixed;z-index:9999;background:${T.background};border:1px solid ${T.grid};border-radius:10px;box-shadow:0 4px 20px #0008;padding:12px;width:240px;pointer-events:none;display:none;transition:opacity 0.1s;`;
  document.body.appendChild(hoverCard);
  ctx.onCleanup(() => hoverCard.remove());

  let hoverTimeout = null;
  function showHover(e, row, cols) {
    clearTimeout(hoverTimeout);
    buildHoverCard(row, cols);
    positionHover(e);
    hoverCard.style.display = 'block';
  }
  function hideHover() {
    hoverTimeout = setTimeout(() => { hoverCard.style.display = 'none'; }, 120);
  }
  function positionHover(e) {
    const x = e.clientX + 14, y = e.clientY - 10;
    const w = 240, h = hoverCard.offsetHeight || 160;
    hoverCard.style.left = (x + w > window.innerWidth ? x - w - 28 : x) + 'px';
    hoverCard.style.top  = (y + h > window.innerHeight ? y - h : y) + 'px';
  }
  function buildHoverCard(row, cols) {
    const qid = qidOf(row);
    const imgUrl = qid ? imageCache[qid] : undefined;
    const label = valOf(row, cols, ['label','name','title','itemLabel']);
    const desc  = descriptionOf(row, cols);
    const wdLink  = qid ? `https://www.wikidata.org/wiki/${qid}` : null;
    const wpTitle = label ? encodeURIComponent(label.replace(/ /g,'_')) : null;
    const wpLink  = wpTitle ? `https://en.wikipedia.org/wiki/${wpTitle}` : null;

    hoverCard.innerHTML = '';

    if (imgUrl) {
      const img = document.createElement('img');
      img.src = ctx.image(imgUrl);
      img.style.cssText = `width:100%;height:120px;object-fit:cover;border-radius:6px;margin-bottom:8px;display:block;`;
      img.onerror = () => img.remove();
      hoverCard.appendChild(img);
    } else if (qid && imageCache[qid] === undefined) {
      // fetch image asynchronously
      fetchImage(qid).then(url => {
        imageCache[qid] = url || null;
        if (hoverCard.style.display !== 'none') buildHoverCard(row, cols);
      });
    }

    if (label) {
      const h = document.createElement('div');
      h.textContent = label;
      h.style.cssText = `font-weight:700;font-size:13px;margin-bottom:4px;color:${T.text};`;
      hoverCard.appendChild(h);
    }
    if (desc) {
      const d = document.createElement('div');
      d.textContent = desc;
      d.style.cssText = `font-size:11px;color:${T.text};opacity:0.7;margin-bottom:6px;line-height:1.4;`;
      hoverCard.appendChild(d);
    }

    const links = document.createElement('div');
    links.style.cssText = `display:flex;gap:8px;flex-wrap:wrap;pointer-events:auto;`;
    if (wdLink) {
      const a = document.createElement('a');
      a.href = wdLink; a.target = '_blank'; a.textContent = 'Wikidata ↗';
      a.style.cssText = `font-size:11px;color:${T.accent};text-decoration:none;`;
      links.appendChild(a);
    }
    if (wpLink) {
      const a = document.createElement('a');
      a.href = wpLink; a.target = '_blank'; a.textContent = 'Wikipedia ↗';
      a.style.cssText = `font-size:11px;color:${T.accent};text-decoration:none;`;
      links.appendChild(a);
    }
    if (links.children.length) hoverCard.appendChild(links);
    hoverCard.style.pointerEvents = 'auto';
  }

  // ── helpers ───────────────────────────────────────────────────────────────
  function qidOf(row) {
    const v = row.item?.value || row.entity?.value || row.subject?.value;
    if (!v) return null;
    const m = v.match(/Q\d+$/);
    return m ? m[0] : null;
  }

  function valOf(row, cols, names) {
    for (const n of names) {
      if (row[n]?.value) return row[n].value;
    }
    for (const c of cols) {
      if (row[c]?.value && names.some(n => c.toLowerCase().includes(n))) return row[c].value;
    }
    return null;
  }

  function descriptionOf(row, cols) {
    // pick a secondary text field that isn't the label
    const labelVal = valOf(row, cols, ['label','name','title','itemLabel']);
    for (const c of cols) {
      const v = row[c]?.value;
      if (!v || v === labelVal) continue;
      if (['item','entity','subject','coord','image','img'].some(x => c.toLowerCase().includes(x))) continue;
      if (isNumeric(v)) return `${c}: ${formatNum(v)}`;
      if (v.length < 80) return `${c}: ${v}`;
    }
    return null;
  }

  async function fetchImage(qid) {
    try {
      const url = `https://www.wikidata.org/w/api.php?action=wbgetclaims&entity=${qid}&property=P18&format=json&origin=*`;
      const r = await ctx.data.http({ url, cacheSeconds: 86400 });
      if (r.status !== 200) return null;
      const claims = r.data?.claims?.P18;
      if (!claims?.length) return null;
      const filename = claims[0].mainsnak?.datavalue?.value;
      if (!filename) return null;
      // Wikimedia Commons thumbnail URL
      const clean = filename.replace(/ /g, '_');
      const md5 = await md5Hash(clean);
      return `https://upload.wikimedia.org/wikipedia/commons/thumb/${md5[0]}/${md5.substring(0,2)}/${encodeURIComponent(clean)}/320px-${encodeURIComponent(clean)}`;
    } catch { return null; }
  }

  async function md5Hash(str) {
    const buf = await crypto.subtle.digest('MD5', new TextEncoder().encode(str)).catch(() => null);
    if (!buf) return fallbackMd5(str);
    return Array.from(new Uint8Array(buf)).map(b=>b.toString(16).padStart(2,'0')).join('');
  }

  // MD5 is not available in SubtleCrypto (SHA only) — use a pure-JS version
  function fallbackMd5(str) {
    // We use a tiny md5 for Wikimedia path generation
    // Dynamically import from CDN
    return import('https://esm.sh/md5@2').then(m => (m.default || m)(str)).catch(() => 'xx');
  }

  function parseCoord(v) {
    if (!v) return null;
    const m = v.match(/Point\(([-\d.]+)\s+([-\d.]+)\)/i);
    if (!m) return null;
    return { lng: parseFloat(m[1]), lat: parseFloat(m[2]) };
  }

  function isNumeric(v) { return v !== '' && !isNaN(Number(v)); }
  function formatNum(v) {
    const n = Number(v);
    if (Math.abs(n) > 1e6) return (n/1e6).toFixed(1)+'M';
    if (Math.abs(n) > 1e3) return n.toLocaleString(undefined,{maximumFractionDigits:0});
    return n.toLocaleString(undefined,{maximumFractionDigits:2});
  }

  function detectMode(rows, cols) {
    if (!rows.length) return { mode: 'table', reason: 'No rows returned' };
    const coordCol = cols.find(c => rows.some(r => parseCoord(r[c]?.value)));
    if (coordCol) {
      const mappable = rows.filter(r => parseCoord(r[coordCol]?.value)).length;
      return { mode: 'map', reason: `Found coordinate field "${coordCol}" — ${mappable} of ${rows.length} rows are mappable`, coordCol };
    }
    const labelCol = cols.find(c => rows.every(r => r[c]?.value && !isNumeric(r[c].value)));
    const numCol   = cols.find(c => c !== labelCol && rows.some(r => isNumeric(r[c]?.value)));
    if (labelCol && numCol) {
      return { mode: 'chart', reason: `No coordinates found — using "${labelCol}" (labels) × "${numCol}" (values) as a bar chart`, labelCol, numCol };
    }
    return { mode: 'table', reason: 'No coordinates or label+number pair found — showing raw table' };
  }

  // ── map init ───────────────────────────────────────────────────────────────
  async function initMap() {
    if (mapInst) return;
    const L = (await import('https://esm.sh/leaflet@1.9.4')).default;
    const link = document.createElement('link');
    link.rel = 'stylesheet'; link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css';
    document.head.appendChild(link);

    const mcLink1 = document.createElement('link');
    mcLink1.rel = 'stylesheet'; mcLink1.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.css';
    document.head.appendChild(mcLink1);
    const mcLink2 = document.createElement('link');
    mcLink2.rel = 'stylesheet'; mcLink2.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.Default.css';
    document.head.appendChild(mcLink2);

    L.Icon.Default.mergeOptions({
      iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
      iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
      shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png'
    });

    mapInst = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView([20, 0], 2);
    L.tileLayer(ctx.map.tileUrl('dataviz'), { attribution: ctx.map.attributionFor('dataviz'), maxZoom: ctx.map.maxZoom }).addTo(mapInst);

    ctx.onThemeChange(() => {
      // tile layer re-skin
      mapInst.eachLayer(l => { if (l._url) l.setUrl(ctx.map.tileUrl('dataviz')); });
    });

    const ro = new ResizeObserver(() => mapInst && mapInst.invalidateSize());
    ro.observe(ctx.mount);
    ctx.onCleanup(() => ro.disconnect());
    ctx.onCleanup(() => { if (mapInst) { mapInst.remove(); mapInst = null; } });
  }

  async function renderMap(rows, cols, coordCol) {
    await initMap();
    const L = (await import('https://esm.sh/leaflet@1.9.4')).default;
    const mc = await import('https://esm.sh/leaflet.markercluster@1');

    mapDiv.style.display = 'block';
    chartDiv.style.display = 'none';

    if (markerGroup) { mapInst.removeLayer(markerGroup); }
    markerGroup = L.markerClusterGroup({ maxClusterRadius: 40 });

    rows.forEach(row => {
      const c = parseCoord(row[coordCol]?.value);
      if (!c) return;
      const label = valOf(row, cols, ['label','name','title','itemLabel']) || 'Unknown';
      const qid = qidOf(row);
      const wdLink = qid ? `https://www.wikidata.org/wiki/${qid}` : null;
      const wpLink = label ? `https://en.wikipedia.org/wiki/${encodeURIComponent(label.replace(/ /g,'_'))}` : null;

      const extraFields = cols
        .filter(c2 => c2 !== coordCol && !['item','entity','subject'].includes(c2))
        .map(c2 => {
          const v = row[c2]?.value;
          if (!v || v === label) return '';
          if (isNumeric(v)) return `<div style="font-size:11px"><b>${c2}:</b> ${formatNum(v)}</div>`;
          return `<div style="font-size:11px"><b>${c2}:</b> ${v}</div>`;
        }).filter(Boolean).slice(0,4).join('');

      const linksHtml = [
        wdLink ? `<a href="${wdLink}" target="_blank" style="color:${T.accent};font-size:11px;text-decoration:none;">Wikidata ↗</a>` : '',
        wpLink ? `<a href="${wpLink}" target="_blank" style="color:${T.accent};font-size:11px;text-decoration:none;">Wikipedia ↗</a>` : ''
      ].filter(Boolean).join(' &nbsp; ');

      // image placeholder in popup — fill async
      const imgId = `img-${qid || Math.random().toString(36).slice(2)}`;
      const popupHtml = `
        <div style="width:200px;">
          <div id="${imgId}" style="width:100%;height:100px;background:${T.grid};border-radius:4px;margin-bottom:6px;overflow:hidden;display:flex;align-items:center;justify-content:center;font-size:11px;color:${T.text};opacity:0.5;">loading image…</div>
          <b style="font-size:12px;">${label}</b>
          ${extraFields}
          <div style="margin-top:4px;">${linksHtml}</div>
        </div>`;

      const marker = L.circleMarker([c.lat, c.lng], {
        radius: 6, fillColor: T.accent, color: '#fff', weight: 1, fillOpacity: 0.85
      });
      marker.bindPopup(popupHtml, { maxWidth: 220 });
      marker.on('popupopen', () => {
        const el = document.getElementById(imgId);
        if (!el) return;
        if (qid && imageCache[qid]) {
          el.innerHTML = `<img src="${ctx.image(imageCache[qid])}" style="width:100%;height:100%;object-fit:cover;">`;
        } else if (qid && imageCache[qid] === undefined) {
          fetchImage(qid).then(url => {
            imageCache[qid] = url || null;
            const el2 = document.getElementById(imgId);
            if (!el2) return;
            if (url) el2.innerHTML = `<img src="${ctx.image(url)}" style="width:100%;height:100%;object-fit:cover;">`;
            else el2.style.display = 'none';
          });
        } else { el.style.display = 'none'; }
      });
      markerGroup.addLayer(marker);
    });

    mapInst.addLayer(markerGroup);
    try { mapInst.fitBounds(markerGroup.getBounds(), { padding: [30, 30] }); } catch(e) {}
  }

  async function renderChart(rows, cols, labelCol, numCol) {
    mapDiv.style.display = 'none';
    chartDiv.style.display = 'block';
    chartDiv.innerHTML = '';

    const { default: ECharts } = await import('https://esm.sh/echarts@5');
    if (chartInst) { chartInst.dispose(); chartInst = null; }
    chartInst = ECharts.init(chartDiv, null, { renderer: 'canvas' });
    ctx.onCleanup(() => { if (chartInst) chartInst.dispose(); });

    const top40 = rows.slice(0, 40);
    const labels = top40.map(r => r[labelCol]?.value || '?');
    const values = top40.map(r => parseFloat(r[numCol]?.value) || 0);

    chartInst.setOption({
      backgroundColor: 'transparent',
      grid: { left: 180, right: 20, top: 10, bottom: 30 },
      xAxis: { type: 'value', axisLabel: { color: T.text, fontSize: 11 }, splitLine: { lineStyle: { color: T.grid } } },
      yAxis: { type: 'category', data: labels, axisLabel: { color: T.text, fontSize: 11 }, inverse: true },
      series: [{ type: 'bar', data: values, itemStyle: { color: T.accent }, label: { show: true, position: 'right', color: T.text, fontSize: 10, formatter: p => formatNum(p.value) } }],
      tooltip: { trigger: 'axis', backgroundColor: T.background, borderColor: T.grid, textStyle: { color: T.text } }
    });

    const ro = new ResizeObserver(() => chartInst?.resize());
    ro.observe(chartDiv);
    ctx.onCleanup(() => ro.disconnect());
  }

  function renderTable(rows, cols) {
    tableHeader.textContent = `${rows.length} rows`;
    tableScroll.innerHTML = '';
    if (!rows.length) { tableScroll.innerHTML = `<div style="padding:16px;font-size:12px;opacity:0.5;">No results</div>`; return; }

    const table = document.createElement('table');
    table.style.cssText = `width:100%;border-collapse:collapse;font-size:11px;`;

    // filter display cols (skip raw URIs that are just item links, skip coord)
    const displayCols = cols.filter(c => {
      const sample = rows.find(r => r[c]?.value);
      if (!sample) return false;
      const v = sample[c].value;
      if (v.startsWith('http') && !v.includes('wikidata.org/entity/Q')) return false;
      if (cols.some(c2 => parseCoord(rows.find(r=>r[c2]?.value)?.[c2]?.value)) && c.toLowerCase().includes('coord')) return false;
      return true;
    });

    const thead = document.createElement('thead');
    const hr = document.createElement('tr');
    displayCols.forEach(c => {
      const th = document.createElement('th');
      th.textContent = c + (sortCol === c ? (sortDir > 0 ? ' ▲' : ' ▼') : '');
      th.style.cssText = `text-align:left;padding:5px 8px;background:${T.grid};position:sticky;top:0;cursor:pointer;white-space:nowrap;`;
      th.onclick = () => {
        if (sortCol === c) sortDir *= -1; else { sortCol = c; sortDir = 1; }
        renderTable(rows, cols);
      };
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    const sorted = [...rows].sort((a, b) => {
      if (!sortCol) return 0;
      const av = a[sortCol]?.value || '', bv = b[sortCol]?.value || '';
      const an = parseFloat(av), bn = parseFloat(bv);
      if (!isNaN(an) && !isNaN(bn)) return sortDir * (an - bn);
      return sortDir * av.localeCompare(bv);
    });

    sorted.forEach(row => {
      const qid = qidOf(row);
      const label = valOf(row, cols, ['label','name','title','itemLabel']);
      const wdLink = qid ? `https://www.wikidata.org/wiki/${qid}` : null;
      const wpLink = label ? `https://en.wikipedia.org/wiki/${encodeURIComponent(label.replace(/ /g,'_'))}` : null;

      const tr = document.createElement('tr');
      tr.style.cssText = `cursor:pointer;`;
      tr.onmouseenter = e => { tr.style.background = T.grid; showHover(e, row, cols); };
      tr.onmouseleave = () => { tr.style.background = ''; hideHover(); };
      tr.onmousemove = e => positionHover(e);

      displayCols.forEach(c => {
        const td = document.createElement('td');
        td.style.cssText = `padding:4px 8px;border-bottom:1px solid ${T.grid}22;max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;`;
        const v = row[c]?.value || '';

        // item col → Wikidata link icon
        if ((c === 'item' || c === 'entity' || c === 'subject') && qid) {
          td.innerHTML = `<a href="${wdLink}" target="_blank" style="color:${T.accent};font-size:10px;text-decoration:none;">${qid}</a>`;
        } else if (c.toLowerCase().includes('label') || c.toLowerCase().includes('name') || c.toLowerCase().includes('title')) {
          // label col: label text + quick links
          const wrap = document.createElement('span');
          wrap.style.cssText = `display:flex;align-items:center;gap:4px;`;
          const txt = document.createElement('span');
          txt.textContent = v; txt.style.overflow = 'hidden'; txt.style.textOverflow = 'ellipsis';
          wrap.appendChild(txt);
          if (wdLink) {
            const a = document.createElement('a'); a.href = wdLink; a.target = '_blank'; a.textContent = 'W';
            a.title = 'Wikidata'; a.style.cssText = `color:${T.accent};font-size:9px;text-decoration:none;flex-shrink:0;`;
            wrap.appendChild(a);
          }
          if (wpLink) {
            const a = document.createElement('a'); a.href = wpLink; a.target = '_blank'; a.textContent = 'WP';
            a.title = 'Wikipedia'; a.style.cssText = `color:${T.accent};font-size:9px;text-decoration:none;flex-shrink:0;`;
            wrap.appendChild(a);
          }
          td.appendChild(wrap);
        } else {
          td.textContent = isNumeric(v) ? formatNum(v) : v;
        }
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    tableScroll.appendChild(table);
  }

  // ── query runner ──────────────────────────────────────────────────────────
  async function runQuery() {
    const sparql = textarea.value.trim();
    if (!sparql) return;
    saveQuery(activeId, sparql);

    loading.style.display = 'flex';
    loading.textContent = 'Running SPARQL…';
    modeBadge.style.display = 'none';

    try {
      const url = 'https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(sparql);
      const res = await ctx.data.http({ url, cacheSeconds: 300, timeoutMs: 28000 });
      if (res.status !== 200) throw new Error(`SPARQL error ${res.status}: ${res.text?.slice(0,200)}`);

      const bindings = res.data?.results?.bindings || [];
      const cols = res.data?.head?.vars || [];
      results = bindings;

      const det = detectMode(results, cols);
      mode = det.mode;
      modeReason = det.reason;

      modeBadge.textContent = `${mode === 'map' ? '🗺 Map' : mode === 'chart' ? '📊 Chart' : '📋 Table'} — ${modeReason}`;
      modeBadge.style.display = 'inline-block';

      if (mode === 'map') {
        await renderMap(results, cols, det.coordCol);
      } else if (mode === 'chart') {
        await renderChart(results, cols, det.labelCol, det.numCol);
      } else {
        mapDiv.style.display = 'none';
        chartDiv.style.display = 'none';
      }
      renderTable(results, cols);

    } catch (err) {
      loading.textContent = ''; loading.style.background = 'transparent';
      loading.innerHTML = `<div style="padding:16px;color:${T.down};font-size:12px;max-width:400px;">${err.message}</div>`;
      loading.style.display = 'flex';
      return;
    }
    loading.style.display = 'none';
  }

  // ── preset selector ───────────────────────────────────────────────────────
  function selectPreset(id) {
    activeId = id;
    ctx.setState({ activeId, queries });
    Object.entries(btnEls).forEach(([k, b]) => {
      b.style.background = k === id ? T.accent : T.background;
      b.style.color = k === id ? T.background : T.text;
    });
    textarea.value = getQuery(id);
    runQuery();
  }

  // ── initial render ─────────────────────────────────────────────────────────
  selectPreset(activeId);
}
