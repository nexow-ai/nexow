
// ── Wikidata Explorer ─────────────────────────────────────────────────────────
// Map + chart + table, auto-detects result shape.
// Persistent per-preset SPARQL editing, hover cards, images, links.
// Stale-while-revalidate: cached results paint instantly, fresh query runs behind.

export async function render(ctx) {
  // ── theme ──────────────────────────────────────────────────────────────────
  const T = ctx.theme.colors;

  // ── CDN imports ────────────────────────────────────────────────────────────
  const [L, { default: Chart }] = await Promise.all([
    import('https://esm.sh/leaflet@1.9.4').then(m => m.default),
    import('https://esm.sh/chart.js@4/auto'),
  ]);
  const leafCSS = document.createElement('link');
  leafCSS.rel = 'stylesheet';
  leafCSS.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css';
  document.head.appendChild(leafCSS);
  const mcMod = await import('https://esm.sh/leaflet.markercluster@1');
  const mcCSS1 = document.createElement('link');
  mcCSS1.rel = 'stylesheet';
  mcCSS1.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.css';
  document.head.appendChild(mcCSS1);
  const mcCSS2 = document.createElement('link');
  mcCSS2.rel = 'stylesheet';
  mcCSS2.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.Default.css';
  document.head.appendChild(mcCSS2);

  L.Icon.Default.mergeOptions({
    iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
    iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
    shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
  });

  // ── presets ────────────────────────────────────────────────────────────────
  const PRESETS = [
    {
      id: 'volcanoes',
      label: '🌋 Volcanoes',
      sparql: `SELECT ?item ?itemLabel ?coord ?elevation ?country ?countryLabel ?image WHERE {
  ?item wdt:P31/wdt:P279* wd:Q8072 ;
        wdt:P1886 [] ;
        wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P2044 ?elevation }
  OPTIONAL { ?item wdt:P17 ?country }
  OPTIONAL { ?item wdt:P18 ?image }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en" }
}
LIMIT 1500`,
    },
    {
      id: 'reactors',
      label: '⚛️ Reactors',
      sparql: `SELECT ?item ?itemLabel ?coord ?country ?countryLabel ?status ?statusLabel ?image WHERE {
  ?item wdt:P31/wdt:P279* wd:Q1378350 ;
        wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country }
  OPTIONAL { ?item wdt:P5817 ?status }
  OPTIONAL { ?item wdt:P18 ?image }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en" }
}
LIMIT 1500`,
    },
    {
      id: 'buildings',
      label: '🏙 Tall Buildings',
      sparql: `SELECT ?item ?itemLabel ?coord ?height ?city ?cityLabel ?country ?countryLabel ?image WHERE {
  ?item wdt:P31/wdt:P279* wd:Q11303 ;
        wdt:P2048 ?height ;
        wdt:P625 ?coord .
  FILTER(?height >= 200)
  OPTIONAL { ?item wdt:P131 ?city }
  OPTIONAL { ?item wdt:P17 ?country }
  OPTIONAL { ?item wdt:P18 ?image }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en" }
}
ORDER BY DESC(?height)
LIMIT 800`,
    },
    {
      id: 'unesco',
      label: '🏛 UNESCO Sites',
      sparql: `SELECT ?item ?itemLabel ?coord ?country ?countryLabel ?image WHERE {
  ?item wdt:P1435 wd:Q9259 ;
        wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country }
  OPTIONAL { ?item wdt:P18 ?image }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en" }
}
LIMIT 2000`,
    },
  ];

  const PRESET_COLORS = {
    volcanoes: '#e74c3c',
    reactors: '#3498db',
    buildings: '#f39c12',
    unesco: '#27ae60',
  };

  // ── restore state ──────────────────────────────────────────────────────────
  let activeId = ctx.state.activePresetId || PRESETS[0].id;
  let userSparql = ctx.state.userSparql || {};   // { presetId -> sparql string }
  let editorOpen = false;

  // ── per-preset disk cache (ctx.store) ─────────────────────────────────────
  async function loadCache(presetId) {
    try { return await ctx.store.get('cache:' + presetId); } catch { return null; }
  }
  async function saveCache(presetId, rows, vars) {
    try {
      await ctx.store.put('cache:' + presetId, {
        rows, vars, ts: Date.now(),
      });
    } catch {}
  }

  // ── SPARQL fetch ───────────────────────────────────────────────────────────
  const ENDPOINT = 'https://query.wikidata.org/sparql';
  async function runSparql(sparql) {
    const res = await ctx.data.http({
      url: ENDPOINT,
      method: 'POST',
      body: sparql,
      contentType: 'application/sparql-query',
      headers: {
        Accept: 'application/sparql-results+json',
        'User-Agent': 'WikidataExplorer/2.0',
      },
      timeoutMs: 28000,
      cacheSeconds: 0,
    });
    if (res.status !== 200) {
      const msg = res.text
        ? res.text.slice(0, 600)
        : `HTTP ${res.status}`;
      throw new Error(`SPARQL error ${res.status}: ${msg}`);
    }
    const vars = res.data?.head?.variables || [];
    const bindings = res.data?.results?.bindings || [];
    const rows = bindings.map(b => {
      const row = {};
      vars.forEach(v => {
        row[v] = b[v]?.value ?? null;
        row[v + '__type'] = b[v]?.type ?? null;
      });
      return row;
    });
    // deduplicate by ?item
    const seen = new Set();
    const deduped = rows.filter(r => {
      const k = r.item || JSON.stringify(r);
      if (seen.has(k)) return false;
      seen.add(k); return true;
    });
    return { rows: deduped, vars };
  }

  // ── shape detection ────────────────────────────────────────────────────────
  function detectShape(rows, vars) {
    if (!rows.length) return { mode: 'table', reason: 'Query returned 0 rows.' };
    const coordCol = vars.find(v =>
      rows.some(r => r[v] && r[v].startsWith('Point(')));
    if (coordCol) {
      const n = rows.filter(r => r[coordCol]?.startsWith('Point(')).length;
      return { mode: 'map', coordCol, reason: `📍 Map mode — ${n} of ${rows.length} rows have coordinates (column "${coordCol}").` };
    }
    const labelCol = vars.find(v => v.endsWith('Label') || v === 'label' || v === 'name');
    const numCol = vars.find(v => {
      if (v.endsWith('Label') || v === 'item') return false;
      return rows.some(r => r[v] !== null && !isNaN(Number(r[v])));
    });
    if (labelCol && numCol) {
      return { mode: 'chart', labelCol, numCol, reason: `📊 Chart mode — rows have labels ("${labelCol}") and numbers ("${numCol}"), no coordinates found.` };
    }
    return { mode: 'table', reason: `📋 Table mode — no coordinates or label+number pair found; showing raw results.` };
  }

  // ── parse WKT coord ────────────────────────────────────────────────────────
  function parseCoord(wkt) {
    const m = wkt && wkt.match(/Point\(([^ ]+) ([^ )]+)\)/);
    return m ? { lng: parseFloat(m[1]), lat: parseFloat(m[2]) } : null;
  }

  // ── DOM skeleton ───────────────────────────────────────────────────────────
  ctx.mount.innerHTML = '';
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${T.background};color:${T.text};display:flex;flex-direction:column;height:100%;overflow:hidden;`;

  // toolbar
  const toolbar = document.createElement('div');
  toolbar.style.cssText = `display:flex;align-items:center;gap:6px;padding:8px;flex-shrink:0;flex-wrap:wrap;background:${T.background};border-bottom:1px solid ${T.grid};`;
  ctx.mount.appendChild(toolbar);

  // status bar (mode explanation)
  const statusBar = document.createElement('div');
  statusBar.style.cssText = `padding:4px 10px;font-size:11px;background:${ctx.theme.dark ? '#1a2a3a' : '#e8f4fd'};color:${ctx.theme.dark ? '#7ec8e3' : '#1a5276'};flex-shrink:0;display:none;`;
  ctx.mount.appendChild(statusBar);

  // cache banner
  const cacheBanner = document.createElement('div');
  cacheBanner.style.cssText = `padding:3px 10px;font-size:11px;background:${ctx.theme.dark ? '#2a2a1a' : '#fffbe6'};color:${ctx.theme.dark ? '#d4c84a' : '#7d6608'};flex-shrink:0;display:none;align-items:center;justify-content:space-between;`;
  ctx.mount.appendChild(cacheBanner);

  // error bar
  const errorBar = document.createElement('div');
  errorBar.style.cssText = `padding:6px 10px;font-size:11px;background:#c0392b;color:#fff;flex-shrink:0;display:none;align-items:center;gap:8px;`;
  ctx.mount.appendChild(errorBar);

  // editor panel
  const editorPanel = document.createElement('div');
  editorPanel.style.cssText = `flex-shrink:0;display:none;flex-direction:column;border-bottom:1px solid ${T.grid};`;
  ctx.mount.appendChild(editorPanel);

  const editorTA = document.createElement('textarea');
  editorTA.spellcheck = false;
  editorTA.style.cssText = `width:100%;box-sizing:border-box;font-family:monospace;font-size:12px;background:${ctx.theme.dark ? '#0d1117' : '#f6f8fa'};color:${T.text};border:none;padding:8px;resize:none;height:180px;outline:none;`;
  editorPanel.appendChild(editorTA);

  const editorActions = document.createElement('div');
  editorActions.style.cssText = `display:flex;gap:6px;padding:6px 8px;background:${T.background};`;
  editorPanel.appendChild(editorActions);

  // main area
  const mainArea = document.createElement('div');
  mainArea.style.cssText = `display:flex;flex:1;min-height:0;`;
  ctx.mount.appendChild(mainArea);

  const mapPane = document.createElement('div');
  mapPane.style.cssText = `flex:1;min-width:0;position:relative;`;
  mainArea.appendChild(mapPane);

  const chartPane = document.createElement('div');
  chartPane.style.cssText = `flex:1;min-width:0;display:none;padding:12px;overflow:auto;`;
  mainArea.appendChild(chartPane);

  const sidePane = document.createElement('div');
  sidePane.style.cssText = `width:340px;flex-shrink:0;display:flex;flex-direction:column;border-left:1px solid ${T.grid};overflow:hidden;`;
  mainArea.appendChild(sidePane);

  const sideHeader = document.createElement('div');
  sideHeader.style.cssText = `padding:6px 10px;font-size:12px;font-weight:600;background:${T.background};border-bottom:1px solid ${T.grid};flex-shrink:0;`;
  sidePane.appendChild(sideHeader);

  const tableWrap = document.createElement('div');
  tableWrap.style.cssText = `overflow:auto;flex:1;`;
  sidePane.appendChild(tableWrap);

  // hover card
  const hoverCard = document.createElement('div');
  hoverCard.style.cssText = `position:fixed;z-index:9999;width:260px;background:${T.background};border:1px solid ${T.grid};border-radius:8px;box-shadow:0 4px 20px rgba(0,0,0,.35);padding:0;display:none;pointer-events:none;overflow:hidden;font-size:12px;`;
  document.body.appendChild(hoverCard);
  ctx.onCleanup(() => hoverCard.remove());

  // ── leaflet map ────────────────────────────────────────────────────────────
  const leafMap = L.map(mapPane, { maxZoom: ctx.map.maxZoom }).setView([20, 0], 2);
  L.tileLayer(ctx.map.tileUrl('dataviz'), {
    attribution: ctx.map.attribution,
    maxZoom: ctx.map.maxZoom,
  }).addTo(leafMap);
  ctx.onCleanup(() => leafMap.remove());
  const ro = new ResizeObserver(() => leafMap.invalidateSize());
  ro.observe(mapPane);
  ctx.onCleanup(() => ro.disconnect());

  let markerGroup = null;
  let chartInst = null;
  let lastRows = [], lastVars = [];
  let sortCol = null, sortDir = 1;

  // ── helpers ────────────────────────────────────────────────────────────────
  function fmtVal(v) {
    if (v === null || v === undefined) return '—';
    if (v.startsWith('http://www.wikidata.org/entity/')) return '';
    if (v.startsWith('Point(')) return '';
    if (v.startsWith('http')) return '(link)';
    if (!isNaN(Number(v)) && v.trim() !== '') return Number(v).toLocaleString();
    return v.length > 60 ? v.slice(0, 57) + '…' : v;
  }

  function wdId(itemUrl) {
    return itemUrl ? itemUrl.replace('http://www.wikidata.org/entity/', '') : null;
  }
  function wikiUrl(row) {
    const id = wdId(row.item);
    return id ? `https://www.wikidata.org/wiki/${id}` : null;
  }
  function wpUrl(row) {
    const id = wdId(row.item);
    return id ? `https://en.wikipedia.org/wiki/Special:ItemByTitle?site=enwiki&id=${id}` : null;
  }
  function thumbUrl(imageVal) {
    if (!imageVal) return null;
    const file = imageVal.replace('http://commons.wikimedia.org/wiki/Special:FilePath/', '');
    const clean = decodeURIComponent(file).replace(/ /g, '_');
    const hash = (() => {
      let h = 0;
      for (const c of clean) h = (h * 31 + c.charCodeAt(0)) >>> 0;
      const hex = h.toString(16).padStart(8, '0');
      return hex.slice(0, 1) + '/' + hex.slice(0, 2);
    })();
    return ctx.image(`https://upload.wikimedia.org/wikipedia/commons/thumb/${hash}/${encodeURIComponent(clean)}/240px-${encodeURIComponent(clean)}`);
  }

  function showHoverCard(row, vars, x, y) {
    const imgUrl = row.image ? thumbUrl(row.image) : null;
    const wd = wikiUrl(row);
    const wp = wpUrl(row);
    let html = '';
    if (imgUrl) html += `<img src="${imgUrl}" style="width:100%;max-height:140px;object-fit:cover;display:block;" onerror="this.style.display='none'">`;
    html += `<div style="padding:8px">`;
    const title = row.itemLabel || wdId(row.item) || '—';
    html += `<div style="font-weight:700;font-size:13px;margin-bottom:4px">${title}</div>`;
    const skip = new Set(['item', 'itemLabel', 'image', 'coord']);
    vars.forEach(v => {
      if (skip.has(v) || v.endsWith('__type')) return;
      const val = fmtVal(row[v]);
      if (!val || val === '—' || val === '(link)') return;
      const lbl = v.replace(/Label$/, '').replace(/([A-Z])/g, ' $1').trim();
      html += `<div style="margin-bottom:2px"><span style="color:${T.text};opacity:.6">${lbl}:</span> ${val}</div>`;
    });
    if (wd || wp) {
      html += `<div style="margin-top:6px;display:flex;gap:8px">`;
      if (wd) html += `<a href="${wd}" target="_blank" style="color:${T.accent};text-decoration:none">🔗 Wikidata</a>`;
      if (wp) html += `<a href="${wp}" target="_blank" style="color:${T.accent};text-decoration:none">📖 Wikipedia</a>`;
      html += `</div>`;
    }
    html += `</div>`;
    hoverCard.innerHTML = html;
    hoverCard.style.display = 'block';
    const cw = 260, ch = hoverCard.offsetHeight;
    const vw = window.innerWidth, vh = window.innerHeight;
    let lx = x + 12, ly = y + 12;
    if (lx + cw > vw - 8) lx = x - cw - 12;
    if (ly + ch > vh - 8) ly = y - ch - 12;
    hoverCard.style.left = lx + 'px';
    hoverCard.style.top = ly + 'px';
    hoverCard.style.pointerEvents = 'auto';
  }
  function hideHoverCard() {
    hoverCard.style.display = 'none';
    hoverCard.style.pointerEvents = 'none';
  }

  // ── render results ─────────────────────────────────────────────────────────
  function renderResults(rows, vars, shape) {
    lastRows = rows; lastVars = vars;

    // status bar
    statusBar.textContent = shape.reason;
    statusBar.style.display = 'block';

    // clear old map layers
    if (markerGroup) { leafMap.removeLayer(markerGroup); markerGroup = null; }
    if (chartInst) { chartInst.destroy(); chartInst = null; }
    chartPane.innerHTML = '';

    const color = PRESET_COLORS[activeId] || T.accent;

    if (shape.mode === 'map') {
      mapPane.style.display = '';
      chartPane.style.display = 'none';
      sidePane.style.width = '340px';

      markerGroup = L.markerClusterGroup({ maxClusterRadius: 40 });
      const icon = (c) => L.divIcon({
        className: '',
        html: `<div style="width:14px;height:14px;border-radius:50%;background:${c};border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.5)"></div>`,
        iconSize: [14, 14], iconAnchor: [7, 7],
      });

      rows.forEach(row => {
        const c = parseCoord(row[shape.coordCol]);
        if (!c) return;
        const marker = L.marker([c.lat, c.lng], { icon: icon(color) });

        // popup
        const imgUrl = row.image ? thumbUrl(row.image) : null;
        const wd = wikiUrl(row);
        const wp = wpUrl(row);
        let pop = '';
        if (imgUrl) pop += `<img src="${imgUrl}" style="width:100%;max-height:120px;object-fit:cover;display:block;margin-bottom:6px;" onerror="this.style.display='none'">`;
        pop += `<b style="font-size:13px">${row.itemLabel || '—'}</b>`;
        const skip = new Set(['item', 'itemLabel', 'image', 'coord']);
        vars.forEach(v => {
          if (skip.has(v) || v.endsWith('__type')) return;
          const val = fmtVal(row[v]);
          if (!val || val === '—' || val === '(link)') return;
          const lbl = v.replace(/Label$/, '');
          pop += `<br><span style="opacity:.7">${lbl}:</span> ${val}`;
        });
        if (wd || wp) {
          pop += `<br><div style="margin-top:6px;display:flex;gap:8px">`;
          if (wd) pop += `<a href="${wd}" target="_blank">🔗 Wikidata</a>`;
          if (wp) pop += `<a href="${wp}" target="_blank">📖 Wikipedia</a>`;
          pop += `</div>`;
        }
        marker.bindPopup(pop, { maxWidth: 260 });

        marker.on('mouseover', (e) => {
          const me = e.originalEvent;
          showHoverCard(row, vars, me.clientX, me.clientY);
        });
        marker.on('mouseout', hideHoverCard);
        markerGroup.addLayer(marker);
      });
      leafMap.addLayer(markerGroup);
      try { leafMap.fitBounds(markerGroup.getBounds(), { padding: [20, 20] }); } catch {}

    } else if (shape.mode === 'chart') {
      mapPane.style.display = 'none';
      chartPane.style.display = 'block';
      sidePane.style.width = '340px';

      const top = rows.slice(0, 40);
      const labels = top.map(r => (r[shape.labelCol] || '—').slice(0, 30));
      const vals = top.map(r => Number(r[shape.numCol]) || 0);

      const canvas = document.createElement('canvas');
      chartPane.appendChild(canvas);
      chartInst = new Chart(canvas, {
        type: 'bar',
        data: {
          labels,
          datasets: [{ label: shape.numCol, data: vals, backgroundColor: color }],
        },
        options: {
          indexAxis: 'y',
          responsive: true,
          plugins: { legend: { display: false } },
          scales: {
            x: { ticks: { color: T.text }, grid: { color: T.grid } },
            y: { ticks: { color: T.text, font: { size: 10 } }, grid: { color: T.grid } },
          },
        },
      });

    } else {
      mapPane.style.display = 'none';
      chartPane.style.display = 'none';
      sidePane.style.width = '100%';
    }

    // table
    renderTable(rows, vars);
    sideHeader.textContent = `${rows.length.toLocaleString()} results`;
  }

  function renderTable(rows, vars) {
    tableWrap.innerHTML = '';
    if (!rows.length) { tableWrap.innerHTML = `<div style="padding:16px;color:${T.text};opacity:.5">No rows.</div>`; return; }

    const displayVars = vars.filter(v => !v.endsWith('__type') && v !== 'coord');

    // sort
    let sorted = [...rows];
    if (sortCol) {
      sorted.sort((a, b) => {
        const av = a[sortCol] ?? '', bv = b[sortCol] ?? '';
        const an = Number(av), bn = Number(bv);
        if (!isNaN(an) && !isNaN(bn)) return (an - bn) * sortDir;
        return av.localeCompare(bv) * sortDir;
      });
    }

    const tbl = document.createElement('table');
    tbl.style.cssText = `width:100%;border-collapse:collapse;font-size:11px;`;
    const thead = document.createElement('thead');
    const hrow = document.createElement('tr');
    displayVars.forEach(v => {
      const th = document.createElement('th');
      const lbl = v.replace(/Label$/, '').replace(/([A-Z])/g, ' $1').trim();
      th.textContent = lbl + (sortCol === v ? (sortDir > 0 ? ' ↑' : ' ↓') : '');
      th.style.cssText = `padding:5px 7px;text-align:left;cursor:pointer;position:sticky;top:0;background:${T.background};border-bottom:1px solid ${T.grid};white-space:nowrap;`;
      th.onclick = () => {
        if (sortCol === v) sortDir *= -1; else { sortCol = v; sortDir = 1; }
        renderTable(lastRows, lastVars);
      };
      hrow.appendChild(th);
    });
    // links column header
    const thLinks = document.createElement('th');
    thLinks.textContent = 'Links';
    thLinks.style.cssText = `padding:5px 7px;text-align:left;position:sticky;top:0;background:${T.background};border-bottom:1px solid ${T.grid};`;
    hrow.appendChild(thLinks);
    thead.appendChild(hrow);
    tbl.appendChild(thead);

    const tbody = document.createElement('tbody');
    sorted.forEach(row => {
      const tr = document.createElement('tr');
      tr.style.cssText = `cursor:pointer;border-bottom:1px solid ${T.grid};`;
      tr.onmouseenter = (e) => {
        tr.style.background = ctx.theme.dark ? '#1e2a35' : '#f0f6ff';
        showHoverCard(row, vars, e.clientX, e.clientY);
      };
      tr.onmousemove = (e) => showHoverCard(row, vars, e.clientX, e.clientY);
      tr.onmouseleave = () => { tr.style.background = ''; hideHoverCard(); };

      tr.onclick = () => {
        const coordCol = vars.find(v => row[v]?.startsWith?.('Point('));
        if (coordCol) {
          const c = parseCoord(row[coordCol]);
          if (c) { leafMap.setView([c.lat, c.lng], 7); mapPane.style.display = ''; }
        }
      };

      displayVars.forEach(v => {
        const td = document.createElement('td');
        const val = fmtVal(row[v]);
        td.textContent = val === '(link)' ? '' : val;
        td.style.cssText = `padding:4px 7px;white-space:nowrap;max-width:180px;overflow:hidden;text-overflow:ellipsis;`;
        tr.appendChild(td);
      });

      // links cell
      const tdLinks = document.createElement('td');
      tdLinks.style.cssText = `padding:4px 7px;white-space:nowrap;`;
      const wd = wikiUrl(row);
      const wp = wpUrl(row);
      if (wd) tdLinks.innerHTML += `<a href="${wd}" target="_blank" style="color:${T.accent};text-decoration:none;margin-right:6px">🔗</a>`;
      if (wp) tdLinks.innerHTML += `<a href="${wp}" target="_blank" style="color:${T.accent};text-decoration:none">📖</a>`;
      tr.appendChild(tdLinks);

      tbody.appendChild(tr);
    });
    tbl.appendChild(tbody);
    tableWrap.appendChild(tbl);
  }

  // ── cache banner helpers ───────────────────────────────────────────────────
  function showCacheBanner(ts, isStale) {
    const age = Math.round((Date.now() - ts) / 60000);
    const ageStr = age < 1 ? 'just now' : age < 60 ? `${age}m ago` : `${Math.round(age / 60)}h ago`;
    cacheBanner.innerHTML = `<span>⏱ ${isStale ? 'Showing cached result' : 'Cached result'} from ${ageStr} — ${isStale ? 'refreshing…' : 'up to date'}</span>`;
    cacheBanner.style.display = 'flex';
  }
  function hideCacheBanner() {
    cacheBanner.style.display = 'none';
  }
  function showRefreshFailed(ts) {
    const age = Math.round((Date.now() - ts) / 60000);
    const ageStr = age < 1 ? 'just now' : age < 60 ? `${age}m ago` : `${Math.round(age / 60)}h ago`;
    cacheBanner.innerHTML = `<span>⚠️ Refresh failed — showing cached result from ${ageStr}</span>`;
    cacheBanner.style.display = 'flex';
  }

  // ── error bar ──────────────────────────────────────────────────────────────
  function showError(msg) {
    errorBar.innerHTML = '';
    const span = document.createElement('span');
    span.style.flex = '1';
    span.textContent = msg;
    const btn = document.createElement('button');
    btn.textContent = '✕';
    btn.style.cssText = `background:none;border:none;color:#fff;cursor:pointer;font-size:14px;padding:0 4px;`;
    btn.onclick = () => { errorBar.style.display = 'none'; };
    errorBar.appendChild(span);
    errorBar.appendChild(btn);
    errorBar.style.display = 'flex';
  }
  function hideError() { errorBar.style.display = 'none'; }

  // ── loading overlay ────────────────────────────────────────────────────────
  const loadingOverlay = document.createElement('div');
  loadingOverlay.style.cssText = `position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:${T.background}cc;z-index:500;font-size:14px;`;
  loadingOverlay.textContent = 'Running query…';
  mapPane.style.position = 'relative';

  function showLoading() { mapPane.appendChild(loadingOverlay); }
  function hideLoading() { if (loadingOverlay.parentNode) loadingOverlay.parentNode.removeChild(loadingOverlay); }

  // ── main query runner ──────────────────────────────────────────────────────
  async function runPreset(id, sparqlOverride, isBackground) {
    const sparql = sparqlOverride || userSparql[id] || PRESETS.find(p => p.id === id).sparql;

    if (!isBackground) {
      hideError();
      showLoading();
    }

    try {
      const { rows, vars } = await runSparql(sparql);
      hideLoading();
      hideError();

      const shape = detectShape(rows, vars);
      renderResults(rows, vars, shape);

      // only save to cache if using the default/preset sparql
      const isDefault = !sparqlOverride && !userSparql[id];
      if (isDefault) await saveCache(id, rows, vars);

      hideCacheBanner();
    } catch (e) {
      hideLoading();
      const cached = await loadCache(id);
      if (cached && cached.rows?.length) {
        showRefreshFailed(cached.ts);
      }
      showError(e.message);
    }
  }

  // ── stale-while-revalidate loader ─────────────────────────────────────────
  async function loadPreset(id) {
    activeId = id;
    ctx.setState({ activePresetId: id, userSparql });
    hideError();
    editorTA.value = userSparql[id] || PRESETS.find(p => p.id === id).sparql;

    const cached = await loadCache(id);

    if (cached && cached.rows?.length) {
      // Paint cached result immediately
      const shape = detectShape(cached.rows, cached.vars);
      renderResults(cached.rows, cached.vars, shape);
      showCacheBanner(cached.ts, true);

      // then refresh in background
      runPreset(id, null, true).then(async () => {
        // on success, banner was already hidden in runPreset; update ts
        const fresh = await loadCache(id);
        if (fresh) showCacheBanner(fresh.ts, false);
        setTimeout(hideCacheBanner, 3000);
      }).catch(() => {
        // error already shown by runPreset, banner already updated
      });
    } else {
      // No cache — show loading and wait
      showLoading();
      statusBar.style.display = 'none';
      hideCacheBanner();
      await runPreset(id, null, false);
    }

    updatePresetButtons();
  }

  // ── toolbar buttons ────────────────────────────────────────────────────────
  const presetBtns = {};
  PRESETS.forEach(p => {
    const btn = document.createElement('button');
    btn.dataset.id = p.id;
    btn.style.cssText = `padding:5px 10px;border-radius:6px;border:1px solid ${T.grid};background:${T.background};color:${T.text};cursor:pointer;font-size:12px;`;
    btn.onclick = () => loadPreset(p.id);
    toolbar.appendChild(btn);
    presetBtns[p.id] = btn;
  });

  function updatePresetButtons() {
    PRESETS.forEach(p => {
      const btn = presetBtns[p.id];
      const isActive = p.id === activeId;
      const hasEdit = userSparql[p.id] && userSparql[p.id] !== p.sparql;
      btn.innerHTML = `${p.label}${hasEdit ? ' <span style="color:#f39c12">●</span>' : ''}`;
      btn.style.background = isActive ? T.accent : T.background;
      btn.style.color = isActive ? '#fff' : T.text;
    });
  }

  // spacer
  const spacer = document.createElement('div');
  spacer.style.flex = '1';
  toolbar.appendChild(spacer);

  // edit button
  const editBtn = document.createElement('button');
  editBtn.textContent = '✏️ Edit SPARQL';
  editBtn.style.cssText = `padding:5px 10px;border-radius:6px;border:1px solid ${T.grid};background:${T.background};color:${T.text};cursor:pointer;font-size:12px;`;
  editBtn.onclick = () => {
    editorOpen = !editorOpen;
    editorPanel.style.display = editorOpen ? 'flex' : 'none';
    editBtn.style.background = editorOpen ? T.accent : T.background;
    editBtn.style.color = editorOpen ? '#fff' : T.text;
  };
  toolbar.appendChild(editBtn);

  // editor actions
  function mkBtn(label, color, click) {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = `padding:4px 10px;border-radius:5px;border:none;background:${color};color:#fff;cursor:pointer;font-size:12px;`;
    b.onclick = click;
    return b;
  }

  editorActions.appendChild(mkBtn('▶ Run', '#27ae60', async () => {
    const sparql = editorTA.value.trim();
    userSparql[activeId] = sparql;
    ctx.setState({ activePresetId: activeId, userSparql });
    updatePresetButtons();
    hideError();

    const cached = await loadCache(activeId);
    if (cached && cached.rows?.length) {
      // keep current results visible, run in bg
      showLoading();
    } else {
      showLoading();
    }
    await runPreset(activeId, sparql, false);
  }));

  editorActions.appendChild(mkBtn('↺ Reset to preset', '#7f8c8d', () => {
    const p = PRESETS.find(x => x.id === activeId);
    editorTA.value = p.sparql;
    delete userSparql[activeId];
    ctx.setState({ activePresetId: activeId, userSparql });
    updatePresetButtons();
  }));

  // tab key in editor
  editorTA.addEventListener('keydown', e => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const s = editorTA.selectionStart;
      editorTA.value = editorTA.value.slice(0, s) + '  ' + editorTA.value.slice(editorTA.selectionEnd);
      editorTA.selectionStart = editorTA.selectionEnd = s + 2;
    }
  });
  editorTA.addEventListener('input', () => {
    userSparql[activeId] = editorTA.value;
    ctx.setState({ activePresetId: activeId, userSparql });
    updatePresetButtons();
  });

  // theme change
  ctx.onThemeChange(() => {});

  // ── initial load ───────────────────────────────────────────────────────────
  // restore userSparql from state
  if (ctx.state.userSparql) userSparql = ctx.state.userSparql;
  await loadPreset(activeId);
}
