export async function render(ctx) {
  // ─── theme ───────────────────────────────────────────────────────────────
  const C = ctx.theme.colors;

  // ─── state ───────────────────────────────────────────────────────────────
  let aircraft = [];           // current (possibly stale) positions
  let fetchedAt = 0;           // epoch ms of last successful fetch
  let staleData = false;       // true after a 429 / error kept old data
  let backoffUntil = 0;        // epoch ms — don't fetch before this
  let backoffSecs = 0;         // current back-off interval (s)
  let debounceTimer = null;
  let followIcao = null;
  let openPopupIcao = null;
  let markers = {};            // icao24 -> L.marker
  let pollTimer = null;
  let countdownTimer = null;
  let isFetching = false;
  let rateLimitedMsg = '';
  let lastBounds = null;

  // ─── layout ──────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `display:flex;flex-direction:column;height:100%;background:${C.background};color:${C.text};font-family:sans-serif;overflow:hidden;`;

  // Search bar
  const searchBar = document.createElement('div');
  searchBar.style.cssText = `display:flex;gap:6px;padding:8px;background:${C.background};border-bottom:1px solid ${C.grid};z-index:1000;flex-shrink:0;`;
  const searchInput = document.createElement('input');
  searchInput.placeholder = 'Search place…';
  searchInput.style.cssText = `flex:1;padding:6px 10px;border-radius:6px;border:1px solid ${C.grid};background:${C.background};color:${C.text};font-size:13px;outline:none;`;
  const searchBtn = document.createElement('button');
  searchBtn.textContent = '🔍';
  searchBtn.style.cssText = `padding:6px 10px;border-radius:6px;border:1px solid ${C.grid};background:${C.accent ?? C.grid};color:${C.text};cursor:pointer;font-size:14px;`;
  searchBar.appendChild(searchInput);
  searchBar.appendChild(searchBtn);
  ctx.mount.appendChild(searchBar);

  // Follow bar
  const followBar = document.createElement('div');
  followBar.style.cssText = `display:none;align-items:center;justify-content:space-between;padding:4px 12px;background:${C.up ?? '#d4a017'};color:#000;font-size:12px;font-weight:600;flex-shrink:0;`;
  const followLabel = document.createElement('span');
  const followStop = document.createElement('button');
  followStop.textContent = '✕ Stop following';
  followStop.style.cssText = `border:none;background:rgba(0,0,0,.15);color:#000;border-radius:4px;padding:2px 8px;cursor:pointer;font-size:11px;`;
  followBar.appendChild(followLabel);
  followBar.appendChild(followStop);
  ctx.mount.appendChild(followBar);

  // Main row: map + sidebar
  const mainRow = document.createElement('div');
  mainRow.style.cssText = `display:flex;flex:1;overflow:hidden;`;
  ctx.mount.appendChild(mainRow);

  // Map container
  const mapDiv = document.createElement('div');
  mapDiv.style.cssText = `flex:1;position:relative;min-width:0;`;
  mainRow.appendChild(mapDiv);

  // HUD
  const hud = document.createElement('div');
  hud.style.cssText = `position:absolute;bottom:8px;left:8px;z-index:1000;background:rgba(0,0,0,.65);color:#fff;border-radius:6px;padding:6px 10px;font-size:11px;line-height:1.6;max-width:220px;pointer-events:none;`;
  mapDiv.appendChild(hud);

  // Sidebar
  const sidebar = document.createElement('div');
  sidebar.style.cssText = `width:220px;flex-shrink:0;display:flex;flex-direction:column;border-left:1px solid ${C.grid};background:${C.background};overflow:hidden;`;
  mainRow.appendChild(sidebar);

  const sidebarHeader = document.createElement('div');
  sidebarHeader.style.cssText = `padding:8px 10px 4px;font-size:12px;font-weight:700;border-bottom:1px solid ${C.grid};flex-shrink:0;color:${C.text};`;
  sidebar.appendChild(sidebarHeader);

  const histCanvas = document.createElement('canvas');
  histCanvas.height = 60;
  histCanvas.style.cssText = `width:100%;display:block;flex-shrink:0;border-bottom:1px solid ${C.grid};`;
  sidebar.appendChild(histCanvas);

  const listEl = document.createElement('div');
  listEl.style.cssText = `flex:1;overflow-y:auto;font-size:11px;`;
  sidebar.appendChild(listEl);

  // ─── Leaflet ──────────────────────────────────────────────────────────────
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

  const saved = ctx.state || {};
  const initLat = saved.lat ?? 51.5;
  const initLng = saved.lng ?? 0.0;
  const initZoom = saved.zoom ?? 7;

  const map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom, zoomControl: true })
               .setView([initLat, initLng], initZoom);

  const tiles = L.tileLayer(ctx.map.tileUrl(), {
    attribution: ctx.map.attribution,
    maxZoom: ctx.map.maxZoom,
  }).addTo(map);

  ctx.onThemeChange(() => tiles.setUrl(ctx.map.tileUrl()));

  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(ctx.mount);

  // ─── plane SVG icon ───────────────────────────────────────────────────────
  function planeIcon(heading, isFollowed, isGround, isStale) {
    const color = isGround ? '#888' : isFollowed ? '#f5c518' : (ctx.theme.dark ? '#60b0ff' : '#1a6fd4');
    const opacity = isStale ? 0.55 : 1.0;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28" style="opacity:${opacity}">
      <g transform="rotate(${heading},14,14)">
        <polygon points="14,2 18,20 14,17 10,20" fill="${color}" stroke="#fff" stroke-width="1.2"/>
        <polygon points="8,13 20,13 18,16 10,16" fill="${color}" stroke="#fff" stroke-width="0.8"/>
      </g>
      ${isStale ? `<circle cx="24" cy="4" r="4" fill="#f5a623" stroke="#fff" stroke-width="1"/>` : ''}
    </svg>`;
    return L.divIcon({
      html: svg,
      className: '',
      iconSize: [28, 28],
      iconAnchor: [14, 14],
      popupAnchor: [0, -14],
    });
  }

  // ─── popup content ────────────────────────────────────────────────────────
  function popupHtml(s) {
    const now = Date.now() / 1000;
    const stale = s[4] ? Math.round(now - s[4]) : null;
    const alt_m = s[7] ?? s[13];
    const alt_ft = alt_m != null ? Math.round(alt_m * 3.28084).toLocaleString() : '—';
    const alt_m_str = alt_m != null ? Math.round(alt_m).toLocaleString() : '—';
    const spd_ms = s[9];
    const spd_kt = spd_ms != null ? Math.round(spd_ms * 1.944) : '—';
    const spd_kmh = spd_ms != null ? Math.round(spd_ms * 3.6) : '—';
    const vr = s[11];
    const vrFpm = vr != null ? Math.round(vr * 196.85) : null;
    const vrArrow = vr == null ? '●' : vr > 0.5 ? '▲' : vr < -0.5 ? '▼' : '●';
    const vrColor = vr == null ? '#888' : vr > 0.5 ? '#4caf50' : vr < -0.5 ? '#f44336' : '#aaa';
    const hdg = s[10] != null ? Math.round(s[10]) + '°' : '—';
    const staleStr = stale != null ? (stale < 60 ? stale + 's ago' : Math.round(stale / 60) + 'm ago') : '—';
    const staleBadge = (stale != null && stale > 90) ? `<span style="background:#f5a623;color:#000;border-radius:3px;padding:1px 4px;font-size:10px;margin-left:4px;">STALE ${staleStr}</span>` : `<span style="color:#888;font-size:10px;">${staleStr}</span>`;
    const callsign = (s[1] ?? '').trim() || s[0];

    return `<div style="min-width:200px;font-family:sans-serif;font-size:12px;line-height:1.7;">
      <div style="font-size:14px;font-weight:700;margin-bottom:4px;">${callsign} ${staleBadge}</div>
      <div>ICAO: <b>${s[0]}</b></div>
      <div>Country: <b>${s[2] ?? '—'}</b></div>
      <div>Status: <b>${s[8] ? '🛬 On ground' : '✈ Airborne'}</b></div>
      <div>Altitude: <b>${alt_ft} ft</b> (${alt_m_str} m)</div>
      <div>Speed: <b>${spd_kt} kt</b> (${spd_kmh} km/h)</div>
      <div>Heading: <b>${hdg}</b></div>
      <div>Vertical: <span style="color:${vrColor};font-weight:700;">${vrArrow} ${vrFpm != null ? Math.abs(vrFpm).toLocaleString() + ' fpm' : '—'}</span></div>
      <div>Position age: ${staleBadge}</div>
      ${windLine(s)}
      <div style="margin-top:6px;">
        <button id="follow-btn-${s[0]}" style="padding:3px 10px;border-radius:4px;border:none;background:${followIcao === s[0] ? '#f5c518' : '#2196f3'};color:#fff;cursor:pointer;font-size:11px;font-weight:600;">
          ${followIcao === s[0] ? '✕ Unfollow' : '📍 Follow'}
        </button>
      </div>
    </div>`;
  }

  // ─── render markers ───────────────────────────────────────────────────────
  function renderMarkers() {
    const seen = new Set();
    aircraft.forEach(s => {
      const lat = s[6], lng = s[5];
      if (lat == null || lng == null) return;
      const icao = s[0];
      seen.add(icao);
      const isFollowed = icao === followIcao;
      const isGround = !!s[8];
      const heading = s[10] ?? 0;

      if (markers[icao]) {
        markers[icao].setLatLng([lat, lng]);
        markers[icao].setIcon(planeIcon(heading, isFollowed, isGround, staleData));
      } else {
        const m = L.marker([lat, lng], {
          icon: planeIcon(heading, isFollowed, isGround, staleData),
          zIndexOffset: isFollowed ? 1000 : 0,
        }).addTo(map);

        m.on('click', () => {
          openPopupIcao = icao;
          m.bindPopup(popupHtml(s), { maxWidth: 260 }).openPopup();
          setTimeout(() => {
            const btn = document.getElementById(`follow-btn-${icao}`);
            if (btn) btn.onclick = () => toggleFollow(icao, s);
          }, 50);
        });
        markers[icao] = m;
      }
    });

    // Remove gone aircraft
    Object.keys(markers).forEach(icao => {
      if (!seen.has(icao) && !staleData) {
        markers[icao].remove();
        delete markers[icao];
      } else if (!seen.has(icao) && staleData) {
        // keep but grey out on stale
        markers[icao].setIcon(planeIcon(0, false, false, true));
      }
    });

    // Refresh open popup
    if (openPopupIcao) {
      const s = aircraft.find(a => a[0] === openPopupIcao);
      if (s && markers[openPopupIcao]) {
        const popup = markers[openPopupIcao].getPopup();
        if (popup && popup.isOpen()) {
          popup.setContent(popupHtml(s));
          setTimeout(() => {
            const btn = document.getElementById(`follow-btn-${openPopupIcao}`);
            if (btn) btn.onclick = () => toggleFollow(openPopupIcao, s);
          }, 50);
        }
      }
    }
  }

  // ─── follow ───────────────────────────────────────────────────────────────
  function toggleFollow(icao, s) {
    if (followIcao === icao) {
      followIcao = null;
      followBar.style.display = 'none';
    } else {
      followIcao = icao;
      const callsign = (s[1] ?? '').trim() || icao;
      followLabel.textContent = `📍 Following ${callsign}`;
      followBar.style.display = 'flex';
      panToFollow();
    }
    renderMarkers();
    renderSidebar();
  }

  followStop.onclick = () => {
    followIcao = null;
    followBar.style.display = 'none';
    renderMarkers();
    renderSidebar();
  };

  function panToFollow() {
    if (!followIcao) return;
    const s = aircraft.find(a => a[0] === followIcao);
    if (s && s[6] != null && s[5] != null) {
      map.panTo([s[6], s[5]], { animate: true, duration: 0.5 });
    }
  }

  // ─── sidebar & histogram ─────────────────────────────────────────────────
  const ALT_BINS = [0, 1000, 3000, 6000, 10000, 18000, 25000, 35000, 99999];
  const BIN_LABELS = ['Gnd', '1k', '3k', '6k', '10k', '18k', '25k', '35k+'];

  function renderHistogram() {
    const w = sidebar.offsetWidth || 220;
    histCanvas.width = w;
    const g = histCanvas.getContext('2d');
    g.clearRect(0, 0, w, 60);

    const counts = new Array(8).fill(0);
    aircraft.forEach(s => {
      const alt = (s[7] ?? s[13] ?? 0) * 3.2808; // ft
      for (let i = 0; i < 8; i++) {
        if (alt >= ALT_BINS[i] && alt < ALT_BINS[i + 1]) { counts[i]++; break; }
      }
    });

    const maxC = Math.max(...counts, 1);
    const bw = Math.floor((w - 16) / 8);
    const accent = ctx.theme.dark ? '#60b0ff' : '#1a6fd4';

    counts.forEach((c, i) => {
      const bh = Math.round((c / maxC) * 38);
      const x = 8 + i * bw;
      const y = 50 - bh;
      g.fillStyle = staleData ? '#888' : accent;
      g.globalAlpha = 0.85;
      g.fillRect(x, y, bw - 2, bh);
      g.globalAlpha = 1;
      g.fillStyle = C.text;
      g.font = '8px sans-serif';
      g.textAlign = 'center';
      g.fillText(BIN_LABELS[i], x + (bw - 2) / 2, 58);
      if (c > 0) {
        g.fillStyle = C.text;
        g.font = '8px sans-serif';
        g.fillText(c, x + (bw - 2) / 2, y - 1);
      }
    });
  }

  function renderSidebar() {
    const sorted = [...aircraft]
      .filter(s => s[6] != null && s[5] != null)
      .sort((a, b) => {
        const aa = a[7] ?? a[13] ?? 0;
        const bb = b[7] ?? b[13] ?? 0;
        return bb - aa;
      });

    const staleNote = staleData ? ` <span style="color:#f5a623;font-size:9px;">STALE</span>` : '';
    sidebarHeader.innerHTML = `${sorted.length} aircraft in view${staleNote}`;

    renderHistogram();

    listEl.innerHTML = '';
    sorted.forEach(s => {
      const icao = s[0];
      const callsign = (s[1] ?? '').trim() || icao;
      const alt_ft = s[7] != null ? Math.round(s[7] * 3.2808).toLocaleString() : '—';
      const spd = s[9] != null ? Math.round(s[9] * 1.944) : '—';
      const vr = s[11];
      const vrArrow = vr == null ? '' : vr > 0.5 ? '▲' : vr < -0.5 ? '▼' : '●';
      const vrColor = vr == null ? '#888' : vr > 0.5 ? '#4caf50' : vr < -0.5 ? '#f44336' : '#aaa';
      const isFollow = icao === followIcao;

      const row = document.createElement('div');
      row.style.cssText = `display:flex;flex-direction:column;padding:5px 8px;border-bottom:1px solid ${C.grid};cursor:pointer;background:${isFollow ? 'rgba(245,197,24,.18)' : 'transparent'};`;
      row.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <span style="font-weight:700;color:${isFollow ? '#f5c518' : C.text};">${callsign}</span>
          <span style="color:#888;font-size:10px;">${s[2] ?? ''}</span>
        </div>
        <div style="display:flex;justify-content:space-between;color:#aaa;margin-top:1px;">
          <span>${alt_ft} ft</span>
          <span>${spd} kt</span>
          <span style="color:${vrColor};">${vrArrow}</span>
        </div>`;

      row.onmouseenter = () => { if (!isFollow) row.style.background = `rgba(128,128,128,.12)`; };
      row.onmouseleave = () => { if (!isFollow) row.style.background = 'transparent'; };
      row.onclick = () => {
        if (s[6] != null && s[5] != null) {
          map.setView([s[6], s[5]], Math.max(map.getZoom(), 9));
          setTimeout(() => {
            if (markers[icao]) {
              markers[icao].bindPopup(popupHtml(s), { maxWidth: 260 }).openPopup();
              openPopupIcao = icao;
              setTimeout(() => {
                const btn = document.getElementById(`follow-btn-${icao}`);
                if (btn) btn.onclick = () => toggleFollow(icao, s);
              }, 50);
            }
          }, 300);
        }
      };
      listEl.appendChild(row);
    });
  }

  // ─── HUD ─────────────────────────────────────────────────────────────────
  function updateHud(msg) {
    const now = Date.now();
    const age = fetchedAt ? Math.round((now - fetchedAt) / 1000) : null;
    const ageStr = age != null ? `${age}s ago` : 'never';
    const rateMsg = rateLimitedMsg ? `<div style="color:#f5a623;">⚠ ${rateLimitedMsg}</div>` : '';
    const staleMsg = staleData ? `<div style="color:#f5a623;">📡 Showing stale data</div>` : '';
    hud.innerHTML = `
      <div>${aircraft.length} aircraft${staleData ? ' (stale)' : ''}</div>
      <div>Updated: ${ageStr}</div>
      ${staleMsg}
      ${rateMsg}
      ${msg ? `<div style="color:#aaa;">${msg}</div>` : ''}`;
  }

  // ─── fetch ────────────────────────────────────────────────────────────────
  async function fetchAircraft() {
    if (isFetching) return;

    const now = Date.now();
    const waitMs = backoffUntil - now;
    if (waitMs > 0) {
      updateHud(`⏳ Rate-limited, retry in ${Math.ceil(waitMs / 1000)}s`);
      return;
    }

    const bounds = map.getBounds();
    const area = (bounds.getNorth() - bounds.getSouth()) * (bounds.getEast() - bounds.getWest());
    if (area > 30 * 40) {
      updateHud('Zoom in to fetch aircraft');
      return;
    }

    const lamin = bounds.getSouth().toFixed(4);
    const lomin = bounds.getWest().toFixed(4);
    const lamax = bounds.getNorth().toFixed(4);
    const lomax = bounds.getEast().toFixed(4);
    lastBounds = { lamin, lomin, lamax, lomax };

    isFetching = true;
    updateHud('Fetching…');

    try {
      const url = `https://opensky-network.org/api/states/all?lamin=${lamin}&lomin=${lomin}&lamax=${lamax}&lomax=${lomax}`;
      const res = await ctx.data.http({ url, cacheSeconds: 30, timeoutMs: 15000 });

      if (res.status === 429) {
        // Back-off: double each time, cap at 10 min
        backoffSecs = backoffSecs ? Math.min(backoffSecs * 2, 600) : 120;
        backoffUntil = Date.now() + backoffSecs * 1000;
        rateLimitedMsg = `429 — backed off ${backoffSecs}s`;
        staleData = aircraft.length > 0; // keep old data if we have it
        renderMarkers();
        renderSidebar();
        updateHud(`⏳ Rate-limited, retry in ${backoffSecs}s`);
        startCountdown();
        return;
      }

      if (res.status !== 200) {
        staleData = aircraft.length > 0;
        rateLimitedMsg = `HTTP ${res.status}`;
        renderMarkers();
        renderSidebar();
        updateHud(`Error ${res.status}`);
        return;
      }

      // Success — reset back-off
      backoffSecs = 0;
      backoffUntil = 0;
      rateLimitedMsg = '';
      staleData = false;

      const data = res.data;
      aircraft = (data?.states ?? []).filter(s => s[6] != null && s[5] != null);
      fetchedAt = Date.now();

      renderMarkers();
      renderSidebar();
      panToFollow();
      updateHud('');
    } catch (e) {
      staleData = aircraft.length > 0;
      rateLimitedMsg = e.message ?? 'Network error';
      updateHud(`⚠ ${rateLimitedMsg}`);
      renderMarkers();
      renderSidebar();
    } finally {
      isFetching = false;
    }
  }

  // ─── countdown ticker during back-off ────────────────────────────────────
  function startCountdown() {
    if (countdownTimer) clearInterval(countdownTimer);
    countdownTimer = setInterval(() => {
      const remaining = Math.max(0, Math.ceil((backoffUntil - Date.now()) / 1000));
      if (remaining <= 0) {
        clearInterval(countdownTimer);
        countdownTimer = null;
        rateLimitedMsg = '';
        fetchAircraft();
      } else {
        updateHud(`⏳ Rate-limited, retry in ${remaining}s`);
      }
    }, 1000);
  }

  // ─── debounced map move ───────────────────────────────────────────────────
  const MIN_INTERVAL_MS = 30000;

  function scheduleFetch() {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      const now = Date.now();
      const sinceLastFetch = now - fetchedAt;
      if (backoffUntil > now) {
        const remaining = Math.ceil((backoffUntil - now) / 1000);
        updateHud(`⏳ Rate-limited, retry in ${remaining}s`);
        return;
      }
      if (fetchedAt && sinceLastFetch < MIN_INTERVAL_MS) {
        const wait = MIN_INTERVAL_MS - sinceLastFetch;
        updateHud(`Next fetch in ${Math.ceil(wait / 1000)}s`);
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(fetchAircraft, wait);
        return;
      }
      fetchAircraft();
    }, 500);
  }

  map.on('moveend', () => {
    const c = map.getCenter();
    ctx.setState({ lat: c.lat, lng: c.lng, zoom: map.getZoom() });
    scheduleFetch();
  });

  map.on('popupclose', () => { openPopupIcao = null; });

  // ─── 30s polling ─────────────────────────────────────────────────────────
  pollTimer = setInterval(() => {
    if (backoffUntil > Date.now()) return; // respect back-off
    fetchAircraft();
  }, 30000);

  // ─── search ──────────────────────────────────────────────────────────────
  async function doSearch() {
    const q = searchInput.value.trim();
    if (!q) return;
    searchBtn.textContent = '⏳';
    try {
      const res = await ctx.data.http({
        url: `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=json&limit=1`,
        headers: { 'Accept-Language': 'en' },
        cacheSeconds: 300,
      });
      if (res.status !== 200 || !res.data?.length) {
        updateHud('Place not found');
        return;
      }
      const place = res.data[0];
      if (place.boundingbox) {
        const bb = place.boundingbox;
        map.fitBounds([[+bb[0], +bb[2]], [+bb[1], +bb[3]]], { padding: [20, 20] });
      } else {
        map.setView([+place.lat, +place.lon], 10);
      }
    } catch (e) {
      updateHud('Search error: ' + e.message);
    } finally {
      searchBtn.textContent = '🔍';
    }
  }

  searchBtn.onclick = doSearch;
  searchInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); doSearch(); } });

  // ─── wind overlay (Open-Meteo, keyless): a 4x3 grid over the visible map ──
  let windMode = ['ground', 'cruise'].includes(saved.wind) ? saved.wind : 'off';
  let windGrid = [], windTimer = null, windPoll = null, windSeq = 0;
  const windLayer = L.layerGroup().addTo(map);
  const windBox = document.createElement('div');
  windBox.style.cssText = 'position:absolute;top:8px;right:8px;z-index:1000;background:rgba(0,0,0,.65);color:#fff;border-radius:6px;padding:5px 8px;font-size:11px;line-height:1.5;max-width:210px;';
  const windRow = document.createElement('div');
  windRow.style.cssText = 'display:flex;gap:4px;align-items:center;';
  windRow.append('Wind');
  const windStatus = document.createElement('div');
  windStatus.style.cssText = 'opacity:.8;margin-top:3px;';
  const windBtns = {};
  [['off', 'Off', 'Hide the wind'], ['ground', 'Ground', 'Wind 10 m above the ground'], ['cruise', 'Cruise', 'Wind at 250 hPa, about 34,000 ft']].forEach(([k, label, tip]) => {
    const b = document.createElement('button'); b.textContent = label; b.title = tip; b.onclick = () => setWind(k);
    windBtns[k] = b; windRow.appendChild(b);
  });
  windBox.append(windRow, windStatus);
  mapDiv.appendChild(windBox);
  const paintWindBtns = () => Object.entries(windBtns).forEach(([k, b]) => {
    b.style.cssText = 'padding:1px 7px;border-radius:4px;border:none;cursor:pointer;font-size:11px;font-weight:600;color:#fff;background:' + (k === windMode ? '#2196f3' : 'rgba(255,255,255,.18)') + ';';
  });

  function setWind(m) {
    windMode = m; ctx.setState({ wind: m }); paintWindBtns();
    windGrid = []; windLayer.clearLayers(); refreshWind();
  }
  function scheduleWind() {
    if (windMode === 'off') return;
    clearTimeout(windTimer); windTimer = setTimeout(refreshWind, 1200);
  }
  function drawWind(mode) {
    windLayer.clearLayers();
    windGrid.forEach(g => {
      const c = g.sp < 20 ? '#4caf50' : g.sp < 50 ? '#f5a623' : '#f44336';
      // direction is where the wind comes FROM; the arrow points where it is going
      const html = '<div style="transform:rotate(' + ((g.dr + 180) % 360) + 'deg);width:40px;height:40px;display:flex;align-items:center;justify-content:center;"><svg width="22" height="22" viewBox="0 0 24 24"><path d="M12 2 L18 20 L12 16 L6 20 Z" fill="' + c + '" stroke="#000" stroke-width="1" opacity=".85"/></svg></div>'
        + '<div style="position:absolute;left:0;right:0;top:30px;text-align:center;font-size:10px;font-weight:700;color:#fff;text-shadow:0 0 3px #000;">' + Math.round(g.sp) + ' kt</div>';
      L.marker([g.lat, g.lon], { icon: L.divIcon({ className: '', iconSize: [40, 40], iconAnchor: [20, 20], html }), interactive: false, keyboard: false, zIndexOffset: -500 }).addTo(windLayer);
    });
    windStatus.textContent = (mode === 'cruise' ? 'Cruise wind, 250 hPa (about 34,000 ft)' : 'Ground wind, 10 m') + ' | Open-Meteo';
  }
  async function refreshWind() {
    clearInterval(windPoll);
    if (windMode === 'off') { windLayer.clearLayers(); windGrid = []; windStatus.textContent = ''; return; }
    windPoll = setInterval(refreshWind, 600000);
    const seq = ++windSeq, mode = windMode, b = map.getBounds();
    const lats = [], rawLons = [];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) {
      lats.push(Math.max(-85, Math.min(85, b.getSouth() + (b.getNorth() - b.getSouth()) * (r + 0.5) / 3)));
      rawLons.push(b.getWest() + (b.getEast() - b.getWest()) * (c + 0.5) / 4);
    }
    const qLons = rawLons.map(x => (((x + 540) % 360) - 180).toFixed(3));
    const vars = mode === 'cruise' ? 'hourly=wind_speed_250hPa,wind_direction_250hPa&forecast_hours=1' : 'current=wind_speed_10m,wind_direction_10m';
    windStatus.textContent = 'Loading wind...';
    try {
      const res = await ctx.data.http({ url: 'https://api.open-meteo.com/v1/forecast?latitude=' + lats.map(x => x.toFixed(3)).join(',') + '&longitude=' + qLons.join(',') + '&' + vars + '&wind_speed_unit=kn', cacheSeconds: 600, timeoutMs: 15000 });
      if (seq !== windSeq) return;
      const arr = Array.isArray(res.data) ? res.data : (res.data && typeof res.data === 'object' ? [res.data] : []);
      if (res.status !== 200 || !arr.length) {
        windStatus.textContent = res.status === 429 ? 'Wind: rate-limited, keeping the last field.' : 'Wind unavailable (' + (res.status || 'no data') + ').';
        return;
      }
      windGrid = arr.map((o, i) => ({
        lat: lats[i], lon: rawLons[i],
        sp: mode === 'cruise' ? o.hourly?.wind_speed_250hPa?.[0] : o.current?.wind_speed_10m,
        dr: mode === 'cruise' ? o.hourly?.wind_direction_250hPa?.[0] : o.current?.wind_direction_10m
      })).filter(g => Number.isFinite(g.sp) && Number.isFinite(g.dr));
      if (!windGrid.length) { windStatus.textContent = 'Wind: no data for this area.'; return; }
      drawWind(mode);
    } catch (e) {
      if (seq === windSeq) windStatus.textContent = 'Wind unavailable (' + (e.message || 'network error') + ').';
    }
  }
  // Head/tailwind on an aircraft from the nearest grid point (s[5] lon, s[6] lat, s[10] track, s[7]/s[13] altitude).
  function windLine(s) {
    if (windMode === 'off' || !windGrid.length || s[10] == null) return '';
    let g = null, best = Infinity;
    for (const w of windGrid) {
      const dlon = (((w.lon - s[5]) + 540) % 360) - 180, dlat = w.lat - s[6];
      const d = dlat * dlat + (dlon * Math.cos(s[6] * Math.PI / 180)) ** 2;
      if (d < best) { best = d; g = w; }
    }
    if (!g) return '';
    const comp = g.sp * Math.cos((g.dr + 180 - s[10]) * Math.PI / 180);
    const ft = (s[7] ?? s[13] ?? 0) * 3.28084;
    const note = windMode === 'cruise' && ft < 20000 ? ' cruise-level wind; this aircraft is lower' : windMode === 'ground' && ft > 5000 ? ' ground wind; this aircraft is high' : '';
    return '<div>' + (comp >= 0 ? 'Tailwind' : 'Headwind') + ': <b style="color:' + (comp >= 0 ? '#4caf50' : '#f44336') + ';">' + Math.abs(Math.round(comp)) + ' kt</b>' + (note ? '<span style="opacity:.6;font-size:10px;">' + note + '</span>' : '') + '</div>';
  }
  map.on('moveend', scheduleWind);
  paintWindBtns();
  refreshWind();

  // ─── resume after hidden ─────────────────────────────────────────────────
  const offResume = ctx.onResume(() => fetchAircraft());

  // ─── initial fetch ────────────────────────────────────────────────────────
  updateHud('Loading…');
  await fetchAircraft();

  // ─── cleanup ──────────────────────────────────────────────────────────────
  ctx.onCleanup(() => {
    if (pollTimer) clearInterval(pollTimer);
    if (debounceTimer) clearTimeout(debounceTimer);
    if (countdownTimer) clearInterval(countdownTimer);
    clearTimeout(windTimer); clearInterval(windPoll); windSeq++;
    ro.disconnect();
    map.remove();
    offResume();
  });
}
