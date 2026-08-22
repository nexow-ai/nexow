export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── DOM ──────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = 'position:relative;width:100%;height:100%;overflow:hidden;background:' + colors.background;

  // Search bar
  const searchBar = document.createElement('div');
  searchBar.style.cssText = `
    position:absolute;top:12px;left:50%;transform:translateX(-50%);
    z-index:1000;display:flex;gap:8px;align-items:center;
    background:${colors.background};border:1px solid ${colors.grid};
    border-radius:10px;padding:6px 10px;box-shadow:0 2px 12px rgba(0,0,0,.25);
    min-width:280px;max-width:420px;width:55%;
  `;

  const searchInput = document.createElement('input');
  searchInput.placeholder = 'Search a place…';
  searchInput.style.cssText = `
    flex:1;border:none;outline:none;background:transparent;
    color:${colors.text};font-size:14px;min-width:0;
  `;

  const searchBtn = document.createElement('button');
  searchBtn.textContent = '🔍';
  searchBtn.style.cssText = 'border:none;background:transparent;cursor:pointer;font-size:16px;padding:0 2px;';

  const searchStatus = document.createElement('span');
  searchStatus.style.cssText = `font-size:12px;color:${colors.text};opacity:.6;white-space:nowrap;`;

  searchBar.appendChild(searchInput);
  searchBar.appendChild(searchBtn);
  searchBar.appendChild(searchStatus);
  ctx.mount.appendChild(searchBar);

  // HUD
  const hud = document.createElement('div');
  hud.style.cssText = `
    position:absolute;bottom:12px;left:12px;z-index:1000;
    background:${colors.background}cc;border:1px solid ${colors.grid};
    border-radius:8px;padding:6px 12px;font-size:12px;color:${colors.text};
    pointer-events:none;line-height:1.6;
  `;
  ctx.mount.appendChild(hud);

  // Map container
  const mapDiv = document.createElement('div');
  mapDiv.style.cssText = 'width:100%;height:100%;';
  ctx.mount.appendChild(mapDiv);

  // ── Leaflet ──────────────────────────────────────────────────────────
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css';
  document.head.appendChild(link);

  const L = (await import('https://esm.sh/leaflet@1.9.4')).default;

  // Restore last view from state
  const savedCenter = ctx.state.center || [48.85, 2.35]; // Paris default
  const savedZoom   = ctx.state.zoom   || 8;

  const map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom, zoomControl: true })
               .setView(savedCenter, savedZoom);

  const baseTiles = L.tileLayer(ctx.map.tileUrl('streets-v2'), {
    attribution: ctx.map.attribution,
    maxZoom: ctx.map.maxZoom,
  }).addTo(map);

  ctx.onThemeChange(() => baseTiles.setUrl(ctx.map.tileUrl('streets-v2')));

  // Resize observer
  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(ctx.mount);
  ctx.onCleanup(() => ro.disconnect());

  // ── Aircraft layer ───────────────────────────────────────────────────
  const planeLayer = L.layerGroup().addTo(map);
  let markers = [];

  function accentHex() { return colors.accent; }

  function makeSvgArrow(heading, onGround, speed) {
    const col = onGround ? '#888' : accentHex();
    const rot = heading ?? 0;
    // A small plane silhouette SVG, rotated to heading (0 = north = up in icon space)
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="-14 -14 28 28">
        <g transform="rotate(${rot})">
          <!-- fuselage -->
          <rect x="-2" y="-11" width="4" height="22" rx="2" fill="${col}" opacity=".95"/>
          <!-- wings -->
          <polygon points="0,-2 -11,4 -11,7 0,2 11,7 11,4" fill="${col}" opacity=".9"/>
          <!-- tail -->
          <polygon points="0,8 -5,12 -5,14 0,11 5,14 5,12" fill="${col}" opacity=".9"/>
        </g>
      </svg>`;
    return L.divIcon({
      html: svg,
      className: '',
      iconSize: [28, 28],
      iconAnchor: [14, 14],
      popupAnchor: [0, -14],
    });
  }

  function formatAlt(m) {
    if (m == null) return '—';
    return `${Math.round(m)} m / ${Math.round(m * 3.281)} ft`;
  }
  function formatSpeed(ms) {
    if (ms == null) return '—';
    return `${Math.round(ms * 1.944)} kn / ${Math.round(ms * 3.6)} km/h`;
  }
  function formatVr(ms) {
    if (ms == null) return '—';
    const sign = ms >= 0 ? '↑' : '↓';
    return `${sign} ${Math.abs(ms).toFixed(1)} m/s`;
  }

  function renderPlanes(states) {
    planeLayer.clearLayers();
    markers = [];

    (states ?? []).forEach(s => {
      const lat = s[6], lon = s[5];
      if (lat == null || lon == null) return;

      const callsign    = s[1]?.trim() || s[0];
      const country     = s[2] || '—';
      const onGround    = s[8];
      const velocity    = s[9];
      const heading     = s[10];
      const vertRate    = s[11];
      const baroAlt     = s[7];
      const geoAlt      = s[13];
      const alt         = baroAlt ?? geoAlt;

      const icon = makeSvgArrow(heading, onGround, velocity);
      const m = L.marker([lat, lon], { icon });

      const popup = `
        <div style="font-family:sans-serif;font-size:13px;min-width:180px;color:#111">
          <b style="font-size:15px">${callsign}</b>
          <div style="color:#555;font-size:11px;margin-bottom:6px">${country} · ${s[0]}</div>
          <table style="width:100%;border-collapse:collapse">
            <tr><td style="color:#888;padding:2px 4px 2px 0">Altitude</td><td>${formatAlt(alt)}</td></tr>
            <tr><td style="color:#888;padding:2px 4px 2px 0">Speed</td><td>${formatSpeed(velocity)}</td></tr>
            <tr><td style="color:#888;padding:2px 4px 2px 0">Heading</td><td>${heading != null ? heading.toFixed(1) + '°' : '—'}</td></tr>
            <tr><td style="color:#888;padding:2px 4px 2px 0">Climb</td><td>${formatVr(vertRate)}</td></tr>
            <tr><td style="color:#888;padding:2px 4px 2px 0">On ground</td><td>${onGround ? 'Yes' : 'No'}</td></tr>
          </table>
        </div>`;
      m.bindPopup(popup);
      planeLayer.addLayer(m);
      markers.push(m);
    });
  }

  // ── Fetch OpenSky ────────────────────────────────────────────────────
  let lastFetch = 0;
  let fetchTimer = null;
  let fetchAbort = false;

  async function fetchPlanes() {
    const bounds = map.getBounds();
    const lamin  = bounds.getSouth().toFixed(4);
    const lamax  = bounds.getNorth().toFixed(4);
    const lomin  = bounds.getWest().toFixed(4);
    const lomax  = bounds.getEast().toFixed(4);

    // Clamp box to reasonable size (max ~20° per side to keep response sane)
    const latSpan = bounds.getNorth() - bounds.getSouth();
    const lonSpan = bounds.getEast()  - bounds.getWest();
    if (latSpan > 30 || lonSpan > 40) {
      hud.innerHTML = '⚠️ Zoom in a bit for aircraft data';
      return;
    }

    const url = `https://opensky-network.org/api/states/all?lamin=${lamin}&lomin=${lomin}&lamax=${lamax}&lomax=${lomax}`;
    hud.innerHTML = '✈ Fetching…';

    const resp = await ctx.data.http({ url, cacheSeconds: 30, timeoutMs: 15000 });

    if (resp.status === 429) {
      hud.innerHTML = '⚠️ Rate-limited — slowing down';
      return;
    }
    if (resp.status !== 200 || !resp.data) {
      hud.innerHTML = `⚠️ Error ${resp.status}`;
      return;
    }

    const states = resp.data.states ?? [];
    renderPlanes(states);
    lastFetch = Date.now();

    const ts = new Date(resp.data.time * 1000).toLocaleTimeString();
    hud.innerHTML = `✈ <b>${states.length}</b> aircraft · updated ${ts}`;
  }

  // Debounced trigger (500 ms) with a 30 s minimum between real requests
  function scheduleFetch() {
    clearTimeout(fetchTimer);
    fetchTimer = setTimeout(async () => {
      const elapsed = (Date.now() - lastFetch) / 1000;
      if (elapsed < 30) {
        // Wait out the remainder then fetch
        const wait = Math.ceil(30 - elapsed) * 1000;
        hud.innerHTML = `⏳ Next update in ~${Math.ceil(30 - elapsed)}s`;
        fetchTimer = setTimeout(fetchPlanes, wait);
      } else {
        await fetchPlanes();
      }
    }, 500);
  }

  // Save map position to state
  map.on('moveend zoomend', () => {
    const c = map.getCenter();
    ctx.setState({ center: [c.lat, c.lng], zoom: map.getZoom() });
    scheduleFetch();
  });

  // ── Auto-refresh every 45 s ──────────────────────────────────────────
  const autoRefresh = setInterval(fetchPlanes, 45000);
  ctx.onCleanup(() => { clearInterval(autoRefresh); clearTimeout(fetchTimer); });

  // ── Geocoding search ─────────────────────────────────────────────────
  async function geocodeAndFly(query) {
    if (!query.trim()) return;
    searchStatus.textContent = '…';
    searchBtn.disabled = true;

    const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query)}&format=jsonv2&limit=1&addressdetails=0`;
    const resp = await ctx.data.http({ url, headers: { 'Accept-Language': 'en' }, cacheSeconds: 300 });

    searchBtn.disabled = false;

    if (resp.status !== 200 || !resp.data) {
      searchStatus.textContent = '✗ error';
      return;
    }

    const hits = resp.data;
    if (!hits.length) {
      searchStatus.textContent = '✗ not found';
      return;
    }

    const hit = hits[0];
    const lat = Number(hit.lat);
    const lon = Number(hit.lon);
    searchStatus.textContent = '';

    // If the result has a bounding box, fit to it; otherwise fly to point
    if (hit.boundingbox) {
      const bb = hit.boundingbox; // [minLat, maxLat, minLon, maxLon]
      map.fitBounds([[Number(bb[0]), Number(bb[2])], [Number(bb[1]), Number(bb[3])]], { maxZoom: 10 });
    } else {
      map.setView([lat, lon], 9);
    }
    // fetchPlanes will be triggered by moveend/zoomend
  }

  searchBtn.addEventListener('click', () => geocodeAndFly(searchInput.value));
  searchInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); geocodeAndFly(searchInput.value); }
  });

  // ── Initial fetch ────────────────────────────────────────────────────
  await fetchPlanes();
}
