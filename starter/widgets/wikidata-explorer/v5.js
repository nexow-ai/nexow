
export async function render(ctx) {
  // ── theme ──────────────────────────────────────────────────────────────────
  const t = ctx.theme.colors;

  // ── SPARQL presets ──────────────────────────────────────────────────────────
  const PRESETS = [
    {
      id: 'volcanoes', label: '🌋 Volcanoes',
      query: `SELECT ?item ?label ?coord ?elevation ?country WHERE {
  ?item wdt:P31/wdt:P279* wd:Q8072 ;
        wdt:P571 ?inception .
  FILTER NOT EXISTS { ?item wdt:P576 ?end }
  OPTIONAL { ?item wdt:P625 ?coord }
  OPTIONAL { ?item rdfs:label ?label FILTER(LANG(?label)="en") }
  OPTIONAL { ?item wdt:P2044 ?elevation }
  OPTIONAL { ?item wdt:P17 ?countryE .
             ?countryE rdfs:label ?country FILTER(LANG(?country)="en") }
} LIMIT 400`
    },
    {
      id: 'reactors', label: '⚛️ Reactors',
      query: `SELECT ?item ?label ?coord ?country ?status WHERE {
  ?item wdt:P31/wdt:P279* wd:Q7725593 .
  OPTIONAL { ?item wdt:P625 ?coord }
  OPTIONAL { ?item rdfs:label ?label FILTER(LANG(?label)="en") }
  OPTIONAL { ?item wdt:P17 ?ce . ?ce rdfs:label ?country FILTER(LANG(?country)="en") }
  OPTIONAL { ?item wdt:P366 ?se . ?se rdfs:label ?status FILTER(LANG(?status)="en") }
} LIMIT 400`
    },
    {
      id: 'buildings', label: '🏙️ Tall Buildings',
      query: `SELECT ?item ?label ?coord ?height ?city WHERE {
  ?item wdt:P31/wdt:P279* wd:Q41176 ;
        wdt:P2048 ?height .
  FILTER(?height > 200)
  OPTIONAL { ?item wdt:P625 ?coord }
  OPTIONAL { ?item rdfs:label ?label FILTER(LANG(?label)="en") }
  OPTIONAL { ?item wdt:P131 ?ce . ?ce rdfs:label ?city FILTER(LANG(?city)="en") }
} ORDER BY DESC(?height) LIMIT 300`
    },
    {
      id: 'unesco', label: '🏛️ UNESCO Sites',
      query: `SELECT ?item ?label ?coord ?country ?year WHERE {
  ?item wdt:P31/wdt:P279* wd:Q9259 .
  OPTIONAL { ?item wdt:P625 ?coord }
  OPTIONAL { ?item rdfs:label ?label FILTER(LANG(?label)="en") }
  OPTIONAL { ?item wdt:P17 ?ce . ?ce rdfs:label ?country FILTER(LANG(?country)="en") }
  OPTIONAL { ?item wdt:P571 ?inception . BIND(YEAR(?inception) AS ?year) }
} LIMIT 400`
    },
    {
      id: 'airports', label: '✈️ Airports',
      query: `SELECT ?item ?label ?coord ?iata ?country WHERE {
  ?item wdt:P31/wdt:P279* wd:Q1248784 ;
        wdt:P238 ?iata .
  OPTIONAL { ?item wdt:P625 ?coord }
  OPTIONAL { ?item rdfs:label ?label FILTER(LANG(?label)="en") }
  OPTIONAL { ?item wdt:P17 ?ce . ?ce rdfs:label ?country FILTER(LANG(?country)="en") }
} LIMIT 400`
    }
  ];

  // ── restore state ───────────────────────────────────────────────────────────
  let activeId   = ctx.state.activeId   || PRESETS[0].id;
  let edits      = ctx.state.edits      || {};   // { [presetId]: sparql string }
  let editorOpen = ctx.state.editorOpen || false;

  const getQuery = id => edits[id] !== undefined ? edits[id] : PRESETS.find(p => p.id === id).query;

  // ── root layout ─────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `display:flex;flex-direction:column;height:100%;background:${t.background};color:${t.text};font-family:sans-serif;overflow:hidden;`;

  // toolbar
  const toolbar = document.createElement('div');
  toolbar.style.cssText = `display:flex;align-items:center;gap:6px;padding:8px;flex-wrap:wrap;border-bottom:1px solid ${t.grid};flex-shrink:0;`;
  ctx.mount.appendChild(toolbar);

  // editor panel
  const editorPanel = document.createElement('div');
  editorPanel.style.cssText = `flex-shrink:0;border-bottom:1px solid ${t.grid};background:${t.background};display:${editorOpen?'flex':'none'};flex-direction:column;`;
  ctx.mount.appendChild(editorPanel);

  const editorRow = document.createElement('div');
  editorRow.style.cssText = `display:flex;gap:6px;padding:6px 8px;align-items:center;background:${t.grid}22;`;
  editorPanel.appendChild(editorRow);

  const textarea = document.createElement('textarea');
  textarea.style.cssText = `flex:1;height:180px;font-family:monospace;font-size:12px;background:${ctx.theme.dark?'#1a1a2e':'#f8f8ff'};color:${t.text};border:1px solid ${t.grid};border-radius:4px;padding:8px;resize:vertical;tab-size:2;`;
  textarea.spellcheck = false;
  editorPanel.appendChild(textarea);

  // mode badge + error banner
  const statusBar = document.createElement('div');
  statusBar.style.cssText = `flex-shrink:0;padding:3px 10px;font-size:11px;display:flex;align-items:center;gap:8px;min-height:22px;`;
  ctx.mount.appendChild(statusBar);

  // error banner (separate, slides in above the results)
  const errorBanner = document.createElement('div');
  errorBanner.style.cssText = `flex-shrink:0;display:none;padding:8px 12px;background:#ff444422;border-left:4px solid #f44;font-size:12px;font-family:monospace;white-space:pre-wrap;overflow:auto;max-height:120px;`;
  ctx.mount.appendChild(errorBanner);

  // body: map + table OR chart
  const body = document.createElement('div');
  body.style.cssText = `flex:1;display:flex;gap:0;overflow:hidden;min-height:0;`;
  ctx.mount.appendChild(body);

  const mapPane = document.createElement('div');
  mapPane.style.cssText = `flex:1;min-width:0;`;
  body.appendChild(mapPane);

  const mapDiv = document.createElement('div');
  mapDiv.style.cssText = `width:100%;height:100%;`;
  mapPane.appendChild(mapDiv);

  const sidePane = document.createElement('div');
  sidePane.style.cssText = `width:320px;flex-shrink:0;display:flex;flex-direction:column;border-left:1px solid ${t.grid};overflow:hidden;`;
  body.appendChild(sidePane);

  const chartPane = document.createElement('div');
  chartPane.style.cssText = `flex:1;display:none;padding:12px;overflow:auto;`;
  body.appendChild(chartPane);

  // hover card
  const hoverCard = document.createElement('div');
  hoverCard.style.cssText = `position:fixed;z-index:9999;width:260px;background:${t.background};border:1px solid ${t.grid};border-radius:8px;box-shadow:0 4px 20px #0006;padding:0;display:none;pointer-events:none;overflow:hidden;`;
  document.body.appendChild(hoverCard);
  ctx.onCleanup(() => hoverCard.remove());

  // ── Leaflet ──────────────────────────────────────────────────────────────────
  const link = document.createElement('link');
  link.rel = 'stylesheet'; link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css';
  document.head.appendChild(link);
  const L = (await import('https://esm.sh/leaflet@1.9.4')).default;
  const mc = await import('https://esm.sh/leaflet.markercluster@1');

  const mcLink1 = document.createElement('link');
  mcLink1.rel = 'stylesheet'; mcLink1.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.css';
  document.head.appendChild(mcLink1);
  const mcLink2 = document.createElement('link');
  mcLink2.rel = 'stylesheet'; mcLink2.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.Default.css';
  document.head.appendChild(mcLink2);

  const map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView([20, 0], 2);
  L.tileLayer(ctx.map.tileUrl('dataviz'), { attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom }).addTo(map);

  ctx.onThemeChange(() => {});
  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(mapDiv);
  ctx.onCleanup(() => ro.disconnect());

  // ── Chart.js ─────────────────────────────────────────────────────────────────
  const { Chart } = await import('https://esm.sh/chart.js@4/auto');
  let chartInstance = null;

  // ── helpers ───────────────────────────────────────────────────────────────────
  function parseCoord(val) {
    if (!val) return null;
    const m = String(val).match(/Point\(([-\d.]+)\s+([-\d.]+)\)/i);
    return m ? { lng: parseFloat(m[1]), lat: parseFloat(m[2]) } : null;
  }
  function extractQid(uri) {
    const m = String(uri).match(/Q\d+$/);
    return m ? m[0] : null;
  }
  function wdUrl(qid)  { return `https://www.wikidata.org/wiki/${qid}`; }
  function wpUrl(lbl)  { return `https://en.wikipedia.org/wiki/${encodeURIComponent(String(lbl).replace(/ /g,'_'))}`; }

  // ── image fetcher ─────────────────────────────────────────────────────────────
  const imgCache = {};
  async function fetchImage(qid) {
    if (!qid) return null;
    if (imgCache[qid] !== undefined) return imgCache[qid];
    imgCache[qid] = null;
    try {
      const r = await ctx.data.http({ url: `https://www.wikidata.org/wiki/Special:EntityData/${qid}.json`, cacheSeconds: 86400 });
      if (r.status !== 200) return null;
      const claims = r.data?.entities?.[qid]?.claims;
      const p18 = claims?.P18;
      if (!p18?.length) return null;
      const fname = p18[0].mainsnak?.datavalue?.value;
      if (!fname) return null;
      const encoded = encodeURIComponent(String(fname).replace(/ /g,'_'));
      const url = `https://commons.wikimedia.org/wiki/Special:FilePath/${encoded}?width=240`;
      imgCache[qid] = url;
      return url;
    } catch { return null; }
  }

  // ── detect result mode ────────────────────────────────────────────────────────
  function detectMode(bindings) {
    if (!bindings.length) return { mode:'table', reason:'No rows returned' };
    const keys = Object.keys(bindings[0]);
    const coordKey = keys.find(k => bindings.some(r => parseCoord(r[k]?.value)));
    if (coordKey) {
      const n = bindings.filter(r => parseCoord(r[coordKey]?.value)).length;
      return { mode:'map', coordKey, reason:`Found coordinate field "${coordKey}" — ${n} of ${bindings.length} rows are mappable` };
    }
    const numKey = keys.find(k => k !== 'item' && k !== 'label' && bindings.filter(r => r[k] && !isNaN(Number(r[k].value))).length > bindings.length * 0.5);
    const lblKey = keys.find(k => k === 'label' || k === 'name' || k === 'title');
    if (numKey && lblKey) {
      return { mode:'chart', numKey, lblKey, reason:`No coordinates — found label field "${lblKey}" and numeric field "${numKey}"` };
    }
    return { mode:'table', reason:`No coordinates or chart-able columns detected` };
  }

  // ── render results ─────────────────────────────────────────────────────────────
  let currentRows = [];
  let currentMode = null;

  function showMode(info) {
    const icons = { map:'🗺️', chart:'📊', table:'📋' };
    statusBar.innerHTML = `<span style="background:${t.accent}22;color:${t.accent};padding:2px 8px;border-radius:10px;font-weight:600;">${icons[info.mode]||''} ${info.mode.toUpperCase()} mode</span><span style="color:${t.text}88;">${info.reason}</span>`;
  }

  function clearResults() {
    if (clusterGroup) map.removeLayer(clusterGroup);
    clusterGroup = L.markerClusterGroup();
    sidePane.innerHTML = '';
    chartPane.style.display = 'none';
    chartPane.innerHTML = '';
    if (chartInstance) { chartInstance.destroy(); chartInstance = null; }
  }

  let clusterGroup = L.markerClusterGroup();

  function renderMap(bindings, info) {
    mapPane.style.display = 'flex';
    sidePane.style.display = 'flex';
    body.style.flexDirection = 'row';
    chartPane.style.display = 'none';

    const mapped = [];
    bindings.forEach(row => {
      const coord = parseCoord(row[info.coordKey]?.value);
      if (!coord) return;
      const qid   = extractQid(row.item?.value);
      const label = row.label?.value || qid || '?';
      const extra = Object.entries(row).filter(([k]) => k !== 'item' && k !== 'label' && k !== info.coordKey).map(([k,v]) => `<b>${k}:</b> ${v?.value||''}`).join('<br>');

      const dot = L.circleMarker([coord.lat, coord.lng], {
        radius:6, fillColor: t.accent, color:'#fff', weight:1, fillOpacity:0.85
      });

      const wdLink = qid ? `<a href="${wdUrl(qid)}" target="_blank" style="color:${t.accent};font-size:11px;margin-right:6px;">Wikidata↗</a>` : '';
      const wpLink = `<a href="${wpUrl(label)}" target="_blank" style="color:${t.accent};font-size:11px;">Wikipedia↗</a>`;

      dot.bindPopup(`
        <div style="width:220px;font-family:sans-serif;">
          <div id="img-${qid}" style="width:220px;height:120px;background:#8882;display:flex;align-items:center;justify-content:center;font-size:11px;color:#888;border-radius:4px 4px 0 0;overflow:hidden;margin:-9px -9px 8px -9px;">Loading…</div>
          <b style="font-size:13px;">${label}</b><br>
          <div style="margin:4px 0;font-size:11px;line-height:1.6;">${extra}</div>
          <div style="margin-top:6px;">${wdLink}${wpLink}</div>
        </div>`, { maxWidth: 240 });

      dot.on('popupopen', async () => {
        const el = document.getElementById(`img-${qid}`);
        if (!el) return;
        const url = await fetchImage(qid);
        if (url) el.innerHTML = `<img src="${ctx.image(url)}" style="width:100%;height:100%;object-fit:cover;">`;
        else el.style.display = 'none';
      });

      clusterGroup.addLayer(dot);
      mapped.push({ coord, label, qid, row });
    });

    map.addLayer(clusterGroup);
    if (mapped.length) {
      try { map.fitBounds(clusterGroup.getBounds(), { padding:[30,30] }); } catch {}
    }
    map.invalidateSize();

    renderTable(bindings, info.coordKey);
  }

  function renderTable(bindings, skipKey) {
    sidePane.innerHTML = '';
    const keys = bindings.length ? Object.keys(bindings[0]).filter(k => k !== skipKey) : [];

    const header = document.createElement('div');
    header.style.cssText = `padding:6px 10px;font-size:11px;font-weight:600;color:${t.text}88;border-bottom:1px solid ${t.grid};flex-shrink:0;background:${t.background};`;
    header.textContent = `${bindings.length} rows`;
    sidePane.appendChild(header);

    const scroll = document.createElement('div');
    scroll.style.cssText = `flex:1;overflow-y:auto;`;
    sidePane.appendChild(scroll);

    const tbl = document.createElement('table');
    tbl.style.cssText = `width:100%;border-collapse:collapse;font-size:11px;`;
    scroll.appendChild(tbl);

    bindings.forEach((row, i) => {
      const qid   = extractQid(row.item?.value);
      const label = row.label?.value || qid || '?';
      const tr = document.createElement('tr');
      tr.style.cssText = `border-bottom:1px solid ${t.grid}44;cursor:pointer;`;
      tr.innerHTML = `<td style="padding:5px 8px;max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
        ${label}
        ${qid ? `<sup><a href="${wdUrl(qid)}" target="_blank" style="color:${t.accent};text-decoration:none;margin-left:3px;">W</a>
        <a href="${wpUrl(label)}" target="_blank" style="color:${t.accent};text-decoration:none;margin-left:2px;">WP</a></sup>` : ''}
      </td>
      <td style="padding:5px 8px;color:${t.text}99;font-size:10px;max-width:100px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
        ${keys.filter(k=>k!=='item'&&k!=='label').map(k=>row[k]?.value||'').filter(Boolean).join(' · ')}
      </td>`;

      // hover card
      tr.addEventListener('mouseenter', async (e) => {
        hoverCard.style.display = 'block';
        positionCard(e);
        const imgDiv = hoverCard.querySelector('.hc-img');
        const titleDiv = hoverCard.querySelector('.hc-title');
        const detailDiv = hoverCard.querySelector('.hc-detail');
        const linksDiv = hoverCard.querySelector('.hc-links');
        if (titleDiv) titleDiv.textContent = label;
        if (detailDiv) detailDiv.innerHTML = keys.filter(k=>k!=='item'&&k!=='label'&&k!==skipKey).map(k=>`<b>${k}:</b> ${row[k]?.value||''}`).join('<br>');
        if (linksDiv) linksDiv.innerHTML = (qid ? `<a href="${wdUrl(qid)}" target="_blank" style="color:${t.accent};">Wikidata ↗</a> · ` : '') + `<a href="${wpUrl(label)}" target="_blank" style="color:${t.accent};">Wikipedia ↗</a>`;
        if (imgDiv) {
          imgDiv.innerHTML = '<span style="color:#888;font-size:11px;">Loading…</span>';
          const url = await fetchImage(qid);
          if (url) imgDiv.innerHTML = `<img src="${ctx.image(url)}" style="width:100%;height:130px;object-fit:cover;">`;
          else imgDiv.innerHTML = '';
        }
      });
      tr.addEventListener('mousemove', positionCard);
      tr.addEventListener('mouseleave', () => { hoverCard.style.display = 'none'; });
      tbl.appendChild(tr);
    });

    // Build hover card HTML once
    hoverCard.innerHTML = `
      <div class="hc-img" style="width:100%;min-height:0;"></div>
      <div style="padding:10px 12px 8px;">
        <div class="hc-title" style="font-weight:700;font-size:13px;margin-bottom:4px;"></div>
        <div class="hc-detail" style="font-size:11px;line-height:1.6;color:${t.text}99;margin-bottom:6px;"></div>
        <div class="hc-links" style="font-size:11px;"></div>
      </div>`;
  }

  function positionCard(e) {
    const pad = 12;
    let x = e.clientX + pad, y = e.clientY + pad;
    if (x + 270 > window.innerWidth) x = e.clientX - 270 - pad;
    if (y + 240 > window.innerHeight) y = e.clientY - 240 - pad;
    hoverCard.style.left = x + 'px';
    hoverCard.style.top  = y + 'px';
  }

  function renderChart(bindings, info) {
    mapPane.style.display = 'none';
    sidePane.style.display = 'none';
    chartPane.style.display = 'block';
    chartPane.innerHTML = '';

    const top = bindings.slice(0, 40);
    const labels = top.map(r => r[info.lblKey]?.value || '?');
    const values = top.map(r => parseFloat(r[info.numKey]?.value) || 0);

    const canvas = document.createElement('canvas');
    chartPane.appendChild(canvas);
    chartInstance = new Chart(canvas, {
      type: 'bar',
      data: { labels, datasets: [{ data: values, backgroundColor: t.accent + 'cc', borderColor: t.accent, borderWidth: 1 }] },
      options: {
        indexAxis: 'y',
        responsive: true,
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: ctx2 => ` ${info.numKey}: ${ctx2.raw}` } } },
        scales: { x: { ticks: { color: t.text }, grid: { color: t.grid } }, y: { ticks: { color: t.text, font: { size: 10 } }, grid: { color: t.grid } } }
      }
    });
  }

  function renderFullTable(bindings) {
    mapPane.style.display = 'none';
    sidePane.style.display = 'none';
    chartPane.style.display = 'block';
    chartPane.innerHTML = '';

    const keys = bindings.length ? Object.keys(bindings[0]) : [];
    const wrap = document.createElement('div');
    wrap.style.cssText = `overflow:auto;`;
    chartPane.appendChild(wrap);

    const tbl = document.createElement('table');
    tbl.style.cssText = `border-collapse:collapse;font-size:11px;width:100%;`;
    wrap.appendChild(tbl);
    const thead = tbl.createTHead();
    const hr = thead.insertRow();
    keys.forEach(k => { const th = document.createElement('th'); th.textContent = k; th.style.cssText = `padding:5px 8px;border-bottom:2px solid ${t.grid};text-align:left;color:${t.text}88;white-space:nowrap;`; hr.appendChild(th); });
    const tbody = tbl.createTBody();
    bindings.forEach(row => {
      const tr = tbody.insertRow();
      tr.style.borderBottom = `1px solid ${t.grid}44`;
      const qid   = extractQid(row.item?.value);
      const label = row.label?.value;
      keys.forEach(k => {
        const td = tr.insertCell();
        td.style.cssText = `padding:4px 8px;max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;`;
        if (k === 'label' && qid) {
          td.innerHTML = `${label||'?'} <sup><a href="${wdUrl(qid)}" target="_blank" style="color:${t.accent};text-decoration:none;">W</a> <a href="${wpUrl(label||qid)}" target="_blank" style="color:${t.accent};text-decoration:none;">WP</a></sup>`;
        } else {
          td.textContent = row[k]?.value || '';
        }
      });
    });
  }

  // ── run SPARQL ────────────────────────────────────────────────────────────────
  let isRunning = false;

  async function runQuery(sparql, keepPrevious) {
    if (isRunning) return;
    isRunning = true;
    runBtn.disabled = true;
    runBtn.textContent = '⏳ Running…';

    // Hide previous error; keep previous results visible during load
    errorBanner.style.display = 'none';

    try {
      const res = await ctx.data.http({
        url: 'https://query.wikidata.org/sparql',
        method: 'POST',
        body: sparql,
        headers: { 'Content-Type': 'application/sparql-query', 'Accept': 'application/sparql-results+json' },
        timeoutMs: 30000
      });

      if (res.status !== 200) {
        // Surface the actual error text from Wikidata
        const errText = (res.text || '').trim() || `HTTP ${res.status}`;
        errorBanner.textContent = `SPARQL error (HTTP ${res.status}):\n${errText}`;
        errorBanner.style.display = 'block';
        // Previous results remain on screen — do NOT clearResults()
      } else {
        const bindings = res.data?.results?.bindings || [];
        const info = detectMode(bindings);
        showMode(info);

        clearResults();
        currentRows = bindings;
        currentMode = info;

        if (info.mode === 'map')   renderMap(bindings, info);
        else if (info.mode === 'chart') renderChart(bindings, info);
        else renderFullTable(bindings);
      }
    } catch (err) {
      // Surface network / timeout errors too
      const msg = err?.message || String(err);
      errorBanner.textContent = `Query failed:\n${msg}`;
      errorBanner.style.display = 'block';
      // Previous results stay on screen
    } finally {
      isRunning = false;
      runBtn.disabled = false;
      runBtn.textContent = '▶ Run';
    }
  }

  // ── toolbar buttons ───────────────────────────────────────────────────────────
  const presetBtns = {};
  PRESETS.forEach(p => {
    const btn = document.createElement('button');
    btn.textContent = p.label;
    btn.style.cssText = `padding:5px 10px;border-radius:16px;border:1px solid ${t.grid};background:transparent;color:${t.text};cursor:pointer;font-size:12px;transition:background 0.15s;`;
    btn.addEventListener('click', () => {
      activeId = p.id;
      ctx.setState({ activeId, edits, editorOpen });
      textarea.value = getQuery(p.id);
      resetBtn.style.display = edits[p.id] !== undefined ? 'inline-block' : 'none';
      highlightActive();
      errorBanner.style.display = 'none';
      runQuery(getQuery(p.id));
    });
    presetBtns[p.id] = btn;
    toolbar.appendChild(btn);
  });

  // spacer
  const spacer = document.createElement('div'); spacer.style.flex = '1';
  toolbar.appendChild(spacer);

  // toggle editor
  const editorToggle = document.createElement('button');
  editorToggle.innerHTML = `{ } Edit SPARQL`;
  editorToggle.style.cssText = `padding:5px 12px;border-radius:16px;border:1px solid ${t.accent};color:${t.accent};background:transparent;cursor:pointer;font-size:12px;font-family:monospace;`;
  editorToggle.addEventListener('click', () => {
    editorOpen = !editorOpen;
    editorPanel.style.display = editorOpen ? 'flex' : 'none';
    ctx.setState({ activeId, edits, editorOpen });
  });
  toolbar.appendChild(editorToggle);

  function highlightActive() {
    PRESETS.forEach(p => {
      const btn = presetBtns[p.id];
      const isActive = p.id === activeId;
      const hasEdit  = edits[p.id] !== undefined;
      btn.style.background  = isActive ? t.accent : 'transparent';
      btn.style.color       = isActive ? '#fff' : t.text;
      btn.style.fontWeight  = hasEdit ? '700' : '400';
      btn.title             = hasEdit ? 'Custom query saved' : '';
    });
  }

  // editor row buttons
  const runBtn = document.createElement('button');
  runBtn.textContent = '▶ Run';
  runBtn.style.cssText = `padding:4px 14px;border-radius:12px;border:none;background:${t.accent};color:#fff;cursor:pointer;font-size:12px;font-weight:600;`;
  editorRow.appendChild(runBtn);

  const resetBtn = document.createElement('button');
  resetBtn.textContent = '↺ Reset';
  resetBtn.style.cssText = `padding:4px 12px;border-radius:12px;border:1px solid ${t.grid};background:transparent;color:${t.text};cursor:pointer;font-size:12px;display:none;`;
  editorRow.appendChild(resetBtn);

  const hint = document.createElement('span');
  hint.style.cssText = `font-size:11px;color:${t.text}66;font-family:monospace;margin-left:4px;`;
  hint.textContent = 'Ctrl/Cmd+Enter to run';
  editorRow.appendChild(hint);

  textarea.value = getQuery(activeId);
  resetBtn.style.display = edits[activeId] !== undefined ? 'inline-block' : 'none';

  textarea.addEventListener('keydown', e => {
    if (e.key === 'Tab') { e.preventDefault(); const s = textarea.selectionStart; textarea.value = textarea.value.slice(0,s) + '  ' + textarea.value.slice(textarea.selectionEnd); textarea.selectionStart = textarea.selectionEnd = s + 2; }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); runBtn.click(); }
  });

  textarea.addEventListener('input', () => {
    const preset = PRESETS.find(p => p.id === activeId);
    const current = textarea.value;
    if (current === preset.query) {
      delete edits[activeId];
      resetBtn.style.display = 'none';
    } else {
      edits[activeId] = current;
      resetBtn.style.display = 'inline-block';
    }
    ctx.setState({ activeId, edits, editorOpen });
    highlightActive();
  });

  runBtn.addEventListener('click', () => {
    const sparql = textarea.value.trim();
    if (!sparql) return;
    edits[activeId] = sparql !== PRESETS.find(p=>p.id===activeId).query ? sparql : undefined;
    if (edits[activeId] === undefined) delete edits[activeId];
    ctx.setState({ activeId, edits, editorOpen });
    runQuery(sparql);
  });

  resetBtn.addEventListener('click', () => {
    const preset = PRESETS.find(p => p.id === activeId);
    delete edits[activeId];
    textarea.value = preset.query;
    resetBtn.style.display = 'none';
    ctx.setState({ activeId, edits, editorOpen });
    highlightActive();
    runQuery(preset.query);
  });

  highlightActive();

  // ── initial load (restore last question + edits) ──────────────────────────────
  const initialQuery = getQuery(activeId);
  textarea.value = initialQuery;
  statusBar.innerHTML = `<span style="color:${t.text}66;font-size:11px;">Loading…</span>`;
  await runQuery(initialQuery);
}
