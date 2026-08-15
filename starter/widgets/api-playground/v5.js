
export async function render(ctx) {
  const C = ctx.theme.colors;

  /* ── persisted hidden set ── */
  const hidden = new Set(ctx.state.hidden || []);

  /* ── root layout ── */
  ctx.mount.style.cssText = `
    display:flex; flex-direction:column; height:100%; overflow:hidden;
    background:${C.background}; color:${C.text}; font-family:sans-serif;
    box-sizing:border-box;
  `;

  /* ── top bar ── */
  const topBar = document.createElement('div');
  topBar.style.cssText = `
    display:flex; align-items:center; justify-content:space-between;
    padding:10px 14px 8px; flex-shrink:0; gap:8px; flex-wrap:wrap;
  `;
  const title = document.createElement('span');
  title.textContent = '🔌 API Playground';
  title.style.cssText = `font-weight:700; font-size:15px;`;
  const surpriseBtn = document.createElement('button');
  surpriseBtn.textContent = '⚡ Surprise me';
  surpriseBtn.style.cssText = btnStyle(C.accent, '#fff');
  topBar.append(title, surpriseBtn);
  ctx.mount.appendChild(topBar);

  /* ── scrollable body ── */
  const body = document.createElement('div');
  body.style.cssText = `flex:1; overflow-y:auto; padding:0 10px 10px; box-sizing:border-box;`;
  ctx.mount.appendChild(body);

  /* ── grid ── */
  const grid = document.createElement('div');
  grid.style.cssText = `
    display:grid;
    grid-template-columns:repeat(auto-fill,minmax(260px,1fr));
    gap:12px; padding:4px 0;
  `;
  body.appendChild(grid);

  /* ── hidden pills bar ── */
  const hiddenBar = document.createElement('div');
  hiddenBar.style.cssText = `
    display:flex; flex-wrap:wrap; gap:6px; padding:8px 0 2px;
    min-height:28px;
  `;
  body.appendChild(hiddenBar);

  /* ════════════════════════════════════════════════
     TILE DEFINITIONS
  ════════════════════════════════════════════════ */
  const TILES = [
    {
      id: 'dog',
      icon: '🐶',
      label: 'Random Dog',
      url: 'https://dog.ceo/api/breeds/image/random',
      fetch: async (raw) => {
        if (!raw.message) throw new Error('No image URL in response');
        const img = document.createElement('img');
        img.src = ctx.image(raw.message);
        img.style.cssText = `width:100%;max-height:180px;object-fit:cover;border-radius:6px;display:block;`;
        return img;
      },
    },
    {
      id: 'xkcd',
      icon: '📖',
      label: "Today's XKCD",
      url: 'https://xkcd.vercel.app/?comic=latest',
      fetch: async (raw) => {
        const wrap = document.createElement('div');
        if (raw.img) {
          const img = document.createElement('img');
          img.src = ctx.image(raw.img);
          img.title = raw.alt || '';
          img.style.cssText = `width:100%;max-height:160px;object-fit:contain;border-radius:4px;display:block;`;
          wrap.appendChild(img);
        }
        const cap = document.createElement('div');
        cap.textContent = raw.title || '';
        cap.style.cssText = `font-size:12px;margin-top:6px;font-weight:600;text-align:center;`;
        wrap.appendChild(cap);
        return wrap;
      },
    },
    {
      id: 'fact',
      icon: '🧠',
      label: 'Random Fact',
      url: 'https://uselessfacts.jsph.pl/api/v2/facts/random?language=en',
      fetch: async (raw) => {
        const p = document.createElement('p');
        p.textContent = raw.text || 'No fact returned.';
        p.style.cssText = `margin:0;font-size:13px;line-height:1.55;`;
        return p;
      },
    },
    {
      id: 'iss',
      icon: '🛸',
      label: 'ISS Location',
      url: 'https://api.wheretheiss.at/v1/satellites/25544',
      isMap: true,
      fetch: async (raw) => buildIssContent(raw),
    },
    {
      id: 'bored',
      icon: '💡',
      label: 'Something To Do',
      url: 'https://api.adviceslip.com/advice',
      fetch: async (raw) => {
        const text = raw.slip?.advice || raw.activity || 'No suggestion returned.';
        const p = document.createElement('p');
        p.textContent = text;
        p.style.cssText = `margin:0;font-size:13px;line-height:1.55;`;
        return p;
      },
    },
    {
      id: 'quote',
      icon: '💬',
      label: 'Random Quote',
      url: 'https://zenquotes.io/api/random',
      fetch: async (raw) => {
        const item = Array.isArray(raw) ? raw[0] : raw;
        const wrap = document.createElement('div');
        const q = document.createElement('blockquote');
        q.textContent = `"${item.q || ''}"`;
        q.style.cssText = `margin:0 0 6px;font-size:13px;font-style:italic;line-height:1.5;`;
        const a = document.createElement('cite');
        a.textContent = `— ${item.a || 'Unknown'}`;
        a.style.cssText = `font-size:12px;opacity:.7;`;
        wrap.append(q, a);
        return wrap;
      },
    },
  ];

  /* ════════════════════════════════════════════════
     ISS MAP STATE
  ════════════════════════════════════════════════ */
  const issState = { track: [], marker: null, polyline: null, map: null, interval: null };

  function buildIssContent(raw) {
    const wrap = document.createElement('div');
    wrap.dataset.issWrap = '1';
    const mapDiv = document.createElement('div');
    mapDiv.style.cssText = `width:100%;height:180px;border-radius:6px;overflow:hidden;`;
    wrap.appendChild(mapDiv);
    const info = document.createElement('div');
    info.style.cssText = `font-size:11px;opacity:.7;margin-top:6px;display:flex;flex-wrap:wrap;gap:4px 12px;`;
    info.innerHTML = `
      <span>Lat: ${(+raw.latitude).toFixed(3)}°</span>
      <span>Lng: ${(+raw.longitude).toFixed(3)}°</span>
      <span>Alt: ${(+raw.altitude).toFixed(1)} km</span>
      <span>Vel: ${(+raw.velocity).toFixed(0)} km/h</span>
    `;
    wrap.appendChild(info);
    requestAnimationFrame(() => initIssMap(mapDiv, raw));
    return wrap;
  }

  async function initIssMap(mapDiv, raw) {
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

    const lat = +raw.latitude, lng = +raw.longitude;
    issState.track = [{ lat, lng }];

    const map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom, zoomControl: false, attributionControl: true })
      .setView([lat, lng], 2);
    issState.map = map;

    L.tileLayer(ctx.map.tileUrl('dataviz'), {
      attribution: ctx.map.attribution,
      maxZoom: ctx.map.maxZoom,
    }).addTo(map);

    const issIcon = L.divIcon({ html: '🛸', className: '', iconSize: [24, 24], iconAnchor: [12, 12] });
    issState.marker = L.marker([lat, lng], { icon: issIcon }).addTo(map);
    issState.polyline = L.polyline([[lat, lng]], {
      color: C.accent, weight: 2, dashArray: '4,4', opacity: 0.8,
    }).addTo(map);

    clearInterval(issState.interval);
    issState.interval = setInterval(updateIss, 5000);

    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(mapDiv);
    ctx.onCleanup(() => ro.disconnect());
  }

  async function updateIss() {
    try {
      const res = await ctx.data.http({ url: 'https://api.wheretheiss.at/v1/satellites/25544', cacheSeconds: 0 });
      if (res.status !== 200 || !res.data) return;
      const raw = res.data;
      const lat = +raw.latitude, lng = +raw.longitude;
      issState.track.push({ lat, lng });
      if (issState.track.length > 30) issState.track.shift();
      if (issState.marker) issState.marker.setLatLng([lat, lng]);
      if (issState.polyline) issState.polyline.setLatLngs(issState.track.map(p => [p.lat, p.lng]));
      const issTile = tileMap.get('iss');
      if (issTile) {
        const info = issTile.body.querySelector('[data-iss-wrap="1"] div:last-child');
        if (info) {
          info.innerHTML = `
            <span>Lat: ${lat.toFixed(3)}°</span>
            <span>Lng: ${lng.toFixed(3)}°</span>
            <span>Alt: ${(+raw.altitude).toFixed(1)} km</span>
            <span>Vel: ${(+raw.velocity).toFixed(0)} km/h</span>
          `;
        }
      }
    } catch (_) {}
  }

  ctx.onCleanup(() => clearInterval(issState.interval));

  /* ════════════════════════════════════════════════
     TILE BUILDER
  ════════════════════════════════════════════════ */
  const tileMap = new Map(); // id -> { el, body, rawBox, state }

  const RETRY_DELAYS = [0, 2000, 6000]; // up to 3 attempts

  function makeTile(def) {
    /* fixed-height wrapper so the grid never reflows */
    const el = document.createElement('div');
    el.style.cssText = `
      background:${C.grid}22;
      border:1px solid ${C.grid}55;
      border-radius:10px;
      display:flex; flex-direction:column;
      overflow:hidden;
      min-height:280px;
    `;

    /* header */
    const header = document.createElement('div');
    header.style.cssText = `
      display:flex; align-items:center; justify-content:space-between;
      padding:8px 10px 4px; flex-shrink:0;
    `;
    const titleEl = document.createElement('span');
    titleEl.textContent = `${def.icon} ${def.label}`;
    titleEl.style.cssText = `font-weight:600; font-size:13px;`;
    const hideBtn = document.createElement('button');
    hideBtn.textContent = '✕';
    hideBtn.title = 'Hide tile';
    hideBtn.style.cssText = `
      background:none; border:none; cursor:pointer;
      color:${C.text}; opacity:.4; font-size:13px; padding:0 2px;
    `;
    hideBtn.onmouseenter = () => hideBtn.style.opacity = '1';
    hideBtn.onmouseleave = () => hideBtn.style.opacity = '.4';
    hideBtn.onclick = () => hideTile(def.id);
    header.append(titleEl, hideBtn);

    /* endpoint label */
    const endpointEl = document.createElement('div');
    endpointEl.textContent = def.url;
    endpointEl.style.cssText = `
      font-family:monospace; font-size:9.5px; opacity:.45;
      padding:0 10px 4px; word-break:break-all; flex-shrink:0;
    `;

    /* body — fixed min-height so skeleton holds space */
    const bodyEl = document.createElement('div');
    bodyEl.style.cssText = `
      flex:1; padding:8px 10px; overflow:hidden;
      display:flex; flex-direction:column; justify-content:center;
    `;

    /* footer */
    const footer = document.createElement('div');
    footer.style.cssText = `
      display:flex; align-items:center; gap:6px;
      padding:6px 10px; flex-shrink:0;
      border-top:1px solid ${C.grid}44;
    `;
    const refreshBtn = document.createElement('button');
    refreshBtn.textContent = '↻ Refresh';
    refreshBtn.style.cssText = btnStyle(C.accent + '22', C.accent, '11px');
    refreshBtn.onclick = () => loadTile(def.id);

    const rawToggle = document.createElement('button');
    rawToggle.textContent = '{ } Raw';
    rawToggle.style.cssText = btnStyle(C.grid + '44', C.text, '11px');

    footer.append(refreshBtn, rawToggle);

    /* raw box */
    const rawBox = document.createElement('pre');
    rawBox.style.cssText = `
      display:none; margin:0; padding:8px 10px;
      font-size:10px; font-family:monospace; overflow:auto;
      max-height:140px; background:${C.grid}33;
      border-top:1px solid ${C.grid}44;
      flex-shrink:0; word-break:break-all; white-space:pre-wrap;
    `;

    rawToggle.onclick = () => {
      const open = rawBox.style.display !== 'none';
      rawBox.style.display = open ? 'none' : 'block';
      rawToggle.textContent = open ? '{ } Raw' : '{ } Hide';
    };

    el.append(header, endpointEl, bodyEl, footer, rawBox);

    const state = { loading: false, retryTimer: null, attempt: 0 };
    tileMap.set(def.id, { el, body: bodyEl, rawBox, state });
    return el;
  }

  /* ── set body content ── */
  function setBody(id, node) {
    const t = tileMap.get(id);
    if (!t) return;
    t.body.innerHTML = '';
    t.body.appendChild(node);
  }

  function setLoading(id) {
    const skel = document.createElement('div');
    skel.style.cssText = `
      display:flex; flex-direction:column; gap:8px;
    `;
    for (let i = 0; i < 3; i++) {
      const bar = document.createElement('div');
      bar.style.cssText = `
        height:${i === 0 ? 120 : 14}px; border-radius:6px;
        background:${C.grid}66; animation:pulse 1.4s infinite ease-in-out;
        width:${i === 2 ? '60%' : '100%'};
      `;
      skel.appendChild(bar);
    }
    setBody(id, skel);
  }

  function setError(id, msg, attempt) {
    const wrap = document.createElement('div');
    wrap.style.cssText = `display:flex;flex-direction:column;align-items:center;gap:8px;padding:8px 0;`;
    const icon = document.createElement('div');
    icon.textContent = '⚠️';
    icon.style.fontSize = '28px';
    const text = document.createElement('div');
    text.textContent = msg;
    text.style.cssText = `font-size:11px;opacity:.6;text-align:center;`;
    const retryInfo = document.createElement('div');
    retryInfo.style.cssText = `font-size:10px;opacity:.4;`;
    const delay = RETRY_DELAYS[attempt];
    retryInfo.textContent = delay > 0 ? `Auto-retrying in ${delay / 1000}s…` : '';
    wrap.append(icon, text, retryInfo);
    setBody(id, wrap);
  }

  /* ── load one tile with auto-retry ── */
  async function loadTile(id, attempt = 0) {
    const def = TILES.find(d => d.id === id);
    const t = tileMap.get(id);
    if (!def || !t) return;

    clearTimeout(t.state.retryTimer);
    t.state.attempt = attempt;
    t.state.loading = true;

    setLoading(id);

    try {
      const res = await ctx.data.http({
        url: def.url,
        cacheSeconds: 0,
        timeoutMs: 10000,
      });

      if (res.status !== 200) {
        throw new Error(`HTTP ${res.status}`);
      }

      const raw = res.data;
      if (!raw) throw new Error('Empty response');

      /* store raw JSON */
      t.rawBox.textContent = JSON.stringify(raw, null, 2);

      /* build content node */
      let node;
      if (id === 'iss') {
        /* tear down old ISS map/interval before rebuilding */
        clearInterval(issState.interval);
        issState.map = null;
        issState.marker = null;
        issState.polyline = null;
        issState.track = [];
        node = await def.fetch(raw);
      } else {
        node = await def.fetch(raw);
      }

      setBody(id, node);
      t.state.loading = false;
      t.state.attempt = 0;

    } catch (err) {
      t.state.loading = false;
      const nextAttempt = attempt + 1;
      const delay = RETRY_DELAYS[nextAttempt];

      if (delay !== undefined) {
        /* will auto-retry */
        setError(id, err.message || 'Failed to load', attempt);
        t.state.retryTimer = setTimeout(() => loadTile(id, nextAttempt), delay);
      } else {
        /* exhausted retries — show final error with manual retry only */
        const wrap = document.createElement('div');
        wrap.style.cssText = `display:flex;flex-direction:column;align-items:center;gap:8px;padding:8px 0;`;
        const icon = document.createElement('div');
        icon.textContent = '⚠️';
        icon.style.fontSize = '28px';
        const text = document.createElement('div');
        text.textContent = (err.message || 'Failed to load') + ' — use ↻ Refresh to retry';
        text.style.cssText = `font-size:11px;opacity:.6;text-align:center;`;
        wrap.append(icon, text);
        setBody(id, wrap);
      }
    }
  }

  /* ── hide / show ── */
  function hideTile(id) {
    hidden.add(id);
    ctx.setState({ hidden: [...hidden] });
    renderGrid();
  }
  function showTile(id) {
    hidden.delete(id);
    ctx.setState({ hidden: [...hidden] });
    renderGrid();
  }

  /* ── render grid + hidden bar ── */
  function renderGrid() {
    /* remove all children */
    grid.innerHTML = '';
    hiddenBar.innerHTML = '';

    for (const def of TILES) {
      if (hidden.has(def.id)) {
        const pill = document.createElement('button');
        pill.textContent = `${def.icon} ${def.label}`;
        pill.style.cssText = `
          background:${C.grid}44; border:1px solid ${C.grid}88;
          border-radius:20px; padding:3px 10px;
          font-size:11px; cursor:pointer; color:${C.text};
          opacity:.7;
        `;
        pill.onmouseenter = () => pill.style.opacity = '1';
        pill.onmouseleave = () => pill.style.opacity = '.7';
        pill.onclick = () => { showTile(def.id); }
        hiddenBar.appendChild(pill);
      } else {
        /* ensure tile el exists */
        if (!tileMap.has(def.id)) makeTile(def);
        const { el } = tileMap.get(def.id);
        grid.appendChild(el);
      }
    }
  }

  /* ── surprise me ── */
  surpriseBtn.onclick = () => {
    const visible = TILES.filter(d => !hidden.has(d.id));
    visible.forEach((def, i) => {
      setTimeout(() => loadTile(def.id), i * 120);
    });
  };

  /* ── pulse animation ── */
  const style = document.createElement('style');
  style.textContent = `@keyframes pulse { 0%,100%{opacity:.4} 50%{opacity:.9} }`;
  document.head.appendChild(style);

  /* ── initial build ── */
  for (const def of TILES) makeTile(def);
  renderGrid();

  /* load all tiles in parallel, each independently */
  TILES.forEach(def => {
    if (!hidden.has(def.id)) loadTile(def.id);
  });
}

/* ── helpers ── */
function btnStyle(bg, color, fontSize = '12px') {
  return `
    background:${bg}; color:${color}; border:none; border-radius:6px;
    padding:4px 10px; cursor:pointer; font-size:${fontSize};
    white-space:nowrap;
  `;
}
