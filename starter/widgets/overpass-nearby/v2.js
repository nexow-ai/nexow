export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── State ──────────────────────────────────────────────────────────────────
  const saved = ctx.state;
  let place     = saved.place    || '';
  let radius    = saved.radius   || 800;
  let center    = saved.center   || null; // { lat, lng, label }
  let enabled   = saved.enabled  || { cafe: true, pharmacy: true, atm: true, hospital: true };
  let results   = {}; // { cafe:[], pharmacy:[], atm:[], hospital:[] }
  let loading   = false;
  let searching = false;

  // ── Category config ────────────────────────────────────────────────────────
  const CATS = [
    { id: 'cafe',     label: 'Cafés',      icon: '☕', tag: ['amenity','cafe'],     color: '#f59e0b' },
    { id: 'pharmacy', label: 'Pharmacies', icon: '💊', tag: ['amenity','pharmacy'], color: '#10b981' },
    { id: 'atm',      label: 'ATMs',       icon: '🏧', tag: ['amenity','atm'],      color: '#3b82f6' },
    { id: 'hospital', label: 'Hospitals',  icon: '🏥', tag: ['amenity','hospital'], color: '#ef4444' },
  ];

  // ── Build DOM ──────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `display:flex;flex-direction:column;height:100%;overflow:hidden;background:${colors.background};color:${colors.text};font-family:system-ui,sans-serif;`;

  // Top panel
  const panel = document.createElement('div');
  panel.style.cssText = `padding:10px 12px 8px;flex-shrink:0;border-bottom:1px solid ${colors.grid};`;

  // Search row
  const searchRow = document.createElement('div');
  searchRow.style.cssText = 'display:flex;gap:8px;margin-bottom:8px;';

  const input = document.createElement('input');
  input.placeholder = 'Search a place… e.g. Eiffel Tower, Paris';
  input.value = place;
  input.style.cssText = `flex:1;padding:7px 10px;border-radius:8px;border:1px solid ${colors.grid};background:${dark?'#1e2130':colors.background};color:${colors.text};font-size:13px;outline:none;`;

  const goBtn = document.createElement('button');
  goBtn.textContent = 'Search';
  goBtn.style.cssText = `padding:7px 14px;border-radius:8px;border:none;background:${colors.accent};color:#fff;font-size:13px;cursor:pointer;font-weight:600;white-space:nowrap;`;

  searchRow.appendChild(input);
  searchRow.appendChild(goBtn);

  // Controls row: radius slider + category toggles
  const ctrlRow = document.createElement('div');
  ctrlRow.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;gap:8px;';

  // Radius
  const radiusWrap = document.createElement('div');
  radiusWrap.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:12px;color:'+colors.text;
  const radiusLabel = document.createElement('span');
  radiusLabel.textContent = `Radius: ${radius}m`;
  radiusLabel.style.minWidth = '90px';
  const slider = document.createElement('input');
  slider.type = 'range'; slider.min = 100; slider.max = 3000; slider.step = 100;
  slider.value = radius;
  slider.style.cssText = 'width:90px;cursor:pointer;accent-color:'+colors.accent;
  radiusWrap.appendChild(radiusLabel);
  radiusWrap.appendChild(slider);

  // Category toggles
  const togglesWrap = document.createElement('div');
  togglesWrap.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;margin-left:auto;';

  const toggleBtns = {};
  CATS.forEach(cat => {
    const btn = document.createElement('button');
    btn.dataset.catId = cat.id;
    const n = (results[cat.id] || []).length;
    btn.innerHTML = `${cat.icon} ${cat.label} <span class="cnt" style="font-weight:700"></span>`;
    btn.style.cssText = `padding:4px 10px;border-radius:20px;font-size:12px;cursor:pointer;border:2px solid ${cat.color};transition:all .15s;`;
    toggleBtns[cat.id] = btn;
    togglesWrap.appendChild(btn);
  });

  ctrlRow.appendChild(radiusWrap);
  ctrlRow.appendChild(togglesWrap);
  panel.appendChild(searchRow);
  panel.appendChild(ctrlRow);

  // Status bar
  const status = document.createElement('div');
  status.style.cssText = `padding:5px 12px;font-size:12px;color:${colors.text};opacity:.7;flex-shrink:0;border-bottom:1px solid ${colors.grid};min-height:22px;`;

  // Map container
  const mapDiv = document.createElement('div');
  mapDiv.style.cssText = 'flex:1;min-height:0;';

  ctx.mount.appendChild(panel);
  ctx.mount.appendChild(status);
  ctx.mount.appendChild(mapDiv);

  // ── Leaflet ────────────────────────────────────────────────────────────────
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

  const L  = (await import('https://esm.sh/leaflet@1.9.4')).default;
  await import('https://esm.sh/leaflet.markercluster@1');

  L.Icon.Default.mergeOptions({
    iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
    iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
    shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
  });

  const map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView([48.8566, 2.3522], 14);
  L.tileLayer(ctx.map.tileUrl(), { attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom }).addTo(map);

  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(ctx.mount);
  ctx.onCleanup(() => { ro.disconnect(); map.remove(); });

  // Radius circle layer
  let circleLayer = null;

  // Per-category marker cluster groups
  const clusterGroups = {};
  CATS.forEach(cat => {
    const grp = L.markerClusterGroup({ maxClusterRadius: 40 });
    clusterGroups[cat.id] = grp;
    if (enabled[cat.id]) map.addLayer(grp);
  });

  // ── Helpers ────────────────────────────────────────────────────────────────
  function makeIcon(cat) {
    const size = 28;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
      <circle cx="${size/2}" cy="${size/2}" r="${size/2-1}" fill="${cat.color}" stroke="#fff" stroke-width="2"/>
      <text x="${size/2}" y="${size/2+5}" text-anchor="middle" font-size="14">${cat.icon}</text>
    </svg>`;
    return L.divIcon({
      html: svg, className: '', iconSize: [size, size], iconAnchor: [size/2, size/2], popupAnchor: [0, -size/2]
    });
  }

  function updateToggleButtons() {
    CATS.forEach(cat => {
      const btn = toggleBtns[cat.id];
      const on = enabled[cat.id];
      const n = (results[cat.id] || []).length;
      btn.querySelector('.cnt').textContent = n > 0 ? `(${n})` : '';
      btn.style.background = on ? cat.color : 'transparent';
      btn.style.color      = on ? '#fff'     : cat.color;
      btn.style.opacity    = center ? '1' : '0.55';
    });
  }

  function renderMarkers() {
    CATS.forEach(cat => {
      const grp = clusterGroups[cat.id];
      grp.clearLayers();
      if (enabled[cat.id] && results[cat.id]) {
        results[cat.id].forEach(el => {
          const lat = el.lat ?? el.center?.lat;
          const lng = el.lon ?? el.center?.lon;
          if (!lat || !lng) return;
          const name = el.tags?.name || cat.label.replace(/s$/,'');
          const m = L.marker([lat, lng], { icon: makeIcon(cat) });
          m.bindPopup(`<b>${cat.icon} ${name}</b><br><small style="color:#888">${cat.label.replace(/s$/,'')}</small>`);
          grp.addLayer(m);
        });
      }
      if (enabled[cat.id]) {
        if (!map.hasLayer(grp)) map.addLayer(grp);
      } else {
        if (map.hasLayer(grp)) map.removeLayer(grp);
      }
    });
    updateToggleButtons();
  }

  function setStatus(msg) { status.textContent = msg; }

  // ── Query Overpass ─────────────────────────────────────────────────────────
  async function fetchOverpass() {
    if (!center) return;
    loading = true;
    const enabledCats = CATS.filter(c => enabled[c.id]);
    if (!enabledCats.length) {
      results = {};
      renderMarkers();
      setStatus('No categories selected.');
      loading = false;
      return;
    }
    setStatus('Loading from OpenStreetMap…');
    const { lat, lng } = center;
    const r = radius;

    // Build a single union query for all enabled categories
    const unionParts = enabledCats.flatMap(cat =>
      ['node','way','relation'].map(t => `${t}["${cat.tag[0]}"="${cat.tag[1]}"](around:${r},${lat},${lng});`)
    ).join('\n');

    const ql = `[out:json][timeout:25];\n(\n${unionParts}\n);\nout center 2000;`;

    try {
      const res = await ctx.data.http({
        url: 'https://overpass-api.de/api/interpreter',
        method: 'POST',
        body: ql,
        headers: { 'content-type': 'text/plain' },
        timeoutMs: 30000,
        cacheSeconds: 900,
      });
      if (res.status !== 200 || !res.data) {
        setStatus(`Overpass error (${res.status})`);
        loading = false;
        return;
      }
      const elements = res.data.elements || [];
      // bucket by category
      results = {};
      CATS.forEach(cat => { results[cat.id] = []; });
      elements.forEach(el => {
        const cat = CATS.find(c => el.tags?.[c.tag[0]] === c.tag[1]);
        if (cat) results[cat.id].push(el);
      });
      renderMarkers();
      const total = elements.length;
      const summary = CATS.filter(c => enabled[c.id]).map(c => `${c.icon} ${(results[c.id]||[]).length}`).join('  ');
      setStatus(total ? `${total} results within ${r}m  ·  ${summary}` : `Nothing found within ${r}m.`);
    } catch (e) {
      setStatus('Error: ' + e.message);
    }
    loading = false;
  }

  // ── Geocode ────────────────────────────────────────────────────────────────
  async function geocodeAndLoad() {
    if (!place.trim()) return;
    searching = true;
    goBtn.disabled = true;
    goBtn.textContent = '…';
    setStatus('Geocoding…');
    try {
      const res = await ctx.data.http({
        url: `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(place)}&format=jsonv2&limit=1`,
        headers: { 'Accept-Language': 'en' },
        cacheSeconds: 300,
      });
      if (res.status !== 200 || !res.data?.length) {
        setStatus(`Place not found: "${place}"`);
        goBtn.disabled = false; goBtn.textContent = 'Search';
        searching = false; return;
      }
      const hit = res.data[0];
      const lat = Number(hit.lat), lng = Number(hit.lon);
      center = { lat, lng, label: hit.display_name };
      ctx.setState({ place, radius, center, enabled });
      map.setView([lat, lng], 15);
      if (circleLayer) map.removeLayer(circleLayer);
      circleLayer = L.circle([lat, lng], { radius, color: colors.accent, fillOpacity: 0.05, weight: 2 }).addTo(map);
      L.marker([lat, lng]).addTo(map).bindPopup(`<b>${hit.display_name}</b>`).openPopup();
      await fetchOverpass();
    } catch (e) {
      setStatus('Geocode error: ' + e.message);
    }
    goBtn.disabled = false; goBtn.textContent = 'Search';
    searching = false;
  }

  async function refreshWithNewRadius() {
    if (!center) return;
    if (circleLayer) map.removeLayer(circleLayer);
    circleLayer = L.circle([center.lat, center.lng], { radius, color: colors.accent, fillOpacity: 0.05, weight: 2 }).addTo(map);
    ctx.setState({ place, radius, center, enabled });
    await fetchOverpass();
  }

  // ── Event wiring ───────────────────────────────────────────────────────────
  goBtn.addEventListener('click', geocodeAndLoad);
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { place = input.value; geocodeAndLoad(); }
  });
  input.addEventListener('input', () => { place = input.value; });

  let sliderTimer = null;
  slider.addEventListener('input', () => {
    radius = Number(slider.value);
    radiusLabel.textContent = `Radius: ${radius}m`;
    clearTimeout(sliderTimer);
    sliderTimer = setTimeout(refreshWithNewRadius, 500);
  });

  CATS.forEach(cat => {
    toggleBtns[cat.id].addEventListener('click', async () => {
      enabled[cat.id] = !enabled[cat.id];
      ctx.setState({ place, radius, center, enabled });
      // If toggling ON and no results yet for this cat, re-query
      if (enabled[cat.id] && (!results[cat.id] || results[cat.id].length === 0) && center) {
        await fetchOverpass();
      } else {
        renderMarkers();
      }
    });
  });

  // ── Init ───────────────────────────────────────────────────────────────────
  updateToggleButtons();

  if (center) {
    map.setView([center.lat, center.lng], 15);
    circleLayer = L.circle([center.lat, center.lng], { radius, color: colors.accent, fillOpacity: 0.05, weight: 2 }).addTo(map);
    setStatus('Restoring last search…');
    await fetchOverpass();
  } else {
    setStatus('Type a place name and press Search.');
  }

  // Theme reactivity
  ctx.onThemeChange(theme => {
    ctx.mount.style.background = theme.colors.background;
    ctx.mount.style.color = theme.colors.text;
  });
}
