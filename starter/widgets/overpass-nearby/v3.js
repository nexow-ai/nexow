export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── State ───────────────────────────────────────────────────────────────
  let centerLat = ctx.state.lat ?? 51.5074;
  let centerLng = ctx.state.lng ?? -0.1278;
  let placeName = ctx.state.place ?? 'London';
  let radius    = ctx.state.radius ?? 500;
  let active    = ctx.state.active ?? { cafe: true, pharmacy: true, atm: true, hospital: true };

  const CATS = {
    cafe:     { label: 'Café',      tag: 'amenity=café',     color: '#e67e22', icon: '☕' },
    pharmacy: { label: 'Pharmacy',  tag: 'amenity=pharmacy', color: '#27ae60', icon: '💊' },
    atm:      { label: 'ATM',       tag: 'amenity=atm',      color: '#2980b9', icon: '🏧' },
    hospital: { label: 'Hospital',  tag: 'amenity=hospital', color: '#e74c3c', icon: '🏥' },
  };

  // ── DOM skeleton ────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};display:flex;flex-direction:column;height:100%;overflow:hidden;`;

  ctx.mount.innerHTML = `
    <style>
      .top-bar{display:flex;flex-wrap:wrap;gap:6px;padding:8px;border-bottom:1px solid ${colors.grid};align-items:center;}
      .search-input{flex:1 1 160px;min-width:120px;padding:5px 9px;border-radius:6px;border:1px solid ${colors.grid};background:${dark?'#1e1e2e':colors.background};color:${colors.text};font-size:13px;}
      .search-btn{padding:5px 12px;border-radius:6px;border:none;background:${colors.accent};color:#fff;cursor:pointer;font-size:13px;white-space:nowrap;}
      .cat-btn{padding:4px 10px;border-radius:20px;font-size:12px;cursor:pointer;border:2px solid transparent;transition:opacity .15s;user-select:none;}
      .radius-row{display:flex;align-items:center;gap:6px;font-size:12px;color:${colors.text};opacity:.8;}
      .radius-row input[type=range]{width:90px;cursor:pointer;}
      .body-row{display:flex;flex:1;overflow:hidden;}
      #map-div{flex:1;min-width:0;}
      #list-panel{width:220px;min-width:180px;display:flex;flex-direction:column;border-left:1px solid ${colors.grid};overflow:hidden;}
      #list-header{padding:6px 10px;font-size:12px;font-weight:600;border-bottom:1px solid ${colors.grid};background:${dark?'#18181f':colors.background};}
      #list-scroll{flex:1;overflow-y:auto;}
      .list-item{padding:7px 10px;border-bottom:1px solid ${colors.grid};cursor:pointer;font-size:12px;display:flex;gap:6px;align-items:flex-start;transition:background .15s;}
      .list-item:hover{background:${dark?'#23233a':'#f0f0f8'};}
      .list-item.highlighted{background:${dark?'#2c2c4a':'#e8e8ff'};}
      .li-icon{font-size:15px;line-height:1;flex-shrink:0;margin-top:1px;}
      .li-text{flex:1;min-width:0;}
      .li-name{font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
      .li-dist{color:${colors.accent};font-size:11px;margin-top:2px;}
      .li-cat{font-size:10px;opacity:.6;}
      #status-bar{padding:4px 10px;font-size:11px;opacity:.6;border-top:1px solid ${colors.grid};background:${dark?'#18181f':colors.background};display:flex;gap:12px;flex-wrap:wrap;}
    </style>
    <div class="top-bar">
      <input class="search-input" id="place-input" placeholder="Type a place…" value="${placeName}" />
      <button class="search-btn" id="go-btn">Search</button>
      <div class="radius-row">
        <span>Radius:</span>
        <input type="range" id="radius-range" min="100" max="3000" step="100" value="${radius}" />
        <span id="radius-label">${radius}m</span>
      </div>
      <div id="cat-toggles" style="display:flex;gap:5px;flex-wrap:wrap;"></div>
    </div>
    <div class="body-row">
      <div id="map-div"></div>
      <div id="list-panel">
        <div id="list-header">Results (sorted by distance)</div>
        <div id="list-scroll"></div>
      </div>
    </div>
    <div id="status-bar"><span id="status-msg">Loading map…</span></div>
  `;

  // ── Category toggle buttons ──────────────────────────────────────────────
  const togglesDiv = ctx.mount.querySelector('#cat-toggles');
  function renderToggles() {
    togglesDiv.innerHTML = '';
    Object.entries(CATS).forEach(([k, c]) => {
      const btn = document.createElement('button');
      btn.className = 'cat-btn';
      btn.dataset.cat = k;
      btn.textContent = `${c.icon} ${c.label}`;
      btn.style.background = active[k] ? c.color : (dark ? '#2a2a3a' : '#ddd');
      btn.style.color = active[k] ? '#fff' : (dark ? '#aaa' : '#555');
      btn.style.borderColor = active[k] ? c.color : 'transparent';
      btn.addEventListener('click', () => {
        active[k] = !active[k];
        ctx.setState({ active: { ...active } });
        renderToggles();
        fetchAndRender();
      });
      togglesDiv.appendChild(btn);
    });
  }
  renderToggles();

  // ── Radius slider ───────────────────────────────────────────────────────
  const radiusRange = ctx.mount.querySelector('#radius-range');
  const radiusLabel = ctx.mount.querySelector('#radius-label');
  let radiusTimer = null;
  radiusRange.addEventListener('input', () => {
    radius = parseInt(radiusRange.value);
    radiusLabel.textContent = radius + 'm';
  });
  radiusRange.addEventListener('change', () => {
    radius = parseInt(radiusRange.value);
    ctx.setState({ radius });
    clearTimeout(radiusTimer);
    radiusTimer = setTimeout(fetchAndRender, 100);
  });

  // ── Leaflet ──────────────────────────────────────────────────────────────
  const L = (await import('https://esm.sh/leaflet@1.9.4')).default;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css';
  document.head.appendChild(link);

  L.Icon.Default.mergeOptions({
    iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
    iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
    shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
  });

  const mapDiv = ctx.mount.querySelector('#map-div');
  const map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView([centerLat, centerLng], 15);
  L.tileLayer(ctx.map.tileUrl('streets-v2'), {
    attribution: ctx.map.attribution,
    maxZoom: ctx.map.maxZoom,
  }).addTo(map);

  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(ctx.mount);
  ctx.onCleanup(() => { ro.disconnect(); map.remove(); });

  // ── State for markers / list ─────────────────────────────────────────────
  let centerMarker = null;
  let radiusCircle = null;
  let markerLayer  = L.layerGroup().addTo(map);
  let allResults   = [];  // { lat, lng, name, cat, dist }
  let highlightedId = null;  // index into allResults
  const listScroll = ctx.mount.querySelector('#list-scroll');
  const statusMsg  = ctx.mount.querySelector('#status-msg');
  const listHeader = ctx.mount.querySelector('#list-header');

  // ── Haversine ────────────────────────────────────────────────────────────
  function haversine(lat1, lng1, lat2, lng2) {
    const R = 6371000;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLng = (lng2 - lng1) * Math.PI / 180;
    const a = Math.sin(dLat/2)**2 + Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dLng/2)**2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
  }

  // ── Custom coloured circle marker ────────────────────────────────────────
  function makeIcon(color, icon, highlighted = false) {
    const size = highlighted ? 36 : 28;
    const border = highlighted ? 3 : 2;
    const html = `<div style="width:${size}px;height:${size}px;border-radius:50%;background:${color};border:${border}px solid #fff;display:flex;align-items:center;justify-content:center;font-size:${highlighted?16:13}px;box-shadow:0 2px 6px rgba(0,0,0,.4);cursor:pointer;">${icon}</div>`;
    return L.divIcon({ html, className: '', iconSize: [size, size], iconAnchor: [size/2, size/2] });
  }

  // ── Render list panel ────────────────────────────────────────────────────
  function renderList() {
    const counts = {};
    Object.keys(CATS).forEach(k => counts[k] = 0);
    allResults.forEach(r => counts[r.cat] !== undefined && counts[r.cat]++);

    // status bar
    const parts = Object.entries(CATS)
      .filter(([k]) => active[k])
      .map(([k, c]) => `${c.icon} ${c.label}: <b>${counts[k]}</b>`);
    statusMsg.innerHTML = parts.join('  ·  ') || 'No categories selected';

    // list header
    const total = allResults.length;
    listHeader.textContent = `${total} result${total !== 1 ? 's' : ''} (by distance)`;

    // list rows
    listScroll.innerHTML = '';
    allResults.forEach((r, i) => {
      const c = CATS[r.cat];
      const div = document.createElement('div');
      div.className = 'list-item' + (highlightedId === i ? ' highlighted' : '');
      div.dataset.idx = i;
      div.innerHTML = `<div class="li-icon">${c.icon}</div><div class="li-text"><div class="li-name" title="${r.name}">${r.name || '(unnamed)'}</div><div class="li-dist">${Math.round(r.dist)} m away</div><div class="li-cat" style="color:${c.color}">${c.label}</div></div>`;
      div.addEventListener('click', () => highlightItem(i, true));
      listScroll.appendChild(div);
    });
  }

  // ── Highlight logic ──────────────────────────────────────────────────────
  function highlightItem(idx, panMap) {
    highlightedId = idx;
    // update list highlights
    listScroll.querySelectorAll('.list-item').forEach(el => {
      el.classList.toggle('highlighted', parseInt(el.dataset.idx) === idx);
    });
    // scroll list row into view
    const row = listScroll.querySelector(`[data-idx="${idx}"]`);
    if (row) row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });

    // re-render markers to show highlight
    rebuildMarkers(idx);

    // pan map
    if (panMap && allResults[idx]) {
      map.panTo([allResults[idx].lat, allResults[idx].lng], { animate: true });
    }
  }

  // ── Build markers ────────────────────────────────────────────────────────
  function rebuildMarkers(hlIdx = null) {
    markerLayer.clearLayers();

    // Centre pin
    if (centerMarker) centerMarker.remove();
    if (radiusCircle) radiusCircle.remove();
    centerMarker = L.circleMarker([centerLat, centerLng], {
      radius: 7, color: colors.accent, fillColor: colors.accent, fillOpacity: 1, weight: 2
    }).addTo(map).bindPopup(`<b>${placeName}</b>`);
    radiusCircle = L.circle([centerLat, centerLng], {
      radius, color: colors.accent, fillColor: colors.accent, fillOpacity: 0.07, weight: 1.5, dashArray: '6,4'
    }).addTo(map);

    allResults.forEach((r, i) => {
      const c = CATS[r.cat];
      const isHL = hlIdx === i;
      const marker = L.marker([r.lat, r.lng], { icon: makeIcon(c.color, c.icon, isHL) })
        .addTo(markerLayer)
        .bindPopup(`<b>${r.name || '(unnamed)'}</b><br>${c.label}<br>${Math.round(r.dist)} m away`);
      marker.on('click', () => {
        highlightedId = i;
        highlightItem(i, false);
        // re-build so this marker gets highlighted style
        rebuildMarkers(i);
      });
    });
  }

  // ── Fetch from Overpass ──────────────────────────────────────────────────
  async function fetchAndRender() {
    const enabledCats = Object.entries(CATS).filter(([k]) => active[k]);
    if (!enabledCats.length) {
      allResults = [];
      rebuildMarkers();
      renderList();
      return;
    }

    statusMsg.textContent = 'Fetching from OpenStreetMap…';
    listHeader.textContent = 'Loading…';
    listScroll.innerHTML = `<div style="padding:16px;opacity:.5;font-size:12px;">Searching…</div>`;
    highlightedId = null;

    const lat = centerLat, lng = centerLng, r = radius;

    // Build union query for all active categories
    const unionLines = enabledCats.flatMap(([k]) => {
      const tag = `"amenity"="${k}"`;
      return [
        `  node[${tag}](around:${r},${lat},${lng});`,
        `  way[${tag}](around:${r},${lat},${lng});`,
        `  relation[${tag}](around:${r},${lat},${lng});`,
      ];
    });

    const ql = `[out:json][timeout:25];
(
${unionLines.join('\n')}
);
out center 500;`;

    try {
      const res = await ctx.data.http({
        url: 'https://overpass-api.de/api/interpreter',
        method: 'POST',
        body: ql,
        headers: { 'content-type': 'text/plain' },
        timeoutMs: 30000,
        cacheSeconds: 300,
      });

      if (res.status !== 200) {
        statusMsg.textContent = `Overpass error ${res.status}`;
        listScroll.innerHTML = `<div style="padding:12px;font-size:12px;color:#e74c3c;">Overpass returned ${res.status}. Try again shortly.</div>`;
        return;
      }

      const elements = res.data?.elements ?? [];
      allResults = elements.map(el => {
        const elLat = el.lat ?? el.center?.lat;
        const elLng = el.lon ?? el.center?.lon;
        const dist  = haversine(lat, lng, elLat, elLng);
        const cat   = el.tags?.amenity ?? '';
        return { lat: elLat, lng: elLng, name: el.tags?.name ?? '', cat, dist };
      })
      .filter(r => r.lat != null && CATS[r.cat])
      .sort((a, b) => a.dist - b.dist);

      rebuildMarkers();
      renderList();
    } catch (err) {
      statusMsg.textContent = 'Error: ' + (err?.message ?? err);
      listScroll.innerHTML = `<div style="padding:12px;font-size:12px;color:#e74c3c;">${err?.message ?? err}</div>`;
    }
  }

  // ── Geocode + search ─────────────────────────────────────────────────────
  async function geocodeAndSearch() {
    const query = ctx.mount.querySelector('#place-input').value.trim();
    if (!query) return;
    statusMsg.textContent = `Geocoding "${query}"…`;
    listScroll.innerHTML = `<div style="padding:16px;opacity:.5;font-size:12px;">Geocoding…</div>`;

    try {
      const res = await ctx.data.http({
        url: `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query)}&format=jsonv2&limit=1`,
        headers: { 'Accept-Language': 'en' },
        cacheSeconds: 300,
      });
      if (res.status !== 200 || !res.data?.length) {
        statusMsg.textContent = `Could not find "${query}"`;
        listScroll.innerHTML = `<div style="padding:12px;font-size:12px;opacity:.6;">No location found.</div>`;
        return;
      }
      const hit = res.data[0];
      centerLat = Number(hit.lat);
      centerLng = Number(hit.lon);
      placeName = hit.display_name?.split(',')[0] ?? query;
      ctx.setState({ lat: centerLat, lng: centerLng, place: placeName });
      map.setView([centerLat, centerLng], 15);
      await fetchAndRender();
    } catch (err) {
      statusMsg.textContent = 'Geocode error: ' + (err?.message ?? err);
    }
  }

  // ── Wire up search controls ──────────────────────────────────────────────
  const goBtn     = ctx.mount.querySelector('#go-btn');
  const placeInput = ctx.mount.querySelector('#place-input');
  goBtn.addEventListener('click', geocodeAndSearch);
  placeInput.addEventListener('keydown', e => { if (e.key === 'Enter') geocodeAndSearch(); });

  // ── Theme change ─────────────────────────────────────────────────────────
  ctx.onThemeChange(() => {
    const tileLayer = Object.values(map._layers).find(l => l._url);
    if (tileLayer) tileLayer.setUrl(ctx.map.tileUrl('streets-v2'));
  });

  // ── Initial load ─────────────────────────────────────────────────────────
  await fetchAndRender();
}
