export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Persistent state ──────────────────────────────────────────────────────
  const DEFAULTS = {
    place: 'Covent Garden, London',
    radius: 500,
    cats: { cafe: true, pharmacy: true, atm: true, hospital: true }
  };
  let saved = { ...DEFAULTS, cats: { ...DEFAULTS.cats }, ...ctx.state };
  // make sure cats object is valid
  for (const k of Object.keys(DEFAULTS.cats)) {
    if (saved.cats[k] === undefined) saved.cats[k] = true;
  }

  let place   = saved.place;
  let radius  = saved.radius;
  let cats    = { ...saved.cats };

  // ── Category definitions ───────────────────────────────────────────────────
  const CATS = [
    { id: 'cafe',     label: 'Café',      icon: '☕', tag: '"amenity"="cafe"',     color: '#e67e22' },
    { id: 'pharmacy', label: 'Pharmacy',  icon: '💊', tag: '"amenity"="pharmacy"', color: '#27ae60' },
    { id: 'atm',      label: 'ATM',       icon: '🏧', tag: '"amenity"="atm"',      color: '#2980b9' },
    { id: 'hospital', label: 'Hospital',  icon: '🏥', tag: '"amenity"="hospital"', color: '#e74c3c' },
  ];
  const catMap = Object.fromEntries(CATS.map(c => [c.id, c]));

  // ── Layout ─────────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `display:flex;flex-direction:column;height:100%;background:${colors.background};color:${colors.text};font-family:sans-serif;overflow:hidden;`;

  // Top bar
  const topBar = document.createElement('div');
  topBar.style.cssText = `display:flex;align-items:center;gap:8px;padding:8px 10px;flex-shrink:0;flex-wrap:wrap;border-bottom:1px solid ${colors.grid};`;

  const searchInput = document.createElement('input');
  searchInput.value = place;
  searchInput.placeholder = 'Enter a place…';
  searchInput.style.cssText = `flex:1;min-width:140px;padding:6px 10px;border-radius:6px;border:1px solid ${colors.grid};background:${dark?'#2a2a2a':'#f5f5f5'};color:${colors.text};font-size:13px;outline:none;`;

  const radiusLabel = document.createElement('label');
  radiusLabel.style.cssText = `display:flex;align-items:center;gap:4px;font-size:13px;white-space:nowrap;`;
  radiusLabel.innerHTML = `<span style="opacity:.7">Radius</span>`;
  const radiusInput = document.createElement('input');
  radiusInput.type = 'number';
  radiusInput.min = 100; radiusInput.max = 5000; radiusInput.step = 100;
  radiusInput.value = radius;
  radiusInput.style.cssText = `width:72px;padding:6px 8px;border-radius:6px;border:1px solid ${colors.grid};background:${dark?'#2a2a2a':'#f5f5f5'};color:${colors.text};font-size:13px;text-align:right;`;
  const radiusUnit = document.createElement('span');
  radiusUnit.textContent = 'm';
  radiusUnit.style.cssText = `opacity:.6;font-size:13px;`;
  radiusLabel.appendChild(radiusInput);
  radiusLabel.appendChild(radiusUnit);

  const searchBtn = document.createElement('button');
  searchBtn.textContent = 'Search';
  searchBtn.style.cssText = `padding:6px 14px;border-radius:6px;border:none;background:${colors.accent};color:#fff;font-size:13px;cursor:pointer;white-space:nowrap;`;

  topBar.appendChild(searchInput);
  topBar.appendChild(radiusLabel);
  topBar.appendChild(searchBtn);

  // Category toggles
  const catBar = document.createElement('div');
  catBar.style.cssText = `display:flex;align-items:center;gap:6px;padding:6px 10px;flex-shrink:0;flex-wrap:wrap;border-bottom:1px solid ${colors.grid};`;

  const catChips = {};
  const catCounts = {};
  CATS.forEach(c => {
    const chip = document.createElement('button');
    catCounts[c.id] = 0;
    const renderChip = () => {
      const on = cats[c.id];
      chip.style.cssText = `display:flex;align-items:center;gap:5px;padding:4px 10px;border-radius:20px;border:2px solid ${c.color};background:${on ? c.color : 'transparent'};color:${on ? '#fff' : c.color};font-size:12px;cursor:pointer;transition:all .15s;`;
      chip.innerHTML = `${c.icon} ${c.label} <span style="font-weight:700;margin-left:2px">${catCounts[c.id] > 0 ? catCounts[c.id] : ''}</span>`;
    };
    renderChip();
    chip.addEventListener('click', () => {
      cats[c.id] = !cats[c.id];
      ctx.setState({ cats: { ...cats } });
      renderChip();
      applyVisibility();
    });
    catChips[c.id] = { chip, renderChip };
    catBar.appendChild(chip);
  });

  // Main area: map + list
  const mainArea = document.createElement('div');
  mainArea.style.cssText = `display:flex;flex:1;overflow:hidden;min-height:0;`;

  const mapDiv = document.createElement('div');
  mapDiv.style.cssText = `flex:1;min-width:0;`;

  const listPanel = document.createElement('div');
  listPanel.style.cssText = `width:220px;flex-shrink:0;overflow-y:auto;border-left:1px solid ${colors.grid};background:${dark?'#1a1a1a':'#fafafa'};`;

  mainArea.appendChild(mapDiv);
  mainArea.appendChild(listPanel);

  // Status bar
  const statusBar = document.createElement('div');
  statusBar.style.cssText = `padding:5px 12px;font-size:12px;opacity:.75;flex-shrink:0;border-top:1px solid ${colors.grid};min-height:24px;display:flex;align-items:center;gap:8px;`;

  ctx.mount.appendChild(topBar);
  ctx.mount.appendChild(catBar);
  ctx.mount.appendChild(mainArea);
  ctx.mount.appendChild(statusBar);

  // ── Leaflet ────────────────────────────────────────────────────────────────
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

  const map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView([51.511, -0.1226], 15);
  L.tileLayer(ctx.map.tileUrl('streets-v2'), {
    attribution: ctx.map.attribution,
    maxZoom: ctx.map.maxZoom
  }).addTo(map);

  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(ctx.mount);
  ctx.onCleanup(() => ro.disconnect());

  ctx.onThemeChange(() => {});

  // ── State ──────────────────────────────────────────────────────────────────
  let circleLayer = null;
  let markerLayers = {};  // id -> { marker, row, catId }
  let allResults  = [];   // { id, lat, lon, name, catId, dist }
  let centre      = null;
  let activeId    = null;
  let abortToken  = { cancelled: false };
  let searchTimer = null;

  // ── Status helpers ─────────────────────────────────────────────────────────
  let spinnerInterval = null;
  function setStatus(html, isSpinner = false) {
    clearInterval(spinnerInterval);
    statusBar.innerHTML = html;
    if (isSpinner) {
      const dots = ['⠋','⠙','⠹','⠸','⠼','⠴','⠦','⠧','⠇','⠏'];
      let i = 0;
      const span = statusBar.querySelector('.spin');
      if (span) spinnerInterval = setInterval(() => { span.textContent = dots[i++ % dots.length]; }, 100);
    }
  }

  // ── Distance helper ────────────────────────────────────────────────────────
  function haversine(lat1, lon1, lat2, lon2) {
    const R = 6371000, toRad = x => x * Math.PI / 180;
    const dLat = toRad(lat2 - lat1), dLon = toRad(lon2 - lon1);
    const a = Math.sin(dLat/2)**2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon/2)**2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
  }

  // ── Marker icons ───────────────────────────────────────────────────────────
  function makeIcon(catId, highlight = false) {
    const c = catMap[catId];
    const bg = highlight ? '#fff' : c.color;
    const border = highlight ? c.color : 'rgba(0,0,0,.25)';
    const scale = highlight ? 1.25 : 1;
    return L.divIcon({
      className: '',
      html: `<div style="width:${26*scale}px;height:${26*scale}px;border-radius:50%;background:${bg};border:2px solid ${border};display:flex;align-items:center;justify-content:center;font-size:${14*scale}px;box-shadow:0 2px 4px rgba(0,0,0,.3);transition:all .15s">${c.icon}</div>`,
      iconSize: [26*scale, 26*scale],
      iconAnchor: [13*scale, 13*scale],
    });
  }

  // ── Highlight sync ─────────────────────────────────────────────────────────
  function setActive(id) {
    // un-highlight old
    if (activeId && markerLayers[activeId]) {
      const { marker, catId, row } = markerLayers[activeId];
      marker.setIcon(makeIcon(catId, false));
      if (row) row.style.background = '';
    }
    activeId = id;
    if (id && markerLayers[id]) {
      const { marker, catId, row } = markerLayers[id];
      marker.setIcon(makeIcon(catId, true));
      if (row) {
        row.style.background = dark ? '#2d2d2d' : '#eef4ff';
        row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
      map.panTo(marker.getLatLng());
    }
  }

  // ── Visibility toggle ──────────────────────────────────────────────────────
  function applyVisibility() {
    // rebuild list panel order and marker visibility
    const visible = allResults.filter(r => cats[r.catId]);
    renderList(visible);
    allResults.forEach(r => {
      const ml = markerLayers[r.id];
      if (!ml) return;
      if (cats[r.catId]) {
        if (!map.hasLayer(ml.marker)) map.addLayer(ml.marker);
      } else {
        if (map.hasLayer(ml.marker)) map.removeLayer(ml.marker);
      }
    });
  }

  // ── List rendering ─────────────────────────────────────────────────────────
  function renderList(items) {
    listPanel.innerHTML = '';
    if (!items.length) {
      const empty = document.createElement('div');
      empty.style.cssText = `padding:16px 10px;opacity:.5;font-size:12px;text-align:center;`;
      empty.textContent = 'No results visible';
      listPanel.appendChild(empty);
      return;
    }
    items.forEach(r => {
      const row = document.createElement('div');
      row.style.cssText = `display:flex;align-items:center;gap:7px;padding:7px 8px;border-bottom:1px solid ${colors.grid};cursor:pointer;font-size:12px;transition:background .1s;`;
      const c = catMap[r.catId];
      row.innerHTML = `
        <span style="font-size:15px;flex-shrink:0">${c.icon}</span>
        <div style="flex:1;min-width:0">
          <div style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:${colors.text}">${r.name}</div>
          <div style="opacity:.6;margin-top:1px">${Math.round(r.dist)} m</div>
        </div>`;
      row.addEventListener('click', () => setActive(r.id));
      row.addEventListener('mouseenter', () => { if (r.id !== activeId) row.style.background = dark ? '#242424' : '#f0f0f0'; });
      row.addEventListener('mouseleave', () => { if (r.id !== activeId) row.style.background = ''; });
      if (markerLayers[r.id]) markerLayers[r.id].row = row;
      if (r.id === activeId) row.style.background = dark ? '#2d2d2d' : '#eef4ff';
      listPanel.appendChild(row);
    });
  }

  // ── Clear map ──────────────────────────────────────────────────────────────
  function clearMap() {
    Object.values(markerLayers).forEach(({ marker }) => map.removeLayer(marker));
    markerLayers = {};
    if (circleLayer) { map.removeLayer(circleLayer); circleLayer = null; }
    allResults = [];
    activeId = null;
    listPanel.innerHTML = '';
    CATS.forEach(c => { catCounts[c.id] = 0; catChips[c.id].renderChip(); });
  }

  // ── Main search ────────────────────────────────────────────────────────────
  async function doSearch() {
    const token = { cancelled: false };
    abortToken.cancelled = true;  // cancel any in-flight
    abortToken = token;

    clearMap();
    const q = searchInput.value.trim();
    if (!q) return;

    place  = q;
    radius = Math.max(100, Math.min(5000, Number(radiusInput.value) || 500));
    radiusInput.value = radius;

    // warn early if radius large
    if (radius > 2000) {
      setStatus(`<span style="color:${colors.accent}">⚠️ Large radius (${radius} m) — query may be slow. Consider ≤ 2000 m.</span>`);
    } else {
      setStatus(`<span class="spin">⠋</span> Geocoding "${q}"…`, true);
    }

    ctx.setState({ place, radius, cats: { ...cats } });

    // Step 1: geocode
    let geocodeRes;
    try {
      geocodeRes = await ctx.data.http({
        url: `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=jsonv2&limit=1`,
        headers: { 'Accept-Language': 'en' },
        cacheSeconds: 300
      });
    } catch (e) {
      if (token.cancelled) return;
      setStatus(`❌ Geocode failed: ${e.message}`);
      return;
    }
    if (token.cancelled) return;

    if (geocodeRes.status !== 200 || !geocodeRes.data?.length) {
      setStatus(`❌ Place not found: "${q}"`);
      return;
    }

    const hit = geocodeRes.data[0];
    const lat = Number(hit.lat), lon = Number(hit.lon);
    centre = { lat, lon };

    map.setView([lat, lon], radius <= 300 ? 17 : radius <= 700 ? 16 : radius <= 1500 ? 15 : 14);
    circleLayer = L.circle([lat, lon], {
      radius,
      color: colors.accent,
      fillColor: colors.accent,
      fillOpacity: 0.06,
      weight: 2
    }).addTo(map);

    // Step 2: Overpass
    setStatus(`<span class="spin">⠋</span> Querying OpenStreetMap (${radius} m radius)…`, true);

    const activeCatTags = CATS.filter(() => true).map(c =>
      `node[${c.tag}](around:${radius},${lat},${lon});way[${c.tag}](around:${radius},${lat},${lon});`
    ).join('\n');

    const ql = `[out:json][timeout:25];
(
${activeCatTags}
);
out center 500;`;

    let t0 = Date.now();
    let overpassRes;
    try {
      overpassRes = await ctx.data.http({
        url: 'https://overpass-api.de/api/interpreter',
        method: 'POST',
        body: ql,
        headers: { 'content-type': 'text/plain' },
        timeoutMs: 28000,
        cacheSeconds: 1800
      });
    } catch (e) {
      if (token.cancelled) return;
      const msg = e.message || '';
      if (msg.includes('timeout') || msg.includes('timed out')) {
        setStatus(`⏱️ Query timed out — the area is too big. Try reducing the radius below ${Math.round(radius * 0.6)} m.`);
      } else {
        setStatus(`❌ Overpass error: ${msg}`);
      }
      return;
    }
    if (token.cancelled) return;

    const elapsed = ((Date.now() - t0) / 1000).toFixed(1);

    // Handle Overpass-level errors
    if (overpassRes.status === 429) {
      setStatus(`🚦 Overpass rate-limited — please wait a moment and try again.`);
      return;
    }
    if (overpassRes.status === 400) {
      setStatus(`⚠️ Query rejected — the area may be too large. Try reducing the radius below ${Math.round(radius * 0.5)} m.`);
      return;
    }
    if (overpassRes.status !== 200 || !overpassRes.data) {
      // check if body contains overpass error
      const body = overpassRes.text || '';
      if (body.includes('timeout') || body.includes('too many requests')) {
        setStatus(`⏱️ Overpass is busy — reduce the radius or try again in a minute.`);
      } else if (body.includes('memory') || body.includes('area')) {
        setStatus(`⚠️ Area too large for Overpass. Reduce radius below ${Math.round(radius * 0.5)} m.`);
      } else {
        setStatus(`❌ Overpass returned status ${overpassRes.status}. Try a smaller radius.`);
      }
      return;
    }

    const elements = overpassRes.data.elements || [];
    if (!elements.length) {
      setStatus(`ℹ️ No results found within ${radius} m of "${hit.display_name}". Try a larger radius.`);
      renderList([]);
      return;
    }

    // Tag elements by category
    elements.forEach(el => {
      const elLat = el.lat ?? el.center?.lat;
      const elLon = el.lon ?? el.center?.lon;
      if (elLat == null || elLon == null) return;

      // detect which category this element belongs to
      let catId = null;
      for (const c of CATS) {
        const [k, v] = c.tag.replace(/"/g,'').split('=');
        if (el.tags?.[k] === v) { catId = c.id; break; }
      }
      if (!catId) return;

      const id = `${el.type}-${el.id}`;
      const name = el.tags?.name || el.tags?.['name:en'] || catMap[catId].label;
      const dist = haversine(lat, lon, elLat, elLon);

      allResults.push({ id, lat: elLat, lon: elLon, name, catId, dist });
      catCounts[catId]++;
    });

    // Sort by distance
    allResults.sort((a, b) => a.dist - b.dist);

    // Place markers
    allResults.forEach(r => {
      const marker = L.marker([r.lat, r.lon], { icon: makeIcon(r.catId, false) }).addTo(map);
      marker.on('click', () => setActive(r.id));
      markerLayers[r.id] = { marker, catId: r.catId, row: null };
    });

    // Update counts on chips
    CATS.forEach(c => catChips[c.id].renderChip());

    // Apply current visibility
    applyVisibility();

    const total = allResults.length;
    setStatus(`✅ ${total} result${total !== 1 ? 's' : ''} within ${radius} m of <strong>${hit.display_name.split(',')[0]}</strong> — ${elapsed}s`);
  }

  // ── Events ─────────────────────────────────────────────────────────────────
  searchBtn.addEventListener('click', () => doSearch());
  searchInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); doSearch(); }});

  let radiusDebounce = null;
  radiusInput.addEventListener('input', () => {
    clearTimeout(radiusDebounce);
    radiusDebounce = setTimeout(() => doSearch(), 600);
  });

  // ── Timeout safety net (never leave spinner forever) ───────────────────────
  // Wrapped into doSearch's try/catch + token; additionally clear spinner if somehow stuck
  let spinWatchdog = null;
  const origDoSearch = doSearch;

  // ── Initial load ───────────────────────────────────────────────────────────
  setStatus(`<span class="spin">⠋</span> Loading…`, true);
  await doSearch();

  ctx.onCleanup(() => {
    clearInterval(spinnerInterval);
    clearTimeout(radiusDebounce);
    clearTimeout(searchTimer);
    clearTimeout(spinWatchdog);
  });
}
