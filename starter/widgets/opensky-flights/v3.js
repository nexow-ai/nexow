export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  /* ── Styles ── */
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { overflow: hidden; }
    #root {
      width: 100%; height: 100%;
      display: flex; flex-direction: column;
      background: ${colors.background}; color: ${colors.text};
      font-family: system-ui, sans-serif; font-size: 13px;
    }
    #toolbar {
      display: flex; gap: 6px; padding: 6px 8px;
      background: ${colors.background};
      border-bottom: 1px solid ${colors.grid};
      z-index: 1000; flex-shrink: 0;
    }
    #search-input {
      flex: 1; padding: 5px 9px; border-radius: 6px;
      border: 1px solid ${colors.grid};
      background: ${dark ? '#1e1e2e' : '#fff'};
      color: ${colors.text}; font-size: 13px; outline: none;
    }
    #search-input:focus { border-color: ${colors.accent}; }
    #search-btn {
      padding: 5px 11px; border-radius: 6px; border: none; cursor: pointer;
      background: ${colors.accent}; color: #fff; font-size: 13px;
    }
    #search-btn:hover { opacity: .85; }
    #map { flex: 1; }
    #hud {
      position: absolute; bottom: 26px; left: 8px;
      background: ${dark ? 'rgba(0,0,0,.72)' : 'rgba(255,255,255,.88)'};
      color: ${colors.text}; padding: 5px 10px; border-radius: 8px;
      font-size: 12px; z-index: 900; pointer-events: none;
      border: 1px solid ${colors.grid};
    }
    #follow-bar {
      position: absolute; top: 56px; left: 50%; transform: translateX(-50%);
      background: ${colors.accent}; color: #fff;
      padding: 5px 14px; border-radius: 20px; font-size: 12px; font-weight: 600;
      z-index: 950; display: none; align-items: center; gap: 8px;
      box-shadow: 0 2px 8px rgba(0,0,0,.3);
    }
    #follow-bar.visible { display: flex; }
    #follow-stop {
      background: rgba(255,255,255,.25); border: none; color: #fff;
      border-radius: 10px; padding: 2px 8px; cursor: pointer; font-size: 11px;
    }
    #follow-stop:hover { background: rgba(255,255,255,.4); }
  `;
  document.head.appendChild(style);

  /* ── DOM ── */
  ctx.mount.innerHTML = '';
  const root = document.createElement('div'); root.id = 'root';
  ctx.mount.appendChild(root);

  const toolbar = document.createElement('div'); toolbar.id = 'toolbar';
  const searchInput = document.createElement('input');
  searchInput.id = 'search-input'; searchInput.placeholder = 'Search a place…';
  const searchBtn = document.createElement('button');
  searchBtn.id = 'search-btn'; searchBtn.textContent = '🔍';
  toolbar.appendChild(searchInput); toolbar.appendChild(searchBtn);
  root.appendChild(toolbar);

  const mapWrap = document.createElement('div');
  mapWrap.style.cssText = 'position:relative;flex:1;';
  root.appendChild(mapWrap);

  const mapDiv = document.createElement('div'); mapDiv.id = 'map';
  mapDiv.style.cssText = 'width:100%;height:100%;';
  mapWrap.appendChild(mapDiv);

  const hud = document.createElement('div'); hud.id = 'hud';
  hud.textContent = 'Loading…';
  mapWrap.appendChild(hud);

  const followBar = document.createElement('div'); followBar.id = 'follow-bar';
  followBar.innerHTML = '<span id="follow-label">Following —</span><button id="follow-stop">✕ Stop</button>';
  mapWrap.appendChild(followBar);

  /* ── Leaflet ── */
  const link = document.createElement('link');
  link.rel = 'stylesheet'; link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css';
  document.head.appendChild(link);
  const L = (await import('https://esm.sh/leaflet@1.9.4')).default;

  const saved = ctx.state;
  const initLat = saved.lat ?? 51.505, initLng = saved.lng ?? -0.09, initZ = saved.zoom ?? 7;

  const map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom, zoomControl: true })
    .setView([initLat, initLng], initZ);

  const tiles = L.tileLayer(ctx.map.tileUrl(), {
    attribution: ctx.map.attribution,
    maxZoom: ctx.map.maxZoom
  }).addTo(map);

  ctx.onThemeChange(() => tiles.setUrl(ctx.map.tileUrl()));

  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(ctx.mount);

  /* ── State ── */
  let markers = {};         // icao24 -> { marker, svgEl, s }
  let followIcao = null;
  let lastFetch = 0;
  let fetchTimer = null;
  let countdownTimer = null;
  let lastStates = {};      // icao24 -> state array (for follow)

  /* ── SVG plane icon ── */
  function planeIcon(heading, onGround, isFollowed) {
    const color = isFollowed ? '#f59e0b' : onGround ? '#6b7280' : colors.accent;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="-14 -14 28 28">
      <g transform="rotate(${heading ?? 0})">
        <polygon points="0,-11 4,-2 0,0 -4,-2" fill="${color}" stroke="#000" stroke-width="0.8" opacity="0.95"/>
        <polygon points="-9,2 9,2 6,5 -6,5" fill="${color}" stroke="#000" stroke-width="0.8" opacity="0.85"/>
        <polygon points="-4,7 4,7 3,10 -3,10" fill="${color}" stroke="#000" stroke-width="0.8" opacity="0.85"/>
      </g>
    </svg>`;
    return L.divIcon({
      html: svg, className: '',
      iconSize: [28, 28], iconAnchor: [14, 14]
    });
  }

  /* ── Popup content ── */
  function popupHtml(s, now) {
    const callsign = s[1]?.trim() || '—';
    const country  = s[2] || '—';
    const altM     = s[7] ?? s[13];
    const altFt    = altM != null ? Math.round(altM * 3.281) : null;
    const speedMs  = s[9];
    const speedKt  = speedMs != null ? Math.round(speedMs * 1.944) : null;
    const speedKmh = speedMs != null ? Math.round(speedMs * 3.6) : null;
    const vrate    = s[11];
    const lastPos  = s[4] ?? s[3];
    const stale    = lastPos ? Math.round((now - lastPos)) : null;
    const track    = s[10] != null ? `${Math.round(s[10])}°` : '—';
    const icao     = s[0];
    const onGround = s[8];

    const vrateStr = vrate != null
      ? `${vrate > 0.2 ? '▲' : vrate < -0.2 ? '▼' : '●'} ${(vrate * 196.85).toFixed(0)} ft/min`
      : '—';
    const staleStr = stale != null
      ? stale < 60 ? `${stale}s ago` : `${Math.round(stale/60)}m ago`
      : '—';
    const isFollowed = followIcao === icao;

    return `
      <div style="min-width:200px;font-family:system-ui,sans-serif;font-size:13px;color:${colors.text}">
        <div style="font-size:16px;font-weight:700;margin-bottom:6px;display:flex;align-items:center;gap:6px">
          ✈ ${callsign}
          <span style="font-size:11px;font-weight:400;opacity:.6">${icao}</span>
        </div>
        <table style="border-collapse:collapse;width:100%">
          <tr><td style="opacity:.6;padding:2px 6px 2px 0">Country</td><td><b>${country}</b></td></tr>
          <tr><td style="opacity:.6;padding:2px 6px 2px 0">Altitude</td><td><b>${altM != null ? `${Math.round(altM).toLocaleString()} m / ${altFt?.toLocaleString()} ft` : '—'}</b></td></tr>
          <tr><td style="opacity:.6;padding:2px 6px 2px 0">Speed</td><td><b>${speedKt != null ? `${speedKt} kt · ${speedKmh} km/h` : '—'}</b></td></tr>
          <tr><td style="opacity:.6;padding:2px 6px 2px 0">Heading</td><td><b>${track}</b></td></tr>
          <tr><td style="opacity:.6;padding:2px 6px 2px 0">Vert. rate</td><td><b>${vrateStr}</b></td></tr>
          <tr><td style="opacity:.6;padding:2px 6px 2px 0">Status</td><td><b>${onGround ? '🛬 On ground' : '✈ Airborne'}</b></td></tr>
          <tr><td style="opacity:.6;padding:2px 6px 2px 0">Last seen</td><td><b>${staleStr}</b></td></tr>
        </table>
        <div style="margin-top:8px;text-align:center">
          ${isFollowed
            ? `<button onclick="window.__stopFollow()" style="padding:4px 12px;border-radius:6px;border:1px solid #6b7280;background:transparent;color:${colors.text};cursor:pointer;font-size:12px">✕ Unfollow</button>`
            : `<button onclick="window.__followIcao('${icao}')" style="padding:4px 12px;border-radius:6px;border:none;background:${colors.accent};color:#fff;cursor:pointer;font-size:12px">📍 Follow</button>`
          }
        </div>
      </div>`;
  }

  /* ── Follow helpers exposed to popup HTML ── */
  window.__followIcao = (icao) => {
    followIcao = icao;
    updateFollowBar();
    refreshAllIcons();
    map.closePopup();
    // immediately centre if we have a position
    const s = lastStates[icao];
    if (s && s[6] != null && s[5] != null) map.panTo([s[6], s[5]], { animate: true });
  };
  window.__stopFollow = () => {
    followIcao = null;
    updateFollowBar();
    refreshAllIcons();
    map.closePopup();
  };

  function updateFollowBar() {
    const s = followIcao ? lastStates[followIcao] : null;
    const label = document.getElementById('follow-label');
    if (followIcao && label) {
      const cs = s?.[1]?.trim() || followIcao;
      label.textContent = `Following ${cs}`;
      followBar.classList.add('visible');
    } else {
      followBar.classList.remove('visible');
    }
  }

  document.getElementById('follow-stop')?.addEventListener('click', () => {
    followIcao = null; updateFollowBar(); refreshAllIcons();
  });

  function refreshAllIcons() {
    for (const [icao, { marker, s }] of Object.entries(markers)) {
      marker.setIcon(planeIcon(s[10], s[8], icao === followIcao));
    }
  }

  /* ── Fetch aircraft ── */
  async function fetchAircraft() {
    const b = map.getBounds();
    const lamin = b.getSouth().toFixed(4), lomin = b.getWest().toFixed(4);
    const lamax = b.getNorth().toFixed(4), lomax = b.getEast().toFixed(4);

    // Bounding box sanity check
    const latSpan = b.getNorth() - b.getSouth();
    const lngSpan = b.getEast() - b.getWest();
    if (latSpan > 30 || lngSpan > 40) {
      hud.textContent = '⚠ Zoom in to load aircraft';
      return;
    }

    hud.textContent = '⟳ Fetching…';
    const now = Date.now() / 1000;
    lastFetch = Date.now();

    const url = `https://opensky-network.org/api/states/all?lamin=${lamin}&lomin=${lomin}&lamax=${lamax}&lomax=${lomax}`;
    const res = await ctx.data.http({ url, cacheSeconds: 30 });

    if (res.status === 429) { hud.textContent = '⚠ Rate limited — retrying in 60s'; return; }
    if (res.status !== 200 || !res.data) { hud.textContent = `⚠ Error ${res.status}`; return; }

    const states = res.data.states ?? [];
    const serverTime = res.data.time ?? now;

    // Remove markers not in new response
    const freshIcaos = new Set(states.map(s => s[0]));
    for (const [icao, { marker }] of Object.entries(markers)) {
      if (!freshIcaos.has(icao)) { map.removeLayer(marker); delete markers[icao]; delete lastStates[icao]; }
    }

    for (const s of states) {
      if (s[6] == null || s[5] == null) continue; // no position
      const icao = s[0];
      lastStates[icao] = s;
      const latlng = [s[6], s[5]];
      const isFollowed = icao === followIcao;
      const icon = planeIcon(s[10], s[8], isFollowed);

      if (markers[icao]) {
        markers[icao].marker.setLatLng(latlng).setIcon(icon);
        markers[icao].s = s;
        // Refresh open popup
        const m = markers[icao].marker;
        if (m.isPopupOpen()) m.setPopupContent(popupHtml(s, serverTime));
      } else {
        const marker = L.marker(latlng, { icon })
          .addTo(map)
          .bindPopup(() => popupHtml(s, serverTime), { maxWidth: 280, minWidth: 220 });
        markers[icao] = { marker, s };
      }
    }

    // Centre on followed plane
    if (followIcao && lastStates[followIcao]) {
      const fs = lastStates[followIcao];
      if (fs[6] != null && fs[5] != null) map.panTo([fs[6], fs[5]], { animate: true });
    }

    const count = Object.keys(markers).length;
    const t = new Date().toLocaleTimeString();
    hud.textContent = `✈ ${count} aircraft · updated ${t}`;
    updateFollowBar();
  }

  /* ── Debounced map move handler ── */
  const RATE_MS = 30_000;
  function scheduleFetch() {
    clearTimeout(fetchTimer);
    clearInterval(countdownTimer);
    const elapsed = Date.now() - lastFetch;
    const wait = Math.max(0, RATE_MS - elapsed);
    if (wait > 0) {
      let rem = Math.ceil(wait / 1000);
      hud.textContent = `⏳ Cooldown ${rem}s…`;
      countdownTimer = setInterval(() => {
        rem--;
        if (rem > 0) hud.textContent = `⏳ Cooldown ${rem}s…`;
        else clearInterval(countdownTimer);
      }, 1000);
    }
    fetchTimer = setTimeout(() => { clearInterval(countdownTimer); fetchAircraft(); }, wait + 500);
  }

  map.on('moveend zoomend', () => {
    const c = map.getCenter();
    ctx.setState({ lat: c.lat, lng: c.lng, zoom: map.getZoom() });
    scheduleFetch();
  });

  /* ── Follow polling (30 s) ── */
  const followInterval = setInterval(() => {
    if (followIcao) fetchAircraft();
  }, 30_000);

  /* ── Geocode search ── */
  async function geocode(q) {
    if (!q.trim()) return;
    searchBtn.textContent = '⟳'; searchBtn.disabled = true;
    const res = await ctx.data.http({
      url: `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=jsonv2&limit=1`,
      headers: { 'Accept-Language': 'en' },
      cacheSeconds: 300
    });
    searchBtn.textContent = '🔍'; searchBtn.disabled = false;
    if (res.status !== 200 || !res.data?.length) {
      hud.textContent = `⚠ "${q}" not found`; return;
    }
    const hit = res.data[0];
    const bb = hit.boundingbox; // [minLat, maxLat, minLon, maxLon]
    if (bb) {
      map.fitBounds([[+bb[0], +bb[2]], [+bb[1], +bb[3]]], { padding: [20, 20], maxZoom: 10 });
    } else {
      map.setView([+hit.lat, +hit.lon], 9);
    }
    // moveend fires -> scheduleFetch
  }

  searchBtn.addEventListener('click', () => geocode(searchInput.value));
  searchInput.addEventListener('keydown', e => { if (e.key === 'Enter') geocode(searchInput.value); });

  /* ── Follow-stop refresh ── */
  ctx.onResume(() => { fetchAircraft(); });

  /* ── Initial fetch ── */
  await fetchAircraft();

  /* ── Cleanup ── */
  ctx.onCleanup(() => {
    clearTimeout(fetchTimer);
    clearInterval(countdownTimer);
    clearInterval(followInterval);
    ro.disconnect();
    map.remove();
    delete window.__followIcao;
    delete window.__stopFollow;
  });
}
