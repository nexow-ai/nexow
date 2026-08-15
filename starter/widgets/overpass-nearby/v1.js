export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── DOM scaffold ──────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `display:flex;flex-direction:column;height:100%;font-family:sans-serif;background:${colors.background};color:${colors.text};overflow:hidden;`;

  // Search bar
  const bar = document.createElement('div');
  bar.style.cssText = `display:flex;gap:8px;padding:10px 12px;background:${colors.background};border-bottom:1px solid ${colors.grid};flex-shrink:0;`;

  const input = document.createElement('input');
  input.type = 'text';
  input.placeholder = 'Type a place name…';
  input.value = ctx.state.place || '';
  input.style.cssText = `flex:1;padding:7px 11px;border-radius:7px;border:1px solid ${colors.grid};background:${dark ? '#1e2230' : '#f5f5f5'};color:${colors.text};font-size:14px;outline:none;`;

  const radLabel = document.createElement('label');
  radLabel.textContent = 'Radius:';
  radLabel.style.cssText = `font-size:12px;align-self:center;white-space:nowrap;opacity:.7;`;

  const radSel = document.createElement('select');
  radSel.style.cssText = `padding:6px 8px;border-radius:7px;border:1px solid ${colors.grid};background:${dark ? '#1e2230' : '#f5f5f5'};color:${colors.text};font-size:13px;`;
  [250, 500, 1000, 2000, 5000].forEach(v => {
    const o = document.createElement('option');
    o.value = v; o.textContent = v >= 1000 ? `${v/1000} km` : `${v} m`;
    if (v === (ctx.state.radius || 1000)) o.selected = true;
    radSel.appendChild(o);
  });

  const btn = document.createElement('button');
  btn.textContent = 'Search';
  btn.style.cssText = `padding:7px 14px;border-radius:7px;border:none;background:${colors.accent};color:#fff;font-size:14px;cursor:pointer;white-space:nowrap;`;

  bar.append(input, radLabel, radSel, btn);

  // Legend / counts bar
  const legend = document.createElement('div');
  legend.style.cssText = `display:flex;gap:12px;padding:5px 14px;flex-shrink:0;font-size:12px;flex-wrap:wrap;min-height:22px;`;

  // Map container
  const mapDiv = document.createElement('div');
  mapDiv.style.cssText = `flex:1;min-height:0;`;

  // Status overlay
  const status = document.createElement('div');
  status.style.cssText = `position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:15px;pointer-events:none;color:${colors.text};opacity:.7;z-index:9999;`;
  status.textContent = 'Enter a place name and press Search';
  mapDiv.style.position = 'relative';
  mapDiv.appendChild(status);

  ctx.mount.append(bar, legend, mapDiv);

  // ── Leaflet ───────────────────────────────────────────────────────────────
  const L = (await import('https://esm.sh/leaflet@1.9.4')).default;
  const link = document.createElement('link');
  link.rel = 'stylesheet'; link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css';
  document.head.appendChild(link);

  L.Icon.Default.mergeOptions({
    iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
    iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
    shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
  });

  const map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView([48.85, 2.35], 14);
  L.tileLayer(ctx.map.tileUrl('streets-v2'), {
    attribution: ctx.map.attribution,
    maxZoom: ctx.map.maxZoom,
  }).addTo(map);

  // Resize observer
  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(ctx.mount);
  ctx.onCleanup(() => { ro.disconnect(); map.remove(); });

  // Theme reactivity for tiles
  ctx.onThemeChange(() => {
    // re-add tile layer on theme change
  });

  // ── POI config ────────────────────────────────────────────────────────────
  const CATEGORIES = [
    { key: 'cafe',      tag: '"amenity"="cafe"',       label: 'Café',      color: '#e67e22', icon: '☕' },
    { key: 'pharmacy',  tag: '"amenity"="pharmacy"',   label: 'Pharmacy',  color: '#27ae60', icon: '💊' },
    { key: 'atm',       tag: '"amenity"="atm"',        label: 'ATM',       color: '#2980b9', icon: '💳' },
    { key: 'hospital',  tag: '"amenity"="hospital"',   label: 'Hospital',  color: '#c0392b', icon: '🏥' },
  ];

  function makeIcon(cat) {
    return L.divIcon({
      className: '',
      html: `<div style="
        width:30px;height:30px;border-radius:50%;
        background:${cat.color};
        border:2px solid rgba(255,255,255,.85);
        display:flex;align-items:center;justify-content:center;
        font-size:15px;box-shadow:0 2px 6px rgba(0,0,0,.4);
        cursor:pointer;">${cat.icon}</div>`,
      iconSize: [30, 30],
      iconAnchor: [15, 15],
    });
  }

  // ── Layer group ───────────────────────────────────────────────────────────
  let poiLayer = L.layerGroup().addTo(map);
  let radiusCircle = null;

  // ── Legend renderer ───────────────────────────────────────────────────────
  function renderLegend(counts) {
    legend.innerHTML = '';
    CATEGORIES.forEach(cat => {
      const c = counts[cat.key] || 0;
      const chip = document.createElement('span');
      chip.style.cssText = `display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:12px;background:${cat.color}22;border:1px solid ${cat.color}66;`;
      chip.innerHTML = `<span>${cat.icon}</span><span style="font-weight:600;color:${cat.color}">${c}</span><span style="opacity:.75">${cat.label}</span>`;
      legend.appendChild(chip);
    });
  }

  // ── Main search function ──────────────────────────────────────────────────
  async function search() {
    const place = input.value.trim();
    const radius = Number(radSel.value);
    if (!place) return;

    ctx.setState({ place, radius });
    btn.disabled = true;
    btn.textContent = 'Searching…';
    status.textContent = 'Geocoding…';
    status.style.display = 'flex';
    legend.innerHTML = '';
    poiLayer.clearLayers();
    if (radiusCircle) { map.removeLayer(radiusCircle); radiusCircle = null; }

    // 1. Geocode with Nominatim
    let lat, lon;
    try {
      const geo = await ctx.data.http({
        url: `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(place)}&format=jsonv2&limit=1`,
        headers: { 'Accept-Language': 'en' },
        cacheSeconds: 300,
      });
      if (geo.status !== 200 || !geo.data?.length) {
        status.textContent = `Place not found: "${place}"`;
        btn.disabled = false; btn.textContent = 'Search';
        return;
      }
      lat = Number(geo.data[0].lat);
      lon = Number(geo.data[0].lon);
    } catch (e) {
      status.textContent = `Geocoding error: ${e.message}`;
      btn.disabled = false; btn.textContent = 'Search';
      return;
    }

    // Pan map
    map.setView([lat, lon], radius <= 500 ? 16 : radius <= 1000 ? 15 : radius <= 2000 ? 14 : 13);

    // Draw radius circle
    radiusCircle = L.circle([lat, lon], {
      radius,
      color: colors.accent,
      weight: 2,
      fillColor: colors.accent,
      fillOpacity: 0.07,
    }).addTo(map);

    // Centre pin
    L.circleMarker([lat, lon], {
      radius: 6, color: '#fff', weight: 2,
      fillColor: colors.accent, fillOpacity: 1,
    }).addTo(poiLayer).bindPopup(`<b>${place}</b><br><small>Search centre</small>`);

    // 2. Overpass query for all 4 categories at once
    status.textContent = 'Querying OpenStreetMap…';

    const tagFilters = CATEGORIES.map(cat =>
      `  node[${cat.tag}](around:${radius},${lat},${lon});\n  way[${cat.tag}](around:${radius},${lat},${lon});\n  relation[${cat.tag}](around:${radius},${lat},${lon});`
    ).join('\n');

    const ql = `[out:json][timeout:25];\n(\n${tagFilters}\n);\nout center 500;`;

    let elements = [];
    try {
      const res = await ctx.data.http({
        url: 'https://overpass-api.de/api/interpreter',
        method: 'POST',
        body: ql,
        headers: { 'content-type': 'text/plain' },
        timeoutMs: 30000,
        cacheSeconds: 3600,
      });
      if (res.status !== 200) {
        status.textContent = `Overpass error: HTTP ${res.status}`;
        btn.disabled = false; btn.textContent = 'Search';
        return;
      }
      elements = res.data?.elements || [];
    } catch (e) {
      status.textContent = `Overpass error: ${e.message}`;
      btn.disabled = false; btn.textContent = 'Search';
      return;
    }

    // 3. Plot markers
    const counts = {};
    CATEGORIES.forEach(c => counts[c.key] = 0);

    elements.forEach(el => {
      const elLat = el.lat ?? el.center?.lat;
      const elLon = el.lon ?? el.center?.lon;
      if (!elLat || !elLon) return;

      const amenity = el.tags?.amenity;
      const cat = CATEGORIES.find(c => c.key === amenity);
      if (!cat) return;

      counts[cat.key]++;

      const name = el.tags?.name || cat.label;
      const addr = [el.tags?.['addr:street'], el.tags?.['addr:housenumber']].filter(Boolean).join(' ');
      const popupHtml = `
        <div style="min-width:160px">
          <div style="font-size:18px;margin-bottom:4px">${cat.icon} <b>${name}</b></div>
          ${addr ? `<div style="font-size:12px;opacity:.75">📍 ${addr}</div>` : ''}
          ${el.tags?.phone ? `<div style="font-size:12px">📞 ${el.tags.phone}</div>` : ''}
          ${el.tags?.opening_hours ? `<div style="font-size:12px">🕐 ${el.tags.opening_hours}</div>` : ''}
          <div style="font-size:11px;opacity:.5;margin-top:4px">${cat.label}</div>
        </div>`;

      L.marker([elLat, elLon], { icon: makeIcon(cat) })
        .bindPopup(popupHtml)
        .addTo(poiLayer);
    });

    // 4. Update legend
    renderLegend(counts);
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    status.style.display = total > 0 ? 'none' : 'flex';
    if (total === 0) status.textContent = 'No POIs found in this area.';

    btn.disabled = false;
    btn.textContent = 'Search';
  }

  // ── Event wiring ──────────────────────────────────────────────────────────
  btn.addEventListener('click', search);
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); search(); } });

  // Auto-search if state was saved
  if (ctx.state.place) search();
}
