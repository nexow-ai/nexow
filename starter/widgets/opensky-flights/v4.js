export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Layout ──────────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = 'display:flex;flex-direction:column;height:100%;overflow:hidden;background:' + colors.background + ';color:' + colors.text + ';font-family:sans-serif;';

  // Search bar
  const topBar = document.createElement('div');
  topBar.style.cssText = 'display:flex;gap:6px;padding:8px;flex-shrink:0;background:' + colors.background + ';border-bottom:1px solid ' + colors.grid + ';';
  const searchInput = document.createElement('input');
  searchInput.placeholder = 'Search a place…';
  searchInput.style.cssText = 'flex:1;padding:5px 9px;border-radius:6px;border:1px solid ' + colors.grid + ';background:' + (dark ? '#1e1e2e' : '#fff') + ';color:' + colors.text + ';font-size:13px;outline:none;';
  const searchBtn = document.createElement('button');
  searchBtn.textContent = '🔍';
  searchBtn.style.cssText = 'padding:5px 10px;border-radius:6px;border:1px solid ' + colors.grid + ';background:' + colors.accent + ';color:#fff;cursor:pointer;font-size:14px;';
  topBar.appendChild(searchInput); topBar.appendChild(searchBtn);
  ctx.mount.appendChild(topBar);

  // Follow bar
  const followBar = document.createElement('div');
  followBar.style.cssText = 'display:none;align-items:center;gap:8px;padding:4px 10px;background:' + (dark ? '#5a4a00' : '#fff8dc') + ';border-bottom:1px solid #c8a800;font-size:12px;flex-shrink:0;';
  const followLabel = document.createElement('span');
  followLabel.style.flex = '1';
  const stopBtn = document.createElement('button');
  stopBtn.textContent = '✕ Stop';
  stopBtn.style.cssText = 'padding:2px 8px;border-radius:4px;border:1px solid #c8a800;background:transparent;color:' + colors.text + ';cursor:pointer;font-size:11px;';
  followBar.appendChild(followLabel); followBar.appendChild(stopBtn);
  ctx.mount.appendChild(followBar);

  // Main row: map + sidebar
  const mainRow = document.createElement('div');
  mainRow.style.cssText = 'display:flex;flex:1;min-height:0;overflow:hidden;';
  ctx.mount.appendChild(mainRow);

  // Map container
  const mapDiv = document.createElement('div');
  mapDiv.style.cssText = 'flex:1;min-width:0;height:100%;position:relative;';
  mainRow.appendChild(mapDiv);

  // HUD
  const hud = document.createElement('div');
  hud.style.cssText = 'position:absolute;bottom:10px;left:10px;z-index:1000;background:' + (dark ? 'rgba(0,0,0,.7)' : 'rgba(255,255,255,.85)') + ';border-radius:8px;padding:6px 10px;font-size:11px;line-height:1.6;pointer-events:none;max-width:220px;';
  hud.textContent = 'Loading…';
  mapDiv.appendChild(hud);

  // Sidebar
  const sidebar = document.createElement('div');
  sidebar.style.cssText = 'width:230px;flex-shrink:0;display:flex;flex-direction:column;border-left:1px solid ' + colors.grid + ';background:' + colors.background + ';overflow:hidden;';
  mainRow.appendChild(sidebar);

  // Sidebar header
  const sideHdr = document.createElement('div');
  sideHdr.style.cssText = 'padding:8px 10px;font-size:12px;font-weight:600;border-bottom:1px solid ' + colors.grid + ';flex-shrink:0;color:' + colors.text + ';';
  sideHdr.textContent = 'Aircraft in view';
  sidebar.appendChild(sideHdr);

  // Histogram
  const histDiv = document.createElement('canvas');
  histDiv.width = 230; histDiv.height = 70;
  histDiv.style.cssText = 'width:100%;flex-shrink:0;border-bottom:1px solid ' + colors.grid + ';display:block;';
  sidebar.appendChild(histDiv);

  // Aircraft list
  const listDiv = document.createElement('div');
  listDiv.style.cssText = 'flex:1;overflow-y:auto;font-size:11px;';
  sidebar.appendChild(listDiv);

  // ── Leaflet ──────────────────────────────────────────────────────────────────
  const link = document.createElement('link');
  link.rel = 'stylesheet'; link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css';
  document.head.appendChild(link);
  const mcLink = document.createElement('link');
  mcLink.rel = 'stylesheet'; mcLink.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
  document.head.appendChild(mcLink);
  const L = (await import('https://esm.sh/leaflet@1.9.4')).default;

  L.Icon.Default.mergeOptions({
    iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
    iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
    shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
  });

  const saved = ctx.state;
  const initCenter = (saved.lat && saved.lng) ? [saved.lat, saved.lng] : [51.5, -0.12];
  const initZoom = saved.zoom || 7;

  const map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView(initCenter, initZoom);
  const tiles = L.tileLayer(ctx.map.tileUrl('streets-v2'), {
    attribution: ctx.map.attribution,
    maxZoom: ctx.map.maxZoom,
  }).addTo(map);

  ctx.onThemeChange(() => tiles.setUrl(ctx.map.tileUrl('streets-v2')));

  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(ctx.mount);
  ctx.onCleanup(() => ro.disconnect());

  // ── State ───────────────────────────────────────────────────────────────────
  let aircraft = [];           // current parsed state vectors
  let markers = {};            // icao24 -> { marker, el }
  let followIcao = null;
  let openIcao = null;
  let lastFetch = 0;
  let debounceTimer = null;
  let fetchTimer = null;
  let countdownTimer = null;
  const RATE_MS = 32000;       // 32 s between requests

  // ── Plane SVG icon ──────────────────────────────────────────────────────────
  function planeIcon(heading, color, size = 22) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">
      <g transform="rotate(${heading},50,50)">
        <polygon points="50,5 60,55 50,48 40,55" fill="${color}" stroke="${dark?'#000':'#fff'}" stroke-width="4"/>
        <polygon points="30,45 70,45 65,58 35,58" fill="${color}" stroke="${dark?'#000':'#fff'}" stroke-width="3"/>
        <polygon points="40,68 60,68 57,80 43,80" fill="${color}" stroke="${dark?'#000':'#fff'}" stroke-width="2"/>
      </g>
    </svg>`;
    return L.divIcon({
      html: svg,
      className: '',
      iconSize: [size, size],
      iconAnchor: [size / 2, size / 2],
    });
  }

  // ── Popup HTML ───────────────────────────────────────────────────────────────
  function popupHtml(s, isFollowed) {
    const cs = s[1]?.trim() || '—';
    const alt = s[7] != null ? `${Math.round(s[7])} m / ${Math.round(s[7] * 3.281)} ft` : '—';
    const spd = s[9] != null ? `${Math.round(s[9] * 1.944)} kt / ${Math.round(s[9] * 3.6)} km/h` : '—';
    const vr = s[11] != null ? (() => {
      const fpm = Math.round(s[11] * 196.85);
      const arrow = s[11] > 0.5 ? '▲' : s[11] < -0.5 ? '▼' : '●';
      return `${arrow} ${fpm} ft/min`;
    })() : '—';
    const stale = s[4] != null ? Math.round((Date.now() / 1000) - s[4]) : null;
    const staleStr = stale != null ? (stale < 60 ? `${stale}s ago` : `${Math.floor(stale/60)}m ${stale%60}s ago`) : '—';
    const hdg = s[10] != null ? `${Math.round(s[10])}°` : '—';
    const followBtnLabel = isFollowed ? '📍 Following…' : '📍 Follow';
    return `
      <div style="min-width:190px;font-size:12px;line-height:1.7;">
        <div style="font-weight:700;font-size:14px;margin-bottom:4px;">${cs}</div>
        <div style="color:#888;font-size:10px;margin-bottom:6px;">${s[0].toUpperCase()} · ${s[2] || '—'}</div>
        <table style="width:100%;border-collapse:collapse;">
          <tr><td style="color:#888;padding-right:8px;">Altitude</td><td>${alt}</td></tr>
          <tr><td style="color:#888;">Speed</td><td>${spd}</td></tr>
          <tr><td style="color:#888;">Heading</td><td>${hdg}</td></tr>
          <tr><td style="color:#888;">Vert. rate</td><td>${vr}</td></tr>
          <tr><td style="color:#888;">Last fix</td><td>${staleStr}</td></tr>
          <tr><td style="color:#888;">Status</td><td>${s[8] ? '🟤 Grounded' : '🟢 Airborne'}</td></tr>
        </table>
        <div style="margin-top:8px;">
          <button id="follow-btn-${s[0]}" style="padding:3px 10px;border-radius:5px;border:1px solid #888;background:${isFollowed?'#f0c040':'transparent'};cursor:pointer;font-size:11px;">${followBtnLabel}</button>
        </div>
      </div>`;
  }

  // ── Draw / update markers ───────────────────────────────────────────────────
  function updateMarkers() {
    const alive = new Set();
    for (const s of aircraft) {
      const icao = s[0];
      if (s[5] == null || s[6] == null) continue;
      alive.add(icao);
      const isFollowed = icao === followIcao;
      const color = isFollowed ? '#f0c040' : s[8] ? '#888' : colors.accent;
      const heading = s[10] ?? 0;
      const icon = planeIcon(heading, color);
      if (markers[icao]) {
        markers[icao].marker.setIcon(icon);
        markers[icao].marker.setLatLng([s[6], s[5]]);
      } else {
        const m = L.marker([s[6], s[5]], { icon }).addTo(map);
        m.on('click', () => {
          openIcao = icao;
          m.unbindPopup();
          m.bindPopup(popupHtml(s, isFollowed), { maxWidth: 250 }).openPopup();
          setTimeout(() => {
            const btn = document.getElementById('follow-btn-' + icao);
            if (btn) btn.addEventListener('click', () => toggleFollow(icao));
          }, 50);
        });
        markers[icao] = { marker: m, data: s };
      }
      markers[icao].data = s;
      // Refresh open popup
      if (icao === openIcao && markers[icao].marker.isPopupOpen()) {
        markers[icao].marker.setPopupContent(popupHtml(s, isFollowed));
        setTimeout(() => {
          const btn = document.getElementById('follow-btn-' + icao);
          if (btn) btn.addEventListener('click', () => toggleFollow(icao));
        }, 50);
      }
    }
    // Remove stale markers
    for (const icao of Object.keys(markers)) {
      if (!alive.has(icao)) {
        markers[icao].marker.remove();
        delete markers[icao];
      }
    }
  }

  // ── Follow logic ────────────────────────────────────────────────────────────
  function toggleFollow(icao) {
    if (followIcao === icao) {
      followIcao = null;
      followBar.style.display = 'none';
    } else {
      followIcao = icao;
      const cs = markers[icao]?.data[1]?.trim() || icao;
      followLabel.textContent = `📍 Following ${cs}`;
      followBar.style.display = 'flex';
      panToFollowed();
    }
    updateMarkers();
    updateSidebar();
  }

  function panToFollowed() {
    if (!followIcao || !markers[followIcao]) return;
    const s = markers[followIcao].data;
    if (s[6] != null && s[5] != null) map.panTo([s[6], s[5]]);
  }

  stopBtn.addEventListener('click', () => {
    followIcao = null;
    followBar.style.display = 'none';
    updateMarkers();
    updateSidebar();
  });

  // ── Histogram ───────────────────────────────────────────────────────────────
  function drawHistogram(states) {
    const canvas = histDiv;
    const g = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    g.clearRect(0, 0, W, H);
    g.fillStyle = dark ? '#1a1a2e' : '#f4f4f8';
    g.fillRect(0, 0, W, H);

    const airborne = states.filter(s => !s[8] && s[7] != null).map(s => s[7]);
    if (!airborne.length) {
      g.fillStyle = colors.text; g.font = '11px sans-serif';
      g.textAlign = 'center'; g.fillText('No altitude data', W/2, H/2);
      return;
    }
    const maxAlt = Math.max(...airborne);
    const BINS = 8;
    const binSize = Math.ceil(maxAlt / BINS) || 1000;
    const counts = new Array(BINS).fill(0);
    for (const a of airborne) counts[Math.min(Math.floor(a / binSize), BINS-1)]++;
    const maxCount = Math.max(...counts);
    const pad = { t: 6, r: 6, b: 18, l: 28 };
    const cW = (W - pad.l - pad.r) / BINS;
    const cH = H - pad.t - pad.b;

    // Axes
    g.strokeStyle = colors.grid; g.lineWidth = 1;
    g.beginPath(); g.moveTo(pad.l, pad.t); g.lineTo(pad.l, H-pad.b); g.lineTo(W-pad.r, H-pad.b); g.stroke();

    // Bars
    counts.forEach((c, i) => {
      const bh = maxCount ? (c / maxCount) * cH : 0;
      const x = pad.l + i * cW + 2;
      const y = H - pad.b - bh;
      g.fillStyle = colors.accent + 'cc';
      g.fillRect(x, y, cW - 4, bh);
    });

    // X labels (altitude in km)
    g.fillStyle = colors.text + 'aa'; g.font = '9px sans-serif'; g.textAlign = 'center';
    for (let i = 0; i <= BINS; i += 2) {
      const xp = pad.l + i * cW;
      g.fillText(((i * binSize) / 1000).toFixed(0) + 'k', xp, H - 4);
    }
    // Y label
    g.save(); g.translate(9, H/2); g.rotate(-Math.PI/2);
    g.fillStyle = colors.text + 'aa'; g.font = '9px sans-serif'; g.textAlign = 'center';
    g.fillText('count', 0, 0); g.restore();
  }

  // ── Sidebar list ────────────────────────────────────────────────────────────
  function updateSidebar() {
    const airborne = aircraft.filter(s => s[6] != null && s[5] != null);
    const sorted = [...airborne].sort((a, b) => (b[7] ?? -1) - (a[7] ?? -1));

    sideHdr.textContent = `Aircraft in view (${airborne.length})`;
    drawHistogram(airborne);

    listDiv.innerHTML = '';
    if (!sorted.length) {
      const empty = document.createElement('div');
      empty.style.cssText = 'padding:16px;color:' + colors.text + '88;text-align:center;';
      empty.textContent = 'No aircraft in view';
      listDiv.appendChild(empty);
      return;
    }

    for (const s of sorted) {
      const icao = s[0];
      const cs = s[1]?.trim() || icao;
      const alt = s[7] != null ? Math.round(s[7] * 3.281).toLocaleString() + ' ft' : '—';
      const spd = s[9] != null ? Math.round(s[9] * 1.944) + ' kt' : '—';
      const vr = s[11] != null ? (s[11] > 0.5 ? '▲' : s[11] < -0.5 ? '▼' : '●') : '';
      const isFollowed = icao === followIcao;

      const row = document.createElement('div');
      row.style.cssText = `display:flex;align-items:center;gap:6px;padding:5px 8px;cursor:pointer;border-bottom:1px solid ${colors.grid};background:${isFollowed ? (dark?'#3a3000':'#fffbe6') : 'transparent'};transition:background .15s;`;

      row.onmouseenter = () => { if (!isFollowed) row.style.background = dark?'#2a2a3a':'#f0f0f8'; };
      row.onmouseleave = () => { row.style.background = isFollowed ? (dark?'#3a3000':'#fffbe6') : 'transparent'; };

      // Plane dot
      const dot = document.createElement('div');
      dot.style.cssText = `width:8px;height:8px;border-radius:50%;background:${isFollowed?'#f0c040':s[8]?'#888':colors.accent};flex-shrink:0;`;

      // Text block
      const info = document.createElement('div');
      info.style.flex = '1';
      info.innerHTML = `<div style="font-weight:600;font-size:11px;color:${colors.text};">${cs}</div>
        <div style="font-size:10px;color:${colors.text}88;">${s[2]||'—'}</div>`;

      // Right side
      const right = document.createElement('div');
      right.style.cssText = 'text-align:right;flex-shrink:0;';
      right.innerHTML = `<div style="font-size:11px;color:${colors.text};">${alt}</div>
        <div style="font-size:10px;color:${colors.text}88;">${spd} ${vr}</div>`;

      row.appendChild(dot); row.appendChild(info); row.appendChild(right);

      row.addEventListener('click', () => {
        if (s[6] != null && s[5] != null) {
          map.panTo([s[6], s[5]]);
          const m = markers[icao]?.marker;
          if (m) {
            openIcao = icao;
            m.unbindPopup();
            m.bindPopup(popupHtml(s, followIcao === icao), { maxWidth: 250 }).openPopup();
            setTimeout(() => {
              const btn = document.getElementById('follow-btn-' + icao);
              if (btn) btn.addEventListener('click', () => toggleFollow(icao));
            }, 50);
          }
        }
      });

      listDiv.appendChild(row);
    }
  }

  // ── Fetch ───────────────────────────────────────────────────────────────────
  async function fetchAircraft() {
    const b = map.getBounds();
    const area = (b.getNorth() - b.getSouth()) * (b.getEast() - b.getWest());
    if (area > 30 * 40) {
      hud.innerHTML = '⚠️ Zoom in to reduce<br>the request area.';
      return;
    }
    const url = `https://opensky-network.org/api/states/all?lamin=${b.getSouth().toFixed(4)}&lomin=${b.getWest().toFixed(4)}&lamax=${b.getNorth().toFixed(4)}&lomax=${b.getEast().toFixed(4)}`;
    hud.textContent = 'Fetching…';
    const res = await ctx.data.http({ url, cacheSeconds: 30 });
    if (res.status === 429) {
      hud.innerHTML = '⚠️ Rate limited.<br>Retrying in 60 s…';
      return;
    }
    if (res.status !== 200 || !res.data) {
      hud.textContent = `Error ${res.status}`;
      return;
    }
    lastFetch = Date.now();
    aircraft = (res.data.states ?? []).filter(s => s[5] != null && s[6] != null);
    updateMarkers();
    updateSidebar();
    panToFollowed();
    const ts = new Date(res.data.time * 1000).toLocaleTimeString();
    hud.innerHTML = `✈️ <b>${aircraft.length}</b> aircraft<br>Updated ${ts}`;
  }

  // ── Debounced map-move refetch ──────────────────────────────────────────────
  function scheduleFetch() {
    clearTimeout(debounceTimer);
    clearTimeout(fetchTimer);
    clearInterval(countdownTimer);
    debounceTimer = setTimeout(() => {
      const wait = Math.max(0, RATE_MS - (Date.now() - lastFetch));
      if (wait <= 0) {
        fetchAircraft();
      } else {
        let remaining = Math.ceil(wait / 1000);
        hud.textContent = `Waiting ${remaining}s…`;
        countdownTimer = setInterval(() => {
          remaining--;
          if (remaining <= 0) { clearInterval(countdownTimer); fetchAircraft(); }
          else hud.textContent = `Waiting ${remaining}s…`;
        }, 1000);
        fetchTimer = setTimeout(fetchAircraft, wait);
      }
    }, 500);
  }

  map.on('moveend', () => {
    const c = map.getCenter();
    ctx.setState({ lat: c.lat, lng: c.lng, zoom: map.getZoom() });
    scheduleFetch();
  });

  // ── Periodic auto-refresh ───────────────────────────────────────────────────
  const autoRefresh = setInterval(() => {
    const elapsed = Date.now() - lastFetch;
    if (elapsed >= RATE_MS) fetchAircraft();
  }, RATE_MS);
  ctx.onCleanup(() => clearInterval(autoRefresh));

  ctx.onResume(() => fetchAircraft());

  // ── Search ──────────────────────────────────────────────────────────────────
  async function doSearch() {
    const q = searchInput.value.trim();
    if (!q) return;
    searchBtn.textContent = '⏳';
    const res = await ctx.data.http({
      url: `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=json&limit=1`,
      headers: { 'Accept-Language': 'en' },
      cacheSeconds: 300,
    });
    searchBtn.textContent = '🔍';
    if (res.status !== 200 || !res.data?.length) {
      hud.textContent = 'Place not found.';
      return;
    }
    const place = res.data[0];
    if (place.boundingbox) {
      const bb = place.boundingbox.map(Number);
      map.fitBounds([[bb[0], bb[2]], [bb[1], bb[3]]], { maxZoom: 10 });
    } else {
      map.setView([parseFloat(place.lat), parseFloat(place.lon)], 9);
    }
  }

  searchBtn.addEventListener('click', doSearch);
  searchInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); doSearch(); } });

  ctx.onCleanup(() => {
    clearTimeout(debounceTimer);
    clearTimeout(fetchTimer);
    clearInterval(countdownTimer);
    map.remove();
  });

  // ── Initial fetch ───────────────────────────────────────────────────────────
  hud.textContent = 'Loading…';
  await fetchAircraft();
}
