export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  /* ── Layout ─────────────────────────────────────────── */
  ctx.mount.style.cssText = `
    display:flex; flex-direction:column; height:100%; overflow:hidden;
    background:${colors.background}; color:${colors.text}; font-family:system-ui,sans-serif;
    box-sizing:border-box;
  `;

  /* ── Queries menu ────────────────────────────────────── */
  const QUERIES = [
    {
      id: 'volcanoes',
      label: '🌋 Active Volcanoes',
      color: '#e25822',
      sparql: `SELECT ?item ?itemLabel ?coord ?countryLabel ?img WHERE {
  ?item wdt:P31/wdt:P279* wd:Q8072 .
  ?item wdt:P685 ?taxon .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P18 ?img . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 2000`,
      cols: ['Name', 'Country'],
      row: r => [r.itemLabel?.value || '—', r.countryLabel?.value || '—'],
    },
    {
      id: 'volcanoes_real',
      label: '🌋 Active Volcanoes',
      color: '#e25822',
      sparql: `SELECT ?item ?itemLabel ?coord ?countryLabel ?img WHERE {
  ?item wdt:P31/wdt:P279* wd:Q8072 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P18 ?img . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 2000`,
      cols: ['Name', 'Country'],
      row: r => [r.itemLabel?.value || '—', r.countryLabel?.value || '—'],
    },
    {
      id: 'nuclear',
      label: '⚛️ Nuclear Reactors',
      color: '#00bfff',
      sparql: `SELECT ?item ?itemLabel ?coord ?countryLabel ?status ?statusLabel WHERE {
  ?item wdt:P31/wdt:P279* wd:Q134447 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P5817 ?status . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 2000`,
      cols: ['Name', 'Country', 'Status'],
      row: r => [r.itemLabel?.value || '—', r.countryLabel?.value || '—', r.statusLabel?.value || '—'],
    },
    {
      id: 'skyscrapers',
      label: '🏙️ Tallest Buildings',
      color: '#ffd700',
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
      cols: ['Name', 'Country', 'Height (m)'],
      row: r => [r.itemLabel?.value || '—', r.countryLabel?.value || '—', r.height ? Math.round(Number(r.height.value)) + ' m' : '—'],
      sortKey: r => -(r.height ? Number(r.height.value) : 0),
    },
    {
      id: 'unesco',
      label: '🏛️ UNESCO World Heritage',
      color: '#44cc88',
      sparql: `SELECT ?item ?itemLabel ?coord ?countryLabel ?inception WHERE {
  ?item wdt:P31/wdt:P279* wd:Q9259 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P571 ?inception . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 2000`,
      cols: ['Name', 'Country', 'Inscribed'],
      row: r => [r.itemLabel?.value || '—', r.countryLabel?.value || '—', r.inception ? r.inception.value.slice(0, 4) : '—'],
    },
    {
      id: 'airports',
      label: '✈️ Major Airports',
      color: '#a78bfa',
      sparql: `SELECT ?item ?itemLabel ?coord ?countryLabel ?iata WHERE {
  ?item wdt:P31/wdt:P279* wd:Q1248784 .
  ?item wdt:P625 ?coord .
  ?item wdt:P238 ?iata .
  OPTIONAL { ?item wdt:P17 ?country . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 2000`,
      cols: ['Name', 'IATA', 'Country'],
      row: r => [r.itemLabel?.value || '—', r.iata?.value || '—', r.countryLabel?.value || '—'],
    },
  ];

  // remove the placeholder first entry
  QUERIES.shift();

  /* ── Top bar ─────────────────────────────────────────── */
  const topBar = document.createElement('div');
  topBar.style.cssText = `display:flex; align-items:center; gap:8px; padding:10px 12px 6px;
    flex-shrink:0; flex-wrap:wrap;`;
  ctx.mount.appendChild(topBar);

  const title = document.createElement('span');
  title.textContent = 'Wikidata Explorer';
  title.style.cssText = `font-size:15px; font-weight:700; color:${colors.text}; margin-right:4px;`;
  topBar.appendChild(title);

  const btnGroup = document.createElement('div');
  btnGroup.style.cssText = `display:flex; gap:6px; flex-wrap:wrap; flex:1;`;
  topBar.appendChild(btnGroup);

  const countBadge = document.createElement('span');
  countBadge.style.cssText = `font-size:11px; color:${colors.text}; opacity:.6; margin-left:auto; align-self:center;`;
  topBar.appendChild(countBadge);

  /* ── Main area: map + table ──────────────────────────── */
  const mainArea = document.createElement('div');
  mainArea.style.cssText = `display:flex; flex:1; overflow:hidden; gap:0;`;
  ctx.mount.appendChild(mainArea);

  const mapDiv = document.createElement('div');
  mapDiv.style.cssText = `flex:1.4; min-width:0; height:100%; position:relative;`;
  mainArea.appendChild(mapDiv);

  const tableWrap = document.createElement('div');
  tableWrap.style.cssText = `width:260px; flex-shrink:0; overflow-y:auto; border-left:1px solid ${colors.grid};
    background:${colors.background}; font-size:11.5px;`;
  mainArea.appendChild(tableWrap);

  /* ── Status overlay ──────────────────────────────────── */
  const status = document.createElement('div');
  status.style.cssText = `position:absolute; inset:0; display:flex; align-items:center; justify-content:center;
    background:${colors.background}cc; z-index:999; font-size:14px; color:${colors.text}; pointer-events:none;`;
  status.textContent = 'Select a dataset above to begin';
  mapDiv.appendChild(status);

  /* ── Leaflet ─────────────────────────────────────────── */
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css';
  document.head.appendChild(link);
  const mcLink1 = document.createElement('link');
  mcLink1.rel = 'stylesheet';
  mcLink1.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.css';
  document.head.appendChild(mcLink1);
  const mcLink2 = document.createElement('link');
  mcLink2.rel = 'stylesheet';
  mcLink2.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.Default.css';
  document.head.appendChild(mcLink2);

  const L = (await import('https://esm.sh/leaflet@1.9.4')).default;
  await import('https://esm.sh/leaflet.markercluster@1');

  L.Icon.Default.mergeOptions({
    iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
    iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
    shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
  });

  const map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView([20, 10], 2);
  L.tileLayer(ctx.map.tileUrl('dataviz'), {
    attribution: ctx.map.attribution,
    maxZoom: ctx.map.maxZoom,
  }).addTo(map);

  let clusterGroup = null;
  let currentQuery = null;

  /* ── Coordinate parser ───────────────────────────────── */
  function latLng(wkt) {
    const m = /Point\(([-\d.]+)\s+([-\d.]+)\)/.exec(wkt || '');
    return m ? [Number(m[2]), Number(m[1])] : null;
  }

  /* ── Render table ────────────────────────────────────── */
  function renderTable(q, rows) {
    tableWrap.innerHTML = '';
    const hdr = document.createElement('div');
    hdr.style.cssText = `padding:8px 10px 6px; font-weight:700; font-size:12px;
      color:${q.color}; border-bottom:1px solid ${colors.grid}; position:sticky; top:0;
      background:${colors.background}; z-index:2;`;
    hdr.textContent = q.label + ` (${rows.length})`;
    tableWrap.appendChild(hdr);

    const table = document.createElement('table');
    table.style.cssText = `width:100%; border-collapse:collapse;`;

    const thead = document.createElement('thead');
    thead.innerHTML = `<tr>${q.cols.map(c =>
      `<th style="padding:4px 8px; text-align:left; font-size:10px; text-transform:uppercase;
        color:${colors.text}; opacity:.5; border-bottom:1px solid ${colors.grid}; position:sticky; top:32px;
        background:${colors.background}; white-space:nowrap;">${c}</th>`
    ).join('')}</tr>`;
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    const sorted = q.sortKey ? [...rows].sort((a, b) => q.sortKey(a) - q.sortKey(b)) : rows;
    sorted.forEach((r, i) => {
      const cells = q.row(r);
      const tr = document.createElement('tr');
      tr.style.cssText = `cursor:pointer; transition:background .1s;`;
      tr.innerHTML = cells.map((c, ci) =>
        `<td style="padding:4px 8px; border-bottom:1px solid ${colors.grid}20;
          max-width:${ci === 0 ? 120 : 80}px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;
          color:${colors.text};">${c}</td>`
      ).join('');
      tr.addEventListener('mouseenter', () => { tr.style.background = colors.grid + '44'; });
      tr.addEventListener('mouseleave', () => { tr.style.background = ''; });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    tableWrap.appendChild(table);
  }

  /* ── Run query ───────────────────────────────────────── */
  async function runQuery(q) {
    if (currentQuery === q.id) return;
    currentQuery = q.id;

    // update button styles
    btnGroup.querySelectorAll('button').forEach(b => {
      const active = b.dataset.qid === q.id;
      b.style.background = active ? q.color : (dark ? '#2a2a2a' : '#f0f0f0');
      b.style.color = active ? '#fff' : colors.text;
      b.style.fontWeight = active ? '700' : '500';
    });

    status.style.display = 'flex';
    status.textContent = `⏳ Loading ${q.label}…`;
    countBadge.textContent = '';
    tableWrap.innerHTML = '';

    if (clusterGroup) {
      map.removeLayer(clusterGroup);
      clusterGroup = null;
    }

    let res;
    try {
      res = await ctx.data.http({
        url: 'https://query.wikidata.org/sparql',
        method: 'POST',
        body: q.sparql,
        headers: {
          'content-type': 'application/sparql-query',
          'accept': 'application/sparql-results+json',
        },
        timeoutMs: 30000,
        cacheSeconds: 600,
      });
    } catch (e) {
      status.textContent = '❌ Network error: ' + e.message;
      return;
    }

    if (res.status !== 200) {
      status.textContent = `❌ SPARQL error ${res.status}: ${res.text?.slice(0, 120)}`;
      return;
    }

    const bindings = res.data?.results?.bindings || [];
    if (bindings.length === 0) {
      status.textContent = '⚠️ No results returned.';
      return;
    }

    // build markers
    clusterGroup = L.markerClusterGroup({ maxClusterRadius: 40 });

    const dotIcon = (color) => L.divIcon({
      html: `<div style="width:10px;height:10px;border-radius:50%;background:${color};
        border:2px solid white;box-shadow:0 1px 3px #0006;"></div>`,
      className: '',
      iconSize: [10, 10],
      iconAnchor: [5, 5],
    });

    let placed = 0;
    bindings.forEach(r => {
      if (!r.coord) return;
      const ll = latLng(r.coord.value);
      if (!ll) return;
      const cells = q.row(r);
      const name = cells[0];
      const details = cells.slice(1).map((v, i) => v !== '—' ? `<b>${q.cols[i + 1]}:</b> ${v}` : '').filter(Boolean).join('<br>');
      const imgHtml = r.img
        ? `<img src="${ctx.image(`https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(r.img.value.split('/').pop())}?width=200`)}"
            style="width:100%;max-height:120px;object-fit:cover;border-radius:4px;margin-bottom:6px;" />`
        : '';
      const popup = `<div style="min-width:160px;font-size:12px;line-height:1.5">
        ${imgHtml}<b style="font-size:13px">${name}</b><br>${details}
        <br><a href="${r.item?.value}" target="_blank" style="font-size:10px;opacity:.6;">Wikidata ↗</a>
      </div>`;
      L.marker(ll, { icon: dotIcon(q.color) }).bindPopup(popup).addTo(clusterGroup);
      placed++;
    });

    map.addLayer(clusterGroup);
    status.style.display = 'none';
    countBadge.textContent = `${placed.toLocaleString()} results`;

    if (placed > 0) {
      try { map.fitBounds(clusterGroup.getBounds(), { padding: [20, 20] }); } catch (_) {}
    }

    renderTable(q, bindings);
  }

  /* ── Build buttons ───────────────────────────────────── */
  QUERIES.forEach(q => {
    const btn = document.createElement('button');
    btn.textContent = q.label;
    btn.dataset.qid = q.id;
    btn.style.cssText = `padding:5px 11px; border:none; border-radius:20px; font-size:12px;
      cursor:pointer; transition:all .15s; background:${dark ? '#2a2a2a' : '#f0f0f0'};
      color:${colors.text}; font-weight:500;`;
    btn.addEventListener('click', () => runQuery(q));
    btnGroup.appendChild(btn);
  });

  /* ── Theme change ────────────────────────────────────── */
  const offTheme = ctx.onThemeChange(() => {
    // tile URL will update on next pan/zoom; for immediate update:
  });
  ctx.onCleanup(() => {
    offTheme();
    map.remove();
    document.head.removeChild(link);
  });

  // Resize
  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(ctx.mount);
  ctx.onCleanup(() => ro.disconnect());

  // Auto-load volcanoes on start
  runQuery(QUERIES[0]);
}
