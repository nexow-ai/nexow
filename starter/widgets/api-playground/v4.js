
export async function render(ctx) {
  const C = ctx.theme.colors;

  // ── State ──────────────────────────────────────────────────────────────────
  const DEFAULT_HIDDEN = [];
  let hidden = new Set(ctx.state.hidden || DEFAULT_HIDDEN);

  // ISS ground track history (kept in memory, max 30 points, ~every 5s = ~2.5 min)
  let issTrack = [];
  let issMap = null;
  let issMarker = null;
  let issPolyline = null;
  let issMapReady = false;

  // ── Endpoints ──────────────────────────────────────────────────────────────
  const TILES = [
    { id: 'dog',   icon: '🐶', title: 'Random Dog',       url: 'https://dog.ceo/api/breeds/image/random' },
    { id: 'xkcd',  icon: '📖', title: "Today's XKCD",     url: 'https://xkcd.com/info.0.json' },
    { id: 'fact',  icon: '🧠', title: 'Random Fact',       url: 'https://uselessfacts.jsph.pl/api/v2/facts/random?language=en' },
    { id: 'iss',   icon: '🛸', title: 'ISS Location',      url: 'https://api.wheretheiss.at/v1/satellites/25544' },
    { id: 'bored', icon: '💡', title: 'Something To Do',   url: 'https://api.adviceslip.com/advice' },
    { id: 'quote', icon: '💬', title: 'Random Quote',      url: 'https://zenquotes.io/api/random' },
  ];

  // ── Styles ─────────────────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    .pg-root {
      font-family: system-ui, sans-serif;
      background: ${C.background};
      color: ${C.text};
      height: 100%;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .pg-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 10px 14px;
      border-bottom: 1px solid ${C.grid};
      flex-shrink: 0;
      gap: 8px;
    }
    .pg-header h1 { font-size: 15px; font-weight: 700; color: ${C.text}; }
    .surprise-btn {
      background: ${C.accent};
      color: #fff;
      border: none;
      border-radius: 8px;
      padding: 6px 14px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      transition: opacity .15s;
    }
    .surprise-btn:hover { opacity: .85; }
    .pg-body {
      flex: 1;
      overflow-y: auto;
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .tile-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
      gap: 12px;
    }
    .tile {
      background: ${C.background};
      border: 1px solid ${C.grid};
      border-radius: 12px;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      transition: box-shadow .2s;
    }
    .tile:hover { box-shadow: 0 4px 16px rgba(0,0,0,.12); }
    .tile-head {
      display: flex;
      align-items: center;
      padding: 10px 12px 4px;
      gap: 6px;
    }
    .tile-icon { font-size: 18px; }
    .tile-title { font-size: 13px; font-weight: 700; flex: 1; }
    .hide-btn {
      background: none;
      border: none;
      color: ${C.text};
      opacity: .4;
      cursor: pointer;
      font-size: 14px;
      line-height: 1;
      padding: 2px 4px;
      border-radius: 4px;
    }
    .hide-btn:hover { opacity: .9; background: ${C.grid}; }
    .tile-endpoint {
      font-family: monospace;
      font-size: 10px;
      color: ${C.text};
      opacity: .5;
      padding: 0 12px 6px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .tile-body {
      flex: 1;
      padding: 4px 12px 8px;
      min-height: 90px;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .tile-content { width: 100%; }
    .tile-img { width: 100%; max-height: 180px; object-fit: contain; border-radius: 8px; display: block; }
    .tile-text { font-size: 14px; line-height: 1.5; }
    .tile-meta { font-size: 11px; opacity: .55; margin-top: 4px; }
    .iss-map-wrap {
      width: 100%;
      height: 180px;
      border-radius: 8px;
      overflow: hidden;
      position: relative;
    }
    .iss-coords {
      font-size: 12px;
      margin-top: 6px;
      opacity: .75;
      text-align: center;
    }
    .tile-footer {
      display: flex;
      align-items: center;
      padding: 6px 10px 8px;
      gap: 6px;
      border-top: 1px solid ${C.grid};
    }
    .refresh-btn {
      background: ${C.grid};
      border: none;
      border-radius: 6px;
      padding: 4px 10px;
      font-size: 12px;
      cursor: pointer;
      color: ${C.text};
      font-weight: 500;
      transition: opacity .15s;
    }
    .refresh-btn:hover { opacity: .7; }
    .raw-btn {
      background: none;
      border: 1px solid ${C.grid};
      border-radius: 6px;
      padding: 3px 9px;
      font-size: 11px;
      cursor: pointer;
      color: ${C.text};
      font-family: monospace;
      opacity: .65;
      transition: opacity .15s;
    }
    .raw-btn:hover { opacity: 1; }
    .raw-btn.active { opacity: 1; background: ${C.grid}; }
    .raw-panel {
      display: none;
      background: ${ctx.theme.dark ? '#111' : '#f4f4f4'};
      border-top: 1px solid ${C.grid};
      padding: 8px 10px;
      max-height: 160px;
      overflow-y: auto;
      font-family: monospace;
      font-size: 10.5px;
      white-space: pre-wrap;
      word-break: break-all;
      color: ${ctx.theme.dark ? '#b8f5b8' : '#1a4a1a'};
    }
    .raw-panel.open { display: block; }
    .loading-txt { font-size: 13px; opacity: .5; }
    .error-txt { font-size: 12px; color: ${C.down}; }
    .hidden-bar {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      padding: 0 12px 10px;
    }
    .hidden-bar-label { font-size: 11px; opacity: .5; padding-top: 2px; }
    .restore-pill {
      background: ${C.grid};
      border: none;
      border-radius: 20px;
      padding: 3px 10px;
      font-size: 12px;
      cursor: pointer;
      color: ${C.text};
      display: flex;
      align-items: center;
      gap: 4px;
    }
    .restore-pill:hover { opacity: .7; }
    xkcd-img { max-height: 180px; }
  `;
  document.head.appendChild(style);

  // ── DOM skeleton ──────────────────────────────────────────────────────────
  const root = document.createElement('div');
  root.className = 'pg-root';
  root.innerHTML = `
    <div class="pg-header">
      <h1>🔌 API Playground</h1>
      <button class="surprise-btn">⚡ Surprise me</button>
    </div>
    <div class="pg-body">
      <div class="tile-grid" id="tile-grid"></div>
      <div class="hidden-bar" id="hidden-bar" style="display:none"></div>
    </div>
  `;
  ctx.mount.appendChild(root);

  const grid = root.querySelector('#tile-grid');
  const hiddenBar = root.querySelector('#hidden-bar');

  // Per-tile state
  const tileState = {};   // id -> { el, rawData, rawOpen }

  // ── Build a tile element ──────────────────────────────────────────────────
  function buildTile(t) {
    const el = document.createElement('div');
    el.className = 'tile';
    el.id = `tile-${t.id}`;
    el.innerHTML = `
      <div class="tile-head">
        <span class="tile-icon">${t.icon}</span>
        <span class="tile-title">${t.title}</span>
        <button class="hide-btn" title="Hide this tile">✕</button>
      </div>
      <div class="tile-endpoint">${t.url}</div>
      <div class="tile-body"><span class="loading-txt">Loading…</span></div>
      <div class="tile-footer">
        <button class="refresh-btn">↻ Refresh</button>
        <button class="raw-btn">{ } Raw</button>
      </div>
      <div class="raw-panel"></div>
    `;

    el.querySelector('.hide-btn').addEventListener('click', () => hideTile(t.id));
    el.querySelector('.refresh-btn').addEventListener('click', () => loadTile(t));
    el.querySelector('.raw-btn').addEventListener('click', () => toggleRaw(t.id));

    tileState[t.id] = { el, rawData: null, rawOpen: false };
    return el;
  }

  // ── Render content into a tile ────────────────────────────────────────────
  function renderTileContent(t, data, text) {
    const s = tileState[t.id];
    s.rawData = text;
    const body = s.el.querySelector('.tile-body');
    const rawPanel = s.el.querySelector('.raw-panel');

    if (s.rawOpen) {
      rawPanel.textContent = JSON.stringify(JSON.parse(text), null, 2);
    }

    let html = '';
    try {
      if (t.id === 'dog') {
        const src = ctx.image(data.message);
        html = `<img class="tile-img" src="${src}" alt="dog">`;
      } else if (t.id === 'xkcd') {
        const src = ctx.image(data.img);
        html = `<div class="tile-content">
          <img class="tile-img" src="${src}" alt="${data.alt}">
          <div class="tile-meta">#${data.num} — ${data.title}</div>
        </div>`;
      } else if (t.id === 'fact') {
        html = `<div class="tile-content"><div class="tile-text">${data.text}</div></div>`;
      } else if (t.id === 'iss') {
        html = `<div class="tile-content" style="width:100%">
          <div class="iss-map-wrap" id="iss-map-container"></div>
          <div class="iss-coords" id="iss-coords">
            Lat: ${(+data.latitude).toFixed(4)}° &nbsp; Lng: ${(+data.longitude).toFixed(4)}° &nbsp; Alt: ${(+data.altitude).toFixed(1)} km &nbsp; ${(+data.velocity).toFixed(0)} km/h
          </div>
        </div>`;
      } else if (t.id === 'bored') {
        html = `<div class="tile-content"><div class="tile-text">${data.slip.advice}</div></div>`;
      } else if (t.id === 'quote') {
        const q = Array.isArray(data) ? data[0] : data;
        html = `<div class="tile-content">
          <div class="tile-text">"${q.q}"</div>
          <div class="tile-meta">— ${q.a}</div>
        </div>`;
      }
    } catch (e) {
      html = `<span class="error-txt">Parse error: ${e.message}</span>`;
    }

    body.innerHTML = html;

    if (t.id === 'iss') {
      initIssMap(data);
    }
  }

  // ── ISS Map ───────────────────────────────────────────────────────────────
  async function initIssMap(data) {
    const container = root.querySelector('#iss-map-container');
    if (!container) return;

    const lat = +data.latitude;
    const lng = +data.longitude;

    issTrack.push([lat, lng]);
    if (issTrack.length > 30) issTrack.shift();

    if (issMapReady && issMap) {
      // Just update existing map
      updateIssMap(lat, lng);
      return;
    }

    // Load Leaflet
    const L = (await import('https://esm.sh/leaflet@1.9.4')).default;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css';
    document.head.appendChild(link);

    // Give CSS a tick to apply
    await new Promise(r => setTimeout(r, 50));

    issMap = L.map(container, { maxZoom: ctx.map.maxZoom, zoomControl: true, attributionControl: true });
    L.tileLayer(ctx.map.tileUrl('dataviz'), {
      attribution: ctx.map.attribution,
      maxZoom: ctx.map.maxZoom,
    }).addTo(issMap);

    issMap.setView([lat, lng], 2);

    L.Icon.Default.mergeOptions({
      iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
      iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
      shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
    });

    // Custom ISS icon
    const issIcon = L.divIcon({
      html: '<div style="font-size:22px;line-height:1;filter:drop-shadow(0 1px 3px rgba(0,0,0,.5))">🛸</div>',
      className: '',
      iconSize: [26, 26],
      iconAnchor: [13, 13],
    });

    issMarker = L.marker([lat, lng], { icon: issIcon })
      .addTo(issMap)
      .bindPopup(`ISS @ ${lat.toFixed(3)}, ${lng.toFixed(3)}`);

    issPolyline = L.polyline(issTrack, {
      color: C.accent,
      weight: 2,
      opacity: 0.7,
      dashArray: '4 4',
    }).addTo(issMap);

    issMapReady = true;

    const ro = new ResizeObserver(() => issMap && issMap.invalidateSize());
    ro.observe(container);
    ctx.onCleanup(() => ro.disconnect());
  }

  function updateIssMap(lat, lng) {
    if (!issMap || !issMarker || !issPolyline) return;
    issMarker.setLatLng([lat, lng]);
    issMarker.setPopupContent(`ISS @ ${lat.toFixed(3)}, ${lng.toFixed(3)}`);
    issPolyline.setLatLngs(issTrack);
    // Pan gently — don't jump the map
    issMap.panTo([lat, lng], { animate: true, duration: 1 });
  }

  // ── Load a single tile ────────────────────────────────────────────────────
  async function loadTile(t) {
    const s = tileState[t.id];
    if (!s) return;
    const body = s.el.querySelector('.tile-body');
    body.innerHTML = '<span class="loading-txt">Loading…</span>';

    const res = await ctx.data.http({ url: t.url, cacheSeconds: 0 });
    if (res.status !== 200) {
      body.innerHTML = `<span class="error-txt">HTTP ${res.status}</span>`;
      return;
    }
    renderTileContent(t, res.data, res.text);

    // Update ISS coords label if already rendered
    if (t.id === 'iss') {
      const coordEl = s.el.querySelector('#iss-coords');
      if (coordEl && res.data) {
        const d = res.data;
        coordEl.innerHTML = `Lat: ${(+d.latitude).toFixed(4)}° &nbsp; Lng: ${(+d.longitude).toFixed(4)}° &nbsp; Alt: ${(+d.altitude).toFixed(1)} km &nbsp; ${(+d.velocity).toFixed(0)} km/h`;
      }
    }
  }

  // ── Toggle raw JSON panel ─────────────────────────────────────────────────
  function toggleRaw(id) {
    const s = tileState[id];
    if (!s) return;
    s.rawOpen = !s.rawOpen;
    const panel = s.el.querySelector('.raw-panel');
    const btn = s.el.querySelector('.raw-btn');
    if (s.rawOpen) {
      panel.classList.add('open');
      btn.classList.add('active');
      try {
        panel.textContent = s.rawData ? JSON.stringify(JSON.parse(s.rawData), null, 2) : '(no data yet)';
      } catch {
        panel.textContent = s.rawData || '(no data yet)';
      }
    } else {
      panel.classList.remove('open');
      btn.classList.remove('active');
    }
  }

  // ── Hide / restore tiles ──────────────────────────────────────────────────
  function hideTile(id) {
    hidden.add(id);
    ctx.setState({ hidden: [...hidden] });
    renderGrid();
  }

  function restoreTile(id) {
    hidden.delete(id);
    ctx.setState({ hidden: [...hidden] });
    renderGrid();
  }

  function renderGrid() {
    grid.innerHTML = '';
    hiddenBar.innerHTML = '';

    const visible = TILES.filter(t => !hidden.has(t.id));
    const hiddenTiles = TILES.filter(t => hidden.has(t.id));

    visible.forEach(t => {
      if (!tileState[t.id]) buildTile(t); // shouldn't happen but guard
      grid.appendChild(tileState[t.id].el);
    });

    if (hiddenTiles.length) {
      hiddenBar.style.display = 'flex';
      hiddenBar.style.flexWrap = 'wrap';
      hiddenBar.style.alignItems = 'center';
      hiddenBar.style.gap = '6px';
      hiddenBar.style.padding = '0 12px 10px';

      const label = document.createElement('span');
      label.className = 'hidden-bar-label';
      label.textContent = 'Hidden:';
      hiddenBar.appendChild(label);

      hiddenTiles.forEach(t => {
        const pill = document.createElement('button');
        pill.className = 'restore-pill';
        pill.textContent = `${t.icon} ${t.title}`;
        pill.addEventListener('click', () => restoreTile(t.id));
        hiddenBar.appendChild(pill);
      });
    } else {
      hiddenBar.style.display = 'none';
    }
  }

  // ── Surprise me ──────────────────────────────────────────────────────────
  root.querySelector('.surprise-btn').addEventListener('click', () => {
    const visible = TILES.filter(t => !hidden.has(t.id));
    visible.forEach((t, i) => {
      setTimeout(() => loadTile(t), i * 120);
    });
  });

  // ── Init ──────────────────────────────────────────────────────────────────
  // Build all tile elements first
  TILES.forEach(t => buildTile(t));
  renderGrid();

  // Load all visible tiles in parallel
  const visible = TILES.filter(t => !hidden.has(t.id));
  await Promise.all(visible.map(t => loadTile(t)));

  // ISS auto-refresh every 5 seconds to build ground track
  const issTimer = setInterval(async () => {
    const issTile = TILES.find(t => t.id === 'iss');
    if (hidden.has('iss') || !tileState['iss']) return;

    const res = await ctx.data.http({ url: issTile.url, cacheSeconds: 0 });
    if (res.status !== 200 || !res.data) return;

    const d = res.data;
    const lat = +d.latitude;
    const lng = +d.longitude;

    issTrack.push([lat, lng]);
    if (issTrack.length > 30) issTrack.shift();

    if (issMapReady) {
      updateIssMap(lat, lng);
    }

    // Update coords label
    const coordEl = tileState['iss'].el.querySelector('#iss-coords');
    if (coordEl) {
      coordEl.innerHTML = `Lat: ${lat.toFixed(4)}° &nbsp; Lng: ${lng.toFixed(4)}° &nbsp; Alt: ${(+d.altitude).toFixed(1)} km &nbsp; ${(+d.velocity).toFixed(0)} km/h`;
    }

    // Update raw panel if open
    if (tileState['iss'].rawOpen) {
      const panel = tileState['iss'].el.querySelector('.raw-panel');
      if (panel) {
        try { panel.textContent = JSON.stringify(d, null, 2); } catch {}
      }
    }
  }, 5000);

  ctx.onCleanup(() => {
    clearInterval(issTimer);
    if (issMap) { issMap.remove(); issMap = null; issMapReady = false; }
  });
}
