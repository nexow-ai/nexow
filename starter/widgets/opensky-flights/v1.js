export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── DOM scaffold ──────────────────────────────────────────────────────────
  ctx.mount.style.cssText = 'position:relative;width:100%;height:100%;overflow:hidden;background:' + colors.background;

  const mapDiv = document.createElement('div');
  mapDiv.style.cssText = 'width:100%;height:100%;';
  ctx.mount.appendChild(mapDiv);

  // HUD bar
  const hud = document.createElement('div');
  hud.style.cssText = `
    position:absolute;top:10px;left:50%;transform:translateX(-50%);
    background:${dark ? 'rgba(0,0,0,0.65)' : 'rgba(255,255,255,0.82)'};
    color:${colors.text};font:12px/1.5 system-ui,sans-serif;
    padding:4px 12px;border-radius:20px;pointer-events:none;
    backdrop-filter:blur(4px);white-space:nowrap;z-index:1000;
  `;
  ctx.mount.appendChild(hud);
  hud.textContent = 'Loading…';

  // ── Leaflet ───────────────────────────────────────────────────────────────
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

  const map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom, zoomControl: true })
    .setView([48.8, 2.35], 6); // default: Europe centred on Paris

  const tiles = L.tileLayer(ctx.map.tileUrl('dataviz'), {
    attribution: ctx.map.attribution,
    maxZoom: ctx.map.maxZoom,
  }).addTo(map);

  ctx.onThemeChange(() => tiles.setUrl(ctx.map.tileUrl('dataviz')));

  // resize
  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(ctx.mount);
  ctx.onCleanup(() => ro.disconnect());

  // ── Arrow SVG icon factory ────────────────────────────────────────────────
  // accent colour for planes
  const planeColor = colors.accent || '#38bdf8';
  const groundColor = '#888';

  function arrowSvg(heading, onGround, velocity) {
    const col = onGround ? groundColor : planeColor;
    // little plane shape: fuselage + wings + tail
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="-14 -14 28 28">
      <g transform="rotate(${heading || 0})">
        <!-- fuselage -->
        <ellipse cx="0" cy="0" rx="3" ry="9" fill="${col}" opacity="0.95"/>
        <!-- wings -->
        <polygon points="0,-2 -11,5 11,5" fill="${col}" opacity="0.85"/>
        <!-- tail -->
        <polygon points="0,7 -5,12 5,12" fill="${col}" opacity="0.85"/>
        <!-- nose dot -->
        <circle cx="0" cy="-9" r="2" fill="${col}"/>
      </g>
    </svg>`;
    return svg;
  }

  function makeIcon(heading, onGround, velocity) {
    const svgStr = arrowSvg(heading, onGround, velocity);
    const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgStr);
    return L.icon({ iconUrl: url, iconSize: [28, 28], iconAnchor: [14, 14], popupAnchor: [0, -14] });
  }

  // ── Marker layer ──────────────────────────────────────────────────────────
  const markers = {}; // icao24 -> L.marker
  let lastFetchTime = 0;

  function formatAlt(m) {
    if (m == null) return '—';
    return Math.round(m) + ' m  (' + Math.round(m * 3.281) + ' ft)';
  }
  function formatSpd(ms) {
    if (ms == null) return '—';
    return Math.round(ms * 1.944) + ' kt  (' + Math.round(ms * 3.6) + ' km/h)';
  }

  function popupHtml(s) {
    const cs = s[1] ? s[1].trim() : '—';
    return `<div style="font:13px/1.6 system-ui,sans-serif;min-width:170px">
      <b style="font-size:15px">${cs || s[0]}</b><br>
      <span style="color:#888">${s[0]}</span><br>
      <hr style="margin:4px 0;border-color:#ccc">
      🌍 ${s[2] || '—'}<br>
      🧭 ${s[10] != null ? Math.round(s[10]) + '°' : '—'}<br>
      ✈️ ${formatSpd(s[9])}<br>
      ⬆️ ${formatAlt(s[7])}<br>
      ${s[8] ? '<b>On ground</b>' : (s[11] != null ? (s[11] >= 0 ? '▲ Climbing' : '▼ Descending') + ' ' + Math.round(Math.abs(s[11])) + ' m/s' : '')}
    </div>`;
  }

  function updateMarkers(states) {
    const seen = new Set();
    for (const s of states) {
      const icao = s[0];
      const lat = s[6], lon = s[5];
      if (lat == null || lon == null) continue;
      seen.add(icao);

      const heading = s[10] || 0;
      const onGround = !!s[8];
      const icon = makeIcon(heading, onGround, s[9]);

      if (markers[icao]) {
        markers[icao].setLatLng([lat, lon]);
        markers[icao].setIcon(icon);
        markers[icao].getPopup()?.setContent(popupHtml(s));
      } else {
        markers[icao] = L.marker([lat, lon], { icon })
          .addTo(map)
          .bindPopup(popupHtml(s), { maxWidth: 220 });
      }
    }
    // remove gone planes
    for (const icao of Object.keys(markers)) {
      if (!seen.has(icao)) {
        markers[icao].remove();
        delete markers[icao];
      }
    }
  }

  // ── Fetch logic ───────────────────────────────────────────────────────────
  let timer = null;
  let isFetching = false;
  let lastStatus = null;

  async function fetchPlanes() {
    if (isFetching) return;
    isFetching = true;
    const b = map.getBounds();
    const lamin = b.getSouth().toFixed(4);
    const lamax = b.getNorth().toFixed(4);
    const lomin = b.getWest().toFixed(4);
    const lomax = b.getEast().toFixed(4);

    const url =
      `https://opensky-network.org/api/states/all` +
      `?lamin=${lamin}&lomin=${lomin}&lamax=${lamax}&lomax=${lomax}`;

    const res = await ctx.data.http({ url, cacheSeconds: 30 });

    isFetching = false;
    lastFetchTime = Date.now();

    if (res.status === 429) {
      hud.textContent = '⚠️ Rate-limited by OpenSky — retrying in 60 s';
      return;
    }
    if (res.status !== 200 || !res.data) {
      hud.textContent = `⚠️ OpenSky error ${res.status}: ${res.text?.slice(0, 80)}`;
      return;
    }

    const states = res.data.states ?? [];
    updateMarkers(states);

    const now = new Date();
    const ts = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    hud.textContent = `✈️ ${states.length} aircraft  ·  ${ts}`;
    lastStatus = 'ok';
  }

  // ── Poll every 30 s; also refetch on map move/zoom ────────────────────────
  await fetchPlanes();

  timer = setInterval(fetchPlanes, 30_000);
  ctx.onCleanup(() => clearInterval(timer));

  // refetch when the user pans/zooms (debounced 500 ms)
  let moveTimer = null;
  map.on('moveend zoomend', () => {
    clearTimeout(moveTimer);
    moveTimer = setTimeout(fetchPlanes, 500);
  });
  ctx.onCleanup(() => clearTimeout(moveTimer));

  // resume after screen goes off
  ctx.onResume(() => fetchPlanes());
}
